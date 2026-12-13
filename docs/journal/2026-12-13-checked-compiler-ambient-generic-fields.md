# Resolve generic fields in ambient Node declarations

Ambient interface expansion applies type arguments to inherited fields and methods. The shared `fs.statSync` fixtures exercise a field inherited through `StatsBase<number>` and reject using it as a string.

Type queries reuse known initializer types and recognize constant literals. Generic union inference tests for the required properties of a structural branch so a plain result object is distinct from a thenable.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
