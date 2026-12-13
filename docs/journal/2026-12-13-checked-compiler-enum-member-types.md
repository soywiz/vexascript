# Resolve qualified enum member annotations through their declaration

An imported TypeScript property declared as `Kind.Value` could be treated as an unrelated class named `Value` or as a type separate from `Kind`. Both checkers now resolve the enum owner of the qualified member before other named-type lookups. The shared cases exercise a same-name class and reject a member of an unrelated enum.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
