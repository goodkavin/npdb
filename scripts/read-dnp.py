"""Read DNP park offices, phones and closures. Only fetch needs a connection."""
import argparse
import csv
import io
import json
import re
import time
from datetime import date
from html import unescape
from html.parser import HTMLParser
from http.client import HTTPException
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.parse import parse_qs, urlencode, urljoin, urlsplit, urlunsplit
from urllib.request import Request, urlopen

from dnp_parse import (PREFIX, PREPARING, THAI, check_location, clean, closure_as_of,
                       english_name, language_periods, park_key, parse_closures, phone_numbers, thai_name)

DATA = Path(__file__).resolve().parents[1] / "data"
CACHE = DATA.parent / ".cache"
PORTAL = "https://portal.dnp.go.th/Content/nationalpark?contentId=33767"
DATASET = "https://data.go.th/dataset/gdpublish-dataset-03-11-01"
BASE = "https://catalog.dnp.go.th/dataset/"
PHONES = BASE + "tel-park"
NAMES = BASE + "nationalparksname"
ATTRACTIONS = BASE + "typesofattractionsinnp"
USER_AGENT = "npdb-reader"
CATALOG = "https://catalog.dnp.go.th/api/3/action/package_show?"
TAB_NAME = re.compile(r"อุทยานแห่งชาติ\s*\([^()]+\)")


class Downloader:
    def __init__(self):
        self.last_request = None

    def get(self, url):
        if urlsplit(url).scheme != "https":
            raise ValueError(f"Expected an HTTPS URL / {url}")
        for attempt in range(2):
            if self.last_request is not None:
                time.sleep(max(0, 3 - (time.monotonic() - self.last_request)))
            try:
                request = Request(url, headers={"User-Agent": USER_AGENT})
                with urlopen(request, timeout=25) as response:
                    if urlsplit(response.url).scheme != "https":
                        raise ValueError(f"Redirected outside HTTPS / {url}")
                    return response.read()
            except (OSError, HTTPException):
                if attempt:
                    raise
            finally:
                self.last_request = time.monotonic()


class SheetLinks(HTMLParser):
    def __init__(self, html):
        super().__init__()
        self.iframes = []
        self.tabs = []
        self.current = []
        self.feed(html)

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "iframe":
            self.iframes.append(attrs.get("src", ""))
        if tag in ("li", "a"):
            gid = attrs.get("data-gid") or parse_qs(urlsplit(attrs.get("href", "")).query).get("gid", [""])[0]
            match = re.fullmatch(r"sheet-button-(\d+)", attrs.get("id", ""))
            self.current.append((tag, match[1] if match else gid, []))

    def handle_data(self, data):
        for _, _, parts in self.current:
            parts.append(data)

    def handle_endtag(self, tag):
        if self.current and self.current[-1][0] == tag:
            _, gid, parts = self.current.pop()
            if gid.isdecimal():
                self.tabs.append((clean("".join(parts)), gid))


