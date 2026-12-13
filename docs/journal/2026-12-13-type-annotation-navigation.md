# Find type declarations and references in annotations

The Go editor resolved value bindings and several explicit import queries, but a
name inside a type annotation does not necessarily have a value binding. This
left interface inheritance, extension receivers, and imports used only in an
`implements` clause without the same navigation as the TypeScript server.

The editor now resolves type names in the lexical context that the checker has
already recorded. Reference and rename requests compare the defining file and
range, so equally named declarations in different sources stay independent.
Type navigation follows the module's public declaration location for imports.
In a merged interface and class, that location can differ from the class used by
the checker to calculate the heritage type. Adding value bindings for interfaces
would also expose type-only names to value analysis, so the editor keeps type
navigation on the existing type graph.

The shared LSP transcript checks definitions for interface heritage, generic
arguments, merged class heritage and extension receivers. It also checks the
reference and rename edits for implementations across files.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
