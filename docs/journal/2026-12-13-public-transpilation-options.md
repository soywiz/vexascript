# Transpilation options through both CLIs

The standalone transpiler suite uses an injected declaration environment for several tests. Staging those declarations as project files exercises the command entrypoints and revealed missing Go behavior:

- The JavaScript emitter erased type assertions before noticing the object literal in a concise arrow body. It now recognizes object literals through the erased wrappers.
- DOM global variables with a constructor signature were absent from the native environment. The Go analyzer now reads constructor-only bindings from the same DOM declarations.
- An invalid call to a workspace overload could silently fall back to that overload for emission. Checked builds now validate the fallback using the imported declaration scope. The successful case passes an explicitly typed integer literal.
- Constructing a generic class without inferred arguments left an unparameterized native type. It can satisfy `Container<any>` when both sides resolve to the same generic declaration.
- The Go parser now combines the hash and identifier tokens in TypeScript private member declarations and access.
- The Go bundle graph now discovers the factory runtime selected by `jsxImportSource`. The fixture stages a small package with the same factory interface and checks the emitted bundle and output.

The checked TypeScript CLI also launches its external project checker on TypeScript entrypoints. Without a project, that failure masks the parser and emitter under test. The standalone TypeScript syntax cases therefore exercise the transpile-only CLI. The VexaScript cases exercise its own checker, including the pair that changes only `--transpile-only`.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
