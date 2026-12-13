# Inlay hint types

Twenty shared requests compare TypeScript and Go inlay hints. They cover type and parameter preferences, local functions and constructors, DOM element lookups, imported overloads, and Promise and Map inference. TypeScript tests reuse the sources. The transcripts request hover before inlay hints so both editors have completed analysis.

Parameter hint names were limited to directly bound declarations. Imported callables and runtime methods now provide names from their parsed signatures. The type of an automatically awaited value keeps the declared alias when the source annotation provides one.

The ambient overload fixture imports types from two additional ambient modules. Looking up those imports as ordinary declaration files left argument types unresolved and made both calls use the first overload. Resolving the original ambient imports lets the call checker select the correct result for the provided options.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
