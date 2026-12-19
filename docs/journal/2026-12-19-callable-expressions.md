# TypeScript callable expressions and object accessors

## How the failures surfaced

Small examples compared the TypeScript and Go CLIs with official TypeScript
and executed the generated JavaScript. Looking at parse success alone missed
a getter emitted as a method. Reading the property produced a function.
The Go parser rejected the same object. A typed receiver exposed another
difference. Go included `this` in the JavaScript parameter list while the
TypeScript binder skipped the receiver when declaring local names.

Preserve accessor kind through lowering and emission. Resolve getters as
properties and keep the receiver separate from positional parameters.
Object methods can run after fields further down the literal are initialized.
Visiting only preceding fields produced a false missing-property diagnostic.
The formatter needs the whole function signature and body, including a
receiver annotation and method type parameters.

## What narrower probes missed

- Counting angle brackets and parentheses misclassified generic arrows with
  delimiters inside strings and comments as JSX. Reusing the ordinary Go
  comment reader during speculative lookahead then broke JSX containing
  literal `/*`. Defer unterminated-comment errors until committed lexing.
- Accepting a template after type arguments fixed simple calls. A tag with
  `$amount` still read a variable because the preceding token was `>`.
  Keep raw segments separate from VexaScript shorthand expansion.
- Checking printed callback results missed a leaked type parameter. Assigning
  the result of `map` to a typed array exposed it. An incorrect return type
  on a function with a callback before its data argument exposed another
  gap. Infer the data argument before specializing the callback. A dependent
  `keyof` constraint likewise has to wait for the object substitution.
- Filtering receivers from every Go signature broke LSP completion details
  for `Array.flat` and `Function.call`. Preserve the declaration for display
  and derive positional parameters for invocation and JavaScript emission.
- Keep positive execution fixtures and negative diagnostic fixtures together.
  A checker that widens everything to `any` can pass the positive examples.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
