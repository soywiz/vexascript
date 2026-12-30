# Shared class contract checks and imported field inference

## Reproduction

The two compilers at `50c13544` both accepted a concrete leaf after an
intermediate class made an inherited method abstract again. Both accepted a
static method for an instance obligation. Conversely, an instance method with
the name of a static base method produced an unnecessary override warning.
A single shared negative fixture checks six errors in both CLIs and both
language servers. The positive fixture executes inherited and static methods
and uses a constructor property to implement an abstract field.

Run from the repository root with a fresh Go executable.

```sh
go build -o dist/vexa-go ./vexa-go/cli
VEXA_GO=dist/vexa-go node --import tsx --import ./scripts/registerTextModuleLoader.cjs --test --test-reporter spec --test-name-pattern 'class-inheritance|annotation-rest|annotation-diagnostics|imported-field-initializers' vexa-ts/cli/parity.test.ts
```

## Diagnosis and changes

Collecting all concrete names across a hierarchy discarded the precedence
of each declaration. Filtering out static members alone still left the
redeclared method satisfied by the oldest implementation. Both checkers now
walk from the direct parent outwards once and record an obligation when
the closest declaration is abstract. The current class supplies its own
concrete members separately. This keeps the declaring class available for
the diagnostic and the editor's implementation action.

Instance and static lookups have separate contract results. Ordinary member
queries keep their existing behavior. The TypeScript checker previously
rebuilt signatures locally for overrides. It now reuses the class member
resolver, including type substitutions. The Go resolver traverses parents
with the same requested side and a per-query cycle guard.

The split into paired modules exposed a separate bootstrap bug. TypeScript's
own checker passed the moved code, while the VexaScript TypeScript backend
reported three unknown receivers for `has` and `get` across module boundaries.
The same small registry failed on the previous revision. The loose
initializer path knew class names but missed constructors specified by
interfaces. It now instantiates the declared construct signature. Arity
selects among overloads when the imported initializer has no local scope.
Visiting its argument expressions in the importing file would bind them in
the wrong module.

A proposed mixed fixed and rest annotation probe hit the primary constructor
grammar before either checker ran. A rest-only annotation isolated the actual
difference. Go treated a named array as a single element and accepted a
scalar. Both checkers now validate the full array for a named argument and
each element for positional arguments. The TypeScript implementation shares
one mismatch check among the argument paths.

## Structure and verification

Sixteen additional analysis modules have counterparts in both trees. The
architecture test checks both directions, with the remaining four TypeScript
and eighteen Go modules listed explicitly. The checker still owns caches,
scope and issue collection. The extracted functions use that shared state
through a type-only dependency. Comparing production and support modules
with the TypeScript and Go parsers found 213 paired paths and 341 matching
function or method names ignoring case, up from 197 and 311. Name counts
alone cannot establish semantic equivalence.

The VS Code Extension Development Host used a temporary workspace and switched
from Go to TypeScript and back. Each pass produced the same six errors,
cleared them on edit, restored them on undo and offered an implementation
for `Leaf.run`. In separate temporary Pixi profiles, Command-click returned
10, 3, 5 and 10 references on `x`, `operator+`, `addTo` and `x` again.
The first ad hoc Chrome bundle used the Node declaration host and failed in
the worker before initialization. With the web editor's declaration aliases
and a same-origin worker, Chrome matched the diagnostic transcript and
executed both valid examples.

The strict bootstrap produced matching first bundles and a common fixed
point for TypeScript, Go and the esbuild seed. Both VexaScript checkers
compiled the compiler graph without diagnostics.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5
