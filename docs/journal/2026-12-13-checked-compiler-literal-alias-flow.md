# Narrow literal values through imported aliases after a guard

The Go checker now resolves a narrowed variable in its declaration scope before removing literal alternatives. Shared cases check a nullable method result whose type comes from an imported indexed alias. They verify continuation after both operator guards and reject an unhandled operator.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
