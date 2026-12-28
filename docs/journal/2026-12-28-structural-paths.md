# Following a field through nested inline annotations

## Reproduction on 01eed48c

Extend the earlier [nullable write](2026-12-28-nullable-writes.md)
case by one more property. In `x.nested.inner.kind`, the Go server
returned no definition for kind. The TypeScript server could select
inner, or the parameter x when the receiver used an object type alias.
Both servers suggested kind and displayed the right leaf type. A test
that only asks for completion would miss the incorrect destination.

Use TypeScript 5.9.3 with strict checking and separate modules. For
each access compare the declaration URI and both ends of the identifier
span against `getDefinitionAtPosition`. Among 12 examples, both servers
matched 17 of 35 targets. They missed the same 18. Four hover labels
differed. Cases included two siblings with a field of the same name,
an outer field with that name, a comment containing apparent source,
optional links, an array index and an instantiated generic alias.

## Resolving the declaration

Inline object annotations are represented as single AST identifiers.
Looking only one member back worked for the previous two-element case.
Searching for the leaf by spelling would also match unrelated branches.
Start from the bound declaration of a field, parameter or variable,
follow a local alias when present, then walk only the requested keys
at the corresponding nesting depths. Pass through an index when the
receiver is an array. Keep extension and external declaration handling
ahead of the local lookup.

The TypeScript server indexes identifier resolutions, annotations and
interface fields on the current analysis. Tokenize the original open
annotation once per AST identifier. The weak keys allow disposal on a
new analysis. Token-relative line and column values give the result
without rescanning the text for each endpoint. In Go, binary search
for the annotation boundaries and inspect the packed tokens directly.
Expanding a slice for every request previously copied every token in
the annotation. The existing lookup for a single unambiguous alias
property and the new path lookup share that implementation.

## Hover and regression checks

When Go has the name of the declared interface, use it for the hover
instead of the internal object label. Format object arrays recursively.
In TypeScript, preserve optionality on a direct read of an optional
field, using the instantiated element type for a generic declaration.
The first attempt shortened all inferred optional object labels to
`?`. The imported callback case in `lsp-package-member-navigation`
caught a change to the declared `data: TData | undefined` signature.
Keep the explicit union on a direct read and the short suffix for
optional chains. The existing package transcript and its focused unit
test passed unchanged.

The new shared transcript `lsp-structural-paths` opens one document
and makes twelve successive unsaved edits. Each server must select
the correct declaration under the new layout. In the expanded
16-module comparison all 41 ranges matched the official service.
The Go and TypeScript servers agreed on all 41 hover contents and
ranges, ordered completion labels and details. All modules were clean.
The [try initialization case](2026-12-28-try-initialization.md) covers
the flow issue exposed by the cached tokenizer.

## Reproducing the timings

Save the native CLI and the server produced by `pnpm vscodeext:bundle`
at 01eed48c. Build the same two programs after the changes. Run the
native CLI with `lsp --stdio` and the bundled extension server with
Node and `--stdio`. Use a watched empty workspace, one open file and
pull diagnostics before timing requests. Use Node 22.22.0, pnpm
10.28.2, Go 1.24.0 and macOS arm64 on an M1 Max.

In the first line write `interface Entry { nested: {`. Insert N lines
of the form `  field0: string;` with consecutive indices from zero.
Close both objects. Declare `export function read(x: Entry)` with three
console.log statements accessing x.nested and respectively the first,
middle and last field. Request the definition of the last field once.
Measure that separately from ten cycles through the three fields.
Require the correct URI and range on every response, including the
first, and empty diagnostics. Alternate the order of the four fresh
processes in each round. Report medians of the per-process medians.

| Fields | Query | Go base | Go current | TS base | TS current |
| ---: | --- | ---: | ---: | ---: | ---: |
| 32 | First | 0.1631 | 0.1631 | 2.7037 | 2.7502 |
| 32 | Repeated | 0.0668 | 0.0651 | 0.5435 | 0.4933 |
| 768 | First | 0.3138 | 0.2158 | 4.0566 | 3.5333 |
| 768 | Repeated | 0.2044 | 0.1130 | 0.9490 | 0.4963 |

Times are milliseconds over ten process pairs per backend and width.
All 2,480 definitions matched. With 768 fields the repeated lookup
improved in ten pairs for each backend. The reductions were 44.7%
in Go and 47.7% in TypeScript. With 32 fields the first request
showed no consistent improvement in either server.

For a separate control, repeat the [185-file reference workload](2026-12-28-reference-ownership.md)
with the same four builds. In the first 24 pairs, repeated top-level
references in the TypeScript server went from 2.014 to 2.125 ms and
field references from 2.366 to 2.481 ms. Repeat with 48 pairs.

| Query, 48 pairs | Go base | Go current | TS base | TS current |
| --- | ---: | ---: | ---: | ---: |
| First references | 3.9893 | 3.9927 | 111.8514 | 112.8443 |
| Repeated references | 3.4276 | 3.4142 | 2.0942 | 2.0499 |
| Rename | 3.4726 | 3.4774 | 1.8759 | 1.8996 |
| Field references | 3.3506 | 3.4706 | 2.4013 | 2.4990 |

The top-level difference changed sign. The TypeScript field query
remained about 0.1 ms slower. Go field references moved from a
2.7% improvement in the first run to a 3.6% increase in the second.
Keep the speedup claim specific to finding definitions in wide
annotations. All 3,744 reference and rename responses matched across
the two runs, including their order.

## Final checks

- The final `pnpm test` run passed all 5,647 tests without skips.
  The focused set passed 22 shared cases across the two executables.
- `go test ./...` passed. The race detector and vet passed on
  `internal/analysis`, `internal/syntax`, `internal/editor` and `internal/lsp`.
- `pnpm cli vexa testFixtures/sample.vx` and the rebuilt native CLI
  printed the same six lines. The compiler checks in `pnpm self-host:ci`
  completed without diagnostics. With `--require-native-bootstrap`
  and the independent esbuild seed, all routes reached
  `14a9f7af91ec6202ef974412e57b70d0635eaa82d940a2a8381d837e34e22128`
  and passed the sample and Monaco syntax checks.
- The extension bundle and native language server retained all 762
  ordered completion items on open, repeat and after a comment edit
  across 26 probes. Diagnostics matched 01eed48c. All official labels
  were present on the five Drizzle and Zod probes. VexaScript also
  provides `constructor` on `users.id`.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
