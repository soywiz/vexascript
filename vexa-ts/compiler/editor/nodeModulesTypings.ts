import { ClassStatement, EnumStatement, ExportStatement, FunctionStatement, Identifier, ImportStatement, InterfaceStatement, NamespaceStatement, NodeKind, Statement, TypeAliasStatement, VarStatement } from "compiler/syntax/ast";

import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { resolveNodeModulesTypingsPath } from "compiler/modulegraph/nodeTypes";
import { type ModuleResolutionOptions } from "compiler/modulegraph/moduleResolution";
import { vfs, type Vfs } from "compiler/vfs";
import { nodeRange, offsetToPosition, positionToOffset } from "./ranges";
import type { Range } from "vscode-languageserver";
import { splitTopLevelTypeText } from "compiler/analysis/typeNames";

import { type NodeModuleDeclarationEntry, nestedNodeModuleDeclarationEntries, getNodeModuleTypings } from "compiler/modulegraph/packageTypes";

export function findExternalDeclarationMemberLocation(
  declarations: readonly Statement[],
  declarationLocations: ReadonlyMap<Statement, { filePath: string }>,
  typeName: string,
  memberName: string
): NodeModuleMemberLocation | null {
  const entryForStatement = (statement: Statement): NodeModuleDeclarationEntry | null => {
    const declaration = statement instanceof ExportStatement
      ? statement.declaration ?? statement
      : statement;
    const location = declarationLocations.get(statement)
      ?? declarationLocations.get(declaration);
    if (!location) {
      return null;
    }
    const namespaceEntries = declaration instanceof NamespaceStatement
      ? declaration.body.body
        .map(entryForStatement)
        .filter((entry): entry is NodeModuleDeclarationEntry => entry !== null)
      : undefined;
    return {
      statement,
      typingsPath: location.filePath,
      ...(namespaceEntries && namespaceEntries.length > 0 ? { namespaceEntries } : {})
    };
  };
  const entries = declarations
    .map(entryForStatement)
    .filter((entry): entry is NodeModuleDeclarationEntry => entry !== null);
  return findMemberLocationInDeclarationEntries(entries, typeName, memberName);
}

export interface NodeModuleMemberLocation {
  typingsPath: string;
  range: Range;
}

/**
 * Searches recursively through `statements` (including inside namespace bodies)
 * for a declaration named `typeName`, then within it finds the member named
 * `memberName`. Returns the file location if found.
 *
 * This enables go-to-definition for members of types declared in node_modules
 * .d.ts files (e.g. `moment.parseZone` or `Moment.format`).
 */
export async function findNodeModuleMemberLocation(
  importerFilePath: string,
  packageName: string,
  typeName: string,
  memberName: string,
  options: ModuleResolutionOptions = {}
): Promise<NodeModuleMemberLocation | null> {
  const activeVfs = options.vfs ?? vfs();
  const typingsPath = await resolveNodeModulesTypingsPath(importerFilePath, packageName, { vfs: activeVfs });
  if (!typingsPath) return null;

  const typings = await getNodeModuleTypings(importerFilePath, packageName, { vfs: activeVfs });
  if (!typings) return null;

  const location = findMemberLocationInDeclarationEntries(typings.declarationEntries, typeName, memberName);
  if (location) {
    return location;
  }

  const range = findMemberRangeInStatements(typings.declarations, typeName, memberName);
  if (!range) return null;

  return { typingsPath, range };
}

