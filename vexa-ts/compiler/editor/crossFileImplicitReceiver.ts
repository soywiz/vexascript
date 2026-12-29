import { ClassStatement, ExportStatement, FunctionStatement, InterfaceStatement, nodeStartOffset, VarStatement } from "compiler/syntax/ast";
import type { Node, Program } from "compiler/syntax/ast";
import { walkAst } from "compiler/syntax/traversal";
import { NamedType, BuiltinType, ArrayType, TupleType } from "compiler/analysis/types";
import type { ReceiverLambdaInfo } from "compiler/analysis/model";
import { boxedPrimitiveTypeName } from "compiler/analysis/typeNames";

import type { Location } from "vscode-languageserver/node.js";
import {
  createClassResolverCache,
  resolveClassMemberDeclaration,
  resolveInterfaceMemberDeclaration
} from "./classResolver";
import {
  preferVirtualRuntimeDeclarationFilePath,
  type ResolveContext
} from "./crossFileContext";
import {
  classMemberDeclarationRangeByName,
  fallbackInterfaceMemberRangeInFile,
  resolveTypeDefinitionAcrossFiles
} from "./crossFileTypeResolution";
import { pathToUri } from "./importFixes";
import { nodeRange } from "./ranges";
import {
  resolveInScopeExtensionMemberDeclarationAcrossFiles,
  resolveNodeModulesMemberDefinition
} from "./crossFileMemberDefinitionSources";

export function findEnclosingReceiverTypeName(
  ast: Program,
  line: number,
  character: number,
  receiverLambdas: ReadonlyMap<Node, ReceiverLambdaInfo> = new Map()
): string | null {
  let nearestReceiver: { name: string; width: number } | null = null;
  for (const [node, info] of receiverLambdas) {
    const range = nodeRange(node);
    if (!range) continue;
    const afterStart = line > range.start.line ||
      (line === range.start.line && character >= range.start.character);
    const beforeEnd = line < range.end.line ||
      (line === range.end.line && character <= range.end.character);
    if (!afterStart || !beforeEnd) continue;
    const name = info.receiverType instanceof NamedType ||
      info.receiverType instanceof BuiltinType
      ? info.receiverType.name
      : info.receiverType instanceof ArrayType || info.receiverType instanceof TupleType
        ? "Array"
        : null;
    if (!name) continue;
    const width = (node.lastToken?.range.end.offset ?? Number.MAX_SAFE_INTEGER) -
      (nodeStartOffset(node) ?? 0);
    if (!nearestReceiver || width < nearestReceiver.width) {
      nearestReceiver = { name, width };
    }
  }
  if (nearestReceiver) return nearestReceiver.name;

  for (const statement of ast.body) {
    let candidate: (FunctionStatement | VarStatement) | null = null;
    if (statement instanceof FunctionStatement || statement instanceof VarStatement) {
      candidate = statement as FunctionStatement | VarStatement;
    } else if (statement instanceof ExportStatement) {
      const decl = (statement as ExportStatement).declaration;
      if (decl && (decl instanceof FunctionStatement || decl instanceof VarStatement)) {
        candidate = decl as FunctionStatement | VarStatement;
      }
    }
    if (!candidate?.receiverType) {
      continue;
    }
    const range = nodeRange(candidate);
    if (!range) {
      continue;
    }
    const { start, end } = range;
    const afterStart =
      line > start.line || (line === start.line && character >= start.character);
    const beforeEnd =
      line < end.line || (line === end.line && character <= end.character);
    if (afterStart && beforeEnd) {
      return candidate.receiverType.name;
    }
  }

  let nearestClass: { name: string; width: number } | null = null;
  walkAst(ast, (node) => {
    if (!(node instanceof ClassStatement)) {
      return;
    }
    const range = nodeRange(node);
    if (!range) {
      return;
    }
    const afterStart = line > range.start.line ||
      (line === range.start.line && character >= range.start.character);
    const beforeEnd = line < range.end.line ||
      (line === range.end.line && character <= range.end.character);
    if (!afterStart || !beforeEnd) {
      return;
    }
    const width = (node.lastToken?.range.end.offset ?? Number.MAX_SAFE_INTEGER) -
      (nodeStartOffset(node) ?? 0);
    if (!nearestClass || width < nearestClass.width) {
      nearestClass = { name: node.name.name, width };
    }
  });
  return (nearestClass as { name: string; width: number } | null)?.name ?? null;
}

