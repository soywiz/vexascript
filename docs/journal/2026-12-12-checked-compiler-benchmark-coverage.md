# Checked compiler benchmark coverage

The original checked benchmark imported only `cli/cli-bin.ts` from its generated VexaScript entrypoint. The TypeScript semantic graph followed its static imports. The native Go graph also loaded local modules reached through literal `import()` expressions. The resulting 11 TypeScript and 668 Go diagnostics described different source sets.

An explicit entrypoint importing the CLI and its module graph, tooling, LSP, MCP, test runner, and server modules produced 6,627 TypeScript diagnostics and 668 Go diagnostics on the same local build. The checked benchmark now takes its source list from the regular compiler bundle and statically imports those files in a shared VexaScript entrypoint. This includes the LSP and MCP modules and keeps both commands on the VexaScript checker.

The larger diagnostic stream exposed an incomplete stderr write in the TypeScript CLI when it explicitly exited with a pipe attached. Both TypeScript launchers now flush stdout and stderr before exiting on failure. The benchmark requires the terminal compilation-failed message before counting diagnostics from a timed rejection.

The normal compiler entrypoint is still used for the transpile-only measurement and fixed-point verification. A transpile-only probe on the generated static entrypoint also found a separate output parity difference. The checked benchmark compares output files byte for byte when both builds can emit JavaScript.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
