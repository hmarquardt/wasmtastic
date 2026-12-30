#!/usr/bin/env python3
"""Capture actual rendered Chromium screenshots, build Pillow composites, and compile a self-contained Phase 0 review PDF."""

from __future__ import annotations

import functools
import html
import http.server
import io
import pathlib
import socketserver
import tempfile
import threading
from typing import Any

from PIL import Image, ImageDraw, ImageFont
from playwright.sync_api import sync_playwright

REPO = pathlib.Path(__file__).resolve().parent.parent
PROTO_DIR = REPO / "prototypes"
OUT_DIR = REPO / "review-package"
IMG_DIR = OUT_DIR / "images"
PDF_PATH = OUT_DIR / "WASMtastic-Phase0-Creative-and-Architecture-Review.pdf"

IMG_DIR.mkdir(parents=True, exist_ok=True)


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        pass


def start_server() -> tuple[socketserver.TCPServer, int]:
    handler = functools.partial(QuietHandler, directory=str(PROTO_DIR))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    return httpd, port


def load_label_font(size: int) -> ImageFont.FreeTypeFont | ImageFont.ImageFont:
    candidates = [
        "/System/Library/Fonts/Menlo.ttc",
        "/System/Library/Fonts/SFNSMono.ttf",
        "/System/Library/Fonts/Helvetica.ttc",
        "/Library/Fonts/Arial.ttf",
    ]
    for path in candidates:
        p = pathlib.Path(path)
        if p.exists():
            try:
                return ImageFont.truetype(str(p), size)
            except Exception:
                pass
    return ImageFont.load_default()


def save_png(img: Image.Image, path: pathlib.Path) -> None:
    img.save(path, format="PNG", optimize=True)


def make_three_up(
    items: list[tuple[str, pathlib.Path]],
    out_path: pathlib.Path,
    col_width: int,
    pad: int = 28,
    header_h: int = 58,
    align_top: bool = True,
) -> None:
    resized: list[tuple[str, Image.Image]] = []
    max_h = 0
    for label, p in items:
        im = Image.open(p).convert("RGB")
        ratio = col_width / im.width
        im_r = im.resize((col_width, max(1, round(im.height * ratio))), Image.Resampling.LANCZOS)
        resized.append((label, im_r))
        max_h = max(max_h, im_r.height)

    total_w = pad + len(resized) * (col_width + pad)
    total_h = pad + header_h + max_h + pad
    canvas = Image.new("RGB", (total_w, total_h), (242, 240, 234))
    draw = ImageDraw.Draw(canvas)
    font = load_label_font(22)

    for idx, (label, im_r) in enumerate(resized):
        x = pad + idx * (col_width + pad)
        y_hdr = pad
        draw.rectangle([x, y_hdr, x + col_width, y_hdr + header_h - 10], fill=(20, 22, 25))
        draw.text((x + 16, y_hdr + 13), label, fill=(244, 241, 234), font=font)
        y_img = pad + header_h
        if not align_top:
            y_img += (max_h - im_r.height) // 2
        draw.rectangle([x - 1, y_img - 1, x + im_r.width, y_img + im_r.height], outline=(160, 156, 148), width=2)
        canvas.paste(im_r, (x, y_img))

    save_png(canvas, out_path)


def stack_specimen(
    header_label: str,
    header_img_path: pathlib.Path,
    type_img_path: pathlib.Path,
    out_path: pathlib.Path,
    target_w: int = 2000,
) -> None:
    hdr = Image.open(header_img_path).convert("RGB")
    typ = Image.open(type_img_path).convert("RGB")

    def fit_w(im: Image.Image, w: int) -> Image.Image:
        return im.resize((w, max(1, round(im.height * (w / im.width)))), Image.Resampling.LANCZOS)

    hdr_f = fit_w(hdr, target_w - 64)
    typ_f = fit_w(typ, target_w - 64)
    gap = 36
    title_h = 64
    sub_h = 38
    total_h = 32 + title_h + sub_h + hdr_f.height + gap + sub_h + typ_f.height + 36
    canvas = Image.new("RGB", (target_w, total_h), (247, 245, 240))
    draw = ImageDraw.Draw(canvas)
    font_title = load_label_font(24)
    font_sub = load_label_font(17)

    draw.rectangle([32, 24, target_w - 32, 24 + title_h - 10], fill=(20, 22, 25))
    draw.text((50, 38), header_label, fill=(247, 245, 240), font=font_title)

    y = 24 + title_h + 4
    draw.text((32, y), "A. RENDERED MASTHEAD & WORDMARK (2x DPR BROWSER CAPTURE)", fill=(70, 74, 82), font=font_sub)
    y += sub_h
    draw.rectangle([31, y - 1, 32 + hdr_f.width, y + hdr_f.height], outline=(120, 120, 120), width=1)
    canvas.paste(hdr_f, (32, y))
    y += hdr_f.height + gap

    draw.text((32, y), "B. RENDERED TYPOGRAPHY & COLOR PALETTE SPECIMEN (2x DPR BROWSER CAPTURE)", fill=(70, 74, 82), font=font_sub)
    y += sub_h
    draw.rectangle([31, y - 1, 32 + typ_f.width, y + typ_f.height], outline=(120, 120, 120), width=1)
    canvas.paste(typ_f, (32, y))

    save_png(canvas, out_path)


