# Preserve array return types with spreads

The TypeScript checker treated every returned array literal as a fixed-length tuple. A return such as `["first", ...values]` then appeared to have two positions, and later indexing yielded `unknown`. The compiler's LSP code reached this case when it collected exports from several sources into an array.

Use the inferred array type for returns with spreads. The portable fixtures index a position supplied by a spread and verify a valid string method and an invalid numeric method in both implementations. The fixed-length return inference remains available for destructuring helpers.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
