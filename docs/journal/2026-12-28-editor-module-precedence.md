# Choosing one import target for editor features

## Two failures in opposite opening orders

On 93ecac48, save an `api.ts` that exports an interface with a `saved`
property. Import the interface from `./api`. Open a new `api.vx` that
exports the same interface with a `live` property. A saved VexaScript
sibling already wins in both bundlers. Go continued reporting `saved`
in the editor. TypeScript suggested `live` but navigating the import
name or its path still opened `api.ts`.

The old Go fallback consulted open files only after disk lookup failed.
That missed both a higher-priority sibling and a new file under an
explicit mapping. Apply the same candidate order to the compiler and
editor. A lookup supplied by the editor checks each source against
open documents as well as disk. It records missing candidates too, so
opening a new provider invalidates existing importers.

In TypeScript, moving cross-file lookup to the shared resolver fixed
path navigation but left the fifth response of `lsp-import-order`
pointing at `api.ts`. The declaration-file helper also probes ordinary
TypeScript files. Keep the chosen VexaScript source ahead of that
fallback. Resolve aliases and `baseUrl` using the requesting document,
and keep unrelated sibling files from masking package imports.

Opening the provider **first** revealed a separate bug. Loading project
configuration switched the Node server to a mapping-specific index
that had never seen the open provider. Editing it appeared to fix the
problem, then closing it could expose the stale copy in the original
index. Keep the workspace index stable. Seed newly encountered mapping
indexes from the open documents and propagate edits, closes and file
notifications to them. Use the consumer URI for the export lookup cache.
This duplicates some indexing work for workspaces with several distinct
sets of import mappings.

The two new shared transcripts check both orders, completions, module
and symbol destinations, diagnostics, and fallback after closing the
unsaved buffer. The longer transcript also covers an alias with no
saved source and a module under a configured base directory. Neither
transcript changes existing expectations.

## Checks outside the transcripts

- With two projects using the same alias for different files, both
  stdio servers selected the intended provider on seven consecutive
  requests per server through edit and close. A separate package test
  kept resolving to `node_modules/api/index.d.ts` with a sibling
  `api.ts` on disk and `api.vx` opened, edited and closed.
- The two bundle commands produced identical bytes on each of four
  inputs. Executing the bundles printed `vx` for relative, mapped and
  base directory imports, and `ts` for the explicit TypeScript path.
- Rebuilt the VS Code server with `pnpm vscodeext:bundle`. Compared 26
  positions against the native server and the previous run. All 2,286
  ordered items per server matched, including snippet and import edits.
  Diagnostic severities and messages matched. TypeScript 5.9.3 confirmed
  the five Drizzle and Zod member sets, with the established extra
  constructor on the VexaScript column.
- `pnpm cli vexa testFixtures/sample.vx` and the Go CLI agreed.
  `pnpm self-host:ci` with the native compiler and independent esbuild
  seed passed. All three routes reached the same fixed point, and the
  checked bundles were byte-identical with no diagnostics.
- `go test ./...` passed. The race detector and `go vet` passed on
  analysis, editor, lsp and modulegraph.

## Workspace traversal

The earlier CPU profile identified directory enumeration as the main
remaining cost without a watcher. Avoid caching directory contents for
these clients. They cannot signal new files or deletions. Read up to
four sibling directories concurrently, in batches of at most 64. Use
the same worker loop as import parsing. Consume each batch in the old
depth-first order, keeping files within a directory ascending. This
matters when two modules offer the same extension. The traversal test
uses 67 directories with nested files, hidden paths and node_modules.

Use the protocol and five cursor positions in
[the import index journal](2026-12-28-open-import-index.md). Build
`./cmd/vexa` at 93ecac48 and at this revision with Go 1.24.0 on macOS
arm64. Use Node 22.22.0 and pnpm 10.28.2 with locked dependencies.
Launch the two binaries sequentially from the same populated root,
alternating which goes first over five rounds. Restart for each
position. Wait for test workers to finish. Local drivers and raw
measurements are in `temp/shadow`.

```sh
export SERVERS=base,go TRIALS=5 BENCH=1
d=temp/shadow
export BASE="$PWD/$d/before" VEXA_GO="$PWD/$d/vexa-go"
REP=3 EDITS=3 OUT=$d/replay-final node $d/replay.mjs id data select insert parser
REP=4 EDITS=4 OUT=$d/switch-final node $d/switch.mjs id data select insert parser
python3 $d/summarize.py $d/replay-final
python3 $d/summarize.py $d/switch-final
```

## Results

Median latency in milliseconds. Each pair shows 93ecac48 first and the
updated native server second. The first request includes pending work
from didOpen. Without file watching, repeat at a single cursor. With
file watching, alternate between adjacent dots. For each edit include
the time to send a full document change that appends a numbered comment.

| Client | Cursor | First | Repeat or alternate | Edit |
| --- | --- | ---: | ---: | ---: |
| No watcher | Column | 180.9 / 176.2 | 44.1 / 37.0 | 134.7 / 126.8 |
| No watcher | Metadata | 209.4 / 204.3 | 57.8 / 50.8 | 161.6 / 156.7 |
| No watcher | Read model | 195.7 / 186.5 | 43.7 / 35.2 | 147.5 / 139.7 |
| No watcher | Write model | 258.4 / 248.6 | 63.4 / 56.2 | 205.1 / 212.2 |
| No watcher | Zod shape | 194.2 / 185.5 | 33.2 / 26.0 | 140.0 / 133.5 |
| Watched | Column | 179.1 / 173.8 | 8.3 / 8.2 | 97.6 / 98.7 |
| Watched | Metadata | 211.7 / 201.7 | 20.2 / 20.1 | 125.1 / 122.3 |
| Watched | Read model | 192.6 / 186.4 | 7.2 / 7.3 | 110.6 / 111.2 |
| Watched | Write model | 264.4 / 252.1 | 19.4 / 16.1 | 163.8 / 163.0 |
| Watched | Zod shape | 195.4 / 190.5 | 2.5 / 2.5 | 111.6 / 112.5 |

Without a watcher, the median paired change was
-3.5% for initial requests (21 of 25 faster),
-16.2% for subsequent requests (25 of 25 faster), and
-3.9% for edits (22 of 25 faster).

With a watcher and alternating cursors, the median paired change was
-3.2% for initial requests (21 of 25 faster),
-1.6% for subsequent requests (17 of 25 faster), and
+0.7% for edits (8 of 25 faster).

The write model edit median rose from 205.1 to 212.2 ms without a
watcher. Ten more alternating pairs restricted to `insert` with the
same three repeats and three edits did not reproduce that slowdown.
Edit medians were 211.0 and 205.0 ms, with a median paired change of
-3.1%. All ten additional pairs matched on ordered items.

The watched client already reuses directory lists after its first scan.
The +0.7% edit change does not establish a speedup there. All 50 pairs
in the main comparison matched on
ordered completion items. The three traversal and import index tests
also passed five repetitions each at GOMAXPROCS 1, 2 and 8. The final
`pnpm test` run passed 5,615 tests with no skips.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
