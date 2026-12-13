# Resolve declaration files whose base names contain dots

The TypeScript declaration resolver now tries declaration extensions for relative imports such as `./protocol.messages`. It keeps the existing resolution order for explicit source extensions and JavaScript declaration siblings. This restores types from the language-server protocol package, which splits request definitions into files such as `protocol.declaration.d.ts`. The Go resolver already handles these filenames. Shared fixtures verify identical JavaScript and type errors for a package with a dotted declaration filename.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
