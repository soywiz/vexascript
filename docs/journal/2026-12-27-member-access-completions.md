# Check member visibility and the result of applying an edit

Comparing the Pixi renderer lists revealed eight private or protected names
in Go. Restricting the fix to union receivers would have missed a shared
regression. Both implementations offered a private field outside its class
and the recorded expectation included it. Member collection now uses the
same access check as diagnostics, with the declaring class and the cursor
scope. Test the owner, a subclass and an unrelated caller separately, plus
static members and constructor properties.

For Three.js the labels, types and order already matched. Only the snippet
on `[Symbol.iterator]` differed. Removing the snippet alone would still
leave the dot before a computed access. Use the original document to replace
the identifier including its suffix, drop the dot for ordinary access and
retain it for optional access. The temporary identifier used during parser
recovery must never affect edit ranges. Applying the edits to
`store.^^^first()` and `store?.^^^first()` verifies the resulting expressions.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
