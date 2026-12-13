# Cross-file member navigation

The shared requests verify definitions, references, renames and hover across project and ambient declaration files. They include namespace imports, declaration documentation and generic method calls. The source files also feed the existing TypeScript tests.

A member binding imported from another file kept the declaration range while the editor used the consumer URI. The analysis scope now retains the source path so definitions and edits use the original location. Reference scanning resolves each access with its actual imports and compares declaration identity by source and range.

Ambient modules preserve the source path of each declaration while merging bodies. Named symbols navigate to the identifier and members of a module object use the range of the ambient declaration. File URIs encode the scope marker in paths such as `@types`.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
