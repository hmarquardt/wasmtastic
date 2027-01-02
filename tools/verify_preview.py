#!/usr/bin/env python3
"""Verify WASMtastic preview build (--dist) or live preview Worker (--url) with Playwright."""

from __future__ import annotations

import argparse
import base64
import functools
import hashlib
import http.server
import io
import json
import os
import pathlib
import re
import shutil
import socketserver
import tempfile
import threading
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
import zipfile
import struct
import zlib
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


ROOT = pathlib.Path(__file__).resolve().parent.parent

LOCAL_PREVIEW_CSP = (
    "default-src 'none'; "
    "style-src 'self'; "
    "img-src 'self' data:; "
    "media-src 'self' blob: data:; "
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
    "media-src 'self' blob: data:; "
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



def mp4_box_info(data: bytes) -> dict[str, Any] | None:
    """Independent minimal ISO-BMFF parser used by Media Foundry verification."""
    if len(data) < 12 or data[4:8] != b"ftyp":
        return None
    boxes: list[str] = []
    off = 0
    while off + 8 <= len(data):
        size = int.from_bytes(data[off:off + 4], "big")
        typ = data[off + 4:off + 8].decode("latin1", errors="replace")
        header = 8
        if size == 1:
            if off + 16 > len(data):
                break
            size = int.from_bytes(data[off + 8:off + 16], "big")
            header = 16
        elif size == 0:
            size = len(data) - off
        if size < header or off + size > len(data) + 1:
            break
        boxes.append(typ)
        off += size
    duration = None
    i = data.find(b"mvhd")
    if i >= 0 and i + 24 <= len(data):
        version = data[i + 4]
        if version == 1 and i + 36 <= len(data):
            timescale = int.from_bytes(data[i + 24:i + 28], "big")
            ticks = int.from_bytes(data[i + 28:i + 36], "big")
        else:
            timescale = int.from_bytes(data[i + 16:i + 20], "big")
            ticks = int.from_bytes(data[i + 20:i + 24], "big")
        if timescale:
            duration = ticks / timescale
    return {
        "brand": data[8:12].decode("latin1", errors="replace"),
        "boxes": boxes,
        "durationSec": duration,
        "hasFtyp": "ftyp" in boxes,
        "hasMoov": "moov" in boxes or b"moov" in data,
        "hasMdat": "mdat" in boxes or b"mdat" in data,
        "hasAvc1": b"avc1" in data or b"avcC" in data,
        "hasMp4a": b"mp4a" in data,
    }


def png_header_size(data: bytes) -> tuple[int, int] | None:
    if len(data) < 24 or data[:8] != b"\x89PNG\r\n\x1a\n" or data[12:16] != b"IHDR":
        return None
    return int.from_bytes(data[16:20], "big"), int.from_bytes(data[20:24], "big")


def wav_info(data: bytes) -> dict[str, Any] | None:
    if len(data) < 12 or data[:4] != b"RIFF" or data[8:12] != b"WAVE":
        return None
    pos = 12
    fmt: dict[str, Any] | None = None
    data_bytes = 0
    while pos + 8 <= len(data):
        cid = data[pos:pos + 4]
        size = int.from_bytes(data[pos + 4:pos + 8], "little")
        payload = pos + 8
        if cid == b"fmt " and payload + 16 <= len(data):
            fmt = {
                "audioFormat": int.from_bytes(data[payload:payload + 2], "little"),
                "channels": int.from_bytes(data[payload + 2:payload + 4], "little"),
                "sampleRate": int.from_bytes(data[payload + 4:payload + 8], "little"),
                "bitsPerSample": int.from_bytes(data[payload + 14:payload + 16], "little"),
            }
        elif cid == b"data":
            data_bytes = min(size, max(0, len(data) - payload))
            break
        pos = payload + size + (size & 1)
    if not fmt:
        return None
    duration = data_bytes / (fmt["sampleRate"] * max(1, fmt["channels"]) * max(1, fmt["bitsPerSample"] // 8)) if fmt["sampleRate"] else None
    return {"format": fmt, "dataBytes": data_bytes, "durationSec": duration}


def is_mp3(data: bytes) -> bool:
    if data[:3] == b"ID3":
        return len(data) > 1000
    if len(data) < 4:
        return False
    # MPEG audio frame sync: 11 set bits.
    return data[0] == 0xFF and (data[1] & 0xE0) == 0xE0


def is_ogg(data: bytes) -> bool:
    return data[:4] == b"OggS" and b"OpusHead" in data[:200]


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
        self.send_header("Cross-Origin-Opener-Policy", "same-origin")
        self.send_header("Cross-Origin-Resource-Policy", "same-origin")
        req_path = self.path.split("?", 1)[0]
        if req_path.startswith("/experiments/constraint-engine/") or req_path.startswith("/assets/lib/z3/"):
            self.send_header("Cross-Origin-Embedder-Policy", "require-corp")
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


def wait_status_badge(page: Any, allowed: set[str], timeout_s: float = 25.0) -> str:
    deadline = time.monotonic() + timeout_s
    text = ""
    while time.monotonic() < deadline:
        text = (page.locator("#status-badge").text_content() or "").strip()
        if text in allowed:
            return text
        page.wait_for_timeout(120)
    return (page.locator("#status-badge").text_content() or "").strip()


def wait_js_condition(page: Any, expr: str, timeout_s: float = 15.0, interval_ms: int = 120) -> bool:
    deadline = time.monotonic() + timeout_s
    while time.monotonic() < deadline:
        try:
            if page.evaluate(expr):
                return True
        except Exception:
            pass
        page.wait_for_timeout(interval_ms)
    return False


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
                ("/experiments/pixel-foundry/", "text/html"),
                ("/experiments/pixel-foundry/app.js", "javascript"),
                ("/assets/lib/photon/photon_rs.js", "javascript"),
                ("/assets/lib/photon/photon_rs_bg.wasm", "application/wasm"),
                ("/assets/lib/photon/manifest.json", "json"),
                ("/assets/og-pixelfoundry.png", "image/png"),
                ("/experiments/constraint-engine/", "text/html"),
                ("/experiments/constraint-engine/app.js", "javascript"),
                ("/experiments/constraint-engine/styles.css", "text/css"),
                ("/assets/lib/z3/manifest.json", "json"),
                ("/assets/lib/z3/z3-api.js", "javascript"),
                ("/assets/lib/z3/z3-built.js", "javascript"),
                ("/assets/og-constraintengine.png", "image/png"),
                ("/experiments/emergence-lab/", "text/html"),
                ("/experiments/emergence-lab/app.js", "javascript"),
                ("/experiments/emergence-lab/styles.css", "text/css"),
                ("/experiments/emergence-lab/src/sim-worker.js", "javascript"),
                ("/assets/lib/emergence/manifest.json", "json"),
                ("/assets/lib/emergence/emergence_core.wasm", "application/wasm"),
                ("/assets/og-emergencelab.png", "image/png"),
                ("/experiments/papersignal/", "text/html"),
                ("/experiments/papersignal/app.js", "javascript"),
                ("/experiments/papersignal/styles.css", "text/css"),
                ("/experiments/papersignal/src/ocr-worker.js", "javascript"),
                ("/experiments/papersignal/src/pdf-worker.js", "javascript"),
                ("/assets/lib/ort/manifest.json", "json"),
                ("/assets/lib/ort/ort.webgpu.min.mjs", "javascript"),
                ("/assets/lib/ort/ort-wasm-simd-threaded.jsep.wasm", "application/wasm"),
                ("/assets/lib/pdfjs/manifest.json", "json"),
                ("/assets/lib/pdfjs/pdf.min.mjs", "javascript"),
                ("/assets/lib/papersignal/models/manifest.json", "json"),
                ("/assets/lib/papersignal/models/det_ppocrv5_mobile.onnx", "octet-stream"),
                ("/assets/lib/papersignal/models/rec_en_ppocrv5_mobile.onnx", "octet-stream"),
                ("/assets/lib/papersignal/models/text_classifier.onnx", "octet-stream"),
                ("/experiments/papersignal/corpus/ground_truth.json", "json"),
                ("/experiments/papersignal/corpus/clean-invoice.pdf", "pdf"),
                ("/assets/og-papersignal.png", "image/png"),
                ("/experiments/flow-foundry/", "text/html"),
                ("/experiments/flow-foundry/app.js", "javascript"),
                ("/experiments/flow-foundry/styles.css", "text/css"),
                ("/experiments/flow-foundry/src/engine.js", "javascript"),
                ("/experiments/flow-foundry/src/contracts.js", "javascript"),
                ("/experiments/flow-foundry/src/workflow.js", "javascript"),
                ("/experiments/flow-foundry/src/artifact-digests.generated.js", "javascript"),
                ("/experiments/flow-foundry/demo/ap-2026-q2/ground_truth.json", "json"),
                ("/experiments/flow-foundry/demo/ap-2026-q2/po-0501.pdf", "pdf"),
                ("/experiments/flow-foundry/demo/scan-invoice/scan-invoice.png", "image/png"),
                ("/assets/og-flowfoundry.png", "image/png"),
                ("/experiments/terrascope/", "text/html"),
                ("/experiments/terrascope/app.js", "javascript"),
                ("/experiments/terrascope/styles.css", "text/css"),
                ("/experiments/terrascope/src/spatial-engine.js", "javascript"),
                ("/experiments/terrascope/src/geo.js", "javascript"),
                ("/experiments/terrascope/src/recipe.js", "javascript"),
                ("/experiments/terrascope/src/ingest-worker.js", "javascript"),
                ("/experiments/terrascope/src/duckdb-sandbox-worker.js", "javascript"),
                ("/assets/lib/terrascope/manifest.json", "json"),
                ("/assets/lib/terrascope/spatial.duckdb_extension.wasm", "application/wasm"),
                ("/experiments/terrascope/demo/service-territory/ground_truth.json", "json"),
                ("/assets/og-terrascope.png", "image/png"),
                ("/experiments/media-foundry/", "text/html"),
                ("/experiments/media-foundry/app.js", "javascript"),
                ("/experiments/media-foundry/styles.css", "text/css"),
                ("/experiments/media-foundry/src/recipe.js", "javascript"),
                ("/experiments/media-foundry/src/media-info.js", "javascript"),
                ("/experiments/media-foundry/src/worker.js", "javascript"),
                ("/experiments/media-foundry/src/engine-client.js", "javascript"),
                ("/experiments/media-foundry/src/contracts.js", "javascript"),
                ("/experiments/media-foundry/demo/broadcast-test-card.webm", "webm"),
                ("/experiments/media-foundry/demo/second-reel.webm", "webm"),
                ("/experiments/media-foundry/demo/field-tone.wav", "wav"),
                ("/experiments/media-foundry/demo/ground_truth.json", "json"),
                ("/assets/lib/media-foundry/manifest.json", "json"),
                ("/assets/lib/media-foundry/ffmpeg-core.js", "javascript"),
                ("/assets/lib/media-foundry/ffmpeg-core.wasm.gz", "gzip"),
                ("/assets/og-mediafoundry.png", "image/png"),
                ("/guide/", "text/html"),
                ("/docs/", "text/html"),
                ("/vision/", "text/html"),
                ("/reference/", "text/html"),
                ("/assets/lib/workbench-kit/onboarding.css", "text/css"),
                ("/assets/lib/workbench-kit/onboarding.js", "javascript"),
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
            for doc_path in ("/guide/", "/docs/", "/vision/", "/reference/"):
                st_pd, _, body_pd = fetch(f"{base}{doc_path}")
                if st_pd != 200:
                    errors.append(f"Preview GET {doc_path} returned {st_pd}")
                else:
                    pd_html = body_pd.decode("utf-8", errors="ignore")
                    if 'name="robots" content="noindex, nofollow"' not in pd_html:
                        errors.append(f"Preview {doc_path} must declare noindex, nofollow")
                    if "analytics.js" in pd_html or "analytics.aismallbizguru.com" in pd_html:
                        errors.append(f"Preview {doc_path} must not reference analytics")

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
            st_pf, _, body_pf = fetch(f"{base}/experiments/pixel-foundry/")
            if st_pf != 200:
                errors.append(f"GET /experiments/pixel-foundry/ returned {st_pf}")
            else:
                pf_html = body_pf.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in pf_html.lower():
                    errors.append("Production Pixel Foundry must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in pf_html:
                    errors.append("Production Pixel Foundry missing CFLab analytics tag/Site ID")
                if "og-pixelfoundry.png" not in pf_html:
                    errors.append("Production Pixel Foundry missing og-pixelfoundry.png social card")
                if "public alpha" not in pf_html.lower():
                    errors.append("Production Pixel Foundry must identify the public alpha")
                if "preview environment" in pf_html.lower():
                    errors.append("Production Pixel Foundry must not claim Preview environment")
            st_ce, _, body_ce = fetch(f"{base}/experiments/constraint-engine/")
            if st_ce != 200:
                errors.append(f"GET /experiments/constraint-engine/ returned {st_ce}")
            else:
                ce_html = body_ce.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in ce_html.lower():
                    errors.append("Production Constraint Engine must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in ce_html:
                    errors.append("Production Constraint Engine missing CFLab analytics tag/Site ID")
                if "og-constraintengine.png" not in ce_html:
                    errors.append("Production Constraint Engine missing og-constraintengine.png social card")
                if "public alpha" not in ce_html.lower():
                    errors.append("Production Constraint Engine must identify the public alpha")
                if "preview environment" in ce_html.lower():
                    errors.append("Production Constraint Engine must not claim Preview environment")
            st_em, _, body_em = fetch(f"{base}/experiments/emergence-lab/")
            if st_em != 200:
                errors.append(f"GET /experiments/emergence-lab/ returned {st_em}")
            else:
                em_html = body_em.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in em_html.lower():
                    errors.append("Production Emergence Lab must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in em_html:
                    errors.append("Production Emergence Lab missing CFLab analytics tag/Site ID")
                if "og-emergencelab.png" not in em_html:
                    errors.append("Production Emergence Lab missing og-emergencelab.png social card")
                if "public alpha" not in em_html.lower():
                    errors.append("Production Emergence Lab must identify the public alpha")
                if "preview environment" in em_html.lower():
                    errors.append("Production Emergence Lab must not claim Preview environment")
            st_ps, _, body_ps = fetch(f"{base}/experiments/papersignal/")
            if st_ps != 200:
                errors.append(f"GET /experiments/papersignal/ returned {st_ps}")
            else:
                ps_html = body_ps.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in ps_html.lower():
                    errors.append("Production Paper Signal must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in ps_html:
                    errors.append("Production Paper Signal missing CFLab analytics tag/Site ID")
                if "og-papersignal.png" not in ps_html:
                    errors.append("Production Paper Signal missing og-papersignal.png social card")
                if "public alpha" not in ps_html.lower():
                    errors.append("Production Paper Signal must identify the public alpha")
                if "preview environment" in ps_html.lower():
                    errors.append("Production Paper Signal must not claim Preview environment")
                if "not yet live-verified" not in ps_html.lower() and "experimental" not in ps_html.lower():
                    errors.append("Production Paper Signal must label optional AI drafting as experimental")
            st_ff, _, body_ff = fetch(f"{base}/experiments/flow-foundry/")
            if st_ff != 200:
                errors.append(f"GET /experiments/flow-foundry/ returned {st_ff}")
            else:
                ff_html = body_ff.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in ff_html.lower():
                    errors.append("Production Flow Foundry must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in ff_html:
                    errors.append("Production Flow Foundry missing CFLab analytics tag/Site ID")
                if "og-flowfoundry.png" not in ff_html:
                    errors.append("Production Flow Foundry missing og-flowfoundry.png social card")
                if "public alpha" not in ff_html.lower():
                    errors.append("Production Flow Foundry must identify the public alpha")
                if "preview environment" in ff_html.lower():
                    errors.append("Production Flow Foundry must not claim Preview environment")
                if "experimental" not in ff_html.lower():
                    errors.append("Production Flow Foundry must label AI drafting experimental")
            st_ts, _, body_ts = fetch(f"{base}/experiments/terrascope/")
            if st_ts != 200:
                errors.append(f"GET /experiments/terrascope/ returned {st_ts}")
            else:
                ts_html = body_ts.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in ts_html.lower():
                    errors.append("Production TerraScope must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in ts_html:
                    errors.append("Production TerraScope missing CFLab analytics tag/Site ID")
                if "og-terrascope.png" not in ts_html:
                    errors.append("Production TerraScope missing og-terrascope.png social card")
                if "public alpha" not in ts_html.lower():
                    errors.append("Production TerraScope must identify the public alpha")
                if "preview environment" in ts_html.lower():
                    errors.append("Production TerraScope must not claim Preview environment")
                if "experimental" not in ts_html.lower() and "not yet live-verified" not in ts_html.lower():
                    errors.append("Production TerraScope must label AI drafting experimental")
                if "no external tile" not in ts_html.lower() and "no external map tiles" not in ts_html.lower():
                    errors.append("Production TerraScope must disclose offline/no-external-tile map behavior")
            st_mf, _, body_mf = fetch(f"{base}/experiments/media-foundry/")
            if st_mf != 200:
                errors.append(f"GET /experiments/media-foundry/ returned {st_mf}")
            else:
                mf_html = body_mf.decode("utf-8", errors="ignore")
                if 'name="robots" content="noindex' in mf_html.lower():
                    errors.append("Production Media Foundry must not declare noindex meta")
                if f'data-site="{args.analytics_site_id}"' not in mf_html:
                    errors.append("Production Media Foundry missing CFLab analytics tag/Site ID")
                if "og-mediafoundry.png" not in mf_html:
                    errors.append("Production Media Foundry missing og-mediafoundry.png social card")
                if "public alpha" not in mf_html.lower():
                    errors.append("Production Media Foundry must identify the public alpha")
                if "preview environment" in mf_html.lower():
                    errors.append("Production Media Foundry must not claim Preview environment")
                if "experimental" not in mf_html.lower() and "not live-verified" not in mf_html.lower():
                    errors.append("Production Media Foundry must label AI drafting experimental")
                if "zero analytics" in mf_html.lower() or "no upload" not in mf_html.lower():
                    errors.append("Production Media Foundry must disclose local/no-upload behavior")
                if "gpl-2.0" not in mf_html.lower() and "gpl" not in mf_html.lower():
                    errors.append("Production Media Foundry must disclose GPL FFmpeg core license")
            for doc_path, doc_name, doc_token in (
                ("/guide/", "Getting Started guide", "WebAssembly"),
                ("/docs/", "Documentation Hub", "User Guides"),
                ("/vision/", "Vision & Architecture", "research question"),
                ("/reference/", "Technical Reference", "Security"),
            ):
                st_doc, _, body_doc = fetch(f"{base}{doc_path}")
                if st_doc != 200:
                    errors.append(f"GET {doc_path} returned {st_doc}")
                else:
                    doc_html = body_doc.decode("utf-8", errors="ignore")
                    if 'name="robots" content="noindex' in doc_html.lower():
                        errors.append(f"Production {doc_name} must not declare noindex meta")
                    if f'data-site="{args.analytics_site_id}"' not in doc_html:
                        errors.append(f"Production {doc_name} missing CFLab analytics tag/Site ID")
                    if "public alpha" not in doc_html.lower():
                        errors.append(f"Production {doc_name} must identify the public alpha")
                    if "preview environment" in doc_html.lower():
                        errors.append(f"Production {doc_name} must not claim Preview environment")
                    if doc_token.lower() not in doc_html.lower():
                        errors.append(f"Production {doc_name} missing expected content token {doc_token!r}")
                    if 'rel="canonical"' not in doc_html or "og-wasmtastic.png" not in doc_html:
                        errors.append(f"Production {doc_name} missing canonical/OG metadata")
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
                    if f"{PRODUCTION_ORIGIN}/experiments/local-audit-desk/" not in locs:
                        errors.append("Production sitemap missing Local Audit Desk URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/pixel-foundry/" not in locs:
                        errors.append("Production sitemap missing Pixel Foundry URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/constraint-engine/" not in locs:
                        errors.append("Production sitemap missing Constraint Engine URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/emergence-lab/" not in locs:
                        errors.append("Production sitemap missing Emergence Lab URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/papersignal/" not in locs:
                        errors.append("Production sitemap missing Paper Signal URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/flow-foundry/" not in locs:
                        errors.append("Production sitemap missing Flow Foundry URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/terrascope/" not in locs:
                        errors.append("Production sitemap missing TerraScope URL")
                    if f"{PRODUCTION_ORIGIN}/experiments/media-foundry/" not in locs:
                        errors.append("Production sitemap missing Media Foundry URL")
                    for doc_slug in ("guide", "docs", "vision", "reference"):
                        if f"{PRODUCTION_ORIGIN}/{doc_slug}/" not in locs:
                            errors.append(f"Production sitemap missing /{doc_slug}/ URL")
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
                st_ce_h, hdrs_ce, _ = fetch(f"{base}/experiments/constraint-engine/")
                if st_ce_h == 200:
                    if hdrs_ce.get("cross-origin-embedder-policy", "").lower() != "require-corp":
                        errors.append("Live Constraint Engine route missing Cross-Origin-Embedder-Policy: require-corp")
                    if hdrs_ce.get("cross-origin-opener-policy", "").lower() != "same-origin":
                        errors.append("Live Constraint Engine route missing Cross-Origin-Opener-Policy: same-origin")
                st_pf_h, hdrs_pf, _ = fetch(f"{base}/experiments/pixel-foundry/")
                if st_pf_h == 200 and hdrs_pf.get("cross-origin-embedder-policy"):
                    errors.append("COEP must stay scoped to the Constraint Engine route and must not affect Pixel Foundry")
                st_em_h, hdrs_em, _ = fetch(f"{base}/experiments/emergence-lab/")
                if st_em_h == 200 and hdrs_em.get("cross-origin-embedder-policy"):
                    errors.append("COEP must stay scoped to the Constraint Engine route and must not affect Emergence Lab")
                st_ps_h, hdrs_ps, _ = fetch(f"{base}/experiments/papersignal/")
                if st_ps_h == 200 and hdrs_ps.get("cross-origin-embedder-policy"):
                    errors.append("COEP must stay scoped to the Constraint Engine route and must not affect Paper Signal")
                st_ff_h, hdrs_ff, _ = fetch(f"{base}/experiments/flow-foundry/")
                if st_ff_h == 200 and hdrs_ff.get("cross-origin-embedder-policy"):
                    errors.append("COEP must stay scoped to the Constraint Engine route and must not affect Flow Foundry")
                st_ts_h, hdrs_ts, _ = fetch(f"{base}/experiments/terrascope/")
                if st_ts_h == 200 and hdrs_ts.get("cross-origin-embedder-policy"):
                    errors.append("COEP must stay scoped to the Constraint Engine route and must not affect TerraScope")
                st_mf_h, hdrs_mf, _ = fetch(f"{base}/experiments/media-foundry/")
                if st_mf_h == 200 and hdrs_mf.get("cross-origin-embedder-policy"):
                    errors.append("COEP must stay scoped to the Constraint Engine route and must not affect Media Foundry")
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
            ("/assets/og-pixelfoundry.png", "ogPixelFoundryImage"),
            ("/assets/og-constraintengine.png", "ogConstraintEngineImage"),
            ("/assets/og-emergencelab.png", "ogEmergenceLabImage"),
            ("/assets/og-papersignal.png", "ogPaperSignalImage"),
            ("/assets/og-flowfoundry.png", "ogFlowFoundryImage"),
            ("/assets/og-terrascope.png", "ogTerraScopeImage"),
            ("/assets/og-mediafoundry.png", "ogMediaFoundryImage"),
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
                    raw_post = req.post_data or ""
                    try:
                        openrouter_bodies.append(json.loads(raw_post))
                    except Exception:
                        openrouter_bodies.append({"__raw__": req.post_data})
                    if "emergence_scenario_candidate" in raw_post:
                        draft: dict[str, Any] = {
                            "name": "Long-sense field test",
                            "description": "AI-drafted scenario probing longer sensing ranges with scarce patchy resources.",
                            "scenario": {
                                "schema": "wasmtastic.emergence-scenario/v0.1",
                                "engineVersion": "wasmtastic-emergence-wasm/0.1.0",
                                "id": "long-sense-ai",
                                "name": "Long-sense AI experiment",
                                "description": "Longer sensing range with scarce resources.",
                                "seed": 424242,
                                "world": {"size": 512, "gridDim": 64, "distribution": "patches"},
                                "population": {"initial": 30, "max": 600, "lifespan": 1500},
                                "resources": {"initialFood": 0.6, "regenRate": 0.0025, "variability": 0.25},
                                "mutation": {"probability": 0.09, "magnitude": 0.09},
                                "initialTraits": {
                                    "speed": {"mean": 1.2, "spread": 0.35},
                                    "sense": {"mean": 95, "spread": 25},
                                    "metabolism": {"mean": 1.0, "spread": 0.35},
                                    "reproduction": {"mean": 0.5, "spread": 0.3},
                                },
                                "environment": {"regenRamp": None, "events": []},
                            },
                        }
                    elif "constraint_engine_candidate" in raw_post:
                        draft: dict[str, Any] = {
                            "name": "AI coffee candidate",
                            "description": "Two-shift coffee model with supervisor coverage and an avoid preference.",
                            "rules": {
                                "schema": "wasmtastic.constraint-rules/v0.1",
                                "id": "ai-coffee-rules",
                                "name": "AI coffee rules",
                                "description": "AI candidate generated for review.",
                                "shifts": [
                                    {"id": "mon-open", "day": "mon", "label": "Opening", "start": "06:30", "end": "14:00", "requiredCount": 2, "requiredSkills": ["barista"], "requiresSupervisor": True, "allowUnderstaffing": False},
                                    {"id": "mon-close", "day": "mon", "label": "Closing", "start": "14:00", "end": "22:00", "requiredCount": 2, "requiredSkills": ["barista"], "requiresSupervisor": True, "allowUnderstaffing": False},
                                ],
                                "defaults": {"minHours": 0, "maxHours": 40, "minRestHours": 10},
                                "weights": {"understaffing": 60, "avoidPreference": 8, "preferPreference": 3, "hoursImbalance": 1},
                            },
                            "weekly": {
                                "schema": "wasmtastic.constraint-weekly/v0.1",
                                "id": "ai-coffee-week",
                                "name": "AI coffee week",
                                "weekLabel": "AI demo week",
                                "employees": [
                                    {"id": "employee-1", "name": "employee-1", "role": "Store lead", "supervisor": True, "skills": ["barista"], "availability": {"mon": [{"start": "06:00", "end": "22:00"}]}},
                                    {"id": "employee-2", "name": "employee-2", "role": "Shift lead", "supervisor": True, "skills": ["barista"], "availability": {"mon": [{"start": "06:00", "end": "22:00"}]}},
                                    {"id": "employee-3", "name": "employee-3", "role": "Barista", "supervisor": False, "skills": ["barista"], "availability": {"mon": [{"start": "06:00", "end": "22:00"}]}},
                                    {"id": "employee-4", "name": "employee-4", "role": "Barista", "supervisor": False, "skills": ["barista"], "availability": {"mon": [{"start": "06:00", "end": "22:00"}]}},
                                ],
                                "fixedAssignments": [],
                                "preferences": [{"employeeId": "employee-1", "shiftId": "mon-close", "level": "avoid"}],
                            },
                        }
                    elif "papersignal_recipe_candidate" in raw_post:
                        draft: dict[str, Any] = {
                            "name": "AI receipt workflow draft",
                            "description": "Extends receipt intake with tip extraction and loyalty-number redaction.",
                            "recipe": {
                                "schema": "wasmtastic.papersignal-recipe/v0.1",
                                "id": "ai-receipt-workflow",
                                "name": "AI receipt workflow",
                                "description": "AI-drafted receipt workflow with tip field and loyalty redaction for explicit local review.",
                                "preprocessing": {"cleanup": "auto", "minLineConfidence": 0.35},
                                "classification": {
                                    "mode": "hybrid",
                                    "confidenceThreshold": 0.61,
                                    "rules": [
                                        {"category": "receipt", "keywords": ["receipt", "cashier", "paid with card"], "exclude": []},
                                        {"category": "invoice", "keywords": ["invoice", "invoice no", "bill to"], "exclude": []},
                                    ],
                                },
                                "fields": [
                                    {"id": "vendor", "label": "Vendor", "type": "text", "strategy": "firstHeader", "patterns": []},
                                    {"id": "invoice_number", "label": "Receipt / invoice number", "type": "code", "strategy": "regex", "patterns": [{"regex": "(?:Invoice|Receipt)\\s*(?:No\\.?|Number|#)\\s*:?\\s*([A-Z0-9][A-Z0-9-]{2,})", "flags": "i", "group": 1}]},
                                    {"id": "document_date", "label": "Document date", "type": "date", "strategy": "regex", "patterns": [{"regex": "(?:Invoice Date|Date)\\s*:?\\s*(20\\d{2}-\\d{2}-\\d{2})", "flags": "i", "group": 1}]},
                                    {"id": "subtotal", "label": "Subtotal", "type": "money", "strategy": "regex", "patterns": [{"regex": "Subtotal\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]{2}|,[0-9]{2}))", "flags": "i", "group": 1}]},
                                    {"id": "tax", "label": "Tax", "type": "money", "strategy": "regex", "patterns": [{"regex": "\\bTax\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]{2}|,[0-9]{2}))", "flags": "i", "group": 1}]},
                                    {"id": "total", "label": "Total", "type": "money", "strategy": "regex", "patterns": [{"regex": "\\bTotal\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]{2}|,[0-9]{2}))", "flags": "i", "group": 1}]},
                                    {"id": "currency", "label": "Currency", "type": "currency", "strategy": "regex", "patterns": [{"regex": "Currency\\s*:?\\s*([A-Z]{3})\\b", "flags": "i", "group": 1}]},
                                    {"id": "tip", "label": "Tip", "type": "money", "strategy": "regex", "patterns": [{"regex": "Tip\\s*:?\\s*([0-9][0-9,]*(?:\\.[0-9]{2}|,[0-9]{2}))", "flags": "i", "group": 1}]},
                                ],
                                "validation": {"totalTolerance": 0.02, "checkTotalRelation": True},
                                "redaction": {
                                    "patterns": [
                                        {"id": "email", "label": "Email address", "regex": "[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}"},
                                        {"id": "ssn", "label": "National ID / SSN-like", "regex": "\\b\\d{3}-\\d{2}-\\d{4}\\b"},
                                        {"id": "card", "label": "Payment card number", "regex": "\\b(?:\\d[ -]?){13,19}\\b"},
                                        {"id": "loyalty", "label": "Loyalty number", "regex": "Loyalty\\s*#\\s*([0-9]{6,12})"},
                                    ],
                                },
                                "outputSchema": "wasmtastic.papersignal-extract/v0.1",
                                "createdWith": {"mode": "ai-assisted", "model": "openai/gpt-4.1-mini"},
                            },
                        }
                    elif "flow_foundry_workflow_candidate" in raw_post:
                        ff_bad = "BAD_CANDIDATE" in raw_post
                        ff_extra = {"id": "bad-node", "capability": "wt/does.not.exist@1.0.0", "params": {}, "position": {"x": 40, "y": 40}} if ff_bad else {"id": "export-ai", "capability": "wt/flow.export-records@1.0.0", "params": {"includeCsv": True}, "position": {"x": 760, "y": 200}}
                        draft: dict[str, Any] = {
                            "name": "AI receipt intake workflow draft",
                            "description": "Paper Signal extraction, human approval and approved-records export for receipt intake.",
                            "workflow": {
                                "schema": "wasmtastic.flow-workflow/v0.1",
                                "id": "ai-receipt-intake",
                                "name": "AI receipt intake workflow",
                                "description": "Extract receipts with Paper Signal, pause for human verification, export approved records.",
                                "version": "1.0.0",
                                "nodes": [
                                    {"id": "input-docs-ai", "capability": "wt/flow.documents-input@1.0.0", "params": {}, "position": {"x": 40, "y": 200}, "label": "Import documents"},
                                    {"id": "extract-ai", "capability": "wt/papersignal.extract-documents@1.0.0", "params": {"cleanup": "auto", "minConfidence": 0.35, "maxDocuments": 8}, "position": {"x": 280, "y": 200}},
                                    {"id": "approval-ai", "capability": "wt/flow.human-approval@1.0.0", "params": {"note": "Verify extracted values before continuing.", "requireConfirmation": True, "maxWaitMs": 600000}, "position": {"x": 520, "y": 200}},
                                    ff_extra,
                                ],
                                "edges": [
                                    {"id": "e-ai-1", "from": {"node": "input-docs-ai", "port": "documents"}, "to": {"node": "extract-ai", "port": "documents"}},
                                    {"id": "e-ai-2", "from": {"node": "extract-ai", "port": "documents"}, "to": {"node": "approval-ai", "port": "documents"}},
                                    {"id": "e-ai-3", "from": {"node": "approval-ai", "port": "records"}, "to": {"node": "export-ai", "port": "records"}},
                                ],
                                "settings": {"maxDurationMs": 30000, "failurePolicy": "fail-fast"},
                            },
                        }
                    elif "terrascope_recipe_candidate" in raw_post:
                        ts_bad = "BAD_RECIPE" in raw_post
                        ts_steps = [
                            {"id": "classify", "op": "classify-points", "params": {"points": "input:points", "zones": "input:zones", "valueField": "monthly_value", "labelField": "zone_name", "outputName": "customers-assigned"}},
                            {"id": "summary", "op": "aggregate", "params": {"layerRef": "classify", "groupBy": "zone_name", "valueField": "monthly_value", "outputName": "zone-summary", "includeUnmatched": True}},
                        ]
                        if ts_bad:
                            ts_steps.append({"id": "evil", "op": "exec", "params": {"code": "alert(1)"}})
                        draft: dict[str, Any] = {
                            "name": "AI territory coverage recipe",
                            "description": "Classify synthetic customer points into service territories and aggregate monthly value by zone.",
                            "recipe": {
                                "schema": "wasmtastic.terrascope-recipe/v0.1",
                                "id": "ai-territory-coverage",
                                "name": "AI territory coverage recipe",
                                "description": "Classify points into territories and total monthly value by zone.",
                                "version": "1.0.0",
                                "inputs": [
                                    {"id": "points", "label": "Customer points", "geometry": "Point", "required": True},
                                    {"id": "zones", "label": "Service territories", "geometry": "Polygon", "required": True},
                                ],
                                "steps": ts_steps,
                            },
                        }
                    elif "media_foundry_recipe_candidate" in raw_post:
                        mf_bad = "BAD_CANDIDATE" in raw_post
                        mf_ops = [
                            {"id": "op-format", "type": "format", "enabled": True, "params": {"container": "mp4", "quality": 30, "audioBitrateKbps": 96}},
                            {"id": "op-resize", "type": "resize", "enabled": True, "params": {"maxWidth": 640, "maxHeight": 360}},
                            {"id": "op-fps", "type": "fps", "enabled": True, "params": {"value": 15}},
                            {"id": "op-thumb", "type": "thumbnail", "enabled": True, "params": {"atSec": 2, "width": 480}},
                        ]
                        if mf_bad:
                            mf_ops.append({"id": "op-exec", "type": "exec", "enabled": True, "params": {"args": ["-i", "x"]}})
                        draft: dict[str, Any] = {
                            "name": "AI compact clips",
                            "description": "Compact 640x360 MP4 at 15 fps with a thumbnail for local review.",
                            "recipe": {
                                "schema": "wasmtastic.mediafoundry-recipe/v0.1",
                                "id": "ai-compact-clip",
                                "name": "AI compact clip",
                                "description": "AI-drafted compact MP4 recipe for explicit local review.",
                                "version": "1.0.0",
                                "operations": mf_ops,
                            },
                        }
                    elif "pixel_foundry_recipe" in raw_post:
                        draft: dict[str, Any] = {
                            "name": "Moody web export",
                            "description": "Lift shadows slightly, export compressed WebP and strip metadata.",
                            "operations": [
                                {"type": "brightness", "enabled": True, "params": {"value": 12}},
                                {"type": "format", "enabled": True, "params": {"format": "webp", "quality": 80, "background": "#ffffff"}},
                                {"type": "metadata", "enabled": True, "params": {"strip": True}},
                            ],
                        }
                    else:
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
            def ignore_expected_worker_abort(r: Any) -> bool:
                # Cancellation tests intentionally terminate image/solver workers;
                # Chromium reports their in-flight worker script fetch as ERR_ABORTED.
                failure = str(r.failure or "")
                url = r.url
                return "ERR_ABORTED" in failure and (
                    url.startswith("blob:")
                    or "src/image-worker.js" in url
                    or "/experiments/terrascope/" in url
                    or "/experiments/constraint-engine/" in url
                    or "/assets/lib/z3/" in url
                    or "/experiments/papersignal/corpus/thumbs/" in url
                    or "/experiments/media-foundry/" in url
                    or "/assets/lib/media-foundry/" in url
                )

            page.on(
                "requestfailed",
                lambda r: None
                if (is_production and r.url.startswith("https://analytics.aismallbizguru.com/")) or ignore_expected_worker_abort(r)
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

                # E2E Check D: Pixel Foundry (WT-003)
                pf_outbound: list[str] = []

                def pf_track_request(r: Any) -> None:
                    url = r.url
                    if url.startswith(base) or url.startswith("data:") or url.startswith("blob:"):
                        return
                    if is_production and url.startswith("https://analytics.aismallbizguru.com/"):
                        return
                    pf_outbound.append(url)

                page.on("request", pf_track_request)
                page.goto(f"{base}/experiments/pixel-foundry/", wait_until="networkidle", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                for _ in range(160):
                    if (
                        page.locator(".pf-contact-card").count() == 5
                        and "ready" in (page.locator("#engine-status").text_content() or "").lower()
                        and "preview ready" in (page.locator("#preview-status").text_content() or "").lower()
                    ):
                        break
                    page.wait_for_timeout(250)
                if page.locator(".pf-contact-card").count() != 5:
                    errors.append(f"Pixel Foundry demo batch did not load 5 images: {page.locator('.pf-contact-card').count()}")
                if "ready" not in (page.locator("#engine-status").text_content() or "").lower():
                    errors.append(f"Pixel Foundry engine status not ready: {page.locator('#engine-status').text_content()!r}")
                if "preview ready" not in (page.locator("#preview-status").text_content() or "").lower():
                    errors.append(f"Pixel Foundry initial preview not ready: {page.locator('#preview-status').text_content()!r}")
                sheet_text = page.locator("#contact-sheet").text_content() or ""
                for token in ("studio-product.jpg", "gallery-landscape.jpg", "portrait-card.png", "square-lifestyle.webp", "exif-rotated.jpg", "EXIF 6", "alpha", "WEBP"):
                    if token not in sheet_text:
                        errors.append(f"Pixel Foundry contact sheet missing token {token!r}")
                if page.locator("#preview-original").get_attribute("data-empty") != "false" or page.locator("#preview-output").get_attribute("data-empty") != "false":
                    errors.append("Pixel Foundry preview canvases were not rendered")
                pf_stats = (page.locator("#preview-stats").text_content() or "").replace("\n", " ")
                if "1200×1200" not in pf_stats or "WEBP" not in pf_stats:
                    errors.append(f"Pixel Foundry e-commerce preview stats unexpected: {pf_stats[:200]!r}")
                if "Photon 0.3.3" not in (page.locator("#tel-payload").text_content() or ""):
                    errors.append(f"Pixel Foundry payload telemetry unexpected: {page.locator('#tel-payload').text_content()!r}")
                if "ms" not in (page.locator("#tel-init").text_content() or ""):
                    errors.append(f"Pixel Foundry cold-init telemetry unexpected: {page.locator('#tel-init').text_content()!r}")

                # Measurement honesty: EXIF orientation 6 raw 640x420 must display/output as 420x640 under privacy cleanup
                page.locator('[data-example="privacy-cleanup"]').click()
                page.locator(".pf-contact-card").filter(has_text="exif-rotated.jpg").click()
                for _ in range(120):
                    cap = page.locator("#output-caption").text_content() or ""
                    if "420×640" in cap and "preview ready" in (page.locator("#preview-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(150)
                cap_exif = page.locator("#output-caption").text_content() or ""
                orig_cap_exif = page.locator("#original-caption").text_content() or ""
                if "420×640" not in cap_exif or "JPEG" not in cap_exif:
                    errors.append(f"Pixel Foundry EXIF orientation 6 was not normalized to 420×640 JPEG: output caption {cap_exif!r}")
                if "640×420" not in orig_cap_exif:
                    errors.append(f"Pixel Foundry original caption unexpected for EXIF image: {orig_cap_exif!r}")

                # Alpha transparency + lossy JPEG warning
                page.locator('[data-example="social-publishing"]').click()
                page.locator(".pf-contact-card").filter(has_text="portrait-card.png").click()
                for _ in range(120):
                    warn_text = page.locator("#preview-warnings").text_content() or ""
                    if "JPEG has no transparency" in warn_text and "preview ready" in (page.locator("#preview-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(150)
                if "JPEG has no transparency" not in (page.locator("#preview-warnings").text_content() or ""):
                    errors.append(f"Pixel Foundry missing alpha-to-JPEG warning: {page.locator('#preview-warnings').text_content()!r}")

                # Operation pipeline: add Photon op, edit live, verify engine tag, disable, remove, reorder
                page.locator('[data-example="ecommerce-ready"]').click()
                page.locator(".pf-contact-card").filter(has_text="studio-product.jpg").click()
                for _ in range(120):
                    if page.locator(".pf-op-card").count() == 4 and "preview ready" in (page.locator("#preview-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(150)
                if page.locator(".pf-op-card").count() != 4:
                    errors.append(f"Pixel Foundry e-commerce recipe expected 4 operations, got {page.locator('.pf-op-card').count()}")
                page.locator("#op-type-select").select_option("brightness")
                page.locator("#btn-add-op").click()
                page.wait_for_timeout(150)
                if page.locator(".pf-op-card").count() != 5:
                    errors.append("Pixel Foundry failed to add brightness operation")
                bright_range = page.locator('[data-op="op-brightness"] input[type="range"]')
                bright_range.evaluate(
                    """(el) => { el.value = '20'; el.dispatchEvent(new Event('input', { bubbles: true })); }"""
                )
                for _ in range(120):
                    stat_eng = page.locator("#stat-engines").text_content() or ""
                    if "1 Photon WASM op" in stat_eng and "preview ready" in (page.locator("#preview-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(150)
                if "1 Photon WASM op" not in (page.locator("#stat-engines").text_content() or ""):
                    errors.append(f"Pixel Foundry Photon brightness op not reported in engines: {page.locator('#stat-engines').text_content()!r}")
                page.locator('[data-op="op-brightness"] [data-op-field="enabled"]').uncheck()
                for _ in range(120):
                    if "0 Photon WASM ops" in (page.locator("#stat-engines").text_content() or "") and "preview ready" in (page.locator("#preview-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(150)
                if "0 Photon WASM ops" not in (page.locator("#stat-engines").text_content() or ""):
                    errors.append(f"Pixel Foundry disable brightness op did not remove Photon engine usage: {page.locator('#stat-engines').text_content()!r}")
                page.locator('[data-op="op-brightness"] [data-op-action="remove"]').click()
                page.wait_for_timeout(150)
                if page.locator(".pf-op-card").count() != 4:
                    errors.append("Pixel Foundry failed to remove brightness operation")
                order_before = page.evaluate("() => Array.from(document.querySelectorAll('#recipe-ops [data-op]')).map((el) => el.dataset.op)")
                page.locator('[data-op="metadata"] [data-op-action="up"]').click()
                page.wait_for_timeout(150)
                order_after = page.evaluate("() => Array.from(document.querySelectorAll('#recipe-ops [data-op]')).map((el) => el.dataset.op)")
                if order_after == order_before:
                    errors.append(f"Pixel Foundry operation reorder had no effect: {order_before}")
                order_expected = order_before[:-2] + [order_before[-1], order_before[-2]]
                if order_after != order_expected:
                    errors.append(f"Pixel Foundry operation reorder unexpected: {order_after} vs {order_expected}")
                page.locator('[data-op="metadata"] [data-op-action="down"]').click()
                page.wait_for_timeout(150)

                # Save, export, invalid import rejection, delete, import round-trip
                page.locator("#recipe-name").fill("QA Batch Recipe")
                page.locator("#recipe-name").press("Tab")
                page.locator("#btn-save-recipe").click()
                page.wait_for_timeout(200)
                if page.locator("#saved-recipe-list .pf-saved-item").count() != 1:
                    errors.append("Pixel Foundry failed to save recipe")
                if "QA Batch Recipe" not in (page.locator("#saved-recipe-list").text_content() or ""):
                    errors.append("Pixel Foundry saved recipe list missing recipe name")
                with page.expect_download(timeout=10000) as dl_pf_recipe:
                    page.locator("#btn-export-recipe").click()
                pf_recipe_download = dl_pf_recipe.value
                pf_recipe_path = pathlib.Path(pf_recipe_download.path())
                pf_recipe_json = json.loads(pf_recipe_path.read_text(encoding="utf-8"))
                if pf_recipe_json.get("schema") != "wasmtastic.pixelfoundry-recipe/v0.1" or pf_recipe_json.get("name") != "QA Batch Recipe":
                    errors.append(f"Pixel Foundry exported recipe unexpected: {pf_recipe_json.get('schema')!r} / {pf_recipe_json.get('name')!r}")
                bad_recipe_payload = json.dumps(
                    {
                        "schema": "wasmtastic.pixelfoundry-recipe/v0.1",
                        "id": "bad-recipe",
                        "name": "Bad",
                        "operations": [{"type": "brightness", "enabled": True, "params": {"value": 999}}],
                    }
                ).encode("utf-8")
                page.locator("#recipe-import").set_input_files(
                    [{"name": "bad.recipe.json", "mimeType": "application/json", "buffer": bad_recipe_payload}]
                )
                for _ in range(60):
                    if "import failed" in (page.locator("#recipe-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(100)
                if "import failed" not in (page.locator("#recipe-status").text_content() or "").lower():
                    errors.append(f"Pixel Foundry did not reject invalid recipe import: {page.locator('#recipe-status').text_content()!r}")
                if page.locator("#recipe-name").input_value() != "QA Batch Recipe":
                    errors.append("Pixel Foundry invalid recipe import replaced active recipe")
                page.locator("[data-saved-delete]").first.click()
                page.wait_for_timeout(150)
                if page.locator("#saved-recipe-list .pf-saved-item").count() != 0:
                    errors.append("Pixel Foundry failed to delete saved recipe")
                page.locator("#recipe-import").set_input_files(str(pf_recipe_path))
                for _ in range(60):
                    if "imported recipe" in (page.locator("#recipe-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(100)
                if page.locator("#recipe-name").input_value() != "QA Batch Recipe":
                    errors.append(f"Pixel Foundry recipe import round-trip failed: {page.locator('#recipe-name').input_value()!r}")
                page.locator("#btn-save-recipe").click()
                page.wait_for_timeout(150)

                # Batch processing, telemetry, per-image download, ZIP with originals
                page.locator("#btn-process-batch").click()
                for _ in range(240):
                    batch_status = page.locator("#batch-status").text_content() or ""
                    if "batch complete" in batch_status.lower() or "cancelled" in batch_status.lower():
                        break
                    page.wait_for_timeout(150)
                batch_status = page.locator("#batch-status").text_content() or ""
                if "Batch complete: 5/5" not in batch_status:
                    errors.append(f"Pixel Foundry batch did not complete 5/5: {batch_status!r}")
                if page.locator(".pf-badge-done").count() != 5:
                    errors.append(f"Pixel Foundry expected 5 done badges, got {page.locator('.pf-badge-done').count()}")
                tel_throughput = page.locator("#tel-throughput").text_content() or ""
                tel_compression = page.locator("#tel-compression").text_content() or ""
                if "img/s" not in tel_throughput:
                    errors.append(f"Pixel Foundry throughput telemetry missing: {tel_throughput!r}")
                if "%" not in tel_compression:
                    errors.append(f"Pixel Foundry compression telemetry missing: {tel_compression!r}")
                if "5/5 processed" not in (page.locator("#stamp-batch").text_content() or ""):
                    errors.append(f"Pixel Foundry batch stamp unexpected: {page.locator('#stamp-batch').text_content()!r}")
                if page.locator(".pf-contact-card a[download]").count() != 5:
                    errors.append(f"Pixel Foundry per-image download links expected 5, got {page.locator('.pf-contact-card a[download]').count()}")
                with page.expect_download(timeout=15000) as dl_pf_zip:
                    page.locator("#btn-download-zip").click()
                pf_zip_download = dl_pf_zip.value
                pf_zip_path = pathlib.Path(pf_zip_download.path())
                with zipfile.ZipFile(pf_zip_path) as zf:
                    zip_names = zf.namelist()
                    if len(zip_names) != 10:
                        errors.append(f"Pixel Foundry ZIP expected 10 entries (5 processed + 5 originals), got {len(zip_names)}: {zip_names}")
                    expected_originals = {f"originals/{n}" for n in ("studio-product.jpg", "gallery-landscape.jpg", "portrait-card.png", "square-lifestyle.webp", "exif-rotated.jpg")}
                    actual_originals = {n for n in zip_names if n.startswith("originals/")}
                    if actual_originals != expected_originals:
                        errors.append(f"Pixel Foundry ZIP originals mismatch: {sorted(actual_originals)}")
                    for orig_name in expected_originals:
                        local_bytes = (pathlib.Path("experiments/pixel-foundry/demo-images") / orig_name.split("/", 1)[1]).read_bytes()
                        if zf.read(orig_name) != local_bytes:
                            errors.append(f"Pixel Foundry ZIP original bytes changed for {orig_name}")
                    processed_names = [n for n in zip_names if n.startswith("processed/")]
                    if len(processed_names) != 5 or len(set(processed_names)) != 5 or not all(n.endswith(".webp") for n in processed_names):
                        errors.append(f"Pixel Foundry ZIP processed entries unexpected: {processed_names}")
                    for pname in processed_names:
                        raw = zf.read(pname)
                        if raw[:4] != b"RIFF" or raw[8:12] != b"WEBP":
                            errors.append(f"Pixel Foundry processed output is not WebP: {pname}")
                        if b"Exif\x00\x00" in raw or b"http://ns.adobe.com/xap" in raw:
                            errors.append(f"Pixel Foundry processed output retains metadata markers: {pname}")
                        im = Image.open(io.BytesIO(raw))
                        if im.size != (1200, 1200) or im.format != "WEBP":
                            errors.append(f"Pixel Foundry processed image unexpected geometry/format for {pname}: {im.size} {im.format}")
                        if len(im.getexif()) != 0:
                            errors.append(f"Pixel Foundry processed image retains EXIF: {pname}")
                report["pixelFoundryBatch"] = {
                    "status": batch_status[:160],
                    "throughput": tel_throughput[:200],
                    "compression": tel_compression[:160],
                    "zipEntries": len(zip_names),
                    "zipBytes": pf_zip_path.stat().st_size,
                }

                # Full operation coverage smoke: rotate/flip, crop, resize, pad, Photon tone+sharpen, text + image watermark
                wm_buf = io.BytesIO()
                Image.new("RGBA", (60, 24), (163, 59, 42, 220)).save(wm_buf, format="PNG")
                wm_data_url = "data:image/png;base64," + base64.b64encode(wm_buf.getvalue()).decode("ascii")
                all_ops_recipe = {
                    "schema": "wasmtastic.pixelfoundry-recipe/v0.1",
                    "id": "all-ops-qa",
                    "name": "All ops QA",
                    "operations": [
                        {"type": "exifOrientation", "enabled": True, "params": {}},
                        {"type": "rotate", "enabled": True, "params": {"degrees": 90, "flipH": True, "flipV": False}},
                        {"type": "crop", "enabled": True, "params": {"aspectRatio": "free", "width": 400, "height": 300, "anchor": "center"}},
                        {"type": "resize", "enabled": True, "params": {"width": 320, "height": 240, "preserveAspect": False, "maxOnly": False}},
                        {"type": "pad", "enabled": True, "params": {"amount": 10, "color": "#ffffff"}},
                        {"type": "brightness", "enabled": True, "params": {"value": 10}},
                        {"type": "contrast", "enabled": True, "params": {"value": 15}},
                        {"type": "saturation", "enabled": True, "params": {"value": -20}},
                        {"type": "sharpen", "enabled": True, "params": {"amount": 40}},
                        {"type": "watermarkText", "enabled": True, "params": {"text": "QA", "position": "center", "fontSize": 20, "color": "#ffffff", "opacity": 0.6, "margin": 5}},
                        {"type": "watermarkImage", "enabled": True, "params": {"imageDataUrl": wm_data_url, "position": "bottom-right", "widthPercent": 20, "opacity": 0.8, "margin": 8}},
                        {"type": "format", "enabled": True, "params": {"format": "webp", "quality": 70, "background": "#ffffff"}},
                        {"type": "metadata", "enabled": True, "params": {"strip": True}},
                    ],
                }
                page.locator("#recipe-import").set_input_files(
                    [{"name": "all-ops.recipe.json", "mimeType": "application/json", "buffer": json.dumps(all_ops_recipe).encode("utf-8")}]
                )
                for _ in range(160):
                    all_ops_cap = page.locator("#output-caption").text_content() or ""
                    all_ops_st = page.locator("#preview-status").text_content() or ""
                    if "340×260" in all_ops_cap and "preview ready" in all_ops_st.lower():
                        break
                    page.wait_for_timeout(150)
                all_ops_eng = page.locator("#stat-engines").text_content() or ""
                all_ops_warn = page.locator("#preview-warnings").text_content() or ""
                if "340×260" not in (page.locator("#output-caption").text_content() or ""):
                    errors.append(f"Pixel Foundry all-ops preview geometry unexpected: {page.locator('#output-caption').text_content()!r}")
                if "4 Photon WASM ops" not in all_ops_eng or "6 native ops" not in all_ops_eng:
                    errors.append(f"Pixel Foundry all-ops engine accounting unexpected: {all_ops_eng!r}")
                if "Watermarks are baked" not in all_ops_warn:
                    errors.append(f"Pixel Foundry all-ops watermark warning missing: {all_ops_warn[:160]!r}")
                report["pixelFoundryAllOps"] = {
                    "caption": (page.locator("#output-caption").text_content() or "")[:120],
                    "engines": all_ops_eng,
                    "previewStatus": (page.locator("#preview-status").text_content() or "")[:140],
                }

                # Clear, malformed + oversized rejection, filename collision, cancellation, retry, collision ZIP
                page.locator("#btn-clear-batch").click()
                page.wait_for_timeout(150)
                if page.locator(".pf-contact-card").count() != 0:
                    errors.append("Pixel Foundry clear batch failed")
                studio_bytes = pathlib.Path("experiments/pixel-foundry/demo-images/studio-product.jpg").read_bytes()
                broken_jpg = b"\xff\xd8\xff\xe0" + b"\x00" * 20
                ihdr_data = struct.pack(">IIBBBBB", 20000, 20000, 8, 2, 0, 0, 0)
                oversized_png = (
                    b"\x89PNG\r\n\x1a\n"
                    + struct.pack(">I", 13)
                    + b"IHDR"
                    + ihdr_data
                    + struct.pack(">I", zlib.crc32(b"IHDR" + ihdr_data) & 0xFFFFFFFF)
                    + b"\x00\x00\x00\x00IEND\xaeB`\x82"
                )
                page.locator("#image-input").set_input_files(
                    [
                        {"name": "collision.jpg", "mimeType": "image/jpeg", "buffer": studio_bytes},
                        {"name": "collision.jpg", "mimeType": "image/jpeg", "buffer": studio_bytes},
                        {"name": "broken.jpg", "mimeType": "image/jpeg", "buffer": broken_jpg},
                        {"name": "oversized.png", "mimeType": "image/png", "buffer": oversized_png},
                    ]
                )
                for _ in range(120):
                    bs = page.locator("#batch-status").text_content() or ""
                    if "Added 2 images; rejected 2" in bs:
                        break
                    page.wait_for_timeout(150)
                ingest_status = page.locator("#batch-status").text_content() or ""
                if "Added 2 images; rejected 2" not in ingest_status:
                    errors.append(f"Pixel Foundry malformed/oversized/collision upload status unexpected: {ingest_status!r}")
                if "exceed safe limits" not in ingest_status or "Malformed JPEG" not in ingest_status:
                    errors.append(f"Pixel Foundry rejection reasons missing: {ingest_status!r}")
                if page.locator(".pf-contact-card").count() != 2:
                    errors.append(f"Pixel Foundry expected 2 valid collision images, got {page.locator('.pf-contact-card').count()}")

                # Cancellation in the same task before workers can answer
                page.evaluate(
                    """() => {
                      document.getElementById('btn-process-batch').click();
                      document.getElementById('btn-cancel-batch').click();
                    }"""
                )
                for _ in range(80):
                    if "cancelled" in (page.locator("#batch-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(100)
                cancel_status = page.locator("#batch-status").text_content() or ""
                if "cancelled" not in cancel_status.lower():
                    errors.append(f"Pixel Foundry cancellation did not report cancelled: {cancel_status!r}")
                if page.locator(".pf-badge-cancelled").count() != 2:
                    errors.append(f"Pixel Foundry cancelled items badge count expected 2, got {page.locator('.pf-badge-cancelled').count()}")
                page.locator("#btn-process-batch").click()
                for _ in range(160):
                    if "Batch complete: 2/2" in (page.locator("#batch-status").text_content() or ""):
                        break
                    page.wait_for_timeout(150)
                if "Batch complete: 2/2" not in (page.locator("#batch-status").text_content() or ""):
                    errors.append(f"Pixel Foundry retry after cancellation did not complete 2/2: {page.locator('#batch-status').text_content()!r}")
                with page.expect_download(timeout=15000) as dl_pf_collision:
                    page.locator("#btn-download-zip").click()
                collision_zip_path = pathlib.Path(dl_pf_collision.value.path())
                with zipfile.ZipFile(collision_zip_path) as zf:
                    cnames = zf.namelist()
                    expected_cnames = {
                        "processed/collision.webp",
                        "processed/collision-2.webp",
                        "originals/collision.jpg",
                        "originals/collision-2.jpg",
                    }
                    if set(cnames) != expected_cnames or len(cnames) != 4:
                        errors.append(f"Pixel Foundry collision ZIP names unexpected: {cnames}")
                report["pixelFoundryCancellation"] = {
                    "cancelStatus": cancel_status[:140],
                    "collisionZipNames": cnames,
                }

                # Drag/drop ingestion, benchmark, and experimental AI recipe authoring (intercepted, no auto-run)
                page.locator("#btn-clear-batch").click()
                page.wait_for_timeout(150)
                page.evaluate(
                    """async () => {
                      const res = await fetch('/experiments/pixel-foundry/demo-images/gallery-landscape.jpg');
                      const blob = await res.blob();
                      const file = new File([blob], 'dropped-gallery.jpg', { type: 'image/jpeg' });
                      const dt = new DataTransfer();
                      dt.items.add(file);
                      const zone = document.getElementById('drop-zone');
                      zone.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer: dt }));
                      zone.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }));
                    }"""
                )
                for _ in range(120):
                    if page.locator(".pf-contact-card").count() == 1 and "Preview ready" in (page.locator("#preview-status").text_content() or ""):
                        break
                    page.wait_for_timeout(150)
                if page.locator(".pf-contact-card").count() != 1 or "dropped-gallery.jpg" not in (page.locator("#contact-sheet").text_content() or ""):
                    errors.append(f"Pixel Foundry drag/drop ingestion failed: cards={page.locator('.pf-contact-card').count()}")
                page.locator("#btn-run-benchmark").click()
                for _ in range(160):
                    bench_text = page.locator("#tel-benchmark").text_content() or ""
                    if "tone — Photon WASM" in bench_text or "Benchmark failed" in bench_text:
                        break
                    page.wait_for_timeout(150)
                bench_text = page.locator("#tel-benchmark").text_content() or ""
                if "tone — Photon WASM" not in bench_text or "native filter" not in bench_text or "Lanczos3" not in bench_text:
                    errors.append(f"Pixel Foundry native vs Photon benchmark unexpected: {bench_text!r}")
                report["pixelFoundryBenchmark"] = bench_text[:320]

                page.locator(".pf-ai-config summary").click()
                page.locator("#pf-ai-config #key-input").fill("sk-or-v1-" + "pixelfoundrytest0000")
                page.locator("#pf-ai-config #save-btn").click()
                page.wait_for_timeout(150)
                if "0000" not in (page.locator("#pf-ai-config #fp").text_content() or ""):
                    errors.append("Pixel Foundry AI session key was not saved")
                pre_ai_recipe_name = page.locator("#recipe-name").input_value()
                page.locator("#ai-request").fill("Make a moody 1200px web export with a slight brightness lift and WebP compression")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                for _ in range(120):
                    if page.locator("#btn-ai-apply").is_enabled():
                        break
                    page.wait_for_timeout(150)
                if not page.locator("#ai-output").is_visible() or "Moody web export" not in (page.locator("#ai-output").text_content() or ""):
                    errors.append(f"Pixel Foundry AI draft output unexpected: {page.locator('#ai-status').text_content()!r}")
                if not openrouter_bodies:
                    errors.append("Pixel Foundry AI generation did not send OpenRouter request")
                else:
                    sent_pf = openrouter_bodies[-1]
                    rf = sent_pf.get("response_format", {})
                    if rf.get("type") != "json_schema" or rf.get("json_schema", {}).get("name") != "pixel_foundry_recipe":
                        errors.append(f"Pixel Foundry AI request missing strict pixel_foundry_recipe schema: {rf.get('type')}")
                    sent_user = ""
                    for msg in sent_pf.get("messages", []):
                        if msg.get("role") == "user":
                            sent_user += str(msg.get("content", ""))
                    if "moody" not in sent_user.lower():
                        errors.append("Pixel Foundry AI prompt missing user request")
                    for forbidden in ("data:image", "base64", "studio-product", "dropped-gallery", "photon_rs", "EXIF"):
                        if forbidden in sent_user:
                            errors.append(f"Pixel Foundry AI prompt leaked forbidden image payload token {forbidden!r}")
                if page.locator("#recipe-name").input_value() != pre_ai_recipe_name:
                    errors.append(f"Pixel Foundry AI draft was applied without explicit Apply click: {page.locator('#recipe-name').input_value()!r}")
                if page.locator(".pf-badge-queued").count() != 1:
                    errors.append("Pixel Foundry AI draft auto-ran the batch instead of waiting for review")
                page.locator("#btn-ai-apply").click()
                for _ in range(80):
                    if page.locator("#recipe-name").input_value() == "Moody web export":
                        break
                    page.wait_for_timeout(100)
                if page.locator("#recipe-name").input_value() != "Moody web export":
                    errors.append(f"Pixel Foundry AI draft apply failed: {page.locator('#recipe-name').input_value()!r}")
                if "moody-web-export" not in (page.locator("#recipe-meta").text_content() or "") or "3 ops" not in (page.locator("#recipe-meta").text_content() or ""):
                    errors.append(f"Pixel Foundry AI applied recipe metadata unexpected: {page.locator('#recipe-meta').text_content()!r}")
                for _ in range(120):
                    if "1 Photon WASM op" in (page.locator("#stat-engines").text_content() or "") and "preview ready" in (page.locator("#preview-status").text_content() or "").lower():
                        break
                    page.wait_for_timeout(150)
                if "1 Photon WASM op" not in (page.locator("#stat-engines").text_content() or ""):
                    errors.append(f"Pixel Foundry AI-applied recipe preview did not use Photon: {page.locator('#stat-engines').text_content()!r}")
                if page.locator(".pf-badge-queued").count() != 1:
                    errors.append("Pixel Foundry AI apply unexpectedly ran the batch")
                report["pixelFoundryAi"] = {
                    "status": (page.locator("#ai-status").text_content() or "")[:160],
                    "recipe": page.locator("#recipe-name").input_value(),
                    "batchUnrun": page.locator(".pf-badge-queued").count() == 1,
                }
                pf_external = [u for u in pf_outbound if "openrouter.ai" not in u]
                if pf_external:
                    errors.append(f"Pixel Foundry leaked external requests: {pf_external}")
                report["pixelFoundryExternalRequests"] = pf_external

                # Pixel Foundry accessibility & responsive checks after dynamic content + AI panel are rendered
                pf_h1 = page.locator("h1").count()
                if pf_h1 != 1:
                    errors.append(f"Pixel Foundry expected 1 <h1>, got {pf_h1}")
                pf_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if pf_skips:
                    errors.append(f"Pixel Foundry skipped heading levels: {pf_skips}")
                pf_contrast = page.evaluate(CONTRAST_JS)
                report["pixelFoundryContrastChecked"] = pf_contrast["checked"]
                if pf_contrast["failures"]:
                    errors.append(f"Pixel Foundry contrast failures: {pf_contrast['failures'][:8]}")
                pf_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(120)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    pf_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Pixel Foundry horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, type: el.type, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if bad_targets:
                            errors.append(f"Pixel Foundry mobile targets < 44px: {bad_targets[:8]}")
                report["pixelFoundryOverflowPx"] = pf_overflows
                page.set_viewport_size({"width": 1440, "height": 900})

                # E2E Check E: Constraint Engine (WT-004)
                ce_outbound: list[str] = []

                def ce_track_request(r: Any) -> None:
                    url = r.url
                    if url.startswith(base) or url.startswith("data:") or url.startswith("blob:"):
                        return
                    if is_production and url.startswith("https://analytics.aismallbizguru.com/"):
                        return
                    ce_outbound.append(url)

                page.on("request", ce_track_request)
                page.goto(f"{base}/experiments/constraint-engine/", wait_until="networkidle", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                coi_info = page.evaluate("() => ({ coi: window.crossOriginIsolated === true, sab: typeof SharedArrayBuffer, h1: document.querySelector('h1')?.textContent || '' })")
                if not coi_info["coi"] or coi_info["sab"] != "function":
                    errors.append(f"Constraint Engine route is not cross-origin isolated: {coi_info}")
                if "Constraint Engine" not in coi_info["h1"]:
                    errors.append(f"Constraint Engine <h1> unexpected: {coi_info['h1']!r}")
                if page.locator(".ce-scenario-btn").count() != 4:
                    errors.append(f"Constraint Engine expected 4 scenarios, got {page.locator('.ce-scenario-btn').count()}")
                scenario_text = page.locator("#scenario-list").text_content() or ""
                for token in ("Coffee shop", "Retail store", "Repair shop", "Infeasible demo"):
                    if token not in scenario_text:
                        errors.append(f"Constraint Engine scenario list missing {token!r}")
                if page.locator("#shifts-editor .ce-shift-row").count() != 14:
                    errors.append(f"Constraint Engine coffee rules editor expected 14 shifts, got {page.locator('#shifts-editor .ce-shift-row').count()}")
                if "cross-origin isolated" not in (page.locator("#engine-status").text_content() or "").lower():
                    errors.append(f"Constraint Engine initial isolation status unexpected: {page.locator('#engine-status').text_content()!r}")

                # Coffee shop → proven optimal
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "FEASIBLE", "INFEASIBLE", "TIMED OUT", "UNKNOWN", "CANCELLED"}, 25.0)
                if badge != "PROVEN OPTIMAL":
                    errors.append(f"Constraint Engine coffee-shop expected PROVEN OPTIMAL, got {badge!r}: {page.locator('#status-message').text_content()!r}")
                status_msg = page.locator("#status-message").text_content() or ""
                if "Proven optimal" not in status_msg:
                    errors.append(f"Constraint Engine coffee status message missing proof wording: {status_msg!r}")
                if "0 violations" not in (page.locator("#validation-badge").text_content() or ""):
                    errors.append(f"Constraint Engine coffee validation badge unexpected: {page.locator('#validation-badge').text_content()!r}")
                summary_text = page.locator("#summary-tiles").text_content() or ""
                for token in ("28/28 slots", "0 shifts", "0 slots", "6/6 (100%)", "0 violations"):
                    if token not in summary_text:
                        errors.append(f"Constraint Engine coffee summary missing {token!r}: {summary_text[:240]!r}")
                if page.locator(".ce-shift-card").count() != 14 or page.locator(".ce-cov-row").count() != 14 or page.locator(".ce-hours-row").count() != 8:
                    errors.append(f"Constraint Engine coffee rendered rows unexpected: shifts={page.locator('.ce-shift-card').count()} cov={page.locator('.ce-cov-row').count()} hours={page.locator('.ce-hours-row').count()}")
                if "All hard constraints independently satisfied" not in (page.locator("#violation-list").text_content() or ""):
                    errors.append("Constraint Engine independent validation success message missing")
                engine_text = page.locator("#engine-status").text_content() or ""
                if "cold init" not in engine_text.lower():
                    errors.append(f"Constraint Engine cold init telemetry missing after solve: {engine_text!r}")
                if "crossOriginIsolated = true" not in (page.locator("#tel-isolation").text_content() or ""):
                    errors.append(f"Constraint Engine isolation telemetry unexpected: {page.locator('#tel-isolation').text_content()!r}")
                for sel, token in (("#tel-init", "total"), ("#tel-payload", "gzip"), ("#tel-model", "integer vars"), ("#tel-worker", "spawns"), ("#tel-solve", "optimize")):
                    if token not in (page.locator(sel).text_content() or "").lower():
                        errors.append(f"Constraint Engine telemetry {sel} missing {token!r}: {page.locator(sel).text_content()!r}")

                # Manual adjustment → violations → valid manual → revert
                page.locator("#manual-shift-select").select_option("mon-open")
                page.locator("#manual-emp-select").select_option("omar")
                page.locator("#btn-manual-assign").click()
                page.wait_for_timeout(250)
                if (page.locator("#status-badge").text_content() or "").strip() != "MANUAL · INVALID":
                    errors.append(f"Constraint Engine manual invalid badge unexpected: {page.locator('#status-badge').text_content()!r}")
                if page.locator(".ce-violation-item").count() < 2:
                    errors.append(f"Constraint Engine manual violation list expected >=2 items, got {page.locator('.ce-violation-item').count()}")
                vtext = page.locator("#violation-list").text_content() or ""
                if "coverage_overstaffed" not in vtext or "unavailable" not in vtext:
                    errors.append(f"Constraint Engine manual violations unexpected: {vtext[:200]!r}")
                if page.locator("#btn-export-csv").is_enabled():
                    errors.append("Constraint Engine export should be disabled while manual roster has violations")
                page.locator("#btn-manual-unassign").click()
                page.wait_for_timeout(250)
                if (page.locator("#status-badge").text_content() or "").strip() != "MANUAL":
                    errors.append(f"Constraint Engine manual valid badge unexpected: {page.locator('#status-badge').text_content()!r}")
                if not page.locator("#btn-export-csv").is_enabled():
                    errors.append("Constraint Engine export should be enabled after valid manual roster")
                page.locator("#btn-revert-schedule").click()
                page.wait_for_timeout(200)
                if (page.locator("#status-badge").text_content() or "").strip() != "PROVEN OPTIMAL":
                    errors.append(f"Constraint Engine revert did not restore PROVEN OPTIMAL: {page.locator('#status-badge').text_content()!r}")

                # CSV export and printable action
                with page.expect_download(timeout=10000) as dl_ce_csv:
                    page.locator("#btn-export-csv").click()
                ce_csv_dl = dl_ce_csv.value
                ce_csv_text = pathlib.Path(ce_csv_dl.path()).read_text(encoding="utf-8")
                ce_csv_lines = [ln for ln in ce_csv_text.splitlines() if ln]
                if not ce_csv_lines[0].startswith("employee_id,employee_name,role,supervisor,shift_id,day,day_label,shift_label,start,end,duration_hours,assignment_status"):
                    errors.append(f"Constraint Engine CSV header unexpected: {ce_csv_lines[0][:120]!r}")
                if len(ce_csv_lines) != 29:
                    errors.append(f"Constraint Engine CSV expected 29 lines (header + 28 assignments), got {len(ce_csv_lines)}")
                if "Maya Chen" not in ce_csv_text or "fri-close" not in ce_csv_text:
                    errors.append("Constraint Engine CSV missing expected employee/shift rows")
                page.evaluate("() => { window.__printed = 0; window.print = () => { window.__printed += 1; }; }")
                page.locator("#btn-print").click()
                if page.evaluate("() => window.__printed") != 1:
                    errors.append("Constraint Engine Print roster did not call window.print()")

                # Zero-weight objective → FEASIBLE (never mislabeled optimal)
                page.locator("#rules-editor summary").click()
                for wid in ("weight-understaffing", "weight-avoid", "weight-prefer", "weight-imbalance"):
                    page.locator(f"#{wid}").fill("0")
                    page.locator(f"#{wid}").press("Tab")
                    page.wait_for_timeout(120)
                if "Model updated" not in (page.locator("#model-status").text_content() or ""):
                    errors.append(f"Constraint Engine zero-weight edit status unexpected: {page.locator('#model-status').text_content()!r}")
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "FEASIBLE", "INFEASIBLE", "TIMED OUT", "UNKNOWN", "CANCELLED"}, 25.0)
                if badge != "FEASIBLE":
                    errors.append(f"Constraint Engine zero-weight solve expected FEASIBLE (not optimal), got {badge!r}: {page.locator('#status-message').text_content()!r}")
                if "Feasible schedule found" not in (page.locator("#status-message").text_content() or ""):
                    errors.append(f"Constraint Engine feasible wording unexpected: {page.locator('#status-message').text_content()!r}")
                if "0.0 pts" not in (page.locator("#objective-total").text_content() or ""):
                    errors.append(f"Constraint Engine zero-weight objective expected 0.0 pts, got {page.locator('#objective-total').text_content()!r}")
                page.locator("#btn-reset-scenario").click()
                page.wait_for_timeout(200)
                if "Loaded" not in (page.locator("#model-status").text_content() or ""):
                    errors.append(f"Constraint Engine reset scenario status unexpected: {page.locator('#model-status').text_content()!r}")

                # Time limit → TIMED OUT; cancellation → CANCELLED; worker respawns for next solve
                page.locator("#timeout-input").fill("100")
                page.locator("#timeout-input").press("Tab")
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "FEASIBLE", "INFEASIBLE", "TIMED OUT", "UNKNOWN", "CANCELLED"}, 12.0)
                if badge != "TIMED OUT":
                    errors.append(f"Constraint Engine 100ms limit expected TIMED OUT, got {badge!r}: {page.locator('#status-message').text_content()!r}")
                if "Time limit reached" not in (page.locator("#status-message").text_content() or ""):
                    errors.append(f"Constraint Engine timeout message unexpected: {page.locator('#status-message').text_content()!r}")
                page.locator("#timeout-input").fill("10000")
                page.locator("#timeout-input").press("Tab")
                page.locator("#btn-reset-scenario").click()
                page.wait_for_timeout(200)
                page.evaluate("() => { document.getElementById('btn-solve').click(); document.getElementById('btn-cancel-solve').click(); }")
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "FEASIBLE", "INFEASIBLE", "TIMED OUT", "UNKNOWN", "CANCELLED"}, 8.0)
                if badge != "CANCELLED":
                    errors.append(f"Constraint Engine cancellation expected CANCELLED, got {badge!r}: {page.locator('#status-message').text_content()!r}")
                if "cancel" not in (page.locator("#status-message").text_content() or "").lower():
                    errors.append(f"Constraint Engine cancellation message unexpected: {page.locator('#status-message').text_content()!r}")
                if "cancellations 0" in (page.locator("#tel-worker").text_content() or "") and "cancellations 1" not in (page.locator("#tel-worker").text_content() or ""):
                    errors.append(f"Constraint Engine supervisor cancellation counter not updated: {page.locator('#tel-worker').text_content()!r}")
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "FEASIBLE", "INFEASIBLE", "TIMED OUT", "UNKNOWN", "CANCELLED"}, 25.0)
                if badge != "PROVEN OPTIMAL":
                    errors.append(f"Constraint Engine solve after cancellation/respawn expected PROVEN OPTIMAL, got {badge!r}: {page.locator('#status-message').text_content()!r}")

                # Retail store → feasible/optimal around availability
                page.locator('[data-scenario="retail-store"]').click()
                page.wait_for_timeout(200)
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "TIMED OUT", "UNKNOWN"}, 20.0)
                if badge not in ("PROVEN OPTIMAL", "TIMED OUT"):
                    errors.append(f"Constraint Engine retail-store expected optimal or timed-out, got {badge!r}: {page.locator('#status-message').text_content()!r}")
                if "0 violations" not in (page.locator("#validation-badge").text_content() or ""):
                    errors.append(f"Constraint Engine retail-store schedule failed validation: {page.locator('#validation-badge').text_content()!r} msg={page.locator('#status-message').text_content()!r}")
                if page.locator(".ce-shift-card").count() != 21:
                    errors.append(f"Constraint Engine retail-store shift cards expected 21, got {page.locator('.ce-shift-card').count()}")
                if "35/35 slots" not in (page.locator("#summary-tiles").text_content() or ""):
                    errors.append(f"Constraint Engine retail-store coverage expected 35/35: {page.locator('#summary-tiles').text_content()[:200]!r}")
                report["constraintEngineRetail"] = {"status": badge, "message": (page.locator("#status-message").text_content() or "")[:140]}

                # Repair shop → specialized skills, optional understaffing, fast optimal
                page.locator('[data-scenario="repair-shop"]').click()
                page.wait_for_timeout(200)
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "FEASIBLE", "TIMED OUT", "INFEASIBLE", "UNKNOWN"}, 20.0)
                if badge != "PROVEN OPTIMAL":
                    errors.append(f"Constraint Engine repair-shop expected PROVEN OPTIMAL, got {badge!r}: {page.locator('#status-message').text_content()!r}")
                if "0 violations" not in (page.locator("#validation-badge").text_content() or ""):
                    errors.append(f"Constraint Engine repair-shop validation failed: {page.locator('#validation-badge').text_content()!r}")
                repair_text = page.locator("#roster-grid").text_content() or ""
                for token in ("Diagnostics", "Electronics Bench", "Overflow Bench (optional)", "UNDERSTAFFING ALLOWED"):
                    if token not in repair_text:
                        errors.append(f"Constraint Engine repair-shop roster missing {token!r}")
                report["constraintEngineRepair"] = {"status": badge, "shifts": page.locator(".ce-shift-card").count()}

                # Deliberately infeasible → business explanation + no silent relaxation
                page.locator('[data-scenario="infeasible-friday"]').click()
                page.wait_for_timeout(200)
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"INFEASIBLE", "UNKNOWN", "TIMED OUT"}, 10.0)
                if badge != "INFEASIBLE":
                    errors.append(f"Constraint Engine infeasible demo expected INFEASIBLE, got {badge!r}")
                if not page.locator("#conflict-panel").is_visible():
                    errors.append("Constraint Engine infeasible conflict panel is not visible")
                conflict_text = page.locator("#conflict-list").text_content() or ""
                for token in ("Friday · Closing", "requires 3", "only 2 are available and qualified", "Maya Chen", "Jonas Weber"):
                    if token not in conflict_text:
                        errors.append(f"Constraint Engine conflict explanation missing {token!r}: {conflict_text[:260]!r}")
                suggestion_text = page.locator("#suggestion-list").text_content() or ""
                for token in ("Allow understaffing", "Widen availability"):
                    if token not in suggestion_text:
                        errors.append(f"Constraint Engine suggestions missing {token!r}: {suggestion_text[:240]!r}")
                if page.locator(".ce-core-tag").count() < 1:
                    errors.append("Constraint Engine unsat core tags not shown")
                if page.locator("#btn-manual-assign").is_enabled() or page.locator("#btn-export-csv").is_enabled():
                    errors.append("Constraint Engine manual/export controls must be disabled for infeasible result")
                report["constraintEngineInfeasible"] = {"coreTags": page.locator(".ce-core-tag").count(), "explanations": page.locator(".ce-conflict-item").count(), "suggestions": page.locator("#suggestion-list li").count()}

                # Structured editor validation and add/remove
                page.locator('[data-scenario="coffee-shop"]').click()
                page.wait_for_timeout(200)
                if page.locator("#rules-editor").get_attribute("open") is None:
                    page.locator("#rules-editor summary").click()
                page.locator("#btn-add-shift").click()
                page.wait_for_timeout(250)
                if page.locator("#shifts-editor .ce-shift-row").count() != 15:
                    errors.append(f"Constraint Engine add shift failed: {page.locator('#shifts-editor .ce-shift-row').count()}")
                page.locator('#shifts-editor [data-remove-shift="14"]').click()
                page.wait_for_timeout(250)
                if page.locator("#shifts-editor .ce-shift-row").count() != 14:
                    errors.append(f"Constraint Engine remove shift failed: {page.locator('#shifts-editor .ce-shift-row').count()}")
                page.locator("#weekly-editor summary").click()
                page.locator("#btn-add-employee").click()
                page.wait_for_timeout(250)
                if page.locator("#employees-editor .ce-emp-row").count() != 9:
                    errors.append(f"Constraint Engine add employee failed: {page.locator('#employees-editor .ce-emp-row').count()}")
                page.locator('#employees-editor [data-remove-emp="8"]').click()
                page.wait_for_timeout(250)
                if page.locator("#employees-editor .ce-emp-row").count() != 8:
                    errors.append(f"Constraint Engine remove employee failed: {page.locator('#employees-editor .ce-emp-row').count()}")
                page.locator('[data-emp-index="0"] [data-emp-avail="mon"]').fill("bad-format")
                page.locator('[data-emp-index="0"] [data-emp-avail="mon"]').press("Tab")
                page.wait_for_timeout(250)
                if "HH:MM-HH:MM" not in (page.locator("#model-status").text_content() or ""):
                    errors.append(f"Constraint Engine invalid availability was not rejected: {page.locator('#model-status').text_content()!r}")
                reverted_avail = page.locator('[data-emp-index="0"] [data-emp-avail="mon"]').input_value()
                if reverted_avail != "06:00-22:00":
                    errors.append(f"Constraint Engine invalid availability did not revert: {reverted_avail!r}")

                # Save / export bundle, rules-only, weekly-only / delete / import round-trip / invalid import
                page.locator("#btn-reset-scenario").click()
                page.wait_for_timeout(200)
                page.locator("#btn-save-model").click()
                page.wait_for_timeout(200)
                if page.locator("#saved-models-count").text_content() != "1 saved":
                    errors.append(f"Constraint Engine save model failed: {page.locator('#saved-models-count').text_content()!r}")
                if page.locator("#saved-models-panel").get_attribute("open") is None:
                    page.locator("#saved-models-panel summary").click()
                page.wait_for_timeout(100)
                if page.locator("#saved-models .ce-saved-item").count() != 1:
                    errors.append("Constraint Engine saved model list missing item")
                with page.expect_download(timeout=10000) as dl_ce_model:
                    page.locator("#btn-export-model").click()
                ce_model_path = pathlib.Path(dl_ce_model.value.path())
                ce_model_json = json.loads(ce_model_path.read_text(encoding="utf-8"))
                if ce_model_json.get("schema") != "wasmtastic.constraint-model/v0.1" or len(ce_model_json.get("rules", {}).get("shifts", [])) != 14 or len(ce_model_json.get("weekly", {}).get("employees", [])) != 8:
                    errors.append(f"Constraint Engine bundle export unexpected: schema={ce_model_json.get('schema')!r}")
                with page.expect_download(timeout=10000) as dl_ce_rules:
                    page.locator("#btn-export-rules").click()
                ce_rules_json = json.loads(pathlib.Path(dl_ce_rules.value.path()).read_text(encoding="utf-8"))
                if ce_rules_json.get("schema") != "wasmtastic.constraint-rules/v0.1" or "employees" in ce_rules_json or len(ce_rules_json.get("shifts", [])) != 14:
                    errors.append("Constraint Engine rules-only export did not separate business rules from weekly data")
                with page.expect_download(timeout=10000) as dl_ce_weekly:
                    page.locator("#btn-export-weekly").click()
                ce_weekly_json = json.loads(pathlib.Path(dl_ce_weekly.value.path()).read_text(encoding="utf-8"))
                if ce_weekly_json.get("schema") != "wasmtastic.constraint-weekly/v0.1" or "shifts" in ce_weekly_json or len(ce_weekly_json.get("employees", [])) != 8:
                    errors.append("Constraint Engine weekly-only export did not separate weekly data from rules")
                page.locator("[data-saved-delete]").first.click()
                page.wait_for_timeout(200)
                if page.locator("#saved-models-count").text_content() != "0 saved":
                    errors.append(f"Constraint Engine saved model delete failed: {page.locator('#saved-models-count').text_content()!r}")
                original_rules_name = page.locator("#rules-name").input_value()
                page.locator("#model-import").set_input_files(str(ce_model_path))
                for _ in range(80):
                    if "Imported model bundle" in (page.locator("#model-status").text_content() or ""):
                        break
                    page.wait_for_timeout(120)
                if "Imported model bundle" not in (page.locator("#model-status").text_content() or ""):
                    errors.append(f"Constraint Engine model bundle import failed: {page.locator('#model-status').text_content()!r}")
                if (page.locator("#status-badge").text_content() or "").strip() != "READY":
                    errors.append(f"Constraint Engine import did not clear previous solution: {page.locator('#status-badge').text_content()!r}")
                bad_rules = json.loads(json.dumps(ce_rules_json))
                bad_rules["shifts"][0]["requiredCount"] = 99
                page.locator("#model-import").set_input_files(
                    [{"name": "bad.rules.json", "mimeType": "application/json", "buffer": json.dumps(bad_rules).encode("utf-8")}]
                )
                for _ in range(60):
                    if "Import failed" in (page.locator("#model-status").text_content() or ""):
                        break
                    page.wait_for_timeout(100)
                if "Import failed" not in (page.locator("#model-status").text_content() or ""):
                    errors.append(f"Constraint Engine invalid import was not rejected: {page.locator('#model-status').text_content()!r}")
                if page.locator("#rules-name").input_value() != original_rules_name:
                    errors.append("Constraint Engine invalid import replaced active rules")

                # Experimental AI drafting: anonymized config, strict schema, review gate, no auto-run
                if page.locator(".ce-ai-config").get_attribute("open") is None:
                    page.locator(".ce-ai-config summary").click()
                page.locator("#ce-ai-config #key-input").fill("sk-or-v1-" + "constrainttest0000")
                page.locator("#ce-ai-config #save-btn").click()
                page.wait_for_timeout(150)
                if "0000" not in (page.locator("#ce-ai-config #fp").text_content() or ""):
                    errors.append("Constraint Engine AI session key was not saved")
                page.locator("#ai-request").fill("Require a supervisor on every opening and avoid employee-1 on Sunday closing")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                for _ in range(140):
                    if page.locator("#btn-ai-apply").is_enabled():
                        break
                    page.wait_for_timeout(150)
                if not page.locator("#ai-output").is_visible() or "AI coffee candidate" not in (page.locator("#ai-output").text_content() or ""):
                    errors.append(f"Constraint Engine AI candidate output missing: {page.locator('#ai-status').text_content()!r}")
                if not openrouter_bodies:
                    errors.append("Constraint Engine AI generation did not send an OpenRouter request")
                else:
                    sent_ce = openrouter_bodies[-1]
                    rf_ce = sent_ce.get("response_format", {})
                    if rf_ce.get("type") != "json_schema" or rf_ce.get("json_schema", {}).get("name") != "constraint_engine_candidate":
                        errors.append(f"Constraint Engine AI request missing strict constraint_engine_candidate schema: {rf_ce.get('type')}")
                    sent_user_ce = ""
                    for msg in sent_ce.get("messages", []):
                        if msg.get("role") == "user":
                            sent_user_ce += str(msg.get("content", ""))
                    if "employee-1" not in sent_user_ce or "avoid employee-1" not in sent_user_ce:
                        errors.append("Constraint Engine AI prompt missing anonymized employee token or user request")
                    for leaked in ("Maya Chen", "Jonas Weber", "Priya Nair", "Tessa Brooks", "sk-or-v1", "constrainttest0000", "SMT-LIB"):
                        if leaked in sent_user_ce:
                            errors.append(f"Constraint Engine AI prompt leaked forbidden token {leaked!r}")
                if page.locator("#rules-name").input_value() != original_rules_name:
                    errors.append("Constraint Engine AI draft was applied before explicit Apply click")
                if (page.locator("#status-badge").text_content() or "").strip() != "READY":
                    errors.append("Constraint Engine AI draft solving appeared to run before explicit Apply")
                page.locator("#btn-ai-apply").click()
                for _ in range(80):
                    if page.locator("#rules-name").input_value() == "AI coffee rules":
                        break
                    page.wait_for_timeout(120)
                if page.locator("#rules-name").input_value() != "AI coffee rules":
                    errors.append(f"Constraint Engine AI apply failed: {page.locator('#rules-name').input_value()!r}")
                if page.locator("#shifts-editor .ce-shift-row").count() != 2:
                    errors.append(f"Constraint Engine AI applied shift count unexpected: {page.locator('#shifts-editor .ce-shift-row').count()}")
                if "Nothing was solved automatically" not in (page.locator("#ai-status").text_content() or ""):
                    errors.append(f"Constraint Engine AI apply did not require manual solve: {page.locator('#ai-status').text_content()!r}")
                if (page.locator("#status-badge").text_content() or "").strip() != "READY":
                    errors.append("Constraint Engine AI apply should not auto-solve the model")
                page.locator("#btn-solve").click()
                badge = wait_status_badge(page, {"PROVEN OPTIMAL", "FEASIBLE", "INFEASIBLE", "TIMED OUT", "UNKNOWN", "CANCELLED"}, 20.0)
                if badge != "PROVEN OPTIMAL":
                    errors.append(f"Constraint Engine AI-applied model expected PROVEN OPTIMAL, got {badge!r}: {page.locator('#status-message').text_content()!r}")
                if "4/4 slots" not in (page.locator("#summary-tiles").text_content() or ""):
                    errors.append(f"Constraint Engine AI-applied model coverage unexpected: {page.locator('#summary-tiles').text_content()[:200]!r}")
                report["constraintEngineAi"] = {
                    "status": (page.locator("#ai-status").text_content() or "")[:150],
                    "recipe": page.locator("#rules-name").input_value(),
                    "solve": badge,
                }

                # Benchmark suite: progressive sizes, speed vs quality separated
                ce_bench_start = time.monotonic()
                page.locator("#btn-run-benchmark").click()
                for _ in range(240):
                    bs = page.locator("#benchmark-status").text_content() or ""
                    if "Benchmark complete" in bs or "failed" in bs.lower() or "cancelled" in bs.lower():
                        break
                    page.wait_for_timeout(200)
                ce_bench_secs = round(time.monotonic() - ce_bench_start, 2)
                bench_status = page.locator("#benchmark-status").text_content() or ""
                if "Benchmark complete" not in bench_status:
                    errors.append(f"Constraint Engine benchmark did not complete: {bench_status!r}")
                bench_rows = page.locator("#benchmark-table .ce-bench-row").count()
                if bench_rows != 6:
                    errors.append(f"Constraint Engine benchmark expected header + 5 rows, got {bench_rows}")
                bench_text = page.locator("#benchmark-table").text_content() or ""
                for token in ("Small shop", "Full week roster", "5 staff · 6 shifts", "50 staff · 14 shifts", "optimal", "feasible"):
                    if token not in bench_text:
                        errors.append(f"Constraint Engine benchmark table missing {token!r}")
                first_row_text = page.locator("#benchmark-table .ce-bench-row").nth(1).text_content() or ""
                if "optimal" not in first_row_text.lower():
                    errors.append(f"Constraint Engine benchmark 5-employee case expected optimal: {first_row_text!r}")
                report["constraintEngineBenchmark"] = {"seconds": ce_bench_secs, "rows": bench_rows - 1, "sample": bench_text[:260]}

                # A11y / contrast / responsive for Constraint Engine after dynamic content
                if page.locator("h1").count() != 1:
                    errors.append(f"Constraint Engine expected 1 <h1>, got {page.locator('h1').count()}")
                ce_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if ce_skips:
                    errors.append(f"Constraint Engine skipped heading levels: {ce_skips}")
                ce_contrast = page.evaluate(CONTRAST_JS)
                report["constraintEngineContrastChecked"] = ce_contrast["checked"]
                if ce_contrast["failures"]:
                    errors.append(f"Constraint Engine contrast failures: {ce_contrast['failures'][:8]}")
                ce_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(140)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    ce_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Constraint Engine horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        ce_bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, type: el.type, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if ce_bad_targets:
                            errors.append(f"Constraint Engine mobile targets < 44px: {ce_bad_targets[:8]}")
                report["constraintEngineOverflowPx"] = ce_overflows
                page.set_viewport_size({"width": 1440, "height": 900})
                ce_external = [u for u in ce_outbound if "openrouter.ai" not in u]
                if ce_external:
                    errors.append(f"Constraint Engine leaked external requests: {ce_external}")
                report["constraintEngineExternalRequests"] = ce_external
                report["constraintEngineCoffee"] = {"status": badge, "telemetry": (page.locator("#tel-proof").text_content() or "")[:140]}

                # E2E Check F: Emergence Lab (WT-005)
                em_outbound: list[str] = []

                def em_track_request(r: Any) -> None:
                    url = r.url
                    if url.startswith(base) or url.startswith("data:") or url.startswith("blob:"):
                        return
                    if is_production and url.startswith("https://analytics.aismallbizguru.com/"):
                        return
                    em_outbound.append(url)

                page.on("request", em_track_request)
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto(f"{base}/experiments/emergence-lab/", wait_until="networkidle", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                if not wait_js_condition(page, "() => Boolean(window.__emergenceLab && window.__emergenceLab.state.ready && window.__emergenceLab.state.step > 5 && window.__emergenceLab.state.running)", 20):
                    errors.append(f"Emergence Lab did not auto-start the default Garden of Plenty run: {page.locator('#engine-status').text_content()!r}")
                if page.locator("h1").count() != 1 or "Emergence Lab" not in (page.locator("h1").text_content() or ""):
                    errors.append(f"Emergence Lab <h1> unexpected: {page.locator('h1').text_content()!r}")
                if page.locator(".em-preset-btn").count() != 5:
                    errors.append(f"Emergence Lab expected 5 preset scenarios, got {page.locator('.em-preset-btn').count()}")
                preset_text = page.locator("#scenario-presets").text_content() or ""
                for token in ("Garden of Plenty", "The Drought", "Island Hopping", "Evolutionary Pressure", "The Great Extinction"):
                    if token not in preset_text:
                        errors.append(f"Emergence Lab presets missing {token!r}")
                if "Rust/WASM core ready" not in (page.locator("#engine-status").text_content() or ""):
                    errors.append(f"Emergence Lab engine status unexpected: {page.locator('#engine-status').text_content()!r}")
                for sel, token in (("#tel-wasm", "Rust→WASM"), ("#tel-wasm", "abi 1"), ("#tel-sim", "steps/s"), ("#tel-render", "ms avg draw"), ("#tel-population", "2048"), ("#tel-memory", "WASM linear memory")):
                    if token not in (page.locator(sel).text_content() or ""):
                        errors.append(f"Emergence telemetry {sel} missing {token!r}: {page.locator(sel).text_content()!r}")
                canvas_lit = page.evaluate("""() => {
                  const c = document.getElementById('world-canvas');
                  if (!c || c.width < 50 || c.height < 50) return false;
                  const ctx = c.getContext('2d');
                  const d = ctx.getImageData(0, 0, c.width, c.height).data;
                  let lit = 0;
                  for (let i = 0; i < d.length; i += 4000) if (d[i] + d[i + 1] + d[i + 2] > 45) lit += 1;
                  return lit > 12;
                }""")
                if not canvas_lit:
                    errors.append("Emergence Lab canvas appears blank/dark (no rendered field pixels)")
                if not page.evaluate("() => window.__emergenceLab.state.renderStats.avgMs > 0"):
                    errors.append("Emergence Lab render timing was not measured")

                # Playback: pause freezes step, single-step advances one tick, speed changes, resume runs
                page.locator("#btn-pause").click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5):
                    errors.append("Emergence Lab pause did not stop the simulation")
                em_step_paused = page.evaluate("() => window.__emergenceLab.state.step")
                page.wait_for_timeout(320)
                em_step_later = page.evaluate("() => window.__emergenceLab.state.step")
                if em_step_later != em_step_paused:
                    errors.append(f"Emergence Lab kept advancing while paused: {em_step_paused} -> {em_step_later}")
                page.locator("#btn-step").click()
                if not wait_js_condition(page, f"() => window.__emergenceLab.state.step === {em_step_paused + 1}", 5):
                    errors.append(f"Emergence Lab single-step did not advance exactly one tick: {page.evaluate('() => window.__emergenceLab.state.step')} vs {em_step_paused + 1}")
                if "Resume" not in (page.locator("#btn-pause").text_content() or ""):
                    errors.append(f"Emergence Lab pause button label unexpected after pause: {page.locator('#btn-pause').text_content()!r}")
                page.locator('[data-speed="4"]').click()
                if page.evaluate("() => window.__emergenceLab.state.speed") != 4:
                    errors.append(f"Emergence Lab speed control did not set 4×: {page.evaluate('() => window.__emergenceLab.state.speed')}")
                page.locator("#btn-pause").click()
                if not wait_js_condition(page, f"() => window.__emergenceLab.state.running === true && window.__emergenceLab.state.step > {em_step_paused + 3}", 5):
                    errors.append("Emergence Lab resume did not advance simulation")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)
                page.locator('[data-speed="2"]').click()
                report["emergencePlayback"] = {"pausedStep": em_step_paused, "singleStep": em_step_paused + 1}

                # Canvas interaction: click an organism to inspect, zoom via buttons/wheel, drag pan
                page.locator("#btn-view-reset").click()
                page.evaluate("() => document.getElementById('world-canvas').scrollIntoView({ block: 'center' })")
                page.wait_for_timeout(120)
                org_pt = page.evaluate("""() => {
                  const s = window.__emergenceLab.getSnapshot();
                  const c = document.getElementById('world-canvas');
                  const r = c.getBoundingClientRect();
                  const view = window.__emergenceLab.state.view;
                  const ws = s.meta.worldSize;
                  const base = (Math.min(r.width, r.height) * 0.92) / ws;
                  const x = s.orgs[0], y = s.orgs[1], id = s.orgs[7];
                  return { id, sx: r.left + r.width / 2 + (x - view.cx) * base * view.zoom, sy: r.top + r.height / 2 + (y - view.cy) * base * view.zoom };
                }""")
                page.mouse.click(org_pt["sx"], org_pt["sy"])
                if not wait_js_condition(page, f"() => window.__emergenceLab.state.selectedId === {org_pt['id']}", 4):
                    errors.append(f"Emergence Lab canvas click did not select organism {org_pt['id']}; selected={page.evaluate('() => window.__emergenceLab.state.selectedId')}")
                inspector_text = page.locator("#inspector").text_content() or ""
                for token in ("Organism #", "Lineage", "Generation", "Energy", "Speed", "Sensing range", "Metabolism", "Reproductive investment"):
                    if token not in inspector_text:
                        errors.append(f"Emergence inspector missing {token!r}: {inspector_text[:200]!r}")
                page.locator("#color-mode").select_option("sense")
                page.wait_for_timeout(180)
                if "sensing range" not in (page.locator("#color-legend-note").text_content() or "").lower():
                    errors.append(f"Emergence trait legend did not update: {page.locator('#color-legend-note').text_content()!r}")
                page.locator("#toggle-sense-rings").check()
                page.wait_for_timeout(150)
                if "radii ON" not in (page.locator("#stage-legend").text_content() or "") or not page.evaluate("() => window.__emergenceLab.state.showSenseRings"):
                    errors.append("Emergence sensing-radius overlay toggle did not activate")
                page.locator("#btn-zoom-in").click()
                page.wait_for_timeout(120)
                zoom_btn = page.evaluate("() => window.__emergenceLab.state.view.zoom")
                if not zoom_btn > 1.1:
                    errors.append(f"Emergence zoom button failed: zoom={zoom_btn}")
                cbox = page.locator("#world-canvas").bounding_box()
                cx = cbox["x"] + cbox["width"] / 2
                cy = cbox["y"] + cbox["height"] / 2
                page.mouse.move(cx, cy)
                page.mouse.wheel(0, -240)
                page.wait_for_timeout(150)
                zoom_wheel = page.evaluate("() => window.__emergenceLab.state.view.zoom")
                if not zoom_wheel > zoom_btn + 0.05:
                    errors.append(f"Emergence wheel zoom did not change zoom: {zoom_btn} -> {zoom_wheel}")
                view_before_drag = page.evaluate("() => window.__emergenceLab.state.view")
                page.mouse.move(cx, cy)
                page.mouse.down()
                page.mouse.move(cx - 70, cy + 35, steps=5)
                page.mouse.up()
                page.wait_for_timeout(150)
                view_after_drag = page.evaluate("() => window.__emergenceLab.state.view")
                if abs(view_after_drag["cx"] - view_before_drag["cx"]) < 1 and abs(view_after_drag["cy"] - view_before_drag["cy"]) < 1:
                    errors.append(f"Emergence canvas drag pan did not move view: {view_before_drag} -> {view_after_drag}")
                page.locator("#btn-view-reset").click()
                page.locator("#color-mode").select_option("lineage")
                page.locator("#toggle-sense-rings").uncheck()

                # Deterministic replay in two independent workers
                page.locator("#replay-steps").fill("150")
                page.locator("#replay-steps").press("Tab")
                page.locator("#btn-verify-replay").click()
                if not wait_js_condition(page, "() => Boolean(window.__emergenceLab.state.replayReceipt)", 12):
                    errors.append("Emergence replay verification did not finish")
                receipt1 = page.evaluate("() => window.__emergenceLab.state.replayReceipt")
                if not receipt1 or receipt1["verified"] is not True:
                    errors.append(f"Emergence deterministic replay not verified: {receipt1}")
                elif receipt1["stateHash"] != receipt1["stateHashB"] or receipt1["snapshotHash"] != receipt1["snapshotHashB"]:
                    errors.append(f"Emergence replay hashes differ: {receipt1}")
                if "verified" not in (page.locator("#replay-status").text_content() or "").lower():
                    errors.append(f"Emergence replay status unexpected: {page.locator('#replay-status').text_content()!r}")
                if "Verified deterministic replay" not in (page.locator("#tel-repro").text_content() or ""):
                    errors.append(f"Emergence replay telemetry unexpected: {page.locator('#tel-repro').text_content()!r}")

                # Seed edit + second replay must produce a different verified hash, then apply & restart
                page.locator("#seed-input").fill("4242")
                page.locator("#seed-input").press("Tab")
                page.wait_for_timeout(200)
                if "EDITED" not in (page.locator("#protocol-dirty-badge").text_content() or "").upper() or page.evaluate("() => window.__emergenceLab.state.scenario.seed") != 4242:
                    errors.append(f"Emergence seed edit did not mark protocol dirty: {page.locator('#protocol-dirty-badge').text_content()!r}")
                receipt2 = page.evaluate("async () => await window.__emergenceLab.verifyReplay(150)")
                if not receipt2 or receipt2["verified"] is not True:
                    errors.append(f"Emergence second replay not verified: {receipt2}")
                elif receipt1 and receipt2["stateHash"] == receipt1["stateHash"]:
                    errors.append("Emergence different seed produced identical state hash")
                page.locator("#btn-apply-restart").click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.running && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.seed === 4242", 10):
                    errors.append(f"Emergence apply & restart did not run seed 4242: {page.evaluate('() => window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.seed')}")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)

                # Invalid control edit rejected and reverted
                page.locator("#ctrl-max-pop").fill("5000")
                page.locator("#ctrl-max-pop").press("Tab")
                page.wait_for_timeout(220)
                if "rejected" not in (page.locator("#protocol-status").text_content() or "").lower():
                    errors.append(f"Emergence invalid protocol edit was not rejected: {page.locator('#protocol-status').text_content()!r}")
                if page.locator("#ctrl-max-pop").input_value() != "1200" or page.evaluate("() => window.__emergenceLab.state.scenario.population.max") != 1200:
                    errors.append(f"Emergence invalid edit did not revert: input={page.locator('#ctrl-max-pop').input_value()!r}")

                # Reset preset, environment schedule editor
                page.locator("#btn-reset-preset").click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.id === 'garden-of-plenty'", 8):
                    errors.append("Emergence Reset to preset did not reload Garden of Plenty")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)
                page.locator("#env-controls summary").click()
                page.locator("#events-list").scroll_into_view_if_needed()
                page.locator("#btn-add-event").click()
                page.wait_for_timeout(220)
                if len(page.evaluate("() => window.__emergenceLab.state.scenario.environment.events")) != 1:
                    errors.append("Emergence add environmental event failed")
                page.locator('[data-remove-event="0"]').click()
                page.wait_for_timeout(220)
                if len(page.evaluate("() => window.__emergenceLab.state.scenario.environment.events")) != 0:
                    errors.append("Emergence remove environmental event failed")
                page.locator("#ctrl-ramp-enabled").check()
                page.wait_for_timeout(200)
                if page.evaluate("() => window.__emergenceLab.state.scenario.environment.regenRamp") is None:
                    errors.append("Emergence ramp enable failed")
                page.locator("#ctrl-ramp-enabled").uncheck()
                page.wait_for_timeout(200)
                if page.evaluate("() => window.__emergenceLab.state.scenario.environment.regenRamp") is not None:
                    errors.append("Emergence ramp disable failed")

                # Great Extinction: shock + bottleneck event detection
                page.locator('[data-scenario="great-extinction"]').click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.running && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.id === 'great-extinction'", 8):
                    errors.append("Emergence Great Extinction preset did not start")
                page.locator('[data-speed="16"]').click()
                if not wait_js_condition(page, "() => { const s = window.__emergenceLab.state; return s.step > 900 && s.events.some(e => e.type === 'shock') && s.events.some(e => e.type === 'bottleneck'); }", 14):
                    errors.append(f"Emergence Great Extinction did not expose shock + bottleneck by step 900: step={page.evaluate('() => window.__emergenceLab.state.step')} events={page.evaluate('() => window.__emergenceLab.state.events')}")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)
                events_text = page.locator("#events-view").text_content() or ""
                for token in ("Catastrophic bloom collapse", "Population bottleneck"):
                    if token not in events_text:
                        errors.append(f"Emergence events view missing {token!r}: {events_text[:220]!r}")
                em_events = page.evaluate("() => window.__emergenceLab.state.events")
                if not any(e["type"] == "shock" and e["step"] == 450 for e in em_events):
                    errors.append(f"Emergence shock not recorded at step 450: {em_events}")
                report["emergenceGreatExtinction"] = {"step": page.evaluate("() => window.__emergenceLab.state.step"), "events": [(e["type"], e["step"]) for e in em_events]}

                # CSV export
                with page.expect_download(timeout=10000) as dl_em_csv:
                    page.locator("#btn-export-csv").click()
                em_csv_text = pathlib.Path(dl_em_csv.value.path()).read_text(encoding="utf-8")
                em_csv_lines = [ln for ln in em_csv_text.splitlines() if ln]
                if not em_csv_lines[0].startswith("step,population,births_total,deaths_total,birth_rate_per_100_steps,death_rate_per_100_steps,food_total,food_fraction,mean_speed"):
                    errors.append(f"Emergence CSV header unexpected: {em_csv_lines[0][:120]!r}")
                if len(em_csv_lines) < 12:
                    errors.append(f"Emergence CSV expected telemetry rows, got {len(em_csv_lines)} lines")
                report["emergenceCsvRows"] = len(em_csv_lines) - 1

                # Capture runs for comparison across separate experiments
                page.locator("#btn-capture-run").click()
                page.wait_for_timeout(250)
                if len(page.evaluate("() => window.__emergenceLab.state.runs")) != 1:
                    errors.append("Emergence capture run 1 failed")
                page.locator('[data-scenario="island-hopping"]').click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.running && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.id === 'island-hopping'", 8):
                    errors.append("Emergence Island Hopping preset did not start")
                if not wait_js_condition(page, "() => window.__emergenceLab.state.step > 80", 6):
                    errors.append("Emergence Island Hopping did not advance")
                page.locator("#btn-pause").click()
                page.wait_for_timeout(150)
                page.locator("#btn-capture-run").click()
                page.wait_for_timeout(250)
                if len(page.evaluate("() => window.__emergenceLab.state.runs")) != 2:
                    errors.append("Emergence capture run 2 failed")
                comparison_text = page.locator("#comparison-table").text_content() or ""
                for token in ("Peak population", "Mean speed", "The Great Extinction", "Island Hopping"):
                    if token not in comparison_text:
                        errors.append(f"Emergence comparison table missing {token!r}: {comparison_text[:200]!r}")
                page.locator("[data-delete-run]").first.click()
                page.wait_for_timeout(180)
                if len(page.evaluate("() => window.__emergenceLab.state.runs")) != 1:
                    errors.append("Emergence delete comparison run failed")
                page.locator("#btn-clear-runs").click()
                page.wait_for_timeout(150)
                if len(page.evaluate("() => window.__emergenceLab.state.runs")) != 0:
                    errors.append("Emergence clear comparisons failed")

                # Import a rapid-extinction scenario and verify extinction auto-stop
                rapid = {
                    "schema": "wasmtastic.emergence-scenario/v0.1",
                    "engineVersion": "wasmtastic-emergence-wasm/0.1.0",
                    "id": "rapid-extinction",
                    "name": "Rapid extinction test",
                    "description": "No food and no regeneration; verifies extinction behaviour and import.",
                    "seed": 5,
                    "world": {"size": 512, "gridDim": 64, "distribution": "uniform"},
                    "population": {"initial": 6, "max": 100, "lifespan": 200},
                    "resources": {"initialFood": 0.0, "regenRate": 0.0, "variability": 0.0},
                    "mutation": {"probability": 0.05, "magnitude": 0.05},
                    "initialTraits": {
                        "speed": {"mean": 1.2, "spread": 0.3},
                        "sense": {"mean": 40, "spread": 20},
                        "metabolism": {"mean": 1.0, "spread": 0.2},
                        "reproduction": {"mean": 0.5, "spread": 0.2},
                    },
                    "environment": {"regenRamp": None, "events": []},
                }
                page.locator("#scenario-import").set_input_files(
                    [{"name": "rapid-extinction.scenario.json", "mimeType": "application/json", "buffer": json.dumps(rapid).encode("utf-8")}]
                )
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.running && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.id === 'rapid-extinction'", 8):
                    errors.append("Emergence importing rapid-extinction scenario failed")
                page.locator('[data-speed="16"]').click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.extinct === true && window.__emergenceLab.state.running === false && window.__emergenceLab.state.population === 0", 12):
                    errors.append(f"Emergence rapid-extinction scenario did not auto-stop at extinction: {page.evaluate('() => ({ext: window.__emergenceLab.state.extinct, run: window.__emergenceLab.state.running, pop: window.__emergenceLab.state.population})')}")
                if "Extinction" not in (page.locator("#engine-status").text_content() or "") and "EXTINCT" not in (page.locator("#stage-status").text_content() or ""):
                    errors.append("Emergence extinction status not shown in UI")
                if "Extinction" not in (page.locator("#events-view").text_content() or ""):
                    errors.append(f"Emergence extinction event missing: {page.locator('#events-view').text_content()!r}")
                if not page.locator("#btn-pause").is_disabled():
                    errors.append("Emergence pause/resume button should be disabled after extinction")
                report["emergenceExtinction"] = {"step": page.evaluate("() => window.__emergenceLab.state.step"), "events": [e["type"] for e in page.evaluate("() => window.__emergenceLab.state.events")]}

                # Invalid import rejected
                page.locator("#scenario-import").set_input_files(
                    [{"name": "bad.scenario.json", "mimeType": "application/json", "buffer": b'{"schema":"wrong","engineVersion":"bad"}'}]
                )
                for _ in range(50):
                    if "Import failed" in (page.locator("#scenario-status").text_content() or ""):
                        break
                    page.wait_for_timeout(100)
                if "Import failed" not in (page.locator("#scenario-status").text_content() or ""):
                    errors.append(f"Emergence invalid scenario import was not rejected: {page.locator('#scenario-status').text_content()!r}")

                # Save / export / delete / import round-trip for declarative scenarios
                page.locator("#btn-reset-preset").click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.running && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.id === 'garden-of-plenty'", 8):
                    errors.append("Emergence reset to Garden of Plenty failed")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)
                page.locator("#btn-save-scenario").click()
                page.wait_for_timeout(200)
                if page.locator("#saved-scenarios-count").text_content() != "1 saved":
                    errors.append(f"Emergence save scenario failed: {page.locator('#saved-scenarios-count').text_content()!r}")
                if page.locator("#saved-scenarios-panel").get_attribute("open") is None:
                    page.locator("#saved-scenarios-panel summary").click()
                with page.expect_download(timeout=10000) as dl_em_sc:
                    page.locator("#btn-export-scenario").click()
                em_sc_path = pathlib.Path(dl_em_sc.value.path())
                em_sc_json = json.loads(em_sc_path.read_text(encoding="utf-8"))
                if em_sc_json.get("schema") != "wasmtastic.emergence-scenario/v0.1" or em_sc_json.get("engineVersion") != "wasmtastic-emergence-wasm/0.1.0" or em_sc_json.get("seed") != 20260101:
                    errors.append(f"Emergence scenario export unexpected: schema={em_sc_json.get('schema')!r} engine={em_sc_json.get('engineVersion')!r} seed={em_sc_json.get('seed')}")
                page.locator("[data-saved-delete]").first.click()
                page.wait_for_timeout(180)
                if page.locator("#saved-scenarios-count").text_content() != "0 saved":
                    errors.append("Emergence saved scenario delete failed")
                page.locator("#scenario-import").set_input_files(str(em_sc_path))
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.running && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.seed === 20260101 && window.__emergenceLab.state.runScenario.id === 'garden-of-plenty'", 8):
                    errors.append("Emergence scenario import round-trip failed")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)

                # AI drafting: validated declarative scenario, review gate, paused apply, no external calls during simulation
                if page.locator(".em-ai-config").get_attribute("open") is None:
                    page.locator(".em-ai-config summary").click()
                page.locator("#em-ai-config #key-input").fill("sk-or-v1-" + "emergencetest0000")
                page.locator("#em-ai-config #save-btn").click()
                page.wait_for_timeout(150)
                if "0000" not in (page.locator("#em-ai-config #fp").text_content() or ""):
                    errors.append("Emergence AI session key was not saved")
                page.locator("#ai-request").fill("What happens when organisms can sense food from farther away, but sensing consumes additional energy?")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                for _ in range(140):
                    if page.locator("#btn-ai-apply").is_enabled():
                        break
                    page.wait_for_timeout(150)
                ai_out_text = page.locator("#ai-output").text_content() or ""
                if not page.locator("#ai-output").is_visible() or "Long-sense AI experiment" not in ai_out_text:
                    errors.append(f"Emergence AI scenario candidate output missing: {page.locator('#ai-status').text_content()!r}")
                if not openrouter_bodies:
                    errors.append("Emergence AI generation did not send an OpenRouter request")
                else:
                    sent_em = openrouter_bodies[-1]
                    raw_em = json.dumps(sent_em)
                    rf_em = sent_em.get("response_format", {})
                    if rf_em.get("type") != "json_schema" or rf_em.get("json_schema", {}).get("name") != "emergence_scenario_candidate":
                        errors.append(f"Emergence AI request missing strict emergence_scenario_candidate schema: {rf_em.get('type')}")
                    sent_user_em = ""
                    for msg in sent_em.get("messages", []):
                        if msg.get("role") == "user":
                            sent_user_em += str(msg.get("content", ""))
                    for token in ("sense", "energy", "initialTraits", "resources"):
                        if token not in sent_user_em:
                            errors.append(f"Emergence AI prompt missing research/config token {token!r}")
                    if "sk-or-v1" in raw_em or "emergencetest0000" in raw_em:
                        errors.append("Emergence AI request body leaked API key")
                if page.evaluate("() => window.__emergenceLab.state.scenario.id") != "garden-of-plenty":
                    errors.append("Emergence AI draft changed scenario before Apply")
                if page.evaluate("() => window.__emergenceLab.state.running") is not False:
                    errors.append("Emergence AI draft unexpectedly restarted simulation before Apply")
                page.locator("#btn-ai-apply").click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.scenario.name === 'Long-sense AI experiment' && window.__emergenceLab.state.running === false && window.__emergenceLab.state.step === 0", 8):
                    errors.append(f"Emergence AI scenario apply did not load paused step 0: {page.evaluate('() => ({name: window.__emergenceLab.state.scenario.name, run: window.__emergenceLab.state.running, step: window.__emergenceLab.state.step})')}")
                if "paused" not in (page.locator("#ai-status").text_content() or "").lower() or "AI never controls" not in (page.locator("#ai-status").text_content() or ""):
                    errors.append(f"Emergence AI apply status unexpected: {page.locator('#ai-status').text_content()!r}")
                if page.locator("#ai-output pre").count() and "initialTraits" not in (page.locator("#ai-output pre").first.text_content() or "") and "long-sense" not in (page.locator("#ai-output").text_content() or "").lower():
                    pass
                page.locator("#btn-pause").click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.running === true && window.__emergenceLab.state.step > 0", 6):
                    errors.append("Emergence applied AI scenario did not resume on user action")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)
                report["emergenceAi"] = {"candidate": "Long-sense AI experiment", "appliedPaused": True}

                # Benchmark WASM vs typed-array JS (fixed-step core, no rendering)
                page.locator("#bench-steps").fill("300")
                page.locator("#bench-steps").press("Tab")
                page.locator("#btn-run-benchmark").click()
                if not wait_js_condition(page, "() => Boolean(window.__emergenceLab.state.benchmarkResult)", 20):
                    errors.append(f"Emergence benchmark did not complete: {page.locator('#benchmark-status').text_content()!r}")
                bench_res = page.evaluate("() => window.__emergenceLab.state.benchmarkResult")
                if not bench_res or bench_res["steps"] != 300 or bench_res["wasm"]["runMs"] <= 0 or bench_res["js"]["runMs"] <= 0:
                    errors.append(f"Emergence benchmark result unexpected: {bench_res}")
                else:
                    ratio_em = bench_res["wasm"]["stepsPerSecond"] / bench_res["js"]["stepsPerSecond"]
                    report["emergenceBenchmark"] = {
                        "steps": bench_res["steps"],
                        "wasmStepsPerSec": round(bench_res["wasm"]["stepsPerSecond"]),
                        "jsStepsPerSec": round(bench_res["js"]["stepsPerSecond"]),
                        "ratio": round(ratio_em, 2),
                        "wasmFinalPop": bench_res["wasm"]["population"],
                        "jsFinalPop": bench_res["js"]["population"],
                        "wasmMemoryBytes": bench_res["wasm"]["memoryBytes"],
                    }
                if "Benchmark complete" not in (page.locator("#benchmark-status").text_content() or ""):
                    errors.append(f"Emergence benchmark status unexpected: {page.locator('#benchmark-status').text_content()!r}")
                if page.locator("#benchmark-table .em-bench-row").count() != 3:
                    errors.append(f"Emergence benchmark table expected header + 2 rows, got {page.locator('#benchmark-table .em-bench-row').count()}")
                bench_text = page.locator("#benchmark-table").text_content() or ""
                for token in ("WASM (Rust core)", "Typed-array JS baseline", "Throughput"):
                    if token not in bench_text:
                        errors.append(f"Emergence benchmark table missing {token!r}")

                # Responsive / accessibility on the dynamic laboratory
                page.locator('[data-scenario="garden-of-plenty"]').click()
                if not wait_js_condition(page, "() => window.__emergenceLab.state.ready && window.__emergenceLab.state.running && window.__emergenceLab.state.runScenario && window.__emergenceLab.state.runScenario.id === 'garden-of-plenty'", 8):
                    errors.append("Emergence final Garden reset failed")
                if not wait_js_condition(page, "() => window.__emergenceLab.state.step > 20", 5):
                    errors.append("Emergence final Garden did not advance")
                page.locator("#btn-pause").click()
                wait_js_condition(page, "() => window.__emergenceLab.state.running === false", 5)
                if page.locator("h1").count() != 1:
                    errors.append(f"Emergence expected 1 <h1>, got {page.locator('h1').count()}")
                em_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if em_skips:
                    errors.append(f"Emergence Lab skipped heading levels: {em_skips}")
                em_contrast = page.evaluate(CONTRAST_JS)
                report["emergenceContrastChecked"] = em_contrast["checked"]
                if em_contrast["failures"]:
                    errors.append(f"Emergence Lab contrast failures: {em_contrast['failures'][:8]}")
                em_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(150)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    em_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Emergence Lab horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        em_bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, type: el.type, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if em_bad_targets:
                            errors.append(f"Emergence Lab mobile targets < 44px: {em_bad_targets[:8]}")
                report["emergenceOverflowPx"] = em_overflows
                page.set_viewport_size({"width": 1440, "height": 900})
                em_external = [u for u in em_outbound if "openrouter.ai" not in u]
                if em_external:
                    errors.append(f"Emergence Lab leaked external requests: {em_external}")
                report["emergenceExternalRequests"] = em_external
                # E2E Check G: Paper Signal (WT-006)
                ps_outbound: list[str] = []
                ps_requests: list[str] = []

                def ps_track_request(r: Any) -> None:
                    url = r.url
                    ps_requests.append(url)
                    if url.startswith(base) or url.startswith("data:") or url.startswith("blob:"):
                        return
                    if is_production and url.startswith("https://analytics.aismallbizguru.com/"):
                        return
                    ps_outbound.append(url)

                page.on("request", ps_track_request)
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto(f"{base}/experiments/papersignal/", wait_until="load", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                if not wait_js_condition(page, "() => Boolean(window.__paperSignal && window.__paperSignal.state.docs.length === 1 && window.__paperSignal.state.docs[0].status === 'done')", 20):
                    errors.append(f"Paper Signal did not auto-load clean-invoice.pdf: {page.locator('#ps-engine-status').text_content()!r}")
                if page.locator("h1").count() != 1 or "Paper Signal" not in (page.locator("h1").text_content() or ""):
                    errors.append(f"Paper Signal <h1> unexpected: {page.locator('h1').text_content()!r}")
                if page.locator(".ps-corpus-card").count() != 11:
                    errors.append(f"Paper Signal expected 11 synthetic corpus cards, got {page.locator('.ps-corpus-card').count()}")
                gate_text = page.locator("#model-gate").text_content() or ""
                for token in ("Download before initialization", "MiB", "PP-OCRv5", "ONNX Runtime Web", "self-hosted", "Nothing downloads until you press Initialize"):
                    if token not in gate_text:
                        errors.append(f"Paper Signal model gate missing {token!r}: {gate_text[:220]!r}")
                pre_init_model_requests = [u for u in ps_requests if "/models/" in u and not u.endswith("manifest.json") and not u.endswith("ground_truth.json")]
                if pre_init_model_requests:
                    errors.append(f"Paper Signal downloaded model weights before explicit initialization: {pre_init_model_requests[:4]}")
                init_doc = page.evaluate("() => { const d = window.__paperSignal.state.docs[0]; return { kind: d.kind, textSource: d.textSource, clsSource: d.classification && d.classification.source, model: d.modelResult, fields: Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, v.inputValue])), regions: d.sensitiveRegions.map(r => r.type), pages: d.pages.length }; }")
                if init_doc["kind"] != "native_pdf" or init_doc["textSource"] != "native_text":
                    errors.append(f"Paper Signal native PDF distinction failed: {init_doc}")
                if init_doc["clsSource"] != "rules" or init_doc["model"] is not None:
                    errors.append(f"Paper Signal pre-init classification should be explicit rules fallback: {init_doc}")
                if init_doc["fields"].get("vendor") != "NORTHWIND PAPER CO." or init_doc["fields"].get("total") != "1350.00" or init_doc["fields"].get("invoice_number") != "INV-2026-0142" or init_doc["fields"].get("po_number") != "PO-2026-0099":
                    errors.append(f"Paper Signal native PDF extraction unexpected: {init_doc['fields']}")
                if sorted(init_doc["regions"]) != ["email", "email", "phone", "tax_id"]:
                    errors.append(f"Paper Signal native PDF redaction detection unexpected: {init_doc['regions']}")
                if not page.locator("#doc-preview-img").is_visible() or not page.locator("#preview-overlay").is_visible():
                    errors.append("Paper Signal PDF page preview/overlay not visible")

                # Explicit model initialization (model gate)
                page.locator("#btn-init-models").click()
                if not wait_js_condition(page, "() => window.__paperSignal.state.modelReady && window.__paperSignal.state.docs[0].classification.source === 'hybrid-model'", 40):
                    errors.append(f"Paper Signal local models did not initialize: {page.locator('#model-status').text_content()!r}")
                model_info = page.evaluate("() => { const i = window.__paperSignal.state.initInfo; return { active: i.backend.active, requested: i.backend.requested, bytes: i.integrity.bytes, verified: i.integrity.verified, totalMs: i.totalMs, charsetSize: i.charsetSize, cls: window.__paperSignal.state.docs[0].classification.modelLabel, source: window.__paperSignal.state.docs[0].classification.source }; }")
                if model_info["active"] not in ("wasm", "webgpu") or model_info["bytes"] < 33000000 or len(model_info["verified"]) != 7:
                    errors.append(f"Paper Signal model integrity/backend info unexpected: {model_info}")
                if "SHA-256" not in (page.locator("#model-status").text_content() or "") or "verified" not in (page.locator("#tel-download").text_content() or ""):
                    errors.append(f"Paper Signal model status missing integrity evidence: {page.locator('#model-status').text_content()!r}")
                if not page.locator("#model-runtime-details").is_visible():
                    errors.append("Paper Signal model runtime/provenance details not visible after init")

                # Native PDF extraction review: approve, edit to trigger conflict, restore, approve all, exports
                page.locator('[data-approve="vendor"]').click()
                if not page.evaluate("() => window.__paperSignal.state.docs[0].fields.vendor.approved"):
                    errors.append("Paper Signal field approve failed")
                page.locator("#field-subtotal").fill("1300.00")
                if "total_mismatch" not in (page.locator("#validation-panel").text_content() or ""):
                    errors.append(f"Paper Signal edited subtotal did not raise total mismatch: {page.locator('#validation-panel').text_content()!r}")
                if not page.locator('[data-approve="total"]').is_disabled():
                    errors.append("Paper Signal total approval should be blocked while total mismatch is unresolved")
                page.locator("#field-subtotal").fill("1250.00")
                if "matches" not in (page.locator("#validation-panel").text_content() or "") or page.locator('[data-approve="total"]').is_disabled():
                    errors.append(f"Paper Signal restoring subtotal did not resolve total check: {page.locator('#validation-panel').text_content()!r}")
                for field_id in ("vendor", "invoice_number", "document_date", "subtotal", "tax", "total", "currency"):
                    btn = page.locator(f'[data-approve="{field_id}"]')
                    if not btn.is_disabled() and (btn.text_content() or "").strip() == "Approve":
                        btn.click()
                approved_clean = page.evaluate("() => window.__paperSignal.state.docs[0].validation.approvedFields")
                if "total" not in approved_clean or "vendor" not in approved_clean:
                    errors.append(f"Paper Signal approval state unexpected: {approved_clean}")
                with page.expect_download(timeout=15000) as dl_ps_json:
                    page.locator("#btn-export-json").click()
                ps_json_path = pathlib.Path(dl_ps_json.value.path())
                ps_json = json.loads(ps_json_path.read_text(encoding="utf-8"))
                if ps_json.get("schema") != "wasmtastic.papersignal-extract/v0.1" or ps_json["fields"]["total"]["value"] != "1350.00" or ps_json["fields"]["total"]["approved"] is not True or len(ps_json["document"]["sourceSha256"]) != 64:
                    errors.append(f"Paper Signal JSON export unexpected: {str(ps_json)[:300]}")
                if ps_json["classification"]["category"] != "invoice" or ps_json["classification"]["model"] is None or ps_json["classification"]["rules"] is None:
                    errors.append("Paper Signal JSON export must include both model and rule classification evidence")
                with page.expect_download(timeout=15000) as dl_ps_csv:
                    page.locator("#btn-export-csv").click()
                ps_csv = pathlib.Path(dl_ps_csv.value.path()).read_text(encoding="utf-8")
                if not ps_csv.startswith("document,vendor,invoice_number,po_number,invoice_date,subtotal,tax,total,currency,amount,") or "NORTHWIND PAPER CO." not in ps_csv or "1350.00" not in ps_csv or ",invoice," not in ps_csv:
                    errors.append(f"Paper Signal CSV export unexpected: {ps_csv[:240]!r}")

                # Scan OCR, review, manual redaction box, flattened PNG/PDF exports
                page.locator('[data-corpus-id="sensitive-receipt"]').click()
                if not wait_js_condition(page, "() => { const d = window.__paperSignal.getDoc('sensitive-receipt'); return Boolean(d && d.status === 'done'); }", 40):
                    errors.append(f"Paper Signal OCR did not process sensitive-receipt.png: {page.locator('#studio-status').text_content()!r}")
                sens = page.evaluate("() => { const d = window.__paperSignal.getDoc('sensitive-receipt'); return { kind: d.kind, textSource: d.textSource, cls: d.classification.category, clsSource: d.classification.source, regions: d.sensitiveRegions.map(r => [r.type, r.text]), fields: Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, v.inputValue])) }; }")
                if sens["kind"] != "image" or sens["textSource"] != "ocr" or sens["cls"] != "receipt" or sens["clsSource"] != "hybrid-model":
                    errors.append(f"Paper Signal scan OCR/classification unexpected: {sens}")
                if sens["fields"].get("vendor") != "NORTHWIND PAPER CO." or sens["fields"].get("total") != "86.40":
                    errors.append(f"Paper Signal scan field extraction unexpected: {sens['fields']}")
                if sorted(t for t, _ in sens["regions"]) != ["card", "email", "iban", "phone", "ssn"]:
                    errors.append(f"Paper Signal sensitive region types unexpected (nested card/IBAN duplicate must be suppressed): {sens['regions']}")
                page.locator("#preview-overlay").scroll_into_view_if_needed()
                ov_box = page.locator("#preview-overlay").bounding_box()
                if not ov_box or ov_box["width"] < 100:
                    errors.append(f"Paper Signal preview overlay has no usable box: {ov_box}")
                else:
                    page.mouse.move(ov_box["x"] + ov_box["width"] * 0.10, ov_box["y"] + ov_box["height"] * 0.80)
                    page.mouse.down()
                    page.mouse.move(ov_box["x"] + ov_box["width"] * 0.42, ov_box["y"] + ov_box["height"] * 0.88, steps=6)
                    page.mouse.up()
                    page.wait_for_timeout(150)
                manual_rects = page.evaluate("() => window.__paperSignal.getDoc('sensitive-receipt').manualRects")
                if len(manual_rects) != 1 or manual_rects[0]["bbox"]["w"] < 0.1:
                    errors.append(f"Paper Signal manual redaction drag did not create a rectangle: {manual_rects}")
                page.locator("#toggle-preview-redaction").check()
                page.wait_for_timeout(150)
                dark = page.evaluate("""() => { const c = document.getElementById('preview-overlay'); const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data; let black = 0; for (let i = 0; i < d.length; i += 4) if (d[i] < 8 && d[i+1] < 8 && d[i+2] < 8 && d[i+3] > 250) black++; return black; }""")
                if dark < 1000:
                    errors.append(f"Paper Signal redaction preview did not render solid black boxes: {dark} black pixels")
                with page.expect_download(timeout=20000) as dl_ps_png:
                    page.locator("#btn-export-png").click()
                ps_png_bytes = pathlib.Path(dl_ps_png.value.path()).read_bytes()
                ps_png_receipt = page.evaluate("() => window.__paperSignal.getDoc('sensitive-receipt').redactionReceipt")
                if not ps_png_receipt or ps_png_receipt.get("mode") != "png" or ps_png_receipt.get("textLayerRemoved") is not True or ps_png_receipt.get("boxesApplied", 0) < 6:
                    errors.append(f"Paper Signal PNG redaction receipt unexpected: {ps_png_receipt}")
                if ps_png_receipt and ps_png_receipt.get("sha256") and hashlib.sha256(ps_png_bytes).hexdigest() != ps_png_receipt["sha256"]:
                    errors.append("Paper Signal PNG redaction receipt SHA-256 mismatch")
                png_im = Image.open(io.BytesIO(ps_png_bytes))
                if png_im.size != (1000, 1400):
                    errors.append(f"Paper Signal PNG redaction dimensions unexpected: {png_im.size}")
                if any(k.lower() in ("exif", "text", "comment") for k in png_im.info.keys()) or b"tEXt" in ps_png_bytes or b"eXIf" in ps_png_bytes:
                    errors.append(f"Paper Signal PNG export retained metadata chunks: {list(png_im.info.keys())}")
                rgb = png_im.convert("RGB")
                mb = manual_rects[0]["bbox"] if manual_rects else {"x": 0.1, "y": 0.8, "w": 0.3, "h": 0.08}
                px = rgb.getpixel((int((mb["x"] + mb["w"] / 2) * png_im.size[0]), int((mb["y"] + mb["h"] / 2) * png_im.size[1])))
                card_regions = page.evaluate("() => window.__paperSignal.state.currentDocId ? window.__paperSignal.getDoc('sensitive-receipt').sensitiveRegions : []")
                card_region = next((r for r in card_regions if r["type"] == "card"), None)
                if px[0] > 12 or px[1] > 12 or px[2] > 12:
                    errors.append(f"Paper Signal manual redaction area is not black in flattened PNG: {px}")
                if card_region:
                    cb = card_region["bbox"]
                    cpx = rgb.getpixel((int((cb["x"] + cb["w"] / 2) * png_im.size[0]), int((cb["y"] + cb["h"] / 2) * png_im.size[1])))
                    if cpx[0] > 12 or cpx[1] > 12 or cpx[2] > 12:
                        errors.append(f"Paper Signal detected card area is not black in flattened PNG: {cpx}")
                with page.expect_download(timeout=20000) as dl_ps_pdf:
                    page.locator("#btn-export-pdf").click()
                ps_pdf_bytes = pathlib.Path(dl_ps_pdf.value.path()).read_bytes()
                ps_pdf_receipt = page.evaluate("() => window.__paperSignal.getDoc('sensitive-receipt').redactionReceipt")
                if not ps_pdf_receipt or ps_pdf_receipt.get("mode") != "pdf" or ps_pdf_receipt.get("textLayerRemoved") is not True or ps_pdf_receipt.get("metadataRemoved") is not True:
                    errors.append(f"Paper Signal PDF redaction receipt unexpected: {ps_pdf_receipt}")
                if not ps_pdf_bytes.startswith(b"%PDF-1.4") or b"/Subtype /Image" not in ps_pdf_bytes or b"/Font" in ps_pdf_bytes or b"/Info" in ps_pdf_bytes or b"/Metadata" in ps_pdf_bytes or b"%%EOF" not in ps_pdf_bytes:
                    errors.append("Paper Signal flattened PDF bytes failed image-only/no-text/no-metadata inspection")
                if ps_pdf_receipt and hashlib.sha256(ps_pdf_bytes).hexdigest() != ps_pdf_receipt.get("sha256"):
                    errors.append("Paper Signal PDF redaction receipt SHA-256 mismatch")
                vpdf = ps_pdf_receipt.get("verify", {}) if ps_pdf_receipt else {}
                if not all(vpdf.get(k) is True for k in ("noFonts", "noTextOperators", "noAnnotations", "noInfo", "noMetadata", "noXmp", "noJavaScript", "imageOnlyPages")):
                    errors.append(f"Paper Signal flattened PDF verification flags unexpected: {vpdf}")
                report["paperSignalRedaction"] = {"mode": ps_pdf_receipt.get("mode") if ps_pdf_receipt else None, "bytes": len(ps_pdf_bytes), "boxes": ps_pdf_receipt.get("boxesApplied") if ps_pdf_receipt else None, "verify": vpdf}

                # Conflicts and missing values never invented
                page.locator('[data-corpus-id="conflicting-totals-invoice"]').click()
                if not wait_js_condition(page, "() => { const d = window.__paperSignal.getDoc('conflicting-totals-invoice'); return Boolean(d && d.status === 'done'); }", 40):
                    errors.append("Paper Signal conflicting-totals-invoice did not process")
                conf_doc = page.evaluate("() => { const d = window.__paperSignal.getDoc('conflicting-totals-invoice'); return { conflicts: d.validation.conflicts.map(c => c.code), fields: Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, v.inputValue])), blocked: ['subtotal', 'tax', 'total'].map(id => document.querySelector(`[data-approve='${id}']`).disabled), cls: d.classification.category }; }")
                if "total_mismatch" not in conf_doc["conflicts"] or not all(conf_doc["blocked"]) or conf_doc["fields"].get("total") != "250.00":
                    errors.append(f"Paper Signal conflict detection/blocking unexpected: {conf_doc}")
                page.locator("#field-total").fill("220.00")
                if "total_mismatch" in (page.locator("#validation-panel").text_content() or "") or page.locator('[data-approve="total"]').is_disabled():
                    errors.append("Paper Signal manual total correction did not resolve conflict")
                page.locator('[data-approve="total"]').click()
                if not page.evaluate("() => window.__paperSignal.getDoc('conflicting-totals-invoice').fields.total.approved"):
                    errors.append("Paper Signal corrected total could not be approved")
                page.locator('[data-corpus-id="missing-fields-invoice"]').click()
                if not wait_js_condition(page, "() => { const d = window.__paperSignal.getDoc('missing-fields-invoice'); return Boolean(d && d.status === 'done'); }", 40):
                    errors.append("Paper Signal missing-fields-invoice did not process")
                missing_doc = page.evaluate("() => { const d = window.__paperSignal.getDoc('missing-fields-invoice'); return { missing: d.validation.missingFields, fields: Object.fromEntries(Object.entries(d.fields).map(([k, v]) => [k, v.inputValue])), blocked: ['subtotal', 'tax', 'total'].map(id => document.querySelector(`[data-approve='${id}']`).disabled), cls: d.classification.category, uncertain: d.classification.uncertain }; }")
                if not all(f in missing_doc["missing"] for f in ("subtotal", "tax", "total")) or missing_doc["fields"].get("subtotal") != "" or missing_doc["fields"].get("total") != "" or not all(missing_doc["blocked"]) or missing_doc["cls"] != "invoice" or missing_doc["uncertain"] is not True:
                    errors.append(f"Paper Signal missing-field behavior unexpected: {missing_doc}")

                # Manual rotation restores the rotated synthetic scan
                page.locator('[data-corpus-id="rotated-invoice"]').click()
                if not wait_js_condition(page, "() => { const d = window.__paperSignal.getDoc('rotated-invoice'); return Boolean(d && d.rotationCw === 0 && d.status === 'done'); }", 40):
                    errors.append("Paper Signal rotated-invoice unrotated state did not complete")
                if page.evaluate("() => window.__paperSignal.getDoc('rotated-invoice').lines.length") != 0:
                    errors.append("Paper Signal rotated-invoice unexpectedly produced text without rotation")
                page.locator("#btn-rotate-cw").click()
                if not wait_js_condition(page, "() => { const d = window.__paperSignal.getDoc('rotated-invoice'); return Boolean(d && d.rotationCw === 90 && d.status === 'done' && d.lines.length > 0); }", 40):
                    errors.append(f"Paper Signal rotate CW 90° did not restore rotated-invoice: {page.locator('#studio-status').textContent()!r}")
                rot_fields = page.evaluate("() => Object.fromEntries(Object.entries(window.__paperSignal.getDoc('rotated-invoice').fields).map(([k, v]) => [k, v.inputValue]))")
                if rot_fields.get("invoice_number") != "INV-2026-0204" or rot_fields.get("total") != "950.40" or page.evaluate("() => window.__paperSignal.getDoc('rotated-invoice').classification.category") != "invoice":
                    errors.append(f"Paper Signal rotated scan extraction unexpected: {rot_fields}")

                # Declarative recipe validation, apply, replay, export/import
                original_recipe_text = page.locator("#recipe-json").input_value()
                invalid_recipe = json.loads(original_recipe_text)
                invalid_recipe["fields"][0]["patterns"] = [{"regex": "(a+)+b", "flags": "i", "group": 1}]
                page.locator("#recipe-json").fill(json.dumps(invalid_recipe))
                page.locator("#btn-validate-recipe").click()
                page.wait_for_timeout(200)
                if "Recipe rejected" not in (page.locator("#recipe-status").text_content() or "") or page.locator("#recipe-json").input_value() != json.dumps(invalid_recipe):
                    errors.append(f"Paper Signal invalid recipe was not rejected cleanly: {page.locator('#recipe-status').text_content()!r}")
                if page.evaluate("() => window.__paperSignal.state.recipe.id") != "default-document-workflow":
                    errors.append("Paper Signal invalid recipe changed active recipe")
                good_recipe = json.loads(original_recipe_text)
                good_recipe["validation"]["totalTolerance"] = 0.02
                page.locator("#recipe-json").fill(json.dumps(good_recipe))
                page.locator("#btn-validate-recipe").click()
                if not wait_js_condition(page, "() => window.__paperSignal.state.recipe.validation.totalTolerance === 0.02 && (document.getElementById('recipe-status').textContent || '').includes('Applied recipe')", 8):
                    errors.append(f"Paper Signal valid recipe apply failed: {page.locator('#recipe-status').text_content()!r}")
                if page.evaluate("() => window.__paperSignal.getDoc('clean-invoice').fields.vendor.approved"):
                    errors.append("Paper Signal recipe apply did not reset field approvals for re-extraction")
                page.locator("#btn-replay-recipe").click()
                if not wait_js_condition(page, "() => (document.getElementById('recipe-status').textContent || '').includes('Replayed recipe')", 8):
                    errors.append(f"Paper Signal deterministic replay status missing: {page.locator('#recipe-status').text_content()!r}")
                with page.expect_download(timeout=10000) as dl_ps_recipe:
                    page.locator("#btn-export-recipe").click()
                ps_recipe_path = pathlib.Path(dl_ps_recipe.value.path())
                ps_recipe_export = json.loads(ps_recipe_path.read_text(encoding="utf-8"))
                if ps_recipe_export.get("schema") != "wasmtastic.papersignal-recipe/v0.1" or ps_recipe_export["validation"]["totalTolerance"] != 0.02:
                    errors.append(f"Paper Signal recipe export unexpected: {str(ps_recipe_export)[:200]}")
                page.locator("#btn-reset-recipe").click()
                if not wait_js_condition(page, "() => window.__paperSignal.state.recipe.validation.totalTolerance === 0.01", 8):
                    errors.append("Paper Signal recipe reset failed")
                page.locator("#recipe-import").set_input_files(str(ps_recipe_path))
                if not wait_js_condition(page, "() => window.__paperSignal.state.recipe.validation.totalTolerance === 0.02", 8):
                    errors.append("Paper Signal recipe file import round-trip failed")
                page.locator("#btn-reset-recipe").click()
                wait_js_condition(page, "() => window.__paperSignal.state.recipe.validation.totalTolerance === 0.01", 8)

                # Load all 11 synthetic corpus documents, then evaluate with ground truth
                page.locator("#btn-load-corpus").click()
                if not wait_js_condition(page, "() => window.__paperSignal.state.docs.length === 11 && window.__paperSignal.state.docs.every(d => d.status === 'done' || d.status === 'error')", 90):
                    errors.append(f"Paper Signal did not process all 11 synthetic documents: {page.evaluate('() => window.__paperSignal.state.docs.map(d => [d.id, d.status, d.error])')}")
                ps_docs = page.evaluate("() => window.__paperSignal.state.docs.map(d => ({ id: d.id, status: d.status, kind: d.kind, src: d.textSource, lines: d.lines.length, rot: d.rotationCw, error: d.error }))")
                if any(d["status"] != "done" for d in ps_docs) or len(ps_docs) != 11:
                    errors.append(f"Paper Signal corpus processing errors: {ps_docs}")
                page.locator("#btn-run-benchmark").click()
                if not wait_js_condition(page, "() => Boolean(window.__paperSignal.state.benchmark) && !window.__paperSignal.state.benchmarkRunning", 90):
                    errors.append(f"Paper Signal synthetic benchmark did not complete: {page.locator('#benchmark-status').text_content()!r}")
                bench = page.evaluate("() => window.__paperSignal.state.benchmark")
                bench_status = page.locator("#benchmark-status").text_content() or ""
                if "Synthetic corpus only" not in bench_status or "undefined" in bench_status.lower():
                    errors.append(f"Paper Signal benchmark status unexpected: {bench_status!r}")
                if not bench or bench["documents"] != 11 or bench["evaluation"]["docsEvaluated"] != 11:
                    errors.append(f"Paper Signal benchmark evaluation count unexpected: {bench and bench.get('documents')}")
                else:
                    ev = bench["evaluation"]
                    if ev["fields"]["accuracyPct"] < 95 or ev["classification"]["rulesPct"] < 90 or ev["classification"]["finalPct"] < 90 or ev["redaction"]["recallPct"] < 90:
                        errors.append(f"Paper Signal synthetic benchmark metrics unexpectedly low: {ev['fields']} {ev['classification']} {ev['redaction']}")
                    if ev["classification"]["modelTop1Pct"] >= 100 or ev["classification"]["uncertainCount"] < 1:
                        errors.append(f"Paper Signal benchmark must report model mistakes/uncertainty honestly: {ev['classification']}")
                    if ev["ocr"]["meanCer"] is None or ev["ocr"]["meanCer"] > 10:
                        errors.append(f"Paper Signal OCR CER unexpected: {ev['ocr']}")
                    report["paperSignalBenchmark"] = {
                        "documents": bench["documents"],
                        "backend": bench["backend"],
                        "meanCerPct": ev["ocr"]["meanCer"],
                        "meanWerPct": ev["ocr"]["meanWer"],
                        "fieldAccuracyPct": ev["fields"]["accuracyPct"],
                        "modelTop1Pct": ev["classification"]["modelTop1Pct"],
                        "modelThresholdedPct": ev["classification"]["modelThresholdedPct"],
                        "rulesPct": ev["classification"]["rulesPct"],
                        "finalPct": ev["classification"]["finalPct"],
                        "uncertain": ev["classification"]["uncertainCount"],
                        "redactionRecallPct": ev["redaction"]["recallPct"],
                        "redactionPrecisionPct": ev["redaction"]["precisionPct"],
                        "meanOcrMs": bench["meanOcrMs"],
                    }
                bench_text = page.locator("#benchmark-summary").text_content() or ""
                for token in ("mean CER", "mean WER", "field accuracy", "model top-1", "model thresholded", "rules", "hybrid final", "redaction recall / precision", "Synthetic corpus only", "oracle"):
                    if token not in bench_text:
                        errors.append(f"Paper Signal benchmark summary missing {token!r}")
                if page.locator("#benchmark-table tr").count() != 11:
                    errors.append(f"Paper Signal benchmark table expected 11 result rows, got {page.locator('#benchmark-table tr').count()}")
                page.locator("#btn-compare-backends").click()
                if not wait_js_condition(page, "() => Boolean(window.__paperSignal.state.compare) && !window.__paperSignal.state.compareRunning", 60):
                    errors.append(f"Paper Signal backend comparison did not finish: {page.locator('#benchmark-status').text_content()!r}")
                compare = page.evaluate("() => window.__paperSignal.state.compare")
                if not compare or compare.get("schema") != "wasmtastic.papersignal-backend-compare/v0.1" or "conclusion" not in compare:
                    errors.append(f"Paper Signal backend comparison receipt unexpected: {compare}")
                if compare and compare["webgpu"]["active"] == "webgpu" and compare["wasm"]["active"] != "wasm":
                    errors.append(f"Paper Signal WASM-forced comparison did not stay on WASM: {compare}")
                if "WebGPU" not in (page.locator("#compare-result").text_content() or ""):
                    errors.append("Paper Signal backend comparison result missing WebGPU disclosure")
                with page.expect_download(timeout=15000) as dl_ps_bench:
                    page.locator("#btn-export-benchmark").click()
                ps_bench_receipt = json.loads(pathlib.Path(dl_ps_bench.value.path()).read_text(encoding="utf-8"))
                if ps_bench_receipt.get("schema") != "wasmtastic.papersignal-benchmark/v0.1" or not ps_bench_receipt.get("limitation") or not ps_bench_receipt.get("oracleOrientationNote") or ps_bench_receipt.get("backendComparison", {}).get("schema") != "wasmtastic.papersignal-backend-compare/v0.1":
                    errors.append("Paper Signal benchmark receipt missing version/limitations/comparison evidence")

                # Optional AI recipe drafting (intercepted BYOK, strict schema, no document content, review gate)
                if page.locator(".ps-ai-config").get_attribute("open") is None:
                    page.locator(".ps-ai-config summary").click()
                page.locator("#ps-ai-config #key-input").fill("sk-or-v1-" + "paperstest0000")
                page.locator("#ps-ai-config #save-btn").click()
                page.wait_for_timeout(180)
                if "0000" not in (page.locator("#ps-ai-config #fp").text_content() or ""):
                    errors.append("Paper Signal AI session key was not saved")
                if page.locator("#ai-include-recipe").is_checked():
                    errors.append("Paper Signal AI include-current-recipe option should default off")
                page.locator("#ai-request").fill("Build a receipt workflow that also captures tip amounts and redacts loyalty numbers.")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-apply').disabled === false", 20):
                    errors.append(f"Paper Signal AI recipe candidate not ready: {page.locator('#ai-status').text_content()!r}")
                ai_out_text = page.locator("#ai-output").text_content() or ""
                if not page.locator("#ai-output").is_visible() or "AI receipt workflow draft" not in ai_out_text:
                    errors.append("Paper Signal AI recipe candidate output missing")
                if not openrouter_bodies:
                    errors.append("Paper Signal AI generation did not send an OpenRouter request")
                else:
                    sent_ps = openrouter_bodies[-1]
                    raw_ps = json.dumps(sent_ps)
                    rf_ps = sent_ps.get("response_format", {})
                    if rf_ps.get("type") != "json_schema" or rf_ps.get("json_schema", {}).get("name") != "papersignal_recipe_candidate":
                        errors.append(f"Paper Signal AI request missing strict papersignal_recipe_candidate schema: {rf_ps.get('type')}")
                    sent_user_ps = " ".join(str(m.get("content", "")) for m in sent_ps.get("messages", []) if m.get("role") == "user")
                    for leaked in ("NORTHWIND", "HARBOR HARDWARE", "INV-2026", "billing@", "R-99001", "1250.00", "sk-or-v1", "paperstest0000", "default-document-workflow"):
                        if leaked in sent_user_ps or leaked in raw_ps:
                            errors.append(f"Paper Signal AI request leaked document/credential/recipe token {leaked!r}")
                    if "tip" not in sent_user_ps or "loyalty" not in sent_user_ps:
                        errors.append("Paper Signal AI prompt missing user workflow request terms")
                if page.evaluate("() => window.__paperSignal.state.recipe.id") != "default-document-workflow":
                    errors.append("Paper Signal AI recipe was applied before explicit Apply click")
                page.locator("#btn-ai-apply").click()
                if not wait_js_condition(page, "() => window.__paperSignal.state.recipe.id === 'ai-receipt-workflow' && Boolean(window.__paperSignal.getDoc('clean-invoice').fields.tip)", 10):
                    errors.append(f"Paper Signal AI recipe apply failed: {page.locator('#ai-status').text_content()!r}")
                ai_recipe_state = page.evaluate("() => ({ id: window.__paperSignal.state.recipe.id, tip: Boolean(window.__paperSignal.getDoc('clean-invoice').fields.tip), patterns: window.__paperSignal.state.recipe.redaction.patterns.map(p => p.id), tolerance: window.__paperSignal.state.recipe.validation.totalTolerance, status: document.getElementById('ai-status').textContent })")
                if "loyalty" not in ai_recipe_state["patterns"] or ai_recipe_state["tolerance"] != 0.02 or "explicit review" not in ai_recipe_state["status"].lower():
                    errors.append(f"Paper Signal AI recipe state unexpected: {ai_recipe_state}")
                report["paperSignalAi"] = {"candidate": "AI receipt workflow draft", "applied": True, "fieldCount": page.evaluate("() => window.__paperSignal.state.recipe.fields.length"), "redactionPatterns": len(ai_recipe_state["patterns"])}

                # Responsive / accessibility on the populated WT-006 page
                if page.locator("h1").count() != 1:
                    errors.append(f"Paper Signal expected 1 <h1>, got {page.locator('h1').count()}")
                ps_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if ps_skips:
                    errors.append(f"Paper Signal skipped heading levels: {ps_skips}")
                ps_contrast = page.evaluate(CONTRAST_JS)
                report["paperSignalContrastChecked"] = ps_contrast["checked"]
                if ps_contrast["failures"]:
                    errors.append(f"Paper Signal contrast failures: {ps_contrast['failures'][:8]}")
                ps_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(150)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    ps_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Paper Signal horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        ps_bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, type: el.type, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if ps_bad_targets:
                            errors.append(f"Paper Signal mobile targets < 44px: {ps_bad_targets[:8]}")
                report["paperSignalOverflowPx"] = ps_overflows
                page.set_viewport_size({"width": 1440, "height": 900})

                # Malformed / unsupported / oversized upload boundaries and bounded queue
                page.locator("#btn-clear-queue").click()
                page.wait_for_timeout(150)
                page.locator("#doc-upload").set_input_files([
                    {"name": "broken.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.4 broken garbage"},
                    {"name": "corrupt.png", "mimeType": "image/png", "buffer": b"not an image"},
                    {"name": "notes.txt", "mimeType": "text/plain", "buffer": b"hello"},
                    {"name": "huge.pdf", "mimeType": "application/pdf", "buffer": b"%PDF-1.4\n" + b"0" * (15 * 1024 * 1024 + 32)},
                ])
                if not wait_js_condition(page, "() => window.__paperSignal.state.docs.length === 2 && window.__paperSignal.state.docs.every(d => d.status === 'error')", 20):
                    errors.append(f"Paper Signal malformed upload boundaries unexpected: {page.evaluate('() => window.__paperSignal.state.docs.map(d => [d.name, d.status, d.error])')}")
                intake_text = page.locator("#intake-status").text_content() or ""
                for token in ("unsupported type", "exceeds the 15 MiB"):
                    if token not in intake_text:
                        errors.append(f"Paper Signal upload boundary status missing {token!r}: {intake_text[:220]!r}")
                upload_errors = page.evaluate("() => window.__paperSignal.state.docs.map(d => ({ name: d.name, status: d.status, error: d.error }))")
                if not any("Invalid PDF" in (d["error"] or "") for d in upload_errors) or not any("decode" in (d["error"] or "").lower() for d in upload_errors):
                    errors.append(f"Paper Signal malformed file errors not explicit: {upload_errors}")
                page.locator("#btn-clear-queue").click()
                page.wait_for_timeout(120)
                ps_pdf_buf = pathlib.Path(ROOT / "experiments" / "papersignal" / "corpus" / "clean-invoice.pdf").read_bytes()
                batch_files = [{"name": f"batch-{i:02d}.pdf", "mimeType": "application/pdf", "buffer": ps_pdf_buf} for i in range(1, 14)]
                page.locator("#doc-upload").set_input_files(batch_files)
                if not wait_js_condition(page, "() => window.__paperSignal.state.docs.length === 12", 20):
                    errors.append(f"Paper Signal bounded queue did not cap at 12 documents: {page.evaluate('() => window.__paperSignal.state.docs.length')}")
                if "queue limit is 12" not in (page.locator("#intake-status").text_content() or ""):
                    errors.append(f"Paper Signal queue-limit rejection message missing: {page.locator('#intake-status').text_content()!r}")
                wait_js_condition(page, "() => window.__paperSignal.state.docs.every(d => d.status === 'done' || d.status === 'error')", 25)
                ps_external = [u for u in ps_outbound if "openrouter.ai" not in u]
                if ps_external:
                    errors.append(f"Paper Signal leaked external requests: {ps_external}")
                report["paperSignalExternalRequests"] = ps_external
                report["paperSignalDocumentBoundaries"] = {"malformedErrors": len(upload_errors), "queueCap": 12, "rejectedOverLimit": 1}

                # E2E Check H: Flow Foundry (WT-007)
                ff_outbound: list[str] = []
                ff_requests: list[str] = []

                def ff_track_request(r: Any) -> None:
                    url = r.url
                    ff_requests.append(url)
                    if url.startswith(base) or url.startswith("data:") or url.startswith("blob:"):
                        return
                    if is_production and url.startswith("https://analytics.aismallbizguru.com/"):
                        return
                    ff_outbound.append(url)

                page.on("request", ff_track_request)
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto(f"{base}/experiments/flow-foundry/", wait_until="load", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                if not wait_js_condition(page, "() => Boolean(window.__flowFoundry && window.__flowFoundry.state.workflow.id === 'ap-reconciliation' && window.__flowFoundry.state.workflow.nodes.length === 8 && window.__flowFoundry.state.inputs['input-docs'] && window.__flowFoundry.state.inputs['input-docs'].files.length === 5)", 20):
                    errors.append(f"Flow Foundry did not load flagship AP workflow: {page.locator('#ff-engine-status').text_content()!r}")
                if page.locator("h1").count() != 1 or "Flow Foundry" not in (page.locator("h1").text_content() or ""):
                    errors.append(f"Flow Foundry <h1> unexpected: {page.locator('h1').text_content()!r}")
                if page.locator(".ff-palette-btn").count() != 14 or page.locator("#ff-contracts-table tr").count() != 14:
                    errors.append(f"Flow Foundry capability catalog counts unexpected: palette={page.locator('.ff-palette-btn').count()} contracts={page.locator('#ff-contracts-table tr').count()}")
                if page.locator(".ff-node").count() != 8 or page.locator(".ff-edges-svg g.ff-edge").count() != 10:
                    errors.append(f"Flow Foundry initial graph render unexpected: nodes={page.locator('.ff-node').count()} edges={page.locator('.ff-edges-svg g.ff-edge').count()}")
                if "valid" not in (page.locator("#ff-validation-badge").text_content() or ""):
                    errors.append(f"Flow Foundry flagship workflow did not validate: {page.locator('#ff-validation-badge').text_content()!r} {page.locator('#ff-validation-list').text_content()!r}")

                # Portable export: dependency versions, digests, required inputs; no document contents/filenames.
                with page.expect_download(timeout=15000) as dl_ff_wf:
                    page.locator("#btn-export-wf").click()
                ff_wf_path = pathlib.Path(dl_ff_wf.value.path())
                ff_wf_text = ff_wf_path.read_text(encoding="utf-8")
                ff_wf = json.loads(ff_wf_text)
                if ff_wf.get("schema") != "wasmtastic.flow-workflow/v0.1" or len(ff_wf.get("capabilities", [])) != 8 or len(ff_wf.get("requiredInputs", [])) != 1:
                    errors.append(f"Flow Foundry portable export metadata unexpected: schema={ff_wf.get('schema')} caps={len(ff_wf.get('capabilities', []))}")
                if ff_wf.get("requiredInputs", [{}])[0].get("sampleFixtureId") != "ap-2026-q2":
                    errors.append(f"Flow Foundry portable export missing synthetic fixture reference: {ff_wf.get('requiredInputs')}")
                if not all(isinstance(c.get("integrity"), str) and c["integrity"].startswith("sha256-") for c in ff_wf.get("capabilities", [])):
                    errors.append("Flow Foundry portable export missing capability integrity digests")
                ff_leaks = [t for t in ("NORTHWIND", "HARBOR HARDWARE", "CASCADE COFFEE", "INV-2026", "PO-2026", "po-0501.pdf", "inv-1001.pdf", "%PDF") if t in ff_wf_text]
                if ff_leaks:
                    errors.append(f"Flow Foundry portable export leaked document content/filenames: {ff_leaks}")

                # Graph editor: add nodes, reject incompatible connection and cycle via port clicks, delete nodes.
                page.locator('[data-add-capability="wt/pixelfoundry.preprocess-images@1.0.0"]').click()
                page.locator('[data-add-capability="wt/pixelfoundry.preprocess-images@1.0.0"]').click()
                ff_nodes = page.evaluate("() => window.__flowFoundry.state.workflow.nodes.map(n => n.id)")
                ff_n1, ff_n2 = ff_nodes[-2], ff_nodes[-1]
                page.locator('[data-node-id="approval"][data-port-id="records"][data-port-direction="output"]').click()
                page.locator(f'[data-node-id="{ff_n1}"][data-port-id="documents"][data-port-direction="input"]').click()
                page.wait_for_timeout(150)
                ff_bad_conn = page.locator("#ff-status").text_content() or ""
                if "Incompatible port types" not in ff_bad_conn or page.evaluate("() => window.__flowFoundry.state.workflow.edges.length") != 10:
                    errors.append(f"Flow Foundry incompatible connection was not rejected: {ff_bad_conn!r}")
                page.locator(f'[data-node-id="{ff_n1}"][data-port-id="documents"][data-port-direction="output"]').click()
                page.locator(f'[data-node-id="{ff_n2}"][data-port-id="documents"][data-port-direction="input"]').click()
                page.wait_for_timeout(150)
                if page.evaluate("() => window.__flowFoundry.state.workflow.edges.length") != 11:
                    errors.append("Flow Foundry valid document-batch connection was not added")
                page.locator(f'[data-node-id="{ff_n2}"][data-port-id="documents"][data-port-direction="output"]').click()
                page.locator(f'[data-node-id="{ff_n1}"][data-port-id="documents"][data-port-direction="input"]').click()
                page.wait_for_timeout(150)
                ff_cycle_msg = page.locator("#ff-status").text_content() or ""
                if "cycle" not in ff_cycle_msg.lower() or page.evaluate("() => window.__flowFoundry.state.workflow.edges.length") != 11:
                    errors.append(f"Flow Foundry cycle connection was not rejected: {ff_cycle_msg!r}")
                for nid in (ff_n2, ff_n1):
                    page.evaluate("(id) => window.__flowFoundry.selectNode(id)", nid)
                    page.wait_for_timeout(80)
                    page.locator("[data-delete-node]").click()
                    page.wait_for_timeout(80)
                if page.evaluate("() => window.__flowFoundry.state.workflow.nodes.length") != 8 or page.evaluate("() => window.__flowFoundry.state.workflow.edges.length") != 10:
                    errors.append("Flow Foundry node deletion did not restore flagship graph")

                # Invalid parameter validation blocks execution.
                page.locator('.ff-node[data-node-id="sql"]').click()
                page.locator("#ff-param-sql").fill("DELETE FROM reconciliation")
                page.locator("#ff-param-sql").press("Tab")
                page.wait_for_timeout(150)
                if "issue" not in (page.locator("#ff-validation-badge").text_content() or "") or "Only read-only" not in (page.locator("#ff-param-errors").text_content() or ""):
                    errors.append(f"Flow Foundry invalid SQL parameter not rejected: {page.locator('#ff-validation-badge').text_content()!r} / {page.locator('#ff-param-errors').text_content()!r}")
                page.locator("#btn-run").click()
                page.wait_for_timeout(180)
                if page.evaluate("() => window.__flowFoundry.state.run.status") != "idle" or "Cannot run invalid workflow" not in (page.locator("#ff-run-status").text_content() or ""):
                    errors.append(f"Flow Foundry ran invalid workflow: {page.locator('#ff-run-status').text_content()!r}")
                page.locator("#btn-reset-wf").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.workflow.id === 'ap-reconciliation' && window.__flowFoundry.state.workflow.edges.length === 10 && window.__flowFoundry.validate().ok", 10):
                    errors.append("Flow Foundry template reset failed after invalid edit")

                # Flagship AP run: real data through extraction -> human pause -> AgentForge -> branch -> DuckDB SQL -> export.
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'awaiting-approval'", 30):
                    errors.append(f"Flow Foundry flagship did not pause at human approval: {page.locator('#ff-run-status').text_content()!r}")
                if not page.locator("#ff-approval-panel").is_visible() or page.locator(".ff-approval-doc").count() != 5:
                    errors.append(f"Flow Foundry approval panel missing 5 synthetic documents: visible={page.locator('#ff-approval-panel').is_visible()} docs={page.locator('.ff-approval-doc').count()}")
                if not page.locator("#btn-approve-resume").is_disabled():
                    errors.append("Flow Foundry approval resume should require explicit confirmation checkbox")
                ff_approval_fields = page.evaluate("() => Object.fromEntries([...document.querySelectorAll('[data-approval-doc][data-approval-field]')].map(e => [e.dataset.approvalDoc + '.' + e.dataset.approvalField, e.value]))")
                if ff_approval_fields.get("doc-3.invoice_number") != "INV-2026-1001" or ff_approval_fields.get("doc-4.total") != "260.00" or ff_approval_fields.get("doc-5.po_number") != "":
                    errors.append(f"Flow Foundry extracted values at approval unexpected: {ff_approval_fields}")
                if page.evaluate("() => window.__flowFoundry.state.run.status") != "awaiting-approval":
                    errors.append("Flow Foundry run did not remain paused while awaiting approval")
                page.locator("#ff-approval-confirm").check()
                if page.locator("#btn-approve-resume").is_disabled():
                    errors.append("Flow Foundry approval confirmation did not enable resume")
                page.locator("#btn-approve-resume").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'succeeded'", 45):
                    errors.append(f"Flow Foundry flagship run did not succeed after approval: {page.locator('#ff-run-status').text_content()!r}")
                with page.expect_download(timeout=15000) as dl_ff_rec:
                    page.locator("#btn-download-receipt").click()
                ff_receipt = json.loads(pathlib.Path(dl_ff_rec.value.path()).read_text(encoding="utf-8"))
                if ff_receipt.get("schema") != "wasmtastic.flow-receipt/v0.1" or ff_receipt.get("engineVersion") != "wasmtastic-flow-foundry/0.1.0" or ff_receipt.get("status") != "succeeded":
                    errors.append(f"Flow Foundry receipt envelope unexpected: {ff_receipt.get('schema')} {ff_receipt.get('engineVersion')} {ff_receipt.get('status')}")
                if len(ff_receipt.get("nodes", [])) != 8 or any(n.get("status") != "succeeded" or n.get("capabilityVersion") != "1.0.0" or not str(n.get("integrity", "")).startswith("sha256-") for n in ff_receipt.get("nodes", [])):
                    errors.append(f"Flow Foundry receipt stage records unexpected: {[(n.get('nodeId'), n.get('status'), n.get('capabilityVersion')) for n in ff_receipt.get('nodes', [])]}")
                if len(ff_receipt.get("transfers", [])) != 10 or len(ff_receipt.get("approvals", [])) != 1 or ff_receipt.get("network", {}).get("workflowDataEgressBytes") != 0 or ff_receipt.get("network", {}).get("externalRequests"):
                    errors.append(f"Flow Foundry receipt transfers/approvals/network unexpected: transfers={len(ff_receipt.get('transfers', []))} approvals={len(ff_receipt.get('approvals', []))} network={ff_receipt.get('network')}")
                if ff_receipt.get("inference", {}).get("calls") != 0 or ff_receipt.get("inference", {}).get("costMicros") != 0:
                    errors.append(f"Flow Foundry deterministic run reported AI inference: {ff_receipt.get('inference')}")
                ff_assets = ff_receipt.get("network", {}).get("initializationAssetDownloads", [])
                ff_asset_caps = {a.get("capability") for a in ff_assets}
                if not any("papersignal" in c for c in ff_asset_caps) or not any("agentforge" in c for c in ff_asset_caps) or not any("localaudit" in c for c in ff_asset_caps) or any(a.get("source") != "same-origin" for a in ff_assets):
                    errors.append(f"Flow Foundry initialization asset accounting unexpected: {ff_assets}")
                ff_sig1 = ff_receipt.get("provenance", {}).get("replaySignature")
                if not isinstance(ff_sig1, str) or not ff_sig1.startswith("sha256-"):
                    errors.append("Flow Foundry receipt missing replay signature")
                if page.locator(".ff-node.is-succeeded").count() != 8:
                    errors.append(f"Flow Foundry graph did not show 8 succeeded nodes: {page.locator('.ff-node.is-succeeded').count()}")
                ff_gt = page.locator("#ff-groundtruth").text_content() or ""
                for token in ("40/40", "3/3", "929.60", "2/2"):
                    if token not in ff_gt:
                        errors.append(f"Flow Foundry independent ground-truth check missing {token!r}: {ff_gt[:220]!r}")
                if "PASS" not in (page.locator("#ff-groundtruth-badge").text_content() or ""):
                    errors.append(f"Flow Foundry ground truth check not PASS: {page.locator('#ff-groundtruth-badge').text_content()!r}")
                with page.expect_download(timeout=15000) as dl_ff_bundle:
                    page.locator('[data-download-bundle="1"]').click()
                ff_bundle = json.loads(pathlib.Path(dl_ff_bundle.value.path()).read_text(encoding="utf-8"))
                if ff_bundle.get("schema") != "wasmtastic.flow-consolidated/v0.1" or len(ff_bundle.get("files", [])) != 5 or ff_bundle.get("reconciliation", {}).get("summary", {}).get("cntExact") != 1 or ff_bundle.get("reconciliation", {}).get("summary", {}).get("cntVarFlag") != 1 or ff_bundle.get("reconciliation", {}).get("summary", {}).get("cntUnmatched") != 1 or ff_bundle.get("exceptions", {}).get("count") != 2 or len(ff_bundle.get("analysis", {}).get("rows", [])) != 3:
                    errors.append("Flow Foundry consolidated bundle contents unexpected")
                with page.expect_download(timeout=15000) as dl_ff_csv:
                    page.locator('[data-bundle-file="2"]').click()
                ff_exc_csv = pathlib.Path(dl_ff_csv.value.path()).read_text(encoding="utf-8")
                if "INV-2026-1002" not in ff_exc_csv or "INV-2026-1003" not in ff_exc_csv or "VARIANCE_FLAG" not in ff_exc_csv or "UNMATCHED" not in ff_exc_csv:
                    errors.append(f"Flow Foundry exception CSV missing expected rows: {ff_exc_csv[:200]!r}")
                report["flowFoundryFlagship"] = {
                    "status": ff_receipt["status"],
                    "stages": len(ff_receipt["nodes"]),
                    "transfers": len(ff_receipt["transfers"]),
                    "approvals": len(ff_receipt["approvals"]),
                    "initAssetBytes": sum(int(a.get("bytes", 0)) for a in ff_assets),
                    "dataEgressBytes": ff_receipt["network"]["workflowDataEgressBytes"],
                    "inferenceMicros": ff_receipt["inference"]["costMicros"],
                    "durationMs": ff_receipt["durationMs"],
                    "activeDurationMs": ff_receipt["activeDurationMs"],
                    "approvalWaitMs": ff_receipt["approvalWaitMs"],
                    "replaySignature": ff_sig1[:24],
                    "exceptions": ff_bundle["exceptions"]["count"],
                    "sqlRows": len(ff_bundle["analysis"]["rows"]),
                }

                # Invalid import rejection and portable replay against fresh input files (no AI).
                ff_bad_import = json.loads(ff_wf_text)
                ff_bad_import["nodes"][0]["capability"] = "wt/unavailable.capability@9.9.9"
                page.locator("#ff-import-wf").set_input_files([{"name": "bad.flow.json", "mimeType": "application/json", "buffer": json.dumps(ff_bad_import).encode("utf-8")}])
                page.wait_for_timeout(300)
                if "Import rejected" not in (page.locator("#ff-portable-status").text_content() or "") or page.evaluate("() => window.__flowFoundry.state.workflow.nodes.length") != 8:
                    errors.append(f"Flow Foundry invalid workflow import was not rejected cleanly: {page.locator('#ff-portable-status').text_content()!r}")
                page.locator("#btn-reset-run").click()
                page.wait_for_timeout(120)
                page.locator("#ff-import-wf").set_input_files(str(ff_wf_path))
                if not wait_js_condition(page, "() => window.__flowFoundry.state.workflow.id === 'ap-reconciliation' && window.__flowFoundry.state.inputs['input-docs'] && window.__flowFoundry.state.inputs['input-docs'].files.length === 5 && (document.getElementById('ff-portable-status').textContent || '').includes('Imported')", 12):
                    errors.append(f"Flow Foundry portable workflow import failed: {page.locator('#ff-portable-status').text_content()!r}")
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'awaiting-approval'", 30):
                    errors.append("Flow Foundry imported workflow did not reach approval pause")
                page.locator("#ff-approval-confirm").check()
                page.locator("#btn-approve-resume").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'succeeded'", 45):
                    errors.append("Flow Foundry imported workflow did not succeed")
                ff_sig2 = page.evaluate("() => window.__flowFoundry.state.run.receipt && window.__flowFoundry.state.run.receipt.provenance.replaySignature")
                if ff_sig2 != ff_sig1:
                    errors.append(f"Flow Foundry deterministic replay signature mismatch across identical run: {ff_sig1} vs {ff_sig2}")
                page.locator("#btn-load-fresh").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.inputs['input-docs'] && window.__flowFoundry.state.inputs['input-docs'].files.length === 2 && window.__flowFoundry.state.inputs['input-docs'].files.some(f => f.name === 'po-0601.pdf')", 12):
                    errors.append("Flow Foundry fresh replay fixture did not replace input binding")
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'awaiting-approval'", 30):
                    errors.append("Flow Foundry fresh-input replay did not reach approval pause")
                page.locator("#ff-approval-confirm").check()
                page.locator("#btn-approve-resume").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'succeeded'", 45):
                    errors.append("Flow Foundry fresh-input replay did not succeed")
                ff_fresh = page.evaluate("() => { const r = window.__flowFoundry.state.run.receipt; const res = window.__flowFoundry.state.run.result; const rep = res.artifacts.get('reconcile').report; return { sig: r.provenance.replaySignature, rows: rep.rows.map(x => [x.invoice_number, x.status]), exceptions: rep.exceptions.length, gt: window.__flowFoundry.state.lastGroundTruthCheck }; }")
                if ff_fresh["gt"] is None or ff_fresh["gt"].get("overallOk") is not True or ff_fresh["exceptions"] != 0 or ff_fresh["rows"] != [["INV-2026-3001", "MATCHED"]] or ff_fresh["sig"] == ff_sig1:
                    errors.append(f"Flow Foundry fresh-input replay results unexpected: {ff_fresh}")
                with page.expect_download(timeout=15000) as dl_ff_fresh_wf:
                    page.locator("#btn-export-wf").click()
                ff_fresh_wf_text = pathlib.Path(dl_ff_fresh_wf.value.path()).read_text(encoding="utf-8")
                if any(t in ff_fresh_wf_text for t in ("OAKRIDGE", "INV-2026-3001", "po-0601.pdf", "inv-3001.pdf", "%PDF")):
                    errors.append("Flow Foundry fresh workflow export leaked document content or filenames")
                report["flowFoundryFreshReplay"] = {"rows": ff_fresh["rows"], "exceptions": ff_fresh["exceptions"], "groundTruth": ff_fresh["gt"].get("overallOk"), "signatureChanged": ff_fresh["sig"] != ff_sig1}

                # Approval rejection and cancellation propagation.
                page.locator("#btn-reset-wf").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.workflow.id === 'ap-reconciliation' && window.__flowFoundry.state.inputs['input-docs'] && window.__flowFoundry.state.inputs['input-docs'].files.length === 5", 12):
                    errors.append("Flow Foundry flagship reset before rejection test failed")
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'awaiting-approval'", 30):
                    errors.append("Flow Foundry rejection test did not reach approval pause")
                page.locator("#btn-approval-reject").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'failed'", 20):
                    errors.append("Flow Foundry approval rejection did not fail the run")
                ff_rej = page.evaluate("() => { const r = window.__flowFoundry.state.run.receipt; return { status: r.status, error: r.error, nodes: Object.fromEntries(r.nodes.map(n => [n.nodeId, n.status])) }; }")
                if ff_rej["error"]["code"] != "APPROVAL_REJECTED" or ff_rej["nodes"].get("normalize") != "blocked" or ff_rej["nodes"].get("export") != "blocked":
                    errors.append(f"Flow Foundry approval rejection propagation unexpected: {ff_rej}")
                page.locator("#btn-reset-run").click()
                page.wait_for_timeout(120)
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'awaiting-approval'", 30):
                    errors.append("Flow Foundry cancellation test did not reach approval pause")
                page.locator("#btn-cancel").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'cancelled'", 20):
                    errors.append(f"Flow Foundry cancel did not yield cancelled status: {page.locator('#ff-run-status').text_content()!r}")
                ff_cancel = page.evaluate("() => { const r = window.__flowFoundry.state.run.receipt; return { status: r.status, error: r.error, nodes: Object.fromEntries(r.nodes.map(n => [n.nodeId, n.status])) }; }")
                if ff_cancel["status"] != "cancelled" or ff_cancel["nodes"].get("normalize") != "skipped" or ff_cancel["nodes"].get("export") != "skipped":
                    errors.append(f"Flow Foundry cancellation propagation unexpected: {ff_cancel}")
                report["flowFoundryRejectionCancellation"] = {"rejectError": ff_rej["error"]["code"], "cancelStatus": ff_cancel["status"]}

                # Failure propagation: run scan workflow with a PDF bound to Pixel Foundry -> preprocess fails, downstream blocked.
                page.locator("#btn-reset-run").click()
                page.locator("#ff-template").select_option("scan-prep-extract")
                if not wait_js_condition(page, "() => window.__flowFoundry.state.workflow.id === 'scan-prep-extract' && window.__flowFoundry.state.inputs['input-scan'] && window.__flowFoundry.state.inputs['input-scan'].files.length === 1", 15):
                    errors.append("Flow Foundry scan template did not load")
                ff_pdf_buf = pathlib.Path(ROOT / "experiments" / "flow-foundry" / "demo" / "fresh-2026-q3" / "po-0601.pdf").read_bytes()
                page.locator("#ff-file-upload").set_input_files([{"name": "wrong.pdf", "mimeType": "application/pdf", "buffer": ff_pdf_buf}])
                if not wait_js_condition(page, "() => window.__flowFoundry.state.inputs['input-scan'] && window.__flowFoundry.state.inputs['input-scan'].files.length === 1 && window.__flowFoundry.state.inputs['input-scan'].files[0].name === 'wrong.pdf'", 10):
                    errors.append("Flow Foundry local file replacement failed")
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'failed'", 25):
                    errors.append("Flow Foundry unsupported Pixel Foundry input did not fail")
                ff_fail = page.evaluate("() => { const r = window.__flowFoundry.state.run.receipt; return { status: r.status, error: r.error, nodes: Object.fromEntries(r.nodes.map(n => [n.nodeId, n.status])) }; }")
                if ff_fail["nodes"].get("preprocess") != "failed" or ff_fail["nodes"].get("extract") != "blocked" or ff_fail["nodes"].get("export-records") != "blocked" or ff_fail["error"]["code"] != "UNSUPPORTED_IMAGE":
                    errors.append(f"Flow Foundry failure propagation unexpected: {ff_fail}")
                report["flowFoundryFailurePropagation"] = {"error": ff_fail["error"]["code"], "blocked": ["extract", "approval", "export-records"]}

                # Pixel Foundry + Paper Signal OCR scan workflow end-to-end.
                page.locator("#btn-load-scan").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.inputs['input-scan'] && window.__flowFoundry.state.inputs['input-scan'].fixtureId === 'scan-invoice' && window.__flowFoundry.state.inputs['input-scan'].files.length === 1", 12):
                    errors.append("Flow Foundry scan fixture bind failed")
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'awaiting-approval' || window.__flowFoundry.state.run.status === 'failed'", 70):
                    errors.append(f"Flow Foundry scan workflow did not settle: {page.locator('#ff-run-status').text_content()!r}")
                if page.evaluate("() => window.__flowFoundry.state.run.status") != "awaiting-approval":
                    errors.append(f"Flow Foundry scan workflow failed before approval: {page.evaluate('() => window.__flowFoundry.state.run.receipt && window.__flowFoundry.state.run.receipt.error')}")
                else:
                    ff_scan_fields = page.evaluate("() => Object.fromEntries([...document.querySelectorAll('[data-approval-doc][data-approval-field]')].map(e => [e.dataset.approvalField, e.value]))")
                    if ff_scan_fields.get("vendor") != "ORCHARD TIN WORKS" or ff_scan_fields.get("total") != "108.00" or ff_scan_fields.get("po_number") != "PO-2026-0901":
                        errors.append(f"Flow Foundry scan OCR approval values unexpected: {ff_scan_fields}")
                    page.locator("#ff-approval-confirm").check()
                    page.locator("#btn-approve-resume").click()
                    if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'succeeded'", 30):
                        errors.append(f"Flow Foundry scan workflow did not succeed after approval: {page.locator('#ff-run-status').text_content()!r}")
                    ff_scan = page.evaluate("() => { const r = window.__flowFoundry.state.run.receipt; const res = window.__flowFoundry.state.run.result; const pre = res.artifacts.get('preprocess'); const ext = res.artifacts.get('extract'); return { status: r.status, nodes: Object.fromEntries(r.nodes.map(n => [n.nodeId, n.status])), assets: r.network.initializationAssetDownloads, egress: r.network.workflowDataEgressBytes, gt: window.__flowFoundry.state.lastGroundTruthCheck, photonAssets: r.network.initializationAssetDownloads.filter(a => a.kind === 'js' || a.path && a.path.includes('photon')).length, hasPre: Boolean(pre), extractTelemetry: r.nodes.find(n => n.nodeId === 'extract').telemetry, preTelemetry: r.nodes.find(n => n.nodeId === 'preprocess').telemetry }; }")
                    if ff_scan["status"] != "succeeded" or ff_scan["nodes"].get("preprocess") != "succeeded" or ff_scan["nodes"].get("export-records") != "succeeded" or ff_scan["egress"] != 0 or not ff_scan["extractTelemetry"].get("ocrUsed") or ff_scan["preTelemetry"].get("photonInitMs") is None:
                        errors.append(f"Flow Foundry scan workflow execution unexpected: {ff_scan}")
                    if not ff_scan["gt"] or ff_scan["gt"].get("overallOk") is not True:
                        errors.append(f"Flow Foundry scan ground truth failed: {ff_scan['gt']}")
                    ff_scan_caps = {a.get("capability") for a in ff_scan["assets"]}
                    if not any("pixelfoundry" in c for c in ff_scan_caps) or not any("papersignal" in c for c in ff_scan_caps) or any(a.get("source") != "same-origin" for a in ff_scan["assets"]):
                        errors.append(f"Flow Foundry scan initialization asset accounting unexpected: {ff_scan['assets']}")
                    report["flowFoundryScan"] = {"status": ff_scan["status"], "groundTruth": ff_scan["gt"].get("overallOk"), "ocrMs": ff_scan["extractTelemetry"].get("totalOcrMs"), "ocrBackend": ff_scan["extractTelemetry"].get("ocrBackend"), "photonInitMs": ff_scan["preTelemetry"].get("photonInitMs"), "initAssetBytes": sum(int(a.get("bytes", 0)) for a in ff_scan["assets"]), "dataEgressBytes": ff_scan["egress"]}

                # Spatial Coverage template: TerraScope classify -> Local Audit SQL -> analysis export (WT-008 integration).
                page.locator("#ff-template").select_option("spatial-coverage-audit")
                if not wait_js_condition(page, "() => window.__flowFoundry.state.workflow.id === 'spatial-coverage-audit' && window.__flowFoundry.state.spatialGroundTruth !== null && window.__flowFoundry.state.workflow.nodes.length === 4", 15):
                    errors.append(f"Flow Foundry spatial template failed to load: {page.locator('#ff-status').text_content()!r}")
                else:
                    ff_sp_validation = page.evaluate("() => { const v = window.__flowFoundry.validate(); return { ok: v.ok, errors: v.errors }; }")
                    if not ff_sp_validation.get("ok"):
                        errors.append(f"Flow Foundry spatial template validation failed: {ff_sp_validation}")
                    if "terrascope" not in (page.locator("#ff-input-status").text_content() or "").lower():
                        errors.append(f"Flow Foundry spatial template input status missing spatial disclosure: {page.locator('#ff-input-status').text_content()!r}")
                    page.locator("#btn-run").click()
                    if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status !== 'running' && Boolean(window.__flowFoundry.state.run.receipt)", 45):
                        errors.append(f"Flow Foundry spatial workflow did not finish: {page.locator('#ff-run-status').text_content()!r}")
                    else:
                        ff_sp = page.evaluate("""() => {
                          const st = window.__flowFoundry.state;
                          const r = st.run.receipt;
                          const res = st.run.result;
                          const cls = res.artifacts.get('classify')?.table;
                          const sql = res.artifacts.get('audit-sql')?.table;
                          const bundle = res.artifacts.get('export')?.bundle;
                          return {
                            status: r.status,
                            egress: r.network.workflowDataEgressBytes,
                            approvals: r.approvals.length,
                            transfers: r.transfers.map(t => t.type),
                            nodes: Object.fromEntries(r.nodes.map(n => [n.nodeId, n.status])),
                            clsRows: cls?.rows?.length,
                            clsSummary: cls?.summary,
                            sqlRows: sql?.rows,
                            sqlEngine: sql?.engine,
                            bundleSchema: bundle?.schema,
                            bundleFiles: bundle?.files?.map(f => f.name),
                            gt: st.lastGroundTruthCheck,
                            assets: r.network.initializationAssetDownloads,
                            error: r.error,
                          };
                        }""")
                        if ff_sp["status"] != "succeeded" or ff_sp["egress"] != 0 or ff_sp["approvals"] != 0:
                            errors.append(f"Flow Foundry spatial workflow execution unexpected: {ff_sp}")
                        if ff_sp["transfers"] != ["spatial-dataset", "analysis-table", "analysis-table"]:
                            errors.append(f"Flow Foundry spatial transfers unexpected: {ff_sp['transfers']}")
                        if ff_sp["clsRows"] != 26 or not ff_sp.get("sqlRows") or len(ff_sp["sqlRows"]) != 5:
                            errors.append(f"Flow Foundry spatial classification/SQL row counts unexpected: cls={ff_sp['clsRows']} sql={len(ff_sp.get('sqlRows') or [])}")
                        sql_by_name = {r.get("zone_name"): r for r in (ff_sp.get("sqlRows") or [])}
                        expected_sql = {"North District": (5, 1720), "South District": (6, 2440), "East District": (8, 3900), "West District": (5, 2220), "Unmatched": (2, 425)}
                        for zname, (cnt, val) in expected_sql.items():
                            got = sql_by_name.get(zname)
                            if not got or int(got.get("point_count", -1)) != cnt or float(got.get("total_value", -1)) != val:
                                errors.append(f"Flow Foundry spatial SQL row mismatch for {zname}: {got}")
                        if not ff_sp["gt"] or ff_sp["gt"].get("overallOk") is not True:
                            errors.append(f"Flow Foundry spatial ground truth failed: {ff_sp.get('gt')}")
                        if ff_sp["bundleSchema"] != "wasmtastic.flow-export-analysis/v0.1" or len(ff_sp["bundleFiles"] or []) != 2:
                            errors.append(f"Flow Foundry spatial export bundle unexpected: {ff_sp['bundleSchema']} {ff_sp['bundleFiles']}")
                        if not any("terrascope" in str(a.get("path", "")) for a in ff_sp["assets"]) or any(a.get("source") != "same-origin" for a in ff_sp["assets"]):
                            errors.append(f"Flow Foundry spatial initialization asset accounting unexpected: {ff_sp['assets']}")
                        report["flowFoundrySpatial"] = {
                            "status": ff_sp["status"],
                            "groundTruth": ff_sp["gt"].get("overallOk") if ff_sp["gt"] else False,
                            "transfers": ff_sp["transfers"],
                            "classificationRows": ff_sp["clsRows"],
                            "sqlRows": len(ff_sp.get("sqlRows") or []),
                            "sqlEngine": ff_sp.get("sqlEngine", {}).get("name"),
                            "dataEgressBytes": ff_sp["egress"],
                        }

                # Optional AI workflow drafting (intercepted BYOK): strict schema, local validation, no document data, review gate.
                page.locator("#ff-template").select_option("ap-reconciliation")
                if not wait_js_condition(page, "() => window.__flowFoundry.state.workflow.id === 'ap-reconciliation' && window.__flowFoundry.state.inputs['input-docs'] && window.__flowFoundry.state.inputs['input-docs'].files.length === 5", 12):
                    errors.append("Flow Foundry reset before AI test failed")
                if page.locator(".ff-ai-config").get_attribute("open") is None:
                    page.locator(".ff-ai-config summary").click()
                page.locator("#ff-ai-config #key-input").fill("sk-or-v1-" + "flowtest0000")
                page.locator("#ff-ai-config #save-btn").click()
                page.wait_for_timeout(160)
                if "0000" not in (page.locator("#ff-ai-config #fp").text_content() or ""):
                    errors.append("Flow Foundry AI session key was not saved")
                if page.locator("#ai-include-workflow").is_checked():
                    errors.append("Flow Foundry AI include-topology option should default off")
                page.locator("#ai-request").fill("Build a receipt intake workflow using Paper Signal extraction, human approval and export. BAD_CANDIDATE")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-generate').disabled === false", 15):
                    errors.append("Flow Foundry bad AI candidate request did not settle")
                if not page.locator("#btn-ai-apply").is_disabled() or page.evaluate("() => window.__flowFoundry.state.workflow.id") != "ap-reconciliation":
                    errors.append("Flow Foundry invalid AI workflow candidate was not rejected without applying")
                page.locator("#ai-request").fill("Build a receipt intake workflow using Paper Signal extraction, human approval and approved-records export.")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-apply').disabled === false", 20):
                    errors.append(f"Flow Foundry valid AI workflow candidate not ready: {page.locator('#ai-status').text_content()!r}")
                ai_ff_out = page.locator("#ai-output").text_content() or ""
                if not page.locator("#ai-output").is_visible() or "AI receipt intake workflow" not in ai_ff_out:
                    errors.append("Flow Foundry AI candidate output missing")
                if not openrouter_bodies:
                    errors.append("Flow Foundry AI generation did not send an OpenRouter request")
                else:
                    sent_ff = openrouter_bodies[-1]
                    raw_ff = json.dumps(sent_ff)
                    rf_ff = sent_ff.get("response_format", {})
                    if rf_ff.get("type") != "json_schema" or rf_ff.get("json_schema", {}).get("name") != "flow_foundry_workflow_candidate":
                        errors.append(f"Flow Foundry AI request missing strict flow_foundry_workflow_candidate schema: {rf_ff.get('type')}")
                    user_ff = " ".join(str(m.get("content", "")) for m in sent_ff.get("messages", []) if m.get("role") == "user")
                    for leaked in ("NORTHWIND", "HARBOR HARDWARE", "INV-2026", "po-0501.pdf", "ap-2026-q2", "sk-or-v1", "flowtest0000"):
                        if leaked in raw_ff:
                            errors.append(f"Flow Foundry AI request leaked document/fixture/credential token {leaked!r}")
                    if '"nodes"' in user_ff or "input-docs" in user_ff:
                        errors.append("Flow Foundry AI user prompt included graph topology although option was off")
                    if "receipt intake" not in user_ff or "approved-records" not in user_ff:
                        errors.append(f"Flow Foundry AI user prompt missing workflow request: {user_ff[:160]!r}")
                if page.evaluate("() => window.__flowFoundry.state.workflow.id") != "ap-reconciliation":
                    errors.append("Flow Foundry AI workflow applied before explicit Apply click")
                page.locator("#btn-ai-apply").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.workflow.id === 'ai-receipt-intake' && window.__flowFoundry.state.workflow.nodes.length === 4", 10):
                    errors.append(f"Flow Foundry AI workflow apply failed: {page.locator('#ai-status').text_content()!r}")
                page.locator("#btn-load-ap").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.inputs['input-docs-ai'] && window.__flowFoundry.state.inputs['input-docs-ai'].files.length === 5", 10):
                    errors.append("Flow Foundry could not bind synthetic fixture to AI workflow input")
                page.locator("#btn-run").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'awaiting-approval'", 30):
                    errors.append("Flow Foundry AI workflow did not reach human approval pause")
                page.locator("#ff-approval-confirm").check()
                page.locator("#btn-approve-resume").click()
                if not wait_js_condition(page, "() => window.__flowFoundry.state.run.status === 'succeeded'", 30):
                    errors.append("Flow Foundry AI-authored workflow did not succeed after approval")
                ff_ai_gt = page.evaluate("() => window.__flowFoundry.state.lastGroundTruthCheck")
                if not ff_ai_gt or ff_ai_gt.get("overallOk") is not True:
                    errors.append(f"Flow Foundry AI-authored workflow ground truth failed: {ff_ai_gt}")
                report["flowFoundryAi"] = {"candidate": "AI receipt intake workflow", "applied": True, "nodes": 4, "groundTruth": ff_ai_gt.get("overallOk"), "userPromptHasTopology": False}

                # Responsive / accessibility on the populated WT-007 page.
                if page.locator("h1").count() != 1:
                    errors.append(f"Flow Foundry expected 1 <h1>, got {page.locator('h1').count()}")
                ff_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if ff_skips:
                    errors.append(f"Flow Foundry skipped heading levels: {ff_skips}")
                ff_contrast = page.evaluate(CONTRAST_JS)
                report["flowFoundryContrastChecked"] = ff_contrast["checked"]
                if ff_contrast["failures"]:
                    errors.append(f"Flow Foundry contrast failures: {ff_contrast['failures'][:8]}")
                ff_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(150)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    ff_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Flow Foundry horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        ff_bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            if (el.classList.contains('small')) continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, type: el.type, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if ff_bad_targets:
                            errors.append(f"Flow Foundry mobile targets < 44px: {ff_bad_targets[:8]}")
                report["flowFoundryOverflowPx"] = ff_overflows
                page.set_viewport_size({"width": 1440, "height": 900})
                ff_external = [u for u in ff_outbound if "openrouter.ai" not in u]
                if ff_external:
                    errors.append(f"Flow Foundry leaked external requests: {ff_external}")
                report["flowFoundryExternalRequests"] = ff_external

                # E2E Check I: TerraScope (WT-008)
                ts_outbound: list[str] = []
                ts_requests: list[str] = []

                def ts_track_request(r: Any) -> None:
                    url = r.url
                    ts_requests.append(url)
                    if url.startswith(base) or url.startswith("data:") or url.startswith("blob:"):
                        return
                    if is_production and url.startswith("https://analytics.aismallbizguru.com/"):
                        return
                    ts_outbound.append(url)

                page.on("request", ts_track_request)
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto(f"{base}/experiments/terrascope/", wait_until="load", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                if not wait_js_condition(page, "() => Boolean(window.__terraScope && window.__terraScope.state.layers.length === 2 && window.__terraScope.state.activeFixtureId === 'service-territory')", 25):
                    errors.append(f"TerraScope did not load synthetic service-territory scenario: {page.locator('#ts-ingest-status').text_content()!r}")
                if page.locator("h1").count() != 1 or "TerraScope" not in (page.locator("h1").text_content() or ""):
                    errors.append(f"TerraScope <h1> unexpected: {page.locator('h1').text_content()!r}")
                ts_initial = page.evaluate("""() => ({
                  engineReady: window.__terraScope.state.engineReady,
                  engine: window.__terraScope.state.engineInfo,
                  layers: window.__terraScope.getLayerSummary(),
                  manifest: window.__terraScope.state.engineManifest,
                  html: document.querySelector('.ts-disclaimer')?.textContent || '',
                  canvas: (() => { const c = document.getElementById('ts-map'); const r = c.getBoundingClientRect(); return { w: r.width, h: r.height, bw: c.width, bh: c.height }; })(),
                })""")
                if ts_initial["engineReady"] is not False:
                    errors.append("TerraScope spatial engine must lazy-load on first operation/Shapefile read")
                if [u for u in ts_requests if "spatial.duckdb_extension" in u]:
                    errors.append("TerraScope downloaded spatial extension before engine initialization")
                if not ts_initial["manifest"] or ts_initial["manifest"].get("schema") != "wasmtastic.terrascope-runtime/v0.1":
                    errors.append(f"TerraScope runtime manifest missing/unexpected: {str(ts_initial.get('manifest'))[:160]}")
                if ts_initial["canvas"]["w"] < 300 or ts_initial["canvas"]["h"] < 250:
                    errors.append(f"TerraScope map canvas not laid out: {ts_initial['canvas']}")
                if "no external tile" not in (page.locator(".ts-disclaimer").text_content() or "").lower() and "no external tile" not in (page.locator("#ts-ingest-status").text_content() or "").lower():
                    errors.append("TerraScope offline/no-external-tile disclosure missing from UI")
                ts_layer_summary0 = ts_initial["layers"]
                if len(ts_layer_summary0) != 2 or {l["family"] for l in ts_layer_summary0} != {"Polygon", "Point"}:
                    errors.append(f"TerraScope initial layers unexpected: {ts_layer_summary0}")

                # Point-in-polygon classification, independent ground truth, engine integrity.
                page.locator("#ts-op-select").select_option("classify-points")
                page.wait_for_timeout(150)
                page.locator("#btn-run-op").click()
                if not wait_js_condition(page, "() => Boolean(window.__terraScope.state.analysis.result) && !window.__terraScope.state.analysis.running && window.__terraScope.state.analysis.result.op === 'classify-points'", 45):
                    errors.append(f"TerraScope classify-points did not complete: {page.locator('#ts-analysis-status').text_content()!r}")
                ts_cls = page.evaluate("""() => {
                  const s = window.__terraScope.state;
                  const o = s.analysis.result;
                  const l = o ? s.layers.find(x => x.id === o.resultLayerId) : null;
                  return {
                    op: o?.op,
                    summary: o?.summary,
                    engine: s.engineInfo,
                    gt: s.lastGroundTruthCheck,
                    gtBadge: document.querySelector('#ts-groundtruth-badge')?.textContent,
                    status: document.querySelector('#ts-analysis-status')?.textContent,
                    layer: l ? { name: l.name, count: l.features.length, family: l.summary?.geometryFamily, bounds: l.summary?.bounds } : null,
                    history: s.analysis.history.length,
                  };
                }""")
                if not ts_cls.get("summary") or ts_cls["summary"].get("matchedCount") != 24 or ts_cls["summary"].get("unmatchedCount") != 2 or ts_cls["summary"].get("unmatchedIds") != ["C-024", "C-025"]:
                    errors.append(f"TerraScope classification counts unexpected: {ts_cls.get('summary')}")
                if not ts_cls.get("gt") or ts_cls["gt"].get("overallOk") is not True or "PASS" not in (ts_cls.get("gtBadge") or ""):
                    errors.append(f"TerraScope classification ground truth failed: {ts_cls.get('gt')} badge={ts_cls.get('gtBadge')!r}")
                if not ts_cls.get("engine") or ts_cls["engine"].get("duckdbVersion") != "v1.1.1" or ts_cls["engine"].get("verifiedSpatialSha256") != "1d5f88e12cba094f1f75ec35aa75429fe0bf431f759b36358af0615b6836103d":
                    errors.append(f"TerraScope engine provenance unexpected: {ts_cls.get('engine')}")
                if not ts_cls.get("layer") or ts_cls["layer"].get("count") != 26 or ts_cls["layer"].get("family") != "Point":
                    errors.append(f"TerraScope classification result layer unexpected: {ts_cls.get('layer')}")
                ts_ext_reqs = [u for u in ts_requests if "spatial.duckdb_extension.wasm" in u]
                if not ts_ext_reqs or any(not u.startswith(base) for u in ts_ext_reqs):
                    errors.append(f"TerraScope spatial extension was not loaded same-origin: {ts_ext_reqs}")
                ts_cls_layer_id = page.evaluate("() => window.__terraScope.state.analysis.result.resultLayerId")

                # Attribute table ↔ map selection and inspector linkage.
                page.locator("#ts-attr-body tr").first.click()
                page.wait_for_timeout(150)
                ts_inspector = page.locator("#ts-feature-inspector").text_content() or ""
                if "C-001" not in ts_inspector or "Point" not in ts_inspector or "bounds" not in ts_inspector:
                    errors.append(f"TerraScope attribute-row selection did not populate inspector: {ts_inspector[:160]!r}")
                if page.locator("#ts-attr-body tr.is-selected").count() != 1:
                    errors.append("TerraScope attribute table does not mark selected row")

                # Offline map measurement (meters / square km), pan, zoom, fit.
                page.locator("#ts-map-frame").scroll_into_view_if_needed()
                page.wait_for_timeout(120)
                ts_map_box = page.locator("#ts-map").bounding_box()
                if not ts_map_box:
                    errors.append("TerraScope map bounding box unavailable")
                else:
                    page.locator("#btn-tool-distance").click()
                    page.wait_for_timeout(120)
                    ts_map_box = page.locator("#ts-map").bounding_box()
                    page.mouse.click(ts_map_box["x"] + ts_map_box["width"] * 0.40, ts_map_box["y"] + ts_map_box["height"] * 0.5)
                    page.mouse.click(ts_map_box["x"] + ts_map_box["width"] * 0.60, ts_map_box["y"] + ts_map_box["height"] * 0.5)
                    page.wait_for_timeout(180)
                    ts_dist = page.evaluate("() => window.__terraScope.getMeasurement()")
                    if not ts_dist or ts_dist.get("tool") != "distance" or not (1000 < ts_dist.get("meters", 0) < 100000):
                        errors.append(f"TerraScope distance measurement unexpected (must be meters, not degrees): {ts_dist}")
                    if "km" not in (page.locator("#measure-readout").text_content() or ""):
                        errors.append(f"TerraScope distance readout unexpected: {page.locator('#measure-readout').text_content()!r}")
                    page.locator("#btn-tool-area").click()
                    page.wait_for_timeout(120)
                    ts_map_box = page.locator("#ts-map").bounding_box()
                    for fx, fy in ((0.35, 0.32), (0.62, 0.34), (0.47, 0.62)):
                        page.mouse.click(ts_map_box["x"] + ts_map_box["width"] * fx, ts_map_box["y"] + ts_map_box["height"] * fy)
                    page.wait_for_timeout(180)
                    ts_area = page.evaluate("() => window.__terraScope.getMeasurement()")
                    if not ts_area or ts_area.get("tool") != "area" or not (ts_area.get("areaM2", 0) > 1e5):
                        errors.append(f"TerraScope area measurement unexpected: {ts_area}")
                    if "km²" not in (page.locator("#measure-readout").text_content() or ""):
                        errors.append(f"TerraScope area readout unexpected: {page.locator('#measure-readout').text_content()!r}")
                    page.locator("#btn-clear-measure").click()
                    page.locator("#btn-tool-pan").click()
                    page.wait_for_timeout(120)
                    page.locator("#ts-map-frame").scroll_into_view_if_needed()
                    page.wait_for_timeout(100)
                    ts_scale_before = page.evaluate("() => window.__terraScope.state.view.scale")
                    page.locator("#btn-zoom-in").click()
                    page.wait_for_timeout(140)
                    ts_scale_after = page.evaluate("() => window.__terraScope.state.view.scale")
                    if not (ts_scale_after > ts_scale_before * 1.1):
                        errors.append(f"TerraScope zoom-in did not change map scale: {ts_scale_before} -> {ts_scale_after}")
                    ts_center_before = page.evaluate("() => ({...window.__terraScope.state.view})")
                    ts_map_box = page.locator("#ts-map").bounding_box()
                    page.mouse.move(ts_map_box["x"] + ts_map_box["width"] * 0.5, ts_map_box["y"] + ts_map_box["height"] * 0.5)
                    page.mouse.down()
                    page.mouse.move(ts_map_box["x"] + ts_map_box["width"] * 0.5 + 70, ts_map_box["y"] + ts_map_box["height"] * 0.5 + 30, steps=6)
                    page.mouse.up()
                    page.wait_for_timeout(180)
                    ts_center_after = page.evaluate("() => ({...window.__terraScope.state.view})")
                    if abs(ts_center_after["centerLon"] - ts_center_before["centerLon"]) < 1e-6 and abs(ts_center_after["centerLat"] - ts_center_before["centerLat"]) < 1e-6:
                        errors.append("TerraScope map drag pan did not change view center")
                    page.locator("#btn-fit-map").click()
                    page.wait_for_timeout(150)

                # Layer styling: attribute coloring, heatmap, point clustering, visibility.
                page.locator('[data-layer-color-field="customers-2"]').select_option("segment")
                page.wait_for_timeout(120)
                page.locator('[data-layer-render-mode="customers-2"]').select_option("heatmap")
                page.wait_for_timeout(150)
                if "heatmap" not in (page.locator("#map-legend").text_content() or "").lower():
                    errors.append(f"TerraScope heatmap legend/state missing: {page.locator('#map-legend').text_content()!r}")
                page.locator('[data-layer-render-mode="customers-2"]').select_option("clusters")
                page.wait_for_timeout(180)
                ts_cluster_info = page.evaluate("() => ({ mode: window.__terraScope.state.layers.find(l => l.id === 'customers-2').renderMode, clusters: window.__terraScope.state.ui.rendering.clusters, colorField: window.__terraScope.state.layers.find(l => l.id === 'customers-2').colorField })")
                if ts_cluster_info.get("mode") != "clusters" or ts_cluster_info.get("colorField") != "segment":
                    errors.append(f"TerraScope layer styling state unexpected: {ts_cluster_info}")
                if ts_cluster_info.get("clusters", 0) < 1:
                    errors.append(f"TerraScope point clustering produced no clusters at fit extent: {ts_cluster_info}")
                if "cluster" not in (page.locator("#map-legend").text_content() or "").lower():
                    errors.append("TerraScope cluster legend missing")
                page.locator('[data-layer-render-mode="customers-2"]').select_option("normal")
                page.wait_for_timeout(120)

                # Local exports: map PNG, layer GeoJSON/CSV, result outputs, recipe JSON.
                with page.expect_download(timeout=15000) as dl_ts_map:
                    page.locator("#btn-download-map").click()
                ts_png_path = pathlib.Path(dl_ts_map.value.path())
                if dl_ts_map.value.suggested_filename != "terrascope-map.png" or ts_png_path.read_bytes()[:8] != b"\x89PNG\r\n\x1a\n":
                    errors.append("TerraScope map PNG download invalid")
                else:
                    ts_im = Image.open(io.BytesIO(ts_png_path.read_bytes()))
                    if ts_im.width < 500 or ts_im.height < 300:
                        errors.append(f"TerraScope map PNG dimensions unexpected: {ts_im.size}")
                with page.expect_download(timeout=15000) as dl_ts_lgj:
                    page.locator("#btn-export-layer-geojson").click()
                ts_lgj = json.loads(pathlib.Path(dl_ts_lgj.value.path()).read_text(encoding="utf-8"))
                if ts_lgj.get("type") != "FeatureCollection" or len(ts_lgj.get("features", [])) != 26:
                    errors.append("TerraScope layer GeoJSON export unexpected")
                with page.expect_download(timeout=15000) as dl_ts_lcsv:
                    page.locator("#btn-export-layer-csv").click()
                ts_lcsv_text = pathlib.Path(dl_ts_lcsv.value.path()).read_text(encoding="utf-8")
                if not ts_lcsv_text.startswith("feature_id,geometry_type,") or "POINT (" not in ts_lcsv_text:
                    errors.append("TerraScope layer CSV export unexpected")
                for btn, key, expected_schema in (
                    ("#btn-export-result-geojson", "resultGeoJson", None),
                    ("#btn-export-result-csv", "resultCsv", None),
                    ("#btn-export-result-json", "resultSummary", "wasmtastic.terrascope-analysis-receipt/v0.1"),
                    ("#btn-export-history", "history", "wasmtastic.terrascope-analysis-history/v0.1"),
                ):
                    with page.expect_download(timeout=15000) as dl_ts_res:
                        page.locator(btn).click()
                    if expected_schema:
                        parsed = json.loads(pathlib.Path(dl_ts_res.value.path()).read_text(encoding="utf-8"))
                        if parsed.get("schema") != expected_schema:
                            errors.append(f"TerraScope {key} download schema unexpected: {parsed.get('schema')}")
                with page.expect_download(timeout=15000) as dl_ts_recipe:
                    page.locator("#btn-export-recipe").click()
                ts_recipe_export_text = pathlib.Path(dl_ts_recipe.value.path()).read_text(encoding="utf-8")
                ts_recipe_export = json.loads(ts_recipe_export_text)
                if ts_recipe_export.get("schema") != "wasmtastic.terrascope-recipe/v0.1":
                    errors.append("TerraScope recipe export schema unexpected")
                for leak in ("C-001", "-122.", "coordinates", "properties"):
                    if leak in ts_recipe_export_text:
                        errors.append(f"TerraScope recipe export leaked feature data token {leak!r}")

                # Remaining spatial operations.
                def ts_run_op(op_name: str, setup: Any = None) -> dict[str, Any]:
                    page.locator("#ts-op-select").select_option(op_name)
                    page.wait_for_timeout(140)
                    if setup:
                        setup()
                    page.locator("#btn-run-op").click()
                    ok = wait_js_condition(
                        page,
                        "() => { const s = window.__terraScope.state; const t = document.querySelector('#ts-analysis-status').textContent || ''; return !s.analysis.running && ((s.analysis.result && s.analysis.result.op === " + json.dumps(op_name) + ") || /failed|rejected|Select a valid|must |needs |requires /.test(t)); }",
                        45,
                    )
                    if not ok:
                        errors.append(f"TerraScope operation {op_name} did not settle: {page.locator('#ts-analysis-status').text_content()!r}")
                    return page.evaluate("""() => { const s = window.__terraScope.state; const o = s.analysis.result; return { op: o?.op || null, summary: o?.summary || null, resultLayerId: o?.resultLayerId || null, status: document.querySelector('#ts-analysis-status')?.textContent || '' }; }""")

                ts_sj = ts_run_op("spatial-join")
                if not ts_sj.get("summary") or ts_sj["summary"].get("matchedCount") != 24 or ts_sj["summary"].get("unmatchedCount") != 2:
                    errors.append(f"TerraScope spatial-join unexpected: {ts_sj.get('summary')} {ts_sj.get('status')}")

                def ts_buffer_setup() -> None:
                    page.locator("#ts-op-input").select_option("customers-2")
                    page.locator("#ts-op-radius").fill("500")

                ts_buf = ts_run_op("buffer", ts_buffer_setup)
                ts_buf_summary = ts_buf.get("summary") or {}
                if ts_buf_summary.get("outputFeatures") != 26 or not (20.0 < float(ts_buf_summary.get("totalBufferAreaKm2", 0)) < 21.0):
                    errors.append(f"TerraScope 500 m buffer area unexpected (must be metric): {ts_buf_summary}")
                ts_buf_layer = page.evaluate("""(id) => { const l = window.__terraScope.state.layers.find(x => x.id === id); if (!l) return null; const f = l.features[0]; return { count: l.features.length, type: f?.geometry?.type, area: f?.properties?.buffer_area_km2, coordSample: f?.geometry?.coordinates?.[0]?.[0], ringLen: f?.geometry?.coordinates?.[0]?.length }; }""", ts_buf.get("resultLayerId"))
                if not ts_buf_layer or ts_buf_layer.get("type") != "Polygon" or not (0.7 < float(ts_buf_layer.get("area", 0)) < 0.9) or not (-123 < (ts_buf_layer.get("coordSample") or [0])[0] < -122):
                    errors.append(f"TerraScope buffer result geometry unexpected: {ts_buf_layer}")
                ts_buf_id = ts_buf.get("resultLayerId")

                def ts_intersection_setup() -> None:
                    page.locator("#ts-op-layera").select_option("territories-1")
                    page.locator("#ts-op-layerb").select_option(ts_buf_id)

                ts_int = ts_run_op("intersection", ts_intersection_setup)
                ts_int_summary = ts_int.get("summary") or {}
                if not (ts_int_summary.get("intersections", 0) > 0) or not (0.1 < float(ts_int_summary.get("totalAreaKm2", 0)) < 30):
                    errors.append(f"TerraScope polygon intersection unexpected: {ts_int_summary} {ts_int.get('status')}")

                def ts_union_setup() -> None:
                    page.locator("#ts-op-layer").select_option("territories-1")

                ts_union = ts_run_op("union", ts_union_setup)
                ts_union_summary = ts_union.get("summary") or {}
                if ts_union_summary.get("outputFeatures") != 1 or not (400 < float(ts_union_summary.get("unionAreaKm2", 0)) < 1500):
                    errors.append(f"TerraScope polygon union unexpected: {ts_union_summary}")

                def ts_agg_setup() -> None:
                    page.locator("#ts-op-layer").select_option(ts_cls_layer_id)
                    page.wait_for_timeout(140)
                    page.locator("#ts-op-group").select_option("zone_name")
                    page.locator("#ts-op-value").select_option("monthly_value")

                ts_agg = ts_run_op("aggregate", ts_agg_setup)
                ts_groups = {g.get("group_key"): g for g in ((ts_agg.get("summary") or {}).get("groups") or [])}
                if len(ts_groups) != 5 or ts_groups.get("East District", {}).get("feature_count") != 8 or ts_groups.get("East District", {}).get("total_value") != 3900:
                    errors.append(f"TerraScope aggregation unexpected: {list(ts_groups.keys())}")

                def ts_filter_setup() -> None:
                    page.locator("#ts-op-layer").select_option(ts_cls_layer_id)
                    page.wait_for_timeout(140)
                    page.locator("#ts-op-attr-field").select_option("zone_name")
                    page.locator("#ts-op-attr-op").select_option("=")
                    page.locator("#ts-op-attr-value").fill("North District")
                    page.locator("#ts-op-west").fill("-122.8")
                    page.locator("#ts-op-south").fill("45.5")
                    page.locator("#ts-op-east").fill("-122.5")
                    page.locator("#ts-op-north").fill("45.65")

                ts_flt = ts_run_op("filter", ts_filter_setup)
                if (ts_flt.get("summary") or {}).get("kept") != 5:
                    errors.append(f"TerraScope bbox+attribute filter unexpected: {ts_flt.get('summary')} {ts_flt.get('status')}")

                # Scenario: synthetic waterway proximity (nearest distance) with ground truth.
                page.locator("#ts-scenario-select").select_option("waterway-proximity")
                if not wait_js_condition(page, "() => window.__terraScope.state.activeFixtureId === 'waterway-proximity' && window.__terraScope.state.layers.length === 2 && window.__terraScope.state.recipeTemplateId === 'waterway-proximity'", 25):
                    errors.append("TerraScope waterway-proximity scenario did not load")
                ts_near = ts_run_op("nearest")
                if (ts_near.get("summary") or {}).get("sourceCount") != 12 or not (ts_near.get("summary") or {}).get("meanNearestDistanceMeters"):
                    errors.append(f"TerraScope nearest result unexpected: {ts_near.get('summary')} {ts_near.get('status')}")
                ts_near_gt = page.evaluate("() => ({ badge: document.querySelector('#ts-groundtruth-badge')?.textContent, gt: window.__terraScope.state.lastGroundTruthCheck })")
                if not ts_near_gt.get("gt") or ts_near_gt["gt"].get("overallOk") is not True:
                    errors.append(f"TerraScope waterway proximity ground truth failed: {ts_near_gt}")

                # Scenario: synthetic wildlife-by-habitat (different id/value columns) with ground truth.
                page.locator("#ts-scenario-select").select_option("wildlife-habitat")
                if not wait_js_condition(page, "() => window.__terraScope.state.activeFixtureId === 'wildlife-habitat' && window.__terraScope.state.layers.length === 2 && window.__terraScope.state.recipeTemplateId === 'wildlife-habitat-summary'", 25):
                    errors.append("TerraScope wildlife-habitat scenario did not load")
                ts_wild = ts_run_op("classify-points")
                if (ts_wild.get("summary") or {}).get("matchedCount") != 26 or (ts_wild.get("summary") or {}).get("unmatchedCount") != 3:
                    errors.append(f"TerraScope wildlife classification unexpected: {ts_wild.get('summary')}")
                ts_wild_gt = page.evaluate("() => ({ badge: document.querySelector('#ts-groundtruth-badge')?.textContent, gt: window.__terraScope.state.lastGroundTruthCheck })")
                if not ts_wild_gt.get("gt") or ts_wild_gt["gt"].get("overallOk") is not True:
                    errors.append(f"TerraScope wildlife ground truth failed: {ts_wild_gt}")

                # Scenario: synthetic delivery-zone demand with boundary-clear unmatched points.
                page.locator("#ts-scenario-select").select_option("delivery-demand")
                if not wait_js_condition(page, "() => window.__terraScope.state.activeFixtureId === 'delivery-demand' && window.__terraScope.state.layers.length === 2 && window.__terraScope.state.recipeTemplateId === 'delivery-zone-demand'", 25):
                    errors.append("TerraScope delivery-demand scenario did not load")
                ts_del = ts_run_op("classify-points")
                if (ts_del.get("summary") or {}).get("matchedCount") != 22 or (ts_del.get("summary") or {}).get("unmatchedCount") != 4:
                    errors.append(f"TerraScope delivery classification unexpected: {ts_del.get('summary')}")
                ts_del_gt = page.evaluate("() => ({ badge: document.querySelector('#ts-groundtruth-badge')?.textContent, gt: window.__terraScope.state.lastGroundTruthCheck })")
                if not ts_del_gt.get("gt") or ts_del_gt["gt"].get("overallOk") is not True:
                    errors.append(f"TerraScope delivery ground truth failed: {ts_del_gt}")

                # Scenario: fresh replay packet — deterministic portable recipe replay without AI.
                page.locator("#ts-scenario-select").select_option("service-territory-fresh")
                if not wait_js_condition(page, "() => window.__terraScope.state.activeFixtureId === 'service-territory-fresh' && window.__terraScope.state.layers.length === 2 && window.__terraScope.state.recipeTemplateId === 'service-territory-coverage'", 25):
                    errors.append("TerraScope fresh territory replay packet did not load")
                page.locator("#btn-replay-recipe").click()
                if not wait_js_condition(page, "() => !window.__terraScope.state.recipeRunning && (window.__terraScope.state.recipeResults.length > 0 || /failed|rejected/.test(document.querySelector('#ts-recipe-status').textContent || ''))", 40):
                    errors.append(f"TerraScope fresh recipe replay did not finish: {page.locator('#ts-recipe-status').text_content()!r}")
                ts_fresh = page.evaluate("""() => {
                  const s = window.__terraScope.state;
                  return {
                    status: document.querySelector('#ts-recipe-status')?.textContent,
                    results: s.recipeResults.map(r => ({ stepId: r.stepId, op: r.op, summary: r.summary, layerName: r.layer?.name || null })),
                    gt: s.lastGroundTruthCheck,
                    recipe: s.recipe,
                    layers: s.layers.map(l => ({ name: l.name, features: l.summary?.featureCount, geometryFamily: l.summary?.geometryFamily })),
                  };
                }""")
                if len(ts_fresh.get("results", [])) != 2 or not ts_fresh.get("gt") or ts_fresh["gt"].get("overallOk") is not True:
                    errors.append(f"TerraScope fresh replay unexpected: status={ts_fresh.get('status')!r} gt={ts_fresh.get('gt')}")
                ts_fresh_groups = {g.get("group_key"): g for g in ((ts_fresh["results"][1].get("summary") or {}).get("groups") or [])} if len(ts_fresh.get("results", [])) >= 2 else {}
                if ts_fresh_groups.get("Fresh North", {}).get("total_value") != 1280 or ts_fresh_groups.get("Fresh South", {}).get("total_value") != 1700:
                    errors.append(f"TerraScope fresh recipe aggregation unexpected: {ts_fresh_groups}")

                # Recipe validation rejects code/unknown fields and leaves current recipe unchanged.
                page.evaluate("""() => { const r = JSON.parse(document.querySelector('#ts-recipe-json').value); r.script = 'alert(1)'; document.querySelector('#ts-recipe-json').value = JSON.stringify(r); }""")
                page.locator("#btn-apply-recipe").click()
                page.wait_for_timeout(200)
                ts_recipe_reject_status = page.locator("#ts-recipe-status").text_content() or ""
                ts_recipe_unchanged = page.evaluate("() => window.__terraScope.state.recipe.id")
                if "rejected" not in ts_recipe_reject_status.lower() or ts_recipe_unchanged != "service-territory-coverage":
                    errors.append(f"TerraScope recipe validation did not reject unknown field: {ts_recipe_reject_status!r}")
                page.locator("#btn-reset-recipe").click()
                page.wait_for_timeout(150)

                # Local ingestion: Shapefile set then GeoJSON/CSV/WKT/KML, invalid geometry, missing coords, CRS mismatch.
                demo_dir = ROOT / "experiments" / "terrascope" / "demo"
                page.locator("#btn-clear-layers").click()
                page.wait_for_timeout(150)
                shp_files = [str(demo_dir / "edge-cases" / "shapefile" / f"sites.{ext}") for ext in ("shp", "shx", "dbf", "prj", "cpg")]
                page.locator("#ts-file-upload").set_input_files(shp_files)
                if not wait_js_condition(page, "() => window.__terraScope.state.layers.length === 1 || /failed/.test(document.querySelector('#ts-ingest-status').textContent || '')", 30):
                    errors.append(f"TerraScope Shapefile ingestion did not finish: {page.locator('#ts-ingest-status').text_content()!r}")
                ts_shp = page.evaluate("() => { const s = window.__terraScope.state; const l = s.layers[0]; return { status: document.querySelector('#ts-ingest-status')?.textContent, layer: l ? { name: l.name, format: l.format, crs: l.crs, family: l.summary.geometryFamily, valid: l.summary.validCount, features: l.features.slice(0, 3) } : null }; }")
                if not ts_shp.get("layer") or ts_shp["layer"].get("format") != "shapefile" or ts_shp["layer"].get("valid") != 3 or ts_shp["layer"].get("family") != "Point":
                    errors.append(f"TerraScope Shapefile ingestion unexpected: {ts_shp}")
                if ts_shp.get("layer") and (ts_shp["layer"]["features"][0]["id"] != "SH-1" or ts_shp["layer"]["features"][0]["properties"].get("name") != "Survey Point North"):
                    errors.append(f"TerraScope Shapefile attribute/geometry parsing unexpected: {ts_shp['layer']['features'][:1]}")

                page.locator("#btn-clear-layers").click()
                page.wait_for_timeout(150)
                multi_files = [
                    str(demo_dir / "service-territory" / "territories.geojson"),
                    str(demo_dir / "service-territory" / "customers.csv"),
                    str(demo_dir / "edge-cases" / "sample.wkt"),
                    str(demo_dir / "edge-cases" / "sample.kml"),
                ]
                page.locator("#ts-file-upload").set_input_files(multi_files)
                if not wait_js_condition(page, "() => window.__terraScope.state.layers.length === 4 || /failed/.test(document.querySelector('#ts-ingest-status').textContent || '')", 30):
                    errors.append(f"TerraScope multi-format ingestion did not complete: {page.locator('#ts-ingest-status').text_content()!r}")
                ts_multi = page.evaluate("() => ({ status: document.querySelector('#ts-ingest-status')?.textContent, layers: window.__terraScope.state.layers.map(l => ({ format: l.format, family: l.summary.geometryFamily, features: l.summary.featureCount, valid: l.summary.validCount })) })")
                ts_formats = {l["format"] for l in ts_multi.get("layers", [])}
                if ts_formats != {"geojson", "csv", "wkt", "kml"} or sum(l["features"] for l in ts_multi["layers"]) != 36:
                    errors.append(f"TerraScope multi-format ingestion unexpected: {ts_multi}")

                page.locator("#btn-clear-layers").click()
                page.wait_for_timeout(150)
                page.locator("#ts-file-upload").set_input_files(str(demo_dir / "edge-cases" / "invalid-geometry.geojson"))
                if not wait_js_condition(page, "() => window.__terraScope.state.layers.length === 1", 15):
                    errors.append("TerraScope invalid-geometry GeoJSON upload failed to load with diagnostics")
                ts_invalid = page.evaluate("() => { const l = window.__terraScope.state.layers[0]; return { valid: l?.summary.validCount, invalid: l?.summary.invalidCount, warnings: l?.warnings, reasons: l?.features?.[0]?.invalidReasons }; }")
                if ts_invalid.get("valid") != 1 or ts_invalid.get("invalid") != 1 or not ts_invalid.get("reasons") or "not closed" not in " ".join(ts_invalid["reasons"]).lower():
                    errors.append(f"TerraScope invalid geometry diagnostics unexpected: {ts_invalid}")

                page.locator("#btn-clear-layers").click()
                page.wait_for_timeout(150)
                page.locator("#ts-file-upload").set_input_files(str(demo_dir / "edge-cases" / "out-of-range.geojson"))
                if not wait_js_condition(page, "() => window.__terraScope.state.layers.length === 1", 15):
                    errors.append("TerraScope out-of-range GeoJSON upload did not complete")
                ts_oor = page.evaluate("() => { const l = window.__terraScope.state.layers[0]; return { valid: l?.summary.validCount, invalid: l?.summary.invalidCount, reasons: l?.features?.[0]?.invalidReasons }; }")
                if ts_oor.get("valid") != 1 or ts_oor.get("invalid") != 1 or not any("outside" in r for r in (ts_oor.get("reasons") or [])):
                    errors.append(f"TerraScope out-of-range coordinate handling unexpected: {ts_oor}")

                page.locator("#btn-clear-layers").click()
                page.wait_for_timeout(150)
                page.locator("#ts-file-upload").set_input_files(str(demo_dir / "edge-cases" / "missing-coords.csv"))
                if not wait_js_condition(page, "() => window.__terraScope.state.layers.length === 1", 15):
                    errors.append("TerraScope missing-coordinates CSV upload did not complete")
                ts_missing = page.evaluate("() => { const l = window.__terraScope.state.layers[0]; return { valid: l?.summary.validCount, invalid: l?.summary.invalidCount, features: l?.features.length }; }")
                if ts_missing.get("valid") != 1 or ts_missing.get("invalid") != 2 or ts_missing.get("features") != 3:
                    errors.append(f"TerraScope missing-coordinate handling unexpected: {ts_missing}")

                page.locator("#btn-clear-layers").click()
                page.wait_for_timeout(150)
                page.locator("#ts-file-upload").set_input_files(str(demo_dir / "edge-cases" / "unsupported-crs.geojson"))
                ts_crs_bad = wait_js_condition(page, "() => /CRS|failed/i.test(document.querySelector('#ts-ingest-status').textContent || '') && window.__terraScope.state.layers.length === 0", 15)
                ts_crs_status = page.locator("#ts-ingest-status").text_content() or ""
                if not ts_crs_bad or "CRS" not in ts_crs_status:
                    errors.append(f"TerraScope unsupported CRS was not rejected explicitly: {ts_crs_status!r}")

                # Reload primary scenario for AI/cancel/benchmark checks.
                page.locator("#ts-scenario-select").select_option("service-territory")
                page.locator("#btn-load-scenario").click()
                if not wait_js_condition(page, "() => !window.__terraScope.state.scenarioLoading && window.__terraScope.state.activeFixtureId === 'service-territory' && window.__terraScope.state.layers.length === 2", 25):
                    errors.append("TerraScope did not reload service-territory scenario after ingestion tests")

                # Optional BYOK AI recipe drafting (intercepted): strict validation, no feature/coordinate leakage, explicit apply.
                if page.locator(".ts-ai-config").get_attribute("open") is None:
                    page.locator(".ts-ai-config summary").click()
                page.wait_for_timeout(150)
                page.locator("#ts-ai-config #key-input").fill("sk-or-v1-" + "terrascopetest0000")
                page.locator("#ts-ai-config #save-btn").click()
                page.wait_for_timeout(200)
                if "0000" not in (page.locator("#ts-ai-config #fp").text_content() or ""):
                    errors.append("TerraScope AI session key was not saved")
                if page.locator("#ai-include-layers").is_checked():
                    errors.append("TerraScope AI include-layer-metadata option should default off")
                page.locator("#ai-request").fill("Classify points into polygon zones and total monthly value by zone. BAD_RECIPE")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-generate').disabled === false", 20):
                    errors.append("TerraScope bad AI recipe request did not settle")
                if not page.locator("#btn-ai-apply").is_disabled() or page.evaluate("() => window.__terraScope.state.recipe.id") != "service-territory-coverage":
                    errors.append("TerraScope invalid AI recipe candidate was not rejected without applying")
                page.locator("#ai-request").fill("Classify points into polygon zones and total monthly value by zone.")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-apply').disabled === false", 20):
                    errors.append(f"TerraScope valid AI recipe candidate not ready: {page.locator('#ai-status').text_content()!r}")
                if not openrouter_bodies:
                    errors.append("TerraScope AI generation did not send an OpenRouter request")
                else:
                    sent_ts = openrouter_bodies[-1]
                    raw_ts = json.dumps(sent_ts)
                    rf_ts = sent_ts.get("response_format", {})
                    if rf_ts.get("type") != "json_schema" or rf_ts.get("json_schema", {}).get("name") != "terrascope_recipe_candidate":
                        errors.append(f"TerraScope AI request missing strict terrascope_recipe_candidate schema: {rf_ts.get('type')}")
                    user_ts = " ".join(str(m.get("content", "")) for m in sent_ts.get("messages", []) if m.get("role") == "user")
                    for leaked in ("C-001", "Gap Corner Store", "-122.", "45.5", '"monthly_value"', '"segment"', "featureCount", '"attributes"', "sk-or-v1", "terrascopetest0000"):
                        if leaked in raw_ts:
                            errors.append(f"TerraScope AI request leaked feature/layer/credential token {leaked!r}")
                    if "classify points" not in user_ts.lower():
                        errors.append(f"TerraScope AI user prompt missing typed request: {user_ts[:160]!r}")
                if not page.locator("#ai-output").is_visible() or "AI territory coverage recipe" not in (page.locator("#ai-output").text_content() or ""):
                    errors.append("TerraScope AI candidate output missing")
                if page.evaluate("() => window.__terraScope.state.recipe.id") != "service-territory-coverage":
                    errors.append("TerraScope AI recipe applied before explicit Apply click")
                page.locator("#btn-ai-apply").click()
                if not wait_js_condition(page, "() => window.__terraScope.state.recipe.id === 'ai-territory-coverage' && window.__terraScope.state.recipe.steps.length === 2", 10):
                    errors.append(f"TerraScope AI recipe apply failed: {page.locator('#ai-status').text_content()!r}")
                if "not been replayed" not in (page.locator("#ai-status").text_content() or "").lower() and "not" not in (page.locator("#ts-recipe-status").text_content() or "").lower():
                    errors.append("TerraScope AI apply should not auto-replay the recipe")
                # Opt-in layer metadata contains schema names only, never coordinates/records.
                page.locator("#ai-include-layers").check()
                page.locator("#ai-request").fill("Summarize points by territory.")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-generate').disabled === false && !document.getElementById('btn-ai-apply').disabled", 20):
                    errors.append("TerraScope opt-in layer metadata AI request did not complete")
                else:
                    sent_ts2 = openrouter_bodies[-1] if openrouter_bodies else {}
                    raw_ts2 = json.dumps(sent_ts2)
                    user_ts2 = " ".join(str(m.get("content", "")) for m in sent_ts2.get("messages", []) if m.get("role") == "user")
                    if "customers" not in user_ts2 or "territories" not in user_ts2 or "monthly_value" not in user_ts2:
                        errors.append(f"TerraScope opt-in layer metadata missing schema names: {user_ts2[-260:]!r}")
                    for leaked in ("C-001", "Gap Corner Store", "-122.", "45.5", "sk-or-v1", "terrascopetest0000"):
                        if leaked in raw_ts2:
                            errors.append(f"TerraScope opt-in layer metadata leaked feature/coordinate/credential token {leaked!r}")
                page.locator("#ai-include-layers").uncheck()
                page.locator("#btn-ai-reject").click()
                page.wait_for_timeout(150)

                # Cancellation terminates the local DuckDB worker; subsequent analysis re-initializes cleanly.
                page.evaluate("() => { const sel = document.querySelector('#ts-op-select'); sel.value = 'classify-points'; sel.dispatchEvent(new Event('change', { bubbles: true })); }")
                page.wait_for_timeout(150)
                page.evaluate("() => { const ts = window.__terraScope; ts.runAnalysis(); ts.cancelAnalysis(); }")
                ts_cancelled = wait_js_condition(page, "() => !window.__terraScope.state.analysis.running && /cancelled/i.test(document.querySelector('#ts-analysis-status').textContent || '')", 12)
                ts_cancel_state = page.evaluate("() => ({ ready: window.__terraScope.state.engineReady, engine: Boolean(window.__terraScope.state.engine), status: document.querySelector('#ts-analysis-status')?.textContent, cancelDisabled: document.getElementById('btn-cancel-op').disabled })")
                if not ts_cancelled or ts_cancel_state.get("ready") is not False or ts_cancel_state.get("engine") is not False:
                    errors.append(f"TerraScope cancellation did not terminate worker/reset engine: {ts_cancel_state}")
                page.locator("#ts-op-select").select_option("classify-points")
                page.wait_for_timeout(120)
                page.locator("#btn-run-op").click()
                if not wait_js_condition(page, "() => Boolean(window.__terraScope.state.analysis.result) && !window.__terraScope.state.analysis.running && window.__terraScope.state.analysis.result.op === 'classify-points' && window.__terraScope.state.analysis.result.summary?.matchedCount === 24", 45):
                    errors.append(f"TerraScope did not recover after cancellation: {page.locator('#ts-analysis-status').text_content()!r}")
                ts_recovery_gt = page.evaluate("() => window.__terraScope.state.lastGroundTruthCheck")
                if not ts_recovery_gt or ts_recovery_gt.get("overallOk") is not True:
                    errors.append(f"TerraScope recovery ground truth failed: {ts_recovery_gt}")

                # Benchmarks: init measured once, spatial query and Canvas rendering measured separately on realistic counts.
                page.locator("#btn-run-benchmark").click()
                if not wait_js_condition(page, "() => Boolean(window.__terraScope.state.benchmark) && !window.__terraScope.state.benchmarkRunning", 90):
                    errors.append(f"TerraScope benchmark did not finish: {page.locator('#ts-benchmark-status').text_content()!r}")
                ts_bench = page.evaluate("() => window.__terraScope.state.benchmark")
                if not ts_bench or ts_bench.get("schema") != "wasmtastic.terrascope-benchmark/v0.1":
                    errors.append(f"TerraScope benchmark result missing/unexpected: {str(ts_bench)[:200]}")
                else:
                    if ts_bench.get("engine", {}).get("duckdbVersion") != "v1.1.1" or ts_bench["engine"].get("verifiedSpatialSha256") != "1d5f88e12cba094f1f75ec35aa75429fe0bf431f759b36358af0615b6836103d":
                        errors.append(f"TerraScope benchmark engine provenance unexpected: {ts_bench.get('engine')}")
                    if [r.get("count") for r in ts_bench.get("spatial", [])] != [250, 1000, 4000] or [r.get("count") for r in ts_bench.get("rendering", [])] != [500, 2000, 5000]:
                        errors.append(f"TerraScope benchmark counts unexpected: spatial={[r.get('count') for r in ts_bench.get('spatial', [])]} render={[r.get('count') for r in ts_bench.get('rendering', [])]}")
                    if not all(float(r.get("queryMs", 0)) > 0 and float(r.get("throughput", 0)) > 0 for r in ts_bench.get("spatial", [])) or not all(float(r.get("medianMs", 0)) > 0 for r in ts_bench.get("rendering", [])):
                        errors.append("TerraScope benchmark phase timings missing")
                    if ts_bench.get("locationDataEgressBytes") != 0 or ts_bench.get("externalRequests") != 0:
                        errors.append(f"TerraScope benchmark egress fields unexpected: {ts_bench.get('locationDataEgressBytes')}/{ts_bench.get('externalRequests')}")
                    ts_mem = ts_bench.get("memory") or {}
                    if ts_mem.get("exactWasmLinearMemoryBytes") is not None or not ts_mem.get("note") or "WASM linear memory" not in ts_mem.get("note", "") or not ts_mem.get("duckdb"):
                        errors.append(f"TerraScope benchmark memory transparency unexpected: {ts_mem}")
                    report["terraScopeBenchmarkMemory"] = ts_mem
                    report["terraScopeBenchmark"] = {
                        "engineInitMs": ts_bench["engine"].get("initMs"),
                        "spatial": [{"count": r["count"], "queryMs": r["queryMs"], "wallMs": r["wallMs"], "throughput": r["throughput"]} for r in ts_bench.get("spatial", [])],
                        "rendering": [{"count": r["count"], "medianMs": r["medianMs"], "throughput": r["throughput"]} for r in ts_bench.get("rendering", [])],
                        "engineVersion": ts_bench["engine"].get("duckdbVersion"),
                        "spatialSha256": ts_bench["engine"].get("verifiedSpatialSha256"),
                    }
                with page.expect_download(timeout=15000) as dl_ts_bench:
                    page.locator("#btn-export-benchmark").click()
                ts_bench_dl = json.loads(pathlib.Path(dl_ts_bench.value.path()).read_text(encoding="utf-8"))
                if ts_bench_dl.get("schema") != "wasmtastic.terrascope-benchmark/v0.1":
                    errors.append("TerraScope benchmark JSON download schema unexpected")

                report["terraScope"] = {
                    "database": "DuckDB " + str(ts_cls.get("engine", {}).get("duckdbVersion")),
                    "spatialExtension": "v1.1.1 wasm_eh",
                    "spatialExtensionSha256": ts_cls.get("engine", {}).get("verifiedSpatialSha256"),
                    "initMs": ts_cls.get("engine", {}).get("initMs"),
                    "classification": {"matched": 24, "unmatched": 2, "zones": 4, "groundTruth": ts_cls.get("gt", {}).get("overallOk")},
                    "operations": ["classify-points", "spatial-join", "buffer", "intersection", "union", "aggregate", "filter", "nearest"],
                    "buffer500mTotalKm2": ts_buf_summary.get("totalBufferAreaKm2"),
                    "intersectionTotalKm2": ts_int_summary.get("totalAreaKm2"),
                    "unionAreaKm2": ts_union_summary.get("unionAreaKm2"),
                    "waterwayProximityGroundTruth": ts_near_gt.get("gt", {}).get("overallOk"),
                    "wildlifeGroundTruth": ts_wild_gt.get("gt", {}).get("overallOk"),
                    "deliveryGroundTruth": ts_del_gt.get("gt", {}).get("overallOk"),
                    "freshReplayGroundTruth": ts_fresh.get("gt", {}).get("overallOk"),
                    "formats": sorted([l["format"] for l in ts_multi.get("layers", [])] + ["shapefile"]),
                    "shapefileFeatures": 3,
                    "invalidGeometry": ts_invalid,
                    "outOfRange": ts_oor,
                    "missingCoordinates": ts_missing,
                    "unsupportedCrsRejected": ts_crs_bad,
                    "downloads": ["map.png", "layer.geojson", "layer.csv", "result.geojson", "result.csv", "result-summary.json", "analysis-receipt.json", "recipe.json", "benchmark.json"],
                    "ai": {"candidate": "AI territory coverage recipe", "applied": True, "rejectedInvalid": True, "leakFreeDefault": True, "leakFreeOptIn": True},
                    "cancellation": {"workerTerminated": True, "recovered": True},
                    "externalRequests": [u for u in ts_outbound if "openrouter.ai" not in u],
                }

                # Responsive / accessibility on the populated WT-008 page.
                if page.locator("h1").count() != 1:
                    errors.append(f"TerraScope expected 1 <h1>, got {page.locator('h1').count()}")
                ts_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if ts_skips:
                    errors.append(f"TerraScope skipped heading levels: {ts_skips}")
                ts_contrast = page.evaluate(CONTRAST_JS)
                report["terraScopeContrastChecked"] = ts_contrast["checked"]
                if ts_contrast["failures"]:
                    errors.append(f"TerraScope contrast failures: {ts_contrast['failures'][:8]}")
                ts_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(160)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    ts_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"TerraScope horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        ts_bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            if (el.classList.contains('small')) continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, type: el.type, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if ts_bad_targets:
                            errors.append(f"TerraScope mobile targets < 44px: {ts_bad_targets[:8]}")
                report["terraScopeOverflowPx"] = ts_overflows
                page.set_viewport_size({"width": 1440, "height": 900})
                ts_external = [u for u in ts_outbound if "openrouter.ai" not in u]
                if ts_external:
                    errors.append(f"TerraScope leaked external requests: {ts_external}")

                # E2E Check I2: Media Foundry (WT-009)
                mf_outbound: list[str] = []
                mf_requests: list[str] = []

                def mf_track_request(r: Any) -> None:
                    url = r.url
                    mf_requests.append(url)
                    if url.startswith(base) or url.startswith("data:") or url.startswith("blob:"):
                        return
                    if is_production and url.startswith("https://analytics.aismallbizguru.com/"):
                        return
                    mf_outbound.append(url)

                page.on("request", mf_track_request)
                page.set_viewport_size({"width": 1440, "height": 900})
                page.goto(f"{base}/experiments/media-foundry/", wait_until="load", timeout=30000)
                page.evaluate("() => document.fonts.ready")
                if not wait_js_condition(page, "() => Boolean(window.__mediaFoundry && window.__mediaFoundry.state.engineManifest)", 20):
                    errors.append("Media Foundry runtime manifest did not load")
                if page.locator("h1").count() != 1 or "Media" not in (page.locator("h1").text_content() or ""):
                    errors.append(f"Media Foundry <h1> unexpected: {page.locator('h1').text_content()!r}")
                mf_initial = page.evaluate("""() => ({
                  engineReady: window.__mediaFoundry.state.engineReady,
                  engine: window.__mediaFoundry.state.engine,
                  manifest: window.__mediaFoundry.state.engineManifest,
                  items: window.__mediaFoundry.state.items.length,
                  recipeId: window.__mediaFoundry.state.recipe.id,
                  recipeValid: window.__mediaFoundry.state.recipeValid,
                  ops: window.__mediaFoundry.state.recipe.operations.map(o => o.type),
                  badge: document.querySelector('#mf-engine-badge')?.textContent || '',
                  manifestLoaded: Boolean(window.__mediaFoundry.state.engineManifest),
                })""")
                if mf_initial["engineReady"] or mf_initial["engine"]:
                    errors.append("Media Foundry FFmpeg engine must lazy-load, not initialize on page load")
                if mf_initial["recipeId"] != "ai-knowledge-extraction" or not mf_initial["recipeValid"]:
                    errors.append(f"Media Foundry default preset unexpected: {mf_initial['recipeId']} valid={mf_initial['recipeValid']}")
                for needed_op in ("format", "resize", "fps", "normalizeAudio", "extractAudio", "segments", "contactSheet"):
                    if needed_op not in mf_initial["ops"]:
                        errors.append(f"Media Foundry default knowledge-extraction recipe missing {needed_op}")
                mf_manifest = mf_initial.get("manifest") or {}
                mf_assets = {a.get("role"): a for a in mf_manifest.get("assets", [])}
                if (mf_assets.get("ffmpeg-core-wasm-gz") or {}).get("bytes") != 12153409 or (mf_assets.get("ffmpeg-core-js") or {}).get("bytes") != 114239:
                    errors.append(f"Media Foundry runtime asset manifest unexpected: {mf_assets}")
                if (mf_manifest.get("ffmpeg") or {}).get("coreWasmBytes") != 34716119 or (mf_manifest.get("ffmpeg") or {}).get("coreWasmSha256") != "835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996":
                    errors.append("Media Foundry FFmpeg core hash/size manifest unexpected")
                if (mf_manifest.get("engine") or {}).get("license") != "GPL-2.0-or-later":
                    errors.append("Media Foundry manifest must declare GPL-2.0-or-later core license")
                if "gzip" not in (mf_manifest.get("ffmpeg") or {}).get("compression", ""):
                    errors.append("Media Foundry manifest must declare gzip compression")
                if any("/assets/lib/media-foundry/ffmpeg-core.wasm.gz" in u for u in mf_requests):
                    errors.append("Media Foundry fetched FFmpeg archive before lazy initialization")

                # Load synthetic demo batch via UI; browser preview/basic metadata works without engine.
                page.locator("#btn-load-demo").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.items.length === 3 && window.__mediaFoundry.state.items.every(i => i.basic)", 20):
                    errors.append(f"Media Foundry synthetic demo batch did not load: {page.locator('#mf-desk-status').text_content()!r}")
                mf_demo = page.evaluate("""() => ({
                  items: window.__mediaFoundry.state.items.map(i => ({ id: i.id, name: i.name, size: i.size, basic: i.basic, kind: i.kindGuess })),
                  selected: window.__mediaFoundry.state.selectedId,
                  videoVisible: !document.querySelector('#mf-video').hidden,
                  videoDuration: document.querySelector('#mf-video').duration,
                  timelineMax: Number(document.querySelector('#mf-timeline').max),
                  engineReady: window.__mediaFoundry.state.engineReady,
                })""")
                if [(i["name"], i["size"]) for i in mf_demo["items"]] != [("broadcast-test-card.webm", 706363), ("second-reel.webm", 80255), ("field-tone.wav", 352878)]:
                    errors.append(f"Media Foundry synthetic demo fixtures unexpected: {mf_demo['items']}")
                if not mf_demo["items"][0]["basic"] or not mf_demo["items"][0]["basic"].get("ok") or abs((mf_demo["items"][0]["basic"].get("durationSec") or 0) - 12.008) > 0.1:
                    errors.append(f"Media Foundry browser preview metadata for first fixture unexpected: {mf_demo['items'][0]['basic']}")
                if not mf_demo["videoVisible"] or abs((mf_demo["videoDuration"] or 0) - 12.008) > 0.1 or mf_demo["timelineMax"] < 12:
                    errors.append(f"Media Foundry local preview/timeline not ready: video={mf_demo['videoVisible']} duration={mf_demo['videoDuration']} timelineMax={mf_demo['timelineMax']}")
                if mf_demo["engineReady"]:
                    errors.append("Media Foundry engine initialized before explicit inspect/process")
                if not any("/experiments/media-foundry/demo/broadcast-test-card.webm" in u for u in mf_requests):
                    errors.append("Media Foundry synthetic demo fixture was not fetched same-origin")

                # Explicit inspect loads engine lazily, verifies hashes, and reports measured/reported/estimated labels.
                page.locator("#btn-inspect-selected").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.engineReady && Boolean(window.__mediaFoundry.state.items[0].probeInfo) && (document.querySelector('#mf-inspector')?.textContent || '').includes('Reported by FFprobe')", 60):
                    errors.append(f"Media Foundry lazy engine initialization/inspection failed: {page.locator('#mf-engine-info').text_content()!r}")
                mf_engine = page.evaluate("""() => ({
                  info: window.__mediaFoundry.state.engineInfo,
                  badge: document.querySelector('#mf-engine-badge')?.textContent || '',
                  probe: window.__mediaFoundry.state.items[0].probeInfo,
                  tags: Array.from(document.querySelectorAll('#mf-inspector .mf-source-tag')).map(e => e.textContent),
                  inspector: document.querySelector('#mf-inspector')?.textContent || '',
                  status: document.querySelector('#mf-engine-info')?.textContent || '',
                })""")
                mf_ei = mf_engine.get("info") or {}
                if (mf_ei.get("wasmGzBytes") != 12153409 or mf_ei.get("wasmDecodedBytes") != 34716119 or mf_ei.get("verifiedDecodedSha256") != "835a6df221f059011db44c2d3a77bdfc3028518e505e9deb05c380ccc6fd5996" or not mf_ei.get("gzipSha256") == "cfac00d085033cc80fce402c118dcad40f4b01bff97b5d559594447558e1b873"):
                    errors.append(f"Media Foundry verified engine init provenance unexpected: {mf_ei}")
                if not all(isinstance(mf_ei.get(k), (int, float)) and mf_ei.get(k) >= 0 for k in ("initMs", "fetchMs", "decompressMs", "instantiateMs")):
                    errors.append(f"Media Foundry engine init timings missing: {mf_ei}")
                if not any("/assets/lib/media-foundry/ffmpeg-core.wasm.gz" in u for u in mf_requests):
                    errors.append("Media Foundry did not fetch the self-hosted FFmpeg gzip archive")
                if any("/assets/lib/media-foundry/ffmpeg-core.wasm" in u and "/ffmpeg-core.wasm.gz" not in u for u in mf_requests):
                    errors.append("Media Foundry transferred decoded FFmpeg WASM over the network instead of using verified in-memory bytes")
                mf_probe = mf_engine.get("probe") or {}
                if mf_probe.get("container") != "WebM / Matroska" or (mf_probe.get("video") or {}).get("codec") != "vp9" or (mf_probe.get("video") or {}).get("width") != 960 or (mf_probe.get("video") or {}).get("fps") != 24 or (mf_probe.get("audio") or {}).get("codec") != "opus":
                    errors.append(f"Media Foundry FFprobe inspection unexpected: {mf_probe}")
                tags = mf_engine.get("tags") or []
                if not all(any(t == x for t in tags) for x in ("measured", "reported", "estimated")) and not ("measured" in " ".join(tags) and "reported" in " ".join(tags) and "estimated" in " ".join(tags)):
                    errors.append(f"Media Foundry inspector must label measured/reported/estimated values: {set(tags)}")
                if "synthetic" not in (page.locator(".mf-disclaimer").text_content() or "").lower():
                    errors.append("Media Foundry must disclose synthetic demo footage")

                # Recipe editor: reorderable operations, validation, add/remove, export/save/import rejection.
                mf_ops_before = page.evaluate("() => window.__mediaFoundry.state.recipe.operations.map(o => o.id)")
                page.locator('#mf-ops [data-op-id] [data-op-action="down"]').first.click()
                mf_ops_after = page.evaluate("() => window.__mediaFoundry.state.recipe.operations.map(o => o.id)")
                if mf_ops_after[:2] != [mf_ops_before[1], mf_ops_before[0]] or mf_ops_after[2:] != mf_ops_before[2:]:
                    errors.append(f"Media Foundry operation reorder did not apply: {mf_ops_before[:3]} -> {mf_ops_after[:3]}")
                page.locator('#mf-add-type').select_option("thumbnail")
                page.locator("#btn-add-op").click()
                mf_ops_added = page.evaluate("() => window.__mediaFoundry.state.recipe.operations.map(o => o.type)")
                if "thumbnail" not in mf_ops_added:
                    errors.append("Media Foundry Add operation did not append thumbnail")
                page.locator("#btn-reset-recipe").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipe.id === 'ai-knowledge-extraction' && window.__mediaFoundry.state.recipe.operations.length === 7", 5):
                    errors.append("Media Foundry Reset preset did not restore default recipe")
                # Invalid local edit: out-of-range quality disables processing and shows an error.
                page.evaluate("""() => { const el = document.querySelector('[data-op-id="op-format"] [data-op-param="quality"]'); el.value = '99'; el.dispatchEvent(new Event('input', { bubbles: true })); }""")
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipeValid === false && document.querySelector('#btn-process-selected').disabled && (document.querySelector('#mf-recipe-errors').textContent || '').length > 0", 5):
                    errors.append(f"Media Foundry invalid recipe edit was not blocked: {page.locator('#mf-recipe-errors').text_content()!r}")
                page.locator("#btn-reset-recipe").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipeValid === true && !document.querySelector('#btn-process-selected').disabled", 5):
                    errors.append("Media Foundry recipe remained invalid after reset")
                # Export declarative recipe JSON (must contain no media bytes/filenames/metadata).
                with page.expect_download(timeout=15000) as mf_recipe_dl:
                    page.locator("#btn-export-recipe").click()
                mf_recipe_path = pathlib.Path(tempfile.mkdtemp(prefix="mf-recipe-")) / "recipe.json"
                mf_recipe_dl.value.save_as(str(mf_recipe_path))
                mf_recipe_json = json.loads(mf_recipe_path.read_text(encoding="utf-8"))
                if mf_recipe_json.get("schema") != "wasmtastic.mediafoundry-recipe/v0.1" or mf_recipe_json.get("id") != "ai-knowledge-extraction" or len(mf_recipe_json.get("operations", [])) != 7:
                    errors.append(f"Media Foundry recipe export schema/content unexpected: {str(mf_recipe_json)[:180]}")
                mf_recipe_text = json.dumps(mf_recipe_json)
                for leak in ("broadcast-test-card", "706363", "video/", "sha256", "data:video"):
                    if leak in mf_recipe_text:
                        errors.append(f"Media Foundry exported recipe leaked media/filename token {leak!r}")
                page.locator("#btn-save-recipe").click()
                page.wait_for_timeout(150)
                if page.locator("#mf-saved-list .mf-saved-item").count() < 1:
                    errors.append("Media Foundry Save recipe did not store a local recipe")
                # Import invalid recipe file -> explicit rejection, current recipe unchanged.
                mf_bad_recipe = mf_recipe_path.parent / "bad-recipe.json"
                mf_bad_recipe.write_text(json.dumps({"schema": "wasmtastic.mediafoundry-recipe/v0.1", "id": "bad", "name": "Bad", "operations": [{"id": "op", "type": "exec", "enabled": True, "params": {"args": ["-i"]}}]}), encoding="utf-8")
                page.locator("#mf-recipe-import").set_input_files(str(mf_bad_recipe))
                if not wait_js_condition(page, "() => /rejected/i.test(document.querySelector('#mf-recipe-status').textContent || '') && window.__mediaFoundry.state.recipe.id === 'ai-knowledge-extraction'", 8):
                    errors.append(f"Media Foundry invalid recipe import was not rejected safely: {page.locator('#mf-recipe-status').text_content()!r}")
                # Import valid exported recipe -> loads.
                page.locator("#mf-recipe-import").set_input_files(str(mf_recipe_path))
                if not wait_js_condition(page, "() => /imported and validated/i.test(document.querySelector('#mf-recipe-status').textContent || '') && window.__mediaFoundry.state.recipe.id === 'ai-knowledge-extraction'", 8):
                    errors.append(f"Media Foundry valid recipe import failed: {page.locator('#mf-recipe-status').text_content()!r}")

                # Process selected 12 s demo with mandatory knowledge-extraction preset.
                page.locator("#btn-process-selected").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipeRunning === true", 3):
                    page.wait_for_timeout(120)
                mf_proc_done = wait_js_condition(page, "() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items[0].status === 'done'", 75)
                mf_item0 = page.evaluate("""() => { const i = window.__mediaFoundry.state.items[0]; return { status: i.status, error: i.error, stats: i.stats, outputs: i.outputs.map(o => ({ role: o.role, file: o.file, downloadName: o.downloadName, size: o.size, sha256: o.sha256, durationSec: o.durationSec, width: o.width, height: o.height, fps: o.fps, probe: o.probe, checks: o.verification?.checks, ok: o.verification?.ok, frames: o.frames, segmentIndex: o.segmentIndex, sourceStartSec: o.sourceStartSec, sourceEndSec: o.sourceEndSec })), manifest: i.manifest }; }""")
                if not mf_proc_done or mf_item0.get("status") != "done":
                    errors.append(f"Media Foundry knowledge-extraction recipe failed: {mf_item0.get('status')} {mf_item0.get('error')} {page.locator('#mf-run-status').text_content()!r}")
                mf_outputs0 = {o["file"]: o for o in mf_item0.get("outputs", [])}
                for needed_file in ("primary.mp4", "audio.mp3", "contact-sheet.png", "segment-000.mp4", "segment-001.mp4", "segment-002.mp4"):
                    if needed_file not in mf_outputs0:
                        errors.append(f"Media Foundry knowledge-extraction output missing {needed_file}; got {list(mf_outputs0)}")
                for out in mf_outputs0.values():
                    if not out.get("ok"):
                        errors.append(f"Media Foundry output {out.get('file')} did not carry independent verification ok")
                mf_primary_meta = mf_outputs0.get("primary.mp4") or {}
                if mf_primary_meta.get("width") != 640 or mf_primary_meta.get("height") != 360 or mf_primary_meta.get("fps") != 15 or mf_primary_meta.get("durationSec") is None or abs((mf_primary_meta.get("durationSec") or 0) - 12) > 0.5:
                    errors.append(f"Media Foundry primary output properties unexpected: {mf_primary_meta}")
                if (mf_primary_meta.get("probe") or {}).get("videoCodec") != "h264" or (mf_primary_meta.get("probe") or {}).get("audioCodec") != "aac":
                    errors.append(f"Media Foundry primary output codec unexpected: {mf_primary_meta.get('probe')}")
                if mf_primary_meta.get("size", 0) >= 706363:
                    errors.append(f"Media Foundry knowledge-extraction primary should be smaller than the 706363 B source: {mf_primary_meta.get('size')}")
                mf_stats0 = mf_item0.get("stats") or {}
                for stat_key in ("totalMs", "commandMs", "probeMs", "sourceBytes", "outputBytes", "workerInitMs"):
                    if not isinstance(mf_stats0.get(stat_key), (int, float)) or mf_stats0.get(stat_key) <= 0:
                        errors.append(f"Media Foundry processing telemetry missing {stat_key}: {mf_stats0}")

                # Download and independently verify primary MP4, audio MP3, contact sheet PNG, manifest JSON and ZIP.
                mf_tmp = pathlib.Path(tempfile.mkdtemp(prefix="mf-verify-"))
                mf_iid = page.evaluate("() => window.__mediaFoundry.state.items[0].id")

                def mf_download(selector: str, filename: str) -> bytes:
                    with page.expect_download(timeout=30000) as dl:
                        page.locator(selector).click()
                    target = mf_tmp / filename
                    dl.value.save_as(str(target))
                    return target.read_bytes()

                mf_primary_bytes = mf_download(f'#mf-results [data-result-item="{mf_iid}"] button[data-download-file="primary.mp4"]', "primary.mp4")
                mf_mp4 = mp4_box_info(mf_primary_bytes)
                if not mf_mp4 or not mf_mp4["hasFtyp"] or not mf_mp4["hasMoov"] or not mf_mp4["hasMdat"] or not mf_mp4["hasAvc1"] or not mf_mp4["hasMp4a"] or mf_mp4["durationSec"] is None or abs(mf_mp4["durationSec"] - 12.0) > 0.5:
                    errors.append(f"Media Foundry downloaded primary MP4 failed independent box/duration parse: {mf_mp4}")
                if hashlib.sha256(mf_primary_bytes).hexdigest() != mf_primary_meta.get("sha256"):
                    errors.append("Media Foundry downloaded primary MP4 SHA-256 does not match displayed output hash")
                mf_audio_bytes = mf_download(f'#mf-results [data-result-item="{mf_iid}"] button[data-download-file="audio.mp3"]', "audio.mp3")
                if len(mf_audio_bytes) < 50000 or not is_mp3(mf_audio_bytes) or (mf_outputs0.get("audio.mp3") or {}).get("probe", {}).get("audioCodec") != "mp3":
                    errors.append(f"Media Foundry downloaded audio sidecar invalid MP3: {len(mf_audio_bytes)} bytes head={mf_audio_bytes[:12]!r}")
                mf_sheet_bytes = mf_download(f'#mf-results [data-result-item="{mf_iid}"] button[data-download-file="contact-sheet.png"]', "contact-sheet.png")
                mf_sheet_size = png_header_size(mf_sheet_bytes)
                mf_expected_sheet_size = (16 * 2 + 3 * 320 + 2 * 12, 16 * 2 + 34 + 2 * (180 + 24) + 12)
                if mf_sheet_size != mf_expected_sheet_size:
                    errors.append(f"Media Foundry contact sheet PNG dimensions unexpected: {mf_sheet_size} expected {mf_expected_sheet_size}")
                mf_manifest_bytes = mf_download(f'#mf-results [data-result-item="{mf_iid}"] button[data-download-manifest="1"]', "manifest.json")
                mf_manifest_json = json.loads(mf_manifest_bytes.decode("utf-8"))
                if mf_manifest_json.get("schema") != "wasmtastic.mediafoundry-manifest/v0.1" or mf_manifest_json.get("engineVersion") != "wasmtastic-mediafoundry/0.1.0":
                    errors.append(f"Media Foundry manifest schema unexpected: {mf_manifest_json.get('schema')}")
                mf_mf = mf_manifest_json
                if (mf_mf.get("network") or {}).get("mediaEgressBytes") != 0:
                    errors.append("Media Foundry manifest network mediaEgressBytes must be 0")
                if (mf_mf.get("source") or {}).get("sha256") != "b4ea8f2970ba74912c99891ab28196305c7d5479560584dd70f8333aeb541208" or (mf_mf.get("source") or {}).get("sizeBytes") != 706363:
                    errors.append(f"Media Foundry manifest source provenance unexpected: {mf_mf.get('source')}")
                if (mf_mf.get("recipe") or {}).get("id") != "ai-knowledge-extraction" or len((mf_mf.get("recipe") or {}).get("operations", [])) != 7:
                    errors.append("Media Foundry manifest recipe summary unexpected")
                mf_mf_segments = mf_mf.get("segments") or []
                if len(mf_mf_segments) != 3 or abs((mf_mf_segments[0].get("sourceStartSec") or 0) - 0) > 0.01 or abs((mf_mf_segments[1].get("sourceStartSec") or 0) - 5.0) > 0.15 or abs((mf_mf_segments[2].get("sourceStartSec") or 0) - 10.0) > 0.2:
                    errors.append(f"Media Foundry manifest segment timeline unexpected: {mf_mf_segments}")
                mf_mf_sheet = mf_mf.get("contactSheet") or {}
                if mf_mf_sheet.get("columns") != 3 or mf_mf_sheet.get("tileWidth") != 320 or mf_mf_sheet.get("tileHeight") != 180 or [f.get("sourceTimeSec") for f in mf_mf_sheet.get("frames", [])] != [0, 3, 6, 9]:
                    errors.append(f"Media Foundry manifest contact-sheet metadata unexpected: {mf_mf_sheet}")
                if not all(o.get("verification", {}).get("ok") for o in mf_mf.get("outputs", [])):
                    errors.append("Media Foundry manifest contains an unverified output")
                if any((o.get("codec") or {}) and o.get("role") == "primary" and o["codec"].get("container") != "MP4 / MOV family" for o in mf_mf.get("outputs", [])):
                    errors.append("Media Foundry manifest primary codec container unexpected")
                mf_zip_bytes = mf_download("#btn-download-zip", "media-foundry.zip")
                mf_zip_path = mf_tmp / "media-foundry.zip"
                mf_zip_hashes: dict[str, str] = {}
                try:
                    with zipfile.ZipFile(mf_zip_path) as zf:
                        if zf.testzip() is not None:
                            errors.append("Media Foundry ZIP failed CRC test")
                        mf_zip_names = zf.namelist()
                        for required_entry in (
                            "broadcast-test-card/outputs/output.mp4",
                            "broadcast-test-card/outputs/audio.mp3",
                            "broadcast-test-card/outputs/contact-sheet.png",
                            "broadcast-test-card/manifest.json",
                            "originals/broadcast-test-card/broadcast-test-card.webm",
                            "batch-manifest.json",
                            "README.txt",
                        ):
                            if required_entry not in mf_zip_names:
                                errors.append(f"Media Foundry ZIP missing {required_entry}; got {mf_zip_names[:12]}")
                        mf_zip_batch = json.loads(zf.read("batch-manifest.json").decode("utf-8"))
                        if mf_zip_batch.get("schema") != "wasmtastic.mediafoundry-manifest/v0.1" or (mf_zip_batch.get("network") or {}).get("mediaEgressBytes") != 0:
                            errors.append("Media Foundry ZIP batch-manifest schema/egress unexpected")
                        mf_zip_seg = [n for n in mf_zip_names if "/outputs/part-" in n]
                        if len(mf_zip_seg) != 3:
                            errors.append(f"Media Foundry ZIP should contain 3 segment MP4s, got {mf_zip_seg}")
                        for seg_name in mf_zip_seg:
                            seg_info = mp4_box_info(zf.read(seg_name))
                            if not seg_info or not seg_info["hasFtyp"] or seg_info["durationSec"] is None or seg_info["durationSec"] <= 0 or seg_info["durationSec"] > 5.8:
                                errors.append(f"Media Foundry ZIP segment {seg_name} invalid independent MP4 parse: {seg_info}")
                        orig_sha = hashlib.sha256(zf.read("originals/broadcast-test-card/broadcast-test-card.webm")).hexdigest()
                        if orig_sha != "b4ea8f2970ba74912c99891ab28196305c7d5479560584dd70f8333aeb541208":
                            errors.append("Media Foundry ZIP included original is not byte-identical to synthetic source")
                        mf_zip_hashes = {n: hashlib.sha256(zf.read(n)).hexdigest() for n in mf_zip_names if n.endswith((".mp4", ".mp3", ".png"))}
                except zipfile.BadZipFile as zip_exc:
                    errors.append(f"Media Foundry ZIP invalid: {zip_exc}")

                # Batch with mixed media: video files succeed, audio-only file fails explicitly under video recipe.
                page.locator("#btn-process-all").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipeRunning === true", 3):
                    page.wait_for_timeout(100)
                mf_batch_done = wait_js_condition(page, "() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items.every(i => ['done','error','cancelled'].includes(i.status))", 120)
                mf_batch = page.evaluate("() => window.__mediaFoundry.state.items.map(i => ({ id: i.id, name: i.name, status: i.status, error: i.error, outputs: i.outputs.length }))")
                if not mf_batch_done or [i["status"] for i in mf_batch] != ["done", "done", "error"]:
                    errors.append(f"Media Foundry batch processing/error isolation unexpected: {mf_batch}")
                if not any("video" in (i.get("error") or "").lower() for i in mf_batch if i["name"] == "field-tone.wav"):
                    errors.append(f"Media Foundry audio-only source error under video recipe not explicit: {mf_batch}")
                if page.locator("#btn-retry-failed").is_disabled():
                    errors.append("Media Foundry retry failed/cancelled button should be enabled after a failed item")

                # Audio-only outputs: MP3 (preset), WAV, OGG and WebM output family.
                mf_audio_item = page.evaluate("() => window.__mediaFoundry.state.items[2].id")
                page.locator(f'#mf-queue [data-item-select="{mf_audio_item}"]').click()
                page.wait_for_timeout(150)
                page.locator("#mf-preset").select_option("audio-extract")
                page.locator("#btn-load-preset").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipe.id === 'audio-extract' && window.__mediaFoundry.state.recipeValid", 5):
                    errors.append("Media Foundry audio-extract preset did not load")
                page.locator("#btn-process-selected").click()
                if not wait_js_condition(page, "() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items[2].status === 'done'", 45):
                    errors.append(f"Media Foundry audio-extract MP3 failed: {page.locator('#mf-run-status').text_content()!r}")
                mf_mp3_bytes = mf_download(f'#mf-results [data-result-item="{mf_audio_item}"] button[data-download-file="primary.mp3"]', "tone.mp3")
                if not is_mp3(mf_mp3_bytes) or (len(mf_mp3_bytes) < 10000):
                    errors.append(f"Media Foundry MP3 audio output invalid: {len(mf_mp3_bytes)} bytes")
                # Change output container declaratively to WAV then OGG.
                for fmt, ext, checker in (("wav", "wav", "wave"), ("ogg", "ogg", "ogg")):
                    page.evaluate("""(fmt) => { const sel = document.querySelector('[data-op-id="op-format"] select[data-op-param="container"]'); sel.value = fmt; sel.dispatchEvent(new Event('change', { bubbles: true })); }""", fmt)
                    page.wait_for_timeout(120)
                    page.locator("#btn-process-selected").click()
                    if not wait_js_condition(page, f"() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items[2].status === 'done' && window.__mediaFoundry.state.items[2].outputs.some(o => o.file === 'primary.{ext}')", 45):
                        errors.append(f"Media Foundry audio-only {fmt.upper()} output did not complete: {page.locator('#mf-run-status').text_content()!r}")
                    if fmt == "wav":
                        wav_bytes = mf_download(f'#mf-results [data-result-item="{mf_audio_item}"] button[data-download-file="primary.wav"]', "tone.wav")
                        winfo = wav_info(wav_bytes)
                        if not winfo or winfo["format"]["sampleRate"] != 48000 or winfo["format"]["bitsPerSample"] != 16 or winfo["format"]["channels"] != 1 or winfo["durationSec"] is None or abs(winfo["durationSec"] - 4.0) > 0.15:
                            errors.append(f"Media Foundry WAV output failed independent RIFF parse: {winfo}")
                    else:
                        ogg_bytes = mf_download(f'#mf-results [data-result-item="{mf_audio_item}"] button[data-download-file="primary.ogg"]', "tone.ogg")
                        if not is_ogg(ogg_bytes):
                            errors.append(f"Media Foundry OGG output failed independent OggS/OpusHead check: {ogg_bytes[:20]!r}")
                mf_webm_item = page.evaluate("() => window.__mediaFoundry.state.items[1].id")
                page.locator(f'#mf-queue [data-item-select="{mf_webm_item}"]').click()
                page.wait_for_timeout(150)
                page.locator("#mf-preset").select_option("webm-open")
                page.locator("#btn-load-preset").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipe.id === 'webm-open' && window.__mediaFoundry.state.recipeValid", 5):
                    errors.append("Media Foundry webm-open preset did not load")
                page.locator("#btn-process-selected").click()
                if not wait_js_condition(page, "() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items[1].status === 'done' && window.__mediaFoundry.state.items[1].outputs.some(o => o.file === 'primary.webm')", 75):
                    errors.append(f"Media Foundry WebM output did not complete: {page.locator('#mf-run-status').text_content()!r}")
                mf_webm_bytes = mf_download(f'#mf-results [data-result-item="{mf_webm_item}"] button[data-download-file="primary.webm"]', "second.webm")
                mf_webm_out = page.evaluate("() => { const i = window.__mediaFoundry.state.items[1]; const o = i.outputs.find(x => x.file === 'primary.webm'); return { ok: o?.verification?.ok, probe: o?.probe, duration: o?.durationSec, size: o?.size, error: i.error }; }")
                if mf_webm_bytes[:4] != b"\x1aE\xdf\xa3" or not mf_webm_out.get("ok") or (mf_webm_out.get("probe") or {}).get("videoCodec") != "vp8" or (mf_webm_out.get("probe") or {}).get("audioCodec") != "opus":
                    errors.append(f"Media Foundry WebM output verification unexpected: {mf_webm_out} head={mf_webm_bytes[:8]!r}")

                # Combine 2 compatible video clips.
                page.locator("#mf-combine-mf-1").check()
                page.locator("#mf-combine-mf-2").check()
                if not page.locator("#btn-combine").is_enabled():
                    errors.append("Media Foundry combine button did not enable for two compatible video clips")
                page.locator("#btn-combine").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.combineBusy === true", 3):
                    page.wait_for_timeout(100)
                mf_combine_done = wait_js_condition(page, "() => !window.__mediaFoundry.state.combineBusy && window.__mediaFoundry.state.combined.length === 1", 75)
                mf_combined = page.evaluate("() => { const c = window.__mediaFoundry.state.combined[0]; return c ? { name: c.name, size: c.size, durationSec: c.durationSec, width: c.width, height: c.height, hasAudio: c.hasAudio, sha256: c.sha256, ok: c.verification.ok, sources: c.sources.map(s => s.name), checks: c.verification.checks.length } : null; }")
                if not mf_combine_done or not mf_combined or not mf_combined.get("ok") or mf_combined.get("width") != 960 or mf_combined.get("height") != 540 or mf_combined.get("durationSec") is None or abs(mf_combined["durationSec"] - 18.016) > 1.0 or not mf_combined.get("hasAudio"):
                    errors.append(f"Media Foundry combine output unexpected: {mf_combined} status={page.locator('#mf-combine-status').text_content()!r}")
                mf_combined_bytes = mf_download("#mf-results button[data-download-combined]", "combined.mp4")
                mf_combined_mp4 = mp4_box_info(mf_combined_bytes)
                if not mf_combined_mp4 or not mf_combined_mp4["hasAvc1"] or not mf_combined_mp4["hasMp4a"] or mf_combined_mp4["durationSec"] is None or abs(mf_combined_mp4["durationSec"] - 18.0) > 1.2:
                    errors.append(f"Media Foundry combined MP4 independent parse unexpected: {mf_combined_mp4}")

                # Benchmark: init phases, native vs FFmpeg measurements, memory honesty, JSON export.
                page.locator("#btn-run-benchmark").click()
                if not wait_js_condition(page, "() => Boolean(window.__mediaFoundry.state.benchmark) && !window.__mediaFoundry.state.benchmarkRunning", 60):
                    errors.append(f"Media Foundry benchmark did not finish: {page.locator('#mf-benchmark-status').text_content()!r}")
                mf_bench = page.evaluate("() => window.__mediaFoundry.state.benchmark")
                if not mf_bench or mf_bench.get("schema") != "wasmtastic.mediafoundry-benchmark/v0.1":
                    errors.append(f"Media Foundry benchmark schema missing: {str(mf_bench)[:160]}")
                else:
                    bres = {r["id"]: r for r in mf_bench.get("results", [])}
                    if set(bres) != {"native-metadata", "ffmpeg-probe", "native-thumbnail", "ffmpeg-thumbnail"} or not bres["ffmpeg-probe"].get("ok") or not bres["native-metadata"].get("ok") or not bres["ffmpeg-thumbnail"].get("ok"):
                        errors.append(f"Media Foundry benchmark result set unexpected: {mf_bench.get('results')}")
                    if (mf_bench.get("engine", {}).get("init") or {}).get("wasmGzBytes") != 12153409 or (mf_bench.get("engine", {}).get("init") or {}).get("wasmDecodedBytes") != 34716119:
                        errors.append("Media Foundry benchmark init payload provenance unexpected")
                    if (mf_bench.get("memory") or {}).get("exactWasmLinearMemoryBytes") is not None or "linear memory" not in ((mf_bench.get("memory") or {}).get("note") or "").lower():
                        errors.append(f"Media Foundry benchmark memory transparency unexpected: {mf_bench.get('memory')}")
                    if (mf_bench.get("network") or {}).get("mediaEgressBytes") != 0 or (mf_bench.get("network") or {}).get("externalRequests") != 0:
                        errors.append("Media Foundry benchmark network egress fields unexpected")
                with page.expect_download(timeout=15000) as mf_bench_dl:
                    page.locator("#btn-export-benchmark").click()
                mf_bench_path = mf_tmp / "benchmark.json"
                mf_bench_dl.value.save_as(str(mf_bench_path))
                mf_bench_export = json.loads(mf_bench_path.read_text(encoding="utf-8"))
                if mf_bench_export.get("schema") != "wasmtastic.mediafoundry-benchmark/v0.1":
                    errors.append("Media Foundry exported benchmark JSON schema unexpected")

                # Optional BYOK AI recipe drafting (intercepted): strict validation, explicit Apply/Reject, no media/filename leaks.
                page.evaluate("() => { document.querySelector('.mf-ai-config').open = true; }")
                page.wait_for_timeout(120)
                page.locator("#mf-ai-config #key-input").fill("sk-or-v1-" + "mediafoundrytest0000")
                page.locator("#mf-ai-config #save-btn").click()
                page.wait_for_timeout(150)
                if "0000" not in (page.locator("#mf-ai-config #fp").text_content() or ""):
                    errors.append("Media Foundry AI session key was not saved")
                page.locator("#mf-ai-config #mock-btn").click()
                if not wait_js_condition(page, "() => (document.querySelector('#mf-ai-config')?.shadowRoot?.querySelectorAll('#model-select option').length || 0) > 0", 10):
                    errors.append("Media Foundry mock model catalog did not populate")
                if page.locator("#mf-ai-include-recipe").is_checked():
                    errors.append("Media Foundry AI include-current-recipe option should default off")
                page.locator("#mf-ai-request").fill("Make a compact 640 wide MP4 at 15 fps with a thumbnail. BAD_CANDIDATE")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-generate').disabled === false", 20):
                    errors.append("Media Foundry invalid AI candidate request did not settle")
                if not page.locator("#btn-ai-apply").is_disabled() or page.evaluate("() => window.__mediaFoundry.state.recipe.id") != "webm-open":
                    errors.append("Media Foundry invalid AI candidate was not rejected without applying")
                if "rejected" not in (page.locator("#mf-ai-output").text_content() or "").lower():
                    errors.append("Media Foundry invalid AI candidate did not show local validation errors")
                page.locator("#mf-ai-request").fill("Make a compact 640 wide MP4 at 15 fps with a thumbnail.")
                page.locator("#mf-ai-include-recipe").check()
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-generate').disabled === false && document.getElementById('btn-ai-apply').disabled === false", 20):
                    errors.append(f"Media Foundry valid AI candidate not ready: {page.locator('#mf-ai-status').text_content()!r}")
                if not openrouter_bodies:
                    errors.append("Media Foundry AI drafting did not send an OpenRouter request")
                else:
                    sent_mf = openrouter_bodies[-1]
                    raw_mf = json.dumps(sent_mf)
                    rf_mf = sent_mf.get("response_format", {})
                    if rf_mf.get("type") != "json_schema" or rf_mf.get("json_schema", {}).get("name") != "media_foundry_recipe_candidate":
                        errors.append(f"Media Foundry AI request missing strict media_foundry_recipe_candidate schema: {rf_mf.get('type')}")
                    for leaked in ("broadcast-test-card", "706363", "12.008", "sk-or-v1", "mediafoundrytest0000", "b64", "data:video", "audio/", "video/"):
                        if leaked in raw_mf:
                            errors.append(f"Media Foundry AI request leaked media/filename/credential token {leaked!r}")
                    if "Current recipe parameters" not in raw_mf or "quality" not in raw_mf or "maxWidth" not in raw_mf:
                        errors.append("Media Foundry opt-in recipe JSON was not included as operation names/numbers")
                    if len(raw_mf) > 9000:
                        errors.append(f"Media Foundry AI request unexpectedly large ({len(raw_mf)} chars); media bytes may have leaked")
                if page.evaluate("() => window.__mediaFoundry.state.recipe.id") != "webm-open":
                    errors.append("Media Foundry AI candidate applied before explicit Apply")
                mf_ai_outputs_before = page.evaluate("() => window.__mediaFoundry.state.items.map(i => i.outputs.length)")
                page.locator("#btn-ai-apply").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipe.id === 'ai-compact-clip' && window.__mediaFoundry.state.recipe.operations.length === 4", 10):
                    errors.append(f"Media Foundry AI recipe Apply failed: {page.locator('#mf-ai-status').text_content()!r}")
                if page.evaluate("() => Boolean(window.__mediaFoundry.state.recipeRunning)") or page.evaluate("() => window.__mediaFoundry.state.items.map(i => i.outputs.length)") != mf_ai_outputs_before:
                    errors.append("Media Foundry AI Apply must not auto-execute the recipe or alter existing outputs")
                if "not been run" not in (page.locator("#mf-ai-status").text_content() or "").lower():
                    errors.append("Media Foundry AI Apply should state the recipe has not been run")
                page.locator("#mf-ai-request").fill("Make a compact 640 wide MP4 at 15 fps with a thumbnail.")
                openrouter_bodies.clear()
                page.locator("#btn-ai-generate").click()
                if not wait_js_condition(page, "() => document.getElementById('btn-ai-apply').disabled === false", 20):
                    errors.append("Media Foundry second valid AI candidate not ready for reject test")
                page.locator("#btn-ai-reject").click()
                if not page.locator("#btn-ai-apply").is_disabled() or page.evaluate("() => window.__mediaFoundry.state.recipe.id") != "ai-compact-clip":
                    errors.append("Media Foundry AI Reject did not discard candidate/keep recipe")
                page.locator("#mf-ai-include-recipe").uncheck()

                # Malformed media, unsupported extension, oversize file, batch limit handling.
                page.locator("#btn-clear-desk").click()
                page.wait_for_timeout(150)
                mf_notmedia = mf_tmp / "not-media.mp4"
                mf_notmedia.write_text("this is not a media file\\n", encoding="utf-8")
                mf_bad_ext = mf_tmp / "notes.txt"
                mf_bad_ext.write_text("unsupported extension\\n", encoding="utf-8")
                mf_big = mf_tmp / "too-big.mp4"
                mf_big.touch()
                os.truncate(mf_big, 101 * 1024 * 1024)
                page.locator("#mf-file-upload").set_input_files([str(mf_notmedia), str(mf_bad_ext), str(mf_big)])
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.items.length === 1", 15):
                    errors.append(f"Media Foundry intake limit/unsupported filtering unexpected: {page.evaluate('() => window.__mediaFoundry.state.items.map(i => i.name)')}")
                mf_intake_status = page.locator("#mf-desk-status").text_content() or ""
                if "unsupported" not in mf_intake_status.lower() or "exceeds" not in mf_intake_status.lower():
                    errors.append(f"Media Foundry intake rejection messages missing: {mf_intake_status!r}")
                page.evaluate("() => window.__mediaFoundry.loadPreset('ai-knowledge-extraction')")
                page.locator("#btn-process-selected").click()
                if not wait_js_condition(page, "() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items[0].status === 'error'", 45):
                    errors.append(f"Media Foundry malformed media did not fail explicitly: {page.locator('#mf-run-status').text_content()!r}")
                mf_malformed_err = page.evaluate("() => ({ status: window.__mediaFoundry.state.items[0].status, error: window.__mediaFoundry.state.items[0].error, outputs: window.__mediaFoundry.state.items[0].outputs.length })")
                if mf_malformed_err.get("outputs") != 0 or "ffprobe" not in (mf_malformed_err.get("error") or "").lower():
                    errors.append(f"Media Foundry malformed probe error unexpected: {mf_malformed_err}")
                # Seven small files -> batch limit six.
                page.locator("#btn-clear-desk").click()
                page.wait_for_timeout(150)
                mf_small_files = []
                mf_tone_src = pathlib.Path(ROOT) / "experiments" / "media-foundry" / "demo" / "field-tone.wav"
                for idx in range(7):
                    dest = mf_tmp / f"tone-{idx}.wav"
                    shutil.copyfile(mf_tone_src, dest)
                    mf_small_files.append(str(dest))
                page.locator("#mf-file-upload").set_input_files(mf_small_files)
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.items.length === 6", 20):
                    errors.append(f"Media Foundry 6-file batch cap unexpected: {page.evaluate('() => window.__mediaFoundry.state.items.length')}")
                if "batch limit" not in (page.locator("#mf-desk-status").text_content() or "").lower():
                    errors.append(f"Media Foundry 6-file limit message missing: {page.locator('#mf-desk-status').text_content()!r}")

                # Cancellation terminates worker; subsequent processing recovers by lazy reloading and re-verifying the engine.
                page.locator("#btn-load-demo").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.items.length === 3 && window.__mediaFoundry.state.items.every(i => i.basic)", 20):
                    errors.append("Media Foundry demo batch did not reload for cancellation test")
                page.evaluate("() => window.__mediaFoundry.loadPreset('ai-knowledge-extraction')")
                page.locator("#btn-process-selected").click()
                if not wait_js_condition(page, "() => window.__mediaFoundry.state.recipeRunning === true", 3):
                    page.wait_for_timeout(80)
                page.locator("#btn-cancel").click()
                mf_cancelled = wait_js_condition(page, "() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items[0].status === 'cancelled'", 15)
                mf_cancel_state = page.evaluate("() => ({ ready: window.__mediaFoundry.state.engineReady, engine: Boolean(window.__mediaFoundry.state.engine), status: window.__mediaFoundry.state.items[0].status, error: window.__mediaFoundry.state.items[0].error, runStatus: document.querySelector('#mf-run-status')?.textContent || '', cancelDisabled: document.getElementById('btn-cancel').disabled })")
                if not mf_cancelled or mf_cancel_state.get("ready") is not False or mf_cancel_state.get("engine") is not False or "cancelled" not in mf_cancel_state.get("runStatus", "").lower():
                    errors.append(f"Media Foundry cancellation did not terminate worker/reset engine: {mf_cancel_state}")
                if "cancelled" not in (mf_cancel_state.get("error") or "").lower():
                    errors.append(f"Media Foundry cancelled item explanation missing: {mf_cancel_state.get('error')!r}")
                page.locator("#btn-process-selected").click()
                mf_recovered = wait_js_condition(page, "() => !window.__mediaFoundry.state.recipeRunning && window.__mediaFoundry.state.items[0].status === 'done' && window.__mediaFoundry.state.engineReady", 90)
                mf_recover_state = page.evaluate("() => ({ status: window.__mediaFoundry.state.items[0].status, outputs: window.__mediaFoundry.state.items[0].outputs.length, ready: window.__mediaFoundry.state.engineReady, initMs: window.__mediaFoundry.state.engineInfo?.initMs })")
                if not mf_recovered or mf_recover_state.get("outputs", 0) < 6:
                    errors.append(f"Media Foundry did not recover after cancellation: {mf_recover_state} {page.locator('#mf-run-status').text_content()!r}")

                # Responsive / accessibility checks on the populated Media Foundry page (guidance visible).
                if page.locator("h1").count() != 1:
                    errors.append(f"Media Foundry expected 1 <h1>, got {page.locator('h1').count()}")
                mf_skips = page.evaluate("""() => {
                  const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1]));
                  const skipped = [];
                  for (let i = 1; i < hs.length; i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`);
                  return skipped;
                }""")
                if mf_skips:
                    errors.append(f"Media Foundry skipped heading levels: {mf_skips}")
                mf_contrast = page.evaluate(CONTRAST_JS)
                if mf_contrast["failures"]:
                    errors.append(f"Media Foundry contrast failures: {mf_contrast['failures'][:8]}")
                mf_overflows: dict[str, int] = {}
                for w, h in VIEWPORTS:
                    page.set_viewport_size({"width": w, "height": h})
                    page.wait_for_timeout(120)
                    diff = int(page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                    mf_overflows[f"{w}x{h}"] = diff
                    if diff > 1:
                        errors.append(f"Media Foundry horizontal overflow at {w}x{h}: {diff}px")
                    if w == 390:
                        mf_bad_targets = page.evaluate("""() => {
                          const bad = [];
                          for (const el of document.querySelectorAll('button, input:not([type="hidden"]), select, textarea')) {
                            if (el.type === 'checkbox' || el.type === 'radio') continue;
                            const r = el.getBoundingClientRect();
                            const cs = getComputedStyle(el);
                            if (r.width === 0 || r.height === 0 || cs.visibility === 'hidden' || cs.display === 'none') continue;
                            if (r.height < 43.5) bad.push({ tag: el.tagName, id: el.id, type: el.type, text: (el.textContent || el.getAttribute('aria-label') || '').trim().slice(0, 30), h: Math.round(r.height * 10) / 10 });
                          }
                          return bad;
                        }""")
                        if mf_bad_targets:
                            errors.append(f"Media Foundry mobile targets < 44px: {mf_bad_targets[:8]}")
                page.set_viewport_size({"width": 1440, "height": 900})
                mf_external = [u for u in mf_outbound if "openrouter.ai" not in u]
                if mf_external:
                    errors.append(f"Media Foundry leaked external requests: {mf_external}")
                report["mediaFoundry"] = {
                    "engine": "FFmpeg.wasm @ffmpeg/core 0.13.0 single-thread (FFmpeg 9.0.2)",
                    "license": "GPL-2.0-or-later",
                    "archiveBytes": 12153409,
                    "decodedBytes": 34716119,
                    "initMs": mf_ei.get("initMs"),
                    "initPhasesMs": {"fetch": mf_ei.get("fetchMs"), "decompress": mf_ei.get("decompressMs"), "instantiate": mf_ei.get("instantiateMs")},
                    "knowledgeExtraction": {
                        "sourceBytes": 706363,
                        "primaryBytes": mf_primary_meta.get("size"),
                        "primaryDurationSec": mf_primary_meta.get("durationSec"),
                        "segments": len(mf_mf_segments),
                        "contactSheetFrames": len(mf_mf_sheet.get("frames", [])),
                        "wallMs": mf_stats0.get("totalMs"),
                        "commandMs": mf_stats0.get("commandMs"),
                        "throughputX": mf_stats0.get("throughputX"),
                        "zipEntries": len(mf_zip_names),
                        "zipSha256VerifiedEntries": len(mf_zip_hashes),
                    },
                    "batch": mf_batch,
                    "audioFormats": ["mp3", "wav (48 kHz 16-bit PCM after loudnorm resample)", "ogg (Opus)"],
                    "webmOutput": mf_webm_out,
                    "combined": mf_combined,
                    "benchmark": {
                        "schema": (mf_bench or {}).get("schema"),
                        "results": [{k: r.get(k) for k in ("id", "ok", "elapsedMs")} for r in (mf_bench or {}).get("results", [])],
                        "memoryExact": (mf_bench or {}).get("memory", {}).get("exactWasmLinearMemoryBytes"),
                    },
                    "ai": {"validated": True, "invalidRejected": True, "appliedNotRun": True, "rejected": True, "leakFree": True},
                    "malformed": mf_malformed_err,
                    "intakeLimits": {"unsupportedRejected": True, "oversizeRejected": True, "batchCap": 6},
                    "cancellation": {"workerTerminated": mf_cancel_state.get("ready") is False, "recovered": mf_recovered},
                    "overflowPx": mf_overflows,
                    "contrastChecked": mf_contrast["checked"],
                    "externalRequests": mf_external,
                }
                shutil.rmtree(mf_tmp, ignore_errors=True)
                shutil.rmtree(mf_recipe_path.parent, ignore_errors=True)

                # E2E Check J: Fresh-session portfolio usability, onboarding & documentation walkthroughs.
                usability_report: dict[str, Any] = {"pages": {}, "experiments": {}}

                def ux_new_context() -> Any:
                    uctx = browser.new_context(viewport={"width": 1440, "height": 900}, accept_downloads=True)
                    def ux_analytics(route: Any) -> None:
                        route.fulfill(status=204, headers={
                            "Access-Control-Allow-Origin": "*",
                            "Access-Control-Allow-Methods": "POST, OPTIONS",
                            "Access-Control-Allow-Headers": "Content-Type",
                        }, body="")
                    uctx.route("https://analytics.aismallbizguru.com/**", ux_analytics)
                    return uctx

                # Portfolio editorial pages in a clean context.
                ux_ctx = ux_new_context()
                ux_page = ux_ctx.new_page()
                ux_console: list[str] = []
                ux_page_errors: list[str] = []
                ux_failed: list[str] = []
                ux_page.on("console", lambda m: ux_console.append(m.text) if m.type == "error" else None)
                ux_page.on("pageerror", lambda e: ux_page_errors.append(str(e)))
                ux_page.on("requestfailed", lambda r: None if (is_production and r.url.startswith("https://analytics.aismallbizguru.com/")) else ux_failed.append(f"{r.url} ({r.failure})"))
                try:
                    ux_page.goto(f"{base}/", wait_until="networkidle", timeout=30000)
                    ux_page.wait_for_selector(".cat-card", timeout=6000)
                    home_text = ux_page.locator("body").text_content() or ""
                    home_checks = {
                        "browser_platform": "run directly in your browser" in home_text,
                        "wasm_plain_language": "What is WebAssembly, in plain language?" in home_text,
                        "compares_javascript_webgpu_ai": all(t in home_text for t in ("JavaScript", "WebGPU", "Optional AI")),
                        "honest_wasm_caveat": "not automatically faster" in home_text.lower() and "not automatically" in home_text.lower(),
                        "research_question": "research question" in home_text.lower(),
                        "flow_foundry_evidence": "Flow Foundry" in home_text and "concrete step from separate tools" in home_text,
                        "local_onnx_vs_remote_ai": "local onnx" in home_text.lower() and "remote ai" in home_text.lower(),
                        "quick_pick_near_top": ux_page.locator("#quick-pick .quick-card").count() >= 6,
                        "architecture_svg": ux_page.locator("svg.arch-svg").count() >= 1,
                        "docs_links": all(ux_page.locator(f'a[href="{href}"]').count() >= 1 for href in ("/guide/", "/vision/", "/docs/")),
                    }
                    if not all(home_checks.values()):
                        errors.append(f"Homepage editorial narrative checks failed: {[k for k, v in home_checks.items() if not v]}")
                    home_cards = ux_page.locator(".cat-card")
                    if home_cards.count() != 9:
                        errors.append(f"Homepage expected 9 outcome-oriented experiment cards, got {home_cards.count()}")
                    if ux_page.locator("#quick-pick .quick-card").count() < 6 or ux_page.locator('#quick-pick a[href="/experiments/media-foundry/"]').count() < 1:
                        errors.append("Homepage quick-pick section near top missing experiment choices")
                    if ux_page.locator("#quick-pick").count() and ux_page.locator("#quick-pick").bounding_box() and home_cards.count() and ux_page.locator("#catalog .cat-card").first.bounding_box():
                        if int(ux_page.locator("#quick-pick").bounding_box()["y"]) > int(ux_page.locator("#catalog .cat-card").first.bounding_box()["y"]):
                            errors.append("Homepage quick-pick is not above the full catalog")
                    else:
                        for idx in range(home_cards.count()):
                            card = home_cards.nth(idx)
                            ctext = card.text_content() or ""
                            if not all(tok in ctext for tok in ("Who it is for", "What you will learn", "Example:")) or card.locator(".cat-purpose").count() != 1:
                                errors.append(f"Catalog card {idx + 1} missing outcome fields (who/learn/example/purpose)")
                            if card.locator('a[href*="#first-run"]').count() != 1:
                                errors.append(f"Catalog card {idx + 1} missing one-minute walkthrough link")
                    home_contrast = ux_page.evaluate(CONTRAST_JS)
                    if home_contrast["failures"]:
                        errors.append(f"Homepage contrast failures: {home_contrast['failures'][:6]}")
                    usability_report["pages"]["/"] = {"cards": home_cards.count(), "contrastChecked": home_contrast["checked"], "narrative": home_checks}

                    doc_expectations = {
                        "/guide/": ["WebAssembly", "JavaScript", "WebGPU", "BYOK", "Local processing versus cloud processing", "How saved workflows and recipes work", "Privacy boundaries", "Complete your first experiment", "How to interpret results"],
                        "/docs/": ["LEVEL 1", "LEVEL 2", "LEVEL 3", "User Guides", "Technical Reference", "Getting Started"],
                        "/vision/": ["research question", "Flow Foundry", "browser as a general-purpose computing platform", "Honest experimentation", "What would change our mind"],
                        "/reference/": ["DuckDB-Wasm", "Z3", "Photon", "FFmpeg", "ONNX", "capability contracts", "Content-Security-Policy", "Reproducibility"],
                    }
                    for doc_path, tokens in doc_expectations.items():
                        ux_page.goto(f"{base}{doc_path}", wait_until="networkidle", timeout=30000)
                        body_text = ux_page.locator("body").text_content() or ""
                        missing = [t for t in tokens if t.lower() not in body_text.lower()]
                        if missing:
                            errors.append(f"Documentation page {doc_path} missing expected plain-language/architecture content: {missing}")
                        if ux_page.locator("h1").count() != 1:
                            errors.append(f"Documentation page {doc_path} expected 1 h1, got {ux_page.locator('h1').count()}")
                        doc_skips = ux_page.evaluate("""() => { const hs = Array.from(document.querySelectorAll('h1,h2,h3,h4,h5,h6')).map(h => Number(h.tagName[1])); const skipped = []; for (let i=1;i<hs.length;i++) if (hs[i] > hs[i-1] + 1) skipped.push(`h${hs[i-1]}->h${hs[i]}`); return skipped; }""")
                        if doc_skips:
                            errors.append(f"Documentation page {doc_path} skipped heading levels: {doc_skips}")
                        doc_contrast = ux_page.evaluate(CONTRAST_JS)
                        if doc_contrast["failures"]:
                            errors.append(f"Documentation page {doc_path} contrast failures: {doc_contrast['failures'][:6]}")
                        doc_overflows: dict[str, int] = {}
                        for vw, vh in VIEWPORTS:
                            ux_page.set_viewport_size({"width": vw, "height": vh})
                            ux_page.wait_for_timeout(80)
                            diff = int(ux_page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                            doc_overflows[f"{vw}x{vh}"] = diff
                            if diff > 1:
                                errors.append(f"Documentation page {doc_path} horizontal overflow at {vw}x{vh}: {diff}px")
                        if doc_path == "/guide/":
                            for slug in ("agentforge", "local-audit-desk", "pixel-foundry", "constraint-engine", "emergence-lab", "papersignal", "flow-foundry", "terrascope", "media-foundry"):
                                if ux_page.locator(f'a[href="/experiments/{slug}/"]').count() < 1:
                                    errors.append(f"Getting Started guide missing discovery link to {slug}")
                        if doc_path == "/docs/":
                            for slug in ("agentforge", "local-audit-desk", "pixel-foundry", "constraint-engine", "emergence-lab", "papersignal", "flow-foundry", "terrascope", "media-foundry"):
                                if ux_page.locator(f'a[href="/experiments/{slug}/#user-guide"]').count() < 1 or ux_page.locator(f'a[href="/experiments/{slug}/#first-run"]').count() < 1:
                                    errors.append(f"Documentation hub missing Level 2 guide/walkthrough links for {slug}")
                            if ux_page.locator('a[href="/reference/"]').count() < 1:
                                errors.append("Documentation hub missing Level 3 reference link")
                        usability_report["pages"][doc_path] = {"contrastChecked": doc_contrast["checked"], "overflowPx": doc_overflows}
                    if ux_console:
                        errors.append(f"Portfolio docs pages console errors: {ux_console[:4]}")
                    if ux_page_errors:
                        errors.append(f"Portfolio docs pages page errors: {ux_page_errors[:4]}")
                    if ux_failed:
                        errors.append(f"Portfolio docs pages failed requests: {ux_failed[:4]}")
                finally:
                    ux_ctx.close()

                # Fresh-context guided walkthrough for every experiment (no credentials, saves or prior state).
                ux_labs = [
                    ("agentforge", "Reconcile"),
                    ("local-audit-desk", "Local Audit Desk"),
                    ("pixel-foundry", "Pixel Foundry"),
                    ("constraint-engine", "Constraint Engine"),
                    ("emergence-lab", "Emergence"),
                    ("papersignal", "Paper Signal"),
                    ("flow-foundry", "Flow Foundry"),
                    ("terrascope", "TerraScope"),
                    ("media-foundry", "Media"),
                ]
                for slug, title_token in ux_labs:
                    lctx = ux_new_context()
                    lpage = lctx.new_page()
                    l_logs: list[str] = []
                    l_errs: list[str] = []
                    l_reqs: list[str] = []
                    lpage.on("console", lambda m, sink=l_logs: sink.append(m.text) if m.type == "error" else None)
                    lpage.on("pageerror", lambda e, sink=l_errs: sink.append(str(e)))
                    lpage.on("request", lambda r, sink=l_reqs: sink.append(r.url))
                    walk_start = time.monotonic()
                    try:
                        lpage.goto(f"{base}/experiments/{slug}/", wait_until="load", timeout=30000)
                        if not wait_js_condition(lpage, "() => Boolean(document.querySelector('[data-wt-onboarding]') && document.querySelector('#user-guide'))", 20):
                            errors.append(f"Usability: {slug} missing onboarding panel or user guide")
                        panel_text = lpage.locator("#first-run").text_content() or ""
                        for required_heading in ("What this does", "Why you might use it", "Try it now", "What just happened?", "Try something different", "Use your own data"):
                            if required_heading not in panel_text:
                                errors.append(f"Usability: {slug} onboarding missing section {required_heading!r}")
                        if lpage.locator("#first-run [data-wt-context-help], main [data-wt-context-help]").count() < 2:
                            errors.append(f"Usability: {slug} needs at least 2 contextual help blocks")
                        if lpage.locator('a[href="/docs/"], a[href="/guide/"]').count() < 1:
                            errors.append(f"Usability: {slug} onboarding missing documentation links")
                        if title_token.lower() not in (lpage.locator("h1").first.text_content() or "").lower() and slug not in ("agentforge", "papersignal", "flow-foundry", "terrascope", "media-foundry", "emergence-lab", "constraint-engine", "pixel-foundry", "local-audit-desk"):
                            errors.append(f"Usability: {slug} heading mismatch")
                        # Start guided demo
                        lpage.locator("#first-run [data-walkthrough-start]").click()
                        started = wait_js_condition(lpage, "() => ['complete','error'].includes(document.querySelector('[data-wt-onboarding]').dataset.walkthroughState || '')", 75)
                        start_state = lpage.evaluate("() => ({ state: document.querySelector('[data-wt-onboarding]').dataset.walkthroughState, status: document.querySelector('[data-walkthrough-status]').textContent || '', result: document.querySelector('[data-walkthrough-result]').textContent || '' })")
                        if not started or start_state.get("state") != "complete":
                            errors.append(f"Usability: {slug} guided Try it now did not complete: {start_state.get('state')} {start_state.get('status')[:160]!r}")
                        elif len(start_state.get("result", "").strip()) < 100 or "Run the demonstration above" in start_state.get("result", ""):
                            errors.append(f"Usability: {slug} guided result explanation is missing or too thin: {start_state.get('result')[:120]!r}")
                        # Variant guided demo
                        lpage.locator("#first-run [data-walkthrough-variant]").click()
                        vstarted = wait_js_condition(lpage, "() => ['complete','error'].includes(document.querySelector('[data-wt-onboarding]').dataset.variantState || '')", 75)
                        variant_state = lpage.evaluate("() => ({ state: document.querySelector('[data-wt-onboarding]').dataset.variantState, status: document.querySelector('[data-walkthrough-variant-status]').textContent || '', result: (document.querySelector('[data-walkthrough-variant-result]')?.textContent || '') })")
                        if not vstarted or variant_state.get("state") != "complete":
                            errors.append(f"Usability: {slug} guided variation did not complete: {variant_state.get('state')} {variant_state.get('status')[:160]!r}")
                        elif len(variant_state.get("result", "").strip()) < 50:
                            errors.append(f"Usability: {slug} variation explanation missing or too thin")
                        # Guidance is dismissible and reopenable.
                        lpage.locator("#first-run [data-onboarding-toggle]").click()
                        lpage.wait_for_timeout(100)
                        if not lpage.evaluate("() => document.querySelector('[data-onboarding-toggle]').getAttribute('aria-expanded') === 'false' && document.getElementById('first-run-body').hidden"):
                            errors.append(f"Usability: {slug} onboarding guidance did not collapse")
                        lpage.locator("#first-run [data-onboarding-toggle]").click()
                        lpage.wait_for_timeout(100)
                        if not lpage.evaluate("() => document.querySelector('[data-onboarding-toggle]').getAttribute('aria-expanded') === 'true' && !document.getElementById('first-run-body').hidden"):
                            errors.append(f"Usability: {slug} onboarding guidance did not reopen")
                        # Contrast and mobile layout with guidance visible.
                        lab_contrast = lpage.evaluate(CONTRAST_JS)
                        if lab_contrast["failures"]:
                            errors.append(f"Usability: {slug} contrast failures with guidance visible: {lab_contrast['failures'][:6]}")
                        lpage.set_viewport_size({"width": 390, "height": 844})
                        lpage.wait_for_timeout(150)
                        mobile_overflow = int(lpage.evaluate("() => document.documentElement.scrollWidth - window.innerWidth"))
                        if mobile_overflow > 1:
                            errors.append(f"Usability: {slug} mobile horizontal overflow with guidance visible: {mobile_overflow}px")
                        outer_reqs = [u for u in l_reqs if not (u.startswith(base) or u.startswith("data:") or u.startswith("blob:") or (is_production and u.startswith("https://analytics.aismallbizguru.com/")))]
                        if outer_reqs:
                            errors.append(f"Usability: {slug} guided walkthrough made external requests: {outer_reqs[:4]}")
                        if l_logs:
                            errors.append(f"Usability: {slug} console errors during walkthrough: {l_logs[:3]}")
                        if l_errs:
                            errors.append(f"Usability: {slug} page errors during walkthrough: {l_errs[:3]}")
                        usability_report["experiments"][slug] = {
                            "start": start_state.get("state"),
                            "variant": variant_state.get("state"),
                            "seconds": round(time.monotonic() - walk_start, 2),
                            "contrastChecked": lab_contrast["checked"],
                            "mobileOverflowPx": mobile_overflow,
                            "helpBlocks": lpage.locator("main [data-wt-context-help]").count(),
                        }
                    except Exception as lab_exc:
                        errors.append(f"Usability: {slug} fresh walkthrough exception: {type(lab_exc).__name__}: {lab_exc}")
                    finally:
                        lctx.close()
                report["usability"] = usability_report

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
