# Checking overloaded constructors in imported declarations

## What the editor exposed

The completion and diagnostic probes passed on Kysely and Three.js. Comparing
the actual inlay hints in VS Code revealed that Go omitted `args:` in Kysely
and `color:` in Three.js. Both constructors had multiple signatures. Go
discarded the parameter list when it saw a second constructor. TypeScript
used the first declaration, which happened to give the expected labels in
those two examples.

The first reduced test copied only the declarations. Neither server resolved
the package. Supplying its `package.json` with a `types` entry made the case
representative. TypeScript then reported spurious argument errors for a
valid three-channel color and for a number passed to a choice of string
and number constructors. Go returned no parameter hints.

## Change

The TypeScript checker reuses its construct-signature selector and records
the selected overload with the other call resolutions. Class type arguments
belong to the class. Filtering candidates by the number of method type
parameters would discard valid signatures. Go uses its argument matcher and
retains the selected constructor at each call site for inference and hints.
The ordinary argument checker still handles calls with no matching signature.

The first checked Go build of the TypeScript compiler reported MYL2004 on
`resolution?.isConstructor`. Giving the new defaulted parameter property an
explicit `boolean` annotation made its type visible to the native checker.

The first six calls passed, but reversing the object shape in a generic
constructor exposed another issue. TypeScript rejected a valid second
signature because it compared an argument to the unbound class parameter.
Go lost the inferred type argument when the evidence was a property of the
object. Both checkers now consider the supplied class arguments when matching
signatures. The Go constructor path reuses generic call inference for object
fields. The test checks the inferred instance types alongside the labels.

## Regression coverage

* `lsp-inlay-constructors` checks nine calls, thirteen parameter labels and
  nine inferred types. It covers explicit
  and implicit construction, a generic class, optional arguments, different
  arities and equal arities distinguished by argument type. It also checks
  that the valid calls produce no diagnostics.
* `constructor-overload-invalid` passes a boolean to a class accepting a
  string or a number. Both CLIs must report MYL2008 and MYL2000 at the
  argument and exit with failure.

With the rebuilt Linux x64 VSIX, the default Go backend and the explicit
TypeScript backend each returned 291 identical hints across the 12 samples
in the extension's `VEXA_HINTS_ONLY=1` run. The previous counts were 289 and
291 respectively. Compare each label, position and hint kind, since equal
counts can still mask a wrong overload. The harness also reads the hints
twice and checks for transient diagnostics.

The strict bootstrap produced the same compiler from TypeScript, Go and the
independent esbuild seed. Both checked builds reported zero diagnostics.
The fixed point was
`42994a2854bcd03aca728b57765a5091ec1eecd2242f17c5bc16c1c7d42bc92f`.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — Linux x64 Cloud, Node 24.22.3, Go 1.25.5 and VS Code 1.151.1
