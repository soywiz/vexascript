# VexaScript for AI Agents

VexaScript (`.vx` files) is derived from TypeScript and keeps its ecosystem, with the deliberate syntax differences below.

`vexa serve` performs whole-project semantic type checking by default. Use
`vexa serve --no-type-check` only to request transpile-only serving explicitly.

## Identifiers and callable objects

- Use literal Unicode names directly, as in `const π = 3.14`. Preserve spelling and combining marks.
- Use `{ (s: string): number; <T>(x: T): T; label: string }` for an object with call signatures and a named member. A line break can separate overloads.

## Character and string literals

- `"text"` and `'text'` are both `string` values.
- Prefix either quote style with `#` for an `int` Unicode code point: `#'a'` is `97`, `#"😀"` is `128512`, and `#'\n'` is `10`.
- A `#`-prefixed quoted literal must contain exactly one decoded code point. `#'aaa'` and `#""` are errors; remove `#` for a string (the editor offers a quick fix).
- Use `\u0041` for a UTF-16 code unit or `\u{1F30D}` for a Unicode code point in strings and templates. Braced escapes accept hexadecimal values through U+10FFFF.
- Character literals emit as direct integer constants in JavaScript.
- The `#` prefix is VexaScript-only. TypeScript mode keeps its normal single- and double-quoted strings.

```vexa
const matches = 'A'.charCodeAt(0) == #'A'

match (str.codePointAt(0)) {
  #'\n' -> handleNewline()
  else -> handleOther()
}
```

Backtick templates accept both `${expression}` and `$identifier`; use `\$` for
a literal dollar sign.

Use `${/=/.test(text)}` for a regular expression inside a template.
In JSX, `{/if/.test(text)}` is an expression and `{/if}` ends a block.
Use uppercase Unicode or dotted JSX names for component references
(`<𝒜/>`, `<ui.Button/>`). Use `<>...</>` for a fragment. Empty name
segments such as `<Box./>` are invalid.

Use `${value}` in tagged templates in both languages. A tag receives raw
segments and substitutions. `$value` inside a tagged template is literal.
Use ``fn(`hello $value`)`` to pass one interpolated VexaScript string.

`fn(42)`, `match(x)`, `defer(1)` and `annotation(x)` are calls. Use
`match(x) { ... }` for matching and `defer file.close()` for deferred work.
Contextual names are valid on class and interface members. Both modes accept
`declare namespace`, `declare module`, interface `get`/`set` properties,
`<T,>(x: T) => x`, `type Id = <T>(x: T) => T`, and `const`, `in` or `out`
modifiers in type parameter lists.

Use built-in globals without imports. Both compilers read the shared
ECMAScript declarations in `vexa-ts/compiler/runtime/es2025.d.ts`.
Package declarations can reopen global interfaces through
`/// <reference path="..." />`. For a constructor array `T`, use
`T[number]["info"]["tag"]` to select static tag literals and
`InstanceType<Extract<T[number], { info: { tag: K } }>>` to obtain the
instance for tag `K`. A union exposes the members common to its branches.

Apply `Awaited<T>` recursively to each union member through `Promise` and
`PromiseLike`. Resolve `T & {}` after substitution as `NonNullable<T>`.
Remove `null`, `undefined` and `void`. An empty result is `never`.
`NonNullable<unknown>` is `{}` and accepts non-nullish primitives.

## Variables

| VexaScript | TypeScript | Notes |
|---|---|---|
| `const x: T = v` | `const x: T = v` | immutable; canonical by default |
| `val x: T = v` | `const x: T = v` | exact immutable alias |
| `var x: T = v` | `let x: T = v` | mutable |
| `var! x: T` | `let x!: T` (approx.) | unchecked initialization escape hatch; emits no default value |

Rules: `val`/`const` require an initializer (or `by` delegate) at the
declaration. `var x: T` may omit it, but every path must assign `x` before a
read. Use `var! x: T` only when external code guarantees initialization and the
compiler cannot prove it.

Use unannotated `const` or `val` for primitive literals used as discriminants.
For example, `const mode = "mono"` satisfies `"mono" | "stereo"`, as does
`val copy = mode`. A `: string` annotation or a mutable copy loses that precision.

Object destructuring uses `key: local` for renaming, as in TypeScript.
Use `::` for VexaScript field types after the local name. Even `{ age: number }`
binds a variable named `number`. Keep `:` after an entire pattern and for
array element types. Apply the same rules in parameters and nested bindings.
Use `{ [key]: value, 0: first }` for computed and numeric keys. Write existing
targets with `({ score: points } = player)` or `[a, b] = [b, a]`. A catch
pattern can have an `any` annotation, as in `catch ({ message }: any)`.

