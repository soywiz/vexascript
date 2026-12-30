# Conditional array elements and comprehension branches

## Reproduction

The runtime cases in `testFixtures/parity/runtime/` cover block results, nested
conditions, alternative sources, async branches and initializer scopes. Run
the tests with a fresh `VEXA_GO` and both optimization targets. Run the
`conditional-array-linear` CLI case to compare the emitted file and execute it.

The first reproducer used `[for (x of [1, 2, 3]) if (x != 1) { x * 2 }]`.
Go asserted that the branch was an expression statement and panicked on a
block. A nested `else if` could silently produce `undefined`. An ordinary
single-expression filter passed, so it was a poor regression test.

## Why the branch belongs in the loop

TypeScript wrapped the body in a synchronous arrow. That appeared to work
for blocks until a selected branch contained `await`, which produced invalid
JavaScript. Both emitters now put the append operation at the end of each
selected branch, inside the loop. A failed filter never reaches an append.
The selected source is evaluated once outside the loop. The original
TypeScript lowering rewrote one comprehension node for both continuations
of the source expression. Both copies consequently iterated the last branch.

Testing variables alone missed default arguments and field initializers.
There is no surrounding statement at those sites. Use a scoped return block
there so the expression runs only when the initializer is evaluated.

## Output size and sparse arrays

The first working fix emitted the remaining array in both continuations.
Ten consecutive conditional elements reproduced exponential growth. The
input below generated 274,908 bytes before and 1,122 bytes after the change,
including the source map comment with the same output filename `many.mjs`.

```vexa
val a = [if (true) 0, if (true) 1, if (true) 2, if (true) 3, if (true) 4, if (true) 5, if (true) 6, if (true) 7, if (true) 8, if (true) 9]
console.log(a.join(","))
```

Finish each conditional element before processing the next element. A filter
selects a one-element array or an empty array. An explicit hole is a slot
in the final literal and must never become a temporary initializer. The old
TypeScript path produced an empty right-hand side for that temporary.
Comparing just the executed result also missed a name difference between
field and parameter scopes. Reset local temporary allocation in the same
places on both sides, reserving names referenced by the subtree.

## Filtered test runs

A run selecting only runtime fixtures created a CLI distribution during test
discovery. The skipped suite never ran its cleanup. Build that distribution
in the suite setup hook. A focused run with the pattern
`field and parameter initializers` now leaves the checkout clean.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
