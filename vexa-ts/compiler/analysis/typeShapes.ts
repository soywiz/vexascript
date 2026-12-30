import {
  type AnalysisType, ArrayType, BuiltinType, FunctionType, NamedType, TupleType, UnionType, builtinType,
  isSameType, isUnknownType, namedTypeArgument, unionType
} from "./types";
import {
  isDynamicPropertyName, normalizePropertyName, propertyTypeAllowsUndefined, propertyTypeFrom,
  propertyTypeWithoutUndefined
} from "./propertyNames";
import { collectInterfaceCallableOverloads } from "./overloads";
import type { TypeChecker } from "./TypeChecker";
import { callableCandidatesFrom } from "./functionValues";

export function arrayTypeIsAssignableToTuple(
  checker: TypeChecker,
  sourceType: ArrayType,
  targetType: TupleType
): boolean {
  if (sourceType.isReadonly === true && targetType.isReadonly !== true) {
    return false;
  }
  if (targetType.elements.length === 0) {
    return false;
  }
  const sourceElementType = sourceType.elementType;
  if (isUnknownType(sourceElementType) || (sourceElementType instanceof BuiltinType && sourceElementType.name === "unknown")) {
    return true;
  }

  const collapsedRestElementType = collapsedRestTupleElementType(checker, targetType);
  if (collapsedRestElementType) {
    const fixedElements = targetType.elements.slice(0, -1);
    return fixedElements.every((element) => checker.isTypeAssignable(sourceElementType, element))
      && checker.isTypeAssignable(sourceElementType, collapsedRestElementType);
  }

  return targetType.elements.every((element) => checker.isTypeAssignable(sourceElementType, element));
}

export function tupleTypeIsAssignableToTuple(
  checker: TypeChecker,
  sourceType: TupleType,
  targetType: TupleType
): boolean {
  if (sourceType.isReadonly === true && targetType.isReadonly !== true) {
    return false;
  }

  const collapsedRestElementType = collapsedRestTupleElementType(checker, targetType);
  if (!collapsedRestElementType) {
    return sourceType.elements.length === targetType.elements.length
      && sourceType.elements.every((element, index) =>
        checker.isTypeAssignable(element, targetType.elements[index]!)
      );
  }

  const fixedElements = targetType.elements.slice(0, -1);
  if (sourceType.elements.length < fixedElements.length) {
    return false;
  }
  return fixedElements.every((element, index) =>
    checker.isTypeAssignable(sourceType.elements[index]!, element)
  ) && sourceType.elements.slice(fixedElements.length).every((element) =>
    checker.isTypeAssignable(element, collapsedRestElementType)
  );
}

function collapsedRestTupleElementType(checker: TypeChecker, targetType: TupleType): AnalysisType | null {
  const lastElement = targetType.elements[targetType.elements.length - 1];
  if (!lastElement) {
    return null;
  }
  const normalizedLastElement = checker.normalizeLooseNamedType(checker.expandTypeAliases(lastElement));
  if (normalizedLastElement instanceof ArrayType) {
    return normalizedLastElement.elementType;
  }
  if (
    normalizedLastElement instanceof NamedType
    && (normalizedLastElement.name === "Array" || normalizedLastElement.name === "ReadonlyArray")
    && namedTypeArgument(normalizedLastElement, 0)
  ) {
    return namedTypeArgument(normalizedLastElement, 0)!;
  }
  return null;
}

// A small structural constraint should only instantiate the requested
// interface members. Index signatures need the complete source, and for
// wider targets one traversal is cheaper than many individual lookups.
export function sourceMembersForAssignment(
  checker: TypeChecker,
  source: NamedType,
  target: ReadonlyMap<string, AnalysisType>
): ReadonlyMap<string, AnalysisType> | null {
  if (target.size === 0 || target.size > 3) return checker.resolveNamedTypeMembers(source);
  const selected = new Map<string, AnalysisType>();
  for (const key of target.keys()) {
    if (isDynamicPropertyName(key)) return checker.resolveNamedTypeMembers(source);
    const members = checker.resolveNamedTypeMembers(source, key);
    if (!members || target.size === 1) return members;
    for (const [name, type] of members) selected.set(name, type);
  }
  return selected;
}

