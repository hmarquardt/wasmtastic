#!/usr/bin/env python3
"""Generate deterministic synthetic demo images for WT-003 Pixel Foundry."""

from __future__ import annotations

import math
import pathlib

from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "pixel-foundry" / "demo-images"
OUT.mkdir(parents=True, exist_ok=True)


def vgrad(w: int, h: int, top: tuple[int, int, int], bottom: tuple[int, int, int]) -> Image.Image:
    img = Image.new("RGB", (w, h))
    px = img.load()
    for y in range(h):
        t = y / max(1, h - 1)
        c = tuple(round(top[i] * (1 - t) + bottom[i] * t) for i in range(3))
        for x in range(w):
            px[x, y] = c
    return img


def make_studio_product() -> None:
    w, h = 1200, 900
    img = vgrad(w, h, (238, 224, 198), (203, 183, 148))
    draw = ImageDraw.Draw(img)
    # soft tabletop shadow and backdrop
    draw.ellipse([180, 640, 1020, 790], fill=(160, 136, 102))
    draw.rectangle([0, 700, w, h], fill=(181, 157, 122))
    draw.ellipse([250, 690, 950, 790], fill=(125, 101, 74))
    # bottle silhouette
    draw.rounded_rectangle([500, 250, 700, 720], radius=60, fill=(42, 60, 48))
    draw.rectangle([560, 150, 640, 290], fill=(42, 60, 48))
    draw.rounded_rectangle([552, 100, 648, 175], radius=18, fill=(183, 137, 71))
    draw.rounded_rectangle([530, 340, 670, 500], radius=24, fill=(226, 210, 176))
    draw.text((552, 390), "FOUNDRY", fill=(60, 44, 30))
    # small brass objects
    draw.ellipse([280, 610, 390, 720], fill=(180, 141, 87))
    draw.ellipse([810, 610, 900, 700], fill=(163, 59, 42))
    # label
    font = ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 26)
    draw.text((54, 820), "SYNTHETIC STUDIO PRODUCT  ·  1200 × 900", fill=(70, 54, 38), font=font)
    img = img.filter(ImageFilter.GaussianBlur(0.3))
    img.save(OUT / "studio-product.jpg", quality=88, optimize=True)


def make_gallery_landscape() -> None:
    w, h = 1600, 1067
    img = vgrad(w, h, (91, 116, 132), (235, 198, 150))
    draw = ImageDraw.Draw(img)
    draw.ellipse([1090, 180, 1270, 360], fill=(239, 205, 156))
    # layered hills
    for idx, (base, color) in enumerate([(620, (114, 92, 78)), (720, (88, 76, 67)), (820, (58, 54, 46))]):
        pts = [(0, h)]
        for x in range(0, w + 1, 40):
            y = base - 90 * math.sin(x / 240 + idx) - 35 * math.sin(x / 77 + idx * 2)
            pts.append((x, int(y)))
        pts.append((w, h))
        draw.polygon(pts, fill=color)
    draw.text((54, 990), "SYNTHETIC GALLERY LANDSCAPE  ·  1600 × 1067", fill=(244, 232, 212), font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 26))
    img.save(OUT / "gallery-landscape.jpg", quality=86, optimize=True)


def make_portrait_card() -> None:
    # RGBA PNG with transparency to test alpha preservation/flattening warnings
    w, h = 900, 1200
    img = Image.new("RGBA", (w, h), (0, 0, 0, 0))
    draw = ImageDraw.Draw(img)
    draw.rounded_rectangle([60, 80, 840, 1120], radius=48, fill=(236, 224, 202, 240), outline=(163, 59, 42, 255), width=8)
    draw.ellipse([280, 220, 620, 560], fill=(176, 141, 87, 235))
    draw.polygon([(210, 880), (450, 620), (690, 880)], fill=(42, 49, 42, 235))
    draw.rectangle([280, 930, 620, 970], fill=(163, 59, 42, 235))
    draw.text((210, 1030), "SYNTHETIC PORTRAIT CARD  ·  RGBA PNG", fill=(46, 38, 30, 255), font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 24))
    img.save(OUT / "portrait-card.png", optimize=True)


def make_square_lifestyle() -> None:
    w, h = 800, 800
    img = vgrad(w, h, (58, 70, 66), (24, 27, 25))
    draw = ImageDraw.Draw(img)
    for i in range(10):
        x = 70 + i * 68
        draw.rectangle([x, 120 + (i % 3) * 32, x + 42, 680 - (i % 4) * 24], fill=[(163, 59, 42), (176, 141, 87), (232, 221, 200)][i % 3])
    draw.text((44, 744), "SYNTHETIC LIFESTYLE  ·  800 × 800  ·  WEBP", fill=(238, 228, 212), font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 22))
    img.save(OUT / "square-lifestyle.webp", quality=86, method=6)


def make_exif_rotated() -> None:
    # Raw landscape 640x420 stored with EXIF Orientation=6 (rotate 90 CW on display).
    w, h = 640, 420
    img = vgrad(w, h, (222, 204, 174), (166, 137, 103))
    draw = ImageDraw.Draw(img)
    draw.rectangle([30, 30, 610, 390], outline=(42, 34, 27), width=6)
    draw.rectangle([70, 80, 330, 260], fill=(163, 59, 42))
    draw.ellipse([360, 110, 560, 310], fill=(176, 141, 87))
    draw.text((70, 315), "EXIF ORIENTATION 6  ·  RAW 640 × 420", fill=(34, 27, 21), font=ImageFont.truetype("/System/Library/Fonts/Supplemental/Arial Bold.ttf", 23))
    exif = Image.Exif()
    exif[271] = "WASMtastic Demo Cam"
    exif[272] = "PF-1"
    exif[305] = "Pixel Foundry synthetic generator"
    exif[315] = "Synthetic Artist"
    exif[33432] = "Synthetic demo copyright"
    exif[274] = 6
    img.save(OUT / "exif-rotated.jpg", quality=89, exif=exif, optimize=True)


def main() -> None:
    make_studio_product()
    make_gallery_landscape()
    make_portrait_card()
    make_square_lifestyle()
    make_exif_rotated()
    for p in sorted(OUT.iterdir()):
        print(f"Wrote {p.relative_to(ROOT)} ({p.stat().st_size} B)")


if __name__ == "__main__":
    main()
