import { Scope } from "./model";
import {
  type AnalysisType, ArrayType, BuiltinType, NamedType, ObjectType, TupleType, UnionType, isUnknownType,
  typeToString
} from "./types";

export function canDestructureArrayBinding(sourceType: AnalysisType): boolean {
  if (isUnknownType(sourceType) || (sourceType instanceof BuiltinType && sourceType.name === "any")) {
    return true;
  }
  if (sourceType instanceof TupleType || sourceType instanceof ArrayType) {
    return true;
  }
  if (sourceType instanceof NamedType && sourceType.name === "Array") {
    return true;
  }
  if (sourceType instanceof UnionType) {
    const union = sourceType as UnionType;
    return union.types.every((member) => canDestructureArrayBinding(member));
  }
  return false;
}

export function canDestructureObjectBinding(sourceType: AnalysisType): boolean {
  if (isUnknownType(sourceType) || (sourceType instanceof BuiltinType && sourceType.name === "any")) {
    return true;
  }
  if (sourceType instanceof ObjectType || sourceType instanceof NamedType) {
    return true;
  }
  if (sourceType instanceof UnionType) {
    const union = sourceType as UnionType;
    return union.types.every((member) => canDestructureObjectBinding(member));
  }
  return false;
}

export function updateSymbolType(scope: Scope, name: string, type: AnalysisType): void {
  const symbol = scope.symbols.get(name);
  if (!symbol) {
    return;
  }
  symbol.type = type;
  symbol.valueType = typeToString(type);
}
