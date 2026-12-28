import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from blood_test_shard import plan, verify


def receipt(*names, listing=False, excluded=()):
    return {
        "choices": [{"name": name} for name in names],
        "exclusions": [{"name": name} for name in excluded],
        "listing": listing,
        "ok": True,
        "exit_code": 0,
        "listed": len(names) if listing else 0,
        "picked": len(names),
        "executed": 0 if listing else len(names),
        "passed": 0 if listing else len(names),
        "cached": 0,
        "failed": 0,
        "refused": 0,
        "skipped": len(excluded),
    }


class ShardTest(unittest.TestCase):
    def test_partition_is_deterministic_and_complete(self):
        rows = [{"file": "b", "name": name} for name in ["B", "B with spaces", "-B"]]
        rows += [{"file": "a", "name": name} for name in ["a2", "a1"]]
        expected = [["a1", "a2"], ["-B", "B", "B with spaces"]]
        self.assertEqual(plan(rows, 2), expected)
        self.assertEqual(plan(list(reversed(rows)), 2), expected)

    def test_heavier_browser_paths_take_fewer_tests_per_shard(self):
        rows = [{"file": "pkg/app/suite.blood", "name": f"app{i}"} for i in range(4)]
        rows += [{"file": "pkg/dom/suite.blood", "name": f"dom{i}"} for i in range(4)]
        self.assertEqual(list(map(len, plan(rows, 2))), [3, 5])
        self.assertEqual(list(map(len, plan(rows, len(rows)))), [1] * len(rows))

    def test_rejects_empty_or_ambiguous_plan(self):
        with self.assertRaises(ValueError):
            plan([], 2)
        with self.assertRaises(ValueError):
            plan([{"file": path, "name": "same"} for path in ["a", "b"]], 2)

    def test_inventory_accepts_platform_exclusion(self):
        verify(receipt("a", listing=True, excluded=("b",)), ["a", "b"], listing=True)

    def test_inventory_rejects_omitted_tests(self):
        with self.assertRaisesRegex(ValueError, "extra"):
            verify(receipt("a", "b", listing=True), ["a"], listing=True)

    def test_run_rejects_wrong_selection_or_incomplete_execution(self):
        with self.assertRaisesRegex(ValueError, "selection mismatch"):
            verify(receipt("a", "a"), ["a", "b"], listing=False)
        for key, value in [("passed", 0), ("cached", 1), ("refused", 1)]:
            with self.subTest(key=key), self.assertRaisesRegex(ValueError, "complete"):
                verify(receipt("a") | {key: value}, ["a"], listing=False)


if __name__ == "__main__":
    unittest.main()
