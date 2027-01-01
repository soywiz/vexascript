# VexaScript Supported Syntax

This document tracks the language syntax currently supported by VexaScript.

## Identifiers

Ordinary identifiers can start with `$`, `_` or a Unicode `ID_Start`
character. Subsequent characters can also include `ID_Continue`
characters and the joiners U+200C and U+200D. Write the characters
directly, as in `const π = 3.14` or `const 𝒜 = { 日本語: π }`.
Spelling is preserved, including combining marks. Source positions use
UTF-16 code units, so `𝒜` occupies two units.
JSX tag names and attribute names also accept supplementary identifier
characters, as in `<𝒜 𝒳-y="label"/>`. A hyphen can continue a JSX name.

## String templates

Backtick-delimited strings support standard braced interpolation for arbitrary expressions and VexaScript shorthand interpolation for a single identifier:

```vexa
const x = 10
const y = 20
const point = `$x, $y`
const total = `${x + y}`
```

In VexaScript, `$x` is equivalent to `${x}`. Use braces for member access, calls, operators, and other compound expressions. Escape the dollar sign as `\$` when it should remain literal. TypeScript mode deliberately keeps the TypeScript rule and requires `${x}`; `$x` remains literal text in `.ts` and `.tsx` files.

Both languages pass the template strings and substitution values to a tag.
The raw segments preserve escapes and `$name` remains literal in a tagged
template. Only `${name}` substitutes a value there. To pass one interpolated
string to a regular function, use parentheses, as in ``dedent(`Hello $name`)``.
A newline between a tag and its template is allowed. End the preceding
statement with a semicolon when a separate expression starts with a backtick.

```ts
const property = "title"
const pattern = String.raw`\b${property}\b`
```

## Variables

### Declaration keywords

VexaScript supports variable declaration statements using:

- `let`
- `var`
- `val`
- `const`

`const` is the canonical immutable spelling by default. `val` is an exact
alias and remains fully supported. Editor normalization quick fixes use the
configured canonical spelling.

Examples:

```vexa
let a = 1 // number
var b = 2 // number
const c: number = 3
val d: int = 4i // supported alias; i forces signed int32
```

An unannotated `const` or `val` initialized with a string, number or boolean
literal can satisfy a matching literal type. This also applies to an immutable
copy of the binding. Contexts include declared returns, arguments, typed
initializers and fields of a contextually typed object or tuple. A mutable
binding or an explicit wider annotation breaks this chain.

```vexa
const channel = "mono"
val copy = channel
func mode(): "mono" | "stereo" { return copy }
const wide: string = channel
// const narrow: "mono" = wide  // error: wide has type string
```

`val` and `const` declarations must be initialized at their declaration site
(an initializer or a `by` delegate). A `var` may omit its initializer when it
has an explicit type, but every control-flow path must assign it before it is
read:

```vexa
var result: int
if (ready) { result = 1 } else { result = 2 }
console.log(result) // initialized on both paths
```

Use `var!` only when initialization is guaranteed by code the compiler cannot
verify, such as an external framework callback. The compound declaration
keyword `var!` disables the use-before-initialization check for a local and the
end-of-construction initialization check for a class field; it does not emit a
runtime initializer:

```vexa
var! frameworkValue: int
installFrameworkValue()
console.log(frameworkValue)
```

### Optional type annotation and initializer

Variable declarations support:

- optional type annotation (`: TypeName`)
- optional initializer (`= expression`)
- multiple declarators separated by commas

Examples:

```vexa
let name: UserName = currentUser
let counter: int
let enabled
const a = 10 * 2, myboolean = true
```

### Delegated variables

Variables may use a Kotlin-like `by` delegate instead of an initializer. The delegate customizes reads and writes of the declared identifier. The delegate shape is selected from its compile-time type:

- `[value, setter]` reads from the first tuple element and writes with the second element as a `(newValue) => void` setter.
- `[getter, setter]` calls a zero-argument getter for reads and calls the setter for writes.
- `Property<T>` values produced by property references (`expr::field`) read and write through the delegate object's `value` property.
- `{ value: T }` reads and writes the delegate object's `value` property.
- A zero-argument function delegate is read by calling the function.

Assignments, compound assignments, and update expressions use the delegate setter/value path, so `x = x + 1`, `x += 1`, `x++`, `++x`, `x--`, and `--x` all route through the custom accessor.

```vexa
fun useState(value: number) {
  return [() => value, (newValue: number) => { value = newValue }]
}

var count by useState(0)
count = count + 1
count += 1
count++
```

When a delegated write is itself an expression, it produces the assigned
value even if the setter returns `void`. For example, with a mutable cell
initially holding 1, `val old = cell++` captures 1 and stores 2. A following
`val next = ++cell` captures and stores 3. Each update reads once and writes
once. A simple assignment skips the read.

### Property references

`expr::field` captures a reference to a concrete property. Its semantic type is `Property<T>`, where `T` is the property type. At runtime the receiver expression is evaluated once and lowered to an object with `name: string` and a get/set `value: T` property:

```vexa
class View(var x: number)

val view = View(0)
val property = view::x
property.value = 1
var x by property
x = 42 // writes view.x
```

Because `Property<T>` is a normal named type, extension operators can target property references. This makes property references useful for APIs that animate or bind a property without immediately reading it:

```vexa
fun Property<number>.operator[](src: number, dst: number): TweenTarget => TweenTarget(this, src, dst)

tween(view::x[0, 100], time: 1.seconds)
```

### Destructuring declarations and assignments

Object binding patterns use the same aliases as TypeScript. In
`{ score: points }`, `score` is the source key and `points` is the local name.
The colon always binds a new name or a nested pattern, even if the name is
also a type such as `string`. Quoted, numeric and computed keys require an alias. A colon after
the closing brace annotates the entire pattern.

In a VexaScript object pattern, use `::` after the local name to annotate
one field. An initializer follows that annotation. Array elements retain
`:` for inline types. For a tuple initializer, each binding inherits the
corresponding tuple element type unless an inline annotation overrides it.
TypeScript files support whole-pattern annotations only.

```vexa
let { id, name: displayName, nested: { value = 1 }, ...rest } = source
const { "level-id": level, score: points }: Player = player
let { name :: string, title: displayTitle :: string = "Guest" } = props
const [first : string, , third = 3, ...tail] = values
const [result, setResult] = useState(0) // result: number, setResult: (newValue: number) => void
```

In an assignment, each target refers to an existing writable variable or
property. Parenthesize an object assignment at the start of a statement.
The result of the assignment is the original right-hand value. Computed keys
are evaluated once per binding. A default runs only for an undefined value.

```vexa
const key = "score"
const { [key]: initial, 1: label } = { score: 4, 1: "first" }
let points = initial
let lives = 0
;({ score: points, stats: { lives = 3 } } = player)
;[points, lives] = [lives, points]
```

A catch parameter can bind an object or array. Its optional annotation
applies to the entire parameter and must be `any` or `unknown`.

```vexa
try { read() } catch ({ message: reason }: any) { report(reason) }
```

## Functions

Functions can be declared with `func`, `fn`, `fun`, or TypeScript-style
`function`. `func` is the canonical spelling by default. All four forms support
`async` and generator modifiers:

```vexa
async function load(id: string): Promise<Response> {
  return await fetch(id)
}

function* ids() {
  yield 1
}
```

When a generator has no return type annotation, VexaScript combines the types
of its `yield` expressions and infers `Generator<T>` for a plain generator or
`AsyncGenerator<T>` for an `async`/`sync` generator. This also applies to class
methods, including computed iterator-protocol methods, so the inferred `T`
flows into consumers such as `for-of`.

When a generator return type is explicit, every yielded value must be
assignable to its element type. Both `Generator<T>`/`AsyncGenerator<T>` wrapper
annotations and the shorthand element annotation `(): T` are supported.
An async generator annotated `AsyncIterableIterator<T>` retains that return
type and checks each yielded value against `T`. A
`yield*` expression is checked using the delegated iterable's element type. A
mismatch is reported on the expression after `yield` or `yield*`.
Delegation to another inferred generator contributes that generator's yielded
element type. Direct and mutually recursive generator groups are resolved with
a bounded fixed-point calculation, so known yielded types propagate around a
cycle without recursive analysis or nontermination.

In `async` functions, return expressions are checked against the inner `Promise<T>` value type, so both `return 10i` and `return Promise.resolve(10i)` are valid for `Promise<int>`. `await expr` evaluates to `T` when `expr` has type `Promise<T>`; otherwise `await` preserves the original type. When no return type is annotated, the inferred return type is `Promise<T>`. If an `async` function has an explicit return type annotation, it must be `Promise<...>`.

`Promise.all` and `Promise.allSettled` preserve the positions of an inline array
literal as a tuple. For example, `await Promise.all([loadTexture(), fetch(url)])`
has the positional result `[Texture, Response]`. An argument already typed as a
general array or iterable continues to produce an array result.

`await` is only allowed at the top level (module/global scope) and inside `async` or `sync` functions. Using `await` inside a normal (non-`async`/`sync`) function or a normal generator is a semantic error (`AWAIT_OUTSIDE_ASYNC`).

`async` functions behave exactly like TypeScript: Promise-typed expressions are **not** implicitly awaited, so you write `await` explicitly. Pervasive auto-await is exclusive to `sync` functions (described below), which model Kotlin-style suspend functions.

### `sync` functions (implicit await)

The `sync` modifier declares a function that behaves like `async` internally (it is emitted as a JavaScript `async function` and may use `await`), but with two ergonomic differences:

- The return type is written **without** the `Promise<...>` wrapper. `sync func load(): Response` is internally an async function returning `Promise<Response>`; from the outside (and from other functions) the call is observed as `Promise<Response>`, so it participates in auto-await just like any other Promise.
- Inside a `sync` function body, **any** subexpression whose type is `Promise<T>` is **automatically awaited** wherever it is used as a value, and its observed type becomes `T`. This applies everywhere — expression statements, variable initializers, assignment right-hand sides, call arguments, operands, array/object elements, and member receivers. This also works for Promise-returning functions imported from other files, including functions whose `Promise` return type is inferred from their body rather than annotated — the imported value's type is resolved from its declaring file, so calling it inside a `sync` function auto-awaits just like a local call.

```vexa
sync fun fetchValue(): int {
  return 1i
}

sync fun main(): int {
  let x = fetchValue()                 // let x = await fetchValue();   -> x: int
  fetchValue()                         // await fetchValue();
  use(fetchValue(), fetchValue() + 1i)  // use(await fetchValue(), (await fetchValue()) + 1);
  return x + 10i
}
```

When the receiver of a member access is a Promise, it is awaited before the member is accessed, so `fetchBox().value()` becomes `(await fetchBox()).value()`. The exceptions, where the Promise is kept and **not** awaited, are:

- Accessing a Promise method (`.then`, `.catch`, `.finally`).
- `return` expressions (a returned Promise is flattened by the surrounding async function).
- **Bare references to a local variable or parameter.** Auto-await only happens at the point a Promise is *produced* (a call, a member call, ...), not when an already-stored Promise value is read. Once a Promise is held in a variable it keeps its `Promise<T>` type until it is awaited explicitly.

```vexa
sync fun demo(): void {
  let stored = go fetchValue()  // stored: Promise<int>  (go opts out)
  let alias = stored            // alias: Promise<int>   (local reference, not awaited)
  let inline = fetchValue()     // inline: int           (awaited at the call site)
}
```

`sync` is also valid on methods, arrow functions, and function expressions (`class C { sync m(): int { ... } }`, `sync () => { ... }`, `sync function () { ... }`).

#### The `go` contextual operator

To opt out of the implicit await and obtain the underlying `Promise<T>`, prefix the expression with the contextual `go` operator. `go expr` is never awaited and keeps the `Promise<T>` type, in any position:

```vexa
sync fun main(): void {
  let pending: Promise<int> = go fetchValue()  // let pending = fetchValue();
  go fetchValue()                              // fire-and-forget: fetchValue();
  use(go fetchValue())                         // pass the Promise along: use(fetchValue());
  go fetchValue().then(handle)                 // .then also keeps the Promise
}
```

`go` is contextual: it only acts as the no-await operator when an operand follows on the same line. Otherwise it remains a normal identifier, so existing code using `go` as a variable or function name keeps working.

Because `go` only has meaning where implicit auto-await happens, it is only allowed inside `sync` functions. Using `go` inside a normal or `async` function, or at the top level, is a semantic error (`GO_OUTSIDE_SYNC`).

A TypeScript `this` parameter may appear first in a function-like parameter list for type analysis. It is erased during JavaScript emission:

```vexa
function bind(this: Loader, id: string): string {
  return id
}
```

Type assertions with `as Type`, `satisfies Type`, const assertions, and non-null assertions are parsed and erased during JavaScript emission. `satisfies` checks assignability against the target type while preserving the original expression type, matching TypeScript's non-widening behavior. Const assertions retain primitive literal members and infer nested array literals as readonly tuples instead of attempting to resolve `const` as a named type. Non-null assertions remove `null` and `undefined` from the analyzed expression type without changing runtime output. The angle-bracket cast `<Type>value` is TypeScript-only because VexaScript reserves `<` for embedded XML/JSX:

```vexa
let name = value as string
let config = { mode: "prod" } satisfies { mode: string }
let precise = [1, 2] as const
let definitelyName = maybeName!
```


### Function declarations

VexaScript supports function declarations with four equivalent keywords:

- `func` (default canonical spelling)
- `fn`
- `fun`
- `function`

Examples:

```vexa
func add(a, b) {
  return a + b
}

fn sum(a, b) {
  return a + b
}

fun legacyAlias(a, b) => a + b
function typescriptStyle(a, b) => a + b
```

The editor offers normalization quick fixes on immutable and function
declaration keywords. Projects can select their canonical spellings in the
nearest `vexascript.json`:

```json
{
  "canonicalSyntax": {
    "immutableDeclaration": "val",
    "functionDeclaration": "fn"
  }
}
```

`immutableDeclaration` accepts `"const"` or `"val"` and defaults to
`"const"`. `functionDeclaration` accepts `"func"`, `"fn"`, `"fun"`, or
`"function"` and defaults to `"func"`. These preferences control
normalization quick fixes and source generated by editor fixes; they do not
change what syntax the parser accepts.

### Runtime namespaces and modules

Runtime `namespace` and identifier-named `module` declarations group values behind a JavaScript object. Exported variables, functions, classes, enums, and nested namespaces become object members; declarations without `export` remain private to the generated namespace closure. Semantic analysis validates exported member access, and member completion offers the exported namespace surface.

```vexa
namespace Tools {
  const prefix = "v"
  export const version = 1
  export function label(): string { return prefix + version }
}

console.log(Tools.label())
```

Runtime namespaces are lowered to the conventional JavaScript namespace object plus IIFE pattern. String-literal module names remain restricted to ambient external modules such as `declare module "pixi.js"`.

### Ambient declarations

VexaScript supports ambient declarations with `declare` for functions, classes (including `abstract class`), variables (`var` / `let` / `const` / `val`), type aliases, interfaces, enums, namespaces, and modules. Ambient declarations can also be wrapped in TypeScript-style `export declare`. In `typescript` parser mode, ambient external modules may use a string-literal name such as `declare module "pixi.js"`. Ambient namespace and module bodies preserve supported declarations in the AST, participate in scoped semantic analysis and semantic highlighting, and are erased during JavaScript emission. Unsupported declaration-file members are recovered as opaque regions so large third-party `.d.ts` files remain parseable.

