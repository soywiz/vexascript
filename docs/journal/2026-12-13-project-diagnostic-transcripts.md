# Project diagnostic transcripts

Twenty-eight shared language-server scenarios compare imported constructors, class members, generic inheritance, extension methods, package declarations and ambient module diagnostics.

The Go checker uses the declaring scope to validate inherited method arguments and identifies primitive fields used as calls. The editor reports an unresolved named ambient import and follows explicit and wildcard re-exports within configured declaration modules.

The local semantic corpus retains all 475 expected results, and 117 focused CLI and editor tests pass.

## Execution metadata

- Model: Unavailable (not exposed by runtime)
- Provider: OpenAI
