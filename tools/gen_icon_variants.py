"""Generate alternative app icon candidates (preview only).

Writes PNGs + a contact sheet into assets/icon_candidates/.
The live icon files are NOT touched until a candidate is chosen.

Run:  .venv/Scripts/python.exe tools/gen_icon_variants.py
"""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "assets" / "icon_candidates"
S = 2048  # supersampled canvas


def cubic(p0, p1, p2, p3, steps=40):
    pts = []
    for i in range(1, steps + 1):
        t = i / steps
        u = 1 - t
        x = u**3 * p0[0] + 3 * u * u * t * p1[0] + 3 * u * t * t * p2[0] + t**3 * p3[0]
        y = u**3 * p0[1] + 3 * u * u * t * p1[1] + 3 * u * t * t * p2[1] + t**3 * p3[1]
        pts.append((x, y))
    return pts


def page_points(mirror=False):
    pts = [(0.160, 0.285), (0.300, 0.285)]
    pts += cubic((0.300, 0.285), (0.365, 0.285), (0.420, 0.322), (0.468, 0.368))
    pts += [(0.468, 0.748)]
    pts += cubic((0.468, 0.748), (0.410, 0.690), (0.355, 0.667), (0.300, 0.665))
    pts += [(0.160, 0.665)]
    if mirror:
        pts = [(1.0 - x, y) for x, y in pts]
    return [(x * S, y * S) for x, y in pts]


def hex_rgb(h):
    h = h.lstrip("#")
    return tuple(int(h[i:i + 2], 16) for i in (0, 2, 4))


def rounded_mask():
    m = Image.new("L", (S, S), 0)
    ImageDraw.Draw(m).rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.225), fill=255)
    return m


MASK = rounded_mask()


def gradient(size, c1, c2, angle="diag"):
    w, h = size
    small = Image.new("RGB", (2, 2))
    px = small.load()
    if angle == "diag":
        px[0, 0] = hex_rgb(c1)
        px[1, 1] = hex_rgb(c2)
        px[0, 1] = hex_rgb(c1)
        px[1, 0] = hex_rgb(c2)
    elif angle == "v":
        px[0, 0] = px[1, 0] = hex_rgb(c1)
        px[0, 1] = px[1, 1] = hex_rgb(c2)
    return small.resize((w, h), Image.Resampling.BICUBIC)


def make_icon(bg=None, grad=None, rim=None, left="#ffffff", right=None, rim_alpha=255, inner_glow=None):
    icon = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    if grad:
        fill = gradient((S, S), grad[0], grad[1], grad[2] if len(grad) > 2 else "diag").convert("RGBA")
        icon.paste(fill, (0, 0), MASK)
    else:
        d = ImageDraw.Draw(icon)
        d.rounded_rectangle([0, 0, S - 1, S - 1], radius=int(S * 0.225), fill=bg)
    if inner_glow:
        # soft radial-ish highlight in the top-left corner, clipped to the tile
        glow = Image.new("RGBA", (S, S), (0, 0, 0, 0))
        gd = ImageDraw.Draw(glow)
        r, g, b = hex_rgb(inner_glow[:7])
        gd.ellipse([-int(S * 0.35), -int(S * 0.35), int(S * 0.85), int(S * 0.85)], fill=(r, g, b, 46))
        glow = glow.filter(__import__("PIL.ImageFilter", fromlist=["GaussianBlur"]).GaussianBlur(S * 0.09))
        icon = Image.alpha_composite(icon, Image.composite(glow, Image.new("RGBA", (S, S), (0, 0, 0, 0)), MASK))
    if rim:
        d = ImageDraw.Draw(icon)
        inset = int(S * 0.006)
        rr, gg, bb = hex_rgb(rim)
        d.rounded_rectangle(
            [inset, inset, S - 1 - inset, S - 1 - inset],
            radius=int(S * 0.225) - inset,
            outline=(rr, gg, bb, rim_alpha),
            width=max(2, int(S * 0.009)),
        )
    d = ImageDraw.Draw(icon)
    d.polygon(page_points(False), fill=hex_rgb(left) + (255,))
    d.polygon(page_points(True), fill=hex_rgb(right or left) + (255,))
    return icon


