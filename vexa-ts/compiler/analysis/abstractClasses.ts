import { ClassMethodMember, ClassStatement, Expr } from "compiler/syntax/ast";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { NamedType } from "./types";
import { ANALYSIS_ISSUE_CODES } from "./issueCodes";
import { typeToDiagnosticLabel } from "./typeDisplay";
import type { TypeChecker } from "./TypeChecker";
import type { SupertypeMemberContext } from "./overrides";
import { satisfiesMemberContract } from "./interfaceContracts";

export function checkAbstractConstruction(checker: TypeChecker, classStatement: ClassStatement, node: Expr): void {
  if (!checker.validateTypes || classStatement.abstract !== true) {
    return;
  }
  checker.issues.push({
    message: `Cannot instantiate abstract class '${classStatement.name.name}'`,
    node
  });
}

/**
 * Concrete (non-abstract) member names a class provides directly: primary
 * constructor properties, its own non-abstract members, and members supplied
 * through class delegates. Used to decide which inherited abstract members are
 * still unimplemented.
 */
export function collectConcreteMembers(checker: TypeChecker, classStatement: ClassStatement, names: Set<string>): void {
  for (const parameter of classStatement.primaryConstructorParameters ?? []) {
    const parameterName = bindingNameText(parameter.name);
    if (parameterName.length > 0) {
      names.add(parameterName);
    }
  }
  for (const member of classStatement.members) {
    if (member.abstract === true || member.isStatic === true) continue;
    if (member instanceof ClassMethodMember && member.name.name === "constructor") {
      for (const parameter of member.parameters) {
        if (parameter.accessModifier !== undefined || parameter.isReadonly === true) {
          names.add(bindingNameText(parameter.name));
        }
      }
    }
    names.add(member.name.name);
  }
  for (const delegate of classStatement.classDelegates ?? []) {
    const delegateType = checker.typeFromTypeNameLoose(delegate.typeAnnotation.name);
    if (!(delegateType instanceof NamedType)) {
      continue;
    }
    const delegateMembers = checker.resolveNamedTypeMembers(delegateType);
    if (!delegateMembers) {
      continue;
    }
    for (const memberName of delegateMembers.keys()) {
      names.add(memberName);
    }
  }
}

export function checkAbstractMembers(checker: TypeChecker, classStatement: ClassStatement, inherited: SupertypeMemberContext): void {
  if (classStatement.abstract || classStatement.declared || !inherited.baseClassType || !inherited.requirements.size) return;
  const concreteNames = new Set<string>();
  collectConcreteMembers(checker, classStatement, concreteNames);
  for (const [memberName, baseClassName] of inherited.requirements) {
    if (!concreteNames.has(memberName)) {
      checker.issues.push({
        message: `Non-abstract class '${classStatement.name.name}' does not implement inherited abstract member '${memberName}' from class '${baseClassName}'`,
        node: classStatement.name,
        code: ANALYSIS_ISSUE_CODES.ABSTRACT_MEMBER_NOT_IMPLEMENTED,
        data: {
          className: classStatement.name.name,
          baseClassName,
          memberName
        }
      });
      continue;
    }

    // Explicit overrides have already been checked against the base signature.
    const ownMember = classStatement.members.find((member) => !member.isStatic && member.name.name === memberName);
    if (!ownMember || ownMember.override) continue;
    const expectedType = checker.resolveNamedTypeMembers(inherited.baseClassType, undefined, false)?.get(memberName);
    const ownType = checker.resolveNamedTypeMembers(inherited.classType, undefined, false)?.get(memberName);
    if (expectedType && ownType && !satisfiesMemberContract(checker, ownType, expectedType)) {
      checker.issues.push({
        message: `Class '${classStatement.name.name}' does not correctly implement abstract member '${memberName}' from class '${baseClassName}'. Expected signature '${typeToDiagnosticLabel(expectedType)}'`,
        node: ownMember.name,
        code: ANALYSIS_ISSUE_CODES.ABSTRACT_MEMBER_SIGNATURE_MISMATCH,
        data: {
          className: classStatement.name.name,
          baseClassName,
          memberName,
          expectedType: typeToDiagnosticLabel(expectedType)
        }
      });
    }
  }
}
