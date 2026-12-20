# Monaco analysis reuse and declaration lookup

## Investigation

After [the symbol index change](2026-12-20-monaco-symbol-index.md), a request
on a small file was fast, but repeating the same completion on the Zod
sample still took almost a second. I measured the worker around import
collection and the active file's semantic analysis. In an instrumented
Chromium run, resolving the imports took 789–898 ms on subsequent requests.
Checking the active file usually took 70–101 ms. Loading the individual
files was cheap. Most of the time went into analyzing schemas, models,
parsing helpers and transforms with their own imports.

An experiment disabling validation of imported modules left most of this
work in type inference. Repeated Zod completions still took around 850 ms.
The final implementation keeps validation enabled. I also tried sharing
an additional syntax-node index across editor revisions in a separate
build. This did not improve Hono or Zod editing times, so it was discarded.

## Reuse boundaries

Monaco now uses the desktop language server's analysis cache for the active
document. Identical requests can share pending work, including requests from
different features. For a body edit the cache can reuse resolved imports and
still check the new text. The worker keeps one active document, with a
monotonically increasing internal revision. Reopening an editor can reset
Monaco's version even when the file contents have changed.

Every request supplies its own resolver over the current virtual workspace.
Changing documents, other files, mappings or global declarations replaces
the cache. A late reply cannot populate the new cache. If resolution fails,
the worker reports the error and the next request can retry. The desktop
server retains its local fallback. Changing a re-exported declaration without
changing the package entry point also requires clearing the package typings
cache. With only the document cache reset, a regression test continued to
see the old type.

The previous import key also missed inline types such as
`import("one").Value`. A four-edit desktop test ran the resolver only once
when the module, exported name and then the presence of the import changed.
The key now includes these references on both editor surfaces.

## First use

A CPU profile of import collection on the actual Zod files showed a second
cost. Synthesized declarations can share syntax nodes. To find the last
matching source file for each node, the checker iterated its entire
declaration map. It now stores the checker's insertion order with each
location and compares only owners of the node. Tests cover reversed
insertion order, visibility across checkers and zero full-map scans.
This is an implementation change in the TypeScript checker. The Go compiler
does not use this index.

## Chromium

I compared production workers from `2f8fc49c` and this change on Linux x64
using the [Monaco harness](2026-12-20-monaco-symbol-index.md). The harness
provided the installed declaration files and samples through a virtual
workspace. It requested `context.req.param` and `PublicUserSchema.parse`
after smaller examples, with Hono first. Times include posting the snapshot
and receiving the result. They exclude drawing the completion list.

Each column reports the median of three fresh Chromium processes. Each
process made one initial request per sample, requested diagnostics,
repeated the completion three times and edited a comment three times.
I then introduced a type mismatch, corrected it and typed a prefix.
For repeated operations I used the median within each process first.
The harness checks the requested method and the diagnostic transitions.

| Operation | Hono before | Hono after | Zod before | Zod after |
| --- | ---: | ---: | ---: | ---: |
| First completion | 387 | 407 | 1,353 | 1,080 |
| Diagnostics on the same text | 179 | 3.7 | 940 | 65 |
| Repeated completion | 186 | 18 | 915 | 58 |
| Completion after a comment edit | 150 | 168 | 886 | 135 |
| Show a new type error | 125 | 130 | 914 | 109 |
| Clear the type error | 130 | 142 | 803 | 108 |
| Complete a one-character prefix | 129 | 132 | 841 | 118 |

All times are in milliseconds. Each run returned 23 Hono suggestions and
62 Zod suggestions, including the requested methods. The final worker
also completed a one-character prefix in both examples, then answered
a simultaneous completion and diagnostics request after restoring the text.

The three early comment edits were slower for Hono in the new worker.
To measure a longer sequence, I also ran three pairs of Hono-only tests
before the runtime loader cleanup. Each process cycled through the first
one to four characters of `param` for 18 edits. After each completion I
checked for the missing-member diagnostic on the incomplete name. The
median completion stayed near 133 ms (132.6 → 132.9). The next diagnostic
request fell from 138.8 to 17.3 ms. The median for both requests together
fell from 271.7 to 152.4 ms.

