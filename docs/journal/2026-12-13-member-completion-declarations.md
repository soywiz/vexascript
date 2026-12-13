# Member completions from declarations

Go now reads the ordered ECMAScript interface declarations for runtime member completion and signature help. Generic substitutions come from the inferred receiver. The shared fixtures verify labels, snippets, sorting, and operator edits, including local declarations that augment runtime types.

The first extension-completion prototype sorted compiler intrinsics with user declarations. An intrinsic can have no source declaration, so the editor now selects declaration-backed extensions, including extension properties. The shadowing and array fixtures exercise the merge with class and library members.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
