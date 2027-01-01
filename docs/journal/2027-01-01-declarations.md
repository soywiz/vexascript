# VexaScript libraries consumed from TypeScript

## Reproduction

```sh
go build -o dist/vexa-go ./vexa-go/cli
VEXA_GO=dist/vexa-go node --import tsx --import ./scripts/registerTextModuleLoader.cjs --test validation/declarations.test.ts
VEXA_GO=dist/vexa-go node --import tsx --import ./scripts/registerTextModuleLoader.cjs --test --test-name-pattern 'build-declaration|build help' vexa-ts/cli/parity.test.ts
```

In a temporary project the test compiles a dependency with the installed
TypeScript compiler. Both VexaScript executables then read its generated
`.d.ts`, reject a bad call, and compile three library modules. A second
strict NodeNext TypeScript build checks the consumer, including deliberately
invalid uses marked with `@ts-expect-error`. Running the result in Node
prints `42 8 Hello Ada 5 6` and `OK`. The two backends compare against the
same expected declarations, including the renamed `.mjs` output.

## Investigation

Both CLIs rejected `--declaration`. Generating a declaration from JavaScript
alone loses type parameters, type aliases and the distinction between primary
`val` and `var` fields. Another trap was that a plain single-file build kept
implicit exports local. TypeScript could then accept a named import which Node
could never load. Declaration builds now emit both sides from the same
analyzed program and use the existing implicit runtime names. No TypeScript
compiler is required in the VexaScript declaration emitter.

The first successful round trip hid an upstream checker failure. A checked
Go call to `scale("two", { size: 3 })` was accepted even though the generated
signature requires a numeric first argument. The checker explicitly skipped
package imports. Direct package functions now use the same argument checks as
project imports, retaining the existing overload guards. A failed fresh build
must leave no declaration artifact.

Strict consumption also caught duplicate exports from a local export list
and an invalid optional parameter before a required one. A defaulted
parameter in that position accepts `undefined` but keeps its argument slot.
Private class members and unexported namespace helpers stay out of the
declaration, while private constructors remain inaccessible.

Copying a mixed import directly left a source method named `twice` in the
declaration, although the generated module exports `number$$twice$$void`.
Both emitters now reuse their JavaScript import bindings and add the erased
type imports separately. The consumer calls the method across modules and
executes two overloads. Its negative checks also catch lost `readonly`
modifiers, index signatures and a widened overload return. A conditional
branch such as `T extends number ? [T] : [string]` exposed a second ambiguity
with optional array elements. Both forms now compile together.

The initial visibility audit found that both parsers rejected the documented
top-level `private fun hidden(): string => "secret"` with MYL1000. This
required preserving visibility through parsing and export planning. The
declaration tests also exercise class and namespace privacy independently.

## Limits

Use the option on individual checked `.vx` files. It does not roll up a
bundle or install declarations for other modules. Explicit annotations
provide the most precise public contract when inference is incomplete.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, pnpm 10.28.2, Go 1.27.5, TypeScript 5.9.3
