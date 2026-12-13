# Infer constructor arguments from spread elements

Native collection constructor inference now visits the element types in spread inputs. A spread array contributes its element type and a spread tuple contributes each of its positions. The shared cases check successful set inference and an incompatible element return type.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
