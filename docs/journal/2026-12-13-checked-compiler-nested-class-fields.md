# Check class fields against nested object literals

The Go checker already accepted object literals as instances of classes with public fields and no additional instance methods. The same check was missing when comparing a nested field, because the comparison already had the object's field types and no longer had its AST expression.

Reuse the existing class field shape during nested structural comparisons. The portable fixtures assign a nested object literal to a class-typed field and verify that the field keeps its declared numeric type. The compiler source uses the same pattern for source position and token ranges.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
