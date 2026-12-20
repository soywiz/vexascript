---
layout: blog-post.njk
title: "Why the first Zod completion waited for diagnostics"
date: 2026-12-20
category: Editor performance
summary: "How VexaScript answers a member request before the rest of a module finishes checking, with separate measurements for VS Code and Monaco."
tags: blog
permalink: /blog/zod-editor-performance.html
---

On December 20, 2026, [PR #241](https://github.com/soywiz/vexascript/pull/241)
changed how the VexaScript language server schedules work. In a running
VS Code session the median wait for `PublicUserSchema.parse` fell from
1,162 ms to 172 ms. The built-in TypeScript provider took 182 ms in the
same comparison.

## **What the cursor was waiting for**

The [Zod sample](https://github.com/soywiz/vexascript/tree/main/samples/zod)
imports a schema that selects three fields from a larger user record.

```vexa
export const PublicUserSchema = UserSchema.pick({
  id: true,
  name: true,
  role: true
})
```

When the editor opened the file using that schema, it asked for errors
first. The member request arrived during the check and joined the work
already in progress. That saved a second analysis, but forced the list to
wait for every remaining schema, the model definitions, the parsing
helpers and the transforms.

A trace of the built-in TypeScript 6.0.3 server showed it opening the Zod
project on demand in 62 ms and handling the completion in another 27 ms.
Those are individual server operations. A separate VexaScript trace
spent about 1.1 seconds resolving and checking the imports alone.

## **Returning a list while checking continues**

The editor verifies that the name under the cursor refers to the import.
A local variable with the same spelling must win. For a directly imported
constant with a known interface, the checker can now pause after a
top-level statement, supply the type and continue with the same scope.
Only the finished analysis enters the document cache.

Making imports faster exposed a scheduling problem. With the declarations
already in memory, there was no file read to give the incoming completion
request a turn. In one run VS Code still waited 644 ms. The checker now
offers a chance to process requests between statements.

The desktop server can also prepare types for a few named imports shared
by sibling files during a quiet period. This uses CPU and memory before
the user opens those files. The first experiment selected only one
import. In the full repository it picked Box2D, used throughout Question
Kingdom. The current implementation considers up to four groups, checking
for edits and a 250 ms budget between groups.

## **What changed in VS Code**

Each cell is a median in milliseconds across three fresh VS Code 1.151.1
processes on Linux. We rotated the provider order and used identical
source text and packages. The running-editor sequence opened Hono, Drizzle,
Kysely and Effect before Zod. In the activation test Zod opened first.

| Zod operation | Built-in TypeScript | VexaScript before | VexaScript after |
| --- | ---: | ---: | ---: |
| First suggestion, running editor | 182 | 1,162 | 172 |
| First suggestion, including activation | 1,788 | 2,343 | 1,142 |
| Repeat at the same position | 8 | 6 | 6 |
| Complete a typed prefix | 50 | 20 | 20 |
| Complete after editing another line | 46 | 178 | 124 |
| Display a new type error | 373 | 360 | 326 |
| Clear the error after undo | 358 | 367 | 321 |

The times include communication with the extension and stop when the
provider returns the expected suggestion. They exclude drawing the list.
The difference between 172 and 182 ms is small relative to the spread
across sessions. In three other VexaScript sessions the
running-editor measurement ranged from 229 to 335 ms.

In a separate check, all 62 suggestions matched the earlier VexaScript
response byte for byte. The original `.vx` file in the full repository
took 282 and 344 ms after the change. A different edit still leaves a
visible gap to TypeScript. The [full results](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-20-zod-first-completion.md)
include individual timings and a slower Hono startup in this series.

## **What was different in the browser**

Monaco runs the TypeScript implementation in a browser worker. Its
[separate Chromium measurements](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-12-20-monaco-session-reuse.md)
exposed a different cost. Repeating a request on unchanged text could
spend 789 to 898 ms resolving imported modules again.

The worker now shares pending analysis and reuses resolved imports after
an edit to the function body. In three fresh Chromium processes, median
repeated completion on Zod fell from 915 to 58 ms. On Hono it fell from
186 to 18 ms. First use still cost 1,080 ms on Zod in that browser test.

Changing an imported declaration must invalidate the result even if the
package entry file stays identical. To check a completion cache, edit
the file that defines a property, return to its caller and verify that
the old suggestion disappears. Repeating the same successful query
cannot reveal a stale type.
