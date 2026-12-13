# Preserve local imports with a type and a value

A constant and a type alias can share an exported name. Overwriting the value symbol with the resolved alias turned property accesses on the VexaScript compiler's completion kinds into missing-member errors. Retaining the constant separately lets expressions see the object and type annotations see the literal union.

Resolving the alias from its syntax in a consumer worked for the original name but failed after an import rename. The type query referred to a name in its source file. Project imports now receive the checked alias and value separately. Type queries on aliases declared before their values can use the types inferred after that module's statements are checked.

The Go checker preserves the literal object shape for a constant assertion. The Go module graph pairs a matching value and type alias in the source file, including bindings selected through a named export list.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
