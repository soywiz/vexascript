import { ClassMethodMember, ClassStatement } from "compiler/syntax/ast";
import { NamedType, namedType, typeToString } from "./types";
import { ANALYSIS_ISSUE_CODES } from "./issueCodes";
import { typeToDiagnosticLabel } from "./typeDisplay";
import { classTypeArguments } from "./class";
import type { TypeChecker } from "./TypeChecker";
import { checkAbstractMembers, collectConcreteMembers } from "./abstractClasses";
import {
  implementedInterfaceTypesForClass, checkInterfaceContracts, satisfiesMemberContract
} from "./interfaceContracts";
import { checkHeritageClauses } from "./declarations";

export interface SupertypeMemberContext {
  classType: NamedType;
  baseClassType: NamedType | null;
  names: Set<string>;
  requirements: Map<string, string>;
  interfaces: NamedType[];
  interfaceMemberNames: Set<string>;
}

export function checkClassContracts(checker: TypeChecker, classStatement: ClassStatement): void {
  checkHeritageClauses(checker, classStatement);
  const inherited = supertypeMemberContext(checker, classStatement);
  checkExplicitOverrides(checker, classStatement, inherited);
  checkMissingOverrides(checker, classStatement, inherited);
  checkInterfaceContracts(checker, classStatement, inherited);
  checkAbstractMembers(checker, classStatement, inherited);
}

function supertypeMemberContext(checker: TypeChecker, classStatement: ClassStatement): SupertypeMemberContext {
  const classType = namedType(classStatement.name.name, classTypeArguments(classStatement));
  const substitutions = checker.typeParameterSubstitutions(classStatement.typeParameters, classType);
  const resolved = classStatement.extendsType
    ? checker.substituteTypeParameters(checker.baseType(classStatement.extendsType), substitutions)
    : null;
  const baseClassType = resolved instanceof NamedType && checker.classStatementsByName.has(resolved.name) ? resolved : null;
  const interfaces = implementedInterfaceTypesForClass(checker, classStatement);
  const interfaceMemberNames = new Set<string>();
  for (const type of interfaces) {
    const members = checker.resolveNamedTypeMembers(type);
    if (members) for (const name of members.keys()) interfaceMemberNames.add(name);
  }

  // The nearest instance declaration wins, including an abstract redeclaration.
  const names = new Set<string>();
  const requirements = new Map<string, string>();
  const visited = new Set<string>([classStatement.name.name]);
  let current = baseClassType ? checker.classStatementsByName.get(baseClassType.name) : undefined;
  while (current && !visited.has(current.name.name)) {
    visited.add(current.name.name);
    collectConcreteMembers(checker, current, names);
    for (const member of current.members) {
      if (member.abstract && !member.isStatic && !names.has(member.name.name)) {
        names.add(member.name.name);
        if (!current.declared) requirements.set(member.name.name, current.name.name);
      }
    }
    current = baseClassStatementOf(checker, current);
  }
  return { classType, baseClassType, names, requirements, interfaces, interfaceMemberNames };
}

