# Declaration spelling and unused imports

The shared language-server cases compare 23 declaration-keyword requests covering configured spellings, nested bindings, method declarations and reassignment. Nine more cases compare style diagnostics and unused-import edits.

Native analysis records where imported values and types are used, including inherited classes and interfaces. The quick fix preserves surviving specifiers and removes the complete statement when its last binding is removed. Portable local declarations support the Node import examples in the shared tests.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
