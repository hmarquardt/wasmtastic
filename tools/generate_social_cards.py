#!/usr/bin/env python3
"""Generate deterministic 1200x630 raster PNG social preview cards (WPS-05).

Cards:
  - site/assets/og-wasmtastic.png   (Direction C — Pressing Plant portal)
  - site/assets/og-agentforge.png   (Direction B1 — Reconcile // Ledger broadsheet)
"""

from __future__ import annotations

import pathlib

from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
ASSETS = ROOT / "site" / "assets"
ASSETS.mkdir(parents=True, exist_ok=True)

W, H = 1200, 630
BG = (14, 15, 17)
SURFACE = (24, 26, 30)
BONE = (242, 239, 233)
ACID = (198, 255, 0)
ORANGE = (255, 92, 40)
DIM = (180, 176, 168)

PAPER = (251, 250, 245)
PAPER_ALT = (242, 244, 239)
FOREST = (27, 77, 46)
FOREST_DARK = (19, 56, 33)
INK = (22, 28, 23)
MUTED = (60, 72, 62)
RULE = (184, 194, 186)


def font(size: int, bold: bool = True, mono: bool = False) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    if mono:
        candidates = [
            "/System/Library/Fonts/Supplemental/Menlo.ttc",
            "/System/Library/Fonts/Menlo.ttc",
            "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
        ]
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


def serif(size: int, bold: bool = True) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "/System/Library/Fonts/Supplemental/Georgia Bold.ttf" if bold else "/System/Library/Fonts/Supplemental/Georgia.ttf",
        "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf" if bold else "/System/Library/Fonts/Supplemental/Times New Roman.ttf",
        "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
    ]
    for p in candidates:
        if pathlib.Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return font(size, bold=bold)


def generate_wasmtastic_card() -> None:
    out = ASSETS / "og-wasmtastic.png"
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

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")


def generate_agentforge_card() -> None:
    out = ASSETS / "og-agentforge.png"
    img = Image.new("RGB", (W, H), PAPER)
    draw = ImageDraw.Draw(img)

    # Broadsheet rules
    draw.rectangle([0, 0, W, 20], fill=FOREST)
    draw.rectangle([0, H - 20, W, H], fill=FOREST)
    draw.line([(40, 54), (W - 40, 54)], fill=FOREST, width=3)
    draw.line([(40, H - 104), (W - 40, H - 104)], fill=FOREST, width=3)

    # Masthead
    draw.text((44, 70), "WASM//TASTIC  ·  WT-001  ·  ALPHA", fill=FOREST, font=font(18, mono=True))
    draw.text((44, 110), "Reconcile // Ledger", fill=INK, font=serif(78, bold=True))
    draw.text((44, 206), "AGENTFORGE — LOCAL-FIRST FINANCIAL INSTRUMENT", fill=MUTED, font=font(20, mono=True))

    # Left copy
    draw.text((44, 272), "Build the workflow once.", fill=INK, font=serif(34, bold=True))
    draw.text((44, 318), "Own the portable .aflow.json.", fill=INK, font=serif(34, bold=True))
    draw.text((44, 374), "Replay monthly batches locally at $0.00 inference cost.", fill=MUTED, font=font(21, bold=False))

    specs = [
        ("ENGINE", "Fixed 4-stage pipeline · i64 WASM + JS parity"),
        ("PRIVACY", "Zero invoice / PO data uploaded"),
        ("AI AUTHORING", "Optional BYOK OpenRouter → .aflow.json"),
    ]
    y = 432
    for label, value in specs:
        draw.text((44, y), label, fill=FOREST, font=font(14, mono=True))
        draw.text((210, y - 2), value, fill=INK, font=font(18, bold=False))
        y += 30

    # Right ledger proof card
    bx, by, bw, bh = 760, 104, 396, 390
    draw.rectangle([bx, by, bx + bw, by + bh], fill=PAPER_ALT, outline=FOREST, width=2)
    draw.rectangle([bx, by, bx + bw, by + 38], fill=FOREST)
    draw.text((bx + 14, by + 10), "PROOF LEDGER  /  4 INVARIANTS", fill=PAPER, font=font(15, mono=True))
    rows = [
        ("Acme Supplies LLC", "MATCHED"),
        ("Northwind Freight", "+$1.50 VAR"),
        ("Oakridge Paper Co", "DUPLICATE"),
        ("Summit Hardware", "UNMATCHED"),
    ]
    ry = by + 58
    for vendor, status in rows:
        draw.text((bx + 16, ry), vendor, fill=INK, font=font(17, bold=False))
        draw.text((bx + 16, ry + 22), status, fill=FOREST if status == "MATCHED" else MUTED, font=font(14, mono=True))
        draw.line([(bx + 16, ry + 48), (bx + bw - 16, ry + 48)], fill=RULE, width=1)
        ry += 62
    draw.text((bx + 16, by + bh - 62), "0 B EXECUTION EGRESS", fill=FOREST, font=font(17, mono=True))
    draw.text((bx + 16, by + bh - 38), "$0.000000 REPEAT AI COST", fill=MUTED, font=font(15, mono=True))

    # Footer
    draw.text((44, H - 68), "ELASTIC BANANA  /  PORTABLE COMPUTING LAB", fill=FOREST, font=font(17, mono=True))
    draw.text((W - 430, H - 68), "wasmtastic.elasticbanana.com", fill=MUTED, font=font(15, mono=True))

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")


def main() -> None:
    generate_wasmtastic_card()
    generate_agentforge_card()


if __name__ == "__main__":
    main()
