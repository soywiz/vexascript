# Resolve imported union types when narrowing an instance check

The Go checker narrowed a failed `instanceof` test by splitting the receiver's displayed type. That missed alternatives when the receiver used an alias declared in another module, such as an element of an imported AST array.

Use the union alternatives from their declaration scope and retain the types that do not match the constructor. The portable fixtures verify both branches and check that the remaining class keeps its string field type.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
