# Checked bundle memory and call analysis

The TypeScript bundle graph sends dynamic TypeScript modules to the JavaScript bundler for emission. VexaScript still checks those modules and resolves their exported types. The checker now skips editor metadata on this path. Promise constructor inference tracks its resolver parameter by declaration, so nested callbacks and shadowed names use the same rules in both checker modes. Call analysis avoids overload probes when the callee already has a single function type and contextual refinement when there are no further arguments to check.

The first strict self-host check flagged the nested assignability cache's inferred `WeakMap` type and nullable receiver. Constructing the fallback with explicit type arguments and assigning the result to a non-null constant cleared the diagnostics in both VexaScript backends.

The native Go graph now keeps a smaller analysis result for raw TypeScript modules once it has collected their exported types. It retains diagnostics, lowering warnings, and exported extensions. The JavaScript emitter already emits those modules directly from their syntax.

Three paired TypeScript runs after warm-up compiled the fixed self-hosting workload with checks. The focused changes reduced the median from 17.635 s to 15.562 s with the same bundle. TypeScript 6 took 8.023 s on the same sources in those runs.

Six paired fresh native processes after warm-up compiled the same sources with checks, with four Go workers and byte-identical output. Median peak RSS fell from 465.3 MiB to 364.9 MiB. Median wall time changed from 2.108 s to 2.075 s, within the variation seen across individual runs. The median of three instrumented baseline builds attributed 1.317 s to module checking. The longest chain of explicit runtime dependencies contained 0.579 s of checker time. This chain omits dependency discovery through type-only imports and type queries.

After the result-retention change, a separate six-run series measured 2.087 s before and 1.969 s after overlapping ambient declaration and built-in scope preparation with graph discovery. This reduced the checked wall time by 5.7% in that series. A single-worker build still prepares declarations on the analysis path.

Checking class members one at a time was also tested. On the frozen compiler sources, that variant took 17.047 s against a 16.267 s control median, so class member tables still use the existing complete lookup. A prototype that seeded runtime declaration tables across checkers measured 16.247 s against a 16.451 s control in a separate series. The branch keeps the existing runtime declaration setup.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
