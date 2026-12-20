---
layout: blog-post.njk
title: "What Question Kingdom caught in both VexaScript compilers"
date: 2026-12-20
category: Testing
summary: "A browser game exposed missing constructors, duplicate reads and a receiver that disappeared from the generated JavaScript."
tags: blog
permalink: /blog/question-kingdom-compiler-tests.html
---

On September 2, 2026, [Question Kingdom](https://github.com/soywiz/vexascript/tree/main/samples/question-kingdom)
joined the repository as a runnable example in commit `84842504`. The game
uses PixiJS 8 to draw a side-scrolling world and Box2D to simulate movement.
By December 19 it was helping test the same program in two compilers and
two build systems.

## **A successful build can still fail at startup**

The Go bundler first stopped on an imported stylesheet. Once it could
include styles and text assets, the next run exposed 54 more errors.
Switching off semantic checks let the team inspect the generated
JavaScript. Both compilers could then finish a bundle. Neither bundle
started the game correctly in Chromium.

| What failed | What the compiler needed |
| --- | --- |
| The Go output called `DOMParser` as a function | The browser declaration that identifies a constructor |
| The TypeScript output called Pixi's `Application` as a function | The imported class declaration |
| An inherited `..addTo` call failed | The receiver selected during type analysis |

VexaScript lets you omit `new` when the compiler knows you are calling
a constructor. JavaScript still requires it for these classes. A
transpile-only build therefore needs enough type information to decide
which JavaScript expression to write.

## **Reducing a game failure to one score update**

In the [score regression](https://github.com/soywiz/vexascript/blob/main/testFixtures/parity/game-score.vx),
the block after `Hero(45)` uses `it` for the newly created hero. The
teammate lookup returns a hero on the first call and nothing on the second.

```vexa
class Hero(var score: number)
const copy = Hero(0)
let calls = 0
func teammate(): Hero | undefined {
  calls++
  return calls == 1 ? copy : undefined
}

const leader = Hero(45). { teammate()?.score = it.score }
Hero(90). { teammate()?.score = it.score }
console.log(leader.score, copy.score, calls)
```

The expected output is `45 45 2`. The first assignment copies the leader's
score. The second skips the write. Each lookup runs exactly once.

Originally both compilers emitted identical JavaScript. Both lost the
binding for `it` when they introduced a temporary variable for the
optional assignment. A byte comparison passed. Executing the program
caught the missing name.

## **Keeping the full game in the test plan**

The [December investigation](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-19-browser-game-parity.md)
records a separate failure in the production Vite builds. A repository
ignore rule excluded the plugin configurations. The command-line
compiler never read those files, so its tests could all pass.

CI now builds the Vite plugin and the production game. For a local
interaction check, run these commands from the repository root.

```sh
pnpm build
pnpm --dir samples/question-kingdom install --frozen-lockfile
pnpm --dir samples/question-kingdom dev
```

Use the arrow keys to move. The original browser check also exercised
jumping, the physics view, pause and restart. That was a manual check
with remote font CSS stubbed out. CI's production build covers a
different part of the system.

A small executable test can tell you exactly how often a lookup ran.
The complete game tells you whether a real project can find its assets,
load its packages and create the first frame. Keeping both made the
next failure much easier to locate.
