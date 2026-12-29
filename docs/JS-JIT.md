# Experimental JavaScript tiers

**Off by default.** Try this on trusted local workloads. This adds native code
generation, not a sandbox for running hostile pages. Enabled only for Linux
x86-64, 4 KiB pages and a task pool of width at least two. No separate
compiler, runtime download, daemon or build step. Other targets use the
interpreter. To try it from the shell:

```sh
BLOOD_JS_JIT=trace blood-browser eval --html '<p>local</p>' --json \
  --script '(()=>{let s=0;for(let i=0;i<10000;i++){s+=(i^31)}return s})()'
BLOOD_JS_JIT=1 blood-browser serve --cdp
```

The example returns 49995256. On a supporting host, CLI stderr should report
nonzero `pages`, `batches` and `iterations`. Unset the variable or set
`BLOOD_JS_JIT=0` to use only the interpreter and its built-ins. The switch
is a process setting, not a page or remote command. It applies to single
CLI jobs and CDP pages, **not** to regular HTTP service workers or batch
CLI pools. Environments that don't pass the opt-in to a child leave it off.
Don't enable it where process policy forbids executable mappings.

Set the variable in the environment of the launched browser, not the web
page. With Playwright and a CDP session attached to a page:

```js
const cdp = await page.context().newCDPSession(page);
console.log(await cdp.send('Blood.getJitStats'));
```

These are cumulative page-assignment counters. `enabled` means a worker was
attached, not that any code ran. `pages` counts successfully published
kernels, `batches` requests reaching generated code, `exits` rejected batches,
`iterations` iterations in successful native batches, `refused` compilation
or capacity refusals. `compileBatchNsTotal` is the sum of
the first round trip of **each** published kernel, including handoff
and execution, not just compilation. These counters stay with the
assignment across document swaps and checkpoint restoration. CLI trace reports worker counters including
`build_ns` (compilation and publication). CDP also counts `folded` turns in
local exact reductions / dense transforms and `fused` short string predicates.
Neither is reported as native execution. A fast program may have no native
hits. Changing the mode does not disable pre-existing bytecode specializations
or general improvements to built-ins.

## Execution and exits

* The normal compiler recognizes bounded straight-line register expressions
  at counted backedges. The first 64 backedges still interpret. Unsupported
  code, initial callback invocations, coercions, uncommon numeric cases,
  proxies, holes, accessors and failed guards take the original instructions.
  Pure map, filter and reduce callbacks can run as a batch, never one native
  worker request per element. A separate local path for short string
  predicates checks the actual methods and live property sites.
* A scoped worker owns the native service. Like the WebGL pool, it receives
  jobs through a bounded channel. Only a fixed-size private numeric packet
  and a small list of arithmetic operations go across. The engine has no OS
  capabilities. No native address enters JS state, no call into JS from
  generated code, no heap pointer or property cache in native code.
  Inputs, including captured values, are read again for every batch.
* The Linux backend in `pkg/jsjit/kernel.c` validates the whole arithmetic
  program (at most 20 operations), emits only fixed instruction forms and
  resolves bounded internal jumps. No JS bytes are executed. Code is written
  once into a private non-executable mapping and published read/execute only,
  never RWX. A failed allocation/protection change leaves the interpreter
  available. At most 64 pages (256 KiB) per assignment; no eviction of live
  code. Identical instruction words and mode in one live runtime and realm
  can reuse a compiled page. Captures, array data and property slots are
  never cached in those pages. Pages are released on worker shutdown before
  the next assignment.
  Tickets are tied to the worker and cleared on checkpoint copy.
* Native work is speculative. The worker checks the absolute deadline between
  tiles of at most 256 iterations, with at most 4,096 iterations per request.
  The interpreter accounts for the original backedges, calls, polls and
  safepoints before commit. Neither a failed numeric guard nor an interrupted
  packet can publish partial writes. The stack and environment stay rooted;
  the new tiers stay out of GC stress execution. After promotion, exact
  integer/fixed-point sums can reduce a range or dense list locally, avoiding
  a round trip. Non-exact arithmetic isn't reassociated.

A small emitter instead of a general compiler such as Cranelift keeps the
build within the existing toolchain and the input language narrow. The
trade-offs are a single backend, little control flow, a worker and snapshot
cost, and little benefit to cold or highly dynamic code. Many JS workloads
are still faster in Chromium.

## Check a release build

```sh
tests/jsjit/check.sh
node tests/jsjit/execution.mjs "$BROWSER" --require-native
npm ci --prefix tests/cdp
taskset -c 0-3 node bench/js/jit.mjs "$BEFORE" "$BROWSER" "$FULL_CHROME" 8
```

The first two commands are also run by Linux integration CI. Omit
`--require-native` on unsupported systems. The benchmark checks the result
of each measured batch, including pilots, and prints JSON lines. Compare
per-input medians within a run. First-use wall clocks can quantize to zero.
`tests/test262/run.py` and `bench/js`'s native driver accept the same
environment switch; keep compiler builds and timings separate.
