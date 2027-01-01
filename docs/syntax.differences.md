# VexaScript vs TypeScript: Syntax Differences

This document summarises the syntax additions and differences that VexaScript introduces on top of TypeScript. Everything valid in TypeScript that is not overridden here continues to work the same way.

## Built-in declarations

VexaScript makes ECMAScript globals such as `Array`, `Map` and `Promise` available automatically. Both compiler implementations use the same bundled declarations from `vexa-ts/compiler/runtime/es2025.d.ts`. Changing the VS Code backend keeps those declarations available.

## Character and string literals

As in TypeScript, single and double quotes both denote strings. VexaScript adds
a `#` prefix that turns either quoted form into an integer Unicode code point:

```vexa
val text: string = 'aaa'
val letter: int = #'a' // 97
val emoji: int = #"😀" // 128512
val newline: int = #'\n' // 10
val matches = 'A'.charCodeAt(0) == #'A'

match (str.codePointAt(0)) {
  #'\n' -> handleNewline()
  else -> handleOther()
}
```

A `#`-prefixed literal must contain exactly one decoded Unicode code point.
`#'aaa'` and `#""` are errors; the editor quick fix removes the prefix and
converts the value to a string. Character literals emit as direct integer
constants in JavaScript, avoiding one-character string allocation. The
prefix is VexaScript-only; TypeScript quote behavior remains unchanged.

Both languages support `\uXXXX` for one UTF-16 code unit and `\u{1F30D}`
for a code point. In VexaScript, `#'\u{1F30D}'` is the integer 127757.

### String-template shorthand

Backtick templates accept both the JavaScript-compatible `${expression}` form
and a compact `$identifier` form. Escape a literal dollar sign as `\$`.

```vexa
val name = "Ada"
val greeting = `Hello $name; next year you are ${age + 1}`
```

TypeScript requires `${name}` for the first interpolation.

Both modes recognize regular expressions at the start of a braced substitution,
including patterns such as `/=/`. JSX expression containers follow the same
rule. In VexaScript, `{/if}` also has a specific meaning as a block terminator,
distinct from the expression `{/if/.test(text)}`.

Both modes use JavaScript tagged templates. Tags receive raw strings and
separate substitutions. To migrate a VexaScript function that expects one
string, replace `` dedent`hello $name` `` with ``dedent(`hello $name`)``.
An unbraced `$name` in a tagged template is literal text.

## Shared identifier and call signature syntax

Both modes accept literal Unicode names such as `π`, `𝒜` and `ಠ_ಠ`.
When JSX is enabled, uppercase Unicode names such as `<𝒜/>` refer to
components in both modes. Lowercase `<𝒶/>` passes a string to the factory.
VexaScript also accepts those names in shorthand string interpolation.
TypeScript requires braces for interpolation.

A callable object type can use TypeScript signatures such as
`{ (s: string): number; <T>(x: T): T }` in either mode.
The colon introduces the result type of each overload.

## Contextual names and declarations

`fn(42)`, `match(x)` and `defer(1)` are calls in either language. The
VexaScript declaration `fn run() {}`, expression `match(x) { else -> x }`
and statement `defer file.close()` remain available. Class and interface
members can also use contextual names such as `val`, `fn` and `sync`.

Both readers accept TypeScript ambient namespaces and modules, interface
accessors, generic arrows such as `<T,>(x: T) => x`, generic function types,
and `const`, `in` and `out` type parameter modifiers. VexaScript accepts the
variance syntax without separately checking declared variance.

Both language servers follow global interface augmentations in a package
entry and its triple-slash path references. When a mapped type uses
`InstanceType<Extract<...>>` with a static literal discriminator, the
resulting property exposes the selected instance's members.

Object getters, setters and generic methods use TypeScript syntax. A leading
`this: Type` declares a receiver and disappears from JavaScript. Both readers
accept `function<T>(x: T) { return x }` and generic callbacks. They resolve
`K extends keyof T` after inferring `T`. Generic tags such as
`` pick<number>`$amount=${42}` `` follow the same interpolation rule as
ordinary tags. Only `${...}` passes a substitution to the tag.

## Variable declarations

### Immutable declaration aliases

VexaScript accepts both `const` and `val` for immutable bindings. `val` is an
exact alias, while `const` is the default canonical spelling.

```vexa
const name: string = "Ada" // default VexaScript and TypeScript spelling
val alias: string = "Ada"  // equivalent VexaScript alias
```

As with TypeScript's `const`, an unannotated `val channel = "mono"` can be
passed to a parameter of type `"mono" | "stereo"` without `as const`. VexaScript
can still display `string` for the binding outside a literal context.
An explicit `: string` annotation makes the argument too broad.

Unlike TypeScript's broadly permissive local declaration rules, VexaScript
requires every `val` to be initialized in situ and checks that an uninitialized
local `var` is assigned on every path before it is read. A class `var` must also
be assigned by a field initializer, `init` block, or constructor on every path
before construction completes, even when the field is never read. The compound
keyword `var!` is the explicit escape hatch for initialization performed by
code the compiler cannot observe:

```vexa
var value: int
if (ready) { value = 1 } else { value = 2 }
consume(value)

var! externallyInjected: Service

class Injected {
  var! service: Service
}
```

### Object destructuring and inline types

Both languages bind the local name `displayName` in
`const { name: displayName } = person`. VexaScript also allows an inline
field type after `::`. Both accept computed keys such as `{ [key]: value }`,
numeric keys, destructured catch parameters and assignment to existing
targets such as `({ name: displayName } = person)`.

```vexa
let { name: displayName :: string, age :: number } = person
```

```typescript
let { name: displayName, age }: { name: string, age: number } = person
```

When migrating older VexaScript object patterns, change `name :: alias` to
`name: alias` and `age: number` to `age :: number`. An unchanged
`{ age: number }` now creates a local variable called `number`. Update
declarations, parameters and nested patterns together. Leave array element
types, whole-pattern annotations and property references unchanged.

## Functions

### Lexical capture

Both languages allow `const read = () => score` before a local
`const score = 42`. Call `read()` only after initialization.

### TypeScript-compatible contextual inference

As in TypeScript, a fresh object literal can have an excess property even
when it supplies every required field. Both VexaScript backends check
explicit keys against the expected type, including in `satisfies`
expressions. Extra fields supplied through a spread are allowed. While you
type a shorthand such as `{ en }`, an undefined name is reported once.

As in TypeScript, generic methods can shadow type parameters of a class or
interface. In `reduce` and `reduceRight` the initial value can supply an
accumulator type different from the array element type.

