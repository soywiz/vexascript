# Incremental indexes for workspace references

## Symptom and scope

With the repository open, requests on `Vec2.x` in `samples/pixi/utils.vx` inspected hundreds of files containing the letter x. A matching substring in `export` was enough to admit a file. Even with disk sources cached, each request followed imports forward from each candidate. The earlier fix for declaration navigation prevented type checking unrelated projects but still rebuilt the edges on every request.

## What changed

Both implementations now store the reverse import and re-export graph and a set of complete identifier spellings per file. A search starts at the declaration and traverses importers, including intermediate barrels that never mention the member. It filters the resulting files by name, restores workspace order and checks the actual declaration identity and source range. Operator references still use overload resolution. The name sets include words from quoted keys and can admit extra candidates from strings and comments. Non-ASCII names, punctuation and sources with escapes bypass the name filter. The semantic check handles those cases.

The first request constructs the indexes. Subsequent requests share them in watched workspaces. Buffer replacement, undo and disk notifications invalidate changed paths. Closing a draft restores the disk version or removes the draft. The local resolver records missing source candidates so that opening a previously missing bridge connects existing consumers. A re-export outside watched roots keeps its consumers eligible because the server cannot track changes in that module. Tests check the number of indexed files, including zero rebuilds on a repeated query and one when a bridge changes. The TypeScript tests also change an overlay during two simultaneous cold queries.

## Investigation

- Indexing alone left TypeScript reloading declarations and type checking Pixi on every request, especially on `addTo`. Reusing the existing LSP analysis session for an open document with identical source removed this work. A regression test supplies mismatched source to exercise the fallback.
- The initial serial Go implementation regressed first-search latency from 91 to 120 ms in one six-round run. Bounded batches reuse the workspace reader for disk access and parsing. The request goroutine owns open-buffer callbacks, resolution and publication. A second comparison of the serial and batched implementations measured 122 and 89 ms respectively.
- VS Code watches JSON files. Writing a timing report inside the workspace during each lookup caused unrelated file events. The paired editor measurements use profiles and result files outside the workspace.
- The first checked bootstrap reported six TypeScript-backend diagnostics and one Go-backend diagnostic even though `tsc` passed. Explicit collection element types, guards for absent buckets and a single-argument loader allowed both VexaScript checkers to verify the compiler.

## Reproduction

Build the extension for each revision with `pnpm --dir plugins/vscode bundle-extension`. Keep both copies of `plugins/vscode/dist` outside the workspace, including the runtime declarations and server dependencies. From the repository root on Apple silicon, run the following with the Pixi sample dependencies installed.

```sh
VEXA_RUNS=6 node scripts/benchmarkReferences.cjs \
  "$BEFORE/native/darwin-arm64/vexa" "$BEFORE/vexa.mjs" \
  "$AFTER/vexa.mjs" "$AFTER/native/darwin-arm64/vexa" > /tmp/references.json
```

The baseline was `14558243`. Each round uses fresh server processes and reverses the order of the variants. A definition request precedes the first search and the first search after each edit. Times cover a full reference request over stdio, including transport. They exclude process startup and the preceding definition. The four-request burst measures the slowest completion in each group. Each server run checks all ranges and their order against the other runs. Initial results include ten locations for the field, five for the extension and three for the operator. Removing one field use, dropping the import and restoring the original text gives nine, eight and ten field locations respectively.

## Results

Medians in milliseconds on the repository workspace. Each repeated symbol has 42 observations per variant. Other rows have six. The intermediate TypeScript build contained the two indexes and still rebuilt semantic sessions for consumers.

| Request | Go before | Go after | TS before | TS indexes only | TS after |
| --- | ---: | ---: | ---: | ---: | ---: |
| First `x` | 86.99 | 66.90 | 694.41 | 441.09 | 477.51 |
| Repeated `x` | 10.78 | 0.14 | 169.97 | 109.42 | 6.33 |
| `operator+` | 5.78 | 0.33 | 182.52 | 107.75 | 2.71 |
| `addTo` | 1.97 | 0.20 | 112.28 | 103.80 | 2.31 |
| Edited use | 10.77 | 0.29 | 160.31 | 104.36 | 56.74 |
| Removed import | 10.39 | 0.13 | 55.50 | 0.89 | 0.95 |
| Restored source | 10.59 | 0.32 | 171.54 | 105.33 | 52.71 |
| Four concurrent `x` requests | 41.69 | 0.39 | 557.00 | 407.29 | 13.83 |

## Editor verification

Two temporary VS Code profiles loaded the old and new builds respectively. Each went through Go, TypeScript and Go again. For each activation the driver requested references on each declaration five more times, navigated from declarations and uses, edited `center.x` without saving and undid the edit. The driver verified locations, the follow-up definition request and the field counts after editing and undoing.

Medians below include the extension host and the VS Code reference provider. The measurements cover ten repeated requests per symbol for Go and five for TypeScript per build. They exclude rendering of the references panel.

| Symbol | Go before | Go after | TS before | TS after |
| --- | ---: | ---: | ---: | ---: |
| `x` | 13.12 | 1.32 | 123.48 | 7.31 |
| `operator+` | 7.41 | 1.51 | 139.86 | 2.71 |
| `addTo` | 2.85 | 1.06 | 90.08 | 2.29 |

Initial provider calls were variable. Go took 156 and 112 ms before, then 156 and 171 ms after. TypeScript took 630 ms before and 352 ms after. The small editor sample does not establish a Go cold-start improvement. The stdio comparison includes more independent runs and less concurrent editor activity.

A separate check left `html.vx` closed. Both versions of both servers returned the same ten, five and three locations as the two-open-file test. The indexes narrow the candidate set, but a closed consumer still incurs semantic analysis. The repeated-query timings above apply to two open documents.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2 and Go 1.27.5
