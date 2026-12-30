import { ArrayType, NamedType, BuiltinType } from "../analysis/types";
import { ClassStatement, FunctionStatement, ImportStatement, InterfaceStatement, VarStatement } from "compiler/syntax/ast";
import { parseTypeNameShape } from "compiler/analysis/typeNames";
import type { AnalysisType } from "compiler/analysis/types";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import type { Location } from "vscode-languageserver/node.js";
import { resolveTypeDefinitionAcrossFiles } from "./crossFileTypeResolution";
import type { ResolveContext } from "./crossFileContext";
import { effectiveSourceRoots, findModuleReceiverImport } from "./crossFileContext";
import { findTopLevelDeclarationInProgram } from "compiler/modulegraph/navigation";
import { resolveTopLevelDeclarationAcrossFiles } from "./declarationResolver";
import { pathToUri, uriToFilePath } from "./importFixes";
import {
  findExternalDeclarationMemberLocation,
  findNodeModuleExportLocation,
  findNodeModuleMemberLocation,
  findNodeModuleStructuralMemberLocation
} from "./nodeModulesTypings";
import { getProjectSessionForFilePath } from "./projectAnalysis";
import { nodeRange } from "./ranges";

export async function resolveNodeModulesMemberDefinition(
  context: ResolveContext,
  typeName: string,
  memberName: string
): Promise<Location | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) return null;

  const loadedDeclaration = context.session.externalDeclarations
    && context.session.externalDeclarationLocations
    ? findExternalDeclarationMemberLocation(
      context.session.externalDeclarations,
      context.session.externalDeclarationLocations,
      typeName,
      memberName
    )
    : null;
  if (loadedDeclaration) {
    return {
      uri: pathToUri(loadedDeclaration.typingsPath),
      range: loadedDeclaration.range
    };
  }

  for (const stmt of context.session.ast.body) {
    if (!(stmt instanceof ImportStatement)) continue;
    const importStmt = stmt as ImportStatement;
    const from = importStmt.from.value;
    if (from.startsWith(".") || from.startsWith("/")) continue;

    const location = await findNodeModuleMemberLocation(currentFilePath, from, typeName, memberName, { vfs: context.vfs });
    if (location) {
      return {
        uri: pathToUri(location.typingsPath),
        range: location.range
      };
    }
  }
  return null;
}

export async function resolveNodeModulesStructuralMemberDefinition(
  context: ResolveContext,
  memberName: string
): Promise<Location | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) return null;

  for (const statement of context.session.ast.body) {
    if (!(statement instanceof ImportStatement)) continue;
    const from = (statement as ImportStatement).from.value;
    if (from.startsWith(".") || from.startsWith("/")) continue;
    const location = await findNodeModuleStructuralMemberLocation(
      currentFilePath,
      from,
      memberName,
      { vfs: context.vfs }
    );
    if (location) {
      return { uri: pathToUri(location.typingsPath), range: location.range };
    }
  }
  return null;
}

export async function resolveNodeModulesModuleObjectMemberDefinition(
  context: ResolveContext,
  receiverName: string,
  memberName: string
): Promise<Location | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) {
    return null;
  }

  const receiverImport = findModuleReceiverImport(context.session.ast, receiverName);
  if (!receiverImport) {
    return null;
  }

  const from = receiverImport.from;
  if (from.startsWith(".") || from.startsWith("/")) {
    return null;
  }

  const location = await findNodeModuleExportLocation(currentFilePath, from, memberName, { vfs: context.vfs });
  if (!location) {
    return null;
  }

  return {
    uri: pathToUri(location.typingsPath),
    range: location.range
  };
}

export interface ResolvedExtensionMemberDeclaration {
  declaration: VarStatement | FunctionStatement;
  filePath: string;
}

function normalizeReceiverTypeName(typeName: string | undefined): string | null {
  if (!typeName) {
    return null;
  }
  const normalized = parseTypeNameShape(typeName).baseName;
  return normalized.length > 0 ? normalized : null;
}

function directReceiverTypeNamesForObjectType(objectType: AnalysisType): string[] {
  if (objectType instanceof ArrayType) {
    return ["Array"];
  }
  if ((objectType instanceof NamedType || objectType instanceof BuiltinType) && objectType.name === "int") {
    return ["int", "number"];
  }
  if (objectType instanceof NamedType || objectType instanceof BuiltinType) {
    return [objectType.name];
  }
  return [];
}

