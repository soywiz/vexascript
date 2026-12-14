# Streaming token scan for bundle dependencies

The TypeScript bundler keeps three preceding tokens while scanning for literal `require()` and `import()` calls. The scanner passes the lexical token fragments directly to the bundler. A tokenizer error discards every dependency found in the source, including calls before the error.

Four paired fresh processes after one warm-up produced identical bundles on the frozen compiler input.

| Mode | Wall time before | Wall time after | Peak RSS before | Peak RSS after |
| --- | ---: | ---: | ---: | ---: |
| Transpile only | 3.619 s | 3.616 s | 438.4 MiB | 393.9 MiB |
| With VexaScript checks | 13.376 s | 13.418 s | 573.2 MiB | 531.3 MiB |

Peak RSS decreased by 10.2% in transpile-only mode and 7.3% with checks. A broader experiment that used one token object throughout the parser and streamed these objects from the bundler had similar memory use and slightly higher elapsed times.

Native self-hosting detected an assignability difference for a mapped type used in the initial visitor signature. The visitor now accepts the union of the tokenizer's existing token and fragment types. This keeps the scanner and parser on the same lexer path.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
