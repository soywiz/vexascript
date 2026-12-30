/**
 * Maps a VexaScript built-in primitive type name to the corresponding boxed
 * interface name (`Number`, `String`, `Boolean`, `BigInt`, `Symbol`). Returns null for
 * names that have no boxed equivalent.
 */
export function primitiveBox(name: string): string | null {
  if (name === "int" || name === "number" || name === "numeric") return "Number";
  if (name === "string") return "String";
  if (name === "boolean") return "Boolean";
  if (name === "bigint" || name === "long") return "BigInt";
  if (name === "symbol") return "Symbol";
  return null;
}
