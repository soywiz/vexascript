# Accept nonprimitive values as object

Both checkers now accept tuples as `object`. The Go checker also recognizes arrays, callable values, finite records, and intersections with an object constituent. The shared cases compare emitted bundles and verify that a primitive argument is still rejected.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