function findQualifiedMemberLocationInDeclarationEntries(
  declarationEntries: readonly NodeModuleDeclarationEntry[],
  qualifiedTypeName: string,
  memberName: string,
  visitedQualifiedTypeNames = new Set<string>()
): NodeModuleMemberLocation | null {
  if (visitedQualifiedTypeNames.has(qualifiedTypeName)) {
    return null;
  }
  visitedQualifiedTypeNames.add(qualifiedTypeName);
  const parts = qualifiedTypeName.split(".").filter(Boolean);
  if (parts.length <= 1) {
    return null;
  }

  const search = (
    entries: readonly NodeModuleDeclarationEntry[],
    index: number
  ): NodeModuleMemberLocation | null => {
    const targetPart = parts[index];
    if (!targetPart) {
      return null;
    }

    for (const entry of entries) {
      const candidate =
        entry.statement instanceof ExportStatement
          ? (entry.statement as { declaration?: Statement }).declaration ?? entry.statement
          : entry.statement;

      if (candidate instanceof NamespaceStatement) {
        const namespace = candidate as NamespaceStatement;
        const name = namespace.names?.[0]?.name;
        const childEntries = nestedNodeModuleDeclarationEntries(entry, namespace);

        if (!name) {
          const nested = search(childEntries, index);
          if (nested) {
            return nested;
          }
          continue;
        }

        if (name === targetPart) {
          const nested = search(childEntries, Math.min(index + 1, parts.length - 1));
          if (nested) {
            return nested;
          }
        }

        const nested = search(childEntries, index);
        if (nested) {
          return nested;
        }
        continue;
      }

      if (index !== parts.length - 1) {
        continue;
      }

      if (candidate instanceof InterfaceStatement) {
        const iface = candidate as InterfaceStatement;
        if (iface.name.name !== targetPart) {
          continue;
        }
        for (const member of iface.members) {
          if (member.name.name === memberName) {
            const range = nodeRange(member.name);
            if (range) {
              return { typingsPath: entry.typingsPath, range };
            }
          }
        }
        for (const parentType of iface.extendsTypes ?? []) {
          const inheritedTypeName = baseTypeName(parentType.name);
          const inherited = inheritedTypeName.includes(".")
            ? findQualifiedMemberLocationInDeclarationEntries(
              declarationEntries,
              inheritedTypeName,
              memberName,
              new Set(visitedQualifiedTypeNames)
            )
            : findMemberLocationInDeclarationEntries(declarationEntries, inheritedTypeName, memberName);
          if (inherited) {
            return inherited;
          }
        }
      }

      if (candidate instanceof ClassStatement) {
        const klass = candidate as ClassStatement;
        if (klass.name.name !== targetPart) {
          continue;
        }
        for (const member of klass.members) {
          if (member.name.name === memberName) {
            const range = nodeRange(member.name);
            if (range) {
              return { typingsPath: entry.typingsPath, range };
            }
          }
        }
      }

      if (candidate instanceof TypeAliasStatement) {
        const typeAlias = candidate as TypeAliasStatement;
        if (typeAlias.name.name !== targetPart) {
          continue;
        }
        for (const referencedTypeName of referencedTypeNames(typeAlias.targetType.name)) {
          const inherited = referencedTypeName.includes(".")
            ? findQualifiedMemberLocationInDeclarationEntries(
              declarationEntries,
              referencedTypeName,
              memberName,
              new Set(visitedQualifiedTypeNames)
            )
            : findMemberLocationInDeclarationEntries(
              declarationEntries,
              referencedTypeName,
              memberName,
              new Set(visitedQualifiedTypeNames)
            );
          if (inherited) {
            return inherited;
          }
        }
      }
    }

    return null;
  };

  return search(declarationEntries, 0);
}

