# Pixi document highlights and linked editing

## Reproducing the delay

Run the [read-only VS Code benchmark](../../plugins/vscode/README.md#test-completions-and-diagnostics-in-vs-code) with `VEXA_HINTS_ONLY=1` and the full sample sequence. Enable `vexa.lsp.timings.enabled` and trace LSP messages in a temporary profile. The benchmark times its first explicit inlay request after document symbols are available. This interval excludes opening the document and can include waiting for other requests.

Opening Pixi by itself gave a 47 ms request. Directly highlighting `resize` was also fast. Neither reproduced the 1,439 ms request when opening Pixi after Zod. In the slow trace, the inlay handler spent 0.10 ms computing the result. A previous document highlight spent 1,429.9 ms on the Go server. Verbose tracing showed the cursor at line 0, character 0, on the initial import.

CPU profiling led to `contextualFieldUses`. The previous optimization filtered by the decoded field name only for member access. A position outside a member left the name empty, which meant every object key was a candidate. Repeating the request or appending a newline still cost more than a second. Caching the first response would have left both cold and edited documents slow.

## Work invariant

Resolve the cursor path before inspecting field owners. Keep the decoded key for dot and bracket accesses, literal keys, interface declarations and nested inline types. An unrelated position skips the structural lookup entirely. A matching name is only a candidate. The existing declaration span and owner still decide which references belong together.

`TestFieldReferencesResolveOnlyTheSelectedKey` measures the change in the document's lookup counter. The import and assignment operator each went from six lookups to zero. A field declared in two shapes resolves only three matching keys and keeps their reference sets separate. The installed extension reported 4, 3 and 3 ms for the explicit Pixi request in three fresh Go profiles. Timings are observations. The counter and returned ranges protect the behavior.

## Paired editor paths

- Both implementations group highlights and linked editing in the document features module. They consume reference ranges directly. TypeScript previously built a rename edit with a placeholder name and extracted its ranges. It returned null on a cold document. The shared transcript requests linked ranges before any hover, then checks the corresponding highlights.
- Go now follows the TypeScript workspace flow. Reference lookup and rename share a resolver. Rename keeps restrictions on external declarations and imported names and groups the resolved locations by URI.
- Go uses the program's existing tokens to locate the return hint. An extra tokenization per request was unnecessary. The shared inlay fixture includes a generic constraint with a parameter list of its own.

## Checks

The universal VSIX returned identical labels, kinds and positions for 291 hints across twelve files in both backends. A stdio burst requested highlights and hints twice while opening Pixi, repeating the requests, appending a string declaration and undoing it. Hint counts were 24, 24, 25 and 24. Both servers returned identical arrays with zero diagnostic errors. The TypeScript profiler's single local diagnostic was the unused `Container` import at hint severity.

On the installed extension, the cursor at the first import returned zero highlights. The local `stage` variable had four occurrences, five after inserting a reference in memory and four after undo. VS Code did not expose a public `vscode.executeLinkedEditingProvider` command. Enabling `editor.linkedEditing` in a temporary profile and moving the cursor to `stage` triggered the actual protocol request. Both responses contained the same four ranges as the highlight provider.

The TypeScript run reported 953 ms for the explicit Pixi hint request. The two servers share the observable annotations, but the costs of preparing package analysis still differ. The measurements above describe these runs only and should not be used as timing thresholds.

The TypeScript, Go and esbuild bootstrap routes reached the same fixed point `2245230b9cc056214ff472cdf3174c0d78fe5329325d9759a31fcdf6d84f8516`. Both checkers reported zero diagnostics. The first native bundle matched TypeScript byte for byte.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