Example:

```vexa
declare function moment(inp?: moment.MomentInput, strict?: boolean): moment.Moment;
declare type MomentFactory = (input: moment.MomentInput) => moment.Moment;
export declare abstract class Clock {}
declare class Console {
  log(a: number)
}
declare var console: Console
declare namespace Company.Tools {
  export interface Config {
    name: string
  }
  export const version: string
}
declare module "pixi.js" {
  export = PIXI;
}
```

A cached ECMAScript ambient runtime is loaded automatically for every analysis session, so common globals such as `Array`, `Map`, `Set`, `Math`, `JSON`, `console`, `Date`, `RegExp`, `Promise`, `Error`, and typed arrays such as `Uint8Array` are available without imports. The declarations live in `vexa-ts/compiler/runtime/es2025.d.ts` and are copied to `dist/es2025.d.ts` by the build so language-server declaration navigation can open the declaration file next to the bundled executable.

### Parameters

Function parameters support:

- plain parameters (`a`)
- optional marker (`a?`)
- optional type annotation (`a: int`)
- optional default value (`a: int = demo`)
- rest parameters (`...items: Item[]`), which must be last

Examples:

```vexa
fun test(a, v, c?, d: int = demo) {
  return d
}

fun collect(label: string, ...values: int[]) {
  return values
}
```

Parameters also support object and array binding patterns, including nesting, property aliases with `:`, inline object field types with `::`, defaults, holes, and rest bindings. The introduced binding names are available throughout the function body, and the patterns are preserved in emitted JavaScript with type-only annotations erased:

```vexa
function unpack(
  { id, nested: { value = 1 }, label :: string, name: displayName :: string, ...metadata },
  [first : string, , ...tail] = values
) {
  return value
}
```

### Return type annotation

Functions support optional return type annotation:

```vexa
fun demo(a, b): int {
  return a + b
}
```

When the body is just a single returned expression, declarations and class methods can also use `=>` shorthand:

```vexa
fun demo(a, b): int => a + b

class Point(val x: number, val y: number) {
  operator*(other: Point): Point => Point(x * other.x, y * other.y)
}
```


### Function overloads

Multiple top-level functions may share the same source name when their parameter type signatures differ. Re-declaring the exact same signature in the same file is a semantic error. During JavaScript emission, overloaded implementations are currently name-mangled with their parameter types, and typed calls are rewritten to the matching emitted name:

```vexa
function describe(value: int): string { return "int" }
function describe(value: string): string { return value }

describe(1)      // emits as describe$$int(1)
describe("one")  // emits as describe$$string("one")
```

Explicit type arguments restrict overload selection. Given a non-generic
overload and a generic one, an explicit type argument selects the generic
implementation even when the value also matches the first overload.

```vexa
function pick(value: string): number { return 1 }
function pick<T>(value: T): T { return value }

const regular: number = pick("hello")
const generic: string = pick<string>("hello")
```

The checker validates explicit arguments against their constraints even if
the type parameter appears only in its declaration. Interfaces also accept
generic call signatures such as `interface Identity { <T>(value: T): T }`.
Type arguments and indexed access types begin on the same line as the type
they qualify. A new line can therefore start another signature without a
semicolon, even when it begins with `<` or `[`.

```vexa
interface Lookup {
  (): void
  <T extends string>(key: T): T
}
interface Labels {
  title: string
  [key: string]: string
}
```

Signature-only overload declarations may be written without a body and are omitted from JavaScript output.

An imported class may declare multiple constructor signatures in a TypeScript
declaration file. Both `new Palette(...)` and `Palette(...)` select a signature
using the number and types of the arguments. For example, given
`constructor(color?: string)` and
`constructor(red: number, green: number, blue: number)`, the call
`Palette(1, 2, 3)` uses the second signature. The checker validates the
arguments against that signature and the editor shows the parameter names
`red`, `green` and `blue`. A call such as `new Palette(false)` matches neither
signature and produces a diagnostic.

### Inline JavaScript implementations

A bodyless function may use `@JsInline` to provide a trusted JavaScript template that is inserted at each direct call site. Parameter identifiers in the template are replaced with the emitted call arguments. When an argument is omitted, its declared default value is used; otherwise it is replaced with `undefined`.

```vexa
@JsInline("if (!cond) throw new Error(message)")
fun assert(cond: boolean, message: string = "assert failed")

assert(value > 0)
```

The annotated declaration itself is omitted from JavaScript output. Templates
are raw JavaScript and are responsible for being valid in every context where
the function is called.

`@FFILibrary` declares a dynamic C library as an ordered list of candidate
paths. The first path that opens is used. Static signature-only class methods map
to C symbols with the same names:

```vexa
@FFILibrary("native.dll", "libnative.so", "libnative.dylib", "Native.framework")
declare class Native {
  static add(left: int, right: int): int
  @FFIName("native_wait")
  static wait(milliseconds: int): Promise<void>
}
```

Without `@FFIName`, the source method name is used as the imported C symbol.
`@FFIName("symbol")` overrides only the imported name, so callers still use the
clean source API (`Native.wait(...)` in the example).

JavaScript uses `Deno.dlopen` when run
with `--allow-ffi`, or `globalThis.VexaFFI.open(path, symbols)` when another
runtime installs a compatible adapter. Parameters support `int`, `long`,
`number`, `boolean`, `string`, `ArrayBuffer`, `FFIPointer`, and `@FFIStruct`
classes; results support numeric/boolean types, `FFIPointer`, and `void`. String
results are not yet supported. A method returning `Promise<T>` sets Deno's
`nonblocking` symbol option so the call does not block the event loop.

`@FFIStruct(totalBytes)` defines an owned native memory layout backed by an
`ArrayBuffer`. Primary-constructor parameters and ordinary instance fields
become typed views into that buffer. Constructor parameters may have defaults;
ordinary fields start zeroed. `@FFISize(bytes)` selects integer/float width,
`@FFIOffset(bytes)` fixes an offset, and `@FFIAlign(bytes)` controls class or
field alignment. Omitted offsets are placed sequentially with alignment.
Explicit offsets may overlap to describe C unions and event overlays. The
compiler rejects invalid sizes, non-power-of-two alignments, and out-of-bounds
layouts:

```vexa
@FFIStruct(16i)
@FFIAlign(4i)
class Rect(
  @FFIOffset(0i) @FFISize(4i) var x: int = 0i,
  @FFIOffset(4i) @FFISize(4i) var y: int = 0i,
  @FFIOffset(8i) @FFISize(4i) var width: int = 0i,
  @FFIOffset(12i) @FFISize(4i) var height: int = 0i
)

@FFIStruct(8i)
@FFIAlign(4i)
class Event {
  @FFIOffset(0i) var! type: int
  @FFIOffset(0i) @FFISize(2i) var! code: int
  @FFIOffset(4i) var! value: int
}
```

Passing a struct or `ArrayBuffer` to an FFI method passes a pointer to its bytes
without copying. The compiler supplies a byte view accepted by `Deno.dlopen`.
`FFIPointer` represents an opaque native address and provides
signed 8/16/32/64-bit and 32/64-bit floating-point reads and writes at byte
offsets. Deno reads through `UnsafePointerView` and writes through the platform
C runtime's `memcpy`.

`vexaRuntime()` returns `browser`, `node`, or `deno`.
`vexaPlatform()` returns the normalized host platform, including `macos`,
`windows`, and `linux`.

The CLI's `vexa run -deno` mode writes the compiled module to a temporary file
and invokes `deno run -A`, enabling FFI and all other Deno permissions.

### Custom JavaScript names

Annotations are declared explicitly and then applied with `@`:

```vexa
annotation Benchmark
annotation JsName(const name: string)
annotation JsInline(const replacement: string)
```

For `annotation Tags(...paths: string[])`, positional arguments supply individual
strings. A named argument supplies the entire array. Both `@Tags("a", "b")`
and `@Tags(paths: ["a", "b"])` are valid. Passing `@Tags(paths: "a")` is a
type error.

Zero-argument annotations may omit parentheses in both the declaration and each use site:

```vexa
annotation Benchmark

@Benchmark
fun measure() {}
```

The `@JsName("...")` annotation overrides the final JavaScript name of a declaration. It can be applied to functions, classes, enums, interfaces and variables. The source name is still used inside VexaScript, but JavaScript emission uses the supplied name for both the declaration and every reference to it:

```vexa
@JsName("rgba")
class Color(val r: int, val g: int, val b: int, val a: int)

@JsName("clamp01")
function clampUnit(value: number): number { return Math.max(0, Math.min(1, value)) }

val white = Color(255, 255, 255, 255)  // emits as new rgba(255, 255, 255, 255)
clampUnit(2)                           // emits as clamp01(2)
```

Member property names are not affected by `@JsName`; only the renamed declaration and references to it are rewritten. Annotations stack, so `@JsName` and `@JsInline` may be combined on the same declaration.

#### Annotations on class members

Annotations may also be applied to individual class members (fields and methods), written immediately before the member. They stack the same way as on top-level declarations, and their arguments are checked against the declared annotation parameters. Member annotations carry no runtime semantics and are erased from JavaScript output:

```vexa
annotation Range(const min: number, const max: number)

class Test extends Behaviour {
  @Range(0.1, 10.0)
  var scale: number

  @Deprecated
  fun init() {}
}
```

### TypeScript decorators

A value used with `@` on a class or class element is a runtime decorator.
An `annotation` declaration, including the built-in `@JsName`, keeps its
compile-time meaning. Both forms can appear on one declaration. The compiler
evaluates decorator expressions in source order. Each stack applies from the
bottom up. `@trace` passes the function directly and `@trace()` calls a
factory even when the argument list is empty. Dotted names such as
`@tools.trace` can also select a decorator.

Factories can take explicit type arguments, as in `@tag<string>("title")`.
Wrap an inline function, conditional or chain of calls in parentheses, for
example `@(enabled ? trace : ignore)` or `@(factory(1)(2))`. The expression
inside the parentheses supplies the decorator value.

Standard decorators also work on class expressions. The class name exposed
to the decorator is the explicit name, the binding name for an anonymous
variable initializer, or `"default"` for an anonymous default export.

```vexa
function logName(value: Function, context: ClassDecoratorContext) {
  console.log(context.name)
}
const Report = @logName class {} // Report
export default @logName class {} // default
```

An ordinary function can inspect `arguments`. An arrow function uses its
enclosing function's arguments. Calling a typed method through
`method.call(this, ...args)` preserves its declared return type.

The default mode follows TypeScript's standard decorator calling convention.
A decorator receives the previous value and a context. Methods, getters and
setters may return replacements. A field receives `undefined` and may return
an initializer. An `accessor` field provides a get/set pair and accepts a
replacement object with optional `get`, `set` and `init` methods.

```vexa
function double(value: undefined, context: ClassFieldDecoratorContext) {
  return function(initial: number) { return initial * 2 }
}
class Counter {
  @double count = 3
}
console.log(new Counter().count) // 6
```

Member contexts provide `kind`, `name`, `static`, `private` and `access`.
A computed key is converted once, before the next decorator expression.
Symbols keep their identity. A member such as `[17]() {}` exposes the string
`"17"` as its name. A decorated member may immediately follow a method's
closing brace on the same line.
`addInitializer` registers work for the class or each instance, and must be
called while the decorator runs. When the host defines `Symbol.metadata`,
decorators on a class share a metadata object that inherits the base class's
metadata. A class decorator may return a replacement constructor.

Checked builds report decorators that require more arguments than the
selected calling convention provides. They also report a mismatched built-in
context type such as `ClassFieldDecoratorContext` on a method and reject
known primitive return types where a replacement or initializer is expected.
A classic parameter or field decorator can return a value that is ignored.

#### Classic TypeScript decorators

Set `compilerOptions.experimentalDecorators` to `true` in `tsconfig.json`
or `vexascript.json` for the classic TypeScript convention.

```json
{
  "compilerOptions": {
    "experimentalDecorators": true,
    "emitDecoratorMetadata": true
  }
}
```

```vexa
function sealed(constructor: Function) {
  Object.seal(constructor)
  Object.seal(constructor.prototype)
}
@sealed
class BugReport {
  type = "report"
  title: string
  constructor(title: string) { this.title = title }
}
```

The browser Playground also accepts leading example comments such as
`// @experimentalDecorators` and `// @emitDecoratorMetadata: true`. An
explicit `: false` overrides the workspace setting. The Playground reads
these comments before the first line of code. For CLI builds and VS Code,
put the settings in the project configuration.

An anonymous default export is a class declaration and accepts classic
decorators on either side of `export default`. A class used as an expression
in a variable initializer requires standard decorators. Classic decorators
cannot target a `#private` name or both halves of a get/set pair. When
metadata is enabled, a decorated getter uses the paired setter's parameter
types, even when the setter appears first.

Classic class decorators receive the constructor. An instance member receives
the prototype and key, and a static member receives the constructor and key.
Methods and accessors also receive a property descriptor. Parameter decorators
receive the parameter index as their third argument and require classic mode.
The generated helper uses `Reflect.decorate` when available.

The optional `emitDecoratorMetadata` setting emits `design:type`,
`design:paramtypes` and `design:returntype` through `Reflect.metadata`.
Load a metadata provider before executing the module to consume these values.
A rest parameter such as `...items: number[]` contributes `Number` to
`design:paramtypes`. A regular array contributes `Array`. A union with a
common runtime constructor such as `"yes" | "no"` contributes `String`.
Mixed constructors such as `"left" | 1` produce `Object`.
Module-local aliases of primitives, arrays, tuples and functions reflect their
corresponding constructors. Numeric and string-literal enums reflect `Number`
and `String` respectively. Mixed enums and class type parameters reflect `Object`.
A directly named class reflects its constructor. An alias of the same class
reflects `Object` because the alias provides no runtime binding.
A decorated class without a declared constructor omits `design:paramtypes`,
so an inherited entry remains visible. An explicit `constructor() {}` emits
an empty array. Both CLI backends preserve decorators with
`--transpile-only`. VexaScript checks value names, factory arguments and basic
target restrictions. Full TypeScript signature compatibility diagnostics are
still incomplete.

### Test files

The CLI `test` command discovers files ending in `.test.vx` and runs the generated modules with Node's `node:test` runner. Each test file receives `test` from `node:test` and `assert` from `node:assert/strict` without imports:

```vexa
test("arithmetic") {
  assert(1 + 1 == 2)
  assert(2 * 3 == 6)
}
```

The test name is reported by Node, and failed assertions set the CLI exit code to `1`. Node test-runner flags can be passed through the VexaScript command, for example `vexa test --test-name-pattern=arithmetic`.

The CLI's `vexa serve` command performs whole-project semantic type checking
before serving by default. Pass `--no-type-check` only when a transpile-only
development loop is explicitly desired.

### Implicit member access

Inside a class method or field initializer, class members can be referenced without writing `this.`. Parameters and local variables still shadow members with the same name. JavaScript emission qualifies each resolved implicit member with `this.`:

```vexa
class Counter(val value: int) {
  increment(amount: int): int {
    return value + amount // emits as: return this.value + amount
  }
}
```

The same implicit receiver lookup is available inside extension methods and extension properties. Extension members are emitted as standalone receiver-mangled functions whose first parameter is the receiver (`$this`), so both implicit members and `this` resolve to that generated receiver parameter:

```vexa
fun Counter.doubled(): int { return value + value }
val Counter.next => increment(1)
```

### Operator overloads

