# Project diagnostic transcripts

Twenty-eight shared language-server scenarios compare imported constructors, class members, generic inheritance, extension methods, package declarations and ambient module diagnostics.

The Go checker uses the declaring scope to validate inherited method arguments and identifies primitive fields used as calls. The editor reports an unresolved named ambient import and follows explicit and wildcard re-exports within configured declaration modules.

The local semantic corpus retains all 475 expected results, and 117 focused CLI and editor tests pass.

Git's `*.js` rule also matches directories such as `packages/pixi.js`. A fixture in that directory passed locally while CI could not find it in a checkout. The two declaration-package files are now tracked explicitly. The manifest and protocol file references were checked against the Git index.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
