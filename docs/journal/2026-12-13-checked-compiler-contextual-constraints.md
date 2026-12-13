# Preserve valid argument inference under return context

The parser's `attachNodeBounds` helper accepts nodes and returns the exact node type. The TypeScript checker combined the concrete argument type with the enclosing nullable return type and chose the broader nullable candidate, which violated the helper's `T extends Node` bound.

The checker compares contextual candidates with the bound before discarding valid argument inference. The shared fixtures check a constrained identity in a nullable return position and preserve the error when a string argument cannot satisfy the class constraint.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