Both languages can use a generic default or constraint to type a callback
parameter before the call supplies a more specific type. For example,
`visit<T = number>(handler: (value: T) => void)` gives `value` type `number`
when no other argument determines `T`.

Both languages retain the concrete receiver in inherited `this` and
`Box<this>` results. Callback constraints can refer to a literal inferred
from an earlier argument. With `const T extends readonly string[]`,
`T[number]` keeps the union of the elements in an array literal even inside
a generic result type.

Type arguments keep their meaning at the call site in both languages.
Given `get<A, B>(a: A, b: B): A` and a class `B`, the expression
`get<B, number>(new B(), 1)` has type `B`.

Both languages accept generic call signatures such as `<T>(value: T): T`
inside an interface. Both allow a line break before a generic call signature
or an index signature in place of a semicolon. Keep the opening `<` of a type
argument list or `[` of an indexed access on the line of its base type.
Explicit type arguments rule out non-generic overloads.
TypeScript uses a single implementation for an overloaded function.
VexaScript can provide separate bodies and uses the selected implementation
when emitting a direct call, including in transpile-only builds.

VexaScript follows TypeScript for several call inference details. Class construction infers generic type arguments from argument values and uses a surrounding instance annotation to check the constructor arguments.

- an unannotated parameter with a default infers the default's type and is
  optional, while a parameter with neither a type nor a default is diagnosed;
- constrained generic parameters preserve matching literal arguments, such as
  a valid event name from a `keyof` union;
- class values satisfy constructor-signature parameters and infer their
  instance type;
- optional parameters accept an explicit `T | undefined` argument;
- generators declared as `Iterable<T>` yield values of type `T`. Async
  generators can likewise declare `AsyncIterableIterator<T>`. Arrays with
  compatible elements satisfy `Iterable<T>` parameters.
- as in TypeScript, `Awaited<T>` unwraps each member of a union of promises.
  `NonNullable<T>` uses `T & {}`, so `NonNullable<unknown>` still permits
  strings and numbers and `NonNullable<null | undefined>` reduces to `never`.
- as in TypeScript, interpolating a finite union in a generic template
  literal alias keeps the permitted strings. A mapped key using `K & string`
  or `string & K` preserves each string literal. A wide `string` in a
  template still widens the VexaScript result to `string`.
- mapped types with constant numeric enum keys can be satisfied by tuples with
  a compatible element at every required index.
- `typeof value === "object"` narrows `unknown` to `object | null`, reflecting
  JavaScript runtime behavior.
- a ternary with an empty array literal branch retains the type of the other
  branch when it is an array.
- as in TypeScript, a ternary with an `any` branch has type `any`, even when
  the other branch is `null`, `undefined` or `void`.

- VexaScript infers a tuple from a fixed-length returned array literal. A returned
  literal with a variable-length spread infers an array, as in TypeScript.
- inline arrays passed to `Promise.all` or `Promise.allSettled` produce
  positional tuples, while array-typed iterables produce arrays; and
- a numeric literal is accepted by a matching literal union such as `-1 | 1`,
  including when matching ternary branches are combined, without changing the
  general rule that unsuffixed numbers have type `number`; and
- conditional call arguments preserve matching string or numeric literal
  branches, so `flag ? "snow" : "grass"` satisfies a `"grass" | "snow"`
  parameter instead of widening to `string`;
- mutable assignments use the declaration's type rather than a transient
  smart-cast, and completion offers members of string-literal unions in
  assignments and equality comparisons; inside quotes that contextual list is
  exclusive and respects prior flow narrowing; and
- generic alias defaults and indexed type queries are preserved through
  imported declarations, including `R["canvas"]` and
  `typeof DIRECTIONS[number][2]`.

TypeScript-style `as const` assertions retain primitive literals and turn
nested array literals into readonly tuples, so indexed type queries can select
an exact positional literal union.

For `as T`, VexaScript checks whether the declared constraint on `T` rules
out the conversion. This check also applies to optional types such as
`T | undefined`. Assertions introduce no runtime conversion.

These are compatibility rules, not VexaScript-only syntax.

CLI serving checks the complete project semantically by default. The explicit
`vexa serve --no-type-check` option selects a transpile-only development loop.

### Function declaration aliases

VexaScript accepts `func`, `fn`, and `fun` as concise alternatives to
`function`. `func` is the default canonical spelling.

```vexa
func add(a: number, b: number): number {
  return a + b
}

fn subtract(a: number, b: number): number => a - b
fun legacyAlias(): void {}
```

Normalization quick fixes use `const` and `func` by default. The nearest
`vexascript.json` can override either choice:

```json
{
  "canonicalSyntax": {
    "immutableDeclaration": "val",
    "functionDeclaration": "fn"
  }
}
```

### `=>` shorthand for single-expression bodies

Named functions and class methods can use `=>` to return a single expression, without a block body.

```vexa
func double(x: number): number => x * 2

class Point(const x: number, const y: number) {
  distanceTo(other: Point): number => Math.hypot(x - other.x, y - other.y)
}
```

### `sync` functions (implicit auto-await)

The `sync` modifier declares a function that behaves like `async` but **automatically awaits** any `Promise<T>` sub-expression used as a value. The return type is written without the `Promise<...>` wrapper.

```vexa
// VexaScript
sync func loadUser(id: string): User {
  const data = fetchJson(`/users/${id}`) // auto-awaited; data: User
  return data
}
```

```typescript
// TypeScript equivalent
async function loadUser(id: string): Promise<User> {
  const data = await fetchJson(`/users/${id}`);
  return data;
}
```

Auto-await applies at every use site: call arguments, array elements, object properties, member receivers, operands. Bare local variable reads are **not** auto-awaited—only the point where a Promise is produced.

### `go` operator (opt-out of auto-await)

Inside a `sync` function, prefix any expression with `go` to keep the `Promise<T>` value instead of awaiting it.

```vexa
sync fun demo(): void {
  val pending: Promise<User> = go fetchUser(id)  // fire-and-forget or store
  go fetchUser(id).then(process)                 // chain without awaiting
}
```

`go` is only valid inside `sync` functions and is a contextual keyword (existing `go` identifiers still work outside `sync`).

### Named arguments

Arguments can be passed by parameter name in any order, freely mixed with leading positional arguments.
Their expressions run in the order written, even when the parameters are declared in a different order.
The same convenience works through an import alias and when calling a subclass that inherits its constructor.
You can import the subclass alone. Its base class keeps the meaning it had in the module that defined the subclass.

```vexa
fun connect(host: string, port: number): void { }

connect(port: 8080, host: "localhost")   // reordered automatically
connect("localhost", port: 8080)          // mixed positional + named
```

