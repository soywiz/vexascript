# Following local re-exports through the editor and JavaScript output

## Reproduction

In a fresh workspace, open only `api.vx` from `testFixtures/parity/reexport-navigation`. Look for references to `twice` and `Point.bump`. The client imports through a named export and a star export. A second pair of files uses a different function named `twice`.

The reverse index already selected the forwarding chain. Checking only the import's direct target then discarded valid references. Go to Definition could reach the function while Rename missed both the explicit re-export and its consumer. On a larger probe with direct, named, star, aliased and unrelated imports, the two servers originally found six locations for `twice` and three for `bump`. After following declaration origins, both found eleven and eight respectively. A local alias retained its own spelling on rename.

## Checks that exposed separate failures

- Including the forwarding identifier in reference results did not make it a valid starting point. The identifier in `export { bump } from "./api"` has no local binding. Both servers now share their named re-export enumeration between candidate matching and cursor lookup. They resolve the original declaration for navigation and select the token under the cursor for rename preparation. Starting the VS Code rename on the forwarding line produced the same six edits as starting from a call.
- A direct `textDocument/rename` succeeded for a method call while VS Code reported “The element can't be renamed.” The client first calls `prepareRename`. Both servers rejected explicit, cascade and receiver-block extension calls at that step. Go also rejected the declaration. The shared transcript exercises preparation and an unsaved change before renaming. The existing extension-property and external-member restrictions remain in place.
- Go's checker originally lost the receiver when importing through a forwarding module. TypeScript recognized the method but generated a CommonJS export named `bump` while the importer required `Point$$bump$$void`. Running the result caught the failure. A checked build alone also missed the unchecked graph skipping VexaScript re-exports. Reversing the named and star exports revealed that an extension may have no ordinary top-level symbol type.
- Looking up emitted names in the merged declaration scope passed the simple cases. A module importing a method and forwarding a different function with the same spelling then emitted a nonexistent method from the second provider. Resolution now uses the source module and binding. Standalone builds collect forwarded declarations separately from local imports. Both module formats use the same named import logic in TypeScript.
- The checked example bundles both print `2`. Go puts the one-assignment primary constructor on one line and TypeScript uses multiple lines. The standalone forwarding module has a shared byte-exact JavaScript fixture.

## Validation

The Go checker reported MYL2019 during the checked bootstrap for a guard using `target?.name === local.name && target.filePath...`. An explicit null check keeps the lookup readable and avoids relying on the two checkers making the same inference. The architecture map test also requires every code path in backticks to start at the repository root.

Run the shared CLI cases matching `reexport-navigation` with both executables. They cover named and star forwarding in both orders, a same-name collision, standalone accessors, execution, unchecked bundling and LSP messages. Changing the public name in a forwarding statement is outside these cases.

Two temporary VS Code profiles exercised the bundled extension with Go and TypeScript. Both found the closed consumer and applied six edits across three files after adding a cascade and a receiver block. Both compilers ran both saved projects and printed `2`. On separate copies of the Pixi sample, a reference search from `utils.vx` with `html.vx` closed found five positions for `addTo`. Invoking the rename provider from the declaration, a receiver block and a cascade returned these same five positions. The editor reported no errors.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, pnpm 10.28.2, Go 1.27.5
