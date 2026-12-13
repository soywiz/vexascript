# Check declared enums and inherited iterator results

Go parses ambient enums without emitting runtime bindings. This lets package resolutions see the declarations that follow those enums, including the language server protocol's semantic token legend. Both compilers produce the same bundle for ordinary and `const` ambient enums.

The checkers follow the bases of iterator result interfaces when checking the type yielded by an async iterable. Go retains record fields when a guard rules out an undefined interface value. The shared fixtures exercise both contracts.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
