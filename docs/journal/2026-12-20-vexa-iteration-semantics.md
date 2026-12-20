# Evaluation order and integer width in the two emitters

## Reproductions

A mutable range endpoint changed the sum of `1 ... limit` from six to one
when the loop assigned one to `limit`. The two optimized emitters agreed on
the wrong answer. A trace of calls to the endpoint functions showed why.
The start ran once, but the end ran again on every test. Cache the bound
after the start, and keep an explicit mutable loop binding separate from
the induction variable. A fresh shorthand binding is read-only, which must
also be reflected in hover information.

A comprehension whose iterator had the same name as its source hit a
temporal dead zone. Evaluate the source outside the generated scope, avoid
collisions with referenced identifiers, and preserve the async context for
filters and results. The Go emitter also evaluated conditional array items
twice when rebuilding a partially evaluated array. Lower them to the
spread of an empty or singleton array before ordering the effects.

Compact match arms exposed a consumed semicolon in the TypeScript parser.
Fixing separators alone still left a discrepancy between an identifier and
a computed subject. A generated arrow swallowed an arm's return and made
await illegal. Bind the subject once in a block when the arms need their
enclosing control flow. Skip nested functions when looking for these uses.
A user binding called `__vexa_match_subject` must stay visible inside arms.

Named argument slots determine where values go, not when expressions run.
A trace using two side-effecting calls exposed reversed evaluation in both
function calls and constructors. For a nontrivial permutation, evaluate
the arguments in the caller and reorder the resulting values.

## Arithmetic and verification

The TypeScript emitter assigned multiplicative precedence to a division
that ended in `| 0`. Thus `7i / 2i + 2i` produced three. Use the precedence
of the emitted operation and carry signed width through arithmetic,
compound writes and updates. Preserve the old value of postfix updates
and cache member receivers and computed keys once.

Comparing backends alone missed the common bugs. The shared runtime cases
check observable output under both targets. Run them with microtasks drained
so that a suspended operation cannot silently escape a test. Compare the
CLI output independently with and without checks. Reviewing the resulting
snapshots also exposed an unnecessary pair of parentheses removed on a
second parse of an imported module. Use a single spelling for the additive
expression followed by truncation. The four Question Kingdom builds stayed
byte-identical to the previous version.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
