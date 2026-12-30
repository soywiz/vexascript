import {
  FloatLiteral, FunctionExpression, Identifier, IntLiteral, nodeStartOffset, ObjectLiteral, ObjectProperty,
  ObjectSpreadProperty, StringLiteral
} from "compiler/syntax/ast";
import type { TypeChecker } from "./TypeChecker";
import { AnalysisSymbol, Scope } from "./model";
import {
  type AnalysisType, BuiltinType, FunctionType, IntersectionType, LiteralType, NamedType, ObjectType,
  UnionType, UNKNOWN_TYPE, builtinType, intersectionType, isUnknownType, objectType,
  objectTypeWithProperties, typeToString, unionType
} from "./types";
import { combineTypes } from "./typeOperations";
import {
  normalizePropertyName, objectPropertiesHaveDynamicKeys, objectTypeTextHasDynamicProperties,
  propertyEntries, propertyTypeFrom
} from "./propertyNames";
import { computedPropertyType } from "./typeQueries";
import { findJsxPropsMemberResolution } from "./jsxMembers";

function unresolvedObjectShorthand(checker: TypeChecker, field: ObjectProperty | ObjectSpreadProperty, scope: Scope): boolean {
  if (!(field instanceof ObjectProperty) || !field.shorthand || !(field.value instanceof Identifier)) return false;
  const type = checker.expressionTypes.get(field.value);
  return !!type && isUnknownType(type) && !checker.resolve(field.value.name, scope, nodeStartOffset(field.value));
}

export function inferObjectLiteralType(
  checker: TypeChecker,
  objectLiteral: ObjectLiteral,
  scope: Scope,
  expectedType?: AnalysisType
): AnalysisType {
  const contextual = expectedType && !isUnknownType(expectedType)
    ? checker.contextualObjectLiteralExpectedType(expectedType) : null;
  const expectedProperties = contextual ? expectedObjectProperties(checker, contextual) : undefined;
  if (!checker.diagnosticsOnly && expectedProperties) {
    checker.contextualObjectLiteralProperties.set(objectLiteral, new Map(expectedProperties));
  }
  if (objectLiteral.properties.length === 0) {
    return objectType();
  }

  let onlyUnresolved = !!expectedProperties;
  let closed: boolean | undefined;
  let ownerTypeNames: Map<string, string> | undefined;
  const properties = new Map<string, AnalysisType>();
  let receiverProperties: Map<string, AnalysisType> | undefined;
  for (const property of objectLiteral.properties) {
    if (property instanceof ObjectSpreadProperty) {
      onlyUnresolved = false;
      const spreadType = checker.visitExpression(property.argument, scope);
      const spreadProperties = objectSpreadProperties(checker, spreadType);
      if (spreadProperties) {
        for (const [name, type] of spreadProperties) {
          properties.set(name, type);
          receiverProperties?.set(name, type);
        }
      } else {
        checker.issues.push({
          message: `Spread types may only be created from object types; got '${typeToString(spreadType)}'`,
          node: property
        });
      }
      continue;
    }

    const keyType = property.computed ? checker.visitExpression(property.key, scope) : undefined;
    const propertyName = staticObjectPropertyName(checker, property, keyType, scope);
    if (!checker.diagnosticsOnly && propertyName !== undefined && expectedType) {
      const resolution = findJsxPropsMemberResolution(checker, expectedType, propertyName);
      if (resolution) {
        if (!ownerTypeNames) {
          ownerTypeNames = new Map();
          checker.contextualObjectLiteralPropertyOwnerTypeNames.set(objectLiteral, ownerTypeNames);
        }
        ownerTypeNames.set(propertyName, resolution.ownerTypeName);
      }
    }
    let propertyScope = scope;
    if (property.value instanceof FunctionExpression) {
      if (property.accessorKind) {
        checker.validateAccessorArity(property.accessorKind, propertyName ?? "[computed]", property.key, property.value.parameters);
      }
      // Methods run after construction. Seed the receiver with later fields
      // without visiting their initializers twice or changing spread order.
      if (!expectedType && !receiverProperties) {
        receiverProperties = new Map(properties);
        for (const field of objectLiteral.properties) {
          if (!(field instanceof ObjectProperty)) continue;
          const key = staticObjectPropertyName(checker, field, undefined, scope);
          if (key !== undefined && !receiverProperties.has(key)) {
            receiverProperties.set(key, checker.inferLooseInitializerType(field.value) ?? UNKNOWN_TYPE);
          }
        }
      }
      const receiver = expectedType ?? objectTypeWithProperties(receiverProperties!);
      const symbol = new AnalysisSymbol("this", "variable", property, -1, undefined, undefined, undefined, undefined, receiver, typeToString(receiver));
      propertyScope = new Scope(property, new Map([["this", symbol]]), [], scope);
    }
    const expected = propertyName !== undefined && expectedProperties ? propertyTypeFrom(expectedProperties, propertyName) : undefined;
    let propertyType = checker.visitExpression(property.value, propertyScope, expected);
    if (property.accessorKind && propertyType instanceof FunctionType) {
      if (property.accessorKind === "get") {
        propertyType = propertyType.returnType;
      } else {
        // A paired accessor exposes the getter's type for reads in either declaration order.
        if (propertyName !== undefined && properties.has(propertyName)) continue;
        propertyType = propertyType.parameters[0]?.type ?? UNKNOWN_TYPE;
      }
    }
    const unresolved = unresolvedObjectShorthand(checker, property, scope);
    if (!unresolved) onlyUnresolved = false;
    if (propertyName !== undefined) {
      if (expected === undefined && expectedProperties && contextual && !unresolved) {
        closed ??= canReportUnknownObjectLiteralProperty(checker, contextual);
        if (closed) {
          checker.issues.push({
            message: `Object literal property '${propertyName}' does not exist in type '${typeToString(expectedType!)}'`,
            node: property.key
          });
        }
      }
      properties.set(propertyName, propertyType);
      receiverProperties?.set(propertyName, propertyType);
    }
  }
  // An unresolved shorthand already reports the missing name. Do not compare
  // a provisional shape until at least one independent field is available.
  return onlyUnresolved ? UNKNOWN_TYPE : objectTypeWithProperties(properties);
}