def closure_files(get):
    portal_url = PORTAL
    links = SheetLinks(get(portal_url).decode("utf-8-sig"))
    for src in links.iframes:
        url = urlsplit(urljoin(portal_url, src))
        if url.hostname == "docs.google.com" and re.fullmatch(r"/spreadsheets/(?:d/e|d)/[^/]+/pubhtml(?:/sheet)?", url.path):
            break
    else:
        raise ValueError("DNP closure page has no published Google Sheet iframe")

    base = url._replace(path=url.path.removesuffix("/sheet"), query="", fragment="")
    sheet_html = get(urlunsplit(base)).decode("utf-8-sig")
    tabs = SheetLinks(sheet_html).tabs
    # Google also publishes the tab names and gids as JavaScript objects.
    for item in re.findall(r"items\.push\s*\(\s*\{([^}]+)\}", sheet_html):
        name = re.search(r"""["']?\bname["']?\s*:\s*("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*')""", item)
        gid = re.search(r"""["']?\bgid["']?\s*:\s*["']?(\d+)""", item)
        if name and gid:
            title = re.sub(r"\\u([0-9a-fA-F]{4})", lambda m: chr(int(m[1], 16)), name[1][1:-1])
            tabs.append((clean(unescape(title)), gid[1]))
    candidates = {}
    for name, gid in tabs:
        if TAB_NAME.fullmatch(name):
            years = [int(year) for year in re.findall(r"(?<!\d)(20\d\d|25\d\d)(?!\d)", name)]
            candidates[gid] = max((year - 543 if year >= 2500 else year for year in years), default=0)
    if not candidates:
        raise ValueError("Published Google Sheet has no อุทยานแห่งชาติ (...) tab")
    gid = max(candidates, key=candidates.get)
    sheet_url = base._replace(path=base.path + "/sheet", query=urlencode({"headers": "false", "gid": gid}))
    sheet = get(urlunsplit(sheet_url))
    html = sheet.decode("utf-8-sig")
    closure_as_of(html)
    rows = parse_closures(html)
    if not rows or any(period["kind"] == "unreadable" for row in rows for period in row["periods"]):
        raise ValueError("Closure sheet has no rows or contains unreadable periods")
    return {"closures.html": sheet}


def catalog_csv(get, package, encoding, columns):
    metadata = json.loads(get(CATALOG + urlencode({"id": package})))
    if not metadata["success"]:
        raise ValueError(f"Catalog package lookup failed / {package}")
    resources = [r for r in metadata["result"]["resources"]
                 if r["format"].strip().lower() == "csv" and r.get("url")]
    if not resources:
        raise ValueError(f"Catalog package has no CSV / {package}")
    resource = max(resources, key=lambda r: r.get("last_modified") or r.get("created") or "")
    payload = get(urljoin(CATALOG, resource["url"]))
    rows = csv.DictReader(io.StringIO(payload.decode(encoding), newline=""))
    if not columns <= set(rows.fieldnames or []) or next(rows, None) is None:
        raise ValueError(f"Unexpected catalog CSV schema / {package}")
    return payload


def save(cache, files):
    staged = []
    try:
        for name, payload in files.items():
            with NamedTemporaryFile(dir=cache, delete=False) as stream:
                staged.append((name, Path(stream.name)))
                stream.write(payload)
        for name, temp in staged:
            temp.chmod(0o644)
            temp.replace(cache / name)
    finally:
        for _, temp in staged:
            temp.unlink(missing_ok=True)


def fetch():
    get = Downloader().get
    files = closure_files(get)
    for name, package, encoding, columns in [
        ("phones", "tel-park", "utf-8-sig", {"หน่วยงาน", "ชื่อหน่วยงาน", "เบอร์สำนักงาน", "จังหวัด", "Lat", "Long"}),
        ("names", "nationalparksname", "cp874", {PREFIX, "จังหวัด", "URL"}),
        ("typesofattractionsinnp", "typesofattractionsinnp", "cp874", {"ชื่ออุทยานแห่งชาติ", "Latitude", "Longtitude"}),
        ("closures", "dataset_03_11_01", "utf-8-sig", {"ชื่อหน่วยงาน", "latitude", "longitude"}),
    ]:
        files[name + ".csv"] = catalog_csv(get, package, encoding, columns)
    files["checked.json"] = encoded(dict(checked=date.today().isoformat()))
    CACHE.mkdir(exist_ok=True)
    save(CACHE, files)


# Keep the same page addresses when the English spelling changes.
IDS = {
    "jedkod-pongkonsao": "chet-kot-pong-kon-sao",
    "chaloem-phra-kiat-thai-prachan": "chaloem-phrakiat-thai-prachan",
    "ao-sayam": "ao-siam",
    "phu-laenkha": "phu-laen-kha",
    "nanthaburi": "nunthaburi",
    "tham-pha-tai": "tham-pha-thai",
    "khun-phawo": "khun-phra-wo",
    "doi-soi-malai-mai-klay-pen-hin": "doi-soi-malai-mai-klai-pen-hin",
    "doi-soi-malai": "doi-soi-malai-mai-klai-pen-hin",
    "phu-chi-fa": "phu-chi-fa-forest",
}

