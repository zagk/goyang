"""Harvest shop names + addresses from Kakao Local API for the 3D city area.

Reads the REST API key from the KAKAO_REST_API_KEY environment variable (never
stored in the repo) and writes data/kakao_places.json.

Usage (PowerShell):
    $env:KAKAO_REST_API_KEY = "...."
    python scripts/fetch_kakao.py [--fresh]

How it works
------------
Kakao Local API returns at most 45 documents per query (3 pages x 15), so the
target bounding box is recursively split into quadrants whenever a query has
more matches than that. Every category group (restaurants, cafes, convenience
stores, marts, hospitals, pharmacies, banks, culture, hotels, academies, real
estate, parking lots, public institutions, schools, kindergartens, subway
stations, gas stations) is harvested, then a keyword sweep picks up shop types
that have no category group code (hairdressers, laundries, florists, ...).
Places are deduplicated by Kakao place id.
"""
from __future__ import annotations

import json
import os
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from collections import Counter
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "data" / "kakao_places.json"
TMP_DIR = Path(os.environ.get("TEMP", "/tmp")) / "opencode" / "goyang"
CACHE = TMP_DIR / "kakao_harvest_cache.json"
MIN_SIZE = 0.00035  # ~35 m; don't split further than this
RATE_SLEEP = 0.055  # polite delay between calls
MAX_RETRIES = 4

# left, bottom, right, top (same as scripts/build_city.py)
BBOX = (126.734, 37.651, 126.787, 37.689)

CATEGORY_CODES = [
    "FD6",  # 음식점
    "CE7",  # 카페
    "CS2",  # 편의점
    "MT1",  # 대형마트
    "HP8",  # 병원
    "PM9",  # 약국
    "BK9",  # 은행
    "CT1",  # 문화시설
    "AD5",  # 숙박
    "AT4",  # 관광명소
    "AC5",  # 학원
    "AG2",  # 중개업소(부동산)
    "PK6",  # 주차장
    "PO3",  # 공공기관
    "OL7",  # 주유소/충전소
    "SC4",  # 학교
    "PS3",  # 어린이집/유치원
    "SW8",  # 지하철역
]

# Shop types that have no category group code in Kakao Local API.
KEYWORDS = [
    "미용실", "네일", "화장품", "세탁", "수선", "꽃집", "플라워", "반려동물", "애견",
    "안경", "휴대폰", "문구", "서점", "장난감", "유아용품", "의류", "신발", "가방",
    "잡화", "속옷", "침구", "가구", "인테리어", "철물", "조명", "커튼", "생활용품",
    "떡집", "정육", "과일", "반찬", "도시락", "노래방", "PC방", "당구장", "헬스",
    "필라테스", "요가", "스터디카페", "사진관", "여행사", "열쇠", "금은방", "세차",
    "카센터", "타이어",
]

GROUP_TO_CAT = {
    "FD6": "food", "CE7": "cafe", "CS2": "mart", "MT1": "mart",
    "HP8": "health", "PM9": "health", "BK9": "finance",
    "CT1": "culture", "AT4": "culture", "AD5": "stay",
    "AC5": "life", "AG2": "life", "OL7": "life",
    "PK6": "parking", "PO3": "public", "SC4": "public", "PS3": "public", "SW8": "public",
}


def classify(group_code: str, category_name: str) -> str:
    if group_code in GROUP_TO_CAT:
        return GROUP_TO_CAT[group_code]
    cn = category_name or ""
    rules = [
        ("food", ("음식점", "주점", "레스토랑")),
        ("cafe", ("카페", "간식", "제과", "베이커리", "디저트")),
        ("mart", ("편의점", "마트", "슈퍼", "백화점", "쇼핑", "아울렛", "시장")),
        ("health", ("약국", "병원", "의원", "치과", "한의원", "의료")),
        ("fashion", ("미용", "네일", "화장품", "뷰티", "의류", "패션")),
        ("parking", ("주차장",)),
        ("finance", ("은행", "금융", "보험", "증권")),
        ("public", ("공공기관", "학교", "도서관", "주민센터", "우체국", "경찰", "소방", "관공서", "지하철")),
        ("culture", ("문화", "공연", "영화", "도서", "체육", "관광", "명소")),
    ]
    for cat, words in rules:
        if any(w in cn for w in words):
            return cat
    return "life"


