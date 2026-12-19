# Preserving expression boundaries

## How the differences surfaced

Running short programs through TypeScript and both VexaScript backends
exposed several errors that a successful build concealed. For example,
the JavaScript spelling `--n` is legal but mutates the operand of `- -n`.
Recording the operand after evaluation catches that change. Comparing only
array values also hid a missing final hole. Check length and index presence.

## Why ordinary precedence was insufficient

Parentheses around an optional chain change its behavior even when its
surrounding operations have identical precedence. The first attempt fixed
JavaScript emission for `(obj?.a).b`. Both checkers still accepted an unsafe
read on a nullable object and rejected a valid update after a grouped
receiver of type `any`. The checker and emitter now consult the same AST
predicate in each implementation. Retaining the closing parenthesis also
puts the diagnostic on the access operator, where the editor needs it.

The formatter previously inferred parentheses by looking for neighboring
characters. It mistook call delimiters for grouping and missed groups in the
first argument. The parser now records explicit groups without changing
serialized AST fixtures. The formatting tests include a conditional used
as another condition, optional calls and a first argument with nested groups.

## Other regression checks

A comma expression must remain one expression in concise arrow bodies,
computed object keys and loop sources. Exercise side effects and returned
values together. The final key determines the property name.

A braced Unicode escape can use more than four digits and produce two UTF-16
code units. Check for an empty escape and overflow while reading each digit.
The native lexer must retain individual surrogate code units in traditional
four-digit escapes, so decoding every escape as an independent rune would
lose data. Compare a surrogate pair with its code point spelling.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
