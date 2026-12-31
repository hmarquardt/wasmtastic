#!/usr/bin/env python3
"""Train and export Paper Signal's small synthetic document text classifier.

Model: multinomial logistic regression over a hashed bag-of-words + structural
features vector (108 dims), trained on programmatically generated synthetic
document text. Exported to ONNX (MatMul -> Add -> Softmax) for local ORT Web
inference. Weights are project source (MITNC-1.0), not third-party weights.
"""
from __future__ import annotations

import hashlib
import json
import math
import pathlib
import random

import numpy as np
import onnx
from onnx import TensorProto, helper, numpy_helper

ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "papersignal" / "models"
OUT.mkdir(parents=True, exist_ok=True)
LABELS = ["invoice", "purchase_order", "receipt", "statement", "general_document"]
TOKEN_BUCKETS = 96
EXTRA_FEATURES = 12
FEATURE_DIM = TOKEN_BUCKETS + EXTRA_FEATURES
FEATURE_VERSION = "papersignal-text-features/1"

VENDORS = ["NORTHWIND PAPER CO.", "CEDAR & LOOM SUPPLY", "HARBOR HARDWARE", "BLUEBIRD BOOKS", "SUMMIT OFFICE DEPOT",
           "ASTER OFFICE SERVICES", "ORCHARD TIN WORKS", "JUNIPER PRINT HOUSE", "CASCADE COFFEE ROASTERS",
           "WILLOW CREEK INTERIORS", "ALDER & SONS", "MAPLE LEAF TRADING"]
ITEMS = ["Kraft mailers 10x13", "Recycled cups 12oz", "Linen fabric roll", "Oak dowels", "Garden hose 25ft",
         "Brass fittings", "Ergonomic chairs", "Desk lamps", "Notebook set", "Fountain pen", "Paper stock",
         "Tin canister set", "Paint supplies", "Brushes", "Letterpress cards", "Design retainer", "Printer toner",
         "Coffee beans 5kg", "Shipping labels", "Packing tape"]


def fnv1a(text: str) -> int:
    h = 2166136261
    for ch in text:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


def extract_features(text: str) -> np.ndarray:
    import re
    vec = np.zeros(FEATURE_DIM, dtype=np.float32)
    low = text.lower()
    tokens = re.findall(r"[a-z0-9]+", low)
    counts = {}
    for tok in tokens:
        b = fnv1a(tok) % TOKEN_BUCKETS
        counts[b] = counts.get(b, 0) + 1
    for b, c in counts.items():
        vec[b] = math.log1p(c)
    lines = [ln for ln in text.splitlines() if ln.strip()]
    line_count = max(1, len(lines))
    total_chars = max(1, len(text))
    digits = sum(ch.isdigit() for ch in text)
    letters = sum(ch.isalpha() for ch in text)
    upper = sum(ch.isupper() for ch in text)
    money = len(re.findall(r"\d[\d,]*\.\d{2}", text))
    colon_lines = sum(1 for ln in lines if ":" in ln)
    extra = [
        min(3.0, len(text) / 1000.0),
        min(3.0, line_count / 20.0),
        digits / total_chars * 5.0,
        min(3.0, money / 5.0),
        colon_lines / line_count,
        upper / max(1, letters),
        1.0 if re.search(r"[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}", text) else 0.0,
        1.0 if re.search(r"\b20\d{2}-\d{2}-\d{2}\b", text) else 0.0,
        1.0 if "invoice" in tokens else 0.0,
        1.0 if "purchase order" in low else 0.0,
        1.0 if "receipt" in tokens else 0.0,
        1.0 if "statement" in tokens else 0.0,
    ]
    vec[TOKEN_BUCKETS:] = np.array(extra, dtype=np.float32)
    return vec


