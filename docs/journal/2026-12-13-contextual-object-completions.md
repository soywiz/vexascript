# Contextual object completions

Thirteen shared LSP requests verify contextual object properties and values, assignments to member references, narrowed equality checks, and completions from ambient function declarations. The source inputs also feed the TypeScript tests with their virtual workspace hooks.

A callable value signature can erase a named parameter type to a structural label. The editor needs the original annotation to find object property declarations and preserve the order and optionality of mapped members. Property completion now uses that same context for keys and finite values without doing an unrelated workspace export scan.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
