# Evaluate decorator keys at the point of declaration

A test with a string-producing object key showed that both backends converted
the same key multiple times. If `toString` returned a new value on every call,
the descriptor lookup failed. Converting it while applying the decorators
would still be too late. In the TypeScript 6.0.3 output conversion happens
between the factory on the member and the next factory in source order.
Numeric keys become strings. Symbols pass through unchanged.

The bound-method example exposed a different issue. After a constructor body
on the same line, the TypeScript parser demanded a separator before `@bound`.
Use the parsed method body for the existing block-ending rule.

A differential run also showed `Array` for rest parameters and `String` for a
mixed literal union in classic metadata. TypeScript uses the element type
for rest parameters and combines the runtime constructors of union members.
The fixtures include a tuple, arrays, callbacks, homogeneous and mixed
unions. The three new programs compile with the official TypeScript checker
in strict mode and run under Node.

## Isolating the executables

The first scratch run appeared to fix only Go. The generated JavaScript
executable was delegating to the checkout's source CLI because the process
started at the repository root. Repeating the test outside the repository
exercised the intended bundle. The existing self-hosting tests already use
isolated working directories for generated compilers.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
