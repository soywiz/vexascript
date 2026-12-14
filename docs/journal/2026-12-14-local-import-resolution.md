# Local import resolution

The TypeScript module graph already resolves local files reached through an import mapping or `baseUrl`. When it owns a named import, the package resolver can skip it. The graph supplies the declarations and the exported types. The existing lookup for default and namespace imports still supplies their typing context.

Three paired fresh processes on the frozen compiler input measured 14.634 s, 14.078 s, and 13.938 s before the change and 11.676 s, 12.409 s, and 12.716 s after. The median fell by 11.9%, with identical bundle bytes. The base URL regression test checks a typed import and verifies that the package resolver performs no lookups for the local binding.

On the frozen input, package resolution ran for 40 module contexts, down from 137. The compiler analyzed 173 modules and built 15 selective package typing contexts in both runs. Instrumenting the virtual filesystem counted 6,317 `stat` calls and 236 directory reads, down from 19,149 and 1,398. The two instrumented runs emitted the same bytes.

TypeScript 6 uses a single checker per program and walks its source files serially. VexaScript's TypeScript backend builds a checker for each module with its resolved import context. A worker prototype reproduced the diagnostics of 173 checked modules and detected an invalid return in a separate project. The replay took 10.558 s with one worker, 8.047 s with two, and 11.041 s with four. Those measurements omit building the export summaries and capturing the AST archive. The guarded export projection kept the displayed types at all 3,234 recorded import sites, but the projected build alone took a median of 10.327 s. The worker prototype stayed outside the compiler. [TypeScript 6 checker lifetime](https://github.com/microsoft/TypeScript/blob/050880ce59e30b356b686bd3144efe24f875ebc8/src/compiler/program.ts#L2684-L2686) · [TypeScript 6 diagnostics loop](https://github.com/microsoft/TypeScript/blob/050880ce59e30b356b686bd3144efe24f875ebc8/src/compiler/program.ts#L2778-L2792)

A probe also shared the relative file resolution of asset and source imports and reused the asset lookup during emission. It passed the module graph suite and produced the same bundle. Its two paired checked builds showed no consistent latency gain.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
