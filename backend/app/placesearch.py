"""Key-free place search over named OpenStreetMap objects in one area.

Used when no address geocoder answers with an exact place. The area comes from
a city named in the query or the map view the user is looking at, so one small
Overpass request is enough. Results are mapped names, not addresses.
"""

import copy
import math
import os
import re
import threading
import time
from collections import OrderedDict

from shapely.geometry import Point, box, shape

from . import mapfeatures, waterbodies as osm

ATTRIBUTION = "장소 이름 © OpenStreetMap contributors · ODbL"
CACHE_TTL = 24 * 60 * 60
MIN_SPAN, MAX_SPAN = (.08, .06), (.5, .4)  # degrees (lon, lat) searched around a view
GENERIC = re.compile(r"(아파트|APT|apt|빌라|오피스텔|주상복합|단지|마을)")
NUMBERED = re.compile(r"(\d+)\s*(차|단지)")
DONG = re.compile(r"^([가-힣]{1,8}?)(\d*)(동|읍|면|리)$")
REGION_WORD = re.compile(r"(특별시|광역시|특별자치시|특별자치도|도|시|군|구)$")
SITE_TAGS = ("building", "landuse", "leisure", "amenity", "man_made", "place")
_cache = OrderedDict()
_cache_lock = threading.Lock()


def _clean(word):
    return re.sub(r"[^0-9A-Za-z가-힣]", "", word)


def parse(query, region_names=()):
    """Split '안양시 박달2동 한신아파트2차' into region, dong and name parts."""
    regions = {name.replace(" ", "") for name in region_names}
    dong, names = None, []
    for word in map(_clean, query.split()):
        if not word or word in regions or (REGION_WORD.search(word) and len(word) <= 6 and not names
                                           and not DONG.match(word)):
            continue
        match = DONG.match(word)
        if match and not names and dong is None:
            dong = (match.group(1), match.group(2))
            continue
        names.append(word)
    text = "".join(names)
    numbers = [f"{n}{suffix}" for n, suffix in NUMBERED.findall(text)]
    core = [part for part in re.split(r"\d+\s*(?:차|단지)|\d+", GENERIC.sub(" ", NUMBERED.sub(" ", text))) for part in part.split()]
    core = [part for part in core if len(part) >= 2]
    return {"dong": dong, "core": core, "numbers": numbers, "apartment": bool(re.search(r"아파트|APT|apt|단지", text))}


def _area(view, regions):
    """The smallest named region, else the map view widened to a searchable size."""
    if regions:
        west, south, east, north = min(regions, key=lambda r: (r[2] - r[0]) * (r[3] - r[1]))
        return west, south, east, north
    if not view:
        return None
    west, south, east, north = view
    if not all(math.isfinite(v) for v in view) or west >= east or south >= north:
        return None
    if east - west > MAX_SPAN[0] or north - south > MAX_SPAN[1]:
        return None
    cx, cy = (west + east) / 2, (south + north) / 2
    half_x, half_y = max(east - west, MIN_SPAN[0]) / 2, max(north - south, MIN_SPAN[1]) / 2
    return cx - half_x, cy - half_y, cx + half_x, cy + half_y


def _query(area, parts):
    west, south, east, north = area
    bbox = f"{south},{west},{north},{east}"
    # Shops, stops and other named points are never sites; skipping them keeps
    # the request light on the shared public Overpass servers.
    clauses = [f'{element}["name"~"{word}"]({bbox});' for word in parts["core"]
               for element in ("way", "relation", 'node["place"]')]
    if parts["dong"]:
        clauses.append(f'nwr["name"~"^{parts["dong"][0]}[0-9]*(동|읍|면|리)"]({bbox});')
    return f"[out:json][timeout:40];({''.join(clauses)});out tags bb 300;"


def _position(element):
    # Overpass gives a node its point and a way/relation its bounds ("out bb").
    if "bounds" in element:
        b = element["bounds"]
        return (b["minlat"] + b["maxlat"]) / 2, (b["minlon"] + b["maxlon"]) / 2
    return float(element["lat"]), float(element["lon"])


def _is_site(element):
    """A mapped area (complex, building, reservoir) or a named place, not a shop or stop."""
    tags = element["tags"]
    if element["type"] == "node":
        return bool(tags.get("place") or tags.get("building"))
    return any(tag in tags for tag in SITE_TAGS) or bool(tags.get("natural") == "water")


def _km(a, b):
    dy = (a[0] - b[0]) * 111.0
    dx = (a[1] - b[1]) * 111.0 * math.cos(math.radians(a[0]))
    return math.hypot(dx, dy)


