"""Read DNP's published sheet and evaluate its closure periods."""
import re
import math
import unicodedata
from datetime import date
from functools import cache
from html.parser import HTMLParser

THAI_MONTHS = (
    "มกราคม กุมภาพันธ์ มีนาคม เมษายน พฤษภาคม มิถุนายน กรกฎาคม สิงหาคม "
    "กันยายน ตุลาคม พฤศจิกายน ธันวาคม"
).split()
ENGLISH_MONTHS = (
    "January February March April May June July August September October November December"
).split()
DASH = r"[-–\u2014−]"
THAI = r"[ก-๙]"


def clean(text):
    return " ".join(text.split())


class SheetRows(HTMLParser):
    def __init__(self):
        super().__init__()
        self.rows = []
        self.row = None
        self.cell = None

    def handle_starttag(self, tag, attrs):
        if tag == "tr":
            self.row = []
        elif tag == "td" and self.row is not None:
            self.cell = []
            self.row.append((dict(attrs), self.cell))
        elif tag == "br" and self.cell is not None:
            self.cell.append("\n")

    def handle_data(self, data):
        if self.cell is not None:
            self.cell.append(data)

    def handle_endtag(self, tag):
        if tag == "td":
            self.cell = None
        elif tag == "tr" and self.row is not None:
            self.rows.append(self.row)
            self.row = None


def logical_rows(rows):
    """Expand sheet spans into column positions, carrying rowspans forward."""
    carried = {}
    for row in rows:
        cells = {col: value for col, (value, _) in carried.items()}
        carried = {col: (value, left - 1) for col, (value, left) in carried.items() if left > 1}
        col = 0
        for attrs, parts in row:
            while col in cells:
                col += 1
            value = "".join(parts)
            rowspan = int(attrs.get("rowspan", 1))
            for offset in range(int(attrs.get("colspan", 1))):
                cells[col] = value if offset == 0 else ""
                if rowspan > 1:
                    carried[col] = (cells[col], rowspan - 1)
                col += 1
        yield cells


def date_pattern(months, optional_month=False):
    month = "(" + "|".join(map(re.escape, months)) + ")" + ("?" if optional_month else "")
    return rf"(?<!\d)(\d{{1,2}})(?!\d)\s*{month}(?:\s*(\d{{4}})(?!\d))?"


@cache
def period_patterns(months):
    day = date_pattern(months)
    start = date_pattern(months, optional_month=True)
    # A missing separator is unambiguous when both dates spell out their months.
    return re.compile(rf"{start}\s*{DASH}{{1,2}}\s*{day}|{day}\s*{day}", re.I)


def period_bounds(groups, months):
    d1, m1, y1, d2, m2, y2 = groups
    offset = 543 if months[0] == THAI_MONTHS[0] else 0
    m1 = months.index((m1 or m2).lower()) + 1
    m2 = months.index(m2.lower()) + 1
    d1, d2 = int(d1), int(d2)
    if y1 or y2:
        wraps = (m1, d1) > (m2, d2)
        start = int(y1 or y2) - offset - (not y1 and wraps)
        end = int(y2 or y1) - offset + (not y2 and wraps)
        a, b = date(start, m1, d1), date(end, m2, d2)
        if a > b:
            raise ValueError("reversed dated range")
        return {"kind": "dated", "from": a.isoformat(), "to": b.isoformat()}
    date(2000, m1, d1)
    date(2000, m2, d2)
    return {"kind": "annual", "from": f"{m1:02}-{d1:02}", "to": f"{m2:02}-{d2:02}"}


