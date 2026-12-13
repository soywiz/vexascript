# Default parameter analysis uses the callable scope

The TypeScript checker built a callable signature in the surrounding scope before checking the function or method body. Inferring a default such as `suffix = prefix` in that scope reported that the earlier parameter was undefined. The default affects both the inferred parameter type and calls that omit the argument.

Signature construction now uses the same lexical scope as the callable's parameters and body. Existing declaration offsets keep references to later parameters out of scope. The shared fixtures compare the bundles and diagnostics from both compilers.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