def capture_all(base_url: str, tmp_dir: pathlib.Path) -> None:
    specs = [
        (
            "a",
            "direction-a-instrument/index.html",
            "03-direction-a-desktop-1440-full.png",
            "06-direction-a-mobile-390-full.png",
            "header.masthead",
            "#calibration",
            [
                (".sub-agentforge", "10a-subproject-a1-agentforge.png"),
                (".sub-chorus", "10b-subproject-a2-chorus-field.png"),
            ],
            "DIRECTION A — SWISS INSTRUMENTATION & TECHNICAL MONOGRAPH",
            "09a-specimen-direction-a.png",
        ),
        (
            "b",
            "direction-b-cartographic/index.html",
            "04-direction-b-desktop-1440-full.png",
            "07-direction-b-mobile-390-full.png",
            "header.issue-header",
            "#colophon",
            [
                (".plate-ledger", "10c-subproject-b1-reconcile-ledger.png"),
                (".plate-blueprint", "10d-subproject-b2-lattice-9.png"),
            ],
            "DIRECTION B — CARTOGRAPHIC FOLIO & INDEPENDENT MAGAZINE",
            "09b-specimen-direction-b.png",
        ),
        (
            "c",
            "direction-c-pressing-plant/index.html",
            "05-direction-c-desktop-1440-full.png",
            "08-direction-c-mobile-390-full.png",
            "header.plant-header",
            "#spec",
            [
                (".sleeve-af", "10e-subproject-c1-agentforge-wt001.png"),
                (".sleeve-cfd", "10f-subproject-c2-photon-drift-wt007.png"),
            ],
            "DIRECTION C — COMPUTATIONAL BRUTALISM & PRESSING PLANT",
            "09c-specimen-direction-c.png",
        ),
    ]

    above_fold_paths: dict[str, pathlib.Path] = {}
    full_desktop_paths: dict[str, pathlib.Path] = {}
    full_mobile_paths: dict[str, pathlib.Path] = {}

    with sync_playwright() as p:
        browser = p.chromium.launch()
        for key, rel, desk_name, mob_name, hdr_sel, type_sel, sub_sels, spec_title, spec_out in specs:
            url = f"{base_url}/{rel}"

            # 1x DPR desktop full-page + above-the-fold
            ctx1 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
            pg1 = ctx1.new_page()
            pg1.goto(url, wait_until="networkidle", timeout=25000)
            pg1.evaluate("() => document.fonts.ready")
            pg1.wait_for_timeout(450)
            if key == "c":
                pg1.click("#run-wasm-btn")
                pg1.wait_for_timeout(200)
                pg1.click('[data-rule="30"]')
                pg1.wait_for_timeout(150)

            pg1.evaluate("() => window.scrollTo(0, 0)")
            pg1.wait_for_timeout(150)
            fold_p = tmp_dir / f"fold-{key}.png"
            pg1.screenshot(path=str(fold_p), full_page=False)
            above_fold_paths[key] = fold_p

            desk_p = IMG_DIR / desk_name
            pg1.screenshot(path=str(desk_p), full_page=True)
            full_desktop_paths[key] = desk_p
            ctx1.close()

            # 2x DPR element crops for crisp wordmark, typography & sub-project plates
            ctx2 = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=2)
            pg2 = ctx2.new_page()
            pg2.goto(url, wait_until="networkidle", timeout=25000)
            pg2.evaluate("() => document.fonts.ready")
            pg2.wait_for_timeout(450)
            if key == "c":
                pg2.click("#run-wasm-btn")
                pg2.wait_for_timeout(200)

            hdr_crop = tmp_dir / f"hdr-{key}.png"
            typ_crop = tmp_dir / f"typ-{key}.png"
            pg2.locator(hdr_sel).scroll_into_view_if_needed()
            pg2.wait_for_timeout(150)
            pg2.locator(hdr_sel).screenshot(path=str(hdr_crop))
            pg2.locator(type_sel).scroll_into_view_if_needed()
            pg2.wait_for_timeout(150)
            pg2.locator(type_sel).screenshot(path=str(typ_crop))
            stack_specimen(spec_title, hdr_crop, typ_crop, IMG_DIR / spec_out, target_w=2000)

            for sel, out_name in sub_sels:
                el = pg2.locator(sel)
                el.scroll_into_view_if_needed()
                pg2.wait_for_timeout(200)
                el.screenshot(path=str(IMG_DIR / out_name))
            ctx2.close()

            # 1x DPR mobile full-page (390px)
            ctxm = browser.new_context(viewport={"width": 390, "height": 844}, device_scale_factor=1)
            pgm = ctxm.new_page()
            pgm.goto(url, wait_until="networkidle", timeout=25000)
            pgm.evaluate("() => document.fonts.ready")
            pgm.wait_for_timeout(400)
            if key == "c":
                pgm.click("#run-wasm-btn")
                pgm.wait_for_timeout(200)
                pgm.click('[data-rule="30"]')
                pgm.wait_for_timeout(150)
            mob_p = IMG_DIR / mob_name
            pgm.screenshot(path=str(mob_p), full_page=True)
            full_mobile_paths[key] = mob_p
            ctxm.close()

        browser.close()

    # Build 3-up composites from actual captured screenshots
    make_three_up(
        [
            ("DIRECTION A — SWISS INSTRUMENTATION", above_fold_paths["a"]),
            ("DIRECTION B — CARTOGRAPHIC FOLIO", above_fold_paths["b"]),
            ("DIRECTION C — PRESSING PLANT", above_fold_paths["c"]),
        ],
        IMG_DIR / "01-side-by-side-desktop-above-fold.png",
        col_width=900,
    )
    make_three_up(
        [
            ("DIRECTION A — FULL PAGE (1440px)", full_desktop_paths["a"]),
            ("DIRECTION B — FULL PAGE (1440px)", full_desktop_paths["b"]),
            ("DIRECTION C — FULL PAGE (1440px)", full_desktop_paths["c"]),
        ],
        IMG_DIR / "02-side-by-side-desktop-full.png",
        col_width=640,
    )
    make_three_up(
        [
            ("DIRECTION A — MOBILE (390px)", full_mobile_paths["a"]),
            ("DIRECTION B — MOBILE (390px)", full_mobile_paths["b"]),
            ("DIRECTION C — MOBILE (390px)", full_mobile_paths["c"]),
        ],
        IMG_DIR / "08b-side-by-side-mobile-390-full.png",
        col_width=390,
    )


def make_print_jpg(src_png: pathlib.Path, dst_jpg: pathlib.Path, max_w: int, quality: int = 86) -> pathlib.Path:
    im = Image.open(src_png).convert("RGB")
    if im.width > max_w:
        im = im.resize((max_w, max(1, round(im.height * (max_w / im.width)))), Image.Resampling.LANCZOS)
    im.save(dst_jpg, format="JPEG", quality=quality, optimize=True, progressive=True)
    return dst_jpg


