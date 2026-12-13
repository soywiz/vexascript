# Contextualize object properties in finite records

The Go checker now projects value types from finite `Record` keys during contextual typing. This preserves literal field types inside nested object initializers. Shared fixtures verify the emitted bundle and the diagnostic for a value outside the declared literal union.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
