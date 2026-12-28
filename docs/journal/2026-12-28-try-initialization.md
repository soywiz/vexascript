# Initialization on the successful path through try

## Failure in a compiler build

The local source cache used in structural definition requests reads a
token list from a weak map. A cache miss enters a try block, assigns
the tokenizer result and returns early from the catch on malformed
input. Both implementations rejected use of the initialized array after
the guard. The TypeScript implementation also rejected inserting the
fresh tokens into the map inside the guard. All three transpilation
routes reached the same fixed point before either checker succeeded.

The direct assignments handled by the [nullable write pass](2026-12-28-nullable-writes.md)
did not include those in a try block. Moving the write outside the try
would lose the ability to handle a temporarily incomplete annotation.
A non-null assertion would hide the diagnostic in the compiler source
while leaving ordinary programs broken.

## Shared positive and negative checks

In `guarded-initialization/try.vx` the cache hit, successful load and
throwing load return different strings. A separate direct initialization
uses a catch that rethrows. Before the fix each backend emitted MYL2008
at all three reads. The first read showed undefined in the TypeScript
implementation and an optional array in Go. TypeScript 5.9.3 accepted
the complete file with strict checking.

Use the same scan for single direct assignments in a guard and after
a try. Descend into the try body when its catch always exits or the
only handler is finally. Visit the handlers before propagating facts
to the continuation. At the outer guard keep the alternate type for
the route that skipped initialization. Check the original binding in
the assignment scope, so a declaration inside try stays local.

The negative file covers a catch that continues after a failed load,
a shadowed local and a write that depends on a separate flag. TypeScript
5.9.3 reported TS2345 at lines 8, 19 and 26. The two VexaScript CLIs
reported MYL2008 on those arguments with identical ranges, exited 1
and left the requested output absent. On the positive file, direct
execution and both Node bundles printed `saved fresh fallback fresh`.
The bundles matched byte for byte.

Run the shared fixtures with the native executable selected by
`VEXA_GO`. The [structural navigation note](2026-12-28-structural-paths.md)
records the combined bootstrap and suite checks.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
