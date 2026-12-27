# Receiver imports and completion edits across module boundaries

## From Pixi to a two-file repro

Go reported `position` as unused in `samples/pixi/html.vx`. A bare assignment
in a receiver block binds to an implicit setter and never creates a member
expression. Counting matching spellings would also have hidden genuinely
unused imports when a local shadows the property. The shared read, write and
shadow fixtures check the resolved binding. Running the shadow case revealed
that the TypeScript checker overwrote locals already recorded by the binder.

A successful bundle hid a second failure. Compiling a helper and its consumer
independently with `vexa build`, then running the emitted ESM in Node, exposed
missing imports and an unexported setter. The standalone TypeScript build
needs local declarations even though module graph analysis supplies them for
bundles. Go now retains imported extensions in the analysis result for both
emitters. The explicit-export fixture prints `12 6` with both CLIs.

## Check more than the completion list

Kysely exposed a type argument from the caller that was being reinterpreted
in a package base class. Keeping every parent expression unresolved restored
its labels but made a Drizzle lookup that usually took a fraction of a second
run for over 40 seconds. A stack sample showed repeated mapped type expansion.
Preserve caller bindings for named arguments and materialize structural package
types. Reuse each class specialization within a request. Bound recursive
display expansion and retain named subtrees when expansion becomes too large.
A mapped record also needs declaration order even when its `keyof` union is
printed in sorted order.

Testing only the list at `table.` missed a failure after typing `$ex`. Check
the range, snippet and resulting document in a real editor. A supplementary
Unicode character before the cursor and a suffix after it cover both ends
of the UTF-16 edit. VS Code accepted the snippet, while Monaco inserted the
right text and then raised `command 'undefined' not found`. The Monaco adapter
needs to map the LSP command name to `id` and retain its arguments. Include
page errors in browser checks even when the visible result is correct.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
