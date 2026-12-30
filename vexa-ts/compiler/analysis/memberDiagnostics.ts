import {
  ClassFieldMember, ClassMethodMember, Identifier, isOptionalChain, MemberExpression, nodeStartOffset
} from "compiler/syntax/ast";
import { enclosingClassName } from "./class";
import { Scope } from "./model";
import {
  type AnalysisType, BuiltinType, NamedType, ObjectType, UnionType, isUnknownType, typeToString
} from "./types";
import { classMemberAccess } from "./propertyNames";
import { hasNullishUnionMember } from "./typeOperations";
import type { TypeChecker } from "./TypeChecker";

export function checkNullableMemberAccess(checker: TypeChecker, member: MemberExpression, objectType: AnalysisType): void {
  if (!checker.validateTypes) {
    return;
  }
  if (
    member.nonNullAsserted === true ||
    isOptionalChain(member) ||
    !hasNullishUnionMember(objectType)
  ) {
    return;
  }
  const objectLastToken = member.object.groupCloseToken ?? member.object.lastToken;
  const propertyFirstToken = member.property.firstToken;
  const range =
    objectLastToken && propertyFirstToken
      ? {
          start: {
            line: objectLastToken.range.end.line,
            character: objectLastToken.range.end.column
          },
          end: {
            line: objectLastToken.range.end.line,
            character: Math.min(propertyFirstToken.range.start.column, objectLastToken.range.end.column + 1)
          }
        }
      : null;
  checker.issues.push({
    message: "Object is possibly 'null' or 'undefined'. Use optional access '?.' or a non-null assertion '!'",
    node: member.property,
    ...(range ? { range } : {})
  });
}

export function validateKnownMemberAccess(checker: TypeChecker, member: MemberExpression, objectType: AnalysisType, scope: Scope): void {
  if (!checker.validateTypes) {
    return;
  }
  if (member.computed || !(member.property instanceof Identifier)) {
    return;
  }

  const propertyName = (member.property as Identifier).name;
  const resolvedObjectType = checker.resolveConstrainedNamedExpressionType(member.object, objectType) ?? objectType;
  if (isUnknownType(resolvedObjectType) || (resolvedObjectType instanceof BuiltinType && resolvedObjectType.name === "unknown")) {
    if (checker.unresolvedUnknownExpressions.has(member.object)) {
      return;
    }
    if (member.object instanceof Identifier) {
      const baseIdentifier = member.object as Identifier;
      const usageOffset = nodeStartOffset(baseIdentifier);
      const symbol = checker.resolve(baseIdentifier.name, scope, usageOffset);
      if (!symbol || !checker.bound.explicitlyUnknownIdentifiers.has(symbol.node)) {
        return;
      }
    }
    checker.issues.push({
      message: `Property '${propertyName}' does not exist on type 'unknown'`,
      node: member.property
    });
    return;
  }

  if (reportNonStaticClassMemberAccess(checker, member, propertyName, scope)) {
    return;
  }

  if (propertyName === "constructor" && resolvedObjectType instanceof NamedType) {
    return;
  }

  if (
    checker.resolveExtensionMemberType(resolvedObjectType, propertyName) ||
    checker.resolveGenericReceiverExtensionMemberType(resolvedObjectType, propertyName)
  ) {
    return;
  }

  if (checker.enumValueMemberAccessType(member, resolvedObjectType) !== null) {
    checker.issues.push({
      message: `Property '${propertyName}' does not exist on type '${resolvedObjectType instanceof NamedType ? resolvedObjectType.name : typeToString(resolvedObjectType)}'`,
      node: member.property
    });
    return;
  }

  if (
    resolvedObjectType instanceof UnionType &&
    checker.resolveKnownMemberType(member, resolvedObjectType) === null
  ) {
    checker.issues.push({
      message: `Property '${propertyName}' does not exist on type '${typeToString(resolvedObjectType)}'`,
      node: member.property
    });
    return;
  }

  const knownMembers = resolvedObjectType instanceof ObjectType
    ? resolvedObjectType.properties
    : checker.membersForType(resolvedObjectType, propertyName);
  if (!knownMembers) {
    return;
  }
  if (knownMembers.has(propertyName)) {
    checkClassMemberAccess(checker, member, resolvedObjectType, propertyName, scope);
    if (
      resolvedObjectType instanceof NamedType &&
      checker.isSetterOnlyMember(resolvedObjectType.name, propertyName) &&
      !checker.pureWriteTargetNodes.has(member)
    ) {
      checker.issues.push({
        message: `Property '${propertyName}' on type '${resolvedObjectType.name}' has no getter`,
        node: member.property
      });
    }
    return;
  }

  if (checker.memberTypeFromObjectType(resolvedObjectType, propertyName) !== null ||
      checker.domObjectMemberType(resolvedObjectType, propertyName) !== null ||
      checker.unresolvedExtensionPropertyImports.has(propertyName)) {
    return;
  }

  const displayType = resolvedObjectType instanceof NamedType ? resolvedObjectType.name : typeToString(resolvedObjectType);
  checker.issues.push({
    message: `Property '${propertyName}' does not exist on type '${displayType}'`,
    node: member.property
  });
}

