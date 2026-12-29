import { normalizePropertyName } from "compiler/analysis/propertyNames";
import { ClassFieldMember, Identifier } from "compiler/syntax/ast";
import type { ClassMember, ClassStatement, EnumStatement, Program, TypeAliasStatement } from "compiler/syntax/ast";
import { type AnalysisType, typeToString } from "compiler/analysis/types";
import { baseTypeName, inlineTypeReferences, parseObjectTypeAnnotation, splitTopLevelTypeText, substituteTypeNameText } from "compiler/analysis/typeNames";
import { projectedRecordName, typeAliasSubstitutions } from "./memberCompletionObjectMembers";
import { formatFunctionTypeLabel } from "./functionTypeDisplay";
import { resolveClassOwnMember } from "./classResolverMemberShapes";
import { classPropertyParameters, resolveClassMember, resolveClassMemberNames, typeParameterSubstitutions } from "./classResolver";
import type { ResolvedClassMember, ClassMemberAccessKind, ClassResolverCache, ClassResolverOptions } from "./classResolver";
import { Analysis } from "compiler/analysis/Analysis";

import type { CompletionItem } from "vscode-languageserver/node.js";
import { CompletionItemKind, isCallableCompletionLabel, matchesCompletionPrefix } from "./completionModel";
import type { InterfaceCompletionMember, TypeAliasCompletionMember } from "./completionModel";

export function operatorSymbolFromMemberName(name: string): string | null {
  return name.startsWith("operator") ? name.slice("operator".length) || null : null;
}

export function memberSortGroup(memberName: string, classStatement: ClassStatement, membersByName: Map<string, ClassMember>): string {
  if (classPropertyParameters(classStatement).some((parameter) => parameter.name instanceof Identifier && parameter.name.name === memberName)) {
    return "0";
  }
  const member = membersByName.get(memberName);
  if (member instanceof ClassFieldMember) {
    return "1";
  }
  return "2";
}

export interface MemberAccessEdit {
  line: number;
  dotCharacter: number;
  prefixEndCharacter: number;
}

function replaceMemberAccess(
  { line, dotCharacter, prefixEndCharacter }: MemberAccessEdit,
  newText: string,
  keepDot = false
): Pick<CompletionItem, "textEdit" | "additionalTextEdits"> {
  const start = { line, character: dotCharacter + 1 };
  return {
    textEdit: { range: { start, end: { line, character: prefixEndCharacter } }, newText },
    ...(keepDot ? {} : {
      additionalTextEdits: [{ range: { start: { line, character: dotCharacter }, end: start }, newText: "" }]
    })
  };
}

function bracketAccess(edit: MemberAccessEdit, sourceLine: string, key: string) {
  const suffix = /^[$\u200c\u200d\p{ID_Continue}]*/u.exec(sourceLine.slice(edit.prefixEndCharacter))?.[0] ?? "";
  return replaceMemberAccess(
    { ...edit, prefixEndCharacter: edit.prefixEndCharacter + suffix.length },
    key,
    sourceLine[edit.dotCharacter - 1] === "?"
  );
}

