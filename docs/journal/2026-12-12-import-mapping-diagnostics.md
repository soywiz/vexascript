# Import mappings in language server diagnostics

A shared language server transcript exposed inconsistent path resolution in
TypeScript. Go reported no diagnostics for an import alias and found the
definition in the mapped file. TypeScript found the same definition and also
reported that the module could not be found.

The pull diagnostic request already loads the project's analysis session. The
missing-module check now receives the same import mappings and open-document
resolver as navigation. The shared transcript checks both operations on the
same document.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
