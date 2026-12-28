# Nullable writes, optional calls and editor ownership

## Why the control flow changed

Deferring the enum member lookup in reference search exposed a failure
in the checked TypeScript bootstrap. In a branch guarded by
`match === undefined`, a lookup stored `Entry | null` into match.
The TypeScript checker kept the previous narrowing and reported two
missing properties for `match?.nested.kind`. Go accepted the optional
read, but also accepted the unsafe `match.nested.kind`.

The shared `guarded-initialization-nullable-write` cases first failed
in three of four runs. TypeScript 5.9.3 accepted the optional read and
issued TS18047 on the plain read. The result was the same after starting
with an explicit null or undefined and using the corresponding guard.

Both checkers now replace the exact nullish fact with the assigned union
for a single compatible write inside the branch. Keep the existing rules
for alternate branches, repeated assignments and shadowed names. The
positive example prints `ok` and both compilers report MYL2019 at the
dot of the unsafe access.

The optional key hover change exposed a separate Go diagnostic on
`label?.startsWith("{") && label.endsWith("}")`. The truthy path of
a call only considered type predicates. Apply the existing receiver
narrowing for a truthy optional call. The method fixture prints
`0 2`. Changing the operator to `||` leaves two unsafe reads, confirmed
by TS18047 and the two shared MYL2019 diagnostics.

## Editor regression

Diagnostics alone missed a loss of completion and navigation in Go.
The typed return of a local function had become `object | null`, losing
the fields of Entry. Preserve its declared signature, and project just
the non-null receiver when collecting members. Keep the nullable result
for diagnostics. Both servers now suggest nested and then kind, and
render the same optional types on hover.

The first definition check found that the TypeScript server selected
the containing field for kind. Go had no location for either field.
Inline object annotations are represented by a single type identifier.
Use the actual field declaration and its source tokens to locate the
direct key. The TypeScript navigation request carries the open document
so whitespace, comments and unsaved lines are preserved. In the edited
test, a deeper field and a comment both contain the requested name.
They must stay out of the result. The TypeScript hover also keeps
`other?` in the concrete declared shape instead of presenting a required
field with an undefined value.

A first pass in Go accepted a local file path as proof of ownership.
The existing ambient namespace fixture caught a jump from a declaration
in @types/node to the current document. Requiring the actual field
identifier to occur in the local interface fixed this without changing
any existing expected output.

## Performance controls

The [reexport investigation](2026-12-28-forwarded-names.md) added a
symbol lookup for enum access. In the 185-file workspace from the
[reference ownership benchmark](2026-12-28-reference-ownership.md),
the median TypeScript field query rose from 2.71 to 2.80 ms over 24
process pairs. A second three-way comparison with a syntax guard
confirmed an avoidable cost. Delay getSymbolAt until an enum declaration
is present and pass the member expression already found in the scan to
the resolver. This avoids finding the same expression by cursor again.

In 24 permutations of three fresh servers, the field query took 2.87 ms
on e15621b9, 3.13 ms before this optimization and 2.84 ms after it. The
optimized version was faster than the preceding version in 19 pairs.
For top-level references, medians were 2.38, 2.20 and 2.44 ms.
These small timing differences vary across runs. Recheck all ordered
responses and report separate workloads.

## Release checks

The TypeScript, Go and independent esbuild bootstrap routes reached
`b777389bd2ab81701f798fe3bb7762763a60013129d1ef9458350c7e6394713c`.
Both checkers reported zero diagnostics, the native first bundle was
byte-identical to the TypeScript output, and all three passed sample
execution and the Monaco syntax check. The native CLI and
`pnpm cli vexa testFixtures/sample.vx` printed the same six lines.
The three reexport variants produced identical Node bundles per pair
and printed `1 0 1` from both CLIs.

Run `go test ./...` and run both `go test -race` and `go vet` on
`./internal/editor ./internal/lsp ./internal/modulegraph ./internal/analysis ./internal/syntax`.
All passed. The bundled extension server and native LSP agreed on
56 further pairs of reference, type, interface, enum and rename probes.
For the seven-file reexport example, each server returned exactly the
four TypeScript 5.9.3 reference and rename ranges from either end.
Calling MCP `vexa_rename` with `apply` on fresh copies changed three
files and preserved the other four in each of four trials. All 24
resulting bundles matched their counterparts and ran under Node.

All 26 real-world probes retained the same 762 ordered completions
per pass and the same diagnostic severities and messages across both
servers and e15621b9. Compare on open, repeat and after a comment edit.
For the five Drizzle and Zod probes, TypeScript 5.9.3 exposed the same
labels apart from the extra VexaScript `constructor` on `users.id`.

The final `pnpm test` run passed 5,641 of 5,641 tests with zero skips.
After it exited, repeat the measurements above on the release binaries.
In the 12-level reexport graph, cold diagnostics fell from 397.40 to
113.81 ms with six wins in six alternating pairs. Edit medians were
230.07 and 230.58 ms. Bundling 750 explicit enum aliases in standalone
Node processes took 607.58 and 599.97 ms, three wins in six pairs.

Six process pairs showed about 0.2 ms of drift on warm editor queries.
Increase to 24 alternating pairs per backend in the 185-file workspace.
All 1,248 responses matched, including order. The table shows medians
in milliseconds against e15621b9. For warm queries, take the median
of four calls in each process first.

| Workload | Go base | Go final | TS base | TS final |
| --- | ---: | ---: | ---: | ---: |
| First references | 4.31 | 4.33 | 119.43 | 118.77 |
| Repeated references | 3.73 | 3.85 | 2.17 | 2.26 |
| Rename | 3.77 | 3.81 | 2.04 | 1.99 |
| Field references | 3.84 | 3.80 | 2.59 | 2.56 |

Median paired changes on repeated references were +1.2% for Go and
+0.5% for TypeScript. The consistent speedup is specific to the
repeated star export traversal.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
