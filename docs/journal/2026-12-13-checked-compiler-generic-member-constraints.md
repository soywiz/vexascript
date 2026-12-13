# Resolve members through generic constraints

Both checkers use the bounds on lexical type parameters to resolve members. The shared fixtures check property reads through functions and optional class fields. They also reject a numeric method call on a property whose bound is `string`.

The Go checker keeps the public field types of data-only class instances when spreading them into object literals. Primitive calls reuse the parsed standard library signatures so signature help still includes the declaration documentation.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
