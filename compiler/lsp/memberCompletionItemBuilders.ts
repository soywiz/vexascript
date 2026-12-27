import { normalizePropertyName } from "compiler/analysis/propertyNames";
import { ClassFieldMember, Identifier } from "compiler/ast/ast";
import type { ClassMember, ClassStatement, EnumStatement, Program } from "compiler/ast/ast";
import { classPropertyParameters, resolveClassMember, resolveClassMemberNames } from "./classResolver";
import type { ClassMemberAccessKind, ClassResolverCache, ClassResolverOptions } from "./classResolver";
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
    const signatures = resolved.overloads ?? (resolved.signature ? [resolved.signature] : []);
    const labels = signatures.map((signature) => {
      const parameters = signature.parameters.map((parameter) => `${parameter.name}: ${parameter.typeName}`);
      return `(${parameters.join(", ")}) => ${signature.returnTypeName}`;
    });
    pushItem({
      label: memberName,
      kind: CompletionItemKind.Method,
      ...(operatorSymbol ? { filterText: memberName } : {}),
      detail: labels.length > 0 ? `Class method: ${labels.join(" | ")}` : "Class method",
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
