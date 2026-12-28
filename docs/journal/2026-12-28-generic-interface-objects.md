# Generic interfaces as object arguments

## Diagnosis

The checked compiler build failed in `declarationResolver.ts` when the Go
checker passed `ResolveTopLevelDeclarationOptions<T>` into a function
expecting the project context and an optional dependency set. All three
bootstrap paths had already reached the same fixed point. Comparing
generated code alone would have missed the error.

The six-line `object-assignment/generic.vx` reproduction made it possible
to test each part separately. Replacing the intersection with plain
`object` still produced MYL2008. Keeping only the optional fields also
failed. The Go checker retained the generic interface spelling in
`Options<T>` while reducing the base context to `object`.

## Correction and evidence

Use the resolved interface declaration for object compatibility. When
checking against a literal object shape, specialize the interface and
compare its inherited and local fields through the existing guarded
field comparison. This keeps required fields and type arguments visible.

The shared positive case first failed only in Go. Both CLIs now print
`object 1`. The negative bundle checks a missing required field and
`item: number` against `item: string`. Both backends reject both calls
with MYL2008. TypeScript 5.9.3 in strict mode accepted the positive file
and issued TS2345 for the two negative calls. The official check used
separate modules to avoid merging the two samples' global declarations.

Rebuild the binary selected by `VEXA_GO` before running the shared fixtures.
A run pointing at the previous binary reproduced the old error even
though the newly built executable passed the example directly.
The final run of `pnpm self-host:ci` with the native Go and independent
esbuild seeds had zero diagnostics and identical checked compiler bundles.
The fixed point for the combined changes was
`435c1c8eacdf66de2dde58309b37499d10152035d3141d29b59a2efdb6974359`.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
