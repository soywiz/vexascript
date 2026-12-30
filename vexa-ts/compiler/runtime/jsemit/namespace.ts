import { annotatedName } from "./annotations";
import { emitExpression, type Emitter, statementCode } from "./emitter";
import { NamedType } from "compiler/analysis/types";
import {
  BinaryExpression, CharacterLiteral, ClassStatement, EnumStatement, ExportStatement, Expr, FunctionStatement,
  Identifier, IntLiteral, MemberExpression, NamespaceStatement, type Node, NodeKind, Statement, StringLiteral,
  UnaryExpression, VarStatement
} from "compiler/syntax/ast";
import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";

export interface RuntimeEnumInfo {
  memberNames: Set<string>;
  rawValues: Array<string | number>;
}

export function runtimeEnumInfo(enumStatement: EnumStatement): RuntimeEnumInfo {
  const rawValues: Array<string | number> = [];
  let nextNumericValue = 0;
  for (const member of enumStatement.members) {
    if (!member.initializer) {
      rawValues.push(nextNumericValue);
      nextNumericValue += 1;
      continue;
    }
    if (member.initializer instanceof IntLiteral || member.initializer instanceof CharacterLiteral) {
      rawValues.push(member.initializer.value);
      nextNumericValue = member.initializer.value + 1;
      continue;
    }
    if (member.initializer instanceof StringLiteral) {
      rawValues.push((member.initializer as StringLiteral).value);
    }
  }
  return {
    memberNames: new Set(enumStatement.members.map((member) => member.name.name)),
    rawValues
  };
}

export function enumLookup(e: Emitter, member: MemberExpression, objectText: string): string | null {
  const directEnumName =
    member.object instanceof Identifier
      ? (member.object as Identifier).name
      : null;
  const objectType = e.expressionTypes?.get(member.object as unknown as Node);
  const enumName =
    directEnumName && e.enumInfos.has(directEnumName)
      ? directEnumName
      : objectType instanceof NamedType && e.enumInfos.has(objectType.name)
        ? objectType.name
        : null;
  if (!enumName) {
    return null;
  }
  const enumInfo = e.enumInfos.get(enumName);
  if (!enumInfo) {
    return null;
  }

  const keyText = emitExpression(e, member.property);
  const memberNameList: string[] = [];
  for (const memberName of enumInfo.memberNames) memberNameList.push(memberName);
  const memberNames = JSON.stringify(memberNameList);
  const body = `(function ($enum, $key) { return ${memberNames}.includes($key) ? $enum[$key] : Object.values($enum).includes($key) ? $key : undefined; })(${objectText}, ${keyText})`;
  return member.optional ? `(${objectText} == null ? undefined : ${body})` : body;
}

export function emitEnumStatement(e: Emitter, statement: EnumStatement): string {
  if (statement.declared) {
    return "";
  }

  const name = annotatedName(e, statement.name.name);
  const lines: string[] = [`var ${name};`, `(function (${name}) {`];
  let nextNumericValue: number | string = 0;
  const emittedMemberNames = new Set<string>();
  for (const member of statement.members) {
    const memberName = member.name.name;
    if (member.initializer) {
      const initializer = emitEnumInitializerExpression(e, member.initializer, name, emittedMemberNames);
      if (member.initializer instanceof StringLiteral) {
        lines.push(`  ${name}[${JSON.stringify(memberName)}] = ${initializer};`);
      } else {
        lines.push(`  ${name}[${name}[${JSON.stringify(memberName)}] = ${initializer}] = ${JSON.stringify(memberName)};`);
      }
      if (member.initializer instanceof IntLiteral || member.initializer instanceof CharacterLiteral) {
        nextNumericValue = member.initializer.value + 1;
      } else {
        nextNumericValue = `${name}[${JSON.stringify(memberName)}] + 1`;
      }
      emittedMemberNames.add(memberName);
      continue;
    }
    lines.push(`  ${name}[${name}[${JSON.stringify(memberName)}] = ${nextNumericValue}] = ${JSON.stringify(memberName)};`);
    nextNumericValue = typeof nextNumericValue === "number" ? nextNumericValue + 1 : `${name}[${JSON.stringify(memberName)}] + 1`;
    emittedMemberNames.add(memberName);
  }
  lines.push(`})(${name} || (${name} = {}));`);
  return lines.join("\n");
}

