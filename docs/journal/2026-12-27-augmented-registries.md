# Check completion through a constructor registry

The two servers originally offered 36 and 46 names at `app.renderer.` in
`samples/pixi/html.vx`. TypeScript 6.0.3 offered 55. Loading the global
augmentations referenced by the package added seven names in Go. Keeping
base class namespace exports out of the instance removed three in TypeScript.
Comparing those lists alone would have stopped at 43 matching names.

The remaining twelve came from mapped types. An array holds constructors,
the key comes from a nested static literal, and the mapped value projects
an instance. Resolving each constructor by its unqualified name lost the
module that owned the array. Resolving an instance before testing the
discriminator also lost the static field. Follow the declaration's imports,
index the literal tags once and keep the selected instance available for
the next member access. A temporary Go counter on `classProjection`
recorded 5,390 reads of `extension` with the index disabled and 184 with
it enabled for one completion. Both paths touched 54 distinct class names.
Counting work distinguishes this change from filesystem cache effects.

The shared `channels` fixture checks an entry that only re-exports the
requested symbol, repeated references, a reopened namespace, an alias and
a direct union, and both named and inline imports. The last requests check
`current.film.duration` and overloaded methods. Checking the item kind and
the parameter hint command caught a method displayed as a field. Testing
a direct receiver as well as a union caught missing overloads in Hono and
Kysely. The sample comparison still shows differences in type labels,
including expanded aliases and generic listener signatures.

An inline declaration in the browser exposed a diagnostic that the
package fixture missed. The editor inserted `registry.film.duration` but
flagged `T[number]["info"]` in the mapped key alias. Keep the symbolic
path for later substitution and check each subsequent index against the
parameter constraint. The negative fixture verifies that a typo in a
known nested property still reports the underlying record.

A package with both renderers declared in one file also hid an import
scope bug. Move the factory into a subdirectory and let the two branches
import the same class from sibling files. A relative path resolved against
the factory now points at the wrong directory. Retain the original scope
only when the declarations agree. Check the next dot too. This restored
completion on `renderer.hello`, `renderer.globalUniforms` and
`renderer.textureGC`. In the TypeScript server the same test exposed
optional interface members suggested solely through `implements`.
Keep contract lookup available for the missing-member quick fix.

Resolving every imported class query as an instance broke a constructor
diagnostic for `new URL(42)` when the global comes from a conditional
`typeof` declaration. Project the static property at the index access and
retain the constructor signature in the original query.

The first full Pixi completion exposed a cost in the TypeScript server.
Tracing inline constructor imports showed 20 walks of the same two modules
across two analyses. Resolve each relative path at its declaration, group
requests by the resolved module and give each statement only the bindings
it requested. The same trace now records four walks. Median time inside
constructor binding fell from 271 ms to 84 ms in three instrumented runs.
The regression test counts one visit for two registries and checks that
neither can see the other registry's class. It failed with two visits
before batching.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