TypeScript has no named-argument syntax.

### Tail lambdas and brace lambdas

A lambda can be written after the closing parenthesis of a call (or omitting the parens entirely), following the Kotlin/Swift convention.

```vexa
[1, 2, 3].map { it * 2 }
[1, 2, 3].filter { it > 1 }
[1, 2, 3].map { n: number -> n * 2 }
tasks.map() async { await run(it) }
tasks.map() sync { run(it) }
tasks.map(async { await run(it) })
tasks.map(sync { run(it) })
```

For a modified brace lambda, `async` or `sync` is written immediately before `{`, whether the lambda is trailing or remains inside the argument list. The modifier belongs to the lambda. `async` keeps TypeScript-style explicit `await`; `sync` enables VexaScript auto-await inside the callback. The trailing-lambda quick fix preserves the modifier when moving an argument-list lambda outside. TypeScript requires an arrow callback such as `tasks.map(async it => await run(it))`.

Brace lambdas are also valid anywhere an expression is accepted:

```vexa
useEffect({
  val timeout = setTimeout({
    refresh()
  }, 1000)
  return { clearTimeout(timeout) }
}, [count])
```

A single shorthand property such as `const player = { score }` creates an
object, as in TypeScript. An expected callback type can still select a brace
lambda, as in `transform({ it })`. A trailing lambda such as `transform { it }`
always has lambda semantics. Use `() => score` to return the value from a
zero-argument function.

Explicit brace-lambda parameters may be object or array binding patterns in
both trailing and non-trailing forms:

```vexa
events.on("score") { { amount, points } -> amount + points }
pairs.map({ [left, right] -> left + right })
```

The equivalent TypeScript callbacks are
`({ amount, points }) => amount + points` and
`([left, right]) => left + right`.

Object spread follows TypeScript compatibility rules for dynamic values:
`{ ...value }` accepts `value: any` (as well as object-shaped and unknown
values), while a statically known primitive spread is diagnosed.

TypeScript uses inline arrow functions: `[1,2,3].map(it => it * 2)`.

### Receiver function types and blocks

A function type can declare an implicit receiver before its parameters:

```vexa
fun <T> T.configure(block: T.() -> void): T {
  block(this)
  return this
}

val point = Point(1, 2).configure {
  x *= 2
  y += x
}
```

`T.(arg: A) -> R` is represented at runtime as `(T, A) -> R`, so a direct call
passes the receiver first. Inside a contextually typed brace lambda, unqualified
members and `this` refer to the receiver. Implicit `it` is the first visible
parameter when one exists; for `T.() -> R`, it aliases the receiver. Nested
receivers can be selected explicitly with `this@functionName`.

Optional and non-null asserted member access use the same extension-method
resolution as ordinary member access. `value?.method(args)` guards the
extension call for a nullish receiver, while `value!.method(args)` resolves it
after removing nullish types.

In TypeScript, updating a computed property usually requires an accessor on
the object or its prototype. VexaScript can also use an imported extension
property. For example, `nextHero().hearts++` calls the extension getter and
setter on the same hero and returns the previous count. In
`hero. { hearts += 1 }`, the innermost receiver supplies both `this` and
the implicit property target. With `hero?.hearts += bonus()`, a missing hero
skips the write and the call to `bonus()`. The same guard skips asynchronous
arguments to optional extension methods.

### `@JsInline` annotation

A bodyless function with `@JsInline` provides a raw JavaScript template inserted at each call site.

```vexa
@JsInline("if (!cond) throw new Error(message)")
fun assert(cond: boolean, message: string = "assert failed")

assert(value > 0)
```

### `annotation` declarations and `@JsName`

Annotations are declared explicitly and then applied with `@`:

```vexa
annotation Benchmark
annotation JsName(const name: string)
annotation JsInline(const replacement: string)
```

When an annotation declares a rest parameter, you can pass the whole array
by name. For `annotation Tags(...paths: string[])`, write
`@Tags(paths: ["a", "b"])` or `@Tags("a", "b")`.

Zero-argument annotations may omit parentheses in both declarations and use sites:

```vexa
annotation Benchmark

@Benchmark
fun measure() {}
```

`@JsName` overrides the emitted JavaScript name while keeping the source name for VexaScript analysis.

```vexa
@JsName("rgba")
class Color(val r: int, val g: int, val b: int, val a: int)

val white = Color(255, 255, 255, 255)  // emits: new rgba(255, 255, 255, 255)
```

Annotations may also be attached directly to class fields, accessors, and
methods. Their arguments are checked like top-level annotation applications and
the annotations themselves are erased unless a compiler-recognized annotation
defines lowering behavior.

### Decorators and annotations

TypeScript's standard decorators use `(value, context)` by default. Set
`compilerOptions.experimentalDecorators` for the classic API and parameter
decorators. The classic mode also supports `emitDecoratorMetadata` with a
metadata provider. As in TypeScript, a derived class without its own constructor
inherits the base class metadata. Local primitive aliases keep their primitive
constructors. A class alias reflects `Object`, so name the class directly for
dependency injection. Numeric and string-literal enums reflect their underlying
constructors. VexaScript preserves `@factory()` as a call and erases
declared annotations such as `@JsName` even in a mixed stack. Decorators
are emitted by both backends. As in TypeScript, generic decorator factories
can take explicit type arguments, and inline expressions require parentheses.
Standard decorators can appear on class expressions and anonymous default
exports. The classic mode supports decorated anonymous default declarations
and rejects decorators on class expressions, `#private` elements and both
halves of one accessor pair. Both checkers detect excess required arguments,
mismatched standard context types and primitive replacements. More complex
signatures and metadata can still differ from TypeScript.

As in TypeScript, a computed decorator key is a string or symbol. In classic
metadata, `...names: string[]` describes each argument with `String`, whereas
`names: string[]` describes a single `Array` argument.

The browser Playground accepts leading `// @experimentalDecorators` and
`// @emitDecoratorMetadata` example directives. They override project
options in the Playground only. Use `tsconfig.json` or `vexascript.json`
for the command line and VS Code.

### JavaScript FFI annotations

`@FFILibrary("candidate", ...)` attaches
an ordered dynamic-library search list to an ambient class whose static methods
name C symbols. `@FFIName` optionally separates the imported symbol from the
source method name. JavaScript uses Deno FFI or a compatible
`globalThis.VexaFFI` adapter. See
`docs/syntax.md` for `@FFIStruct` layouts, `FFIPointer`, asynchronous
`Promise<T>` calls, and the complete type and security contract.

### Test files

`vexa test` discovers `.test.vx` files and supplies Node-compatible `test` and
strict `assert` helpers without imports:

