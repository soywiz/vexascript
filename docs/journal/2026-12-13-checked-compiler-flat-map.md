# Contextualize callbacks after the receiver parameter

The Go checker now reads a leading TypeScript receiver parameter separately from callback arguments. It infers the element type of a callback that returns an array to `flatMap` and uses the resulting type to validate the return annotation.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
