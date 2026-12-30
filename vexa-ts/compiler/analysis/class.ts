import type { TypeChecker } from "./TypeChecker";
import { ClassMethodMember, ClassStatement, EnumStatement, FunctionStatement, Identifier, InterfaceStatement, NamespaceStatement, Statement, VarStatement } from "compiler/syntax/ast";
import { bindingIdentifiers, bindingNameText } from "compiler/syntax/bindingPatterns";
import { Scope } from "./model";
import { type AnalysisType, FunctionType, NamedType, UnionType, namedType, unionType } from "./types";
import { baseTypeName } from "./typeNames";
import { normalizePropertyName } from "./propertyNames";

/** Resolve an ordinary extends clause in its declaring module before looking up local names. */
export function declaredBaseClass(
  statement: ClassStatement,
  declarations?: ReadonlyMap<string, ClassStatement | FunctionStatement>,
  classBases?: ReadonlyMap<Identifier, ClassStatement>
): ClassStatement | undefined {
  const base = statement.extendsType;
  if (!base || statement.extendsArguments) return undefined;
  const parent = classBases?.get(base) ?? declarations?.get(baseTypeName(base.name));
  return parent instanceof ClassStatement ? parent : undefined;
}

export function enclosingMethodName(scope: Scope): string | null {
  let current: Scope | undefined = scope;
  while (current) {
    if (current.node instanceof ClassMethodMember) {
      return (current.node as ClassMethodMember).name.name;
    }
    current = current.parent;
  }
  return null;
}

export function enclosingClassName(scope: Scope): string | null {
  let current: Scope | undefined = scope;
  while (current) {
    if (current.node instanceof ClassStatement) {
      return (current.node as ClassStatement).name.name;
    }
    current = current.parent;
  }
  return null;
}

/** Returns the declared name of a statement, or null if it has none. */
export function declarationMemberName(statement: Statement): string | null {
  if (statement instanceof FunctionStatement) {
    const name = statement.name;
    if (!name) return null;
    return name.name;
  }
  if (statement instanceof VarStatement) {
    const v = statement as VarStatement;
    const ids: Identifier[] = [];
    if (v.declarations?.length) {
      for (const declaration of v.declarations) ids.push(...bindingIdentifiers(declaration.name));
    } else {
      ids.push(...bindingIdentifiers(v.name));
    }
    return ids.length > 0 ? ids[0]!.name : null;
  }
  if (statement instanceof ClassStatement) return (statement as ClassStatement).name.name;
  if (statement instanceof EnumStatement) return (statement as EnumStatement).name.name;
  if (statement instanceof NamespaceStatement) {
    const names = statement.names;
    if (!names) return null;
    const name = names[0];
    if (!name) return null;
    return name.name;
  }
  if (statement instanceof InterfaceStatement) return (statement as InterfaceStatement).name.name;
  return null;
}

export function addResolvedMemberType(
  members: Map<string, AnalysisType>,
  memberName: string,
  memberType: AnalysisType
): void {
  memberName = normalizePropertyName(memberName);
  const existing = members.get(memberName);
  if (!existing) {
    members.set(memberName, memberType);
    return;
  }
  if ((existing instanceof FunctionType || existing instanceof UnionType) && memberType instanceof FunctionType) {
    const existingMembers: AnalysisType[] = [];
    if (existing instanceof UnionType) existingMembers.push(...existing.types);
    else existingMembers.push(existing);
    const callableMembers: FunctionType[] = [];
    for (const type of existingMembers) {
      if (type instanceof FunctionType) callableMembers.push(type);
    }
    if (callableMembers.length === existingMembers.length) {
      const mergedMembers: AnalysisType[] = [];
      for (const callableMember of callableMembers) mergedMembers.push(callableMember);
      mergedMembers.push(memberType);
      members.set(memberName, unionType(mergedMembers));
      return;
    }
  }
  if (existing instanceof FunctionType && memberType instanceof FunctionType) {
    members.set(memberName, unionType([existing, memberType]));
    return;
  }
  members.set(memberName, memberType);
}

export function classTypeArguments(classStatement: ClassStatement): NamedType[] {
  const result: NamedType[] = [];
  for (const typeParameter of classStatement.typeParameters ?? []) {
    result.push(namedType(typeParameter.name.name));
  }
  return result;
}

export function findOwnClassMemberNameNode(
  classStatement: ClassStatement,
  memberName: string
): Identifier | null {
  for (const parameter of classStatement.primaryConstructorParameters ?? []) {
    if (bindingNameText(parameter.name) === memberName) {
      return parameter.name;
    }
  }
  for (const member of classStatement.members) {
    if (!member.isStatic && member.name.name === memberName) {
      return member.name;
    }
  }
  return null;
}

export function sameImportedNominal(checker: TypeChecker, left: string, right: string): boolean {
  if (!checker.importedBindingNames.has(left) && !checker.importedBindingNames.has(right)) return false;
  const declaration = checker.classStatementsByName.get(left) ?? checker.enumStatementsByName.get(left);
  return !!declaration && declaration === (checker.classStatementsByName.get(right) ?? checker.enumStatementsByName.get(right));
}
