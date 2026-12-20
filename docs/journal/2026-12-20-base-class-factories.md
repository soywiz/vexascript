# Evaluate base class factories in the correct order

The TypeScript parser stopped before the parentheses in `extends base()`.
The VexaScript parser accepted them, then both emitters generated a call to
`super` for every instance. That path is still needed for a primary
constructor and for an ordinary base class with fixed arguments.

The checker now resolves a callable base through normal call analysis. The
return type determines the inherited constructor, including the argument
checks for `new Child(...)`. The fixtures test both calls independently,
a member receiver, generic arguments, an explicit constructor and a mixin
returning an anonymous subclass. The positive examples also ran with
TypeScript 6.0.3 in strict mode.

Moving the call into the emitted class alone would still evaluate member
decorator expressions too early. The shared helper accepts the evaluated
base between the class and member expressions. Two instances in the test
catch a repeated call as well as a lost constructor argument.

## Keep function parameters independent of return inference

The TypeScript backend rejected `true` for a defaulted boolean after a
guard returned early. An explicit type on the parameter hid the problem
in the checked compiler build. Reconstructing the signature after body
analysis had copied a branch-local refinement to the caller. Capture the
parameter types before visiting the body and reuse them when the return
or generator element type becomes known. The shared case covers ordinary
functions, arrows, function expressions, methods and generators.

## Check the editor separately

Both command lines accepted the example, yet VS Code reported four extra
argument diagnostics on the two calls to `new Child("Ada")` and
`new Child("Grace")`. The editor rebuilt a zero-argument constructor from
the empty subclass. It also offered only `constructor` on an instance with
inherited members. Reuse the checked base declaration in the editor and
walk implicit constructors until an explicit or primary constructor is
found. Both language servers now complete the inherited field and method
and return the same definition range in the shared protocol case.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
