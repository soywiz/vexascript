/**
 * Member-access completion strategy: receiver detection and receiver-type
 * recovery around the cursor, cross-file class/interface/enum/type-alias
 * member item builders, extension-member completion, and namespace member
 * completion. Orchestrated by createCompletionItemsForPosition in
 * completion.ts.
 */
import { createClassResolverCache, resolveClassStatementAcrossFiles } from "./classResolver";
import type { ClassMemberAccessKind, ClassResolverCache, ClassResolverOptions } from "./classResolver";
import { FunctionType, typeToString, UnionType } from "compiler/analysis/types";
import { classResolverOptionsFromCompletionOptions, CompletionItemKind, matchesCompletionPrefix } from "./completionModel";
import type { CompletionRequestOptions } from "./completionModel";
import { Analysis } from "compiler/analysis/Analysis";
import { baseTypeName } from "compiler/analysis/typeNames";
import type { Program } from "compiler/ast/ast";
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
import { buildClassMemberCompletionItems } from "./memberCompletionItemBuilders";
import { buildRecoveredMemberAccessCompletions } from "./memberCompletionRecovery";
import { buildNonClassMemberCompletionItems } from "./memberCompletionTypeMembers";
import {
  arrayTypeNameToArrayAlias,
  boxedCompletionTypeName,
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
  const narrowedClassName = boxedCompletionTypeName(className);
  const resolvedClassName = arrayTypeNameToArrayAlias(narrowedClassName) ?? narrowedClassName;
  const classStatement = narrowedClassName === className
    ? (await resolveClassStatementAcrossFiles(
        ast,
        baseTypeName(resolvedClassName),
        resolverOptions,
        resolverCache
      ))?.classStatement
    : undefined;
  const extensionItems = accessKind === "static"
    ? []
    : await buildExtensionMemberCompletionItems(ast, className, prefix, options, analysis);
  const classItems = classStatement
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
        resolverOptions,
        resolverCache,
        { line, dotCharacter, prefixEndCharacter }
      );
  if (!classStatement && accessKind === "instance" && analysis.completionMembers) {
    const receiver = receiverFromContainingMemberAccess(analysis, line, prefixEndCharacter);
    const members = receiver && analysis.completionMembers(receiver.type);
    if (receiver && members) {
      const existing = new Set(classItems.map((item) => item.label));
      for (const [name, type] of members) {
        if (existing.has(name) || name === "constructor" || name.startsWith("[") || !matchesCompletionPrefix(name, prefix)) continue;
        classItems.push({
          label: name,
          kind: type instanceof FunctionType ? CompletionItemKind.Method : CompletionItemKind.Field,
          detail: `${receiver.type instanceof UnionType ? "Class" : "Type alias"} ${type instanceof FunctionType ? "method" : "property"}: ${typeToString(type)}`,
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
