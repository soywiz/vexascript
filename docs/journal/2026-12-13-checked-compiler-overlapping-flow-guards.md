# Keep the overlap of two flow guards

Combining two different nullable unions in the TypeScript checker previously yielded `never` if neither union was assignable to the other. In `value !== null && value !== undefined`, each check removes a different alternative, so the common member survives.

Compare individual union alternatives when the complete unions are incomparable. The new shared cases verify access to a class field after both checks and rejection of a numeric method on that string field.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
