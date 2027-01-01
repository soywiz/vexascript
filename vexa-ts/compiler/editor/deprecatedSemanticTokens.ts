import { ArrayType, NamedType, BuiltinType } from "../analysis/types";
import {
  ClassStatement,
  Identifier,
  InterfaceStatement,
  MemberExpression
} from "compiler/syntax/ast";
import type { Node, Program } from "compiler/syntax/ast";
import { boxedPrimitiveTypeName, parseTypeNameShape } from "compiler/analysis/typeNames";
import { typeToString } from "compiler/analysis/types";
import { bindingNameText } from "compiler/syntax/bindingPatterns";

import { walkAst } from "compiler/syntax/traversal";
import { getEcmaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations.shared";
import {
  createClassResolverCache,
  resolveClassMember,
  resolveInterfaceMember,
  resolveClassStatementAcrossFiles,
  resolveInterfaceStatementAcrossFiles,
  type ClassResolverOptions,
  type ResolutionContext
} from "./classResolver";
import type { ResolveContext } from "./crossFileContext";
import { readDocumentationInfoFromNamedNode } from "./documentation";
import { DEPRECATED_TOKEN_MODIFIER, semanticTokenRangeKey } from "./semanticTokens";

export interface DeprecatedSemanticTokenWorkMetrics {
  collections: number;
  candidateIndexRoots: number;
  candidateIndexRootCacheHits: number;
  candidateDeclarationNodesVisited: number;
  memberExpressionsVisited: number;
  candidateMemberExpressions: number;
  uniqueMemberResolutions: number;
  memberResolutionCacheHits: number;
}

function emptyDeprecatedSemanticTokenWorkMetrics(): DeprecatedSemanticTokenWorkMetrics {
  return {
    collections: 0,
    candidateIndexRoots: 0,
    candidateIndexRootCacheHits: 0,
    candidateDeclarationNodesVisited: 0,
    memberExpressionsVisited: 0,
    candidateMemberExpressions: 0,
    uniqueMemberResolutions: 0,
    memberResolutionCacheHits: 0
  };
}

interface DeprecatedDeclarationIndex {
  classOwners: Set<string>;
  interfaceOwners: Set<string>;
  parentsByOwner: Map<string, Set<string>>;
  deprecatedOwnersByMember: Map<string, Set<string>>;
}

let workMetrics = emptyDeprecatedSemanticTokenWorkMetrics();
const deprecatedDeclarationsByRoot = new WeakMap<Node, DeprecatedDeclarationIndex>();

export function getDeprecatedSemanticTokenWorkMetrics(): Readonly<DeprecatedSemanticTokenWorkMetrics> {
  return { ...workMetrics };
}

export function resetDeprecatedSemanticTokenWorkMetrics(): void {
  workMetrics = emptyDeprecatedSemanticTokenWorkMetrics();
}

function emptyDeprecatedDeclarationIndex(): DeprecatedDeclarationIndex {
  return {
    classOwners: new Set(),
    interfaceOwners: new Set(),
    parentsByOwner: new Map(),
    deprecatedOwnersByMember: new Map()
  };
}

function addToSetMap(map: Map<string, Set<string>>, key: string, value: string): void {
  const values = map.get(key);
  if (values) {
    values.add(value);
  } else {
    map.set(key, new Set([value]));
  }
}

function declarationOwnerName(typeName: string): string {
  return parseTypeNameShape(typeName).baseName;
}

function deprecatedDeclarationsForRoot(root: Node): DeprecatedDeclarationIndex {
  workMetrics.candidateIndexRoots += 1;
  const cached = deprecatedDeclarationsByRoot.get(root);
  if (cached) {
    workMetrics.candidateIndexRootCacheHits += 1;
    return cached;
  }

  const index = emptyDeprecatedDeclarationIndex();
  walkAst(root, (node) => {
    workMetrics.candidateDeclarationNodesVisited += 1;
    if (!(node instanceof ClassStatement || node instanceof InterfaceStatement)) return true;
    const owner = node.name.name;
    if (node instanceof ClassStatement) {
      index.classOwners.add(owner);
      if (node.extendsType) {
        addToSetMap(index.parentsByOwner, owner, declarationOwnerName(node.extendsType.name));
      }
      for (const parameter of node.primaryConstructorParameters ?? []) {
        if (readDocumentationInfoFromNamedNode(parameter)?.deprecated) {
          addToSetMap(index.deprecatedOwnersByMember, bindingNameText(parameter.name), owner);
        }
      }
    } else {
      index.interfaceOwners.add(owner);
    }
    const parents = node instanceof ClassStatement ? node.implementsTypes : node.extendsTypes;
    for (const parent of parents ?? []) {
      addToSetMap(index.parentsByOwner, owner, declarationOwnerName(parent.name));
    }
    for (const member of node.members) {
      if (readDocumentationInfoFromNamedNode(member)?.deprecated) {
        addToSetMap(index.deprecatedOwnersByMember, member.name.name, owner);
      }
    }
    return true;
  });
  deprecatedDeclarationsByRoot.set(root, index);
  return index;
}

function collectDeprecatedDeclarationCandidates(
  context: Omit<ResolveContext, "line" | "character">,
  ast: Program
): DeprecatedDeclarationIndex {
  const combined = emptyDeprecatedDeclarationIndex();
  const roots: Node[] = [
    ast,
    getEcmaScriptRuntimeProgram(),
    ...(context.session.externalDeclarations ?? []),
    ...(context.session.ambientDeclarations ?? [])
  ];
  const ambientModules = context.session.ambientModuleDeclarations;
  if (ambientModules) {
    for (const declarations of ambientModules.values()) {
      roots.push(...declarations);
    }
  }
  for (const root of roots) {
    const rootIndex = deprecatedDeclarationsForRoot(root);
    for (const owner of rootIndex.classOwners) {
      combined.classOwners.add(owner);
    }
    for (const owner of rootIndex.interfaceOwners) {
      combined.interfaceOwners.add(owner);
    }
    for (const [owner, parents] of rootIndex.parentsByOwner) {
      for (const parent of parents) {
        addToSetMap(combined.parentsByOwner, owner, parent);
      }
    }
    for (const [memberName, owners] of rootIndex.deprecatedOwnersByMember) {
      for (const owner of owners) {
        addToSetMap(combined.deprecatedOwnersByMember, memberName, owner);
      }
    }
  }
  return combined;
}

function declarationIndexMayDeprecateMember(
  index: DeprecatedDeclarationIndex,
  typeName: string,
  memberName: string
): boolean {
  const deprecatedOwners = index.deprecatedOwnersByMember.get(memberName);
  if (!deprecatedOwners) {
    return false;
  }
  if (!index.classOwners.has(typeName) && !index.interfaceOwners.has(typeName)) {
    return true;
  }
  const pending = [typeName];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const owner = pending.pop();
    if (!owner || visited.has(owner)) {
      continue;
    }
    visited.add(owner);
    if (deprecatedOwners.has(owner)) {
      return true;
    }
    pending.push(...(index.parentsByOwner.get(owner) ?? []));
  }
  return false;
}

