"""Generate the app icon files from the transparent avatar image.

Source : assets/icon_source.png  (RGBA, background already cut out)
Outputs: assets/icon.png  (512, transparent)
         assets/icon.ico  (16 / 24 / 32 / 48 / 64 / 128 / 256, transparent)
         static/favicon.png (64, tab icon)
         static/brand.png   (128, sidebar logo)
"""
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
SRC = ROOT / "assets" / "icon_source.png"
S = 512
PAD = 0.05  # transparent margin on each side (fraction of the icon square)


def build_master() -> Image.Image:
    im = Image.open(SRC).convert("RGBA")
    # Trim fully transparent borders, then fit the character into the square
    # with a small, even margin so it is not clipped by the icon edge.
    bbox = im.getchannel("A").getbbox()
    if bbox:
        im = im.crop(bbox)
    inner = int(S * (1 - 2 * PAD))
    w, h = im.size
    scale = min(inner / w, inner / h)
    nw, nh = max(1, round(w * scale)), max(1, round(h * scale))
    resized = im.resize((nw, nh), Image.Resampling.LANCZOS)
    canvas = Image.new("RGBA", (S, S), (0, 0, 0, 0))
    canvas.alpha_composite(resized, ((S - nw) // 2, (S - nh) // 2))
    return canvas


def main():
    icon = build_master()

    assets = ROOT / "assets"
    assets.mkdir(exist_ok=True)
    icon.save(assets / "icon.png")
    icon.save(
        assets / "icon.ico",
        format="ICO",
        sizes=[(256, 256), (128, 128), (64, 64), (48, 48), (32, 32), (24, 24), (16, 16)],
    )

    static = ROOT / "static"
    static.mkdir(exist_ok=True)
    icon.resize((128, 128), Image.Resampling.LANCZOS).save(static / "brand.png")
    icon.resize((64, 64), Image.Resampling.LANCZOS).save(static / "favicon.png")
    print("icon written (avatar, transparent)")


if __name__ == "__main__":
    main()
