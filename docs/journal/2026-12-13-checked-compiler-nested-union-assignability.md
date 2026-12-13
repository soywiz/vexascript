# Compare every source union member against the full target

A diagnostic could print the same union type twice because its display flattened nested unions while the TypeScript checker compared an entire nested source union with each target member individually. The checker now compares each source member with the full target. The shared cases verify equivalent flat and nested unions while still rejecting an extra source literal.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
