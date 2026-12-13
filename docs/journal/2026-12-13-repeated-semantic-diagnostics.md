# Repeated semantic diagnostics

TypeScript visits some expressions more than once while refining contextual types. An invalid constructor argument inside a generic call and undefined identifiers inside an extension accessor each produced identical reports during those visits.

The checker retains the first issue for each combination of node, code, severity, message and explicit range. The shared fixtures verify the original invalid programs and the locations and counts of the remaining diagnostics. The extension case exercises the original accessor references.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
