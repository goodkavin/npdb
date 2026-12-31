import unittest
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from dnp_parse import parse_periods, parse_closures, phone_numbers, check_location


class Dnp(unittest.TestCase):
    def test_language_conflict(self):
        dates, mismatch = parse_periods("1 พฤษภาคม - 30 กันยายน 5 May - 30 September")
        self.assertTrue(mismatch)
        self.assertEqual(dates, [{"kind": "annual", "from": "05-01", "to": "09-30"}])

    def test_sheet(self):
        html = """<style>.waffle .s1 {background-color:#a8d08d}</style>
          <tr><td>1</td><td>ก</td><td>A</td><td class="s1">1/1/2027</td>
          <td>การท่องเที่ยวทั้งหมด</td><td></td><td>1 มกราคม - 5 มกราคม</td></tr>"""
        row, = parse_closures(html)
        self.assertEqual(row["scope"], "park")
        self.assertTrue(row["colour_mismatch"])

    def test_phones(self):
        rows = phone_numbers("012-345-670 ถึง 1, fax 012-345-672")
        self.assertEqual([r["number"] for r in rows], ["012-345-670", "012-345-671"])

    def test_office(self):
        self.assertLess(check_location("park", (10, 101), [(10.01, 101)]), 2)
        with self.assertRaisesRegex(ValueError, "park"):
            check_location("park", (10, 101), [(11, 101)])
        with self.assertRaisesRegex(ValueError, "changed"):
            check_location("park", (10, 101), [(10, 101)], (10.01, 101))

    def test_build_requires_the_cache_check_stamp(self):
        import subprocess
        import tempfile

        with tempfile.TemporaryDirectory() as cache:
            result = subprocess.run(
                [sys.executable, str(Path(__file__).resolve().parents[1] / "scripts/read-dnp.py"),
                 "build", "--from", cache], capture_output=True, text=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn("Missing checked.json", result.stderr)
