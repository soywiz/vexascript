# Parse compound class accessors and preserve symbol ranges

The shared document-symbol test exposed a Go parser gap. A class property could have standalone getters and setters but could not group them in one block. Its class parser now uses the same accessor reader as extension properties and preserves the getter-before-setter order used by TypeScript.

The symbol for each accessor selects the shared property name. The range starts at that name when the accessor itself appears later in the source. The fixtures compare both protocols' complete responses, compiler ASTs, emitted bundles, runtime writes, and the empty-block error.

An expression getter consumes its own separator in the existing parser. The executable fixture uses a newline before the setter, matching the original grammar.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
