#!/usr/bin/env python3
"""Generate deterministic synthetic WT-007 Flow Foundry fixtures + ground truth.

All companies, people, emails (.example reserved domain), phone numbers (555
test range) and tax IDs are fictional. PDFs carry native text layers for the
flagship AP packet; the scan fixture is a PNG invoice for Pixel Foundry +
Paper Signal OCR. Ground truth is written independently alongside the files.
"""
from __future__ import annotations

import json
import pathlib
from PIL import Image, ImageDraw, ImageFont

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEMO = ROOT / "experiments" / "flow-foundry" / "demo"
AP = DEMO / "ap-2026-q2"
SCAN = DEMO / "scan-invoice"
FRESH = DEMO / "fresh-2026-q3"


def pdf_escape(text: str) -> str:
    return text.replace("\\", "\\\\").replace("(", "\\(").replace(")", "\\)")


def make_pdf(path: pathlib.Path, lines: list[str]) -> None:
    content = []
    y = 750
    for i, text in enumerate(lines):
        size = 20 if i == 0 else (16 if text.isupper() and len(text) <= 22 else 12)
        y -= size + 9
        font = "/F2" if (i == 0 or (text.isupper() and len(text) <= 22)) else "/F1"
        content.append(f"BT {font} {size} Tf 54 {y} Td ({pdf_escape(text)}) Tj ET")
    stream = "\n".join(content).encode("latin-1", errors="replace")
    objs = [
        b"<< /Type /Catalog /Pages 2 0 R >>",
        b"<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
        b"<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>",
        b"<< /Length " + str(len(stream)).encode() + b" >>\nstream\n" + stream + b"\nendstream",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
        b"<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold >>",
    ]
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


def load_font(size: int, bold: bool = False):
    cands = (
        ["/System/Library/Fonts/Supplemental/Arial Bold.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf"]
        if bold
        else ["/System/Library/Fonts/Supplemental/Arial.ttf", "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"]
    )
    for c in cands:
        if pathlib.Path(c).exists():
            try:
                return ImageFont.truetype(c, size)
            except Exception:
                pass
    return ImageFont.load_default()


def make_scan_png(path: pathlib.Path, lines: list[tuple[str, int, bool]]) -> None:
    img = Image.new("RGB", (1000, 1400), (252, 249, 241))
    d = ImageDraw.Draw(img)
    y = 60
    for text, size, bold in lines:
        d.text((64, y), text, fill=(22, 27, 38), font=load_font(size, bold))
        y += int(size * 1.55) + 10
    img.save(path, "PNG", optimize=True)


def write_ground_truth(path: pathlib.Path, data: dict) -> None:
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


