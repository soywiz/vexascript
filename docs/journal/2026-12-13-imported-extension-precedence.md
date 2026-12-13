# Imported extension precedence

An explicitly imported extension can shadow a class field or method. The Go analyzer consulted the type's own declaration first. This gave the language server a different member type and declaration, and could emit a regular property access or call in place of the extension.

The analyzer now records the selected import before resolving class members. Calls and writes reuse that dispatch decision. Navigation can follow the selected declaration's file and source range even when the member has no lexical binding. The unimported extension remains unavailable, and a member lookup on the same receiver then resolves the class declaration.

A per-project protocol replay found that fixing dispatch alone left references empty. The shared fixtures now compare references along with hover, definition, cascade writes, and signature help. A checked bundle verifies that the selected getter, setter, and method also run in JavaScript.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
