# Unchecked native bundle analysis

## Comparison with TypeScript

TypeScript 7 queues one emitter per source file and reuses text writers. VexaScript also emits module bodies concurrently and joins them into one bundle. In an isolated test, VexaScript's parallel emitter took a median of 65 ms for module bodies, compared with 112 ms with that emitter run serially. [TypeScript 7 emitter](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/compiler/program.go#L1633-L1690)

On the same compiler sources, the original unchecked native bundle spent a median of 1.29 s in module analysis out of 1.78 s elapsed. TypeScript 7 reported 0.00 s of full checking and took 0.94 s elapsed with `--noCheck`. VexaScript was still analyzing callable bodies in dynamically reached TypeScript files even though their emitter uses syntax. Analysis now retains signatures, inferred export types and lowering warnings for that path. [TypeScript 7 no-check rule](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/compiler/program.go#L691-L697)

The TypeScript 7 parser consumes tokens from its scanner on demand. A compact token buffer reduced the size of VexaScript's retained token records but increased the measured build time through repeated reconstruction of token locations. Increasing the initial lexer capacity reduced sampled allocations without improving the paired wall times. [TypeScript 7 parser](https://github.com/microsoft/typescript-go/blob/2bd066d87f5bafd315be9f40889d0a60b9e58e0b/internal/parser/parser.go#L383-L396)

The JavaScript implementation of TypeScript creates one checker per program and caches type information on symbols. VexaScript's TypeScript backend uses a checker per module. A prototype that copied the checker inputs into a portable snapshot spent more than seven seconds collecting and serializing its data. A dependency plan also put 4.64 seconds of analysis on the compiler's longest chain, so a pool alone has limited room to improve checked builds. [TypeScript 6 program checker](https://github.com/microsoft/TypeScript/blob/050880ce59e30b356b686bd3144efe24f875ebc8/src/compiler/program.ts#L2684-L2686)

## Execution metadata

- Provider — OpenAI
- Model — Unavailable (not exposed by runtime)
