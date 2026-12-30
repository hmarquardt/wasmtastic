#!/usr/bin/env python3
"""Verify WASMtastic preview build (--dist) or live preview Worker (--url) with Playwright."""

from __future__ import annotations

import argparse
import functools
import http.server
import io
import json
import pathlib
import socketserver
import threading
import time
import urllib.error
import urllib.request
from typing import Any

from PIL import Image
from playwright.sync_api import sync_playwright

VIEWPORTS = [(320, 568), (390, 844), (768, 1024), (1024, 768), (1440, 900)]

CONTRAST_JS = r"""
() => {
  function parseRgb(str) {
    const m = str && str.match(/rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?\)/);
    if (!m) return null;
    return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] === undefined ? 1 : Number(m[4])];
  }
  function lum([r, g, b]) {
    const f = (c) => { const s = c / 255; return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4); };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
  }
  function ratio(a, b) { const l1 = lum(a), l2 = lum(b); return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05); }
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
  for (const el of document.querySelectorAll('h1,h2,h3,p,a,button,dt,dd,th,td,span,strong,li')) {
    const r = el.getBoundingClientRect();
    if (r.width < 4 || r.height < 4) continue;
    const cs = getComputedStyle(el);
    if (cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) === 0) continue;
    const txt = Array.from(el.childNodes).filter((n) => n.nodeType === Node.TEXT_NODE).map((n) => n.textContent.trim()).join(' ');
    if (!txt) continue;
    const fg = parseRgb(cs.color), bg = effectiveBg(el);
    if (!fg || !bg) continue;
    const size = parseFloat(cs.fontSize), weight = parseInt(cs.fontWeight, 10) || 400;
    const min = (size >= 24 || (size >= 18.66 && weight >= 700)) ? 3.0 : 4.5;
    const cr = ratio(fg, bg);
    checked += 1;
    if (cr < min) failures.push({ tag: el.tagName.toLowerCase(), text: txt.slice(0, 40), ratio: Number(cr.toFixed(2)), required: min });
  }
  return { checked, failures };
}
"""


LOCAL_PREVIEW_CSP = (
    "default-src 'none'; "
    "style-src 'self'; "
    "img-src 'self' data:; "
    "font-src 'self'; "
    "script-src 'self' 'wasm-unsafe-eval'; "
    "connect-src 'self' https://openrouter.ai; "
    "worker-src 'self'; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "form-action 'self'; "
    "frame-ancestors 'none'"
)


