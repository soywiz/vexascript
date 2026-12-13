# Load configured project global symbols in Go

Project `globalSymbols` can list files or directories under `vexascript.json`.
The Go compiler now collects their declarations in path order, applies them in
single-file and bundle analysis, and reports their source locations to editors.
The bundle includes runtime declarations and global assignments when configured
to emit them. With `emit: "assume"`, the host supplies those values.

Compiling the global sources themselves initially reused their own declarations
as ambient input. In the TypeScript compiler that made a single function look
like an overload and left its global assignment pointing at a different name.
Both compilers analyze each emitted global file with the other files in scope.

Shared fixtures cover sources configured through a directory and an explicit
path, the `assume` setting, file and bundle builds, execution, and going to the
original global declaration. The ambient transcript also checks a React
namespace and its member from a configured type package.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
