#!/usr/bin/env python3
"""Verify WASMtastic Phase 0 creative direction prototypes in real Chromium via Playwright."""

from __future__ import annotations

import functools
import http.server
import json
import pathlib
import socketserver
import threading
import urllib.parse
from typing import Any

from playwright.sync_api import sync_playwright

ROOT = pathlib.Path(__file__).resolve().parent
SHOTS = ROOT / "screenshots"
SHOTS.mkdir(exist_ok=True)

PAGES = [
    ("index", "index.html"),
    ("direction-a", "direction-a-instrument/index.html"),
    ("direction-b", "direction-b-cartographic/index.html"),
    ("direction-c", "direction-c-pressing-plant/index.html"),
]

VIEWPORTS = [
    (320, 568),
    (390, 844),
    (768, 1024),
    (1024, 768),
    (1440, 900),
]


class QuietHandler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        pass


def start_server() -> tuple[socketserver.TCPServer, int]:
    handler = functools.partial(QuietHandler, directory=str(ROOT))
    httpd = socketserver.TCPServer(("127.0.0.1", 0), handler)
    port = httpd.server_address[1]
    thread = threading.Thread(target=httpd.serve_forever, daemon=True)
    thread.start()
    return httpd, port


CONTRAST_JS = r"""
() => {
  function parseRgb(str) {
    const m = str && str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  }
  function lum([r, g, b]) {
    const f = (c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function ratio(a, b) {
    const l1 = lum(a), l2 = lum(b);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  }
  function effectiveBg(el) {
    let cur = el;
    while (cur) {
      const rgba = parseRgb(getComputedStyle(cur).backgroundColor);
      if (rgba && rgba[3] > 0.85) return rgba;
      cur = cur.parentElement;
    }
    return [255, 255, 255, 1];
  }
  const failures = [];
  let checked = 0;
  const selector = 'h1,h2,h3,p,a,button,dt,dd,th,td,span,strong,li';
  for (const el of document.querySelectorAll(selector)) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    const txt = Array.from(el.childNodes)
      .filter((n) => n.nodeType === Node.TEXT_NODE)
      .map((n) => n.textContent.trim())
      .join(' ');
    if (!txt) continue;
    const fg = parseRgb(cs.color);
    const bg = effectiveBg(el);
    if (!fg || !bg) continue;
    const size = parseFloat(cs.fontSize);
    const weight = parseInt(cs.fontWeight, 10) || 400;
    const isLarge = size >= 24 || (size >= 18.66 && weight >= 700);
    const min = isLarge ? 3.0 : 4.5;
    const r = ratio(fg, bg);
    checked += 1;
    if (r < min) {
      failures.push({
        tag: el.tagName.toLowerCase(),
        text: txt.slice(0, 48),
        ratio: Number(r.toFixed(2)),
        required: min,
        fg: cs.color,
        bg: `rgb(${bg[0]}, ${bg[1]}, ${bg[2]})`,
        size,
        weight
      });
    }
  }
  return { checked, failures };
}
"""

STRUCT_JS = r"""
() => {
  const icon = document.querySelector('link[rel="icon"]');
  const iconHref = icon ? icon.getAttribute('href') || '' : '';
  let iconBytes = 0;
  if (iconHref.startsWith('data:image/svg+xml,')) {
    iconBytes = decodeURIComponent(iconHref.slice('data:image/svg+xml,'.length)).length;
  }
  const h1s = document.querySelectorAll('h1').length;
  const headings = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map((h) => Number(h.tagName[1]));
  const skips = [];
  for (let i = 1; i < headings.length; i++) {
    if (headings[i] > headings[i - 1] + 1) skips.push(`h${headings[i-1]}->h${headings[i]}`);
  }
  const bodySize = parseFloat(getComputedStyle(document.body).fontSize);
  return {
    hasInlineSvgFavicon: iconHref.startsWith('data:image/svg+xml,'),
    iconBytes,
    h1Count: h1s,
    headingSkips: skips,
    bodySize,
    landmarks: {
      header: Boolean(document.querySelector('header')),
      main: Boolean(document.querySelector('main')),
      footer: Boolean(document.querySelector('footer')),
      nav: Boolean(document.querySelector('nav')),
    },
    hasSkipLink: Boolean(document.querySelector('a[href="#main"]')),
  };
}
"""

