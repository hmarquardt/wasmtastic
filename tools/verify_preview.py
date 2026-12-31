#!/usr/bin/env python3
"""Verify WASMtastic preview build (--dist) or live preview Worker (--url) with Playwright."""

from __future__ import annotations

import argparse
import functools
import http.server
import io
import json
import pathlib
import re
import socketserver
import tempfile
import threading
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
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

LOCAL_PRODUCTION_CSP = (
    "default-src 'none'; "
    "style-src 'self'; "
    "img-src 'self' data:; "
    "font-src 'self'; "
    "script-src 'self' 'wasm-unsafe-eval'; "
    "connect-src 'self' https://openrouter.ai https://analytics.aismallbizguru.com; "
    "worker-src 'self'; "
    "object-src 'none'; "
    "base-uri 'none'; "
    "form-action 'self'; "
    "frame-ancestors 'none'; "
    "upgrade-insecure-requests"
)

SITE_ID_RE = re.compile(r"^as_[A-Za-z0-9]{8,64}$")
PRODUCTION_ORIGIN = "https://wasmtastic.elasticbanana.com"

ANALYTICS_VIOLATION_PATTERNS = (
    r"googletagmanager\.com",
    r"google-analytics\.com",
    r"\bgtag\s*\(",
    r"connect\.facebook\.net",
    r"plausible\.io",
    r"umami\.is",
    r"cdn\.mxpnl\.com",
    r"posthog\.com",
    r"lab\.aismallbizguru\.com",
)


class PreviewHTTPServer(http.server.ThreadingHTTPServer):
    request_queue_size = 128
    daemon_threads = True
    allow_reuse_address = True


class Quiet404Handler(http.server.SimpleHTTPRequestHandler):
    def __init__(self, *args: Any, directory: str | None = None, csp: str = LOCAL_PREVIEW_CSP, **kwargs: Any) -> None:
        self._csp = csp
        super().__init__(*args, directory=directory, **kwargs)

    def log_message(self, format: str, *args: Any) -> None:
        pass

    def end_headers(self) -> None:
        self.send_header("Content-Security-Policy", self._csp)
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


class _NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req: Any, fp: Any, code: int, msg: str, headers: Any, newurl: str) -> None:
        return None


