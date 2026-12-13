# Infer generic constructors from array elements

The first TypeScript inference pass gave an array literal the unresolved contextual type `T[]`. The constructor inferred `T` from itself, and the second pass then rejected the real elements. Array literals now keep their element types while the contextual type parameter is still being inferred.

The corresponding Go check inferred the type from the elements but used the surrounding instance annotation only after construction. It now supplies the expected instance arguments during construction and checks the resulting parameter types. The fixtures cover native inference and rejection of an incompatible array supplied to an annotated instance.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
