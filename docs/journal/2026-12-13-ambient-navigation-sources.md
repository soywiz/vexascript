# Preserve ambient declaration sources in the editor

The Go analyzer had the source ranges of ambient bindings but definition
requests used the active VexaScript file as the origin. Navigation now keeps the
owning declaration file. The editor also reads documentation from ambient
function signatures when hovering an import.

The TypeScript language server loaded the DOM declarations after configured
Node declarations and could resolve a Node receiver's members to the browser
interface. It now honors the package that declared the receiver. Synthetic
built-in symbols also stop pointing to the active program when no declaration
file is available.

The shared transcript exercises Node on its own, Node with DOM enabled, a
project without configured Node types, and a documented ambient import.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
