"""Cut the white background out of the avatar image and build previews.

Input : assets/icon_candidates/avatar_src.png
Output: assets/icon_candidates/avatar_cutout.png  (RGBA, transparent bg)
        assets/icon_candidates/avatar_preview.png (how it looks on various bg)
"""
from collections import deque
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
CAND = ROOT / "assets" / "icon_candidates"
SRC = CAND / "avatar_src.png"
OUT = CAND / "avatar_cutout.png"

# A pixel counts as background only when it is near-white and almost colourless.
WHITE_MIN = 236
WHITE_SPREAD = 14


def is_bg_like(p):
    r, g, b = p[:3]
    return min(r, g, b) >= WHITE_MIN and (max(r, g, b) - min(r, g, b)) <= WHITE_SPREAD


def cutout():
    im = Image.open(SRC).convert("RGB")
    w, h = im.size
    px = im.load()

    bg = bytearray(w * h)  # 1 = background
    q = deque()

    def try_seed(x, y):
        i = y * w + x
        if not bg[i] and is_bg_like(px[x, y]):
            bg[i] = 1
            q.append((x, y))

    # Seed from the top, left and right borders ONLY. The bottom border is left
    # out on purpose: white clothes / props cropped by the bottom edge touch the
    # frame there but are not connected to the outer background.
    for x in range(w):
        try_seed(x, 0)
    for y in range(h):
        try_seed(0, y)
        try_seed(w - 1, y)
    # Bottom-left and bottom-right corners are outer background as well.
    for x in range(min(40, w)):
        try_seed(x, h - 1)
        try_seed(w - 1 - x, h - 1)

    while q:
        x, y = q.popleft()
        if x > 0:
            i = y * w + x - 1
            if not bg[i] and is_bg_like(px[x - 1, y]):
                bg[i] = 1
                q.append((x - 1, y))
        if x < w - 1:
            i = y * w + x + 1
            if not bg[i] and is_bg_like(px[x + 1, y]):
                bg[i] = 1
                q.append((x + 1, y))
        if y > 0:
            i = (y - 1) * w + x
            if not bg[i] and is_bg_like(px[x, y - 1]):
                bg[i] = 1
                q.append((x, y - 1))
        if y < h - 1:
            i = (y + 1) * w + x
            if not bg[i] and is_bg_like(px[x, y + 1]):
                bg[i] = 1
                q.append((x, y + 1))

    # ---- soft edge band: pixels touching background get fractional alpha and
    # their colour is un-mixed from white (C = a*F + (1-a)*255).
    band = bytearray(w * h)
    for y in range(h):
        for x in range(w):
            i = y * w + x
            if bg[i]:
                continue
            for dy in (-1, 0, 1):
                yy = y + dy
                if yy < 0 or yy >= h:
                    continue
                for dx in (-1, 0, 1):
                    xx = x + dx
                    if 0 <= xx < w and bg[yy * w + xx]:
                        band[i] = 1
                        break
                if band[i]:
                    break

    out = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    op = out.load()
    for y in range(h):
        for x in range(w):
            i = y * w + x
            if bg[i]:
                continue
            r, g, b = px[x, y][:3]
            if not band[i]:
                op[x, y] = (r, g, b, 255)
                continue
            # Average nearby solid interior colours to estimate the true ink.
            fr = fg = fb = 0.0
            n = 0
            for dy in range(-2, 3):
                yy = y + dy
                if yy < 0 or yy >= h:
                    continue
                for dx in range(-2, 3):
                    xx = x + dx
                    if 0 <= xx < w:
                        j = yy * w + xx
                        if not bg[j] and not band[j]:
                            cr, cg, cb = px[xx, yy][:3]
                            fr += cr
                            fg += cg
                            fb += cb
                            n += 1
            if n == 0:
                op[x, y] = (r, g, b, 255)
                continue
            fr /= n
            fg /= n
            fb /= n
            # alpha from projection between white and F
            wr, wg, wb = 255.0 - fr, 255.0 - fg, 255.0 - fb
            denom = wr * wr + wg * wg + wb * wb
            if denom < 400:  # foreground is nearly white itself -> keep opaque
                op[x, y] = (r, g, b, 255)
                continue
            a = ((255.0 - r) * wr + (255.0 - g) * wg + (255.0 - b) * wb) / denom
            a = max(0.0, min(1.0, a))
            # Slightly push low alphas to zero to kill the pale halo.
            if a < 0.08:
                a = 0.0
            op[x, y] = (int(round(fr)), int(round(fg)), int(round(fb)), int(round(a * 255)))
    out.save(OUT)
    return out


