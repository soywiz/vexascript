# Avoid reading every Go reference candidate again

## Why another pass

The [field reference measurements](2026-12-28-field-references.md)
showed a small rise in the repeated Go medians even when a query
targeted an ordinary exported value. The watched workspace reused
its file list, then read all 180 unrelated files again before testing
whether they contained the name.

Reuse disk bytes in the existing server-owned import index. Charge
the capacity of each byte slice against an 8 MiB budget for source
buffers. Paths and map overhead are separate. A file that does not
fit still participates in the search through the normal disk path.
A workspace refresh releases the buffers and restores the budget.

Reusing a fully analyzed document would risk retaining the results
of imports that have since changed in memory. Instead, the search
checks open documents first and analyzes each matching disk source
with the current workspace resolver. Unwatched clients, workspaces
without roots and paths outside the watched roots bypass the cache.

## Checks

The initial Go test on ea1180aa saw a disk edit before the simulated
watch notification and returned one reference instead of three.
The regression test now covers the disk snapshot, an unsaved overlay,
refresh with the overlay still open, closing it, and immediate disk
reads without a watcher. A second test checks the budget, out-of-root
reads and recovery after clearing the index.

An independent stdio run compared both Go binaries with the packaged
TypeScript server. It warmed a negative result, changed a file on disk,
opened a different version, changed the disk file under the open
document, edited and closed the buffer, then changed the disk file twice.
Each disk change sent `workspace/didChangeWatchedFiles`. The reference
counts were 9, 9, 11, 12, 12, 11, 9, 12 and 9. Every rename had exactly
the same locations as its reference search. The two Go versions also
matched without the watcher or any file-change notifications.
All 120 Go cursor probes in the field investigation still matched the
official TypeScript reference and rename sets.

## Performance

Use the [185-file protocol](2026-12-28-field-references.md#measuring-workspace-searches)
with two native binaries, ea1180aa and the version using watched disk
sources. Run 64 pairs with alternating order. Check all 1,664 ordered
responses from 128 fresh processes. Medians are in milliseconds.

| Operation | ea1180aa | Cached sources | Faster pairs |
| --- | ---: | ---: | ---: |
| First search | 4.083 | 4.070 | 31 |
| Export references | 3.531 | 0.755 | 63 |
| Export rename | 3.587 | 0.732 | 64 |
| Member references | 3.545 | 0.699 | 64 |

The first search still reads the files. Repeated operations took
79%, 80% and 80% less time respectively. These measurements apply
to the watched workspace while sources fit in the budget.

## Oversized workspace

Repeated the disk and buffer sequence with 36 more files sorted
before the clients. Each contains a comment with 262,144 characters,
so the initial scan exceeds the source budget. Created a new client
at the end of the listing, requested references and rename twice,
changed it, then deleted it. Each mutation had a watcher event.
The four additional counts were 12, 12, 11 and 9. Both Go binaries
agreed on all 13 searches and their corresponding edits.

## Final comparison with a6e33154

With both changes present, repeated the same benchmark with 24 fresh
pairs for each implementation against the original baseline. All 1,248
responses agreed. Every repeated operation improved in all 24 pairs.
The initial Go search took an extra 0.071 ms in the median.

| Median in ms | Go before | Go after | TypeScript before | TypeScript after |
| --- | ---: | ---: | ---: | ---: |
| First search | 4.138 | 4.209 | 111.998 | 110.548 |
| Export references | 3.308 | 0.721 | 2.039 | 0.873 |
| Export rename | 3.441 | 0.723 | 1.897 | 1.111 |
| Member references | 3.444 | 0.656 | 2.460 | 1.639 |

## Validation

- `pnpm test` passed all 5,654 tests in 277 suites with zero skips.
  `go test ./...` passed, as did race detection and vet on editor,
  LSP, analysis and syntax.
- Rebuilt both CLIs and compared their output on the sample. Repeated
  the 14 MCP edits and all 28 subsequent bundle executions. All matched.
- All three self-hosting routes reached the same digest as the first
  field reference change. Both VexaScript checkers had zero diagnostics.
- The two servers retained the 41 definition targets per server and
  the 762 ordered completions across the 26 real-project probes.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