```vexa
test("arithmetic") {
  assert(1 + 1 == 2)
}
```

The test name is reported by Node's test runner, and runner flags can be passed
through the CLI.

## Classes

### Primary constructors

Classes can declare their constructor parameters inline after the class name (Kotlin-style). Parameters prefixed with `val`, `var`, `let`, or `const` become instance properties automatically.
An empty list still declares a primary constructor, so `class Child()` is not
equivalent to `class Child` for constructor and inheritance checks.

```vexa
class Point(val x: number, val y: number)
class User(val name: string, var age: int = 0i)
```

Primary-constructor properties accept `public`, `protected`, and `private`
before the declaration kind, plus an optional `readonly` modifier. `val` and
`const` are already readonly; spelling `readonly` explicitly is allowed.

```vexa
class Session(private val token: string, public readonly const id: string)
```

As in TypeScript, `private token` uses an access modifier checked at compile
time. A member such as `#token` in the class body also uses JavaScript's
runtime privacy. Methods inside that class refer to it as `this.#token`.
Direct access from a subclass or an external caller is an error.

Primary-constructor parameters can be forwarded directly to a base constructor.
The colon form and the canonical `extends` form are equivalent:

```vexa
abstract class Entity(val id: int)
class User(id: int, val name: string) : Entity(id)
// formatted as: class User(const id: int, val name: string) extends Entity(id)
```

TypeScript treats `extends chooseBase()` as a call producing a constructor.
VexaScript uses this interpretation when the callee resolves to a function
and the derived class omits its primary parameter list. For a base class
like `Entity`, `extends Entity(id)` still passes `id` to `super` on construction.

VexaScript accepts named arguments here too. Given a base constructor with
parameters `title` and `count`, `extends Pair(count: 21, title: "base")`
corresponds to calling `super("base", 21)` inside a TypeScript constructor.
Expressions with side effects still run in the order written.

The arguments are type-checked against the base constructor and execute before
derived property initialization. If the base constructor has required
parameters, a class with a primary constructor must include `extends Base(...)`
(or the equivalent colon form) and pass compatible arguments; plain
`extends Base` is a zero-argument call and is rejected. The invocation can be
omitted when all base parameters are optional or defaulted. An abstract class itself cannot be constructed
with either `Entity(...)` or `new Entity(...)`; instantiate a concrete subclass.

```typescript
// TypeScript equivalent
class Point {
  constructor(readonly x: number, readonly y: number) {}
}
```

### Optional braces for empty classes

When a class has no members (only the primary constructor or nothing), the braces can be omitted.

```vexa
class Tag
class Point(val x: number, val y: number)
```

### Class instantiation without `new`

A declared class can be called directly without `new`.

```vexa
val p = Point(1, 2)          // VexaScript
const p = new Point(1, 2);   // TypeScript equivalent
```

For a class imported from TypeScript with overloaded constructors, the
VexaScript shorthand selects the same signature as `new ClassName(...)`.
For example, if the class declares separate string and number constructors,
`Choice(1)` and `new Choice(1)` both use the number constructor.

VexaScript also checks each class-field initializer against its explicit field
type. Its distinct `int` type rejects every implicit `number` conversion,
including integer-looking literals:

```vexa
class Invalid {
  var count: int = 0 // error: use 0i or int(0)
}
```

### Implicit `this` member access

Inside class methods and field initializers, class members can be referenced without the `this.` prefix. Local variables and parameters shadow members with the same name.

```vexa
class Counter(val value: int) {
  fun increment(amount: int): int {
    return value + amount  // emits: return this.value + amount
  }
}
```

### Required override declarations

In VexaScript, an instance member that redefines an instance member from a resolved base
class or implemented interface should declare `override`, including when the
supertype comes from an imported package or `.d.ts` file. Omitting it produces a
non-blocking warning on the member name. The editor quick fix adds only the
missing `override` modifier and preserves the method's existing spelling.
TypeScript files keep TypeScript's optional `override` semantics.

Static and instance members have separate override targets. A static method
cannot implement an interface method. When an intermediate class redeclares
a concrete method as abstract, the next concrete subclass must implement it
again even if an earlier ancestor supplied a body.

As in TypeScript, a method can ignore trailing arguments in a base class or
interface signature. For example, `tick()` can implement `tick(dt: number)`.
Extra required arguments and incompatible parameter types remain errors.

### Instance initialization blocks

VexaScript classes support Kotlin-style `init { }` blocks, which TypeScript
does not have. Multiple blocks run once per instance in source order, after
field/primary-constructor initialization and before the explicit constructor
body. Class `val` fields still require an in-situ initializer; mutable `var`
fields can be initialized in these blocks.

```vexa
class Counter {
  val step = 1
  var value: int

  init {
    value = step
  }
}
```

JavaScript emission folds these statements into an instance constructor.

### Explicit member kinds in classes and interfaces

Inside class and interface bodies, VexaScript also supports explicit member keywords so the declaration kind is visible at a glance. The older TypeScript-style member syntax still works; `func` and `const`/`var` are canonical by default, while `fn`, `fun`, `function`, `val`, and `let` remain supported.

```vexa
interface Shape {
  const area: number
  func draw(ctx: CanvasCtx): void
}

class Rect {
  const width: number
  var height: number

  func area(): number => width * height
}
```

### Compound accessor blocks

A property may group its getter and setter under one declaration. The default
setter parameter is `newValue`; `set(name)` or `set(name: Type)` overrides it.
The order of `get` and `set` does not matter.

```vexa
class Counter {
  private var stored = 0

  var value: int {
    get { return stored }
    set(next) { stored = next }
  }
}
```

Both VexaScript implementations emit the matching JavaScript accessors. The editor uses the property name as the selection range for each accessor.

As in TypeScript, paired accessors may expose asymmetric types. A property read
uses the getter return type, while a direct write uses the setter parameter
type. VexaScript preserves that distinction when consuming `.d.ts` classes;
for example, `get position(): ObservablePoint` remains readable as
`ObservablePoint` even when `set position(value: PointData)` accepts a broader
write shape.

### Operator overloads

Classes can declare operator methods with the `operator` keyword.

```vexa
class Vector(val x: number, val y: number) {
  operator+(other: Vector): Vector => Vector(x + other.x, y + other.y)
  operator*(scale: number): Vector => Vector(x * scale, y * scale)
}

val v = Vector(1, 2) + Vector(3, 4)  // calls operator+
```

As in TypeScript, `**=` raises a value to a power and `^=` performs bitwise XOR.
VexaScript also dispatches compound writes to overloaded binary operators.
For example, `vectors[next()] *= 2` uses `operator*` and calls `next()` once.

