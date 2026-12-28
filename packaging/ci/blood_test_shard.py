#!/usr/bin/env python3
"""Shard the pinned Blood compiler's workspace test run by declared test name."""

import argparse
from collections import Counter
import json
import subprocess
import sys


def blood_json(*args):
    result = subprocess.run(["blood", *args, "--json"], stdout=subprocess.PIPE, check=False)
    if result.returncode:
        # Keep the compiler's diagnostics (including failed tests' output).
        sys.stderr.buffer.write(result.stdout)
        raise SystemExit(result.returncode)
    return json.loads(result.stdout)


def plan(rows, count):
    # Keep nearby files together so related tests share native compilation.
    rows = sorted(rows, key=lambda row: (row["file"], row["name"]))
    names = [row["name"] for row in rows]
    if not all(names) or len(names) != len(set(names)) or len(names) < count:
        raise ValueError("expected enough distinct, nonempty Blood test names")
    return [names[i * len(names) // count : (i + 1) * len(names) // count] for i in range(count)]


def verify(report, names, *, listing):
    # The unfiltered listing is the independent coverage check: map must not
    # omit any name that the original --all-reaching invocation would select.
    # For shard runs, verify that Blood actually picked and ran its assignment.
    actual = Counter(row["name"] for row in report["choices"])
    actual.update(row["name"] for row in report["exclusions"])
    expected = Counter(names)
    if actual != expected:
        raise ValueError(
            f"Blood test selection mismatch: missing {list((expected - actual).elements())[:10]}, "
            f"extra {list((actual - expected).elements())[:10]}"
        )
    picked = len(report["choices"])
    if (
        report["listing"] is not listing
        or not report["ok"]
        or report["exit_code"] != 0
        or report["failed"]
        or report["refused"]
        or report["skipped"] != len(report["exclusions"])
        or (report["listed"] != picked if listing else
            (report["picked"], report["executed"], report["passed"], report["cached"])
            != (picked, picked, picked, 0))
    ):
        raise ValueError("Blood did not report a complete, successful test selection")
    print(f"{'Listed' if listing else 'Passed'} {picked} tests ({report['skipped']} platform exclusions)")


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--count", type=int, required=True)
    mode = parser.add_mutually_exclusive_group(required=True)
    mode.add_argument("--inventory", action="store_true")
    mode.add_argument("--shard", type=int)
    args = parser.parse_args()
    if args.count < 1 or (args.shard is not None and not 1 <= args.shard <= args.count):
        parser.error("shard numbers must be in 1..count")

    shards = plan(blood_json("map", "--kind", "test", "--all", "--limit", "100000"), args.count)
    if args.inventory:
        verify(blood_json("test", "--all-reaching", "--list"), sum(shards, []), listing=True)
    else:
        names = shards[args.shard - 1]
        filters = [arg for name in names for arg in ("-k", name)]
        verify(blood_json("test", "--all-reaching", "--exact", *filters), names, listing=False)


if __name__ == "__main__":
    try:
        main()
    except (ValueError, KeyError, TypeError) as error:
        sys.exit(f"Blood test shard: {error}")
