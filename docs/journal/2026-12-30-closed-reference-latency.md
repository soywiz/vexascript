# First reference searches and closed consumers

## Investigation

The reverse import index at `76028552` reduced the Pixi search for `Vec2.x` to two files. With only `utils.vx` open, both backends still loaded the declarations and checked `html.vx` again on every search, including consecutive searches for different symbols. A four-request burst paid most of that cost four times.

The first version of the optimization reused disk analyses and walked tokens on the first scan. That improved repeated searches but threw away the resolved editor analysis on close. A separate close measurement still took about 86 ms in Go and 152 ms in TypeScript in one trial. The close handler now offers the last resolved snapshot to the reference index before releasing the open session. Each backend compares it with fresh disk text before reuse. Tests discard unsaved changes while the file still contains the searched spelling.

Retaining the resolved snapshot still left about 46 ms after closing in TypeScript. The close callback invalidated the entire watched directory listing, even when only an overlay had changed. A counting VFS reproduced two enumerations for one saved file. Closing now drops the file text and reconciles the open set against the existing disk list. Independent create and delete notifications still invalidate the listing.

Another profiling run counted workspace I/O calls in TypeScript. The repository had 1,173 VexaScript files. The resolver asked about 98 project directories. Reusing project configuration probes within the scan reduced metadata queries from 1,514 to 448. Sharing module existence probes reduced those calls from 1,484 to 695. Skipping project discovery altogether was faster but would miss aliases and base URLs. Both implementations share the actual project resolver's successful and failed probes for one scan only.

The first checked bootstrap reported seven TypeScript-backend diagnostics and two Go-backend diagnostics even though TypeScript accepted the changes. Explicit source and iterator guards fixed narrowing. Keeping the original promise and attaching rejection cleanup separately avoided inferring a void alternative. Peeking at the analysis before closing the document preserved the existing callback signature.

The first full suite passed 5,736 tests and failed the strict parse of the compiler source tree. The checked bootstrap excludes tests, so it had missed a definite assignment assertion on a local variable inside the pending-analysis test. Parsing the changed files individually identified that declaration. An explicitly optional callback with a non-null assertion at the call site restored strict parsing of all 328 files without changing the parser or its expectations.

## Invariants

- Files with syntax already available contribute their AST imports. Other files use the ordinary lexer to collect static import and re-export candidates. Comments between tokens and escaped paths use the same lexical rules as compilation. Candidates still need a semantic match.
- Watched workspaces retain up to four recently used closed semantic sessions. Each graph can vary in size, so the four-entry limit gives no fixed memory ceiling. No reference locations are cached. Search includes the current editor text before disk, traverses re-exports and filters by the actual declaration.
- Edits evict the changed entry and its transitive importers. Consumers of unwatched re-exports bypass reuse. A pending TypeScript analysis belongs to the entry that started it. Eviction while it runs prevents stale completion or rejection from replacing a newer entry.
- The first search still enumerates the workspace and must analyze previously unseen consumers. Cached sessions help the next request, including requests for other members.

## Reproduction

Build both versions with `pnpm --dir plugins/vscode bundle-extension`. Keep separate copies of the entire extension dist directories and install the Pixi sample dependencies. From the repository root on Apple silicon run

```sh
for closed in 1 0; do
  VEXA_CLOSED=$closed VEXA_RUNS=6 node scripts/benchmarkReferences.cjs \
    "$BEFORE/native/darwin-arm64/vexa" "$BEFORE/vexa.mjs" \
    "$AFTER/vexa.mjs" "$AFTER/native/darwin-arm64/vexa" > "/tmp/references-$closed.json"
done
```

Each round reverses server order. A definition request precedes the first search and fences edits. These are elapsed times over stdio excluding startup, the preliminary definition and UI rendering. The first request uses a fresh process with a populated OS filesystem cache. Each repeated symbol has 42 observations per variant. Other rows have six. The burst reports the time to the last of four concurrent responses. Each run compares all locations, ranges and ordering, including the edited, removed and restored cases.

## Results