Numeric indexing on strings follows JavaScript and has static type `string`.

Computed index access can also be overloaded. `operator[]` receives the bracket dimensions in order. `operator[]=` receives the assigned value first, followed by the dimensions, which keeps multidimensional setters consistent.

```vexa
class Array2<T>(val fallback: T) {
  operator[](x: int, y: int): T => fallback
  operator[]=(value: T, x: int, y: int): void { }
}

val array = Array2<string>("empty")
val cell = array[1, 2]
array[1, 2] = "next"
```

Variable-dimensional indexers use rest parameters:

```vexa
class MultiArray<T>(val fallback: T) {
  operator[](...dimensions: int[]): T => fallback
  operator[]=(value: T, ...dimensions: int[]): void { }
}

val item = multi[1, 2, 3]
multi[1, 2, 3] = item
```

Extension index operators can also target `Property<T>` values produced by property references:

```vexa
fun Property<number>.operator[](src: number, dst: number): TweenTarget => TweenTarget(this, src, dst)

tween(view::x[0, 100], time: 1.seconds)
```

TypeScript has no operator overloading, so equivalent code must use named methods such as `get(x, y)` and `set(value, x, y)`.

VexaScript also supports the three-way comparison operator `<=>`. Primitive
numbers, big integers, strings, and characters produce a negative value, zero,
or a positive value. Classes and extensions may declare `operator<=>`; when a
direct `<`, `<=`, `>`, or `>=` overload is absent, those comparisons are derived
from its result. An `operator==` overload similarly derives `!=` as its
negation. Built-in ordering accepts two numeric values, two strings or two
dates. Narrow an optional or mixed value before comparing it. Collections such
as maps and tuples need an applicable overload or an explicit comparison key.

### Class interface delegates

A class can satisfy an interface by forwarding all missing members to a delegate value using `by` in the heritage clause.

```vexa
interface Drawable {
  draw(ctx: CanvasCtx): void
  bounds: Rect
}

class Widget(val shape: Drawable) : Drawable by { shape } {
  // draw() and bounds are forwarded to shape automatically
}
```

```typescript
// TypeScript equivalent (written by hand)
class Widget implements Drawable {
  constructor(private shape: Drawable) {}
  draw(ctx: CanvasCtx) { this.shape.draw(ctx); }
  get bounds() { return this.shape.bounds; }
}
```

## Extension methods and properties

Methods and read-only properties can be added to existing types without modifying their class.

```vexa
fun String.shout(): string { return this.toUpperCase() + "!" }
val number.seconds: Duration => Duration(this * 1000)

"hello".shout()   // "HELLO!"
10.seconds        // Duration(10000)
```

For separately built ES modules, use `export` on the extension declaration.
One named import of a writable property brings both generated accessors into
scope. A receiver block can use the import through a bare assignment.

Extension members must be imported before use; they are not automatically in scope across files:

```vexa
import { shout } from "./stringExtensions"
"hello".shout()
```

TypeScript has no first-class extension methods; the workaround is prototype augmentation, which is unsafe and not supported in strict mode.

The receiver fixes the type arguments it supplies. With
`fun <E> Array<E>.second(): E => this[1]`, calling `second()` on a
`string[]` yields a `string`, including when the result is assigned directly.

## Delegated variables

Variables can delegate reads and writes to an external object using `by`, inspired by Kotlin property delegates.

```vexa
fun useState(initial: number) {
  return [() => initial, (v: number) => { initial = v }]
}

var count by useState(0)
count++      // routes through the delegate setter
count += 5
```

The delegate shape determines the accessor logic:

| Delegate type | Read | Write |
|---|---|---|
| `[value, setter]` | first element | call second element |
| `[getter, setter]` | call first | call second |
| `Property<T>` from `expr::field` | `.value` getter | `.value = ...` setter |
| `{ value: T }` | `.value` | `.value = ...` |
| `() => T` | call function | — |

TypeScript has no delegated variable syntax.

A delegated assignment follows JavaScript expression semantics. If the
setter returns `void`, `val n = (count = 5)` still captures 5. Postfix
updates capture the prior value and prefix updates capture the new one.

### Property references

`expr::field` captures a concrete property as `Property<T>`. At runtime the receiver is evaluated once and the property reference exposes `name: string` plus a get/set `value: T` property. In an object binding pattern, `::` instead introduces the type of a field.

```vexa
class View(var x: number)

val view = View(0)
val property = view::x
property.value = 1
var x by property
x = 100 // writes view.x
```

TypeScript has no direct property-reference expression. The closest equivalent is hand-written getter/setter closures.

## Nullable types

Like TypeScript, VexaScript treats the union in `() => string | null | undefined` as the callback's return type. A class instance supplies public, inherited, and generic-specialized instance properties when checked against an anonymous object annotation.

VexaScript accepts both `User?` and `(User)?` in parameter annotations. In TypeScript sources, `(User) | undefined` accepts the same argument values.

VexaScript accepts `T?` as shorthand for `T | undefined` in every type position,
including nested generic arguments and explicit generic calls:

```vexa
let users: User?[] = []
const context = createContext<User?>(undefined)
```

An alias such as `type MaybeUser = User?` can end at a newline. In TypeScript,
write `type MaybeUser = User | undefined`. Both languages allow a line break
after the question mark of a conditional type.
As in TypeScript, `ReturnType<() => User | undefined>` yields `User | undefined`,
which VexaScript can display as `User?`.

This suffix does not add `null`. Write `T | null` or `T | null | undefined`
when those values are part of the type.

## Numeric types

VexaScript extends the TypeScript type system with explicit integer types.

| Type | Description | TypeScript equivalent |
|---|---|---|
| `int` | 32-bit integer | `number` |
| `number` | 64-bit floating-point number | `number` |
| `numeric` | common supertype of `int`/`number`/`long`/`bigint` | — |
| `long` | 64-bit signed integer | `bigint` |
| `bigint` | arbitrary-precision integer | `bigint` |

`long` literals use the `L` suffix: `10L`, `0xffL`. At runtime, `long` values are lowered to JavaScript `bigint` with 64-bit wrapping (`BigInt.asIntN(64, ...)`).

Unsuffixed numeric literals have TypeScript's `number` type, including literals
whose spelling has no decimal point. Use the VexaScript-only `i` suffix for an
explicit signed 32-bit literal. It truncates with JavaScript `|0`; arbitrary
`number` values do not convert to `int` implicitly. The intrinsic `int(value)`
performs that explicit `|0` conversion and returns `int`. Signed arithmetic
wraps at 32 bits for `int` and 64 bits for `long`, including compound writes
and updates. For example, incrementing `2147483647i` stores `-2147483648i`.

