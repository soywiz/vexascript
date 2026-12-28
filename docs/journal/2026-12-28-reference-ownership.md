# Reference and rename ownership across projects

## Reproduction on b0c7df47

Give two sibling projects their own mapping from `@api` to `./api`.
Each exports `total` and a class called `Point` with a `value` field.
Open the first project's unsaved `api.vx` over a saved `api.ts`, then
open two new consumers. One imports the names directly. The second uses
`total as num` and `Point as P`.

The TypeScript server applied the requesting project's mapping to
other importers and matched members by class name. It could edit the
second project. Starting from a field declaration in an exported class
also skipped the uses. Go searched the disk listing and missed new
buffers. Both servers could rename the export when asked to rename
the local alias.

The shared `lsp-reference-ownership` transcript first failed on both
executables. It checks the three open documents, the unrelated saved
project, a parameter shadowing an export, the type and value positions
of a class alias, a type alias, an enum, prepare-rename ranges, and
closing an unsaved importer.

## Following declarations

Resolve bare imports from the importer, caching project lookup by
directory during the request. Match a member by its declaration file
and range. Restricting the search to the original class name still
missed `p.value` in `const p: P = new P()`. Resolve each receiver name
once per candidate file. Compare the selected declaration range with
the top-level name before looking outside the file. The shadowed
parameter in `plus(total: number)` exposed the need for that check.
For type aliases and enums the previous fallback covered the entire
statement and started on the keyword.

Go uses the same workspace candidates as auto-import and resolves
against open programs before reading lower-priority disk sources.
Use the local type spelling for annotation lookup and check declaration
identity at each use. A first pass only handled value bindings and
missed the annotation in `const p: P = new P()`.

TypeScript 5.9.3 reported seven references and four rename locations
for the exported class in the equivalent TypeScript program. The local
alias has three of each. The two uses of the shadowing parameter stay
local. The type alias and enum have four and five references respectively,
with two edits each. These comparisons used `getReferencesAtPosition`
and `findRenameLocations` with prefix and suffix edits disabled.

## Existing contracts checked

The LSP and MCP workspace transcripts now include the previously missed
`timer as delay` import. The exported spelling refers to the source.
The local alias declaration is omitted when declarations are excluded.
The official language service returned the same seven initial references
and five initial rename locations. After editing the provider there
were eight references and six rename locations. Renaming `delay`
remains local. Applying `vexa_rename` through each MCP CLI on fresh
copies changed exactly the three intended files. Bundling each consumer
through both compilers and running all eight ES modules printed two
ones per run.

The old property transcript allowed a direct rename of `point.x` at
request 6 while rejecting preparation at request 5. Both servers now
return the one-character selection. The TypeScript equivalent with a
public readonly constructor parameter gave `canRename: true` and three
rename locations. The first full run caught a Go regression where
extension properties also offered rename preparation. Kept the original
`lsp-extension-precedence` expectations and excluded those properties.

## Measuring reference search

Use the Go CLI with `lsp --stdio` and the VS Code bundle with `--stdio`.
Build each revision with Go 1.24.0 and `pnpm vscodeext:bundle` under
Node 22.22.0. Use a single watched root with a tsconfig containing empty
`types` and `lib` arrays. For a reproducible 185-file workspace, save
these two sources as `api.vx` and four copies named `client0.vx` through
`client3.vx`.

```ts
export const invoiceTotal = 123
export class Invoice { balance: number = 1 }
```

```ts
import { invoiceTotal, Invoice } from "./api"
const x = invoiceTotal + new Invoice().balance
```

For file indices i from 0 through 179, write ten functions per
`other{i}.vx` of the form
`export function subtotal{k}(amount: number) { return amount + {i+k} }`
with k from 0 through 9. Open the provider and first consumer and wait
for document symbols on the provider. Time the first reference request
on `invoiceTotal` at (0,15), then repeat four groups of references,
rename to `updated` and references on `balance` in the consumer.
Include declarations. Compare full results after every request, with
nine locations or edits for the export and five locations for the field.
Alternate baseline and candidate launch order across six pairs of fresh
processes per implementation. Report medians across processes, using
the within-process median for repeated requests.

The first candidate reduced cold lookup time but increased repeated
TypeScript lookup from 2.78 to 3.35 ms. The candidate loop was
converting the same URI and reconstructing the fallback index key for
every file. Hoist both out of that loop. Keep the current document and
open-session provider ahead of the fallback index. Go rejects unrelated
disk sources before parsing while retaining sources with Unicode escapes.

Final comparison against b0c7df47 on an Apple M1 Max without concurrent
test runs. All 312 requests matched. The candidate was faster in each
of the six pairs for each row. This measures a sparse workspace search.

| Server | Request | Baseline ms | Candidate ms |
| --- | --- | ---: | ---: |
| Go | First references | 37.38 | 4.06 |
| Go | Repeated references | 37.43 | 3.51 |
| Go | Rename | 37.53 | 3.62 |
| Go | Field references | 37.89 | 3.58 |
| TypeScript | First references | 341.44 | 121.43 |
| TypeScript | Repeated references | 2.59 | 2.27 |
| TypeScript | Rename | 3.13 | 2.04 |
| TypeScript | Field references | 5.81 | 2.79 |

## Validation

- `pnpm test` passed 5,617 tests, including both CLI implementations.
- `go test ./...` passed. Race detection and vet also passed for
  editor, LSP, modulegraph and analysis.
- `pnpm cli vexa testFixtures/sample.vx` matched the native CLI.
  `pnpm self-host:ci` with the Go executable, independent esbuild seed
  and `--require-native-bootstrap` reached the same fixed point through
  all three routes. Both checkers reported zero diagnostics.
- The packaged TypeScript server and Go CLI agreed on 56 extra pairs
  of stdio probes including base URLs, directory mappings, shadowing,
  new documents, interfaces, aliases and enum references. Another
  26 completion probes compared ordered items and diagnostics across
  opens, repeats and edits. The five Drizzle and Zod probes covered
  every TypeScript 5.9.3 suggestion. Both VexaScript servers also expose
  `constructor` on `users.id`.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
