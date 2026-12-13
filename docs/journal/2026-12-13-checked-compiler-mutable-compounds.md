# Check compound writes to a narrowed variable

Both checkers use the declared type to validate a compound write when the current variable value narrows to a literal. The shared fixtures check ordinary string accumulation and reject assigning arbitrary strings to a variable declared as a literal union.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
