# Explicit generic calls and Hono edit latency

## Reproduction

A string overload returning a number can coexist with a generic identity
implementation. Calling `pick<string>("hello")` selected the string overload
in both backends. Checked builds rejected a valid string assignment, while
transpile-only builds silently printed the wrong value. A second example with
two generic implementations showed that filtering by the number of type
parameters alone still emitted the first implementation. Dispatch must match
the substituted argument types and preserve the original emitted name.

Named interface methods had the same selection problem. The first anonymous
generic call signature following a semicolon also sent both lexers into JSX
mode. The shared fixtures include these forms, invalid explicit arguments and
the diagnostic for too many type arguments.

## Why the editor was slow

A CPU profile of Hono after edits pointed to generic inference. The checker
constructed provisional overloads before ranking the entire list, sometimes
twice for literal arguments. Checking the preliminary signature could reject
valid explicit arguments. Checked calls now build the candidates once,
preserve their original declaration indices and skip scoring when only one
signature accepts the number of arguments.

That change alone reduced average analysis time from 205 to 159 ms in the
local profile. Constraint checking still dominated. Reconstructing type
arguments from parameter and return types also lost unused parameters.
For example, the TypeScript implementation accepted `marker<number>()` for
`function marker<T extends string>(): number`. Go rejected it. The checker
now retains the actual substitution map for each constrained instantiation
and only falls back to structural inference for signatures created elsewhere.

## Measurements

The in-process Hono main session saw 14 distinct edits adding a constant.
Both runs used 14 cached external graphs and zero new import resolutions.
Mean analysis time dropped from 205 to 79 ms. Type comparisons fell from
404,922 to 49,336 and type rendering work from 1,293,992 to 338,786.

VS Code 1.151.1 ran the extension built from `e6539cd0` and the updated
extension in separate temporary profiles. Each run opened both Hono files,
checked completion at `req.param`, inserted five different constants at the
end of each file and undid each edit. The table shows median completion
latency in milliseconds. An intentional type error and a missing member
both appeared and cleared in each sample.

| File | After edit before | After edit now | Repeat before | Repeat now |
| --- | ---: | ---: | ---: | ---: |
| main.vx | 250 | 140 | 4 | 5.5 |
| server.vx | 472 | 178 | 5 | 4 |

Single runs with a trailing comment were more variable. These timings describe
one machine. Tests assert selected signatures, diagnostic and runtime output,
and a bound on type rendering work.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