A class or extension method called `operator()` keeps its ordinary name.
An overload requires an operator symbol after `operator`.

Classes can declare binary operator overload methods with `operator` followed by the operator token. Mangled runtime names use `$` for operator names and `$$` before the parameter-type signature. The runtime lowering rewrites matching binary expressions to method calls:

```vexa
class Point(val x: number, val y: number) {
  operator+(other: Point): Point {
    return new Point(this.x + other.x, this.y + other.y)
  }
}

let c = a + b // emits as a.operator$plus$$Point(b) when a is Point
```

Binary operators may also be declared as extension methods by placing the receiver type before `.operator`. Unlike class operators (which stay prototype methods), extension members — operators, named methods and properties — are emitted as standalone functions whose mangled runtime name begins with the receiver type and whose first argument is the receiver. They participate in the same type-directed lowering:

```vexa
fun Point.operator+(other: Point): Point => Point(this.x + other.x, this.y + other.y)

let c = a + b // emits as Point$$operator$plus$$Point(a, b)
```

### Three-way comparison (spaceship) operator

The `<=>` operator performs a three-way comparison and evaluates to an `int`
ordering: `-1` when the left operand is less than the right, `0` when they are
equal, and `1` when the left is greater. It has the same precedence as the other
relational operators (`<`, `>`, `<=`, `>=`) and is left-associative, so
`(a <=> b) < 0` can be written `a <=> b < 0`.

For primitive operands (numbers, strings) it lowers to an inline comparison that
evaluates each operand once:

```vexa
let order = 1 <=> 2 // -1
let byName = "apple" <=> "banana" // -1
```

It is overloadable like the other binary operators, on classes or as an
extension, with the mangled runtime name `operator$spaceship`:

```vexa
class Money(val cents: int) {
  operator<=>(other: Money): int => cents <=> other.cents
}

let order = Money(150) <=> Money(99) // emits as new Money(150).operator$spaceship$$Money(new Money(99))
```

#### Derived comparisons

Declaring a single `operator<=>` is enough: when a type has no overload for a
specific comparison, `<`, `<=`, `>`, `>=`, `==`, and `!=` are each derived from
the spaceship result as `(a <=> b) OP 0`. Separately, when a type declares
`operator==` but no `operator!=`, the `!=` operator is derived as `!(a == b)`. A
direct overload for a specific operator always takes precedence over the derived
form.

```vexa
class Money(val cents: int) {
  operator<=>(other: Money): int => cents <=> other.cents
}

let cheaper = Money(99) < Money(150)   // (Money(99) <=> Money(150)) < 0
let same = Money(150) == Money(150)    // (Money(150) <=> Money(150)) == 0

class Tag(val name: string) {
  operator==(other: Tag): boolean => name == other.name
}

let different = Tag("a") != Tag("b")   // !(Tag("a") == Tag("b"))
```

#### Required definition for ordering comparisons

The ordering operators `<`, `>`, `<=`, `>=`, and `<=>` are only accepted when the
comparison is actually defined. A comparison is considered defined when either:

- one of the operands provides a matching overload — a direct one (e.g.
  `operator<`) or an `operator<=>` that derives the four relational operators; or
- both operands belong to the same built-in ordering category. The categories
  are numeric values (including integer-backed enums), strings and dates.

An untyped operand, `any` or a bare type parameter defers the check. An explicit
`unknown` requires narrowing. For a union, every member other than `never` must
belong to the same category. For example, `1 | 2` can be compared with `3`,
whereas `Date?` must be narrowed before comparing it with a `Date`.

Otherwise the operator is reported as undefined, for example comparing two
unrelated class instances or a string against a number:

```vexa
class Test
Test() < Test()   // error: Operator '<' is not defined for types 'Test' and 'Test'
"test" < 10       // error: Operator '<' is not defined for types 'string' and 'int'
```

Equality (`==`, `!=`, `===`, `!==`) and the logical operators are not restricted
this way.

A numeric index on a string has type `string`. It uses JavaScript string indexing, so a valid index reads one UTF-16 code unit and an out-of-range index returns `undefined` at runtime.

Classes and extension methods can overload computed indexing with `operator[]` and `operator[]=`. Getter index operators receive the bracket dimensions in order. Setter index operators receive the assigned value first, followed by the bracket dimensions, so multidimensional setters keep a stable leading value parameter:

```vexa
class Array2<T>(val fallback: T) {
  operator[](x: int, y: int): T => fallback
  operator[]=(value: T, x: int, y: int): void { }
}

let array = Array2<string>("empty")
let cell = array[1, 2] // calls array.operator$get$$int$$int(1, 2)
array[1, 2] = "next" // calls array.operator$set$$string$$int$$int("next", 1, 2)
```

Rest parameters are supported for variable-dimensional indexers:

```vexa
class MultiArray<T>(val fallback: T) {
  operator[](...dimensions: int[]): T => fallback
  operator[]=(value: T, ...dimensions: int[]): void { }
}

let item = multi[1, 2, 3]
multi[1, 2, 3] = item
```

The same extension index operators can be declared on `Property<T>`, so property-reference expressions can act like lightweight bindable values:

```vexa
fun Property<number>.operator[](src: number, dst: number): TweenTarget => TweenTarget(this, src, dst)

tween(view::x[0, 100], time: 1.seconds)
```

Named extension methods follow the same scheme, so a call lowers to a plain function call with the receiver passed first:

```vexa
fun Counter.doubled(): int { return value + value }

let n = counter.doubled() // emits as Counter$$doubled$$void(counter)
```

### Extension properties

A read-only extension property is declared with a receiver type before the property name, an optional `: Type` annotation, and `=>` before its value expression. Inside the expression, `this` is the receiver value:

```vexa
class Duration(val milliseconds: number)
export val number.milliseconds => Duration(this)
val number.seconds: Duration => Duration(this * 1000)

val duration = 10.milliseconds
```

Extension properties are opt-in across files. A consumer imports the source-level property name, and access without that import is reported as a missing member:

```vexa
import { milliseconds } from "./duration"
val duration = 10.milliseconds
```

At JavaScript runtime, declarations and imports are mangled with the receiver type. For example, `number.milliseconds` is exported as `number$$milliseconds`, and `10.milliseconds` is lowered to `number$$milliseconds(10)`.

A writable extension property supplies both a getter and a setter. Inside an
implicit setter, `newValue` is the assigned value.

```vexa
class Hero(var health: number)
var Hero.hearts: number {
  get => health / 2
  set { health = newValue * 2 }
}
const hero = Hero(6)
const before = hero.hearts++   // before is 3, health is now 8
hero. { hearts += 2 }          // health is now 12
```

An assignment evaluates the receiver once. Plain `=` skips the getter and
returns the assigned value. Compound assignments and updates read the getter
once. Postfix updates return the old value and prefix updates return the new
value. Logical assignments (`&&=`, `||=`, `??=`) only evaluate the right operand
and call the setter when the condition requires a write. Writing a property
without a setter is a compile-time error.

If `findHero()` returns a nullish value, `findHero()?.hearts += bonus()` returns
`undefined` and skips both accessors and `bonus()`. Optional chains cannot be
the target of `++` or `--`. An optional extension call also skips argument
evaluation, including implicit awaits, when its receiver is nullish.

Different receiver types can define extensions with the same name. A subclass
can use a base class extension, but a member declared on the subclass takes
precedence over the inherited extension. Inside a nested receiver block,
`this` refers to the innermost receiver. A local declaration shadows a receiver
member of the same name. For example, after `const hearts = 3` inside
`hero. { ... }`, `hearts` reads the local and `this.hearts` reads the receiver
property. A bare read or write that resolves to an imported extension counts
as a use of that import.

When compiling separate ES modules with `vexa build`, explicitly export the
extension in its defining file. For a writable `export var Hero.hearts`, the
compiler exports both accessors. Consumers import only `hearts` in their
VexaScript source. The module graph in `vexa bundle` also supports implicit
exports from `.vx` files.

### Generic extension methods and properties

Extension methods and extension properties can be generic. Type parameters are written before the receiver type, and the receiver itself may carry type arguments — including built-in collection types such as `Array<T>`:

```vexa
fun <T> Array<T>.second(): T { return this[1] }
val <T> Array<T>.doubledLength => length * 2
// `T[]` is accepted as shorthand for `Array<T>` in extension receivers.
fun <T> T[].lastItem(): T { return this[this.length - 1] }

let xs = [10, 20, 30]
let value = xs.second()        // 20
let total = xs.doubledLength   // 6
let empty = [].doubledLength   // 0
```

The receiver's base type name drives runtime mangling (the type arguments are erased), so `Array<T>` extensions are emitted as `Array$$...` functions and resolve for any array value, including array literals like `[]`. Inside the body, implicit member access resolves against the receiver type's members; for `Array<T>` receivers this includes built-in members such as `length`.

A type parameter in the receiver comes from the receiver's actual type.
For example, `fun <Item> Box<Item>.read(): Item => this.item` returns a
`number` on a `Box<number>`. An expected `string` at the call site cannot
change that binding. Parameters independent of the receiver remain available
for inference from call arguments.

### Generic function declarations

A type parameter declared by a method shadows a parameter with the same name
on the enclosing class or interface. For example, a method
`choose<T>(value: T): T` on a `Box<string>` can accept `choose<number>(7)`.
When checking a callback parameter whose type argument has yet to be inferred,
the checker can use the declared default or constraint. For example, in
`visit<T = number>(handler: (item: T) => void)`, `visit(item => {})` gives
`item` the type `number`. An explicit type argument takes precedence.
A callback's type arguments can also come from later arguments. With
`strings.reduce((total, s) => total + s.length, 0)`, the accumulator and the
result are numbers.

Type arguments resolve in the caller's scope. Given a class `B` and
`interface Pair<A, B, C = A> { first: A; second: B; third: C }`, the type
`Pair<B, number>` has `first` and `third` of class `B` and `second` of type
`number`. Defaults can refer to earlier parameters. The same rules apply
when forwarding type arguments to a parent interface.

An inherited method that returns `this` keeps the concrete receiver type,
including inside generic wrappers. Given `TextField extends Fluent<string>`
and the methods `trim(): this` and `wrap(): Envelope<this>` on `Fluent<T>`,
`field.trim().wrap().inner` has type `TextField` when `field` is a `TextField`
and `Envelope<T>` declares `inner: T`.

For a callback whose parameter depends on an earlier argument, the constraint
uses the inferred type of that argument. A path passed as `"/items/:id"` to
`route<S extends string, P extends S>(path: S, handle: (path: P) => void)`
gives the callback that exact string literal. For a parameter
`const T extends readonly string[]`, passing `["yes", "no"]` directly
preserves the tuple, so `Envelope<T[number]>` exposes `"yes" | "no"`.

Function declarations support generic type parameters, and explicit generic type arguments on calls specialize parameter and return types:

```vexa
fun identity<T>(value: T): T {
  return value
}

let name: string = identity<string>("Ada")
```

Generic inference keeps a literal argument narrow when a constrained type
parameter requires it. This makes calls such as
`events.emit("scoreAdded", payload)` infer the corresponding member of a
`keyof` union instead of widening the event name to `string`. Passing a class
value to a constructor-signature parameter also infers its instance type, so a
parameter of type `abstract new (...args: never[]) => T` can infer `T` from
`Rigidbody`.

An unannotated parameter with a default value infers its type from that value
and is optional at call sites. A parameter that has neither an annotation nor a
default still reports a missing-type diagnostic. As in TypeScript, an explicit
argument for `value?: T` may itself have type `T | undefined`.

```vexa
func play(volume = 0.32): void {}
play()
play(0.5)
```

### Function expressions and arrow functions

VexaScript parser supports TypeScript-style function expressions and arrow functions in expression position. An arrow used as a class field initializer captures the instance `this` lexically, matching JavaScript and TypeScript class-field semantics.

A closure can capture a later declaration in an enclosing scope. For example, `const read = () => score` can precede `const score = 42`. Initialize the binding before calling code that reads it.

Generic arrows and generic function types support TypeScript syntax. A parameter list followed by an arrow signature distinguishes `<T,>(v: T) => v` from JSX. Type parameter lists accept trailing commas, `const` modifiers, `in` and `out` variance annotations, constraints and defaults. An unmodified parameter named `out` is also legal. Variance annotations are accepted syntactically. They do not add a separate variance validation pass.

```ts
type Transform = <T>(x: T) => T
const keep = <T,>(x: T): T => x
interface Source<out T> { value: T }
function identity<const T extends string = string>(input: T): T { return input }
```

Named and anonymous function expressions, object methods and tagged templates also accept type arguments or parameters in their TypeScript positions. Generic arrow lookahead ignores delimiters inside quoted strings and comments. A generic callback can use its contextual input type to infer its result. A constraint such as `K extends keyof T` uses the keys of the inferred `T`.

```ts
const identity = function<T>(x: T): T { return x }
const read = <T, K extends keyof T>(item: T, key: K) => item[key]
const scores: number[] = [1, 2].map(<T,>(x: T) => x)
function pick<T>(parts: TemplateStringsArray, value: T): T { return value }
const score = pick<number>`score=${read({ score: 42 }, "score")}`
```

A leading `this: Type` parameter describes the receiver inside a function. It contributes no argument to a call and no parameter to emitted JavaScript. For example, `function move(this: Ship, by: number)` has runtime length one. An arrow inherits its enclosing receiver.

VexaScript keywords such as `val`, `fn`, `match`, `annotation` and `defer` are contextual. For example, `fn(42)` and `defer(1)` are ordinary calls. A `match` expression needs a brace body. A deferred expression such as `defer file.close()` still runs at scope exit. Class members and interface members may also use these names, including `val: number`, `fn(x: number): number` and `sync()`.

When a package entry re-exports a class, its `declare global` blocks and those in files reached through `/// <reference path="..." />` can add members to the same interface. Each declaration contributes its own fields. A subclass inherits instance members. A namespace merged with its base class contributes names to the class value.

A mapped type can use a static literal to select an instance from an array of constructors.

```ts
declare class Mail { static info: { tag: "message" }; send(): void }
declare class Video { static info: { tag: "film" }; duration: number }
declare const entries: (typeof Mail | typeof Video)[]
type Tags<T extends readonly any[]> = T[number]["info"]["tag"]
type Registry<T extends readonly any[]> = {
  [K in Tags<T>]: InstanceType<Extract<T[number], { info: { tag: K } }>>
}
declare const registry: Registry<typeof entries>
registry.film.duration
```

Here `registry.film` has type `Video`. On a union of classes that expose a registry, completion offers members shared by all branches.

Ambient `declare namespace`, `declare module` and `declare global` blocks describe types and disappear from the JavaScript output. Interfaces allow `get` and `set` signatures for properties. Object literal methods and accessors can use `this` to access the receiver, including fields declared later. A getter takes zero value parameters and a setter takes one. Accessors support identifier, quoted and computed keys. A property read uses the getter's result type in either declaration order. Methods named `get()` or `set()` remain ordinary methods.

```ts
const player = {
  points: 2,
  get score(): number { return this.points * 10 },
  set score(value: number) { this.points = value / 10 },
  read<T>(value: T): T { return value }
}
player.score += 20
console.log(player.points) // 4
```

Examples:

```vexa
[1, 2, 3, 4].map(a => 10)
[1, 2, 3, 4].map((it) => 10)
[1, 2, 3, 4].map(function(it: number) { return 10 })
```

### Tail lambdas

