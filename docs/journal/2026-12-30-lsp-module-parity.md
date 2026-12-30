# LSP module parity and explicit any diagnostics

## Findings

The directory test allowed TypeScript handlers and caches to accumulate in serverCore while Go kept unrelated document reports and token builders in timings. Seven TypeScript maps mixed version checks, URI prefix scans and independent invalidation. An asynchronous request could finish after a dependency changed even with no change in the consumer's version. Both servers now group results by document. The TypeScript handlers retain the entry they started with across awaits, so an invalidation can detach the entry as a whole. Full and range semantic tokens use a single handler per language. The TypeScript workspace report also owns its member diagnostics, removing a second cache for the same work.

The transport boundary accounts for the two remaining LSP filenames. The browser has a worker entry point and uses library message framing. Go owns its stdio framing. The layering test compares all other LSP source filenames and checks the corresponding editor diagnostics, deferred actions and type references modules. Across the two source trees the number of matching paths excluding tests and declaration files increased from 119 to 127. File pairing alone cannot prove behavioral parity.

## Regressions and evidence

- A delayed configuration response reversed newer editor settings in TypeScript. The test resolves two requests in reverse order. Both servers now apply only the latest request and normalize the same defaults on initialization and subsequent updates.
- The workspace installer accepted empty strings in TypeScript. Rejecting invalid targets in the command handler keeps the injected installer and the diagnostics refresh idle, as in Go.
- Both servers used the first substring matching `any`. A shared transcript even expected the warning on the name in `val many: any = 1`. Comparing the backends alone missed the bug. The corrected transcript requires columns 10 through 13 (zero-based, end exclusive). It includes a negative case with a comment, strings, property keys, a value named `any` and an identifier ending in those letters. It also checks two distinct explicit type sites, including a generic argument. The diagnostic uses the same annotation traversal as type navigation. TypeScript tokenizes the relevant source spans and Go uses the program's token buffer.
- The first timing factory passed tsc and produced identical unchecked bundles. The VexaScript TypeScript checker lost the type of the imported factory's inferred return type and the results of optional cache assignments. The checked bootstrap caught 16 diagnostics. Named timing and request types, a full report with a required result ID, and explicit promise values allowed both checkers to verify the compiler with zero diagnostics.
- The compiler source parser test also reads the test files themselves. A local definite assignment assertion in the deferred configuration test failed that scan even though the checked compiler bundle passed. Declaring the resolver as optional kept the test within supported syntax.
- The first standalone worker build used only extension-based esbuild loaders. This left the runtime declaration import with the `?text` suffix unresolved at runtime. Using the project's textModulePlugin and browser declaration aliases removed the extra MYL1002 in Chrome.

## Verification

Run the shared CLI tests with VEXA_GO pointing to a fresh native CLI. The lsp-unused-imports, lsp-call-actions and lsp-cross-file-diagnostic-corpus transcripts exercise the warning and its interaction with other diagnostics. The serverCore tests cover cached tokens, report reuse, invalidation and configuration responses.

The bundled extension in two temporary VS Code profiles and a Chrome worker produced the same two warning ranges. Both editor profiles cleared the warnings after an unsaved edit and restored them after reverting the edit. The worker also cleared them. Switching Go to TypeScript and back to Go in a separate temporary Pixi workspace preserved ten field references, five extension references and three operator references including declarations. Removing a field use and undoing the edit changed the field count from ten to nine and back in each run.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
