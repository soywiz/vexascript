# Named arguments across module boundaries

## Reproduction and fault isolation

An imported generic class with a string followed by a number exposed a runtime
ordering bug. The test passes `count` before `title` through an alias, both with
and without `new`, and in an explicit base invocation. Go produced
`order order order` where TypeScript produced `21 22 23`. The untyped build
reproduced the same failure. The generated JavaScript contained
`super(21, "order")`. Changing generic inference could not fix the emitted
order. The emitter had stopped at the local import binding.

An additional subclass without its own constructor exposed the same ordering
problem on both backends. Checking only primary declarations misses that
forwarding case. Both emitters now follow constructor ownership while resolving
named arguments. Go uses the binding's declaring scope when editor scope
tracking is disabled. Its inlay provider shares that lookup. TypeScript keeps
callable declarations in the runtime seed and obtains names on demand. A
resolved function type takes precedence for a local binding shadowing an alias.

Two modules exporting `describe` in different parameter orders also caused
TypeScript to emit a call to a nonexistent mangled function. Renaming the
import preserved the collision because overloads were still grouped by the
original spelling. The project graph now retains function origins and filters
each local overload set by its owning file. The fixture also imports a real
overload set alongside an unrelated function of the same name.

## Editor checks

A successful bundle hid a separate error. In a temporary VS Code extension
host the TypeScript server reported that `new Child(...)` expected zero
arguments. Both servers returned `new Child()` for signature help. The
TypeScript editor had looked up the whole spelling `Box<number>` in a map
keyed by `Box`. Go read only the direct constructor. The shared LSP case now
requires a clean diagnostic list, parameter index 1 and the specialized
signature `new Child(title: string, count: number)`.

The unused-import provider in TypeScript built a regular expression for each
combination of imported name and identifier. A word boundary split
`format$Model` and counted `format` as used. Both providers now compare whole
identifier parts. The shared transcript covers the false match. During live
editing, the warning disappeared when a use was inserted and returned after
the edit was undone on Go, TypeScript and Go again.

## Verification and follow-up

The new cases run through `testFixtures/parity/cases.json` in checked and
transpile-only bundle modes and through the LSP. Both servers produced 24
inlay hints for Pixi, 6 for Drizzle and 32 for Zod in VS Code. Both offered
`roundRect` and the imported extension `addTo`. The Pixi edits produced one
diagnostic each for an unknown cascade member and a member access on `void`.
The Chrome worker exercised eight signature requests and the browser compiler
executed a reversed inherited constructor call.

The first strict bootstrap reached a fixed point, yet the TypeScript backend
reported five diagnostics checking the compiler itself. The native checker
and ordinary TypeScript compiler accepted both constructs. Retaining the
narrowed parameter as a value and checking the nullable match result before
iteration made both refinements explicit. The final strict run produced the
same first bundle and fixed point on the TypeScript, Go and esbuild routes,
with zero diagnostics from both checkers.

Nine more analysis modules now share paths, up from 228 to 237 matching
production and support file paths overall. Counting function and method names
case-insensitively within each pair gave 385 matches, up from 373. This
inventory excludes tests and declaration files. The shared fixtures check
behavior independently. Remaining analysis differences include runtime
members, signature lookup, completion and project indexing.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
