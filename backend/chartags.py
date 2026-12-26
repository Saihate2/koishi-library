"""Filename-based character / work tagger for video items.

The user only wants video filenames inspected (never the video content):
if a filename mentions a known character in Chinese, Japanese or romaji,
the matching character tag and the work it belongs to are added.

The dictionary lives in ``backend/data/character_works.json``.  It is
deliberately curated (and context-aware for ambiguous short names such as
``アリス`` / ``aqua`` / ``miku``) so that ordinary words and original
characters are not mis-tagged.
"""
from __future__ import annotations

import json
import os
import re
import unicodedata
from dataclasses import dataclass
from functools import lru_cache
from typing import Any, Iterable

DATA_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data", "character_works.json")

LATIN_ALIAS_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ._'\-&]*$")
KATAKANA_CHARS = {chr(c) for c in range(0x30A0, 0x3100)} | {"ー", "ｰ"}
KANA_OR_PROLONGED = KATAKANA_CHARS | {chr(c) for c in range(0x3040, 0x30A0)}
CJK_IDEOGRAPH_RE = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]")


def _norm_text(text: str) -> str:
    return unicodedata.normalize("NFKC", str(text or ""))


def _latin_haystack(text: str) -> str:
    """NFKC text with CamelCase boundaries made explicit, then lower-cased.

    ``YYBMikuLUVORATORRRRRY`` becomes ``yyb miku luvoratorrrrry`` so word
    boundaries work even when filenames glue words together.
    """
    s = _norm_text(text)
    s = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", s)
    s = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", " ", s)
    return s.casefold()


def _cjk_haystack(text: str) -> str:
    return _norm_text(text).casefold()


def _latin_alias_pattern(alias: str) -> re.Pattern[str] | None:
    s = _norm_text(alias).strip()
    s = re.sub(r"(?<=[a-z])(?=[A-Z])", " ", s)
    s = re.sub(r"(?<=[A-Z])(?=[A-Z][a-z])", " ", s)
    s = s.casefold()
    parts = [p for p in re.split(r"[\s._'\-&]+", s) if p]
    if not parts:
        return None
    body = r"[\s._'\-&]*".join(re.escape(p) for p in parts)
    # Very short / digit-bearing aliases (2B, A2, 9S, BB) also must not be
    # preceded or followed by a digit, otherwise timestamps / hash prefixes
    # such as "467e17a2" would look like a character name.
    compact = re.sub(r"[^a-z0-9]", "", s)
    if any(ch.isdigit() for ch in compact) or len(compact) <= 2:
        return re.compile(rf"(?<![a-z0-9]){body}(?![a-z0-9])")
    return re.compile(rf"(?<![a-z]){body}(?![a-z])")


def _kana_boundary_ok(hay: str, start: int, end: int, alias: str) -> bool:
    """Katakana aliases must not be part of a longer katakana word.

    e.g. ``リン`` matches in ``リンちゃん`` / ``リン & レン`` but not in
    ``プリン`` or ``バブリン``; ``マリー`` does not match ``ドルマリー``.
    Hiragana aliases are not boundary-restricted (Japanese has no spaces).
    """
    # Only pure-kana short names (リン, レン, ネル, ハク, マリー...) need this
    # guard.  Mixed kanji+kana names such as つみ式ミク or ボカロフラン are
    # unambiguous and may be followed directly by another katakana word.
    if not all(ch in KANA_OR_PROLONGED for ch in alias):
        return True
    if not any(ch in KATAKANA_CHARS for ch in alias):
        return True
    before = hay[start - 1] if start > 0 else ""
    after = hay[end] if end < len(hay) else ""
    if before in KATAKANA_CHARS or after in KATAKANA_CHARS:
        return False
    return True


def _kanji_boundary_ok(hay: str, start: int, end: int, alias: str) -> bool:
    """Single-kanji aliases (文, 暁, 響, 雷...) must not sit inside a kanji word."""
    if len(alias) != 1 or not CJK_IDEOGRAPH_RE.match(alias):
        return True
    before = hay[start - 1] if start > 0 else ""
    after = hay[end] if end < len(hay) else ""
    if before and CJK_IDEOGRAPH_RE.match(before):
        return False
    if after and CJK_IDEOGRAPH_RE.match(after):
        return False
    return True


@dataclass(frozen=True)
class AliasSpec:
    text: str
    norm: str
    latin: bool
    regex: re.Pattern[str] | None


@dataclass
class Entry:
    characters: tuple[str, ...]
    work: str
    strong: tuple[AliasSpec, ...]
    short: tuple[AliasSpec, ...]
    context: tuple[str, ...]
    avoid: tuple[str, ...]


@dataclass(frozen=True)
class Hit:
    characters: tuple[str, ...]
    work: str
    alias: str
    start: int
    end: int
    strong: bool


def _alias_specs(aliases: Iterable[str]) -> tuple[AliasSpec, ...]:
    specs: list[AliasSpec] = []
    seen: set[str] = set()
    for raw in aliases:
        text = unicodedata.normalize("NFKC", str(raw or "")).strip()
        if not text:
            continue
        latin = bool(LATIN_ALIAS_RE.match(text))
        key = ("L" if latin else "C") + text.casefold()
        if key in seen:
            continue
        seen.add(key)
        if latin:
            specs.append(AliasSpec(text=text, norm=text.casefold(), latin=True, regex=_latin_alias_pattern(text)))
        else:
            specs.append(AliasSpec(text=text, norm=text.casefold(), latin=False, regex=None))
    return tuple(specs)


