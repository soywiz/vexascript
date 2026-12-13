# Narrow property values after strict literal comparisons

The compiler parser checks token values against string literals before constructing operator expressions. Both checkers retain the literals allowed by a successful strict comparison, including when the receiver is nullable and the condition uses `||`. The false branch can still contain other strings. Shared fixtures verify identical output and diagnostic messages for these paths.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