function findMemberLocationInDeclarationEntries(
  declarationEntries: readonly NodeModuleDeclarationEntry[],
  typeName: string,
  memberName: string,
  visitedTypeNames = new Set<string>()
): NodeModuleMemberLocation | null {
  if (typeName.includes(".")) {
    const qualified = findQualifiedMemberLocationInDeclarationEntries(
      declarationEntries,
      typeName,
      memberName
    );
    if (qualified) {
      return qualified;
    }
  }

  for (const candidateTypeName of candidateTypeNames(typeName)) {
    for (const entry of declarationEntries) {
      const candidate =
        entry.statement instanceof ExportStatement
          ? (entry.statement as { declaration?: Statement }).declaration ?? entry.statement
          : entry.statement;

      if (candidate instanceof NamespaceStatement) {
        const namespace = candidate as NamespaceStatement;
        const name = namespace.names?.[0]?.name;
        if (name === candidateTypeName) {
          const memberLocation = findDeclarationLocationInEntries(
            nestedNodeModuleDeclarationEntries(entry, namespace),
            memberName
          );
          if (memberLocation) {
            return memberLocation;
          }
        }
        const nestedTypeName = name ? nestedTypeNameForNamespace(candidateTypeName, name) : candidateTypeName;
        const nested = findMemberLocationInDeclarationEntries(
          nestedNodeModuleDeclarationEntries(entry, namespace),
          nestedTypeName,
          memberName,
          visitedTypeNames
        );
        if (nested) {
          return nested;
        }
      }

      if (candidate instanceof InterfaceStatement) {
        const iface = candidate as InterfaceStatement;
        if (iface.name.name === candidateTypeName) {
          if (visitedTypeNames.has(candidateTypeName)) {
            continue;
          }
          const nextVisitedTypeNames = new Set(visitedTypeNames);
          nextVisitedTypeNames.add(candidateTypeName);
          for (const member of iface.members) {
            if (member.name.name === memberName) {
              const range = nodeRange(member.name);
              if (range) {
                return { typingsPath: entry.typingsPath, range };
              }
            }
          }
          for (const parentType of iface.extendsTypes ?? []) {
            const inherited = findMemberLocationInDeclarationEntries(
              declarationEntries,
              baseTypeName(parentType.name),
              memberName,
              nextVisitedTypeNames
            );
            if (inherited) {
              return inherited;
            }
          }
        }
      }

      if (candidate instanceof ClassStatement) {
        const klass = candidate as ClassStatement;
        if (klass.name.name === candidateTypeName) {
          if (visitedTypeNames.has(candidateTypeName)) {
            continue;
          }
          const nextVisitedTypeNames = new Set(visitedTypeNames);
          nextVisitedTypeNames.add(candidateTypeName);
          for (const member of klass.members) {
            if (member.name.name !== memberName) {
              continue;
            }
            const range = nodeRange(member.name);
            if (range) {
              return { typingsPath: entry.typingsPath, range };
            }
          }
          if (klass.extendsType) {
            const inherited = findMemberLocationInDeclarationEntries(
              declarationEntries,
              baseTypeName(klass.extendsType.name),
              memberName,
              nextVisitedTypeNames
            );
            if (inherited) {
              return inherited;
            }
          }
          for (const implementedType of klass.implementsTypes ?? []) {
            const inherited = findMemberLocationInDeclarationEntries(
              declarationEntries,
              baseTypeName(implementedType.name),
              memberName,
              nextVisitedTypeNames
            );
            if (inherited) {
              return inherited;
            }
          }
        }
      }

      if (candidate instanceof TypeAliasStatement) {
        const typeAlias = candidate as TypeAliasStatement;
        if (typeAlias.name.name !== candidateTypeName) {
          continue;
        }
        if (visitedTypeNames.has(candidateTypeName)) {
          continue;
        }
        const nextVisitedTypeNames = new Set(visitedTypeNames);
        nextVisitedTypeNames.add(candidateTypeName);
        for (const referencedTypeName of referencedTypeNames(typeAlias.targetType.name)) {
          const inherited = findMemberLocationInDeclarationEntries(
            declarationEntries,
            referencedTypeName,
            memberName,
            nextVisitedTypeNames
          );
          if (inherited) {
            return inherited;
          }
        }
      }
    }
  }

  return null;
}

function findStructuralMemberLocationInDeclarationEntries(
  declarationEntries: readonly NodeModuleDeclarationEntry[],
  memberName: string,
  declarationKinds: ReadonlySet<NodeKind.InterfaceStatement | NodeKind.ClassStatement>,
  visitedNamespaces = new Set<Statement>()
): NodeModuleMemberLocation | null {
  for (let index = declarationEntries.length - 1; index >= 0; index -= 1) {
    const entry = declarationEntries[index]!;
    const candidate =
      entry.statement instanceof ExportStatement
        ? (entry.statement as { declaration?: Statement }).declaration ?? entry.statement
        : entry.statement;

    if (candidate instanceof NamespaceStatement) {
      if (visitedNamespaces.has(candidate)) {
        continue;
      }
      const nextVisitedNamespaces = new Set(visitedNamespaces);
      nextVisitedNamespaces.add(candidate);
      const nested = findStructuralMemberLocationInDeclarationEntries(
        nestedNodeModuleDeclarationEntries(entry, candidate as NamespaceStatement),
        memberName,
        declarationKinds,
        nextVisitedNamespaces
      );
      if (nested) {
        return nested;
      }
      continue;
    }

    if (!declarationKinds.has(candidate.kind as NodeKind.InterfaceStatement | NodeKind.ClassStatement)) {
      continue;
    }

    const members = candidate instanceof InterfaceStatement
      ? (candidate as InterfaceStatement).members
      : candidate instanceof ClassStatement
        ? (candidate as ClassStatement).members
        : [];
    for (const member of members) {
      if (member.name.name !== memberName) {
        continue;
      }
      const range = nodeRange(member.name);
      if (range) {
        return { typingsPath: entry.typingsPath, range };
      }
    }
  }

  return null;
}

