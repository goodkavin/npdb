"""Rebuild and check the saved routes."""
import json
import math
import shutil
import sys
import tempfile
import unittest
import xml.etree.ElementTree as ET
from copy import deepcopy
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "scripts"))
import routes

DATA = ROOT / "data/osm"
NS = {"g": "http://www.topografix.com/GPX/1/1"}


def metres(a, b):
    p = math.radians
    h = (math.sin(p(b[0] - a[0]) / 2) ** 2
         + math.cos(p(a[0])) * math.cos(p(b[0])) * math.sin(p(b[1] - a[1]) / 2) ** 2)
    return 2 * 6371008.8 * math.asin(math.sqrt(h))


class KewMaePan(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.config, cls.osm, cls.dem = routes.load("kew-mae-pan", DATA)
        cls.route = routes.make(cls.config, cls.osm, cls.dem)
        cls.gpx = routes.gpx(cls.route)
        cls.points = [(float(p.get("lat")), float(p.get("lon")), float(p.find("g:ele", NS).text))
                      for p in ET.fromstring(cls.gpx).iterfind(".//g:trkpt", NS)]

    def test_verified_from_osm(self):
        self.assertEqual(self.route["status"], "verified")
        self.assertEqual(self.route["label"]["source"], "openstreetmap")
        self.assertRegex(self.route["label"]["date"], r"^\d{4}-\d\d-\d\d$")
        self.assertTrue(self.route["label"]["method"])
        self.assertTrue(all(c["ok"] for c in self.route["checks"]), self.route["checks"])

    def test_length(self):
        line = sum(metres(a, b) for a, b in zip(self.points, self.points[1:]))
        self.assertAlmostEqual(line, 3188, delta=3188 * .01)
        self.assertLess(abs(line - self.route["length_m"]), 20)

    def test_closed_loop_without_wide_gaps(self):
        self.assertLess(metres(self.points[0], self.points[-1]), 1)
        gaps = [metres(a, b) for a, b in zip(self.points, self.points[1:])]
        self.assertTrue(all(0 < g <= 20.5 for g in gaps), (min(gaps), max(gaps)))

    def test_gpx_has_no_personal_data(self):
        self.assertIn("do not incur any liability", self.gpx)
        for tag in ("<time", "<extensions", "<hr", "<cad", "<atemp"):
            self.assertNotIn(tag, self.gpx)
        self.assertIn("OpenStreetMap contributors", self.gpx)
        self.assertIn("Copernicus", self.gpx)

    def test_heights(self):
        heights = [p[2] for p in self.points]
        self.assertGreater(min(heights), 1950)
        self.assertLess(max(heights), 2350)
        self.assertTrue(80 < self.route["up_m"] < 350, self.route["up_m"])
        self.assertAlmostEqual(self.route["up_m"], self.route["down_m"], delta=2)

    def test_walking_time_is_swisstopo(self):
        r = self.route
        want = r["length_m"] / 1000 * 15 + r["up_m"] / 100 * 15 + r["down_m"] / 200 * 15
        self.assertLess(abs(r["walk_min"] - want), 1)
        self.assertIn("swisstopo.admin.ch", r["walk_source"])

    def test_same_files_on_a_second_run(self):
        with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
            shutil.copytree(DATA, tmp, dirs_exist_ok=True)

            def files():
                return {p.relative_to(tmp): p.read_bytes() for p in Path(tmp).rglob("*") if p.is_file()}
            before = files()
            routes.build(Path(tmp))
            self.assertEqual(before, files())

    def fails(self, name, config=None, osm=None):
        r = routes.make(config or self.config, osm or self.osm, self.dem)
        self.assertEqual(r["status"], "unverified")
        self.assertIn(name, [c["name"] for c in r["checks"] if not c["ok"]])
        with self.assertRaises(ValueError):
            routes.gpx(r)

    def test_wrong_length_fails(self):
        c = deepcopy(self.config)
        c["official"]["length_m"] = 4000
        self.fails("length", c)

    def test_gap_in_path_fails(self):
        o = deepcopy(self.osm)
        o["ways"].pop(1)
        self.fails("connected", osm=o)

    def test_missed_named_point_fails(self):
        o = deepcopy(self.osm)
        o["points"][0]["lat"] += .003
        self.fails("points", osm=o)

    def test_outside_park_fails_without_a_note(self):
        o = deepcopy(self.osm)
        o["park"] = [[[18.0, 98.0], [18.0, 98.1], [18.1, 98.1], [18.0, 98.0]]]
        self.fails("park", osm=o)
        c = deepcopy(self.config)
        c["outside_note"] = "Starts at the road"
        self.assertEqual(routes.make(c, o, self.dem)["status"], "verified")


class Method(unittest.TestCase):
    def test_uneven_points_smooth_the_same(self):
        for d in (list(range(0, 101, 10)), [*range(10), *range(10, 101, 10)]):
            self.assertAlmostEqual(routes.smooth(d, d, False, 100)[d.index(50)], 50)

    def test_mapped_bend_is_kept(self):
        config, osm, dem = routes.load("kew-mae-pan", DATA)
        osm["ways"][0]["points"].insert(1, [18.5559558, 98.485])
        self.assertGreater(routes.make(config, osm, dem)["length_m"], 3700)

    def test_hole_in_the_park(self):
        config, osm, dem = routes.load("kew-mae-pan", DATA)
        osm["park"].append([[18.55, 98.47], [18.55, 98.49], [18.57, 98.49], [18.57, 98.47]])
        self.assertEqual(routes.make(config, osm, dem)["status"], "unverified")


class LanSon(unittest.TestCase):
    def test_stops_at_not_verified(self):
        r = routes.make(*routes.load("lan-son", DATA))
        self.assertEqual(r["status"], "unverified")
        self.assertEqual(r["reason"], "no_source")
        with self.assertRaises(ValueError):
            routes.gpx(r)
        self.assertEqual([p for p in (DATA / "lan-son").iterdir() if p.suffix == ".gpx"], [])
        points = {p["name"]: p for p in r["points"]}
        climbs = ["เนินส่งญาติ", "เนินปราบเซียน", "เนินป่าก่อ", "เนินเสือโคร่ง", "เนินมรณะ"]
        self.assertEqual([p["name"] for p in r["points"] if p["name"].startswith("เนิน")], climbs)
        self.assertIsNone(points["เนินมรณะ"]["ele"])
        heights = [points[n]["ele"] for n in climbs[:4]] + [points["ลานสน"]["ele"]]
        self.assertEqual(heights, sorted(heights))
        self.assertAlmostEqual(heights[-1], 1633, delta=50)


