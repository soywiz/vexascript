# Contextual primitive constants and interface completions

## Preserving literal evidence

The follow-up to the literal return checks at 8931990a used an ordinary
`const exact = "mono"` in place of a const assertion. Both compilers
rejected a return of `exact` with a declared type of `"mono"`. The first
combined example produced nine spurious diagnostics per compiler. It
also covered a copy of the binding, an argument, a tuple, a typed field
and signed and boolean constants.

Keep the initializer's primitive value on a simple immutable binding.
An immutable alias copies the original evidence at its declaration.
This avoids walking a chain of names at each use, which could also pick
up a shadowing parameter in a different scope. Both compilers retain
ordinary widening outside literal contexts. Mutable bindings, explicit
wider types and assertions to a wider type break the chain.

The first TypeScript implementation revisited every identifier argument
with the parameter's contextual type. This passed the literal tests but
regressed six tests involving abstract constructors, including Question
Kingdom. The second inference pass turned `getComponent(Rigidbody)` into
a `Component` and lost `wake()`. Instead the checker records references
to primitive constants during resolution and consults them during
literal-sensitive argument validation. The union cycle guard is only
allocated when checking a union.

Go reuses literal nodes for assignment and tuple diagnostics. This also
fixed the misleading first element in a failing pair, where Go printed
`[string, string]` and TypeScript printed `["mono", string]`. The numeric
literal helper now handles unary plus as well as minus. Contextual
checks compare the literal directly with the target and only split
unions when necessary.

Both CLIs produced the same executable bundle for the new positive
fixture. The negative fixture produced ten identical errors, including
the shadowing and widened-copy cases. For the official comparison,
replace the VexaScript-only `val` spelling with `const` and check each
file separately using TypeScript 5.9.3, `--target esnext --module esnext
--moduleResolution bundler --strict --skipLibCheck --noEmit`. The
positive case passed. The same ten invalid uses failed. Official
diagnostic text can include the mismatching literal where VexaScript
reports its wider primitive type.

## A workspace collision on console

Comparing the LSP results on the new negative fixture revealed a second
problem unrelated to its diagnostics. An extra `constructor` and a
single-argument `log(a: number)` came from a class in a transpilation
fixture. A workspace containing only the source and a second file with
`declare class Console { log(a: number) }` reproduced it. Removing that
second file restored the correct completions. A receiver the checker
knows only as an interface can skip the workspace class lookup and
unrelated workspace fallbacks. Merged classes retain the class path.

In a project with empty `types` and `lib`, the native server returned
241 global suggestions after `console.`. A completion-only fallback
could show the four built-in methods, but it still returned globals for
`console.xyz` and missed the diagnostic. Go now reads structural
variables from the embedded standard symbol table and resolves their
record shapes once, before project and local bindings are added.

The shared stdio cases cover the DOM signature, all four built-in
methods, a local parameter and a nonmatching prefix. A separate
language-service probe with TypeScript 5.9.3 and the ES2025 and DOM
libraries returned the same 20 member names and the same variadic
`log(...data: any[]): void` signature. Running the packaged VS Code
server and native Go server through open, completion, repeat, edit and
diagnostic requests also matched on both constant fixtures, Drizzle's
column, metadata and two inferred models, and Zod's projected shape.

Two existing inlay tests caught an extra `args:` next to the first
argument of `console.log`. Structural built-ins get their parameter
names from display metadata. Go now omits synthetic argument hints on
these shapes while retaining names from source declarations. The tests
for inlays, client settings and console completions passed together
through both executables without changing any existing expected file.

## Measurements

On an Apple M1 Max with Go 1.24.0, use the same benchmark source and the
same Go toolchain for both revisions. The baseline uses 8931990a via
`go test -overlay` for the changed production files in `internal/analysis`.
The benchmark parses once, warms up the checker and analyzes 500
declarations per iteration. Alternate the order of the executables in
nine pairs and take the median of each column.

