# Narrow typeof object checks with JavaScript null semantics

Both checkers narrow unknown values to `object | null` when a `typeof` comparison recognizes an object. A separate null guard makes the value usable as a non-null object. The shared fixtures check JavaScript behavior for null, objects, numbers and functions, and reject a non-null parameter call without the null guard.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
