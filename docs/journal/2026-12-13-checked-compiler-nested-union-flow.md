# Narrow null and undefined out of nested unions

A nullish equality guard could leave an alias of a union intact because the checker tried removing the literal from the outer union alone. The TypeScript checker now visits each union member recursively. The shared fixtures check successful continuation after both guards and report the nullable access when one guard is missing.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
