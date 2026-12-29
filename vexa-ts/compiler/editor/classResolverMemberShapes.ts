import { ClassFieldMember, InterfacePropertyMember, ReturnStatement } from "compiler/syntax/ast";
import type { ClassMethodMember, ClassPrimaryConstructorParameter, ClassStatement, FunctionParameter, InterfaceMethodMember, InterfaceStatement } from "compiler/syntax/ast";
import { bindingNameText } from "compiler/syntax/bindingPatterns";

import type { Analysis } from "compiler/analysis/Analysis";
import { substituteTypeNameText } from "compiler/analysis/typeNames";
import { readDocumentationInfoFromNamedNode, readDocumentationInfoFromParameterLike } from "./documentation";
import { formatFunctionTypeLabel } from "./functionTypeDisplay";
import { typeNameFromAnalysisType } from "./classResolverTypeNames";
import type {
  ResolveClassMemberContext,
  ResolvedClassMember,
  ResolvedFunctionSignature,
  ResolvedParameter
} from "./classResolver";

type ClassPropertyParameter = FunctionParameter | ClassPrimaryConstructorParameter;

function documentationFields(documentation: { text: string; deprecated: boolean } | undefined): { documentation: string; deprecated?: true } | {} {
  if (!documentation) {
    return {};
  }
  return {
    documentation: documentation.text,
    ...(documentation.deprecated ? { deprecated: true as const } : {})
  };
}

function resolvedMethod(
  className: string,
  member: ClassMethodMember | InterfaceMethodMember,
  substitutions: Map<string, string>
): { member: ResolvedClassMember; signature: ResolvedFunctionSignature } {
  // A method's own type parameters shadow those of its receiver.
  if (member.typeParameters?.length) {
    substitutions = new Map(substitutions);
    for (const parameter of member.typeParameters) substitutions.delete(parameter.name.name);
  }
  const parameters: ResolvedParameter[] = member.parameters.map((parameter) => ({
    name: bindingNameText(parameter.name),
    typeName: substituteTypeNameText(parameter.typeAnnotation?.name ?? "unknown", substitutions),
    optional: parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
    rest: parameter.rest === true
  }));
  const typeParameters = member.typeParameters?.map((parameter) => {
    let label = (parameter.isConst ? "const " : "") + parameter.name.name;
    if (parameter.constraint) label += " extends " + substituteTypeNameText(parameter.constraint.name, substitutions);
    if (parameter.defaultType) label += " = " + substituteTypeNameText(parameter.defaultType.name, substitutions);
    return label;
  });
  const docs = documentationFields(readDocumentationInfoFromNamedNode(member));
  const signature = {
    name: member.name.name,
    parameters,
    ...(typeParameters?.length ? { typeParameters } : {}),
    returnTypeName: substituteTypeNameText(member.returnType?.name ?? "void", substitutions),
    ...docs
  };
  return {
    member: {
      className,
      memberName: signature.name,
      kind: "method",
      typeName: formatFunctionTypeLabel(parameters, signature.returnTypeName, typeParameters),
      signature,
      ...docs
    },
    signature
  };
}