// Compute replacement ranges from the original document. Recovery may have
// inserted a temporary identifier after an otherwise empty dot.
export function applyMemberEdits(items: CompletionItem[], text: string | undefined, line: number, character: number): void {
  if (!text || !items.some(item => /[#$\u0080-\uffff]|^\[Symbol\./.test(item.label))) return;
  const sourceLine = text.split("\n")[line] ?? "";
  const prefix = /#?[$\u200c\u200d\p{ID_Continue}]*$/u.exec(sourceLine.slice(0, character))?.[0] ?? "";
  const start = character - prefix.length;
  const suffix = /^#?[$\u200c\u200d\p{ID_Continue}]*/u.exec(sourceLine.slice(character))?.[0] ?? "";
  const edit = { line, dotCharacter: start - 1, prefixEndCharacter: character };
  for (const item of items) {
    if (item.textEdit) continue;
    if (sourceLine[start - 1] === "." && sourceLine[start - 2] !== "." && /^\[Symbol\.[A-Za-z_$][\w$]*\]$/.test(item.label)) {
      Object.assign(item, bracketAccess(edit, sourceLine, item.label));
    } else if (/[#$\u0080-\uffff]/.test(item.label) && isCallableCompletionLabel(item.label)) {
      // Editors can treat #, $ or a non-ASCII letter as a word boundary.
      // Supply the whole identifier range so accepting never doubles a prefix.
      item.textEdit = {
        range: { start: { line, character: start }, end: { line, character: character + suffix.length } },
        newText: item.insertText ?? item.label
      };
    }
  }
}

function classMemberLabel(member: ResolvedClassMember): string {
  if (!member.overloads) return member.typeName;
  return member.overloads.map((signature) => formatFunctionTypeLabel(
    signature.parameters, signature.returnTypeName, signature.typeParameters
  )).join(" | ");
}

// Use the checker's visible names, then read the original signatures. The
// structural types used for assignability can already have expanded aliases
// or replaced a polymorphic this with its declaring class.
export function declaredClassLabels(
  typeName: string,
  analysis: Analysis,
  visible: ReadonlyMap<string, unknown>
): Map<string, string> {
  const labels = new Map<string, string>();
  const visited = new Set<ClassStatement>();
  while (typeName) {
    const owner = analysis.classDeclarations?.get(baseTypeName(typeName));
    if (!owner || visited.has(owner)) break;
    visited.add(owner);
    const substitutions = typeParameterSubstitutions(owner.typeParameters, typeName);
    for (const member of owner.members) {
      const name = member.name.name;
      if (member.isStatic || labels.has(name) || !visible.has(name)) continue;
      const resolved = resolveClassOwnMember(owner, name, substitutions, classPropertyParameters, {
        analysis, accessKind: "instance"
      });
      if (resolved && resolved.typeName !== "unknown") labels.set(name, classMemberLabel(resolved));
    }
    if (!owner.extendsType) break;
    typeName = substituteTypeNameText(owner.extendsType.name, substitutions);
  }
  return labels;
}

export function intersectionCompletionLabels(
  alias: TypeAliasStatement,
  typeName: string,
  analysis: Analysis,
  branches: ReadonlyArray<ReadonlyMap<string, AnalysisType>>
): Map<string, string> {
  const labels = new Map<string, string>();
  const parts = splitTopLevelTypeText(alias.targetType.name, "&");
  if (parts.length !== branches.length) return labels;
  const substitutions = typeAliasSubstitutions(alias, typeName);
  for (const [index, part] of parts.entries()) {
    const visible = branches[index]!;
    if (!part.startsWith("{")) {
      const owner = substituteTypeNameText(part, substitutions);
      for (const [name, label] of declaredClassLabels(owner, analysis, visible)) labels.set(name, label);
      continue;
    }
    const projection = projectedRecordName(part.slice(1, -1), substitutions);
    if (projection) {
      for (const name of visible.keys()) labels.set(name, `${projection}[${JSON.stringify(name)}]`);
    } else {
      for (const field of parseObjectTypeAnnotation(part) ?? []) {
        if (visible.has(field.name) && !field.optional && field.typeName.includes("=>")) {
          labels.set(field.name, substituteTypeNameText(field.typeName, substitutions));
        }
      }
    }
  }
  return labels;
}

export function unionCompletionLabel(
  name: string,
  declarations: ReadonlyArray<ReadonlyMap<string, string>>,
  branches: ReadonlyArray<ReadonlyMap<string, AnalysisType>>,
  method: boolean,
  fallback: AnalysisType
): string {
  const labels = new Set<string>();
  for (const [index, branch] of branches.entries()) {
    const declared = declarations[index]?.get(name);
    if (declared) {
      labels.add(declared);
      continue;
    }
    const text = typeToString(branch.get(name) ?? fallback);
    const reference = inlineTypeReferences(text)[0];
    labels.add(reference?.bindingName === text ? reference.exportedName : text);
  }
  if (!labels.size) return typeToString(fallback);
  return [...labels].map((label) => method && labels.size > 1 ? `(${label})` : label).join(" | ");
}

export async function buildClassMemberCompletionItems(
  classStatement: ClassStatement,
  objectTypeName: string | undefined,
  prefix: string,
  analysis: Analysis,
  memberAccessEdit: MemberAccessEdit | undefined,
  resolverContext: {
    ast: Program;
    options: ClassResolverOptions;
    cache: ClassResolverCache;
  },
  accessKind: ClassMemberAccessKind = "instance"
): Promise<CompletionItem[]> {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const normalizedPrefix = prefix.trim();
  const membersByName = new Map(classStatement.members.map((member) => [member.name.name, member]));

  const pushItem = (item: CompletionItem): void => {
    if (!matchesCompletionPrefix(item.label, normalizedPrefix)) {
      return;
    }
    if (seen.has(item.label)) {
      return;
    }
    seen.add(item.label);
    items.push(item);
  };

  const memberNames = await resolveClassMemberNames(classStatement, objectTypeName, {
    analysis,
    ast: resolverContext.ast,
    options: resolverContext.options,
    cache: resolverContext.cache,
    accessKind
  }, (owner, access) => access === "public" || !!(memberAccessEdit &&
    analysis.canAccessClassMemberAt?.(memberAccessEdit.line, memberAccessEdit.dotCharacter, owner, access)));
  for (const memberName of memberNames) {
    const resolved = await resolveClassMember(classStatement, memberName, objectTypeName, {
      ast: resolverContext.ast,
      options: resolverContext.options,
      analysis,
      cache: resolverContext.cache,
      accessKind
    });
    if (!resolved) {
      continue;
    }
    if (resolved.kind === "field") {
      pushItem({
        label: memberName,
        kind: CompletionItemKind.Field,
        detail: `Class property: ${resolved.typeName}`,
        sortText: `${memberSortGroup(memberName, classStatement, membersByName)}-${memberName}`
      });
      continue;
    }

    const operatorSymbol = operatorSymbolFromMemberName(memberName);
    pushItem({
      label: memberName,
      kind: CompletionItemKind.Method,
      ...(operatorSymbol ? { filterText: memberName } : {}),
      detail: `Class method: ${classMemberLabel(resolved)}`,
      ...(operatorSymbol && memberAccessEdit
        ? replaceMemberAccess(memberAccessEdit, ` ${operatorSymbol} `)
        : {}),
      sortText: `${memberSortGroup(memberName, classStatement, membersByName)}-${memberName}`
    });
  }

  return items;
}

export function buildInterfaceMemberCompletionItems(
  prefix: string,
  resolvedMembers: Array<InterfaceCompletionMember | TypeAliasCompletionMember>,
  memberAccessEdit?: MemberAccessEdit,
  text?: string
): CompletionItem[] {
  const items: CompletionItem[] = [];
  const seen = new Set<string>();
  const normalizedPrefix = prefix.trim();
  for (const member of resolvedMembers) {
    const quoted = member.name.startsWith('"') || member.name.startsWith("'");
    const label = quoted ? normalizePropertyName(member.name) : member.name;
    if (!matchesCompletionPrefix(label, normalizedPrefix) || seen.has(label)) {
      continue;
    }
    seen.add(label);
    const item: CompletionItem = {
      label,
      kind: member.kind,
      detail: member.detail,
      sortText: `2-${label}`
    };
    if (quoted && memberAccessEdit && !/^[a-zA-Z_$][\w$]*$/.test(label)) {
      const sourceLine = text?.split("\n")[memberAccessEdit.line] ?? "";
      Object.assign(item, bracketAccess(memberAccessEdit, sourceLine, `[${JSON.stringify(label)}]`));
    }
    items.push(item);
  }
  return items;
}

export function buildEnumMemberCompletionItems(
  enumStatement: EnumStatement,
  prefix: string
): CompletionItem[] {
  const items: CompletionItem[] = [];
  const normalizedPrefix = prefix.trim();
  for (const member of enumStatement.members) {
    const label = member.name.name;
    if (!matchesCompletionPrefix(label, normalizedPrefix)) {
      continue;
    }
    items.push({
      label,
      kind: CompletionItemKind.EnumMember,
      detail: `Enum member: ${enumStatement.name.name}`,
      sortText: `2-${label}`
    });
  }
  return items;
}