PROVINCES = {
    "north": {
        "เชียงใหม่": "Chiang Mai", "เชียงราย": "Chiang Rai", "ลำปาง": "Lampang", "ลำพูน": "Lamphun",
        "แม่ฮ่องสอน": "Mae Hong Son", "น่าน": "Nan", "พะเยา": "Phayao", "แพร่": "Phrae", "อุตรดิตถ์": "Uttaradit",
    },
    "northeast": {
        "ขอนแก่น": "Khon Kaen", "ชัยภูมิ": "Chaiyaphum", "นครพนม": "Nakhon Phanom", "นครราชสีมา": "Nakhon Ratchasima",
        "มุกดาหาร": "Mukdahan", "เลย": "Loei", "สกลนคร": "Sakon Nakhon", "ศรีสะเกษ": "Si Sa Ket",
        "หนองบัวลำภู": "Nong Bua Lam Phu", "อุดรธานี": "Udon Thani", "อุบลราชธานี": "Ubon Ratchathani",
    },
    "central": {
        "กำแพงเพชร": "Kamphaeng Phet", "พิษณุโลก": "Phitsanulok", "เพชรบูรณ์": "Phetchabun",
        "สระบุรี": "Saraburi", "สุโขทัย": "Sukhothai", "สุพรรณบุรี": "Suphan Buri",
    },
    "east": {
        "จันทบุรี": "Chanthaburi", "ตราด": "Trat", "ปราจีนบุรี": "Prachin Buri", "ระยอง": "Rayong", "สระแก้ว": "Sa Kaeo",
    },
    "west": {
        "กาญจนบุรี": "Kanchanaburi", "ตาก": "Tak", "ประจวบคีรีขันธ์": "Prachuap Khiri Khan",
        "เพชรบุรี": "Phetchaburi", "ราชบุรี": "Ratchaburi",
    },
    "south": {
        "กระบี่": "Krabi", "ชุมพร": "Chumphon", "ตรัง": "Trang", "นครศรีธรรมราช": "Nakhon Si Thammarat",
        "นราธิวาส": "Narathiwat", "ปัตตานี": "Pattani", "พังงา": "Phang Nga", "พัทลุง": "Phatthalung",
        "ภูเก็ต": "Phuket", "ยะลา": "Yala", "ระนอง": "Ranong", "สงขลา": "Songkhla", "สตูล": "Satun",
        "สุราษฎร์ธานี": "Surat Thani",
    },
}
REGION = {th: region for region, names in PROVINCES.items() for th in names}


# Destination park, row holding its point, expected coordinates.
MOVED = {
    "ao-phang-nga": ("hat-khanom-mu-ko-thale-tai", (8.4052, 98.5081)),
    "hat-khanom-mu-ko-thale-tai": ("hat-chao-mai", (9.1081, 99.9025)),
    "hat-chao-mai": ("hat-noppharat-thara-mu-ko-phi-phi", (7.4128, 99.345)),
    "hat-noppharat-thara-mu-ko-phi-phi": ("ao-phang-nga", (8.0472, 98.7991)),
    "budo-su-ngai-padi": ("namtok-sipo", (6.5, 101.6362)),
    "namtok-sipo": ("namtok-sai-khao", (6.2717, 101.6409)),
    "namtok-sai-khao": ("bang-lang", (6.6573, 101.0955)),
    "bang-lang": ("budo-su-ngai-padi", (6.1994, 101.172)),
}
MAINLAND = {
    "mu-ko-ang-thong": ("Surat Thani town", (9.1503, 99.3266)),
    "mu-ko-similan": ("Thai Mueang", (8.5716, 98.2297)),
    "tarutao": ("La-ngu", (6.8606, 99.7222)),
}


def office(point):
    return dict(lat=point[0], long=point[1], of="office")