## VS Code

I ran [the eight-sample extension test](../../plugins/vscode/scripts/samplePerformance.cjs)
on VS Code 1.151.1 with the bundled TypeScript language server. Each pair
used a fresh profile per revision, alternating baseline and candidate for
three pairs. The extension host checks the completion after editing,
introduces type and missing-member errors, undoes both edits and waits for
diagnostics to clear. Times include client scheduling and IPC. The first
Hono sample includes extension activation. The two editors use different
workloads and their absolute times are not directly comparable.

| Sample | First completion | Repeat | Typed prefix | Type error appears | Type error clears |
| --- | ---: | ---: | ---: | ---: | ---: |
| `hono/main.vx` | 2,731 → 2,579 | 42 → 51 | 351 → 291 | 345 → 581 | 689 → 727 |
| `hono/server.vx` | 631 → 742 | 42 → 52 | 669 → 753 | 692 → 703 | 789 → 684 |
| `drizzle/main.vx` | 958 → 1,016 | 51 → 60 | 253 → 191 | 537 → 541 | 624 → 613 |
| `kysely/main.vx` | 666 → 469 | 58 → 48 | 103 → 93 | 293 → 308 | 606 → 517 |
| `effect/main.vx` | 708 → 780 | 67 → 68 | 108 → 92 | 233 → 245 | 504 → 505 |
| `zod/main.vx` | 1,526 → 1,321 | 42 → 46 | 183 → 195 | 629 → 694 | 610 → 610 |
| `pixi/html.vx` | 1,149 → 1,541 | 83 → 102 | 313 → 223 | 506 → 567 | 652 → 600 |
| `threejs/html.vx` | 596 → 613 | 55 → 52 | 170 → 198 | 432 → 416 | 622 → 592 |

Values are medians in milliseconds, before → after. Each run used six
repeated completions per file. All 48 file checks passed. First use improved
for Zod but varied across other samples. In particular, Pixi's first request
ranged from 1,099 to 1,308 ms before and from 908 to 1,778 ms after.

## Direct language-server cross-check

I repeated the first completion, six unchanged queries and three prefix
edits in three clean stdio server processes per file and revision. The
first experiment omitted VS Code's file watcher flag. That made Pixi
repeat requests spend hundreds of milliseconds rescanning the repository,
so the table uses the same workspace root and file watcher flag as VS Code.
Each process opened a single file, unlike the eight-file editor sequence.

| Sample | First completion (ms) | Repeat (ms) | Typed prefix (ms) |
| --- | ---: | ---: | ---: |
| `hono/main.vx` | 1,428 → 1,545 | 36.5 → 36.5 | 205 → 206 |
| `hono/server.vx` | 1,718 → 1,738 | 37 → 39 | 421 → 412 |
| `pixi/html.vx` | 2,157 → 1,856 | 86 → 72.5 | 262 → 155 |
| `zod/main.vx` | 2,430 → 1,995 | 37.5 → 37 | 134 → 133 |

The direct Pixi timing did not reproduce the slowdown seen in the extension
host. First-use Zod improved on both desktop tests. I would not infer a
general desktop speedup from these runs.

## Playground startup

I simulated a 503 for the embedded DOM declarations in Chromium. The page
called an undefined `appendOutput` and retained the rejected promise even
after the network recovered. The page and worker each use an instance of
the same runtime loader. It shares in-flight work, retains the successful
result and allows a retry after failure. The first run now goes through
the same error handling as the Run button. Clicking Run after restoring
the network recovered the preview and suggestions without a page reload.

An early smoke test showed the drawing but lost the first console messages.
I could not consistently reproduce that timing. Replacing the iframe
document already resets the console, so I removed the queued clear that
could arrive after the next run started. Five Chromium runs with different
startup timings kept the messages and verified that manual clearing worked.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
