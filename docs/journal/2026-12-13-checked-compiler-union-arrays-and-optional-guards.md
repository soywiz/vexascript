# Union array elements and optional nominal guards

The Go checker now distinguishes an array of union members from a union that contains an array. It uses the same array type construction for literal arrays, comprehension results, and resolved type aliases.

Both checkers retain the receiver and member information established by a successful nominal check on an optional property access. A failing check can still leave the receiver undefined. Shared cases check emitted output and diagnostics for both changes.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