TARGETS_JS = r"""
() => {
  const bad = [];
  for (const el of document.querySelectorAll('button, nav a, .btn, .cta, .folio-btn, .hw-btn')) {
    const r = el.getBoundingClientRect();
    if (r.width === 0 || r.height === 0) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none') continue;
    if (r.height < 44) {
      bad.push({ tag: el.tagName.toLowerCase(), text: (el.textContent || '').trim().slice(0, 36), h: Number(r.height.toFixed(1)), w: Number(r.width.toFixed(1)) });
    }
  }
  return bad;
}
"""


def main() -> int:
    httpd, port = start_server()
    base = f"http://127.0.0.1:{port}"
    report: dict[str, Any] = {}
    exit_code = 0

    try:
        with sync_playwright() as p:
            browser = p.chromium.launch()
            for slug, rel in PAGES:
                url = f"{base}/{rel}"
                context = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
                page = context.new_page()
                console_errors: list[str] = []
                page_errors: list[str] = []
                page.on("console", lambda msg: console_errors.append(msg.text) if msg.type == "error" else None)
                page.on("pageerror", lambda err: page_errors.append(str(err)))

                page.goto(url, wait_until="networkidle", timeout=20000)
                page.evaluate("() => document.fonts.ready")
                page.wait_for_timeout(350)

                struct = page.evaluate(STRUCT_JS)
                contrast = page.evaluate(CONTRAST_JS)

                # Interactive checks per direction
                interactive_note = ""
                if slug == "direction-a":
                    page.click('[data-filter="curiosity"]')
                    cur_rows = page.locator("#ledger-body tr.is-concept-row").count()
                    page.click('[data-filter="all"]')
                    page.click('#iso-reseed')
                    interactive_note = f"curiosity_filter_rows={cur_rows}"
                elif slug == "direction-b":
                    page.click('.map-pin[data-id="chorus"]')
                    active_title = page.locator("#dossier-title").text_content()
                    page.click('.map-pin[data-id="agentforge"]')
                    interactive_note = f"pin_switched_to={active_title}"
                elif slug == "direction-c":
                    page.click("#run-wasm-btn")
                    page.wait_for_timeout(150)
                    wasm_out = page.locator("#wasm-out").text_content()
                    wasm_status = page.locator("#wasm-status").text_content()
                    page.click('[data-rule="30"]')
                    interactive_note = f"wasm_out={wasm_out} | {wasm_status}"
                    if "50,005,000" not in (wasm_out or ""):
                        exit_code = 1

                # Capture desktop screenshots (viewport + full page)
                if slug != "index":
                    page.evaluate("() => window.scrollTo(0, 0)")
                    page.wait_for_timeout(150)
                    page.screenshot(path=str(SHOTS / f"{slug}-desktop.png"), full_page=False)
                    page.screenshot(path=str(SHOTS / f"{slug}-desktop-full.png"), full_page=True)
                else:
                    page.screenshot(path=str(SHOTS / "index-desktop.png"), full_page=True)

                # Responsive overflow checks
                overflows: dict[str, int] = {}
                mobile_targets: list[dict[str, Any]] = []
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(120)
                    diff = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
                    overflows[f"{w}x{h}"] = int(diff)
                    if w == 390:
                        mobile_targets = page.evaluate(TARGETS_JS)
                        if slug != "index":
                            page.evaluate("() => window.scrollTo(0, 0)")
                            page.wait_for_timeout(150)
                            page.screenshot(path=str(SHOTS / f"{slug}-mobile.png"), full_page=False)
                            page.screenshot(path=str(SHOTS / f"{slug}-mobile-full.png"), full_page=True)

                ok = (
                    not console_errors
                    and not page_errors
                    and struct["hasInlineSvgFavicon"]
                    and struct["iconBytes"] <= 1024
                    and struct["h1Count"] == 1
                    and not struct["headingSkips"]
                    and not contrast["failures"]
                    and all(v <= 1 for v in overflows.values())
                    and not mobile_targets
                )
                if not ok:
                    exit_code = 1

                report[slug] = {
                    "ok": ok,
                    "consoleErrors": console_errors,
                    "pageErrors": page_errors,
                    "structure": struct,
                    "contrastChecked": contrast["checked"],
                    "contrastFailures": contrast["failures"][:10],
                    "overflowPx": overflows,
                    "mobileTargetFailures": mobile_targets,
                    "interactive": interactive_note,
                }
                context.close()
            browser.close()
    finally:
        httpd.shutdown()

    print(json.dumps(report, indent=2))
    return exit_code


if __name__ == "__main__":
    raise SystemExit(main())
