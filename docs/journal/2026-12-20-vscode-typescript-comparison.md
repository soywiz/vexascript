# VS Code member completions and the TypeScript baseline

## Findings

In all five projects VexaScript returned repeated suggestions and completed
member prefixes faster than the built-in provider after the first lookup.
Zod prefix latency fell from 191 to 24 ms and Hono from 249 to 22 ms.
This gain depends on the receiver and surrounding text staying unchanged.

The official provider was faster on all five files after a separate edit.
Compared with the previous VexaScript build that operation improved on Zod
(239 to 170 ms) and took 5 to 24 ms longer on the others. First-use Zod
remained around 1.2 s, compared with 187 ms for TypeScript. Drizzle's first
suggestion also got slower. With three runs and a shared process within each
run, small differences do not establish a general change in performance.
The next area to profile is full analysis after a change elsewhere, especially
generic call inference in Hono and type resolution across the Zod modules.

Both kinds of diagnostics appeared and cleared sooner in VexaScript than
before. On Zod their appearance times were within 2 ms of TypeScript.
Hono still took 63 ms longer for the local type mismatch.

## Workload

I ran VS Code 1.151.1 on Linux x64 in a virtual display. The TypeScript
output log confirmed that the built-in `vscode.typescript-language-features`
extension launched VS Code's bundled TypeScript 6.0.3 `tsserver`. VexaScript
used the packaged TypeScript implementation of the language server on stdio.
The baseline was `49c44167`.

