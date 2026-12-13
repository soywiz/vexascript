# Context for satisfies expressions and aliased index keys

Both checkers use the `satisfies` target to give literal properties their context, and retain the inferred shape as the expression's result. Go checks the full object shape, including against a union of possible shapes. The shared fixtures include an invalid field value and verify that the discriminant of a valid value remains a literal.

When a package uses a string alias as the key in an index signature, its object has the same index behavior as a record keyed by `string`. This allows the normal standard library signatures to infer each value. The shared fixture uses an index signature from a different module. The `WorkspaceEdit` declaration from `vscode-languageserver` also passed a checked compilation in both implementations.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