Medians in milliseconds with `html.vx` initially closed. Only `utils.vx` is open through the burst. The driver then opens the consumer to edit it.

| Request | Go before | Go after | TS before | TS after |
| --- | ---: | ---: | ---: | ---: |
| First `x` | 191.37 | 178.30 | 425.06 | 287.92 |
| Repeated `x` | 83.41 | 0.13 | 105.63 | 4.08 |
| `operator+` | 83.51 | 0.30 | 104.22 | 1.52 |
| `addTo` | 83.47 | 0.17 | 102.47 | 0.85 |
| Four concurrent `x` requests | 330.37 | 0.33 | 395.88 | 11.35 |
| Edited use | 0.33 | 0.28 | 119.21 | 131.21 |
| Removed import | 0.13 | 0.12 | 0.82 | 0.90 |
| Restored source | 0.28 | 0.30 | 43.05 | 51.05 |
| First `x` after close | 83.22 | 0.48 | 145.28 | 4.67 |

With both documents initially open

| Request | Go before | Go after | TS before | TS after |
| --- | ---: | ---: | ---: | ---: |
| First `x` | 72.91 | 55.01 | 492.30 | 328.39 |
| Repeated `x` | 0.17 | 0.18 | 6.20 | 4.75 |
| `operator+` | 0.36 | 0.37 | 2.76 | 1.81 |
| `addTo` | 0.22 | 0.23 | 2.38 | 1.05 |
| Four concurrent `x` requests | 0.38 | 0.41 | 13.63 | 13.30 |
| Edited use | 0.35 | 0.33 | 59.75 | 52.76 |
| Removed import | 0.16 | 0.19 | 1.18 | 1.09 |
| Restored source | 0.34 | 0.41 | 62.04 | 53.96 |
| First `x` after close | 88.02 | 0.61 | 226.43 | 7.50 |

All 1,440 reference responses across 48 processes matched the expected locations. The closed run ended each cold search with ten field locations, including both uses in the unopened consumer. The short repeated queries show the largest gain. Cold Go requests with the consumer closed still take around 178 ms. The TypeScript edit immediately after first opening the consumer increased from 119 to 131 ms, and restoring the text took 51 ms instead of 43 ms. In the initially open run both edit medians fell. These costs include checking changed open text, which invalidates the previous result. The benchmark does not isolate a cause for the difference.

## Editor verification

Two temporary VS Code profiles started with Go and TypeScript respectively. The driver asserted that the consumer was absent from open documents before requesting references on `Vec2.x`, then requested the field again, `operator+` and `addTo`. Opening the consumer produced the same locations for all three symbols. The Go profile also switched to TypeScript and back. The driver followed definitions from usages, verified the next definition request, edited a field use and undid the edit. The measurements above use the protocol and exclude panel rendering.

A separate comparison launched five fresh VS Code development profiles per build and backend, alternating the order. The driver called `vscode.executeReferenceProvider` after a definition request, checked that `html.vx` stayed closed and compared exact locations across versions. Times include the extension host, with five first calls and 25 repeated calls per symbol per variant.

| VS Code request, ms | Go before | Go after | TS before | TS after |
| --- | ---: | ---: | ---: | ---: |
| First `x` | 263.78 | 246.10 | 455.34 | 325.29 |
| Repeated `x` | 72.07 | 3.99 | 87.12 | 6.73 |
| `operator+` | 73.19 | 2.34 | 83.07 | 2.58 |
| `addTo` | 76.88 | 1.71 | 75.40 | 1.53 |

The first Go comparison alone regressed from 274 to 348 ms. The next four updated Go measurements were 246, 235, 215 and 264 ms. The median gain for that first call is modest relative to the spread. Repeated searches are where keeping the checked consumer pays off most consistently.

The stdio stress check used seven closed files importing two classes with a field named `x`. It changed one receiver to the other class, opened a draft, discarded it, deleted and recreated a consumer, then restored the original receiver. Including the declaration, both servers returned counts of 8, 8, 7, 8, 7, 6, 7 and 8 with identical ranges. A search spanning more than four consumers may evict analyses needed by the next search.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2 and Go 1.27.5