export function isNamedTypeStructurallyAssignable(
  checker: TypeChecker,
  sourceType: NamedType,
  targetType: NamedType
): boolean {
  const declaration = targetType.interfaceDeclaration ?? checker.interfaceStatementsByName.get(targetType.name);
  if (declaration?.members.length === 0 && declaration.extendsTypes?.length &&
    !checker.classStatementsByName.has(targetType.name)) {
    const substitutions = checker.typeParameterSubstitutions(declaration.typeParameters, targetType);
    const satisfiesParents = declaration.extendsTypes.every((parent) => {
      const type = checker.typeFromTypeNameLooseWithSubstitutions(parent.name, substitutions);
      return !isSameType(type, targetType) && checker.isTypeAssignable(sourceType, type);
    });
    if (satisfiesParents) return true;
  }
  const resolvedTargetMembers = checker.resolveNamedTypeMembers(targetType);
  if (!resolvedTargetMembers) {
    return false;
  }
  const targetMembers = withOptionalInterfaceMembers(checker, targetType, resolvedTargetMembers);
  const sourceMembers = sourceMembersForAssignment(checker, sourceType, targetMembers);
  if (!sourceMembers) {
    return false;
  }
  if (!assignableObjectFields(checker, sourceMembers, targetMembers)) {
    return false;
  }
  const targetCallables = collectInterfaceCallableOverloads(checker, targetType);
  if (targetCallables.length === 0) {
    return true;
  }
  const sourceCallables = callableCandidatesFrom(checker, sourceType);
  return sourceCallables.length > 0 && targetCallables.every((targetCallable) =>
    sourceCallables.some((sourceCallable) => checker.isTypeAssignable(sourceCallable, targetCallable))
  );
}

export function assignableObjectFields(
  checker: TypeChecker,
  sourceProperties: ReadonlyMap<string, AnalysisType>,
  targetProperties: ReadonlyMap<string, AnalysisType>
): boolean {
  const explicitTargetPropertyNames = new Set<string>();
  const dynamicTargetPropertyTypes: AnalysisType[] = [];
  for (const [propertyName, targetPropertyType] of targetProperties) {
    if (isDynamicPropertyName(propertyName)) {
      dynamicTargetPropertyTypes.push(targetPropertyType);
    } else {
      explicitTargetPropertyNames.add(normalizePropertyName(propertyName));
    }
  }

  for (const [propertyName, targetPropertyType] of targetProperties) {
    if (isDynamicPropertyName(propertyName)) continue;
    const sourcePropertyType = propertyTypeFrom(sourceProperties, propertyName);
    if (!sourcePropertyType) {
      if (propertyTypeAllowsUndefined(targetPropertyType)) {
        continue;
      }
      return false;
    }
    if (isPropertyAssignableToTargetType(checker, sourcePropertyType, targetPropertyType)) {
      continue;
    }
    return false;
  }

  if (dynamicTargetPropertyTypes.length === 0) {
    return true;
  }

  for (const [sourcePropertyName, sourcePropertyType] of sourceProperties) {
    if (explicitTargetPropertyNames.has(normalizePropertyName(sourcePropertyName))) {
      continue;
    }
    if (!dynamicTargetPropertyTypes.some((dynamicTargetPropertyType) =>
      isPropertyAssignableToTargetType(checker, sourcePropertyType, dynamicTargetPropertyType)
    )) {
      return false;
    }
  }
  return true;
}

function isPropertyAssignableToTargetType(checker: TypeChecker, sourceType: AnalysisType, targetType: AnalysisType): boolean {
  if (
    isUnknownType(targetType)
    || (targetType instanceof BuiltinType && targetType.name === "unknown")
    || (targetType instanceof NamedType && targetType.name === "unknown")
  ) {
    return true;
  }
  if (
    sourceType instanceof UnionType
    && sourceType.types.length > 0
    && sourceType.types.every((member) => member instanceof FunctionType)
  ) {
    const definedTargetType = propertyTypeWithoutUndefined(targetType) ?? targetType;
    return sourceType.types.some((member) => checker.isTypeAssignable(member, definedTargetType));
  }
  if (checker.isTypeAssignable(sourceType, targetType)) {
    return true;
  }
  const definedTargetType = propertyTypeWithoutUndefined(targetType);
  return definedTargetType ? checker.isTypeAssignable(sourceType, definedTargetType) : false;
}

export function withOptionalInterfaceMembers(
  checker: TypeChecker,
  type: NamedType,
  members: ReadonlyMap<string, AnalysisType>
): ReadonlyMap<string, AnalysisType> {
  const optionalNames = checker.optionalInterfaceMemberNames(type);
  if (optionalNames.size === 0) return members;
  const result = new Map(members);
  for (const name of optionalNames) {
    const memberType = result.get(name);
    if (memberType && !propertyTypeAllowsUndefined(memberType)) {
      result.set(name, unionType([memberType, builtinType("undefined")]));
    }
  }
  return result;
}
