# Semantic token recovery and declaration kinds

The shared semantic-token fixtures exercise the syntax response returned before a document's analysis is available and the response enriched by analysis. This distinction matters for parameter references and deprecated members. Cached full responses also serve range requests while preserving the encoded modifiers.

A missing JSX closing tag used to stop native parsing for highlighting at the first mismatched tag. The editor parser now gives the enclosing element a chance to consume its own closing tag, which preserves highlighting for subsequent declarations. The compiler's strict parser still reports the mismatch.

The TypeScript language server now parses TypeScript and TSX documents in their corresponding syntax modes for semantic tokens. Its existing ambient namespace test is now also exercised through the server. In Go, retaining the declared return type of a callable resolved a deprecated method inherited from a base interface.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
