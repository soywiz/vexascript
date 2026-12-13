# JSX editor transcripts

Intrinsic tag and attribute hover now uses the same property declarations as JSX checking. Go tracks the files that supply ambient declarations, resolves closing component tags through their opening references, and retains generic parameter declarations during contextual callback analysis.

The style completion fixture exposed two independent gaps. Comma and space triggers returned before contextual object completion, and Go did not load the shared ECMAScript definitions of Pick and Omit. After both were corrected, the mapped properties became available. Preserving the source of those properties also lets definitions reach the original interface declarations.

Nine shared editor scenarios compare hover, definitions and completion responses from both language servers. They use a small package and ambient declarations that the original TypeScript tests also load.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
