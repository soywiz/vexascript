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

A later repeat also exposed a race in the test. The F9 command can
return before the workbench delivers its change to the extension host.
The harness now selects the line as it opens the document and listens
for the exact file and line in `onDidChangeBreakpoints` before toggling.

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
granularity.

## Debugging a single project bundle

The same project originally printed `bundle.mjs:17` and `bundle.mjs:33`
for the two application frames. Single-file maps could not recover
`lib/math.vx:6` and `main.vx:7` after factories, imports and hoisted exports
had shifted the code. Each compiler now records the original lines as it
emits a module. The final assembler adds the actual module offsets and
writes one flat source map. The TypeScript implementation composes the
second CommonJS pass with the first pass, which matters when a compact
constructor expands to several lines.

Leaving the final generated lines blank in the map made Node attribute
the bundle runtime to the last user statement. Even a terminal `;A`
was insufficient in Node 24. A one-field segment with a trailing line
separator (`;A;`) kept those frames in JavaScript. The stack test checks
this alongside the two original source locations.

Comparing an initial prototype against 309 existing positive bundle
fixtures yielded identical JavaScript but 14 mismatched maps. Causes
included generated temporaries with no source span, a constructor body
that bypassed statement tracking, and `match` arms inheriting the
enclosing return's location. Reusing the ordinary block emitter directly
also changed the numbering of optional assignment temporaries. Keeping
the constructor's counter when entering the delegate scope preserved the
emitted JavaScript. A direct emitter import of the map helper introduced
a type cycle in the checked compiler build. An optional emission callback
lets the bundler collect lines without that cycle.

The resulting single-file maps were also checked against their inputs.
In the structural-context fixture, the optional assignment and the
`run` method now point to lines 22 and 24 instead of 23 and 25. In the
class fixture, the generated `label` getter points to line 8 instead of
the class closing brace on line 9. In the private-field fixture the
method ends at line 3. Line 4 closes the class.

Bundle maps are opt-in because `sourcesContent` embeds the VexaScript
source. The command below exercises each existing positive `.vx` bundle
fixture with both executables, checks JavaScript against the existing
golden file, compares streams and maps, and reads back the referenced
source files.

```sh
VEXA_DEBUG_BUNDLE_PARITY=1 VEXA_GO="$PWD/vexa-go/dist/darwin-arm64/vexa" \
node --import tsx --import ./scripts/registerTextModuleLoader.cjs --test \
  --test-name-pattern 'bundle source maps' vexa-ts/cli/parity.test.ts
```

All 309 cases produced matching maps and identical JavaScript with the
map link. Four isolated VS Code hosts (one per backend and build mode)
stopped at `main.vx:7`, stepped into `lib/math.vx:3`, stepped over to
line 4, continued to the breakpoint on line 9, stepped out to
`main.vx:8` and stepped over to line 9. Each host also exercised passing
and failing tests through Test Explorer.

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