async function findStructuralTypeAliasMemberLocation(
  declarationEntries: readonly NodeModuleDeclarationEntry[],
  memberName: string,
  activeVfs: Vfs,
  sourceCache = new Map<string, string>(),
  visitedNamespaces = new Set<Statement>()
): Promise<NodeModuleMemberLocation | null> {
  const escapedMemberName = memberName.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
  const memberPattern = new RegExp(`\\b${escapedMemberName}\\??\\s*:`, "u");
  for (let index = declarationEntries.length - 1; index >= 0; index -= 1) {
    const entry = declarationEntries[index]!;
    const candidate = entry.statement instanceof ExportStatement
      ? (entry.statement as { declaration?: Statement }).declaration ?? entry.statement
      : entry.statement;
    if (candidate instanceof NamespaceStatement) {
      if (visitedNamespaces.has(candidate)) continue;
      const nestedVisited = new Set(visitedNamespaces);
      nestedVisited.add(candidate);
      const nested = await findStructuralTypeAliasMemberLocation(
        nestedNodeModuleDeclarationEntries(entry, candidate),
        memberName,
        activeVfs,
        sourceCache,
        nestedVisited
      );
      if (nested) return nested;
      continue;
    }
    if (!(candidate instanceof TypeAliasStatement)) continue;
    const targetRange = nodeRange(candidate.targetType);
    if (!targetRange) continue;
    let source = sourceCache.get(entry.typingsPath);
    if (source === undefined) {
      source = await activeVfs.readFile(entry.typingsPath);
      sourceCache.set(entry.typingsPath, source);
    }
    const startOffset = positionToOffset(source, targetRange.start);
    const endOffset = positionToOffset(source, targetRange.end);
    const match = memberPattern.exec(source.slice(startOffset, endOffset));
    if (!match) continue;
    const memberOffset = startOffset + match.index;
    const start = offsetToPosition(source, memberOffset);
    return {
      typingsPath: entry.typingsPath,
      range: {
        start,
        end: { line: start.line, character: start.character + memberName.length }
      }
    };
  }
  return null;
}

export async function findNodeModuleStructuralMemberLocation(
  importerFilePath: string,
  packageName: string,
  memberName: string,
  options: ModuleResolutionOptions = {}
): Promise<NodeModuleMemberLocation | null> {
  const activeVfs = options.vfs ?? vfs();
  const typings = await getNodeModuleTypings(importerFilePath, packageName, { vfs: activeVfs });
  if (!typings) return null;

  return findStructuralMemberLocationInDeclarationEntries(
    typings.declarationEntries,
    memberName,
    new Set([NodeKind.InterfaceStatement])
  ) ?? findStructuralMemberLocationInDeclarationEntries(
    typings.declarationEntries,
    memberName,
    new Set([NodeKind.ClassStatement])
  ) ?? await findStructuralTypeAliasMemberLocation(
    typings.declarationEntries,
    memberName,
    activeVfs
  );
}

/**
 * Searches `statements` (recursing into namespace bodies) for a type named
 * `typeName`, then looks for `memberName` within it. Returns the range of the
 * member declaration, or null if not found.
 */
