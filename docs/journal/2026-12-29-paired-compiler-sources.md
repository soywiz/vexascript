# Paired compiler sources

The TypeScript and Go implementations now have matching directories under `cli/` and `compiler/`. The [architecture map](../file.structure.md#comparing-the-two-implementations) links the two sides. Module names describe the same responsibility where possible. Private tests, browser integration, the independent bootstrap seed and Go methods spread across multiple source files still follow the needs of each implementation.

## What the directory comparison missed

The first directory check passed while the CLI and editor still arranged features differently. An entry point check then failed on `vexa-go/cli/cli.go`. Use both checks in `validation/layering.test.ts`. When extracting a feature, keep the implementation in the matching module and update callers directly. Empty counterparts and forwarding exports would have satisfied a filename check without making the code easier to compare.

The wider compiler boundary check also exposed an ambient-module re-export that loaded editor code statically. Its only consumer already loaded the module lazily. Importing the editor loader at that call site removed the extra module. The architecture map validator had skipped Go files and missed stale paths for package resolution. It now checks both extensions.

## Comparing behavior

- Both call hierarchy providers keep the AST node alongside the protocol item during a request. Previously TypeScript walked the whole program again for each caller. The shared `document-features/repeated-calls.input` case groups two calls from one function and a third from another.
- Both TypeScript formatter paths use the same named-import wrapping routine. The Go and TypeScript formatting suites continue to consume the same input and expected files.
- The native CLI and editor now share parsing, semantic analysis setup and error ranges. The shared `compiler/recovered.input` case exercises strict parsing and editor recovery. A recovered program must still report the unresolved name on the following line.
- A first checked-bundle probe under the system temporary directory could not resolve `compiler/vfs`. Moving the probe under the repository's `node_modules/`, as `scripts/selfHostCi.ts` does, let both checkers use the root project configuration. Keep compiler inputs inside the project and run generated compilers from the isolated directory.
- In a temporary VS Code workspace, switching Go → TypeScript → Go preserved all seven reference and rename locations. The installed universal VSIX gave the same results. The read-only hint checks monitor diagnostics when samples open. Hint counts differ by backend, so a clean diagnostics run alone cannot establish identical inference.
- For an isolated package check, prepare the sample project's dependencies before comparing stdout. In an empty staging directory the first launcher installed the dependencies and included npm's output. The second launcher then found a populated directory. Running the check again with both using the installed dependencies passed for the same tarballs. The package check compared eleven native archives and seven VSIX binaries with the builds on disk.
- The TypeScript, Go and independent esbuild bootstrap routes reached the same SHA-256 `b5c1415d63600af6f04e96c8878b12af2fa9bc35836c260019d3d6f2f0991aed`. Both checkers emitted the same bundle as the unchecked build with zero diagnostics.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5, VS Code 1.151.1.