function emitEnumInitializerExpression(e: Emitter, expression: Expr, enumName: string, memberNames: ReadonlySet<string>): string {
  switch (expression.kind) {
    case NodeKind.Identifier: {
      const identifier = expression as Identifier;
      return memberNames.has(identifier.name) ? `${enumName}.${identifier.name}` : emitExpression(e, expression);
    }
    case NodeKind.BinaryExpression: {
      const binary = expression as BinaryExpression;
      if (binary.operator === "\\") {
        return `(${emitEnumInitializerExpression(e, binary.left, enumName, memberNames)} / ${emitEnumInitializerExpression(e, binary.right, enumName, memberNames)}) | 0`;
      }
      return `${emitEnumInitializerExpression(e, binary.left, enumName, memberNames)} ${binary.operator} ${emitEnumInitializerExpression(e, binary.right, enumName, memberNames)}`;
    }
    case NodeKind.UnaryExpression: {
      const unary = expression as UnaryExpression;
      const spacing = /^[A-Za-z]/.test(unary.operator) ? " " : "";
      return `${unary.operator}${spacing}${emitEnumInitializerExpression(e, unary.argument, enumName, memberNames)}`;
    }
    case NodeKind.MemberExpression: {
      const member = expression as MemberExpression;
      const objectText = emitEnumInitializerExpression(e, member.object, enumName, memberNames);
      if (member.computed) {
        return `${objectText}[${emitEnumInitializerExpression(e, member.property, enumName, memberNames)}]`;
      }
      if (member.property instanceof Identifier) {
        return `${objectText}.${(member.property as Identifier).name}`;
      }
      return `${objectText}.${emitEnumInitializerExpression(e, member.property, enumName, memberNames)}`;
    }
    default:
      return emitExpression(e, expression);
  }
}

function exportedDeclarationNames(statement: Statement): string[] {
  if (statement instanceof VarStatement) {
    const variable = statement as VarStatement;
    if (variable.declarations && variable.declarations.length > 0) {
      return variable.declarations.flatMap((declaration) => bindingIdentifiers(declaration.name).map((identifier) => identifier.name));
    }
    return bindingIdentifiers(variable.name).map((identifier) => identifier.name);
  }
  if (statement instanceof FunctionStatement || statement instanceof ClassStatement || statement instanceof EnumStatement) {
    return [(statement as FunctionStatement | ClassStatement | EnumStatement).name.name];
  }
  if (statement instanceof NamespaceStatement) {
    const firstName = (statement as NamespaceStatement).names?.[0];
    return firstName ? [firstName.name] : [];
  }
  return [];
}

function indentLines(text: string): string {
  return text.split("\n").map((line) => `  ${line}`).join("\n");
}

export function emitNamespaceStatement(e: Emitter, statement: NamespaceStatement): string {
  if (statement.declared || !statement.names || statement.names.length === 0) {
    return "";
  }

  const path = statement.names.map((name) => name.name);
  const root = path[0]!;
  const alias = path.at(-1)!;
  const target = path.join(".");
  const lines: string[] = [`var ${root};`];
  if (path.length > 1) {
    lines.push(`${root} = ${root} || {};`);
    for (let index = 1; index < path.length; index += 1) {
      const current = path.slice(0, index + 1).join(".");
      lines.push(`${current} = ${current} || {};`);
    }
  }
  lines.push(`(function (${alias}) {`);
  for (const child of statement.body.body) {
    if (!(child instanceof ExportStatement)) {
      const emitted = statementCode(e, child);
      if (emitted) lines.push(indentLines(emitted));
      continue;
    }
    const exported = child as ExportStatement;
    if (exported.declaration) {
      const emitted = statementCode(e, exported.declaration);
      if (emitted) lines.push(indentLines(emitted));
      for (const name of exportedDeclarationNames(exported.declaration)) {
        lines.push(`  ${alias}.${name} = ${name};`);
      }
    }
    for (const specifier of exported.specifiers ?? []) {
      const local = specifier.local?.name ?? specifier.exported.name;
      lines.push(`  ${alias}.${specifier.exported.name} = ${local};`);
    }
  }
  lines.push(path.length === 1
    ? `})(${root} || (${root} = {}));`
    : `})(${target});`);
  return lines.join("\n");
}
