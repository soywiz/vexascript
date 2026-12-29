# AGENTS

## Project context

VexaScript is a language derived from TypeScript with some features and ideas from Swift, Kotlin, C# and other languages.

- Monaco editor theme configuration for the website embeds, including editor token colors for VexaScript-specific comment styling, lives in `website/src/assets/monaco/theme.ts`.
- Shared LSP declaration-documentation extraction for `///` and block doc comments lives in `vexa-ts/compiler/editor/documentation.ts`.
- Instance-member `this.` add/remove quick fixes live in `vexa-ts/compiler/editor/thisFixes.ts`.
- For VexaScript website changes, use `.codex/skills/deploy-vexascript-website/SKILL.md` to validate, commit, and push the changes. Honor requests for local-only work.

## Important

- Do not use synchronous I/O API calls. Only use asynchronous I/O APIs. The compiler is intended to run both in node and the browser.
- Do not use top-level awaits as they are problematic.
- Except for the CLI and explicitly Node-only adapters, compiler modules must not depend on Node.js APIs. Shared compiler/runtime code should stay browser-compatible.


## Design principles

- Follow KISS, DRY, and clean code principles: keep implementations simple, avoid duplication, and prefer readable, maintainable designs over case-by-case branching.
- Prefer unified code paths. When similar functionality exists, look for a common route and architecture instead of adding parallel implementations.
- Why this matters (the point of unification work): parallel branches of the same logic drift over time. A bug fixed in one branch stays broken in the others, and every new case has to be re-handled in each copy. This divergence is the root cause of recurring bugs in this codebase (see the Zod/Pixi/`docs/journal/` regressions where a feature looked fixed in one surface but stayed broken in another). Therefore, collapsing N copies of a behavior into one shared path is **high value even when it does not reduce line count** — it removes a whole class of future divergence bugs. Do not dismiss a duplicate-collapsing change as "marginal" just because the diff is roughly neutral; the value is in there being one place to fix, not in the line delta.
- For areas such as module imports, symbol processing, hover, go to declaration, signature helpers, and similar compiler or LSP features, keep behavior simple and unified so each different combination of cases does not create its own branch that must be tested and maintained separately.
- When refactoring or "unifying" code, prefer deleting old paths over layering new adapters on top of them. A change that adds a shared abstraction but leaves most previous branches in place is usually incomplete.
- Treat net code growth during cleanup work as a warning sign — but scope this correctly. The concern is *additive* unification: adding a shared abstraction while leaving the old branches in place (net growth = incomplete unification). It does NOT apply to collapsing existing duplicates into one path, which is valuable even at neutral or slightly positive line count (e.g. one shared helper plus its doc comment replacing several near-identical copies). If a change adds significantly more code than it removes, justify why the added structure is temporary and identify which old paths should be deleted next.
- Before introducing a new shared model or compatibility layer, first look for the more direct simplification: understand which old branches can be removed, collapsed, or made impossible rather than preserved.
- Prefer one durable source of truth over multiple synchronized maps, caches, or representations. If compatibility views are temporarily necessary, document them as migration shims and plan their removal.
- Editor semantics must be type-driven. Do not hardcode framework/domain value catalogs, synthesize literal unions that are absent from the declarations, or choose hover/definition targets through package-wide same-name searches. Completion, hover, diagnostics, and navigation must derive from the parsed TypeScript/VexaScript declarations and their resolved aliases, generics, mapped types, inheritance, and declaration provenance. When typings intentionally expose an open type such as `string`, return no finite literal-value completion rather than inventing suggestions.

## TypeScript and Go implementations

