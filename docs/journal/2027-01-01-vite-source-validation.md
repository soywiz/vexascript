# Checking the Vite adapter with both VexaScript compilers

The Vite sample builds passed at `de87432`. Importing the adapter itself
from a VexaScript entry exposed a gap outside the compiler CLI's normal
bootstrap graph. TypeScript's VexaScript checker reported errors in the
adapter and the Go checker missed an invalid object assignment in a reduced
case.

A relative type-only import now falls back to the existing declaration
resolver after source lookup fails. The compiler can read an imported
`./contracts.public` from `contracts.public.d.ts`. Editor dependency tracking
includes the paths examined during fallback, so a newly added declaration
can invalidate a previous lookup. TypeScript's VexaScript checker also
accepts `undefined` when `void` is expected, including within a promise.

The first Go fix widened the rules for comparing all object literals against
local interfaces declared in `.d.ts`. That also affected calls such as
`spawn` with a literal `stdio` option. Go's call checker already has a separate
validation path for contextual arguments. The fix now applies to variable
initializers when their fields and the local declaration are available.

The shared `local-contracts` case executes a plugin factory using local
declarations and a `Promise<void>` queue. `local-contracts-invalid` checks
that assigning `data: 42` to an imported `data: string` field produces the
same errors from both CLIs.

The adapter produced the same JavaScript from both compilers, with checks
enabled and in transpile-only mode. Both checked builds completed with zero
diagnostics.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6.2 Sol
- Environment — Linux x64 Cloud, Node 24.22.3, Go 1.25.5 and pnpm 10.25.0