def gen_invoice(r):
    vendor = r.choice(VENDORS)
    inv = f"INV-2026-{r.randint(1000,9999)}"
    date = f"2026-{r.randint(1,12):02d}-{r.randint(1,28):02d}"
    sub = round(r.uniform(50, 3000), 2); tax = round(sub * r.choice([0.05, 0.08, 0.10]), 2); total = round(sub + tax, 2)
    lines = [vendor, f"{r.randint(10,999)} {r.choice(['Foundry Lane','Market St','Harbor Road','Weaver Road','Dockside Ave'])}, {r.choice(['Portland, OR','Asheville, NC','Bellingham, WA','Austin, TX'])}",
             f"billing@{vendor.split()[0].lower()}.example", "", r.choice(["INVOICE", "TAX INVOICE", "INVOICE / BILL"]), f"Invoice No: {inv}",
             f"Invoice Date: {date}"]
    if r.random() < 0.4:
        lines.append(f"Purchase Order: PO-2026-{r.randint(1000,9999)}")
    lines += [f"Bill To: {r.choice(VENDORS)}", ""]
    for _ in range(r.randint(1, 3)):
        q = r.randint(1, 50); unit = round(r.uniform(5, 120), 2)
        lines.append(f"{r.choice(ITEMS)}   {q} x {unit:.2f}   {q*unit:.2f}")
    roll = r.random()
    if roll < 0.12:
        # Sparse invoice with item amounts but no printed totals.
        lines += ["", f"{r.choice(ITEMS)}   {sub:.2f}", f"{r.choice(ITEMS)}   {tax:.2f}", "", "Currency: USD"]
    elif roll < 0.28:
        # Incomplete or conflicting financial totals are still invoices.
        lines += ["", f"Subtotal: {sub:.2f}", "Currency: USD"]
    elif roll < 0.45:
        lines += ["", f"Subtotal: {sub:.2f}", f"Tax: {tax:.2f}", f"Total: {round(sub + tax + r.uniform(10, 60), 2):.2f}", "Currency: USD"]
    else:
        lines += ["", f"Subtotal: {sub:.2f}", f"Tax: {tax:.2f}", f"Total: {total:.2f}", "Currency: USD"]
    lines += [f"Tax ID: {r.randint(10,99)}-{r.randint(1000000,9999999)}",
              r.choice(["Thank you for your business.", "Please pay within 30 days.", "Questions? Contact accounts.", "Payment due upon receipt."])]
    return "\n".join(lines)


def gen_po(r):
    vendor = r.choice(VENDORS)
    po = f"PO-2026-{r.randint(1000,9999)}"
    date = f"2026-{r.randint(1,12):02d}-{r.randint(1,28):02d}"
    sub = round(r.uniform(80, 2500), 2); tax = round(sub * 0.08, 2); total = round(sub + tax, 2)
    lines = [vendor, f"{r.randint(10,999)} {r.choice(['Weaver Road','Industrial Way','Cedar Ave','Market Street'])}, {r.choice(['Asheville, NC','Portland, OR','Austin, TX'])}",
             f"orders@{vendor.split()[0].lower()}.example", "", r.choice(["PURCHASE ORDER", "PURCHASE ORDER (PO)", "ORDER FORM / PURCHASE ORDER"]),
             f"PO Number: {po}", f"Order Date: {date}", f"Ship To: {r.choice(VENDORS)}", ""]
    for _ in range(r.randint(1, 3)):
        q = r.randint(1, 60); unit = round(r.uniform(3, 90), 2)
        lines.append(f"{r.choice(ITEMS)}   {q} x {unit:.2f}   {q*unit:.2f}")
    lines += ["", f"Subtotal: {sub:.2f}", f"Tax: {tax:.2f}", f"Total: {total:.2f}", "Currency: USD",
              r.choice(["Authorized by: Purchasing", "Please confirm delivery date.", "Ship complete. No backorders."])]
    return "\n".join(lines)


