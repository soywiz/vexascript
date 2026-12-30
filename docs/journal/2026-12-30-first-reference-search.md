# First reference search, opening the consumer and undo

## Reproduction

The watched Pixi benchmark at `45a9d14c` opens only `samples/pixi/utils.vx` when `VEXA_CLOSED=1`. Its first lookup of `Vec2.x` includes the scan of the repository and semantic checking of `html.vx`. After a burst of requests the benchmark opens that consumer, replaces one field access, removes the import and restores the original text. The previous iteration reduced repeated lookups but measured a TypeScript regression from 119.21 to 131.21 ms on the first edit.

Opening a previously checked file discarded the reference snapshot. The editor then rebuilt the same imports to answer the first request after a body edit. The old reference-only resolver also lacked the editor's ambient declarations and dependency tracking, so simply putting that result into the open-document cache would have lost type information and invalidation edges.

## Iterations and safeguards

- Using the editor resolver in isolation and transferring the completed session reduced a three-run TypeScript edit median from 140 to 58 ms. On its own it increased the first closed lookup from 325 to 369 ms. The full editor resolution costs more. A timed trace split the first search into a 135 ms index refresh, including 44 ms of directory reads, and 175 ms of consumer resolution and checking.
- Both directory traversals now batch across parent directories. The returned order stays depth-first because it breaks ties in other editor operations. A synthetic tree with one child per branch previously read just one child at a time. In the TypeScript refresh a slow first file held up the next batch even after 63 files had finished. With up to 64 workers the other 129 files in the test finish before the delayed file. Workers settle before a retry can start.
- Go checks a closed consumer against the current editor buffers first. It can borrow already parsed declaration syntax from the querying document. A triple-slash path reference carries edges stored separately in the resolver, so files with those edges still use the full loader. The consumer gets independent type checking.
- TypeScript can use an open provider's syntax and analysis together. Import collection still traverses nested imports to record invalidation dependencies. A regression test changes an exported number on disk to a string in the editor and checks both its type and a transitive dependency.
- The watched reference index remains the owner of the four closed entries. An unfinished promise cannot supply a session on open. A late completion only updates its own entry. A weak association in the editor carries the resolved import graph for the exact URI and text without extending the index's lifetime. The open cache holds one extra previous session across the editor for exact undo within the same import graph. Closing, clearing or invalidating the document discards it.
- The first checked bootstrap reported nine TypeScript-backend diagnostics even though `tsc` passed. The empty fallback after a failed directory read inferred an unknown element type, and the callback reading the provider from its own cache inferred an unknown return type. Explicit directory entries, an early return on an unreadable directory and an explicit callback return type resolved both. The strict bootstrap then passed with byte-identical bundles and zero diagnostics from both checkers.

## Measurements

Compare the saved VS Code server artifacts from `45a9d14c` with the rebuilt artifacts. Run each command from the repository root with the servers in separate folders alongside their runtime assets.

```sh
VEXA_RUNS=6 VEXA_CLOSED=1 node scripts/benchmarkReferences.cjs before/go before/ts.mjs after/ts.mjs after/go
VEXA_RUNS=6 VEXA_CLOSED=0 node scripts/benchmarkReferences.cjs before/go before/ts.mjs after/ts.mjs after/go
```

Times are medians in milliseconds. Each round alternates the order of four fresh server processes. The benchmark fences document notifications with a definition request. Times include stdio transport for the search and exclude startup and the fence. In Go, work performed synchronously on document changes can precede this timing. All locations must match, including ranges. Each burst records the last of four concurrent replies.

### Consumer initially closed

| Request | Go before | Go after | TS before | TS after |
| --- | ---: | ---: | ---: | ---: |
| First `x` | 184.57 | 134.02 | 290.04 | 270.81 |
| Repeated `x` | 0.18 | 0.15 | 4.13 | 4.14 |
| `operator+` | 0.34 | 0.34 | 1.56 | 1.65 |
| `addTo` | 0.21 | 0.20 | 0.97 | 0.94 |
| Four concurrent `x` requests | 0.32 | 0.32 | 11.70 | 11.92 |
| Edited use | 0.34 | 0.32 | 130.83 | 52.99 |
| Removed import | 0.14 | 0.14 | 0.92 | 0.92 |
| Restored source | 0.34 | 0.26 | 53.35 | 3.78 |
| First `x` after close | 0.45 | 0.42 | 4.74 | 4.55 |

### Consumer open

| Request | Go before | Go after | TS before | TS after |
| --- | ---: | ---: | ---: | ---: |
| First `x` | 49.83 | 42.63 | 304.36 | 263.86 |
| Repeated `x` | 0.13 | 0.14 | 4.11 | 3.91 |
| `operator+` | 0.28 | 0.28 | 1.49 | 1.41 |
| `addTo` | 0.17 | 0.17 | 0.91 | 0.89 |
| Four concurrent `x` requests | 0.33 | 0.30 | 12.45 | 11.39 |
| Edited use | 0.24 | 0.28 | 50.97 | 51.67 |
| Removed import | 0.11 | 0.14 | 0.84 | 0.88 |
| Restored source | 0.27 | 0.27 | 49.15 | 3.62 |
| First `x` after close | 0.48 | 0.39 | 7.06 | 4.68 |

All 1,440 responses across the 48 processes matched. The first closed lookup improved by 27% in Go and 7% in TypeScript. The first TypeScript edit after opening a closed consumer improved by 59%. With both files already open the edit stayed around 51 ms. Repeated lookups and bursts varied slightly in both directions. The TypeScript first closed lookup still ranged from 266 to 294 ms, including the first analysis of the consumer.

## Editor and invalidation checks

Two temporary VS Code extension development profiles ran against the repository. Each started with only the provider open. The reference command returned ten field locations, three operator locations and five extension locations, including declarations. Opening the consumer preserved those locations. The Go profile switched to TypeScript and back. The driver followed definitions for all three symbols, replaced a field access, observed nine results, undid the edit and observed ten again. Definition lookup following the field search returned within 5 ms in these runs.

A separate stdio check used seven closed consumers of two classes with identically named fields. It changed a receiver, opened and discarded a draft, deleted and recreated a file, then restored the receiver. Both servers agreed on all ranges and on counts of 8, 8, 7, 8, 7, 6, 7 and 8. This exceeds the four-entry semantic cache. Workspaces with many actual consumers can still require repeated checking after eviction.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2 and Go 1.27.5
