# Language design decisions after the compiler parity audit

## Status

* [ ] Active

## Scope

The examples in the first section use existing syntax. The remaining sections
describe design options. They do not reserve keywords or introduce globals.

## Algebraic types, pattern matching and Result

A discriminated union already models successful and failed computations. It
works in ordinary TypeScript declarations and needs no runtime support.

```ts
type Result<T, E> =
  | { kind: "ok", value: T }
  | { kind: "err", error: E }
```

See [the executable example](../../testFixtures/parity/generic-extension-and-result.vx)
and [the two invalid branches](../../testFixtures/parity/match-record-narrowing.vx).
An explicit fallback keeps code valid when the subject comes from untyped
JavaScript. A failed pattern with several fields need not rule out a variant.
For example, failure of `{ kind: "ok", value: 1 }` still permits success with
a different value.

Prefer a library module exposing the structural alias and constructors as a
first step. Decide whether an exhaustive match without a fallback should be
required, warned about, or left unchanged. Restrict any proof of exhaustiveness
to closed unions with finite literal tags. Test open records, unknown tags,
generic aliases, nested patterns, imported declarations and fallthrough.
A new propagation operator also requires a policy for early exits across
lambdas, async functions and `defer`.

## Generic extensions and delegation

Keep the declared receiver arguments when formatting, checking and generating
editor signatures. Resolve them before contextual inference. Preserve the
ordinary assignment value when a delegated setter returns nothing. The
[write test](../../testFixtures/parity/delegate-write-results.vx) counts reads,
writes and receiver evaluations independently.

Before allowing distinct overloads selected solely by nested generic receiver
types, specify how to choose between them across imports. Runtime extension
names erase type arguments. Two declarations can therefore have the same
JavaScript name even though their source signatures look different.

## Structured concurrency

Existing async functions return promises. A rejected `Promise.all` does not
cancel outstanding work. Prototype a scoped library API with an explicit
`AbortSignal` passed to each child. On failure, abort siblings and wait for
all children before leaving the scope. Decide whether secondary failures
should be collected in an `AggregateError` and how caller cancellation
interacts with cleanup. Test a sibling that ignores cancellation, a nested
scope, an already aborted parent and two simultaneous failures in both
Node and a browser. Keep implicit cancellation out of ordinary async calls.

## Macros

Annotations carry metadata and decorators execute at runtime. Neither defines
an expansion model. If compile-time generation is needed, start with
declarative, hygienic templates over parsed nodes, a deterministic expansion
budget and source locations for both generated code and the invocation.
Specify expansion order, editor navigation and whether expansion precedes
declaration generation. Compare identical expansion trees and diagnostics
in both compilers and the browser. Avoid executing arbitrary project code
during completion or opening a file.
