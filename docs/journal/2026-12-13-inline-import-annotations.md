# Inline import annotations in checked bundles

A VexaScript entrypoint can call a TypeScript function whose signature uses an inline import annotation. The TypeScript checker previously treated a workspace inline import name as unknown. The Go checker could compile the call, but skipped argument checks for the imported workspace function. A numeric `id` therefore passed even when the resolved interface required a string.

TypeScript now obtains the inline references from type text and feeds them through the existing named type import resolvers. The synthetic imports stay in the analysis path so they cannot make the module execute. Go resolves the type against the module graph of the declaration that owns the signature, then uses its typed object fields for the normal assignability check.

Resolving the qualifier from the caller would be incorrect for signatures declared in other directories. Keeping the qualifier in the native type until structural comparison also preserves the generic interface name in diagnostics.

Validating every workspace import through the same direct call path was too broad. The shared dependency diagnostics and the syntax tour identified calls where that path bypassed existing overload selection or lost structural package arguments. This change routes signatures with inline annotations through declaration-scoped validation and keeps the existing call paths for other signatures.

In the editor, the lexer supplies the exact range of each selected member. An annotation can name a package whose spelling contains dots, so splitting its source on dots would corrupt the specifier. Package declarations and namespaces resolve through the same declaration graph as named imports. The source and response fixtures are shared with the TypeScript navigation tests.

The shared CLI fixtures cover a relative module with a multi-dot filename and an installed declaration package. They compare checked diagnostics and bundles and run the resulting JavaScript.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
