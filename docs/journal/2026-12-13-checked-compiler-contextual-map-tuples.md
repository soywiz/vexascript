# Infer map entries from contextual callback tuples

When constructing a map from an array callback, the constructor expects each array element to be a pair. The TypeScript checker now keeps the expected tuple shape through generic callback inference. The Go checker resolves the callback and its element type from the library signature before using the tuple positions to infer the map's key and value types. The shared cases verify identical output and a return-type diagnostic that requires the map value to keep its inferred type.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
