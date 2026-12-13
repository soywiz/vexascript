# Resolve runtime fallbacks in ambient declarations

Node declarations use conditional types to defer to browser globals when those globals are available. When a required global is absent, use the declared fallback type. This lets the checked compiler infer Node's `AbortController` without guessing at host APIs.

The Go checker also reads construct signatures from structural values and checks their results. The shared fixtures use an ambient `AbortController` declaration, execute a bundle, and reject a string method on the resulting boolean signal property.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