def gen_receipt(r):
    vendor = r.choice(VENDORS)
    rid = f"R-{r.randint(10000,99999)}"
    date = f"2026-{r.randint(1,12):02d}-{r.randint(1,28):02d}"
    sub = round(r.uniform(10, 300), 2); tax = round(sub * 0.08, 2); total = round(sub + tax, 2)
    lines = [vendor, f"{r.randint(10,999)} {r.choice(['Dockside Ave','Main Street','Oak Lane'])}, {r.choice(['Bellingham, WA','Portland, OR','Austin, TX'])}",
             f"store@{vendor.split()[0].lower()}.example", "", r.choice(["RECEIPT", "SALES RECEIPT", "CASH RECEIPT"]), f"Receipt No: {rid}",
             f"Date: {date}", f"Cashier: {r.choice(['Dana','Alex','Sam','Maya'])}", ""]
    for _ in range(r.randint(1, 3)):
        q = r.randint(1, 4); unit = round(r.uniform(3, 40), 2)
        lines.append(f"{r.choice(ITEMS)}   {q} x {unit:.2f}   {q*unit:.2f}")
    lines += ["", f"Subtotal: {sub:.2f}", f"Tax: {tax:.2f}", f"Total: {total:.2f}", "Currency: USD",
              r.choice(["Paid with card 4111 1111 1111 1111", "Paid cash. Thank you!", "Card approved. No refunds."])]
    return "\n".join(lines)


def gen_statement(r):
    vendor = r.choice(VENDORS)
    sid = f"ST-2026-{r.randint(1000,9999)}"
    date = f"2026-{r.randint(1,12):02d}-{r.randint(1,28):02d}"
    bal = round(r.uniform(100, 2000), 2)
    lines = [vendor, r.choice(["MONTHLY ACCOUNT STATEMENT", "ACCOUNT STATEMENT", "STATEMENT OF ACCOUNT"]),
             f"Statement No: {sid}", f"Statement Date: {date}", f"Customer: {r.choice(VENDORS)}",
             f"Invoice reference: INV-2026-{r.randint(1000,9999)}", f"Opening balance: {bal:.2f}", "Payments: 0.00",
             f"Closing balance: {bal:.2f}", f"Subtotal: {bal:.2f}", "Tax: 0.00", f"Total: {bal:.2f}", "Currency: USD",
             f"Billing: accounts@{vendor.split()[0].lower()}.example"]
    return "\n".join(lines)


def gen_general(r):
    vendor = r.choice(VENDORS)
    date = f"2026-{r.randint(1,12):02d}-{r.randint(1,28):02d}"
    subject = r.choice(["Office closure notice", "Roastery maintenance window", "Team meeting notes", "Delivery schedule update", "New opening hours"])
    body = r.choice([
        "The office will close early on Friday for scheduled maintenance. Please update your calendars.",
        "Please review the attached schedule and share any conflicts before Thursday afternoon.",
        "Our team will be unavailable during the morning while we reorganize the archive room.",
        "Reminder: submit timesheets before the end of the month. Contact operations with questions.",
    ])
    lines = [vendor, r.choice(["INTERNAL MEMO", "TEAM NOTICE", "ANNOUNCEMENT", "MEETING NOTES"]), f"Date: {date}", f"Subject: {subject}", "",
             "Team,", body, "Please reach out if you have questions.", f"Contact: ops@{vendor.split()[0].lower()}.example", "Thank you,", "Operations"]
    return "\n".join(lines)


GENERATORS = {"invoice": gen_invoice, "purchase_order": gen_po, "receipt": gen_receipt, "statement": gen_statement, "general_document": gen_general}