- The two implementations use matching `cli/` and `compiler/` trees under `vexa-ts/` and `vexa-go/`. Keep shared features at the same relative path with matching filename stems where practical. Run project commands from the repository root.
- Maintain TypeScript and Go as independent implementations of VexaScript. TypeScript also runs in browsers. Keep its browser compatibility rules and use native Go packages for the Go CLI.
- Apply behavior changes to both implementations when they share the feature. Run the same fixtures through both executables and compare exit codes, diagnostics, output files, stdout, stderr, and protocol responses.
- Keep portable cases under `testFixtures/parity/`. Use input and expected files for source text, generated artifacts, and protocol transcripts. Keep tests of private implementation details with their implementation.
- The Go port is in progress. `docs/go-port.md` tracks current support. Keep the tests explicit about which contracts they exercise.
- When CLI options or help change, update the corresponding command help under `shared/command-help/` and verify the shared CLI fixtures.
- Keep tool metadata, syntax assets, and the JavaScript bundle runtime shared. Regenerate the embedded syntax assets with `pnpm syntax:assets` after updating `vexa-ts/compiler/syntax/highlighting.ts`.
- On each commit, CI requires the TypeScript implementation, the native Go implementation, and the independent esbuild seed to reach the same compiler fixed point. The first native Go bundle must match the TypeScript bundle byte for byte. CI also requires both VexaScript checkers to compile the entire compiler source graph with zero diagnostics and emit the same bundle as `--transpile-only`. CI checks the executable compiler on a VexaScript sample and on editor syntax output.

## Commands

- Run tests once: `pnpm test`
- Validate compiler CLI is working: `pnpm cli vexa testFixtures/sample.vx`
- Validate the bundled-JavaScript compiler bootstrap and byte-stable fixed point: `pnpm self-host:ci`
- The Go sources live under `vexa-go/`. Keep `go.mod` and `version.go` at the repository root for the shared embedded resources. Build the host CLI with `pnpm build:go`, cross-compile with `pnpm build:go:all` and run `pnpm test:go`. Use `go build -o dist/vexa-go ./vexa-go/cli` for the custom path below.
- Test both `vexa.lsp.backend` values when changing the extension. The default is `go`. Stage releases using `pnpm run package` and the native package workflow so published versions match the CLI.
- Compare both CLIs with `VEXA_GO=dist/vexa-go pnpm parity`.
- Build the independent esbuild seed tool with `go build -o dist/vexa-esbuild-bootstrap ./vexa-go/cli/bootstrap`.
- Compare the bootstrap routes and benchmark compilation with `pnpm self-host:ci --go dist/vexa-go --esbuild-bootstrap dist/vexa-esbuild-bootstrap --report /tmp/vexa-timings.md`. Pass `--require-native-bootstrap` to require byte equality for the first native Go bundle.
- Keep the `test` script as `tsc --noEmit && node --import tsx --test --test-reporter spec`. Do not add explicit test-file globs or `rg`/`find` enumeration to it unless the current autodiscovery behavior actually breaks. In this repository, Node's test runner with `--import tsx` already discovers and runs the `.test.ts` suite correctly.
- Run tests with coverage: `pnpm coverage`
- Run vscode with the plugin+lsp: `pnpm code`
- Print embedded editor syntax bundles: `pnpm tsx vexa-ts/cli/cli.ts syntax --monaco|--vscode-grammar|--vscode-configuration|--codemirror`

## File Structure & Maintenance Rule

- In docs/file.structure.md there is a explanation of the file structure of the repository. Keep it updated.
- If a new architectural piece/module is added (new compiler phase, new service, new plugin integration, new docs surface, etc.), this Architecture Map in `docs/file.structure.md` must be updated in the same change so future agents can understand the repository quickly.
- The Monaco editor support for the website embeds lives in `website/src/assets/monaco/` (browser-only virtual workspace in `workspace.ts`, Monaco/LSP conversions in `providerConversions.ts`, theme in `theme.ts`); the embed shell itself is `website/src/assets/vexa-embed.ts`.
- Shared async file helpers live in `vexa-ts/compiler/utils/fs.ts`, and CLI-only async process helpers live in `vexa-ts/cli/io.ts`. Reuse them instead of duplicating `fileExists`, directory probes, or child-process wrappers.
- Repository samples live under `samples/<name>/`. The sample test harness runs directories that contain expected.txt, installs package.json dependencies with pnpm install when node_modules is absent, and lets each sample provide its own VexaScript config file for compiler options such as JSX factories or DOM libraries.

