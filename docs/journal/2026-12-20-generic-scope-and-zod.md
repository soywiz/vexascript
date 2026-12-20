# Keep caller type arguments in scope and reuse instantiated parents

## Regression

Take a class `B` and an interface `Pair<A, B, C = A>`. In `Pair<B, number>`,
the first and third properties should retain the caller's `B`. The TypeScript
backend changed them to `number` by repeatedly substituting all the arguments
into each other. In Go, reading a generic class field resolved the parameter
to a string and looked that name up again in the class scope. An erroneous
assignment to a number could pass.

The first reproduction used an unconstrained function type parameter. Both
checkers were permissive about generic return values, so it did not clearly
distinguish the bugs. A concrete class exposed the scope collision. TypeScript
6.0.3 accepted eight valid variants and rejected the corresponding eight
invalid assignments. The shared cases cover explicit arguments, inherited
members, indexed access, default types and a constructor parameter property.

Computed types also needed simultaneous replacement. Replacing `A` with `B`
and then `B` with `number` captured the inserted argument again. A single pass
preserves identifiers inside string literals. The Go field path now uses
the existing class member projection, which carries the original scope.

## Zod

Removing the repeated substitution initially caused four diagnostics in
`samples/zod/main.vx`. An intersection with `{}` in the role type had been
simplified incidentally by substitution. The loose parser now uses the same
non-nullish intersection rule as the main resolver. A different experiment
appeared very fast with zero diagnostics but lost all the imported symbols.
Checking the resolved types of `user`, `parseUser` and the imported schemas
caught the regression.

On one edit the profiler recorded 2,037 interface collection calls for 323
distinct receiver labels. Each request for a different property instantiated
the same parents. Single-property queries now share substitutions and
resolved parents within one checker. Traversal state remains request-local.

Fourteen edits adding distinct constants to each sample reused all fourteen
external graphs. The table counts type rendering work across the edits.

| Sample | Before | After |
| --- | ---: | ---: |
| Zod main | 1,166,984 | 400,848 |
| Hono main | 338,786 | 270,956 |

## VS Code

VS Code ran the extension from `688e1a98`, the updated extension twice, and
the original again in four fresh profiles. Each session requested `parse`,
typed partial names, inserted and undid five different constants, and checked
two diagnostics and their removal. Medians in milliseconds follow. Startup
varied substantially across profiles. These are local observations.

| Zod main | Before | After |
| --- | ---: | ---: |
| First suggestion including activation | 1944.5 | 2010 |
| Repeated suggestion | 6.5 | 6 |
| Partial name | 46.5 | 38 |
| Suggestion after a separate edit | 142.5 | 104.5 |
| Local type error | 307.5 | 280.5 |
| Misspelled member | 312 | 282 |

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