function objectSpreadProperties(checker: TypeChecker, source: AnalysisType): ReadonlyMap<string, AnalysisType> | undefined {
  const type = checker.expandTypeAliases(source);
  if (type instanceof ObjectType) return type.properties;
  if (type instanceof NamedType) return checker.resolveNamedTypeMembers(type) ?? new Map();
  if (isUnknownType(type) || (type instanceof BuiltinType && (type.name === "any" || type.name === "object"))) {
    return new Map();
  }
  if (!(type instanceof UnionType)) return undefined;

  const alternatives: ReadonlyMap<string, AnalysisType>[] = [];
  const names = new Set<string>();
  for (const member of type.types) {
    const properties = objectSpreadProperties(checker, member);
    if (!properties) return undefined;
    alternatives.push(properties);
    for (const name of properties.keys()) names.add(normalizePropertyName(name));
  }
  const result = new Map<string, AnalysisType>();
  for (const name of names) {
    result.set(name, combineTypes(alternatives.map((properties) =>
      propertyTypeFrom(properties, name) ?? builtinType("undefined")
    )));
  }
  return result;
}

export function staticObjectPropertyName(checker: TypeChecker, property: ObjectProperty, keyType?: AnalysisType, scope?: Scope): string | undefined {
  if (property.computed) {
    if (scope && property.key instanceof Identifier) {
      const symbol = checker.resolve(property.key.name, scope, nodeStartOffset(property.key));
      if (symbol?.constantKey !== undefined) return symbol.constantKey;
    }
    const key = computedPropertyType(property.key, keyType ?? UNKNOWN_TYPE);
    return key instanceof LiteralType ? String(key.value) : undefined;
  }
  if (property.key instanceof Identifier) {
    return property.key.name;
  }
  if (property.key instanceof StringLiteral) {
    return property.key.value;
  }
  if (property.key instanceof IntLiteral || property.key instanceof FloatLiteral) {
    return String(property.key.value);
  }
  return undefined;
}

function expectedObjectProperties(checker: TypeChecker, contextual: AnalysisType): Map<string, AnalysisType> | undefined {
  if (contextual instanceof ObjectType) {
    return new Map((contextual as ObjectType).properties);
  }
  if (contextual instanceof NamedType) {
    return checker.resolveNamedTypeMembers(contextual) ?? undefined;
  }
  if (contextual instanceof IntersectionType) {
    let merged: Map<string, AnalysisType> | undefined;
    for (const member of contextual.types) {
      const memberProperties = expectedObjectProperties(checker, member);
      if (!memberProperties) {
        continue;
      }
      if (!merged) {
        merged = new Map(memberProperties);
        continue;
      }
      for (const [name, type] of memberProperties) {
        const existing = merged.get(name);
        merged.set(name, existing ? intersectionType([existing, type]) : type);
      }
    }
    return merged;
  }
  if (contextual instanceof UnionType) {
    const memberPropertyMaps: Map<string, AnalysisType>[] = [];
    for (const member of contextual.types) {
      const properties = expectedObjectProperties(checker, member);
      if (properties !== undefined) memberPropertyMaps.push(properties);
    }
    if (memberPropertyMaps.length === 0) {
      return undefined;
    }
    const combined = new Map<string, AnalysisType[]>();
    for (const properties of memberPropertyMaps) {
      for (const [name, type] of properties) {
        const existing = combined.get(name);
        if (existing) {
          existing.push(type);
        } else {
          combined.set(name, [type]);
        }
      }
    }
    const merged = new Map<string, AnalysisType>();
    for (const [name, types] of combined) {
      merged.set(name, types.length === 1 ? types[0]! : unionType(types));
    }
    return merged;
  }
  return undefined;
}

