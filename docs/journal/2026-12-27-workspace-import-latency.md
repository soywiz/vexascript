# Measuring automatic imports during member completion

The native server spent 47% of a 16-request Pixi CPU profile under
extensionAutoImportCompletions. This client did not advertise a workspace
file watcher. Each completion walked the repository and opened the other
VexaScript files, including hundreds of small fixtures. Remembering the
last list unconditionally would hide edits from such clients.

Read disk documents in batches of 64 using at most four workers. Consult
open snapshots serially because the language server may reanalyze a dirty
document while reading it. Consume results in the original file order.
That order decides which edit to offer when two files export the same
extension. Limit the batch size to bound the number of retained syntax
trees. The 67-file test covers duplicate names across batches, an unsaved
buffer and a subsequent disk change without a watcher. It also passes
with the race detector enabled.

## Reproduction

Build both versions of cmd/vexa with Go 1.24.0 on macOS arm64. Use the
binary from 06657c2c and the new binary in the same populated worktree.
Use the same locked sample dependencies for every process. For each of
seven rounds, launch a fresh pair of native lsp --stdio processes for each
row. Reverse which version runs first on alternate rounds. Wait for one
process to finish before launching the next. Initialize with the repository
root, empty capabilities and no initialization options. Send initialized,
then open the original sample as a version 1 document. Measure completion
with a monotonic clock from sending the request until receiving its result.
Use the position immediately after the dot and leave the suffix in place.

Repeat three times with identical input. Then make three more requests,
starting the clock before each full-document didChange. Send the original
source plus a newline, a numbered line comment and another newline.
Require deep equality of ordered completion items on every response.
Take medians within each process for the repeats and edits, then medians
across the seven processes per revision.

The local harness and raw measurements are under temp/recovery, outside
the tracked tree. Set BASE and VEXA_GO to the absolute binary paths.
Run from the root with Node 22.22.0.

```sh
SERVERS=base,go TRIALS=7 REP=3 EDITS=3 BENCH=1 OUT=temp/recovery/check-time \
  node temp/recovery/replay.mjs drizzle kysely pixi
python3 temp/recovery/summarize.py temp/recovery/check-time
```

## Results

Times in milliseconds include both the scope and inference fixes since
06657c2c and the import change. Every pair matched, including the complete
snippets and details. Repeated requests improved in all 21 pairs. Opening
Kysely improved in only four of seven pairs. Machine load varied between
rounds, so the small opening-time changes are inconclusive.

| Cursor in samples | Items | Initial before / after | Repeated before / after | Edited before / after |
| --- | ---: | ---: | ---: | ---: |
| drizzle/main.vx, users.name in eq | 9 | 245.61 / 229.36 | 106.76 / 72.53 | 202.11 / 179.50 |
| kysely/main.vx, database.selectFrom | 30 | 252.61 / 240.89 | 100.58 / 70.11 | 209.15 / 193.44 |
| pixi/html.vx, app.renderer.resize | 55 | 388.43 / 283.00 | 179.83 / 72.32 | 333.29 / 198.99 |

An earlier run after the key inference fix alone had repeat medians of
90, 92 and 88 ms against baselines of 90, 90 and 158 ms. The namespace
cache primarily helped Pixi. The disk work remained common to all three.
These numbers measure protocol latency. Editor scheduling and clients
that opt into member reuse need separate measurements.

## Protocol and compiler validation

Rebuild the VS Code server using scripts/buildVscodeServer.ts and run the
bundle and the Go executable over stdio. The original eight requests
still match on all 556 items. With the deeper probes included, 21 of 24
lists, 22 of 24 full diagnostic responses and 19 pairs of both agree.
The parallel reads preserve every Go item from 4dc835e3. The other
differences are recorded in the constrained-key journal.

Enable workspaceFileWatcher for a separate sequence. Request the list
before the existing identifier, replace it with its first letter, then
the first two letters, go back to one letter, restore the original
document and request the list at the dot. All 50 responses matched in
the two query chains, two Pixi receivers, both React location reads,
three Drizzle reads and the top-level Zod schema. Each sequence restored
the initial list and the final diagnostic responses matched.

TypeScript 5.9.3 confirmed the 55 renderer and 9 table labels, the rest
parameter on emit and the optional resolution parameter on resize.
It also confirmed the missing dialect field and all three projected
Zod properties. Vexa exposes two additional readonly array items for
computed and index access. Preserve this distinction when comparing the
32 parameter items with the 30 ordinary names from TypeScript.

The TypeScript, Go and esbuild bootstraps all reached fixed point
`8990675956145015531d54f77d66f46e0dd0aed47aca087437373c66a10899bd`.
Both checked bundles matched without diagnostics, including the first
native bundle comparison. The self-host checks ran the sample and
compared the Monaco syntax output.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
