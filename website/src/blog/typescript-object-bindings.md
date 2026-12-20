---
layout: blog-post.njk
title: "Migrating object bindings and numbers from TypeScript"
date: 2026-12-20
category: Language guide
summary: "Use a colon to rename a destructured field, a double colon to annotate it, and an explicit suffix when you need 32-bit arithmetic."
tags: blog
permalink: /blog/typescript-object-bindings.html
---

On December 19, 2026, [both VexaScript parsers](https://github.com/soywiz/vexascript/pull/230)
adopted TypeScript's rule for renaming an object field. The change matters
when you move code from `.ts` to `.vx`. It also requires a small edit in
older VexaScript files that put a type after the field name.

## **Which name does a binding introduce?**

```ts
const player = { score: 42, life: 4 }
const { score: points } = player
console.log(points)
```

This prints `42` in both languages. The key on the object is still
`score`. The variable introduced in the current scope is `points`.

Previously the VexaScript parser read `points` as a type applied to the
variable `score`. A natural way to try to recover old code would be to ask
whether the name after the colon refers to a known type. But even
`const { tag: string } = data` is legal TypeScript. It creates a variable
called `string`. Guessing from known types would change what the program
means when a new type comes into scope.

## **Where to put a type**

VexaScript uses `::` for a type attached to an individual field. The outer
annotation on a pattern still uses a single colon.

| Intent | Binding | Language |
| --- | --- | --- |
| Keep the key's name | `const { score } = player` | Both |
| Rename the field | `const { score: points } = player` | Both |
| Type the whole pattern | `const { score }: { score: number } = player` | Both |
| Type one field | `const { score :: number } = player` | VexaScript |
| Rename and type one field | `const { score: points :: number } = player` | VexaScript |

For an older `.vx` parameter such as `{ life: number }`, first decide
which variable the body uses. If the function reads `life`, migrate it
to `{ life :: number }`. A search-and-replace across every colon would
also rewrite valid aliases and whole-pattern annotations.

The same syntax works in parameters and declarations. The
[shared runtime case](https://github.com/soywiz/vexascript/blob/main/testFixtures/parity/runtime/destructuring-fields.input)
uses both and checks the three values printed by the program.

```vexa
const player = { score: 42, life: 4 }
const { score: points :: number, life :: number } = player

function report({ score: total :: number, life :: number }) {
  return total + life
}

console.log(points, life, report(player))
```

The output is `42 4 46`. Both compilers also have to agree on which token
covers the annotation. The [migration notes](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-19-object-binding-colons.md)
explain why editor ranges changed even for code that ran correctly.

## **When an integer-looking literal means number**

An [August 31 change](https://github.com/soywiz/vexascript/commit/52890ef6)
addressed another difference that can survive a file rename. A game loop
using `1 / 60` needs a fraction of a second. Treating the two literals as
integers could leave the loop with a step of zero.

```vexa
const frameSeconds = 1 / 60
const wholePages = 7i / 2i
const wholeSeconds = int(3.75)
```

The first expression uses JavaScript numbers. The second uses signed
32-bit integers and yields `3`. The third explicitly converts the value
to `int`. Unsuffixed hexadecimal and binary literals also use `number`.

These rules cover two common migration hazards. When porting a module,
check the names in scope after destructuring and test arithmetic
with a result that has a fractional part.
