# Open imports and member completion across documents

## Reproducing stale results

At 2c74330c the first extension completion could succeed while a later
one proposed an obsolete edit. A receiver-specific search never filled
the complete TypeScript export cache. A code action looking for a
missing name did. After that search, opening an edited copy of
`units.vx` left `zzSaved` in the suggestions even when the editor
declared `zzHours`. Changing the receiver to a string also failed to
remove the suggestion on a number. The shared `lsp-open-imports`
transcript warms the cache through that code action and checks the
actual additional text edits.

Invalidate the full export lookup on buffer changes. Both servers now
combine the workspace listing with pending or open VexaScript files
under the same roots, excluding dot paths and node_modules. Keep the
disk listing separate so closing a new file removes it immediately.
Native declaration loading and import diagnostics also consult open
source candidates after local resolution fails. Restrict the fallback
to open documents so navigation's file system search cannot silently
expand the set of supported disk imports.

## Why opening the consumer first matters

Opening an unsaved provider first fixed completions and diagnostics
but missed a second bug. When the consumer was already open, TypeScript
offered the correct property and simultaneously reported four stale
diagnostics, including a missing module. The dependency set contained
only successful resolutions. Register each path the resolver actually
checks before its asynchronous lookup. This covers a missing sibling,
extensionless imports and dependencies reached through a re-export.
An existing `saved.vx` still stops resolution before `saved.ts`.

Go suppressed a missing property whenever the import had the same
name. Simply removing that exemption failed the isolated duration
fixture. Without a module graph a named value import could still be
an extension. With a graph the checker can distinguish a missing
module, a matching extension and an ordinary constant of the same
name. The transcript checks all three states, then closes the provider
without saving and requires the original errors to return. The
extension syntax is specific to VexaScript. TypeScript's language
service cannot supply an oracle for those extensions.

## Native import index

A 40-repeat profile of `PublicUserSchema.shape.` on the repository root
spent 46.5% of CPU samples under `os.ReadFile` and 20.7% under
`os.ReadDir`. The initial reuse experiment reduced total sampled CPU
from 5.46 to 1.99 seconds. Scanning directories remained the largest
cost for clients without file watching.

Keep disk summaries of symbol names, kinds and extension declarations
per server. Open documents take priority and are read on the request
goroutine. Disk workers read the index concurrently, then the request
goroutine publishes the results in source order. This preserves the
chosen import for duplicate names across batches. The VS Code client
watches workspace VexaScript files. Its server reuses the listing
until a watched change or workspace refresh. Other clients still scan
directories and validate file identity, size and modification time.
The tests replace a file with one of equal size and timestamp, then
remove it. A writer that deliberately preserves all three attributes
during an in-place edit can defeat the metadata check without a file
watcher.

## Reproduction

Use macOS arm64, Go 1.24.0, Node 22.22.0, pnpm 10.28.2 and the locked
sample dependencies. Build `./cmd/vexa` at 2c74330c and at this
revision. Run both binaries in the same populated repository root.
Local drivers and raw JSON are in `temp/member-scan`. Each trial starts
a fresh pair of `lsp --stdio` servers, reversing the launch order on
alternate trials. After initialization and didOpen, measure elapsed
time from the completion request to its response. For full document
edits, start the clock before didChange and append a numbered line
comment to the original source. Compare ordered completion items,
including edits and snippets. Use the median within each process,
then the median across processes.

Use `samples/drizzle/main.vx` at `users.id.^name`. For the other three
Drizzle positions insert a single expression immediately before the
adultAda declaration. Use `users.id._.^data`, `users.$inferSelect.^name`
and `users.$inferInsert.^name`. For Zod insert
`PublicUserSchema.shape.^name` before the parse call in
`samples/zod/main.vx`. The caret marks the cursor and is removed from
the source. With no initialization options repeat at the same position.
With `workspaceFileWatcher` enabled, alternate between that position
and the preceding dot. This forces a new member lookup even when the
source is unchanged.

Run the local drivers after the test workers exit. `BASE` and
`VEXA_GO` should be absolute paths to the two binaries.

```sh
export SERVERS=base,go TRIALS=5 BENCH=1
d=temp/member-scan
REP=3 EDITS=3 OUT=$d/replay-final node $d/replay.mjs id data select insert parser
REP=4 EDITS=4 OUT=$d/switch-final node $d/switch.mjs id data select insert parser
python3 $d/summarize.py $d/replay-final
python3 $d/summarize.py $d/switch-final
```

## Results

Median milliseconds at each cursor. Each pair shows 2c74330c first
and the updated server second. The first request includes any work
still pending after didOpen.

| Client | Cursor | First | Repeat or alternate | Edit |
| --- | --- | ---: | ---: | ---: |
| No watcher | Column | 193.6 / 184.2 | 65.6 / 44.0 | 155.2 / 133.6 |
| No watcher | Metadata | 209.7 / 208.8 | 79.2 / 57.1 | 181.2 / 162.8 |
| No watcher | Read model | 189.8 / 188.9 | 63.3 / 42.8 | 165.4 / 146.0 |
| No watcher | Write model | 254.9 / 254.6 | 85.4 / 61.9 | 235.8 / 210.1 |
| No watcher | Zod shape | 195.0 / 196.6 | 56.1 / 32.7 | 169.4 / 141.2 |
| Watched | Column | 190.3 / 181.1 | 59.1 / 8.3 | 155.7 / 102.2 |
| Watched | Metadata | 210.1 / 213.3 | 71.7 / 20.6 | 181.9 / 128.9 |
| Watched | Read model | 193.9 / 194.7 | 59.9 / 7.5 | 164.1 / 112.0 |
| Watched | Write model | 261.8 / 250.8 | 70.0 / 17.1 | 221.8 / 164.8 |
| Watched | Zod shape | 195.8 / 201.3 | 57.4 / 2.4 | 166.4 / 113.4 |

Without a watcher, the median paired change was
+0.3% for initial requests (12 of 25 faster),
-32.0% for subsequent requests (25 of 25 faster), and
-12.0% for edits (25 of 25 faster).

With a watcher and alternating cursors, the median paired change was
+0.5% for initial requests (11 of 25 faster),
-86.3% for subsequent requests (25 of 25 faster), and
-31.6% for edits (25 of 25 faster).

## Validation

- The final `pnpm test` run passed 5,609 tests with no skips. Go passed
  `go test ./...` and both `go test -race` and `go vet` for analysis,
  editor, lsp and modulegraph.
- `pnpm self-host:ci` with the independent esbuild seed and required
  native bootstrap reached the same fixed point through all three
  routes. The two checked bundles were byte-identical with zero
  diagnostics. Both CLIs also agreed on `testFixtures/sample.vx`.
- In a two-file bundle, import `zzMinutes` and run
  `console.log(10.zzMinutes)`. With `export val number.zzMinutes =>
  this * 60` both bundles were byte-identical and printed 600. With
  `export const zzMinutes = 60` the old Go compiler emitted a bundle
  that printed undefined. Both updated CLIs reject it at line 2,
  column 16 with MYL2004.
- Compared the bundled VS Code server from `pnpm vscodeext:bundle`
  and native stdio server on 26 positions. All 2,286 ordered items per
  server across opening, repeating and editing agreed, as did the
  diagnostic severities and messages. The extra five alternating-cursor
  sequences also agreed. Watch notifications for a creation, rename
  of an exported symbol and deletion changed both lists as expected.
- TypeScript 5.9.3 against Drizzle 0.45.2 and Zod 4.4.3 confirmed all
  five projected member sets. VexaScript also offers the existing
  constructor on the Drizzle column. No previous snapshot changed.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
