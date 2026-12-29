# Native language server and compiler layout on macOS

## Starting point

On `main` at `821be781` the staged tree was `cc88390932b0b625707c565ef26495751bae4431`, matching the transferred Cloud state. The staged patch was already present. The layout now puts the TypeScript compiler and CLI together under `vexa-ts/` and the native packages under `vexa-go/`. The module, tool version, fixtures and build orchestration stay at the root. The root TypeScript configuration resolves existing bare imports under `vexa-ts/`. The esbuild seed and self-host source list need the same paths.

## Red underlines and declaration recovery

The editor benchmark deliberately shortens member names, inserts an invalid assignment and substitutes a missing member. Those edits can show underlines when the inlay hints arrive. In Drizzle, VS Code reported six hints and no errors on the original source. Substituting `users.vexaMissingMember` produced one MYL2004 on that identifier. Undo returned to six hints and zero errors. On macOS an undo command could complete before the extension host saw the updated buffer. The benchmark now focuses the editor and checks both text and dirty state before continuing.

A separate read-only pass requested hints and diagnostics in 64 sample files. Two real errors in the native server were visible on unchanged imports, `render` in Preact and `initTRPC` in tRPC. Both were MYL2020. Tracing the declaration parser showed that it stopped before later exports on an exported import alias, an assertion signature in an object type, or a generic `typeof` expression. The parser now handles these in declaration files. `TestPackageDeclarationsKeepFollowingExports` isolates the three cases. This does not add VexaScript syntax.

Reading more of the Node declarations exposed 13 errors in the checked compiler build. Generic defaults were lost in `InstanceType` and function type queries. An ambient method call also checked only its first overload. An explicitly typed HTTP response passed after fixing these, yet four errors remained for `writeHead` inside callbacks. Looking up the owner again from the receiver name failed for `InstanceType<Response> & { req: InstanceType<Request> }`. The method projection already knows the declaring class, so it now keeps that identity through the call check. `TestAmbientOverloadsAndGenericDefaults` exercises both receiver forms. An invalid numeric argument still produces a diagnostic.

Run the read-only editor check in [the extension harness](../../plugins/vscode/README.md) with `VEXA_HINTS_ONLY=1`. It observes diagnostic events as well as the final result. An empty hint list was valid for the TypeScript server on WaterSurfaceAnimation. The harness therefore waits for document symbols before requesting hints.

## Hot paths and invalidation

- A direct Pixi highlight took 5,061 ms while the other sampled providers took only a few milliseconds. Profiling led to contextual field resolution on unrelated object keys. Comparing decoded names before resolving the field reduced the same highlight to below one millisecond. The regression checks lookup counts and keeps dot, bracket and computed references.
- Drizzle signature help repeatedly opened runtime JavaScript while looking for a constructor. A declarations-only reproducer missed this. Testing with a real runtime entry revealed that checking only imported functions also missed callable constants. The lookup now uses the bound value declaration. `TestSignatureHelpReusesImportedFunction` checks both forms without probing the runtime.
- For Zod, a temporary Go overlay narrowed mapped-key remapping. Alternating runs still took roughly 58–63 ms per edit. That experiment was discarded. Alias and conditional type resolution remain expensive here.
- A watched document reuses its dependency state only when the import source spans match. The document is parsed once. Tests change imports 40 times, remap a watched configuration, and edit and close open dependencies in both watcher modes. Cyclic dependencies cannot reuse stale root declarations. Editor lookup caches stop admitting misses at 256 entries and continue admitting hits. The regression sends 512 distinct misspellings.
- The initial inherited extension fix for Pixi caused an inherited setter to override a real property. The shared `inherited-extension` fixture checks that the real property wins and an inherited method is still available. Question Kingdom also exposed an unresolved mixin being treated as a closed declaration. The missing-member check now requires a sufficiently known shape and respects open indexes.

## Local verification pitfalls

macOS resolves the temporary directory through `/private`. The parity comparison initially had 1,246 failures because expected paths used the symlink and the executables printed canonical paths. Canonicalizing both the fixture directory and the temporary-directory placeholder fixed the mismatch. The same fixtures run on both CLIs.

An initial Eleventy development build served a partial embed script during the first watch rebuild. The browser reported an invalid token and the served script was shorter than the generated file. Serving the development passthrough assets directly restored the playground. Browser validation covered the workers, declarations, Run output and canvas. The website build, type check and both Vite sample builds also passed.

An intermediate package comparison found that the host build on disk had changed after the tarball was created. The archived and VSIX binaries matched each other. Rebuilding the full set and verifying against the on-disk targets caught the discrepancy without bypassing the byte checks. Running two suites alongside the cross-build and the bootstrap also caused unrelated 30-second timeouts in the MCP and decorator fixtures. Keep that load out of editor benchmarks.

## Packaging and self-hosting

- The three independent bootstrap paths reached SHA-256 `3612011eede0ac7d260fb95dfbbc81ffdffb3ff8eb36a9e485a892347e32135f`. Both checkers reported zero errors. The first native bundle and the checked and unchecked outputs matched byte for byte. Each generated compiler ran the smoke sample and produced the expected Monaco syntax.
- Built 11 native npm targets and the seven desktop binaries for the universal VSIX. Compared their contents with `scripts/checkPackages.sh`, verified the checksums, and installed the VSIX in a temporary profile. A temporary loopback registry serving only these scoped packages let npm select just darwin-arm64 from the root tarball with lifecycle scripts disabled. Both launchers returned 0.14.0 and ran the smoke sample with identical output.
- VS Code loaded the installed extension directory. Switching Go → TypeScript → Go in one window preserved seven reference and rename locations, definition, hover, completion, symbols and formatting. A separate copy without the native directory correctly started the TypeScript server. This covers startup failure. A crash after a successful spawn is outside that fallback.
- The four workflow files passed actionlint locally. Only the macOS arm64 host ran natively. Hosted Actions, public registry resolution and publishing were outside this local verification.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — Apple M1 Max, Darwin 27.2.0 arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5, VS Code 1.151.1 and VSCE 4.1.1.
