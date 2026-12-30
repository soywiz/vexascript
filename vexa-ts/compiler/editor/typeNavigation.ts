import { ClassStatement, Identifier, NodeKind } from "compiler/syntax/ast";
import type { TypeAliasStatement } from "compiler/syntax/ast";
import { typeToString } from "compiler/analysis/types";
import type { Hover, Location } from "vscode-languageserver/node.js";
import { pathToUri, uriToFilePath } from "./importFixes";
import { nodeRange } from "./ranges";
import { declarationRangeForName, findModuleReceiverImport, findImportForSymbolNode, findImportBindingByLocalName, type ResolveContext } from "./crossFileContext";
import { findTypeIdentifierAtPosition, resolveTypeDefinitionAcrossFiles } from "./crossFileTypeResolution";
import { resolveImportBindingDefinition, resolveExportedSymbolDefinition } from "./importPathNavigation";
import { createTypedHoverContents, createTypescriptHoverContents, createTypeAliasHoverContents, createTypeAliasHoverContentsFromDeclaration } from "./navigation";
import { findNodeModuleExportLocation, findNodeModuleMemberLocation, type NodeModuleMemberLocation } from "./nodeModulesTypings";

async function resolveImportedSymbolDefinitionLocation(
  context: ResolveContext,
  localName: string
): Promise<Location | null> {
  const origin = context.session.importedSymbols?.get(localName)?.declarationOrigin;
  if (!origin) {
    return null;
  }

  const canonicalDefinition = await resolveExportedSymbolDefinition(
    context,
    origin.filePath,
    origin.exportedName
  );
  if (canonicalDefinition) {
    return canonicalDefinition;
  }

  const range = declarationRangeForName(origin.statement, origin.exportedName) ?? nodeRange(origin.statement);
  if (!range) {
    return null;
  }

  return {
    uri: pathToUri(origin.filePath),
    range
  };
}

export async function resolveImportedBindingDefinitionFromSession(
  context: ResolveContext,
  character: number
): Promise<Location | null> {
  if (!context.session.analysis || !context.session.ast) {
    return null;
  }

  const symbolAt =
    context.session.analysis.getSymbolAt(context.line, character) ??
    context.session.analysis.getOperatorSymbolAt(context.line, character);
  if (!symbolAt) {
    return null;
  }

  const importBinding = findImportForSymbolNode(context.session.ast, symbolAt.symbol.node);
  if (!importBinding) {
    return null;
  }

  const currentFilePath = uriToFilePath(context.uri);
  const binding = findImportBindingByLocalName(context.session.ast.body, importBinding.localName);
  if (currentFilePath && binding) {
    const canonicalDefinition = await resolveImportBindingDefinition(context, currentFilePath, binding);
    if (canonicalDefinition) {
      return canonicalDefinition;
    }
  }
  return resolveImportedSymbolDefinitionLocation(context, importBinding.localName);
}

function splitImportTypeMemberName(typeName: string): { packageName: string; memberPath: string[] } | null {
  const match = /^import\("([^"]+)"\)\.([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)$/.exec(typeName);
  const packageName = match?.[1];
  const memberPath = match?.[2]?.split(".").filter(Boolean) ?? [];
  if (!packageName || memberPath.length === 0 || packageName.startsWith(".") || packageName.startsWith("/")) {
    return null;
  }
  return { packageName, memberPath };
}

function visibleSymbolForTypeIdentifier(context: ResolveContext, identifier: Identifier) {
  if (!context.session.analysis || identifier.name.includes(".")) {
    return null;
  }
  const range = nodeRange(identifier);
  if (!range) {
    return null;
  }
  return context.session.analysis
    .getVisibleSymbolsAt(range.start.line, range.start.character)
    .find((candidate) => candidate.name === identifier.name) ?? null;
}

async function resolveLocalTypeIdentifierDefinition(
  context: ResolveContext,
  identifier: Identifier
): Promise<Location | null> {
  const symbol = visibleSymbolForTypeIdentifier(context, identifier);
  if (symbol && context.session.ast) {
    const importBinding = findImportForSymbolNode(context.session.ast, symbol.node);
    const binding = importBinding
      ? findImportBindingByLocalName(context.session.ast.body, importBinding.localName)
      : null;
    const currentFilePath = uriToFilePath(context.uri);
    const importedDefinition = currentFilePath && binding
      ? await resolveImportBindingDefinition(context, currentFilePath, binding)
      : importBinding
        ? await resolveImportedSymbolDefinitionLocation(context, importBinding.localName)
        : null;
    if (importedDefinition) {
      return importedDefinition;
    }
  }
  const symbolRange = symbol ? nodeRange(symbol.node) : null;
  if (!symbolRange) {
    return null;
  }
  return {
    uri: context.uri,
    range: symbolRange
  };
}

function resolveLocalTypeIdentifierHover(context: ResolveContext, identifier: Identifier): Hover | null {
  const range = nodeRange(identifier);
  if (!range) {
    return null;
  }
  const symbol = visibleSymbolForTypeIdentifier(context, identifier);
  if (!symbol) {
    return null;
  }
  const typeLabel = symbol.valueType ?? (symbol.type ? typeToString(symbol.type) : "unknown");
  const typeAliasContents = createTypeAliasHoverContents(context.session.ast ?? undefined, identifier.name, typeLabel);
  if (typeAliasContents) {
    return {
      contents: typeAliasContents,
      range
    };
  }
  const importBinding = context.session.ast
    ? findImportForSymbolNode(context.session.ast, symbol.node)
    : null;
  const importedDeclaration = importBinding
    ? context.session.importedSymbols?.get(importBinding.localName)?.declarationOrigin?.statement
    : undefined;
  if (importedDeclaration?.kind === NodeKind.TypeAliasStatement) {
    return {
      contents: createTypeAliasHoverContentsFromDeclaration(
        importedDeclaration as TypeAliasStatement,
        identifier.name,
        typeLabel
      ),
      range
    };
  }
  return {
    contents: createTypedHoverContents(`${symbol.kind} ${symbol.name}`, typeLabel),
    range
  };
}

