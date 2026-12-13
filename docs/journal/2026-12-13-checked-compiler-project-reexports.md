# Preserve types through local reexports

The checked module graph now follows local named and wildcard reexports to the module that analyzed the original declaration. The resolver preserves the original type when an export is renamed. It tracks active resolutions to handle reexport cycles and preserves the identity of the exporting module when comparing wildcard candidates.

Shared fixtures exercise a named function reexport followed by a wildcard reexport and a type-only alias. Both implementations emit the same bundle and reject a string member passed to a numeric parameter.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
