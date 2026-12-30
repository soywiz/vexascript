import type { Analysis } from "./Analysis";
import type { EnumStatement, Node, ObjectLiteral } from "compiler/syntax/ast";
import { type AnalysisType, BuiltinType, LiteralType, NamedType, UnionType, typeToString } from "./types";

export interface LiteralContext {
  value: Node;
  type: AnalysisType;
}

export type ObjectValueChoice = LiteralType | { name: string; declaration: EnumStatement };

// The checker has already selected the declaring module and specialized aliases.
// Keep declaration order, even when a later branch opens a primitive domain.
function valueChoices(type: AnalysisType, enums?: ReadonlyMap<string, EnumStatement>): ObjectValueChoice[] {
  const choices = new Map<string, ObjectValueChoice>();
  const open = new Set<string>();
  function visit(member: AnalysisType): void {
    if (member instanceof UnionType) {
      for (const part of member.types) visit(part);
    } else if (member instanceof BuiltinType) {
      open.add(member.name);
    } else if (member instanceof LiteralType) {
      choices.set(typeToString(member), member);
    } else if (member instanceof NamedType) {
      const declaration = enums?.get(member.name);
      if (declaration) choices.set(member.name, { name: member.name, declaration });
    }
  }
  visit(type);
  if (open.has("any") || open.has("unknown")) return [];
  return [...choices.values()].filter(choice => !(choice instanceof LiteralType) || !open.has(choice.base));
}

export function literalTypes(type: AnalysisType): LiteralType[] {
  return valueChoices(type).filter((choice): choice is LiteralType => choice instanceof LiteralType);
}

export function objectValueChoices(analysis: Analysis, object: ObjectLiteral, name: string): ObjectValueChoice[] {
  const type = analysis.getContextualObjectLiteralProperties(object)?.get(name);
  return type ? valueChoices(type, analysis.enumDeclarations) : [];
}
