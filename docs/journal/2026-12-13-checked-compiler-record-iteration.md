# Preserve record values when iterating over entries

The compiler's workspace-edit handler iterates over an optional record of edits. Both checkers now infer the record value in the standard `Object.entries` and `Object.values` declarations. Go resolves type parameters in destructured tuple fields so subsequent callbacks receive the edit type. The shared cases cover a record from another module, a missing record, and a type error on an incorrectly declared return value.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