def checker(size, cell=16, c1=(58, 58, 66), c2=(38, 38, 44)):
    w, h = size
    im = Image.new("RGB", (w, h), c1)
    d = Image.Draw(im) if False else None
    from PIL import ImageDraw
    dr = ImageDraw.Draw(im)
    for y in range(0, h, cell):
        for x in range(0, w, cell):
            if (x // cell + y // cell) % 2:
                dr.rectangle([x, y, x + cell - 1, y + cell - 1], fill=c2)
    return im


def build_preview(cut):
    from PIL import ImageDraw, ImageFont
    try:
        f_title = ImageFont.truetype("C:/Windows/Fonts/msyhbd.ttc", 24)
        f_brand = ImageFont.truetype("C:/Windows/Fonts/msyhbd.ttc", 20)
        f_lbl = ImageFont.truetype("C:/Windows/Fonts/msyh.ttc", 13)
    except Exception:
        f_title = f_brand = f_lbl = ImageFont.load_default()
    w, h = cut.size
    cell_w = 360
    cell_h = 392
    gap = 0
    W = cell_w * 3
    H = 64 + cell_h + 300
    sheet = Image.new("RGB", (W, H), "#17171c")
    d = ImageDraw.Draw(sheet)
    d.text((24, 18), "头像图标 · 透明背景效果预览", font=f_title, fill="#f2f2f6")

    # ---- row 1: large on three backgrounds
    big_h = 300
    big_w = int(w * big_h / h)
    big = cut.resize((big_w, big_h), Image.Resampling.LANCZOS)
    panels = [
        ("透明棋盘格", "checker"),
        ("深色界面 (#0f0f12)", "#0f0f12"),
        ("浅色界面 (#f4f4f6)", "#f4f4f6"),
    ]
    for idx, (label, bgc) in enumerate(panels):
        cx = idx * cell_w
        cy = 64
        tw, th = cell_w - 24, cell_h - 62
        if bgc == "checker":
            tile = checker((tw, th))
        else:
            tile = Image.new("RGB", (tw, th), bgc)
        sheet.paste(tile, (cx + 12, cy))
        sheet.paste(big, (cx + 12 + (tw - big_w) // 2, cy + (th - big_h) // 2), big)
        d.text((cx + 18, cy + cell_h - 48), label, font=f_lbl, fill="#c9cdd6")

    # ---- row 2: small sizes on dark / light, sidebar mock, rounded-tile option
    ry = 64 + cell_h + 6
    rh = 286
    for idx in range(3):
        cx = idx * cell_w
        d.rounded_rectangle([cx + 12, ry, cx + cell_w - 12, ry + rh], radius=14, fill="#1b1b22", outline="#2a2a33")

    # (a) small sizes
    cx = 0
    d.text((cx + 30, ry + 16), "小尺寸（64 / 48 / 32 / 24 / 16 px）", font=f_lbl, fill="#c9cdd6")
    for row_idx, (bg, y0) in enumerate([("#0b0b0e", ry + 46), ("#ffffff", ry + 150)]):
        d.rounded_rectangle([cx + 24, y0, cx + cell_w - 24, y0 + 82], radius=10, fill=bg, outline="#33333c")
        x = cx + 40
        for sz in (64, 48, 32, 24, 16):
            s = cut.resize((sz, sz), Image.Resampling.LANCZOS)
            sheet.paste(s, (x, y0 + (82 - sz) // 2), s)
            x += sz + 24
        d.text((cx + 40, y0 + 86 - 2), "深色底" if row_idx == 0 else "浅色底", font=f_lbl, fill="#7c8391")

    # (b) sidebar mock
    cx = cell_w
    d.text((cx + 30, ry + 16), "放进左侧栏的效果（38 px）", font=f_lbl, fill="#c9cdd6")
    d.rounded_rectangle([cx + 24, ry + 50, cx + cell_w - 24, ry + 132], radius=12, fill="#0b0b0e", outline="#2a2a33")
    sb = cut.resize((38, 38), Image.Resampling.LANCZOS)
    sheet.paste(sb, (cx + 44, ry + 72), sb)
    d.text((cx + 94, ry + 72 + 9), "閉じた恋の瞳", font=f_brand, fill="#f2f2f6")
    d.rounded_rectangle([cx + 24, ry + 148, cx + cell_w - 24, ry + 226], radius=12, fill="#f4f4f6", outline="#d8d8de")
    sb2 = cut.resize((38, 38), Image.Resampling.LANCZOS)
    sheet.paste(sb2, (cx + 44, ry + 168), sb2)
    d.text((cx + 94, ry + 168 + 9), "閉じた恋の瞳", font=f_brand, fill="#16161c")
    d.text((cx + 30, ry + 240), "透明底在深 / 浅界面都可以直接用", font=f_lbl, fill="#7c8391")

    # (c) rounded tile + small sizes
    cx = cell_w * 2
    d.text((cx + 30, ry + 16), "加圆角浅底版本", font=f_lbl, fill="#c9cdd6")
    x = cx + 34
    for sz in (128, 64, 48, 32):
        tile = Image.new("RGBA", (sz, sz), (0, 0, 0, 0))
        td = ImageDraw.Draw(tile)
        td.rounded_rectangle([0, 0, sz - 1, sz - 1], radius=int(sz * 0.22), fill="#f7eef0")
        inner_w = int(sz * 0.86)
        inner_h = int(inner_w * h / w)
        if inner_h > sz * 0.86:
            inner_h = int(sz * 0.86)
            inner_w = int(inner_h * w / h)
        ss = cut.resize((inner_w, inner_h), Image.Resampling.LANCZOS)
        tile.alpha_composite(ss, ((sz - inner_w) // 2, (sz - inner_h) // 2))
        sheet.paste(tile, (x, ry + 72 + (128 - sz) // 2), tile)
        x += sz + 16
    d.text((cx + 30, ry + 240), "也可做成圆角方块（适合桌面快捷方式）", font=f_lbl, fill="#7c8391")
    sheet.save(CAND / "avatar_preview.png")


if __name__ == "__main__":
    cut = cutout()
    build_preview(cut)
    # how much became transparent
    a = cut.getchannel("A")
    hist = a.histogram()
    total = cut.size[0] * cut.size[1]
    print("size", cut.size, "fully transparent %.1f%%" % (100.0 * hist[0] / total),
          "semi %.1f%%" % (100.0 * sum(hist[1:255]) / total))
