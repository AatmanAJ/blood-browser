#!/usr/bin/env bash
# TEMPORARY: measure where macOS release test time goes. Removed before merge.
set -uo pipefail
out="$RUNNER_TEMP/diag"; mkdir -p "$out"
export PATH="$HOME/.blood/bin:$PATH"
sysctl hw.ncpu hw.memsize vm.swapusage
sample() {
  while :; do
    echo "=== $(date -u +%H:%M:%S) $(sysctl -n vm.swapusage)"
    vm_stat | grep -E 'Pages free|Pageouts|Swapins|Swapouts|occupied by compressor'
    memory_pressure -Q 2>/dev/null | tail -1
    ps -axo rss=,comm= | sort -rn | head -2
    sleep 15
  done
}
sample >"$out/samples.txt" 2>&1 &
phase() { # NAME CMD...
  local name=$1; shift
  echo "::group::$name"
  local t0=$SECONDS
  /usr/bin/time -l "$@" >"$out/$name.log" 2>&1
  local rc=$?
  echo "PHASE $name rc=$rc seconds=$((SECONDS - t0))" | tee -a "$out/phases.txt"
  grep -E 'ok listed|^ok:|real|maximum resident|page faults|swaps|involuntary' "$out/$name.log" | tail -12
  echo "::endgroup::"
}
cold() { rm -rf "$HOME/.cache/blood/objs" .blood/store-main; cp -R "$RUNNER_TEMP/store-after-check" .blood/store-main; }
heavy=(blood test --all-reaching -k 'web.small pages that paint the same place again and again' --exact)
light=(blood test --all-reaching -k 'css.a partial restyle gives what a whole pass gives' --exact)

./install.sh toolchain
phase check blood check
cp -R .blood/store-main "$RUNNER_TEMP/store-after-check"
du -sh "$HOME/.cache/blood" .blood/store-main
for step in $1; do
  case $step in
    heavy) cold; phase heavy-cold env BLOOD_TEST_PROFILE=1 "${heavy[@]}"
           phase heavy-warm env BLOOD_TEST_PROFILE=1 BLOOD_NO_VERDICT_CACHE=1 "${heavy[@]}" ;;
    jobs1) cold; phase heavy-cold-jobs1 env BLOOD_TEST_PROFILE=1 BLOOD_JOBS=1 BLOOD_THREADS=1 "${heavy[@]}" ;;
    light) cold; phase light-cold env BLOOD_TEST_PROFILE=1 "${light[@]}" ;;
    full)  cold; phase full-cold env BLOOD_TEST_PROFILE=1 blood test --all-reaching --slowest 30 ;;
    list)  phase list-default blood test --all-reaching --list
           phase list-llvm env BLOOD_DEV_BACKEND=llvm blood test --all-reaching --list
           for f in list-default list-llvm; do grep -E '\(depth' "$out/$f.log" | sort >"$out/$f.names"; echo "$f $(wc -l <"$out/$f.names")"; grep -oE '\) [a-z]+$' "$out/$f.names" | sort | uniq -c; done
           if cmp -s "$out/list-default.names" "$out/list-llvm.names"; then echo 'IDENTICAL test lists'; else echo 'LISTS DIFFER'; diff "$out/list-default.names" "$out/list-llvm.names" | head -20; fi ;;
  esac
done
cat "$out/phases.txt"
awk '/^===/{print $2, $5, $6, $7}' "$out/samples.txt" | awk 'NR % 8 == 0'
