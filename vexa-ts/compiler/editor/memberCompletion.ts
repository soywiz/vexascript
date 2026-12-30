/**
 * Member-access completion strategy: receiver detection and receiver-type
 * recovery around the cursor, cross-file class/interface/enum/type-alias
 * member item builders, extension-member completion, and namespace member
 * completion. Orchestrated by createCompletionItemsForPosition in
 * completion.ts.
 */
import { createClassResolverCache, resolveClassStatementAcrossFiles } from "./classResolver";
import type { ClassMemberAccessKind, ClassResolverCache, ClassResolverOptions } from "./classResolver";
import { isNullishType } from "compiler/analysis/typeClassifiers";
import { FunctionType, UnionType, typeToString } from "compiler/analysis/types";
import { classResolverOptionsFromCompletionOptions, CompletionItemKind, matchesCompletionPrefix } from "./completionModel";
import type { CompletionRequestOptions } from "./completionModel";
import { Analysis } from "compiler/analysis/Analysis";
import { baseTypeName, boxedPrimitiveTypeName } from "compiler/analysis/typeNames";
import type { Program } from "compiler/syntax/ast";
import type { CompletionItem } from "vscode-languageserver/node.js";
export {
  buildExtensionMemberCompletionItems,
  collectAvailableExtensionMembers,
  resolveExtensionMemberTypeName
} from "./memberCompletionExtensionMembers";
export {
  buildClassMemberCompletionItems,
  buildEnumMemberCompletionItems,
  buildInterfaceMemberCompletionItems,
  memberSortGroup,
  operatorSymbolFromMemberName
} from "./memberCompletionItemBuilders";
export {
  buildRecoveredMemberAccessCompletions,
  collectAmbientInterfaceCompletionMembers,
  recoverSourceForMemberAccessCompletion
} from "./memberCompletionRecovery";
export {
  buildNonClassMemberCompletionItems,
  resolveInterfaceCompletionMembers
} from "./memberCompletionTypeMembers";
import { parseMemberAccessTarget } from "./memberCompletionParsing";
import { buildClassMemberCompletionItems, declaredClassLabels, intersectionCompletionLabels, unionCompletionLabel } from "./memberCompletionItemBuilders";
import { buildRecoveredMemberAccessCompletions } from "./memberCompletionRecovery";
import { buildNonClassMemberCompletionItems } from "./memberCompletionTypeMembers";
import {
  arrayTypeNameToArrayAlias,
  completionReceiverTypeName,
  receiverFromContainingMemberAccess
} from "./memberCompletionTypeNames";
import { buildExtensionMemberCompletionItems, resolveExtensionMemberTypeName } from "./memberCompletionExtensionMembers";
import { buildTargetPathMemberAccessCompletions } from "./memberCompletionTargetPaths";
import { buildAnalyzedReceiverMemberAccessCompletions } from "./memberCompletionAnalyzedReceiver";

export async function buildMemberCompletionItemsForType(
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
  accessKind: ClassMemberAccessKind = "instance"
): Promise<CompletionItem[]> {
  // Array types (`T[]`) resolve their members from the declared `class Array<T>`.
  const receiver = accessKind === "instance" && analysis.recordCompletionMembers
    ? receiverFromContainingMemberAccess(analysis, line, prefixEndCharacter)
    : undefined;
  // Projecting a property shared by the branches can yield the same
  // class several times. Resolve that class once with its usual ordering.
  const branches = receiver?.type instanceof UnionType
    ? new Set(receiver.type.types.filter((branch) => !isNullishType(branch)).map((branch) => typeToString(branch)))
    : undefined;
  if (branches?.size === 1) className = [...branches][0]!;
  const receiverName = completionReceiverTypeName(className);
  const narrowedClassName = boxedPrimitiveTypeName(receiverName);
  const resolvedClassName = arrayTypeNameToArrayAlias(narrowedClassName) ?? narrowedClassName;
  const unionMembers = branches && branches.size > 1 && receiver
    ? analysis.recordCompletionMembers?.(receiver.type)
    : undefined;
  // A workspace scan can find an unrelated class that masks an in-scope
  // interface, including one supplied by ambient declarations.
  const baseName = baseTypeName(resolvedClassName);
  const knownInterface = accessKind === "instance" && analysis.isInterfaceOnly?.(baseName);
  const classStatement = !unionMembers && !knownInterface && narrowedClassName === className
    ? (await resolveClassStatementAcrossFiles(
        ast,
        baseName,
        resolverOptions,
        resolverCache
      ))?.classStatement
    : undefined;
  const extensionItems = accessKind === "static"
    ? []
    : await buildExtensionMemberCompletionItems(ast, branches && branches.size > 1 ? className : receiverName, prefix, options, analysis);
  const classItems: CompletionItem[] = unionMembers ? [] : classStatement
    ? await buildClassMemberCompletionItems(
        classStatement,
        resolvedClassName,
        prefix,
        analysis,
        {
          line,
          dotCharacter,
          prefixEndCharacter
        },
        {
          ast,
          options: resolverOptions,
          cache: resolverCache
        },
        accessKind
      )
    : await buildNonClassMemberCompletionItems(
        ast,
        resolvedClassName,
        prefix,
        options,
        knownInterface ? { ...resolverOptions, sourceRoots: [] } : resolverOptions,
        resolverCache,
        { line, dotCharacter, prefixEndCharacter }
      );
  if (!classStatement && receiver && analysis.recordCompletionMembers) {
    const members = unionMembers ?? analysis.recordCompletionMembers(receiver.type);
    if (members) {
      const declared = members.isUnion && branches
        ? [...branches].map((branch) => declaredClassLabels(branch, analysis, members.properties))
        : [];
      const intersection = !members.isUnion && members.alias && members.branches.length
        ? intersectionCompletionLabels(members.alias, resolvedClassName, analysis, members.branches)
        : undefined;
      const existing = new Set(classItems.map((item) => item.label));
      for (const [name, type] of members.properties) {
        if (existing.has(name) || name === "constructor" || name.startsWith("[") || !matchesCompletionPrefix(name, prefix)) continue;
        const method = type instanceof FunctionType
          || (type instanceof UnionType && type.types.every((branch) => branch instanceof FunctionType));
        const label = members.isUnion
          ? unionCompletionLabel(name, declared, members.branches, method, type)
          : intersection?.get(name) ?? typeToString(type);
        classItems.push({
          label: name,
          kind: method ? CompletionItemKind.Method : CompletionItemKind.Field,
          detail: `${members.isUnion ? "Class" : "Type alias"} ${method ? "method" : "property"}: ${label}`,
          sortText: `2-${name}`
        });
      }
    }
  }
  // An in-scope extension member shadows the class member of the same name (the
  // type checker resolves the extension), so drop the shadowed class item. This
  // keeps completion consistent with hover/definition/diagnostics, which all
  // prefer the extension. When no extension is in scope there is nothing to drop.
  const extensionLabels = new Set(extensionItems.map((item) => item.label));
  return [
    ...extensionItems,
    ...classItems.filter((item) => !extensionLabels.has(item.label))
  ];
}