## Testing policy

- We follow TDD (Test-Driven Development).
- Every new feature must include tests in the same change.
- Website content and visual styling are an exception to the automated-test requirement. Do not add tests that read templates, Markdown, generated HTML, or CSS merely to assert that particular copy, sections, selectors, declarations, or layout rules exist.
- Validate website changes by running `pnpm website:build` and smoke-testing the real `/playground` in a browser. Keep automated tests only for functional playground/editor behavior or shared compiler behavior; do not test the presentation or source shape of documentation pages.
- The official test suite runs with node tests.
- Do not modify repository samples just to make tests pass. Changing sample code is only acceptable when it reflects the real intended user-facing API or behavior. Sample-side workarounds that hide compiler, runtime, or LSP bugs do not satisfy project goals.
- When a bug is first observed through a larger sample, reproduce it in a small, isolated, fast automated test in the same change whenever possible. The sample regression may remain as broader coverage, but the minimal test is required so the bug stays covered even if the sample later changes or is removed.
- Minimum acceptance criterion: a feature is not considered complete without automated tests validating its behavior.
- Before closing any task, running the full test suite with `pnpm test` is mandatory.
- Before closing a task, run `pnpm self-host:ci` successfully in the final working-tree state when changes can affect compiler self-hosting. This includes changes to the parser, AST, shared analysis or lowering, JavaScript emitter, CLI paths exercised by self-hosting, and self-hosting scripts. It is not required for changes isolated to LSP/editor behavior, website, documentation, or tests when those changes cannot alter the JavaScript bootstrap. When required, `pnpm test` is not a substitute for this check.
- Do not rerun the self-hosted fixed point after every intermediate edit. When `pnpm self-host:ci` is required, use focused tests while iterating and run the fixed point once after the final working-tree state is ready for handoff.
- Focused or partial test runs are useful during development, but they never replace the final full-suite run.
- Do not finish a task, report success, commit, or hand off work until `pnpm test` has been run successfully in the current state of the branch.
- In LSP/editor tests, prefer the `^^^` cursor-marker style with the shared helper in `vexa-ts/compiler/test/sourceWithCursor.ts` instead of hardcoded line/column coordinates whenever practical.
- For UI-facing changes outside the website content/style exception (Monaco plugin, browser flows, visual interactions), validate the final behavior in a real browser before handing off. Use Playwright or another browser automation path when available, and treat that browser check as part of completion rather than an optional extra.
- If tests fail, they must be fixed before finishing the task.
- If requirements change, update tests to match the new expected behavior instead of preserving outdated assertions.
- For editor/LSP cursor-position tests, prefer the shared `^^^` marker helper in `vexa-ts/compiler/test/sourceWithCursor.ts` over hardcoded line/column pairs.
- We also validate CLI is working with `pnpm cli vexa testFixtures/sample.vx`

## Language policy

- Everything, including all code, documentation, messages, issue descriptions, etc. must be written in English.

## Documentation policy

- Supported language syntax documentation is an atomic three-file set. Every change that adds, removes, or changes language syntax or its semantics must update all three files in the same commit:
  - `docs/syntax.md`: complete language reference and semantic details;
  - `docs/syntax.differences.md`: user-facing VexaScript-versus-TypeScript differences;
  - `docs/syntax.ai.md`: compact, unambiguous rules and examples for AI agents.
