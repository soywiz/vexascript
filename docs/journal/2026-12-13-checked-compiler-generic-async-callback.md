# Infer the fulfillment type of generic callbacks

The Go checker now infers type arguments from union alternatives in callback return types. Structured alternatives are considered before bare type parameters so a callback returning a promise can infer its fulfillment type. The shared fixtures check synchronous and asynchronous callbacks, then verify the inferred value retains its member types.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
