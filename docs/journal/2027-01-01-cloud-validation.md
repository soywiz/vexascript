# Validating both compilers and the installed editor in Cloud

## Scope

The starting point was `850cd88` plus 140 verified local files. The
[compiler revision](https://github.com/soywiz/vexascript/commit/850d9bfd1c6ae985bfd6403d834a994138214639)
includes the [parser snapshot fix](https://github.com/soywiz/vexascript/commit/b9dcbc1927cf34522d043ac47dc19cc6bc425b0b)
and [editor changes](https://github.com/soywiz/vexascript/commit/86bef1bcad17f23b0e88e9bce4389c09634d054e).
See the [GitHub Actions run](https://github.com/soywiz/vexascript/actions/runs/53197331728)
for the cross-platform packages and comparable compiler timings. The local
Cloud run shared processor time with other validation jobs and used one
core for the bootstrap. Use its output to check correctness.

The counts and compiler hash below describe `850d9bf`. A later comparison of
the actual parameter labels in the installed editor found a discrepancy in
[overloaded class constructors](2027-01-01-constructor-overloads.md).

## Compiler and packages

* `VEXA_GO` pointed at the freshly built native CLI throughout `pnpm test`.
  All 6,035 tests passed in 281 suites. None were skipped. The shared
  manifest contained 1,010 CLI cases, including 149 LSP transcripts.
  These counts overlap. Native tests, vet and race detection passed. The
  race run included 12 packages with tests.
* All three compiler seeds reached the same fixed point,
  `1a87d79b276122879565dc30a761057a9c27839dbc46a42e8448228449594207`.
  The first Go and TypeScript bundles matched byte for byte. Both VexaScript
  checkers reported zero diagnostics, generated the same output as
  transpilation alone, ran the sample and reproduced Monaco syntax.
* [The differential report](2027-01-01-language-parity.md) counts generated
  cases separately. Valid programs, invalid programs, mutations, LSP
  requests and checks against official TypeScript are overlapping measures.
* Vite and Question Kingdom built in isolated copies using the updated
  adapter. Vite warned about the size of the game chunk. The esbuild tests
  and strict declaration consumers ran in the main suite.
* A fresh install from the two local npm archives exercised the TypeScript
  CLI, the native CLI and its package launcher. Both CLIs produced the
  same sample output and created identical starter projects that ran and
  passed their tests. The Linux x64 VSIX installed into an empty profile.
  Its native binary matched the Linux package. The cross-platform package
  job builds and compares the archives for 11 npm and seven VS Code targets.
  Interactive checks used Linux x64 only. No packages were published.

## Editor checks

The installed extension passed all 12 integration checks in
`validation/debugger.test.ts` and `validation/vscode.test.ts`. The two
servers applied five consecutive edits each. For each backend and each
of build and bundle, a real debug adapter stopped seven times. The harness
checked stepping between modules, source lines, locals, asynchronous frames,
test discovery, passing and deliberately failing tests, and source coverage.

The first run put multiple builds, a parallel test suite and VS Code on
the same busy machine. Two process-start tests timed out. Three debugger
sessions aborted on an event deadline and one hit the external process
limit. The two process tests passed in isolation and again in the complete
suite. Running the installed extension in fresh profiles after the compiler
jobs finished reproduced identical stops in all four sessions. We retained
the original assertions and deadlines.

The built Playground passed a browser smoke test in headless Chromium.
An edit from `title` to `titel` produced MYL2004. Undo cleared the error,
completion restored the member, rename updated both occurrences, a second
undo restored the original name and F12 landed at line 1, column 16.
A separate disposable test registered Monaco providers with a local stdio
bridge to each CLI and replayed the same keyboard operations. Each server
handled 11 requests with the same result. The public Playground continues
to use its browser TypeScript worker. The bridge was test infrastructure.

The installed VSIX also passed the eight repository scenarios in
`plugins/vscode/scripts/samplePerformance.cjs` on both backends. The Go
profile omitted the backend setting and the test observed Go. The second
profile selected TypeScript explicitly. Hono, Drizzle, Kysely, Effect,
Zod, Pixi and Three.js all returned the requested members. The test
introduces a bad type and a misspelled member in each editor, waits for
diagnostics and restores the original text. Timings include the extension
host, editor and protocol overhead. Run this check in fresh profiles on
an idle machine for comparisons.

## Limits

These tests exercise specific contracts. They cannot establish equivalence
on arbitrary TypeScript programs. The generator has eleven families. The
package audit covers selected edits. The rename guard checks active lexical
scopes and cannot rule out every capture in unopened importers. Declaration
generation covers checked files and does not roll up a package. See
[design decisions](../tasks/language-design.md) for the open proposals.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — Linux x64 Cloud, Node 24.22.3, Go 1.25.5, pnpm 10.25.0,
  VS Code 1.151.1 and extension 0.14.0
