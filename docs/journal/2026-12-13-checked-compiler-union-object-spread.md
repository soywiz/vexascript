# Check object spreads of union types

A spread can copy fields from different object variants at runtime. Both checkers now accept an object union, retain the types of known fields, and allow `undefined` when a field is missing from some variants. Both report the same diagnostic when a member of the union is a primitive value.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
