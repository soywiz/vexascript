# TypeScript decorator compatibility

## Reproduction and contract

A two-line method decorator changed the return value from 2 to 12 in
TypeScript. Both VexaScript checkers initially rejected the value name as an
unknown annotation. Transpile-only builds silently removed the decorator.
A declared annotation has compile-time semantics. A runtime decorator must
survive lowering, including the difference between `@make` and `@make()`.

TypeScript 6.0.3 supplied the runtime oracles. Compile the shared source as a
`.ts` file with `--strict --target es2022 --module esnext --skipLibCheck`,
adding `--experimentalDecorators` for classic fixtures and
`--emitDecoratorMetadata` for the metadata case. Run the generated JavaScript
and compare stdout with the corresponding shared expected file. The sealed
class case additionally compares the entire generated JavaScript from both
backends. A single-argument class decorator can succeed under both APIs, so
the sealed class alone is insufficient to identify the calling convention.

## Failure modes

- A class decorator that returns a subclass exposed missing class expressions
  in Go. Both emitters need the class expression for the replacement path.
- A bound method detached from an instance exposed a Go inference issue.
  The class binding stored a result type for calls. Reading that same method
  as a value needs its full signature. A separate minimal test leaves
  decorators out of the picture.
- Updating the input object of a standard auto-accessor in place made the
  replacement getter call itself. Each decorator now gets a snapshot of the
  previous pair. The regression checks both the setter and the getter.
- Scoped TypeScript emitter state is copied on entry to a block. Recording
  a helper on the temporary state emitted calls without the helper. The
  module now owns the shared helper state across nested emission scopes.
- Cloning parameter nodes during lowering lost their decorators. The classic
  order fixture checks parameter factory evaluation and application at both
  a method and a constructor, including transpile-only builds.
- A rebuild with unchanged source reused a module compiled with the previous
  decorator options. The cache key now covers the decorator flags and other
  code generation options. The regression alternates standard, classic and
  metadata emission without editing any files.
- A named class expression has an immutable self reference. After a class
  decorator returned a subclass, instance and static methods still read the
  original constructor. The replacement fixtures now verify identity in both
  modes and cover two members sharing a name on opposite sides of the class.
- Evaluating only decorated computed keys up front reordered the side effects
  of other keys. All computed keys now share the same ordered list with the
  decorator expressions. A private method test also checks the observable
  function name and a collision with generated names.
- Moving every exported class annotation to the declaration changed the FFI
  AST contract. Exported ambient classes retain the original wrapper metadata.

## Expression and callback follow-up

A separate differential run compared 28 programs to TypeScript 6.0.3. After
the initial runtime work both checkers still failed five. The parser treated
generic factories as JSX, only accepted names after `@`, and expected a name
after `export default @dec class`. A decorator on a class expression needed
an expression path through analysis and emission. Reading `arguments.length`
also failed inside an ordinary function. Both backends now match the runtime
output for all 28 cases in checked and transpile-only builds.

An early parser fix only checked the value of the next token. The checkers
then failed to compile the parser's own string literal `"@"`. Require a symbol
token at the start of the decorator. The new cases include a collision
between an auto-accessor backing field and an explicit private field.

The separate route registration sample stored a callback returning
`method.call(this)` in a typed map. TypeScript's VexaScript checker inferred
`unknown` and Go let invalid arguments through. Derive the call signature
from the declared function and put the explicit receiver before the ordinary
parameters. A minimal fixture checks both the argument and result diagnostics.
The injection sample exercises classic reflected constructor metadata.

## Classic default exports and signature diagnostics

A classic decorated anonymous default export used the class expression
emitter. Early returns for expressions silently dropped its decorators.
TypeScript treats this position as a declaration. A local binding now gives
the helper a constructor and keeps the generated name out of the module.
The tests exercise both placements of `export default` and a decorated
constructor parameter.

An accessor pair with the setter first exposed a separate duplicate getter
binding. The getter supplies the read type in either order. The metadata
generator must also inspect the paired setter for the parameter list.

Three negative programs triggered 17 errors in TypeScript 6.0.3. VexaScript
previously accepted them and could throw during class initialization. The
new checks cover required parameter counts, incompatible built-in contexts,
primitive return values and classic-only target restrictions. Running the
Go field pass before the method pass initially reported the same errors in
a different order. Check member decorators together in source order.

## Playground and editor checks

The single-argument sealing example worked even when the Playground ignored
the selected calling convention. Checking `arguments.length` exposed that
the worker and browser bundle both used standard mode. Both now resolve
workspace settings and leading Playground directives through the same VFS.
A local edit normally reuses external analysis inputs. Switching decorator
mode must invalidate that cache even when imports stay identical.

The editor resolved a definition from `@logged` but offered no completion
after `@lo`. The annotation path only inspected annotation declarations.
Both implementations now inspect visible signatures, including imported
aliases and factories. In Go, recovering a bare `@` by parsing a placeholder
without analysis recovered the annotations but lost the decorators. Opening
the recovered document with imports restored lexical scope. Verify both
the bare trigger and a partially typed name.

Chromium verified a standard / classic / standard switch in a single model,
then ran the sealing and constructor injection examples using a virtual
`tsconfig.json`. VS Code checked completions, definition and error recovery
in an isolated extension host with word suggestions disabled.

## Remaining scope

The compiler emits both calling conventions. TypeScript has more extensive
checks for generic decorator return types, and reflection metadata for
complex aliases and erased declarations can differ. The shared fixtures
exercise specific behavior and cannot establish complete language parity.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