export async function buildMemberAccessCompletions(
  ast: Program,
  analysis: Analysis,
  line: number,
  character: number,
  options: CompletionRequestOptions,
  allowRecovery = true
): Promise<CompletionItem[] | null> {
  const resolverOptions = classResolverOptionsFromCompletionOptions(options);
  const resolverCache = options.classResolverCache ?? createClassResolverCache();

  const target = parseMemberAccessTarget(options.text, line, character);
  if (target) {
    const targetResult = await buildTargetPathMemberAccessCompletions(
      ast,
      analysis,
      target,
      line,
      character,
      options,
      resolverOptions,
      resolverCache,
      resolveExtensionMemberTypeName,
      buildMemberCompletionItemsForType
    );
    if (targetResult) {
      if (targetResult.items.length > 0 || !allowRecovery || !targetResult.shouldRecoverOnEmpty) {
        return targetResult.items;
      }
      return (await buildRecoveredMemberAccessCompletions(
        line,
        character,
        options,
        async ({
          ast,
          analysis,
          className,
          prefix,
          line,
          dotCharacter,
          character,
          options,
          resolverOptions,
          resolverCache
        }) => buildMemberCompletionItemsForType(
          ast,
          analysis,
          className,
          prefix,
          line,
          dotCharacter,
          character,
          options,
          resolverOptions,
          resolverCache
        ),
        buildMemberAccessCompletions
      )) ?? [];
    } 
  }

  // The receiver is a complex expression (such as a call like `fetch(...)`) or
  // identifier-based resolution failed. Resolve its type from the analyzed
  // expression types, which already reflect sync-function auto-await
  // (`Promise<T>` is observed as `T`).
  const analyzedReceiverResult = await buildAnalyzedReceiverMemberAccessCompletions(
    ast,
    analysis,
    line,
    character,
    options,
    resolverOptions,
    resolverCache,
    (ast, analysis, name, prefix, line, dot, end, options, resolverOptions, cache) =>
      buildMemberCompletionItemsForType(ast, analysis, name, prefix, line, dot, end, options, resolverOptions, cache, "instance")
  );
  if (analyzedReceiverResult.items.length > 0) {
    return analyzedReceiverResult.items;
  }

  if (!target && !analyzedReceiverResult.foundDot) {
    return null;
  }
  if (!allowRecovery) {
    return null;
  }
  const recoveredItems = await buildRecoveredMemberAccessCompletions(
    line,
    character,
    options,
    async ({
      ast,
      analysis,
      className,
      prefix,
      line,
      dotCharacter,
      character,
      options,
      resolverOptions,
      resolverCache
    }) => buildMemberCompletionItemsForType(
      ast,
      analysis,
      className,
      prefix,
      line,
      dotCharacter,
      character,
      options,
      resolverOptions,
      resolverCache
    ),
    buildMemberAccessCompletions
  );
  const isComplexValueReceiver = !target && analyzedReceiverResult.foundDot;
  return recoveredItems ?? (
    analyzedReceiverResult.hasKnownReceiverType || isComplexValueReceiver
      ? []
      : null
  );
}
