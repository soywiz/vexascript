# Editor syntax in self-hosted compilers

The self-hosting test originally compiled a console sample. The generated CLI
could pass that test while failing its syntax command. Bundling
`compiler/syntax.ts` directly showed that the tokenizer's concatenation
representation lost the raw segments of tagged templates. The parser then
treated the cooked token as shorthand for a one-argument call.

Both tokenizers now retain raw template segments separately from the public
token stream. TypeScript mode emits JavaScript tagged templates, including
nested interpolations. VexaScript continues to use string-argument shorthand.
The bootstrap checks exercise the generated syntax command and compare its
Monaco output against the checked-in assets.

The generated TypeScript compiler also needs to preserve explicit asynchronous
iteration when it emits lazy-loaded modules. The fallback emitter now retains
`for await` and erases type-only named imports consistently. Both compilers
produce the same initial compiler bundle and reach the same fixed point.

## Execution metadata

- Provider: OpenAI
- Model: Unavailable (not exposed by runtime)
