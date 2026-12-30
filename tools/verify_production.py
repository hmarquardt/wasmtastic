#!/usr/bin/env python3
"""Production verifier wrapper around the shared site verification script.

Usage:
  python tools/verify_production.py --dist dist --commit <sha> --analytics-site-id as_...
  python tools/verify_production.py --url https://wasmtastic.elasticbanana.com --commit <sha> \
      --analytics-site-id as_... --check-www
"""

from __future__ import annotations

import pathlib
import sys

sys.path.insert(0, str(pathlib.Path(__file__).resolve().parent))
from verify_preview import main as verify_main  # noqa: E402


if __name__ == "__main__":
    raise SystemExit(verify_main(["--environment", "production", *sys.argv[1:]]))