export function resolveClassOwnMember(
  classStatement: ClassStatement,
  memberName: string,
  substitutions: Map<string, string>,
  classPropertyParameters: (classStatement: ClassStatement) => ClassPropertyParameter[],
  context?: Pick<ResolveClassMemberContext, "accessKind" | "analysis">
): ResolvedClassMember | null {
  if (memberName === "constructor") {
    return {
      className: classStatement.name.name,
      memberName,
      kind: "field",
      typeName: "Function"
    };
  }
  if (context?.accessKind !== "static") {
    for (const parameter of classPropertyParameters(classStatement)) {
      if (bindingNameText(parameter.name) !== memberName) {
        continue;
      }
      const typeName = substituteTypeNameText(parameter.typeAnnotation?.name ?? "unknown", substitutions);
      const documentation = readDocumentationInfoFromParameterLike(parameter);
      const result: ResolvedClassMember = {
        className: classStatement.name.name,
        memberName,
        kind: "field",
        typeName,
        ...documentationFields(documentation)
      };
      return result;
    }
  }

  const analysis: Analysis | undefined = context?.analysis;
  let method: ResolvedClassMember | undefined;
  const expressionTypes = analysis ? analysis.getExpressionTypes() : undefined;
  for (const member of classStatement.members) {
    if (member.name.name !== memberName) {
      continue;
    }
    if (context?.accessKind) {
      if (member.name.name === "constructor") {
        continue;
      }
      if ((member.isStatic === true) !== (context.accessKind === "static")) {
        continue;
      }
    }
    if (member instanceof ClassFieldMember) {
      const inferredTypeName = !member.typeAnnotation && member.initializer && expressionTypes
        ? typeNameFromAnalysisType(expressionTypes.get(member.initializer))
        : null;
      const documentation = readDocumentationInfoFromNamedNode(member);
      const result: ResolvedClassMember = {
        className: classStatement.name.name,
        memberName,
        kind: "field",
        typeName: substituteTypeNameText(member.typeAnnotation?.name ?? inferredTypeName ?? "unknown", substitutions),
        ...documentationFields(documentation)
      };
      return result;
    }

    if (member.accessorKind === "get") {
      const getterStatement = member.body.body[0];
      const getterExpression = getterStatement instanceof ReturnStatement
        ? (getterStatement as ReturnStatement).expression
        : null;
      const inferredTypeName = !member.returnType && getterExpression && expressionTypes
        ? typeNameFromAnalysisType(expressionTypes.get(getterExpression))
        : null;
      const documentation = readDocumentationInfoFromNamedNode(member);
      const result: ResolvedClassMember = {
        className: classStatement.name.name,
        memberName,
        kind: "field",
        typeName: substituteTypeNameText(member.returnType?.name ?? inferredTypeName ?? "unknown", substitutions),
        ...documentationFields(documentation)
      };
      return result;
    }

    if (member.accessorKind === "set") {
      const documentation = readDocumentationInfoFromNamedNode(member);
      const result: ResolvedClassMember = {
        className: classStatement.name.name,
        memberName,
        kind: "field",
        typeName: substituteTypeNameText(member.parameters[0]?.typeAnnotation?.name ?? "unknown", substitutions),
        ...documentationFields(documentation)
      };
      return result;
    }

    const resolved = resolvedMethod(classStatement.name.name, member, substitutions);
    if (!classStatement.declared) return resolved.member;
    if (!method) {
      method = resolved.member;
    } else {
      (method.overloads ??= [method.signature!]).push(resolved.signature);
    }
  }

  return method ?? null;
}

export function classOwnMemberKind(
  classStatement: ClassStatement,
  memberName: string,
  classPropertyParameters: (classStatement: ClassStatement) => ClassPropertyParameter[]
): "field" | "method" | null {
  for (const parameter of classPropertyParameters(classStatement)) {
    if (bindingNameText(parameter.name) === memberName) {
      return "field";
    }
  }
  for (const member of classStatement.members) {
    if (member.name.name !== memberName) {
      continue;
    }
    return member instanceof ClassFieldMember || member.accessorKind ? "field" : "method";
  }
  return null;
}

export function resolveInterfaceOwnMember(
  interfaceStatement: InterfaceStatement,
  memberName: string,
  substitutions: Map<string, string>
): ResolvedClassMember | null {
  return resolveInterfaceOwnSignatures(interfaceStatement, memberName, substitutions)[0]?.member ?? null;
}

export function resolveInterfaceOwnSignatures(
  interfaceStatement: InterfaceStatement,
  memberName: string,
  substitutions: Map<string, string>
): Array<{ member: ResolvedClassMember; signature: ResolvedFunctionSignature }> {
  const results: Array<{ member: ResolvedClassMember; signature: ResolvedFunctionSignature }> = [];
  for (const member of interfaceStatement.members) {
    if (member.name.name !== memberName) {
      continue;
    }

    if (member instanceof InterfacePropertyMember) {
      const documentation = readDocumentationInfoFromNamedNode(member);
      const resolved: ResolvedClassMember = {
        className: interfaceStatement.name.name,
        memberName,
        kind: "field",
        typeName: substituteTypeNameText(member.typeAnnotation?.name ?? "unknown", substitutions),
        ...documentationFields(documentation)
      };
      const sig: ResolvedFunctionSignature = {
        name: memberName,
        parameters: [],
        returnTypeName: resolved.typeName
      };
      results.push({ member: resolved, signature: sig });
      return results;
    }

    results.push(resolvedMethod(interfaceStatement.name.name, member, substitutions));
  }

  return results;
}