function findQualifiedMemberRangeInStatements(
  statements: Statement[],
  qualifiedTypeName: string,
  memberName: string,
  visitedQualifiedTypeNames = new Set<string>()
): Range | null {
  if (visitedQualifiedTypeNames.has(qualifiedTypeName)) {
    return null;
  }
  visitedQualifiedTypeNames.add(qualifiedTypeName);
  const parts = qualifiedTypeName.split(".").filter(Boolean);
  if (parts.length <= 1) {
    return null;
  }

  const search = (entries: Statement[], index: number): Range | null => {
    const targetPart = parts[index];
    if (!targetPart) {
      return null;
    }

    for (const statement of entries) {
      const candidate =
        statement instanceof ExportStatement
          ? (statement as { declaration?: Statement }).declaration ?? statement
          : statement;

      if (candidate instanceof NamespaceStatement) {
        const namespace = candidate as NamespaceStatement;
        const name = namespace.names?.[0]?.name;

        if (!name) {
          const nested = search(namespace.body.body, index);
          if (nested) {
            return nested;
          }
          continue;
        }

        if (name === targetPart) {
          const nested = search(namespace.body.body, Math.min(index + 1, parts.length - 1));
          if (nested) {
            return nested;
          }
        }

        const nested = search(namespace.body.body, index);
        if (nested) {
          return nested;
        }
        continue;
      }

      if (index !== parts.length - 1) {
        continue;
      }

      if (candidate instanceof InterfaceStatement) {
        const iface = candidate as InterfaceStatement;
        if (iface.name.name !== targetPart) {
          continue;
        }
        for (const member of iface.members) {
          if (member.name.name === memberName) {
            const range = nodeRange(member.name);
            if (range) {
              return range;
            }
          }
        }
        for (const parentType of iface.extendsTypes ?? []) {
          const inheritedTypeName = baseTypeName(parentType.name);
          const inherited = inheritedTypeName.includes(".")
            ? findQualifiedMemberRangeInStatements(
              statements,
              inheritedTypeName,
              memberName,
              new Set(visitedQualifiedTypeNames)
            )
            : findMemberRangeInStatements(statements, inheritedTypeName, memberName);
          if (inherited) {
            return inherited;
          }
        }
      }

      if (candidate instanceof ClassStatement) {
        const klass = candidate as ClassStatement;
        if (klass.name.name !== targetPart) {
          continue;
        }
        for (const member of klass.members) {
          if (member.name.name === memberName) {
            const range = nodeRange(member.name);
            if (range) {
              return range;
            }
          }
        }
      }

      if (candidate instanceof TypeAliasStatement) {
        const typeAlias = candidate as TypeAliasStatement;
        if (typeAlias.name.name !== targetPart) {
          continue;
        }
        for (const referencedTypeName of referencedTypeNames(typeAlias.targetType.name)) {
          const inherited = referencedTypeName.includes(".")
            ? findQualifiedMemberRangeInStatements(
              statements,
              referencedTypeName,
              memberName,
              new Set(visitedQualifiedTypeNames)
            )
            : findMemberRangeInStatements(statements, referencedTypeName, memberName);
          if (inherited) {
            return inherited;
          }
        }
      }
    }

    return null;
  };

  return search(statements, 0);
}

function findMemberRangeInStatements(
  statements: Statement[],
  typeName: string,
  memberName: string,
  visitedTypeNames = new Set<string>()
): Range | null {
  if (typeName.includes(".")) {
    const qualified = findQualifiedMemberRangeInStatements(statements, typeName, memberName);
    if (qualified) {
      return qualified;
    }
  }

  for (const candidateTypeName of candidateTypeNames(typeName)) {
    for (const stmt of statements) {
      const candidate =
        stmt instanceof ExportStatement
          ? (stmt as { declaration?: Statement }).declaration ?? stmt
          : stmt;

      if (candidate instanceof NamespaceStatement) {
        const ns = candidate as NamespaceStatement;
        const name = ns.names?.[0]?.name;
        if (name === candidateTypeName) {
          const memberRange = findMemberInNamespaceBody(ns.body.body, memberName);
          if (memberRange) {
            return memberRange;
          }
        }
        const nestedTypeName = name ? nestedTypeNameForNamespace(candidateTypeName, name) : candidateTypeName;
        const nested = findMemberRangeInStatements(
          ns.body.body,
          nestedTypeName,
          memberName,
          visitedTypeNames
        );
        if (nested) {
          return nested;
        }
      }

      if (candidate instanceof InterfaceStatement) {
        const iface = candidate as InterfaceStatement;
        if (iface.name.name === candidateTypeName) {
          if (visitedTypeNames.has(candidateTypeName)) {
            continue;
          }
          const nextVisitedTypeNames = new Set(visitedTypeNames);
          nextVisitedTypeNames.add(candidateTypeName);
          for (const member of iface.members) {
            if (member.name.name === memberName) {
              const range = nodeRange(member.name);
              if (range) {
                return range;
              }
            }
          }
          for (const parentType of iface.extendsTypes ?? []) {
            const inherited = findMemberRangeInStatements(
              statements,
              baseTypeName(parentType.name),
              memberName,
              nextVisitedTypeNames
            );
            if (inherited) {
              return inherited;
            }
          }
        }
      }

      if (candidate instanceof ClassStatement) {
        const klass = candidate as ClassStatement;
        if (klass.name.name === candidateTypeName) {
          if (visitedTypeNames.has(candidateTypeName)) {
            continue;
          }
          const nextVisitedTypeNames = new Set(visitedTypeNames);
          nextVisitedTypeNames.add(candidateTypeName);
          for (const member of klass.members) {
            if (member.name.name !== memberName) {
              continue;
            }
            const range = nodeRange(member.name);
            if (range) {
              return range;
            }
          }
          if (klass.extendsType) {
            const inherited = findMemberRangeInStatements(
              statements,
              baseTypeName(klass.extendsType.name),
              memberName,
              nextVisitedTypeNames
            );
            if (inherited) {
              return inherited;
            }
          }
          for (const implementedType of klass.implementsTypes ?? []) {
            const inherited = findMemberRangeInStatements(
              statements,
              baseTypeName(implementedType.name),
              memberName,
              nextVisitedTypeNames
            );
            if (inherited) {
              return inherited;
            }
          }
        }
      }

      if (candidate instanceof TypeAliasStatement) {
        const typeAlias = candidate as TypeAliasStatement;
        if (typeAlias.name.name !== candidateTypeName) {
          continue;
        }
        if (visitedTypeNames.has(candidateTypeName)) {
          continue;
        }
        const nextVisitedTypeNames = new Set(visitedTypeNames);
        nextVisitedTypeNames.add(candidateTypeName);
        for (const referencedTypeName of referencedTypeNames(typeAlias.targetType.name)) {
          const inherited = findMemberRangeInStatements(
            statements,
            referencedTypeName,
            memberName,
            nextVisitedTypeNames
          );
          if (inherited) {
            return inherited;
          }
        }
      }
    }
  }
  return null;
}

