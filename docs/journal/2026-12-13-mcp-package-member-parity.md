# MCP and package member parity

The shared MCP transcript checks all 22 requests, including discovery, analysis, hover, definitions, references, and renames. The fixture verifies the edited source files after renames. MCP preserves the discovery order of edits in its serialized response.

Both rename services validate the replacement name before preparing an edit. The LSP and MCP fixtures check the error returned by their respective protocols.

Two shared navigation projects cover property declarations from re-exported package values and from a transitive dependency with an inferred callback return type. Native package member types retain declaration locations for editor navigation.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
