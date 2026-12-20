---
layout: blog-post.njk
title: "Using JSX and Vite with VexaScript"
date: 2026-12-20
category: Web development
summary: "How JSX blocks, component types and Vite support came together in VexaScript 0.12.0 and 0.13.0."
tags: blog
permalink: /blog/jsx-and-vite.html
---

VexaScript [0.12.0](https://github.com/soywiz/vexascript/commit/9ca3c176)
shipped on August 12, 2026. A component could loop over its children in
JSX, and Vite could load the component from a `.vx` file. By
[0.13.0](https://github.com/soywiz/vexascript/commit/70b56f3c) on
August 21, the editor could also help while a closing tag was still missing.

## **Rendering a list**

Suppose `items` contains the numbers to display. In a JSX element you can
use a loop and put a condition inside it. Each iteration introduces its own
`item` binding.

{% raw %}
```vexa
<ul>
  {#for item of items}
    {#if item % 2 == 0}
      <li>{item} is even</li>
    {:else}
      <li>{item} is odd</li>
    {/if}
  {/for}
</ul>
```
{% endraw %}

The parser represents the loop as an array comprehension, the same
construct that builds a list in ordinary VexaScript code. It represents the
conditional as an expression. When a branch contains several children, the
parser wraps them in a JSX fragment. The existing rules for variable scope
and type checking then apply inside the markup.

## **What the editor knows about a tag**

For a Preact button, the declarations for `button` describe the allowed
attributes. The type of `onClick` in turn determines the event parameter
and the type of `event.currentTarget`. The editor can follow those links
back to the declaration that supplied each property.

| Editing task | Evidence used by the editor | First included |
| --- | --- | --- |
| Complete an HTML tag | The JSX library's intrinsic elements | 0.12.0 |
| Navigate from a button attribute to its definition | The property declaration behind its inferred type | 0.12.0 |
| Finish a tag inside incomplete markup | The opening tag and its enclosing elements | 0.13.0 |

The [editor investigation](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-08-11-jsx-intrinsic-editor-navigation.md)
records an instructive mismatch. Completion already knew that the button
was an `HTMLButtonElement`, yet hover showed `unknown`. Recovering a type
was only half the job. Navigation also needed the location where that
property was declared.

## **Adding the Vite plugin**

The plugin ships in the main npm package. The repository's
[Vite sample](https://github.com/soywiz/vexascript/tree/main/samples/vite)
uses this configuration.

```js
import { defineConfig } from "vite"
import { vexascript } from "vexascript/vite"

export default defineConfig({
  plugins: [vexascript()]
})
```

Vite asks the plugin to translate one module at a time. Vite resolves the
remaining imports, serves assets and updates individual modules during
development. Invoking a second bundler for every file would hide those
module boundaries from Vite.

## **When a single file needs project information**

An early transform missed calls where the programmer omitted `new`. Given
`Widget()`, the plugin needed the declaration of `Widget` to decide whether
to emit a function call or a constructor call. That declaration could live
in another source file, a package or the browser's type definitions.

The [September fix](https://github.com/soywiz/vexascript/blob/main/docs/journal/2026-09-01-vite-project-aware-constructor-lowering.md)
made the transform collect that information before generating JavaScript.
It serializes collection so two simultaneous requests for files that import
each other cannot wait on each other indefinitely. Vite still receives a
single module. When a component works in the CLI but fails in a browser,
check the generated constructor calls in the Vite build too.
