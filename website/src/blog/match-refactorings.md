---
layout: blog-post.njk
title: "How the editor converts if chains and match expressions"
date: 2026-12-20
category: Editor tools
summary: "See when an if chain can use a subject match, when the original conditions must stay, and why the reverse edit sometimes adds parentheses."
tags: blog
permalink: /blog/match-refactorings.html
---

VexaScript [added quick fixes for conditional chains](https://github.com/soywiz/vexascript/commit/539d2996)
on September 1, 2026. A [December 13 update](https://github.com/soywiz/vexascript/pull/213)
brought both language servers a shared set of checks for the edits. The
interesting question is what a refactoring has to preserve when a branch
returns a value inside a larger expression.

## **A single subject for several comparisons**

Place the cursor on a branch of this chain in a `.vx` function. In VS Code,
open Quick Fix and choose **Convert if chain to subject match**.

```vexa
if (kind === 'player') return 0xffffff
else if (kind === 'enemy') return 0xff6b6b
else return 0x44556f
```

The result evaluates `kind` once and compares it with each pattern.

```vexa
match (kind) {
  'player' -> return 0xffffff
  'enemy' -> return 0xff6b6b
  else -> return 0x44556f
}
```

This example uses a local name and distinct string literals. Replacing
`kind` with `nextActor().kind` changes the question. The original code
could call `nextActor()` twice. A subject match would call it once.

## **Comparisons that need their original conditions**

Literal patterns compare values using `Object.is`. JavaScript has several
ways to compare values, and they disagree in cases that are easy to miss.

| Operands | Original test | Literal pattern comparison |
| --- | --- | --- |
| String and number | `'1' == 1` is true | `Object.is('1', 1)` is false |
| Signed zero | `-0 === 0` is true | `Object.is(-0, 0)` is false |
| Two strings | `'enemy' === 'enemy'` is true | `Object.is('enemy', 'enemy')` is true |

For a chain using `==`, **Convert if chain to condition match** keeps
the tests intact. Here the string `'1'` still selects the first branch.

```vexa
val score: int | string = '1'
val message = match {
  score == 1 -> 'one'
  score == 2 -> 'two'
  else -> 'other'
}
```

## **Converting back inside an expression**

Consider this calculation from the
[shared edit fixtures](https://github.com/soywiz/vexascript/tree/main/testFixtures/parity/match-actions).

```vexa
val result = 10 * match {
  ready -> 2
  else -> 5
} + 1
```

**Convert condition match to if chain** produces the following expression.

```vexa
val result = 10 * (if (ready) 2 else 5) + 1
```

The parentheses keep the addition outside the conditional. The two
possible results are `21` and `51`. A test that only parsed the new code
would miss a change in which branch receives the addition.

## **When the editor leaves the code alone**

The reverse fix uses `is` to keep the semantics of subject patterns.
A subject that calls a function or reads a member may need a temporary
variable to preserve the number of evaluations. A binding introduced by
one pattern also has a limited scope. The editor withholds conversions
that would lose these guarantees.

The [investigation](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-13-match-conditional-quick-fix-equivalence.md)
records why the fixtures check both the replacement text and the result
of executing representative programs. To review a similar change, try
a value that makes two equality operators disagree and a branch inside
a calculation. Both tests are small enough to run before accepting the edit.
