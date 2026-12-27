# Line breaks between interface signatures

A reduced router with an overloaded callable property returned global names
in the TypeScript server and an empty list in Go. Both had already resolved
the same callback in the full package. Removing the generic parameter made
the reduced example pass, initially suggesting a generic inference issue.
Changing the arrow parameter parentheses had no effect. Adding a semicolon
before the generic signature made both servers work.

The AST command isolated the parser failure. After `(): void` both parsers
consumed the opening `<` of a new signature as a type argument list and
interpreted `extends` as a conditional type. TypeScript 6.0.3 accepts the
line break. The TypeScript backend also consumed a following index signature
as an indexed access, while Go already checked the line break for brackets.
The shared AST fixture now covers both boundaries and a qualified import
type. The router fixture requires the original generic overload to provide
the callback context.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
