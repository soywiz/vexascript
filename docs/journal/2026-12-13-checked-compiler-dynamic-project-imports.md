# Resolve types for dynamic local imports

An `import()` with a literal path to a source module now returns its checked namespace type. TypeScript uses the local module export graph, and Go queries the same declarations through its existing scoped type import resolver. The result retains function signatures through `await` and object destructuring. The shared cases verify identical JavaScript and reject a numeric argument to an imported function that expects a string. Indexing the `Parameters` tuple retains `undefined` for an optional parameter, including one declared in a dynamically imported module.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
