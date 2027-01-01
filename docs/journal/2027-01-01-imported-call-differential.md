# Imported calls across edits and overload declarations

## Reproduction

The generated three-file project opens the consumer, follows an imported
function through a barrel, edits a declaration or argument in memory and
undoes it. A second pair of stdio servers starts from the edited text.
Each case compares both backends and the independent snapshots. Seeds 3,
29, 36, 68, 132 and 164 cover cycles, named and star exports, aliases,
inferred results and constrained type parameters. The editor tests also
replay an overload and an optional argument.

Go accepted wrong primitive arguments across project imports. Its hover
could report an unknown result even when the declaration or its inferred
export carried a concrete type. The original validation path handled inline
import annotations and contextual object literals but skipped scalar
arguments. Merely forwarding every imported call to local validation produced
false positives on structural arguments in the checked compiler and checked
multi-implementation calls against the first declaration. The shared argument
checker now retains the declaration and caller scopes separately. Project
imports validate resolved primitive parameters and keep contextual checks
for object literals. Imported hover and signature help use the same
declaration projection.

## Ambient declarations

Parsing more declaration syntax exposed previously ignored Node signatures.
A restricted overload-only change initially failed because parsing a dotted
export alias discarded the rest of the enclosing module, including a global
encoding union. Named imports through an ambient barrel also skipped its
star exports. After fixing both paths, object literal options still selected
the first overload after their flags widened to boolean. Overload checks now
compare preserved literal fields with the parameter alternatives. A unique
literal tag supplies callback context before the callback body is checked,
and a parameter typed with `typeof` an imported function retains its overloads.

The isolated Go regression checks three return types, a callable parameter,
and the two contextual callback parameters. VexaScript's TypeScript backend
still needs separate investigation of a cross-module ambient type alias
through a star barrel. It treated the alias as an object when the alias
denoted a union of number and string.

## Single implementation overloads

The direct calls in the TypeScript audit exposed `any` results and a missed
invalid boolean in Go. Matching the existing TypeScript name mangling made
the direct examples agree, but a first-class alias crashed on both runtimes
because the compiler changed the name of the only body. The emitter and
implicit export planner now count bodies. Static overloads describe the
public signatures without forcing runtime renames. Multiple implementations
still receive distinct names. Immutable aliases retain signature selection.

The direct number, string and boolean cases, two arity errors, and two alias
cases agreed with the official TypeScript checker and produced matching
backend snapshots. The shared CLI fixtures cover execution and diagnostics.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — macOS arm64, Node 24.24.0, Go 1.27.5, TypeScript 5.9.3
