"""Rebuild the routes and GPX files from saved map and elevation data."""
import argparse
import json
import math
import xml.etree.ElementTree as ET
from bisect import bisect_right
from pathlib import Path

DATA = Path(__file__).resolve().parents[1] / "data/osm"
OSM_CREDIT = "© OpenStreetMap contributors"
OSM_LICENCE = "https://opendatacommons.org/licenses/odbl/1-0/"
WALK_SOURCE = "https://www.swisstopo.admin.ch/en/time-management"
STEP_M = 20
SMOOTH_M = 100
CLIMB_M = 5
LENGTH_TOLERANCE = 0.15
POINT_M = 100
EARTH_M = 6371008.8


def read(path):
    return json.loads(path.read_text(encoding="utf-8"))


def load(id, dir):
    folder = Path(dir) / id
    return tuple(read(folder / f"{name}.json") for name in ("config", "osm", "dem"))


def join(ways):
    """Join in the given order, reversing individual ways when needed."""
    parts = [[list(point) for point in way["points"]] for way in ways]
    if not parts or any(len(part) < 2 for part in parts):
        raise ValueError("Expected route ways with two or more points each")
    line = parts[0][:]
    if len(parts) > 1 and line[-1] not in (parts[1][0], parts[1][-1]):
        line.reverse()
    for part in parts[1:]:
        if line[-1] == part[-1]:
            part.reverse()
        if line[-1] != part[0]:
            raise ValueError("Consecutive ways do not share an endpoint")
        line.extend(part[1:])
    return line


def distance(a, b):
    lat1, lat2 = math.radians(a[0]), math.radians(b[0])
    dlon = math.radians(b[1] - a[1])
    h = math.sin((lat2 - lat1) / 2) ** 2 + math.cos(lat1) * math.cos(lat2) * math.sin(dlon / 2) ** 2
    return 2 * EARTH_M * math.asin(math.sqrt(min(1, h)))


def distances(line):
    result = [0.0]
    for a, b in zip(line, line[1:]):
        result.append(result[-1] + distance(a, b))
    return result


def densify(line):
    """Keep every mapped point, so bends stay, and add points where a leg is over 20 m."""
    result = line[:1]
    for a, b in zip(line, line[1:]):
        parts = math.ceil(distance(a, b) / STEP_M)
        result += [between(a, b, k / parts) for k in range(1, parts)] + [b]
    return result


def between(a, b, share):
    return [y + (z - y) * share for y, z in zip(a, b)]


def nearest(point, line, along):
    """Return metres off the line and metres along it at the closest point."""
    lat_scale = math.pi * EARTH_M / 180
    lon_scale = lat_scale * math.cos(math.radians(point[0]))
    xy = [((lat - point[0]) * lat_scale, (lon - point[1]) * lon_scale) for lat, lon in line]
    best = (math.inf, None)
    for i, ((y, x), (ay, ax)) in enumerate(zip(xy, xy[1:])):
        dy, dx = ay - y, ax - x
        square = dy * dy + dx * dx
        t = max(0, min(1, -(y * dy + x * dx) / square)) if square else 0
        offset = math.hypot(y + dy * t, x + dx * t)
        if offset < best[0]:
            best = (offset, along[i] + t * (along[i + 1] - along[i]))
    return best


def height(point, dem):
    """Bilinear interpolation relative to the centre of the first pixel."""
    lat, lon = point
    y = (dem["north"] - lat) / dem["dy"] - 0.5
    x = (lon - dem["west"]) / dem["dx"] - 0.5
    rows = dem["rows"]
    if not (0 <= y <= len(rows) - 1 and 0 <= x <= len(rows[0]) - 1):
        return None
    row, col = math.floor(y), math.floor(x)
    south, east = min(row + 1, len(rows) - 1), min(col + 1, len(rows[0]) - 1)
    dy, dx = y - row, x - col
    cells = (rows[row][col], rows[row][east], rows[south][col], rows[south][east])
    weights = ((1 - dy) * (1 - dx), (1 - dy) * dx, dy * (1 - dx), dy * dx)
    neighbours = [(cell, weight) for cell, weight in zip(cells, weights) if weight]
    if any(cell is None for cell, _ in neighbours):
        return None
    return sum(cell * weight for cell, weight in neighbours)


