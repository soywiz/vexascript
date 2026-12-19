# Preserving TypeScript expression semantics

## What broke

Both emitters removed the mandatory grouping in `(a ?? b) || c`. The two
outputs matched byte for byte and neither could run in Node. Comparing
ordinary operator precedence missed the restriction on adjoining logical
and nullish operators. Inspect the operands after erasing type assertions.
Use the same view to distinguish constructing the result of a call from
calling the result of a constructor. The formatter also lost parentheses
at the start of a call argument because it counted the opening call
delimiter as expression grouping.

A second example, `for ({x} of items)`, crashed the Go emitter. The loop
assumed all iterators were declarations. Assignment targets also include
member accesses and nested patterns. Both checkers now walk each target,
including defaults, and check the corresponding source type and mutability.
A bare iterator referring to a mutable variable must retain its identity
through lowering or the output silently introduces a new loop variable.

## Approaches that missed cases

Handling only the outer object fixed flat patterns. Nested `{x = 7}` still
parsed as a brace lambda and produced a function in a write position.
Recognize the assignment context before interpreting nested braces.
In loop headers, consuming an ordinary binary expression swallowed the
`in` separator after a member access. Keep the separator outside the target.

A transpile-only reference accepted an array pattern in a for-in header.
TypeScript 6 with strict checking reported TS2491. Use a variable or a
member for that test and cover array and object targets in for-of instead.
The reference emitter also produced invalid JavaScript for a unary base
with an assertion inside the exponentiation group. Use a plain grouped
unary base for that comparison and run the emitted code.

## Regression checks

The shared runtime cases compare actual values, effects, and default
evaluation counts against TypeScript. Separate fixtures exercise formatting
and diagnostics for read-only writes, incompatible types and catch annotations.
Run both backends in checked and transpile-only mode. Verify the compiler
fixed point as well as the game bundle, since neither exercise alone covers
all of the expression grammar.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
