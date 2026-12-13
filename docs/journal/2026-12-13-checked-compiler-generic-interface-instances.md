# Check generic interface instances by their resolved fields

The Go checker did not compare the substituted fields of `Slot<string>` and `Slot<unknown>` when both came from the same interface. It also rejected an object literal with the required fields when the target interface was generic.

Use the existing field comparison in both cases. The new shared cases check a valid widening and rejection of an incompatible numeric member type.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
