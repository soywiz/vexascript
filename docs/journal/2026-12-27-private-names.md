# Check completion parity against a third implementation

Matching all 31 entries for `database.` in the Kysely sample hid a shared
bug. TypeScript 6.0.3 offered 28 entries and omitted `#private`. The package
uses this declaration to represent private state. Both VexaScript servers
treated it as public because the parser preserves the hash in the name
and the declaration has no explicit access modifier. The same issue allowed
external access through the CLI until a JavaScript engine rejected the output.

Filtering only names in completion results would still have emitted invalid
code. Compute visibility from the name and the modifier together in the
checker and in the editor. Keep the syntax unchanged so decorators still
receive their original private identifiers.

A test with a complete name in the buffer missed a Go recovery failure at
`this.#`. Replacing the lone hash in the temporary parse, and using the
original document for the edit, covers both a missing name and an existing
suffix. VS Code inserted `this.#read()` for both inputs and reported the
invalid access through a subclass until the edit was undone.

The two servers now agree on 30 Kysely entries. The remaining additions
relative to the TypeScript service are `constructor` and
`[Symbol.asyncDispose]`. Track these separately from private access.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
