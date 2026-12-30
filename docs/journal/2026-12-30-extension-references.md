# Finding references to imported extensions

## Reproduction

Open the repository root in an Extension Development Host. Open only
`samples/pixi/utils.vx`. Select the five characters of `addTo` on line 10,
leaving the active end at column 20, and run Find All References.
The Go server originally returned an empty list. Moving the cursor into
the word and opening `html.vx` left the result unchanged. TypeScript
reported the declaration, import and two receiver-block calls but missed
the cascade on line 47.

Going to the definition from each of the three calls worked. Looking for
another declaration by name would risk including a different receiver.
Starting the search on a bare call revealed that TypeScript treated the
receiver block itself as a declaration. Its local reference list contained
only that block and one use. Go had the source of the implicit binding,
but the ordinary top-level lookup could not start a search on the extension.

## Resolution

Use the extension selected by analysis and keep its declaration location.
Match named imports against the resolved source file before loading the
dependencies of a candidate. The TypeScript project index had the source
and parsed identifiers for the closed importer. Its lightweight session
had no resolved extension uses. Loading the selected imports recovered
both bare calls and the cascade. Go can defer checking a parsed file until
the same import check succeeds. Keep parse-only editor snapshots intact.

With declarations enabled, both servers include the named import. With
declarations disabled, only the three calls remain. Two earlier property
fixtures had omitted the import even with declarations enabled. They now
require its exact range alongside the declaration and the original use.

The cascade assignment to `position` exercises a different owner. The
checker selects the inherited Pixi property on `Text`, while the receiver
blocks select the `Container.position` extension. Both definitions were
correct, but TypeScript's reference lookup stopped at the leaf class.
Following the loaded declaration hierarchy restores the base property
and the cascade without including the two extension assignments.

An early return in the import generator passed TypeScript checking but
triggered MYL2014 in the checked VexaScript bootstrap. Filtering type-only
statements in the outer loop avoids that unsupported return.

## Regression checks

The shared `lsp-extension-references` transcript checks the end of the
declaration, a closed importer, a new unsaved pipeline call, closing the
draft, a shadowing parameter, a type-only import, two receivers with
same-named methods, and an inherited property. The in-process editor
test also checks the two receiver types with imported declarations loaded.

To repeat the editor check, start on Go, switch to TypeScript, then switch
back to Go. The References view should show five results in two files.
The locations are `utils.vx:10` and `html.vx:2,27,34,47`. Add a second
`..addTo(stage)` below line 47 without saving. The sixth result should
appear immediately after the document change and disappear on revert.

The development host and a separate installation of the universal VSIX
both passed this sequence. In the installed extension, the first lookup
on the selection took 284 ms in Go with the importer closed. After opening
the importer the first requests following server switches took 585 ms in
TypeScript and 353 ms in Go. These are individual observations under load.
All seventeen stdio checks returned the same source locations across
servers. Looking up the native Pixi `position` property still took 5.4 s
in Go over stdio with the repository root open. A native property has
no extension import to filter on. The semantic scan of other projects
containing that spelling is a separate performance concern.

The first installed-extension harness used a shell variable that was
missing inside the extension host. Checking the installed extension path
relative to the harness directory instead verified that the two language
servers ran from the VSIX in the temporary extensions directory.

The TypeScript, Go and esbuild routes reached the same fixed point
`7c2fede000a3e912402158a88c3ec6cbec0326c7946b827026e85245b7ddeade`.
Both checkers reported zero diagnostics. The first native bundle matched
the TypeScript output byte for byte.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0 and Go 1.27.5.