VexaScript supports Kotlin/Swift-style tail lambdas after call expressions, brace lambdas inside call argument lists, and brace lambdas anywhere an expression is accepted. Inside an argument list, `{ name }` is context-sensitive: it is a one-parameter lambda with the implicit `it` parameter when the corresponding parameter type is a function, and a shorthand object literal when the parameter is not a function. With no expected function type, a single shorthand property such as `const player = { score }` creates an object. This also applies in `return { score }` and `() => ({ score })`. Write `() => score` for an explicit closure. The explicit `{ arg1, arg2 -> ... }` form is always a lambda.

A brace lambda may place the `async` or `sync` modifier immediately before its opening brace, either as a trailing lambda or inside the argument list. The modifier applies to the lambda, not to the call. An `async` lambda uses normal explicit-`await` semantics; a `sync` lambda uses VexaScript's implicit auto-await semantics. Both forms emit an asynchronous JavaScript callback:

```vexa
variable.test("demo") async {
  await run(it)
}

variable.test("demo") sync {
  run(it) // auto-awaited when the Promise result is consumed
}

variable.test("demo", async { await run(it) })
variable.test("demo", sync { run(it) })
```

The editor's trailing-lambda quick fix preserves either modifier when converting the argument-list form to the trailing form.

The body after `->` may be a single expression or a sequence of statements. When it contains more than one statement, the lambda has a block body, and a final expression statement is emitted as an implicit `return`:

```vexa
[1, 2, 3].map {
  const doubled = it * 2
  doubled + 1 // implicit return
}

new Promise({ resolve, reject ->
  setTimeout(resolve, time.ms)
  setTimeout(reject, 1000)
})

useEffect({
  val timeout = schedule({
    count++
  }, 1000)
  return { clearTimer(timeout) }
}, [count])
```

Examples:

```vexa
[1, 2, 3, 4].map { it }
[1, 2, 3, 4].map() { it }
[1, 2, 3, 4].map { a, b, c -> a + b + c }
[1, 2, 3, 4].map { a: number, b: number, c: number -> a + b + c }
events.on("score") { { amount, points } -> amount + points }
pairs.map({ [left, right] -> left + right })
transform({ it })
transform({ value -> value + 1 })
consumeOptions({ options })
```

Explicit brace-lambda parameters accept the same object and array binding
patterns as function parameters and variable declarations. This applies both
to trailing lambdas and to brace lambdas in ordinary expression or argument
position. Every name introduced by the pattern is local to the lambda.

### Receiver function types

A function type may declare a receiver before the parameter list. Inside a contextually typed lambda, unqualified members and `this` refer to that receiver:

```vexa
fun <T> T.apply(block: T.() -> void): T {
  block(this)
  return this
}

class Point(var x: number, var y: number)

val point = Point(10, 20).apply {
  x = y * 2
  y = this.x * 3
}
```

The receiver is the function's first runtime argument. Consequently, receiver and ordinary function types with the same ordered arguments are structurally compatible:

```vexa
fun useReceiver(block: A.(B) -> void)
fun usePlain(block: (A, B) -> void)

fun A.test(b: B)
fun test(a: A, b: B)
```

The receiver is hidden only from the receiver-lambda parameter list. Calling the value directly still passes it first, as in `block(a, b)`.

In a brace lambda, implicit `it` represents the first visible parameter when the receiver function declares one. For example, in `T.(amount: int) -> void`, `{ it * 2 }` types `it` as `int`, not as `T`. When the receiver function has no visible parameters (`T.() -> void`), the synthetic `it` aliases the receiver.

The postfix receiver-block shorthand `value. { ... }` is an intrinsic receiver-in/receiver-out expression. It evaluates `value` once, runs the block with that value as its receiver, and returns the same value. It neither requires nor calls a member or extension named `apply`:

```vexa
Point(10, 20). {
  x *= 2
  y += x / 2
}
```

The optional form `value?. { ... }` has the same receiver semantics but only
executes the block when `value` is neither `null` nor `undefined`. It evaluates
the receiver once and returns `undefined` when the receiver is nullish. The
receiver is non-nullish inside the block, so its members can be accessed
without an additional assertion:

```vexa
canvas.getContext("2d")?. {
  fillStyle = "#f4f8fc"
  fillRect(0, 0, canvas.width, canvas.height)
}
```

Conceptually the compiler-generated function has type `T.() -> T` and is immediately invoked with `value` as its first argument. JavaScript emits it directly at the use site, so no helper function is required at runtime.

Nested receiver lambdas select the nearest receiver for unqualified access. Use `this@functionName` to select the receiver introduced by a particular call:

```vexa
apply {
  demo {
    this@demo.x = 20
    this@apply.z = 30
  }
}
```

## Imports

VexaScript supports ES module imports at top level, including named imports, aliases, default imports, namespace imports, side-effect imports, and type-only imports:

```vexa
import { Point } from "./a"
import { Point, Vector as Vec } from "./geometry/types"
import React from "react"
import React, { useState as useLocalState } from "react"
import * as fs from "fs"
import "./setup"
import type { Shape } from "./types"
```

Type-only imports participate in semantic analysis as bindings but are omitted from emitted JavaScript output.
For a relative type-only import such as `import type { Shape } from "./types"`,
both compilers can resolve `types.d.ts` when no local source file matches.
The declaration supplies types without adding a runtime module. A
`Promise<undefined>` is assignable to `Promise<void>`, as when discarding both
outcomes of an asynchronous operation with `.then(() => undefined, () => undefined)`.

The word `type` is contextual. In `import type from "./values"` it names the default
binding. In `import { type as local, type Token } from "./values"` the first
specifier renames the runtime value `type` and the second imports only a type.
The same distinction applies to named exports. A type literally named `as`
can be selected with `type as` or renamed with `type as as Key`.
At the start of a statement, `import(...)` and `import.meta` start expressions.

When two local modules import each other, give the functions crossing the cycle
explicit return types. The checker can use these signatures before it checks
the function bodies. In a CommonJS bundle, modules with runtime imports expose
their function declarations before loading dependencies. This includes public
functions exported implicitly from `.vx` files. Variables and classes still
require initialization before use.

Supporting declarations loaded transitively from `node_modules` keep their module
provenance. A dependency-only helper alias therefore cannot shadow a project
class with the same unqualified name. The helper remains available inside the
dependency declarations that own it, and becomes visible to project code only
through an explicit import. Local import graphs are memoized per analysis run,
so shared dependencies and cycles are each collected at most once instead of
being expanded repeatedly through every import path.

Relative imports can target local `.ts`/`.tsx` files as well as `.vx` files. Extensionless resolution checks `.vx`, `.ts`, `.tsx`, `.json`, and `.txt` before the direct path. During `vexa run` and CLI bundling, local TypeScript modules are parsed in TypeScript mode, type-checked with their exported declarations available to the importing VexaScript file, transpiled to JavaScript, and inlined into the same executable module. This supports TypeScript runtime declarations such as classes, functions, variables, enums, destructuring, arrow functions, and async functions; type-only constructs such as interfaces and type aliases remain analysis-only and are erased from emitted JavaScript. Local JSON and text assets can be imported as default imports; JSON imports are parsed and inlined as JavaScript values, while text imports are inlined as strings. Appending `?text` explicitly loads any local file as a string regardless of its extension. Text-module imports require exactly one default binding and work in JavaScript bundles.

```vexa
import { Color, Person, describePerson } from "./helpers"
import config from "./config.json"
import readme from "./readme.txt"
import declarationSource from "./runtime.d.ts?text"

const ada = Person("Ada", 36)
console.log(describePerson(ada))
console.log(Color.Green)
console.log(config.title)
console.log(readme.trim())
```

A default JSON import binds the whole value. A named import such as `import { label as title } from "./data.json"` binds the top-level property `label` to `title` and preserves its inferred type. The editor reports a missing property on the imported name. Array element types include all the values in the array. For example, `[1, "two"]` has type `(number | string)[]`, and an empty array has type `unknown[]`. The suffix `?text` takes precedence over JSON parsing, so `import raw from "./data.json?text"` binds the original text as a string.

Bundled JSON keeps keys such as `__proto__` as own data properties, including in
nested objects. They do not change the prototype of the containing object.

A local TypeScript module can export a value and a type alias under the same name. A named import, including one with an `as` rename, preserves both declarations. Value expressions use the runtime value and annotations use the alias, whose target is resolved in the declaring module. For example, a constant object can expose named numeric options as properties and an alias can derive their literal union with `(typeof Options)[keyof typeof Options]`.

Extension operator overloads declared in another file (for example `fun Point.operator+`) can be imported by their `operator` name so the operator resolves across files:

```vexa
import { Point, operator+ } from "./geometry"
val sum = Point(1, 2) + Point(3, 4)
```

An `operator+` binding is not a real runtime export: it is installed on the receiver's prototype as a side effect of loading the module, so it is dropped from the emitted named bindings while the module load is preserved. When a binary operator is reported as undefined and a matching overload exists in another file, a quick fix offers to add the `operator` import.

## Exports

VexaScript supports ES module exports for declarations, named export lists, re-exports, namespace re-exports, default exports, and type-only export lists:

```vexa
export const answer: number = 42
export function add(a: number, b: number): number {
  return a + b
}
export async fun loadAnswer(): Promise<number> {
  return 42
}
export sync fun loadCachedAnswer(): number {
  return loadAnswer()
}
export class Point
export namespace Geometry {
  export class Circle
}
export default Point
export { Point as RenamedPoint }
export { Shape } from "./shape"
export * from "./math"
export * as MathHelpers from "./math"
export type Name = string
export type { Shape } from "./types"
export as namespace MyLib
```

In VexaScript source files (`.vx`), top-level runtime declarations are exported implicitly unless they are marked `private`. This means `export` is optional for public top-level variables, functions, classes, enums, namespaces, extension methods, and extension properties:

```vexa
fun greet(name: string): string {
  return `Hello ${name}`
}

private fun hidden(): string {
  return "secret"
}
```

```vexa
import { greet } from "./helpers"
```

The explicit `export` keyword is still supported and remains useful for re-exports, default exports, type-only exports, and codebases that prefer the extra clarity at the declaration site.

### TypeScript consumers

Run `vexa build api.vx --declaration` to produce `api.js`, its source map
and `api.d.ts`. Using `-o lib.mjs` produces `lib.mjs` and `lib.d.mts`.
This mode also exposes the implicit VexaScript bindings in the generated ES
module. A plain single-file build continues to emit explicit exports only.

```vexa
export type Entry<T> = { name: string, value: T }
fun identity<T>(value: T): T => value
class Box(val value: int)
```

```ts
import { Box, identity, type Entry } from "./api.js"
const item: Entry<number> = { name: "count", value: identity(new Box(3).value) }
```

The declaration uses TypeScript runtime types. `int` becomes `number`,
`long` becomes `bigint`, `numeric` becomes `number | bigint` and `T?`
becomes `T | undefined`. A primary `val` is a readonly property. Extension
methods use their emitted JavaScript names and take the receiver first.
For example, TypeScript calls `fun number.twice(): number => this * 2`
as `number$$twice$$void(3)`. A VexaScript importer can still write
`import { twice } from "./api.vx"` and call the method on a number.
Only exported namespace members appear in the public declaration.

Build each referenced local module separately and preserve its relative
location. Write the `.vx` extension on relative imports and re-exports
so both the JavaScript and the declaration refer to the emitted `.js`.
The option requires one checked `.vx` file with `.js` or `.mjs` output.
Directory builds, `--bundle` and `--transpile-only` are incompatible with it.

Type-only exports and exported type aliases/interfaces participate in analysis but are omitted from emitted JavaScript output. Exported namespaces are supported both as runtime VexaScript declarations and in TypeScript declaration files such as `export namespace Models { ... }`. `export as namespace` is supported for TypeScript-style global UMD declarations; it participates in parsing and editor highlighting and is omitted from JavaScript output. Namespace re-exports such as `export * as MathHelpers from "./math"` emit as standard JavaScript namespace re-exports in ESM mode and as CommonJS namespace assignments in CommonJS mode.

## Classes

Class methods support `async` and generator modifiers:

```vexa
class Store {
  async save() {
    return await persist(this)
  }

  *values() {
    yield 1
  }
}
```

### Stored-property initialization and `init` blocks

Class `val`/`const` fields must be initialized in situ. Every mutable `var`
field must be assigned on every construction path, either by its field
initializer, an instance `init { }` block, or the constructor. A field that is
still unassigned when construction completes is an error even if no method
reads it. The compound keyword `var!` opts a field out of this check when
initialization is external.

```vexa
class Session {
  val label = "ready"
  var attempts: int
  var! injectedHandle: ExternalHandle

  init {
    attempts = 0
    register(injectedHandle)
  }
}
```

A class may contain multiple `init` blocks. They execute once per instance, in
source order, after instance field initializers (and primary-constructor
property assignments) and before the explicit constructor body. They accept
ordinary initialization statements and use the same implicit-`this` member
resolution as field initializers and methods.


### Class declarations

VexaScript supports class declarations:

```vexa
class Demo {
}
```

In VexaScript mode, class braces are optional for empty class declarations:

```vexa
class Point
```

Class declarations also support:

- generic type parameters and constraints (`class Box<T extends Entity>`)
- `extends` clauses
- `implements` clauses (type-only, omitted in emitted JavaScript)
- `abstract` classes for abstract member declarations

Examples:

```vexa
class Base<T> {
}

interface Entity {
  id: string
}

class Box<T extends Entity> extends Base<T> {
}
```

### Get and set accessors

Class bodies support TypeScript-style property accessors. Getter accessors must not declare parameters, and setter accessors must declare exactly one parameter. Accessor type annotations participate in member type analysis as property types. When a getter and setter intentionally use different types, reading the property uses the getter return type while direct assignment is checked against the setter parameter type. This also applies to imported TypeScript declarations such as a readable `ObservablePoint` whose setter accepts the wider `PointData` shape. Getters also support a shorthand form that omits `get` and the empty parameter list when the body is a single returned expression.

VexaScript also supports a compound accessor block where the property name is written once and `get`/`set` sub-blocks are nested inside `{ }`. The setter parameter defaults to the implicit name `newValue` typed to the declared property type; it can be overridden by writing `set(name)` or `set(name: Type)`. Either `get`/`set` order is accepted. A block must declare at least one accessor. A getter may use `get => expression`, with a line break before a following setter.

Example:

```vexa
class Box {
  get value(): string {
    return this.raw
  }

  set value(next: string) {
    this.raw = next
  }
}

class Rect {
  area: number => this.width * this.height
}

class Point {
  private var _x = 0

  // compound form — name appears once
  var x: int {
    set { _x = 2 * newValue }      // implicit 'newValue' parameter
    get { return _x / 2 }
  }

  var y: int {
    set(value) { _x = 2 * value }  // explicit parameter name
    get => _x / 2                   // arrow shorthand getter
  }

  var z: int {
    set(value: int) { _x = value }  // explicit parameter name and type
    get { return _x }
  }
}
```

### TypeScript constructor parameter properties

TypeScript-style constructors can promote parameters to instance properties by adding an access modifier (`public`, `private`, or `protected`) and/or `readonly`. Parameter properties participate in type analysis, access-control and readonly diagnostics, member completion/navigation, and are initialized automatically during JavaScript emission.

```vexa
class User {
  constructor(public readonly id: string, private age: int = 0i) {
  }

  birthday() {
    this.age = this.age + 1i
  }
}
```

Modifiers are only valid on parameters of a class `constructor`; ordinary function and method parameters cannot use them.

