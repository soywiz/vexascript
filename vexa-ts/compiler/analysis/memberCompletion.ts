import type { TypeAliasStatement } from "compiler/syntax/ast";
import type { TypeChecker } from "./TypeChecker";
import { isNullishType } from "./typeClassifiers";
import { type AnalysisType, IntersectionType, NamedType, ObjectType, UnionType, isSameType } from "./types";

// Use instantiated property types where a string-based declaration lookup
// loses mapped keys or the common members of a union.
export function recordCompletionMembers(checker: TypeChecker, type: AnalysisType): {
  properties: ReadonlyMap<string, AnalysisType>;
  isUnion: boolean;
  branches: ReadonlyArray<ReadonlyMap<string, AnalysisType>>;
  alias: TypeAliasStatement | undefined;
} | undefined {
  const alias = type instanceof NamedType ? checker.typeAliasForResolution(checker.normalizeLooseNamedTypeReference(type.name)) : undefined;
  if (type instanceof NamedType && !alias) {
    return undefined;
  }
  if (!(type instanceof NamedType || type instanceof UnionType || type instanceof IntersectionType)) return undefined;
  const expanded = checker.expandTypeAliases(type);
  const branches: ReadonlyMap<string, AnalysisType>[] = [];
  const properties = recordCompletionFields(checker, expanded, branches);
  return properties ? { properties, isUnion: expanded instanceof UnionType, branches, alias } : undefined;
}

function recordCompletionFields(
  checker: TypeChecker,
  type: AnalysisType,
  branches?: ReadonlyMap<string, AnalysisType>[]
): ReadonlyMap<string, AnalysisType> | undefined {
  if (type instanceof UnionType) {
    let common: Map<string, AnalysisType> | undefined;
    for (const branch of type.types) {
      if (isNullishType(branch)) continue;
      const properties = recordCompletionFields(checker, branch);
      if (!properties) return undefined;
      branches?.push(properties);
      if (!common) common = new Map(properties);
      else {
        for (const name of common.keys()) {
          if (!properties.has(name)) common.delete(name);
        }
      }
    }
    return common;
  }
  if (type instanceof IntersectionType) {
    const members = new Map<string, AnalysisType>();
    for (const branch of type.types) {
      const properties = recordCompletionFields(checker, branch);
      branches?.push(properties ?? new Map());
      if (!properties) continue;
      for (const [name, value] of properties) {
        const previous = members.get(name);
        // A wider union in a later intersection cannot remove an
        // earlier literal constraint on the same property.
        if (previous && value instanceof UnionType && value.types.some((part) => isSameType(part, previous))) continue;
        members.set(name, value);
      }
    }
    return members;
  }
  if (type instanceof NamedType) {
    const properties = checker.resolveNamedTypeMembers(type);
    return properties ? checker.publicInstanceProperties(type, properties) : undefined;
  }
  return type instanceof ObjectType ? type.properties : undefined;
}
