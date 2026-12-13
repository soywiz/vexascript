# Resolve qualified imports in package declaration files

The TypeScript checker resolves a qualified interface from the declaration file's own namespace import. Shared positive and negative fixtures use an imported interface nested inside a package namespace, as the LSP SDK does. Ambient namespace type queries also preserve literal types inferred from constant initializers.

Both checkers follow the ambient Node stream inheritance chain through imported classes and namespace interfaces. A shared fixture assigns standard input to the declared readable-stream type and verifies that the checkers reject a string at the same position.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