```vexa
val count: int = 0i
val wrapped = 4_294_967_297i // 1i
val converted = int(3.9)     // 3i
val big: long = 9_223_372_036_854_775_807L
val ratio: number = 3.14
```

The `/` operator preserves a shared numeric operand type. Ordinary
`number / number` follows JavaScript/TypeScript fractional division, so
`1 / 60` is non-zero. Integer families divide integrally and keep their type:
`10i / 3i` is `3i`, `10L / 3L` is `3L`, and `10n / 3n` is `3n`. VexaScript
also adds `\\` at multiplicative precedence to force integer division of
`number` operands: `7 \\ 2` emits as `(7 / 2) | 0` and has type `int`.
Standard-library properties such as
`Array.length` and `String.length` retain TypeScript's `number` type; the
ES2025 declarations contain no VexaScript `int` types.

## Statements

### Grouping and optional access

Parentheses end an optional chain in both languages. In `(player?.stats).hp`,
the access to `hp` always runs, including when `player` is null. Use
`player?.stats?.hp` to guard both accesses. Preserve explicit groups when
formatting, particularly in the first argument of a call.

### Range expressions

Ranges are first-class expressions with inclusive (`...`) and exclusive (`..<`) variants, inspired by Swift.

```vexa
0 ... 10   // inclusive: 0 through 10
0 ..< 10   // exclusive: 0 through 9
```

Both endpoints are evaluated once, from left to right. A fresh shorthand
iterator is read-only. Assigning to an explicit `let` iterator affects only
that iteration. Optimized shorthand iteration can use a classic index loop:

```vexa
for (n of 0 ..< 10) console.log(n)
// emits: for (let n = 0; n < 10; n++) console.log(n)
```

TypeScript has no range syntax.

### `defer` statement

`defer expression` schedules a cleanup expression to run at the end of the current block, even if the block exits early via `return` or `throw`. Inspired by Swift and Go.

```vexa
val file = open()
defer file.close()
return file.readAll()
```

```typescript
// TypeScript equivalent
const file = open();
try {
  return file.readAll();
} finally {
  file.close();
}
```

### `for-in` / `for-of` without declaration keyword

VexaScript can introduce a fresh loop iterator without a declaration keyword.
An existing mutable variable or parameter instead receives each value in
`for (item of items)` or each key in `for (key in object)`, as in TypeScript.
Use `const` to explicitly shadow an outer variable. The following examples
assume fresh names.

```vexa
for (item of items) process(item)
for (key in map) use(key)
```

```typescript
// TypeScript
for (const item of items) process(item);
for (const key in map) use(key);
```

VexaScript also selects asynchronous iteration from the source type. A class or
interface with `[Symbol.asyncIterator]()` can be used in the ordinary
declaration-free loop form, and the compiler emits JavaScript `for await...of`.
TypeScript normally spells that choice explicitly as `for await (const item of
items)`. A `for-of` source with neither `Symbol.iterator` nor
`Symbol.asyncIterator` is a type error; the diagnostic points at that source
expression in the loop header.

The return annotation on a VexaScript generator protocol method is optional.
For example, `sync *[Symbol.asyncIterator]()` with `yield 1` is inferred as
returning `AsyncGenerator<int>`, and an ordinary `for (item of source)` infers
`item` as `int`. The protocol resolver uses that yield-derived method type; it
does not require a repeated explicit `AsyncGenerator<T>` annotation.

If the annotation is present, VexaScript checks each `yield` against the
declared generator element type. Thus `(): AsyncGenerator<int>` followed by
`yield "text"` is an error on `"text"`; the shorthand `(): int` has the same
element constraint. Delegated `yield*` expressions are checked by their source
element type, including when the source is another generator whose return type
is inferred. Direct and mutually recursive generator dependencies use bounded
fixed-point inference, so cycles terminate while propagating all known yielded
types.

### Array comprehensions

VexaScript can collect a loop expression directly into a new array. TypeScript
requires an explicit array operation or loop instead. The source is evaluated
outside the iterator binding. An async function can await the source, filter
and result in iteration order.

```vexa
val doubled = [for (value of values) value * 2]
val normal = [for (n in 0 ..< 10) n]
val labels = [for (val [name, score] of entries) "$name:$score"]
val transformed = [for (n in 0 ... 9) if (n % 2 == 0) n else n * 3]
val optional = [for (n in 0 ... 9) if (n % 2 == 0) n]
val mixed = [1, for (n in 0 ... 9) n, ...items, for (n in 0 ... 9) n * 2, 0]
val conditionalMixed = [
  for (n in 0 ... 9) if (n % 2 == 0) n else n * 3,
  for (n in 0 ... 9) if (n % 2 == 0) n,
]
```

```typescript
const doubled = Array.from(values, value => value * 2);
const normal = Array.from({ length: 10 }, (_, n) => n);
const labels = Array.from(entries, ([name, score]) => `${name}:${score}`);
const transformed = Array.from(range(0, 9), n => n % 2 === 0 ? n : n * 3);
const optional = Array.from(range(0, 9)).filter(n => n % 2 === 0);
const mixed = [1, ...range(0, 9), ...items, ...range(0, 9).map(n => n * 2), 0];
```

Inside an array comprehension, both `in` and `of` collect iterable values,
including values from inclusive and exclusive ranges. Comprehension `in`
follows declaration-free VexaScript loop semantics rather than JavaScript and
TypeScript object-key iteration. The single expression body determines the
result array's element type. Comprehensions can be interleaved with normal array
elements and spreads; each comprehension contributes all of its generated
values in place without requiring an explicit `...`. An `if` expression may be
the result expression. If a top-level result `if` omits `else`, it acts as a
filter: false iterations append nothing, and the true branch determines the
element type. Separating and trailing commas work normally when comprehensions
are array elements, even when the array begins with a conditional
comprehension.

VexaScript also allows an `if` without `else` as an element of an ordinary
array literal. For example, `[if (ready) { read() }]` calls `read` only when
`ready` is true. When false, the array is empty. This also applies to field
initializers and default arguments. The single-value form is equivalent to
`...(if (condition) [value] else [])`. The comma after the branch separates
array elements; an intentional comma expression must be parenthesized, such as
`[(a, b)]`.

### `is` nominal checks and built-in matcher patterns

The basic `value is ClassName` form remains VexaScript's shorter spelling of
`instanceof`. Both spellings perform the same nominal runtime check and narrow
stable identifiers and member expressions.

