# Debug VexaScript at its original source locations

## Reproduction

Run `validation/debugger.test.ts` with `VEXA_GO` pointing to the native
compiler and `VEXA_DEBUG_VSCODE` pointing to the desktop executable. The
test builds the two modules in a temporary project with spaces in its path.
It checks Node's stack and launches the real JS debugger in an isolated
profile for each compiler. The regular suite needs no running editor.

## Investigation

Both compilers stripped source directories from map entries. For example,
the file `out/lib/math.js.map` claimed its source was `math.vx` next to it.
The map must refer to `../../lib/math.vx`. Embedded source text hid the
problem when reading the map without setting a breakpoint.

Correcting paths exposed two further failures. Node's stack reported
`math.vx:4` and `main.vx:5` instead of lines 6 and 7. Both emitters counted
lines from the start of each top-level statement, ignoring comments and
empty lines inside it. Recording ordinary block statements fixed the
inner conditional alone. TypeScript emitted function bodies through a
second loop in the optional assignment helper. Using the same block path
for both scopes fixed the outer call as well. In Go the generated
`try/finally` for `defer` needed the source bounds of the deferred expression.

Even after Node's stack was correct, VS Code's F9 command left the
breakpoints list empty. The extension must contribute `vexa` as a
breakpoint language. A test that injected breakpoints directly through
the API would have missed this.

## Verification

Two parity maps now resolve to the original input directories. Four others
map the generated JavaScript to the original source statements, including
the deferred call on line 3, a getter on line 7, a private field read on
line 3 and a return after optional assignment on line 17. Decoding the
maps against the input and emitted files verified each changed row. The
72 focused build and transpilation fixture runs passed in both compilers.

The two desktop sessions each stopped six times. F9 bound breakpoints in
both source files. The debugger paused after await, entered the imported
function, stepped over a calculation, continued to its return, stepped
out and stepped over the caller's log. The caller and callee exposed
the expected local values 21 and 42. Mapping is at statement line
granularity. Bundles do not yet have a multi-source map.

## Test Explorer and coverage

The original test runner prepended seven lines of declarations, then
injected two runtime imports and set a source URL. The URL gave the
stack a plausible file name but pointed an assertion on line 1 at line 11.
Type diagnostics likewise pointed to lines 8 and 9 of one- and two-line
files. Both runners now supply the same declarations through ambient
analysis, add hoisted imports after the generated body and use an inline
source map. The original CLI and `test --compile-out` use the same path.
The map includes the original file alone. Node 24's LCOV reporter resolves
the compiled module back to the test file and its original lines.

The real editor still reported undefined `test` and `assert` identifiers
after a successful run. Both editor backends now load the same embedded
declarations only for test documents. The TypeScript extension initializes
the test compiler in a separate process on demand. Startup still opens
the stdio language server.

The debug adapter emitted a termination event without an exit code.
Treating a missing exit code as success would hide failing tests. Instead,
the debug profile reads a dedicated TAP report and rejects an incomplete
summary. The integration harness also exposed an inherited Node test
context that caused the debuggee to write binary test events to stdout.
Clear that environment variable when starting a new test process.

The desktop smoke test invokes the extension's registered run, coverage
and debug profiles with genuine VS Code requests and test runs. The
global `tests.runTests` command requires the proposed `testObserver` API,
so the harness calls the profile handlers directly. It verifies run and
debug statuses on passing and failing files, exercises a breakpoint and
local variable at the original assertion, and checks detailed coverage
at that line. Discovery and execution are currently per test file.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, pnpm 10.28.2
