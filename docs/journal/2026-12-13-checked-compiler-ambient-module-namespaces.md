# Resolve namespaces imported by ambient Node modules

The TypeScript checker loads ambient dependencies used by Node modules and recognizes inherited string index signatures. The Go checker resolves namespace imports in ambient module scopes so it can check calls to inherited methods. Shared cases check the resulting bundle and an incompatible argument to the inherited method.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