```sh
go test -c -o /tmp/vexa-check.test ./internal/analysis
/tmp/vexa-check.test -test.run '^$' -test.bench BenchmarkContextualConstants \
  -test.benchtime 100x -test.cpu 1 -test.benchmem
```

Storing the literal node initially added 16,000 bytes for the inferred
case. An overlay moving the three boolean fields together removed the
extra padding and recovered the original allocation size. The figures
below include this layout change. Counts are per analysis of 500
declarations.

| Annotation | Bytes before | Bytes after | Allocations before | Allocations after |
| --- | ---: | ---: | ---: | ---: |
| `"mono"` | 543264 | 519264 | 9100 | 7600 |
| `string` | 563264 | 519264 | 9100 | 7100 |
| Inferred | 375264 | 375264 | 3100 | 3100 |

Concurrent suite processes produced inconsistent timing results even
with alternating runs. After those processes finished, the nine-pair
median times per analysis were 1.524 to 1.444 ms for the literal type
and 1.543 to 1.441 ms for the wider type. The inferred case stayed
near 0.50 ms (0.503 to 0.501 ms). These figures isolate checking and
exclude parsing, module loading and emission.

## Real project checks

All 16 open, repeat and edit probes matched between the native server
and the server bundled by `pnpm vscodeext:bundle`. The set included
the two new fixtures, the five projections, and additional Effect,
Zod, Hono, Drizzle, Kysely, Pixi, Three.js, React and React Router
probes. Both implementations reported the same unused import notices
in the Pixi and React Router examples.

With strict TypeScript 5.9.3, ESNext target and module, bundler module
resolution, no automatic type packages and skipped library checking,
all five projection probes had zero semantic errors. All 23 column
members from TypeScript were present. Both VexaScript servers also
offered the class instance's `constructor`, as documented in the
projected package member journal. The 17 metadata keys, three read
fields, three write fields and three public schema keys were exact
sets. The class constructor entry does not belong on a plain interface
such as the DOM console.

For the native LSP comparison with 8931990a, start a fresh process for
each query in each pair and alternate execution order across five pairs.
Time the first completion after opening the document, then three repeats,
then three full-text changes with a trailing comment followed by the same
completion. Use the median within each phase, then the median across
processes. All 25 pairs returned identical ordered items. Values in
milliseconds follow the order first request / repeat / edit.

| Receiver | 8931990a | Updated |
| --- | --- | --- |
| users.id | 186.91 / 65.09 / 155.79 | 185.37 / 64.62 / 156.77 |
| users.id._ | 207.83 / 79.30 / 184.76 | 210.09 / 78.22 / 184.85 |
| users.$inferSelect | 193.63 / 63.93 / 168.29 | 195.89 / 63.96 / 169.30 |
| users.$inferInsert | 260.47 / 86.62 / 232.28 | 256.34 / 85.32 / 237.66 |
| PublicUserSchema.shape | 196.47 / 56.27 / 166.11 | 197.73 / 56.49 / 166.52 |

The largest difference was an additional 5.38 ms after an edit on
the insert model. Five pairs cannot establish a trend at this scale.
The improvement in checker allocations did not translate into a
consistent change in end-to-end LSP latency.

## Verification

Node 22.22.0 and pnpm 10.28.2 ran `pnpm test` with `VEXA_GO` pointing
at the native executable and `TMPDIR=/private/tmp`. All 5,605 tests
passed without skips. This includes Question Kingdom, the cross-file
constructor regression and typed completion request 51. The Go suite
and race tests for analysis, editor, LSP and module graph passed.
`pnpm cli vexa testFixtures/sample.vx` and the Go CLI gave identical
output. `pnpm self-host:ci` with the Go binary, independent esbuild
seed and `--require-native-bootstrap` reached the same fixed point for
all three seeds. Both checkers compiled the compiler with zero
diagnostics and byte-identical bundles.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