AP_DOCS = [
    (
        "po-0501.pdf",
        "purchase_order",
        [
            "NORTHWIND PAPER CO.",
            "42 Foundry Lane, Portland, OR 97205",
            "orders@northwind-paper.example",
            "PURCHASE ORDER",
            "PO Number: PO-2026-0501",
            "Order Date: 2026-03-28",
            "Ship To: Cascade Coffee Roasters",
            "Kraft mailers 10x13   20 x 25.00   500.00",
            "Subtotal: 500.00",
            "Tax: 40.00",
            "Total: 540.00",
            "Currency: USD",
            "Contact: orders@northwind-paper.example",
        ],
        {"vendor": "NORTHWIND PAPER CO.", "invoice_number": None, "po_number": "PO-2026-0501", "document_date": "2026-03-28", "subtotal": "500.00", "tax": "40.00", "total": "540.00", "currency": "USD"},
    ),
    (
        "po-0502.pdf",
        "purchase_order",
        [
            "HARBOR HARDWARE",
            "128 Dockside Ave, Bellingham, WA",
            "orders@harbor-hardware.example",
            "PURCHASE ORDER",
            "PO Number: PO-2026-0502",
            "Order Date: 2026-04-01",
            "Ship To: Cascade Coffee Roasters",
            "Brass fittings   10 x 25.00   250.00",
            "Subtotal: 231.48",
            "Tax: 18.52",
            "Total: 250.00",
            "Currency: USD",
            "Contact: orders@harbor-hardware.example",
        ],
        {"vendor": "HARBOR HARDWARE", "invoice_number": None, "po_number": "PO-2026-0502", "document_date": "2026-04-01", "subtotal": "231.48", "tax": "18.52", "total": "250.00", "currency": "USD"},
    ),
    (
        "inv-1001.pdf",
        "invoice",
        [
            "NORTHWIND PAPER CO.",
            "42 Foundry Lane, Portland, OR 97205",
            "billing@northwind-paper.example  |  (555) 010-0142",
            "INVOICE",
            "Invoice No: INV-2026-1001",
            "Invoice Date: 2026-04-02",
            "Purchase Order: PO-2026-0501",
            "Bill To: Cascade Coffee Roasters",
            "Kraft mailers 10x13   20 x 25.00   500.00",
            "Subtotal: 500.00",
            "Tax: 40.00",
            "Total: 540.00",
            "Currency: USD",
            "Remit to: billing@northwind-paper.example",
        ],
        {"vendor": "NORTHWIND PAPER CO.", "invoice_number": "INV-2026-1001", "po_number": "PO-2026-0501", "document_date": "2026-04-02", "subtotal": "500.00", "tax": "40.00", "total": "540.00", "currency": "USD"},
    ),
    (
        "inv-1002.pdf",
        "invoice",
        [
            "HARBOR HARDWARE",
            "128 Dockside Ave, Bellingham, WA",
            "billing@harbor-hardware.example  |  (555) 010-0199",
            "INVOICE",
            "Invoice No: INV-2026-1002",
            "Invoice Date: 2026-04-04",
            "Purchase Order: PO-2026-0502",
            "Bill To: Cascade Coffee Roasters",
            "Brass fittings   13 x 20.00   260.00",
            "Subtotal: 240.00",
            "Tax: 20.00",
            "Total: 260.00",
            "Currency: USD",
            "Remit to: billing@harbor-hardware.example",
        ],
        {"vendor": "HARBOR HARDWARE", "invoice_number": "INV-2026-1002", "po_number": "PO-2026-0502", "document_date": "2026-04-04", "subtotal": "240.00", "tax": "20.00", "total": "260.00", "currency": "USD"},
    ),
    (
        "inv-1003.pdf",
        "invoice",
        [
            "CASCADE COFFEE ROASTERS",
            "77 Alder Street, Portland, OR 97209",
            "billing@cascade-coffee.example",
            "INVOICE",
            "Invoice No: INV-2026-1003",
            "Invoice Date: 2026-04-05",
            "Bill To: Harbor Hardware",
            "Event coffee service   1 x 120.00   120.00",
            "Subtotal: 120.00",
            "Tax: 9.60",
            "Total: 129.60",
            "Currency: USD",
            "Remit to: billing@cascade-coffee.example",
        ],
        {"vendor": "CASCADE COFFEE ROASTERS", "invoice_number": "INV-2026-1003", "po_number": None, "document_date": "2026-04-05", "subtotal": "120.00", "tax": "9.60", "total": "129.60", "currency": "USD"},
    ),
]

FRESH_DOCS = [
    (
        "po-0601.pdf",
        "purchase_order",
        [
            "OAKRIDGE PAPER CO.",
            "18 Mill Road, Asheville, NC",
            "orders@oakridge-paper.example",
            "PURCHASE ORDER",
            "PO Number: PO-2026-0601",
            "Order Date: 2026-04-12",
            "Ship To: Cascade Coffee Roasters",
            "Copy paper cases   30 x 10.00   300.00",
            "Subtotal: 300.00",
            "Tax: 24.00",
            "Total: 324.00",
            "Currency: USD",
            "Contact: orders@oakridge-paper.example",
        ],
        {"vendor": "OAKRIDGE PAPER CO.", "invoice_number": None, "po_number": "PO-2026-0601", "document_date": "2026-04-12", "subtotal": "300.00", "tax": "24.00", "total": "324.00", "currency": "USD"},
    ),
    (
        "inv-3001.pdf",
        "invoice",
        [
            "OAKRIDGE PAPER CO.",
            "18 Mill Road, Asheville, NC",
            "billing@oakridge-paper.example  |  (555) 010-0333",
            "INVOICE",
            "Invoice No: INV-2026-3001",
            "Invoice Date: 2026-04-20",
            "Purchase Order: PO-2026-0601",
            "Bill To: Cascade Coffee Roasters",
            "Copy paper cases   30 x 10.00   300.00",
            "Subtotal: 300.00",
            "Tax: 24.00",
            "Total: 324.00",
            "Currency: USD",
            "Remit to: billing@oakridge-paper.example",
        ],
        {"vendor": "OAKRIDGE PAPER CO.", "invoice_number": "INV-2026-3001", "po_number": "PO-2026-0601", "document_date": "2026-04-20", "subtotal": "300.00", "tax": "24.00", "total": "324.00", "currency": "USD"},
    ),
]

SCAN_LINES = [
    ("ORCHARD TIN WORKS", 22, True),
    ("18 Foundry Yard, Portland, OR", 13, False),
    ("billing@orchard-tin.example  |  (555) 010-0204", 13, False),
    ("", 10, False),
    ("INVOICE", 26, True),
    ("Invoice No: INV-2026-2001", 15, True),
    ("Invoice Date: 2026-04-11", 14, False),
    ("Purchase Order: PO-2026-0901", 14, False),
    ("Bill To: Cascade Coffee Roasters", 14, False),
    ("Tin canister set   2 x 50.00   100.00", 13, False),
    ("Subtotal: 100.00", 15, True),
    ("Tax: 8.00", 15, False),
    ("Total: 108.00", 15, True),
    ("Currency: USD", 14, False),
    ("Remit to: billing@orchard-tin.example", 13, False),
]