```vexa
if (shape is Circle) {
  shape.radius  // shape is narrowed to Circle here
}

// `instanceof` has the same smart-cast behavior
if (shape instanceof Circle) {
  shape.radius  // shape is narrowed to Circle here too
}
```

The same narrowing engine drives `while` and classic `for` conditions. A guard
ending in `continue`, `break`, `return`, or `throw` narrows the path that follows
it, including compound guards such as
`if (!(shape instanceof PolygonShape) || !tag) continue`.

Like TypeScript, VexaScript uses the left-hand guard when checking the right-hand side of a short-circuit comparison, including enum comparisons.

The `object` type accepts records, tuples, arrays, class instances, and functions. A value of an intersection type such as `object & { label: string }` is also assignable to `object`.
As in TypeScript, a guard such as `"flag" in value` permits reading the undeclared property of an object as `unknown` in the matching branch.
A class consisting of public data fields accepts an object satisfying its shape, including fields inherited from other data-only classes.
An intersection may be used where its constituent type is required. As in TypeScript, a promise satisfies a compatible `PromiseLike<T>` contract even when a derived interface supplies the name.
Both languages use the `Symbol.asyncIterator` result to check `AsyncIterable<T>` compatibility.

As in TypeScript, `enum Flags { Read = 4, Next }` accepts an unsuffixed integer
constant. Implicit numbering continues after negative and computed constants too.

VexaScript uses the declaring enum type for a qualified member annotation. For example, an imported declaration with the type annotation `Direction.Up` is checked as `Direction`.

A string-literal property check such as `"body" in value` also narrows unions as in TypeScript. `in` with a VexaScript range checks numeric membership instead.

With a single guarded initialization, the checker can retain a non-nullish type after a fallback assignment in an `if` or a standalone `??=`. The checker uses the initialized type for the remaining statements in the same block, and carries it past the `if` when both paths establish a non-nullish value for the same binding. It follows the initialized local binding through shadowing.

For optional fields, a direct initialization such as `state.entry ??= fallback` also lets you read `state.entry.name` when the fallback supplies an entry. Recheck the field if it may have been cleared or its containing object was replaced.

Primitive `typeof` comparisons narrow values as in TypeScript. VexaScript
preserves `int` under the runtime `"number"` tag and `long` under `"bigint"`.

Arrow functions stored in instance fields capture the class instance as
lexical `this`, as they do in TypeScript.

```typescript
// TypeScript equivalent
if (shape instanceof Circle) {
  shape.radius;
}
```

Unlike `instanceof`, `is` additionally accepts built-in patterns:

```vexa
if (result is ({ kind: "ok" } and { payload })) {
  val kind: "ok" = result.kind
}

if (temperature is (>= 10 and < 20)) { log("mild") }
if (parts is ["start", ..., "end"]) { log("framed") }
if (path is /^\/users\/[0-9]+$/i) {
  val text: string = path
}
```

Supported built-ins are primitive type tests, literal equality, object property
patterns, exact arrays, one standalone non-binding `...` array wildcard,
relational patterns, `and`/`or`, and regular-expression literals. Primitive
patterns (`string`, `number`/`int`, `boolean`, and `bigint`/`long`) lower to
`typeof` rather than `instanceof`; class names remain nominal. Regex patterns
only match strings and accept no flags or the portable `g`/`i` flags. Computed
keys, object rest, array rest bindings, and custom matcher protocols are not
supported. Subjects and recursively inspected values are evaluated once.

### `if` and abrupt control flow as expressions

In VexaScript, `if` is an expression. A braced branch evaluates to its final
expression statement, an omitted `else` contributes `undefined`, and a branch
ending in `return`, `throw`, `break`, or `continue` has type `never` rather than
widening the reachable result.

```vexa
val label = if (ready) "ready" else {
  prepare()
  "prepared"
}

val value = input ?? return fallback
```

The abrupt forms `return`, `throw`, `break`, and `continue` can appear wherever
an expression is accepted in `.vx` files. TypeScript keeps these forms
statement-only.

### Match expressions

A subject match can consume a structural discriminated union imported from
TypeScript. In the arm for `{ kind: "ok" }`, accessing an error-only field
is a type error. The fallback can use the remaining variant.

`match` is an expression lowered to a typed `if`/`else` representation in
JavaScript. Arms are ordered and braced bodies evaluate to their final
expression without a `do` keyword. Semicolons can separate arms. An explicit
`return` exits the surrounding function even for a computed subject, and
`await` in an arm uses the surrounding async function.

```vexa
val label = match {
  ready -> "ready"                 // `->` omits `when`
  when retrying: "retrying"        // `:` requires `when`
  else -> "idle"
}

val result = match (value) {
  { kind: "ok", payload: val payload } -> payload
  [string, val count: number, ...] -> "count=" + count
  when /^error:/i: "error"
  default -> "other"
}
```

Writing `when condition -> body` or `condition: body` is an error. `else` and
`default` are equivalent. A subject is evaluated once, and subject arms accept
the same built-in patterns as `is`, including `>= 10 and < 20`, objects, arrays,
the standalone `...` wildcard, and regex literals. Successful arms preserve
their narrowed subject types; later arms retain only exclusions that are
logically definite.

Only subject `match` arms introduce bindings. `val name` captures with its
inferred narrowed type, while `val name: Type` checks that primitive or class
type and captures it. The name is scoped to that arm. Boolean `is` patterns
narrow existing values but do not declare bindings.

### Postfix receiver blocks

The postfix form `value. { ... }` evaluates `value` once, makes it the implicit
receiver inside the block, and returns the same value. It is useful for grouped
configuration and mutation without introducing a temporary variable or an
`apply` helper.

```vexa
val point = Point(10, 20). {
  x *= 2
  y += x / 2
}
```

VexaScript also supports `value?. { ... }`. This form evaluates `value` once,
executes the receiver block only when the value is not `null` or `undefined`,
and returns `undefined` for a nullish value. The block's receiver is narrowed to
the non-nullish type:

```vexa
canvas.getContext("2d")?. {
  fillStyle = "#f4f8fc"
}
```

Inside the block, `x` and `y` resolve against the `Point` receiver. The complete
expression still evaluates to that same `Point` instance. JavaScript emits the
receiver block directly at the use site. Local bindings take precedence over
implicit members. If a local `x` exists, `this.x` still selects the receiver
property. This also applies to imported extension properties.

### Pipeline operator