def smooth(heights, along, loop, window):
    """Average the height every 10 m across the window, so uneven points weigh the same."""
    length = along[-1]

    def at(d):
        d = d % length if loop else d
        i = min(max(bisect_right(along, d), 1), len(along) - 1)
        return heights[i - 1] + (heights[i] - heights[i - 1]) * (d - along[i - 1]) / (along[i] - along[i - 1])

    result = []
    for d in along[:-1] if loop else along:
        reach = window / 2 if loop else min(window / 2, d, length - d)
        steps = math.ceil(reach / 10) or 1
        result.append(sum(at(d + reach * k / steps) for k in range(-steps, steps + 1)) / (2 * steps + 1))
    return result + result[:1] if loop else result


def climb(heights, loop, threshold):
    """Count confirmed rises and falls between extrema."""
    if loop:
        i = heights.index(min(heights))
        heights = heights[i:-1] + heights[:i + 1]
    up = down = 0.0
    low = high = heights[0]
    direction = 0
    for value in heights[1:]:
        if direction <= 0 and value - low >= threshold:
            if direction == -1:
                down += high - low
            direction, high = 1, value
        elif direction >= 0 and high - value >= threshold:
            if direction == 1:
                up += high - low
            direction, low = -1, value
        elif direction == 1:
            high = max(high, value)
        elif direction == -1:
            low = min(low, value)
        else:
            low, high = min(low, value), max(high, value)
    if direction == 1:
        up += high - low
    elif direction == -1:
        down += high - low
    return up, down


def inside(point, ring):
    lat, lon = point
    contained = False
    for (y, x), (ay, ax) in zip(ring, ring[1:] + ring[:1]):
        if min(y, ay) <= lat <= max(y, ay) and min(x, ax) <= lon <= max(x, ax):
            if abs((lat - y) * (ax - x) - (lon - x) * (ay - y)) < 1e-12:
                return True
        if (y > lat) != (ay > lat) and lon < x + (ax - x) * (lat - y) / (ay - y):
            contained = not contained
    return contained


def rounded(value, digits=0):
    if value is None or not math.isfinite(value):
        return None
    return round(value, digits) if digits else round(value)


def make(config, osm, dem):
    source = config["source"]
    loop = config["loop"]
    settings = config["osm"]
    official = config["official"]
    checks = []
    line = []

    def check(name, ok, value, limit):
        checks.append(dict(name=name, ok=ok, value=value, limit=limit))

    if source == "openstreetmap":
        ids = [way["id"] for way in osm["ways"]]
        if ids == settings["ways"]:
            try:
                line = join(osm["ways"])
            except ValueError:
                check("ways", False, False, True)
        connected = len(line) >= 2 and (not loop or line[0] == line[-1])
        check("connected", connected, connected, True)
        if not connected:
            line = []
    elif source is not None:
        raise ValueError(f"Unknown route source: {source}")

    sampled = densify(line)
    along = distances(sampled)
    nodes = {p["id"]: p for p in osm["points"] + osm.get("anchors", [])}
    points = []
    offsets = []
    locations = []
    for ref in settings["points"]:
        node = ref if isinstance(ref, int) else ref["node"]
        saved = nodes.get(node, {})
        lat, lon = saved.get("lat"), saved.get("lon")
        point = dict(node=node, name=saved.get("name"), name_en=saved.get("name_en"))
        if isinstance(ref, dict):
            point.update(ref)
        location = [lat, lon] if lat is not None and lon is not None else None
        offset, dist = nearest(location, sampled, along) if location and sampled else (math.inf, None)
        if node is not None:
            offsets.append(offset)
        if location:
            locations.append(location)
        points.append(dict(point, lat=lat, lon=lon, ele=rounded(height(location, dem), 1) if location else None,
                           dist_m=rounded(dist)))

    up = down = None
    profile = []
    length = along[-1] if sampled else None
    heights = [height(p, dem) for p in sampled]
    if sampled:
        def anchor_offset(ref, endpoint=None):
            anchor = nodes.get(ref, {})
            if "lat" not in anchor or "lon" not in anchor:
                return math.inf
            location = [anchor["lat"], anchor["lon"]]
            locations.append(location)
            return distance(location, endpoint) if endpoint else nearest(location, sampled, along)[0]

        error = abs(length / official["length_m"] - 1)
        check("length", error <= LENGTH_TOLERANCE, round(error, 3), LENGTH_TOLERANCE)
        offset = max([anchor_offset(settings.get("start"))] + offsets)
        check("points", offset <= POINT_M, rounded(offset, 1), POINT_M)
        end = settings.get("end", points[-1]["node"] if points else None)
        end_offset = anchor_offset(end, sampled[-1]) if not loop else None
        outside = sum(not sum(inside(p, ring) for ring in osm["park"]) % 2 for p in line + sampled + locations)
        check("park", outside == 0 or bool((config.get("outside_note") or "").strip()), outside, 0)
        if end_offset is not None:
            check("end", end_offset <= POINT_M, rounded(end_offset, 1), POINT_M)
        if None in heights:
            check("height", False, heights.count(None), 0)
        else:
            heights = smooth(heights, along, loop, SMOOTH_M)
            up, down = climb(heights, loop, CLIMB_M)
        profile = [[round(lat, 6), round(lon, 6), rounded(ele, 1), round(d, 1)]
                   for (lat, lon), ele, d in zip(sampled, heights, along)]

    known_heights = [h for h in heights if h is not None]
    length, up, down = rounded(length), rounded(up), rounded(down)
    walk = round(length * .015 + up * .15 + down * .075) if up is not None else None
    reason = "no_source" if source is None else "checks" if not sampled or not all(c["ok"] for c in checks) else None
    return dict(id=config["id"], status="unverified" if reason else "verified", reason=reason,
                label=dict(source=source, date=osm["fetched"], tracks=0, method="1.0",
                           credit=f"{osm['attribution']}, {osm['licence_url']}. {dem['credit']}"),
                length_m=length, up_m=up, down_m=down, high_m=rounded(max(known_heights, default=None)),
                low_m=rounded(min(known_heights, default=None)), walk_min=walk, walk_source=WALK_SOURCE,
                official=official, outside_note=config.get("outside_note"), checks=checks, points=points,
                profile=profile)