export async function resolveImplicitReceiverMemberDefinition(
  context: ResolveContext
): Promise<Location | null> {
  if (!context.session.ast || !context.session.analysis) {
    return null;
  }

  const symbolAt = context.session.analysis.getSymbolAt(context.line, context.character);
  if (!symbolAt || symbolAt.symbol.implicitReceiver !== true || symbolAt.symbol.implicitReceiverClassName) {
    return null;
  }

  const receiverTypeName = findEnclosingReceiverTypeName(
    context.session.ast,
    context.line,
    context.character,
    context.session.analysis.getReceiverLambdas()
  );
  if (!receiverTypeName) {
    return null;
  }

  const memberName = symbolAt.symbol.name;
  if (symbolAt.symbol.implicitReceiverExtensionReceiver) {
    const extensionDeclaration = await resolveInScopeExtensionMemberDeclarationAcrossFiles(
      context,
      symbolAt.symbol.implicitReceiverExtensionReceiver,
      memberName
    );
    if (extensionDeclaration) {
      const range = nodeRange(extensionDeclaration.declaration.name);
      if (range) {
        return { uri: pathToUri(extensionDeclaration.filePath), range };
      }
    }
  }
  const resolvedReceiverTypeName = boxedPrimitiveTypeName(receiverTypeName);
  const classResolution = await resolveTypeDefinitionAcrossFiles(context, resolvedReceiverTypeName);
  if (!classResolution) {
    return null;
  }

  const resolverContext = {
    ast: context.session.ast,
    options: {
      uri: context.uri,
      sourceRoots: context.sourceRoots,
      ...(context.getSessionForFilePath ? { getSessionForFilePath: context.getSessionForFilePath } : {})
    },
    analysis: context.session.analysis,
    cache: createClassResolverCache()
  };

  const classMemberDeclaration = classResolution.declaration instanceof ClassStatement
    ? await resolveClassMemberDeclaration(
      { classStatement: classResolution.declaration, filePath: classResolution.filePath },
      memberName,
      resolvedReceiverTypeName,
      resolverContext
    )
    : null;

  const interfaceMemberDeclaration = classResolution.declaration instanceof InterfaceStatement
    ? await resolveInterfaceMemberDeclaration(
      { interfaceStatement: classResolution.declaration, filePath: classResolution.filePath },
      memberName,
      resolvedReceiverTypeName,
      resolverContext
    )
    : null;

  const memberOwner = classMemberDeclaration?.declaration
    ?? interfaceMemberDeclaration?.declaration
    ?? classResolution.declaration;
  const memberFilePath = await preferVirtualRuntimeDeclarationFilePath(
    classMemberDeclaration?.filePath
      ?? interfaceMemberDeclaration?.filePath
      ?? classResolution.filePath,
    context
  );

  const selected = context.session.analysis.getSelectedCallResolutionAt(context.line, context.character);
  const range = classMemberDeclarationRangeByName(memberOwner, memberName, selected?.overloadIndex)
    ?? (
      memberOwner instanceof InterfaceStatement
        ? await fallbackInterfaceMemberRangeInFile(context, memberFilePath, memberOwner.name.name, memberName)
        : null
    );

  if (range) {
    return { uri: pathToUri(memberFilePath), range };
  }
  return resolveNodeModulesMemberDefinition(
    context,
    resolvedReceiverTypeName,
    memberName
  );
}
