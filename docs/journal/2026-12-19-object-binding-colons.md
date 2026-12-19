# Object binding aliases in VexaScript and TypeScript

The same `const { score: points } = player` printed the score from a TypeScript
file and failed with an undefined `points` in a VexaScript file. The VexaScript
parser treated `points` as a type on `score`. Both parsers now read a colon in
an object pattern as a binding, including quoted keys, aliases with defaults
and nested patterns. VexaScript's field annotation follows the local binding
with `::`. A pattern's outer annotation and array element annotations retain
their single colons.

Inferring intent from known types would break valid aliases. The shared input
uses `tag: string` to check that even a built-in type name is bound as a local.
One JavaScript expectation is checked against the same text compiled as both
`.vx` and `.ts` by each CLI. The runtime fixtures also execute the aliases and
typed fields with both emission targets.

A mechanical separator swap missed multi-line JSX props and risked changing
property references in expressions. Inspecting binding nodes and the affected
examples exposed both contexts. The first formatting run also changed the
nested parameter fixture. Previously the invalid pattern had taken the
formatter's recovery path. Both formatters now parse it and keep the result
stable on a second pass.

The migration changed columns for semantic diagnostics, editor ranges and
the lengths of colon tokens. The colon still has an operator token in both
language servers. Dropping that token from the expected response failed both
protocol tests. Preserve it with its new length and the adjusted deltas.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
