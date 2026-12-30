#!/usr/bin/env python3
"""Generate deterministic 1200x630 raster PNG social preview card for WASMtastic (WPS-05)."""

from __future__ import annotations

import pathlib

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "site" / "assets" / "og-wasmtastic.png"
OUT.parent.mkdir(parents=True, exist_ok=True)

W, H = 1200, 630
BG = (14, 15, 17)
SURFACE = (24, 26, 30)
BONE = (242, 239, 233)
ACID = (198, 255, 0)
ORANGE = (255, 92, 40)
DIM = (180, 176, 168)


def font(size: int, bold: bool = True, mono: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if mono:
        candidates = ["/System/Library/Fonts/Menlo.ttc", "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf"]
    else:
        candidates = [
            "/System/Library/Fonts/Supplemental/Arial Black.ttf" if bold else "/System/Library/Fonts/Helvetica.ttc",
            "/System/Library/Fonts/Helvetica.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
        ]
    for p in candidates:
        if pathlib.Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return ImageFont.load_default()


def main() -> None:
    img = Image.new("RGB", (W, H), BG)
    draw = ImageDraw.Draw(img)

    # Outer industrial frame
    draw.rectangle([24, 24, W - 24, H - 24], outline=BONE, width=3)

    # Subtle right-side cellular automaton motif (Rule 30)
    cols, rows = 42, 54
    cell = 10
    ox, oy = 730, 56
    state = [0] * cols
    state[cols // 2] = 1
    draw.rectangle([ox - 8, oy - 8, ox + cols * cell + 8, oy + rows * cell - 18], fill=SURFACE, outline=BONE, width=2)
    for r in range(rows - 2):
        for c in range(cols):
            if state[c]:
                col = ORANGE if r % 15 == 0 else (BONE if r > rows * 0.68 else ACID)
                draw.rectangle([ox + c * cell, oy + r * cell, ox + (c + 1) * cell - 2, oy + (r + 1) * cell - 2], fill=col)
        nxt = [0] * cols
        for c in range(cols):
            l = state[(c - 1) % cols]
            m = state[c]
            ri = state[(c + 1) % cols]
            nxt[c] = (30 >> ((l << 2) | (m << 1) | ri)) & 1
        state = nxt

    # Barcode wordmark
    bx, by = 64, 72
    bars = [(0, 10, ACID), (15, 5, BONE), (25, 14, ACID), (44, 5, BONE), (54, 10, ORANGE), (69, 5, BONE), (79, 18, ACID)]
    for x, bw, color in bars:
        draw.rectangle([bx + x, by, bx + x + bw, by + 44], fill=color)
    draw.text((bx + 114, by + 4), "WASM//TASTIC", fill=BONE, font=font(38, bold=True))

    # Headline
    draw.text((64, 174), "AI DESIGNS IT.", fill=BONE, font=font(68, bold=True))
    draw.rectangle([64, 266, 680, 352], fill=ACID)
    draw.text((78, 276), "YOUR BROWSER", fill=BG, font=font(62, bold=True))
    draw.rectangle([64, 360, 420, 444], fill=ACID)
    draw.text((78, 370), "RUNS IT.", fill=BG, font=font(62, bold=True))

    # Supporting copy
    draw.text((64, 480), "Build the automation once. Own it.", fill=BONE, font=font(24, bold=False))
    draw.text((64, 514), "Run it again whenever you need it.", fill=DIM, font=font(22, bold=False))
    draw.text((64, 560), "ELASTIC BANANA  /  PORTABLE COMPUTING LAB", fill=ACID, font=font(17, mono=True))

    img.save(OUT, format="PNG", optimize=True)
    print(f"Wrote {OUT} ({img.size[0]}x{img.size[1]}, {OUT.stat().st_size // 1024} KB)")


if __name__ == "__main__":
    main()