function reportNonStaticClassMemberAccess(
  checker: TypeChecker,
  member: MemberExpression,
  propertyName: string,
  scope: Scope
): boolean {
  if (propertyName === "constructor") {
    return false;
  }
  if (!(member.object instanceof Identifier)) {
    return false;
  }
  const object = member.object as Identifier;
  const symbol = checker.resolve(object.name, scope, nodeStartOffset(object));
  if (symbol?.kind !== "class") {
    return false;
  }
  const className = symbol.type instanceof NamedType && checker.classStatementsByName.has(symbol.type.name)
    ? symbol.type.name
    : checker.classStatementsByName.has(object.name)
      ? object.name
      : null;
  if (!className) {
    return false;
  }
  const classMember = checker.findClassMember(className, propertyName, new Set(), true)?.member;
  if (!classMember || (
    (classMember instanceof ClassFieldMember || classMember instanceof ClassMethodMember) &&
    classMember.isStatic === true
  )) {
    return false;
  }
  checker.issues.push({
    message: `Member '${propertyName}' is not static and cannot be accessed on class '${className}'`,
    node: member.property
  });
  return true;
}

function checkClassMemberAccess(checker: TypeChecker, member: MemberExpression, objectType: AnalysisType, propertyName: string, scope: Scope): void {
  if (!(objectType instanceof NamedType)) {
    return;
  }

  const classMember = checker.findClassMember(objectType.name, propertyName);
  if (!classMember) {
    return;
  }
  const accessModifier = classMemberAccess(propertyName, classMember.member.accessModifier);
  if (accessModifier === "public") return;
  if (canAccessClassMember(checker, scope, classMember.declaringClassName, accessModifier)) return;
  if (accessModifier === "private") {
    checker.issues.push({
      message: `Member '${propertyName}' is private and can only be accessed within class '${classMember.declaringClassName}'`,
      node: member.property
    });
    return;
  }

  checker.issues.push({
    message: `Member '${propertyName}' is protected and can only be accessed within class '${classMember.declaringClassName}' or its subclasses`,
    node: member.property
  });
}

export function canAccessClassMember(checker: TypeChecker, scope: Scope, owner: string, access: string): boolean {
  if (access !== "private" && access !== "protected") return true;
  const current = enclosingClassName(scope);
  return current === owner || (access === "protected" && current !== null && isClassDerivedFrom(checker, current, owner));
}

function isClassDerivedFrom(checker: TypeChecker, className: string, baseClassName: string): boolean {
  let current = checker.classStatementsByName.get(className);
  const visited = new Set<string>();
  while (current?.extendsType) {
    const extendsType = checker.baseType(current.extendsType);
    if (!extendsType || !(extendsType instanceof NamedType) || visited.has(extendsType.name)) {
      return false;
    }
    if (extendsType.name === baseClassName) {
      return true;
    }
    visited.add(extendsType.name);
    current = checker.classStatementsByName.get(extendsType.name);
  }
  return false;
}