def fetch(url: str) -> tuple[int, dict[str, str], bytes]:
    req = urllib.request.Request(url, headers={"User-Agent": "WASMtastic-Verifier/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=20) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def fetch_no_redirect(url: str) -> tuple[int, dict[str, str], bytes]:
    opener = urllib.request.build_opener(_NoRedirect)
    req = urllib.request.Request(url, headers={"User-Agent": "WASMtastic-Verifier/1.0"})
    try:
        with opener.open(req, timeout=20) as resp:
            return resp.status, {k.lower(): v for k, v in resp.headers.items()}, resp.read()
    except urllib.error.HTTPError as e:
        return e.code, {k.lower(): v for k, v in e.headers.items()}, e.read()


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--dist", type=pathlib.Path)
    ap.add_argument("--url", type=str)
    ap.add_argument("--commit", type=str, default=None)
    ap.add_argument("--screenshot-dir", type=pathlib.Path, default=None)
    ap.add_argument("--environment", choices=["preview", "production"], default="preview")
    ap.add_argument("--analytics-site-id", type=str, default=None)
    ap.add_argument("--check-www", action="store_true")
    args = ap.parse_args(argv)

    if not args.dist and not args.url:
        ap.error("Specify --dist or --url")
    is_production = args.environment == "production"
    if is_production and (not args.analytics_site_id or not SITE_ID_RE.fullmatch(args.analytics_site_id)):
        ap.error("Production verification requires a valid --analytics-site-id (as_...)")

    httpd = None
    live_mode = bool(args.url)
    if args.dist:
        handler = functools.partial(
            Quiet404Handler,
            directory=str(args.dist.resolve()),
            csp=LOCAL_PRODUCTION_CSP if is_production else LOCAL_PREVIEW_CSP,
        )
        httpd = PreviewHTTPServer(("127.0.0.1", 0), handler)
        port = httpd.server_address[1]
        threading.Thread(target=httpd.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{port}"
    else:
        base = args.url.rstrip("/")

    errors: list[str] = []
    report: dict[str, Any] = {
        "base": base,
        "liveMode": live_mode,
        "environment": args.environment,
    }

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
                ("/assets/og-agentforge.png", "image/png"),
                ("/experiments/local-audit-desk/", "text/html"),
                ("/experiments/local-audit-desk/app.js", "javascript"),
                ("/assets/lib/duckdb/manifest.json", "json"),
                ("/assets/lib/duckdb/duckdb-browser.mjs", "javascript"),
                ("/assets/og-localauditdesk.png", "image/png"),
            ]
            if is_production:
                required_ready.extend(
                    [
                        ("/sitemap.xml", "xml"),
                        ("/assets/analytics.js", "javascript"),
                        ("/assets/og-wasmtastic.png", "image/png"),
                    ]
                )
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
        for pattern in ANALYTICS_VIOLATION_PATTERNS:
            if re.search(pattern, html_text, re.I):
                errors.append(f"Unauthorized analytics reference detected on /: {pattern}")
        if is_production:
            if 'name="robots" content="noindex' in html_text.lower():
                errors.append("Production / must not declare noindex meta")
            if "public alpha" not in html_text.lower():
                errors.append("Production / must clearly identify the public alpha")
            expected_tag = f'<script defer src="/assets/analytics.js" data-site="{args.analytics_site_id}"></script>'
            if expected_tag not in html_text:
                errors.append("Production / missing self-hosted CFLab analytics tag with exact Site ID")
        else:
            if "analytics.aismallbizguru.com" in html_text or "analytics.js" in html_text or "gtag(" in html_text:
                errors.append("Preview HTML must not reference analytics scripts")
            if 'name="robots" content="noindex, nofollow"' not in html_text:
                errors.append("Preview HTML missing noindex, nofollow meta tag")

        if is_production:
            st_af, _, body_af = fetch(f"{base}/experiments/agentforge/")
            if st_af != 200:
                errors.append(f"GET /experiments/agentforge/ returned {st_af}")
            else:
                af_html = body_af.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in af_html.lower():
                    errors.append("Production AgentForge page must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in af_html:
                    errors.append("Production AgentForge page missing CFLab analytics tag/Site ID")
                if "og-agentforge.png" not in af_html:
                    errors.append("Production AgentForge page missing og-agentforge.png social card")
                if "not yet live-verified" not in af_html.lower():
                    errors.append("Production AgentForge page must label authenticated OpenRouter as not yet live-verified")
                if "public alpha" not in af_html.lower():
                    errors.append("Production AgentForge page must identify the public alpha")
            st_cfg, _, body_cfg = fetch(f"{base}/runtime/ai-config/")
            if st_cfg != 200:
                errors.append(f"GET /runtime/ai-config/ returned {st_cfg}")
            else:
                cfg_html = body_cfg.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex, nofollow"' not in cfg_html:
                    errors.append("Production /runtime/ai-config/ must remain noindex")
                if "not yet live-verified" not in cfg_html.lower():
                    errors.append("Production /runtime/ai-config/ must label authenticated OpenRouter as not yet live-verified")
                if "public alpha" not in cfg_html.lower():
                    errors.append("Production /runtime/ai-config/ must identify the public alpha")
            st_lad, _, body_lad = fetch(f"{base}/experiments/local-audit-desk/")
            if st_lad != 200:
                errors.append(f"GET /experiments/local-audit-desk/ returned {st_lad}")
            else:
                lad_html = body_lad.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in lad_html.lower():
                    errors.append("Production Local Audit Desk must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in lad_html:
                    errors.append("Production Local Audit Desk missing CFLab analytics tag/Site ID")
                if "og-localauditdesk.png" not in lad_html:
                    errors.append("Production Local Audit Desk missing og-localauditdesk.png social card")
                if "public alpha" not in lad_html.lower():
                    errors.append("Production Local Audit Desk must identify the public alpha")
            st_sm, _, body_sm = fetch(f"{base}/sitemap.xml")
            if st_sm != 200:
                errors.append(f"Production /sitemap.xml returned {st_sm}")
            else:
                try:
                    root = ET.fromstring(body_sm)
                    ns = {"sm": "http://www.sitemaps.org/schemas/sitemap/0.9"}
                    locs = [n.text or "" for n in root.findall("sm:url/sm:loc", ns)]
                    if f"{PRODUCTION_ORIGIN}/" not in locs:
                        errors.append("Production sitemap missing homepage URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/agentforge/" not in locs:
                        errors.append("Production sitemap missing AgentForge URL")
                    for loc in locs:
                        if not loc.startswith(PRODUCTION_ORIGIN + "/"):
                            errors.append(f"Production sitemap has foreign URL: {loc}")
                        if "/runtime/" in loc or "/404" in loc:
                            errors.append(f"Production sitemap includes non-indexable URL: {loc}")
                    report["sitemapUrls"] = locs
                except ET.ParseError as exc:
                    errors.append(f"Invalid production sitemap.xml: {exc}")

        if live_mode:
            csp = hdrs.get("content-security-policy", "")
            if "'wasm-unsafe-eval'" not in csp:
                errors.append("Live CSP missing 'wasm-unsafe-eval'")
            if is_production:
                if "analytics.aismallbizguru.com" not in csp:
                    errors.append("Production CSP must allow the CFLab collector origin")
                if "noindex" in hdrs.get("x-robots-tag", "").lower():
                    errors.append("Production / must not send X-Robots-Tag: noindex")
                if "https://openrouter.ai" not in csp:
                    errors.append("Production CSP must allow OpenRouter BYOK origin")
            else:
                if "noindex" not in hdrs.get("x-robots-tag", "").lower():
                    errors.append("Live preview missing X-Robots-Tag: noindex, nofollow")
                if "analytics.aismallbizguru.com" in csp:
                    errors.append(f"Unexpected live preview CSP: {csp}")
            if "'unsafe-eval'" in csp or "'unsafe-inline'" in csp:
                errors.append("Live CSP must not contain unsafe-eval or unsafe-inline")
            if hdrs.get("x-content-type-options", "").lower() != "nosniff":
                errors.append("Missing X-Content-Type-Options: nosniff")
            if hdrs.get("x-frame-options", "").upper() != "DENY":
                errors.append("Missing X-Frame-Options: DENY")
            if not hdrs.get("strict-transport-security"):
                errors.append("Missing Strict-Transport-Security on HTTPS")
            if not hdrs.get("referrer-policy"):
                errors.append("Missing Referrer-Policy")
            if not hdrs.get("permissions-policy"):
                errors.append("Missing Permissions-Policy")
            if is_production:
                st_cfg_h, hdrs_cfg, _ = fetch(f"{base}/runtime/ai-config/")
                if st_cfg_h == 200 and "noindex" not in hdrs_cfg.get("x-robots-tag", "").lower():
                    errors.append("Production /runtime/ai-config/ must send X-Robots-Tag: noindex")
                if args.check_www:
                    host = "wasmtastic.elasticbanana.com"
                    st_w, hdrs_w, _ = fetch_no_redirect(f"https://www.{host}/")
                    loc_w = hdrs_w.get("location", "")
                    if st_w not in (301, 308) or not loc_w.startswith(f"https://{host}"):
                        errors.append(f"www canonical redirect failed: HTTP {st_w} Location {loc_w!r}")
                    st_h, hdrs_h, _ = fetch_no_redirect(f"http://{host}/")
                    loc_h = hdrs_h.get("location", "")
                    if st_h not in (301, 308) or not loc_h.startswith("https://"):
                        errors.append(f"HTTP->HTTPS redirect failed: HTTP {st_h} Location {loc_h!r}")

        st_v, hdrs_v, body_v = fetch(f"{base}/version.json")
        if st_v != 200:
            errors.append(f"GET /version.json returned {st_v}")
        else:
            ver = json.loads(body_v.decode("utf-8"))
            report["version"] = ver
            if args.commit and ver.get("commit") != args.commit:
                errors.append(f"/version.json commit mismatch: {ver.get('commit')} != {args.commit}")
            expected_env = "production" if is_production else "preview"
            if ver.get("environment") != expected_env:
                errors.append(f"/version.json environment {ver.get('environment')!r} != {expected_env!r}")
            if live_mode and "no-store" not in hdrs_v.get("cache-control", "").lower():
                errors.append("/version.json missing Cache-Control: no-store")

        st_r, _, body_r = fetch(f"{base}/robots.txt")
        robots_text = body_r.decode("utf-8", errors="ignore")
        if is_production:
            if st_r != 200 or "allow: /" not in robots_text.lower() or f"sitemap: {PRODUCTION_ORIGIN}/sitemap.xml" not in robots_text.lower():
                errors.append(f"Invalid production /robots.txt (status={st_r})")
            if "disallow: /\n" in robots_text.lower():
                errors.append("Production /robots.txt must not disallow the whole site")
        else:
            if st_r != 200 or "disallow: /" not in robots_text.lower():
                errors.append(f"Invalid preview /robots.txt (status={st_r})")

        for card_path, card_key in (
            ("/assets/og-wasmtastic.png", "ogImage"),
            ("/assets/og-agentforge.png", "ogAgentforgeImage"),
            ("/assets/og-localauditdesk.png", "ogLocalAuditImage"),
        ):
            st_og, hdrs_og, body_og = fetch(f"{base}{card_path}")
            if st_og != 200 or not hdrs_og.get("content-type", "").startswith("image/png"):
                errors.append(f"OG image check failed for {card_path} (status={st_og}, ct={hdrs_og.get('content-type')})")
            else:
                im = Image.open(io.BytesIO(body_og))
                if im.size != (1200, 630):
                    errors.append(f"OG image dimensions for {card_path} {im.size} != (1200, 630)")
                report[card_key] = f"{im.size[0]}x{im.size[1]}"

        st_404, _, body_404 = fetch(f"{base}/does-not-exist-preview-probe")
        body_404_text = body_404.decode("utf-8", errors="ignore")
        if st_404 != 404:
            errors.append(f"Unknown route returned {st_404} instead of 404")
        else:
            if 'name="robots" content="noindex, nofollow"' not in body_404_text:
                errors.append("404.html missing noindex meta tag")
            if "analytics.js" in body_404_text or "analytics.aismallbizguru.com" in body_404_text:
                errors.append("404.html must not load analytics")
            if 'rel="canonical"' in body_404_text:
                errors.append("404.html must not declare a canonical URL")

        # 2. Rendered Browser Verification
        with sync_playwright() as p:
            browser = p.chromium.launch()
            analytics_payloads: list[dict[str, Any]] = []

            def intercept_analytics(route: Any) -> None:
                req = route.request
                cors_headers = {
                    "Access-Control-Allow-Origin": "*",
                    "Access-Control-Allow-Methods": "POST, OPTIONS",
                    "Access-Control-Allow-Headers": "Content-Type",
                }
                if req.method == "OPTIONS":
                    route.fulfill(status=204, headers=cors_headers)
                    return
                try:
                    analytics_payloads.append(json.loads(req.post_data or "{}"))
                except Exception:
                    analytics_payloads.append({"__raw__": req.post_data})
                route.fulfill(status=204, headers=cors_headers, body="")

            ctx = browser.new_context(viewport={"width": 1440, "height": 900}, device_scale_factor=1)
            ctx.route("https://analytics.aismallbizguru.com/**", intercept_analytics)
            openrouter_bodies: list[dict[str, Any]] = []

            def intercept_openrouter(route: Any) -> None:
                req = route.request
                if req.method == "POST" and "/chat/completions" in req.url:
                    try:
                        openrouter_bodies.append(json.loads(req.post_data or "{}"))
                    except Exception:
                        openrouter_bodies.append({"__raw__": req.post_data})
                    draft = {
                        "sql": "SELECT COUNT(*) AS order_count FROM sales_orders",
                        "explanation": "Counts all rows in sales_orders to show the total order volume.",
                    }
                    body = json.dumps(
                        {
                            "id": "chatcmpl-wasmtest",
                            "model": "openai/gpt-4.1-mini",
                            "choices": [{"message": {"content": json.dumps(draft)}, "finish_reason": "stop"}],
                            "usage": {"prompt_tokens": 120, "completion_tokens": 40, "cost": 0.00003},
                        }
                    )
                    route.fulfill(status=200, headers={"Content-Type": "application/json"}, body=body)
                else:
                    route.continue_()

            ctx.route("https://openrouter.ai/**", intercept_openrouter)
            page = ctx.new_page()
            console_errors: list[str] = []
            page_errors: list[str] = []
            failed_requests: list[str] = []
            loaded_200_paths: set[str] = set()
            page.on("console", lambda m: console_errors.append(m.text) if m.type == "error" else None)
            page.on("pageerror", lambda e: page_errors.append(str(e)))
            page.on(
                "requestfailed",
                lambda r: None
                if (is_production and r.url.startswith("https://analytics.aismallbizguru.com/"))
                else failed_requests.append(f"{r.url} ({r.failure})"),
            )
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
                if "ai designs it" not in h1_text.lower() or "your browser runs it" not in h1_text.lower():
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

                # Analytics behavior: production host sends one CFLab pageview; preview/local sends nothing.
                page.wait_for_timeout(250)
                if is_production and live_mode:
                    if not analytics_payloads:
                        errors.append("Production did not emit a CFLab pageview beacon")
                    else:
                        pv = analytics_payloads[0]
                        if pv.get("site") != args.analytics_site_id:
                            errors.append(f"Analytics payload Site ID mismatch: {pv.get('site')}")
                        if pv.get("kind") != "pageview" or pv.get("name") != "pageview":
                            errors.append(f"Analytics payload was not a pageview: {pv}")
                        if pv.get("path") != "/":
                            errors.append(f"Analytics payload path should be '/' only: {pv.get('path')!r}")
                        if any(k in pv for k in ("prompt", "invoice", "csv", "key", "credential", "query")):
                            errors.append(f"Analytics payload included forbidden sensitive field: {pv.keys()}")
                    report["analyticsPayload"] = {
                        k: analytics_payloads[0].get(k)
                        for k in ("site", "kind", "name", "path", "utm")
                        if analytics_payloads and k in analytics_payloads[0]
                    }
                elif analytics_payloads:
                    errors.append(
                        f"Analytics must stay inert on preview/localhost (captured {len(analytics_payloads)} beacon(s))"
                    )

                if is_production and live_mode:
                    # UTM capture: all five standard parameters transmitted with clean canonical URL.
                    analytics_payloads.clear()
                    utm_url = (
                        f"{base}/?utm_source=wps&utm_medium=social&utm_campaign=launch"
                        "&utm_content=card&utm_term=alpha"
                    )
                    page.goto(utm_url, wait_until="networkidle", timeout=25000)
                    page.wait_for_timeout(300)
                    canon = page.evaluate(
                        "() => (document.querySelector('link[rel=\"canonical\"]') || {}).getAttribute?.('href') || ''"
                    )
                    if "utm_" in (canon or "").lower():
                        errors.append(f"Canonical URL reflected UTM parameters: {canon}")
                    expected_utm = {
                        "source": "wps",
                        "medium": "social",
                        "campaign": "launch",
                        "content": "card",
                        "term": "alpha",
                    }
                    if not analytics_payloads:
                        errors.append("UTM landing page did not emit a CFLab pageview")
                    else:
                        utm = analytics_payloads[0].get("utm") or {}
                        if utm != expected_utm:
                            errors.append(f"UTM payload mismatch: {utm}")
                        if analytics_payloads[0].get("path") != "/":
                            errors.append(f"Analytics UTM payload path not clean: {analytics_payloads[0].get('path')!r}")
                    report["utmPayload"] = expected_utm if analytics_payloads else None

                    # DNT and GPC opt-out: zero beacons when enabled.
                    for mode_name, init_script in (
                        (
                            "dnt",
                            "try { Object.defineProperty(navigator, 'doNotTrack', { get: () => '1', configurable: true }); } catch {}"
                            "try { Object.defineProperty(window, 'doNotTrack', { get: () => '1', configurable: true }); } catch {}",
                        ),
                        (
                            "gpc",
                            "try { Object.defineProperty(navigator, 'globalPrivacyControl', { get: () => true, configurable: true }); } catch {}",
                        ),
                    ):
                        opt_ctx = browser.new_context(viewport={"width": 1280, "height": 800})
                        opt_ctx.add_init_script(init_script)
                        opt_payloads: list[dict[str, Any]] = []

                        def opt_route(route: Any, sink: list[dict[str, Any]] = opt_payloads) -> None:
                            req = route.request
                            if req.method != "OPTIONS":
                                try:
                                    sink.append(json.loads(req.post_data or "{}"))
                                except Exception:
                                    sink.append({"__raw__": req.post_data})
                            route.fulfill(
                                status=204,
                                headers={
                                    "Access-Control-Allow-Origin": "*",
                                    "Access-Control-Allow-Methods": "POST, OPTIONS",
                                    "Access-Control-Allow-Headers": "Content-Type",
                                },
                                body="",
                            )

                        opt_ctx.route("https://analytics.aismallbizguru.com/**", opt_route)
                        opt_page = opt_ctx.new_page()
                        try:
                            opt_page.goto(f"{base}/", wait_until="networkidle", timeout=25000)
                            opt_page.wait_for_timeout(300)
                            if opt_payloads:
                                errors.append(f"Analytics emitted a beacon despite {mode_name.upper()} opt-out")
                        finally:
                            opt_ctx.close()
                    report["privacyOptOut"] = "verified (DNT + GPC block beacons)"

                    # Return to clean homepage for the remaining AgentForge/AI checks.
                    page.goto(f"{base}/", wait_until="networkidle", timeout=25000)
                    page.evaluate("() => document.fonts.ready")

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

                # E2E Check C: Local Audit Desk (WT-002)
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto(f"{base}/experiments/local-audit-desk/", wait_until="networkidle", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                for _ in range(160):
                    ds_count = page.locator(".lad-dataset-card").count()
                    q_status = page.locator("#query-status").text_content() or ""
                    if ds_count == 5 and "Completed locally" in q_status:
                        break
                    page.wait_for_timeout(250)
                if page.locator(".lad-dataset-card").count() != 5:
                    errors.append(f"Local Audit Desk demo datasets not loaded: {page.locator('.lad-dataset-card').count()}/5")
                if "Loaded 5 synthetic datasets" not in (page.locator("#dataset-status").text_content() or ""):
                    errors.append(f"Local Audit Desk dataset status unexpected: {page.locator('#dataset-status').text_content()!r}")
                if page.locator(".lad-example-item").count() != 6:
                    errors.append(f"Local Audit Desk expected 6 example queries, got {page.locator('.lad-example-item').count()}")
                datasets_text = page.locator("#dataset-list").text_content() or ""
                for fmt in ("csv", "json", "parquet"):
                    if fmt not in datasets_text.lower():
                        errors.append(f"Local Audit Desk demo dataset list missing {fmt} format")
                if "36 rows" not in (page.locator("#results-meta").text_content() or ""):
                    errors.append(f"Local Audit Desk initial example result unexpected: {page.locator('#results-meta').text_content()!r}")
                local_outbound: list[str] = []
                page.on(
                    "request",
                    lambda r: local_outbound.append(r.url)
                    if not r.url.startswith(base) and not r.url.startswith("data:") and not r.url.startswith("blob:")
                    else None,
                )

                # Cross-system join across CSV + JSON + Parquet
                page.locator('[data-example-run="cross-system-accounts"]').click()
                for _ in range(80):
                    if "12 rows" in (page.locator("#results-meta").text_content() or ""):
                        break
                    page.wait_for_timeout(150)
                if "12 rows" not in (page.locator("#results-meta").text_content() or ""):
                    errors.append(f"Local Audit Desk cross-system join unexpected: {page.locator('#results-meta').text_content()!r}")
                report["localAuditDeskCrossJoin"] = (page.locator("#results-meta").text_content() or "").strip()
                report["localAuditDeskCrossJoin"] = (page.locator("#results-meta").text_content() or "").strip()

                # Local Audit Desk accessibility & responsive checks (after dynamic content is rendered)
                lad_h1 = page.locator("h1").count()
                if lad_h1 != 1:
                    errors.append(f"Local Audit Desk expected 1 <h1>, got {lad_h1}")
                lad_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if lad_skips:
                    errors.append(f"Local Audit Desk skipped heading levels: {lad_skips}")
                lad_contrast = page.evaluate(CONTRAST_JS)
                report["localAuditContrastChecked"] = lad_contrast["checked"]
                if lad_contrast["failures"]:
                    errors.append(f"Local Audit Desk contrast failures: {lad_contrast['failures'][:5]}")

                # Save workflow, validate replacement dataset, reload, replay
                page.locator("#workflow-name").fill("Cross-system review")
                page.locator("#btn-save-workflow").click()
                page.wait_for_timeout(200)
                if page.locator(".lad-workflow-card").count() != 1:
                    errors.append("Local Audit Desk failed to save workflow recipe")
                page.locator('[data-remove-dataset="customer_profiles"]').click()
                page.wait_for_timeout(250)
                replay_btn = page.locator("[data-workflow-replay]").first
                if replay_btn.count() and not replay_btn.is_disabled():
                    errors.append("Local Audit Desk replay should be disabled when required dataset is missing")
                if "Missing required dataset" not in (page.locator(".lad-workflow-card").first.text_content() or ""):
                    errors.append("Local Audit Desk workflow did not show missing-dataset validation error")
                page.locator("#btn-load-demo").click()
                for _ in range(80):
                    if page.locator(".lad-dataset-card").count() == 5 and replay_btn.count() and not replay_btn.is_disabled():
                        break
                    page.wait_for_timeout(200)
                if replay_btn.is_disabled():
                    errors.append("Local Audit Desk workflow remained invalid after reloading demo datasets")
                replay_btn.click()
                for _ in range(80):
                    if "12 rows" in (page.locator("#results-meta").text_content() or ""):
                        break
                    page.wait_for_timeout(150)
                report["localAuditDeskReplay"] = (page.locator("#results-meta").text_content() or "").strip()

                # CSV and Parquet result exports
                with page.expect_download(timeout=10000) as dl_csv:
                    page.locator("#btn-export-csv").click()
                csv_download = dl_csv.value
                csv_path = csv_download.path()
                csv_text = pathlib.Path(csv_path).read_text(encoding="utf-8", errors="replace")
                if not csv_text.startswith("customer_id,") or "loyalty_tier" not in csv_text.splitlines()[0]:
                    errors.append(f"Local Audit Desk CSV export header unexpected: {csv_text[:80]!r}")
                with page.expect_download(timeout=10000) as dl_pq:
                    page.locator("#btn-export-parquet").click()
                pq_download = dl_pq.value
                pq_bytes = pathlib.Path(pq_download.path()).read_bytes()
                if len(pq_bytes) < 12 or pq_bytes[:4] != b"PAR1":
                    errors.append(f"Local Audit Desk Parquet export invalid (bytes={len(pq_bytes)})")
                report["localAuditDeskExports"] = {
                    "csv": csv_download.suggested_filename,
                    "parquet": pq_download.suggested_filename,
                    "parquetBytes": len(pq_bytes),
                }

                # Upload a CSV file via the file input
                with tempfile.NamedTemporaryFile("w", suffix=".csv", delete=False, encoding="utf-8") as tf:
                    tf.write("id,name,amount\n1,Alpha,10\n2,Beta,20\n")
                    upload_path = tf.name
                try:
                    page.locator("#file-input").set_input_files(upload_path)
                    for _ in range(60):
                        if page.locator(".lad-dataset-card").count() == 6:
                            break
                        page.wait_for_timeout(150)
                    if page.locator(".lad-dataset-card").count() != 6:
                        errors.append("Local Audit Desk CSV file upload did not add a dataset")
                finally:
                    try:
                        pathlib.Path(upload_path).unlink()
                    except OSError:
                        pass

                # Workflow export + import round-trip
                with page.expect_download(timeout=10000) as dl_wf:
                    page.locator("[data-workflow-export]").first.click()
                wf_download = dl_wf.value
                wf_path = wf_download.path()
                wf_json = json.loads(pathlib.Path(wf_path).read_text(encoding="utf-8"))
                if wf_json.get("schema") != "wasmtastic.audit-workflow/v0.1":
                    errors.append(f"Local Audit Desk workflow export schema unexpected: {wf_json.get('schema')!r}")
                page.locator("[data-workflow-delete]").first.click()
                page.wait_for_timeout(150)
                page.locator("#workflow-import").set_input_files(wf_path)
                for _ in range(40):
                    if page.locator(".lad-workflow-card").count() == 1:
                        break
                    page.wait_for_timeout(150)
                if page.locator(".lad-workflow-card").count() != 1:
                    errors.append("Local Audit Desk workflow import failed")
                if "Imported workflow" not in (page.locator("#workflow-status").text_content() or ""):
                    errors.append(f"Local Audit Desk workflow import status unexpected: {page.locator('#workflow-status').text_content()!r}")

                # SQL boundary policy blocks remote file reads before execution
                page.locator("#sql-editor").fill("SELECT * FROM read_csv_auto('https://example.com/private.csv')")
                page.locator("#btn-run-sql").click()
                page.wait_for_timeout(200)
                if "SQL blocked" not in (page.locator("#query-status").text_content() or ""):
                    errors.append(f"Local Audit Desk SQL policy did not block remote read: {page.locator('#query-status').text_content()!r}")
                if local_outbound:
                    errors.append(f"Local Audit Desk execution leaked external requests: {local_outbound}")

                # Experimental AI authoring: schema-only prompt, explicit approval gate (intercepted, zero paid calls)
                page.locator(".lad-ai-config summary").click()
                page.locator("#lad-ai-config #key-input").fill("sk-or-v1-" + "localtestkey000000")
                page.locator("#lad-ai-config #save-btn").click()
                page.wait_for_timeout(150)
                page.locator("#ai-question").fill("How many sales orders are there?")
                history_before = page.locator("#history-count").text_content() or ""
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                for _ in range(80):
                    if page.locator("#ai-output").is_visible() and page.locator("#btn-ai-approve-run").is_enabled():
                        break
                    page.wait_for_timeout(200)
                if not page.locator("#ai-output").is_visible():
                    errors.append("Local Audit Desk AI draft output did not appear")
                if page.locator("#history-count").text_content() != history_before:
                    errors.append("Local Audit Desk executed generated SQL before explicit approval")
                if not openrouter_bodies:
                    errors.append("Local Audit Desk AI generation did not send OpenRouter request")
                else:
                    sent = openrouter_bodies[0]
                    user_content = ""
                    for msg in sent.get("messages", []):
                        if msg.get("role") == "user":
                            user_content += str(msg.get("content", ""))
                    if "sales_orders" not in user_content:
                        errors.append("Local Audit Desk AI prompt missing schema metadata")
                    if "Northwind Traders" in user_content or "C001\n" in user_content:
                        errors.append("Local Audit Desk AI prompt leaked business records by default")
                    if sent.get("response_format", {}).get("type") != "json_schema":
                        errors.append("Local Audit Desk AI request missing strict JSON schema")
                page.locator("#btn-ai-approve-run").click()
                for _ in range(80):
                    if "1 row" in (page.locator("#results-meta").text_content() or ""):
                        break
                    page.wait_for_timeout(150)
                if "1 row" not in (page.locator("#results-meta").text_content() or ""):
                    errors.append(f"Local Audit Desk approved AI SQL did not run: {page.locator('#results-meta').text_content()!r}")
                if "150" not in (page.locator("#results-body tr").first.text_content() or ""):
                    errors.append(f"Local Audit Desk approved AI SQL result unexpected: {page.locator('#results-body tr').first.text_content()!r}")
                report["localAuditDeskAiApproval"] = "verified (draft not executed until approval; schema-only prompt)"
                report["localAuditDeskExternalRequests"] = [u for u in local_outbound if "openrouter.ai" not in u]

                # Actual Worker network boundary probe in an isolated page (bypasses SQL policy layer)
                boundary_page = ctx.new_page()
                boundary_external: list[str] = []
                boundary_page.on(
                    "request",
                    lambda r: boundary_external.append(r.url)
                    if not r.url.startswith(base)
                    and not r.url.startswith("data:")
                    and not (is_production and r.url.startswith("https://analytics.aismallbizguru.com/"))
                    else None,
                )
                try:
                    boundary_page.goto(f"{base}/experiments/local-audit-desk/", wait_until="networkidle", timeout=30000)
                    for _ in range(160):
                        if boundary_page.locator(".lad-dataset-card").count() == 5:
                            break
                        boundary_page.wait_for_timeout(250)
                    boundary_probe = boundary_page.evaluate(
                        """async () => {
                          try {
                            await window.__localAuditDesk.state.engine.queryInternal(
                              "SELECT * FROM read_csv_auto('https://example.com/boundary-probe.csv')"
                            );
                            return 'unexpected-success';
                          } catch (error) {
                            return 'blocked:' + String(error && error.message ? error.message : error);
                          }
                        }"""
                    )
                    if not str(boundary_probe).startswith("blocked:"):
                        errors.append(f"Local Audit Desk Worker network boundary failed: {boundary_probe}")
                    if boundary_external:
                        errors.append(f"Local Audit Desk Worker network boundary leaked external requests: {boundary_external}")
                    report["localAuditDeskWorkerBoundary"] = str(boundary_probe)[:120]
                finally:
                    boundary_page.close()

                # Local Audit Desk responsive overflow & 44px target checks after full dynamic render
                lad_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(120)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    lad_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Local Audit Desk horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if bad_targets:
                            errors.append(f"Local Audit Desk mobile targets < 44px: {bad_targets[:6]}")
                report["localAuditOverflowPx"] = lad_overflows
                page.set_viewport_size({"width": 1440, "height": 900})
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
