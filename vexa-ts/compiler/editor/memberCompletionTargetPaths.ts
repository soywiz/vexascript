import { EnumStatement } from "compiler/syntax/ast";
import type { Program } from "compiler/syntax/ast";
import type { Analysis } from "compiler/analysis/Analysis";

import { fileURLToPath } from "compiler/utils/path";
import type { ClassMemberAccessKind, ClassResolverCache, ClassResolverOptions } from "./classResolver";
import type { CompletionRequestOptions, MemberAccessTarget } from "./completionModel";
import { findImportBindingByLocalName } from "./crossFileContext";
import { resolveTopLevelDeclarationAcrossFiles } from "./declarationResolver";
import {
  buildNamespaceMemberCompletionItems,
  findPackageNamespaceReexport,
  findNamespaceByPath,
  findNodeModuleNamespaceForTypeName
} from "./memberCompletionNamespaces";
import { resolveTypeNameFromPath } from "./memberCompletionPathTypes";
import type { CompletionItem } from "vscode-languageserver/node.js";

export interface TargetPathCompletionResult {
  items: CompletionItem[];
  shouldRecoverOnEmpty: boolean;
}

export async function buildTargetPathMemberAccessCompletions(
  ast: Program,
  analysis: Analysis,
  target: MemberAccessTarget,
  line: number,
  character: number,
  options: CompletionRequestOptions,
  resolverOptions: ClassResolverOptions,
  resolverCache: ClassResolverCache,
  resolveExtensionMemberTypeName: (
    ast: Program,
    objectTypeName: string,
    memberName: string,
    options: ClassResolverOptions,
    analysis?: Analysis | null
  ) => Promise<string | null>,
  buildMemberCompletionItemsForType: (
    ast: Program,
    analysis: Analysis,
    className: string,
    prefix: string,
    line: number,
    dotCharacter: number,
    prefixEndCharacter: number,
    options: CompletionRequestOptions,
    resolverOptions: ClassResolverOptions,
    resolverCache: ClassResolverCache,
    accessKind?: ClassMemberAccessKind
  ) => Promise<CompletionItem[]>
): Promise<TargetPathCompletionResult | null> {
  const pathSegments = target.objectPath.split(".");

  const root = analysis.getSymbolAt(line, target.objectStartCharacter)?.symbol;
  const binding = pathSegments[0] && root?.kind !== "parameter"
    ? findImportBindingByLocalName(ast.body, pathSegments[0])
    : null;
  // Imported enums may be bound as variables. A local value, however, shadows
  // any enum or namespace with the same spelling, including workspace exports.
  const localValue = root && root.name === pathSegments[0] &&
    (root.kind === "parameter" || (root.kind === "variable" && root.node !== binding?.localNode));

  if (!localValue && pathSegments.length > 1 && pathSegments[0]) {
    const firstSegmentEnum = (await resolveTopLevelDeclarationAcrossFiles({
      ast,
      name: pathSegments[0],
      currentFilePath: options.uri ? fileURLToPath(options.uri) : null,
      predicate: (statement): statement is EnumStatement => statement instanceof EnumStatement,
      includeRuntime: true,
      sourceRoots: resolverOptions.sourceRoots ?? [],
      ...(resolverOptions.vfs ? { vfs: resolverOptions.vfs } : {}),
      ...(resolverOptions.getSessionForFilePath
        ? { getSessionForFilePath: resolverOptions.getSessionForFilePath }
        : {})
    }))?.declaration;
    if (firstSegmentEnum) {
      return {
        items: [],
        shouldRecoverOnEmpty: false
      };
    }
  }

  const importerFilePath = options.uri ? fileURLToPath(options.uri) : null;
  if (importerFilePath && pathSegments.length === 1 && binding?.kind === "named" &&
      root?.node === binding.localNode && !binding.from.startsWith(".")) {
    const namespace = await findPackageNamespaceReexport(importerFilePath, binding.from, binding.importedName, options);
    if (namespace) {
      return {
        items: buildNamespaceMemberCompletionItems(namespace, target.prefix),
        shouldRecoverOnEmpty: false
      };
    }
  }
  const namespaceStatement = localValue ? null :
    findNamespaceByPath(ast, pathSegments) ??
    (importerFilePath && pathSegments.length === 1 && pathSegments[0]
      ? await findNodeModuleNamespaceForTypeName(ast, pathSegments[0], importerFilePath, options)
      : null);
  if (namespaceStatement) {
    return {
      items: buildNamespaceMemberCompletionItems(namespaceStatement, target.prefix),
      shouldRecoverOnEmpty: false
    };
  }

  const className = await resolveTypeNameFromPath(
    ast,
    analysis,
    pathSegments,
    line,
    target.objectStartCharacter,
    resolverOptions,
    resolverCache,
    resolveExtensionMemberTypeName
  );
  if (!className) {
    return null;
  }

  const rootSymbol = pathSegments.length === 1
    ? root
      ?? analysis.getVisibleSymbolsAt(line, target.objectStartCharacter)
        .find((symbol) => symbol.name === pathSegments[0])
    : null;
  const accessKind: ClassMemberAccessKind = rootSymbol?.kind === "class" ? "static" : "instance";

  return {
    items: await buildMemberCompletionItemsForType(
      ast,
      analysis,
      className,
      target.prefix,
      line,
      target.memberAccessStartCharacter,
      character,
      options,
      resolverOptions,
      resolverCache,
      accessKind
    ),
    shouldRecoverOnEmpty: accessKind !== "static"
  };
}
