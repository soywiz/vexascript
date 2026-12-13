# Check inherited contracts and intersection constituents

The Go checker previously looked at constituents of an intersection only when testing against `object`. Accessing a trailing lambda already selected by its range should still permit using the underlying call node. A shared pair verifies a valid use of a constituent union and rejection of an incompatible assertion.

TypeScript protocol packages use thenable interfaces extending `PromiseLike<T>`. Both checkers now accept a promise that fulfills the inherited contract and reject one with an incompatible fulfillment type. The comparison keeps the type parameter substitution from the derived interface and checks every base when declaration merging repeats the heritage clause.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