### Class interface delegates

A class can satisfy an interface by delegating missing interface members to another value with `by` in its heritage clause. The delegate can be written as an expression, or as the common single-shorthand brace form used to expose an existing instance member. The delegated expression must resolve to a value assignable to the interface.

For each interface property or method that the class does not declare itself, VexaScript synthesizes a forwarding member at JavaScript emission time. Explicit class members win over delegated members with the same name.

```vexa
interface Shape {
  area: number
  fill(color: string): string
}

class MyDemo(val shape: Shape) : Shape by { shape } {
}
```

This is equivalent to writing the forwarding members by hand:

```vexa
class MyDemo(val shape: Shape) : Shape {
  area => shape.area
  fill(color: string) {
    return shape.fill(color)
  }
}
```

### Optional primary constructor

Class declarations support an optional primary constructor parameter list after the class name.
An explicitly empty list (`class Child()`) still declares a primary constructor;
it is semantically distinct from omitting the list.

Each primary constructor parameter currently supports:

- optional access modifier (`public`, `protected`, or `private`)
- optional `readonly` modifier
- optional declaration kind (`let`, `var`, `val`, `const`, defaults to `const` when omitted)
- parameter name
- optional type annotation (`: TypeName`)
- optional default value (`= expression`)

Example:

```vexa
class Point(val x: number, val y: number) {
}
```

Access and `readonly` modifiers precede the declaration kind. They apply to the
instance property created from the parameter; they do not change the emitted
JavaScript constructor signature. `val` and `const` properties are already
readonly, so an explicit `readonly` on either is accepted but redundant.

```vexa
class Session(
  private val token: string,
  protected var retries: int,
  public readonly const id: string,
)
```

```vexa
class Point(x: number, y: number) {
}
```

This form also allows omitting braces in VexaScript mode:

```vexa
class Point(val x: number, val y: number)
```

A derived class can invoke its base constructor in the heritage clause. The
arguments are expressions in the primary-constructor parameter scope, are
checked against the base constructor signature, and run before derived
properties and `init` blocks are initialized:

```vexa
abstract class Entity(val id: int)
class User(id: int, val name: string) : Entity(id)
```

The canonical formatted spelling is `extends Entity(id)`; the VexaScript
colon spelling above is equivalent. Supplying an incompatible argument or the
wrong number of arguments is a type error. When the base constructor has one
or more required parameters, a derived class with a primary constructor must
write the base invocation and provide compatible arguments. Omitting the call,
as in `class User(id: int) extends Entity`, is checked as a zero-argument base
call and is therefore an error. The invocation may be omitted only when every
base-constructor parameter is optional or defaulted.

Named arguments also work in base invocations. Given `class Pair<T>(val title: string, val count: T)`,
`class Derived extends Pair<number>(count: 21, title: "base") {}` passes `"base"`
as `title` and `21` as `count`. Argument expressions run in source order. The
compiler matches each value to its declared parameter before calling `super`.
An explicit `extends Pair<number>()` supplies zero arguments even if the derived
class omits its own primary parameter list. Both required parameters are missing.

### Base class factories

A function call in `extends` can select a constructor. When a VexaScript
class has no primary constructor and the callee resolves to a function,
the call runs once as the class is defined. The default derived constructor
forwards its arguments to the selected base. A declared constructor can
call `super(...)` explicitly.

```typescript
class Parent {
  constructor(public name: string) {}
}
function chooseBase() { return Parent }
class Child extends chooseBase() {}
new Child("Ada")
```

With standard decorators, the base call runs after the class decorator
expressions and before the member decorator expressions.

### Class fields

Class fields support:

- optional declaration kind keywords (`var`, `let`, `val`, `const`) before the member name; the legacy keyword-less form still works
- field name
- optional marker (`field?: TypeName`)
- definite assignment assertion marker (`field!: TypeName`)
- optional type annotation (`: TypeName`)
- optional initializer (`= expression`)
- access modifiers (`public`, `private`, `protected`)
- `readonly` fields (assignable from constructors, diagnosed on later writes); `val` and `const` are the preferred immutable spellings inside class bodies
- `static` fields

When a field has both a type annotation and an initializer, the initializer
must be assignable to the annotated type. No `number` value converts implicitly
to `int`, even when it is an integer-looking literal:

```vexa
class Invalid {
  var integerLooking: int = 0 // error: use 0i or int(0)
  var count: int = 0.5 // error: number is not assignable to int
}
```

Examples:

```vexa
class Demo {
  var a = 10
  let b: int = 20i
  c: int
  public val id?: string
  private static var count: int = 0i
  service!: Service
}
```

### ECMAScript private names

A field, method or accessor named with a leading `#` belongs to the class
that declares it. This applies to static members too. A subclass cannot use
a base class's private name directly. The editor offers private members
within the declaring class, including when completing a partial `this.#`.

```vexa
class Counter {
  #value = 0
  #next() { return ++this.#value }
  increment() { return this.#next() }
}
```

`counter.increment()` is public. Accessing `counter.#value` outside the class
is an error. The generated JavaScript preserves private names.

### Class methods and constructor

Class members can be methods, including `constructor`. Methods support the explicit `func`, `fn`, `fun`, and `function` keywords inside class bodies, with `func` canonical by default, while the older keyword-less form remains valid. Methods also support access modifiers (`public`, `private`, `protected`), `static`, and `abstract` signatures inside abstract classes. Derived class methods can use `super` calls and `super.member` access to reference inherited base-class behavior:

```vexa
class Demo {
  constructor() {
  }

  fun demo() {
  }
}
```

Method signatures support the same parameter syntax as function declarations.

Instance methods may also declare a `this` return type for fluent APIs in both VexaScript and TypeScript-style syntax:

```vexa
class Builder {
  fun next(): this {
    return this
  }
}
```

TypeScript-style computed method names are also supported, including async-iterator hooks such as `[Symbol.asyncIterator]()`:

```vexa
class Stream {
  sync *[Symbol.asyncIterator]() {
    yield 1
  }
}
```

Here the omitted method return type is inferred as `AsyncGenerator<int>` from
the yielded value.

Class fields and methods also support the `override` modifier when redefining a
member from a base class **or** from an implemented interface:

```vexa
class Base {
  value: string
}

class Child extends Base {
  override value: string
}
```

An instance `override` must match an instance member of a base class or an
implemented interface. A `static override` must match a static member of a
base class. An instance method may reuse a static method's name without
overriding it. A missing override target is reported as
`Member 'm' cannot override because no member with that name exists in base type
'B'`. When the overriding member's signature does not match the base-class
member it overrides, it is reported as `Member 'm' override type '...' does not
match base type '...'`, and the editor offers a "Fix signature of 'm' to match
base class 'B'" quick fix that rewrites the signature. The `override` modifier is
type-only and is erased from the emitted JavaScript.

An instance member that redefines an inherited instance member without
`override` produces a warning on the member name.
`Member 'm' must be declared with 'override' because it overrides a member from
a base class or interface`. This includes base classes and interfaces imported
from packages and `.d.ts` files. The warning does not prevent compilation. The
editor offers an "Add 'override'" quick fix that preserves the member's existing
declaration spelling. TypeScript-mode files retain TypeScript's optional
`override` behavior.

A class may declare at most one `extends` clause and one `implements` clause (the
`implements` clause may list several interfaces separated by commas). Surplus
clauses parse but are reported (`A class can only extend a single class` /
`A class can only have one 'implements' clause; list multiple interfaces
separated by commas`).

#### Abstract and interface member conformance

A concrete (non-abstract) class must provide an implementation for every
abstract member it inherits from its abstract base-class chain, and for every
member of the interfaces it implements. A missing abstract member is reported as
`Non-abstract class 'C' does not implement inherited abstract member 'm' from
class 'B'`; a missing interface member is reported as `Class 'C' incorrectly
implements interface 'I'. Property 'm' is missing`. An abstract subclass is
exempt — it may leave inherited abstract members unimplemented for a further
subclass to provide.

The nearest declaration in the base-class chain determines whether an
instance member still needs an implementation. If `Middle` redeclares a
concrete `Root.run` as `abstract override fun run(): number`, a concrete
subclass of `Middle` must supply `run` again. Further subclasses inherit that
implementation. Static fields and methods cannot satisfy abstract instance
members or interface requirements.

Abstract classes cannot be instantiated directly, with either `ClassName(...)`
or `new ClassName(...)`. Both forms report
`Cannot instantiate abstract class 'ClassName'`; concrete subclasses remain
constructible.

```vexa
abstract class Shape {
  abstract fun area(): number
}

class Square extends Shape {   // error: does not implement 'area'
}
```

A method implementing an interface or overriding a base method, including
an abstract method, can ignore trailing arguments supplied by the caller.
It may accept extra optional parameters. It cannot require extra arguments,
make an optional argument required, or declare incompatible types for the
parameters it accepts or the result. The editor offers a signature fix for
incompatible declarations.

```vexa
abstract class Test {
  abstract fun demo(a: int)
}

class Demo extends Test {
  override demo() {}   // the caller can still supply a through Test
}

class Invalid extends Test {
  override demo(a: int, b: int) {}   // a caller through Test may omit b
}
```

The editor offers an "Implement missing member" quick fix that inserts an
`override` stub (`override func ...` for methods by default, `override ...` for properties)
for each missing abstract or interface member.

### Interfaces

VexaScript supports interface declarations, including generic parameters and `extends`. Interface members can also use explicit member keywords (`const` / `val` / `var` / `let` for properties and `func` / `fn` / `fun` / `function` for methods), while the older TypeScript-style member form still works:

```vexa
interface PairStore<K, V> extends Iterable<K> {
  val keys: K[]
  val values: V[]
  fun get(key: K): V
  fun snapshot(): this
}
```

`interface` declarations are type-only and are omitted from emitted JavaScript output.

### Enums

VexaScript supports TypeScript-style `enum` and `const enum` declarations, including exported `export const enum` forms, with numeric auto-increment members, numeric initializers, and string initializers. Enum declarations create a named semantic type, enum member access is checked as a known member, and non-ambient enums emit JavaScript runtime enum objects. Ambient `declare enum` declarations participate in analysis but are omitted from emitted JavaScript.

An integer constant used as an enum initializer does not need the `i` suffix.
An implicit member after a negative or computed integer constant continues
from that value. For example, `enum Step { Start = -3, Next, End = 2 + 5, After }`
gives `Next` the value `-2` and `After` the value `8`.

A qualified enum member annotation such as `Direction.Up` resolves to the declaring enum type `Direction`.

Examples:

```vexa
enum Direction {
  Up,
  Down = 4,
  Left,
  Right = "right"
}

const enum Status {
  Ready = 1,
  Done
}

let direction: Direction = Direction.Up
```

### Type aliases

VexaScript supports type aliases for naming another supported type annotation form. Aliases may be generic and can be used anywhere a type annotation is accepted:

```vexa
type Text = string
type Boxed<T> = Box<T>
type Status = "ready" | "done"
type MaybeName = string?
type Pair = [string, int]
type EventPath = [EventTarget?]
type UserKey = keyof User
type UserName = User["name"]
type NameCopy = typeof currentUser.name
type UtilModule = typeof import("node:util")
type UUID = `${string}-${string}-${string}-${string}-${string}`
type Stream<R> = import("stream/web").ReadableStream<R>
let name: Text = "Ada"
let boxed: Boxed<Text> = new Box<string>()
```

`type` declarations are type-only and are omitted from emitted JavaScript output. Mapped and conditional types are preserved structurally by the parser; semantic analysis resolves the portions it understands and otherwise treats them conservatively as `unknown`. Template literal types are also resolved when their interpolated members reduce to literal or union-of-literal values; when an interpolation stays wide (for example `${string}`), the result degrades conservatively to `string` instead of `unknown`. Top-level conditional aliases also resolve a practical subset of common `infer` patterns such as array element extraction, `Promise<infer T>`, function return types, constrained forms like `infer U extends string`, and nested conditional branches; naked-type-parameter conditionals also distribute over unions in common cases. TypeScript readonly container shorthand such as `readonly string[]` and `readonly [string, int]` is also resolved semantically, including readonly-aware assignability and write/mutation diagnostics for readonly index access. Homomorphic mapped aliases also support practical key-remapping forms such as `as K`, `as Exclude<K, ...>`, and template-literal remaps like `` as `label_${K}` ``, plus `readonly`/`-readonly` and `?`/`-?` modifiers when the remapped keys reduce to string literals. `unique symbol` currently resolves conservatively as `symbol`, and TypeScript assertion signatures such as `(value: unknown) => asserts value is T` or `(value: T) => asserts value` are preserved as assertion-aware function types that participate in flow-sensitive narrowing for direct call-site checks. Constructor-signature type forms such as `new (...) => T` and `abstract new (...) => T` are also understood well enough for utility aliases like `ConstructorParameters` and `InstanceType`. Common TypeScript utility aliases such as `Partial`, `Required`, `Readonly`, `Pick`, `Omit`, `Exclude`, `Extract`, `NonNullable`, `Record`, `Awaited`, `ReturnType`, `Parameters`, `ConstructorParameters`, `InstanceType`, `ThisParameterType`, `OmitThisParameter`, `NoInfer`, `ThisType`, `Uppercase`, `Lowercase`, `Capitalize`, and `Uncapitalize` are also resolved when their inputs fit the currently supported type forms.

An optional alias can end at a line break, as in `type Label = string?`.
After an `extends` constraint, the question mark separates the two branches
of a conditional type even when the first branch starts on the next line.
For `ReturnType<() => string | undefined>`, the entire union is the function
result. To describe a union of functions, parenthesize each signature, as
in `(() => string) | (() => number)`.

`Awaited<T>` recursively unwraps `Promise` and `PromiseLike` in each union
member, including unions introduced by substituting a generic alias. For
example, `Awaited<Promise<number> | PromiseLike<string>>` is `number | string`.

`NonNullable<T>` uses the structural intersection `T & {}`. The empty
structural type accepts numbers, strings and other non-nullish values.
It excludes `null`, `undefined` and `void`. If no union members remain the
result is `never`. With `unknown` the result is `{}`. Generic aliases retain
the intersection until the type parameter is bound.

Indexed access may follow a type query, including chained forms such as
`typeof DIRECTIONS[number][2]`. Generic aliases apply omitted default type
arguments before their members are indexed, so declarations such as
`Application<R = Renderer>` with `canvas: R["canvas"]` retain the concrete
canvas type through imported `.d.ts` graphs.

An `Iterable<T>` generator return annotation checks each `yield` against `T`. An array can be passed where `Iterable<T>` is expected when its element type is compatible.

Generic template literal aliases substitute their parameters inside the
interpolations before expanding finite unions. Literal text stays unchanged.
For example, `` type Tag<T extends string> = `T:${T}` `` maps
`"red" | "blue"` to `"T:red" | "T:blue"`. In a mapped key, intersecting
a string literal with `string` in either order preserves the literal.

```vx
type Prefix<T> = { [K in keyof T as `key_${K & string}`]: T[K] }
val prefixed: Prefix<{ id: number }> = { key_id: 7 }
val id: number = prefixed.key_id
```

Narrowing a discriminated union to a specific record makes only that
record's fields available. If the record has a string index signature,
other keys remain accessible through that signature.

A mapped type can use a constant numeric enum as its keys. A tuple satisfies the map when it provides a compatible element at each required index.

A `typeof value === "object"` check narrows an unknown value to `object | null`. To use it as a non-null object, also guard against `null`.

### Type annotation forms