function checkExplicitOverrides(checker: TypeChecker, classStatement: ClassStatement, inherited: SupertypeMemberContext): void {
  const overrideMembers = classStatement.members.filter((member) => member.override === true);
  if (overrideMembers.length === 0) return;
  const baseClassType = inherited.baseClassType;
  const baseClassStatement = baseClassType
    ? checker.classStatementsByName.get(baseClassType.name)
    : undefined;
  const baseClassOrigin = checker.isDependencyDeclaration(baseClassStatement);
  const validateBaseClassSignature = !baseClassStatement
    || !checker.isExternalDeclaration(baseClassStatement)
    || baseClassOrigin === false;
  const hasSupertype = !!classStatement.extendsType || (classStatement.implementsTypes?.length ?? 0) > 0;

  for (const member of overrideMembers) {
    const staticSide = member.isStatic === true;
    const baseMembers = baseClassType ? checker.resolveNamedTypeMembers(baseClassType, undefined, staticSide) : null;
    const baseType = baseMembers?.get(member.name.name);
    if (baseType) {
      // External declaration files often model JavaScript framework hooks
      // with intentionally broad or optional signatures (for example Preact's
      // render method). Unless provenance proves this is another project file,
      // the member name is authoritative for `override`; VexaScript must not
      // impose stricter variance than the declaration's TypeScript semantics.
      if (!validateBaseClassSignature) {
        continue;
      }
      const ownType = checker.resolveNamedTypeMembers(inherited.classType, undefined, staticSide)?.get(member.name.name);
      if (ownType && !satisfiesMemberContract(checker, ownType, baseType)) {
        checker.issues.push({
          message: `Member '${member.name.name}' override type '${typeToDiagnosticLabel(ownType)}' does not match base type '${typeToDiagnosticLabel(baseType)}'`,
          node: member.name,
          code: ANALYSIS_ISSUE_CODES.OVERRIDE_INCOMPATIBLE_MEMBER,
          data: {
            className: classStatement.name.name,
            baseClassName: typeToString(baseClassType!),
            memberName: member.name.name,
            expectedType: typeToDiagnosticLabel(baseType)
          }
        });
      }
      continue;
    }

    if (!staticSide && inherited.interfaceMemberNames.has(member.name.name)) {
      // Valid override of an interface member; the interface conformance pass
      // checks its signature.
      continue;
    }

    // The member exists in no supertype.
    if (!hasSupertype) {
      checker.issues.push({
        message: `Member '${member.name.name}' cannot use 'override' because class '${classStatement.name.name}' does not extend another class`,
        node: member.name
      });
    } else if (baseClassType && baseMembers) {
      checker.issues.push({
        message: `Member '${member.name.name}' cannot override because no member with that name exists in base type '${typeToString(baseClassType)}'`,
        node: member.name
      });
    } else if (!baseClassType) {
      checker.issues.push({
        message: `Member '${member.name.name}' cannot override because no member with that name exists in the base class or implemented interfaces`,
        node: member.name
      });
    }
    // If the base class members are unresolvable we cannot prove absence, so
    // we stay silent to avoid false positives.
  }
}

function baseClassStatementOf(checker: TypeChecker, classStatement: ClassStatement): ClassStatement | undefined {
  if (!classStatement.extendsType) {
    return undefined;
  }
  const baseType = checker.baseType(classStatement.extendsType);
  return baseType instanceof NamedType ? checker.classStatementsByName.get(baseType.name) : undefined;
}

/**
 * A class member that implements or redefines a member from any resolved
 * supertype (an abstract or concrete base-class member, or an interface
 * member) must be declared with `override`. Reports the missing modifier on
 * the member name. Only enforced for VexaScript sources; TypeScript-mode files
 * follow TypeScript rules where `override` is optional.
 */
function checkMissingOverrides(checker: TypeChecker, classStatement: ClassStatement, inherited: SupertypeMemberContext): void {
  if (classStatement.declared || checker.sourceLanguage === "typescript") return;
  for (const member of classStatement.members) {
    if (member.override === true || member.isStatic === true || member.abstract === true) {
      continue;
    }
    if (member instanceof ClassMethodMember && (member.name.name === "constructor" || member.operator)) {
      continue;
    }
    if (inherited.names.has(member.name.name) || inherited.interfaceMemberNames.has(member.name.name)) {
      checker.issues.push({
        message: `Member '${member.name.name}' must be declared with 'override' because it overrides a member from a base class or interface`,
        node: member.name,
        code: ANALYSIS_ISSUE_CODES.MISSING_OVERRIDE_MODIFIER,
        severity: "warning",
        data: {
          className: classStatement.name.name,
          memberName: member.name.name
        }
      });
    }
  }
}
