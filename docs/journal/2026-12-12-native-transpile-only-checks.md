# Skip validation in native transpile-only builds

The Go CLI used to run semantic validation in both modes and discard the diagnostics with `--transpile-only`. That kept the generated JavaScript stable while making the benchmark rows measure almost the same analysis work. JavaScript emission still uses resolved bindings, return types, and operator overloads. The Go pipeline now skips validation in transpile-only builds and continues to collect that emission metadata.

A shared fixture checks a type mismatch and a class operator overload in the same file. Checked mode reports the mismatch. Transpile-only mode emits the same bundle from both implementations, and running the bundle prints `42 3`. The Go semantic fixture runner also checks that unchecked analysis returns an empty diagnostic list for the diagnostic cases.

In five alternating local runs on the compiler entry point, the previous and current native binaries emitted the same SHA-256 digest `93b004f1601c5795f62e6b476f10e82cf2b031cb6e474f2a18392fb908e6bff6`. Median transpile-only wall times were 1.903 seconds before and 1.875 seconds after. The difference was smaller than the variation between runs.

## Execution metadata

- Provider: OpenAI
- Model identifier: Unavailable (not exposed by runtime)
