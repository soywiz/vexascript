# Evaluate compound assignment references once

Testing 75 small programs against Node uncovered two failures in both backends.
Both rejected the equals sign after `**`. The Go lexer comment suggested the
parser joined those tokens, but neither parser recognized the assignment.
The TypeScript formatter could also split `^=`, turning a valid program into
invalid source. The shared cases cover lexing, right associativity, regex
literals, BigInt, formatting, semantic token ranges and running a `.ts` file.

Ordinary JavaScript writes passed after the parser fix. That hid a separate
problem in the translation to operator methods. Given values 2 and 10,
`base().items[index()] **= new N(3)` wrote 1000 to the first slot when
`index()` incremented on each call. Both emitters copied the left expression
into the read and write positions. The same issue affected `+=` and `*=`.

Integer updates already reserved temporaries in the surrounding scope. Sharing
that path for compound writes preserves `await` on the right, caches the receiver
and computed key, and keeps `super` in member position. The regression checks
both the stored value and the value returned by the expression.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
