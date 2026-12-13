# Narrow objects that acquire a checked property

A structural object can carry a property that its current type does not declare. Both checkers already used literal `in` guards to select variants of a union. A guard on a single object type now also permits inspecting the tested property while keeping the receiver's original properties.

The shared cases compile a guard checking a flag on a subclass through its base type and still reject a numeric method on the base type's string label.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
