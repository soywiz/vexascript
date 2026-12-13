# Infer Promise values in the executor's lexical scope

The TypeScript checker now gathers the types of arguments passed to a Promise resolver after analyzing the executor in context. It associates each call with the resolver parameter declaration, preserving nested callbacks and captured values. A provisional pass infers the resolution type, and the final pass validates the executor with that type. The Go compiler already uses the resolver binding and analyzed argument types. Shared fixtures verify identical compiler output and diagnostics for a captured string used where a number is required.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