def gpx(route):
    if route["status"] != "verified":
        raise ValueError("Route is not verified")
    label = route["label"]
    root = ET.Element("gpx", version="1.1", creator="npdb by Outsiders", xmlns="http://www.topografix.com/GPX/1/1")
    metadata = ET.SubElement(root, "metadata")
    ET.SubElement(metadata, "name").text = route["id"]
    ET.SubElement(metadata, "desc").text = (
        f"Route method {label['method']}. Source: {label['source']}, snapshot {label['date']}. "
        f"Height comes from a 30 m surface model. We did not walk this route. {label['credit']}")
    copyright = ET.SubElement(metadata, "copyright", author=OSM_CREDIT)
    ET.SubElement(copyright, "license").text = OSM_LICENCE

    def position(parent, tag, lat, lon, ele):
        element = ET.SubElement(parent, tag, lat=f"{lat:.6f}", lon=f"{lon:.6f}")
        if ele is not None:
            ET.SubElement(element, "ele").text = str(ele)
        return element

    for p in route["points"]:
        name = p["name"] or p["name_en"]
        if name and p["lat"] is not None:
            wpt = position(root, "wpt", p["lat"], p["lon"], p["ele"])
            ET.SubElement(wpt, "name").text = name
    track = ET.SubElement(root, "trk")
    ET.SubElement(track, "name").text = route["id"]
    segment = ET.SubElement(track, "trkseg")
    for lat, lon, ele, _ in route["profile"]:
        position(segment, "trkpt", lat, lon, ele)
    ET.indent(root)
    return ET.tostring(root, encoding="utf-8", xml_declaration=True).decode("utf-8") + "\n"


def build(dir):
    for path in sorted(Path(dir).glob("*/config.json")):
        folder = path.parent
        route = make(*load(folder.name, dir))
        if route["id"] != folder.name:
            raise ValueError(f"Route id differs from folder {folder.name}")
        text = json.dumps(route, ensure_ascii=False, indent=2, allow_nan=False) + "\n"
        (folder / "route.json").write_text(text, encoding="utf-8")
        track = folder / f"{route['id']}.gpx"
        if route["status"] == "verified":
            track.write_text(gpx(route), encoding="utf-8")
        else:
            track.unlink(missing_ok=True)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("command", choices=["build"])
    parser.parse_args()
    build(DATA)