```vexa
let { name: alias :: string, age :: number } = obj
let { stats: { score: points } }: Player = player
```

Property references: `expr::field` captures a bindable `Property<T>` for the field. The receiver is evaluated once, and the emitted value has `name: string` plus a get/set `value: T` property compatible with `by`.

```vexa
const property = view::x
property.value = 1
var x by property
tween(view::x[0, 100], time: 1.seconds) // if Property<number>.operator[] is defined
```

Preserve `by` when formatting. A delegated assignment evaluates to its
assigned value. Return the prior value for postfix and the updated value
for prefix. Read and write the delegate once per update.

## Numeric literals and division

- Unsuffixed numeric literals use TypeScript semantics: `10`, `0xff`, and
  `1 / 60` are `number`, and `/` preserves a shared operand type. Therefore
  `number / number` performs JavaScript fractional division, while `int / int`,
  `long / long`, and `bigint / bigint` perform integer division and return the
  same type.
- Append `i` to create a signed 32-bit `int`: `10i`, `0xffi`. The literal is
  truncated with `|0`. Unsuffixed literals and arbitrary `number` expressions
  are never converted implicitly to `int`.
- Addition, subtraction, multiplication, negation, compound arithmetic and
  updates preserve signed width for `int` (32 bits) and `long` (64 bits).
  `7i / 2i + 2i` is `5i`. With `let n = 7i`, `n /= 2i` stores `3i`.
- `int(value)` explicitly converts an expression with `value | 0` and returns
  `int`.
- `left \\ right` accepts `number` operands, performs division, truncates the
  result with `|0`, and returns `int`. For example, `7 \\ 2` is `3i`.
- Collection and string `length` properties use the standard TypeScript
  `number` type.
- Contextually accept an exact numeric literal, including `-1`, when the
  expected type is a matching literal or literal union. This also applies when
  a ternary combines matching literal branches. Reject non-members such as `0`
  for `-1 | 1`; outside that context the unsuffixed expression remains `number`.
- Preserve contextual literal branches in conditional call arguments. A
  parameter typed `"grass" | "snow"` accepts `icy ? "snow" : "grass"`
  without widening the conditional result to `string`.
- Validate writes against the declared target type, not a temporary narrowed
  read type. Mutable boolean and literal-union fields accept every value in
  their declaration; assignment completion offers string-literal members.

## Functions

- Use `function<T>(x: T): T { return x }`, `{ read<T>(v: T) { return v } }` or `<T,>(v: T) => v`. Generic callbacks use contextual inputs. Use `K extends keyof T` for keys of an inferred object.
- A leading `this: Type` is a type-only receiver. Omit it from positional arguments. Object methods and accessors have a receiver. Arrows inherit theirs.
- Use `get score() { return this.n }` and `set score(n: number) { this.n = n }`. Computed keys work, e.g. `get [key]()`. Use `get()` for an ordinary method.
- In `` pick<number>`price=${n}` ``, the type argument is erased. Only braced substitutions contribute tag arguments.

```vexa
func add(a: number, b: number): number { return a + b }  // canonical by default
fn double(x: number): number => x * 2                    // supported alias
fun legacy(): void {}                                    // supported alias
function tsStyle(): void {}                              // supported alias
```

- An unannotated parameter with a default infers the default's type and is
  optional. A parameter with neither an annotation nor a default is an error.
- An optional parameter accepts an explicit `T | undefined` argument.
- Transitive dependency helper types retain declaration provenance. Do not let
  an unimported `node_modules` alias shadow a same-named project class; continue
  resolving that alias inside its owning dependency declarations.
- Memoize local imported-declaration collection per graph traversal. A shared or
  cyclic module is collected once and reused rather than recursively expanded
  from every incoming path.
- For `f<T>(value)`, select an overload that accepts the explicit type arguments.
  Preserve the selected implementation during emission. Check every explicit
  constraint, including parameters absent from the arguments and return type.
  In interfaces, `<T>(value: T): T` declares a generic call signature.
  At a line break, `<T>(...)` and `[key: string]` may start new members.
  Keep type arguments and index suffixes attached to the preceding type
  on the same line, including after `import("./module").Type`.
- For overloaded class constructors in `.d.ts`, resolve `C(x)` and `new C(x)`
  by arity and argument types. Use that signature for checks and parameter
  hints. In `new C<T>(x)`, the type argument belongs to the class.
- Resolve supplied arguments in the caller's scope and defaults against preceding parameters. For `Pair<A, B, C = A>` instantiated as `Pair<B, number>`, `A` and `C` refer to the caller's `B`.
- Resolve method type parameters before same-named enclosing parameters.
  Use the initial accumulator type when reducing a collection into another type.