Supported type annotation forms in declarations/members:

- plain type names (`Point`, `number`, `K`)
- primitive/builtin type names (`int`, `number`, `string`, `boolean`, `bigint`, `long`, `void`, `null`, `undefined`, `any`, `unknown`, `never`, `object`, `symbol`)
- `unique symbol` type annotations, currently treated conservatively as `symbol`
- generic type references (`Map<K, V>`)
- array suffixes (`K[]`, `Map<K, V>[]`, `[int, number, Animation][]`)
- readonly container shorthand (`readonly string[]`, `readonly [string, int]`)
- optional type suffixes (`User?`, `(User)?`, `(() => void)?`), equivalent to `User | undefined` for `User`; the suffix may appear before an array suffix (`T?[]`) to describe an array of optional elements or inside a generic argument (`Context<User?>`, `createContext<User?>(undefined)`)
- union types (`string | number`)
- intersection types (`Named & Serializable`)
- function types (`(value: int) => string`, constructor signatures like `new (value: int) => Box`, and optional/rest parameters)
- object type literals (`{ x: int; label?: string }`)
- anonymous call signatures inside object types, including overloaded and generic signatures. Separate members with a comma, a semicolon or a line break. A callable object may also have named properties, as in `{ (x: string): number; <T>(x: T): T; label: string }`.
- literal types (`"ready"`, `404`, `true`)
- tuple types (`[string, int]`, `[value: T, setter: (newValue: T) => void]`, `[EventTarget?]`)
- `keyof` type operators (`keyof User`)
- `typeof` type queries over values, dotted members, and module imports (`typeof config`, `typeof user.name`, `typeof import("node:util").format`)
- indexed access types (`User["name"]`, `Tuple[0]`, `User[keyof User]`)
- template literal types (`` `${string}-${string}` ``)
- import types (`import("stream/web").ReadableStream<R>`, `import("pkg").Thing`)
- mapped types (`{ [K in keyof T]?: T[K] }`, `{ [K in keyof T as Exclude<K, "id">]: T[K] }`, `{ [K in keyof T as `label_${K}`]-?: T[K] }`)
- conditional types (`T extends U ? X : Y`)
- inferred conditional-type variables (`T extends (infer U)[] ? U : T`)

## Expressions

### Literals

Supported literals:

- integer literals (`10`)
- decimal/scientific number literals (`10.573`, `10e-3`, `.5`, `.01`)
- numeric separators (`1_000`, `10.5_25`, `1e1_0`)
- non-decimal integer literals (`0xff`, `0b1010`, `0o755`)
- bigint literals (`10n`, `0xfn`)
- long literals (`10L`, `0xffL`)
- string literals (`"hello"`, `'hello'`)
- character literals (`#'a'`, `#"😀"`, `#'\u0061'`), represented as Unicode code-point integers
- template string literals with interpolation (`` `hello ${name}` ``)
- regular expression literals (`/abc+/gi`)
- boolean literals (`true`, `false`)
- nullish literals (`null`, `undefined`)
- array literals (`[1, 2, 3]`) with spread elements (`[0, ...values]`) and sparse holes (`[1, , 3]`)
- object literals (`{a: 1, b: 2}`), including shorthand properties, spread properties, computed keys, string/number literal keys, and method properties (`{ add(a, b) { return a + b } }`)

### Character and string literals

Single and double quotes create strings. A Unicode escape can specify a
UTF-16 code unit (`\u0041`) or a code point (`\u{1F30D}`). The braced form
requires at least one hexadecimal digit and accepts values up to U+10FFFF.
A supplementary character takes two UTF-16 code units, so `"\u{1F30D}".length`
is 2. These escapes also work in template literals.

Prefix either quoted form with `#` to create an integer character literal. A character literal must
decode to exactly one Unicode code point:

```vexa
val singleQuoted: string = 'text'
val doubleQuoted: string = "text"
val ascii: int = #'a'        // 97
val emoji: int = #"😀"       // 128512 (U+1F600)
val escaped: int = #'\u0061' // 97
val newline: int = #'\n'     // 10

val matches = 'A'.charCodeAt(0) == #'A'

match (str.codePointAt(0)) {
  #'\n' -> handleNewline()
  else -> handleOther()
}
```

The JavaScript emitter emits the character as a direct integer constant,
so ASCII-oriented scanners can compare `charCodeAt` results without allocating a
one-character string. For supplementary Unicode characters, the literal still
stores the complete code point rather than an individual UTF-16 code unit.

Hash-prefixed values containing zero or multiple code points, such as `#''` or
`#'aaa'`, are errors. The editor offers a **Convert to double-quoted string**
quick fix, which removes the character marker and rewrites the decoded value
safely (for example, `#'aaa'` becomes `"aaa"`). Unprefixed single- and
double-quoted literals can be used for all string values in `.vx` files.

The `#` character-literal prefix is VexaScript syntax. TypeScript mode remains
unchanged: both quote styles are strings in `.ts`, `.tsx`, and `.d.ts` sources.

### Unary operators

Supported unary operators:

- unary plus (`+x`)
- unary minus (`-x`)
- logical not (`!x`)
- bitwise not (`~x`)
- `typeof x`
- `void x`
- `delete x`
- `await x`
- `yield x` and `yield* iterable` in generator functions
- prefix increment (`++x`)
- prefix decrement (`--x`)
- postfix increment (`x++`)
- postfix decrement (`x--`)

### Binary operators

Supported binary operators:

- range: `...` (inclusive), `..<` (exclusive)
- exponentiation: `**`
- multiplicative: `*`, `/`, `%`
- additive: `+`, `-`
- shift: `<<`, `>>`, `>>>`
- relational: `<`, `>`, `<=`, `>=`, `in`, `is`, `instanceof`
- equality: `==`, `!=`, `===`, `!==`
- bitwise: `&`, `^`, `|`
- logical: `&&`, `||`, `??`

Logical operators return operand values rather than coercing their result to
`boolean`. Their inferred type contains only branches that can complete and
produce a value: `a || b` combines the truthy part of `a` with `b`, `a && b`
combines the falsy part of `a` with `b`, and `a ?? b` combines the non-nullish
part of `a` with `b`. An abrupt control-flow expression has type `never` and
therefore does not widen the result:

```vexa
fun lookup<T>(array: T?[], index: int): T {
  val result = array[index] || throw Error("Not found") // T
  return result
}

for (item of array) {
  val it: T = item ?? continue
  consume(it)
}
```

Use `??` when only `null` or `undefined` should trigger the right operand.
`||` also takes its right branch for falsy values such as `false`, `0`, and the
empty string. A guard whose right operand returns, throws, breaks, or continues
also narrows the guarded identifier or stable member expression on the normal
continuation path.

Loop conditions use the same smart-cast rules as `if` conditions. A nullable
value tested by a `while` or classic `for` condition is non-null in the loop
body and update expression. Guard clauses also preserve compound facts after
an abrupt branch: after
`if (!(shape instanceof PolygonShape) || !tag) continue`, the remaining loop
body sees `shape` as `PolygonShape` and `tag` as non-null.

### Assignment operators

Supported assignment operators:

- `=`
- `+=`, `-=`, `*=`, `**=`, `/=`, `%=`
- `<<=`, `>>=`, `>>>=`
- `&=`, `|=`, `^=`
- `&&=`, `||=`
- `??=`

Exponentiation assignment (`**=`) and bitwise XOR assignment (`^=`) follow
TypeScript. Assignments associate to the right, so `a **= b **= 2` updates `b`
before using its new value as the exponent. When a binary operator is
overloaded, `items[next()] += delta` reads the element, calls `operator+` and
stores the result in that same slot. The receiver and index are each evaluated
once, before the right operand.

### Pipeline operator

The expression `input |> body` evaluates `input` once, binds its value to
the read-only topic `%` and evaluates `body`. The result and type of the
pipeline come from the body. Stages run from left to right. Short-circuit
operators such as `||` and `??` bind more tightly than `|>`.

The topic has the type of the preceding result. If `panel.attach(parent)`
returns `void`, then `panel.attach(parent) |> %.refresh()` is an error
on `refresh`. Use `panel..attach(parent)..refresh()` to call both methods
on the panel. A pipeline can end with a call that returns `void`.

A cascade ending in a method call can feed a pipeline directly.
`panel..attach(parent) |> %.width` reads the width of the original panel
after attaching it, even when the pipe starts on the next line. A pipe
in a cascade assignment belongs to the assigned value. Write
`(panel..width = 10) |> %.width` to pipe the whole cascade instead.

```vexa
val label = "  Vexa  "
    |> %.trim()
    |> %.toUpperCase()
    |> "[" + % + "]"

val square = 3 + 1 |> % * %            // 16
val remainder = square |> % % 3        // 1
val nested = 3 |> % + (% + 1 |> % * %) // 19
val absolute = -5 |> (% < 0 ? -% : %)  // 5
```

Each stage must refer to its own topic at least once. A nested pipeline
can use the outer topic in its input. Its body introduces a new topic.
Using `%` as an operand outside a pipeline, assigning to it, updating it,
or writing a stage such as `value |> stringify` is an error. Write
`value |> stringify(%)` to call the function. At an infix position `%`
still computes the remainder.

Parenthesize a conditional, assignment, arrow function or `yield` used as
the entire stage body. For example, `value |> (() => %)` returns a closure
over the input. A stage can await a promise in an asynchronous context
with `promise |> await %`. A thrown exception stops evaluation before the
next stage.

