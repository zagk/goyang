"""Build the walkable 3D city dataset for the Ilsan downtown area of Goyang
(Lafesta / Western Dom / Jeongbalsan / Daehwa-dong, ~4.7 km x 4.2 km).

Data sources
------------
* OpenStreetMap (© OpenStreetMap contributors, ODbL 1.0): buildings (incl.
  multipolygon building relations), roads, parks/water, plazas, OSM shops and
  addresses. Downloaded through the public OSM API 0.6 map endpoint in tiles.
* Kakao Local API data (data/kakao_places.json, produced by fetch_kakao.py):
  shop / facility / parking / public-institution names + road & jibun addresses.
Only the Python standard library is required.

Usage:
    python scripts/build_city.py

Output: data/city.json
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
import time
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
TMP_DIR = Path(os.environ.get("TEMP", "/tmp")) / "opencode" / "goyang"
TILE_DIR = TMP_DIR / "city_tiles"
KAKAO_FILE = DATA_DIR / "kakao_places.json"
DONG_FILE = DATA_DIR / "goyang-dongs.geojson"

# left, bottom, right, top  (covers Daehwa-dong in the west + the old Lafesta area)
BBOX = (126.734, 37.651, 126.787, 37.689)
ORIGIN_LON = 126.770
ORIGIN_LAT = 37.660

M_PER_LON = 111320.0 * math.cos(math.radians(ORIGIN_LAT))
M_PER_LAT = 110574.0

# tile grid for OSM API downloads (each tile stays well below the 50k-node limit)
TILE_COLS = 3
TILE_ROWS = 2
USER_AGENT = "goyang-3d-atlas/1.0 (build script)"

ROAD_WIDTH = {
    "motorway": 18, "trunk": 16, "primary": 15, "secondary": 12.5, "tertiary": 10.5,
    "unclassified": 7.5, "residential": 7.5, "service": 5.5, "living_street": 9,
    "pedestrian": 9, "footway": 2.8, "cycleway": 2.4, "path": 2.4, "steps": 2.2,
    "track": 4.0, "road": 7.5, "busway": 8.0, "primary_link": 7.5, "secondary_link": 7.0,
    "tertiary_link": 6.5, "trunk_link": 7.5,
}
VEHICLE_ROADS = {
    "trunk", "primary", "secondary", "tertiary", "unclassified", "residential", "service",
    "busway", "road", "primary_link", "secondary_link", "tertiary_link", "trunk_link",
}

KAKAO_CATS = {"food", "cafe", "mart", "fashion", "life", "health", "culture", "finance", "stay", "parking", "public"}
SHOP_CATS_FOR_SPAWN = {"food", "cafe", "mart", "fashion", "life", "health", "culture", "stay"}

DONG_CODES = {}  # filled in main from goyang-dongs.geojson


def to_xy(lon: float, lat: float) -> tuple[float, float]:
    return ((lon - ORIGIN_LON) * M_PER_LON, -(lat - ORIGIN_LAT) * M_PER_LAT)


def polygon_area(ring) -> float:
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, z1 = ring[i]
        x2, z2 = ring[(i + 1) % n]
        s += x1 * z2 - x2 * z1
    return abs(s) * 0.5


def point_in_poly(px: float, pz: float, ring) -> bool:
    inside = False
    n = len(ring)
    j = n - 1
    for i in range(n):
        xi, zi = ring[i]
        xj, zj = ring[j]
        if (zi > pz) != (zj > pz):
            x_cross = (xj - xi) * (pz - zi) / (zj - zi) + xi
            if px < x_cross:
                inside = not inside
        j = i
    return inside


def point_in_geom(px, pz, polys) -> bool:
    for ring in polys:
        if point_in_poly(px, pz, ring):
            return True
    return False


def dist_point_segment(px, pz, ax, az, bx, bz):
    dx, dz = bx - ax, bz - az
    l2 = dx * dx + dz * dz
    if l2 == 0:
        return math.hypot(px - ax, pz - az), ax, az, 0.0
    t = max(0.0, min(1.0, ((px - ax) * dx + (pz - az) * dz) / l2))
    qx, qz = ax + t * dx, az + t * dz
    return math.hypot(px - qx, pz - qz), qx, qz, t


def parse_float(value):
    if value is None:
        return None
    m = re.search(r"-?\d+(?:\.\d+)?", str(value).replace(",", ""))
    return float(m.group(0)) if m else None


def h32(text: str) -> int:
    h = 2166136261
    for ch in text:
        h ^= ord(ch)
        h = (h * 16777619) & 0xFFFFFFFF
    return h


# --------------------------------------------------------------------------- OSM tiles

def tile_rects():
    minx, miny, maxx, maxy = BBOX
    rects = []
    for i in range(TILE_COLS):
        for j in range(TILE_ROWS):
            x0 = minx + (maxx - minx) * i / TILE_COLS
            x1 = minx + (maxx - minx) * (i + 1) / TILE_COLS
            y0 = miny + (maxy - miny) * j / TILE_ROWS
            y1 = miny + (maxy - miny) * (j + 1) / TILE_ROWS
            rects.append((i, j, x0, y0, x1, y1))
    return rects


def download_tiles():
    TILE_DIR.mkdir(parents=True, exist_ok=True)
    files = []
    for i, j, x0, y0, x1, y1 in tile_rects():
        path = TILE_DIR / f"tile_{i}_{j}.osm"
        if not path.exists() or path.stat().st_size < 500:
            bbox = f"{x0:.6f},{y0:.6f},{x1:.6f},{y1:.6f}"
            url = "https://api.openstreetmap.org/api/0.6/map?bbox=" + bbox
            req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
            print("Downloading OSM tile", bbox, flush=True)
            try:
                data = urllib.request.urlopen(req, timeout=180).read()
            except urllib.error.HTTPError as e:
                raise RuntimeError(f"OSM API error for tile {bbox}: HTTP {e.code} {e.read()[:200]!r}")
            path.write_bytes(data)
            time.sleep(1.0)
        files.append(path)
    return files


def load_osm(tile_files):
    nodes = {}
    ways = {}
    relations = []
    for path in tile_files:
        root = ET.fromstring(path.read_bytes())
        for n in root.findall("node"):
            nid = n.attrib["id"]
            if nid in nodes:
                continue
            tags = {t.attrib["k"]: t.attrib["v"] for t in n.findall("tag")}
            x, z = to_xy(float(n.attrib["lon"]), float(n.attrib["lat"]))
            nodes[nid] = (x, z, tags)
        for w in root.findall("way"):
            wid = w.attrib["id"]
            if wid in ways:
                continue
            tags = {t.attrib["k"]: t.attrib["v"] for t in w.findall("tag")}
            refs = [nd.attrib["ref"] for nd in w.findall("nd")]
            ways[wid] = (refs, tags)
        for rel in root.findall("relation"):
            rid = rel.attrib["id"]
            if any(r["id"] == rid for r in relations):
                continue
            tags = {t.attrib["k"]: t.attrib["v"] for t in rel.findall("tag")}
            members = [(m.attrib.get("type"), m.attrib.get("ref"), m.attrib.get("role", "")) for m in rel.findall("member")]
            relations.append({"id": rid, "tags": tags, "members": members})
    return nodes, ways, relations


# --------------------------------------------------------------------------- heights

def base_estimate(tags: dict, kind: str, name: str, area: float, seed: int) -> tuple[int, str]:
    """Estimated floor count when no height/levels tag exists. Returns (floors, source)."""
    rng = (seed * 2654435761 + len(name) * 97) & 0xFFFFFFFF
    r = rng % 100
    hint = f"{name} {tags.get('building:use', '')} {tags.get('office', '')} {tags.get('amenity', '')} {tags.get('tourism', '')}"

    # name / usage hints first
    if "오피스텔" in hint:
        return 12 + (r % 5), "hint"
    if "호텔" in hint or kind == "hotel":
        return 8 + (r % 7), "hint"
    if "백화점" in hint or kind == "department_store":
        return 10 + (r % 2), "hint"
    if "병원" in hint or kind == "hospital":
        return 8 + (r % 7), "hint"
    if "타워" in hint:
        return 9 + (r % 7), "hint"
    if "프라자" in hint or "빌딩" in hint:
        return 5 + (r % 4), "hint"
    if "주차" in hint and ("타워" in hint or "주차장" in hint or "주차빌딩" in hint):
        return 5 + (r % 4), "hint"
    if "상가" in hint:
        return 2 + (r % 3), "hint"
    if "학교" in hint or kind in ("school", "college", "university"):
        return 4 + (r % 2), "hint"
    if "교회" in hint or "성당" in hint or "church" in kind or kind == "cathedral":
        return 3 + (r % 3), "hint"

    if kind == "apartments":
        return 15 + (r % 6), "fallback"  # refined later with nearby sibling towers
    if kind == "residential" or kind == "dormitory":
        if area < 110:
            return 3, "estimate"
        if area < 280:
            return 4, "estimate"
        if area < 620:
            return 5, "estimate"
        return 6 + (r % 2), "estimate"
    if kind in ("commercial", "retail", "mall", "office", "mixed", "supermarket"):
        if area < 350:
            return 4 + (r % 2), "estimate"
        if area < 900:
            return 5 + (r % 2), "estimate"
        if area < 2200:
            return 6 + (r % 3), "estimate"
        return 8 + (r % 5), "estimate"
    if kind in ("public", "civic", "government"):
        return 4 + (r % 4), "estimate"
    if kind in ("industrial", "warehouse"):
        return 2 + (r % 2), "estimate"
    if kind in ("house", "detached", "semidetached_house", "terrace", "bungalow"):
        return 2 + (r % 2), "estimate"
    if kind == "roof":
        return 1, "estimate"
    if kind in ("garage", "garages", "garage_boxes", "carport", "kiosk"):
        return 1, "estimate"
    if kind in ("hut", "pavilion", "toilets", "guardhouse"):
        return 1, "estimate"
    if kind in ("sports_hall", "stadium"):
        return 4 + (r % 3), "estimate"
    if kind in ("train_station", "transportation"):
        return 3 + (r % 2), "estimate"
    # mythical "yes" and unknown kinds: behave like a small commercial block
    if area < 200:
        return 3 + (r % 2), "estimate"
    if area < 800:
        return 5 + (r % 3), "estimate"
    if area < 2500:
        return 6 + (r % 5), "estimate"
    return 8 + (r % 6), "estimate"


def tagged_height(tags: dict):
    """Returns (height_m, floors_or_None) when OSM has real height/levels tags."""
    h = parse_float(tags.get("height"))
    levels = parse_float(tags.get("building:levels"))
    if h and 2.4 <= h <= 200:
        return round(h, 2), levels
    if levels and 0.5 <= levels <= 70:
        hh = levels * 3.2 + 0.9
        return round(hh, 2), levels
    return None, None


# --------------------------------------------------------------------------- geometry helpers

def assemble_rings(way_pts_list):
    """Joins open way chains of a multipolygon relation into closed rings."""
    segs = [list(pts) for pts in way_pts_list if len(pts) >= 2]
    rings = []

    def close(a, b):
        return math.hypot(a[0] - b[0], a[1] - b[1]) < 1.0

    while segs:
        cur = segs.pop(0)
        changed = True
        while changed and not (len(cur) >= 3 and close(cur[0], cur[-1])):
            changed = False
            for i, s in enumerate(segs):
                if close(cur[-1], s[0]):
                    cur += s[1:]
                elif close(cur[-1], s[-1]):
                    cur += list(reversed(s))[1:]
                elif close(cur[0], s[-1]):
                    cur = s[:-1] + cur
                elif close(cur[0], s[0]):
                    cur = list(reversed(s))[:-1] + cur
                else:
                    continue
                segs.pop(i)
                changed = True
                break
        if len(cur) >= 3 and close(cur[0], cur[-1]):
            ring = cur[:-1]
            # drop consecutive duplicates
            clean = []
            for p in ring:
                if not clean or abs(p[0] - clean[-1][0]) > 1e-4 or abs(p[1] - clean[-1][1]) > 1e-4:
                    clean.append(p)
            if len(clean) >= 3:
                rings.append(clean)
    return rings


# --------------------------------------------------------------------------- OSM POI classification

def classify_poi(tags: dict):
    shop = tags.get("shop")
    amenity = tags.get("amenity")
    tourism = tags.get("tourism")
    leisure = tags.get("leisure")
    craft = tags.get("craft")
    healthcare = tags.get("healthcare")
    office = tags.get("office")

    if amenity in ("restaurant", "fast_food", "food_court", "bar", "pub", "beer_garden", "biergarten"):
        return "food", amenity
    if amenity in ("cafe", "ice_cream") or shop in (
        "bakery", "coffee", "tea", "pastry", "confectionery", "ice_cream", "chocolate", "deli",
    ):
        return "cafe", shop or amenity
    if shop in (
        "convenience", "supermarket", "department_store", "mall", "general", "variety_store",
        "greengrocer", "butcher", "seafood", "beverages", "alcohol", "tobacco", "frozen_food",
        "health_food", "farm", "cheese", "lottery", "newsagent", "e-cigarette",
    ):
        return "mart", shop
    if shop in (
        "clothes", "shoes", "bag", "jewelry", "watches", "boutique", "cosmetics", "beauty",
        "perfumery", "leather", "fabric", "tailor", "second_hand", "vintage", "wig",
        "fashion_accessories", "hairdresser",
    ):
        return "fashion", shop
    if amenity in ("doctors", "dentist", "clinic", "hospital", "veterinary", "pharmacy", "physiotherapist") \
            or healthcare or shop in ("optician", "medical_supply", "hearing_aids", "chemist"):
        return "health", amenity or shop or healthcare
    if amenity in ("cinema", "theatre", "nightclub", "casino", "arts_centre", "studio", "planetarium") \
            or tourism in ("museum", "gallery", "aquarium", "theme_park", "zoo") \
            or leisure in (
                "bowling_alley", "adult_gaming_centre", "amusement_arcade", "escape_game",
                "karaoke_box", "fitness_centre", "sports_centre", "dance", "trampoline_park",
                "water_park", "miniature_golf", "golf_course", "ice_rink", "horse_riding",
            ):
        return "culture", amenity or tourism or leisure
    if amenity in ("bank", "bureau_de_change") or office in ("financial", "insurance"):
        return "finance", amenity or office
    if tourism in ("hotel", "guest_house", "hostel", "motel", "apartment"):
        return "stay", tourism
    if amenity == "parking":
        return "parking", "parking"
    if amenity in ("townhall", "police", "fire_station", "post_office", "courthouse", "public_building", "library", "community_centre"):
        return "public", amenity
    if shop:
        return "life", shop
    if craft:
        return "life", craft
    return None


NOTABLE_LANDMARK_KINDS = {
    "commercial", "retail", "mall", "department_store", "hotel", "hospital", "theatre",
    "museum", "library", "public", "civic", "government", "school", "college", "university",
    "sports_hall", "stadium", "train_station", "transportation", "exhibition_hall", "yes",
    "courthouse", "fire_station", "police", "townhall",
}
SKIP_LANDMARK = re.compile(r"^(\d+동|\d+단지.*|.*아파트|.*상가|.*관리사무소.*|.*오피스텔.*)$")


def norm_name(s: str) -> str:
    return re.sub(r"\s+", " ", s or "").strip().lower()


def parse_kakao_road(road: str):
    """'경기 고양시 일산동구 중앙로 1283' -> (district, dong, street, hn)."""
    s = (road or "").strip()
    if not s:
        return None
    # strip parentheses like '(일산동)' etc.
    s = re.sub(r"\([^)]*\)", " ", s).strip()
    toks = s.split()
    if len(toks) < 2:
        return None
    hn = toks[-1]
    if not re.match(r"^\d+(-\d+)?$", hn):
        return None
    street = toks[-2]
    district = ""
    dong = ""
    for t in toks[:-2]:
        if t.endswith("구") and not district:
            district = t
        if t.endswith("동") and not dong:
            dong = t
    return district, dong, street, hn


# --------------------------------------------------------------------------- main

def main() -> None:
    tile_files = download_tiles()
    nodes, ways_raw, relations = load_osm(tile_files)
    print(f"OSM merged: nodes={len(nodes)} ways={len(ways_raw)} relations={len(relations)}")
    fetched = time.strftime("%Y-%m-%d")

    ways = []
    way_by_id = {}
    for wid, (refs, tags) in ways_raw.items():
        pts = [(nodes[r][0], nodes[r][1]) for r in refs if r in nodes]
        rec = (wid, refs, tags, pts)
        ways.append(rec)
        way_by_id[wid] = pts

    # ------------------------------------------------------------------ buildings (ways)
    buildings = []
    for wid, refs, tags, pts in ways:
        if "building" not in tags or tags.get("building") in ("no",):
            continue
        if len(pts) < 4:
            continue
        ring = []
        for p in pts:
            if not ring or abs(p[0] - ring[-1][0]) > 1e-6 or abs(p[1] - ring[-1][1]) > 1e-6:
                ring.append(p)
        if len(ring) > 2 and abs(ring[0][0] - ring[-1][0]) < 1e-6 and abs(ring[0][1] - ring[-1][1]) < 1e-6:
            ring.pop()
        if len(ring) < 3:
            continue
        area = polygon_area(ring)
        if area < 9 or area > 70000:
            continue
        buildings.append({
            "id": "w" + wid,
            "seed": int(wid) if wid.isdigit() else h32(wid),
            "kind": tags.get("building", "yes"),
            "name": (tags.get("name") or "").strip(),
            "area": round(area, 1),
            "centroid": [round(sum(p[0] for p in ring) / len(ring), 1), round(sum(p[1] for p in ring) / len(ring), 1)],
            "outline": [[round(x, 1), round(z, 1)] for x, z in ring],
            "_pts": ring,
            "_tags": tags,
        })

    # ------------------------------------------------------------------ buildings (multipolygon relations)
    rel_member_ids = set()
    rel_added = 0
    seen_rel_names = set()
    for rel in relations:
        tags = rel["tags"]
        kind = tags.get("building")
        if not kind or kind == "no" or rel.get("members") is None:
            continue
        if tags.get("type") != "multipolygon" and "outer" not in [m[2] for m in rel["members"]]:
            continue
        outer_ways = [way_by_id[ref] for (mtype, ref, role) in rel["members"] if mtype == "way" and role in ("outer", "") and ref in way_by_id and len(way_by_id[ref]) >= 2]
        if not outer_ways:
            continue
        rings = assemble_rings(outer_ways)
        for k, ring in enumerate(rings):
            area = polygon_area(ring)
            if area < 25 or area > 70000:
                continue
            name = (tags.get("name") or "").strip()
            key = (name, round(ring[0][0] / 15), round(ring[0][1] / 15))
            if key in seen_rel_names:
                continue
            seen_rel_names.add(key)
            rel_member_ids.update(ref for (mtype, ref, role) in rel["members"] if mtype == "way" and role in ("outer", ""))
            buildings.append({
                "id": f"r{rel['id']}_{k}",
                "seed": int(rel["id"]) if rel["id"].isdigit() else h32(rel["id"]),
                "kind": kind,
                "name": name,
                "area": round(area, 1),
                "centroid": [round(sum(p[0] for p in ring) / len(ring), 1), round(sum(p[1] for p in ring) / len(ring), 1)],
                "outline": [[round(x, 1), round(z, 1)] for x, z in ring],
                "_pts": ring,
                "_tags": tags,
            })
            rel_added += 1
    # drop standalone member ways that are already drawn by their relation
    if rel_member_ids:
        buildings = [b for b in buildings if not (b["id"].startswith("w") and b["id"][1:] in rel_member_ids and any(
            abs(b["centroid"][0] - rb["centroid"][0]) < 4 and abs(b["centroid"][1] - rb["centroid"][1]) < 4
            for rb in buildings if rb["id"].startswith("r")
        ))]
    print(f"Buildings: {len(buildings)} (from relations: {rel_added})")

    # height pass 1: real tags first
    for b in buildings:
        h, levels = tagged_height(b["_tags"])
        b["_h"] = h
        b["_levels"] = levels
        b["hsrc"] = "tag" if h is not None else ""

    # apartment towers without tags borrow the floor count of nearby tagged towers
    tagged_apts = []
    for b in buildings:
        if b["kind"] == "apartments" and b["_h"] is not None:
            lv = b["_levels"] if b["_levels"] else b["_h"] / 3.2
            tagged_apts.append((b["centroid"][0], b["centroid"][1], lv))

    def median(vals):
        vals = sorted(vals)
        return vals[len(vals) // 2]

    stats_h = Counter()
    for b in buildings:
        if b["_h"] is None:
            floors, src = base_estimate(b["_tags"], b["kind"], b["name"], b["area"], b["seed"] & 0xFFFF)
            if b["kind"] == "apartments" and src == "fallback":
                cx, cz = b["centroid"]
                near = [lv for (tx, tz, lv) in tagged_apts if (tx - cx) ** 2 + (tz - cz) ** 2 < 300 ** 2]
                if len(near) >= 3:
                    med = median(near)
                    jitter = ((b["seed"] >> 3) % 3) - 1  # -1, 0, +1
                    floors = int(max(8, min(30, round(med) + jitter)))
                    src = "sibling"
            h = floors * 3.2 + 0.9
            if floors <= 1:
                h = 3.6
            b["_h"] = round(h, 2)
            b["hsrc"] = src
        stats_h[b["hsrc"]] += 1
    print("height sources:", dict(stats_h))
    hs = sorted(b["_h"] for b in buildings)
    print(f"height min/median/avg/max: {hs[0]:.1f} / {hs[len(hs)//2]:.1f} / {sum(hs)/len(hs):.1f} / {hs[-1]:.1f} m")

    # spatial grid for nearest building / collision helpers
    CELL = 40.0
    grid = defaultdict(list)
    for b in buildings:
        xs = [p[0] for p in b["_pts"]]
        zs = [p[1] for p in b["_pts"]]
        b["_bbox"] = (min(xs), min(zs), max(xs), max(zs))
        for gx in range(int(math.floor(b["_bbox"][0] / CELL)), int(math.floor(b["_bbox"][2] / CELL)) + 1):
            for gz in range(int(math.floor(b["_bbox"][1] / CELL)), int(math.floor(b["_bbox"][3] / CELL)) + 1):
                grid[(gx, gz)].append(b)

    def buildings_near(x, z, radius_cells=1):
        gx, gz = int(math.floor(x / CELL)), int(math.floor(z / CELL))
        out = []
        for ix in range(gx - radius_cells, gx + radius_cells + 1):
            for iz in range(gz - radius_cells, gz + radius_cells + 1):
                out.extend(grid.get((ix, iz), ()))
        return out

    # ------------------------------------------------------------------ POIs: OSM first
    raw_pois = []
    for nid, (x, z, tags) in nodes.items():
        if "name" not in tags:
            continue
        cls = classify_poi(tags)
        if not cls:
            continue
        raw_pois.append({"id": "n" + nid, "name": tags["name"].strip(), "cat": cls[0], "sub": cls[1], "x": x, "z": z, "src": "osm"})
    for wid, refs, tags, pts in ways:
        if "name" not in tags or not pts:
            continue
        cls = classify_poi(tags)
        if not cls:
            continue
        cx = sum(p[0] for p in pts) / len(pts)
        cz = sum(p[1] for p in pts) / len(pts)
        raw_pois.append({"id": "w" + wid, "name": tags["name"].strip(), "cat": cls[0], "sub": cls[1], "x": cx, "z": cz, "src": "osm"})

    # OSM dedupe: same name within 80 m (nodes come first)
    osm_pois = []
    seen_names = defaultdict(list)
    for p in raw_pois:
        key = norm_name(p["name"])
        if any(math.hypot(ox - p["x"], oz - p["z"]) < 80 for ox, oz in seen_names[key]):
            continue
        seen_names[key].append((p["x"], p["z"]))
        osm_pois.append(p)

    # ------------------------------------------------------------------ POIs: Kakao merge
    kakao_places = []
    if KAKAO_FILE.exists():
        kdata = json.loads(KAKAO_FILE.read_text(encoding="utf-8"))
        kakao_places = kdata.get("places", [])
    obox_minx, obox_miny, obox_maxx, obox_maxy = buildings[0]["_bbox"]
    all_x = [b["_bbox"][0] for b in buildings] + [b["_bbox"][2] for b in buildings]
    all_z = [b["_bbox"][1] for b in buildings] + [b["_bbox"][3] for b in buildings]
    world_minx, world_maxx = min(all_x), max(all_x)
    world_minz, world_maxz = min(all_z), max(all_z)

    osm_by_name = defaultdict(list)
    for p in osm_pois:
        osm_by_name[norm_name(p["name"])].append(p)

    merged_pois = []
    matched_osm = set()
    kakao_added = 0
    kakao_matched = 0
    for kp in kakao_places:
        if kp.get("cat") not in KAKAO_CATS or not kp.get("name"):
            continue
        kx, kz = to_xy(kp["lon"], kp["lat"])
        if not (world_minx - 30 <= kx <= world_maxx + 30 and world_minz - 30 <= kz <= world_maxz + 30):
            continue
        nkey = norm_name(kp["name"])
        cand = None
        for op in osm_by_name.get(nkey, []):
            if op["id"] in matched_osm:
                continue
            d = math.hypot(op["x"] - kx, op["z"] - kz)
            if d < 35 and (cand is None or d < cand[0]):
                cand = (d, op)
        if cand is not None:
            op = cand[1]
            matched_osm.add(op["id"])
            kakao_matched += 1
            # prefer Kakao's cleaner name/category nuance, keep coordinates of OSM (inside the building)
            merged = {
                "id": op["id"], "name": kp["name"], "cat": kp["cat"], "sub": kp.get("kind") or op["sub"],
                "src": "both", "x": op["x"], "z": op["z"],
                "road": kp.get("road", ""), "jibun": kp.get("jibun", ""), "phone": kp.get("phone", ""), "url": kp.get("url", ""),
                "kid": kp["id"],
            }
            merged_pois.append(merged)
        else:
            kakao_added += 1
            merged_pois.append({
                "id": "k" + str(kp["id"]), "name": kp["name"], "cat": kp["cat"], "sub": kp.get("kind") or "",
                "src": "kakao", "x": kx, "z": kz,
                "road": kp.get("road", ""), "jibun": kp.get("jibun", ""), "phone": kp.get("phone", ""), "url": kp.get("url", ""),
                "kid": kp["id"],
            })
    for op in osm_pois:
        if op["id"] not in matched_osm:
            merged_pois.append({"id": op["id"], "name": op["name"], "cat": op["cat"], "sub": op["sub"], "src": "osm", "x": op["x"], "z": op["z"], "road": "", "jibun": "", "phone": "", "url": ""})
    pois = merged_pois
    print(f"POIs: total {len(pois)} (Kakao matched OSM {kakao_matched}, Kakao new {kakao_added}, OSM only {sum(1 for p in pois if p['src'] == 'osm')})")
    print("POI categories:", dict(Counter(p["cat"] for p in pois)))

    # ------------------------------------------------------------------ snap signs to nearest facade
    def snap_sign(p):
        px, pz = p["x"], p["z"]
        best = None
        for b in buildings_near(px, pz, 1):
            bx0, bz0, bx1, bz1 = b["_bbox"]
            if px < bx0 - 24 or px > bx1 + 24 or pz < bz0 - 24 or pz > bz1 + 24:
                continue
            pts = b["_pts"]
            n = len(pts)
            for i in range(n):
                ax, az = pts[i]
                bx, bz = pts[(i + 1) % n]
                d, qx, qz, t = dist_point_segment(px, pz, ax, az, bx, bz)
                if best is None or d < best[0]:
                    best = (d, qx, qz, ax, az, bx, bz, b)
        if best is None or best[0] > 20:
            return None, None
        d, qx, qz, ax, az, bx, bz, b = best
        dx, dz = bx - ax, bz - az
        seg_len = math.hypot(dx, dz) or 1.0
        nx, nz = dz / seg_len, -dx / seg_len
        mx, mz = (ax + bx) / 2, (az + bz) / 2
        if point_in_poly(mx + nx * 0.6, mz + nz * 0.6, b["_pts"]):
            nx, nz = -nx, -nz
        # ground-floor sign height: stays meaningful even on very tall towers
        sy = round(min(3.6, max(2.6, b["_h"] * 0.42)), 2)
        # tiny lateral jitter so multiple shops on the same facade don't sit exactly on top of each other
        jit = ((h32(str(p["id"])) % 7) - 3) * 0.22
        qx2, qz2 = qx + (dx / seg_len) * jit, qz + (dz / seg_len) * jit
        yaw = math.atan2(nx, nz)
        sign = {"x": round(qx2, 2), "z": round(qz2, 2), "y": sy, "yaw": round(yaw, 4), "nx": round(nx, 3), "nz": round(nz, 3)}
        anchor = {"x": round(qx2 + nx * 0.7, 2), "y": round(sy + 1.25, 2), "z": round(qz2 + nz * 0.7, 2)}
        return sign, anchor

    for p in pois:
        p["x"] = round(p["x"], 1)
        p["z"] = round(p["z"], 1)
        sign, anchor = snap_sign(p)
        if sign:
            sign["x"] = round(sign["x"], 1)
            sign["z"] = round(sign["z"], 1)
        if anchor:
            anchor["x"] = round(anchor["x"], 1)
            anchor["z"] = round(anchor["z"], 1)
        p["sign"] = sign
        p["anchor"] = anchor or {"x": p["x"], "y": 3.4, "z": p["z"]}
        p.pop("kid", None)

    # clean sub strings a bit (Kakao category_name can be long)
    for p in pois:
        sub = (p.get("sub") or "").strip()
        if ">" in sub:
            parts = [s.strip() for s in sub.split(">") if s.strip()]
            sub = parts[-1] if parts else sub
        if len(sub) > 24:
            sub = sub[:24]
        p["sub"] = sub

    # ------------------------------------------------------------------ landmarks
    landmarks = []
    seen_lm = set()
    poi_names = {p["name"] for p in pois}
    for b in sorted(buildings, key=lambda b: -b["area"]):
        name = b["name"]
        if not name or name in seen_lm or len(name) > 26 or SKIP_LANDMARK.match(name):
            continue
        if b["kind"] not in NOTABLE_LANDMARK_KINDS:
            continue
        tags = b["_tags"]
        if b["kind"] in ("apartments", "residential") and not any(tags.get(k) for k in ("amenity", "tourism", "shop")):
            continue
        if b["area"] < 250 and b["_h"] < 12:
            continue
        if name in poi_names:
            continue
        seen_lm.add(name)
        cx, cz = b["centroid"]
        landmarks.append({
            "name": name,
            "kind": tags.get("amenity") or tags.get("tourism") or tags.get("shop") or b["kind"],
            "x": round(cx, 1), "z": round(cz, 1), "y": round(b["_h"] + 2.4, 2),
        })
    print(f"Landmarks: {len(landmarks)}")

    # ------------------------------------------------------------------ addresses (OSM + Kakao road addresses)
    address_map = {}

    def add_address(tags: dict, x: float, z: float) -> None:
        street = (tags.get("addr:street") or "").strip()
        hn = (tags.get("addr:housenumber") or "").strip()
        if not street or not hn:
            return
        name = (tags.get("name") or tags.get("addr:housename") or "").strip()
        if len(name) > 44:
            name = name[:44]
        district = (tags.get("addr:district") or "").strip()
        if not district:
            district = "일산서구" if x < -650 else "일산동구"
        sub = (tags.get("addr:subdistrict") or "").strip()
        dong = sub if sub and sub not in district else ""
        key = (street, hn, name)
        prev = address_map.get(key)
        if prev is None or (not prev["g"] and dong):
            address_map[key] = {"s": street, "h": hn, "n": name, "d": district, "g": dong, "x": round(x, 1), "z": round(z, 1), "src": "osm"}

    for nid, (x, z, tags) in nodes.items():
        if "addr:street" in tags and "addr:housenumber" in tags:
            add_address(tags, x, z)
    for wid, refs, tags, pts in ways:
        if "addr:street" in tags and "addr:housenumber" in tags and pts:
            add_address(tags, sum(p[0] for p in pts) / len(pts), sum(p[1] for p in pts) / len(pts))
    osm_addr_has = {(k[0], k[1]) for k in address_map.keys()}

    # Kakao road addresses: add one generic address entry per road+number we don't have yet
    kaddr = {}
    for p in pois:
        road = p.get("road") or ""
        parsed = parse_kakao_road(road)
        if not parsed:
            continue
        district, dong, street, hn = parsed
        if (street, hn) in osm_addr_has:
            continue
        key = (street, hn)
        rec = kaddr.get(key)
        if rec is None:
            if not district:
                district = "일산서구" if p["x"] < -650 else "일산동구"
            kaddr[key] = {"s": street, "h": hn, "n": "", "d": district, "g": dong, "x": p["x"], "z": p["z"], "src": "kakao", "_sx": p["x"], "_sz": p["z"], "_n": 1}
        else:
            rec["_sx"] += p["x"]
            rec["_sz"] += p["z"]
            rec["_n"] += 1
    for rec in kaddr.values():
        rec["x"] = round(rec["_sx"] / rec["_n"], 1)
        rec["z"] = round(rec["_sz"] / rec["_n"], 1)
        rec.pop("_sx"); rec.pop("_sz"); rec.pop("_n")
        address_map[(rec["s"], rec["h"], "")] = rec
    addresses = sorted(address_map.values(), key=lambda a: (a["s"], a["h"], a["n"]))
    print(f"Addresses: {len(addresses)} (OSM {sum(1 for a in addresses if a['src'] == 'osm')}, Kakao-only {sum(1 for a in addresses if a['src'] == 'kakao')})")

    # ------------------------------------------------------------------ named roads
    ROAD_NAME_TYPES = {
        "trunk", "primary", "secondary", "tertiary", "unclassified", "residential",
        "living_street", "pedestrian", "service", "road",
    }
    road_names = {}
    for wid, refs, tags, pts in ways:
        hw = tags.get("highway")
        name = (tags.get("name") or "").strip()
        if hw not in ROAD_NAME_TYPES or not name or len(pts) < 2:
            continue
        length = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))
        rec = road_names.get(name)
        if rec is None or length > rec[0]:
            road_names[name] = (length, {
                "name": name, "type": hw,
                "pts": [[round(x, 1), round(z, 1)] for x, z in pts],
            })
    named_roads = [v[1] for v in road_names.values()]
    print(f"Named roads: {len(named_roads)}")

    # ------------------------------------------------------------------ roads / plazas / parks
    roads = []
    plazas = []
    for wid, refs, tags, pts in ways:
        hw = tags.get("highway")
        if hw in ("pedestrian", "footway", "living_street", "path") and tags.get("area") == "yes" and len(pts) >= 4:
            if polygon_area(pts) >= 25:
                plazas.append({"kind": "pedestrian", "outline": [[round(x, 1), round(z, 1)] for x, z in pts[:-1]]})
            continue
        if hw not in ROAD_WIDTH or len(pts) < 2:
            continue
        if tags.get("covered") == "yes" or tags.get("indoor") == "yes":
            continue
        # Sidewalks & crosswalks along streets are already drawn by the road
        # ribbons themselves; skip them to keep the scene light.
        if hw == "footway" and tags.get("footway") in ("sidewalk", "crossing", "traffic_island"):
            continue
        seg_len = sum(math.hypot(pts[i + 1][0] - pts[i][0], pts[i + 1][1] - pts[i][1]) for i in range(len(pts) - 1))
        if hw in ("footway", "path", "steps", "service") and "name" not in tags and seg_len < (20 if hw != "service" else 12):
            continue
        cls = "road" if hw in VEHICLE_ROADS else "path"
        width = ROAD_WIDTH[hw]
        if tags.get("width"):
            wv = parse_float(tags["width"])
            if wv and 1.0 <= wv <= 30:
                width = wv
        roads.append({"cls": cls, "type": hw, "width": round(width, 1), "pts": [[round(x, 1), round(z, 1)] for x, z in pts]})

    PARK_LEISURE = {"park", "garden", "nature_reserve", "playground"}
    PARK_LANDUSE = {"grass", "forest", "recreation_ground", "village_green", "meadow", "orchard"}
    PARK_NATURAL = {"wood", "scrub", "grassland", "heath"}
    for wid, refs, tags, pts in ways:
        if len(pts) < 4:
            continue
        ring = pts
        if abs(ring[0][0] - ring[-1][0]) < 1e-6 and abs(ring[0][1] - ring[-1][1]) < 1e-6:
            ring = ring[:-1]
        if len(ring) < 3:
            continue
        area = polygon_area(ring)
        if area < 90 or area > 350000:
            continue
        kind = None
        if tags.get("natural") == "water" or tags.get("waterway") == "riverbank" or tags.get("landuse") in ("reservoir", "basin"):
            kind = "water"
        elif tags.get("leisure") in ("pitch", "track", "stadium"):
            kind = "sports"
        elif tags.get("leisure") in PARK_LEISURE or tags.get("landuse") in PARK_LANDUSE or tags.get("natural") in PARK_NATURAL:
            kind = "park"
        if not kind:
            continue
        plazas.append({"kind": kind, "outline": [[round(x, 1), round(z, 1)] for x, z in ring]})

    # ------------------------------------------------------------------ bounds
    xs = [p[0] for b in buildings for p in b["_pts"]]
    zs = [p[1] for b in buildings for p in b["_pts"]]
    bounds = {"minX": round(min(xs), 1), "maxX": round(max(xs), 1), "minZ": round(min(zs), 1), "maxZ": round(max(zs), 1)}

    def is_free(x, z, margin=0.8):
        if not (bounds["minX"] + 5 < x < bounds["maxX"] - 5 and bounds["minZ"] + 5 < z < bounds["maxZ"] - 5):
            return False
        for b in buildings_near(x, z, 1):
            bx0, bz0, bx1, bz1 = b["_bbox"]
            if bx0 - margin <= x <= bx1 + margin and bz0 - margin <= z <= bz1 + margin:
                if point_in_poly(x, z, b["_pts"]):
                    return False
                for offx, offz in ((margin, 0), (-margin, 0), (0, margin), (0, -margin)):
                    if point_in_poly(x + offx, z + offz, b["_pts"]):
                        return False
        return True

    def best_facing(sx, sz):
        best = None
        for k in range(32):
            ang = k / 32 * math.tau
            dx, dz = math.sin(ang), math.cos(ang)
            clear = 0
            for step in range(1, 40):
                nx, nz = sx + dx * step * 1.5, sz + dz * step * 1.5
                if not is_free(nx, nz, 0.5):
                    break
                clear = step * 1.5
            if best is None or clear > best[0]:
                best = (clear, ang)
        return best

    shop_pois = [p for p in pois if p["cat"] in SHOP_CATS_FOR_SPAWN and p["anchor"]]

    def score_spot(x, z, pois_list, r_far=140.0, r_near=70.0, r_close=35.0):
        near = 0
        imm = 0
        close = 0
        for p in pois_list:
            dx = p["anchor"]["x"] - x
            dz = p["anchor"]["z"] - z
            d2 = dx * dx + dz * dz
            if 10 * 10 < d2 < r_far * r_far:
                near += 1
            if 8 * 8 < d2 < r_near * r_near:
                imm += 1
            if 6 * 6 < d2 < r_close * r_close:
                close += 1
        return near + 1.6 * imm + 2.2 * close

    # ------------------------------------------------------------------ default start
    # Fixed, hand-picked street corner near Lotte Department Store / Western Dom:
    # dense shop fronts and a long clear view along the boulevard. If it ever
    # becomes blocked by a building, fall back to the best-scoring nearby spot.
    sx, sz = 210.0, -90.0
    if not is_free(sx, sz, 1.1):
        best_start = None
        for gx in range(150, 280, 4):
            for gz in range(-150, -30, 4):
                if is_free(gx, gz, 1.1):
                    sc = score_spot(gx, gz, shop_pois)
                    if best_start is None or sc > best_start[0]:
                        best_start = (sc, float(gx), float(gz))
        if best_start is None:
            raise RuntimeError("no free start spot found")
        _, sx, sz = best_start
    facing = best_facing(sx, sz)
    start = {"x": round(sx, 2), "z": round(sz, 2), "yaw": round(facing[1], 4), "clear": facing[0]}
    print(f"Default start: {start}")

    # ------------------------------------------------------------------ per-dong spawn points
    spawns = {}
    if DONG_FILE.exists():
        dongs = json.loads(DONG_FILE.read_text(encoding="utf-8"))
        for feat in dongs.get("features", []):
            prop = feat.get("properties", {})
            code = str(prop.get("code", ""))
            name = prop.get("name", "")
            geom = feat.get("geometry") or {}
            coords = geom.get("coordinates") or []
            polys_raw = [coords] if geom.get("type") == "Polygon" else coords
            polys = []
            for rings in polys_raw:
                if not rings:
                    continue
                ring = [to_xy(c[0], c[1]) for c in rings[0]]
                polys.append(ring)
            if not polys:
                continue
            # bbox test against city coverage
            pminx = min(p[0] for r in polys for p in r)
            pmaxx = max(p[0] for r in polys for p in r)
            pminz = min(p[1] for r in polys for p in r)
            pmaxz = max(p[1] for r in polys for p in r)
            if pmaxx < world_minx or pminx > world_maxx or pmaxz < world_minz or pminz > world_maxz:
                continue
            if not point_in_geom((world_minx + world_maxx) / 2, (world_minz + world_maxz) / 2, polys) and \
               not any(point_in_geom(p["anchor"]["x"], p["anchor"]["z"], polys) for p in shop_pois[::20]):
                # quick reject for far-away dongs whose bbox overlaps only slightly? keep going anyway
                pass
            in_dong = [p for p in shop_pois if point_in_geom(p["anchor"]["x"], p["anchor"]["z"], polys)]
            if len(in_dong) < 4:
                continue
            # densest POI center inside the dong
            best_center = None
            for p in in_dong:
                cx, cz = p["anchor"]["x"], p["anchor"]["z"]
                sc = sum(1 for q in in_dong if (q["anchor"]["x"] - cx) ** 2 + (q["anchor"]["z"] - cz) ** 2 < 120 ** 2)
                if best_center is None or sc > best_center[0]:
                    best_center = (sc, cx, cz)
            _, ccx, ccz = best_center
            best = None
            gx = ccx - 72.0
            while gx <= ccx + 72.0:
                gz = ccz - 72.0
                while gz <= ccz + 72.0:
                    if point_in_geom(gx, gz, polys) and is_free(gx, gz, 1.1):
                        sc = score_spot(gx, gz, in_dong, 140.0, 70.0, 35.0)
                        if best is None or sc > best[0]:
                            best = (sc, gx, gz)
                    gz += 5.0
                gx += 5.0
            if best is None:
                continue
            _, px, pz = best
            fy = best_facing(px, pz)
            spawns[code] = {
                "code": code, "name": name, "gu": prop.get("gu", ""),
                "x": round(px, 2), "z": round(pz, 2), "yaw": round(fy[1], 4),
            }
        print(f"Spawn points for dongs: {len(spawns)} -> " + ", ".join(s["name"] for s in spawns.values()))

    # ------------------------------------------------------------------ output
    out_buildings = []
    for b in buildings:
        out_buildings.append({
            "id": b["id"], "kind": b["kind"], "name": b["name"], "height": round(b["_h"], 2),
            "area": b["area"], "centroid": b["centroid"], "outline": b["outline"],
        })

    for p in pois:
        p.pop("kid", None)
        p.pop("src", None)
        for opt in ("road", "jibun", "phone", "url"):
            if not p.get(opt):
                p.pop(opt, None)

    out = {
        "meta": {
            "title": "일산 도심 산책",
            "subtitle": "라페스타 · 웨스턴돔 · 정발산 · 대화동",
            "source": "지도 © OpenStreetMap contributors (ODbL) · 가게·주소 © Kakao Corp. (Kakao Local API)",
            "bbox": list(BBOX),
            "fetched": fetched,
            "counts": {
                "buildings": len(out_buildings), "pois": len(pois), "landmarks": len(landmarks),
                "addresses": len(addresses), "roads": len(roads), "kakao": len(kakao_places),
            },
        },
        "bounds": bounds,
        "start": start,
        "spawns": spawns,
        "buildings": out_buildings,
        "pois": pois,
        "landmarks": landmarks,
        "addresses": addresses,
        "roadsNamed": named_roads,
        "roads": roads,
        "plazas": plazas,
    }
    DATA_DIR.mkdir(parents=True, exist_ok=True)
    target = DATA_DIR / "city.json"
    target.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {target} ({target.stat().st_size / 1024:.0f} KB)")
    print("roads:", len(roads), "plazas/parks/water:", len(plazas), Counter(p["kind"] for p in plazas))
    print("POI sign count:", sum(1 for p in pois if p["sign"]), "of", len(pois))


if __name__ == "__main__":
    main()