- Preserve matching literal arguments during constrained generic inference. Infer unseen constructor type arguments from the actual array elements. An expected instance type supplies the constructor argument types when it refers to the same class.
- When a class identifier is passed to an `abstract new (...) => T` or
  `new (...) => T` parameter, infer `T` as that class's instance type.
- A numeric index on `string` uses JavaScript string indexing and has static type `string`.
- Contextually type callback parameters using the generic default or constraint
  when inference has no argument yet. Method type parameters shadow receiver parameters.
- Bind inherited `this` to the concrete receiver, including in `Box<this>`.
  Resolve callback constraints against earlier inferred arguments. For
  `const T extends readonly string[]` and an inline `["a", "b"]` argument,
  preserve `"a" | "b"` for `T[number]` within generic results.
- Apply generic alias defaults before indexed access and preserve chained type
  queries such as `typeof DIRECTIONS[number][2]`. Imported getters such as
  `Application<R = Renderer>.canvas: R["canvas"]` keep their concrete type.
- Arrow function field initializers capture the instance `this` lexically.
- A closure may capture a later local binding. Initialize it before calling the closure.
- `if`, `while`, and classic `for` share smart-cast logic. A compound guard
  whose branch continues, breaks, returns, or throws narrows the following
  path.

Canonical spelling configuration (editor normalization and generated fixes):

```json
{
  "canonicalSyntax": {
    "immutableDeclaration": "const",
    "functionDeclaration": "func"
  }
}
```

`immutableDeclaration`: `"const" | "val"` (default `"const"`).
`functionDeclaration`: `"func" | "fn" | "fun" | "function"` (default
`"func"`). All aliases remain parseable regardless of this setting.

`sync` (auto-await): like `async` but every Promise used as a value is automatically awaited; return type is `T`, not `Promise<T>`.

For a generator declared as `Iterable<T>`, validate the yielded values against `T`. Accept arrays with compatible elements wherever `Iterable<T>` is required.

Enum integer constants may omit `i`. Implicit members increment the last value,
including after a negative or computed constant.
Substitute generic template parameters only inside interpolations. Expand
finite literal unions. Preserve string literals in mapped keys intersected
with `string` on either side. After a discriminant check, access fields
of the selected variant only.
A constant numeric enum can supply numeric keys in a mapped type. A tuple must provide a compatible value at each required index.

`typeof value === "object"` narrows `unknown` to `object | null`. A separate guard can remove `null`.

In a ternary with an empty array literal branch, preserve the array element type from the other branch.
If either ternary branch has type `any`, infer `any` in either branch order.
An array returned with a variable-length spread infers an array type from its elements.

An inline array passed to `Promise.all` or `Promise.allSettled` produces a
positional tuple result after awaiting each element. A value already typed as a
general array or iterable produces an array result.

```vexa
sync func load(id: string): User {
  const data = fetchJson(`/users/${id}`)  // auto-awaited
  return data
}
```

Use `go expr` inside `sync` to keep a Promise unawaited: `const p: Promise<User> = go fetchUser(id)`.

In `.vx` files, public top-level runtime declarations are exported implicitly unless marked `private`, so `export` is optional for normal module symbols.

- Preserve the value alias in `{ type as local }`. Erase `{ type Token }`. Apply the same rule to named re-exports.
- Treat `import(...)` and `import.meta` as expressions even at statement start.
- Give functions used across circular imports explicit return types. Delay reads of module variables and classes until initialization completes.
- Distinguish an ordinary method named `operator()` from overloads such as `operator+(other: Vec)`.

For TypeScript consumers use `vexa build api.vx --declaration` on each
checked module. It also exposes implicit exports in JS. Pair `.js` with
`.d.ts` and `.mjs` with `.d.mts`. Preserve relative imports. Do not mix
this flag with bundling or transpile-only builds. Use the emitted free
function name for an extension and pass the receiver first.

**Named arguments:** `connect(port: 8080, host: "localhost")`

Evaluate arguments once in written order, then pass values in parameter order.
Follow an import alias to its declaration. For an inherited constructor, use
the base parameter names and substitute the inherited type arguments.
Resolve each base name in the module containing its `extends` clause, even if the caller declares the same name.

**Tail lambdas:**

```vexa
list.map { it * 2 }               // implicit `it` parameter
list.map { n: number -> n * 2 }   // explicit parameter
task.run("demo") async { await work(it) }
task.run("demo") sync { work(it) }
task.run("demo", async { await work(it) })
task.run("demo", sync { work(it) })
events.on("score") { { amount, points } -> amount + points }
pairs.map({ [left, right] -> left + right })
useEffect({
  const timeout = setTimeout({
    count++
  }, 1000)
  return { clearTimeout(timeout) }
}, [count])                       // brace lambdas also work in expression position
```

