# Parser modules, reusable tokens and circular imports

## Parser ownership

The old TypeScript parser mixed the cursor, error recovery and almost every
grammar rule in one class. The syntax trees now have 25 matching source paths.
TypeScript passes the parser to the grammar functions. Go uses a receiver.
The shared fixtures check the resulting trees in both language modes.

The token buffer looked like a natural place to split `>>` and `>>>`.
Replaying the same buffer showed that the next parser saw only the leftover
angle. The cursor now owns the unread suffix. A nested type argument ends at
its own closing angle even when a single lexer token covers several angles.
The regression tests reuse a buffer and check the end offset separately.

A first pass reused the variable statement test for primary parameters. That
hid `annotation JsName(val name: string)` in TypeScript mode. The declaration
index test exposed the lost node. The parameter rules distinguish `val name`
from a parameter named `val`. The class, extension and import rules also
share the decision about an ordinary identifier named `operator`.

## Cycles exposed by splitting the grammar

The initial executable smoke test ran inside the checkout. The CLI launcher
can delegate to source there. Run the generated compiler from a directory
without the source launcher and execute actual bundles as well.

Changing the entry module in a two-module cycle exposed two independent
problems. The TypeScript checker consumed an incomplete scope and lost the
array element type of an imported function. Waiting until traversal finished
was too late. Publishing the partial scope alone still failed if the import
that supplied the element type came after the cyclic dependency. Both bundle
modes now share scope registration and completion, and the binder reads the
declared function signature from its owner. The negative fixture expects
`MYL2004` on `Item` after a renamed import, so silently accepting unknown
members would fail the check.

Both static CommonJS emitters captured undefined functions when a dependency
read the importing module before it finished executing. Function assignments
now precede imports in modules with runtime dependencies. Variable and class
initializers retain their order. The first implementation left the Go entry
export list in source order. The Three.js and Question Kingdom bundles differed
only in their final export lists. Keep the names and assignments in the same
sections and compare the emitted module as well as running it.

## Reproduction

Run the shared parser fixtures, the declaration index test, and the CLI cases
matching `module-keywords` and `module-cycle` with `VEXA_GO` set to a fresh
binary. Use the strict self-host check to compare native, TypeScript and
independent bootstrap builds. File and function name counts measure source
organization. The executable and protocol tests measure behavior.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
