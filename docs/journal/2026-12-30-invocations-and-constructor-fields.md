# Invocation selection and named constructor arguments

## Cursor selection

The original signature handlers picked an annotation before considering an inner call. Go also gave a base constructor priority over the call in its arguments. The annotation path bypassed the ordinary parameter bounds check, so a third value for one rest parameter reported index 2. A separate TypeScript search for named completions continued to offer the outer parameter inside a callback body.

Both editors now select the innermost application at the cursor. The selection covers calls, constructors, base invocations and annotations. Signature help and completion share the selection. The Go syntax walker normally skips metadata, so the editor explicitly traverses annotation arguments. Saving the closing parenthesis while parsing a base call also removes a scan of the remaining class body on each request. The expected completion transcript for the Promise callback lost the outer `executor:` suggestion. The callback's own parameters stay visible.

The nine cursor fixtures at the end of `lsp-signature-help-corpus` cover named arguments, nesting, the closing delimiter, rest parameters and hover. A temporary VS Code extension host ran the same nine cases on Go, TypeScript and Go again. Each round returned four inlay hints and seven references in the separate quoted-field workspace check. A Chrome worker also returned the expected answers for all eight signature requests.

## Checking and emitting base calls

A correct signature alone hid a runtime fault. The checkers and emitters used different paths for explicit constructors, implicit constructors and `extends Base(...)`. The original numeric point example let a positional checker pass because both parameters had the same type. A string and a number in reverse order exposed spurious diagnostics. Both emitters also wrote base arguments directly into `super` in source order.

The base emitters now use the same argument permutation as other calls. The generic version of the test caught a second problem. Looking up the complete spelling `Pair<number>` could not find `Pair` in the TypeScript emitter's parameter table. The emitter now uses the runtime class name. Go associates the base identifier with its resolved class binding before skipping optional checks. Both modes keep effectful expressions in written order.

An explicit empty invocation needs validation even without a derived primary parameter list. A local class named `Required` also exposed a collision with the built-in type utility. Resolving the class declaration first keeps its constructor visible. Function-valued base factories continue to use ordinary call analysis.

## Inferred return fields

The first strict bootstrap reached a byte-stable fixed point but the Go checker rejected assigning an imported `Identifier` to an `Expr` through object destructuring. A standalone TypeScript entry did not exercise the same checker. Importing it from a VexaScript entry reproduced the diagnostic. Instrumentation showed the field name survived, while its scope had become the caller's scope. That caller imported the base class and had no local binding for the subclass.

Go now carries the inferred object field shape through function export and call resolution. A guard may also return null or undefined. Distinct non-nullish return paths still use union inference. Bundle export comparison checks the retained shape. The `constructor-fields` fixture imports the intermediate function, narrows its result and verifies the returned object's identity. The strict three-route bootstrap then reached the same fixed point with zero diagnostics in both checkers.

## Alignment and verification

Relative source paths match in 228 places, up from 213 at `a890f606`. The two editor trees now share 85 module stems. The layering test lists the 24 TypeScript-only and two Go-only editor modules. Counting named function and method bodies case-insensitively within paired files gives 373 matches across the trees, up from 341. The counts exclude declarations and individual test files. The protocol and execution fixtures check behavior separately.

Use `VEXA_GO=dist/vexa-go pnpm parity` after rebuilding the binary. The relevant cases include `lsp-signature-help-corpus`, `lsp-contextual-completions-corpus`, `call-arguments-error`, `transpilation-reorders-named-constructor-arguments-for-new-expressions` and `constructor-fields`. Run `pnpm self-host:ci` with the native compiler, independent seed and `--require-native-bootstrap` to exercise the checked compiler graph.

## Timing checks

The reference benchmark used `VEXA_CLOSED=1 VEXA_RUNS=8 node scripts/benchmarkReferences.cjs` with the previous and current executables, alternating process order. All locations matched for `Vec2.x`, `operator+` and `addTo`. Three initial runs suggested a TypeScript slowdown during the concurrent bootstrap. The longer comparison did not reproduce it. In this run the median first search for `x` went from 436.48 to 436.40 ms in TypeScript and from 155.66 to 156.71 ms in Go. These differences are small relative to the spread of the runs.

A separate stdio probe requested signature help on the second argument of `class Panel extends Base(10, 20)` followed by 500 one-line methods. It waited for document symbols, then made one cold and 30 warm requests in five fresh processes per build. The warm median in Go went from 0.687 to 0.106 ms. TypeScript measured 10.78 and 11.10 ms. The full suite was running concurrently, so these numbers are observations for this workload.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Apple M1 Max, Node 24.24.0, Go 1.27.5
