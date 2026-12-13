# Signature help from declaration files

The imported signature-help fixtures use the declarations supplied by each workspace. The Go loader now indexes `declare module` bodies in configured type packages and resolves function and namespace merges named by `export =`. Signature help retains parameter names, unexpanded type aliases, overload order, and documentation from those declarations.

Resolving imported functions recovered their signatures first, but the documentation was still missing. The lexer attaches the comment to `export` or `declare`, so the parser now passes those comments to the function declaration when the function token has no comment of its own. The shared cases exercise default, namespace, and named imports.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
