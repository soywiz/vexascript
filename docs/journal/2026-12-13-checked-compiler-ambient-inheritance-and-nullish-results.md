# Ambient inheritance and coalescing in checked compilation

The TypeScript checker now keeps the named declaration when a Node ambient interface extends a class. A `node:` import includes the declarations behind its unprefixed export so the checker can resolve the inherited method while preserving property overrides. The shared regression executes a child process with a typed exit callback and checks that both implementations reject passing its numeric status to a string parameter.

The Go checker now accounts for the two possible results of `??` and narrows the left operand in the fallback. It retains declaration information when the result comes from a single operand type. Shared cases check emitted output for numeric, object, and union results, and the diagnostic for using a numeric coalesced value where a string is required.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