def main() -> None:
    for d in (AP, SCAN, FRESH):
        d.mkdir(parents=True, exist_ok=True)
    # AP packet
    ap_docs = []
    for filename, category, lines, fields in AP_DOCS:
        make_pdf(AP / filename, lines)
        ap_docs.append({"name": filename, "format": "pdf", "mime": "application/pdf", "category": category, "fields": fields})
    write_ground_truth(
        AP / "ground_truth.json",
        {
            "fixtureId": "ap-2026-q2",
            "label": "Synthetic accounts payable packet — Spring/Q2 2026",
            "synthetic": True,
            "notice": "All vendors, emails (.example), phones (555) and invoice/PO numbers are synthetic test data.",
            "documents": ap_docs,
            "reconciliation": {
                "settings": {"toleranceCents": 200, "dateWindowDays": 30, "allowSplitPo": True},
                "expectedRows": [
                    {"invoice_number": "INV-2026-1001", "po_number": "PO-2026-0501", "amount_cents": 54000, "status": "MATCHED", "status_code": 0},
                    {"invoice_number": "INV-2026-1002", "po_number": "PO-2026-0502", "amount_cents": 26000, "status": "VARIANCE_FLAG", "status_code": 5},
                    {"invoice_number": "INV-2026-1003", "po_number": "", "amount_cents": 12960, "status": "UNMATCHED", "status_code": 4},
                ],
                "expectedCounts": {"cntExact": 1, "cntVarOk": 0, "cntVarFlag": 1, "cntSplit": 0, "cntDup": 0, "cntUnmatched": 1, "cntDateFlag": 0, "processed": 3, "totalInvoiceCents": 92960},
                "expectedExceptionInvoices": ["INV-2026-1002", "INV-2026-1003"],
                "expectedExceptions": 2,
            },
            "sql": {
                "expectedRowCount": 3,
                "expectedTotalInvoiceCents": 92960,
                "expectedVendorTotals": {"northwind paper": 54000, "harbor hardware": 26000, "cascade coffee roasters": 12960},
            },
        },
    )
    # Scan invoice fixture
    make_scan_png(SCAN / "scan-invoice.png", SCAN_LINES)
    write_ground_truth(
        SCAN / "ground_truth.json",
        {
            "fixtureId": "scan-invoice",
            "label": "Synthetic scanned invoice for Pixel Foundry + Paper Signal OCR",
            "synthetic": True,
            "documents": [
                {
                    "name": "scan-invoice.png",
                    "format": "png",
                    "mime": "image/png",
                    "category": "invoice",
                    "fields": {"vendor": "ORCHARD TIN WORKS", "invoice_number": "INV-2026-2001", "po_number": "PO-2026-0901", "document_date": "2026-04-11", "subtotal": "100.00", "tax": "8.00", "total": "108.00", "currency": "USD"},
                }
            ],
        },
    )
    # Fresh replay packet
    fresh_docs = []
    for filename, category, lines, fields in FRESH_DOCS:
        make_pdf(FRESH / filename, lines)
        fresh_docs.append({"name": filename, "format": "pdf", "mime": "application/pdf", "category": category, "fields": fields})
    write_ground_truth(
        FRESH / "ground_truth.json",
        {
            "fixtureId": "fresh-2026-q3",
            "label": "Synthetic fresh replay packet — Q3 2026",
            "synthetic": True,
            "documents": fresh_docs,
            "reconciliation": {
                "expectedRows": [{"invoice_number": "INV-2026-3001", "po_number": "PO-2026-0601", "amount_cents": 32400, "status": "MATCHED", "status_code": 0}],
                "expectedCounts": {"cntExact": 1, "cntVarOk": 0, "cntVarFlag": 0, "cntSplit": 0, "cntDup": 0, "cntUnmatched": 0, "cntDateFlag": 0, "processed": 1, "totalInvoiceCents": 32400},
                "expectedExceptionInvoices": [],
                "expectedExceptions": 0,
            },
            "sql": {"expectedRowCount": 1, "expectedTotalInvoiceCents": 32400, "expectedVendorTotals": {"oakridge paper": 32400}},
        },
    )
    print(f"Wrote Flow Foundry fixtures: AP={len(AP_DOCS)} fresh={len(FRESH_DOCS)} scan=1 under {DEMO}")


if __name__ == "__main__":
    main()
