"""Build the walkable 3D city dataset for the Ilsan downtown area of Goyang
(Lafesta / Western Dom / Jeongbalsan, ~2.2 km x 2.0 km).

Data source: OpenStreetMap (© OpenStreetMap contributors, ODbL 1.0), fetched
through the public OSM API 0.6 map endpoint for a single bounding box.
Only the Python standard library is required.

Usage:
    python scripts/build_city.py [path-to-city_map.osm]

Output: data/city.json  (buildings, shop POIs, landmarks, roads, parks, start)
"""
from __future__ import annotations

import json
import math
import os
import re
import sys
import time
import urllib.request
import xml.etree.ElementTree as ET
from collections import Counter, defaultdict
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
TMP_DIR = Path(os.environ.get("TEMP", "/tmp")) / "opencode" / "goyang"

# left, bottom, right, top  (Ilsan Lake Park east side ~ Lafesta / Western Dom)
BBOX = (126.762, 37.651, 126.787, 37.669)
ORIGIN_LON = 126.770
ORIGIN_LAT = 37.660
CACHE_NAME = "city_map.osm"

M_PER_LON = 111320.0 * math.cos(math.radians(ORIGIN_LAT))
M_PER_LAT = 110574.0

BUILDING_KINDS = {
    "apartments", "residential", "commercial", "retail", "mall", "department_store",
    "hotel", "hospital", "school", "college", "university", "church", "public", "civic",
    "government", "industrial", "warehouse", "house", "detached", "semidetached_house",
    "terrace", "bungalow", "roof", "garage", "garages", "garage_boxes", "carport", "hut",
    "pavilion", "sports_hall", "stadium", "yes", "kindergarten", "service", "transformer_tower",
    "kiosk", "toilets", "guardhouse", "tower", "train_station", "transportation",
}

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
PATH_TYPES = {"living_street", "pedestrian", "footway", "cycleway", "path", "steps", "track"}

CATEGORY_LABELS = {
    "food": "음식점", "cafe": "카페·베이커리", "mart": "마트·쇼핑", "fashion": "패션·뷰티",
    "life": "생활·서비스", "health": "의료·건강", "culture": "문화·여가",
    "finance": "금융", "stay": "숙박",
}


def to_xy(lon: float, lat: float) -> tuple[float, float]:
    return ((lon - ORIGIN_LON) * M_PER_LON, -(lat - ORIGIN_LAT) * M_PER_LAT)


def download_source() -> Path:
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    target = TMP_DIR / CACHE_NAME
    if not target.exists():
        bbox = ",".join(str(v) for v in BBOX)
        url = "https://api.openstreetmap.org/api/0.6/map?bbox=" + bbox
        print("Downloading", url)
        req = urllib.request.Request(url, headers={"User-Agent": "goyang-3d-atlas/1.0 (build script)"})
        target.write_bytes(urllib.request.urlopen(req, timeout=180).read())
    return target


def polygon_area(ring: list[tuple[float, float]]) -> float:
    s = 0.0
    n = len(ring)
    for i in range(n):
        x1, z1 = ring[i]
        x2, z2 = ring[(i + 1) % n]
        s += x1 * z2 - x2 * z1
    return abs(s) * 0.5


def point_in_poly(px: float, pz: float, ring: list[tuple[float, float]]) -> bool:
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