`{ score }` is a shorthand object by default. Write `() => ({ score })` to
return it from an arrow. `transform({ it })` can be a lambda when a callback
is expected. Trailing lambdas and `{ x -> x }` always create functions.

Modified brace-lambda grammar: `call(args) (async | sync) { body }` or `call(args, (async | sync) { body })`. The modifier applies to the lambda. `async` requires explicit `await`; `sync` enables implicit auto-await. Both emit JavaScript `async` callbacks. Moving the lambda outside the argument list must preserve its modifier.

An explicit brace-lambda parameter may be an identifier, object binding
pattern, or array binding pattern. Destructuring works in both trailing lambdas
and brace lambdas used as ordinary expressions: `{ { x, y } -> x + y }` and
`{ [x, y] -> x + y }`.

In a contextually typed object literal, use only keys known to at least one
object alternative unless an index signature allows more. This includes
constant computed keys. A shorthand must resolve to a binding. Spread fields
do not trigger excess-key errors.

Object literals may spread `any`, `unknown`, `object`, and object-shaped values:
`{ ...args, children }`. Reject spreads whose type is a known primitive.

Receiver function types use `T.(args) -> R`. The receiver is the first runtime
argument but is implicit inside a contextually typed lambda: unqualified members
and `this` refer to it. If visible parameters exist, `it` is the first one; for
`T.() -> R`, `it` aliases the receiver. Use `this@functionName` for a labeled
outer receiver. `value. { ... }` evaluates `value` once, runs a receiver block,
and returns that same value; it does not call `apply`. `value?. { ... }` uses the
same receiver block but skips it and returns `undefined` when `value` is
`null` or `undefined`; inside that block the receiver is narrowed to its
non-nullish type. Extension methods follow the same rule: `value?.method(args)`
guards the extension call, and `value!.method(args)` resolves it against the
non-nullish receiver.

A writable extension needs a setter. Put each accessor on its own line.

```vexa
class Hero(var health: number)
var Hero.hearts: number {
  get => health / 2
  set { health = newValue * 2 }
}
```

Bind `Item` in `fun <Item> Box<Item>.read(): Item` from the receiver before
inferring other parameters. In a subject match on a tagged union, use a
literal field pattern to narrow the selected record. A failed multi-field
pattern alone cannot eliminate the whole variant.

Resolve extensions by receiver type. Respect subclass members and the nearest
receiver block. Block locals shadow implicit receiver members. Use `this.hearts`
to select the receiver when a local `hearts` exists. Import a writable property
by its source name for reads and writes. Explicitly export it for separate
`vexa build` ES modules so both accessors are available.
Evaluate the receiver once. Preserve prefix and postfix results. Short-circuit
the right operand and setter for logical assignments. A nullish receiver in
`hero?.hearts += bonus()` or `door?.open(fetchKey())` skips the call on the
right, even when it would implicitly await. Do not use `++` or `--` on an
optional chain. Parentheses end the chain. In `(item?.data).score`, the
second access can throw. Use `item?.data?.score` to guard both accesses.

## Runtime decorators

- `annotation Tag` declares a compile-time annotation. `@Tag` is erased.
  For `annotation Tags(...paths: string[])`, pass strings positionally or
  the entire array by name as `@Tags(paths: ["x"])`.
  A function used as `@trace` decorates a class or member at runtime.
  `@trace()` calls a factory. Apply stacked decorators from bottom to top.
- `@tag<string>("title")` calls a generic factory. Use `@(a ? f : g)` for
  computed decorators. Standard `const C = @trace class {}` exposes `"C"`
  as `context.name`. An anonymous default export exposes `"default"`.
- Standard `context.name` preserves symbol keys and converts numeric keys to
  strings. Classic parameter metadata uses the element type for rest arguments.
- `method.call(this, ...args)` preserves a typed method's return. Arrows
  capture `arguments` from their nearest ordinary function or method.
- Standard mode receives `(value, context)`. Use `context.addInitializer`
  for per-instance work. A field may return an initializer. An `accessor`
  may return `{ get, set, init }`. Class decorators can replace constructors.
- In the Playground, leading `// @experimentalDecorators` and
  `// @emitDecoratorMetadata` comments set options for the example.
  Use project configuration in the CLI and VS Code.
- Match the decorator's required argument count and context to its target.
  Classic mode allows decorated anonymous default declarations. Use standard
  decorators for class expressions, private names and decorating both halves
  of a get/set pair.
