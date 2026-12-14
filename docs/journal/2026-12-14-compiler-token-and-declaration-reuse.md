# Compiler token and declaration reuse

In transpile-only mode the Go CLI releases the parser's token slice after a successful parse. The program recreates those tokens from the same source and lexer options on the first token lookup. The Go syntax test verifies the dynamic import hint and compares token kinds, text, and ranges through concurrent lookups.

Six paired native transpile-only builds went from 321.2 MiB to 227.0 MiB in peak RSS and from 1.100 s to 0.970 s in elapsed time. The runs alternated executable order, excluded a warm-up, and produced byte-identical bundles. Deferring tokens on the checked path reduced memory in the probe, from 433.4 MiB to 363.0 MiB. It increased checked build time from 1.598 s to 1.731 s. Pooling lexer token arrays also increased the transpile-only median in a separate series.

The TypeScript binder reuses syntax-level type representations for repeated type text. Package imports share the declaration origin index of their resolved typings, and the dependency scanner reuses names extracted from the same type text. Three paired checked builds on the frozen compiler sources measured 14.636 s before and 14.154 s after. Alias expansion reuses existing type objects when expansion leaves their members identical. A second series measured 13.914 s before that change and 13.543 s after. The bundles in each series matched byte for byte.

An export probe compared the binder's preliminary types with the checked types used at 3,234 import sites. The rendered types differed at 412 sites across 104 of 149 importing modules, even though the emitted bundle matched for this input. A parallel checker that starts from preliminary types would need to verify their equivalence and recheck affected importers.

Running the Go checker on the largest raw TypeScript files first had a median of 1.441 s against 1.424 s in dependency order. Caching Go project configuration and Node builtin type lookups by directory also left the median near 1.44 s.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
