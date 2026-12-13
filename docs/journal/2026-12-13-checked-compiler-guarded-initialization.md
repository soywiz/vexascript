# Guarded initialization of nullable locals

Checked compilation now narrows a local nullable variable after a single fallback write when the path that bypasses it already establishes a non-nullish value. A standalone `??=` can establish the same fact. Both checkers use the declaration of the assigned variable, so writes to a shadowing binding do not affect the outer one. If another write could change the value, the checker keeps the declared nullable type. The shared fixtures check emitted code and diagnostics for the shadowed and reassigned cases.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