- `compilerOptions.experimentalDecorators: true` selects classic TypeScript
  signatures including `(target, key, descriptor)` for methods and
  `(target, key, index)` for parameters. `emitDecoratorMetadata` uses
  `Reflect.metadata` when provided. Omit class `design:paramtypes` without an
  explicit constructor. Reflect local primitive aliases and homogeneous literal
  enums with their primitive constructors. Class aliases and class type
  parameters reflect `Object`. Keep runtime decorators in transpile-only builds.

## Classes

```vexa
class Point(const x: number, const y: number) // primary constructor; declaration params become properties
class Empty()                                // explicit zero-parameter primary constructor
const p = Point(1, 2)                        // no `new` needed (new still works)
```

Primary-constructor property grammar is
`[public|protected|private] [readonly] [let|var|val|const] name [: Type] [= value]`.
Modifiers precede the declaration kind. `val` and `const` are readonly even
without the optional `readonly` spelling.

```vexa
class Session(private val token: string, public readonly const id: string)
```

Preserve ECMAScript private names on fields, methods and accessors. Use
`this.#value` inside its declaring class. Hide `#` members, including static
ones, from external and subclass completions. A `#private` placeholder in
a dependency declaration is private too.

Forward base-constructor arguments in the class heritage clause. Arguments are
resolved in the primary-constructor parameter scope, checked against the base
constructor, and evaluated before derived property and `init` initialization:

```vexa
abstract class Entity(val id: int)
class User(id: int, val name: string) : Entity(id)
// Canonical formatter output uses: extends Entity(id)
```

For a class with a primary constructor, treat an omitted base invocation as a
zero-argument call. If the base constructor has required parameters,
`extends Base` is an error and `extends Base(arguments...)` is required. Omit
the invocation only when every base parameter is optional or defaulted.

Match named constructor arguments by parameter name in `C(...)`, `new C(...)`
and `extends C(...)`. Preserve source evaluation order. Check explicit base
calls even when the derived class has no primary parameter list.

For a function returning a class, write `class Child extends chooseBase() {}`.
Omit the primary parameter list. The factory runs once at class definition.
Pass instance arguments to `new Child(...)`.

Never instantiate an abstract class directly. Both `Entity(...)` and
`new Entity(...)` are errors; construction is valid only through a concrete
subclass.

Inside methods, `this.` is implicit — write `x` instead of `this.x`.

When a VexaScript instance member matches an instance member from a base class or
implemented interface, declare it with `override`. This applies to imported
supertypes too. A missing modifier is a non-blocking warning on the member name;
the quick fix inserts only `override` and preserves the existing declaration
spelling. Do not require `override` in TypeScript-mode files.
Match `static override` only to a static base member. Use instance members for
interface and abstract obligations. A nearer `abstract override` requires a
fresh implementation in the next concrete subclass.
Methods may ignore trailing parameters from the base class or interface.
Keep compatible parameter and return types. Do not require extra arguments
or make an optional parameter required.

Class `const`/`val` fields require in-situ initialization. Class `var` fields
must be assigned on every path before construction completes, using a field
initializer, an `init` block, or the constructor. Report an error for an
unassigned class `var` even when the field is never read:

```vexa
class Counter {
  const step = 1
  var value: int
  init { value = step }
}
```

Multiple instance `init` blocks run in source order after field and primary
constructor initialization and before an explicit constructor body. `var!`
is one compound declaration keyword and opts a class field out of
end-of-construction and use-before-initialization checking.

If a class field has an explicit type and an initializer, require the
initializer type to be assignable to the field type. Example:

```vexa
class Invalid { var count: int = 0 } // error: use 0i or int(0)
```

```vexa
class Rect(const w: number, const h: number) {
  func area(): number => w * h
  operator*(scale: number): Rect => Rect(w * scale, h * scale)
}
```

Annotations can precede class fields, accessors, and methods as well as top-level
declarations. A compound accessor block has at least one `get` or `set`. Write the property name once and use a newline between an expression getter and the next accessor:

```vexa
class Counter {
  private var stored = 0
  var value: int {
    get { return stored }
    set(next) { stored = next }
  }
}
```

For paired TypeScript-style accessors, reads use the getter return type and
assignments use the setter parameter type, including asymmetric accessors
loaded from `.d.ts` files.

Use `**=` for exponentiation and `^=` for bitwise XOR. Preserve single evaluation of the receiver and key in compound writes such as `items[next()] **= exponent`, including overloaded operators.

Operator overloads use `operator` methods. Binary operators receive the right-hand operand. Index getter operators receive all bracket dimensions. Index setter operators receive the assigned value first, then the bracket dimensions; rest parameters support variable-dimensional indexers.

