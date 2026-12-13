# Resolve imported callable types in type queries

The Go checker used the result type of an imported function when evaluating `typeof` on the function name. As a result, `Parameters<typeof imported>[0]` and `ReturnType<typeof imported>` could remain unresolved in compiler and editor modules.

Resolve the callable signature from the import declaration in its own scope, including during forward binding. The same signature-building path handles local and imported function queries. The shared fixtures check a successful call and a mismatched argument through an imported TypeScript signature.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