function canReportUnknownObjectLiteralProperty(checker: TypeChecker, type: AnalysisType): boolean {
  return typeHasCompleteKnownObjectShape(checker, type) && !typeAllowsAdditionalObjectProperties(checker, type);
}

export function typeHasCompleteKnownObjectShape(checker: TypeChecker, type: AnalysisType): boolean {
  if (isUnknownType(type)) {
    return false;
  }
  if (type instanceof ObjectType) {
    const properties = (type as ObjectType).properties;
    return propertyEntries(properties).length > 0 && !objectPropertiesHaveDynamicKeys(properties);
  }
  if (type instanceof BuiltinType) {
    return false;
  }
  if (type instanceof NamedType) {
    const normalized = checker.normalizeLooseNamedType(type);
    if (normalized !== type) {
      return typeHasCompleteKnownObjectShape(checker, normalized);
    }
    return namedTypeHasCompleteKnownObjectShape(checker, type, new Set<string>());
  }
  if (type instanceof IntersectionType || type instanceof UnionType) {
    return type.types.every((member) => typeHasCompleteKnownObjectShape(checker, member));
  }
  return false;
}

function namedTypeHasCompleteKnownObjectShape(
  checker: TypeChecker,
  type: NamedType,
  visited: Set<string>
): boolean {
  const visitKey = typeToString(type);
  if (visited.has(visitKey)) {
    return true;
  }
  visited.add(visitKey);

  const interfaceStatement = checker.interfaceStatementsByName.get(type.name);
  if (interfaceStatement) {
    const substitutions = checker.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      const resolvedParent = checker.substituteTypeParameters(
        checker.typeFromTypeNameLoose(parentType.name),
        substitutions
      );
      if (!(resolvedParent instanceof NamedType)) {
        continue;
      }
      if (!namedTypeHasCompleteKnownObjectShape(checker, resolvedParent, visited)) {
        return false;
      }
    }
    return true;
  }

  const classStatement = checker.classStatementsByName.get(type.name);
  if (classStatement) {
    const substitutions = checker.typeParameterSubstitutions(classStatement.typeParameters, type);
    if (classStatement.extendsType) {
      const resolvedParent = checker.substituteTypeParameters(
        checker.baseType(classStatement.extendsType),
        substitutions
      );
      if (resolvedParent instanceof NamedType && !namedTypeHasCompleteKnownObjectShape(checker, resolvedParent, visited)) {
        return false;
      }
    }
    for (const implementedType of classStatement.implementsTypes ?? []) {
      const resolvedInterface = checker.substituteTypeParameters(
        checker.typeFromTypeNameLoose(implementedType.name),
        substitutions
      );
      if (resolvedInterface instanceof NamedType && !namedTypeHasCompleteKnownObjectShape(checker, resolvedInterface, visited)) {
        return false;
      }
    }
    return true;
  }

  return false;
}

export function typeAllowsAdditionalObjectProperties(checker: TypeChecker, type: AnalysisType): boolean {
  if (isUnknownType(type)) {
    return true;
  }
  if (type instanceof BuiltinType) {
    return type.name === "any" || type.name === "unknown" || type.name === "object";
  }
  if (type instanceof ObjectType) {
    const properties = (type as ObjectType).properties;
    return propertyEntries(properties).length === 0 || objectPropertiesHaveDynamicKeys(properties);
  }
  if (type instanceof NamedType) {
    if (objectTypeTextHasDynamicProperties(type.name)) {
      return true;
    }
    const normalized = checker.normalizeLooseNamedType(type);
    if (normalized !== type) return typeAllowsAdditionalObjectProperties(checker, normalized);
    const members = checker.resolveNamedTypeMembers(type);
    return members?.has("[string]") === true;
  }
  if (type instanceof IntersectionType || type instanceof UnionType) {
    return type.types.some((member) => typeAllowsAdditionalObjectProperties(checker, member));
  }
  return false;
}
