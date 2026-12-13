# Retain a nullable local's initialized type within a block

Both checkers now use the assigned type for statements following a single fallback write in the same block. When the path that bypasses a guard already has a non-nullish value, the initialized type can also continue after the guard, even when the branch uses the binding after the assignment. The shared cases verify identical output and show that a branch guarded by an unrelated condition cannot initialize the local on paths that bypass it.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
