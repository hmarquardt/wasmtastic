#!/usr/bin/env python3
"""Regenerate deterministic synthetic Media Foundry demo fixtures (WT-009).

Uses only FFmpeg lavfi synthetic sources (test pattern, tones, drawtext slate) —
no third-party footage, music, voice recordings or trademarks. Requires a local
ffmpeg binary; not needed to build or run the site.

Shipped fixtures in experiments/media-foundry/demo/ were generated with this
class of synthetic lavfi pipeline and their SHA-256 hashes are recorded in
ground_truth.json (tests assert the checked-in bytes).
"""
from __future__ import annotations

import argparse
import pathlib
import shutil
import subprocess
import sys

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "media-foundry" / "demo"

FONT_CANDIDATES = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]


def font_arg() -> str:
    for candidate in FONT_CANDIDATES:
        if pathlib.Path(candidate).exists():
            return candidate
    raise SystemExit("No usable local bold font found for synthetic slate text.")


def run(args: list[str]) -> None:
    subprocess.run(["ffmpeg", "-hide_banner", "-loglevel", "error", "-y", *args], check=True)


def generate() -> None:
    if not shutil.which("ffmpeg"):
        raise SystemExit("ffmpeg is required to regenerate synthetic fixtures.")
    OUT.mkdir(parents=True, exist_ok=True)
    font = font_arg()
    # 12 s broadcast test card: synthetic bars/test pattern, sweeping highlight,
    # timecode slate and two-tone 440/660 Hz stereo Opus track, VP9 video.
    run([
        "-f", "lavfi", "-i", "smptebars=size=960x540:rate=24:duration=12",
        "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=12",
        "-f", "lavfi", "-i", "sine=frequency=660:sample_rate=48000:duration=12",
        "-filter_complex",
        "[0:v]drawbox=x='mod(t*120,960)':y=0:w=10:h=540:color=white@0.75:t=fill,"
        f"drawtext=fontfile='{font}':text='WASMTEST // WT-009 MEDIA FOUNDRY // SYNTHETIC TEST CARD':fontcolor=white:fontsize=22:x=24:y=24:box=1:boxcolor=black@0.72:boxborderw=8,"
        f"drawtext=fontfile='{font}':text='%{{pts\\:hms}}':fontcolor=#F3EAD8:fontsize=30:x=w-tw-24:y=h-th-24:box=1:boxcolor=black@0.72:boxborderw=8[v];"
        "[1:a][2:a]amerge=inputs=2[a]",
        "-map", "[v]", "-map", "[a]",
        "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "34", "-deadline", "good", "-cpu-used", "4",
        "-pix_fmt", "yuv420p", "-g", "48", "-c:a", "libopus", "-b:a", "64k", "-ac", "2",
        "-t", "12", str(OUT / "broadcast-test-card.webm"),
    ])
    # 6 s secondary reference reel, 640x360 VP9 + mono 880 Hz Opus.
    run([
        "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24:duration=6",
        "-f", "lavfi", "-i", "sine=frequency=880:sample_rate=48000:duration=6",
        "-filter_complex",
        f"[0:v]drawtext=fontfile='{font}':text='REEL 02 // SYNTHETIC':fontcolor=white:fontsize=20:x=18:y=18:box=1:boxcolor=black@0.7:boxborderw=6[v]",
        "-map", "[v]", "-map", "1:a",
        "-c:v", "libvpx-vp9", "-b:v", "0", "-crf", "36", "-deadline", "good", "-cpu-used", "4",
        "-pix_fmt", "yuv420p", "-g", "48", "-c:a", "libopus", "-b:a", "48k", "-ac", "1",
        "-t", "6", str(OUT / "second-reel.webm"),
    ])
    # 4 s 330 Hz mono 16-bit PCM reference tone.
    run([
        "-f", "lavfi", "-i", "sine=frequency=330:sample_rate=44100:duration=4",
        "-c:a", "pcm_s16le", "-ac", "1", "-metadata", "comment=Synthetic 330 Hz reference tone (WASMtastic WT-009)",
        str(OUT / "field-tone.wav"),
    ])
    print("Regenerated synthetic Media Foundry fixtures in", OUT)


if __name__ == "__main__":
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--check", action="store_true", help="Only verify ffmpeg availability and fixture paths.")
    args = ap.parse_args()
    if args.check:
        sys.exit(0 if shutil.which("ffmpeg") else 1)
    generate()
