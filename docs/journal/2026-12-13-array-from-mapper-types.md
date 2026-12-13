# Array.from mapper inference

Go now reads the shared standard library's `Array.from` overloads, infers the mapper input from array elements and uses the callback result for the output array. The CLI fixtures verify heterogeneous inputs, the index parameter and a rejected method access on one member of the element union.

The accepted integer mapper revealed a duplicate union in TypeScript. A tuple containing two integers provided the mapper a type displayed as `int` whose representation was a union of two `int` entries. The multiplication therefore used JavaScript number arithmetic. Both analyzers now collapse an iterable's identical tuple element types and emit the same integer multiplication. The fixture compares the bundle and executes it.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