def main():
    rng = random.Random(20260606)
    xs, ys = [], []
    per_class = 420
    for label_i, label in enumerate(LABELS):
        for _ in range(per_class):
            text = GENERATORS[label](rng)
            xs.append(extract_features(text))
            ys.append(label_i)
    X = np.stack(xs).astype(np.float32)
    y = np.array(ys, dtype=np.int64)
    idx = np.arange(len(y))
    rng.shuffle(idx)
    X, y = X[idx], y[idx]
    split = int(len(y) * 0.8)
    Xtr, ytr, Xva, yva = X[:split], y[:split], X[split:], y[split:]
    # Standardize for stable GD; bake normalization into the ONNX weights/bias later.
    mean = Xtr.mean(axis=0, keepdims=True).astype(np.float32)
    std = (Xtr.std(axis=0, keepdims=True) + 1e-5).astype(np.float32)
    Xn = (Xtr - mean) / std
    Xvn = (Xva - mean) / std
    W = np.zeros((FEATURE_DIM, len(LABELS)), dtype=np.float32)
    b = np.zeros(len(LABELS), dtype=np.float32)
    lr = 0.12
    reg = 1e-4
    for epoch in range(420):
        logits = Xn @ W + b
        logits -= logits.max(axis=1, keepdims=True)
        exp = np.exp(logits)
        probs = exp / exp.sum(axis=1, keepdims=True)
        probs[np.arange(len(ytr)), ytr] -= 1.0
        gradW = Xn.T @ probs / len(ytr) + reg * W
        gradb = probs.mean(axis=0)
        W -= lr * gradW
        b -= lr * gradb
    logits = Xvn @ W + b
    pred = logits.argmax(axis=1)
    acc = float((pred == yva).mean())
    # Bake standardization into raw-feature affine layer: W_raw = W/std ; b_raw = b - sum(W*mean/std)
    W_raw = (W / std.T).astype(np.float32)
    b_raw = (b - (W * (mean.T / std.T)).sum(axis=0)).astype(np.float32)
    # ONNX graph: features [N,108] -> MatMul(W_raw^T) -> Add(b_raw) -> Softmax(axis=1)
    inp = helper.make_tensor_value_info("features", TensorProto.FLOAT, ["N", FEATURE_DIM])
    out = helper.make_tensor_value_info("probabilities", TensorProto.FLOAT, ["N", len(LABELS)])
    Wt = numpy_helper.from_array(W_raw.astype(np.float32), name="W")
    bt = numpy_helper.from_array(b_raw.astype(np.float32), name="b")
    nodes = [
        helper.make_node("MatMul", ["features", "W"], ["logits"]),
        helper.make_node("Add", ["logits", "b"], ["scores"]),
        helper.make_node("Softmax", ["scores"], ["probabilities"], axis=1),
    ]
    graph = helper.make_graph(nodes, "papersignal_text_classifier", [inp], [out], initializer=[Wt, bt])
    model = helper.make_model(graph, producer_name="Paper Signal synthetic classifier trainer", opset_imports=[helper.make_opsetid("", 13)])
    model.ir_version = 8
    onnx.checker.check_model(model)
    onnx.save(model, OUT / "text_classifier.onnx")
    weights = W_raw.tobytes() + b_raw.tobytes()
    meta = {
        "model": "papersignal_text_classifier",
        "version": "0.1.0",
        "license": "MITNC-1.0 (project-trained weights; synthetic training data only)",
        "labels": LABELS,
        "featureVersion": FEATURE_VERSION,
        "featureDim": FEATURE_DIM,
        "tokenBuckets": TOKEN_BUCKETS,
        "extraFeatures": EXTRA_FEATURES,
        "trainingSamples": len(y),
        "validationSamples": len(yva),
        "validationAccuracy": round(acc, 4),
        "description": "Multinomial logistic regression exported to ONNX; trained on generated synthetic document text for invoice / purchase_order / receipt / statement / general_document classification.",
        "weightsSha256": hashlib.sha256(weights).hexdigest(),
        "onnxSha256": hashlib.sha256((OUT / "text_classifier.onnx").read_bytes()).hexdigest(),
        "onnxBytes": (OUT / "text_classifier.onnx").stat().st_size,
    }
    (OUT / "text_classifier.meta.json").write_text(json.dumps(meta, indent=2) + "\n", encoding="utf-8")
    print(json.dumps(meta, indent=2))


if __name__ == "__main__":
    main()
