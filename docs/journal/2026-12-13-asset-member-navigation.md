# Asset member navigation

Five shared project cases cover JSON and text imports and definitions inside `typeof` aliases. The fixtures compare nested JSON key ranges and the documentation of a standard string method.

The native project resolver uses the same JSON token walk to describe the imported value's type and recover byte spans for its keys. The editor translates spans to UTF-16 locations. Runtime interface declarations provide the signature and comments for text methods.

Type-query identifiers are stored in type annotation text by the native parser. Definition lookup recovers the identifier token at the cursor and resolves its named import through the same declaration graph as expression uses.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