def locations(raw, attractions):
    corrections = []
    result = {}
    reviewed = {row: point for row, point in MOVED.values()}
    reviewed.update({key: point for key, (_, point) in MAINLAND.items()})
    if not reviewed.keys() <= raw.keys():
        raise ValueError("Reviewed office rows changed. Check the park IDs.")
    for key, point in sorted(raw.items()):
        before = check_location(key, point, attractions[key], reviewed.get(key))
        row = key
        if key in MOVED:
            row, expected = MOVED[key]
            if raw[row] != expected:
                raise ValueError(f"{row} office point changed. Check the correction for {key}.")
            reason = "Office points shifted between rows. The other point matches this park's attractions."
        elif key in MAINLAND:
            reason = "Kept the mainland office in " + MAINLAND[key][0] + "."
        result[key] = office(raw[row])
        if key in reviewed:
            after = check_location(key, raw[row], attractions[key], reviewed[row])
            if key in MOVED and after >= 0.5:
                raise ValueError(f"{key} attraction evidence changed. Review the office point.")
            corrections.append(dict(park_id=key, from_row=row, raw=office(point), location=result[key],
                                    reason=reason, before_km=round(before, 3), after_km=round(after, 3)))
    return result, corrections


def records(folder, name):
    encoding = "utf-8-sig" if name in ("phones", "closures") else "cp874"
    with (folder / (name + ".csv")).open(encoding=encoding, newline="") as stream:
        for row in csv.DictReader(stream):
            if row.get("หน่วยงาน", PREFIX) == PREFIX:
                yield row


def directory(folder, name, field):
    result = {}
    for row in records(folder, name):
        key = park_key(row[field])
        if key in result:
            raise ValueError(f"Duplicate {name} row for {key}")
        result[key] = row
    return result


def attraction_points(folder, ids):
    points = {key: [] for key in ids.values()}
    for file, field, lat, lon in [
        ("typesofattractionsinnp", "ชื่ออุทยานแห่งชาติ", "Latitude", "Longtitude"),
        ("closures", "ชื่อหน่วยงาน", "latitude", "longitude"),
    ]:
        for row in records(folder, file):
            pair = [row[k].strip() for k in (lat, lon)]
            # Some cells are blank or contain several decimal points.
            if all(re.fullmatch(r"\d+(?:\.\d+)?", v) for v in pair):
                points[ids[park_key(row[field])]].append(tuple(map(float, pair)))
    return points


REASONS = {
    "ปิดประจำปี": "Annual closure",
    "ปิดชั่วคราว": "Temporarily closed",
    "ปิดชั่วคราว เนื่องจากมีการก่อสร้าง": "Temporarily closed for construction",
    "ปิดชั่วคราว เนื่องจากพบรอยสอยโคร่ง": "Temporarily closed after signs of a tiger were found",
    "ปิดชั่วคราว เนื่องจากพบเห็นร่องรอยเสือโคร่ง": "Temporarily closed after signs of a tiger were found",
    "ปิดชั่วคราว เนื่องจาก ช้างป่า": "Temporarily closed due to wild elephants",
    "ปิดชั่วคราว เนื่องจากปริมาณน้ำน้อย": "Temporarily closed due to low water levels",
    "ปิดชั่วคราว เนื่องจากเริ่มผลิใบและดอกร่วงโรย": "Temporarily closed as leaves emerge and flowers fade",
}


def reason(text):
    parts = []
    for part in re.split(r"[-–\u2014−]{3,}", text):
        th = re.split("[A-Za-z]", part)[0].strip()
        if re.search(THAI, th) and th.strip("- ") != "ปิดประจำปี":
            parts.append(th)
    th = " ".join(parts) or ("ปิดประจำปี" if "ปิดประจำปี" in text else "")
    return dict(th=th, en=REASONS.get(th)) if th else None


