# Keep the typed array in a conditional with an empty branch

The two checkers preserve the array type from the nonempty branch when the other branch is an empty array literal. The shared cases verify member access in a contextual callback and rejection of an incompatible element type.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
