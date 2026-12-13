# Resolve typeof a local function to its callable type

The native checker now preserves the parameters and return type of locally declared functions when resolving `typeof`. The shared fixture uses `ReturnType` and `Parameters` to compile and run the same code in both implementations and checks the diagnostic when a variable uses the wrong return type.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
