# Check iterator and host write contracts

The Go checker did not accept class-provided async iterators for `AsyncIterable<T>` parameters. The TypeScript checker accepted a string iterator where a numeric iterator was required. Both now check the yielded type, and the portable fixtures exercise an accepted and a rejected call.

Node-backed VFS adapters turn arbitrary buffer views into byte views of the same region before writing. The VFS test verifies that bytes outside the view are excluded. Parser and type-name helpers retain their declared literal types so that the compiler can check their outputs.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
