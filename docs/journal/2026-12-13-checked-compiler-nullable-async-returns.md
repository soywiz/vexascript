# Preserve unions in asynchronous return types

Generic inference retains the distinct results of compatible union alternatives. A fixed branch such as `null` in `T | null` does not contribute to `T`. Shared fixtures cover nullable promise callbacks and check a misuse of their string result.

Async function returns use the awaited type of every branch. Shared fixtures verify identical JavaScript for a return that can be a string or a promise of a string, and an identical error when the promise carries a number.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
