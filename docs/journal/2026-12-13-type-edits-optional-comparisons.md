# Field type edits and optional comparisons

Ten shared LSP scenarios compare field type edits and diagnostics, including inherited generics, repeated diagnostics and imports. The editor derives the original type label from the editable declaration. Diagnostics include typed computed writes and imported readonly field assignments.

Both type checkers now narrow optional receivers in branches where a comparison proves the receiver was evaluated. The shared cases check enum comparisons, equality with a typed variable, loose comparison with null, and cases where undefined can still satisfy the condition. The valid program emits identical JavaScript and executes in both implementations.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
