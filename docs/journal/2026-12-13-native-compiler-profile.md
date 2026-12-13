# Native compiler allocation profile

The checked self-host benchmark exercises 170 VexaScript compiler sources. The native CLI loads the runtime dependency graph, resolves declarations, runs the VexaScript analysis needed by lowering, and builds the JavaScript bundle. The official TypeScript 7 compiler processes the same project sources and emits JavaScript per file. Its extended diagnostics showed time in emit and optional checking, while native VexaScript spent most of its time before emission.

The Go allocation profile identified a full-file token copy in `expectTypeClose` for each compound token such as `>>` in nested type arguments. This was about 36% of sampled allocation volume in the unchecked profile. The lexer also allocated repeatedly while growing token slices. The parser now tracks the number of characters consumed in its cursor, so speculative parses share immutable tokens and keep accurate UTF-16 ranges. The lexer reserves a bounded token buffer and the parser compares ASCII grammar tokens without decoding them. Tests exercise nested generic calls, shift operators after a failed generic probe, and the precise range of an annotation ending before `=`.

The checker profile also showed repeated scans and short-lived lists around type alias resolution. The common single-name cases now bypass union and intersection splitting when the separator is absent and skip the namespace split for unqualified imports. Profiling installed Node function declarations showed a much smaller allocation contribution, so the changes target the measured parser and alias hotspots.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
