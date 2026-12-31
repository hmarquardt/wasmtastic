#!/usr/bin/env python3
"""Generate a tiny synthetic WGS84 point Shapefile fixture (SHP/SHX/DBF/PRJ/CPG)
for TerraScope's manual and automated Shapefile ingestion tests. No external
GIS libraries required; the format is written directly and deterministically.
"""
from __future__ import annotations

import struct
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "experiments" / "terrascope" / "demo" / "edge-cases" / "shapefile"

FEATURES = [
    {"id": "SH-1", "name": "Survey Point North", "value": 12, "lon": -122.66, "lat": 45.51},
    {"id": "SH-2", "name": "Survey Point East", "value": 7, "lon": -122.59, "lat": 45.49},
    {"id": "SH-3", "name": "Survey Point South", "value": 19, "lon": -122.70, "lat": 45.44},
]
FIELDS = [("id", "C", 8, 0), ("name", "C", 24, 0), ("value", "N", 6, 0)]


def make_header(file_length_words: int, bbox: tuple[float, float, float, float]) -> bytes:
    header = bytearray(100)
    struct.pack_into(">i", header, 0, 9994)
    struct.pack_into(">i", header, 24, file_length_words)
    struct.pack_into("<i", header, 28, 1000)
    struct.pack_into("<i", header, 32, 1)  # Point
    struct.pack_into("<4d", header, 36, *bbox)
    return bytes(header)


def write_shapefile() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    xs = [f["lon"] for f in FEATURES]
    ys = [f["lat"] for f in FEATURES]
    bbox = (min(xs), min(ys), max(xs), max(ys))

    records = []
    for f in FEATURES:
        content = struct.pack("<i2d", 1, f["lon"], f["lat"])
        records.append(content)
    total_content_bytes = sum(8 + len(c) for c in records)
    shp_len_words = (100 + total_content_bytes) // 2

    shp = bytearray(make_header(shp_len_words, bbox))
    shx = bytearray(make_header(50 + len(records) * 4, bbox))
    offset_words = 50
    for i, content in enumerate(records, start=1):
        shp += struct.pack(">2i", i, len(content) // 2) + content
        shx += struct.pack(">2i", offset_words, len(content) // 2)
        offset_words += (8 + len(content)) // 2
    (OUT / "sites.shp").write_bytes(bytes(shp))
    (OUT / "sites.shx").write_bytes(bytes(shx))

    # dBASE III .dbf
    num_records = len(FEATURES)
    header_len = 32 + 32 * len(FIELDS) + 1
    record_len = 1 + sum(length for _, _, length, _ in FIELDS)
    dbf = bytearray(32)
    dbf[0] = 0x03
    dbf[1:4] = bytes([126, 12, 31])  # deterministic last-update date (2026-12-31)
    struct.pack_into("<I", dbf, 4, num_records)
    struct.pack_into("<H", dbf, 8, header_len)
    struct.pack_into("<H", dbf, 10, record_len)
    for name, ftype, length, decimals in FIELDS:
        desc = bytearray(32)
        encoded = name.encode("ascii")[:10]
        desc[: len(encoded)] = encoded
        desc[11] = ord(ftype)
        desc[16] = length
        desc[17] = decimals
        dbf += desc
    dbf += b"\x0d"
    for f in FEATURES:
        row = bytearray(b" ")
        row += str(f["id"]).encode("ascii")[:8].ljust(8, b" ")
        row += str(f["name"]).encode("ascii")[:24].ljust(24, b" ")
        row += str(f["value"]).rjust(6, " ").encode("ascii")
        assert len(row) == record_len
        dbf += row
    dbf += b"\x1a"
    (OUT / "sites.dbf").write_bytes(bytes(dbf))

    (OUT / "sites.prj").write_text(
        'GEOGCS["WGS 84",DATUM["WGS_1984",SPHEROID["WGS 84",6378137,298.257223563]],'
        'PRIMEM["Greenwich",0],UNIT["degree",0.0174532925199433]]\n',
        encoding="ascii",
    )
    (OUT / "sites.cpg").write_text("UTF-8\n", encoding="ascii")
    print(f"Wrote synthetic Shapefile fixture to {OUT} ({len(FEATURES)} points, EPSG:4326)")


if __name__ == "__main__":
    write_shapefile()