def language_periods(text, thai):
    months = tuple(THAI_MONTHS if thai else map(str.lower, ENGLISH_MONTHS))
    events = []
    for match in period_patterns(months).finditer(text):
        groups = match.groups()
        try:
            period = period_bounds(groups[:6] if groups[0] else groups[6:], months)
        except ValueError:
            period = {"kind": "unreadable"}
        events.append((match.start(), match.end(), period))

    day = date_pattern(months).removeprefix(r"(?<!\d)")
    since = rf"ตั้งแต่\s*{day}" if thai else rf"(?:from\s*{day}|{day}\s*onwards)"
    indefinite = r"ปิด\s*(?:ไม่มีกำหนด|ตลอดทั้งปี)" if thai else r"indefinite closure|closed all year(?: round)?"
    for match in re.finditer(rf"{since}|{indefinite}", text, re.I):
        if any(start <= match.start() < end or match.start() <= start < match.end()
               for start, end, _ in events):
            continue
        groups = [group for group in match.groups() if group is not None]
        period = {"kind": "indefinite"}
        if groups:
            day_number, month = groups[:2]
            month = months.index(month.lower()) + 1
            year = int(groups[2]) - (543 if thai else 0) if len(groups) == 3 else None
            try:
                start = date(year if year is not None else 2000, month, int(day_number))
                period = {"kind": "since", "from": start.isoformat() if year is not None else start.isoformat()[5:]}
            except ValueError:
                period = {"kind": "unreadable"}
        events.append((match.start(), match.end(), period))
    return [period for _, _, period in sorted(events, key=lambda event: event[0])]


def parse_periods(raw):
    periods = []
    mismatch = False
    for part in re.split(rf"{DASH}{{3,}}", raw):
        if not re.sub(DASH, "", part).strip():
            continue
        th = language_periods(part, thai=True)
        en = language_periods(part, thai=False)
        periods.extend(th or en or [{"kind": "unreadable"}])
        th_ranges = [period for period in th if period["kind"] in ("annual", "dated")]
        en_ranges = [period for period in en if period["kind"] in ("annual", "dated")]
        mismatch |= bool(th_ranges and en_ranges and th_ranges != en_ranges)
    return periods, mismatch


def site_names(text):
    th, en = [], []
    for line in text.splitlines():
        line = clean(line)
        first_english = re.search(r"[A-Za-z]", line)
        if first_english and re.search(THAI, line[:first_english.start()]):
            th.append(line[:first_english.start()].strip())
            en.append(line[first_english.start():])
        elif re.search(THAI, line):
            th.append(line)
        elif first_english:
            en.append(line)
    return " ".join(th), " ".join(en)


def cell_colours(html):
    """Sheet class -> DNP's own state for the day in the date column."""
    states = {"#c00000": "closed", "#a8d08d": "open"}
    css = re.findall(r"\.waffle\s+\.(s\d+)\s*\{([^}]*)\}", html)
    found = ((name, re.search(r"background-color:\s*(#\w+)", rule)) for name, rule in css)
    return {name: states[colour[1]] for name, colour in found if colour and colour[1] in states}


def colour_disagrees(physical, colours, periods):
    """DNP's red or green cell contradicts the period written beside it."""
    for attrs, parts in physical:
        match = re.fullmatch(r"(\d{1,2})/(\d{1,2})/(\d{4})", clean("".join(parts)))
        if match:
            day = date(int(match[3]), int(match[2]), int(match[1]))
            state = next((colours[c] for c in attrs.get("class", "").split() if c in colours), None)
            if state is None:
                raise ValueError("Closure row has no red or green date cell")
            return any(is_active(period, day) for period in periods) != (state == "closed")
    raise ValueError("Closure row has no date cell")


def parse_closures(html):
    colours = cell_colours(html)
    parser = SheetRows()
    parser.feed(html)
    rows = []
    park_th = park_en = ""
    for physical, cells in zip(parser.rows, logical_rows(parser.rows)):
        # A merged cell can occupy several positions in Sheets' HTML.
        if not re.fullmatch(r"\d{1,2}/\d{1,2}/\d{4}", clean(cells.get(3, ""))):
            values = [clean("".join(parts)) for _, parts in physical]
            if len(values) < 7 or not re.fullmatch(r"\d{1,2}/\d{1,2}/\d{4}", values[3]):
                continue
            cells = {i: "".join(parts) for i, (_, parts) in enumerate(physical)}
        if 6 not in cells:
            raise ValueError("Closure row is missing its period cell")
        th, en = (clean(cells.get(i, "")) for i in (1, 2))
        if th and th != park_th:
            park_th, park_en = th, en
        elif en:
            park_en = en
        what_th, what_en = site_names(cells.get(4, ""))
        whole = what_th.replace(" ", "") in (
            "การท่องเที่ยวและพักแรมทั้งหมด", "การท่องเที่ยวและพักแรม", "การท่องเที่ยวทั้งหมด",
        )
        raw = clean(cells[6])
        periods, mismatch = parse_periods(raw)
        rows.append(dict(park_th=park_th, park_en=park_en, what_th=what_th, what_en=what_en,
                         scope="park" if whole else "spot", raw=raw, reason=clean(cells.get(7, "")),
                         periods=periods, mismatch=mismatch,
                         colour_mismatch=colour_disagrees(physical, colours, periods)))
    return rows


