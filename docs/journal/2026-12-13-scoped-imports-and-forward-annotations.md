# Scoped imports and forward annotations

The checked Go build reported that an AST identifier was incompatible with its own base node type. The imported constructor referenced a declaration through the project base URL. Go resolved the direct imports through project settings, while transitive type lookup treated the same specifier as a package name. Both paths now use the project resolver. Navigation uses the base URL when looking for workspace sources.

The TypeScript binder produced a mutable array of a name that included the readonly modifier when it predeclared function signatures. The checker later resolved the same annotation as a readonly array. Both rendered the same label despite having different internal types. The binder now uses the existing readonly type parser. That parser keeps inner array dimensions, and both checkers resolve parenthesized optional annotations on forward calls.

Shared fixtures cover successful execution, an invalid member on a transitive class type, exact navigation responses and forward calls involving readonly arrays.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