```vexa
class Array2<T>(const fallback: T) {
  operator[](x: int, y: int): T => fallback
  operator[]=(value: T, x: int, y: int): void { }
}

class MultiArray<T>(const fallback: T) {
  operator[](...dimensions: int[]): T => fallback
  operator[]=(value: T, ...dimensions: int[]): void { }
}

const cell = array[1, 2]
array[1, 2] = "next"
```

`a <=> b` returns negative/zero/positive. `operator<=>` can derive `<`, `<=`,
`>`, and `>=` when no direct overload exists; `operator==` derives `!=`.
Without an overload, compare within a single category (numeric, string or Date).
Ignore `never` in unions. Narrow optional, mixed and explicit `unknown` operands
first. A bare type parameter, `any` or an untyped operand defers the check.

Extension index operators may target `Property<T>`:

```vexa
func Property<number>.operator[](src: number, dst: number): TweenTarget => TweenTarget(this, src, dst)
```

Interface delegation via `by`:

```vexa
class Widget(const d: Drawable) : Drawable by { d }
```

## Extension members

```vexa
func String.shout(): string => this.toUpperCase() + "!"
const number.seconds: Duration => Duration(this * 1000)
```

Must be imported before use.

## Nullable types

- A callback type `() => T | null | undefined` has a nullable return type.
- Compare a class instance to an anonymous object type using public instance properties and the inherited members' specialized types.

- `User?` and `(User)?` accept a `User` value or `undefined`.

`T?` in a type position means exactly `T | undefined`; it is valid in nested
type forms and generic arguments such as `T?[]`, `Context<User?>`, and
`createContext<User?>(undefined)`. It does not include `null`.
`type Label = string?` can end at a newline. The `?` in `T extends U ? A : B`
starts the true branch even across a newline.
In `() => A | B`, infer the whole return union. Write `(() => A) | (() => B)`
for a union of functions.

## Numeric types

| Type | Description | TS equivalent |
|---|---|---|
| `int` | 32-bit integer; literal suffix `i`, conversion `int(value)` | `number` |
| `number` | 64-bit float | `number` |
| `long` | 64-bit signed int; literal suffix `L` | `bigint` |
| `numeric` | supertype of all numeric types | — |

## Statements

```vexa
for (item of items) { }           // writes an existing mutable item or introduces a fresh local
for (key in map) { }

for (n of 0 ..< 10) { }           // exclusive range → for (let n = 0; n < 10; n++)
for (n of 0 ... 10) { }           // inclusive range (0 through 10)

// AsyncIterableIterator<T> on an async generator checks each yield against T.
// A source with [Symbol.asyncIterator](): AsyncIterator<T> or AsyncGenerator<T>
// makes the ordinary loop emit `for await...of`; item is inferred as T.
for (item of asyncSource) { }

// Generator return annotations are optional. Infer T from yield expressions,
// including computed protocol methods, then propagate T to the loop variable.
class Stream {
  sync *[Symbol.asyncIterator]() { yield 1 } // AsyncGenerator<int>
}
for (item of Stream()) { } // item: int

// An explicit generator return constrains every yielded element. Accept both
// wrapper and shorthand annotations; range mismatches over the yielded value.
sync fun * ints(): AsyncGenerator<int> {
  yield 1
  yield "bad" // error: string is not assignable to int
}

// `yield*` uses the delegated generator's inferred element type. Resolve
// direct and mutual generator recursion with a bounded fixed point.
sync fun * mixed() {
  yield "bad"
  yield* mixed()
}
sync fun * delegatedInts(): AsyncGenerator<int> {
  yield* mixed() // error: string is not assignable to int
}

const doubled = [for (item of items) item * 2] // fresh inferred array; `of` visits values
const normal = [for (n in 0 ..< 10) n]        // `in` also visits values; ranges are iterable
const labels = [for (const [name, score] of entries) "$name:$score"]
const transformed = [for (n in 0 ... 9) if (n % 2 == 0) n else n * 3]
const optional = [for (n in 0 ... 9) if (n % 2 == 0) n] // false iterations are omitted
const mixed = [1, for (n in 0 ... 9) n, ...items, for (n in 0 ... 9) n * 2, 0]
const conditionalMixed = [
  for (n in 0 ... 9) if (n % 2 == 0) n else n * 3,
  for (n in 0 ... 9) if (n % 2 == 0) n,
]

defer file.close()                 // runs at block exit, like finally

if (x is Circle) { x.radius }      // basic `is` is instanceof; both smart-cast
```

For `value as T`, check assignability in either direction using the constraint
of `T`. A shared `undefined` alternative alone is insufficient. Assertions are erased.

