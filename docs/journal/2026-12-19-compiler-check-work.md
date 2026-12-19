# Reducing work in compiler checks

The TypeScript module graph indexes local exports once per parsed module and tracks cycles while following re-exports. It computes import fingerprints and populates cached runtime seeds when an incremental cache is available. Transpile-only CLI bundles retain type inference for emission and skip semantic validation.

The Go graph reuses declaration resolution for each source directory and import specifier. Its export pass makes types available in dependency order. The workers run the full checks for raw TypeScript modules and start with the largest files so those checks can overlap with smaller ones. Diagnostics and emission still follow graph order.

The checker experiments covered literal constraints, structural type equality, type rendering, AST walks and Promise unwrapping. One combined variant took 9.621 s with checks against a 9.490 s baseline. The type-rendering variant took 9.842 s against 9.672 s. Neither series justified keeping those checker changes.

With checks enabled, the TypeScript module graph changes reduced the median from 9.755 s to 9.548 s and median CPU time from 16.637 s to 16.172 s. The native changes reduced the checked median from 1.285 s to 1.196 s. The intermediate native build with declaration reuse and the original worker order took 1.228 s. A checked build with one or four Go workers reported the same error for an invalid dynamically imported TypeScript module and produced no output. [Paired compilation times](../compilation-timings.md#local-export-and-declaration-resolution)

After the paired runs, the checked self-build caught a narrowing difference for the export name. Checking `typeof name === "string"` expresses the same condition for `string | null` and lets both checkers narrow the arguments.

A checked build with Go's race detector reported no races and emitted the same bundle as the regular Go build.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
