# Program scope in JavaScript emission and cyclic imports

## Why the emitter needed a context

Calling TypeScript `emitProgram` from an analysis callback while emitting an extension method made the second program use the first program's receiver. A nested `val receiver = this` emitted `const receiver = $this`. Saving and restoring a subset of the module variables still let the nested call see the outer receiver. The regression in `runtime/jsemit/emitter.test.ts` checks both programs in one call.

Each program now creates its own emitter. TypeScript passes it as the first argument to helpers, and Go uses its emitter receiver. Both trees have 20 implementation files in `compiler/runtime/jsemit`. The layering test compares the actual paths. The two TypeScript bundle modes collect asset bindings and type information together, and declaration emission and implicit export planning get runtime names from `syntax/operator`.

## Cases where generated JavaScript changed behavior

- A parenthesized comma expression could produce invalid JSX props or supply multiple children. `jsx-expression-boundaries` checks the emitted JavaScript and the values seen by the factory, including spread operands.
- A literal key named `__proto__` could set a prototype or disappear when the bundle ran. Quoting that key alone still invokes the JavaScript object literal rule. Both emitters use a computed key for JSON data and JSX props. `json-data-keys` checks a nested key, an escaped key and key-like text in a string. Direct and transitive JSON imports also produced identical bundles across both CLIs in a separate smoke test.

## Why the first self-hosting run failed

All three bootstrap routes reached the same fixed point. The checked TypeScript route still produced four diagnostics in the annotation parser and analysis. Running the previous compiler on the reorganized source reproduced them. This ruled out a change in generated code as the explanation.

A cyclic dependency can read a signature before its module has finished analysis. The binder treated `number[] | null` as a single name, so `??` could not remove the null branch. The `nullable-cycle` and `nullable-cycle-invalid` fixtures differ only in the fallback and require the checkers to distinguish them. Provisional signatures now share union boundaries with the checker, including literal members and conditional type precedence.

Fixing the signature exposed missing keys in a `Record` indexed by an alias. An import cycle had returned the owner's own declarations as external declarations. The graph now filters them by origin before merging dependency scopes. The reduced module graph test covers flat and modular output and keeps the original consumer unchanged.

Regenerating `standard-symbols.json` exposed one unwanted grouping change in a conditional type. After fixing it, only spaces around union separators in four built-in signatures changed. Both backends replay the same nine completion transcripts. Rebuild Go after running `scripts/generateLspStandardSymbols.ts` because the binary embeds the table.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