def estimate_height(tags: dict, wid: int) -> tuple[float, str]:
    """Returns (height in metres, source). Uses OSM height/levels when present."""
    h = parse_float(tags.get("height"))
    if h and 2.2 <= h <= 160:
        return round(h, 2), "tag"
    levels = parse_float(tags.get("building:levels"))
    if levels and 0.5 <= levels <= 60:
        return round(levels * 3.2 + 1.0, 2), "levels"
    kind = tags.get("building", "yes")
    rng = (wid * 2654435761) % 997
    if kind in ("apartments",):
        h = 34 + rng % 24
    elif kind in ("residential", "dormitory"):
        h = 13 + rng % 9
    elif kind in ("commercial", "retail", "mall", "department_store", "office"):
        h = 13 + rng % 15
    elif kind == "hotel":
        h = 24 + rng % 16
    elif kind in ("hospital",):
        h = 26 + rng % 16
    elif kind in ("school", "college", "university", "kindergarten"):
        h = 12 + rng % 7
    elif kind in ("church", "chapel", "mosque", "temple", "cathedral", "religious"):
        h = 11 + rng % 6
    elif kind in ("public", "civic", "government"):
        h = 12 + rng % 9
    elif kind in ("industrial", "warehouse"):
        h = 8 + rng % 5
    elif kind in ("house", "detached", "semidetached_house", "terrace", "bungalow"):
        h = 6 + rng % 4
    elif kind == "roof":
        h = 3.8
    elif kind in ("garage", "garages", "garage_boxes", "carport", "kiosk"):
        h = 3.2 + (rng % 10) / 8
    elif kind in ("hut", "pavilion", "toilets", "guardhouse"):
        h = 4.5
    elif kind in ("sports_hall", "stadium"):
        h = 16 + rng % 12
    elif kind in ("train_station", "transportation"):
        h = 12 + rng % 8
    else:
        h = 9 + rng % 7
    return round(float(h), 2), "estimated"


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
    if shop:
        return "life", shop
    if craft:
        return "life", craft
    return None


NOTABLE_LANDMARK_KINDS = {
    "commercial", "retail", "mall", "department_store", "hotel", "hospital", "theatre",
    "museum", "library", "public", "civic", "government", "school", "college", "university",
    "sports_hall", "stadium", "train_station", "transportation", "exhibition_hall", "yes",
}
SKIP_LANDMARK = re.compile(r"^(\d+동|\d+단지.*|.*아파트|.*상가|.*관리사무소.*)$")


