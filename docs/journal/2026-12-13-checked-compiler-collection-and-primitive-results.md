# Keep precise types through library calls and array spreads

The Go checker now follows the declaring scope when comparing a spread array's element type. This lets a source array contain a subtype declared only in its module. Calls on boxed primitives now retain the method's exact result. Overloaded primitive methods such as `String.split` retain a result when every overload agrees, without choosing one overload's parameters.

The TypeScript checker compares the key and value types directly when using standard mutable collections through their readonly interfaces. The shared cases exercise readonly set and map lookup, array spreads over imported elements, and a cached result from chained string methods.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
