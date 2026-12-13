# Check explicit arrow return annotations

The TypeScript checker validates explicit arrow returns in expression and block bodies, including asynchronous returns with a declared `Promise` type. The shared fixtures check emitted code and matching diagnostics for both arrow forms.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)

Nullable array return annotations supply the element type for empty arrays. The companion fixture rejects a numeric element in a nullable array of strings.
