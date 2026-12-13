# Preserve types through guards and destructuring

A primitive `typeof` comparison now narrows the operand of the type query. The shared fixture checks reversed comparisons, negation, short-circuit evaluation, and an `int` value accepted by the JavaScript number tag.

In Go, binding an object pattern had assigned `any` to every field. The checker now looks up field types before checking how the new bindings are used, preserving package declaration scope through nested and renamed patterns. The invalid fixture verifies a type error inside a callback reached through a destructured parameter.

The new guards exposed a missing transition for a definitely nullish binding in a truthy branch. Applying the branch filter to that binding yields `never`. The shared fixture exercises this path after a compound primitive guard.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
