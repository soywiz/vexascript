# Class and enum names forwarded through project modules

## Reproduction on e15621b9

Start with the model from `imported-nominal-aliases`. Forward Point, Box
and Mode as Vertex, Cell and State, then forward that module through
`export *`. Use the names unchanged or import them again as P, B and M.
The first three shared fixtures failed in five of six backend runs.
Go printed `1 0 Off`. The TypeScript CLI printed `1 0 1` with the second
alias but reported arity and assignment errors without it.

Direct imports worked. The missing information was the declaring file
and original name behind the intermediate exports. Go now uses the
resolved declaration for value lookup and keeps the bound name for
class and enum access. The TypeScript module graph indexes nominal
declarations while building its local export map. The checker and
emitter compare the bound name with the original declaration, even
when the last import has no explicit alias.

VexaScript checks a computed enum lookup against names and values.
The existing `enum-diagnostics-bundle` contract preserves the value
`1`. TypeScript 5.9.3 emits a JavaScript reverse mapping that returns
`"Off"`. The two VexaScript CLIs now emit byte-identical bundles for
the single named hop and both consumers of the star export. Each
bundle printed `1 0 1` under Node.

## Editor checks

Fixing the CLI left the TypeScript server without completions at
`point.value` and `M.On`. It also rejected an alias exported in the
same file as the declaration. Index explicit names and star edges on
the parsed program, resolve paths against the current request, and
visit each file and requested name once during a lookup. Follow the
consumer's binding through to the original declaration. A cycle with
an exit and two paths to the same declaration both resolved correctly.

Recovering completions alone left definition pointing at the enum name
inside the consumer. Retain the actual member identifier. From a use,
the first rename probe proposed a second edit in the consumer at the
provider's coordinates. From the declaration, both servers skipped
external uses. Workspace index sessions lack imported type information.
The TypeScript reference search now checks each receiver's bound import
and follows its export path. Go uses the member's source location for
both requests. The shared transcript covers both directions, a shadowing
parameter, and another enum with the same member.

In a seven-file project, TypeScript 5.9.3 and each stdio server agreed
on the four reference and rename ranges from either end. Two consumers
used different names, one with a second enum whose own On stayed
untouched. The provider had one local read. The official service also
confirmed both member definition ranges, all six number methods after
`box.value.`, and rejection of `Box<number>` as `Box<string>`.

## Verification

Run the repository toolchain on macOS arm64 with Node 22.22.0,
pnpm 10.28.2, Go 1.24.0 and TMPDIR=/private/tmp. Build the native CLI
with `go build -o "$VEXA_GO" ./cmd/vexa` outside dist so rebuilds of
the JavaScript CLI leave the selected executable intact. Use
`pnpm vscodeext:bundle` and exercise the bundled server over stdio.
The Go tests, race detector and vet covered analysis, editor, LSP
and module graph. The native CLI and `pnpm cli vexa testFixtures/sample.vx`
printed the same six lines. The checked bootstrap and generic interface
regression are covered in [the companion note](2026-12-28-generic-interface-objects.md).

The 26 sample probes compared every ordered item on open, repeat and
after a comment edit. All 762 items per pass and diagnostic severities
and messages agreed between the servers and with e15621b9. TypeScript
5.9.3 supplied all 23 standard members of Drizzle users.id. VexaScript
also exposes constructor. All 17 metadata members, both three-column
inferred models and the three Zod shape fields matched exactly.

## Scaling the export search

Compare the first working traversal of named and star exports with
the indexed traversal. The earlier traversal tracked the active recursion
path and removed each key on return. A pair of stars could therefore
make the same request for the same file many times. The final traversal
visits each file and name once per query. It keeps module paths and open
document lookups local to that request.

Use the bundled TypeScript server over stdio in a watched workspace
with empty types and lib arrays. Export 16 enums E0 through E15, each
with On and Off, in model.vx. At level zero, left0.vx and right0.vx
each star-export model. At levels 1 through 11, both files star-export
both files of the previous level. Barrel.vx star-exports both at level
11. Import all 16 names as A0 through A15, with one console.log of
Ai.On per line. Time didOpen through the pull diagnostics response.
Append a version comment with didChange four times and request diagnostics
after each edit. Require empty diagnostics, identical ordered completions
and the same definition in model.vx. Alternate process order for six pairs.

Median cold time fell from 391.88 to 113.19 ms in this synthetic graph,
with the indexed version faster in all six pairs. The median of the four
edit timings per process was 230.19 versus 230.41 ms across runs.
The old e15621b9 resolver returned wrong answers on this graph, so the
control here used the first correct traversal.

For a separate CLI control, import 750 renamed enums directly from
model.vx and bundle for Node in six alternating process pairs. Launch
each saved CLI outside the repository root. The root launcher prefers
the same development sources for both copies and invalidated the first
comparison. The standalone executables produced identical bytes. Median
time was 609.60 ms on e15621b9 and 604.68 ms here, with four wins.
That small difference does not establish a general CLI speedup.

At this checkpoint `pnpm test` passed 5,631 tests with both backends.
The 185-file search benchmark also exposed a small cost on class member
lookups. See [the nullable write note](2026-12-28-nullable-writes.md)
for the follow-up measurement and navigation checks.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
