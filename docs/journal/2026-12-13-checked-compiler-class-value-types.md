# Preserve declaration scope and optional properties of class values

The Go checker keeps the declaration scope when an imported property type is common to the branches of a union or when both conditional values come from the same declaration file. This resolves the inherited types used in the compiler's AST helpers even when the caller has no local import of the returned class.

Both checkers use declared constructor parameter properties as instance properties. An optional parameter property can be omitted from a structural assignment. Required properties remain checked. The shared cases cover matching JavaScript output and diagnostics for the rejected assignments and return types.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

Match lowering now uses a non-null local for the lowered expression. Literal ordering evaluates strings and numeric values with their respective comparison rules. The program cache uses the global object for runtime detection and validates the stored node kind before restoring its prototype. These changes keep the compiler sources within the same checked control-flow and type rules as their callers.