def main() -> None:
    key = os.environ.get("KAKAO_REST_API_KEY")
    if not key:
        print("KAKAO_REST_API_KEY environment variable is missing.")
        sys.exit(1)
    fresh = "--fresh" in sys.argv

    TMP_DIR.mkdir(parents=True, exist_ok=True)
    cache = {"places": {}, "done": []}
    if CACHE.exists() and not fresh:
        try:
            cache = json.loads(CACHE.read_text(encoding="utf-8"))
        except Exception:
            cache = {"places": {}, "done": []}
    places: dict = cache.get("places", {})
    done = set(cache.get("done", []))
    calls = cache.get("calls", 0)

    headers = {"Authorization": "KakaoAK " + key, "User-Agent": "goyang-3d-atlas/1.0"}

    def api(path: str, params: dict) -> dict:
        nonlocal calls
        url = "https://dapi.kakao.com/v2/local/" + path + "?" + urllib.parse.urlencode(params)
        last_err = None
        for attempt in range(MAX_RETRIES):
            try:
                req = urllib.request.Request(url, headers=headers)
                with urllib.request.urlopen(req, timeout=20) as res:
                    calls += 1
                    time.sleep(RATE_SLEEP)
                    return json.load(res)
            except urllib.error.HTTPError as e:
                body = ""
                try:
                    body = e.read().decode("utf-8", "replace")[:200]
                except Exception:
                    pass
                last_err = f"HTTP {e.code} {body}"
                if e.code in (429, 500, 502, 503, 504):
                    time.sleep(1.2 * (attempt + 1))
                    continue
                raise RuntimeError(f"{path} failed: {last_err}")
            except Exception as e:  # network hiccup
                last_err = str(e)
                time.sleep(1.0 * (attempt + 1))
        raise RuntimeError(f"{path} failed after retries: {last_err}")

    def save_cache() -> None:
        CACHE.write_text(json.dumps({"places": places, "done": sorted(done), "calls": calls}, ensure_ascii=False), encoding="utf-8")

    def add_docs(docs: list) -> int:
        added = 0
        for d in docs:
            pid = str(d.get("id", ""))
            if not pid:
                continue
            if pid not in places:
                group = (d.get("category_group_code") or "").strip()
                places[pid] = {
                    "id": pid,
                    "name": (d.get("place_name") or "").strip(),
                    "group": group,
                    "cat": classify(group, d.get("category_name") or ""),
                    "kind": d.get("category_name") or "",
                    "lat": float(d.get("y") or 0),
                    "lon": float(d.get("x") or 0),
                    "road": (d.get("road_address_name") or "").strip(),
                    "jibun": (d.get("address_name") or "").strip(),
                    "phone": (d.get("phone") or "").strip(),
                    "url": d.get("place_url") or "",
                }
                added += 1
            elif not places[pid].get("group") and d.get("category_group_code"):
                places[pid]["group"] = d["category_group_code"].strip()
                places[pid]["cat"] = classify(places[pid]["group"], d.get("category_name") or places[pid]["kind"])
        return added

    def fetch_rect(kind: str, value: str, rect: tuple, depth: int, stats: dict) -> None:
        minx, miny, maxx, maxy = rect
        base = {"rect": f"{minx:.6f},{miny:.6f},{maxx:.6f},{maxy:.6f}", "size": 15, "page": 1}
        if kind == "category":
            base["category_group_code"] = value
            data = api("search/category.json", base)
        else:
            base["query"] = value
            data = api("search/keyword.json", base)
        meta = data.get("meta", {})
        total = int(meta.get("total_count") or 0)
        docs = data.get("documents") or []
        if total == 0:
            return
        if total > 45 and (maxx - minx) > MIN_SIZE and (maxy - miny) > MIN_SIZE and depth < 12:
            mx = (minx + maxx) / 2
            my = (miny + maxy) / 2
            for child in (
                (minx, miny, mx, my), (mx, miny, maxx, my),
                (minx, my, mx, maxy), (mx, my, maxx, maxy),
            ):
                fetch_rect(kind, value, child, depth + 1, stats)
            return
        # leaf: collect this page and the following pages (Kakao caps at 45 docs per query)
        stats["calls"] += 1
        stats["added"] += add_docs(docs)
        page = 1
        while not meta.get("is_end", True) and page < 45:
            page += 1
            p = dict(base)
            p["page"] = page
            if kind == "category":
                data = api("search/category.json", p)
            else:
                data = api("search/keyword.json", p)
            meta = data.get("meta", {})
            docs = data.get("documents") or []
            if not docs:
                break
            stats["added"] += add_docs(docs)

    t0 = time.time()
    tasks = [("category", code) for code in CATEGORY_CODES] + [("keyword", kw) for kw in KEYWORDS]
    for kind, value in tasks:
        task_id = f"{kind}:{value}"
        if task_id in done:
            continue
        before = len(places)
        stats = {"calls": 0, "added": 0}
        try:
            fetch_rect(kind, value, BBOX, 0, stats)
        except Exception as e:
            print(f"[{task_id}] ERROR: {e}")
            save_cache()
            raise
        done.add(task_id)
        save_cache()
        print(f"[{task_id}] api_calls={stats['calls']} added={len(places) - before} total={len(places)} ({time.time() - t0:.0f}s)", flush=True)

    # keep only places inside the bbox (Kakao rect queries can return edge bleed)
    def inside(p: dict) -> bool:
        return BBOX[0] - 1e-5 <= p["lon"] <= BBOX[2] + 1e-5 and BBOX[1] - 1e-5 <= p["lat"] <= BBOX[3] + 1e-5

    out_places = [p for p in places.values() if inside(p) and p["name"]]
    out_places.sort(key=lambda p: (p["cat"], p["name"]))
    group_counts = Counter(p["group"] or "KW" for p in out_places)
    cat_counts = Counter(p["cat"] for p in out_places)
    out = {
        "meta": {
            "source": "Kakao Local API (Kakao Corp.)",
            "fetched": time.strftime("%Y-%m-%d"),
            "bbox": list(BBOX),
            "count": len(out_places),
            "groups": dict(group_counts),
            "categories": dict(cat_counts),
        },
        "places": [
            {
                "id": p["id"], "name": p["name"], "cat": p["cat"], "group": p["group"], "kind": p["kind"],
                "lat": round(p["lat"], 6), "lon": round(p["lon"], 6),
                "road": p["road"], "jibun": p["jibun"], "phone": p["phone"], "url": p["url"],
            }
            for p in out_places
        ],
    }
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text(json.dumps(out, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    print(f"Wrote {OUT} ({OUT.stat().st_size / 1024:.0f} KB) places={len(out_places)} api_calls={calls} in {time.time() - t0:.0f}s")
    print("groups:", dict(group_counts))
    print("categories:", dict(cat_counts))


if __name__ == "__main__":
    main()