async function collectExtensionReceiverTypeNames(
  context: ResolveContext,
  objectType: AnalysisType
): Promise<string[]> {
  const queue = directReceiverTypeNamesForObjectType(objectType).map((typeName) => ({
    typeName,
    preferredFilePath: null as string | null
  }));
  const collected: string[] = [];
  const visited = new Set<string>();
  const currentFilePath = uriToFilePath(context.uri);
  const roots = currentFilePath ? effectiveSourceRoots(context.sourceRoots, currentFilePath) : context.sourceRoots;

  const enqueue = (typeName: string | undefined, preferredFilePath: string | null = null): void => {
    const normalized = normalizeReceiverTypeName(typeName);
    if (!normalized || visited.has(normalized)) {
      return;
    }
    queue.push({ typeName: normalized, preferredFilePath });
  };

  const resolveTypeFromPreferredFile = async (
    typeName: string,
    preferredFilePath: string | null
  ): Promise<{ declaration: ClassStatement | InterfaceStatement; filePath: string } | null> => {
    if (!preferredFilePath) {
      return null;
    }

    const session = await getProjectSessionForFilePath(preferredFilePath, {
      sourceRoots: roots,
      ...(context.vfs
        ? { vfs: context.vfs }
        : {}),
      ...(context.getSessionForFilePath
        ? { getSessionForFilePath: context.getSessionForFilePath }
        : {})
    });
    if (!session?.ast) {
      return null;
    }

    const declaration = findTopLevelDeclarationInProgram(
      session.ast,
      typeName,
      (statement): statement is ClassStatement | InterfaceStatement =>
        statement instanceof ClassStatement || statement instanceof InterfaceStatement
    );
    if (!declaration) {
      return null;
    }

    return {
      declaration,
      filePath: preferredFilePath
    };
  };

  while (queue.length > 0) {
    const nextEntry = queue.shift();
    const next = normalizeReceiverTypeName(nextEntry?.typeName);
    if (!next || visited.has(next)) {
      continue;
    }
    visited.add(next);
    collected.push(next);

    const resolved = await resolveTypeFromPreferredFile(next, nextEntry?.preferredFilePath ?? null)
      ?? await resolveTypeDefinitionAcrossFiles(context, next);
    if (!resolved) {
      continue;
    }

    if (resolved.declaration instanceof ClassStatement) {
      const classStatement = resolved.declaration as ClassStatement;
      enqueue(classStatement.extendsType?.name, resolved.filePath);
      for (const implementedType of classStatement.implementsTypes ?? []) {
        enqueue(implementedType.name, resolved.filePath);
      }
      continue;
    }

    const interfaceStatement = resolved.declaration as InterfaceStatement;
    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      enqueue(parentType.name, resolved.filePath);
    }
  }

  return collected;
}

async function resolveExtensionMemberDeclarationByReceiverNames(
  context: ResolveContext,
  receiverTypeNames: readonly string[],
  memberName: string
): Promise<ResolvedExtensionMemberDeclaration | null> {
  const currentFilePath = uriToFilePath(context.uri);
  if (!currentFilePath || !context.session.ast) {
    return null;
  }

  const roots = effectiveSourceRoots(context.sourceRoots, currentFilePath);
  for (const receiverTypeName of receiverTypeNames) {
    const resolved = await resolveTopLevelDeclarationAcrossFiles({
      ast: context.session.ast,
      name: memberName,
      currentFilePath,
      predicate: (statement): statement is VarStatement | FunctionStatement => {
        if (statement instanceof FunctionStatement && (statement as FunctionStatement).operator) {
          return false;
        }
        if (!(statement instanceof VarStatement) && !(statement instanceof FunctionStatement)) {
          return false;
        }
        return normalizeReceiverTypeName((statement as VarStatement | FunctionStatement).receiverType?.name) === receiverTypeName;
      },
      sourceRoots: roots,
      ...(context.getSessionForFilePath
        ? { getSessionForFilePath: context.getSessionForFilePath }
        : {})
    });
    if (!resolved) {
      continue;
    }
    return {
      declaration: resolved.declaration,
      filePath: resolved.filePath === "" ? currentFilePath : resolved.filePath
    };
  }

  return null;
}

export async function resolveExtensionMemberDeclarationAcrossFiles(
  context: ResolveContext,
  objectType: AnalysisType,
  memberName: string
): Promise<ResolvedExtensionMemberDeclaration | null> {
  const receiverTypeNames = await collectExtensionReceiverTypeNames(context, objectType);
  return resolveExtensionMemberDeclarationByReceiverNames(context, receiverTypeNames, memberName);
}

// Only follow the receiver selected by analysis. A workspace search by
// member name can pick an unrelated extension from another project.
export async function resolveInScopeExtensionMemberDeclarationAcrossFiles(
  context: ResolveContext,
  receiverName: string | undefined,
  memberName: string
): Promise<ResolvedExtensionMemberDeclaration | null> {
  if (!receiverName) return null;
  const { externalDeclarationLocations, externalDeclarations } = context.session;
  if (externalDeclarationLocations) {
    for (const statement of externalDeclarations ?? []) {
      if (!(statement instanceof FunctionStatement || statement instanceof VarStatement)) continue;
      if (statement.receiverType?.name !== receiverName) continue;
      const name = statement instanceof FunctionStatement
        ? statement.name.name
        : bindingIdentifiers(statement.name)[0]?.name;
      if (name !== memberName) continue;
      const location = externalDeclarationLocations.get(statement);
      if (location) return { declaration: statement, filePath: location.filePath };
    }
  }
  return resolveExtensionMemberDeclarationByReceiverNames(context, [receiverName], memberName);
}

export async function resolveExtensionMemberDefinitionAcrossFiles(
  context: ResolveContext,
  receiverTypeName: string,
  memberName: string
): Promise<Location | null> {
  const resolved = await resolveExtensionMemberDeclarationByReceiverNames(
    context,
    [receiverTypeName],
    memberName
  );
  if (!resolved) {
    return null;
  }

  const range = nodeRange(resolved.declaration.name);
  if (!range) {
    return null;
  }

  return {
    uri: pathToUri(resolved.filePath),
    range
  };
}
