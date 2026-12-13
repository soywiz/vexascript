# Explicit text imports of JSON

A bundle imported both `settings.json` and `settings.json?text`. Go returned a parsed object and the original text. The TypeScript compiler returned a parsed object for both imports, despite the source loader preserving the explicit text request.

Changing the CLI Node module bundler alone fixed the external JavaScript route. The local TypeScript graph continued to parse the asset using the extension of its resolved filesystem path. Both paths now give the explicit text request precedence over extension-based loading. The fixture preserves the final newline so that it also detects accidental reserialization.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
