import { ClassStatement, Identifier } from "compiler/syntax/ast";
import { type AnalysisType, FunctionType, NamedType } from "./types";
import { ANALYSIS_ISSUE_CODES } from "./issueCodes";
import { typeToDiagnosticLabel } from "./typeDisplay";
import { propertyTypeAllowsUndefined } from "./propertyNames";
import { findOwnClassMemberNameNode } from "./class";
import type { TypeChecker } from "./TypeChecker";
import type { SupertypeMemberContext } from "./overrides";

export function implementedInterfaceTypesForClass(checker: TypeChecker, classStatement: ClassStatement): NamedType[] {
  const implementedTypes: NamedType[] = [];
  const seenInterfaceNames = new Set<string>();

  const addIfInterface = (typeName: Identifier | undefined): void => {
    if (!typeName) {
      return;
    }
    const resolvedType = checker.typeFromTypeNameLoose(typeName.name);
    if (!(resolvedType instanceof NamedType) || seenInterfaceNames.has(resolvedType.name)) {
      return;
    }
    if (!checker.interfaceStatementsByName.has(resolvedType.name)) {
      return;
    }
    seenInterfaceNames.add(resolvedType.name);
    implementedTypes.push(resolvedType);
  };

  const resolvedExtendsType = classStatement.extendsType
    ? checker.baseType(classStatement.extendsType)
    : null;
  if (!resolvedExtendsType || !(resolvedExtendsType instanceof NamedType) || !checker.classStatementsByName.has(resolvedExtendsType.name)) {
    addIfInterface(classStatement.extendsType as Identifier);
  }
  for (const implementedType of classStatement.implementsTypes ?? []) {
    addIfInterface(implementedType as Identifier);
  }

  return implementedTypes;
}

export function checkInterfaceContracts(checker: TypeChecker, classStatement: ClassStatement, inherited: SupertypeMemberContext): void {
  if (inherited.interfaces.length === 0) return;
  const classMembers = checker.resolveNamedTypeMembers(inherited.classType, undefined, false);
  if (!classMembers) return;
  for (const resolvedImplementedType of inherited.interfaces) {
    const interfaceStatement = checker.interfaceStatementsByName.get(resolvedImplementedType.name);
    if (!interfaceStatement) {
      continue;
    }

    const interfaceMembers = checker.resolveNamedTypeMembers(resolvedImplementedType);
    if (!interfaceMembers) {
      continue;
    }

    for (const memberName of interfaceMembers.keys()) {
      const expectedType = interfaceMembers.get(memberName)!;
      const classMemberType = classMembers.get(memberName);
      if (!classMemberType) {
        if (
          propertyTypeAllowsUndefined(expectedType) ||
          checker.optionalInterfaceMemberNames(resolvedImplementedType).has(memberName)
        ) {
          continue;
        }
        checker.issues.push({
          message: `Class '${classStatement.name.name}' incorrectly implements interface '${resolvedImplementedType.name}'. Property '${memberName}' is missing`,
          node: classStatement.name,
          code: ANALYSIS_ISSUE_CODES.IMPLEMENTS_MISSING_MEMBER,
          data: {
            className: classStatement.name.name,
            interfaceName: resolvedImplementedType.name,
            memberName
          }
        });
        continue;
      }

      if (satisfiesMemberContract(checker, classMemberType, expectedType)) {
        continue;
      }

      const memberNode = findOwnClassMemberNameNode(classStatement, memberName);
      const actualType = typeToDiagnosticLabel(classMemberType);
      const expected = typeToDiagnosticLabel(expectedType);
      checker.issues.push({
        message: `Class '${classStatement.name.name}' incorrectly implements interface '${resolvedImplementedType.name}'. Property '${memberName}' is of type '${actualType}' but expected '${expected}'`,
        node: memberNode ?? classStatement.name,
        code: ANALYSIS_ISSUE_CODES.IMPLEMENTS_INCOMPATIBLE_MEMBER,
        data: {
          className: classStatement.name.name,
          interfaceName: resolvedImplementedType.name,
          memberName,
          actualType,
          expectedType: expected
        }
      });
    }
  }
}

// A method can ignore arguments supplied by the caller. It cannot require
// an argument that the base declaration allows the caller to omit.
export function satisfiesMemberContract(checker: TypeChecker, actual: AnalysisType, expected: AnalysisType): boolean {
  if (!(actual instanceof FunctionType) || !(expected instanceof FunctionType)) {
    return checker.isTypeAssignable(actual, expected);
  }
  for (let index = 0; index < actual.parameters.length; index++) {
    const parameter = actual.parameters[index]!;
    const supplied = expected.parameters[index];
    if (!supplied) {
      if (!parameter.optional && !parameter.rest) return false;
      continue;
    }
    if (supplied.optional && !parameter.optional || !!parameter.rest !== !!supplied.rest) return false;
    if (!checker.isTypeAssignable(supplied.type, parameter.type)) return false;
  }
  return checker.isTypeAssignable(actual.returnType, expected.returnType);
}