function baseTypeName(typeName: string): string {
  return typeName.split("<")[0]?.trim() ?? typeName;
}

function candidateTypeNames(typeName: string): string[] {
  const names = [typeName];
  const lastQualifierIndex = typeName.lastIndexOf(".");
  if (lastQualifierIndex >= 0) {
    names.push(typeName.slice(lastQualifierIndex + 1));
  }
  return names;
}

function referencedTypeNames(typeName: string): string[] {
  const unionParts = splitTopLevelTypeText(typeName, "|");
  if (unionParts.length > 1) {
    return unionParts.flatMap((part) => referencedTypeNames(part.trim()));
  }
  const intersectionParts = splitTopLevelTypeText(typeName, "&");
  if (intersectionParts.length > 1) {
    return intersectionParts.flatMap((part) => referencedTypeNames(part.trim()));
  }
  return candidateTypeNames(baseTypeName(typeName.trim())).filter(Boolean);
}

function nestedTypeNameForNamespace(typeName: string, namespaceName: string): string {
  return typeName.startsWith(`${namespaceName}.`)
    ? typeName.slice(namespaceName.length + 1)
    : typeName;
}

function findMemberInNamespaceBody(
  body: Statement[],
  memberName: string
): Range | null {
  for (const child of body) {
    const decl =
      child instanceof ExportStatement
        ? (child as { declaration?: Statement }).declaration ?? child
        : child;

    const nameNode = declarationNameNode(decl);
    if (nameNode && nameNode.name === memberName) {
      const range = nodeRange(nameNode);
      if (range) return range;
    }
  }
  return null;
}

function findDeclarationLocationInEntries(
  entries: readonly NodeModuleDeclarationEntry[],
  declarationName: string
): NodeModuleMemberLocation | null {
  for (const entry of entries) {
    const declaration = entry.statement instanceof ExportStatement
      ? entry.statement.declaration ?? entry.statement
      : entry.statement;
    const nameNode = declarationNameNode(declaration);
    if (!nameNode || nameNode.name !== declarationName) {
      continue;
    }
    const range = nodeRange(nameNode);
    if (range) {
      return { typingsPath: entry.typingsPath, range };
    }
  }
  return null;
}

function declarationNameNode(declaration: Statement): Identifier | null {
  switch (declaration.kind) {
    case NodeKind.FunctionStatement:
    case NodeKind.InterfaceStatement:
    case NodeKind.ClassStatement:
    case NodeKind.EnumStatement:
    case NodeKind.TypeAliasStatement: {
      const namedDeclaration = declaration as
        | FunctionStatement
        | InterfaceStatement
        | ClassStatement
        | EnumStatement
        | TypeAliasStatement;
      return namedDeclaration.name;
    }
    case NodeKind.NamespaceStatement: {
      const namespace = declaration as NamespaceStatement;
      return namespace.names?.[0] ?? null;
    }
    default:
      return null;
  }
}

