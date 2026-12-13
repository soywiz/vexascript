# Foreign library and struct parity

The native emitter skipped ambient classes, which also discarded classes that declare foreign libraries. It now emits the FFI bindings, preserves explicit exports and applies the existing implicit export rule for ordinary declarations. The two emitters embed the same JavaScript loader and pointer wrappers.

The parser preserves layout annotations on primary constructor fields and named symbols on methods. The CLI AST tests also compare the property order of annotated members, including unchecked fields. A class annotation around an export belongs to both the wrapper and its class declaration, which lets emission see the same annotation after unwrapping the export.

Struct emission checks field bounds, alignments and supported combinations of types and field sizes before writing an output file. Layout attributes allow an explicit offset to overlap another field, as long as both fields remain valid views of the same buffer.

The original parser and emitter cases now read files shared by both CLIs. Shared adapter fixtures exercise library loading, symbol conversion and struct arguments in Node. A local smoke test also used Deno to call a synchronous struct function and a nonblocking scalar function from a C library.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
