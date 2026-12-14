# Reusing work in checked bundles

## Investigation

The TypeScript checker previously emitted local TypeScript reachable solely through dynamic or type-only edges and then discarded that output for CommonJS bundling. The Node bundler read and parsed the same files again to emit their JavaScript. Keeping the checker responsible for diagnostics and passing the original parse to the Node bundler eliminates both redundant steps. The source-text match protects the handoff if a file changes between stages. Static runtime dependencies still use the type-driven emitter in the module graph.

A checked build also rediscovered inline type imports and dynamic imports in separate AST walks and repeatedly probed identical local import candidates. A single import scan per parsed module and a file-existence cache scoped to one build reduce that work. The checker retains top-level type information for importers and resolves individual interface members on demand.

The Go emitter can use separate workers because the module-local emitter state is private and the shared analysis has completed. Bundle assembly reads the worker results in graph order, including their errors. The lexer stores sparse comment metadata outside the common token representation. During graph loading, the parser's import-expression hint avoids walking a tree when it cannot supply dynamic imports and JSX runtime discovery is unnecessary.

Moving whole module contexts to TypeScript checking workers was investigated on the frozen compiler sources. Raw V8 serialization across 166 tasks produced about 1,637 MiB, taking about 10 seconds to encode and 19 seconds to decode even before restoring AST prototypes or scheduling tasks. A worker design needs to reuse declaration trees across tasks. Moving token-bound descriptors into the TypeScript AST constructor also increased the profiled build time, so parser span representation stayed as it was.

## Execution metadata

- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