class PreviewHTTPServer(http.server.ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True
    allow_reuse_address = True


class Quiet404Handler(http.server.SimpleHTTPRequestHandler):
    def log_message(self, format: str, *args: Any) -> None:
        pass

    def end_headers(self) -> None:
        self.send_header("Content-Security-Policy", LOCAL_PREVIEW_CSP)
        super().end_headers()

    def send_error(self, code: int, message: str | None = None, explain: str | None = None) -> None:
        if code == 404:
            p = pathlib.Path(self.directory) / "404.html"
            if p.exists():
                body = p.read_bytes()
                self.send_response(404)
                self.send_header("Content-Type", "text/html; charset=utf-8")
                self.send_header("Content-Length", str(len(body)))
                self.end_headers()
                self.wfile.write(body)
                return
        super().send_error(code, message, explain)


def fetch(url: str) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": "WASMtastic-Verifier/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dist", type=pathlib.Path)
    ap.add_argument("--url", type=str)
    ap.add_argument("--commit", type=str, default=None)
    ap.add_argument("--screenshot-dir", type=pathlib.Path, default=None)
    args = ap.parse_args()

    if not args.dist and not args.url:
        ap.error("Specify --dist or --url")

    httpd = None
    live_mode = bool(args.url)
    if args.dist:
        handler = functools.partial(Quiet404Handler, directory=str(args.dist.resolve()))
        httpd = PreviewHTTPServer(("127.0.0.1", 0), handler)
        port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{port}"
    else:
        base = args.url.rstrip("/")

    errors: list[str] = []
    report: dict[str, Any] = {"base": base, "liveMode": live_mode}

    try:
        # 0. In live mode, wait for Workers Static Assets edge propagation before checking
        if live_mode:
            required_ready = [
                ("/version.json", "application/json"),
                ("/registry.json", "application/json"),
                ("/app.js", "javascript"),
                ("/assets/lib/telemetry.js", "javascript"),
                ("/assets/lib/shell-bar.js", "javascript"),
                ("/assets/lib/shell-bar.css", "text/css"),
                ("/assets/lib/ai-runtime/index.js", "javascript"),
                ("/assets/lib/ai-runtime/schema.js", "javascript"),
                ("/assets/lib/ai-runtime/ui/wt-ai-config.css", "text/css"),
                ("/runtime/ai-config/", "text/html"),
                ("/experiments/agentforge/", "text/html"),
                ("/experiments/agentforge/wasm/reconcile_core.wasm", "application/wasm"),
            ]
            deadline = time.monotonic() + 60.0
            consecutive_ok = 0
            last_issue = ""
            while time.monotonic() < deadline:
                all_ok = True
                for rp, expected_ct in required_ready:
                    rs, rhdrs, rbody = fetch(f"{base}{rp}")
                    actual_ct = rhdrs.get("content-type", "").lower()
                    if rs != 200:
                        all_ok = False
                        last_issue = f"{rp} returned HTTP {rs}"
                        break
                    if expected_ct not in actual_ct:
                        all_ok = False
                        last_issue = f"{rp} returned Content-Type '{actual_ct}' (expected '{expected_ct}')"
                        break
                    if rp == "/version.json" and args.commit:
                        try:
                            rv = json.loads(rbody.decode("utf-8"))
                            if rv.get("commit") != args.commit:
                                all_ok = False
                                last_issue = f"/version.json commit {rv.get('commit')} != {args.commit}"
                                break
                        except Exception as exc:
                            all_ok = False
                            last_issue = f"/version.json invalid JSON: {exc}"
                            break
                if all_ok:
                    consecutive_ok += 1
                    if consecutive_ok >= 3:
                        break
                else:
                    consecutive_ok = 0
                time.sleep(3.0)
            if consecutive_ok < 3:
                errors.append(f"Live edge readiness timed out (consecutive_ok={consecutive_ok}/3): {last_issue}")

        # 1. HTTP & Asset checks
        st, hdrs, body = fetch(f"{base}/")
        if st != 200:
            errors.append(f"GET / returned {st}")
        html_text = body.decode("utf-8", errors="ignore")
        if "analytics.aismallbizguru.com" in html_text or "gtag(" in html_text:
            errors.append("Preview HTML must not reference analytics scripts")
        if 'name="robots" content="noindex, nofollow"' not in html_text:
            errors.append("Preview HTML missing noindex, nofollow meta tag")

        if live_mode:
            if "noindex" not in hdrs.get("x-robots-tag", "").lower():
                errors.append("Live preview missing X-Robots-Tag: noindex, nofollow")
            csp = hdrs.get("content-security-policy", "")
            if "'wasm-unsafe-eval'" not in csp or "analytics.aismallbizguru.com" in csp:
                errors.append(f"Unexpected live CSP: {csp}")
            if hdrs.get("x-content-type-options", "").lower() != "nosniff":
                errors.append("Missing X-Content-Type-Options: nosniff")
            if hdrs.get("x-frame-options", "").upper() != "DENY":
                errors.append("Missing X-Frame-Options: DENY")
            if not hdrs.get("strict-transport-security"):
                errors.append("Missing Strict-Transport-Security on HTTPS")

        st_v, hdrs_v, body_v = fetch(f"{base}/version.json")
        if st_v != 200:
            errors.append(f"GET /version.json returned {st_v}")
        else:
            ver = json.loads(body_v.decode("utf-8"))
            report["version"] = ver
            if args.commit and ver.get("commit") != args.commit:
                errors.append(f"/version.json commit mismatch: {ver.get('commit')} != {args.commit}")
            if live_mode and "no-store" not in hdrs_v.get("cache-control", "").lower():
                errors.append("/version.json missing Cache-Control: no-store")

        st_r, _, body_r = fetch(f"{base}/robots.txt")
        if st_r != 200 or "disallow: /" not in body_r.decode("utf-8", errors="ignore").lower():
            errors.append(f"Invalid preview /robots.txt (status={st_r})")

        st_og, hdrs_og, body_og = fetch(f"{base}/assets/og-wasmtastic.png")
        if st_og != 200 or not hdrs_og.get("content-type", "").startswith("image/png"):
            errors.append(f"OG image check failed (status={st_og}, ct={hdrs_og.get('content-type')})")
        else:
            im = Image.open(io.BytesIO(body_og))
            if im.size != (1200, 630):
                errors.append(f"OG image dimensions {im.size} != (1200, 630)")
            report["ogImage"] = f"{im.size[0]}x{im.size[1]}"

        st_404, _, body_404 = fetch(f"{base}/does-not-exist-preview-probe")
        if st_404 != 404:
            errors.append(f"Unknown route returned {st_404} instead of 404")
        elif 'name="robots" content="noindex, nofollow"' not in body_404.decode("utf-8", errors="ignore"):
            errors.append("404.html missing noindex meta tag")

        # 2. Rendered Browser Verification
        with sync_playwright() as p:
            browser = p.chromium.launch()
            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
            page = ctx.new_page()
            console_errors: list[str] = []
            page_errors: list[str] = []
            failed_requests: list[str] = []
            loaded_200_paths: set[str] = set()
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on("requestfailed", lambda r: failed_requests.append(f"{r.url} ({r.failure})"))
            page.on(
                "response",
                lambda r: loaded_200_paths.add(r.url)
                if r.status == 200
                else failed_requests.append(f"HTTP {r.status} {r.url}")
                if r.status >= 400
                else None,
            )

            try:
                page.goto(f"{base}/", wait_until="networkidle", timeout=25000)
                page.evaluate("() => document.fonts.ready")
                page.wait_for_timeout(350)

                # Explicitly verify critical ES module & data requests loaded (SSR must not mask broken JS)
                for suffix in ("/app.js", "/assets/lib/telemetry.js", "/registry.json"):
                    if not any(u.endswith(suffix) for u in loaded_200_paths):
                        errors.append(f"Expected HTTP 200 browser load for {suffix}")

                h1_count = page.locator("h1").count()
                h1_text = (page.locator("h1").first.text_content() or "").strip()
                if h1_count != 1:
                    errors.append(f"Expected 1 <h1>, got {h1_count}")
                if "AI DESIGNS IT" not in h1_text or "YOUR BROWSER" not in h1_text:
                    errors.append(f"Unexpected <h1> copy: {h1_text}")
                body_text = page.locator("body").text_content() or ""
                if "Milestone 1.3" in body_text or "First Release in Development" in body_text:
                    errors.append("Stale milestone/development copy found on homepage")

                # Verify registry loaded into catalog
                page.wait_for_selector(".cat-card", timeout=5000)
                cat_count = page.locator(".cat-card").count()
                report["catalogCards"] = cat_count

                # Verify inline SVG favicon
                icon_href = page.locator('link[rel="icon"]').get_attribute("href") or ""
                if not icon_href.startswith("data:image/svg+xml,"):
                    errors.append("Missing inline SVG data-URI favicon")

                # Execute real 44-byte WASM kernel
                page.click("#run-wasm-btn")
                page.wait_for_timeout(150)
                wasm_out = page.locator("#wasm-out").text_content() or ""
                if "50,005,000" not in wasm_out:
                    errors.append(f"WASM kernel failed or unexpected output: {wasm_out}")
                report["wasmOutput"] = wasm_out

                # Contrast check
                contrast = page.evaluate(CONTRAST_JS)
                report["contrastChecked"] = contrast["checked"]
                if contrast["failures"]:
                    errors.append(f"Contrast failures: {contrast['failures'][:5]}")

                # Heading hierarchy
                skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const s = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) s.push(`h${hs[i-1]}->h${hs[i]}`);
                  return s;
                }""")
                if skips:
                    errors.append(f"Skipped heading levels: {skips}")

                if args.screenshot_dir:
                    args.screenshot_dir.mkdir(parents=True, exist_ok=True)
                    page.screenshot(path=str(args.screenshot_dir / "m1-1-desktop.png"), full_page=False)
                    page.screenshot(path=str(args.screenshot_dir / "m1-1-desktop-full.png"), full_page=True)

                # Responsive overflow & mobile target size
                overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(120)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, nav a, .btn')) {
                            const r = el.getBoundingClientRect();
                            if (r.width === 0 || r.height === 0) continue;
                            if (r.height < 44) bad.push({ text: (el.textContent || '').trim(), h: r.height });
                          }
                          return bad;
                        }""")
                        if bad_targets:
                            errors.append(f"Mobile targets < 44px: {bad_targets}")
                        if args.screenshot_dir:
                            page.screenshot(path=str(args.screenshot_dir / "m1-1-mobile.png"), full_page=False)
                            page.screenshot(path=str(args.screenshot_dir / "m1-1-mobile-full.png"), full_page=True)

                report["overflowPx"] = overflows

                # E2E Check A: Shared AI runtime session credential persistence across subpath navigation
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto(f"{base}/runtime/ai-config/", wait_until="networkidle", timeout=25000)
                page.evaluate("() => document.fonts.ready")
                fake_key = "sk-or-v1-" + "testsessiononly1234"
                page.locator("#ai-config #key-input").fill(fake_key)
                page.locator("#ai-config #save-btn").click()
                page.wait_for_timeout(100)
                fp1 = page.locator("#ai-config #fp").text_content() or ""
                if "1234" not in fp1:
                    errors.append(f"AI config failed to save session key: {fp1}")

                # Navigate to AgentForge in the SAME tab and verify credential persists without re-entry!
                page.goto(f"{base}/experiments/agentforge/", wait_until="networkidle", timeout=25000)
                page.evaluate("() => document.fonts.ready")
                page.locator(".ai-details summary").click()
                fp2 = page.locator("#af-ai-config #fp").text_content() or ""
                if "1234" not in fp2:
                    errors.append(f"Session credential did not persist across subpaths: {fp2}")
                page.locator("#af-ai-config #signout-btn").click()
                fp3 = page.locator("#af-ai-config #fp").text_content() or ""
                if "Not configured" not in fp3:
                    errors.append(f"Sign Out did not clear session credential: {fp3}")
                report["sessionCredentialPersistence"] = "verified (save -> navigate -> persisted -> signOut cleared)"

                # E2E Check B: AgentForge Q1 execution, 4/4 invariants, 7 status counts, parameter enforcement, Q2 replay, benchmark
                outbound_exec = []
                page.on("request", lambda r: outbound_exec.append(r.url) if not r.url.startswith(base) and not r.url.startswith("data:") else None)
                page.click("#btn-approve-run")
                page.wait_for_function("() => (document.getElementById('proof-banner')?.textContent || '').includes('4/4 invariants verified')", timeout=8000)
                proof_q1 = page.locator("#proof-banner").text_content() or ""
                if "Worker exec reqs: 0" not in proof_q1:
                    errors.append(f"Expected 0 Worker exec requests on Q1: {proof_q1}")
                if outbound_exec:
                    errors.append(f"AgentForge execution leaked external requests: {outbound_exec}")

                counts_q1 = {
                    k: (page.locator(f"#{k}").text_content() or "").strip()
                    for k in ("cnt-exact", "cnt-var-ok", "cnt-var-flag", "cnt-split", "cnt-dup", "cnt-unmatched", "cnt-date-flag")
                }
                if counts_q1 != {
                    "cnt-exact": "2",
                    "cnt-var-ok": "1",
                    "cnt-var-flag": "1",
                    "cnt-split": "4",
                    "cnt-dup": "1",
                    "cnt-unmatched": "1",
                    "cnt-date-flag": "0",
                }:
                    errors.append(f"Unexpected Q1 7-bucket counts: {counts_q1}")

                # Verify dateWindowDays (5) and allowSplitPo (false) are enforced live
                page.locator("#date-days").fill("5")
                page.click("#btn-approve-run")
                page.wait_for_function("() => Number(document.getElementById('cnt-date-flag')?.textContent || '0') > 0", timeout=8000)
                date_flag_val = int((page.locator("#cnt-date-flag").text_content() or "0").strip())

                page.locator("#date-days").fill("30")
                page.locator("#allow-split-po").uncheck()
                page.click("#btn-approve-run")
                page.wait_for_function("() => (document.getElementById('cnt-split')?.textContent || '') === '0'", timeout=8000)
                split_off_val = (page.locator("#cnt-split").text_content() or "").strip()
                page.locator("#allow-split-po").check()

                page.click("#btn-load-q2")
                page.click("#btn-approve-run")
                page.wait_for_function("() => (document.getElementById('proof-banner')?.textContent || '').includes('7/7 rows')", timeout=8000)
                proof_q2 = page.locator("#proof-banner").text_content() or ""
                report["agentforgeQ1"] = proof_q1[:110]
                report["agentforgeQ1Counts"] = counts_q1
                report["agentforgeDateWindow5Flags"] = date_flag_val
                report["agentforgeSplitDisabledCount"] = split_off_val
                report["agentforgeQ2"] = proof_q2[:110]
                report["agentforgeExecutionExternalRequests"] = len(outbound_exec)

                page.click("#btn-run-bench")
                page.wait_for_function("() => document.querySelectorAll('#bench-body tr').length === 3", timeout=15000)
                report["agentforgeBenchmarkRows"] = page.locator("#bench-body tr").count()

                if args.screenshot_dir:
                    page.screenshot(path=str(args.screenshot_dir / "m1-3-agentforge-desktop.png"), full_page=True)

                af_over_1440 = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                page.set_viewport_size({"width": 390, "height": 844})
                page.wait_for_timeout(120)
                af_over_390 = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                report["agentforgeOverflowPx"] = {"390x844": af_over_390, "1440x900": af_over_1440}
                if af_over_390 > 1 or af_over_1440 > 1:
                    errors.append(f"AgentForge horizontal overflow: 390={af_over_390}px, 1440={af_over_1440}px")
                if args.screenshot_dir:
                    page.screenshot(path=str(args.screenshot_dir / "m1-3-agentforge-mobile.png"), full_page=False)
            except Exception as exc:
                errors.append(f"Browser verification exception: {type(exc).__name__}: {exc}")
                try:
                    report["catalogHtmlSample"] = page.locator("#catalog-list").inner_html()[:400]
                except Exception:
                    pass

            if console_errors:
                errors.append(f"Console errors: {console_errors}")
            if page_errors:
                errors.append(f"Page errors: {page_errors}")
            if failed_requests:
                errors.append(f"Failed requests: {failed_requests}")
            browser.close()
    finally:
        if httpd:
            httpd.shutdown()

    report["errors"] = errors
    report["ok"] = len(errors) == 0
    print(json.dumps(report, indent=2))
    return 0 if not errors else 1


if __name__ == "__main__":
    raise SystemExit(main())
