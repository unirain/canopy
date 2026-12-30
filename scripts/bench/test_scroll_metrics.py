import unittest

from scroll_metrics import evaluate_scroll


def runs(values):
    return [{"run": i // 40 + 1, "scroll2000": {
        "framesMeasured": 40, "scrollDistancePx": 10000, "frameTimesMs": values[i:i+40]
    }} for i in range(0, len(values), 40)]


class ScrollMetricsTests(unittest.TestCase):
    def test_pooled_ranks_and_inclusive_limits(self):
        records = runs([33] * 190 + [100] * 8 + [125, 200])
        stats, errors = evaluate_scroll(records, "scroll2000")
        self.assertEqual(stats, {"samples": 200, "p95": 33, "p99": 100, "max": 200})
        self.assertEqual(errors, [])

    def test_each_tier_can_fail_independently(self):
        for key, count, value in [("p95", 11, 33.001), ("p99", 3, 100.001), ("max", 1, 200.001)]:
            with self.subTest(key=key):
                _, errors = evaluate_scroll(runs([1] * (200 - count) + [value] * count), "scroll2000")
                self.assertEqual(len(errors), 1)
                self.assertIn(key, errors[0])

    def test_smoke_and_missing_samples(self):
        stats, errors = evaluate_scroll(runs([1] * 39 + [125]), "scroll2000")
        self.assertEqual(stats["p99"], 125)
        self.assertIn("p99", errors[0])
        for values in ([], [1] * 39, [0] * 40, [1] * 39 + [float("nan")], [1] * 39 + [-1]):
            with self.assertRaises(ValueError):
                evaluate_scroll(runs(values), "scroll2000")


if __name__ == "__main__":
    unittest.main()
