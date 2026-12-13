# Check generic constructor bounds and inherited public fields

Constructor overload selection now compares a directly used type parameter with its constraint. This lets the TypeScript checker select the three-argument typed-array constructor for a buffer typed as `ArrayBuffer | SharedArrayBuffer`. The shared case constructs a byte window and checks its contents.

The Go checker includes inherited public fields when it compares an object literal with a data-only class. The shared cases initialize a nested class value and check an incompatible value in an inherited field.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
