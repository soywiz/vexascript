# Infer array elements from callback return branches

TypeScript now infers the generic result of a callback from each alternative in its returned union. Both checkers use the elements of tuple and array alternatives when the callback can return an array. An empty tuple contributes no elements. The shared fixtures check a callback that returns early with `[]` and reject an incorrect element annotation.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
