#!/usr/bin/env python3
"""Generate deterministic synthetic WT-008 TerraScope fixtures + ground truth.

All places, customers, species observations and coordinates are synthetic
fictional test data. Expected spatial results are computed here with an
independent ray-casting / segment-distance implementation (not the browser
DuckDB Spatial engine) so the demo and shellless spatial tests share independent
ground truth. Coordinates are intentionally in a small fictional region around
the Pacific Northwest; no real-world conclusions should be drawn.
"""
from __future__ import annotations

import csv
import hashlib
import json
import math
import pathlib

ROOT = pathlib.Path(__file__).resolve().parent.parent
DEMO = ROOT / "experiments" / "terrascope" / "demo"
R_EARTH = 6371008.8


def write_json(path: pathlib.Path, data) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, indent=2) + "\n", encoding="utf-8")


def write_csv(path: pathlib.Path, headers: list[str], rows: list[dict]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with path.open("w", newline="", encoding="utf-8") as fh:
        w = csv.DictWriter(fh, fieldnames=headers)
        w.writeheader()
        for r in rows:
            w.writerow({h: r.get(h, "") for h in headers})


def feature_collection(features: list[dict]) -> dict:
    return {"type": "FeatureCollection", "features": features}


def poly_feature(props: dict, ring: list[list[float]]) -> dict:
    return {"type": "Feature", "properties": props, "geometry": {"type": "Polygon", "coordinates": [ring]}}


def line_feature(props: dict, coords: list[list[float]]) -> dict:
    return {"type": "Feature", "properties": props, "geometry": {"type": "LineString", "coordinates": coords}}


def point_in_ring(lon: float, lat: float, ring: list[list[float]]) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, yi = ring[i][0], ring[i][1]
        xj, yj = ring[j][0], ring[j][1]
        if ((yi > lat) != (yj > lat)) and (lon < (xj - xi) * (lat - yi) / (yj - yi) + xi):
            inside = not inside
        j = i
    return inside


def hatch_poly(w: float, e: float, s: float, n: float, cut: float = 0.0) -> list[list[float]]:
    # Closed anticlockwise-ish ring; optional chamfer at NW corner for readable maps.
    if cut:
        ring = [[w + cut, n], [e, n], [e, s], [w, s], [w, n - cut], [w + cut, n]]
    else:
        ring = [[w, s], [e, s], [e, n], [w, n], [w, s]]
    return [[round(x, 6), round(y, 6)] for x, y in ring]


def polygon_area_sq_km(ring: list[list[float]]) -> float:
    # Spherical excess / Chamberlain-Duquette style independent estimate for small rings.
    lat0 = sum(p[1] for p in ring) / len(ring)
    coslat = math.cos(math.radians(lat0))
    total = 0.0
    for i in range(len(ring) - 1):
        x1, y1 = ring[i]
        x2, y2 = ring[i + 1]
        total += (x2 - x1) * (y2 + y1)
    sq_deg = abs(total) / 2.0
    km_per_deg_lat = 111.195
    km_per_deg_lon = 111.195 * coslat
    return sq_deg * km_per_deg_lat * km_per_deg_lon


def haversine_m(a: tuple[float, float], b: tuple[float, float]) -> float:
    lon1, lat1 = map(math.radians, a)
    lon2, lat2 = map(math.radians, b)
    dlon = lon2 - lon1
    dlat = lat2 - lat1
    h = math.sin(dlat / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * R_EARTH * math.asin(min(1.0, math.sqrt(h)))


def point_segment_distance_m(p: tuple[float, float], a: tuple[float, float], b: tuple[float, float]) -> float:
    # Independent local equirectangular projection in meters around p.
    coslat = math.cos(math.radians(p[1]))
    def xy(q):
        return ((q[0] - p[0]) * math.radians(1) * R_EARTH * coslat, (q[1] - p[1]) * math.radians(1) * R_EARTH)
    ax, ay = xy(a); bx, by = xy(b)
    dx, dy = bx - ax, by - ay
    denom = dx * dx + dy * dy
    if denom == 0:
        return math.hypot(ax, ay)
    t = max(0.0, min(1.0, -(ax * dx + ay * dy) / denom))
    return math.hypot(ax + t * dx, ay + t * dy)


def point_to_line_distance_m(p, coords) -> float:
    return min(point_segment_distance_m(p, (coords[i][0], coords[i][1]), (coords[i + 1][0], coords[i + 1][1])) for i in range(len(coords) - 1))


def main() -> None:
    # ---------------- Service territory coverage ----------------
    st = DEMO / "service-territory"
    zones = [
        {"zone_id": "T-NORTH", "zone_name": "North District", "depot": "Alder Depot", "capacity": 12,
         "ring": hatch_poly(-122.80, -122.60, 45.50, 45.60, 0.02)},
        {"zone_id": "T-SOUTH", "zone_name": "South District", "depot": "Mill Depot", "capacity": 10,
         "ring": hatch_poly(-122.80, -122.60, 45.33, 45.43, 0.015)},
        {"zone_id": "T-EAST", "zone_name": "East District", "depot": "Quarry Depot", "capacity": 12,
         "ring": hatch_poly(-122.58, -122.42, 45.40, 45.56, 0.02)},
        {"zone_id": "T-WEST", "zone_name": "West District", "depot": "Harbor Depot", "capacity": 10,
         "ring": hatch_poly(-123.00, -122.82, 45.38, 45.52, 0.02)},
    ]
    zone_features = [poly_feature({k: z[k] for k in ("zone_id", "zone_name", "depot", "capacity")}, z["ring"]) for z in zones]
    write_json(st / "territories.geojson", feature_collection(zone_features))

    customer_coords = [
        ("C-001", "Alder & Co.", "retail", 420, -122.72, 45.545),
        ("C-002", "Birch Bistro", "hospitality", 310, -122.66, 45.575),
        ("C-003", "Cedar Clinic", "services", 520, -122.69, 45.515),
        ("C-004", "Dockside Deli", "hospitality", 280, -122.76, 45.555),
        ("C-005", "Elm Street Books", "retail", 190, -122.63, 45.535),
        ("C-006", "Fern & Frame", "retail", 240, -122.73, 45.365),
        ("C-007", "Grove Grocers", "retail", 680, -122.67, 45.395),
        ("C-008", "Harbor Hotel", "hospitality", 790, -122.75, 45.405),
        ("C-009", "Ivy Interiors", "services", 350, -122.63, 45.415),
        ("C-010", "Juniper Cafe", "hospitality", 260, -122.70, 45.35),
        ("C-011", "Kestrel Legal", "services", 450, -122.46, 45.445),
        ("C-012", "Larch Lumber", "industrial", 830, -122.50, 45.50),
        ("C-013", "Moss Movers", "services", 380, -122.48, 45.535),
        ("C-014", "Nettle Nursery", "retail", 290, -122.55, 45.415),
        ("C-015", "Orchard Ovens", "hospitality", 540, -122.53, 45.475),
        ("C-016", "Pine Pharmacy", "services", 610, -122.52, 45.545),
        ("C-017", "Quarry Fitness", "services", 330, -122.45, 45.42),
        ("C-018", "Ridge Roasters", "hospitality", 470, -122.47, 45.515),
        ("C-019", "Sage Salon", "services", 220, -122.96, 45.405),
        ("C-020", "Thistle Toys", "retail", 310, -122.90, 45.44),
        ("C-021", "Umber Upholstery", "industrial", 560, -122.94, 45.48),
        ("C-022", "Vale Vet", "services", 490, -122.88, 45.505),
        ("C-023", "Willow Works", "industrial", 640, -122.84, 45.425),
        ("C-024", "Gap Corner Store", "retail", 150, -122.70, 45.465),  # central gap -> unmatched
        ("C-025", "Gap Workshop", "industrial", 275, -122.68, 45.445),  # central gap -> unmatched
        ("C-026", "East Gap Kiosk", "retail", 120, -122.61, 45.385),    # south of East -> unmatched
    ]
    customers = [{"customer_id": cid, "name": name, "segment": seg, "monthly_value": val, "lat": lat, "lon": lon} for cid, name, seg, val, lon, lat in customer_coords]
    write_csv(st / "customers.csv", ["customer_id", "name", "segment", "monthly_value", "lat", "lon"], customers)
    st_expected = {}
    st_totals = {z["zone_id"]: {"zone_name": z["zone_name"], "count": 0, "total_value": 0} for z in zones}
    for c in customers:
        hit = None
        for z in zones:
            if point_in_ring(c["lon"], c["lat"], z["ring"]):
                hit = z["zone_id"]
                break
        st_expected[c["customer_id"]] = hit
        if hit:
            st_totals[hit]["count"] += 1
            st_totals[hit]["total_value"] += c["monthly_value"]
    write_json(st / "ground_truth.json", {
        "fixtureId": "service-territory",
        "label": "Synthetic service territory coverage",
        "synthetic": True,
        "notice": "Fictional region, customers and coordinates for demonstration only; no real customers or actual service areas.",
        "operation": "classify-points",
        "points": "customers.csv",
        "zones": "territories.geojson",
        "valueField": "monthly_value",
        "expectedAssignments": st_expected,
        "expectedZoneTotals": st_totals,
        "expectedUnmatched": [cid for cid, z in st_expected.items() if z is None],
        "expectedMatchedCount": sum(1 for z in st_expected.values() if z),
    })

    # ---------------- Delivery-zone demand ----------------
    dd = DEMO / "delivery-demand"
    write_json(dd / "territories.geojson", feature_collection(zone_features))
    order_coords = [
        ("ORD-101", "North", 96, -122.73, 45.56), ("ORD-102", "North", 140, -122.64, 45.585),
        ("ORD-103", "North", 72, -122.67, 45.52), ("ORD-104", "North", 55, -122.77, 45.54),
        ("ORD-105", "North", 210, -122.62, 45.56), ("ORD-106", "North", 130, -122.70, 45.575),
        ("ORD-107", "South", 88, -122.72, 45.36), ("ORD-108", "South", 165, -122.66, 45.40),
        ("ORD-109", "South", 74, -122.74, 45.415), ("ORD-110", "South", 45, -122.63, 45.35),
        ("ORD-111", "South", 190, -122.78, 45.39), ("ORD-112", "South", 110, -122.61, 45.395),
        ("ORD-113", "East", 260, -122.49, 45.45), ("ORD-114", "East", 145, -122.53, 45.515),
        ("ORD-115", "East", 98, -122.47, 45.535), ("ORD-116", "East", 320, -122.44, 45.46),
        ("ORD-117", "East", 60, -122.56, 45.42), ("ORD-118", "East", 185, -122.51, 45.48),
        ("ORD-119", "West", 130, -122.94, 45.41), ("ORD-120", "West", 90, -122.89, 45.445),
        ("ORD-121", "West", 175, -122.93, 45.485), ("ORD-122", "West", 64, -122.86, 45.505),
        ("ORD-123", "Gap", 78, -122.70, 45.455), ("ORD-124", "Gap", 52, -122.65, 45.455),
        ("ORD-125", "Gap", 44, -122.58, 45.375), ("ORD-126", "Gap", 37, -123.01, 45.46),
    ]
    orders = [{"order_id": oid, "customer_type": typ, "order_value": val, "lat": lat, "lon": lon} for oid, typ, val, lon, lat in order_coords]
    write_csv(dd / "orders.csv", ["order_id", "customer_type", "order_value", "lat", "lon"], orders)
    dd_expected = {}
    dd_totals = {z["zone_id"]: {"zone_name": z["zone_name"], "count": 0, "total_value": 0} for z in zones}
    for o in orders:
        hit = next((z["zone_id"] for z in zones if point_in_ring(o["lon"], o["lat"], z["ring"])), None)
        dd_expected[o["order_id"]] = hit
        if hit:
            dd_totals[hit]["count"] += 1
            dd_totals[hit]["total_value"] += o["order_value"]
    write_json(dd / "ground_truth.json", {
        "fixtureId": "delivery-demand",
        "label": "Synthetic delivery-zone demand",
        "synthetic": True,
        "operation": "classify-points",
        "points": "orders.csv",
        "zones": "territories.geojson",
        "valueField": "order_value",
        "expectedAssignments": dd_expected,
        "expectedZoneTotals": dd_totals,
        "expectedUnmatched": [oid for oid, z in dd_expected.items() if z is None],
        "expectedMatchedCount": sum(1 for z in dd_expected.values() if z),
    })

    # ---------------- Wildlife observations by habitat ----------------
    wh = DEMO / "wildlife-habitat"
    habitats = [
        {"habitat_id": "H-RIPARIAN", "habitat_name": "Riparian Meadow", "quality": "high",
         "ring": hatch_poly(-122.78, -122.60, 45.48, 45.59, 0.015)},
        {"habitat_id": "H-OAK", "habitat_name": "Oak Woodland", "quality": "medium",
         "ring": hatch_poly(-122.78, -122.58, 45.31, 45.42, 0.02)},
        {"habitat_id": "H-SCRUB", "habitat_name": "Mixed Scrub", "quality": "medium",
         "ring": hatch_poly(-122.55, -122.38, 45.39, 45.53, 0.02)},
    ]
    write_json(wh / "habitats.geojson", feature_collection([poly_feature({k: h[k] for k in ("habitat_id", "habitat_name", "quality")}, h["ring"]) for h in habitats]))
    species = ["synthetic warbler", "synthetic vole", "synthetic moth", "synthetic frog", "synthetic sparrow"]
    obs_coords = [
        (-122.70, 45.52), (-122.65, 45.55), (-122.72, 45.50), (-122.62, 45.53), (-122.68, 45.57),
        (-122.74, 45.56), (-122.63, 45.50), (-122.66, 45.49), (-122.71, 45.54),
        (-122.70, 45.35), (-122.66, 45.38), (-122.72, 45.40), (-122.62, 45.33), (-122.68, 45.36),
        (-122.74, 45.37), (-122.61, 45.39), (-122.65, 45.34), (-122.69, 45.40),
        (-122.48, 45.44), (-122.44, 45.48), (-122.51, 45.46), (-122.42, 45.41), (-122.46, 45.50),
        (-122.50, 45.43), (-122.41, 45.45), (-122.47, 45.47),
        (-122.70, 45.445), (-122.57, 45.36), (-122.36, 45.55),  # outside all habitats
    ]
    observations = []
    for i, (lon, lat) in enumerate(obs_coords):
        observations.append({
            "obs_id": f"OBS-{i+1:03d}",
            "species": species[i % len(species)],
            "count": (i % 4) + 1,
            "observer": f"Surveyor {(i % 3) + 1}",
            "date": f"2026-05-{(i % 20) + 1:02d}",
            "lat": lat,
            "lon": lon,
        })
    write_csv(wh / "observations.csv", ["obs_id", "species", "count", "observer", "date", "lat", "lon"], observations)
    wh_expected = {}
    wh_totals = {h["habitat_id"]: {"habitat_name": h["habitat_name"], "count": 0, "observations": 0, "individuals": 0} for h in habitats}
    for o in observations[:len(obs_coords)]:
        hit = next((h["habitat_id"] for h in habitats if point_in_ring(o["lon"], o["lat"], h["ring"])), None)
        wh_expected[o["obs_id"]] = hit
        if hit:
            wh_totals[hit]["observations"] += 1
            wh_totals[hit]["individuals"] += o["count"]
    for k in wh_totals:
        wh_totals[k]["count"] = wh_totals[k]["observations"]
    write_json(wh / "ground_truth.json", {
        "fixtureId": "wildlife-habitat",
        "label": "Synthetic wildlife observations by habitat",
        "synthetic": True,
        "notice": "Synthetic species names and fabricated observations for a scientific-computing demonstration only — not real ecological data or conclusions.",
        "operation": "classify-points",
        "points": "observations.csv",
        "zones": "habitats.geojson",
        "valueField": "count",
        "expectedAssignments": wh_expected,
        "expectedZoneTotals": wh_totals,
        "expectedUnmatched": [oid for oid, z in wh_expected.items() if z is None],
        "expectedMatchedCount": sum(1 for z in wh_expected.values() if z),
    })

    # ---------------- Waterway proximity (point-to-line) ----------------
    wp = DEMO / "waterway-proximity"
    waterways = [
        {"waterway_id": "W-ALDER", "name": "Alder Creek", "order": 2,
         "coords": [[-122.82, 45.58], [-122.73, 45.55], [-122.64, 45.51], [-122.56, 45.47], [-122.48, 45.42]]},
        {"waterway_id": "W-MILL", "name": "Mill Race", "order": 1,
         "coords": [[-122.82, 45.37], [-122.72, 45.39], [-122.62, 45.40], [-122.52, 45.41], [-122.42, 45.44]]},
        {"waterway_id": "W-SOUTH", "name": "South Fork", "order": 3,
         "coords": [[-122.95, 45.44], [-122.88, 45.46], [-122.80, 45.47], [-122.72, 45.45]]},
    ]
    write_json(wp / "waterways.geojson", feature_collection([line_feature({"waterway_id": w["waterway_id"], "name": w["name"], "order": w["order"]}, w["coords"]) for w in waterways]))
    # Use a subset of synthetic observations with points near the creeks.
    wp_obs = [
        ("OBS-001", "synthetic warbler", 2, "Surveyor 1", "2026-05-01", 45.52, -122.70),
        ("OBS-002", "synthetic vole", 1, "Surveyor 2", "2026-05-02", 45.506, -122.640),
        ("OBS-003", "synthetic frog", 4, "Surveyor 3", "2026-05-03", 45.474, -122.565),
        ("OBS-004", "synthetic moth", 3, "Surveyor 1", "2026-05-04", 45.416, -122.470),
        ("OBS-005", "synthetic sparrow", 2, "Surveyor 2", "2026-05-05", 45.575, -122.720),
        ("OBS-006", "synthetic warbler", 1, "Surveyor 3", "2026-05-06", 45.392, -122.730),
        ("OBS-007", "synthetic vole", 2, "Surveyor 1", "2026-05-07", 45.404, -122.630),
        ("OBS-008", "synthetic frog", 5, "Surveyor 2", "2026-05-08", 45.414, -122.530),
        ("OBS-009", "synthetic sparrow", 2, "Surveyor 3", "2026-05-09", 45.442, -122.430),
        ("OBS-010", "synthetic warbler", 2, "Surveyor 1", "2026-05-10", 45.458, -122.890),
        ("OBS-011", "synthetic moth", 1, "Surveyor 2", "2026-05-11", 45.474, -122.820),
        ("OBS-012", "synthetic frog", 3, "Surveyor 3", "2026-05-12", 45.446, -122.705),
    ]
    write_csv(wp / "observations.csv", ["obs_id", "species", "count", "observer", "date", "lat", "lon"], [dict(zip(["obs_id", "species", "count", "observer", "date", "lat", "lon"], row)) for row in wp_obs])
    wp_expected = {}
    for row in wp_obs:
        p = (row[6], row[5])
        best = None
        for w in waterways:
            d = point_to_line_distance_m(p, w["coords"])
            if best is None or d < best[1] - 1e-9:
                best = (w["waterway_id"], d)
        wp_expected[row[0]] = {"waterway_id": best[0], "distance_m": round(best[1], 2)}
    write_json(wp / "ground_truth.json", {
        "fixtureId": "waterway-proximity",
        "label": "Synthetic observation proximity to waterways",
        "synthetic": True,
        "notice": "Synthetic streams and observations for demonstration only; distances are local approximations, not a hydrological analysis.",
        "operation": "nearest",
        "points": "observations.csv",
        "targets": "waterways.geojson",
        "expectedNearest": wp_expected,
        "expectedCount": len(wp_obs),
    })

    # ---------------- Fresh replay service territory ----------------
    fresh = DEMO / "service-territory-fresh"
    fresh_zones = [
        {"zone_id": "F-NORTH", "zone_name": "Fresh North", "depot": "Fresh Depot A", "capacity": 6,
         "ring": hatch_poly(-121.50, -121.32, 44.34, 44.44, 0.015)},
        {"zone_id": "F-SOUTH", "zone_name": "Fresh South", "depot": "Fresh Depot B", "capacity": 6,
         "ring": hatch_poly(-121.50, -121.32, 44.22, 44.31, 0.015)},
    ]
    write_json(fresh / "territories.geojson", feature_collection([poly_feature({k: z[k] for k in ("zone_id", "zone_name", "depot", "capacity")}, z["ring"]) for z in fresh_zones]))
    fresh_customers = [
        ("FC-01", "Fresh Bakery", "retail", 300, 44.385, -121.42),
        ("FC-02", "Fresh Books", "retail", 220, 44.405, -121.37),
        ("FC-03", "Fresh Cafe", "hospitality", 410, 44.35, -121.47),
        ("FC-04", "Fresh Design", "services", 350, 44.425, -121.45),
        ("FC-05", "Fresh Florist", "retail", 180, 44.28, -121.44),
        ("FC-06", "Fresh Garage", "services", 520, 44.245, -121.36),
        ("FC-07", "Fresh Hotel", "hospitality", 610, 44.265, -121.48),
        ("FC-08", "Fresh Market", "retail", 390, 44.295, -121.35),
        ("FC-09", "Fresh Gap", "retail", 140, 44.322, -121.42),
        ("FC-10", "Fresh Outside", "services", 200, 44.48, -121.44),
    ]
    write_csv(fresh / "customers.csv", ["customer_id", "name", "segment", "monthly_value", "lat", "lon"], [dict(zip(["customer_id", "name", "segment", "monthly_value", "lat", "lon"], r)) for r in fresh_customers])
    fresh_expected = {}
    fresh_totals = {z["zone_id"]: {"zone_name": z["zone_name"], "count": 0, "total_value": 0} for z in fresh_zones}
    for cid, name, seg, val, lat, lon in fresh_customers:
        hit = next((z["zone_id"] for z in fresh_zones if point_in_ring(lon, lat, z["ring"])), None)
        fresh_expected[cid] = hit
        if hit:
            fresh_totals[hit]["count"] += 1
            fresh_totals[hit]["total_value"] += val
    write_json(fresh / "ground_truth.json", {
        "fixtureId": "service-territory-fresh",
        "label": "Synthetic fresh territory replay",
        "synthetic": True,
        "operation": "classify-points",
        "points": "customers.csv",
        "zones": "territories.geojson",
        "valueField": "monthly_value",
        "expectedAssignments": fresh_expected,
        "expectedZoneTotals": fresh_totals,
        "expectedUnmatched": [cid for cid, z in fresh_expected.items() if z is None],
        "expectedMatchedCount": sum(1 for z in fresh_expected.values() if z),
    })

    # ---------------- Edge cases ----------------
    edge = DEMO / "edge-cases"
    def merc(lon, lat):
        x = lon * 20037508.34 / 180.0
        y = math.log(math.tan((90 + lat) * math.pi / 360.0)) * 20037508.34 / math.pi
        return [round(x, 3), round(y, 3)]
    write_json(edge / "projected-3857.geojson", {
        "type": "FeatureCollection",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::3857"}},
        "features": [
            {"type": "Feature", "properties": {"name": "Mercator Point A"}, "geometry": {"type": "Point", "coordinates": merc(-122.65, 45.50)}},
            {"type": "Feature", "properties": {"name": "Mercator Point B"}, "geometry": {"type": "Point", "coordinates": merc(-122.50, 45.42)}},
        ],
    })
    write_json(edge / "unsupported-crs.geojson", {
        "type": "FeatureCollection",
        "crs": {"type": "name", "properties": {"name": "urn:ogc:def:crs:EPSG::32610"}},
        "features": [{"type": "Feature", "properties": {"name": "UTM Point"}, "geometry": {"type": "Point", "coordinates": [523000.0, 5038000.0]}}],
    })
    write_json(edge / "out-of-range.geojson", {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"name": "meters mistaken for degrees"}, "geometry": {"type": "Point", "coordinates": [523000.0, 5038000.0]}},
            {"type": "Feature", "properties": {"name": "valid fixture point"}, "geometry": {"type": "Point", "coordinates": [-122.65, 45.50]}},
        ],
    })
    write_csv(edge / "missing-coords.csv", ["id", "name", "lat", "lon"], [
        {"id": "E1", "name": "Valid", "lat": 45.50, "lon": -122.65},
        {"id": "E2", "name": "Missing latitude", "lat": "", "lon": -122.60},
        {"id": "E3", "name": "Out of range", "lat": 95.0, "lon": -122.60},
    ])
    write_json(edge / "invalid-geometry.geojson", {
        "type": "FeatureCollection",
        "features": [
            {"type": "Feature", "properties": {"name": "unclosed polygon"}, "geometry": {"type": "Polygon", "coordinates": [[[-122.7, 45.4], [-122.6, 45.4], [-122.6, 45.5], [-122.7, 45.5]]]}},
            {"type": "Feature", "properties": {"name": "valid point"}, "geometry": {"type": "Point", "coordinates": [-122.65, 45.45]}},
        ],
    })
    (edge / "sample.wkt").write_text(
        'POINT (-122.65 45.50)\nLINESTRING (-122.7 45.4, -122.6 45.5)\nPOLYGON ((-122.7 45.4, -122.6 45.4, -122.6 45.5, -122.7 45.5, -122.7 45.4))\n',
        encoding="utf-8",
    )
    (edge / "sample.kml").write_text(
        '''<?xml version="1.0" encoding="UTF-8"?>
<kml xmlns="http://www.opengis.net/kml/2.2"><Document><name>Edge sample</name>
<Placemark><name>KML Point</name><description>synthetic</description><ExtendedData><Data name="kind"><value>test</value></Data></ExtendedData><Point><coordinates>-122.65,45.50,0</coordinates></Point></Placemark>
<Placemark><name>KML Line</name><LineString><coordinates>-122.7,45.4,0 -122.6,45.5,0</coordinates></LineString></Placemark>
<Placemark><name>KML Polygon</name><Polygon><outerBoundaryIs><LinearRing><coordinates>-122.7,45.4,0 -122.6,45.4,0 -122.6,45.5,0 -122.7,45.5,0 -122.7,45.4,0</coordinates></LinearRing></outerBoundaryIs></Polygon></Placemark>
</Document></kml>
''',
        encoding="utf-8",
    )
    print(f"Wrote TerraScope fixtures under {DEMO}")


if __name__ == "__main__":
    main()
