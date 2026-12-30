import { ArrayType, NamedType, BuiltinType, FunctionType, isUnknownType } from "../analysis/types";
import { ClassStatement, Identifier, InterfaceStatement, isOptionalChain, NodeKind, VarStatement } from "compiler/syntax/ast";
import { boxedPrimitiveTypeName } from "compiler/analysis/typeNames";
import { formatCallType, typeToString } from "compiler/analysis/types";

import type { Hover } from "vscode-languageserver/node.js";
import { readDocumentationFromNamedNode } from "./documentation";
import {
  createClassResolverCache,
  resolveClassStatementAcrossFiles,
  resolveClassMember,
  resolveInterfaceStatementAcrossFiles,
  resolveInterfaceMember
} from "./classResolver";
import type { ResolveContext } from "./crossFileContext";
import {
  classMemberInfoByName,
  findClassMemberDeclarationAtPosition,
  findMemberExpressionAtPosition,
  localInterfaceProperty,
  parseObjectTypeMemberInfo,
  resolveAmbientTypeDefinitionOfKind,
  resolveTypeDefinitionAcrossFiles,
  type ClassMemberInfo,
  type TypeLikeDeclaration
} from "./crossFileTypeResolution";
import { resolveInScopeExtensionMemberDeclarationAcrossFiles } from "./crossFileMemberDefinitionSources";
import { nodeRange } from "./ranges";
import { createHover, createTypedHoverContents } from "./navigation";