`as const` keeps primitive literal members and infers nested arrays as readonly
tuples. Completion proposes string-literal union members both for assignments
and for the right operand of `==`, `!=`, `===`, and `!==`. While the cursor is
inside quotes, return only those contextually valid literals; do not mix in
ordinary visible symbols. Respect flow narrowing when determining the members.

Narrow stable values in primitive `typeof` comparisons, including negated
and short-circuit conditions. Match `int` with `"number"` and `long` with
`"bigint"`, preserving the original subtype. Apply the left-hand guard to
right-hand enum comparisons in `&&` and `||`.

Accept records, arrays, tuples, instances, and functions as `object`. An intersection qualifies when a constituent qualifies.
Inside a successful `"key" in value` guard for an object, read a previously undeclared `key` as `unknown`.
Object literals assigned to data-only classes must satisfy their inherited public fields.
An intersection can be used as any constituent. A `Promise<T>` satisfies `PromiseLike<T>` and interfaces that simply extend that contract.
`AsyncIterable<T>` accepts instances whose `Symbol.asyncIterator` yields values assignable to `T`.

Resolve a qualified enum member annotation such as `Direction.Up` to the declaring enum type `Direction`.

For `"key" in value`, narrow a union by the presence of the literal property. Keep optional properties possible in both branches.

A single nullable local initialization with `if (!x) { x = fallback }` or `x ??= fallback` narrows `x` when `fallback` is non-nullish. Use the initialized type within the assigning block. Narrow after the `if` only when both paths establish a non-nullish value. A write to a shadowing binding does not narrow the outer binding.

For a stable member path, use the declared non-nullish field type after a standalone `=` or `??=` with a known non-nullish value. Invalidate checks on replaced paths and their children. A conditional write alone cannot prove initialization.

`for-of` statement sources must be iterable. Accept synchronous
`[Symbol.iterator]()` and asynchronous `[Symbol.asyncIterator]()` protocols;
for an asynchronous source, emit `for await...of` automatically. If neither
protocol applies, report the error on the source expression after `of`. Do not
invent iterability from the class name or unrelated members. Keep `for-in`
object-key behavior separate from this `for-of` validation.

Evaluate range endpoints once, left to right. Fresh implicit iterators are
read-only. Changing a `let` iterator does not change range progression.
In comprehensions evaluate the selected source once outside the iterator
scope. Evaluate only the chosen result branch for each item. A braced branch
yields its final expression. In an async function the source, filter and
result can use `await` and run in order.

Array-comprehension grammar: `[` `for` `(` iterator (`of` | `in`) iterable
`)` result-expression `]`. It supports one loop header and one expression;
classic `for` headers, statement bodies, and `for await` are invalid.
Inside a normal array literal, `for` `(` iterator (`of` | `in`) iterable `)`
result-expression is also an element form. It implicitly spreads every result
into the surrounding array and may be mixed repeatedly with values and `...`.
An ordinary array element may also be `if` `(` condition `)` value with no
`else`; it conditionally contributes `value`, equivalent to spreading
`if (condition) [value] else []`. The comma after an unbraced `if` value is the
array separator, not a comma expression. Parenthesized `(a, b)` remains a comma
expression.
The result expression may be `if (...) value else value`. A top-level `if`
without `else` is a comprehension filter: false iterations append nothing, and
the true branch determines the element type. Comprehension elements use normal
array separators; a comma after an unbraced `if` branch separates elements,
and a final comma before `]` is valid.

`if` is also an expression. A braced branch yields its last expression, a
missing `else` adds `undefined`, and `return`/`throw`/`break`/`continue` can be
used as `never`-typed expressions.

`is` additionally accepts built-in patterns: primitive types, literals,
objects, exact arrays, one standalone `...` array wildcard, `and`, `or`,
relational patterns, and regex literals. `string`, `number`/`int`, `boolean`,
and `bigint`/`long` lower to runtime primitive-kind checks; class names keep
`instanceof` semantics. Regex patterns only match strings and allow no flags or
`g`/`i`. Successful checks narrow the subject; custom matchers are not
supported.

```vexa
if (result is ({ kind: "ok" } and { payload })) {
  const kind: "ok" = result.kind
}
if (score is (>= 10 and < 20)) { use(score) }
if (path is /^\/users\/[0-9]+$/i) { const text: string = path }
```

`match` is an expression with ordered arms and optional subject. With `->`, omit
`when`; with `:`, `when` is mandatory. `else` and `default` are equivalent. A
braced arm yields its last expression without `do`, and the subject is evaluated
once with narrowed types available inside successful arms. Semicolons can
separate arms. `await` and `return` refer to the enclosing function even when
the subject is a call or other expression.

