import {
  type AnalysisType, FunctionType, NamedType, UnionType, IntersectionType, isSameType, namedType,
  namedTypeArgument
} from "./types";
import { typeParameterNameList } from "./callParameters";
import { constructorFunctionType } from "./classInstances";
import { isCallableOverloadMatch, collectInterfaceCallableOverloads } from "./overloads";
import type { TypeChecker } from "./TypeChecker";

export function callableValueSignature(checker: TypeChecker, type: AnalysisType, argumentTypes: AnalysisType[] = []): FunctionType | null {
  if (type instanceof FunctionType) {
    return type;
  }
  if (type instanceof IntersectionType) {
    for (const member of type.types) {
      const callable = callableValueSignature(checker, member, argumentTypes);
      if (callable) {
        return callable;
      }
    }
    return null;
  }
  if (type instanceof NamedType) {
    const expanded = checker.expandTypeAliases(checker.normalizeLooseNamedType(type));
    if (!isSameType(expanded, type)) {
      return callableValueSignature(checker, expanded, argumentTypes);
    }
    const classCallable = classCallableTypeForNamedType(checker, type);
    if (classCallable) {
      return classCallable;
    }
    const interfaceCallable = interfaceCallableTypeForNamedType(checker, type, argumentTypes);
    if (interfaceCallable) {
      return interfaceCallable;
    }
  }
  if (!(type instanceof UnionType)) {
    return null;
  }
  const callableMembers: FunctionType[] = [];
  for (const member of type.types) {
    callableMembers.push(...callableCandidatesFrom(checker, member));
  }
  for (const member of callableMembers) {
    if (isCallableOverloadMatch(checker, member, argumentTypes)) return member;
  }
  return callableMembers.length > 0 ? callableMembers[0]! : null;
}

export function callableCandidatesFrom(checker: TypeChecker, type: AnalysisType): FunctionType[] {
  if (type instanceof FunctionType) {
    return [type];
  }
  if (type instanceof IntersectionType) {
    const candidates: FunctionType[] = [];
    for (const member of type.types) candidates.push(...callableCandidatesFrom(checker, member));
    return candidates;
  }
  if (type instanceof NamedType) {
    const expanded = checker.expandTypeAliases(checker.normalizeLooseNamedType(type));
    if (!isSameType(expanded, type)) {
      return callableCandidatesFrom(checker, expanded);
    }
    const classCallable = classCallableTypeForNamedType(checker, type);
    const interfaceOverloads = collectInterfaceCallableOverloads(checker, type);
    return classCallable ? [classCallable, ...interfaceOverloads] : interfaceOverloads;
  }
  if (type instanceof UnionType) {
    const callableMembers: FunctionType[] = [];
    for (const member of type.types) {
      callableMembers.push(...callableCandidatesFrom(checker, member));
    }
    return callableMembers;
  }
  return [];
}

export function interfaceCallableTypeForNamedType(
  checker: TypeChecker,
  type: NamedType,
  argumentTypes: AnalysisType[]
): FunctionType | null {
  const overloads = collectInterfaceCallableOverloads(checker, type);
  if (overloads.length === 0) {
    return null;
  }
  for (const member of overloads) {
    if (isCallableOverloadMatch(checker, member, argumentTypes)) return member;
  }
  return overloads[0]!;
}

export function classCallableTypeForNamedType(checker: TypeChecker, type: NamedType): FunctionType | null {
  const classStatement = checker.classStatementsByName.get(type.name);
  if (!classStatement) {
    return null;
  }
  const typeParameterNames = typeParameterNameList(classStatement.typeParameters ?? []);
  if (typeParameterNames.length === 0) {
    return constructorFunctionType(checker, classStatement, checker.bound.rootScope);
  }
  const substitutions = new Map<string, AnalysisType>();
  for (let index = 0; index < typeParameterNames.length; index += 1) {
    const typeParameterName = typeParameterNames[index]!;
    substitutions.set(typeParameterName, namedTypeArgument(type, index) ?? namedType(typeParameterName));
  }
  return checker.substituteTypeParameters(
    constructorFunctionType(checker, classStatement, checker.bound.rootScope),
    substitutions
  ) as FunctionType;
}
