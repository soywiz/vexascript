# Infer async return values after Promise resolution

Async function results adopt the resolved values of returned promises. Both checkers use the awaited value of each inferred return before wrapping the result in `Promise`. This covers concise arrow bodies and blocks that can return a promise or a plain value. Shared cases check emitted output and the diagnostic when an awaited string is passed to a numeric parameter.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
