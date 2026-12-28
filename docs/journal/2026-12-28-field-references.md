# Field references in typed objects and function calls

## Reproduction on a6e33154

Define `Entry` with `left: { kind: string }` and `right: { kind: string }`.
Initialize both sides in a variable annotated as `Entry`. Read both
fields. A rename starting on the first `kind` should edit its declaration,
the key under `left` and the access through `left`. Both servers lost uses
even though go-to-definition could already locate the declaration from
an access. Starting on a nullable class receiver also missed uses of a
field that the server could find from its declaration.

The first six programs exercised 31 positions on each stdio server. Only
eight of the 62 results agreed with the official TypeScript language
service on the initial run. The new `lsp-field-references` fixture opens
one document and replaces its contents five times. It samples both
directions of the search and checks preparation, references with and
without the declaration, and the complete rename edits.

## What changed

Both implementations group fields without a binder symbol by declaration
range in the owning source file. They reuse the paths already used for
definitions. The TypeScript session keeps the exact source parsed for its
AST. A document read later could refer to another version. Each analysis
owns a lazily built field index. Go uses the analysis member source when
an optional access lacks a direct field binding.

A local-only search first passed all six programs. Expanding it to
exported interfaces exposed 16 mismatches in 202 comparisons. Collecting
an exported field with the same local-only rule would lose the importing
files. The workspace search therefore matches the provider file and
declaration span. The provider contributes typed keys alongside accesses.
Following a named interface inside another typed literal also requires
resolving the next field annotation before walking the rest of the path.

The four files in `testFixtures/parity/field-references/` exercise two
further failure modes.

- TypeScript rejected `y?.balance` for an `Account` imported as `Wallet`.
  Adding the declaration to the local lookup fixed this expression. A
  third module calling `read` with object literals still failed with
  MYL2008 and MYL2000. Keeping the interface declaration on the exported
  function signature fixed both arguments, including the nullable one.
- A search from the exported field initially skipped object keys in
  the consumer and the caller. The parameter annotation belongs to
  `client.vx`. Resolving `Wallet` in `main.vx` cannot find that import.
  Go now retains parameter context for an imported function with an
  inferred return. TypeScript follows the bound callee to the parameter
  declaration and looks up the type there. Both skip computed and
  shorthand keys in this path. The fixture checks ten edits in three
  files and preserves the unrelated `Different.balance` in `other.vx`.

## Independent and end-to-end checks

The comparison used TypeScript 5.9.3 with strict checking, ESNext,
Bundler resolution and forced module detection. The last option isolates
unrelated top-level names in the local test programs. For every cursor
compare the URI and start position sets from `getReferencesAtPosition`
and `findRenameLocations` against stdio references and rename. Disable
string, comment and prefix/suffix edits. Check the prepared name too.
The shared fixtures additionally check full ranges and edit order.

- All 202 local checks, 14 checks on the smaller import example and 24
  checks on the expanded caller example passed across the two servers.
  The four expanded files also passed strict TypeScript checking as
  ES modules. Both VexaScript CLIs printed 2, 8, 4 and 8.
- Applied `vexa_rename` through each MCP CLI on fresh temporary copies.
  Three local starts and four cross-file starts per CLI gave 14 exact
  file comparisons across workspaces. Rebuilt each result through both
  CLIs. The 14 pairs of Node bundles were byte-identical and all 28
  runs produced the expected output.
- Replayed 41 earlier definition positions per server against TypeScript.
  Go and TypeScript still agreed on member lists and hovers. All 26
  real-project probes preserved the 762 ordered completions and
  diagnostics of a6e33154 across both backends. Drizzle and Zod retained
  every official suggestion. Both servers additionally expose
  `constructor` on `users.id`.
- An early checked build reported three unknown result types after the
  range helpers were extracted. Explicit range and field return types
  fixed them. A bootstrap run overlapped a source edit and diverged at
  the third generation. A fresh run with stable inputs reached the same
  fixed point from TypeScript, Go and the independent esbuild seed.
  Both checkers reported zero diagnostics, and the first native bundle
  matched byte for byte. The shared digest was
  `52f066fe80418393badcfd6dd6ef3a6c65f96ca4393e1d3b2075a5afe098ff49`.

## Measuring workspace searches

A watched desktop workspace already has cached sources. A negative name
match used to request the same missing session again through a fallback
index. Filter cached disk misses in the index that owns the open buffers.
Keep changed, pending and unsaved sources eligible. The project index
test checks pending edits, closing a buffer and invalidating a disk file.

Use an Apple M1 Max, Node 22.22.0, pnpm 10.28.2 and Go 1.24.0. Build each
revision with `pnpm vscodeext:bundle` and `go build -o dist/vexa-go ./cmd/vexa`.
Save the baseline executables before rebuilding. Run the extension bundle
with Node and `--stdio` and the native server with `lsp --stdio`.

Create a fresh workspace with `types` and `lib` set to empty arrays in
`tsconfig.json`. Put these two lines in `api.vx`.

```ts
export const invoiceTotal = 123
export class Invoice { balance: number = 1 }
```

Use four identical clients named `client0.vx` through `client3.vx`.

```ts
import { invoiceTotal, Invoice } from "./api"
const x = invoiceTotal + new Invoice().balance
```

Add 180 files named `other0.vx` through `other179.vx`. File i contains ten
lines of the form `export function subtotalK(amount: number) { return amount + N }`
where K runs from 0 to 9 and N equals i plus K. Enable
`initializationOptions.workspaceFileWatcher`, open the API and first
client and request document symbols for the API. Time the first
reference search at zero-based position (0, 15) in the API separately.
Repeat the following sequence four times per process.

1. Find references at the same position with the declaration included.
2. Rename the same symbol to `updated` without applying edits.
3. Find references on the second character of `balance` in the open client.

Require identical ordered results, including nine export locations and
five member locations. Alternate the order of the two revisions per pair.
Report the median of per-process medians in milliseconds.

The first 24 pairs suggested a Go rename slowdown of 6.2%. A second
64 pairs measured 1.6%. Combining all 88 pairs per implementation gives
4,576 checked responses across 352 fresh processes. The last column
counts pairs where the new process had the lower median.

| Server | Operation | a6e33154 | Field changes | Faster pairs |
| --- | --- | ---: | ---: | ---: |
| TypeScript | First search | 117.688 | 115.675 | 53 |
| TypeScript | Export references | 2.259 | 0.987 | 88 |
| TypeScript | Export rename | 2.075 | 1.233 | 87 |
| TypeScript | Member references | 2.582 | 1.823 | 84 |
| Go | First search | 4.151 | 4.125 | 50 |
| Go | Export references | 3.566 | 3.622 | 42 |
| Go | Export rename | 3.570 | 3.664 | 39 |
| Go | Member references | 3.577 | 3.594 | 37 |

TypeScript reduced the three repeated operations by 56%, 41% and 29%.
Go still read unrelated source files on every request. Its repeated
medians increased by 0.017 to 0.094 ms.

## Validation

- `pnpm test` passed 5,654 tests with no skips. This includes both runs
  of the typed completion transcript where request 51 must select
  the instance member `clock: Clock` over the static string.
- `go test ./...` passed. Race detection and vet passed for editor, LSP,
  analysis and syntax.
- `pnpm cli vexa testFixtures/sample.vx` matched the native executable.
  `pnpm self-host:ci` with `--require-native-bootstrap` passed.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
