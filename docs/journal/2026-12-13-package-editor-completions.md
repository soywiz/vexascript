# Package and extension completions

Seven project requests compare both language servers' full completion items. They cover symbols from direct imports and declared dependencies, extension suggestions and edits, contextual types of JSX callbacks, and string literal values of object fields in imported constructor arguments. The project inputs and declaration files also serve the corresponding TypeScript tests.

Workspace import discovery uses syntax-only documents. Looking for extension members in their semantic analysis therefore returned nothing. Extracting extension declarations from the parsed syntax lets member completion reuse the same source enumeration as ordinary auto-imports.

The JSX callback's declaration projects an inline object method through an indexed access type. Parsing the method key as a callable property preserves its parameter type through generic aliases. The contextual object field from the constructor has a mapped type of its own. Its indexed projection needs to resolve before splitting the literal union.

Removing callable snippets from auto-imports broke the existing workspace completion fixture. Both language servers add the snippets to function suggestions in the public completion response.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