export interface ResolveMemberHoverOptions {
  classResolverCache?: ReturnType<typeof createClassResolverCache>;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function instantiatedCallTypeLabel(typeLabel: string): string {
  const typeParameterPrefix = /^<([^>]*)>/.exec(typeLabel);
  if (!typeParameterPrefix) {
    return typeLabel;
  }
  const body = typeLabel.slice(typeParameterPrefix[0].length);
  const parameterNames = typeParameterPrefix[1]!
    .split(",")
    .map((parameter) => /^[A-Za-z_$][\w$]*/.exec(parameter.trim())?.[0])
    .filter((name): name is string => name !== undefined);
  return parameterNames.every((name) => !new RegExp(`\\b${escapeRegExp(name)}\\b`).test(body))
    ? body
    : typeLabel;
}

function referencesUnsubstitutedTypeParameter(
  typeLabel: string | null | undefined,
  declaration: TypeLikeDeclaration | null | undefined
): boolean {
  if (!typeLabel || !declaration?.typeParameters?.length) {
    return false;
  }
  return declaration.typeParameters.some((parameter) =>
    new RegExp(`\\b${escapeRegExp(parameter.name.name)}\\b`).test(typeLabel)
  );
}

export function createMemberHoverContents(
  member: ClassMemberInfo
): string {
  return `${member.memberName}: ${member.typeLabel}`;
}

function extensionDocumentationValue(extensionMember: Awaited<ReturnType<typeof resolveInScopeExtensionMemberDeclarationAcrossFiles>>): string | undefined {
  if (!extensionMember) {
    return undefined;
  }
  if (extensionMember.declaration instanceof VarStatement) {
    return extensionMember.declaration.name instanceof Identifier
      ? readDocumentationFromNamedNode({
        firstToken: extensionMember.declaration.firstToken,
        name: extensionMember.declaration.name
      })
      : readDocumentationFromNamedNode({
        firstToken: extensionMember.declaration.firstToken
      });
  }
  return readDocumentationFromNamedNode(extensionMember.declaration);
}

export async function resolveMemberHoverAcrossFiles(
  context: ResolveContext,
  options: ResolveMemberHoverOptions = {}
): Promise<Hover | null> {
  if (!context.session.ast || !context.session.analysis) {
    return null;
  }

  const declaration = findClassMemberDeclarationAtPosition(
    context.session.ast,
    context.line,
    context.character
  );
  if (declaration) {
    if (declaration.member.sourceKind === "method" &&
        context.session.analysis.getSymbolAt(context.line, context.character)?.symbol.kind === "method") {
      return createHover(context.session.analysis, context.line, context.character, context.session.ast);
    }
    return {
      contents: createTypedHoverContents(
        declaration.member.memberName,
        declaration.member.typeLabel
      ),
      range: declaration.member.range
    };
  }

  const memberExpression = findMemberExpressionAtPosition(
    context.session.ast,
    context.line,
    context.character
  );
  if (!memberExpression || !(memberExpression.property instanceof Identifier)) {
    return null;
  }

  const objectType = context.session.analysis.getExpressionType(memberExpression.object);
  if (!objectType) {
    return null;
  }

  const memberName = (memberExpression.property as Identifier).name;
  const inferredMemberType = context.session.analysis.getExpressionType(memberExpression);
  let inferredMemberTypeLabel = inferredMemberType ? typeToString(inferredMemberType) : null;
  // The inferred object label expands an optional key to a required
  // key with an undefined value. Preserve the declaration's spelling
  // when the inline shape has no generic substitutions to apply.
  const property = inferredMemberTypeLabel?.endsWith("?") ? localInterfaceProperty(context, memberExpression) : null;
  if (property && inferredMemberTypeLabel) {
    const annotation = property.field.typeAnnotation.name;
    if (!property.declaration.typeParameters?.length && annotation.startsWith("{") && annotation.endsWith("}")) {
      inferredMemberTypeLabel = annotation + "?";
    }
    // A direct read of an optional field includes undefined. Keep the
    // short optional suffix for a chain that can short-circuit.
    if (property.field.optional && !isOptionalChain(memberExpression)) {
      inferredMemberTypeLabel = inferredMemberTypeLabel.slice(0, -1) + " | undefined";
    }
  }
  const selectedCall = context.session.analysis.getSelectedCallResolutionAt(context.line, context.character);
  if (selectedCall) {
    inferredMemberTypeLabel = instantiatedCallTypeLabel(formatCallType(selectedCall.resolvedOverload));
  }
  const selectedCallReturnType = selectedCall
    ? context.session.analysis.getExpressionType(selectedCall.call)
    : null;
  if (
    inferredMemberType instanceof FunctionType
    && selectedCallReturnType
    && !isUnknownType(selectedCallReturnType)
    && inferredMemberTypeLabel
  ) {
    const returnSeparator = inferredMemberTypeLabel.lastIndexOf(" => ");
    if (returnSeparator >= 0) {
      inferredMemberTypeLabel = `${inferredMemberTypeLabel.slice(0, returnSeparator)} => ${typeToString(selectedCallReturnType)}`;
    }
  }
  const objectTypeLabel = typeToString(objectType);
  const structuralMember = parseObjectTypeMemberInfo(objectTypeLabel, memberName);
  const extensionReceiver = context.session.analysis.getImplicitReceiverExtensionIdentifiers().get(memberExpression.property);
  if (extensionReceiver && inferredMemberTypeLabel && inferredMemberTypeLabel !== "unknown") {
    const extension = await resolveInScopeExtensionMemberDeclarationAcrossFiles(context, extensionReceiver, memberName);
    const range = nodeRange(memberExpression.property) ?? nodeRange(memberExpression);
    return {
      contents: createTypedHoverContents(memberName, inferredMemberTypeLabel, extensionDocumentationValue(extension)),
      ...(range ? { range } : {})
    };
  }
  const resolvedClassName = objectType instanceof ArrayType
    ? "Array"
    : objectType instanceof NamedType || objectType instanceof BuiltinType
      ? boxedPrimitiveTypeName(objectType.name)
      : null;
  const objectTypeName = objectType instanceof ArrayType
    ? `Array<${typeToString(objectType.elementType)}>`
    : typeToString(objectType);
  const selectedMethod = selectedCall?.overload.methodOrigin?.declaration;
  const methodDocumentation = selectedMethod ? readDocumentationFromNamedNode(selectedMethod) : undefined;
  const primaryResolution = resolvedClassName
    ? await resolveTypeDefinitionAcrossFiles(context, resolvedClassName)
    : null;
  if (!primaryResolution) {
    if (
      !structuralMember &&
      (!inferredMemberTypeLabel || inferredMemberTypeLabel === "unknown")
    ) {
      return null;
    }
    const memberRange = nodeRange(memberExpression.property) ?? nodeRange(memberExpression);
    const typeLabel = structuralMember?.typeLabel ?? inferredMemberTypeLabel;
    return {
      contents: createTypedHoverContents(memberName, typeLabel!, methodDocumentation),
      ...(memberRange ? { range: memberRange } : {})
    };
  }

  const resolverCache = options.classResolverCache ?? createClassResolverCache();
  const resolverOptions = {
    uri: context.uri,
    sourceRoots: context.sourceRoots,
    ...(context.getSessionForFilePath
      ? { getSessionForFilePath: context.getSessionForFilePath }
      : {})
  };
  const resolverContext = {
    ast: context.session.ast,
    options: resolverOptions,
    analysis: context.session.analysis,
    cache: resolverCache
  };
  const fallbackClassResolution = primaryResolution.declaration instanceof ClassStatement || !resolvedClassName
    ? null
    : await resolveClassStatementAcrossFiles(
      context.session.ast,
      resolvedClassName,
      resolverOptions,
      resolverCache
    ) ?? await resolveAmbientTypeDefinitionOfKind(
      context,
      resolvedClassName,
      NodeKind.ClassStatement,
      primaryResolution.filePath
    ).then((resolved) => resolved?.declaration instanceof ClassStatement
      ? { classStatement: resolved.declaration, filePath: resolved.filePath }
      : null);
  const fallbackInterfaceResolution = primaryResolution.declaration instanceof InterfaceStatement || !resolvedClassName
    ? null
    : await resolveInterfaceStatementAcrossFiles(
      context.session.ast,
      resolvedClassName,
      resolverOptions,
      resolverCache
    ) ?? await resolveAmbientTypeDefinitionOfKind(
      context,
      resolvedClassName,
      NodeKind.InterfaceStatement,
      primaryResolution.filePath
    ).then((resolved) => resolved?.declaration instanceof InterfaceStatement
      ? { interfaceStatement: resolved.declaration, filePath: resolved.filePath }
      : null);

  const resolvedClassMember = primaryResolution.declaration instanceof ClassStatement
    ? await resolveClassMember(
      primaryResolution.declaration,
      memberName,
      objectTypeName,
      resolverContext
    )
    : fallbackClassResolution
      ? await resolveClassMember(
        fallbackClassResolution.classStatement,
        memberName,
        objectTypeName,
        resolverContext
      )
    : null;
  const resolvedInterfaceMember = primaryResolution.declaration instanceof InterfaceStatement
    ? await resolveInterfaceMember(
      primaryResolution.declaration,
      memberName,
      objectTypeName,
      resolverContext
    )
    : fallbackInterfaceResolution
      ? await resolveInterfaceMember(
        fallbackInterfaceResolution.interfaceStatement,
        memberName,
        objectTypeName,
        resolverContext
      )
    : null;
  const fallbackMember = classMemberInfoByName(primaryResolution.declaration, memberName)
    ?? (fallbackClassResolution
      ? classMemberInfoByName(fallbackClassResolution.classStatement, memberName)
      : null)
    ?? (fallbackInterfaceResolution
      ? classMemberInfoByName(fallbackInterfaceResolution.interfaceStatement, memberName)
      : null);
  const resolvedMember = resolvedClassMember ?? resolvedInterfaceMember;
  const memberRange = nodeRange(memberExpression.property) ?? nodeRange(memberExpression);
  if (
    !resolvedMember &&
    !fallbackMember &&
    !structuralMember &&
    (!inferredMemberTypeLabel || inferredMemberTypeLabel === "unknown")
  ) {
    return null;
  }

  const resolvedTypeLabel = resolvedMember?.typeName ?? null;
  const fallbackTypeLabel = fallbackMember?.typeLabel ?? null;
  const shouldPreferInferredType =
    inferredMemberTypeLabel !== null
    && inferredMemberTypeLabel !== "unknown"
    && (
      selectedCall !== null
      || property?.field.optional
      || referencesUnsubstitutedTypeParameter(resolvedTypeLabel, primaryResolution.declaration)
      || referencesUnsubstitutedTypeParameter(fallbackTypeLabel, fallbackClassResolution?.classStatement ?? fallbackInterfaceResolution?.interfaceStatement ?? null)
    );
  const typeLabel = shouldPreferInferredType
    ? inferredMemberTypeLabel!
    : resolvedTypeLabel ?? fallbackTypeLabel ?? structuralMember?.typeLabel ?? inferredMemberTypeLabel!;
  const documentation = methodDocumentation ?? resolvedMember?.documentation;
  return {
    contents: createTypedHoverContents(memberName, typeLabel, documentation),
    ...(memberRange ? { range: memberRange } : {})
  };
}
