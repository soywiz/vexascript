# Parallel native checks for bundle modules

Native bundles resolve exported types in dependency order. For TypeScript modules whose JavaScript is emitted directly from syntax, the graph then runs full semantic checks in a pool of up to four workers. The bundle still reports diagnostics and emits modules in graph order.

The export pass uses callable signatures only where the existing analysis can omit bodies. The workers compare their exports with the types used by the graph. The graph rechecks in dependency order when a worker reports an error, computes different exported information, or needs a module's value types before that module was available in the original order.

The first worker prototype found data races in the declaration lookup caches. The parallel phase now protects mutable resolver caches and reads the prepared exports as immutable data. On-demand analysis uses separate caches when a value has yet to be analyzed.

On the frozen self-hosting workload with four Go workers, six paired checked runs reduced the median from 1.929 s to 1.513 s. Peak RSS increased from 354.1 MiB to 428.7 MiB. On the current sources, six paired runs with the production builds reduced the median from 1.962 s to 1.394 s and increased peak RSS from 353.1 MiB to 426.1 MiB. Both series alternated the executable order and excluded a warm-up. The bundles in each series matched byte for byte.

All 5,152 tests passed with the Go binary built using the race detector. The shared CLI fixtures cover successful output and diagnostics for projects with several raw TypeScript modules. Separate runs at one and four workers produced identical compiler bundles, and strict self-hosting completed with zero diagnostics on both checkers.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
