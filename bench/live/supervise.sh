#!/bin/bash
set -u
cd /home/user/blood-browser
out=out/live-1200-v2.jsonl
for attempt in $(seq 1 20); do
  n=$(test -f "$out" && wc -l < "$out" || echo 0)
  [ "$n" -ge 1200 ] && exit 0
  node bench/live/run.mjs --out="$out" --limit=1200 --jobs=6 --timeout=12 >>out/live-supervisor.log 2>&1 || true
  sleep 10
done
