# Receiver signatures and projected object fields

## What differed in Pixi

The previous check compared the selected overload and its declaration.
It passed even though the same method took several lines to display in one
server. Adding a local `Paint` alias to the package in `lsp-receiver-calls`
reproduced the difference without Pixi. Go expanded the alias in signature
help. TypeScript expanded it there and in hover. Both need the declaration
alongside the checked types. Replacing the checked type with the written
annotation would lose class and method type arguments.

The TypeScript checker keeps the source method and its type parameter names
on each specialized function. Hover and signature help can read the original
alias and documentation from the same overload. Go substitutes bound
arguments in the written parameters. A shared inherited method may have no
local symbol binding, so signature help also consults the projected method.
Comparing entire hovers exposed one further difference. The Go comment reader
removed every space after a leading star, flattening indented code examples.
The fixture now checks indentation and distinguishes both overloads' comments.

On the repository workspace, compare `roundRect`, `fill`, implicit and explicit
`addTo` and `app.renderer.resize` in `samples/pixi/html.vx`. Both servers agreed
on the five hover texts, definition files and lines, active indices and
signature labels. The installed VSIX checks the exact
`fill(style?: FillInput): Graphics` signature.

## Zod edits

Prefix-only requests can reuse a member list. They masked expensive work
when another edit invalidated it. With the repository open and file watching
enabled, request completion immediately before `parse` in `PublicUserSchema.parse`
and pull diagnostics. Then vary the prefix from one to four characters
while appending a different comment on each revision. Restore the source and
require clean diagnostics. Three pairs of fresh native processes, alternating
the order and taking twelve edits per process, gave the following medians
in milliseconds on the same host while the suite was running.

| Native executable | First pair | Second pair | Third pair |
| --- | ---: | ---: | ---: |
| Before | 69.5 | 67.5 | 66 |
| After | 31 | 31 | 30.5 |

Resolving just the outer structural conditional fixed the declaration scope
in the small test but left the sample near 58 ms. Tracing the nested lookups
showed that the next conditional expanded a whole mapped object. Project the
selected branch before rendering it. Follow identity mappings directly and
skip unrelated keys only for mappings that can retain or discard the input
key. A rename still needs the entire key domain. No state persists across
edits. The test checks source scope, unrelated import reads and a rename.

## Verification

Comparing the complete ordered LSP completion items at the eight positions
in `plugins/vscode/scripts/samplePerformance.cjs` gave 556 matching entries.
That includes all nine at `users.` in Drizzle. Both installed backends
returned the same 291 hints across twelve documents. Switching backends
twice in one window preserved seven references and four hints.

The isolated npm check initially captured dependency installation on the
first CLI's stdout. With the same dependencies available to both processes,
`scripts/checkPackages.sh` verified eleven archives, seven VSIX binaries,
versions and sample output. Only macOS arm64 ran natively.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