async function resolveNodeModuleLocation(
  context: ResolveContext,
  lookup: (currentFilePath: string) => Promise<NodeModuleMemberLocation | null>
): Promise<Location | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath) {
    return null;
  }
  const location = await lookup(currentFilePath);
  if (!location) {
    return null;
  }
  return {
    uri: pathToUri(location.typingsPath),
    range: location.range
  };
}

async function resolveNodeModuleExportDefinition(
  context: ResolveContext,
  packageName: string,
  exportName: string
): Promise<Location | null> {
  return resolveNodeModuleLocation(context, (currentFilePath) =>
    findNodeModuleExportLocation(currentFilePath, packageName, exportName, { vfs: context.vfs })
  );
}

async function resolveNodeModuleMemberDefinition(
  context: ResolveContext,
  packageName: string,
  typeName: string,
  memberName: string
): Promise<Location | null> {
  return resolveNodeModuleLocation(context, (currentFilePath) =>
    findNodeModuleMemberLocation(currentFilePath, packageName, typeName, memberName, { vfs: context.vfs })
  );
}

async function resolveImportTypeMemberDefinition(
  context: ResolveContext,
  identifier: Identifier
): Promise<Location | null> {
  const importType = splitImportTypeMemberName(identifier.name);
  if (!importType) {
    return null;
  }
  return resolveNodeModuleTypePath(context, importType.packageName, importType.memberPath);
}

async function resolveNodeModuleTypePath(
  context: ResolveContext,
  packageName: string,
  memberPath: readonly string[]
): Promise<Location | null> {
  const memberName = memberPath.at(-1);
  if (!memberName) {
    return null;
  }
  if (memberPath.length === 1) {
    return resolveNodeModuleExportDefinition(context, packageName, memberName);
  }
  return resolveNodeModuleMemberDefinition(
    context,
    packageName,
    memberPath.slice(0, -1).join("."),
    memberName
  );
}

async function resolveQualifiedTypeMemberDefinition(
  context: ResolveContext,
  identifier: Identifier
): Promise<Location | null> {
  if (!context.session.ast) {
    return null;
  }
  const memberPath = identifier.name.split(".").filter(Boolean);
  const receiverName = memberPath.shift();
  if (!receiverName || memberPath.length === 0) {
    return null;
  }
  const receiverImport = findModuleReceiverImport(context.session.ast, receiverName);
  if (!receiverImport || receiverImport.from.startsWith(".") || receiverImport.from.startsWith("/")) {
    return null;
  }
  return resolveNodeModuleTypePath(context, receiverImport.from, memberPath);
}

export async function resolveTypeIdentifierDefinition(context: ResolveContext, characters: number[]): Promise<Location | null> {
  if (!context.session.ast) {
    return null;
  }
  for (const character of characters) {
    const typeIdentifier = findTypeIdentifierAtPosition(context.session.ast, context.line, character);
    if (!typeIdentifier) {
      continue;
    }
    const importTypeDefinition = await resolveImportTypeMemberDefinition(context, typeIdentifier);
    if (importTypeDefinition) {
      return importTypeDefinition;
    }
    const qualifiedDefinition = await resolveQualifiedTypeMemberDefinition(context, typeIdentifier);
    if (qualifiedDefinition) {
      return qualifiedDefinition;
    }
    const typeDefinition = await resolveTypeDefinitionAcrossFiles(context, typeIdentifier.name);
    if (typeDefinition) {
      return {
        uri: pathToUri(typeDefinition.filePath),
        range: nodeRange(typeDefinition.declaration.name) ?? nodeRange(typeIdentifier)!
      };
    }
    const localDefinition = await resolveLocalTypeIdentifierDefinition(context, typeIdentifier);
    if (localDefinition) {
      return localDefinition;
    }
  }
  return null;
}

export async function resolveTypeIdentifierHover(context: ResolveContext, characters: number[]): Promise<Hover | null> {
  if (!context.session.ast) {
    return null;
  }
  for (const character of characters) {
    const typeIdentifier = findTypeIdentifierAtPosition(context.session.ast, context.line, character);
    if (!typeIdentifier) {
      continue;
    }
    const localHover = resolveLocalTypeIdentifierHover(context, typeIdentifier);
    if (localHover) {
      return localHover;
    }
    const range = nodeRange(typeIdentifier);
    if (!range) {
      continue;
    }
    const importTypeDefinition = await resolveImportTypeMemberDefinition(context, typeIdentifier);
    if (importTypeDefinition) {
      return {
        contents: createTypescriptHoverContents(`type ${typeIdentifier.name}`),
        range
      };
    }
    const qualifiedDefinition = await resolveQualifiedTypeMemberDefinition(context, typeIdentifier);
    if (qualifiedDefinition) {
      return {
        contents: createTypescriptHoverContents(`type ${typeIdentifier.name}`),
        range
      };
    }
    const typeDefinition = await resolveTypeDefinitionAcrossFiles(context, typeIdentifier.name);
    if (typeDefinition) {
      return {
        contents: createTypescriptHoverContents(
          `${typeDefinition.declaration instanceof ClassStatement ? "class" : "interface"} ${typeIdentifier.name}`
        ),
        range
      };
    }
  }
  return null;
}
