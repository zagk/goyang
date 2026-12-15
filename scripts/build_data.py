"""Build the Goyang-si map data files from the public admdongkor dataset.

Source : https://github.com/vuski/admdongkor (ver20261001)
Upstream: Statistics Korea SGIS administrative-dong boundaries (KOGL Type 1)

Usage:
    python scripts/build_data.py [path-to-HangJeongDong.geojson]

If no path is given, the script reuses (or downloads) the full dataset in a
temporary directory. Output:
    data/goyang-dongs.geojson   - 44 administrative dongs in Goyang-si
    data/goyang-bounds.geojson  - dissolved gu + city outlines (for the plinth)
"""
from __future__ import annotations

import json
import math
import os
import sys
import urllib.request
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DATA_DIR = ROOT / "data"
TMP_DIR = Path(os.environ.get("TEMP", "/tmp")) / "opencode" / "goyang"
SOURCE_URL = (
    "https://raw.githubusercontent.com/vuski/admdongkor/master/"
    "ver20261001/HangJeongDong_ver20261001.geojson"
)
SOURCE_NAME = "HangJeongDong_ver20261001.geojson"

GOYANG_SGG = {
    "41281": "덕양구",
    "41285": "일산동구",
    "41287": "일산서구",
}

# Local equirectangular projection (kilometres) - accurate enough for areas
# inside a ~15 km city.
LAT0 = 37.655
LON0 = 126.86
KM_PER_LAT = 110.574
KM_PER_LON = 111.320 * math.cos(math.radians(LAT0))


def to_km(lon: float, lat: float) -> tuple[float, float]:
    return ((lon - LON0) * KM_PER_LON, (lat - LAT0) * KM_PER_LAT)


def to_lonlat(x: float, y: float) -> tuple[float, float]:
    return (LON0 + x / KM_PER_LON, LAT0 + y / KM_PER_LAT)


def round_coords(obj, ndigits: int = 6):
    if isinstance(obj, (list, tuple)):
        if obj and isinstance(obj[0], (int, float)):
            return [round(v, ndigits) for v in obj]
        return [round_coords(v, ndigits) for v in obj]
    return obj


def download_source() -> Path:
    TMP_DIR.mkdir(parents=True, exist_ok=True)
    target = TMP_DIR / SOURCE_NAME
    if not target.exists():
        print(f"Downloading {SOURCE_URL} ...")
        urllib.request.urlretrieve(SOURCE_URL, target)
    return target


def main() -> None:
    try:
        from shapely.geometry import mapping, shape
        from shapely.ops import transform, unary_union
    except ImportError:
        sys.path.insert(0, str(Path(os.environ.get("TEMP", "")) / "opencode" / "pylibs"))
        from shapely.geometry import mapping, shape
        from shapely.ops import transform, unary_union

    if len(sys.argv) > 1:
        source = Path(sys.argv[1])
    else:
        source = download_source()

    raw = json.loads(source.read_text(encoding="utf-8"))
    features = [
        f for f in raw["features"] if str(f["properties"].get("sgg")) in GOYANG_SGG
    ]
    print(f"Goyang features: {len(features)}")

    dongs = []
    by_gu: dict[str, list] = {code: [] for code in GOYANG_SGG}

    def project_geom(geom):
        return transform(lambda x, y, z=None: to_km(x, y), geom)

    for feature in features:
        props = feature["properties"]
        gu_code = str(props["sgg"])
        gu_name = GOYANG_SGG[gu_code]
        dong_name = props["adm_nm"].split()[-1]
        geom = shape(feature["geometry"])
        if not geom.is_valid:
            geom = geom.buffer(0)
        geom = geom.simplify(0.00002, preserve_topology=True)  # ~2 m
        projected = project_geom(geom)
        area = projected.area
        # Label point: representative point of the largest polygon part.
        parts = list(geom.geoms) if geom.geom_type == "MultiPolygon" else [geom]
        largest = max(parts, key=lambda p: project_geom(p).area)
        rep = project_geom(largest).representative_point()
        label_lonlat = to_lonlat(rep.x, rep.y)
        dongs.append(
            {
                "type": "Feature",
                "properties": {
                    "code": str(props["adm_cd2"]),
                    "name": dong_name,
                    "gu": gu_name,
                    "guCode": gu_code,
                    "areaKm2": round(area, 2),
                    "center": [round(label_lonlat[0], 6), round(label_lonlat[1], 6)],
                },
                "geometry": {
                    "type": mapping(geom)["type"],
                    "coordinates": round_coords(mapping(geom)["coordinates"]),
                },
            }
        )
        by_gu[gu_code].append(geom)

    # Sort: gu order, then area descending (stable, readable for the list UI).
    gu_order = {code: i for i, code in enumerate(GOYANG_SGG)}
    dongs.sort(key=lambda f: (gu_order[f["properties"]["guCode"]], -f["properties"]["areaKm2"]))

    DATA_DIR.mkdir(parents=True, exist_ok=True)
    dong_fc = {"type": "FeatureCollection", "features": dongs}
    (DATA_DIR / "goyang-dongs.geojson").write_text(
        json.dumps(dong_fc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

    bounds_features = []
    for gu_code, name in GOYANG_SGG.items():
        merged = unary_union(by_gu[gu_code]).simplify(0.00003, preserve_topology=True)
        bounds_features.append(
            {
                "type": "Feature",
                "properties": {"kind": "gu", "name": name, "code": gu_code},
                "geometry": {
                    "type": mapping(merged)["type"],
                    "coordinates": round_coords(mapping(merged)["coordinates"]),
                },
            }
        )
    all_dongs = [g for group in by_gu.values() for g in group]
    city = unary_union(all_dongs).simplify(0.00003, preserve_topology=True)
    bounds_features.append(
        {
            "type": "Feature",
            "properties": {"kind": "city", "name": "고양시", "code": "41280"},
            "geometry": {
                "type": mapping(city)["type"],
                "coordinates": round_coords(mapping(city)["coordinates"]),
            },
        }
    )
    bounds_fc = {"type": "FeatureCollection", "features": bounds_features}
    (DATA_DIR / "goyang-bounds.geojson").write_text(
        json.dumps(bounds_fc, ensure_ascii=False, separators=(",", ":")), encoding="utf-8"
    )

    total_area = sum(f["properties"]["areaKm2"] for f in dongs)
    print(f"Total area: {total_area:.1f} km2")
    for code, name in GOYANG_SGG.items():
        group = [f for f in dongs if f["properties"]["guCode"] == code]
        print(f"  {name}: {len(group)} dongs, {sum(f['properties']['areaKm2'] for f in group):.1f} km2")
    for path in sorted(DATA_DIR.glob("*.geojson")):
        print(f"  {path.name}: {path.stat().st_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