VARIANTS = [
    # ---- purple / green family ----
    dict(
        id="pg1_mint_on_purple",
        label="紫绿 · 1  深紫底 + 薄荷绿书本",
        icon=dict(bg="#1c1236", rim="#4b3a80", left="#7dffb0", inner_glow="#7dffb0"),
    ),
    dict(
        id="pg2_lilac_on_green",
        label="紫绿 · 2  墨绿底 + 淡紫书本",
        icon=dict(bg="#0d2a23", rim="#2f6e5a", left="#c6a8ff", inner_glow="#c6a8ff"),
    ),
    dict(
        id="pg3_white_on_dusk",
        label="紫绿 · 3  紫→绿渐变底 + 白书本",
        icon=dict(grad=("#3a1f78", "#0e8f6d", "diag"), rim="#ffffff", rim_alpha=38, left="#ffffff"),
    ),
    dict(
        id="pg4_duo_on_ink",
        label="紫绿 · 4  黑底 + 左紫右绿双色书本",
        icon=dict(bg="#0c0c10", rim="#3a3160", left="#b48cff", right="#7dffb0", inner_glow="#b48cff"),
    ),
    # ---- black / white family ----
    dict(
        id="bw1_ink",
        label="黑白 · 1  黑底 + 白书本（当前款）",
        icon=dict(bg="#0c0c10", rim="#2d2d34", left="#ffffff"),
    ),
    dict(
        id="bw2_paper",
        label="黑白 · 2  白底 + 黑书本（反色）",
        icon=dict(bg="#f4f4f6", rim="#d3d3da", left="#111116"),
    ),
    dict(
        id="bw3_ink_duo",
        label="黑白 · 3  黑底 + 白 / 灰书本（层次）",
        icon=dict(bg="#0c0c10", rim="#2d2d34", left="#ffffff", right="#c3c7d0", inner_glow="#ffffff"),
    ),
    dict(
        id="bw4_paper_duo",
        label="黑白 · 4  白底 + 黑 / 深灰书本（层次）",
        icon=dict(bg="#f4f4f6", rim="#d3d3da", left="#111116", right="#555a63"),
    ),
]


def font(size, bold=False):
    for name in (
        "C:/Windows/Fonts/msyhbd.ttc" if bold else "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/msyh.ttc",
        "C:/Windows/Fonts/simhei.ttf",
    ):
        try:
            return ImageFont.truetype(name, size)
        except Exception:
            continue
    return ImageFont.load_default()


def build_preview(items):
    cols = 4
    cell_w, cell_h = 330, 372
    rows = (len(items) + cols - 1) // cols
    pad_top, pad_bottom = 70, 28
    W = cols * cell_w
    H = pad_top + rows * cell_h + pad_bottom
    sheet = Image.new("RGB", (W, H), "#17171c")
    d = ImageDraw.Draw(sheet)
    d.text((28, 22), "閉じた恋の瞳 · 图标备选（预览）", font=font(26, True), fill="#f2f2f6")
    d.text((W - 300, 30), "选出喜欢的编号即可换上", font=font(14), fill="#8f95a3")

    for idx, item in enumerate(items):
        cx = (idx % cols) * cell_w
        cy = pad_top + (idx // cols) * cell_h
        icon = item["icon"].resize((220, 220), Image.Resampling.LANCZOS)
        # card backdrop so light icons stay visible
        d.rounded_rectangle([cx + 18, cy + 6, cx + cell_w - 18, cy + cell_h - 14], radius=16, fill="#1e1e25", outline="#2a2a33")
        sheet.paste(icon, (cx + (cell_w - 220) // 2, cy + 24), icon)
        # small sizes strip (48 / 32 / 20)
        sx = cx + 46
        sy = cy + 254
        for sz in (48, 32, 20):
            sm = item["icon"].resize((sz, sz), Image.Resampling.LANCZOS)
            sheet.paste(sm, (sx, sy + (48 - sz) // 2), sm)
            sx += sz + 14
        # label
        label = item["label"]
        f = font(13, True)
        tw = d.textlength(label, font=f)
        d.text((cx + (cell_w - tw) / 2, cy + 316), label, font=f, fill="#e7e9ef")
        d.text((cx + (cell_w - d.textlength(item["id"], font=font(11))) / 2, cy + 338), item["id"], font=font(11), fill="#7c8391")
    return sheet


def main():
    OUT.mkdir(parents=True, exist_ok=True)
    items = []
    for spec in VARIANTS:
        icon = make_icon(**spec["icon"])
        icon.resize((512, 512), Image.Resampling.LANCZOS).save(OUT / f"{spec['id']}.png")
        items.append(dict(id=spec["id"], label=spec["label"], icon=icon, raw=icon))
    # higher-res preview-able sheet
    sheet = build_preview([dict(id=i["id"], label=i["label"], icon=Image.open(OUT / f"{i['id']}.png").convert("RGBA")) for i in items])
    sheet.save(OUT / "preview.png")
    print("wrote", len(items), "candidates ->", OUT)


if __name__ == "__main__":
    main()
