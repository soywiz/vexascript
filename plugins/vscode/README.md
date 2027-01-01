# VexaScript VS Code Extension

This extension wires VS Code `.vx` files to the VexaScript language server.

## How it works

- Registers language id `vexa` for `*.vx`.
- Adds syntax highlighting for `.vx` via TextMate grammar (`source.vexa`).
- Adds a custom language icon for `.vx` without replacing the active file icon theme.
- Provides schema-backed completion, hover descriptions, validation, and go-to-definition from configuration keys to their `vexascript.json` schema entries.
- Starts the bundled Go language server by default on Linux, macOS and Windows.
- Set `"vexa.lsp.backend": "typescript"` in VS Code settings to switch servers
  without reloading the window. Set it back to `"go"` to use the native server.
- If the native executable is unavailable or cannot launch, the extension uses
  the bundled TypeScript server with VS Code's Node runtime. Check **Output →
  VexaScript LSP** for the selected server and any launch error.
- Uses stdio transport via `vscode-languageclient`.
- Exposes LSP editor features including:
  - diagnostics
  - completion
  - hover
  - go-to-definition
  - rename symbol
  - formatting, including selected ranges

## Debug a VexaScript program

Use the built-in Node.js debugger. In a project with `"type": "module"` and
an entry file importing `./lib/math.vx`, build a single JavaScript bundle
and its map from the workspace root.

```sh
mkdir -p out
vexa bundle main.vx --platform node --source-map --out out/main.js
```

`vexa build main.vx --bundle` and configured directory builds also accept
`--source-map`. The map embeds the original `.vx` sources. Omit the option
when distributing a bundle that must keep its source private.

To keep modules separate, build each file with its own map.

```sh
mkdir -p out/lib
vexa build lib/math.vx --out out/lib/math.js
vexa build main.vx --out out/main.js
```

Save this configuration as `.vscode/launch.json`.

```json
{
  "version": "0.2.0",
  "configurations": [
    {
      "name": "Debug VexaScript",
      "type": "node",
      "request": "launch",
      "program": "${workspaceFolder}/out/main.js",
      "outFiles": ["${workspaceFolder}/out/**/*.js"],
      "sourceMaps": true,
      "runtimeArgs": ["--enable-source-maps"],
      "skipFiles": ["<node_internals>/**"]
    }
  ]
}
```

Use **F9** on an executable line in the original `.vx` file, then **F5**.
Step into a call with **F11**, step over with **F10**, or step out with
**Shift+F11**. Rebuild after editing and keep the adjacent `.js.map` files.
Locations identify statement lines. External JavaScript and TypeScript
dependencies are outside the VexaScript bundle map.

## Run and debug tests

Open the **Testing** view in a trusted, local workspace. The extension
discovers saved `*.test.vx` files, skipping `node_modules`, `dist` and
`.git`. Each item runs a whole file. Select **Run Test** or **Debug Test**
to compile it with the active bundled compiler. The test process needs
`node` on PATH. The extension removes temporary modules after each run.

For line coverage, select **Run with Coverage** in a VS Code version
with coverage support. The profile uses Node's LCOV reporter and source
maps. Node 24 was used to verify this workflow.

To inspect a test module outside VS Code, compile it beside the test
file and run Node with source maps enabled.

```sh
vexa test sum.test.vx --compile-out sum.mjs
node --enable-source-maps sum.mjs
```

## Local development

Build from a checkout with Go 1.24 or newer and the root pnpm dependencies installed.
Local bundles include the host binary. Use `pnpm run bundle-js` for a TypeScript-only
development bundle. CI includes all supported VS Code targets in the release VSIX.

1. From `plugins/vscode`, install extension dependencies:

```bash
pnpm run setup
```

2. Build the compiler/LSP bundle:

```bash
pnpm run bundle-extension
```

3. Launch VS Code with the extension in development mode:

```bash
pnpm run launch
```

To create a `.vsix` package you can send/install:

```bash
pnpm run package
```

This writes `vexascript.vsix` in `plugins/vscode`.
The packaging command uses `vsce --no-dependencies` because the extension dependencies are installed with PNPM and `vsce`'s default npm dependency scan can fail on PNPM's layout.
The extension package bundles the VS Code client entrypoint into `dist/extension.js`, so the generated `.vsix` includes the `vscode-languageclient` runtime even though `vsce` is invoked with `--no-dependencies`.
The extension manifest now declares the repository and uses an explicit `files` allowlist, so `vsce` packages only the runtime assets we ship.
`setup` is intentionally separate from `launch` and `package`, so packaging does not force a reinstall every time.

From the repo root, the wrapper commands still work:

```bash
pnpm run vscodeext:install
pnpm run vscodeext:bundle
pnpm run vscodeext:launch
pnpm run vscodeext:package
```

4. Open any `.vx` file. It should be recognized as `vexa` and show parse/tokenizer diagnostics while editing.

The `.vx` icon is contributed by the language itself and does not require selecting a separate icon theme.

Alternative debug flow:

- Open `plugins/vscode` in VS Code.
- Run `F5` with the `Run VexaScript Extension` launch config (`plugins/vscode/.vscode/launch.json`).

To test VexaScript breakpoints, async stepping, module navigation, stack
frames and local variables from the repository root, build the extension
and use the desktop VS Code executable. Each backend runs once with
separate modules and once with a single bundle. Each run has its own
temporary workspace and profile. Omit `VEXA_DEBUG_VSCODE`
to check the Node stack traces alone.