def main() -> None:
    source = Path(sys.argv[1]) if len(sys.argv) > 1 else download_source()
    root = ET.fromstring(source.read_bytes())
    fetched = time.strftime("%Y-%m-%d")

    nodes = {}
    for n in root.findall("node"):
        tags = {t.attrib["k"]: t.attrib["v"] for t in n.findall("tag")}
        x, z = to_xy(float(n.attrib["lon"]), float(n.attrib["lat"]))
        nodes[n.attrib["id"]] = (x, z, tags)

    ways = []
    for w in root.findall("way"):
        tags = {t.attrib["k"]: t.attrib["v"] for t in w.findall("tag")}
        refs = [nd.attrib["ref"] for nd in w.findall("nd")]
        pts = [(nodes[r][0], nodes[r][1]) for r in refs if r in nodes]
        ways.append((w.attrib["id"], refs, tags, pts))

    relation_tags = []
    for rel in root.findall("relation"):
        relation_tags.append({t.attrib["k"]: t.attrib["v"] for t in rel.findall("tag")})

    # ------------------------------------------------------------------ buildings
    buildings = []
    for wid, refs, tags, pts in ways:
        if "building" not in tags or tags.get("building") in ("no",):
            continue
        if len(pts) < 4:
            continue
        ring = []
        for p in pts:
            if not ring or (abs(p[0] - ring[-1][0]) > 1e-6 or abs(p[1] - ring[-1][1]) > 1e-6):
                ring.append(p)
        if len(ring) > 2 and abs(ring[0][0] - ring[-1][0]) < 1e-6 and abs(ring[0][1] - ring[-1][1]) < 1e-6:
            ring.pop()
        if len(ring) < 3:
            continue
        area = polygon_area(ring)
        if area < 9 or area > 60000:
            continue
        height, hsrc = estimate_height(tags, int(wid))
        cx = sum(p[0] for p in ring) / len(ring)
        cz = sum(p[1] for p in ring) / len(ring)
        buildings.append({
            "id": "w" + wid,
            "wid": wid,
            "kind": tags.get("building", "yes"),
            "name": (tags.get("name") or "").strip(),
            "height": height,
            "hsrc": hsrc,
            "levels": parse_float(tags.get("building:levels")),
            "area": round(area, 1),
            "centroid": [round(cx, 2), round(cz, 2)],
            "outline": [[round(x, 2), round(z, 2)] for x, z in ring],
            "_pts": ring,
            "_tags": tags,
        })

    print(f"Buildings: {len(buildings)} (tag heights: {sum(1 for b in buildings if b['hsrc'] == 'tag')}, levels: {sum(1 for b in buildings if b['hsrc'] == 'levels')})")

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

    def inside_any(x, z, margin=0.0):
        for b in buildings_near(x, z, 1):
            bx0, bz0, bx1, bz1 = b["_bbox"]
            if bx0 - margin <= x <= bx1 + margin and bz0 - margin <= z <= bz1 + margin:
                if point_in_poly(x, z, b["_pts"]):
                    return b
        return None

    # ------------------------------------------------------------------ POIs
    raw_pois = []
    for nid, (x, z, tags) in nodes.items():
        if "name" not in tags:
            continue
        cls = classify_poi(tags)
        if not cls:
            continue
        raw_pois.append({"id": "n" + nid, "name": tags["name"].strip(), "cat": cls[0], "sub": cls[1], "x": x, "z": z})
    for wid, refs, tags, pts in ways:
        if "name" not in tags or not pts:
            continue
        cls = classify_poi(tags)
        if not cls:
            continue
        cx = sum(p[0] for p in pts) / len(pts)
        cz = sum(p[1] for p in pts) / len(pts)
        raw_pois.append({"id": "w" + wid, "name": tags["name"].strip(), "cat": cls[0], "sub": cls[1], "x": cx, "z": cz})

    # dedupe same name within 80 m (nodes come first, so they win)
    pois = []
    seen_names = defaultdict(list)
    for p in raw_pois:
        name_key = re.sub(r"\s+", " ", p["name"])
        dup = False
        for ox, oz in seen_names[name_key]:
            if math.hypot(ox - p["x"], oz - p["z"]) < 80:
                dup = True
                break
        if dup:
            continue
        seen_names[name_key].append((p["x"], p["z"]))
        pois.append(p)

    # snap each POI to its nearest building facade (sign board + label anchor)
    def snap_sign(p):
        px, pz = p["x"], p["z"]
        best = None
        for b in buildings_near(px, pz, 1):
            pts = b["_pts"]
            n = len(pts)
            cx, cz = b["centroid"]
            for i in range(n):
                ax, az = pts[i]
                bx, bz = pts[(i + 1) % n]
                d, qx, qz, t = dist_point_segment(px, pz, ax, az, bx, bz)
                if best is None or d < best[0]:
                    best = (d, qx, qz, ax, az, bx, bz, b, i)
        if best is None or best[0] > 22:
            return None, None
        d, qx, qz, ax, az, bx, bz, b, edge_i = best
        dx, dz = bx - ax, bz - az
        seg_len = math.hypot(dx, dz) or 1.0
        nx, nz = dz / seg_len, -dx / seg_len  # one of the two normals
        # make sure the normal points away from the building interior: probe a
        # point slightly outside the edge midpoint; if it lands inside, flip.
        mx, mz = (ax + bx) / 2, (az + bz) / 2
        if point_in_poly(mx + nx * 0.6, mz + nz * 0.6, b["_pts"]):
            nx, nz = -nx, -nz
        # use the closest edge point, but keep the sign centered on the facade
        sy = round(min(3.5, max(2.6, b["height"] * 0.42)), 2)
        yaw = math.atan2(nx, nz)
        sign = {"x": round(qx, 2), "z": round(qz, 2), "y": sy, "yaw": round(yaw, 4), "nx": round(nx, 3), "nz": round(nz, 3)}
        anchor = {
            "x": round(qx + nx * 0.7, 2),
            "y": round(sy + 1.25, 2),
            "z": round(qz + nz * 0.7, 2),
        }
        return sign, anchor

    for p in pois:
        sign, anchor = snap_sign(p)
        p["sign"] = sign
        p["anchor"] = anchor or {"x": round(p["x"], 2), "y": 3.4, "z": round(p["z"], 2)}
        p["x"] = round(p["x"], 2)
        p["z"] = round(p["z"], 2)

    cat_counts = Counter(p["cat"] for p in pois)
    print(f"POIs: {len(pois)} -> {dict(cat_counts)} (with sign: {sum(1 for p in pois if p['sign'])})")

    # ------------------------------------------------------------------ landmarks
    landmarks = []
    seen_lm = set()
    candidates = sorted(buildings, key=lambda b: -b["area"])
    for b in candidates:
        name = b["name"]
        if not name or name in seen_lm or len(name) > 26 or SKIP_LANDMARK.match(name):
            continue
        tags = b["_tags"]
        is_named_kind = b["kind"] in NOTABLE_LANDMARK_KINDS
        if not is_named_kind:
            continue
        # skip apartment complex relations / residential buildings generally
        if b["kind"] in ("apartments", "residential") and not any(tags.get(k) for k in ("amenity", "tourism", "shop")):
            continue
        # skip tiny buildings
        if b["area"] < 250 and b["height"] < 12:
            continue
        # skip buildings that are already a POI with the same name
        if any(p["name"] == name for p in pois):
            continue
        seen_lm.add(name)
        cx, cz = b["centroid"]
        landmarks.append({
            "name": name,
            "kind": tags.get("amenity") or tags.get("tourism") or tags.get("shop") or b["kind"],
            "x": round(cx, 2),
            "z": round(cz, 2),
            "y": round(b["height"] + 2.4, 2),
        })
    print(f"Landmarks: {len(landmarks)}")

    # ------------------------------------------------------------------ addresses
    # Every OSM feature carrying addr:street + addr:housenumber becomes a
    # searchable address. Unnamed buildings are kept too (they are real street
    # addresses visitors may type), named ones get their name as a subtitle.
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
            # Not tagged on the feature: the bbox is nearly all Ilsan-donggu,
            # only the western strip (Juyeop-dong) belongs to Ilsan-seogu.
            district = "일산서구" if x < -650 else "일산동구"
        sub = (tags.get("addr:subdistrict") or "").strip()
        dong = sub if sub and sub not in district else ""
        key = (street, hn, name)
        prev = address_map.get(key)
        if prev is None or (not prev["g"] and dong):
            address_map[key] = {
                "s": street, "h": hn, "n": name, "d": district, "g": dong,
                "x": round(x, 1), "z": round(z, 1),
            }

    for nid, (x, z, tags) in nodes.items():
        if "addr:street" in tags and "addr:housenumber" in tags:
            add_address(tags, x, z)
    for wid, refs, tags, pts in ways:
        if "addr:street" in tags and "addr:housenumber" in tags and pts:
            cx = sum(p[0] for p in pts) / len(pts)
            cz = sum(p[1] for p in pts) / len(pts)
            add_address(tags, cx, cz)
    addresses = sorted(address_map.values(), key=lambda a: (a["s"], a["h"], a["n"]))
    print(f"Addresses: {len(addresses)} (named: {sum(1 for a in addresses if a['n'])})")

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

    # ------------------------------------------------------------------ roads / plazas
    roads = []
    plazas = []
    for wid, refs, tags, pts in ways:
        hw = tags.get("highway")
        if hw in ("pedestrian", "footway", "living_street", "path") and tags.get("area") == "yes" and len(pts) >= 4:
            area = polygon_area(pts)
            if area >= 25:
                plazas.append({"kind": "pedestrian", "outline": [[round(x, 1), round(z, 1)] for x, z in pts[:-1]]})
            continue
        if hw not in ROAD_WIDTH or len(pts) < 2:
            continue
        cls = "road" if hw in VEHICLE_ROADS else "path"
        width = ROAD_WIDTH[hw]
        if tags.get("width"):
            wv = parse_float(tags["width"])
            if wv and 1.0 <= wv <= 30:
                width = wv
        if tags.get("covered") == "yes" or tags.get("indoor") == "yes":
            continue
        roads.append({
            "cls": cls,
            "type": hw,
            "width": round(width, 1),
            "pts": [[round(x, 1), round(z, 1)] for x, z in pts],
        })

    # parks / water / sports grounds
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
        if area < 45 or area > 250000:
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

    # ------------------------------------------------------------------ bounds / start
    xs = [p[0] for b in buildings for p in b["_pts"]]
    zs = [p[1] for b in buildings for p in b["_pts"]]
    bounds = {"minX": round(min(xs), 1), "maxX": round(max(xs), 1), "minZ": round(min(zs), 1), "maxZ": round(max(zs), 1)}

    def is_free(x, z, margin=0.8):
        if not (bounds["minX"] + 4 < x < bounds["maxX"] - 4 and bounds["minZ"] + 4 < z < bounds["maxZ"] - 4):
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

    # score walkable spots by how many shops are within 140 m
    shop_pois = [p for p in pois if p["cat"] not in ("finance",)]
    best_start = None
    x = -820.0
    while x <= 300.0:
        z = -520.0
        while z <= 320.0:
            if is_free(x, z, 1.1):
                near = 0
                for p in shop_pois:
                    dx, dz = p["x"] - x, p["z"] - z
                    if 25 * 25 < dx * dx + dz * dz < 140 * 140:
                        near += 1
                near_immediate = 0
                for p in shop_pois:
                    dx, dz = p["x"] - x, p["z"] - z
                    if 18 * 18 < dx * dx + dz * dz < 70 * 70:
                        near_immediate += 1
                score = near * 1.0 + near_immediate * 2.0
                if best_start is None or score > best_start[0]:
                    best_start = (score, x, z, near, near_immediate)
            z += 5.0
        x += 5.0
    _, sx, sz, near, near_i = best_start
    # facing: direction with the longest clear line of sight, tie-broken by open space
    best_dir = None
    for k in range(32):
        ang = k / 32 * math.tau
        dx, dz = math.sin(ang), math.cos(ang)
        clear = 0
        for step in range(1, 40):
            nx, nz = sx + dx * step * 1.5, sz + dz * step * 1.5
            if not is_free(nx, nz, 0.5):
                break
            clear = step * 1.5
        if best_dir is None or clear > best_dir[0]:
            best_dir = (clear, ang)
    start = {"x": round(sx, 2), "z": round(sz, 2), "yaw": round(best_dir[1], 4), "clear": best_dir[0]}
    print(f"Start: {start} (shops within 140m: {near}, within 70m: {near_i})")

    # ------------------------------------------------------------------ write output
    out_buildings = []
    for b in buildings:
        out_buildings.append({
            "id": b["id"],
            "kind": b["kind"],
            "name": b["name"],
            "height": b["height"],
            "levels": b["levels"],
            "area": b["area"],
            "centroid": b["centroid"],
            "outline": b["outline"],
        })

    out = {
        "meta": {
            "title": "일산 도심 산책",
            "subtitle": "라페스타 · 웨스턴돔 · 정발산 일대",
            "source": "© OpenStreetMap contributors, ODbL 1.0",
            "sourceUrl": "https://www.openstreetmap.org/copyright",
            "bbox": list(BBOX),
            "fetched": fetched,
            "categories": CATEGORY_LABELS,
        },
        "bounds": bounds,
        "start": start,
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
    print("POI categories:", dict(cat_counts))


if __name__ == "__main__":
    main()
