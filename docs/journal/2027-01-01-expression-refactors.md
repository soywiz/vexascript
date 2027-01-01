# Editor actions on a changing document

## Reproduction and diagnosis

The two stdio servers offered no expression extraction or inlining. A request
restricted to one kind could also include unrelated quick fixes. The TypeScript
server skipped an explicit refactor immediately after opening the document
because it only used a cached analysis. Warming the document with a diagnostic
request hid this failure. The first request in `lsp-expression-actions` now
selects an expression before any diagnostics.

Both servers let `answer` be renamed to its parameter `x` or to `class`.
A missing call such as `ada.greet("Ada", 3)` generated an uninitialized
function-valued field. The new `lsp-rename-and-method` fixture checks these
cases and permits reuse of a name in an unrelated sibling function.

## Design and false starts

- Both servers filter by the requested kind and its descendants. The
  TypeScript cache includes the filter. Explicit requests can acquire a
  session on a cold document while background lightbulbs stay cache-only.
- Extraction moves a local initializer, return expression or an unconditionally
  evaluated first operand. A nested function can retain lexical access to the
  enclosing bindings. Restricting the operation to explicit blocks avoids
  accidental module exports. Inlining requires a single bound read at the
  beginning of the next statement. We decline unsafe selections, delayed
  operands, explicit type annotations on the inlined variable, and comments
  that the edit would discard.
- Exact AST token boundaries missed the closing parenthesis in `-(x * 2)`
  on one backend. The selected text can include grouping parentheses around
  those bounds. A standalone parse rejects a lost bracket. Testing only the
  gap after a declaration initially missed comments before the initializer.
- Rename checks reuse lexical scope and reference data for active-document
  variables, functions and parameters. They conservatively reject visible
  conflicts. Detecting every potential name capture in unopened importers
  remains separate work.
- Missing method calls now use the same throwing method body as interface
  implementation fixes. Their arguments supply the parameter types. The
  return type stays `unknown` when the diagnostic has no result type.

## Validation

The two new shared transcripts exercise 25 non-lifecycle requests on each
backend. The focused parity run passed 62 cases. The TypeScript editor run
passed 97 tests. Go analysis, editor and LSP package tests passed. A separate
probe of 35 selection variants applied 39 offered edits per server into
fresh documents with matching results and no resulting diagnostics.

The VS Code harness originally used the UI's Undo command between actions.
It sometimes left the first edit in place when the test window lacked focus.
The replacement test chains the actions on one open buffer. It requires the
next provider to consume the previous unsaved change. Each backend applied
five edits, then cleared the missing-method diagnostic and resolved the
generated definition. The last isolated runs took 4.24 s on Go and 4.89 s on
TypeScript including host startup and shutdown.

Run from the repository root with a local VS Code executable. Set
`VEXA_EDITOR_EXTENSION` to an existing staged extension to reuse that build.

```sh
pnpm --dir plugins/vscode run bundle-extension
VEXA_EDITOR_VSCODE="/Applications/Visual Studio Code.app/Contents/MacOS/Code" \
  node --import tsx --test --test-reporter spec validation/vscode.test.ts
```

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5, TypeScript 5.9.3
