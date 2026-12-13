# Ambient auto-import completions

Shared requests compare ambient function suggestions, merging a named import, keeping namespace imports separate, and resolving imported class members. The public requests stage the same declaration files used for their expected results. The TypeScript tests retain their injected export and virtual filesystem providers.

The workspace discovers installed packages and configured ambient declarations through the module resolver. The same candidate handling handles edit placement and deduplication for these sources. Namespace import labels use the direct exported declarations.

The initial ambient fixture put two exported function declarations on one line. The TypeScript completion provider only suggested the first declaration from that formatting. Using one declaration per line exercises the second import and the intended edit in both servers.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
