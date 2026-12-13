# Resolve type hovers and member origins on the Go editor

The new type declaration navigation exposed separate gaps in hover rendering and
member lookup. Alias hovers now format resolved object properties, unions, and
index signatures. Qualified type labels and typeof operands use the identifiers
selected from the source tokens. Imported values retain their declared type in
these hovers, including a callable default export.

Member hovers reuse the resolved access type for generic fields and the same
member binding for dot and property-reference syntax. Looking up references
from a field declaration now includes its references in importing files, as it
already did when starting at a use outside the declaring file. Inherited methods
and built-in annotations return their original declaration files.

The shared transcripts compare exact locations, references and rendered text.
The original TypeScript navigation tests use the same source files.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
