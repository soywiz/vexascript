# First Zod completion in VS Code

## Result

With the editor running, the median wait for `PublicUserSchema.parse`
fell from 1,162 to 172 ms (85% less). The built-in TypeScript provider
took 182 ms. In a separate stdio comparison all 62 completion entries
matched the previous server byte for byte, including details and snippets.
Full diagnostics still completed with no errors on the unmodified example.

The table shows milliseconds. Each cell is the median of three fresh VS Code
processes per provider and scenario. Repeats and prefixes use each run's
median. The previous VexaScript build is `0edf0619`. Only the first two rows time the
first request. The other rows use the running-editor sequence.

| Operation | Built-in TypeScript | VexaScript before | VexaScript after |
| --- | ---: | ---: | ---: |
| First Zod suggestion, editor active | 182 | 1162 | 172 |
| First Zod suggestion, including activation | 1788 | 2343 | 1142 |
| Repeat at the same position | 8 | 6 | 6 |
| Editing the member prefix | 50 | 20 | 20 |
| After editing a different line | 46 | 178 | 124 |
| Type mismatch appears | 373 | 360 | 326 |
| Type mismatch clears | 358 | 367 | 321 |
| Missing member appears | 374 | 369 | 324 |
| Missing member clears | 366 | 363 | 321 |

The individual first-request measurements show the spread.

| Scenario | Built-in TypeScript | VexaScript before | VexaScript after |
| --- | ---: | ---: | ---: |
| Editor active | 182, 240, 178 | 1284, 1162, 1109 | 180, 172, 151 |
| Including activation | 1788, 1623, 2210 | 2575, 2343, 2320 | 1142, 1273, 1024 |

The table uses fresh runs of all three providers, rotating their order
after the last code change. Local measurements varied between sessions.
Before widening background preparation to cover multiple projects, the
paired medians were 156, 1,245 and 201 ms respectively. Three separate
VexaScript-only verification runs with the final code took 271, 229 and
335 ms. Those runs were outside the rotation and lack concurrent baseline
measurements.

Hono, the first file in the normal sequence, includes extension startup.
Its median went from 1,237 ms to
1,469 ms. Three runs do not establish the
cause of changes in activation time.

We also ran the eight original samples in the repository twice per version.
The unmodified `samples/zod/main.vx` took 1,266 and
1,580 ms before. It took 282 and 344 ms with the final build. This larger workspace
and the original source differ from the paired comparison. All eight files
passed the suggestion, edit and diagnostic assertions.

## What the servers spent time on

The [previous comparison](2026-12-20-vscode-typescript-comparison.md) found
187 ms for the built-in provider and 1,181 ms for VexaScript. This was the
first Zod query in a running editor. It did not measure extension startup.

In a separate trace, the built-in TypeScript 6.0.3 semantic server took
62 ms to open the Zod project and 27 ms for `completionInfo`, including
19 ms of semantic work. The project was opened on demand. The VexaScript
trace showed a diagnostic pull starting first. Completion reused the pending
analysis and waited for **all** the imports and the active file to finish.
In a representative stdio trace the imports alone took about 1.1 s.
The requested value is defined near the start of the first module. The
rest of its schemas and the models, parsing and transformation modules
were all checked before producing the list. Reusing the pending promise
saved work but left an interactive request waiting for unrelated results.

A CPU profile also showed two avoidable costs. Reading one namespace member
expanded the types of hundreds of other exports. Checking small structural
constraints instantiated all the inherited members of a large interface.
One such check took about 57 ms before targeting just the required field.
Optimizing that one case alone moved the same cost to a two-field constraint.

## Changes and safeguards

- Look up structural fields directly and resolve only the requested
  interface members for small explicit targets. Dynamic indexes still
  require checking every source property. Walk type-query dependencies
  only for included declarations. Keep project analysis lazy when
  looking for extensions that the imported file does not declare.
- For a direct named import, check the actual binding at the cursor. An
  immutable export whose named interface is available can answer through
  the regular member builder. Unsupported receivers and shadowed names
  use the full path. The checker retains its scope, flow and position
  across yields. It finishes later statements and diagnostics exactly
  once. A provisional analysis never enters the session cache. A document
  edit while imports are pending invalidates the response.
- After workspace indexing and the first completed session, the Node
  server can prepare selective declaration caches if the document stays
  open and unchanged for 400 ms. It ranks the sets of named value imports
  repeated in sibling files. The server starts at most four requests, one
  at a time, checking for edits and a 250 ms budget between requests. A
  single package can exceed that soft budget. This trades background CPU
  and memory for a faster later lookup. It neither checks the unopened
  source files nor caches suggestions for them. The heuristic is independent
  of package names.
- Filtering the declarations for one exported name produced a fresh array
  on every import. Array-keyed caches therefore missed on the next alias,
  even after background preparation. Cache the resolved type and display
  type by the actual typings object and export name. Retain the origin
  and the local binding separately for each caller.
- In the desktop extension these changes run in the TypeScript LSP.
  The independent Go implementation and the wire protocol are unchanged.

## Alternatives and failure modes

- A scratch probe checking only the prefix through the requested schema
  confirmed the critical path. Permanently truncating the module would
  lose diagnostics. Rechecking it separately would duplicate work.
  Disabling validation still paid for inference. Special-casing a single
  callable signature did not account for the expensive generic comparisons.
- Preparing declarations alone sometimes **increased** latency. Without
  filesystem waits, synchronous checks ran before the completion request
  could join them. One VS Code run took 644 ms despite a 170 ms direct
  server probe. The checker now gives the event loop opportunities between
  statements, including while no interactive request has arrived. This is
  cooperative scheduling, so one expensive statement can still delay input.
- Preparing just one shared package worked in the small paired workspace,
  but in the repository the most common import belonged to Question
  Kingdom. Zod stayed cold and took 403 ms. A separate trace of the
  bounded queue recorded 59 ms, 5 ms, 133 ms and 3 ms for four requests,
  including Box2D and Zod. These are elapsed times, with I/O included.
- The measurements describe a specific workspace. A different first file,
  a package imported only once or editing during the idle window may leave
  the package cache cold. The editor still uses the same incremental path.

## Reproduction

Follow the [paired extension host instructions](../../plugins/vscode/README.md#compare-with-vs-codes-built-in-typescript-extension)
with VS Code 1.151.1 on Linux and fresh profiles for each process.
Use identical sources and installed packages in both workspaces.
For the running-editor case open Hono, Drizzle, Kysely, Effect and Zod in
that order. For the activation case use `VEXA_SAMPLE=zod/main` in a fresh
process. Measure from opening the file to the first response containing
`parse` at `PublicUserSchema.`. This includes VS Code scheduling and IPC
and excludes painting the list. The harness disables word-based and
automatic suggestions. It also checks clean initial diagnostics, six repeats,
three prefix edits, an unrelated edit and error detection and clearing
for a local type mismatch and a missing member.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