```sh
VEXA_DEBUG_VSCODE="/Applications/Visual Studio Code.app/Contents/MacOS/Code" \
VEXA_GO="$PWD/vexa-go/dist/darwin-arm64/vexa" \
node --import tsx --import ./scripts/registerTextModuleLoader.cjs --test validation/debugger.test.ts
```

## Test completions and diagnostics in VS Code

From the repository root, install the project and sample dependencies as for
the normal test suite. Use a fresh VS Code profile with auto-save disabled.
The following commands run the development extension in the desktop
extension host on Linux or macOS.

```sh
pnpm --dir plugins/vscode install --frozen-lockfile --ignore-scripts
PATH="$PWD/node_modules/.bin:$PATH" pnpm --dir plugins/vscode bundle-extension
profile=$(mktemp -d)
VEXA_EXPECT_BACKEND=go VEXA_EDITOR_REPORT="$profile/measurements.json" code --new-window --wait \
  --user-data-dir="$profile/user" --extensions-dir="$profile/extensions" \
  --disable-extensions --skip-welcome --skip-release-notes \
  --extensionDevelopmentPath="$PWD/plugins/vscode" \
  --extensionTestsPath="$PWD/plugins/vscode/scripts/samplePerformance.cjs" "$PWD"
```

The report records the running backend. Set `VEXA_EXPECT_BACKEND` to make a
fallback fail the test. For a TypeScript run, use a second clean profile with
`"vexa.lsp.backend": "typescript"` in `User/settings.json` and set
`VEXA_EXPECT_BACKEND=typescript`.

The test opens eight files across Hono, Drizzle, Kysely, Effect, Zod, PixiJS
and Three.js. It checks the expected suggestion, repeats the request six times,
and tries up to three distinct prefixes of the member name (e.g. `p`, `pa`,
`par` for `parse`). It also introduces a type mismatch
and an invalid member access separately, checks each diagnostic, undoes the
edit and waits for diagnostics to clear. It never saves the edits.

Set `VEXA_HINTS_ONLY=1` on the same command to request annotations without
editing. This also covers Preact, tRPC and two Question Kingdom scripts.
The report records the first request time, hint count, labels, kinds and
positions. Run once per backend and compare the `annotations` arrays. The test
fails on an empty first response, changes between consecutive requests or an
error diagnostic while hints load. Use `VEXA_SAMPLE=preact/html` to check one file.

The JSON report records milliseconds as observed by the extension host.
`ready` includes opening the file and waiting for the first correct suggestion.
The first file also includes extension activation. `repeated` measures warm
requests and `typed` includes applying a member prefix edit. `afterEdit` measures
completion after appending an unrelated comment to the file, so a cached
list for that member cannot answer it. `local` and `typo` record time
to show and clear diagnostics. Compare runs with the same sample order,
workspace root, extension settings and machine load.

To check switching without reloading the window, copy the shared quoted-field
fixture into a fresh workspace. This test changes only that copy's settings.
It checks definition, hover, completion, symbols, formatting, inlay hints
and all seven reference and rename locations on Go, TypeScript and Go again.
It disables type hints before each switch, checks that the next server starts
with only parameter hints and re-enables types to compare all annotations.

```sh
profile=$(mktemp -d)
cp -R testFixtures/parity/quoted-fields "$profile/fields"
VEXA_SWITCH_WORKSPACE="$profile/fields" VEXA_EDITOR_REPORT="$profile/switch.json" code --new-window --wait \
  --user-data-dir="$profile/user" --extensions-dir="$profile/extensions" \
  --disable-extensions --skip-welcome --skip-release-notes \
  --extensionDevelopmentPath="$PWD/plugins/vscode" \
  --extensionTestsPath="$PWD/plugins/vscode/scripts/backendSwitch.cjs" "$profile/fields"
```

### Compare with VS Code's built-in TypeScript extension

Build the extension as above. From the repository root, prepare two temporary
workspaces and run one extension host per language. The script links the same
installed packages into both workspaces. It writes identical sources and
compiler options for Hono, Drizzle, Kysely, Effect and Zod. The Zod copies
use `function`, `const` and extensionless imports. The original files stay
untouched. Each test checks the language ID, active provider, expected
suggestion and diagnostic transitions.

```sh
for project in hono drizzle kysely effect zod; do
  pnpm --dir "samples/$project" install --frozen-lockfile --ignore-scripts
done
pair=$(node plugins/vscode/scripts/sampleComparison.cjs)
for ext in ts vx; do
  profile="$pair/profile-$ext"
  mkdir -p "$profile/User"
  echo '{"editor.wordBasedSuggestions":"off","editor.quickSuggestions":false,"files.autoSave":"off"}' > "$profile/User/settings.json"
  VEXA_COMPARE="$ext" VEXA_EDITOR_REPORT="$pair/$ext.json" code --new-window --wait \
    --user-data-dir="$profile" --extensions-dir="$profile/extensions" \
    --disable-extensions --skip-welcome --skip-release-notes \
    --extensionDevelopmentPath="$PWD/plugins/vscode" \
    --extensionTestsPath="$PWD/plugins/vscode/scripts/samplePerformance.cjs" "$pair/$ext"
done
echo "$pair"
```

The `ts.json` and `vx.json` files in the printed directory contain raw timings.
The built-in TypeScript provider remains available with `--disable-extensions`.
Check its TypeScript output log for the selected server version. For comparisons,
repeat with fresh profiles, alternate the order and compare medians for the
same operation on the same file.

To include extension startup in a particular sample's first completion, run
the same loop with `export VEXA_SAMPLE=zod/main` and fresh profiles. Only
that file opens. Run `unset VEXA_SAMPLE` to restore the normal sequence.
