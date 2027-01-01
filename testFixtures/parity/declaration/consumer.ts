import DefaultBox, {
  Box, answer, greet, identity, lookup, ping, number$$twice$$void, type Maybe, type Entry
} from "./api.js";
import {
  Public, first, scaled, copy$$number, copy$$string, twiceCount,
  type List, type Version, type Counts, type Size, type Wrapped
} from "./extra.js";
import { Store, Restrict, add, id } from "./public.mjs";

const entry: Entry<string> = { name: "Ada", value: identity(greet("Ada")) };
const label: Maybe<string> = lookup(undefined);
const twice: number = number$$twice$$void(new Box(2).twice());
const value: number = new DefaultBox(answer).value;
const result: List<string> = [label, first(entry)];
if (twiceCount(copy$$number(4)) !== twice || copy$$string(label ?? "ok") !== "ok") throw new Error("Export mismatch");
console.log(value, twice, result[1], Public.getValue(), scaled({ size: 3 }));
ping().then(message => console.log(message.toUpperCase()));

if (false) {
  const version: Version = { id: copy$$number(1) };
  const counts: Counts = { tests: version.id };
  const size: Size<string> = counts.tests;
  const wrapped: Wrapped<string> = [copy$$string("ok")];
  // @ts-expect-error Readonly modifiers survive parsing and declaration emission.
  version.id = size;
  // @ts-expect-error Index signatures keep their read-only contract.
  counts.tests = wrapped[0].length;
  // @ts-expect-error The selected string overload retains its return type.
  const bad: number = copy$$string("bad");
  const total: number = add(undefined, id);
  // @ts-expect-error The constructor is private.
  new Restrict();
  // @ts-expect-error Protected primary fields stay protected.
  new Store(1, total).size;
  // @ts-expect-error A TypeScript dependency retains its interface through the VexaScript export.
  scaled({ size: "many" });
  // @ts-expect-error The argument must match the explicit type parameter.
  identity<number>("bad");
  // @ts-expect-error A function parameter retains its declared type.
  greet(false);
  // @ts-expect-error Primary val fields stay readonly.
  new Box(0).value = 1;
  // @ts-expect-error Private methods are inaccessible.
  new Box(0).secret();
  // @ts-expect-error Inference retains the actual return type.
  const wrong: string = new Box(0).twice();
  // @ts-expect-error Only exported namespace members are available.
  Public.internalHelper();
}