The [extension test](../../plugins/vscode/README.md#compare-with-vs-codes-built-in-typescript-extension)
checks that the expected provider is active, opens each file and waits for
the expected suggestion. It tries six repeats, three distinct prefixes and
a completion after adding a comment at the end of the file. It also introduces
a local type mismatch and a missing member separately, checks that the
expected error appears on the right line and undoes each change. Each undo
must restore the original clean document. Timings include VS Code scheduling
and IPC. The test calls the completion provider directly and excludes drawing
the suggestion list. I disabled automatic suggestions, word-based suggestions
and auto-save. Diagnostic polling has 15 ms granularity.

I prepared the same five projects with the same package installations and
compiler options in two temporary directories. The source text was byte-identical between
the `.ts` and `.vx` files. Both Zod copies used standard function and
variable declarations and extensionless imports. Each process opened Hono
first, then Drizzle, Kysely, Effect and Zod. Only Hono includes activation.
The order of the three variants rotated across three rounds with fresh
profiles. Each result is the median across profiles, taking the median of
repeats and prefixes within each profile first.

All 45 sample runs passed. The tables show wall-clock milliseconds rounded
to whole numbers. Lower values are faster.

## Results in milliseconds

| Sample | Operation | TypeScript | VexaScript before | VexaScript after |
| --- | --- | ---: | ---: | ---: |
| Hono | First suggestion | 1,983 | 1,578 | 1,419 |
| Hono | Repeat | 12 | 16 | 5 |
| Hono | Prefix | 65 | 249 | 22 |
| Hono | Other line edited | 70 | 213 | 237 |
| Drizzle | First suggestion | 425 | 773 | 836 |
| Drizzle | Repeat | 8 | 26 | 5 |
| Drizzle | Prefix | 46 | 184 | 22 |
| Drizzle | Other line edited | 54 | 180 | 202 |
| Kysely | First suggestion | 291 | 552 | 554 |
| Kysely | Repeat | 9 | 19 | 5 |
| Kysely | Prefix | 40 | 77 | 17 |
| Kysely | Other line edited | 27 | 91 | 96 |
| Effect | First suggestion | 645 | 661 | 589 |
| Effect | Repeat | 18 | 33 | 10 |
| Effect | Prefix | 39 | 81 | 19 |
| Effect | Other line edited | 41 | 93 | 99 |
| Zod | First suggestion | 187 | 1,189 | 1,181 |
| Zod | Repeat | 9 | 25 | 5 |
| Zod | Prefix | 58 | 191 | 24 |
| Zod | Other line edited | 50 | 239 | 170 |

### Diagnostic latency

| Sample | Operation | TypeScript | VexaScript before | VexaScript after |
| --- | --- | ---: | ---: | ---: |
| Hono | Type mismatch | 375 | 677 | 438 |
| Hono | Clear mismatch | 356 | 666 | 418 |
| Hono | Unknown member | 367 | 674 | 405 |
| Hono | Clear member error | 355 | 667 | 396 |
| Drizzle | Type mismatch | 377 | 607 | 356 |
| Drizzle | Clear mismatch | 357 | 612 | 349 |
| Drizzle | Unknown member | 377 | 624 | 364 |
| Drizzle | Clear member error | 367 | 623 | 353 |
| Kysely | Type mismatch | 362 | 612 | 297 |
| Kysely | Clear mismatch | 353 | 563 | 304 |
| Kysely | Unknown member | 368 | 523 | 277 |
| Kysely | Clear member error | 364 | 511 | 291 |
| Effect | Type mismatch | 370 | 508 | 236 |
| Effect | Clear mismatch | 352 | 517 | 229 |
| Effect | Unknown member | 370 | 521 | 239 |
| Effect | Clear member error | 362 | 505 | 231 |
| Zod | Type mismatch | 369 | 645 | 371 |
| Zod | Clear mismatch | 355 | 560 | 367 |
| Zod | Unknown member | 375 | 696 | 376 |
| Zod | Clear member error | 368 | 626 | 304 |

## Investigation

A CPU profile of repeated Hono completions showed time spent resolving
declarations across files and constructing import paths. Changing just
the member name forced a new semantic analysis, including generic inference
in Hono and schema resolution in Zod. Filtering the last member list avoids
that work when only the identifier at the cursor changes. An initial
benchmark with only repeated requests and prefix edits missed the cost
of changes elsewhere. I added the separate edit to expose that cost.

The server keeps one list from a successful member lookup at a dot.
It checks both sides of the identifier, filters with the existing prefix
matcher and falls back on a miss or on results that contain edit ranges.
Other documents, watched files and reopening invalidate the list. An early
version also cached local suggestions after an import failed. A test showed
that the next request never retried the resolver. Now only a published
analysis session can supply the list. Diagnostics still analyze the actual
document.

The auto-import path used to build suggestions across every export and
then filter by the receiver. This also dropped a valid extension when one
for a different receiver had the same name and import path. With the string
extension first in the shared fixture, Go returned the right numeric member
and TypeScript failed. Filtering by receiver before computing paths and
deduplicating fixed the discrepancy. Ordinary package exports have no
extension receiver, so this lookup can skip loading them.

A pull for diagnostics used to wait 500 ms after the request arrived.
The new quiet period is 225 ms from the last edit. Tests that replaced
the entire document object missed that the language server updates it in
place. The server now snapshots the version or source before yielding.
A late resolution cannot label old analysis with a new version or refill
the import cache after the document is closed.

A second race involved the workspace index. On a quick undo to the indexed
source, the update returned early while an intermediate edit was still
being indexed. The regression test lost the original class. Dropping the
pending update on undo keeps the original index without rebuilding it.

In a preliminary round, the type mismatch sometimes appeared unusually
quickly. It was being introduced 175 ms after undoing the comment edit,
which could overlap a pending diagnostic pull. The reported rounds wait
900 ms and check that the document is clean before starting that timer.

The first self-hosting check rejected access to a potentially absent
document after an identity comparison, even though TypeScript accepted it.
The handler now reads the version from the known document after checking
identity. This preserves the guard without a non-null assertion.

## Checks on the original samples

The paired timings preceded the equivalent identity guard rewrite. I verified
the generated server differed only in that guard and build paths. I then ran
the same test on the repository itself with the final packaged extension. This retains VexaScript-specific syntax and includes
the server and graphics examples. The table shows one run in milliseconds,
with medians for repeats and prefixes. These numbers cover a different
workspace and should be compared only within this run.

| File | First suggestion | Repeat | Prefix | Other line edited |
| --- | ---: | ---: | ---: | ---: |
| `hono/main.vx` | 3,345 | 6 | 25 | 344 |
| `hono/server.vx` | 755 | 11 | 24 | 564 |
| `drizzle/main.vx` | 1,213 | 6 | 27 | 317 |
| `kysely/main.vx` | 445 | 5 | 34 | 164 |
| `effect/main.vx` | 850 | 24 | 32 | 133 |
| `zod/main.vx` | 1,394 | 6 | 27 | 222 |
| `pixi/html.vx` | 1,030 | 5 | 27 | 442 |
| `threejs/html.vx` | 567 | 4 | 29 | 181 |

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