async function hasDeprecatedResolvedDocumentation(
  index: DeprecatedDeclarationIndex,
  typeName: string,
  objectTypeName: string,
  memberName: string,
  resolverContext: ResolutionContext
): Promise<boolean> {
  const hasClass = index.classOwners.has(typeName);
  const hasInterface = index.interfaceOwners.has(typeName);
  if (hasClass || !hasInterface) {
    const classResolution = await resolveClassStatementAcrossFiles(
      resolverContext.ast,
      typeName,
      resolverContext.options,
      resolverContext.cache
    );
    if (classResolution) {
      const resolved = await resolveClassMember(
        classResolution.classStatement,
        memberName,
        objectTypeName,
        resolverContext
      );
      if (resolved?.deprecated) {
        return true;
      }
    }
  }

  if (hasClass && !hasInterface) {
    return false;
  }
  const interfaceResolution = await resolveInterfaceStatementAcrossFiles(
    resolverContext.ast,
    typeName,
    resolverContext.options,
    resolverContext.cache
  );
  if (!interfaceResolution) {
    return false;
  }
  const resolved = await resolveInterfaceMember(
    interfaceResolution.interfaceStatement,
    memberName,
    objectTypeName,
    resolverContext
  );
  return resolved?.deprecated === true;
}

export async function collectDeprecatedSemanticTokenModifiers(
  context: Omit<ResolveContext, "line" | "character">
): Promise<Map<string, number>> {
  const tokenModifiers = new Map<string, number>();
  const { ast, analysis } = context.session;
  if (!ast || !analysis) return tokenModifiers;
  workMetrics.collections += 1;
  const index = collectDeprecatedDeclarationCandidates(context, ast);

  const resolverOptions: ClassResolverOptions = {
    uri: context.uri,
    sourceRoots: context.sourceRoots,
    ...(context.getSessionForFilePath ? { getSessionForFilePath: context.getSessionForFilePath } : {}),
    ...(context.session.ambientModuleDeclarations
      ? { ambientModuleDeclarations: context.session.ambientModuleDeclarations }
      : {})
  };
  const sharedResolverContext = {
    ast,
    options: resolverOptions,
    analysis,
    cache: createClassResolverCache()
  };
  // Prefer the checker's exact overload. Only unresolved accesses need an
  // owner lookup, which can be shared across uses of the same receiver type.
  const resolved = new Map<Node | string, boolean>();
  const members: MemberExpression[] = [];
  walkAst(ast, (node) => {
    if (node instanceof MemberExpression && !node.computed && node.property instanceof Identifier && node.property.firstToken) {
      workMetrics.memberExpressionsVisited += 1;
      if (index.deprecatedOwnersByMember.has(node.property.name)) members.push(node);
    }
    return true;
  });

  for (const member of members) {
    const property = member.property as Identifier;
    const selected = analysis.getSelectedCallResolution(member)?.overload.methodOrigin?.declaration;
    let key: Node | string;
    let typeName = "";
    let objectTypeName = "";
    if (selected) {
      key = selected;
    } else {
      const receiver = analysis.getExpressionTypes().get(member.object);
      if (!receiver) continue;
      if (receiver instanceof ArrayType) typeName = "Array";
      else if (receiver instanceof NamedType || receiver instanceof BuiltinType) typeName = boxedPrimitiveTypeName(receiver.name);
      else continue;
      if (!declarationIndexMayDeprecateMember(index, typeName, property.name)) continue;
      objectTypeName = typeToString(receiver);
      key = objectTypeName + "::" + property.name;
    }
    workMetrics.candidateMemberExpressions += 1;
    let deprecated = resolved.get(key);
    if (deprecated === undefined) {
      workMetrics.uniqueMemberResolutions += 1;
      deprecated = selected
        ? readDocumentationInfoFromNamedNode(selected)?.deprecated === true
        : await hasDeprecatedResolvedDocumentation(index, typeName, objectTypeName, property.name, sharedResolverContext);
      resolved.set(key, deprecated);
    } else {
      workMetrics.memberResolutionCacheHits += 1;
    }
    if (deprecated) tokenModifiers.set(semanticTokenRangeKey(property.firstToken!.range), DEPRECATED_TOKEN_MODIFIER);
  }

  return tokenModifiers;
}