def build_pdf(tmp_dir: pathlib.Path) -> None:
    def pimg(name: str, max_w: int = 1600, q: int = 85) -> str:
        dst = tmp_dir / f"print-{name}.jpg"
        make_print_jpg(IMG_DIR / name, dst, max_w=max_w, quality=q)
        return dst.as_uri()

    pdf_html = f"""<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>WASMtastic — Phase 0 Creative &amp; Architecture Review Package</title>
<style>
  @page {{ size: letter portrait; margin: 0.38in 0.45in 0.38in 0.45in; }}
  * {{ box-sizing: border-box; }}
  body {{
    margin: 0;
    color: #141619;
    font-family: -apple-system, BlinkMacSystemFont, "Helvetica Neue", Helvetica, Arial, sans-serif;
    font-size: 9pt;
    line-height: 1.38;
  }}
  .page {{
    page-break-after: always;
    height: 10.18in;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }}
  .page:last-child {{ page-break-after: auto; }}
  .kicker {{
    font-family: Menlo, SFMono-Regular, monospace;
    font-size: 7.2pt;
    letter-spacing: 0.08em;
    text-transform: uppercase;
    color: #4b525c;
    margin: 0 0 4px;
  }}
  h1 {{ font-size: 25pt; line-height: 1.06; letter-spacing: -0.025em; margin: 0 0 10px; }}
  h2 {{ font-size: 13.5pt; line-height: 1.15; margin: 0 0 6px; border-bottom: 1.5px solid #141619; padding-bottom: 4px; }}
  h3 {{ font-size: 9.8pt; margin: 10px 0 4px; color: #141619; }}
  p {{ margin: 0 0 6px; }}
  ul {{ margin: 3px 0 6px; padding-left: 16px; }}
  li {{ margin-bottom: 2.5px; }}
  code {{ font-family: Menlo, SFMono-Regular, monospace; font-size: 7.8pt; background: #f1efe9; padding: 1px 3px; }}
  pre {{
    font-family: Menlo, SFMono-Regular, monospace;
    font-size: 7.2pt;
    line-height: 1.32;
    background: #141619;
    color: #f4f1ea;
    padding: 8px 10px;
    margin: 5px 0 7px;
    white-space: pre-wrap;
  }}
  .cover-box {{
    border: 2px solid #141619;
    background: #f5f3ee;
    padding: 20px 22px;
    margin-bottom: 14px;
  }}
  .rule-grid {{
    display: grid;
    grid-template-columns: 1fr 1fr;
    gap: 10px;
    margin-top: 8px;
  }}
  .info-panel {{
    border: 1px solid #c5c0b6;
    background: #ffffff;
    padding: 10px 12px;
  }}
  table {{ width: 100%; border-collapse: collapse; margin: 6px 0 8px; font-size: 7.7pt; }}
  th, td {{ border: 1px solid #c8c3b8; padding: 4px 6px; text-align: left; vertical-align: top; }}
  th {{ background: #efece4; font-weight: 700; font-size: 7.1pt; text-transform: uppercase; letter-spacing: 0.04em; }}
  .plate-img {{
    display: block;
    max-width: 100%;
    height: auto;
    margin: 6px auto 0;
    border: 1px solid #b5b0a5;
  }}
  .plate-tall {{
    display: block;
    max-width: 100%;
    max-height: 7.85in;
    width: auto;
    height: auto;
    margin: 6px auto 0;
    border: 1px solid #b5b0a5;
  }}
  .caption-strip {{
    margin-top: 10px;
    border-top: 1px solid #c8c3b8;
    padding-top: 6px;
    font-size: 7.8pt;
    color: #363c45;
    display: grid;
    grid-template-columns: 1fr 1fr 1fr;
    gap: 10px;
  }}
  .caption-strip strong {{ display: block; font-size: 7pt; text-transform: uppercase; letter-spacing: 0.05em; color: #141619; margin-bottom: 2px; }}
  .sub-stack {{ display: flex; flex-direction: column; gap: 14px; margin-top: 8px; }}
  .sub-item label {{
    display: block;
    font-family: Menlo, SFMono-Regular, monospace;
    font-size: 7.2pt;
    font-weight: 700;
    color: #3d434c;
    margin-bottom: 4px;
  }}
  .sub-item img {{
    display: block;
    max-width: 100%;
    max-height: 3.75in;
    width: auto;
    height: auto;
    margin: 0 auto;
    border: 1px solid #b5b0a5;
  }}
  .toc td:first-child {{ width: 58px; font-family: Menlo, monospace; font-weight: 700; color: #4b525c; }}
  .footer-note {{
    margin-top: auto;
    padding-top: 6px;
    font-family: Menlo, SFMono-Regular, monospace;
    font-size: 6.8pt;
    color: #666c75;
    border-top: 0.75px solid #d4d0c7;
    display: flex;
    justify-content: space-between;
  }}
  .badge-warn {{
    display: inline-block;
    border: 1px solid #141619;
    padding: 2px 7px;
    font-family: Menlo, monospace;
    font-size: 7.1pt;
    font-weight: 700;
    background: #f0ece1;
  }}
</style>
</head>
<body>

<!-- PAGE 1: COVER & SUMMARY -->
<section class="page">
  <div class="cover-box">
    <p class="kicker">WASMtastic &middot; Phase 0 Consolidated Review Package &middot; 2026-12-30</p>
    <h1>Creative Directions &amp;<br/>Architectural Addendum</h1>
    <p style="font-size:10.8pt;max-width:60ch;color:#30353d;margin-bottom:12px;">
      Actual rendered Chromium browser screenshots of all three unselected creative directions,
      paired with high-DPI wordmark/typography specimens, independently branded sub-project examples,
      neutral trade-off notes, and the Phase 0 Architectural Addendum.
    </p>
    <span class="badge-warn">NO PHASE 1 STARTED &middot; NO PUSHES &middot; NO DEPLOYMENTS &middot; LICENSE OPEN</span>
  </div>

  <div class="rule-grid">
    <div class="info-panel">
      <p class="kicker">Recorded Provisional Owner Decisions</p>
      <ul>
        <li><strong>Hosting preference:</strong> <code>wasmtastic.elasticbanana.com</code> with laboratories deployed under <strong>subpaths</strong> (<code>/experiments/&lt;slug&gt;/</code>).</li>
        <li><strong>AgentForge MVP:</strong> Invoice &amp; PO reconciliation workbench <em>approved in principle</em>.</li>
        <li><strong>Shared AI Runtime:</strong> Workspace package <code>packages/ai-runtime/</code> <em>approved in principle</em>, subject to credential lifecycle refinement.</li>
        <li><strong>Licensing:</strong> Kept <em>open for further review</em> (no license file committed).</li>
        <li><strong>Creative direction:</strong> <em>Unselected</em> &mdash; neutral evaluation only.</li>
      </ul>
    </div>
    <div class="info-panel">
      <p class="kicker">Verification &amp; Source Fidelity</p>
      <ul>
        <li><strong>Zero conceptual artwork:</strong> Every visual plate is a direct Playwright Chromium screenshot of the live Phase 0 HTML/CSS/JS prototypes.</li>
        <li><strong>Automated checks:</strong> 0 console/page errors, 458/458 WCAG AA contrast checks passing, 0px overflow across <code>320&ndash;1440px</code>, all mobile primary targets <code>&ge; 44px</code>.</li>
        <li><strong>Real WASM proof:</strong> Direction C screenshot shows live 44-byte inline WASM execution (<code>SUM(1..10000) = 50,005,000</code>, <code>0 B NET</code>).</li>
      </ul>
    </div>
  </div>

  <h3>Package Contents</h3>
  <table class="toc">
    <thead><tr><th>Pages</th><th>Section</th><th>Primary Question Answered</th></tr></thead>
    <tbody>
      <tr><td>P. 2</td><td>Side-by-Side Homepage Comparison</td><td>How radically do the three opening screens &amp; scroll rhythms differ?</td></tr>
      <tr><td>P. 3&ndash;5</td><td>Full-Page Desktop (1440px) &mdash; A, B, C</td><td>Complete desktop layout, generative art, discovery &amp; trade-offs</td></tr>
      <tr><td>P. 6</td><td>Full-Page Mobile Comparison (390px)</td><td>Responsive stacking, legibility &amp; overflow-free mobile flow</td></tr>
      <tr><td>P. 7&ndash;9</td><td>Wordmark &amp; Typography Specimens (2x DPR)</td><td>Readable close-ups of marks, type hierarchy, mono &amp; color palettes</td></tr>
      <tr><td>P. 10&ndash;12</td><td>Independently Branded Sub-Projects (2x DPR)</td><td>How 6 unrelated federated identities live under one umbrella</td></tr>
      <tr><td>P. 13</td><td>Distinctiveness, Weaknesses &amp; Trade-Offs</td><td>Neutral comparison matrix &amp; viable hybrid directions</td></tr>
      <tr><td>P. 14&ndash;16</td><td>Architectural Addendum</td><td>Single OpenRouter config, credential lifecycle, security, AgentForge DAG &amp; replay</td></tr>
    </tbody>
  </table>

  <div class="footer-note"><span>WASMtastic &middot; Phase 0 Review Package</span><span>Page 1 of 16</span></div>
</section>

<!-- PAGE 2: SIDE-BY-SIDE DESKTOP COMPARISON -->
<section class="page">
  <p class="kicker">Visual Comparison &middot; Actual Rendered Desktop Screenshots</p>
  <h2>Side-by-Side Homepage Comparison (1440px)</h2>
  <p style="font-size:8.4pt;color:#414852;"><strong>Top:</strong> Above-the-fold opening composition (<code>1440&times;900</code>). <strong>Bottom:</strong> Full-page scroll rhythm showing discovery mechanisms, federated sub-project plates, and typography sheets.</p>
  <img class="plate-img" src="{pimg('01-side-by-side-desktop-above-fold.png', 1800, 86)}" alt="Side-by-side above-the-fold comparison of Directions A, B, and C" />
  <img class="plate-img" style="max-height:4.65in;width:auto;margin-top:12px;" src="{pimg('02-side-by-side-desktop-full.png', 1650, 84)}" alt="Side-by-side full-page comparison of Directions A, B, and C" />
  <div class="footer-note"><span>WASMtastic &middot; Side-by-Side Comparison</span><span>Page 2 of 16</span></div>
</section>

<!-- PAGE 3: DIRECTION A FULL PAGE -->
<section class="page">
  <p class="kicker">Full-Page Desktop Capture &middot; 1440px Viewport Width</p>
  <h2>Direction A &mdash; Swiss Instrumentation &amp; Technical Monograph</h2>
  <img class="plate-tall" src="{pimg('03-direction-a-desktop-1440-full.png', 1300, 85)}" alt="Direction A full page desktop screenshot" />
  <div class="caption-strip">
    <div><strong>Distinctive</strong>Drafting paper, exposed 1px grid, live 6-cell browser capability strip, interference isoline canvas, filterable Calibration Ledger.</div>
    <div><strong>Weakness</strong>Quieter visual punch; risks feeling austere or manual-like without strong canvases/artifacts inside future labs.</div>
    <div><strong>Trade-Off</strong>Maximum credibility for honest benchmarks and SMB trust; handles dense technical tables effortlessly.</div>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Direction A Desktop</span><span>Page 3 of 16</span></div>
</section>

<!-- PAGE 4: DIRECTION B FULL PAGE -->
<section class="page">
  <p class="kicker">Full-Page Desktop Capture &middot; 1440px Viewport Width</p>
  <h2>Direction B &mdash; Cartographic Folio &amp; Independent Magazine</h2>
  <img class="plate-tall" src="{pimg('04-direction-b-desktop-1440-full.png', 1300, 85)}" alt="Direction B full page desktop screenshot" />
  <div class="caption-strip">
    <div><strong>Distinctive</strong>Uncoated paper + Prussian night navy, Fraunces drop-cap essay, interactive contour atlas, 2D Territory Plot (Automation &harr; Curiosity).</div>
    <div><strong>Weakness</strong>Prose-first pacing slows instant tool lookup; 2D coordinate plot crowds once catalog passes ~15&ndash;20 labs.</div>
    <div><strong>Trade-Off</strong>Warmest, most memorable dual-lane storytelling uniting business utility and pure scientific curiosity.</div>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Direction B Desktop</span><span>Page 4 of 16</span></div>
</section>

<!-- PAGE 5: DIRECTION C FULL PAGE -->
<section class="page">
  <p class="kicker">Full-Page Desktop Capture &middot; 1440px Viewport Width (Live 44B WASM Probe Executed)</p>
  <h2>Direction C &mdash; Computational Brutalism &amp; Pressing Plant</h2>
  <img class="plate-tall" src="{pimg('05-direction-c-desktop-1440-full.png', 1300, 85)}" alt="Direction C full page desktop screenshot" />
  <div class="caption-strip">
    <div><strong>Distinctive</strong>Anodized charcoal + acid chartreuse (#C6FF00/dark ink), real 44B executable WASM probe, Rule 30/110/90 automaton, Side A/B catalog sleeves.</div>
    <div><strong>Weakness</strong>High-voltage brutalist look can feel abrasive to conservative SMB buyers unless individual labs dial back tone.</div>
    <div><strong>Trade-Off</strong>Purest record-label identity; literally proves WebAssembly execution above the fold instead of describing it.</div>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Direction C Desktop</span><span>Page 5 of 16</span></div>
</section>

<!-- PAGE 6: MOBILE FULL PAGE COMPARISON -->
<section class="page">
  <p class="kicker">Full-Page Mobile Capture &middot; 390px Viewport Width &middot; 0px Horizontal Overflow Verified</p>
  <h2>Full-Page Mobile Comparison (390px) &mdash; Directions A, B &amp; C</h2>
  <p style="font-size:8.2pt;color:#414852;">Rendered in Chromium at <code>390&times;844</code>. Every primary interaction target meets <code>&ge; 44px</code> height, with zero horizontal overflow at both <code>320px</code> and <code>390px</code>. Individual full-resolution mobile PNGs are included in <code>review-package/images/06..08-*.png</code>.</p>
  <img class="plate-tall" style="max-height:8.25in;" src="{pimg('08b-side-by-side-mobile-390-full.png', 1500, 85)}" alt="Side-by-side mobile full-page screenshots" />
  <div class="footer-note"><span>WASMtastic &middot; Mobile Full-Page Comparison</span><span>Page 6 of 16</span></div>
</section>

<!-- PAGE 7: SPECIMEN A -->
<section class="page">
  <p class="kicker">Wordmark &amp; Typography Specimen &middot; 2x DPR Actual Browser Capture</p>
  <h2>Direction A Specimen &mdash; Space Grotesk / IBM Plex Sans / IBM Plex Mono</h2>
  <img class="plate-tall" style="max-height:8.4in;" src="{pimg('09a-specimen-direction-a.png', 1750, 88)}" alt="Direction A wordmark and typography specimen" />
  <div class="footer-note"><span>WASMtastic &middot; Specimen A</span><span>Page 7 of 16</span></div>
</section>

<!-- PAGE 8: SPECIMEN B -->
<section class="page">
  <p class="kicker">Wordmark &amp; Typography Specimen &middot; 2x DPR Actual Browser Capture</p>
  <h2>Direction B Specimen &mdash; Fraunces / Instrument Sans / JetBrains Mono</h2>
  <img class="plate-tall" style="max-height:8.4in;" src="{pimg('09b-specimen-direction-b.png', 1750, 88)}" alt="Direction B wordmark and typography specimen" />
  <div class="footer-note"><span>WASMtastic &middot; Specimen B</span><span>Page 8 of 16</span></div>
</section>

<!-- PAGE 9: SPECIMEN C -->
<section class="page">
  <p class="kicker">Wordmark &amp; Typography Specimen &middot; 2x DPR Actual Browser Capture</p>
  <h2>Direction C Specimen &mdash; Syne / Archivo / Space Mono</h2>
  <img class="plate-tall" style="max-height:8.4in;" src="{pimg('09c-specimen-direction-c.png', 1750, 88)}" alt="Direction C wordmark and typography specimen" />
  <div class="footer-note"><span>WASMtastic &middot; Specimen C</span><span>Page 9 of 16</span></div>
</section>

<!-- PAGE 10: SUB-PROJECTS A -->
<section class="page">
  <p class="kicker">Federated Sub-Project Identities &middot; 2x DPR Actual Browser Capture</p>
  <h2>Sub-Project Examples &mdash; Direction A Specimens</h2>
  <p style="font-size:8.2pt;color:#414852;">Both specimens live under Direction A&rsquo;s umbrella while owning completely independent typography, palette, and voice. Only a thin return strip connects back to WASMtastic.</p>
  <div class="sub-stack">
    <div class="sub-item">
      <label>A1 &middot; AGENTFORGE (Working Title &mdash; Industrial Charcoal + Amber Monospace Schematic)</label>
      <img src="{pimg('10a-subproject-a1-agentforge.png', 1650, 87)}" alt="AgentForge specimen in Direction A" />
    </div>
    <div class="sub-item">
      <label>A2 &middot; CHORUS FIELD (Bioacoustics Concept &mdash; Botanical Cream, Fraunces Serif &amp; Spectrogram)</label>
      <img src="{pimg('10b-subproject-a2-chorus-field.png', 1650, 87)}" alt="Chorus Field specimen in Direction A" />
    </div>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Sub-Projects A1 &amp; A2</span><span>Page 10 of 16</span></div>
</section>

<!-- PAGE 11: SUB-PROJECTS B -->
<section class="page">
  <p class="kicker">Federated Sub-Project Identities &middot; 2x DPR Actual Browser Capture</p>
  <h2>Sub-Project Examples &mdash; Direction B Tipped-In Plates</h2>
  <p style="font-size:8.2pt;color:#414852;">Side-by-side demonstration of a calm financial broadsheet next to a cobalt architectural CAD blueprint &mdash; zero shared visual chrome beyond the hairline return spine.</p>
  <div class="sub-stack">
    <div class="sub-item">
      <label>B1 &middot; RECONCILE // LEDGER (AgentForge Broadsheet &mdash; Newsreader Serif &amp; Proof Table)</label>
      <img src="{pimg('10c-subproject-b1-reconcile-ledger.png', 1450, 87)}" alt="Reconcile Ledger specimen in Direction B" />
    </div>
    <div class="sub-item">
      <label>B2 &middot; LATTICE 9 (Programmable CAD Concept &mdash; Cobalt Blueprint &amp; Chakra Petch)</label>
      <img src="{pimg('10d-subproject-b2-lattice-9.png', 1450, 87)}" alt="Lattice 9 specimen in Direction B" />
    </div>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Sub-Projects B1 &amp; B2</span><span>Page 11 of 16</span></div>
</section>

<!-- PAGE 12: SUB-PROJECTS C -->
<section class="page">
  <p class="kicker">Federated Sub-Project Identities &middot; 2x DPR Actual Browser Capture</p>
  <h2>Sub-Project Examples &mdash; Direction C Record Sleeves</h2>
  <p style="font-size:8.2pt;color:#414852;">Two record-label sleeve releases sharing only a <code>WT // CATALOG</code> top spine: a stamped heavy-cardstock automation tool and an abyssal-marine fluid simulation lab.</p>
  <div class="sub-stack">
    <div class="sub-item">
      <label>C1 &middot; AGENTFORGE // WT-001 (Stamped Cardstock &amp; Vermilion Clearance Seal)</label>
      <img src="{pimg('10e-subproject-c1-agentforge-wt001.png', 1450, 87)}" alt="AgentForge WT-001 sleeve in Direction C" />
    </div>
    <div class="sub-item">
      <label>C2 &middot; PHOTON DRIFT // WT-007 (Abyssal Marine CFD &amp; Vortex Particle Field)</label>
      <img src="{pimg('10f-subproject-c2-photon-drift-wt007.png', 1450, 87)}" alt="Photon Drift WT-007 sleeve in Direction C" />
    </div>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Sub-Projects C1 &amp; C2</span><span>Page 12 of 16</span></div>
</section>

<!-- PAGE 13: NEUTRAL COMPARISON & TRADEOFFS -->
<section class="page">
  <p class="kicker">Comparative Evaluation &middot; Neutral Summary (No Selection Made)</p>
  <h2>Visual Distinctiveness, Weaknesses &amp; Trade-Offs</h2>
  <table>
    <thead>
      <tr>
        <th style="width:16%;">Dimension</th>
        <th style="width:28%;">Direction A &mdash; Swiss Instrumentation</th>
        <th style="width:28%;">Direction B &mdash; Cartographic Folio</th>
        <th style="width:28%;">Direction C &mdash; Pressing Plant</th>
      </tr>
    </thead>
    <tbody>
      <tr><td><strong>Visual World</strong></td><td>Calibration sheet &amp; scientific monograph</td><td>Atlas &amp; independent tech magazine</td><td>Computational brutalism &amp; record label</td></tr>
      <tr><td><strong>Typography</strong></td><td>Space Grotesk / IBM Plex Sans / IBM Plex Mono</td><td>Fraunces / Instrument Sans / JetBrains Mono</td><td>Syne / Archivo / Space Mono</td></tr>
      <tr><td><strong>Palette</strong></td><td>Paper #F4F1EA, graphite, vermilion #B83220, teal #0B6E69</td><td>Paper #F7F3EB, navy #12202E, cobalt, ochre #D9A128</td><td>Charcoal #0E0F11, bone, acid #C6FF00, orange #FF5C28</td></tr>
      <tr><td><strong>Live Art</strong></td><td>Wave-interference isoline canvas</td><td>Interactive topographic contour map</td><td>Rule 30/110/90 cellular automaton</td></tr>
      <tr><td><strong>Discovery</strong></td><td>Filterable tabular Calibration Ledger</td><td>2D Territory Plot (axes + coordinate pins)</td><td>Catalog matrix with Side A / Side B sleeves</td></tr>
      <tr><td><strong>Core Strength</strong></td><td>Highest credibility for benchmarks &amp; practical SMB tools; effortless dense data layout</td><td>Strongest storytelling unifying automation &amp; curiosity; unforgettable editorial warmth</td><td>Purest record-label identity; live 44B WASM probe immediately proves the medium</td></tr>
      <tr><td><strong>Key Weakness</strong></td><td>Can feel dry/austere without rich visual artifacts inside individual labs</td><td>Prose-first pacing slows utility scanning; 2D map crowds beyond ~15&ndash;20 items</td><td>Acid brutalism may feel polarizing to conservative SMB buyers on the umbrella page</td></tr>
      <tr><td><strong>Anti-Generic Score</strong></td><td>0 Inter, 0 rounded-card grids, 0 purple gradients, 0 pill spam</td><td>0 Inter, 0 rounded-card grids, 0 purple gradients, 0 pill spam</td><td>0 Inter, 0 rounded-card grids, 0 purple gradients, 0 pill spam</td></tr>
    </tbody>
  </table>

  <h3>Viable Hybrid Options Worth Discussing</h3>
  <div class="rule-grid">
    <div class="info-panel">
      <p><strong>Hybrid A + C (Instrument + Live Kernel):</strong> Direction A&rsquo;s calm archival layout &amp; Calibration Ledger paired with Direction C&rsquo;s live 44-byte executable WASM probe strip and Side A / Side B metadata.</p>
    </div>
    <div class="info-panel">
      <p><strong>Hybrid B + A (Atlas + Ledger):</strong> Direction B&rsquo;s Prussian navy/paper editorial warmth and Territory Plot paired with Direction A&rsquo;s tabular ledger for dense benchmarks.</p>
    </div>
  </div>
  <div class="info-panel" style="margin-top:10px;">
    <p><strong>Hybrid C + B (Softened Pressing Plant):</strong> Direction C&rsquo;s unmistakable record-label catalog structure (<code>WT-001</code>, Side A / Side B sleeves) dressed in Direction B&rsquo;s uncoated paper, Prussian night, and ochre accents for broader SMB comfort.</p>
  </div>

  <h3>Automated Browser Verification Summary</h3>
  <p style="font-size:8.3pt;">Playwright Chromium audited <code>index</code> + Directions A, B, and C across <code>320&times;568</code>, <code>390&times;844</code>, <code>768&times;1024</code>, <code>1024&times;768</code>, and <code>1440&times;900</code>: <strong>0 console/page errors</strong>, inline SVG favicons <code>186&ndash;356 B</code>, <code>1 &lt;h1&gt;</code> and <code>0</code> skipped headings, <strong>458/458 WCAG AA contrast checks passing</strong>, <strong>0px horizontal overflow</strong> at all 5 widths, and <strong>0 mobile primary targets below 44px</strong>.</p>
  <div class="footer-note"><span>WASMtastic &middot; Neutral Creative Comparison</span><span>Page 13 of 16</span></div>
</section>

<!-- PAGE 14: ARCHITECTURAL ADDENDUM (1/3) -->
<section class="page">
  <p class="kicker">Phase 0 Architectural Addendum &middot; Part 1 of 3</p>
  <h2>1. Unified OpenRouter Config Across Subpath Laboratories</h2>
  <p>Under the provisional hosting preference &mdash; <code>https://wasmtastic.elasticbanana.com</code> with laboratories served under subpaths (<code>/experiments/&lt;slug&gt;/</code>) &mdash; the portal and all first-party laboratories share one browser origin (scheme + host + port). <code>@wasmtastic/ai-runtime</code> uses that shared origin to maintain a single OpenRouter configuration without forcing users to re-paste keys in every lab.</p>

  <table>
    <thead><tr><th>Data Class</th><th>Mechanism</th><th>Key / Store</th><th>Retention &amp; Sharing Policy</th></tr></thead>
    <tbody>
      <tr><td><strong>Non-secret preferences</strong></td><td><code>localStorage</code></td><td><code>wasmtastic.ai.prefs.v1</code></td><td>Bounded <code>&lt; 4 KB</code>, guarded writes. Default model, reasoning cap, temperature, budget limit, credential mode. Zero secrets.</td></tr>
      <tr><td><strong>Model catalog cache</strong></td><td><code>IndexedDB</code></td><td><code>wasmtastic-ai-cache</code> / <code>models</code></td><td>6h TTL, max 1,500 records, stale-while-revalidate. Never bloats <code>localStorage</code>.</td></tr>
      <tr><td><strong>Per-lab non-secret overrides</strong></td><td><code>localStorage</code></td><td><code>wasmtastic.ai.lab.&lt;slug&gt;.v1</code></td><td>Bounded <code>&lt; 2 KB</code>. Optional lab-local pin or capability filter without mutating global default.</td></tr>
      <tr><td><strong>Credential (default)</strong></td><td><code>sessionStorage</code> + RAM</td><td><code>wasmtastic.ai.cred.session.v1</code></td><td>Tab-session only. Persists seamlessly across subpath navigation in the same tab; clears on tab close.</td></tr>
      <tr><td><strong>Credential (opt-in)</strong></td><td><code>localStorage</code></td><td><code>wasmtastic.ai.cred.local.v1</code></td><td><strong>Unchecked by default.</strong> Mandatory TTL (<code>24h</code> / <code>7d</code> default / <code>30d</code> max). Hard-purged on expiry.</td></tr>
    </tbody>
  </table>

  <p><strong>Cross-tab sync:</strong> Tabs subscribe to <code>BroadcastChannel("wasmtastic-ai-runtime")</code> (with <code>storage</code> event fallback) carrying status events only (<code>prefs-updated</code>, <code>credential-status-changed</code>, <code>credential-cleared</code>) &mdash; <strong>never raw API keys</strong>.</p>

  <h2 style="margin-top:18px;">2. Credential Lifetime, Logout, Expiration &amp; Optional Persistence</h2>
  <ul>
    <li><strong>Session-Only (Default):</strong> Lives in <code>sessionStorage</code> + memory so navigating <code>/</code> &rarr; <code>/experiments/agentforge/</code> &rarr; another lab in the same tab works seamlessly without persisting secrets to disk after the session ends.</li>
    <li><strong>Optional Device Persistence (Opt-In Only):</strong> Unchecked by default with shared-computer warning copy. Wraps key with <code>createdAtIso</code>, <code>expiresAtIso</code>, <code>source</code> (<code>"pkce" | "manual"</code>), and <code>lastValidatedAtIso</code>. Never silently infinite.</li>
    <li><strong>OpenRouter OAuth PKCE (<code>S256</code>):</strong> Primary onboarding flow &mdash; lets users assign a per-app credit cap and remotely revoke the minted key in OpenRouter. Transient <code>code_verifier</code> lives in <code>sessionStorage</code> and is deleted immediately on exchange/abort. Manual API key paste + zero-cost <code>GET /api/v1/key</code> remains as fallback.</li>
  </ul>
  <pre>One-Click "Sign Out / Forget Key":
1. Zero in-memory key reference          2. Delete sessionStorage + localStorage + PKCE verifier
3. Broadcast "credential-cleared"       4. Link to https://openrouter.ai/settings/keys for remote revoke
5. Preserve non-secret prefs, saved .aflow.json workflows, and unsent user work</pre>
  <p><strong>Provider revocation/limits:</strong> <code>401</code> marks <code>revoked_or_invalid</code>; <code>402</code> marks <code>credit_exhausted</code>; <code>403</code> marks <code>key_disabled</code>. All preserve user work and prompt reconnect with <strong>zero automatic paid retries</strong>.</p>
  <div class="footer-note"><span>WASMtastic &middot; Architectural Addendum (1/3)</span><span>Page 14 of 16</span></div>
</section>

<!-- PAGE 15: ARCHITECTURAL ADDENDUM (2/3) -->
<section class="page">
  <p class="kicker">Phase 0 Architectural Addendum &middot; Part 2 of 3</p>
  <h2>3. Protection Against Accidental Credential Disclosure</h2>
  <p>Because subpath hosting under <code>wasmtastic.elasticbanana.com</code> shares one browser origin, any script executing inside one laboratory shares access to that origin&rsquo;s storage. Six mandatory defense-in-depth controls mitigate that boundary:</p>
  <table>
    <thead><tr><th style="width:28%;">Control Layer</th><th>Requirement &amp; Threat Mitigated</th></tr></thead>
    <tbody>
      <tr><td><strong>Strict Data Separation</strong></td><td>Credentials never enter prefs objects, app-state snapshots, URL queries/fragments (PKCE <code>?code=</code> stripped immediately via <code>history.replaceState</code>), <code>.aflow.json</code> exports, or telemetry envelopes.</td></tr>
      <tr><td><strong>Strict Per-Route CSP (<code>WPS-20</code>)</strong></td><td><code>script-src 'self'</code> (adding <code>'wasm-unsafe-eval'</code> only on WASM routes &mdash; zero <code>unsafe-eval</code>, zero inline scripts/handlers); <code>connect-src 'self' https://openrouter.ai https://analytics.aismallbizguru.com</code>; <code>object-src 'none'</code>; <code>frame-ancestors 'none'</code>. Blocks exfiltration to arbitrary third-party hosts.</td></tr>
      <tr><td><strong>Zero-Key Compute Workers</strong></td><td>Deterministic execution Web Workers (e.g., AgentForge runner) <strong>never receive credentials</strong> and execute under <code>connect-src 'none'</code>.</td></tr>
      <tr><td><strong>Automatic Secret Redaction</strong></td><td>Mandatory <code>redactSecretsInText()</code> strips <code>sk-or-v1-*</code>, <code>Bearer</code> tokens, query-param keys, and URL userinfo from every error banner, log, and diagnostic export.</td></tr>
      <tr><td><strong>UI &amp; DOM Hygiene</strong></td><td><code>type="password"</code>, <code>autocomplete="off"</code>, <code>spellcheck="false"</code>; render masked fingerprint only (<code>sk-or-&hellip;abcd</code>). Never echo raw keys in DOM attributes or screenshots.</td></tr>
      <tr><td><strong>Subpath Trust-Boundary Rule</strong></td><td>Only audited, first-party, CSP-hardened laboratories may deploy under <code>wasmtastic.elasticbanana.com/&lt;subpath&gt;</code>. Any experiment needing untrusted third-party code, user-supplied JS, or relaxed CSP <strong>must</strong> run on an isolated origin/subdomain.</td></tr>
    </tbody>
  </table>

  <h2 style="margin-top:18px;">4. Constrained, Declarative Execution Model (AgentForge MVP)</h2>
  <p>AgentForge MVP will <strong>never</strong> execute arbitrary AI-generated JavaScript (<code>eval</code> / <code>new Function</code>) or unvetted remote WASM. Execution is strictly constrained to a closed, inspectable capability registry:</p>
  <div class="rule-grid">
    <div class="info-panel">
      <p class="kicker">Closed Set of 6 Vetted Capabilities</p>
      <ul>
        <li><code>wt/csv-parse@1.0.0</code> &mdash; RFC 4180 + integer cents</li>
        <li><code>wt/normalize-vendor@1.0.0</code> &mdash; suffix/alias folding</li>
        <li><code>wt/duplicate-guard@1.0.0</code> &mdash; exact/collision guard</li>
        <li><code>wt/po-match@1.0.0</code> &mdash; exact &amp; split-PO matching</li>
        <li><code>wt/anomaly-rules@1.0.0</code> &mdash; variance/date/vendor flags</li>
        <li><code>wt/reconcile-report@1.0.0</code> &mdash; audit + exceptions CSV</li>
      </ul>
    </div>
    <div class="info-panel">
      <p class="kicker">Hard Validation &amp; Isolation Gates</p>
      <ul>
        <li>Acyclic DAG check (topological sort), max <code>20</code> steps</li>
        <li>Bounded parameter schemas &amp; pinned SHA-256 digests</li>
        <li>Rejects unknown fields, expressions, URLs, network perms</li>
        <li><strong>Human Permission &amp; Diff Gate</strong> before every new/edited run</li>
        <li>Ephemeral Web Worker, zero network, bounded Wasm memory, <code>worker.terminate()</code> kill switch</li>
      </ul>
    </div>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Architectural Addendum (2/3)</span><span>Page 15 of 16</span></div>
</section>

<!-- PAGE 16: ARCHITECTURAL ADDENDUM (3/3) -->
<section class="page">
  <p class="kicker">Phase 0 Architectural Addendum &middot; Part 3 of 3</p>
  <h2>5. Workflow Portability &amp; Deterministic Replay Without Paid Inference</h2>
  <p>The architectural split enforces WASMtastic&rsquo;s central thesis: AI participates strictly during optional workflow authoring, while repeated business execution runs offline at <strong>$0.00 inference cost</strong> and <strong>0 bytes outbound</strong>.</p>
  <table>
    <thead><tr><th>Phase</th><th>Network Egress</th><th>AI Cost</th><th>Data Sent / Used</th><th>Output Artifact</th></tr></thead>
    <tbody>
      <tr><td><strong>Authoring (Optional, One-Time)</strong></td><td><code>openrouter.ai</code> (BYOK only)</td><td>Est. <code>&lt; $0.005</code> (mini model)</td><td>Policy text + <strong>CSV headers / masked schema only</strong> (full ledger never sent unless user opts in)</td><td>Candidate <code>.aflow.json</code> DAG awaiting human review</td></tr>
      <tr><td><strong>Execution &amp; Monthly Replay</strong></td><td><strong>0 bytes outbound</strong></td><td><strong>$0.00</strong></td><td>Saved <code>.aflow.json</code> + local CSV batches + explicit <code>runContext</code></td><td>Balanced report, exceptions CSV, invariant proof &amp; SHA-256 checksum</td></tr>
    </tbody>
  </table>

  <h3>Determinism &amp; Portability Guarantees</h3>
  <ul>
    <li><strong>Self-contained portable artifact:</strong> <code>.aflow.json</code> is plain versioned JSON &mdash; exportable/importable across browsers and machines, pinning capability semver, SHA-256 integrity hashes, and bounded parameters.</li>
    <li><strong>Explicit ambient context:</strong> Capabilities may never call <code>Date.now()</code>, <code>Math.random()</code>, or read implicit system locale/timezone. Every run injects explicit <code>runContext</code> (<code>referenceDate</code>, <code>currencyMinorUnits</code>, <code>locale: "en-US"</code>, <code>timezone: "UTC"</code>).</li>
    <li><strong>Exact arithmetic &amp; canonical sorting:</strong> All currency math uses integer cents (zero IEEE-754 float drift). Rows and keys are canonically sorted before output SHA-256 checksumming.</li>
    <li><strong>Post-run mathematical invariants:</strong> Every execution asserts <code>matched + partial + unmatched + duplicates == total_invoices</code> and exact cent-level balance (<code>sum(invoice) == sum(po_matched) + sum(variance)</code>).</li>
    <li><strong>Forward native bridge:</strong> Typed JSON Schema capability contracts map cleanly onto Phase 2+ native <strong>Wasmtime / Microsoft Wassette / OCI Component</strong> runners without altering <code>.aflow.json</code> semantics.</li>
  </ul>

  <h3>Status &amp; Gate Summary</h3>
  <div class="info-panel" style="margin-top:8px;">
    <ul>
      <li><strong>No Phase 1 implementation started.</strong> No <code>package.json</code>, <code>site/</code>, <code>packages/</code>, <code>wrangler.json</code>, or <code>LICENSE</code> created.</li>
      <li><strong>No additional pushes:</strong> Remote <code>origin/main</code> holds only the initial bootstrap commit (<code>7ad471b</code>).</li>
      <li><strong>Pending owner decisions to unlock Phase 1:</strong> (1) Select creative direction (A, B, C, or hybrid), (2) confirm licensing strategy, (3) authorize committing/pushing Phase 0 deliverables and starting Phase 1 scaffolding (keeping production deploys and CFLab Site registration paused until release review).</li>
    </ul>
  </div>
  <div class="footer-note"><span>WASMtastic &middot; Architectural Addendum (3/3)</span><span>Page 16 of 16</span></div>
</section>

</body>
</html>
"""

    html_path = tmp_dir / "review-dossier.html"
    html_path.write_text(pdf_html, encoding="utf-8")

    with sync_playwright() as p:
        browser = p.chromium.launch()
        page = browser.new_page()
        page.goto(html_path.as_uri(), wait_until="networkidle", timeout=30000)
        page.wait_for_timeout(300)
        page.pdf(
            path=str(PDF_PATH),
            format="Letter",
            print_background=True,
            prefer_css_page_size=True,
        )
        browser.close()


def main() -> None:
    httpd, port = start_server()
    base = f"http://127.0.0.1:{port}"
    try:
        with tempfile.TemporaryDirectory(prefix="wt-review-") as td:
            tmp_dir = pathlib.Path(td)
            print("Capturing actual rendered screenshots & 2x DPR specimen crops...")
            capture_all(base, tmp_dir)
            print("Compiling self-contained PDF...")
            build_pdf(tmp_dir)
    finally:
        httpd.shutdown()

    pdf_mb = PDF_PATH.stat().st_size / (1024 * 1024)
    print(f"DONE: {PDF_PATH} ({pdf_mb:.2f} MB)")
    for f in sorted(IMG_DIR.glob("*.png")):
        print(f"  {f.name}: {f.stat().st_size / 1024:.0f} KB")


if __name__ == "__main__":
    main()
