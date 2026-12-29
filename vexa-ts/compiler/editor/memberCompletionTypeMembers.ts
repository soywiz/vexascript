import { EnumStatement, TypeAliasStatement } from "compiler/syntax/ast";
import type { Program } from "compiler/syntax/ast";
import { resolveInterfaceMember, resolveInterfaceMemberNames, resolveInterfaceStatementAcrossFiles } from "./classResolver";
import type { ClassResolverCache, ClassResolverOptions } from "./classResolver";
import { CompletionItemKind, type CompletionRequestOptions, type InterfaceCompletionMember } from "./completionModel";
import { resolveTopLevelDeclarationAcrossFiles } from "./declarationResolver";
import { baseTypeName } from "compiler/analysis/typeNames";

import { fileURLToPath } from "compiler/utils/path";
import type { CompletionItem } from "vscode-languageserver/node.js";
import {
  type MemberAccessEdit,
  buildEnumMemberCompletionItems,
  buildInterfaceMemberCompletionItems
} from "./memberCompletionItemBuilders";
import {
  parseObjectTypeTextMembers,
  parseTypeAliasObjectMembers
} from "./memberCompletionObjectMembers";
import { collectAmbientInterfaceCompletionMembers } from "./memberCompletionRecovery";

export async function resolveInterfaceCompletionMembers(
  ast: Program,
  resolvedClassName: string,
  resolverOptions: ClassResolverOptions,
  resolverCache: ClassResolverCache
): Promise<{
  interfaceMembers: InterfaceCompletionMember[];
  hasInterfaceStatement: boolean;
}> {
  const interfaceStatement = (await resolveInterfaceStatementAcrossFiles(
    ast,
    baseTypeName(resolvedClassName),
    resolverOptions,
    resolverCache
  ))?.interfaceStatement;
  const interfaceMembers: InterfaceCompletionMember[] = [];
  if (interfaceStatement) {
    const resolved = await Promise.all(
      (await resolveInterfaceMemberNames(
        interfaceStatement,
        resolvedClassName,
        {
          ast,
          options: resolverOptions,
          cache: resolverCache
        }
      )).map(async (memberName) => {
        const member = await resolveInterfaceMember(interfaceStatement, memberName, resolvedClassName, {
          ast,
          options: resolverOptions,
          cache: resolverCache
        });
        if (!member) {
          return null;
        }
        return {
          name: memberName,
          kind: member.kind === "field" ? CompletionItemKind.Field : CompletionItemKind.Method,
          detail: member.kind === "field"
            ? `Interface property: ${member.typeName}`
            : `Interface method: ${member.typeName}`
        };
      })
    );
    for (const member of resolved) {
      if (member !== null) interfaceMembers.push(member);
    }
  }
  return {
    interfaceMembers,
    hasInterfaceStatement: interfaceStatement !== null && interfaceStatement !== undefined
  };
}

export async function buildNonClassMemberCompletionItems(
  ast: Program,
  resolvedClassName: string,
  prefix: string,
  options: CompletionRequestOptions,
  resolverOptions: ClassResolverOptions,
  resolverCache: ClassResolverCache,
  memberAccessEdit?: MemberAccessEdit
): Promise<CompletionItem[]> {
  const enumStatement = (await resolveTopLevelDeclarationAcrossFiles({
    ast,
    name: baseTypeName(resolvedClassName),
    currentFilePath: options.uri ? fileURLToPath(options.uri) : null,
    externalDeclarations: resolverOptions.externalDeclarations,
    predicate: (statement): statement is EnumStatement => statement instanceof EnumStatement,
    includeRuntime: true,
    sourceRoots: resolverOptions.sourceRoots ?? [],
    ...(resolverOptions.vfs ? { vfs: resolverOptions.vfs } : {}),
    ...(resolverOptions.getSessionForFilePath
      ? { getSessionForFilePath: resolverOptions.getSessionForFilePath }
      : {})
  }))?.declaration;
  if (enumStatement) {
    return buildEnumMemberCompletionItems(enumStatement, prefix);
  }

  const { interfaceMembers, hasInterfaceStatement } = await resolveInterfaceCompletionMembers(
    ast,
    resolvedClassName,
    resolverOptions,
    resolverCache
  );
  if (hasInterfaceStatement) {
    return buildInterfaceMemberCompletionItems(prefix, interfaceMembers, memberAccessEdit, options.text);
  }

  const ambientInterfaceMembers = options.ambientDeclarations
    ? collectAmbientInterfaceCompletionMembers(options.ambientDeclarations, baseTypeName(resolvedClassName))
    : [];
  if (ambientInterfaceMembers.length > 0) {
    return buildInterfaceMemberCompletionItems(prefix, ambientInterfaceMembers, memberAccessEdit, options.text);
  }

  const typeAliasStatement = (await resolveTopLevelDeclarationAcrossFiles({
    ast,
    name: baseTypeName(resolvedClassName),
    currentFilePath: options.uri ? fileURLToPath(options.uri) : null,
    predicate: (statement): statement is TypeAliasStatement => statement instanceof TypeAliasStatement,
    includeRuntime: true,
    sourceRoots: resolverOptions.sourceRoots ?? [],
    ...(resolverOptions.vfs ? { vfs: resolverOptions.vfs } : {}),
    ...(resolverOptions.getSessionForFilePath
      ? { getSessionForFilePath: resolverOptions.getSessionForFilePath }
      : {})
  }))?.declaration;
  const typeAliasMembers = typeAliasStatement
    ? parseTypeAliasObjectMembers(typeAliasStatement, resolvedClassName)
    : [];
  if (typeAliasMembers.length > 0) {
    return buildInterfaceMemberCompletionItems(prefix, typeAliasMembers, memberAccessEdit, options.text);
  }

  const objectTypeMembers = parseObjectTypeTextMembers(resolvedClassName);
  if (objectTypeMembers.length > 0) {
    return buildInterfaceMemberCompletionItems(prefix, objectTypeMembers, memberAccessEdit, options.text);
  }

  return [];
}