def _collect_spans(spec: AliasSpec, latin_hay: str, cjk_hay: str) -> list[tuple[int, int]]:
    spans: list[tuple[int, int]] = []
    if spec.latin:
        if spec.regex is None:
            return spans
        for m in spec.regex.finditer(latin_hay):
            spans.append((m.start(), m.end()))
        return spans
    alias = spec.norm
    if not alias:
        return spans
    start = 0
    hay = cjk_hay
    while True:
        idx = hay.find(alias, start)
        if idx < 0:
            break
        end = idx + len(alias)
        if _kana_boundary_ok(hay, idx, end, alias) and _kanji_boundary_ok(hay, idx, end, alias):
            spans.append((idx, end))
        start = idx + 1
    return spans


def _any_term_matches(text: str, terms: Iterable[str], latin_hay: str, cjk_hay: str) -> bool:
    for term in terms:
        specs = _alias_specs([term])
        if not specs:
            continue
        if _collect_spans(specs[0], latin_hay, cjk_hay):
            return True
    return False


class CharacterTagger:
    def __init__(self, data_path: str = DATA_PATH):
        self.data_path = data_path
        self.entries: list[Entry] = []
        self._load()

    def _load(self) -> None:
        with open(self.data_path, encoding="utf-8") as fp:
            data = json.load(fp)
        entries: list[Entry] = []
        for raw in data.get("characters", []):
            chars_raw = raw.get("characters")
            if chars_raw:
                chars = tuple(str(c).strip() for c in chars_raw if str(c).strip())
            else:
                c = str(raw.get("character", "")).strip()
                chars = (c,) if c else ()
            work = str(raw.get("work", "")).strip()
            if not chars or not work:
                continue
            entries.append(Entry(
                characters=chars,
                work=work,
                strong=_alias_specs(raw.get("aliases") or []),
                short=_alias_specs(raw.get("short_aliases") or []),
                context=tuple(str(x) for x in (raw.get("context") or []) if str(x).strip()),
                avoid=tuple(str(x) for x in (raw.get("avoid") or []) if str(x).strip()),
            ))
        self.entries = entries

    def _entry_candidates(self, entry: Entry, latin_hay: str, cjk_hay: str) -> list[Hit]:
        if entry.avoid and _any_term_matches("", entry.avoid, latin_hay, cjk_hay):
            return []
        hits: list[Hit] = []
        for spec in entry.strong:
            for start, end in _collect_spans(spec, latin_hay, cjk_hay):
                hits.append(Hit(entry.characters, entry.work, spec.text, start, end, True))
        if entry.short:
            allowed = True
            if entry.context:
                allowed = False
                specs_terms = list(entry.context)
                if _any_term_matches("", specs_terms, latin_hay, cjk_hay):
                    allowed = True
            if allowed:
                for spec in entry.short:
                    for start, end in _collect_spans(spec, latin_hay, cjk_hay):
                        hits.append(Hit(entry.characters, entry.work, spec.text, start, end, False))
        return hits

    def match(self, filename: str) -> dict[str, Any]:
        """Return matched characters / works for one filename."""
        latin_hay = _latin_haystack(filename)
        cjk_hay = _cjk_haystack(filename)
        candidates: list[Hit] = []
        for entry in self.entries:
            candidates.extend(self._entry_candidates(entry, latin_hay, cjk_hay))
        if not candidates:
            return {"characters": [], "works": [], "hits": []}

        # Longest alias wins; exact overlaps between different characters are
        # treated as ambiguous and left alone.  Strong aliases beat short ones.
        candidates.sort(key=lambda h: (h.end - h.start, h.strong, len(h.alias)), reverse=True)
        accepted: list[Hit] = []
        for hit in candidates:
            overlaps = [a for a in accepted if not (hit.end <= a.start or hit.start >= a.end)]
            if not overlaps:
                accepted.append(hit)
                continue
            # Identical span already accepted for the same target: nothing to do.
            exact = next((a for a in overlaps if a.start == hit.start and a.end == hit.end), None)
            if exact is not None:
                if exact.characters == hit.characters and exact.work == hit.work:
                    continue
                # Ambiguous identical alias -> keep the stronger one if the new
                # hit is strictly stronger, otherwise drop the newcomer.
                if hit.strong and not exact.strong:
                    accepted = [a for a in accepted if a is not exact]
                    accepted.append(hit)
                continue

        # De-duplicate (an entry may match via two aliases in the same title).
        characters: list[str] = []
        works: list[str] = []
        hits_out: list[dict[str, Any]] = []
        seen_hit: set[tuple[tuple[str, ...], str, str]] = set()
        for hit in sorted(accepted, key=lambda h: h.start):
            key = (hit.characters, hit.work, hit.alias)
            if key in seen_hit:
                continue
            seen_hit.add(key)
            for c in hit.characters:
                if c not in characters:
                    characters.append(c)
            if hit.work not in works:
                works.append(hit.work)
            hits_out.append({
                "alias": hit.alias,
                "characters": list(hit.characters),
                "work": hit.work,
                "strong": hit.strong,
            })
        return {"characters": characters, "works": works, "hits": hits_out}


@lru_cache(maxsize=1)
def get_character_tagger() -> CharacterTagger:
    return CharacterTagger()


@lru_cache(maxsize=8192)
def match_video_filename(filename: str) -> dict[str, Any]:
    return get_character_tagger().match(filename)