def _anchor(elements, parts, fallback):
    if not parts["dong"]:
        return fallback
    stem, number = parts["dong"]
    exact = re.compile(rf"^{stem}{number}(동|읍|면|리)")
    loose = re.compile(rf"^{stem}\d*(동|읍|면|리)")
    for pattern in (exact, loose):
        points = [_position(e) for e in elements if pattern.match(e.get("tags", {}).get("name", ""))]
        if points:
            return sum(p[0] for p in points) / len(points), sum(p[1] for p in points) / len(points)
    return fallback


def _score(element, parts, anchor):
    tags, name = element.get("tags", {}), element.get("tags", {}).get("name", "")
    score = 2 if element["type"] in ("way", "relation") else 0
    if tags.get("landuse") == "residential" or tags.get("building"):
        score += 2
    if parts["apartment"] and ("아파트" in name or tags.get("building") == "apartments"
                               or tags.get("landuse") == "residential"):
        score += 1
    if parts["numbers"]:
        found = {f"{n}{s}" for n, s in NUMBERED.findall(name)}
        score += 3 if all(n in found for n in parts["numbers"]) else (-1 if found else 0)
    if parts["dong"] and parts["dong"][0] in name:
        score += 1
    return score - min(_km(_position(element), anchor), 20) * .5 if anchor else score


def _target(element):
    """Largest roof inside a mapped complex, so a click-equivalent selects a building."""
    bounds = element.get("bounds")
    if element["type"] == "node" or not bounds:
        return _position(element), None
    outline = (bounds["minlon"], bounds["minlat"], bounds["maxlon"], bounds["maxlat"])
    if outline[2] - outline[0] > .03 or outline[3] - outline[1] > .03:
        return _position(element), outline
    try:
        rows = mapfeatures._load(outline)
    except Exception:  # Overpass busy or disabled: the complex centre still navigates.
        return _position(element), outline
    identifier = f"{element['type']}/{element['id']}"
    complex_shape = next((shape(row["geometry"]) for row in rows if row["id"].split("-")[0] == identifier), None)
    complex_shape = complex_shape or box(*outline)
    roofs = [row for row in rows if row["feature_type"] == "building"
             and complex_shape.covers(Point(row["longitude"], row["latitude"]))]
    if not roofs:
        return _position(element), outline
    roof = max(roofs, key=lambda row: row["area_m2"])
    return (roof["latitude"], roof["longitude"]), outline


def search(query, view=None, regions=()):
    """Return up to five place results; [] when there is nothing to search."""
    parts = parse(query, [r["label"].split()[-1] for r in regions] + [r["label"] for r in regions])
    area = _area(view, [tuple(r["bbox"]) for r in regions])
    if not parts["core"] or not area or os.getenv("WATER_PROVIDER", "overpass").lower() == "off":
        return []
    key = (tuple(parts["core"]), tuple(parts["numbers"]), parts["dong"], tuple(round(v, 3) for v in area))
    with _cache_lock:
        cached = _cache.get(key)
        if cached and cached[0] > time.monotonic():
            return copy.deepcopy(cached[1])
    payload = osm._request(_query(area, parts))
    if not isinstance(payload, dict) or not isinstance(payload.get("elements"), list):
        raise ValueError("Invalid place search response")
    elements = [e for e in payload["elements"] if e.get("tags", {}).get("name")
                and ("bounds" in e or "lat" in e)]
    centre = ((area[1] + area[3]) / 2, (area[0] + area[2]) / 2)
    anchor = _anchor(elements, parts, centre if view and not regions else None)
    matches = [e for e in elements if all(word in e["tags"]["name"] for word in parts["core"][:1])
               and _is_site(e) and e["tags"].get("highway") is None]
    matches.sort(key=lambda e: -_score(e, parts, anchor))
    results = []
    for rank, element in enumerate(matches[:5]):
        (latitude, longitude), outline = _target(element) if rank == 0 else (_position(element), None)
        if not outline and element.get("bounds"):
            b = element["bounds"]
            outline = (b["minlon"], b["minlat"], b["maxlon"], b["maxlat"])
        outline = outline or (longitude - .002, latitude - .0015, longitude + .002, latitude + .0015)
        results.append({"id": f"osm-{element['type']}-{element['id']}", "label": element["tags"]["name"][:200],
                        "latitude": latitude, "longitude": longitude, "bbox": list(outline),
                        "source": "osm", "kind": "place"})
    with _cache_lock:
        _cache[key] = (time.monotonic() + CACHE_TTL, results)
        while len(_cache) > 256:
            _cache.popitem(last=False)
    return copy.deepcopy(results)

