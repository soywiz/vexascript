# Contextual completions in the Go language server

The VS Code extension uses the TypeScript server. Passing the extension tests
alone missed broken completions in the standalone Go server. Replaying the
same requests over stdio against the repository root gave no `parse` entry in
`samples/zod/main.vx` and unrelated global suggestions in both Hono examples.

Zod's `pick` takes an intersection of a generic parameter and a constraint.
Losing the parameter left the call typed as `function`. Infer each intersection
component, preserving the existing priority for unions. Hono's handler gets its
type from an interface call signature on a property. The first overload takes
only a handler and the variadic overload can precede the fixed path-and-handler
signature. Select the matching fixed arity before analyzing a trailing arrow
when the ordinary signature lookup has no return type. This is a limited
fallback and does not resolve every overload with the same arity.

Restoring the receiver alone left methods displayed as function-valued
properties. The shared protocol fixture checks method insertion, parameters
and the owner of the method. Moving the schema to another file then exposed
that the server looked up the interface in the caller's file. Use the
receiver's declaration scope and render method signatures from the declaration.

CPU profiling showed repeated expansion of the mapped type's source for
`keyof T` and `T[K]`. Reuse an already available record for keys, source
locations and field modifiers. A mapping whose value indexes a different
source still needs an independent lookup. Avoid expanding the entire return
type of each method just to render a completion list.

Four fresh Go processes per revision and sample, alternating revisions,
gave the following median request durations in milliseconds. Each new
process returned the expected member and no diagnostics. The baseline
`bb43352b` missed the requested member in all runs.

| Sample | Before | After |
| --- | ---: | ---: |
| zod/main | 1576.5 | 825 |
| hono/main | 120.5 | 106.5 |
| hono/server | 138 | 133 |

The full Zod lists still differ. The Go server includes `_zod` and displays
`~standard` without the quotes shown in the TypeScript server. Keep the
real-package checks alongside the small protocol cases.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
