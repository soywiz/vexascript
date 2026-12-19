# TypeScript compatibility and Question Kingdom overrides

## What the samples exposed

Question Kingdom produced 49 missing-override warnings across 20 files.
Adding the modifiers exposed ten errors. Both compilers compared parameter
counts even though a method is allowed to ignore trailing arguments supplied
by a base or interface caller. Adding unused parameters to game methods
would have hidden the checker bug. Both checkers now share the same rule
across abstract methods, ordinary overrides and implemented methods within
their respective implementations. Keep negative diagnostic and quick-fix
fixtures for incompatible types, extra required parameters and an optional
parameter made required.

## Why comparing the backends alone missed bugs

The two backends agreed on the wrong result for a single shorthand property.
The shared braces fixture even expected `undefined` when reading
`standalone.it`. A callback context can select a brace lambda. With no
callback context the same syntax constructs an object. Determine whether a
concise arrow needs parentheses from the emitted expression, since its parse
node can still represent either form.

The new runtime cases opt into an additional TypeScript check. For each
target, compare emitted JavaScript in TypeScript mode against checked
VexaScript, and run the reference TypeScript transpiler against the same
expected console output. A separate local comparison built these inputs with
TypeScript 6 under strict checking. Use the same output basename for all
routes, or the source map URL alone produces misleading byte differences.

## Parser and checker findings

- Recognizing a keyword by spelling alone turned ordinary calls such as
  `defer(1)` into deferred work. Check declaration and expression context,
  including when a generic call begins with `fn` or `val`.
- Accepting a generic arrow in the parser alone leaves JSX tokenization and
  type parameter resolution broken. Cover all three steps, including the
  formatter's handling of modifiers, defaults and trailing commas. A colon
  after a parenthesized expression alone also matched the JSX text in
  `<p>(draft): Title</p>`. Require the actual arrow before a closing tag.
- Recognizing accessor signatures alone left Go comparing properties as
  functions. Check object assignments, including callable fields in generic
  interfaces and a method that uses `this`.
- A closure can capture a later local. Keep a direct read before the
  declaration in the negative fixture, and test the closure separately.
- A tagged template must receive its raw segments. Hono's dedent function
  takes one string and therefore needs explicit call parentheses. The
  Collections benchmark caught a second ambiguity. A newline alone does
  not separate an initializer from a following template. A semicolon
  preserves the intended implicit return, as in the TypeScript sample.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
