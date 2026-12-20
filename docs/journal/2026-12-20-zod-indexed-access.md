# Zod completion latency in VS Code

## Cause

The sample benchmark still took more than seven seconds to suggest
`PublicUserSchema.parse` after the workspace changes in PR #236. Counting
directory reads again looked promising, but a Node CPU profile of a fresh
stdio session put most of the cost in semantic analysis. Resolving indexed
access through a schema expanded the annotations, type aliases and generic
substitutions of unrelated methods. Caching more filesystem calls would
leave this work on every fresh analysis.

Two paths lost the requested name. Looking up a property of a named type
asked for the full member map, and resolving a base interface dropped the
filter even when the derived interface had it. Both paths now forward the
name to the existing single-member resolver. Full enumeration remains
available for completion lists. The filter keeps index signatures, and
inherited types still receive the owner's generic substitutions.

The regression test adds 100 generic methods to a base interface and
checks the same invalid assignment through `Derived<string>["value"]`.
Before the fix, the type renderer's work counter rose from 463 to 1,263.
After the fix the two measurements are equal. The assertion compares
work in the same process, avoiding a wall-clock threshold.

## Desktop measurements

I used the [VS Code procedure](2026-12-20-vscode-sample-performance.md)
with the bundled TypeScript language server and real installed packages.
The baseline is the source tree merged as `6f04320b`. Each column shows
the median of three fresh VS Code 1.151.1 profiles on the same host, with
Zod sixth in the eight-file sequence. One pair overlapped other local
experiments. These are elapsed times in the extension host, including
scheduling and IPC. The first suggestion includes opening the file.

| Operation in samples/zod/main.vx | Before (ms) | After (ms) |
| --- | ---: | ---: |
| First correct completion | 7,375 | 1,566 |
| Repeated completion, median of six requests per run | 49 | 45 |
| First edit from parse to p | 832 | 162 |
| Type mismatch appears | 1,772 | 407 |
| Type mismatch clears | 1,183 | 608 |
| Missing member appears | 1,258 | 615 |
| Missing member clears | 1,227 | 530 |

The original probe shortened the same word to the same prefix three
times, undoing each edit. The median of those three requests suggested a
slowdown from 45 to 162 ms. Server timings showed that identical content
could hit the session cache, depending on whether VS Code had requested
analysis for the intervening undo. The first edit improved in every pair.
The probe now uses distinct prefixes to make this comparison repeatable.

A separate paired run with that updated probe measured 753, 871 and
743 ms for `p`, `pa` and `par` before the change, then 173, 153 and 305 ms.
That gives a median of 753 ms before and 173 ms after. First completion
went from 7,095 to 1,593 ms. Both runs found every expected suggestion,
reported both test errors in each file and cleared them on undo. Results
for other packages varied. For example, Drizzle partial edits took 298 ms
before and 446 ms after in this pair. This is a targeted improvement for
schema-heavy types, with no speedup claimed across all packages.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
