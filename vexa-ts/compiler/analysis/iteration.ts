import { type AnalysisType, ArrayType, BuiltinType, NamedType, RangeType, TupleType, UNKNOWN_TYPE, builtinType, tupleType, unionType } from "./types";
import { combineTypes } from "./typeOperations";

const ASYNC_ITERATOR_TYPE_NAMES = new Set([
  "AsyncGenerator", "AsyncIterable", "AsyncIterableIterator", "AsyncIterator", "AsyncIteratorObject"
]);

const ITERATOR_TYPE_NAMES = new Set([
  "Generator", "Iterator", "IteratorObject", "IterableIterator", "Iterable"
]);

const ITERABLE_TYPE_NAMES = new Set([
  ...ASYNC_ITERATOR_TYPE_NAMES, ...ITERATOR_TYPE_NAMES,
  "Array", "ReadonlyArray", "Set", "ReadonlySet",
  "ArrayIterator", "MapIterator", "SetIterator", "StringIterator", "RegExpStringIterator"
]);

const TYPED_ARRAY_ELEMENT_TYPES = new Map<string, "number" | "bigint">([
  ["Int8Array", "number"], ["Uint8Array", "number"], ["Uint8ClampedArray", "number"],
  ["Int16Array", "number"], ["Uint16Array", "number"], ["Int32Array", "number"],
  ["Uint32Array", "number"], ["Float16Array", "number"], ["Float32Array", "number"],
  ["Float64Array", "number"], ["BigInt64Array", "bigint"], ["BigUint64Array", "bigint"]
]);

export function isTypedArrayTypeName(name: string): boolean {
  return TYPED_ARRAY_ELEMENT_TYPES.has(name);
}

export function isGeneratorTypeName(name: string, async: boolean): boolean {
  return (async ? ASYNC_ITERATOR_TYPE_NAMES : ITERATOR_TYPE_NAMES).has(name);
}

/** Returns the element type for an iterable type, or `unknown` when not iterable. */
export function iterableElement(type: AnalysisType): AnalysisType {
  if (type instanceof ArrayType) {
    return type.elementType;
  }
  if (type instanceof BuiltinType && type.name === "string") {
    return type;
  }
  // `new String(value)` has the boxed standard-library `String` type, which
  // remains iterable over primitive string elements just like `string`.
  if (type instanceof NamedType && type.name === "String") {
    return builtinType("string");
  }
  if (type instanceof TupleType) {
    return type.elements.length === 0 ? unionType([]) : combineTypes(type.elements);
  }
  if (type instanceof RangeType) {
    return type.elementType;
  }
  if (type instanceof NamedType && ITERABLE_TYPE_NAMES.has(type.name) && (type.typeArguments?.length ?? 0) >= 1) {
    return type.typeArguments![0]!;
  }
  if (type instanceof NamedType) {
    const elementTypeName = TYPED_ARRAY_ELEMENT_TYPES.get(type.name);
    if (elementTypeName) {
      return builtinType(elementTypeName);
    }
  }
  if (
    type instanceof NamedType &&
    (type.name === "Map" || type.name === "ReadonlyMap") &&
    (type.typeArguments?.length ?? 0) >= 2
  ) {
    return tupleType([type.typeArguments![0]!, type.typeArguments![1]!]);
  }
  return UNKNOWN_TYPE;
}

/** Returns true when the type is an async iterator or async generator. */
export function isAsyncIteratorType(type: AnalysisType): boolean {
  return type instanceof NamedType && isGeneratorTypeName(type.name, true);
}
