# Ordering, declaration indexing and diagnostic parity

## Reproduction

From revision `141ae936`, compare a single open document through repeated
`didChange` and pull diagnostics. A first pass found 27 differences across
71 inputs. With 28 additional recovery and conditional cases, 37 of 99
inputs differed. After the changes both servers agreed on error codes,
ranges and messages for all 99. These counts describe the local experiment.
The portable regression cases exercise the distinct causes.

Run `pnpm build:go`, set `VEXA_GO` to the host executable, and run
`pnpm parity`. The cases are `ordering-operands-error`, `lsp-ordering-operands`,
`ordering-constraint-error`, `optional-alias-bundle` and `lsp-call-actions`.
When comparing historical executables, launch from a temporary folder.
The bundled TypeScript CLI prefers the current checkout's source from the
repository root. That route added a wrapper exit message to an initial
negative snapshot and would invalidate a historical comparison.

## Findings

Go's ordering fallback treated types outside a small list as unchecked.
This included standard containers and function types. Classify exceptions
at the operand boundary and require a common category inside a union.
The first strict version produced a second error on a binding with an
unresolved annotation. Preserve the binder's unresolved flag and distinguish
it from a declared or asserted `unknown`. Preserve interface names and
render inferred object fields only on the diagnostic path. Fractional enum
initializers were numeric but invalid. Ignore invalid members when selecting
an underlying type and require at least one valid integer.

TypeScript performed a second derived overload lookup while reporting a
failed comparison. Use the first resolution and share the binary error
path. For optional aliases the following token alone could not distinguish a
line-ending suffix from a conditional followed by a tuple. Carry the constraint
context through the type parser, including function results. A primitive
argument to a callable constraint selects the false branch in Go.

The Go call action provider used prefix checks. With no code, an unrelated
message starting with `Unexpected argument` offered to edit a signature.
Generate wire codes and complete fallback patterns from the TypeScript catalog
with `pnpm diagnostics:assets`. Keep the code-first behavior and verify the
generated output in the layering tests.

## Checked compiler regression

Bundling the CLI alone passed, but the full checked entry reported two
diagnostics at the assignment to `Analysis.recordCompletionMembers`. Both
signatures printed identically. Isolated Go build overlays ruled out assertion
metadata, unresolved bindings and empty object checks. The new callable
constraint check exposed distribution over the return union of a single
function. A global change to the type list splitter also affected optional
callback arguments throughout the compiler. Limit the correction to conditional
distribution and resolve each result alias in its declaring scope before
checking callable assignment. The `function-result` fixtures exercise both
the assignment and the previously accepted boolean assigned to a string result.

## Source alignment

The local source inventory excludes individual tests and declaration files.
Matching relative paths increased from 243 to 247 and shared names within
those pairs from 418 to 437. The remaining same-folder collisions among
unique names are cache validity versus export matching (`Matches`) and a
parser entry point versus recursive precedence parsing (`parseExpression`).
Keep these responsibilities separate. Go's declaration pass populates the
existing lexical scope directly. An additional cached index would duplicate
the bindings that references and overload resolution already share.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node.js 24.24.0, Go 1.27.5
