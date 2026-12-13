# Node built-in imports without declaration files

Both checked CLIs could bundle and build a source importing `fs/promises` without a project types package. The TypeScript language server diagnosed the module and its bindings as missing. Its import fallback now recognizes the Node runtime module while preserving the ambient declaration path when that package is configured.

The two resolvers read the same module list from the supported Node release. It distinguishes bare and prefix-only modules, so an arbitrary `node:` prefix no longer bypasses native missing-module diagnostics. The browser-compatible compiler reads this data without depending on Node APIs.

The first version marked bare built-ins as resolved before the runtime could retry ambient discovery, dropping automatic awaiting for projects with installed Node types. Runtime imports now identify known built-ins before that first lookup, which loads the declarations before the untyped fallback runs.

The shared protocol fixture checks a bare import, a prefix-only import, and an unknown prefixed module. The local diagnostic corpus still checks the same unused import with ambient types supplied.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
