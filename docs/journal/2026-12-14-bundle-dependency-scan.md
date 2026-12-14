# Shared bundle dependency scan

The TypeScript CommonJS bundler tokenized each emitted module to find dynamic imports for rewriting, to find static requires, and to list its dynamic dependencies. The dependency scan now gathers both call forms from one token stream. When a dynamic import is rewritten, static requires are collected again from the final source. Requires retain their original ordering before dynamic dependency specifiers.

Four paired fresh processes after a warm-up produced identical bundles on the frozen compiler input.

| Mode | Wall time before | Wall time after | Peak RSS before | Peak RSS after |
| --- | ---: | ---: | ---: | ---: |
| Transpile only | 3.825 s | 3.537 s | 489.0 MiB | 445.6 MiB |
| With VexaScript checks | 12.594 s | 12.433 s | 675.2 MiB | 574.8 MiB |

The transpile-only median elapsed time decreased by 7.5%. The checked median peak RSS decreased by 14.9%. Checked elapsed times varied across pairs.

A probe of the previous checked pipeline measured 1.180 s in final JavaScript bundling and 5.346 s in the checker body. The separate phases exposed repeated bundle work that a checker profile alone would miss.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
