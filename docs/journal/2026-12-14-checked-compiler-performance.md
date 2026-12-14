# Checked compiler performance

## Investigation

The TypeScript backend spent about 19 CPU seconds walking external declaration trees during one profiled self-build. Bundle modules receive different arrays of visible declarations, so caching by array identity gave little reuse. The checker also walked the same trees to register source paths. A per-bundle index now visits each imported statement once. Each checker keeps its own visibility and location maps. Shared AST nodes retain the last matching declaration location for that checker, which matters when a synthesized declaration reuses part of the original tree.

Go spent about 0.30 CPU seconds creating lexical scopes for imported aliases in the checked baseline. Those scopes accounted for about 133 MB of sampled allocations. Several aliases from one declaration source can use the same scope within an analysis. The cache uses the lexical program and source path because a declaration namespace can provide a different lexical program at the same path.

TypeScript 7 groups files across a checker pool. VexaScript's Go checker currently uses dependency results and lazy declaration lookups during the graph walk. Keeping that walk ordered preserves which imported types and extensions are available at each step. The native CLI can parse several resolved source files ahead of the walk and publish the diagnostics when it consumes each file. [TypeScript 7 checker pool](https://github.com/microsoft/typescript-go/blob/main/internal/compiler/program.go#L643-L713)

Ambient declaration setup accounted for roughly 0.20 CPU seconds in the checked Go profile. The profiles pointed to repeated scope creation and parser allocations as larger opportunities than sharing ambient checker state across modules. See [compilation timings](../compilation-timings.md) for paired runs on the same sources.

## Execution metadata

- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