def closures(rows, ids, additions):
    result = []
    for row in rows:
        if not row["periods"]:
            continue
        if any(p["kind"] == "unreadable" for p in row["periods"]):
            raise ValueError("Unreadable period for " + row["park_th"])
        key = ids[park_key(row["park_th"])]
        th = row["what_th"]
        names = additions.get(key, {}).get("closure_names", [])
        en = next((n["en"] for n in names if n["th"] == th), row["what_en"])
        name = dict(th=th, en=en if en and not re.search(THAI, en) else None)
        result.append(dict(park_id=key, name=name, reason=reason(row["reason"]), scope=row["scope"],
                           periods=row["periods"], mismatch=row["mismatch"], colour_mismatch=row["colour_mismatch"],
                           english_periods=language_periods(row["raw"], thai=False) if row["mismatch"] else None))
    return sorted(result, key=lambda c: c["park_id"])


def encoded(value):
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def build(folder):
    stamp = folder / "checked.json"
    if not stamp.is_file():
        raise SystemExit(f"Missing checked.json in DNP cache: {folder}")
    dates = json.loads(stamp.read_bytes())
    checked = dates["checked"]
    table_checked = dates.get("closures_checked", checked)
    html = (folder / "closures.html").read_text(encoding="utf-8-sig")
    rows = parse_closures(html)
    english = {}
    for row in rows:
        key = park_key(row["park_th"])
        name = english_name(row["park_en"])
        # Doi Soi Malai also has a row under its shorter name.
        if key not in english or len(name) > len(english[key]):
            english[key] = name
    ids = {}
    for key, name in english.items():
        slug = re.sub("[^a-z0-9]+", "-", name.lower()).strip("-")
        ids[key] = IDS.get(slug, slug)
    phones = directory(folder, "phones", "ชื่อหน่วยงาน")
    names = directory(folder, "names", PREFIX)
    if len(ids) != 156 or len(set(ids.values())) != 156 or not ids.keys() == phones.keys() == names.keys():
        raise ValueError("Expected the same 156 parks in all three sources")
    raw = {ids[k]: (float(r["Lat"]), float(r["Long"])) for k, r in phones.items()}
    offices, changes = locations(raw, attraction_points(folder, ids))
    parks = []
    labels = {"(บ้านพัก)": "Lodging", "(จนท.)": "Staff"}
    for key, slug in sorted(ids.items(), key=lambda pair: pair[1]):
        phone, row = phones[key], names[key]
        provinces = list(dict.fromkeys(clean(r["จังหวัด"]) for r in (phone, row) if clean(r["จังหวัด"])))
        numbers = phone_numbers(phone["เบอร์สำนักงาน"])
        for item in numbers:
            label = item["label"]
            item["label"] = dict(th=label, en=labels[label]) if label else None
        preparing = any(re.search(PREPARING, v) for v in (phone["ชื่อหน่วยงาน"], row[PREFIX]))
        parks.append(dict(id=slug, name=dict(th=thai_name(row[PREFIX]), en=english[key]), region=REGION[provinces[0]],
                          provinces=[dict(th=p, en=PROVINCES[REGION[p]][p]) for p in provinces], preparing=preparing,
                          phones=numbers, official_url=row["URL"].strip(), location=offices[slug]))
    additions = json.loads((DATA / "parks.json").read_bytes())
    table = closures(rows, ids, additions)
    output = DATA / "dnp"
    output.mkdir(exist_ok=True)
    save(output, {
        "parks.json": encoded(dict(sources=dict(phones=PHONES, names=NAMES, closures=PORTAL), checked=checked, parks=parks)),
        "closures.json": encoded(dict(source=PORTAL, dataset=DATASET, as_of=closure_as_of(html),
                                 checked=table_checked, closures=table)),
        "corrections.json": encoded(dict(sources=dict(phones=PHONES, attractions=ATTRACTIONS, closures=DATASET),
                                         checked=checked, corrections=changes)),
    })
    print(f"{len(parks)} parks, {len(table)} closure rows, {len(changes)} reviewed offices")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="action", required=True)
    commands.add_parser("fetch")
    commands.add_parser("build").add_argument("--from", dest="folder", type=Path, default=CACHE)
    args = parser.parse_args()
    if args.action == "fetch":
        fetch()
    else:
        build(args.folder)