```vexa
const label = match {
  ready -> "ready"
  when retrying: "retrying"
  else -> "idle"
}

const result = match (value) {
  { kind: "ok", payload: val payload } -> payload
  [string, val count: number, ...] -> "count=" + count
  ["start", ..., "end"] -> "framed"
  when /^error:/i: "error"
  default -> "other"
}
```

In subject arms, `val name` captures with the inferred narrowed type and
`val name: Type` checks then captures that primitive or class type. Bindings are
arm-local and may be nested in arrays or object property values. `is` does not
introduce bindings. Computed object keys, object rest, array rest bindings such
as `...tail`, and custom matcher protocols are unsupported.

## Pipeline operator

- Write `source |> normalize(%) |> %.length` in VexaScript. Each stage
  evaluates its input once and returns the body result.
- Every stage must read its own `%`. Never assign to it or omit it.
  Nested bodies shadow the outer topic. Infix `%` remains remainder.
- A call returning `void` may end a pipeline. Reject `%.member` on a
  `void` topic. Use `obj..first()..second()` to reuse `obj`.
- `obj..first() |> %.value` passes `obj` to the stage. Parenthesize
  a cascade ending in assignment to pipe the receiver, as in
  `(obj..value = 1) |> %.value`.
- Use `promise |> await %` in async code. Parenthesize conditional,
  assignment, arrow and yield bodies, as in `n |> (% > 0 ? % : 0)`.

## Cascade operator

`..` is a cascade operator: it evaluates a receiver once, applies following member operations to that same receiver, and returns the receiver.

```vexa
const badge = Graphics()
  ..point = Vec2(centerX, centerY - 16)
  ..beginFill(0xff6b35)
  ..endFill()
```

## JSX / type casts

JSX is always enabled in `.vx` files. Use `value as Type` for casts — `<Type>value` is **not valid** in `.vx`.

- Keep `(a, b)` grouped in attributes, children and spread operands. It evaluates both expressions and supplies one value, `b`.
- Preserve `__proto__` as an own data property in JSX props and bundled JSON.
- Empty JSX expression containers mean `undefined`: `prop={}` is equivalent to `prop={undefined}` and `{}` in a child list contributes an `undefined` child. Do not treat a following attribute as part of the empty container.

Inside JSX children, control blocks are expressions:

```vexa
{#for item of items}<Row value={item}/>{/for}
{#if ready}<Ready/>{:else if loading}<Spinner/>{:else}<Error/>{/if}
```

- `for` accepts `of` or `in`; its iterator is scoped to the block and the block yields an array.
- `if` supports any number of `{:else if condition}` markers and one optional `{:else}`; without a matching branch it yields `null`.
- Blocks may nest and may contain text, expression containers, elements, or fragments.
- Component tags are passed as references to the configured classic JSX factory. The factory/renderer, not JSX emission itself, decides when to call the component function.

## Comments

```vexa
// single-line
/// doc comment — shown in editor hover and completion tooltips
/* block */
```

## Conventions

- Semicolons are optional; idiomatic VexaScript omits them.
- Prefer `const` for immutable declarations and `func` for function declarations unless `vexascript.json.canonicalSyntax` selects another accepted alias.
- Annotations: `annotation Benchmark` / `@Benchmark func measure() {}`
- `@JsName("jsName")` overrides the emitted JavaScript identifier.
- `@JsInline("js template")` inlines raw JS at each call site.
- JavaScript FFI declarations use `@FFILibrary`, `@FFIName`, and `@FFIStruct`;
  consult `docs/syntax.md` for the ABI and security contract.
- Runtime namespaces: `namespace Foo { export func bar() {} }` creates a real JS object.
- `vexa test` discovers `.test.vx`; `test("name") { ... }` and strict
  `assert(condition)` are available without imports.
- JSON default imports bind the whole value. Named JSON imports select top-level
  keys before aliasing. Infer arrays from all elements and use `unknown[]` for
  empty arrays. An explicit `?text` suffix bypasses JSON parsing.
- Local `.ts`, `.tsx`, `.json`, and `.txt` files can be imported. Add `?text` to
  load any local file through one default string binding in JavaScript. A named
  import can carry both a TypeScript value and a same-name type alias. The
  alias target is resolved in its source module, including after an `as` rename.
- For a relative type-only import, fall back to a local `.d.ts` when source
  resolution fails. Use its types during checking and omit it at runtime.
  Accept `Promise<undefined>` where `Promise<void>` is expected.
- Delegated variables: `var count by useState(0)` routes reads/writes through the delegate.
