# Return, template and character actions

Shared LSP transcripts compare all 11 explicit return type scenarios and all seven template editing scenarios from the TypeScript tests. Three character literal cases check the diagnostic and the repair, including UTF-16 coordinates and valid non-BMP characters.

The editor uses the analyzer's return type inference to format explicit return types and inlay hints. Conditional expressions keep the types of both branches when neither is assignable to the other. Async annotations unwrap Promise unions before adding the outer Promise type.

The editor recovers invalid character literals as string nodes and preserves parser diagnostics, matching the behavior of the TypeScript language server. The compiler still reports invalid literals as parse errors.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