VexaScript uses the provisional `%` spelling from the
[TC39 pipeline draft](https://tc39.es/proposal-pipeline-operator/).
Use this syntax in `.vx` sources. Both compilers lower it to JavaScript.

### Cascade operator

The cascade operator `..` evaluates a receiver once, applies each following member operation to that same receiver, and returns the receiver. It is useful for constructing and configuring objects without repeating the variable name.

```vexa
val badge = Graphics()
  ..point = Vec2(centerX, centerY - 16)
  ..beginFill(0xff6b35)
  ..drawRoundedRect(-110, -64, 220, 128, 28)
  ..endFill()
```

This is equivalent to creating the `Graphics()` value, assigning `point`, calling the listed methods on that value, and using the configured value as the initializer for `badge`. Cascade operations currently support member assignments and member calls.

### Conditional and comma operators

An empty array literal branch preserves the array element type inferred from the other branch.

VexaScript supports ternary conditional expressions:

```vexa
condition ? whenTrue : whenFalse
```

If either branch has type `any`, the result is `any` regardless of branch
order. For example, when `data` has type `any`, `ready ? data : undefined`
can still yield a value with properties.

Comma expressions are supported at the lowest expression precedence. They evaluate operands left-to-right and use the final operand type during semantic analysis:

```vexa
let value: string = (log(), "ok")
for (let i = 0; i < 10; i++, total += i) {
  work
}
```

Comma-delimited lists such as call arguments and array elements remain separate syntax, so `fn(a, b)` is parsed as two arguments. Use parentheses for a comma expression argument, for example `fn((a, b))`.

### Regular expression literals

VexaScript supports JavaScript-style regular expression literals in expression positions. They are emitted unchanged and are inferred semantically as `RegExp` named values, which can be supplied by ambient declarations or host TypeScript definitions.

```vexa
declare class RegExp {}
let matcher: RegExp = /a[0-9]+/gi
```

Expression positions include braced template substitutions and JSX containers.
For example, `` `${/=/.test(text)}` `` starts with a regular expression,
while the slash in `` `${count / 2}` `` divides the preceding value.
In JSX, `{/if/.test(text)}` evaluates a regular expression and `{/if}`
closes a conditional block.

A regular-expression literal is also a built-in matcher pattern for `is` and
subject `match`. It only matches string subjects, uses search semantics, and
narrows a successful `unknown`, `any`, or union subject to its string portion.
Matcher patterns support no flags or the `g` and `i` flags; other flags are
rejected in matcher position. Ordinary
regular-expression expressions retain the flags supported by their target
backend.

```vexa
if (value is /^ready-[0-9]+$/i) {
  val text: string = value
}
```

### Type assertions

Assertions in a loop retain the declaration scope of the iterator's inferred element type. For example, a union element from an imported collection can be asserted to one of its alternatives without importing the union's name. An instance matches an anonymous object annotation through its public instance properties, including properties inherited from a generic base class.

A callback annotation such as `() => string | null | undefined` permits `null` and `undefined` as return values. The union is the result of the callable.

VexaScript supports TypeScript-style `value as TypeName` assertions in expressions. Assertions are erased during JavaScript emission and the semantic checker treats the expression as the asserted target type. The checker reports an unsafe assertion when neither the source type nor target type is assignable to the other.

When checking an assertion involving a constrained type parameter, the checker considers its bound. For `T extends Actor` where `Actor` has a required `score` field, an `Actor | undefined` value can be asserted to `T | undefined`. Asserting a `number | undefined` value to the same target reports an unsafe assertion. Sharing the optional branch alone does not establish assignability.

```vexa
let value: unknown = readValue()
let name: string = value as string
```

The angle-bracket cast form `<TypeName>value` is **not** available in VexaScript, because `<` always begins an embedded XML/JSX element (see [Embedded XML / JSX](#embedded-xml--jsx)). The angle-bracket cast remains available only when the parser runs in TypeScript mode with JSX disabled (the default for `.d.ts`-style consumption).

### Embedded XML / JSX

VexaScript supports embedding XML directly in expressions, exactly like JSX/TSX. There is a single VexaScript mode and it always enables this: a `<` in expression position that is followed by a tag name (or `>` for a fragment) starts an element instead of a less-than operator.

```vexa
val greeting = <div class="greeting" id={userId}>Hello {name}!</div>
val list = <ul>{items.map((item) => <li key={item.id}>{item.name}</li>)}</ul>
val fragment = <><Header/><Body {...props}/></>
```

Supported features mirror JSX/TSX:

- A name beginning with a Unicode uppercase letter (`<Foo>`, `<𝒜>`) or containing a dot (`<ui.Button>`) refers to a component. Other names such as `<div>` are intrinsic tags. Each segment needs a name. Use `<>...</>` for a fragment.
- Self-closing elements (`<input/>`), fragments (`<>...</>`), and nested elements.
- Attributes: string values (`class="x"`), expression containers (`value={expr}`), boolean shorthand (`disabled`), and spread attributes (`{...props}`).
- Children: text (with JSX whitespace normalization), expression containers (`{expr}`), nested elements, and Svelte-style `{#for}` / `{#if}` blocks.

In `<Row x={(first(), second())}>{(a, b)}</Row>`, the factory receives the
result of `second()` as `x` and one child with the value of `b`. Both sides of
each comma expression run from left to right. The same grouping applies to
spread operands in JSX and object literals. A JSX attribute named `__proto__`
creates an own property on the props object.

An empty JSX expression container, `{}`, is a valid expression whose value is
`undefined`. This applies both to attribute values and children. For example,
`<button onAbort={} />` is equivalent to `<button onAbort={undefined} />` and
emits `onAbort: undefined`; parsing continues normally with any following
attribute. In a child list, an empty container contributes an `undefined`
child, which classic JSX renderers normally ignore.

JSX child lists support block control flow without leaving the markup. A `for`
block accepts `of` or `in`, introduces its iterator only inside the block body,
and contributes the resulting element array as a child. An `if` block tests its
branches in order; `{:else if ...}` and `{:else}` are optional, and a false
block without an else branch contributes `null`.

```vexa
<ul>
  {#for item of items}
    {#if item.enabled}
      <li>{item.name}</li>
    {:else if item.pending}
      <li>Pending: {item.name}</li>
    {:else}
      <li>Disabled: {item.name}</li>
    {/if}
  {/for}
</ul>
```

Block markers are valid only in JSX children. Their bodies may contain text,
expressions, nested elements, or more blocks. A single child is lowered
directly; multiple children are grouped in a fragment. The JavaScript backend
reuses ordinary array-comprehension and conditional-expression emission, so
the same scope and expression semantics apply inside and outside JSX.

Embedded XML is transpiled with the classic React runtime: elements become `React.createElement(...)` calls and fragments use `React.Fragment`. Intrinsic lowercase tags are emitted as string literals; component and dotted tags are emitted as references.

```js
// <div class="greeting">Hi {name}</div>
React.createElement("div", { class: "greeting" }, "Hi ", name)
```

As in classic React JSX, `<MyComponent/>` passes the `MyComponent` function to
the configured element factory; emitting the factory call does not itself
execute the component. React renderers perform that invocation later. A small
custom factory that wants eager component execution must dispatch function
tags explicitly and add `children` to the props object, as demonstrated by
`samples/jsx-blocks/`.

The element factory and fragment factory are configurable. They default to the classic React runtime (`React.createElement` / `React.Fragment`) but can be overridden through the emitter/transpile options `jsxFactory` and `jsxFragmentFactory`, the `vexa build` flags `--jsx-factory` and `--jsx-fragment-factory`, or a project-level `tsconfig.json` (`compilerOptions.jsxFactory` and `compilerOptions.jsxFragmentFactory`). A `tsconfig.json` with `compilerOptions.jsxImportSource` set to `"preact"` is mapped to Preact's classic factories (`h` and `Fragment`) while VexaScript emits classic JSX factory calls.

```json
{
  "compilerOptions": {
    "jsxFactory": "h",
    "jsxFragmentFactory": "Fragment"
  }
}
```

```js
// with --jsx-factory h --jsx-fragment-factory Fragment or the tsconfig.json above
// <><span/></>
h(Fragment, null, h("span", null))
```

In TypeScript mode, embedded XML is opt-in through the `jsx` parser option; enabling it disables the angle-bracket cast (matching `.tsx` semantics).

### Range expressions

Range expressions are supported with `start ... end` (inclusive) and `start ..< end` (exclusive), matching Swift syntax:

```vexa
0 ... 10   // inclusive: 0, 1, 2, ..., 10
0 ..< 10   // exclusive: 0, 1, 2, ..., 9
```

`...` is end-inclusive, so `0 ... 10` iterates/generates values from `0` to `10`. `..<` is end-exclusive, so `0 ..< 10` iterates/generates values from `0` to `9`.

Range construction evaluates the start and end once, in that order. Changing
a bound inside the loop cannot change the range. A fresh shorthand iterator is
read-only. An explicit `let` binding may change inside an iteration without
affecting the next value produced by the range.

Useful in for loops:

```vexa
for (n of 0 ..< 10) {
  console.log(n)
}
// equivalent to
for (let n = 0; n < 10; n++) {
  console.log(n)
}
```


### Member access

Supported member access forms:

- dot access: `obj.prop`
- safe access: `obj?.prop`
- non-null asserted access: `obj!.prop`
- computed access: `obj[index]`
- optional computed access: `obj?.[index]`

Optional member and computed access include `undefined` in their inferred result type. Non-null asserted access removes `null` and `undefined` from the receiver type before resolving the member and is erased to normal dot access during JavaScript emission.

Parentheses end optional short-circuiting. If `item` is null, `item?.data.score`
returns `undefined`. In `(item?.data).score` the second access runs on
`undefined` and throws. The checker reports this access when the grouped
result can be nullish. Use `item?.data?.score` if either value can be missing.

These access forms also resolve extension methods. For `value?.method(args)`,
the receiver is checked once and the extension method is skipped for a nullish
receiver; `value!.method(args)` resolves the extension against the non-nullish
receiver type.

Assignments may also target optional member chains such as `countRef.current?.style?.background = "grey"`. These are emitted as guarded JavaScript expressions that first capture the nullable receiver into a temporary and only perform the final write when that receiver is non-nullish.

### Array literals

A final comma after a value is a separator. Each additional comma creates
an empty slot. For example, `[1,]` has length 1 and `[1,,]` has length 2.
In the latter array, `1 in array` is false.

Array literals preserve sparse holes during emission and execution. A hole
contributes `undefined` to semantic element inference, so `[1, , 3]` is
compatible with `(int | undefined)[]` and emits a sparse JavaScript array.
A conditional element such as `if (ready) { read() }` contributes its result
only when the condition is true. When false it creates no slot. The same
rules apply in field initializers and default arguments.

The comma after an unbraced branch separates elements. Parenthesize an
intentional comma expression as in `[(a, b)]`. TypeScript-style tuple type
annotations use square brackets, including labeled tuple elements such as
`[value: T, setter: (newValue: T) => void]`.

```vexa
let values: (int | undefined)[] = [1, , 3]
let state: [value: int, setter: (newValue: int) => void] = [0, (newValue: int) => {}]
let filtered = [1, if (enabled) 2, 3]
```

### Object literals

Object literals support explicit properties, shorthand properties, spread properties, computed keys, string literal keys, number literal keys, and optional trailing commas. Later properties override earlier spread properties during semantic shape inference.

When the expected type has a complete, closed set of fields, each directly
written key must belong to that set. For example, given `interface State { entry: string }`,
`val state: State = { entry: "ok", extra: 1 }` reports an error on `extra`.
The check also applies to quoted keys, numeric keys, shorthand bindings and
computed names that the checker can resolve statically. A key may belong to
any object alternative of a union. An open string index accepts additional
keys. Properties introduced by a spread or an existing variable still
participate in ordinary structural assignment.

An unbound shorthand such as `{ en }` reports the missing variable. Until the
literal contains an independently checkable field, that unresolved name
does not cause a second error about the shape of the whole object. A literal
such as `{ entry: 1, en }` still reports the incompatible type of `entry`.

Spread operands may be statically typed as `any`, `unknown`, `object`, a named
object type, or an inferred object literal shape. `any` is accepted because its
properties are deliberately unknown at compile time; known primitive operands
such as `int` or `string` remain errors.

```vexa
let name = "Ada"
let base = { id: 1, name: "Base" }
let user = { name, ...base, name: "Grace", [dynamicKey]: value, "display name": name, 1: value, }
```

Object spread operands are semantically checked as object-compatible values. Known object, class, and interface member types are merged into the inferred object shape.

### Function calls

Function call expressions are supported, including calls chained from member access, optional calls, spread arguments, and optional generic type arguments:

```vexa
hello.world[0].test(arg1, arg2)
maybeCallback?.(arg1, arg2)
collect("label", ...values)
factory<string, number>(arg1, arg2)
```

#### Named arguments

Call and `new` arguments may be passed by parameter name using `name: value`.
Named arguments can be written in any order and freely mixed with leading
positional arguments. Expressions run once in written order. The compiler
then passes their values in parameter order, leaving skipped defaults intact. Editor completion suggests the
available parameter names (for example `url:`) inside an argument list.

An import alias changes the local name of the callable. Argument names and
positions still come from the original declaration. A class that inherits a
constructor also inherits its parameter names. For example, given
`class Pair<T>(val title: string, val count: T)`, a declaration of
`class Child extends Pair<number> {}` accepts
`new Child(count: 25, title: "order")`. The inherited `count` parameter has
type `number`. Resolve each `extends` clause in the module that declares it. If that module
imports `Pair as Row`, a class named `Row` in the caller has no effect on
the inherited argument order or field types.

```vexa
fun connect(host: string, port: number) {}

connect(port: 8080, host: "localhost")   // reordered to connect("localhost", 8080)
connect("localhost", port: 8080)          // positional + named

class Point(val x: number, val y: number)
let point = Point(y: 2, x: 1)             // reordered to new Point(1, 2)
```

### Class instantiation and new expressions

A declared class can be called directly to instantiate it. `ClassName(arguments)` is equivalent to `new ClassName(arguments)`. Constructor-only ECMAScript globals from ambient declarations use the same class-call style, including calls with generic type arguments such as `Map<string, number>(entries)`:

```vexa
class Point(val x: int, val y: int)
let point = Point(1, 2)
let scores = Map<string, number>([["Ada", 3]])
```

Generic constructors infer type arguments from supplied values, including the concrete element types of array literal arguments. An explicit surrounding instance annotation can supply the constructor's type arguments and is used when checking the argument expressions.

TypeScript-style `new` expressions are also supported, including constructor arguments, generic type arguments, and member-based constructor targets:

```vexa
new instance()
new instance
new Map<string, string>()
new hello.world[0].test(arg1, arg2)
```

## Statements and control flow

### Smart casts

Within `if`, `else`, and ordered `match` branches, stable identifier and
member-expression types are narrowed by `is`, `instanceof`, and
range-membership (`in`) checks. The false branch excludes definitely matched
members from union types, and negated checks reverse the branch narrowing.

The object property check `"body" in value` narrows a union on both branches. A known shape without `body` is excluded from the true branch, and a shape that guarantees `body` is excluded from the false branch. A shape with optional `body` can remain on both branches.

A local nullable variable can narrow after a single guarded initialization such as `if (!value) { value = fallback }` or `value ??= fallback`. Statements directly after the initialization in the same block can use the initialized type. The check after the whole `if` requires both continuing paths to establish a non-nullish value for the same binding.

A standalone write to a stable property such as `state.entry` replaces its previous null check. After `state.entry = { name: "ok" }` or `state.entry ??= fallback` with a known non-nullish value, a read in the same block can use the declared non-nullish field type. A guard such as `if (!state.entry) state.entry = fallback` also establishes that type on continuation. A write of a possibly missing value makes the next read require a check again. Replacing `state` invalidates previous checks on `state.entry`. A write through an optional chain can be skipped, so it cannot establish unconditional initialization.

Comparisons of `typeof value` with `"string"`, `"number"`, `"bigint"`,
`"boolean"`, `"symbol"`, or `"undefined"` narrow the value on each branch.
These comparisons preserve narrower numeric types such as `int` and work
inside short-circuit conditions. In `!token || token.kind !== Kind.Number`,
the right-hand comparison uses the non-nullish `token` type established by
the left-hand guard.

The basic nominal form of `is` remains a shorter spelling of `instanceof`:
`value is Cat` emits a JavaScript `instanceof` check. `is` additionally accepts matcher patterns without
custom matcher objects:

- primitive type patterns use runtime type tests: `string`, `number`/`int`,
  `boolean`, and `bigint`/`long` lower to JavaScript `typeof` checks;
- primitive literals use exact matching;
- regular-expression literals search string subjects and narrow successful
  branches to `string`;
- object patterns require each listed property and recursively match values;
- a shorthand object property such as `{ payload }` checks presence without
  introducing a binding;
- array patterns require an array of exactly the written length, with holes as
  unchecked positions; one standalone `...` wildcard permits any number of
  elements at that position, as in `[first, ..., last]`;
- `and` and `or` apply multiple patterns to the same subject;
- leading relational patterns such as `>= 10` compare the same subject.

The subject and each recursively inspected property are captured before their
nested checks, so a source expression is evaluated once. Matcher patterns use
the shared JavaScript lowering path.

```vexa
if (value is Cat) {
  value.meow()
} else {
  value.bark()
}

if (result is ({ kind: "ok" } and { payload })) {
  // result.kind is narrowed to the literal type "ok" here.
  consume(result.payload)
}

if (temperature is (>= 10 and < 20)) {
  log("between ten and twenty")
}

if (input is string) {
  val text: string = input
}

if (value in 0 ... 10) {
  let numberValue: int = value
}
```

### Block statements

Blocks are supported with braces:

```vexa
{
  let a = 1
  let b = 2
}
```

### While

```vexa
while (condition) {
  doWork
}
```

### With

VexaScript supports TypeScript-style `with` statements. The object expression and body are visited during semantic analysis, and the statement is preserved during JavaScript emission.

```vexa
with (scope) {
  use(value)
}
```

### Switch statements

VexaScript supports `switch` statements with `case` and `default` clauses. Semantic analysis reports an error when a switch body contains more than one `default` clause. It also reports non-empty cases that can fall through to a following case; add an explicit `break`, `return`, `throw`, or `continue` when a case should stop before the next label. LSP diagnostics expose dedicated codes for duplicate defaults and switch fallthrough.

```vexa
switch (value) {
  case 1:
    break
  default:
    break
}
```

### Do-while

```vexa
do {
  work
} while (condition)
```

### For

VexaScript supports TypeScript-style `for` loops:

```vexa
for (let i = 0; i < 10; i += 1) {
  work
}
```

Each clause is optional:

```vexa
for (;;) {
  break
}
```

VexaScript also supports `for-in` without declaration keyword:

```vexa
for (value in iterable) {
  work
}
```

VexaScript also supports `for-of` without declaration keyword:

```vexa
for (value of iterable) {
  work
}
```

The source expression must have an iterable type. Classes and interfaces that
declare `[Symbol.iterator]()` are synchronous iterables; declarations with
`[Symbol.asyncIterator]()` are asynchronous iterables. When the source is
asynchronous, VexaScript infers the yielded element type and emits a JavaScript
`for await...of` loop automatically:

```vexa
class Stream {
  sync *[Symbol.asyncIterator]() {
    yield 1
  }
}

sync fun consume(stream: Stream) {
  for (value of stream) console.log(value) // value: int
}
```

A non-iterable `for-of` source is a type error, and the diagnostic range covers
the source expression after `of` rather than the whole loop.

A fresh shorthand iterator is scoped to the loop. If the name refers to a
mutable variable or parameter, `for (value of items)` writes each element to
that binding and `for (key in object)` writes each enumerable key. The last
write remains visible after the loop. An empty loop leaves the value intact.
Use an explicit declaration for a new binding that shadows an existing one.

```vexa
let last = 0
for (last of [1, 2, 3]) {}
for ({ score: last } of players) display(last)
```

Declaration-based array and object destructuring is supported in `for-of` loops:

```vexa
for (val [key, value] of entries) consume(key, value)
for (val { name :: string } of records) console.log(name)
```

Range iteration syntax is supported and transpiles to a classic index loop:

```vexa
for (a of 0 ... 10) console.log(a)
```

### Array comprehensions

VexaScript array comprehensions build a new array from a `for-of` or `for-in`
header followed by one result expression:

```vexa
val doubled = [for (value of [1, 2, 3]) value * 2]
val normal = [for (n in 0 ..< 10) n]
val transformed = [for (n in 0 ... 9) if (n % 2 == 0) n else n * 3]
val optional = [for (n in 0 ... 9) if (n % 2 == 0) n]
val mixed = [1, 2, for (n in 0 ... 9) n, ...items, for (n in 0 ... 9) n * 2, 0]
val conditionalMixed = [
  for (n in 0 ... 9) if (n % 2 == 0) n else n * 3,
  for (n in 0 ... 9) if (n % 2 == 0) n,
]
```

Inside a comprehension, both `in` and `of` visit iterable values in iteration
order. The `in` spelling follows declaration-free VexaScript loops rather than
JavaScript and TypeScript `for-in` object-key iteration. Ranges are iterable, so
either spelling works with `...` and `..<`. The iterator may omit its declaration
keyword, or it may use a normal declaration and binding pattern:

```vexa
val labels = [for (val [name, score] of entries) "$name:$score"]
```

The iterable is evaluated once before the iterator enters scope. A conditional
source evaluates only the selected branch. A braced result branch contributes
the value of its last expression. A false filter skips the branch entirely.

```vexa
val selected = [for (n of (if (enabled) [1, 2] else [3])) if (n > 1) { n * 2 }]
// [4] when enabled, [6] otherwise
```

Each item passes through the filter once. Matching results are appended in order to a
fresh array. In an async function, `await` in the source, filter or result
preserves this order.
The array element type is inferred from the result expression. Because `if` is
an expression, it may be used directly as the comprehension body. At the top
level of a comprehension body, an `if` without `else` acts as a filter: its
value is appended only when the condition is true, and false iterations append
nothing. The element type is inferred from the true branch alone. A
comprehension accepts one `for-in` or `for-of` header and one expression body;
classic three-clause loops, statement bodies, and `for await` are not supported
inside the brackets.

A comprehension may also appear wherever an array element may appear. Its
results are inserted directly into the surrounding array, like an implicit
spread. Multiple comprehensions, ordinary elements, holes, and explicit spreads
may be interleaved; every element is evaluated and appended from left to right.
Comprehension elements accept the same separating and trailing commas as other
array elements, including when the array starts with a comprehension whose body
is an unbraced `if` expression.

When running in `typescript` parser mode, `for-in` and `for-of` with declaration iterators are supported:

```typescript
for (let value in iterable) {
  use(value);
}

for (const value of iterable) {
  use(value);
}
```

### If / else

VexaScript supports TypeScript-style `if` statements with optional `else`:

```vexa
if (condition) {
  doWork
} else {
  fallback
}
```

In VexaScript mode, `if` is also an expression. A single-expression branch
evaluates to that expression, and a block branch evaluates to its final
expression statement. A branch that returns, throws, breaks, or continues has
type `never`, so it does not widen the type of the reachable branch. An omitted
`else` contributes `undefined` to the result type.

```vexa
val label = if (enabled) "ready" else "disabled"
val port = if (configured) {
  log("using configured port")
  configuredPort
} else {
  8080
}
```

### Switch / case / default

VexaScript supports TypeScript-style `switch` statements with `case` and optional `default`. Non-empty cases must end control flow explicitly before the next label:

```vexa
switch (value) {
  case 1:
    return 1
  default:
    return 0
}
```

### Match expressions

VexaScript supports an expression-oriented conditional match form. Arms are
checked from top to bottom, and the first truthy condition supplies the value
of the whole expression. There are two deliberate arm spellings:

- the compact `->` form omits `when`: `condition -> body`;
- the colon form requires `when`: `when condition: body`.

Writing `when condition -> body` or `condition: body` is an error. `else` and
`default` are equivalent fallback arms and may use either delimiter.
Arms may also be separated by semicolons on the same line. A computed subject
is evaluated once. An arm may use `await` in an async function or `return` from
the enclosing function, just as in an `if` branch.

```vexa
val label = match {
  value == 1 -> "one"
  when value == 2: {
    val name = "two"
    name
  }
  else -> "other"
}
```

`match` also accepts a subject. Subject arms use the same delimiter rule and
interpret their conditions as matcher patterns. The subject is evaluated
exactly once. For an identifier subject, references to that identifier inside
the selected arm see the narrowed type:

```vexa
val label = match (result) {
  { kind: "ok" } -> result.value
  when { kind: "error" }: result.message
  else -> "pending"
}

val bucket = match (score) {
  >= 10 and < 20 -> "teens"
  when 20 or 30: "exact milestone"
  default -> "other"
}

val framed = match (parts) {
  ["start", ..., "end"] -> "framed"
  else -> "other"
}

val packetLabel = match (packet) {
  [string, val amount: number, 3] -> "amount=" + amount
  { kind: "ok", payload: val payload } -> consume(payload)
  else -> "invalid"
}

val route = match (path) {
  /^\/users\/[0-9]+$/i -> "user"
  else -> "other"
}
```

A standalone `...` in an array pattern is a non-binding wildcard for zero or
more elements. It may appear once, including at the beginning, middle, or end.
Without it, array patterns continue to require exact length. Rest bindings such
as `[head, ...tail]` are not supported.

Subject patterns may introduce branch-local bindings. `val name` captures the
matched value and infers its narrowed type. `val name: Type` first applies the
same primitive or nominal type pattern and then captures the value with that
type. Bindings may be nested in array elements and object property values, and
are available only in the selected arm. They are deliberately limited to
subject `match` arms; a boolean `is` expression performs matching and narrowing
but does not introduce names.

A two-variant result can be represented as a structural union such as
`type Result<T, E> = { kind: "ok", value: T } | { kind: "err", error: E }`.
A match on `{ kind: "ok" }` selects the success record and leaves the error
record for the fallback. A second condition on the payload can fail even
for a success record, so that failure alone cannot exclude all successes.

The last expression in a braced arm is its value, so the arm does not need an
explicit `do` keyword. An arm may also be a single expression or a control
statement such as `throw`. The compiler lowers condition matches to nested
`if` expressions and subject matches to a single-evaluation immediately
invoked expression around the same `if` chain. This preserves contextual result
types, cumulative false-branch narrowing, short-circuit evaluation, and branch
scoping in JavaScript emission.

Custom matcher objects are never invoked and are not supported. Computed object
keys, object rest, and array rest bindings are also unsupported. Regular-expression
matcher patterns accept only the portable `g` and `i` flags (or no flags) and
never coerce non-string subjects.

### Control-flow statements and expressions

The following forms are statements, and in VexaScript mode they may also be
used wherever an expression is accepted:

- `return`
- `return expression`
- `throw expression`
- `continue`
- `continue label` for labeled loop targets
- `break`
- `break label` for active statement labels

`return`, `throw`, `continue`, and `break` expressions have type `never`. They
preserve normal short-circuit and evaluation-order behavior, which makes guard
expressions concise without introducing a helper closure:

```vexa
array[item] || throw Error("Not found")
ready || return fallback

for (val item of items) {
  item.isVisible || continue
  item.isTerminal || break
  render(item)
}
```

The same label and enclosing-context rules apply in expression position:
labeled `continue` must target a loop, `break` must target an active loop,
switch, or label, and `return` must be inside a function. These expression
forms are lowered to ordinary target-language control-flow statements before
JavaScript emission. TypeScript parser mode keeps the standard
TypeScript statement-only grammar.

The remaining statement-only forms are:

- `debugger`
- empty statements (`;`), including as loop bodies such as `while (condition);`

### Statement labels

Statements can be labeled. Labeled `break` targets may reference any active label, while labeled `continue` targets must reference a label whose statement is a loop.

```vexa
outer: while (running) {
  if (done) break outer
  continue outer
}

blockLabel: {
  break blockLabel
}
```

### Try / catch / finally

VexaScript supports TypeScript-style exception handling:

```vexa
try {
  riskyWork()
} catch (err) {
  throw err
} finally {
  cleanup()
}
```

### Defer

`defer expression` schedules cleanup for the end of the current block. It wraps everything that remains in that block in a `try` / `finally`, so the deferred expression still runs when the block returns early or throws.

```vexa
val file = open()
defer file.close()
return file.read()
```

Equivalent to:

```vexa
val file = open()
try {
  return file.read()
} finally {
  file.close()
}
```

## Program structure

Use semicolons or newlines to separate statements. A declaration or
control-flow statement that ends in a block also allows the next statement
on the same line, as in `function f() { return 1 } f()`.

```vexa
let a = 1
let b = 2;
a += b
```

## Comments

VexaScript supports three comment styles:

- single-line comments with `//`
- documentation comments with `///`
- block comments with `/* ... */`

Examples:

```vexa
let a = 1 // single-line comment

/// searches [sub] in [str]
/// and returns its index or -1
fun find(str: string, sub: string): int { }

/*
multi-line
block comment
*/
let b = 2
```

## TypeScript parser mode

When the parser runs in `typescript` mode directly or because a local `.ts`/`.tsx` module is imported into a VexaScript module graph, it supports ES module imports (`import { ... } from "..."`, default imports, namespace imports, side-effect imports, and `import type`), ambient declarations (`declare function`, `declare type`, `declare abstract class`, `declare interface`, `declare enum`, `declare var/let/const`, and `export declare ...`), TypeScript-style `for` statements (including `for-in` / `for-of` with declaration iterators), `if` / `else` statements, `switch` / `case` / `default`, and `throw` / `try` / `catch` / `finally`.

Example:

```typescript
import { Point } from "./a";
declare function moment(inp?: moment.MomentInput, strict?: boolean): moment.Moment;
declare class Console {
  log(...a: number[])
}
declare var console: Console

for (let i = 0; i < 10; i += 1) {
  const current = i;
}

if (current > 0) {
  current--;
}

switch (current) {
  case 1:
    break;
  default:
    break;
}

try {
  risky(current);
} catch (err) {
  throw err;
} finally {
  cleanup();
}
```

## Semantic Rules (Current)

### Name resolution

- Global scope allows forward references to declarations.
- Direct local reads require an earlier declaration. A nested function can capture a later local binding.

### Builtin types and assignability

- Builtin types: `int`, `number`, `numeric`, `string`, `boolean`, `bigint`, `long`, `void`, `null`, `undefined`, `any`, `unknown`, `never`, `object`, `symbol`.
- `int` is assignable to `number`.
- `long` is assignable to `bigint`.
- `numeric` is the common supertype of the integer family (`int`/`number`) and the big-integer family (`long`/`bigint`); `int`, `number`, `long`, and `bigint` are all assignable to `numeric`. The numeric tower is `numeric -> number -> int` and `numeric -> bigint -> long`.
- `any` is assignable to and from all types.
- `never` is assignable to all types.
- All types are assignable to `unknown`.
- Object literals, named/class/interface shapes, arrays, and functions are assignable to `object`.
- Literal types are assignable to their matching primitive type, but primitive values are not assignable to a specific literal type unless contextual checking proves the literal value matches.
- Numeric literal expressions are checked contextually against numeric literal unions: `let direction: -1 | 1 = 1`, a later assignment of `-1`, and `direction = condition ? -1 : 1` are valid, while `0` is rejected. The expression still has ordinary `number` semantics outside that context.
- Conditional expressions used as call arguments keep matching contextual literal branches. For example, a parameter of type `"grass" | "snow"` accepts `icy ? "snow" : "grass"` instead of widening the result to `string`.
- Assignments are validated against the declared target type rather than a temporary flow-narrowed read type. A mutable `let resetPending = false` therefore infers `boolean` and accepts both `true` and `false`; assignments to a literal-union field accept every declared member. The editor offers those literal members as value completions at assignment sites and on the right side of equality comparisons. Inside a quoted literal, these contextual values are returned exclusively instead of being mixed with unrelated visible symbols.
- A value is assignable to a union if it is assignable to at least one union member.
- A value is assignable to an intersection if it satisfies every intersection member.
- An intersection value can be used as any of its constituent types. An interface with no additional members accepts values that satisfy all of its bases, including promises for compatible `PromiseLike<T>` contracts.
- Tuple values are assignable to tuple targets with the same length and compatible element types, and tuple values are assignable to arrays when each tuple element is assignable to the array element type.
- An instance with a `Symbol.asyncIterator` that yields `T` can satisfy `AsyncIterable<T>`. The yielded type is checked against the target element type.
- Function type annotations are checked structurally by parameter and return types.
- The `object` type accepts records, arrays, tuples, class instances, and functions. An intersection can be assigned to `object` when a constituent type is assignable to `object`.
- Object type literal annotations are checked structurally by their property names and types; optional properties include `undefined` in their semantic type.
- Classes composed of public data fields can be initialized with a compatible object literal. The checker includes public fields inherited from data-only base classes.
- A successful literal-key `in` guard on an object value makes a previously undeclared property available as `unknown` inside the guarded path. Its other property types are still available.
- Other assignability checks are strict by type identity in the current version.

### Expression typing

- All unsuffixed numeric literals have type `number`, matching TypeScript. This includes integer-looking, hexadecimal, binary, octal, decimal, scientific, and leading-dot forms such as `10`, `0xff`, and `.5`.
- The VexaScript-only `i` suffix produces an `int` literal and truncates its value to signed 32-bit with `|0`; for example, `10i` is `int` and `4_294_967_297i` is `1i`.
- There is no implicit conversion from a `number` literal or expression to `int`. Use an `i` literal or the intrinsic `int(value)`, which emits `value | 0` and returns `int`.
- BigInt literals have type `bigint`.
- Long literals have type `long`.
- Character literals have type `int` and carry their Unicode code-point value.
- String literals have type `string`.
- Boolean literals have type `boolean`.
- `null` has type `null`.
- `undefined` has type `undefined`.
- Regular expression literals have the named type `RegExp`.
- `+`, `-`, `*`, `%`, shifts and bitwise operators on `int` operands infer `int`.
- Integer addition, subtraction, multiplication and negation wrap to the signed width of `int` (32 bits) or `long` (64 bits). Compound arithmetic and prefix/postfix updates use the same width. An update evaluates its target once and returns the previous value for postfix or the stored value for prefix.
- `/` preserves a shared numeric operand type. `number / number` performs JavaScript/TypeScript fractional division and returns `number`, so `1 / 60` is non-zero. `int / int`, `long / long`, and `bigint / bigint` perform integer division and return their operand type; for example, `10i / 3i` is `3i`, `10L / 3L` is `3L`, and `10n / 3n` is `3n`.
- `left \\ right` is integer division at multiplicative precedence. It accepts `number` operands, emits `(left / right) | 0`, and returns `int`; `7 \\ 2` is `3i`.
- `+` with at least one `string` operand infers `string`.
- Comparisons and equality operators infer `boolean`. Logical `&&`, `||`, and
  `??` expressions infer their reachable operand value types, excluding
  `never` branches and applying truthy/falsy/nullish narrowing.
- `start ... end` and `start ..< end` infer `range<number>` for ordinary numeric literals and `range<int>` only when both endpoints are explicitly `int`.

### Long runtime lowering

- `long` literals are lowered to JavaScript `bigint` literals (`10L` -> `10n`).
- Long arithmetic/bitwise expression results are wrapped as `BigInt.asIntN(64, expression)` to keep 64-bit signed behavior.

### Collection typing

- Array literals infer an element type from their items. Sparse holes contribute `undefined` to element inference.
- When an array literal is checked against an expected array type, that element type is used as context for nested generic calls.
- When an array literal is checked against an expected tuple type, each tuple element type is used as context for the corresponding array element.
- Array literals returned from functions infer tuple return types, so generic helpers such as `useState<T>(value: T) { return [value, (newValue: T) => {}] }` preserve each destructured element type at call sites.
- An array returned with a spread of an array of variable length keeps an array type. For example, `return ["first", ...values]` with `values: string[]` infers `string[]`.
- Homogeneous arrays infer typed arrays; for example, `[1, 2]` is `number[]` and `[1i, 2i]` is `int[]`.
- Mixed element types unify to their common supertype. Members of the numeric tower unify to `numeric`, so `[10i, 10L]` (an `int` and a `long`) infers `numeric[]`.
- Mixed incompatible arrays (with no common supertype, for example `[10, "string"]`) fall back to `any[]`.
- An array variable whose element type is still unknown (for example `const array: unknown[] = []` or `let xs = []`) evolves its element type from the first `push`/`unshift` mutation, so `array.push(10)` refines the inferred type of `array` to `number[]`.
- Object literals checked against an expected object, class, or interface type use matching property types as context for nested generic calls.
