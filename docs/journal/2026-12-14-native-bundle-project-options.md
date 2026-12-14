# Native bundle project options

The Go bundle checker resolves the DOM library setting once per source directory during a checked build. Modules in different directories each use their nearest project configuration.

On the frozen compiler sources, `strace` recorded 1,858 attempts to open `vexascript.json` or `tsconfig.json` before the change and 493 after it. Successful opens fell from 224 to 53. Both versions emitted identical bundles and passed VexaScript checks with zero diagnostics.

Seven paired fresh processes after one warm-up measured the configuration change and TypeScript 7 on the same host with four Go workers.

| Compiler | Median wall time | Median peak RSS |
| --- | ---: | ---: |
| VexaScript Go before | 1.507 s | 349.6 MiB |
| VexaScript Go after | 1.414 s | 364.1 MiB |
| TypeScript 7 | 0.958 s | 280.3 MiB |

Five of the seven pairs took less wall time with the cache. An earlier separate series measured 1.477 s before and 1.434 s after. The confirmation series measured 3.424 s of CPU time before and 3.518 s after. The syscall trace measures repeated filesystem operations independently from runtime variation.

An ASCII identifier scan looked faster in isolation. Combined with project configuration caching, a confirmation series measured 0.833 s before and 0.937 s after in transpile-only builds. A fixed operator dispatch table also produced mixed results across repeated comparisons.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
