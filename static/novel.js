/* ==========================================================================
   閉じた恋の瞳 · 小说阅读页
   - 正文使用浏览器默认字体，背景为护眼浅绿色
   - 字号可调（记忆在 localStorage）
   - 书签（多枚，段落级定位，可跳转 / 删除）+ 自动记住上次阅读位置
   ========================================================================== */
(() => {
  'use strict';

  const $ = (id) => document.getElementById(id);
  const els = {
    bar: $('novelBar'),
    title: $('novelTitle'),
    meta: $('novelMeta'),
    fontMinus: $('fontMinus'),
    fontPlus: $('fontPlus'),
    fontLabel: $('fontLabel'),
    bookmarkToggle: $('bookmarkToggle'),
    bookmarkToggleText: $('bookmarkToggleText'),
    bookmarksBtn: $('bookmarksBtn'),
    bookmarkCount: $('bookmarkCount'),
    progressBar: $('progressBar'),
    shell: $('novelShell'),
    paper: $('novelPaper'),
    paperTitle: $('paperTitle'),
    paperSub: $('paperSub'),
    novelText: $('novelText'),
    novelEnd: $('novelEnd'),
    resumeTip: $('resumeTip'),
    resumeText: $('resumeText'),
    resumeTop: $('resumeTop'),
    resumeClose: $('resumeClose'),
    boot: $('boot'),
    bootText: $('bootText'),
    errorBox: $('errorBox'),
    errorTitle: $('errorTitle'),
    errorText: $('errorText'),
    bmBackdrop: $('bmBackdrop'),
    bmPanel: $('bmPanel'),
    bmClose: $('bmClose'),
    bmSub: $('bmSub'),
    bmList: $('bmList'),
    toast: $('toast'),
  };

  const FONT_KEY = 'closeEye.novel.fontSize.v1';
  const POS_KEY = (id) => `closeEye.novel.pos.${id}`;
  const BM_KEY = (id) => `closeEye.novel.bookmarks.${id}`;
  const FONT_MIN = 14;
  const FONT_MAX = 40;
  const FONT_STEP = 2;
  const FONT_DEFAULT = 18;
  const CHUNK_SIZE = 700;

  const ICON_DELETE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3 6h18"/><path d="M8 6V4.5A1.5 1.5 0 0 1 9.5 3h5A1.5 1.5 0 0 1 16 4.5V6"/><path d="M6 6l.9 13.1A2 2 0 0 0 8.9 21h6.2a2 2 0 0 0 2-1.9L18 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>';

  const itemId = (() => {
    const m = location.pathname.match(/\/novel\/(\d+)/);
    return m ? Number(m[1]) : null;
  })();

  let paragraphs = [];
  let bookmarkList = [];
  let currentP = 0;
  let currentFont = FONT_DEFAULT;
  let charCount = 0;
  let charLabel = '';
  let ready = false;
  let renderToken = 0;
  let scrollRaf = 0;
  let saveTimer = 0;
  let toastTimer = 0;
  let tipTimer = 0;
  let bmHideTimer = 0;
  let flashingEl = null;

  // ------------------------------------------------------------------ utils
  function clamp(n, lo, hi) {
    return Math.max(lo, Math.min(hi, n));
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function readJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function writeJSON(key, value) {
    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch (_err) { /* storage unavailable or full: keep reading */ }
  }

  function readStoredNumber(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      if (raw == null || raw === '') return fallback;
      const n = Number(raw);
      return Number.isFinite(n) ? n : fallback;
    } catch (_err) {
      return fallback;
    }
  }

  function storeNumber(key, value) {
    try { localStorage.setItem(key, String(value)); } catch (_err) { /* ignore */ }
  }

  function formatCount(n) {
    const v = Math.max(0, Number(n) || 0);
    if (v >= 100000) return `${Math.round(v / 10000).toLocaleString('zh-CN')} 万字`;
    if (v >= 10000) return `${(v / 10000).toFixed(1).replace(/\.0$/, '')} 万字`;
    return `${v.toLocaleString('zh-CN')} 字`;
  }

  function formatWhen(iso) {
    if (!iso) return '';
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '';
    const p = (x) => String(x).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function showToast(message) {
    if (!els.toast) return;
    els.toast.textContent = message;
    els.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => els.toast.classList.remove('show'), 1900);
  }

  // ------------------------------------------------------------------ fonts
  function applyFont(size) {
    currentFont = clamp(Math.round(size), FONT_MIN, FONT_MAX);
    document.documentElement.style.setProperty('--read-size', `${currentFont}px`);
    els.fontLabel.textContent = `${currentFont}px`;
    if (ready) {
      els.fontMinus.disabled = currentFont <= FONT_MIN;
      els.fontPlus.disabled = currentFont >= FONT_MAX;
    }
  }

  function loadFont() {
    const saved = readStoredNumber(FONT_KEY, FONT_DEFAULT);
    return clamp(Math.round(saved), FONT_MIN, FONT_MAX);
  }

  function changeFont(delta) {
    const next = clamp(currentFont + delta, FONT_MIN, FONT_MAX);
    if (next === currentFont) return;
    if (!ready || !paragraphs.length) {
      applyFont(next);
      storeNumber(FONT_KEY, next);
      return;
    }
    // Keep the paragraph currently at the top of the viewport anchored while
    // the text reflows, so changing font size does not lose the reading spot.
    const anchorIdx = currentParagraphIndex();
    const anchorEl = paragraphs[anchorIdx];
    const anchorTop = anchorEl ? anchorEl.getBoundingClientRect().top : 0;
    applyFont(next);
    storeNumber(FONT_KEY, next);
    requestAnimationFrame(() => {
      if (!anchorEl || !anchorEl.isConnected) return;
      const diff = anchorEl.getBoundingClientRect().top - anchorTop;
      if (Math.abs(diff) > 0.5) window.scrollBy(0, diff);
      updateScrollUI();
    });
  }

  // -------------------------------------------------------------- paragraphs
  const CHAPTER_RE = /^(第[0-9０-９零〇一二三四五六七八九十百千万两]+[章节節回卷集部篇话話幕]|序章|楔子|引子|前言|序言|尾声|尾聲|后记|後記|番外|chapter\s*[0-9ivxlcdm]+|prologue|epilogue)/i;

  function isChapterLine(line) {
    const t = line.trim();
    return t.length > 0 && t.length <= 34 && CHAPTER_RE.test(t) && !/[。！？!?；;，,]$/.test(t);
  }

  function splitParagraphs(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map((line) => line.replace(/^[\s\u3000\u00a0]+|[\s\u3000\u00a0]+$/g, ''))
      .filter(Boolean);
  }

  function normalizeTitleForCompare(text) {
    return String(text || '').replace(/[《》〈〉「」『』【】\[\]\s]/g, '').toLowerCase();
  }

  async function renderParagraphs(lines) {
    const token = ++renderToken;
    paragraphs = [];
    els.novelText.innerHTML = '';
    const total = lines.length;
    for (let start = 0; start < total; start += CHUNK_SIZE) {
      if (token !== renderToken) return;
      const end = Math.min(total, start + CHUNK_SIZE);
      const frag = document.createDocumentFragment();
      for (let i = start; i < end; i++) {
        const p = document.createElement('p');
        const line = lines[i];
        if (isChapterLine(line)) p.className = 'chapter';
        p.textContent = line;
        frag.appendChild(p);
        paragraphs.push(p);
      }
      els.novelText.appendChild(frag);
      if (end < total) {
        els.bootText.textContent = `正在排版… ${end.toLocaleString('zh-CN')} / ${total.toLocaleString('zh-CN')} 段`;
        // setTimeout (not rAF) keeps rendering even when the tab is in the background.
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    }
  }

  // --------------------------------------------------------------- geometry
  function barHeight() {
    return (els.bar && els.bar.getBoundingClientRect().height) || 56;
  }

  function focusLineY() {
    return barHeight() + 22;
  }

  function currentParagraphIndex() {
    const n = paragraphs.length;
    if (!n) return 0;
    const y = focusLineY();
    let lo = 0;
    let hi = n - 1;
    let ans = n - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      const rect = paragraphs[mid].getBoundingClientRect();
      if (rect.bottom > y) {
        ans = mid;
        hi = mid - 1;
      } else {
        lo = mid + 1;
      }
    }
    return ans;
  }

  function overallPercent() {
    const doc = document.documentElement;
    const scrollable = Math.max(0, doc.scrollHeight - window.innerHeight);
    if (scrollable <= 0) return 100;
    return Math.round(clamp(window.scrollY / scrollable, 0, 1) * 100);
  }

  function capturePosition() {
    if (!paragraphs.length) return null;
    const idx = currentParagraphIndex();
    const el = paragraphs[idx];
    const rect = el.getBoundingClientRect();
    const inner = clamp((focusLineY() - rect.top) / Math.max(1, rect.height), 0, 1);
    return { p: idx, inner, percent: overallPercent() };
  }

  function scrollYForPosition(pos) {
    if (!paragraphs.length) return 0;
    const idx = clamp(Math.round(Number(pos.p) || 0), 0, paragraphs.length - 1);
    const el = paragraphs[idx];
    const rect = el.getBoundingClientRect();
    const inner = clamp(Number(pos.inner) || 0, 0, 1);
    return Math.max(0, window.scrollY + rect.top - focusLineY() + inner * rect.height);
  }

  function updateScrollUI() {
    if (!ready) return;
    currentP = currentParagraphIndex();
    const pct = overallPercent();
    els.progressBar.style.width = `${pct}%`;
    els.meta.textContent = `${charLabel} · 已读 ${pct}%`;
    updateBookmarkToggle();
    scheduleSavePosition();
  }

  function scheduleSavePosition() {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(savePositionNow, 320);
  }

  function savePositionNow() {
    if (!ready || !paragraphs.length) return;
    const pos = capturePosition();
    if (!pos) return;
    writeJSON(POS_KEY(itemId), { ...pos, at: new Date().toISOString() });
  }

  // --------------------------------------------------------------- bookmarks
  function loadBookmarks() {
    const raw = readJSON(BM_KEY(itemId), []);
    const n = paragraphs.length;
    bookmarkList = Array.isArray(raw)
      ? raw
          .filter((b) => b && Number.isInteger(b.p) && b.p >= 0 && b.p < n)
          .map((b) => ({
            id: String(b.id || `${b.p}-${b.at || ''}`),
            p: b.p,
            inner: clamp(Number(b.inner) || 0, 0, 1),
            percent: clamp(Math.round(Number(b.percent) || 0), 0, 100),
            snippet: String(b.snippet || ''),
            at: String(b.at || ''),
          }))
      : [];
    bookmarkList.sort((a, b) => a.p - b.p);
  }

  function persistBookmarks() {
    writeJSON(BM_KEY(itemId), bookmarkList);
  }

  function snippetForParagraph(p) {
    if (!paragraphs.length) return '';
    const idx = clamp(p, 0, paragraphs.length - 1);
    const el = paragraphs[idx];
    let text = (el.textContent || '').replace(/\s+/g, ' ').trim();
    if (el.classList.contains('chapter') && paragraphs[idx + 1]) {
      const next = (paragraphs[idx + 1].textContent || '').replace(/\s+/g, ' ').trim();
      if (next) text = `${text}　${next}`;
    }
    const chars = Array.from(text);
    return chars.length > 44 ? `${chars.slice(0, 44).join('')}…` : text;
  }

  function bookmarkAt(p) {
    return bookmarkList.find((b) => b.p === p) || null;
  }

  function updateBookmarkToggle() {
    if (!els.bookmarkToggle) return;
    const has = !!bookmarkAt(currentP);
    els.bookmarkToggle.classList.toggle('is-on', has);
    els.bookmarkToggle.setAttribute('aria-pressed', has ? 'true' : 'false');
    els.bookmarkToggleText.textContent = has ? '已加书签' : '加书签';
    els.bookmarkToggle.title = has ? '当前位置已加书签，点击移除（B）' : '把当前位置加入书签（B）';
  }

  function renderBookmarkList() {
    const n = bookmarkList.length;
    els.bookmarkCount.textContent = String(n);
    els.bmSub.textContent = n ? `${n} 个书签 · 点击可跳转` : '还没有书签';
    if (!n) {
      els.bmList.innerHTML = '<div class="bm-empty"><b>还没有书签</b>阅读时点顶部「加书签」，就能把当前这一段的阅读位置记下来，之后在这里点一下即可跳回。</div>';
      return;
    }
    els.bmList.innerHTML = bookmarkList.map((b, idx) => `
      <div class="bm-item" data-bm-idx="${idx}">
        <button type="button" class="bm-jump" data-bm-jump="${idx}" title="跳到这个书签的位置">
          <span class="bm-snippet">${esc(b.snippet || snippetForParagraph(b.p))}</span>
          <span class="bm-meta">已读 ${b.percent}%${b.at ? ` · ${esc(formatWhen(b.at))}` : ''}</span>
        </button>
        <button type="button" class="bm-del" data-bm-del="${idx}" title="删除书签" aria-label="删除这个书签">${ICON_DELETE}</button>
      </div>`).join('');
  }

  function toggleBookmark() {
    if (!ready) return;
    if (!paragraphs.length) {
      showToast('这本小说没有可添加书签的内容');
      return;
    }
    const p = currentParagraphIndex();
    currentP = p;
    const existing = bookmarkAt(p);
    if (existing) {
      bookmarkList = bookmarkList.filter((b) => b !== existing);
      persistBookmarks();
      updateBookmarkToggle();
      renderBookmarkList();
      showToast('已移除当前段落的书签');
      return;
    }
    const pos = capturePosition() || { p, inner: 0, percent: overallPercent() };
    bookmarkList.push({
      id: `${Date.now()}-${p}`,
      p,
      inner: pos.inner,
      percent: pos.percent,
      snippet: snippetForParagraph(p),
      at: new Date().toISOString(),
    });
    bookmarkList.sort((a, b) => a.p - b.p);
    persistBookmarks();
    updateBookmarkToggle();
    renderBookmarkList();
    showToast('已为当前段落添加书签');
  }

  function flashParagraph(el) {
    if (flashingEl) flashingEl.classList.remove('bm-flash');
    if (!el) return;
    void el.offsetWidth;
    el.classList.add('bm-flash');
    flashingEl = el;
    setTimeout(() => {
      if (flashingEl === el) {
        el.classList.remove('bm-flash');
        flashingEl = null;
      }
    }, 1800);
  }

  function jumpToBookmark(idx) {
    const b = bookmarkList[idx];
    if (!b) return;
    setBookmarksOpen(false);
    const target = paragraphs[clamp(b.p, 0, paragraphs.length - 1)];
    if (!target) return;
    window.scrollTo(0, scrollYForPosition(b));
    flashParagraph(target);
    hideResumeTip();
    requestAnimationFrame(updateScrollUI);
    setTimeout(updateScrollUI, 80);
  }

  function deleteBookmark(idx) {
    const b = bookmarkList[idx];
    if (!b) return;
    bookmarkList.splice(idx, 1);
    persistBookmarks();
    renderBookmarkList();
    if (ready) {
      currentP = currentParagraphIndex();
      updateBookmarkToggle();
    }
    showToast('已删除书签');
  }

  function isBookmarksOpen() {
    return els.bmPanel.classList.contains('open');
  }

  function setBookmarksOpen(open) {
    clearTimeout(bmHideTimer);
    if (open) {
      renderBookmarkList();
      els.bmPanel.hidden = false;
      els.bmBackdrop.hidden = false;
      els.bmPanel.setAttribute('aria-hidden', 'false');
      els.bookmarksBtn.setAttribute('aria-expanded', 'true');
      // Compensate for the disappearing page scrollbar so locking scroll
      // does not shift the layout sideways.
      const sbw = Math.max(0, window.innerWidth - document.documentElement.clientWidth);
      document.body.style.setProperty('--sbw', `${sbw}px`);
      document.body.classList.add('bm-open');
      requestAnimationFrame(() => {
        els.bmPanel.classList.add('open');
        els.bmBackdrop.classList.add('show');
      });
      setTimeout(() => {
        if (isBookmarksOpen()) els.bmClose.focus({ preventScroll: true });
      }, 60);
    } else {
      els.bmPanel.classList.remove('open');
      els.bmBackdrop.classList.remove('show');
      els.bookmarksBtn.setAttribute('aria-expanded', 'false');
      els.bmPanel.setAttribute('aria-hidden', 'true');
      document.body.classList.remove('bm-open');
      document.body.style.removeProperty('--sbw');
      bmHideTimer = setTimeout(() => {
        if (!isBookmarksOpen()) {
          els.bmPanel.hidden = true;
          els.bmBackdrop.hidden = true;
        }
      }, 260);
    }
  }

  // ------------------------------------------------------------ resume tip
  function positionResumeTip() {
    if (!els.resumeTip.hidden) els.resumeTip.style.top = `${barHeight() + 12}px`;
  }

  function showResumeTip(percent) {
    const pct = clamp(Math.round(Number(percent) || 0), 0, 100);
    els.resumeText.textContent = `已回到上次阅读的位置 · 已读 ${pct}%`;
    els.resumeTip.style.top = `${barHeight() + 12}px`;
    els.resumeTip.hidden = false;
    clearTimeout(tipTimer);
    tipTimer = setTimeout(hideResumeTip, 7200);
  }

  function hideResumeTip() {
    clearTimeout(tipTimer);
    els.resumeTip.hidden = true;
  }

  function restoreSavedPosition(saved) {
    if (!saved || typeof saved !== 'object') return false;
    const p = Number(saved.p);
    if (!Number.isFinite(p) || p < 0) return false;
    const y = scrollYForPosition({
      p,
      inner: clamp(Number(saved.inner) || 0, 0, 1),
    });
    if (y < 12) return false;
    window.scrollTo(0, y);
    return true;
  }

  // ------------------------------------------------------------------ error
  function showError(message, title) {
    els.boot.hidden = true;
    els.errorBox.hidden = false;
    els.errorTitle.textContent = title || '无法打开这本小说';
    els.errorText.textContent = message || '请返回收藏柜重试。';
    document.title = '无法打开小说 · 閉じた恋の瞳';
  }

  // ----------------------------------------------------------------- events
  function bindEvents() {
    els.fontMinus.addEventListener('click', () => changeFont(-FONT_STEP));
    els.fontPlus.addEventListener('click', () => changeFont(FONT_STEP));
    els.bookmarkToggle.addEventListener('click', toggleBookmark);
    els.bookmarksBtn.addEventListener('click', () => {
      if (isBookmarksOpen()) {
        setBookmarksOpen(false);
      } else {
        setBookmarksOpen(true);
      }
    });
    els.bmClose.addEventListener('click', () => {
      setBookmarksOpen(false);
      els.bookmarksBtn.focus({ preventScroll: true });
    });
    els.bmBackdrop.addEventListener('click', () => {
      setBookmarksOpen(false);
      els.bookmarksBtn.focus({ preventScroll: true });
    });
    els.bmList.addEventListener('click', (e) => {
      const del = e.target.closest('[data-bm-del]');
      if (del) {
        e.stopPropagation();
        deleteBookmark(Number(del.dataset.bmDel));
        return;
      }
      const jump = e.target.closest('[data-bm-jump]');
      if (jump) jumpToBookmark(Number(jump.dataset.bmJump));
    });
    els.resumeTop.addEventListener('click', () => {
      hideResumeTip();
      window.scrollTo(0, 0);
      updateScrollUI();
      showToast('已回到开头');
    });
    els.resumeClose.addEventListener('click', hideResumeTip);

    window.addEventListener('scroll', () => {
      if (!ready || scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        updateScrollUI();
      });
    }, { passive: true });

    window.addEventListener('resize', () => {
      positionResumeTip();
      if (!ready) return;
      if (scrollRaf) return;
      scrollRaf = requestAnimationFrame(() => {
        scrollRaf = 0;
        updateScrollUI();
      });
    });

    window.addEventListener('pagehide', savePositionNow);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') savePositionNow();
    });

    document.addEventListener('keydown', (e) => {
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const tag = (e.target && e.target.tagName) || '';
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (e.target && e.target.isContentEditable)) return;
      if (e.key === 'Escape') {
        if (isBookmarksOpen()) {
          e.preventDefault();
          setBookmarksOpen(false);
          els.bookmarksBtn.focus({ preventScroll: true });
        }
        return;
      }
      if (!ready || isBookmarksOpen()) return;
      if (e.key === '+' || e.key === '=') {
        e.preventDefault();
        changeFont(FONT_STEP);
      } else if (e.key === '-' || e.key === '_') {
        e.preventDefault();
        changeFont(-FONT_STEP);
      } else if (e.key === 'b' || e.key === 'B') {
        e.preventDefault();
        toggleBookmark();
      }
    });
  }

  // ------------------------------------------------------------------- init
  async function init() {
    currentFont = loadFont();
    applyFont(currentFont);
    bindEvents();

    if (!itemId) {
      showError('地址里缺少小说编号，请从收藏柜重新打开这本小说。');
      return;
    }
    try {
      const res = await fetch(`/api/items/${itemId}/novel`, { cache: 'no-store' });
      let data = null;
      try { data = await res.json(); } catch (_err) { data = null; }
      if (!res.ok) throw new Error((data && data.error) || `读取失败（${res.status}）`);

      const title = (data && data.title) || '未命名小说';
      const text = (data && data.text) || '';
      charCount = Number(data && data.char_count) || text.length;
      charLabel = formatCount(charCount);
      document.title = `${title} · 閉じた恋の瞳`;
      els.title.textContent = title;
      els.title.title = title;
      els.paperTitle.textContent = title;
      els.meta.textContent = `${charLabel} · 已读 0%`;
      els.bootText.textContent = '正在排版正文…';

      const lines = splitParagraphs(text);
      // Many TXT novels repeat the book title on the first line; the page
      // header already shows it, so drop that duplicate line.
      if (lines.length > 1 && normalizeTitleForCompare(lines[0]) === normalizeTitleForCompare(title)) {
        lines.shift();
      }
      await renderParagraphs(lines);

      if (!paragraphs.length) {
        els.novelText.innerHTML = '<p class="novel-empty">这个 TXT 文件里没有可阅读的文字。</p>';
        els.novelEnd.hidden = true;
        els.paperSub.textContent = 'TXT · 空文件';
      } else {
        els.novelEnd.hidden = false;
        els.paperSub.textContent = `TXT · ${charLabel} · ${paragraphs.length.toLocaleString('zh-CN')} 段`;
      }

      els.boot.hidden = true;
      els.shell.hidden = false;
      ready = true;

      // Enable controls now that content is in the DOM.
      els.fontMinus.disabled = false;
      els.fontPlus.disabled = false;
      els.bookmarkToggle.disabled = !paragraphs.length;
      els.bookmarksBtn.disabled = false;
      applyFont(currentFont);

      loadBookmarks();
      currentP = 0;
      updateBookmarkToggle();
      renderBookmarkList();

      window.scrollTo(0, 0);
      let restored = false;
      const saved = readJSON(POS_KEY(itemId), null);
      if (saved && paragraphs.length) restored = restoreSavedPosition(saved);

      updateScrollUI();
      if (restored) showResumeTip(overallPercent());
    } catch (err) {
      showError(err && err.message ? err.message : '无法读取小说内容，请确认本地服务正在运行后重试。');
    }
  }

  init();
})();
