# Keep literal completions tied to the checked expression

## What failed

In `config.mode = ""`, the TypeScript server offered values from an
unrelated variable named `mode`. With `config["mode"]` it fell back to
unrelated symbols. The old object completion path followed printed type
names through files. It could also skip the rest of a union once the first
branch yielded a candidate. More name lookups would still lose the
instantiated arguments and ownership the checker had already resolved.

Both servers missed a comparison with the string on the left. Both could
offer only the current narrowed value on a write. In a separate probe,
both agreed on the wrong edit for `"can't"` inside single quotes. Comparing
labels alone would have missed the invalid source.

## Resolution

The checkers retain the expected type with the operand. Writes use the
assignment target and comparisons use the opposite operand. The editor
selects the innermost matching context. Object values use the checked field
type. The paired `literalCompletions` modules collect alternatives in order
and remove choices covered by an open primitive domain. A quoted context
can legitimately return an empty list. The insertion code reads the
original quote from the lexer and escapes the text independently of its
display label.

The paired `memberCompletion` modules handle instantiated records. Moving
the type representation and constructors into Go's `types.go` and the
primitive mapping into TypeScript's `primitiveMembers.ts` removed the other
two exceptions from the analysis layout test.

## Primitive declarations

Adding `symbol` to a single mapping only covered part of the editor. The
checker and textual receiver path now share `primitiveBox`. Go uses the
boxed declaration for a literal union when all branches select the same
interface. The property type comes from the declaration, including
`undefined` in `Symbol.description`.

The first TypeScript hover still omitted the documentation. Merging
the runtime interface declarations restored the declared type, but the
comment remained missing. The first token on the parsed property was
`description`. The comment was on `readonly`. Keeping the first modifier
on the member and retaining the identifier's separate range fixed both
hover and navigation.

## Reproduction and validation

- Run the shared `lsp-literal-contexts` and `lsp-primitive-members`
  transcripts with both executables. They exercise 18 documents and compare
  completion edits, diagnostics, hover text and declaration locations.
- A separate sequence of 29 unsaved edits produced 15 different completion
  responses before the change. All 29 agreed afterwards. Four additional
  quote probes and 12 primitive probes also agreed.
- The Chrome worker passed all 30 requests from the new transcripts.
  In a temporary VS Code workspace, all 18 documents passed on Go, then
  TypeScript, then Go. Accepting `dark` with Tab removed both diagnostics
  on the partial value `"d"` in both backends. Pixi, Drizzle and Zod showed
  24, 6 and 32 inlay hints respectively with zero initial errors.
- The first bootstrap comparison spanned a source edit to replace an
  unsupported `String.replaceAll` call. Both checked bundles differed from
  the earlier unchecked build. Repeating the strict comparison with stable
  inputs gave zero diagnostics, identical first bundles and a single fixed
  point across TypeScript, Go and the independent esbuild seed.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
