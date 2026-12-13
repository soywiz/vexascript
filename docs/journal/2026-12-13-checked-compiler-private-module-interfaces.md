# Preserve private module interfaces in checked imports

The TypeScript checker previously merged a local interface with a private interface of the same name from another module. Named types from private interfaces now retain their declaration, so the local type and an imported return type resolve their own members. The Go checker compares the actual fields when equally named interface types come from different declarations. Shared cases check the combined runtime output and the assignment diagnostic when one interface lacks a required field.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
