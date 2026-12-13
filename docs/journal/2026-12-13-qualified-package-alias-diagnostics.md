# Qualified package alias diagnostics

The TypeScript checker retained package namespace alias names in its diagnostics. Go expanded those aliases in assignments, calls, and return contracts. The diagnostic renderer now uses the declaration name while the checker compares the expanded type. Ordinary named imports and explicit generic specializations continue to show their resolved types.

A package barrel that imported a namespace and exported the same binding exposed another difference. The TypeScript checker could resolve `import { model }` but failed to read `model` through a namespace import of the package. Namespace imports now look up missing members from the package's export list using the same resolver as named imports. Synthesizing a namespace declaration instead lost the renamed `z.infer` type exported through Zod's nested barrels. The shared fixtures check a rejected project across both import forms and execute a successful bundle. The existing Zod tests check that the generic types still resolve.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
