#!/usr/bin/env python3
"""Generate the synthetic WT-006 Paper Signal document corpus and ground truth.

All names, addresses, emails (reserved .example domains), phone numbers, tax IDs
and payment card numbers are synthetic test data. No real person or company is
represented. The corpus intentionally includes clean, low-quality, rotated,
ambiguous, missing-value and conflicting-value documents for honest evaluation.
"""
from __future__ import annotations

import io
import json
import math
import pathlib
import random
import zlib

from PIL import Image, ImageDraw, ImageFont, ImageFilter

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "papersignal" / "corpus"
OUT.mkdir(parents=True, exist_ok=True)

REG_FONTS = [
    "/System/Library/Fonts/Supplemental/Arial.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]
BOLD_FONTS = [
    "/System/Library/Fonts/Supplemental/Arial Bold.ttf",
    "/System/Library/Fonts/Helvetica.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]


def load_font(size: int, bold: bool = False):
    for cand in (BOLD_FONTS if bold else REG_FONTS):
        if pathlib.Path(cand).exists():
            try:
                return ImageFont.truetype(cand, size)
            except Exception:
                pass
    return ImageFont.load_default()


def render_image(lines: list[tuple[str, int, bool]], *, width=1000, height=1400, bg=(252, 249, 241), ink=(22, 27, 38), quality=None, low_quality=False, seed=1) -> Image.Image:
    img = Image.new("RGB", (width, height), bg)
    draw = ImageDraw.Draw(img)
    y = 56
    for text, size, bold in lines:
        f = load_font(size, bold)
        draw.text((64, y), text, fill=ink, font=f)
        y += int(size * 1.55) + 8
    if low_quality:
        # grayscale-ish uneven scan, slight blur and deterministic noise
        g = img.convert("L")
        base = Image.merge("RGB", (g, g.point(lambda v: min(255, int(v * 1.02))), g.point(lambda v: min(255, int(v * 0.96)))))
        base = base.filter(ImageFilter.GaussianBlur(0.65))
        rnd = random.Random(seed)
        px = base.load()
        w, h = base.size
        for yy in range(0, h, 3):
            for xx in range(0, w, 3):
                n = rnd.randint(-9, 9)
                r0, g0, b0 = px[xx, yy]
                px[xx, yy] = (max(0, min(255, r0 + n)), max(0, min(255, g0 + n)), max(0, min(255, b0 + n)))
        # faint toner streaks
        d2 = ImageDraw.Draw(base)
        for i in range(6):
            yy = rnd.randint(80, h - 80)
            d2.line([(0, yy), (w, yy + rnd.randint(-3, 3))], fill=(230, 228, 220), width=1)
        img = base
    return img


def pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf(path: pathlib.Path, lines: list[tuple[str, int, bool]]) -> None:
    # Minimal single-page PDF with a native text layer (standard Helvetica fonts).
    content = []
    y = 748
    for text, size, bold in lines:
        y -= size + 10
        font = "/F2" if bold else "/F1"
        content.append(f"BT {font} {size} Tf 54 {y} Td ({pdf_escape(text)}) Tj ET")
    stream = "\n".join(content).encode("latin-1", errors="replace")
    objs: list[bytes] = []
    objs.append(b"<< /Type /Catalog /Pages 2 0 R >>")
    objs.append(b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>")
    objs.append(b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>")
    objs.append(b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>")
    objs.append(b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>")
    out = bytearray(b"%PDF-1.4\n%\xe2\xe3\xcf\xd3\n")
    offsets = [0]
    for i, obj in enumerate(objs, 1):
        offsets.append(len(out))
        out.extend(f"{i} 0 obj\n".encode() + obj + b"\nendobj\n")
    xref = len(out)
    out.extend(f"xref\n0 {len(objs)+1}\n".encode())
    out.extend(b"0000000000 65535 f \n")
    for off in offsets[1:]:
        out.extend(f"{off:010d} 00000 n \n".encode())
    out.extend(f"trailer\n<< /Size {len(objs)+1} /Root 1 0 R >>\nstartxref\n{xref}\n%%EOF\n".encode())
    path.write_bytes(bytes(out))


def make_scanned_pdf(path: pathlib.Path, img: Image.Image) -> None:
    img.convert("RGB").save(path, "PDF", resolution=150.0, save_all=True)


def lines_text(lines):
    return "\n".join(t for t, _, _ in lines)


DOCS = [
    {
        "id": "clean-invoice",
        "file": "clean-invoice.pdf",
        "kind": "native_pdf",
        "category": "invoice",
        "quality": "clean",
        "rotationFixCw": 0,
        "lines": [
            ("NORTHWIND PAPER CO.", 22, True),
            ("42 Foundry Lane, Portland, OR 97205", 13, False),
            ("billing@northwind-paper.example  |  (555) 010-0142", 13, False),
            ("", 10, False),
            ("INVOICE", 26, True),
            ("Invoice No: INV-2026-0142", 15, True),
            ("Invoice Date: 2026-03-14", 14, False),
            ("Purchase Order: PO-2026-0099", 14, False),
            ("Bill To: Cascade Coffee Roasters", 14, False),
            ("", 10, False),
            ("Kraft mailers 10x13       20 x 25.00       500.00", 13, False),
            ("Recycled cups 12oz        50 x 15.00       750.00", 13, False),
            ("", 10, False),
            ("Subtotal: 1250.00", 15, True),
            ("Tax: 100.00", 15, False),
            ("Total: 1350.00", 17, True),
            ("Currency: USD", 14, False),
            ("", 10, False),
            ("Remit to: accounts@northwind-paper.example", 13, False),
            ("Tax ID: 12-3456789", 13, False),
        ],
        "fields": {
            "vendor": "NORTHWIND PAPER CO.", "invoice_number": "INV-2026-0142", "po_number": "PO-2026-0099",
            "document_date": "2026-03-14", "subtotal": "1250.00", "tax": "100.00", "total": "1350.00", "currency": "USD",
        },
        "sensitive": [
            {"type": "email", "value": "billing@northwind-paper.example"},
            {"type": "phone", "value": "(555) 010-0142"},
            {"type": "tax_id", "value": "12-3456789"},
            {"type": "email", "value": "accounts@northwind-paper.example"},
        ],
        "conflicts": [],
        "notes": "Native PDF text layer; no OCR model needed for text extraction.",
    },
    {
        "id": "clean-receipt",
        "file": "clean-receipt.png",
        "kind": "image",
        "category": "receipt",
        "quality": "clean",
        "rotationFixCw": 0,
        "lines": [
            ("HARBOR HARDWARE", 36, True),
            ("128 Dockside Ave, Bellingham, WA", 25, False),
            ("store@harbor-hardware.example", 25, False),
            ("", 16, False),
            ("RECEIPT", 40, True),
            ("Receipt No: R-88421", 29, True),
            ("Date: 2026-03-18", 27, False),
            ("Cashier: Dana", 25, False),
            ("", 16, False),
            ("Garden hose 25ft      2 x 18.50      37.00", 26, False),
            ("Brass fittings        4 x 6.50       26.00", 26, False),
            ("", 16, False),
            ("Subtotal: 63.00", 29, True),
            ("Tax: 5.04", 27, False),
            ("Total: 68.04", 33, True),
            ("Currency: USD", 26, False),
            ("Paid with card 4111 1111 1111 1111", 24, False),
        ],
        "fields": {
            "vendor": "HARBOR HARDWARE", "invoice_number": "R-88421", "po_number": None,
            "document_date": "2026-03-18", "subtotal": "63.00", "tax": "5.04", "total": "68.04", "currency": "USD",
        },
        "sensitive": [
            {"type": "email", "value": "store@harbor-hardware.example"},
            {"type": "card", "value": "4111 1111 1111 1111"},
        ],
        "conflicts": [],
        "notes": "Clean PNG scan with synthetic payment card test number.",
    },
    {
        "id": "purchase-order",
        "file": "purchase-order.pdf",
        "kind": "native_pdf",
        "category": "purchase_order",
        "quality": "clean",
        "rotationFixCw": 0,
        "lines": [
            ("CEDAR & LOOM SUPPLY", 22, True),
            ("77 Weaver Road, Asheville, NC", 13, False),
            ("orders@cedar-loom.example", 13, False),
            ("", 10, False),
            ("PURCHASE ORDER", 26, True),
            ("PO Number: PO-2026-0087", 15, True),
            ("Order Date: 2026-03-21", 14, False),
            ("Ship To: Willow Creek Interiors", 14, False),
            ("", 10, False),
            ("Linen fabric roll        12 x 45.00       540.00", 13, False),
            ("Oak dowels               40 x 4.50        180.00", 13, False),
            ("", 10, False),
            ("Subtotal: 720.00", 15, True),
            ("Tax: 57.60", 15, False),
            ("Total: 777.60", 17, True),
            ("Currency: USD", 14, False),
            ("", 10, False),
            ("Contact: orders@cedar-loom.example", 13, False),
        ],
        "fields": {
            "vendor": "CEDAR & LOOM SUPPLY", "invoice_number": None, "po_number": "PO-2026-0087",
            "document_date": "2026-03-21", "subtotal": "720.00", "tax": "57.60", "total": "777.60", "currency": "USD",
        },
        "sensitive": [{"type": "email", "value": "orders@cedar-loom.example"}, {"type": "email", "value": "orders@cedar-loom.example"}],
        "conflicts": [],
        "notes": "Native PDF purchase order; no invoice number should be invented.",
    },
    {
        "id": "scanned-purchase-order",
        "file": "scanned-purchase-order.pdf",
        "kind": "scanned_pdf",
        "category": "purchase_order",
        "quality": "clean-scan",
        "rotationFixCw": 0,
        "lines": [
            ("SUMMIT OFFICE DEPOT", 36, True),
            ("PURCHASE ORDER", 40, True),
            ("PO Number: PO-2026-0104", 31, True),
            ("Order Date: 2026-04-02", 27, False),
            ("", 16, False),
            ("Ergonomic chairs       4 x 62.50       250.00", 26, False),
            ("Desk lamps             10 x 6.00        60.00", 26, False),
            ("", 16, False),
            ("Subtotal: 310.00", 29, True),
            ("Tax: 24.80", 27, False),
            ("Total: 334.80", 33, True),
            ("Currency: USD", 26, False),
            ("", 16, False),
            ("Email: purchasing@summit-office.example", 24, False),
            ("Phone: 555-010-7788", 24, False),
        ],
        "fields": {
            "vendor": "SUMMIT OFFICE DEPOT", "invoice_number": None, "po_number": "PO-2026-0104",
            "document_date": "2026-04-02", "subtotal": "310.00", "tax": "24.80", "total": "334.80", "currency": "USD",
        },
        "sensitive": [
            {"type": "email", "value": "purchasing@summit-office.example"},
            {"type": "phone", "value": "555-010-7788"},
        ],
        "conflicts": [],
        "notes": "Image-only PDF: must be rendered and OCR'd; textContent is empty.",
    },
    {
        "id": "low-quality-receipt",
        "file": "low-quality-receipt.webp",
        "kind": "image",
        "category": "receipt",
        "quality": "low-quality",
        "rotationFixCw": 0,
        "lines": [
            ("BLUEBIRD BOOKS", 38, True),
            ("RECEIPT", 40, True),
            ("Receipt No: R-55207", 31, True),
            ("Date: 2026-04-05", 27, False),
            ("", 16, False),
            ("Notebook set           1 x 24.00      24.00", 27, False),
            ("Fountain pen           1 x 18.00      18.00", 27, False),
            ("", 16, False),
            ("Subtotal: 42.00", 30, True),
            ("Tax: 3.36", 27, False),
            ("Total: 45.36", 34, True),
            ("Currency: USD", 26, False),
            ("Email: hello@bluebird-books.example", 24, False),
        ],
        "fields": {
            "vendor": "BLUEBIRD BOOKS", "invoice_number": "R-55207", "po_number": None,
            "document_date": "2026-04-05", "subtotal": "42.00", "tax": "3.36", "total": "45.36", "currency": "USD",
        },
        "sensitive": [{"type": "email", "value": "hello@bluebird-books.example"}],
        "conflicts": [],
        "notes": "Low-quality WebP scan: grayscale, blurred, noisy with faint toner streaks.",
        "low_quality": True,
    },
    {
        "id": "rotated-invoice",
        "file": "rotated-invoice.jpg",
        "kind": "image",
        "category": "invoice",
        "quality": "rotated",
        "rotationFixCw": 90,
        "lines": [
            ("ORCHARD TIN WORKS", 36, True),
            ("INVOICE", 40, True),
            ("Invoice No: INV-2026-0204", 31, True),
            ("Invoice Date: 2026-04-09", 27, False),
            ("", 16, False),
            ("Tin canister set       40 x 22.00     880.00", 26, False),
            ("", 16, False),
            ("Subtotal: 880.00", 29, True),
            ("Tax: 70.40", 27, False),
            ("Total: 950.40", 33, True),
            ("Currency: USD", 26, False),
            ("", 16, False),
            ("Email: billing@orchard-tin.example", 24, False),
        ],
        "fields": {
            "vendor": "ORCHARD TIN WORKS", "invoice_number": "INV-2026-0204", "po_number": None,
            "document_date": "2026-04-09", "subtotal": "880.00", "tax": "70.40", "total": "950.40", "currency": "USD",
        },
        "sensitive": [{"type": "email", "value": "billing@orchard-tin.example"}],
        "conflicts": [],
        "notes": "Scanned invoice rotated 90 degrees counter-clockwise; needs a 90° clockwise rotation correction (or recognized poorly until rotated).",
        "rotate_cw": 90,
    },
    {
        "id": "ambiguous-statement",
        "file": "ambiguous-statement.pdf",
        "kind": "native_pdf",
        "category": "statement",
        "quality": "ambiguous",
        "rotationFixCw": 0,
        "lines": [
            ("ASTER OFFICE SERVICES", 22, True),
            ("MONTHLY ACCOUNT STATEMENT", 22, True),
            ("Statement No: ST-2026-0412", 14, True),
            ("Statement Date: 2026-04-30", 14, False),
            ("Customer: Juniper Design Studio", 13, False),
            ("Invoice reference: INV-2026-0412", 13, False),
            ("Opening balance: 500.00", 13, False),
            ("Payments: 0.00", 13, False),
            ("Closing balance: 500.00", 13, False),
            ("Subtotal: 500.00", 13, False),
            ("Tax: 0.00", 13, False),
            ("Total: 500.00", 13, False),
            ("Currency: USD", 13, False),
            ("Billing: accounts@aster-office.example", 13, False),
        ],
        "fields": {
            "vendor": "ASTER OFFICE SERVICES", "invoice_number": None, "po_number": None,
            "document_date": "2026-04-30", "subtotal": "500.00", "tax": "0.00", "total": "500.00", "currency": "USD",
        },
        "sensitive": [{"type": "email", "value": "accounts@aster-office.example"}],
        "conflicts": [],
        "notes": "Ambiguous statement layout mentioning an invoice reference and totals; uncertainty should be reported honestly.",
    },
    {
        "id": "missing-fields-invoice",
        "file": "missing-fields-invoice.png",
        "kind": "image",
        "category": "invoice",
        "quality": "clean",
        "rotationFixCw": 0,
        "lines": [
            ("JUNIPER PRINT HOUSE", 36, True),
            ("INVOICE", 40, True),
            ("Invoice No: INV-2026-0240", 31, True),
            ("Date: 2026-05-03", 27, False),
            ("", 16, False),
            ("Letterpress cards       300.00", 27, False),
            ("Design retainer         150.00", 27, False),
            ("", 16, False),
            ("Currency: USD", 26, False),
            ("Email: hello@juniper-print.example", 24, False),
        ],
        "fields": {
            "vendor": "JUNIPER PRINT HOUSE", "invoice_number": "INV-2026-0240", "po_number": None,
            "document_date": "2026-05-03", "subtotal": None, "tax": None, "total": None, "currency": "USD",
        },
        "sensitive": [{"type": "email", "value": "hello@juniper-print.example"}],
        "conflicts": [],
        "missing_fields": ["subtotal", "tax", "total"],
        "notes": "Invoice with no subtotal, tax or total line: fields must stay missing, never invented.",
    },
    {
        "id": "conflicting-totals-invoice",
        "file": "conflicting-totals-invoice.png",
        "kind": "image",
        "category": "invoice",
        "quality": "ambiguous",
        "rotationFixCw": 0,
        "lines": [
            ("HARBOR HARDWARE", 36, True),
            ("INVOICE", 40, True),
            ("Invoice No: INV-2026-0255", 31, True),
            ("Invoice Date: 2026-05-08", 27, False),
            ("", 16, False),
            ("Paint supplies          180.00", 27, False),
            ("Brushes                  20.00", 27, False),
            ("", 16, False),
            ("Subtotal: 200.00", 29, True),
            ("Tax: 20.00", 27, False),
            ("Total: 250.00", 33, True),
            ("Currency: USD", 26, False),
            ("Email: accounts@harbor-hardware.example", 24, False),
        ],
        "fields": {
            "vendor": "HARBOR HARDWARE", "invoice_number": "INV-2026-0255", "po_number": None,
            "document_date": "2026-05-08", "subtotal": "200.00", "tax": "20.00", "total": "250.00", "currency": "USD",
        },
        "sensitive": [{"type": "email", "value": "accounts@harbor-hardware.example"}],
        "conflicts": ["total_conflict"],
        "notes": "Subtotal 200.00 + tax 20.00 = 220.00, but printed total is 250.00. Must be flagged for review.",
    },
    {
        "id": "sensitive-receipt",
        "file": "sensitive-receipt.png",
        "kind": "image",
        "category": "receipt",
        "quality": "clean",
        "rotationFixCw": 0,
        "lines": [
            ("NORTHWIND PAPER CO.", 36, True),
            ("RECEIPT", 40, True),
            ("Receipt No: R-99001", 31, True),
            ("Date: 2026-05-12", 27, False),
            ("", 16, False),
            ("Paper stock             80.00", 27, False),
            ("", 16, False),
            ("Subtotal: 80.00", 29, True),
            ("Tax: 6.40", 27, False),
            ("Total: 86.40", 33, True),
            ("Currency: USD", 26, False),
            ("", 16, False),
            ("Customer SSN: 123-45-6789", 25, False),
            ("Card: 4111 1111 1111 1111", 25, False),
            ("Contact: accounts@northwind-paper.example", 24, False),
            ("Phone: (555) 010-9911", 24, False),
            ("IBAN: GB82 WEST 1234 5698 7654 32", 24, False),
        ],
        "fields": {
            "vendor": "NORTHWIND PAPER CO.", "invoice_number": "R-99001", "po_number": None,
            "document_date": "2026-05-12", "subtotal": "80.00", "tax": "6.40", "total": "86.40", "currency": "USD",
        },
        "sensitive": [
            {"type": "ssn", "value": "123-45-6789"},
            {"type": "card", "value": "4111 1111 1111 1111"},
            {"type": "email", "value": "accounts@northwind-paper.example"},
            {"type": "phone", "value": "(555) 010-9911"},
            {"type": "iban", "value": "GB82 WEST 1234 5698 7654 32"},
        ],
        "conflicts": [],
        "notes": "Artificial sensitive fields using reserved example domains and standard test values for redaction testing.",
    },
    {
        "id": "general-memo",
        "file": "general-memo.pdf",
        "kind": "native_pdf",
        "category": "general_document",
        "quality": "clean",
        "rotationFixCw": 0,
        "lines": [
            ("CASCADE COFFEE ROASTERS", 22, True),
            ("INTERNAL MEMO", 22, True),
            ("Date: 2026-05-15", 14, False),
            ("Subject: Roastery maintenance window", 14, True),
            ("Team,", 13, False),
            ("The roastery will close early on Friday for scheduled maintenance.", 13, False),
            ("Please update customer orders and delivery notes accordingly.", 13, False),
            ("Contact ops@cascade-coffee.example with questions.", 13, False),
            ("Thank you,", 13, False),
            ("Operations", 13, False),
        ],
        "fields": {
            "vendor": "CASCADE COFFEE ROASTERS", "invoice_number": None, "po_number": None,
            "document_date": "2026-05-15", "subtotal": None, "tax": None, "total": None, "currency": None,
        },
        "sensitive": [{"type": "email", "value": "ops@cascade-coffee.example"}],
        "conflicts": [],
        "notes": "General internal memo: no financial fields should be invented.",
    },
]


def main():
    truth = {"schema": "wasmtastic.papersignal-corpus/v0.1", "synthetic": True,
             "note": "100% synthetic corpus. Emails use .example domains, phone numbers are 555 test ranges, payment card 4111... is a public test number, and all names are fictional.",
             "documents": []}
    thumbs = OUT / "thumbs"
    thumbs.mkdir(exist_ok=True)
    for d in DOCS:
        lines = d["lines"]
        target = OUT / d["file"]
        if d["kind"] == "native_pdf":
            make_pdf(target, lines)
            thumb_img = render_image([(t, max(16, int(sz * 0.72)), b) for t, sz, b in lines], width=500, height=700)
        elif d["kind"] == "scanned_pdf":
            img = render_image(lines, width=1000, height=1400)
            make_scanned_pdf(target, img)
            thumb_img = img.resize((500, 700), Image.LANCZOS)
        else:
            img = render_image(lines, width=1000, height=1400, low_quality=d.get("low_quality", False), seed=zlib.crc32(d["id"].encode("utf-8")) % 10000)
            rotate_cw = d.get("rotate_cw", 0)
            if rotate_cw:
                # PIL rotate is counter-clockwise; our UI "Rotate CW 90" must restore this scan.
                img = img.rotate(rotate_cw, expand=True)
            ext = target.suffix.lower()
            if ext == ".webp":
                img.save(target, "WEBP", quality=55, method=4)
            elif ext == ".jpg" or ext == ".jpeg":
                img.save(target, "JPEG", quality=64)
            else:
                img.save(target, "PNG", optimize=True)
            thumb_img = img.copy()
            thumb_img.thumbnail((500, 700), Image.LANCZOS)
        thumb_name = f"{d['id']}.png"
        thumb_img.save(thumbs / thumb_name, "PNG", optimize=True)
        truth["documents"].append({
            "id": d["id"],
            "file": d["file"],
            "thumbnail": f"thumbs/{thumb_name}",
            "format": target.suffix.lstrip(".").lower(),
            "kind": d["kind"],
            "category": d["category"],
            "quality": d["quality"],
            "rotationFixCw": d.get("rotationFixCw", 0),
            "fields": d["fields"],
            "sensitive": d["sensitive"],
            "conflicts": d.get("conflicts", []),
            "missingFields": d.get("missing_fields", []),
            "notes": d["notes"],
            "ocrText": lines_text(lines),
            "lineCount": len([ln for ln in lines if ln[0].strip()]),
        })
    (OUT / "ground_truth.json").write_text(json.dumps(truth, indent=2) + "\n", encoding="utf-8")
    print(f"Wrote {len(DOCS)} synthetic documents + ground truth to {OUT}")


if __name__ == "__main__":
    main()
