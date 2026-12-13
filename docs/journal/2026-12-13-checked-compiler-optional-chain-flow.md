# Narrow successful optional chain receivers

A successful truthiness guard on an optional path proves both its final property and the optional receivers are non-nullish. The Go checker now follows the stable reference through each optional step. Shared tests verify that leaving one property unchecked still produces a nullable access diagnostic.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