- Updating only one or two syntax documents is incomplete, even when the omitted document is a summary. Each file must receive a meaningful update at its own level of detail. Before finishing a syntax task, check `git diff --name-only` and verify that either all three syntax documents are present or none are.
- Technical/reference documentation lives in `docs/`.
- Engineering journal notes and regression history live in `docs/journal/`. After each completed task, add or update a journal entry when you found a bug pattern, regression risk, infrastructure weakness, confusing workflow, or recurring failure mode worth preserving.
- Unprocessed journal notes stay in `docs/journal/`. After they are mined into concrete follow-up work, move them to `docs/journal/processed/` instead of deleting them.
- Prefer documenting lessons that help reduce legacy, avoid future regressions, or reveal infrastructure gaps. If something fails repeatedly or is especially costly when it fails, document it.
- Journal entries should not only record the final successful fix. They should also record meaningful investigation branches that did not work, why they were explored, and what evidence ruled them out. We want the journal to preserve dead ends and their motivation so future debugging can skip already-proven-unhelpful directions.
- From now on, every journal entry must include an `Execution metadata` section identifying the AI model and provider used for the task. Obtain the exact active model and provider automatically from the execution context or runtime metadata; never ask the user to supply them. If the runtime does not expose an exact model identifier, record `Unavailable (not exposed by runtime)` rather than guessing or shifting the burden to the user. Surrounding journal prose must remain in English.
- Active task documents live in `docs/tasks/`.
- Completed task documents live in `docs/tasks/completed/`.

<!-- CODEGRAPH_START -->
## CodeGraph

This project has a CodeGraph MCP server (`codegraph_*` tools) configured. CodeGraph is a tree-sitter-parsed knowledge graph of every symbol, edge, and file. Reads are sub-millisecond and return structural information grep cannot.

### When to prefer codegraph over native search

Use codegraph for **structural** questions — what calls what, what would break, where is X defined, what is X's signature. Use native grep/read only for **literal text** queries (string contents, comments, log messages) or after you already have a specific file open.

| Question | Tool |
|---|---|
| "Where is X defined?" / "Find symbol named X" | `codegraph_search` |
| "What calls function Y?" | `codegraph_callers` |
| "What does Y call?" | `codegraph_callees` |
| "How does X reach/become Y? / trace the flow from X to Y" | `codegraph_trace` (one call = the whole path, incl. callback/React/JSX dynamic hops) |
| "What would break if I changed Z?" | `codegraph_impact` |
| "Show me Y's signature / source / docstring" | `codegraph_node` |
| "Give me focused context for a task/area" | `codegraph_context` |
| "See several related symbols' source at once" | `codegraph_explore` |
| "What files exist under path/" | `codegraph_files` |
| "Is the index healthy?" | `codegraph_status` |

### Rules of thumb

- **Answer directly — don't delegate exploration.** For "how does X work" / architecture questions, answer with 2-3 codegraph calls: `codegraph_context` first, then ONE `codegraph_explore` for the source of the symbols it surfaces. For a specific **flow** ("how does X reach Y") start with `codegraph_trace` from→to — one call returns the whole path with dynamic hops bridged — then ONE `codegraph_explore` for the bodies; don't rebuild the path with `codegraph_search` + `codegraph_callers`. Codegraph IS the pre-built index, so spawning a separate file-reading sub-task/agent — or running a grep + read loop — repeats work codegraph already did and costs more for the same answer.
- **Trust codegraph results.** They come from a full AST parse. Do NOT re-verify them with grep — that's slower, less accurate, and wastes context.
- **Don't grep first** when looking up a symbol by name. `codegraph_search` is faster and returns kind + location + signature in one call.
- **Don't chain `codegraph_search` + `codegraph_node`** when you just want context — `codegraph_context` is one call.
- **Don't loop `codegraph_node` over many symbols** — one `codegraph_explore` call returns several symbols' source grouped in a single capped call, while each separate node/Read call re-reads the whole context and costs far more.
- **Index lag — check the staleness banner, don't guess a wait.** When a codegraph response starts with "⚠️ Some files referenced below were edited since the last index sync…", the listed files are pending re-index — Read those specific files for accurate content. Files NOT in that banner are fresh and codegraph is authoritative for them. `codegraph_status` also lists pending files under "Pending sync".

### If `.codegraph/` doesn't exist

The MCP server returns "not initialized." Ask the user: *"I notice this project doesn't have CodeGraph initialized. Want me to run `codegraph init -i` to build the index?"*
<!-- CODEGRAPH_END -->
