# Repeated package declaration lookups during Go compilation

Resolving type aliases in TypeScript modules increased the time to bundle the
compiler in Go. CPU profiling traced much of the increase to filesystem calls
while locating the same package declaration from many annotations. Repeated
lookups also reassembled the same lists of neighboring declarations.

A compilation or editor analysis now shares resolution results, file identities,
and project declarations within its own source snapshot. Entry lookups cache
missing paths. Name lookups cache the result of a complete search from one source
file, which preserves the cycle handling for recursive re-exports.

Across three local first builds per version, the median Go time fell from 3.508 s
to 1.787 s with `--transpile-only`. With VexaScript checks enabled, the median fell
from 3.441 s to 1.720 s. The transpile-only JavaScript was byte-identical across
the two Go versions. Both checked runs produced the same 664 diagnostics and
exited before emitting JavaScript.

## Execution metadata

The provider was OpenAI. The model identifier was unavailable (not exposed by
runtime).
