#!/usr/bin/env python3
"""Generate deterministic 1200x630 raster PNG social preview cards (WPS-05).

Cards:
  - site/assets/og-wasmtastic.png   (Direction C — scientific instrumentation editorial portal)
  - site/assets/og-agentforge.png   (Direction B1 — Reconcile // Ledger broadsheet)
  - site/assets/og-localauditdesk.png (Direction D — Local Audit Desk)
  - site/assets/og-pixelfoundry.png (WT-003 — analog darkroom / print studio)
  - site/assets/og-constraintengine.png (WT-004 — vintage railway dispatch board)
  - site/assets/og-emergencelab.png (WT-005 — naturalist notebook & fluorescence microscopy)
  - site/assets/og-papersignal.png (WT-006 — parchment/indigo/vermilion archival document studio)
  - site/assets/og-flowfoundry.png (WT-007 — deep navy patchbay / industrial process-control diagram)
  - site/assets/og-terrascope.png (WT-008 — vintage survey map / scientific field atlas)
  - site/assets/og-mediafoundry.png (WT-009 — analog broadcast engineering / film-editing bench)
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

# Scientific-instrument editorial palette for the portal card
CHARCOAL = (27, 36, 32)
PHOSPHOR = (145, 201, 154)
SURFACE = (40, 53, 44)
IVORY = (232, 229, 217)
AMBER = (212, 163, 102)
COPPER = (199, 121, 87)
MUTED_DARK = (51, 64, 55)
LINE_DARK = (61, 75, 64)
LINE_LIGHT = (185, 179, 164)

# Local Audit Desk palette (midnight blue / desaturated cyan / warm amber)
LAD_BG = (7, 17, 26)
LAD_PANEL = (13, 29, 43)
LAD_PANEL_2 = (18, 40, 58)
LAD_INK = (230, 238, 244)
LAD_MUTED = (174, 194, 208)
LAD_CYAN = (126, 203, 216)
LAD_AMBER = (230, 180, 94)
LAD_LINE = (41, 70, 91)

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


def heading_font(size: int):
    candidates = [
        "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    ]
    for p in candidates:
        if pathlib.Path(p).exists():
            try:
                return ImageFont.truetype(p, size)
            except Exception:
                pass
    return font(size, bold=True)


def generate_wasmtastic_card() -> None:
    out = ASSETS / "og-wasmtastic.png"
    img = Image.new("RGB", (W, H), IVORY)
    draw = ImageDraw.Draw(img)

    # Editorial scientific-instrument layout on warm ivory
    draw.rectangle([0, 0, W, 14], fill=CHARCOAL)
    draw.rectangle([0, H - 14, W, H], fill=CHARCOAL)

    # Top masthead line
    draw.text((64, 52), "WASM//TASTIC  ·  Public alpha", fill=CHARCOAL, font=font(17, mono=True))
    draw.line([(64, 86), (700, 86)], fill=COPPER, width=2)

    # Headline in clean editorial sans (no solid phosphor block)
    draw.text((64, 128), "AI designs it.", fill=CHARCOAL, font=heading_font(74))
    draw.text((64, 218), "Your browser", fill=CHARCOAL, font=heading_font(74))
    draw.text((64, 308), "runs it.", fill=CHARCOAL, font=heading_font(74))

    # Supporting copy
    draw.text((64, 424), "Build the automation once. Own it.", fill=MUTED_DARK, font=font(25, bold=False))
    draw.text((64, 462), "Run it again whenever you need it.", fill=MUTED_DARK, font=font(23, bold=False))
    draw.line([(64, 522), (700, 522)], fill=LINE_LIGHT, width=1)
    draw.text((64, 542), "ELASTIC BANANA  /  PORTABLE COMPUTING LAB", fill=CHARCOAL, font=font(15, mono=True))

    # Right: CRT instrument panel with automaton readout (no glow/scanlines)
    px, py, pw, ph = 744, 62, 392, 500
    draw.rectangle([px, py, px + pw, py + ph], fill=CHARCOAL, outline=LINE_DARK, width=2)
    draw.rectangle([px, py, px + pw, py + 38], fill=SURFACE)
    draw.line([(px, py + 38), (px + pw, py + 38)], fill=LINE_DARK, width=1)
    draw.text((px + 14, py + 10), "Cellular automaton", fill=PHOSPHOR, font=font(13, mono=True))
    draw.text((px + 250, py + 10), "Rule 110", fill=PHOSPHOR, font=font(13, mono=True))

    cols, rows = 34, 34
    cell = 10
    ox, oy = px + 26, py + 62
    state = [0] * cols
    state[cols // 3] = 1
    state[(cols * 2) // 3] = 1
    for r in range(rows):
        for c in range(cols):
            if state[c]:
                if r % 16 == 0:
                    color = COPPER
                elif r % 23 == 0:
                    color = AMBER
                elif r > rows * 0.72:
                    color = IVORY
                else:
                    color = PHOSPHOR
                draw.rectangle(
                    [ox + c * cell, oy + r * cell, ox + (c + 1) * cell - 2, oy + (r + 1) * cell - 2],
                    fill=color,
                )
        nxt = [0] * cols
        for c in range(cols):
            l = state[(c - 1) % cols]
            m = state[c]
            ri = state[(c + 1) % cols]
            nxt[c] = (110 >> ((l << 2) | (m << 1) | ri)) & 1
        state = nxt

    draw.line([(px, py + ph - 42), (px + pw, py + ph - 42)], fill=LINE_DARK, width=1)
    draw.text((px + 14, py + ph - 29), "44-byte WASM probe  ·  0 B net", fill=PHOSPHOR, font=font(13, mono=True))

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


def generate_local_audit_card() -> None:
    out = ASSETS / "og-localauditdesk.png"
    img = Image.new("RGB", (W, H), LAD_BG)
    draw = ImageDraw.Draw(img)

    # Instrument frame
    draw.rectangle([28, 28, W - 28, H - 28], outline=LAD_LINE, width=2)
    draw.rectangle([28, 28, W - 28, 70], fill=LAD_PANEL)
    draw.text((52, 42), "WASM//TASTIC  ·  WT-002  ·  Public alpha", fill=LAD_CYAN, font=font(15, mono=True))
    draw.text((W - 300, 42), "0 B DATA UPLOADED", fill=LAD_AMBER, font=font(15, mono=True))

    # Headline
    draw.text((56, 122), "Local Audit Desk", fill=LAD_INK, font=heading_font(72))
    draw.text((56, 220), "Describe the analysis.", fill=LAD_INK, font=heading_font(32))
    draw.text((56, 262), "Generate the SQL.", fill=LAD_CYAN, font=heading_font(32))
    draw.text((56, 304), "Own the workflow.", fill=LAD_CYAN, font=heading_font(32))
    draw.text((56, 368), "Run it against fresh business data whenever you need it.", fill=LAD_MUTED, font=font(22, bold=False))

    # Technical readout chips
    tag_rows = [["DuckDB-Wasm", "CSV · JSON · Parquet"], ["Isolated Worker", "Portable SQL workflows"]]
    for row_i, tags in enumerate(tag_rows):
        x = 56
        y = 424 + row_i * 42
        for tag in tags:
            tw = draw.textlength(tag, font=font(14, mono=True))
            draw.rectangle([x, y, x + tw + 20, y + 30], outline=LAD_LINE, width=1, fill=LAD_PANEL)
            draw.text((x + 10, y + 8), tag, fill=LAD_MUTED, font=font(14, mono=True))
            x += tw + 28
    draw.line([(56, 540), (690, 540)], fill=LAD_LINE, width=2)
    draw.text((56, 564), "ELASTIC BANANA  /  LOCAL-FIRST DATA WORKBENCH", fill=LAD_AMBER, font=font(14, mono=True))

    # Right instrument panel: synthetic result table + bar chart
    px, py, pw, ph = 738, 92, 398, 452
    draw.rectangle([px, py, px + pw, py + ph], fill=LAD_PANEL, outline=LAD_LINE, width=2)
    draw.rectangle([px, py, px + pw, py + 34], fill=LAD_PANEL_2)
    draw.text((px + 14, py + 9), "QUERY RESULT  ·  LOCAL", fill=LAD_CYAN, font=font(13, mono=True))
    cols = ["REGION", "REVENUE", "MARGIN"]
    col_x = [px + 16, px + 150, px + 292]
    for i, label in enumerate(cols):
        draw.text((col_x[i], py + 52), label, fill=LAD_MUTED, font=font(12, mono=True))
    rows = [("Central", "42,180", "31.4%"), ("East", "36,940", "28.2%"), ("West", "29,310", "24.8%")]
    for idx, (reg, rev, mar) in enumerate(rows):
        y = py + 84 + idx * 42
        draw.line([(px + 14, y - 8), (px + pw - 14, y - 8)], fill=LAD_LINE, width=1)
        draw.text((col_x[0], y), reg, fill=LAD_INK, font=font(17, bold=False))
        draw.text((col_x[1], y), rev, fill=LAD_INK, font=font(16, mono=True))
        draw.text((col_x[2], y), mar, fill=LAD_CYAN, font=font(16, mono=True))

    # Bar visualization
    base_y = py + 366
    max_h = 160
    bars = [(0.92, LAD_CYAN), (0.78, LAD_CYAN), (0.60, LAD_AMBER), (0.46, LAD_CYAN), (0.34, LAD_CYAN), (0.24, LAD_AMBER)]
    bx = px + 22
    for idx, (frac, color) in enumerate(bars):
        h = int(max_h * frac)
        x0 = bx + idx * 58
        draw.rectangle([x0, base_y - h, x0 + 38, base_y], fill=color)
    draw.line([(px + 14, base_y), (px + pw - 14, base_y)], fill=LAD_LINE, width=2)
    draw.text((px + 14, py + ph - 28), "STATIC SYNTHETIC DEMO  ·  LOCAL QUERY ENGINE", fill=LAD_MUTED, font=font(12, mono=True))

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")


def generate_pixel_foundry_card() -> None:
    out = ASSETS / "og-pixelfoundry.png"
    pf_black = (26, 23, 20)
    pf_panel = (36, 32, 27)
    pf_cream = (241, 233, 218)
    pf_sheet = (248, 243, 232)
    pf_paper = (231, 220, 200)
    pf_ink = (42, 35, 28)
    pf_muted = (124, 106, 84)
    pf_oxide = (163, 59, 42)
    pf_brass = (176, 141, 87)
    pf_brass_light = (216, 181, 126)
    pf_line = (58, 51, 43)

    img = Image.new("RGB", (W, H), pf_black)
    draw = ImageDraw.Draw(img)

    # Masthead strip
    draw.rectangle([0, 0, W, 10], fill=pf_oxide)
    draw.text((52, 42), "WASM//TASTIC  ·  WT-003  ·  PUBLIC ALPHA", fill=pf_brass_light, font=font(15, mono=True))
    draw.text((W - 340, 42), "IMAGE // BATCH STUDIO", fill=pf_brass_light, font=font(15, mono=True))

    # Headline
    draw.text((50, 88), "Pixel", fill=pf_cream, font=serif(104, bold=True))
    draw.text((50, 196), "Foundry", fill=pf_cream, font=serif(104, bold=True))
    draw.line([(52, 322), (600, 322)], fill=pf_brass, width=2)
    draw.text((52, 342), "Build a recipe once.", fill=pf_cream, font=serif(31, bold=True))
    draw.text((52, 382), "Process hundreds locally.", fill=pf_cream, font=serif(31, bold=True))
    draw.text((52, 430), "Photon WASM filters + native decode, geometry,", fill=(214, 201, 180), font=font(20, bold=False))
    draw.text((52, 458), "watermarks and export. Zero image uploads.", fill=(214, 201, 180), font=font(20, bold=False))

    # Instrument chips
    chips = ["PHOTON 0.3.3 WASM", "0 B IMAGE EGRESS", "PORTABLE JSON RECIPES"]
    x = 52
    for chip in chips:
        tw = draw.textlength(chip, font=font(13, mono=True))
        draw.rectangle([x, 502, x + tw + 20, 532], fill=pf_panel, outline=pf_line, width=1)
        draw.text((x + 10, 510), chip, fill=pf_brass_light, font=font(13, mono=True))
        x += tw + 28
    draw.line([(52, 562), (700, 562)], fill=pf_line, width=2)
    draw.text((52, 578), "ELASTIC BANANA  /  DARKROOM & PRINT STUDIO", fill=pf_brass, font=font(14, mono=True))

    # Right contact sheet
    sx, sy, sw, sh = 742, 76, 408, 502
    draw.rectangle([sx, sy, sx + sw, sy + sh], fill=pf_sheet, outline=pf_cream, width=2)
    draw.rectangle([sx, sy, sx + sw, sy + 36], fill=pf_paper)
    draw.text((sx + 14, sy + 9), "CONTACT SHEET  /  RECIPE 01", fill=pf_ink, font=font(13, mono=True))
    draw.text((sx + sw - 96, sy + 9), "10 FRAMES", fill=pf_oxide, font=font(13, mono=True))

    frames = [
        ("STUDIO PRODUCT", "1200×900 · JPG", (203, 183, 148), "bottle"),
        ("GALLERY LANDSCAPE", "1600×1067 · JPG", (181, 158, 128), "hills"),
        ("PORTRAIT CARD", "900×1200 · PNG", (236, 224, 202), "card"),
        ("LIFESTYLE", "800×800 · WEBP", (42, 50, 46), "bars"),
        ("EXIF ROTATION 6", "640×420 · JPG", (214, 192, 160), "rotate"),
        ("OUTPUT WEBP · Q82", "64% SMALLER", (176, 141, 87), "check"),
    ]
    fw, fh = 120, 130
    for i, (label, meta, base, kind) in enumerate(frames):
        col = i % 3
        row = i // 3
        fx = sx + 14 + col * (fw + 15)
        fy = sy + 54 + row * (fh + 58)
        # thumb well
        draw.rectangle([fx, fy, fx + fw, fy + fh - 34], fill=base, outline=pf_line, width=1)
        cx = fx + fw // 2
        cy = fy + (fh - 34) // 2
        if kind == "bottle":
            draw.rectangle([cx - 10, cy - 26, cx + 10, cy + 36], fill=(42, 60, 48))
            draw.rectangle([cx - 4, cy - 36, cx + 4, cy - 26], fill=(42, 60, 48))
            draw.rectangle([cx - 6, cy - 40, cx + 6, cy - 34], fill=pf_brass)
            draw.rectangle([cx - 13, cy - 12, cx + 13, cy + 10], fill=(226, 210, 176))
        elif kind == "hills":
            draw.ellipse([fx + 76, fy + 12, fx + 98, fy + 34], fill=(239, 205, 156))
            draw.polygon([(fx, fy + 80), (fx + 40, fy + 44), (fx + 80, fy + 70), (fx + fw, fy + 38), (fx + fw, fy + 96), (fx, fy + 96)], fill=(88, 76, 67))
            draw.polygon([(fx, fy + 92), (fx + 52, fy + 62), (fx + 100, fy + 86), (fx + fw, fy + 70), (fx + fw, fy + 96), (fx, fy + 96)], fill=(42, 48, 42))
        elif kind == "card":
            draw.rounded_rectangle([fx + 22, fy + 8, fx + fw - 22, fy + 86], radius=6, fill=(236, 224, 202), outline=pf_oxide, width=2)
            draw.ellipse([cx - 16, cy - 26, cx + 16, cy + 6], fill=pf_brass)
            draw.polygon([(cx - 24, cy + 28), (cx, cy + 2), (cx + 24, cy + 28)], fill=(42, 49, 42))
        elif kind == "bars":
            for j in range(4):
                draw.rectangle([fx + 20 + j * 22, fy + 20 + (j % 2) * 12, fx + 36 + j * 22, fy + 82], fill=[pf_oxide, pf_brass, pf_cream, pf_cream][j])
        elif kind == "rotate":
            draw.rectangle([fx + 18, fy + 30, fx + 102, fy + 68], fill=(200, 140, 90), outline=(34, 27, 21), width=2)
            draw.rectangle([fx + 28, fy + 40, fx + 62, fy + 58], fill=pf_oxide)
            draw.arc([fx + 74, fy + 12, fx + 106, fy + 44], 200, 80, fill=pf_oxide, width=3)
        elif kind == "check":
            draw.rectangle([fx + 16, fy + 10, fx + fw - 16, fy + 86], fill=(214, 195, 163), outline=pf_line, width=1)
            draw.line([(fx + 36, fy + 46), (fx + 54, fy + 64), (fx + 86, fy + 28)], fill=(47, 93, 69), width=5)

        draw.text((fx, fy + fh - 28), label, fill=pf_ink, font=font(10, mono=True))
        draw.text((fx, fy + fh - 15), meta, fill=pf_muted, font=font(9, mono=True))

    draw.text((sx + 14, sy + sh - 26), "SYNTHETIC DEMO FRAMES  ·  0 B UPLOADED", fill=pf_muted, font=font(11, mono=True))

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")


def generate_constraint_engine_card() -> None:
    out = ASSETS / "og-constraintengine.png"
    ivory = (243, 236, 220)
    paper = (250, 245, 233)
    paper2 = (233, 223, 204)
    slate = (45, 58, 64)
    slate_deep = (31, 41, 46)
    slate_soft = (76, 91, 98)
    oxblood = (120, 44, 37)
    amber = (210, 138, 31)
    amber_pale = (242, 216, 164)
    ok = (47, 96, 72)

    img = Image.new("RGB", (W, H), ivory)
    draw = ImageDraw.Draw(img)

    # Top and bottom slate bands
    draw.rectangle([0, 0, W, 12], fill=amber)
    draw.rectangle([0, 12, W, 54], fill=slate_deep)
    draw.rectangle([0, H - 16, W, H], fill=slate_deep)
    draw.text((44, 24), "WASM//TASTIC  ·  WT-004  ·  PUBLIC ALPHA", fill=amber_pale, font=font(15, mono=True))
    draw.text((W - 380, 24), "SCHEDULE // SOLVER", fill=amber_pale, font=font(15, mono=True))

    # Left headline
    def display(size: int):
        candidates = [
            "/System/Library/Fonts/Supplemental/DIN Condensed Bold.ttf",
            "/System/Library/Fonts/Supplemental/Arial Narrow Bold.ttf",
            "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
        ]
        for c in candidates:
            if pathlib.Path(c).exists():
                try:
                    return ImageFont.truetype(c, size)
                except Exception:
                    pass
        return heading_font(size)

    draw.text((44, 82), "CONSTRAINT", fill=slate_deep, font=display(92))
    draw.text((44, 158), "ENGINE", fill=oxblood, font=display(92))
    draw.line([(46, 258), (680, 258)], fill=amber, width=3)
    draw.text((46, 278), "Hard rules. Soft preferences. Proven answers.", fill=slate_deep, font=font(24, bold=True))
    draw.text((46, 318), "Z3 5.5.0 compiled to WebAssembly in an isolated worker.", fill=slate_soft, font=font(20, bold=False))
    draw.text((46, 348), "Feasible, proven optimal, infeasible or timed-out — never mislabeled.", fill=slate_soft, font=font(20, bold=False))
    draw.text((46, 378), "Conflict explanations from solver unsat cores. Portable JSON models.", fill=slate_soft, font=font(20, bold=False))

    # Feature chips
    chips = [("0 B UPLOADED", slate, ivory), ("UNSAT CORE EXPLANATIONS", oxblood, ivory), ("PROVEN vs FEASIBLE", slate, amber_pale), ("5–50 EMPLOYEES", paper2, slate_deep)]
    x = 46
    for label, bg, fg in chips:
        tw = draw.textlength(label, font=font(12, mono=True))
        draw.rectangle([x, 430, x + tw + 20, 462], fill=bg, outline=slate if bg != oxblood else oxblood)
        if bg == paper2:
            draw.rectangle([x, 430, x + tw + 20, 462], outline=slate, width=1)
        draw.text((x + 10, 439), label, fill=fg, font=font(12, mono=True))
        x += tw + 28
    draw.line([(46, 512), (700, 512)], fill=slate, width=2)
    draw.text((46, 530), "WARM IVORY · INDUSTRIAL SLATE · OXBLOOD · SIGNAL AMBER", fill=slate_soft, font=font(13, mono=True))
    draw.text((46, 572), "ELASTIC BANANA  /  OPERATIONS RESEARCH WORKBENCH", fill=oxblood, font=font(15, mono=True))

    # Right dispatch board timetable
    bx, by, bw, bh = 762, 78, 394, 486
    draw.rectangle([bx, by, bx + bw, by + bh], fill=paper, outline=slate, width=3)
    draw.rectangle([bx, by, bx + bw, by + 38], fill=slate_deep)
    draw.text((bx + 12, by + 11), "WEEKLY ROSTER  /  DISPATCH BOARD", fill=paper, font=font(13, mono=True))
    draw.ellipse([bx + bw - 26, by + 12, bx + bw - 12, by + 26], fill=amber)

    days = ["MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN"]
    col_w = 50
    ox = bx + 12
    oy = by + 50
    for i, d in enumerate(days):
        cx = ox + i * col_w
        draw.rectangle([cx, oy, cx + col_w - 6, oy + 26], fill=slate)
        draw.text((cx + 5, oy + 7), d, fill=paper, font=font(11, mono=True))
    # schedule blocks
    blocks = [
        (0, 0, "OPEN", ok, "Maya"), (0, 1, "CLOSE", ok, "Leo"),
        (1, 0, "OPEN", ok, "Jonas"), (1, 1, "CLOSE", ok, "Nora"),
        (2, 0, "OPEN", ok, "Priya"), (2, 1, "CLOSE", ok, "Omar"),
        (3, 0, "OPEN", ok, "Tessa"), (3, 1, "CLOSE", ok, "Maya"),
        (4, 0, "OPEN", oxblood, "SHORT"), (4, 1, "CLOSE", oxblood, "SHORT"),
        (5, 0, "OPEN", ok, "Jonas"), (5, 1, "CLOSE", ok, "Sam"),
        (6, 0, "OPEN", ok, "Priya"), (6, 1, "CLOSE", ok, "Leo"),
    ]
    for day_i, row_i, label, color, who in blocks:
        x = ox + day_i * col_w
        y = oy + 36 + row_i * 132
        draw.rectangle([x, y, x + col_w - 6, y + 118], fill=paper2, outline=(200, 188, 162))
        draw.rectangle([x, y, x + col_w - 6, y + 20], fill=color)
        draw.text((x + 4, y + 4), label, fill=paper, font=font(9, mono=True))
        draw.text((x + 4, y + 28), who, fill=slate_deep, font=font(9, bold=True))
        draw.rectangle([x + 4, y + 48, x + col_w - 10, y + 56], fill=color if color == oxblood else ok)
        draw.rectangle([x + 4, y + 62, x + col_w - 10, y + 70], fill=color if color == oxblood else ok)
        draw.text((x + 4, y + 82), "2/2" if color != oxblood else "2/3", fill=slate_soft, font=font(8, mono=True))

    # Conflict callout inside board
    cy = by + bh - 98
    draw.rectangle([bx + 12, cy, bx + bw - 12, cy + 74], fill=(246, 231, 225), outline=oxblood, width=2)
    draw.rectangle([bx + 12, cy, bx + 18, cy + 74], fill=oxblood)
    draw.text((bx + 28, cy + 10), "HARD CONFLICT  ·  FRIDAY CLOSING", fill=oxblood, font=font(12, mono=True))
    draw.text((bx + 28, cy + 30), "Requires 3 qualified employees,", fill=slate_deep, font=font(15, bold=True))
    draw.text((bx + 28, cy + 50), "but only 2 are available.", fill=slate_deep, font=font(15, bold=True))
    draw.text((bx + bw - 80, cy + 12), "UNSAT", fill=oxblood, font=font(10, mono=True))

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")


def generate_emergence_lab_card() -> None:
    out = ASSETS / "og-emergencelab.png"
    paper = (242, 234, 217)
    paper_light = (251, 247, 238)
    ink = (28, 38, 37)
    soft = (56, 70, 66)
    muted = (92, 104, 98)
    teal = (47, 224, 194)
    teal_ink = (12, 116, 102)
    violet = (167, 139, 250)
    amber = (244, 184, 96)
    coral = (255, 122, 107)
    coral_ink = (178, 60, 46)
    charcoal = (12, 19, 20)
    rule = (201, 188, 165)

    img = Image.new("RGB", (W, H), paper)
    draw = ImageDraw.Draw(img)

    # Top and bottom dark editorial strips
    draw.rectangle([0, 0, W, 46], fill=charcoal)
    draw.text((44, 15), "WASM//TASTIC  ·  FIELD NOTEBOOK 05  ·  PUBLIC ALPHA", fill=teal, font=font(14, mono=True))
    draw.text((W - 330, 15), "SCIENCE & CREATIVE COMPUTING", fill=(242, 234, 217), font=font(14, mono=True))
    draw.rectangle([0, H - 14, W, H], fill=charcoal)

    # Left: naturalist title and notes
    draw.text((52, 70), "WT-005  /  SYNTHETIC ECOLOGY", fill=teal_ink, font=font(14, mono=True))
    title_font = serif(86, bold=True)
    draw.text((46, 110), "Emergence", fill=ink, font=title_font)
    title_w = draw.textlength("Emergence", font=title_font)
    italic_candidates = ["/System/Library/Fonts/Supplemental/Georgia Italic.ttf", "/System/Library/Fonts/Supplemental/Times New Roman Italic.ttf"]
    lab_font = None
    for cand in italic_candidates:
        if pathlib.Path(cand).exists():
            try:
                lab_font = ImageFont.truetype(cand, 86)
                break
            except Exception:
                pass
    draw.text((46 + title_w + 18, 114), "Lab", fill=coral_ink, font=lab_font or title_font)
    draw.line([(52, 250), (704, 250)], fill=rule, width=2)
    draw.text((52, 272), "A living artificial-life notebook.", fill=ink, font=serif(34, bold=True))
    draw.text((52, 318), "Organisms compete for regenerating food, reproduce with", fill=soft, font=font(21, bold=False))
    draw.text((52, 348), "inherited traits and leave emergent ecologies behind.", fill=soft, font=font(21, bold=False))
    draw.text((52, 390), "Rust/WASM fixed-step core · seeded deterministic replay", fill=teal_ink, font=font(19, bold=True))
    draw.text((52, 418), "Lineages · bottlenecks · real-time field measurements", fill=muted, font=font(18, bold=False))

    chips = [("RUST → WASM", ink, teal), ("SEEDED REPLAY", ink, amber), ("0 B UPLOADED", teal_ink, paper_light), ("5 SCENARIOS", coral_ink, paper_light)]
    x = 52
    for label, color, bg in chips:
        tw = draw.textlength(label, font=font(12, mono=True))
        draw.rectangle([x, 466, x + tw + 22, 498], fill=ink if bg != paper_light else paper_light, outline=color if bg == paper_light else ink)
        draw.text((x + 11, 475), label, fill=bg if bg != paper_light else color, font=font(12, mono=True))
        x += tw + 32
    draw.text((52, 534), "Simplified mechanistic model — not validated biological evolution.", fill=muted, font=font(15, bold=False))
    draw.line([(52, 570), (704, 570)], fill=rule, width=1)
    draw.text((52, 584), "ELASTIC BANANA  /  BROWSER-NATIVE COMPUTING LAB", fill=ink, font=font(14, mono=True))

    # Right: dark fluorescence microscopy field
    px, py, pw, ph = 754, 70, 402, 500
    draw.rectangle([px, py, px + pw, py + ph], fill=charcoal, outline=(40, 56, 56), width=2)
    # faint graticule
    for i in range(1, 8):
        gx = px + int(pw * i / 8)
        gy = py + int(ph * i / 8)
        draw.line([(gx, py + 36), (gx, py + ph)], fill=(24, 36, 37), width=1)
        draw.line([(px, gy), (px + pw, gy)], fill=(24, 36, 37), width=1)
    draw.rectangle([px, py, px + pw, py + 36], fill=(18, 27, 28))
    draw.text((px + 12, py + 11), "LIVE FIELD  /  2D MICROSCOPY", fill=teal, font=font(13, mono=True))
    draw.ellipse([px + pw - 26, py + 12, px + pw - 12, py + 26], fill=coral)

    # Food substrate blobs (soft amber/olive glows)
    import random
    rnd = random.Random(505)
    for _ in range(42):
        bx = px + 18 + rnd.random() * (pw - 36)
        by = py + 54 + rnd.random() * (ph - 110)
        r = 8 + rnd.random() * 28
        col = (int(40 + rnd.random() * 65), int(44 + rnd.random() * 48), 24)
        draw.ellipse([bx - r, by - r, bx + r, by + r], fill=col)

    # Helpers for translucent fluorescence blobs (simulate glow with concentric circles)
    palette = [teal, violet, amber, coral, (125, 211, 252), (240, 171, 252), (190, 242, 100)]
    for _ in range(180):
        ox = px + 16 + rnd.random() * (pw - 32)
        oy = py + 48 + rnd.random() * (ph - 100)
        r = 2.0 + rnd.random() * 2.8
        col = palette[int(rnd.random() * len(palette))]
        # halo
        for hr, mix in ((r * 3.1, 0.18), (r * 2.1, 0.32)):
            hc = tuple(int(charcoal[i] * (1 - mix) + col[i] * mix) for i in range(3))
            rr = hr
            draw.ellipse([ox - rr, oy - rr, ox + rr, oy + rr], fill=hc)
        draw.ellipse([ox - r, oy - r, ox + r, oy + r], fill=col)
        draw.ellipse([ox - r * 0.35, oy - r * 0.35, ox + r * 0.25, oy + r * 0.25], fill=(246, 255, 248))
    # selected organism ring
    sx, sy = px + 270, py + 280
    draw.ellipse([sx - 16, sy - 16, sx + 16, sy + 16], outline=(255, 247, 230), width=2)
    draw.ellipse([sx - 45, sy - 45, sx + 45, sy + 45], outline=(244, 184, 96), width=1)
    draw.text((px + 14, py + ph - 28), "pop 412 · food 58% · lineages 38", fill=(207, 216, 210), font=font(11, mono=True))
    draw.text((px + 14, py + ph - 46), "● LIVE   drag pan · zoom · inspect", fill=teal, font=font(11, mono=True))

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")


def generate_paper_signal_card() -> None:
    out = ASSETS / "og-papersignal.png"
    parchment = (241, 231, 214)
    paper = (251, 245, 233)
    paper_deep = (229, 216, 194)
    stone = (185, 173, 153)
    rule = (201, 187, 164)
    ink = (30, 39, 56)
    soft = (57, 66, 86)
    indigo = (38, 58, 99)
    indigo_deep = (26, 42, 74)
    vermilion = (178, 58, 43)
    vermilion_deep = (139, 42, 32)
    gold = (199, 148, 61)

    img = Image.new("RGB", (W, H), parchment)
    draw = ImageDraw.Draw(img)
    # subtle ruled paper lines
    for y in range(76, H - 20, 34):
        draw.line([(0, y), (W, y)], fill=(233, 223, 205), width=1)

    draw.rectangle([0, 0, W, 46], fill=indigo_deep)
    draw.text((44, 15), "WASM//TASTIC  ·  ARCHIVAL DOCUMENT STUDIO 06  ·  PUBLIC ALPHA", fill=(247, 240, 227), font=font(14, mono=True))
    draw.text((W - 290, 15), "SMALL-BUSINESS AUTOMATION", fill=(199, 148, 61), font=font(14, mono=True))
    draw.rectangle([0, H - 14, W, H], fill=vermilion)

    # Left editorial block
    draw.text((52, 74), "WT-006  /  DOCUMENT INTELLIGENCE", fill=vermilion_deep, font=font(14, mono=True))
    title_font = serif(82, bold=True)
    draw.text((46, 108), "Paper", fill=ink, font=title_font)
    title_w = draw.textlength("Paper", font=title_font)
    italic_candidates = ["/System/Library/Fonts/Supplemental/Georgia Italic.ttf", "/System/Library/Fonts/Supplemental/Times New Roman Italic.ttf"]
    italic_font = None
    for cand in italic_candidates:
        if pathlib.Path(cand).exists():
            try:
                italic_font = ImageFont.truetype(cand, 82)
                break
            except Exception:
                pass
    draw.text((46 + title_w + 18, 112), "Signal", fill=indigo, font=italic_font or title_font)
    draw.line([(52, 232), (676, 232)], fill=ink, width=2)
    draw.text((52, 254), "Local document intelligence.", fill=ink, font=serif(34, bold=True))
    draw.text((52, 300), "Read PDFs and scans in the browser with local ONNX", fill=soft, font=font(20, bold=False))
    draw.text((52, 328), "OCR, transparent model-plus-rule classification,", fill=soft, font=font(20, bold=False))
    draw.text((52, 356), "source-backed fields and verified flattened redactions.", fill=soft, font=font(20, bold=False))
    draw.text((52, 396), "ONNX Runtime Web 1.22 · PP-OCRv5 mobile · PDF.js", fill=indigo_deep, font=font(18, bold=True))
    draw.text((52, 422), "Zero document uploads · source evidence review · 0 paid AI calls", fill=(79, 69, 55), font=font(16, bold=False))

    chips = [("LOCAL OCR", indigo_deep), ("0 B UPLOADED", vermilion_deep), ("FLATTENED REDACTION", ink), ("11 SYNTHETIC DOCS", (79, 69, 55))]
    x = 52
    for label, color in chips:
        tw = draw.textlength(label, font=font(11, mono=True))
        draw.rectangle([x, 468, x + tw + 20, 498], fill=paper, outline=color, width=1)
        draw.text((x + 10, 476), label, fill=color, font=font(11, mono=True))
        x += tw + 28
    draw.line([(52, 536), (676, 536)], fill=rule, width=1)
    draw.text((52, 550), "Public alpha · synthetic corpus only · experimental BYOK recipe drafting", fill=(79, 69, 55), font=font(14, bold=False))
    draw.text((52, 578), "ELASTIC BANANA  /  BROWSER-NATIVE COMPUTING LAB", fill=ink, font=font(13, mono=True))

    # Right: stacked archive document sheets with OCR boxes and redactions
    sx, sy, sw, sh = 742, 70, 410, 492
    draw.rectangle([sx + 14, sy + 14, sx + sw + 14, sy + sh + 14], fill=paper_deep, outline=rule)
    draw.rectangle([sx, sy, sx + sw, sy + sh], fill=paper, outline=indigo_deep, width=2)
    draw.rectangle([sx, sy, sx + sw, sy + 34], fill=indigo_deep)
    draw.text((sx + 14, sy + 10), "DOCUMENT  /  LOCAL WORKER", fill=(247, 240, 227), font=font(12, mono=True))
    draw.text((sx + 16, sy + 48), "NORTHWIND PAPER CO.", fill=ink, font=serif(20, bold=True))
    draw.text((sx + 16, sy + 76), "billing@northwind-paper.example", fill=(79, 69, 55), font=font(12, mono=False))
    draw.line([(sx + 16, sy + 98), (sx + sw - 16, sy + 98)], fill=rule, width=1)
    draw.text((sx + 16, sy + 108), "INVOICE", fill=vermilion_deep, font=serif(27, bold=True))
    rows = [
        ("Invoice No: INV-2026-0142", True),
        ("Invoice Date: 2026-03-14", True),
        ("Purchase Order: PO-2026-0099", True),
        ("Subtotal: 1250.00", True),
        ("Tax: 100.00", False),
        ("Total: 1350.00", True),
        ("Currency: USD", True),
    ]
    ry = sy + 152
    for text, boxed in rows:
        if boxed:
            draw.rectangle([sx + 10, ry - 3, sx + sw - 46, ry + 20], outline=indigo, width=1)
        draw.text((sx + 16, ry), text, fill=ink, font=font(13, mono=False))
        ry += 31
    draw.rectangle([sx + 10, ry + 4, sx + sw - 16, ry + 26], fill=(246, 239, 226), outline=rule)
    draw.text((sx + 16, ry + 8), "OCR 14 lines · confidence 0.97", fill=(79, 69, 55), font=font(11, mono=True))
    # redaction list preview with black boxes
    ry += 44
    draw.line([(sx + 16, ry), (sx + sw - 16, ry)], fill=rule, width=1)
    draw.text((sx + 16, ry + 8), "SENSITIVE SPANS  /  REDACTED", fill=vermilion_deep, font=font(11, mono=True))
    spans = [("email", 92), ("phone", 72), ("card", 128)]
    x0 = sx + 16
    yy = ry + 32
    for label, width in spans:
        draw.text((x0, yy + 3), label, fill=(79, 69, 55), font=font(10, mono=True))
        draw.rectangle([x0 + 54, yy, x0 + 54 + width, yy + 18], fill=(12, 12, 12))
        draw.rectangle([x0 + 54, yy, x0 + 54 + width, yy + 18], outline=vermilion, width=1)
        yy += 28
    # stamp
    draw.rectangle([sx + sw - 138, sy + sh - 88, sx + sw - 18, sy + sh - 36], fill=paper, outline=vermilion, width=3)
    draw.text((sx + sw - 128, sy + sh - 80), "FLATTENED", fill=vermilion_deep, font=font(15, mono=True))
    draw.text((sx + sw - 128, sy + sh - 58), "NO TEXT LAYER", fill=vermilion_deep, font=font(10, mono=True))
    draw.text((sx + 16, sy + sh - 28), "OCR overlay · redaction review · verified export", fill=(79, 69, 55), font=font(11, mono=True))

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")



def generate_flow_foundry_card() -> None:
    out = ASSETS / "og-flowfoundry.png"
    navy = (7, 19, 31)
    panel = (15, 34, 53)
    panel2 = (18, 42, 64)
    rule = (43, 72, 98)
    ink = (238, 242, 244)
    soft = (211, 219, 225)
    muted = (174, 186, 198)
    amber = (231, 180, 93)
    amber_ink = (28, 19, 3)
    teal = (100, 185, 168)
    red = (221, 128, 104)
    blue = (127, 169, 201)
    violet = (184, 165, 214)
    green = (143, 188, 124)

    img = Image.new("RGB", (W, H), navy)
    draw = ImageDraw.Draw(img)
    for x in range(0, W, 40):
        draw.line([(x, 0), (x, H)], fill=(14, 34, 52), width=1)
    for y in range(0, H, 40):
        draw.line([(0, y), (W, y)], fill=(14, 34, 52), width=1)
    draw.rectangle([0, 0, W, 44], fill=(26, 42, 74))
    draw.rectangle([0, 0, 12, 44], fill=amber)
    draw.text((42, 14), "WASM//TASTIC  ·  PATCHBAY 07  ·  GENERALIZED AGENT FRAMEWORK", fill=ink, font=font(13, mono=True))
    draw.text((W - 250, 14), "PUBLIC ALPHA  ·  WT-007", fill=amber, font=font(13, mono=True))
    draw.rectangle([0, H - 12, W, H], fill=amber)

    # Left editorial block
    draw.text((48, 74), "WT-007  /  VISUAL WORKFLOW LABORATORY", fill=amber, font=font(15, mono=True))
    draw.text((44, 102), "FLOW", fill=ink, font=font(82, bold=True))
    draw.text((44, 180), "FOUNDRY", fill=amber, font=font(82, bold=True))
    draw.line([(48, 286), (648, 286)], fill=rule, width=2)
    draw.text((48, 308), "Compose typed capabilities.", fill=soft, font=font(25, bold=True))
    draw.text((48, 342), "Execute a bounded deterministic DAG.", fill=soft, font=font(25, bold=True))
    draw.text((48, 392), "Paper Signal extraction · AgentForge reconciliation", fill=muted, font=font(17, bold=False))
    draw.text((48, 420), "Local Audit Desk SQL · Pixel Foundry image prep", fill=muted, font=font(17, bold=False))
    draw.text((48, 454), "Human approval pause · portable JSON · receipts · zero data egress", fill=teal, font=font(15, bold=True))

    chips = [("TYPED DAG", amber), ("HUMAN APPROVAL", teal), ("0 B DATA EGRESS", ink), ("10 CAPABILITIES", violet)]
    x = 48
    for label, color in chips:
        tw = draw.textlength(label, font=font(11, mono=True))
        draw.rectangle([x, 500, x + tw + 20, 530], fill=panel, outline=color)
        draw.text((x + 10, 508), label, fill=color, font=font(11, mono=True))
        x += tw + 28
    draw.text((48, 562), "AI drafts or assists; deterministic capability code executes. No arbitrary generated code.", fill=muted, font=font(14, bold=False))
    draw.text((48, 590), "ELASTIC BANANA  /  BROWSER-NATIVE COMPUTING LAB", fill=ink, font=font(13, mono=True))

    # Right patchbay diagram
    draw.rectangle([700, 68, 1158, 572], fill=(6, 16, 26), outline=rule, width=2)
    draw.rectangle([700, 68, 1158, 104], fill=panel2)
    draw.text((716, 80), "PATCHBAY  /  AP RECONCILIATION DAG", fill=amber, font=font(12, mono=True))
    nodes = [
        (722, 150, 116, 54, "INPUT", blue),
        (858, 150, 126, 54, "EXTRACT", teal),
        (1002, 150, 132, 54, "APPROVAL", amber),
        (858, 258, 126, 54, "NORMALIZE", (199, 177, 132)),
        (858, 366, 126, 54, "RECONCILE", red),
        (1014, 330, 128, 54, "EXCEPTIONS", (119, 189, 216)),
        (1014, 432, 128, 54, "SQL REPORT", (119, 189, 216)),
        (716, 442, 116, 54, "EXPORT", violet),
    ]
    def center(n):
        return (n[0] + n[2] // 2, n[1] + n[3] // 2)
    edges = [(0, 1, blue), (1, 2, teal), (2, 3, amber), (3, 4, (199, 177, 132)), (4, 5, red), (4, 6, red), (5, 7, (119, 189, 216)), (6, 7, (119, 189, 216)), (4, 7, red)]
    for a, b, col in edges:
        x1, y1 = center(nodes[a]); x2, y2 = center(nodes[b])
        if x1 > x2:
            x1, x2 = x1, x2
        mid = (x1 + x2) // 2
        draw.line([(x1, y1), (mid, y1), (mid, y2), (x2, y2)], fill=col, width=2)
        draw.ellipse([x2 - 4, y2 - 4, x2 + 4, y2 + 4], fill=col)
    for x0, y0, w, h, label, col in nodes:
        draw.rectangle([x0, y0, x0 + w, y0 + h], fill=panel, outline=col, width=2)
        draw.rectangle([x0, y0, x0 + 5, y0 + h], fill=col)
        draw.text((x0 + 13, y0 + 11), label, fill=ink, font=font(12, mono=True))
        draw.text((x0 + 13, y0 + 29), "v1.0.0 · local", fill=muted, font=font(9, mono=True))
        draw.ellipse([x0 + w - 16, y0 + 10, x0 + w - 8, y0 + 18], fill=green)
    draw.text((720, 526), "WORKFLOW DATA EGRESS 0 B  ·  INFERENCE 0 µUSD  ·  HUMAN GATED", fill=teal, font=font(11, mono=True))
    draw.rectangle([716, 74, 1144, 77], fill=amber)

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")



def generate_terrascope_card() -> None:
    out = ASSETS / "og-terrascope.png"
    paper = (244, 236, 217)
    paper_light = (251, 246, 234)
    paper_deep = (232, 220, 196)
    forest = (31, 59, 49)
    forest_deep = (20, 42, 34)
    petrol = (32, 75, 88)
    ochre = (197, 138, 60)
    rust = (169, 83, 53)
    rule = (138, 125, 102)
    ink = (29, 42, 39)
    soft = (53, 67, 61)

    def ts_font(size: int, style: str = "body") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
        if style == "display":
            candidates = [
                "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
                "/System/Library/Fonts/Supplemental/Georgia.ttf",
                "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf",
                "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
            ]
        elif style == "mono":
            candidates = [
                "/System/Library/Fonts/Supplemental/Menlo.ttc",
                "/System/Library/Fonts/Menlo.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
            ]
        else:
            candidates = [
                "/System/Library/Fonts/Supplemental/Arial.ttf",
                "/System/Library/Fonts/Helvetica.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            ]
        for pth in candidates:
            if pathlib.Path(pth).exists():
                try:
                    return ImageFont.truetype(pth, size)
                except Exception:
                    continue
        return ImageFont.load_default()

    img = Image.new("RGB", (W, H), paper)
    draw = ImageDraw.Draw(img)
    # Survey paper ruling and grain stripes.
    for y in range(0, H, 30):
        draw.line([(0, y), (W, y)], fill=(233, 223, 203), width=1)
    for x in range(0, W, 120):
        draw.line([(x, 0), (x, H)], fill=(239, 231, 214), width=1)
    draw.rectangle([0, 0, W, 50], fill=forest)
    draw.rectangle([0, 0, 16, 50], fill=ochre)
    draw.text((42, 17), "WASM//TASTIC  ·  FIELD SHEET 08  ·  SPATIAL INTELLIGENCE", fill=paper_light, font=ts_font(13, "mono"))
    draw.text((W - 258, 17), "PUBLIC ALPHA  ·  WT-008", fill=(247, 226, 184), font=ts_font(13, "mono"))
    draw.rectangle([0, H - 8, W, H], fill=rust)

    # Header typography.
    draw.text((44, 76), "Terra", fill=ink, font=ts_font(86, "display"))
    terra_w = draw.textlength("Terra", font=ts_font(86, "display"))
    draw.text((44 + terra_w, 84), "Scope", fill=petrol, font=ts_font(76, "display"))
    draw.text((48, 180), "SPATIAL INTELLIGENCE  /  OFFLINE FIELD ATLAS", fill=rust, font=ts_font(14, "mono"))
    draw.line([(48, 210), (1156, 210)], fill=forest, width=3)
    draw.line([(48, 215), (1156, 215)], fill=rule, width=1)

    # Left specimen text.
    draw.text((48, 238), "Read local geodata. Draw an offline map.", fill=soft, font=ts_font(21))
    draw.text((48, 270), "Analyze with verified DuckDB Spatial WASM.", fill=soft, font=ts_font(21))
    chips = [("0 TILE REQUESTS", forest), ("0 B LOCATION EGRESS", petrol), ("4 SYNTHETIC DEMOS", rust)]
    x = 48
    for label, color in chips:
        tw = draw.textlength(label, font=ts_font(11, "mono"))
        draw.rectangle([x, 316, x + tw + 20, 346], fill=paper_light, outline=color, width=2)
        draw.text((x + 10, 324), label, fill=color, font=ts_font(11, "mono"))
        x += tw + 28
    draw.text((48, 374), "GeoJSON · CSV lat/lon · WKT · KML · Shapefile", fill=soft, font=ts_font(15))
    draw.text((48, 402), "point-in-polygon · spatial joins · meter buffers", fill=soft, font=ts_font(15))
    draw.text((48, 430), "nearest distance · intersection/union · aggregation", fill=soft, font=ts_font(15))
    draw.text((48, 474), "Portable spatial recipes · synthetic ground truth", fill=forest, font=ts_font(15))
    draw.text((48, 502), "Flow Foundry: TerraScope classify → Local Audit SQL", fill=petrol, font=ts_font(15))
    # Editorial stamp.
    draw.rectangle([48, 540, 404, 594], fill=paper_light, outline=forest, width=2)
    draw.rectangle([52, 544, 400, 590], outline=rule, width=1)
    draw.text((62, 551), "SURVEY PLATE  WT-008 / spatial intelligence", fill=forest_deep, font=ts_font(12, "mono"))
    draw.text((62, 570), "DuckDB Spatial v1.1.1 · SHA-256 pinned · isolated worker", fill=soft, font=ts_font(10, "mono"))

    # Right cartographic frame with fictional survey territory.
    fx0, fy0, fx1, fy1 = 492, 244, 1152, 592
    draw.rectangle([fx0, fy0, fx1, fy1], fill=(245, 238, 223), outline=forest, width=3)
    draw.rectangle([fx0 + 5, fy0 + 5, fx1 - 5, fy1 - 5], outline=rule, width=1)
    # Graticule.
    sx, sy = fx1 - fx0 - 20, fy1 - fy0 - 20
    for i in range(1, 8):
        gx = fx0 + 10 + sx * i // 8
        gy = fy0 + 10 + sy * i // 6
        draw.line([(gx, fy0 + 6), (gx, fy1 - 6)], fill=(208, 196, 174), width=1)
        draw.line([(fx0 + 6, gy), (fx1 - 6, gy)], fill=(208, 196, 174), width=1)
    # Fictional territories (petrol, forest, ochre, rust washes) in normalized frame coords.
    def poly(points, fill, outline, width=2):
        pts = [(fx0 + 10 + px * sx, fy0 + 10 + py * sy) for px, py in points]
        if fill is not None:
            overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
            od = ImageDraw.Draw(overlay)
            od.polygon(pts, fill=fill)
            img.paste(Image.alpha_composite(img.convert("RGBA"), overlay).convert("RGB"))
        draw.polygon(pts, outline=outline)
        draw.line(pts + [pts[0]], fill=outline, width=width)

    # Use RGBA alpha compositing directly on an RGBA copy for washes.
    img = img.convert("RGBA")
    base = img
    for points, color in [
        ([(0.10, 0.08), (0.46, 0.08), (0.46, 0.44), (0.10, 0.44)], (32, 75, 88, 64)),
        ([(0.10, 0.48), (0.44, 0.48), (0.44, 0.90), (0.10, 0.90)], (31, 59, 49, 62)),
        ([(0.50, 0.08), (0.90, 0.08), (0.90, 0.42), (0.50, 0.42)], (197, 138, 60, 70)),
        ([(0.50, 0.46), (0.90, 0.46), (0.90, 0.88), (0.50, 0.88)], (169, 83, 53, 58)),
    ]:
        overlay = Image.new("RGBA", (W, H), (0, 0, 0, 0))
        od = ImageDraw.Draw(overlay)
        pts = [(fx0 + 10 + px * sx, fy0 + 10 + py * sy) for px, py in points]
        od.polygon(pts, fill=color)
        base = Image.alpha_composite(base, overlay)
    img = base
    draw = ImageDraw.Draw(img)
    poly([(0.10, 0.08), (0.46, 0.08), (0.46, 0.44), (0.10, 0.44)], None, petrol, 2)
    poly([(0.10, 0.48), (0.44, 0.48), (0.44, 0.90), (0.10, 0.90)], None, forest, 2)
    poly([(0.50, 0.08), (0.90, 0.08), (0.90, 0.42), (0.50, 0.42)], None, ochre, 2)
    poly([(0.50, 0.46), (0.90, 0.46), (0.90, 0.88), (0.50, 0.88)], None, rust, 2)
    # Synthetic waterway line.
    water = [(0.08, 0.62), (0.28, 0.56), (0.46, 0.64), (0.68, 0.55), (0.94, 0.58)]
    draw.line([(fx0 + 10 + px * sx, fy0 + 10 + py * sy) for px, py in water], fill=petrol, width=4)
    # Synthetic customer points.
    pts = [
        (0.17, 0.20), (0.24, 0.29), (0.33, 0.16), (0.37, 0.35), (0.19, 0.36),
        (0.20, 0.60), (0.29, 0.80), (0.36, 0.68), (0.17, 0.72), (0.25, 0.52),
        (0.58, 0.20), (0.68, 0.29), (0.80, 0.16), (0.84, 0.33), (0.63, 0.35),
        (0.58, 0.58), (0.70, 0.80), (0.82, 0.70), (0.62, 0.75), (0.78, 0.61),
        (0.44, 0.46), (0.48, 0.75), (0.47, 0.25),
    ]
    for i, (px, py) in enumerate(pts):
        cx, cy = fx0 + 10 + px * sx, fy0 + 10 + py * sy
        col = ochre if i in (20, 21) else (forest if py < 0.48 else petrol)
        draw.ellipse([cx - 4, cy - 4, cx + 4, cy + 4], fill=col, outline=paper_light, width=1)
    # Scale bar and north arrow inside frame.
    draw.rectangle([fx0 + 18, fy1 - 42, fx0 + 162, fy1 - 16], fill=paper_light, outline=rule, width=1)
    draw.line([(fx0 + 30, fy1 - 28), (fx0 + 112, fy1 - 28)], fill=ink, width=2)
    draw.rectangle([fx0 + 30, fy1 - 34, fx0 + 71, fy1 - 28], fill=ink)
    draw.text((fx0 + 118, fy1 - 37), "2 km", fill=ink, font=ts_font(10, "mono"))
    nx, ny = fx1 - 34, fy0 + 38
    draw.polygon([(nx, ny - 18), (nx + 8, ny + 9), (nx, ny + 3), (nx - 8, ny + 9)], fill=forest)
    draw.text((nx - 4, ny + 14), "N", fill=forest, font=ts_font(11, "mono"))
    draw.text((fx0 + 18, fy0 + 14), "FICTIONAL SURVEY REGION  ·  WGS84", fill=soft, font=ts_font(10, "mono"))
    # Frame caption.
    draw.text((fx0, fy1 + 12), "SYNTHETIC FIXTURES WITH INDEPENDENT GROUND TRUTH  ·  NO EXTERNAL MAP TILES", fill=soft, font=ts_font(11, "mono"))
    draw.text((48, 602), "ELASTIC BANANA  /  BROWSER-NATIVE COMPUTING LAB", fill=forest_deep, font=ts_font(11, "mono"))

    img = img.convert("RGB")
    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")



def generate_media_foundry_card() -> None:
    out = ASSETS / "og-mediafoundry.png"
    graphite = (28, 30, 32)
    graphite2 = (38, 41, 44)
    graphite3 = (51, 55, 59)
    cream = (243, 234, 216)
    cream_light = (251, 246, 234)
    warm_gray = (217, 210, 197)
    rule = (185, 170, 144)
    rust = (184, 92, 56)
    oxide = (138, 61, 32)
    signal = (46, 111, 142)
    signal_light = (91, 151, 177)
    ink = (27, 29, 31)

    def mf_font(size: int, kind: str = "body") -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
        if kind == "display":
            candidates = [
                "/System/Library/Fonts/Supplemental/Georgia Bold.ttf",
                "/System/Library/Fonts/Supplemental/Times New Roman Bold.ttf",
                "/usr/share/fonts/truetype/dejavu/DejaVuSerif-Bold.ttf",
            ]
        elif kind == "mono":
            candidates = [
                "/System/Library/Fonts/Supplemental/Menlo.ttc",
                "/System/Library/Fonts/Menlo.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSansMono-Bold.ttf",
            ]
        elif kind == "bold":
            candidates = [
                "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
                "/System/Library/Fonts/Helvetica.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
            ]
        else:
            candidates = [
                "/System/Library/Fonts/Supplemental/Arial.ttf",
                "/System/Library/Fonts/Helvetica.ttc",
                "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
            ]
        for pth in candidates:
            if pathlib.Path(pth).exists():
                try:
                    return ImageFont.truetype(pth, size)
                except Exception:
                    continue
        return ImageFont.load_default()

    img = Image.new("RGB", (W, H), warm_gray)
    draw = ImageDraw.Draw(img)
    # SMPTE-style color bars across top.
    bars = [(184, 178, 164), (216, 201, 76), (46, 139, 139), (90, 143, 95), (168, 91, 138), (181, 72, 59), (49, 95, 154)]
    bw = W / len(bars)
    for i, col in enumerate(bars):
        draw.rectangle([int(i * bw), 0, int((i + 1) * bw) + 1, 46], fill=col)
    draw.rectangle([0, 46, W, 104], fill=graphite)
    draw.rectangle([0, 46, 16, 104], fill=rust)
    draw.text((40, 64), "WASM//TASTIC  ·  BROADCAST BAY 09  ·  MEDIA WORKBENCH", fill=cream, font=mf_font(14, "mono"))
    draw.text((W - 250, 64), "PUBLIC ALPHA  ·  WT-009", fill=(241, 205, 155), font=mf_font(14, "mono"))
    draw.rectangle([0, H - 10, W, H], fill=graphite)

    # Left editorial title block.
    draw.text((44, 126), "Media", fill=graphite, font=mf_font(86, "display"))
    mw = draw.textlength("Media", font=mf_font(86, "display"))
    draw.text((44 + mw + 12, 126), "Foundry", fill=oxide, font=mf_font(86, "display"))
    draw.text((48, 232), "LOCAL VIDEO & AUDIO WORKBENCH  /  NO UPLOADS", fill=signal, font=mf_font(14, "mono"))
    draw.line([(48, 262), (640, 262)], fill=graphite, width=3)
    draw.text((48, 282), "Inspect a recording. Apply a reusable recipe.", fill=ink, font=mf_font(20, "bold"))
    draw.text((48, 312), "Prepare for AI knowledge extraction:", fill=ink, font=mf_font(20, "bold"))
    draw.text((48, 342), "compact MP4 · normalized audio · segments · sheet", fill=(62, 60, 55), font=mf_font(18))
    draw.text((48, 378), "trim · resize · fps · transcode · audio · contact sheet", fill=(62, 60, 55), font=mf_font(16))
    chips = [("0 B MEDIA EGRESS", oxide), ("SYNTHETIC FOOTAGE", signal), ("GPL CORE · MIT WORKER", graphite2)]
    x = 48
    for label, color in chips:
        tw = draw.textlength(label, font=mf_font(11, "mono"))
        draw.rectangle([x, 422, x + tw + 20, 452], fill=cream_light, outline=color, width=2)
        draw.text((x + 10, 430), label, fill=color, font=mf_font(11, "mono"))
        x += tw + 28
    draw.text((48, 482), "FFmpeg.wasm 9.0.2 single-thread · SHA-256 verified · lazy load", fill=ink, font=mf_font(15))
    draw.text((48, 508), "Declarative JSON recipes · independent output verification", fill=ink, font=mf_font(15))
    draw.rectangle([48, 546, 472, 594], fill=graphite, outline=graphite)
    draw.text((64, 558), "TC 00:00:05.000  /  SEGMENT 02", fill=cream, font=mf_font(15, "mono"))
    draw.text((64, 578), "SOURCE-RELATIVE TIMESTAMPS PRESERVED", fill=(216, 170, 120), font=mf_font(10, "mono"))
    draw.text((48, 606), "ELASTIC BANANA  /  BROWSER-NATIVE COMPUTING LAB", fill=(58, 55, 50), font=mf_font(11, "mono"))

    # Right broadcast monitor / timeline panel.
    px0, py0, px1, py1 = 682, 126, 1154, 592
    draw.rectangle([px0, py0, px1, py1], fill=graphite, outline=(0, 0, 0), width=2)
    draw.rectangle([px0 + 12, py0 + 12, px1 - 12, py0 + 44], fill=graphite2)
    draw.text((px0 + 22, py0 + 22), "MONITOR A  ·  SOURCE / OUTPUT", fill=(229, 179, 122), font=mf_font(11, "mono"))
    # Preview frame with synthetic test card.
    vx0, vy0, vx1, vy1 = px0 + 18, py0 + 56, px1 - 18, py0 + 266
    draw.rectangle([vx0, vy0, vx1, vy1], fill=(15, 17, 19), outline=graphite3, width=2)
    inner = (vx0 + 10, vy0 + 10, vx1 - 10, vy1 - 10)
    draw.rectangle(inner, fill=(79, 102, 112))
    # Synthetic color bars + sweep.
    for i, col in enumerate([(200, 196, 186), (214, 200, 84), (48, 139, 139), (95, 145, 98), (166, 92, 139), (180, 74, 61), (46, 94, 154)]):
        bx0 = inner[0] + int(i * (inner[2] - inner[0]) / 7)
        bx1 = inner[0] + int((i + 1) * (inner[2] - inner[0]) / 7)
        draw.rectangle([bx0, inner[1], bx1, inner[1] + int((inner[3] - inner[1]) * 0.62)], fill=col)
    draw.rectangle([inner[0], inner[1] + int((inner[3] - inner[1]) * 0.62), inner[2], inner[3]], fill=(43, 45, 48))
    draw.text((inner[0] + 12, inner[1] + 12), "WASMTEST // WT-009 // SYNTHETIC", fill=cream_light, font=mf_font(11, "mono"))
    draw.text((inner[0] + 12, inner[1] + int((inner[3] - inner[1]) * 0.70)), "00:00:06.500", fill=cream, font=mf_font(18, "mono"))
    draw.text((inner[0] + 170, inner[1] + int((inner[3] - inner[1]) * 0.74)), "960×540 · 24 fps · VP9/Opus", fill=rule, font=mf_font(11, "mono"))
    # Timeline ruler and waveform.
    tx0, ty0, tx1, ty1 = px0 + 18, py0 + 286, px1 - 18, py0 + 388
    draw.rectangle([tx0, ty0, tx1, ty1], fill=(22, 25, 28), outline=graphite3, width=1)
    for i in range(13):
        xx = tx0 + int(i * (tx1 - tx0) / 12)
        draw.line([(xx, ty0 + 6), (xx, ty0 + (16 if i % 3 == 0 else 11))], fill=(146, 139, 125), width=1)
        if i % 3 == 0:
            draw.text((xx + 3, ty0 + 18), f"{i:02d}s", fill=(159, 153, 140), font=mf_font(9, "mono"))
    import math
    for i in range(0, 160):
        xx = tx0 + 4 + int(i * (tx1 - tx0 - 8) / 160)
        amp = int((0.22 + 0.72 * abs(math.sin(i * 0.19) * math.cos(i * 0.043))) * 38)
        col = rust if i % 40 < 3 else signal_light
        draw.line([(xx, ty0 + 66 - amp), (xx, ty0 + 66 + amp)], fill=col, width=1)
    draw.line([(tx0 + 84, ty0 + 42), (tx0 + 84, ty1 - 4)], fill=cream_light, width=2)
    # Segmented outputs strip.
    draw.text((px0 + 22, py0 + 404), "OUTPUTS  /  VERIFIED INDEPENDENTLY", fill=(229, 179, 122), font=mf_font(11, "mono"))
    cards = [("PRIMARY MP4", "640×360 · 15 fps"), ("AUDIO MP3", "normalized −16 LUFS"), ("SEGMENTS", "00:00–00:05–00:12")]
    cx = px0 + 18
    for label, detail in cards:
        draw.rectangle([cx, py0 + 424, cx + 144, py0 + 478], fill=graphite2, outline=graphite3, width=1)
        draw.rectangle([cx, py0 + 424, cx + 4, py0 + 478], fill=signal_light)
        draw.text((cx + 14, py0 + 434), label, fill=cream, font=mf_font(10, "mono"))
        draw.text((cx + 14, py0 + 454), detail, fill=(176, 170, 158), font=mf_font(9))
        cx += 152
    draw.text((px0 + 22, py0 + 496), "CONTACT SHEET  ·  4 FRAMES  ·  SOURCE TIMECODES", fill=(176, 170, 158), font=mf_font(10, "mono"))
    draw.text((px0 + 22, py0 + 520), "ORIGINALS PRESERVED  ·  ZIP + MANIFEST  ·  0 PAID AI CALLS", fill=(137, 189, 166), font=mf_font(10, "mono"))
    draw.rectangle([px0 + 12, py1 - 26, px1 - 12, py1 - 10], fill=graphite2)
    draw.text((px0 + 22, py1 - 23), "MEDIA EGRESS 0 B  ·  WORKER ISOLATED  ·  GPL-2.0 CORE", fill=(216, 180, 136), font=mf_font(10, "mono"))

    img.save(out, format="PNG", optimize=True)
    print(f"Wrote {out} ({img.size[0]}x{img.size[1]}, {out.stat().st_size // 1024} KB)")



def main() -> None:
    generate_wasmtastic_card()
    generate_agentforge_card()
    generate_local_audit_card()
    generate_pixel_foundry_card()
    generate_constraint_engine_card()
    generate_emergence_lab_card()
    generate_paper_signal_card()
    generate_flow_foundry_card()
    generate_terrascope_card()
    generate_media_foundry_card()


if __name__ == "__main__":
    main()