function declarationNameRange(declaration: Statement): Range | null {
  const nameNode = declarationNameNode(declaration);
  return nameNode ? nodeRange(nameNode) : null;
}

function topLevelBindingRangeFromStatement(statement: Statement, bindingName: string): Range | null {
  const declaration =
    statement instanceof ExportStatement
      ? (statement as { declaration?: Statement }).declaration ?? statement
      : statement;

  switch (declaration.kind) {
    case NodeKind.FunctionStatement:
    case NodeKind.InterfaceStatement:
    case NodeKind.ClassStatement:
    case NodeKind.EnumStatement:
    case NodeKind.TypeAliasStatement: {
      const nameNode = declarationNameNode(declaration);
      return nameNode?.name === bindingName ? nodeRange(nameNode) : null;
    }
    case NodeKind.NamespaceStatement: {
      const nameNode = declarationNameNode(declaration);
      return nameNode?.name === bindingName ? nodeRange(nameNode) : null;
    }
    case NodeKind.VarStatement: {
      const variable = declaration as VarStatement;
      const identifier = [
        ...bindingIdentifiers(variable.name),
        ...(variable.declarations ?? []).flatMap((item) => bindingIdentifiers(item.name))
      ].find((candidate) => candidate.name === bindingName);
      return identifier ? nodeRange(identifier) : null;
    }
    case NodeKind.ImportStatement: {
      const importStatement = declaration as ImportStatement;
      if (importStatement.defaultImport?.name === bindingName) {
        return nodeRange(importStatement.defaultImport);
      }
      if (importStatement.namespaceImport?.name === bindingName) {
        return nodeRange(importStatement.namespaceImport);
      }
      const specifier = importStatement.specifiers?.find((candidate) => (candidate.local ?? candidate.imported).name === bindingName);
      return specifier ? nodeRange(specifier.local ?? specifier.imported) : null;
    }
    default:
      return null;
  }
}

function findTopLevelBindingRangeInEntries(
  declarationEntries: readonly NodeModuleDeclarationEntry[],
  typingsPath: string,
  bindingName: string
): Range | null {
  for (const entry of declarationEntries) {
    if (entry.typingsPath !== typingsPath) {
      continue;
    }
    const range = topLevelBindingRangeFromStatement(entry.statement, bindingName);
    if (range) {
      return range;
    }
  }
  return null;
}

function namedExportRangeFromStatement(
  statement: Statement,
  exportName: string,
  declarationEntries: readonly NodeModuleDeclarationEntry[],
  typingsPath: string
): Range | null {
  if (statement instanceof ExportStatement) {
    const exportStatement = statement as ExportStatement;
    if (exportName === "default" && exportStatement.isDefault && exportStatement.declaration) {
      return declarationNameRange(exportStatement.declaration);
    }
    if (exportStatement.namespaceExport?.name === exportName) {
      return nodeRange(exportStatement.namespaceExport);
    }
    const matchingSpecifier = exportStatement.specifiers?.find((specifier) => specifier.exported.name === exportName);
    if (matchingSpecifier) {
      const localName = matchingSpecifier.local?.name ?? matchingSpecifier.exported.name;
      const localRange = findTopLevelBindingRangeInEntries(declarationEntries, typingsPath, localName);
      if (localRange) {
        return localRange;
      }
      if (exportStatement.from?.value) {
        return null;
      }
      return nodeRange(matchingSpecifier.local ?? matchingSpecifier.exported);
    }
  }
  return topLevelBindingRangeFromStatement(statement, exportName);
}

export async function findNodeModuleExportLocation(
  importerFilePath: string,
  packageName: string,
  exportName: string,
  options: ModuleResolutionOptions = {}
): Promise<NodeModuleMemberLocation | null> {
  const activeVfs = options.vfs ?? vfs();
  const typingsPath = await resolveNodeModulesTypingsPath(importerFilePath, packageName, { vfs: activeVfs });
  if (!typingsPath) {
    return null;
  }

  const typings = await getNodeModuleTypings(importerFilePath, packageName, { vfs: activeVfs });
  if (!typings) {
    return null;
  }

  for (const entry of typings.declarationEntries) {
    const range = namedExportRangeFromStatement(
      entry.statement,
      exportName,
      typings.declarationEntries,
      entry.typingsPath
    );
    if (range) {
      return { typingsPath: entry.typingsPath, range };
    }
  }

  return null;
}
