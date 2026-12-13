# Check tuple positions against numeric enum keys

Both checkers resolve the members of a constant numeric enum when it provides mapped property keys. A tuple can satisfy that shape when every required key indexes a compatible element. The shared regression checks that invalid element types produce identical diagnostics.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