In a `.vx` file, `read() |> Math.max(0, %) |> % * %` calls `read` once,
clamps its result and squares the clamped value. In TypeScript, use a
local variable to preserve that evaluation order. The pipeline returns
the final expression's value. Each stage requires a read-only `%` and
can use it more than once. A cascade keeps the original receiver.
For a method returning `void`, use `panel..attach(parent)..refresh()`
to keep calling methods on `panel`. A pipeline would pass `void` to
the next stage.
You can combine both operators. `panel..attach(parent) |> %.width`
calls `attach` and then reads `panel.width`, evaluating `panel` once.

The syntax follows the [TC39 proposal](https://github.com/tc39/proposal-pipeline-operator)
with its provisional topic marker. The TypeScript input mode does not
enable this extension.

### Cascade operator

VexaScript adds the cascade operator `..`. It evaluates a receiver once, applies each following member operation to that receiver, and returns the receiver.

```vexa
val badge = Graphics()
  ..point = Vec2(centerX, centerY - 16)
  ..beginFill(0xff6b35)
  ..endFill()
```

```typescript
// TypeScript equivalent
const badge = new Graphics();
badge.point = Vec2(centerX, centerY - 16);
badge.beginFill(0xff6b35);
badge.endFill();
```

TypeScript has no cascade operator.

## Embedded XML / JSX

In VexaScript `.vx` files, JSX is **always enabled**. A `<` in expression position starts an XML/JSX element. Consequently, the angle-bracket type cast `<Type>value` is **not available** in VexaScript—use `value as Type` instead.

```vexa
// VexaScript: JSX always on; use `as` for type casts
val name = maybeString as string
val elem = <div class="greeting">Hello {name}</div>
```

Unlike TSX attribute syntax, VexaScript permits an empty JSX expression
container. `{}` means `undefined`, so `<button onAbort={} style={styles} />`
parses and emits exactly as if `onAbort={undefined}` had been written; the
following `style` attribute remains a separate, normally parsed attribute.
Empty child containers likewise contribute `undefined`.

Use parentheses to pass a comma expression as one JSX value. For example,
`<Row>{(log(), value)}</Row>` logs once and passes a single child to the
configured factory. VexaScript also preserves `__proto__` as a data property
in JSX props and bundled JSON, avoiding JavaScript's special handling of that
key in an object literal.

VexaScript also extends JSX child lists with Svelte-style control blocks. These
are not TypeScript/TSX syntax: `{#for item of items}...{/for}` produces a child
array, while `{#if condition}...{:else if other}...{:else}...{/if}` selects one
child sequence and yields `null` when no branch matches and no else is present.

```vexa
<ul>
  {#for item of items}
    {#if item.visible}<li>{item.name}</li>{/if}
  {/for}
</ul>
```

Component tags remain classic-factory calls. `<MyComponent/>` passes the
component reference to `React.createElement` (or the configured factory); a
renderer or an eager custom factory is responsible for invoking it.

```typescript
// TypeScript: JSX opt-in (.tsx); angle-bracket cast available in .ts
const name = <string>maybeString;      // .ts only
const elem = <div className="...">…</div>; // .tsx
```

## `///` documentation comments

VexaScript uses triple-slash (`///`) single-line doc comments in addition to `/** */` block doc comments. Both are surfaced by the language server in hover and completion tooltips.

```vexa
/// Returns the distance between two points.
/// [a] and [b] must be in the same coordinate space.
fun distance(a: Point, b: Point): number => Math.hypot(a.x - b.x, a.y - b.y)
```

## Runtime namespaces

VexaScript `namespace` declarations create actual JavaScript objects at runtime. Exported members become object properties; non-exported members are private to the namespace closure.

```vexa
namespace MathUtils {
  const PI = 3.14159
  export fun circleArea(r: number): number { return PI * r * r }
}

MathUtils.circleArea(5)
```

TypeScript namespaces are erased to IIFEs and are primarily a compile-time construct (their emitted objects are accessed through the same IIFE pattern, but VexaScript makes this the first-class runtime model).

## Module imports

As in TypeScript, a relative type-only import can resolve an extensionless
specifier to a local `.d.ts`. For example, `import type { Shape } from "./shape"`
can load `shape.d.ts` for checking. It adds no runtime import.

In addition to `.vx`, local runtime imports may target `.ts`, `.tsx`, `.json`,
and `.txt`. VexaScript can bind a top-level JSON property directly with
`import { label as title } from "./data.json"`. The alias keeps the property
type. Mixed arrays keep the union of their element types. Appending `?text`
loads the original source as a string, even for JSON.

```vexa
import declarationSource from "./runtime.d.ts?text"
```

Text-module imports require exactly one default binding. An import from a local
TypeScript file can also preserve a same-name value and type alias, including
when the import is renamed. Their meanings depend on whether the name appears
in a value expression or a type annotation.

Transitive `node_modules` helper declarations do not create unqualified imports
in the consuming project. If a package helper alias and a project class share a
name, each declaration resolves the symbol from its own module provenance; the
package alias is exposed to project code only when explicitly imported. Import
collection memoizes each local file for the duration of the graph walk, avoiding
exponential work in diamond-shaped or cyclic project graphs.

## Module exports

In VexaScript `.vx` files, top-level runtime declarations are exported implicitly unless they are marked `private`, so `export` is optional for public top-level symbols:

```vexa
fun greet(name: string): string => `Hello ${name}`
private fun hidden(): string => "secret"
```

```vexa
import { greet } from "./helpers"
```

Explicit `export` is still supported and remains useful for default exports, re-exports, type-only exports, and teams that prefer the extra clarity at the declaration site.

For TypeScript consumers, `vexa build api.vx --declaration` pairs a checked
ES module with `api.d.ts` and exports the implicit runtime bindings too.
Plain single-file builds emit explicit exports. TypeScript sees a primary
`val` as a readonly property, an `int` as a `number`, a `long` as a
`bigint` and a `T?` as `T | undefined`. Call extension methods through
their generated free functions with the receiver as the first argument.

As in TypeScript, `import { type as local, type Token }` keeps the value
named `type` at runtime and erases the type binding `Token`. In a circular
dependency, a public `.vx` function is available to the other module in the
same way as an explicitly exported TypeScript function declaration. Give the
function an explicit return type so either module can be checked first.

A method named `operator()` is an ordinary method. VexaScript recognizes an
overload when a supported symbol follows the name, as in `operator+(other: Vec)`.

## Comment styles

VexaScript supports three comment styles (TypeScript supports only the first two):

```vexa
// single-line comment

/// documentation comment (appears in hover/completion)

/* block comment */
```

## Semicolons

Semicolons are optional in VexaScript. Newlines act as statement separators. This is by design—not just ASI—so idiomatic VexaScript code omits semicolons.

```vexa
let a = 1
let b = 2
a += b
```