def closure_as_of(html):
    parser = SheetRows()
    parser.feed(html)
    for row in parser.rows:
        for _, parts in row:
            match = re.search(r"ข้อมูล\s*ณ\s*วันที่\s*" + date_pattern(THAI_MONTHS), clean("".join(parts)))
            if match and match[3]:
                return date(int(match[3]) - 543, THAI_MONTHS.index(match[2]) + 1, int(match[1])).isoformat()
    raise ValueError("Closure table is missing its ข้อมูล ณ วันที่ header")


def is_active(period, day):
    kind = period["kind"]
    if kind == "indefinite":
        return True
    if kind == "unreadable":
        return False
    today = day.isoformat()
    start = period["from"]
    if kind == "since":
        return len(start) == 5 or start <= today
    end = period["to"]
    if kind == "dated":
        if today[5:] == "02-29" and end == today[:5] + "02-28":
            end = today
        return start <= today <= end
    today = today[5:]
    if end == "02-28" and today == "02-29":
        return True
    if start <= end:
        return start <= today <= end
    return today >= start or today <= end


PREFIX = "อุทยานแห่งชาติ"
PREPARING = r"\(\s*เตรียมการฯ?\s*\)"
ALIASES = {
    "ภูสระบัว": "ภูสระดอกบัว",
    "ถ้ำปลาผาเสื่อ": "ถ้ำปลาน้ำตกผาเสื่อ",
    "ดอยสอยมาลัย": "ดอยสอยมาลัยไม้กลายเป็นหิน",
    "น้ำตกเจ็ดคดโป่งก้อนเส้า": "เจ็ดคดโป่งก้อนเส้า",
}


def thai_name(name):
    return clean(re.sub(PREPARING, "", name.strip().removeprefix(PREFIX))).strip("/ ")


def park_key(name):
    key = re.sub(r"[\s()\[\]{}/–\u2014-]", "", unicodedata.normalize("NFC", thai_name(name)))
    return ALIASES.get(key, key)


def english_name(name):
    return clean(re.sub(r"\s+Nation(?:al)? Park(?:\s*\([^)]*\))?\s*$|\s*\([^)]*\)\s*$", "", name, flags=re.I))


def phone_numbers(text):
    numbers = []
    fax = r"โทรสาร|แฟกซ์|\bfax\b"
    for part in re.split(r"[,;\n/](?![^()]*\))", text):
        pattern = r"(?<!\d)(0(?:[ \t–-]*\d){8,})(?:\s*ถึง\s*(\d+))?\s*(\([^)]*\))?"
        start_of_label = 0
        for match in re.finditer(pattern, part):
            label = match[3] or ""
            fax_marked = re.search(fax, part[start_of_label:match.start()] + label, re.I)
            start_of_label = match.end()
            if fax_marked:
                continue
            number = re.sub(r"[ \t]+", "-", match[1]).replace("–", "-")
            number = re.sub(r"-+", "-", number)
            numbers.append({"number": number, "label": label})
            if match[2]:
                # DNP abbreviates the last digit of some consecutive office lines.
                suffix = match[2]
                start = int(number[-len(suffix):])
                for end in range(start + 1, int(suffix) + 1):
                    numbers.append({"number": number[:-len(suffix)] + str(end).zfill(len(suffix)),
                                    "label": label})
    return numbers


def distance_km(a, b):
    lat, lon = map(math.radians, a)
    y, x = map(math.radians, b)
    h = math.sin((lat - y) / 2)**2 + math.cos(lat) * math.cos(y) * math.sin((lon - x) / 2)**2
    return 12742.0176 * math.asin(math.sqrt(h))


def check_location(park, point, attractions, reviewed=None):
    if reviewed is not None and reviewed != point:
        raise ValueError(f"{park} office point changed. Review the correction before rebuilding.")
    if not attractions:
        raise ValueError(f"{park} has no attraction coordinates")
    nearest = min(distance_km(point, a) for a in attractions)
    if reviewed is None and nearest > 10:
        raise ValueError(f"{park} office is {nearest:.2f} km from the nearest attraction")
    return nearest
