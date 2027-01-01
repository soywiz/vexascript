import type { Analysis } from "compiler/analysis/Analysis";
import { FunctionType, typeToString } from "compiler/analysis/types";
import {
  ClassFieldMember, ClassMethodMember, ClassPrimaryConstructorParameter, ClassStatement,
  EnumStatement, ExportStatement, ExprStatement, FunctionStatement, Identifier, ImportStatement,
  InterfaceMethodMember, InterfacePropertyMember, InterfaceStatement, TypeAliasStatement, VarStatement,
  type FunctionParameter, type Expr, Program, NamespaceStatement, ReturnStatement, type TypeParameter
} from "compiler/syntax/ast";
import {
  extensionPropertyRuntimeName, extensionPropertySetterRuntimeName, operatorRuntimeName, overloadName, runtimeName
} from "compiler/syntax/operator";
import { collectImplicitVexaExportPlan } from "../jsmodule/implicitExports";
import type { EmittedProgramStatement } from "./emitter";
import { rewriteImportPath } from "./import";

// Type annotations are stored as text. Leave quoted literals, property names,
// optional property markers and the question mark in a conditional intact.
function typeText(name: string): string {
  const pattern = /"(?:\\.|[^"\\])*"|\x27(?:\\.|[^\x27\\])*\x27|`(?:\\.|[^`\\])*`|[\w$]+|\?/g;
  let output = "";
  let last = 0;
  for (const match of name.matchAll(pattern)) {
    const offset = match.index;
    output += name.slice(last, offset);
    let token = match[0];
    last = offset + token.length;
    const tail = name.slice(last).trimStart();
    if (token === "?" && tail.startsWith("[]") && name[offset - 1] !== " ") {
      // T?[] is an array of optional elements. Group only the previous type.
      let start = output.length;
      let depth = 0;
      while (start > 0) {
        const c = output[start - 1]!;
        if (!depth && " ,;:<({[|&".includes(c)) break;
        if (">)]}".includes(c)) depth++;
        if ("<([{".includes(c)) depth--;
        start--;
      }
      output = output.slice(0, start) + "(" + output.slice(start) + " | undefined)";
      continue;
    }
    if (token === "?" && (!tail || /^[,>)\]};|&]/.test(tail))) token = " | undefined";
    const key = (tail.startsWith(":") || tail.startsWith("?:")) && /[({\[,;]\s*(readonly\s+)?$/.test(name.slice(0, offset));
    if (!key && name[offset - 1] !== ".") {
      if (token === "int") token = "number";
      if (token === "long") token = "bigint";
      if (token === "numeric") token = "(number | bigint)";
    }
    output += token;
  }
  return output + name.slice(last);
}

function generics(params?: TypeParameter[]): string {
  if (!params?.length) return "";
  return "<" + params.map(p => (p.isConst ? "const " : "") + p.name.name +
    (p.constraint ? " extends " + typeText(p.constraint.name) : "") +
    (p.defaultType ? " = " + typeText(p.defaultType.name) : "")).join(", ") + ">";
}

export function emitDeclarations(
  program: Program, analysis: Analysis, source: string, file: string,
  emitted: EmittedProgramStatement[], nested = false
): { declaration: string; exportClause: string } {
  const lines: string[] = [];
  const imports = new Map<ImportStatement, string>();
  for (const pair of emitted) {
    if (pair.statement instanceof ImportStatement && !pair.synthetic) imports.set(pair.statement, pair.emitted);
  }
  const implicit = nested ? [] : collectImplicitVexaExportPlan(program, file).esmSpecifiers;
  const explicit = new Set<string>();
  for (const statement of program.body) {
    if (statement instanceof ExportStatement) {
      for (const item of statement.specifiers ?? []) explicit.add(item.exported.name);
    }
  }
  const callables = analysis.getCallableTypes();
  function annotation(type?: Identifier, value?: Expr): string {
    if (type) return typeText(type.name);
    const inferred = value && analysis.getExpressionType(value);
    return inferred ? typeText(typeToString(inferred)) : "unknown";
  }
  function parameters(params: (FunctionParameter | ClassPrimaryConstructorParameter)[], receiver?: Identifier): string {
    let lastRequired = -1;
    params.forEach((p, i) => {
      if (!p.defaultValue && (p instanceof ClassPrimaryConstructorParameter || !p.optional && !p.rest)) lastRequired = i;
    });
    const args = params.map((p, index) => {
      const id = p.name instanceof Identifier && p.accessModifier !== "private" ? p.name.name : "arg" + index;
      const rest = p instanceof ClassPrimaryConstructorParameter ? false : p.rest;
      const optional = p.defaultValue || !(p instanceof ClassPrimaryConstructorParameter) && p.optional;
      const type = rest && !p.typeAnnotation ? "unknown[]" : annotation(p.typeAnnotation, p.defaultValue);
      if (optional && index < lastRequired) return id + ": " + type + " | undefined";
      return (rest ? "..." : "") + id + (optional ? "?" : "") + ": " + type;
    });
    if (receiver) args.unshift("$this: " + typeText(receiver.name));
    return "(" + args.join(", ") + ")";
  }
  function signature(fn: FunctionStatement | ClassMethodMember | InterfaceMethodMember): string {
    const args = parameters(fn.parameters, fn instanceof FunctionStatement ? fn.receiverType : undefined);
    const head = generics(fn.typeParameters) + args;
    if (!(fn instanceof FunctionStatement) && (fn.accessorKind === "set" || fn.name.name === "constructor")) return head;
    const inferred = fn instanceof FunctionStatement && fn.receiverType
      ? analysis.getExtensionMethodType(fn.receiverType.name, fn.name.name) : callables.get(fn.name);
    const body = fn instanceof InterfaceMethodMember ? undefined : fn.body.body;
    const single = body?.length === 1 ? body[0] : undefined;
    const returned = single instanceof ReturnStatement ? single.expression : undefined;
    let result = fn.returnType?.name ?? (inferred instanceof FunctionType ? typeToString(inferred.returnType) : annotation(undefined, returned));
    if (!(fn instanceof InterfaceMethodMember) && (fn.async || fn.sync) && !result.startsWith("Promise<")) result = "Promise<" + result + ">";
    return head + ": " + typeText(result);
  }
  function property(name: string, type: string, immutable?: boolean, optional?: boolean, prefix = ""): void {
    lines.push("  " + prefix + (immutable ? "readonly " : "") + name + (optional ? "?" : "") + ": " + type + ";");
  }
  function members(decl: ClassStatement | InterfaceStatement): void {
    if (decl instanceof ClassStatement && decl.primaryConstructorParameters?.length) {
      lines.push("  constructor" + parameters(decl.primaryConstructorParameters) + ";");
      for (const p of decl.primaryConstructorParameters) {
        if (p.accessModifier === "private") continue;
        property(p.name.name, annotation(p.typeAnnotation, p.defaultValue), p.declarationKind === "val" || p.isReadonly,
          false, p.accessModifier === "protected" ? "protected " : "");
      }
    }
    for (const m of decl.members) {
      let prefix = "";
      if (m instanceof ClassFieldMember || m instanceof ClassMethodMember) {
        if (m.accessModifier === "private" || m.name.name.startsWith("#")) {
          if (m.name.name === "constructor") lines.push("  private constructor();");
          continue;
        }
        if (m.accessModifier === "protected") prefix += "protected ";
        if (m.isStatic) prefix += "static ";
      }
      if (m instanceof ClassFieldMember || m instanceof InterfacePropertyMember) {
        const value = m instanceof ClassFieldMember ? m.initializer : undefined;
        const immutable = m.declarationKind === "val" || (m instanceof ClassFieldMember ? m.isReadonly :
          m.firstToken?.value === "readonly" && m.firstToken !== m.name.firstToken);
        const name = m instanceof InterfacePropertyMember && m.name.name.startsWith("[")
          ? "[key: " + typeText(m.name.name.slice(1, -1)) + "]" : m.name.name;
        property(name, annotation(m.typeAnnotation, value), immutable, m.optional, prefix);
      } else {
        if (m.accessorKind) prefix += m.accessorKind + " ";
        let name = m.name.name;
        if (m instanceof ClassMethodMember && m.operator) name = operatorRuntimeName(m.operator, m.parameters);
        if (m instanceof InterfaceMethodMember && m.name.firstToken?.value === "(") name = "";
        lines.push("  " + prefix + name + (m.optional ? "?" : "") + signature(m) + ";");
      }
    }
    lines.push("}");
  }
  for (const statement of program.body) {
    const wrapper = statement instanceof ExportStatement ? statement : undefined;
    if (nested && !wrapper) continue;
    if (statement instanceof ImportStatement && !statement.typeOnly) {
      // Runtime imports resolve overloads and extensions to generated names.
      // Add back the type-only bindings that JavaScript deliberately erased.
      const code = imports.get(statement);
      if (code) lines.push(code);
      const types = statement.specifiers.filter(item => item.typeOnly).map(item =>
        item.imported.name + (item.local ? " as " + item.local.name : ""));
      if (types.length) {
        const path = rewriteImportPath({ rewriteImportExtensions: true }, statement.from.value);
        lines.push("import type { " + types.join(", ") + " } from " + JSON.stringify(path) + ";");
      }
      continue;
    }
    if (statement instanceof ImportStatement || wrapper && !wrapper.declaration) {
      const from = statement instanceof ImportStatement ? statement.from : wrapper?.from;
      const start = statement.firstToken!.range.start.offset;
      const end = from?.firstToken?.range.start.offset ?? statement.lastToken!.range.end.offset;
      let clause = source.slice(start, end).trimEnd().replace(/;$/, "");
      if (from) clause += " " + JSON.stringify(rewriteImportPath({ rewriteImportExtensions: true }, from.value));
      lines.push(clause + ";");
      continue;
    }
    const decl = wrapper?.declaration ?? statement;
    const exported = (name: string) => statement.filePrivate || explicit.has(name) ? "" : "export ";
    const prefix = (name: string) => nested ? "export " : wrapper?.isDefault ? "export default " : exported(name) + "declare ";
    if (decl instanceof ExprStatement && wrapper?.isDefault) {
      if (decl.expression instanceof Identifier) lines.push("export default " + decl.expression.name + ";");
      else lines.push("declare const _default: " + annotation(undefined, decl.expression) + ";", "export default _default;");
    } else if (decl instanceof TypeAliasStatement) {
      lines.push(exported(decl.name.name) + "type " + decl.name.name + generics(decl.typeParameters) + " = " + typeText(decl.targetType.name) + ";");
    } else if (decl instanceof InterfaceStatement) {
      const bases = decl.extendsTypes?.map(base => typeText(base.name)).join(", ");
      lines.push(exported(decl.name.name) + "interface " + decl.name.name + generics(decl.typeParameters) + (bases ? " extends " + bases : "") + " {");
      members(decl);
    } else if (decl instanceof ClassStatement && !decl.declared) {
      lines.push(prefix(decl.name.name) + (decl.abstract ? "abstract " : "") + "class " + decl.name.name + generics(decl.typeParameters) +
        (decl.extendsType ? " extends " + typeText(decl.extendsType.name) : "") + " {");
      members(decl);
    } else if (decl instanceof FunctionStatement && !decl.declared && !decl.missingBody) {
      const overload = overloadName(decl.name.name, decl.parameters);
      const name = implicit.includes(overload) ? overload : runtimeName(decl);
      lines.push(prefix(name) + "function " + name + signature(decl) + ";");
    } else if (decl instanceof VarStatement && !decl.declared) {
      for (const item of decl.declarations ?? [decl]) {
        if (!(item.name instanceof Identifier) || item.delegate) continue;
        const type = annotation(item.typeAnnotation, item.initializer);
        const name = item.name.name;
        if (decl.receiverType) {
          const receiver = decl.receiverType.name;
          const args = generics(decl.typeParameters) + "($this: " + typeText(receiver);
          lines.push(prefix(name) + "function " + extensionPropertyRuntimeName(receiver, name) + args + "): " + type + ";");
          if (decl.accessors?.some(a => a.accessorKind === "set")) lines.push(prefix(name) + "function " + extensionPropertySetterRuntimeName(receiver, name) + args + ", newValue: " + type + "): void;");
        } else {
          const mutable = decl.declarationKind === "var" || decl.declarationKind === "let";
          lines.push(prefix(name) + (mutable ? "let " : "const ") + name + ": " + type + ";");
        }
      }
    } else if (decl instanceof NamespaceStatement && !decl.declared && decl.names?.length) {
      const body = emitDeclarations(new Program(decl.body.body), analysis, source, file, [], true).declaration;
      lines.push(prefix(decl.names[0]!.name) + "namespace " + decl.names.map(id => id.name).join(".") + " {");
      for (const line of body.trimEnd().split("\n")) if (line) lines.push("  " + line);
      lines.push("}");
    } else if (decl instanceof EnumStatement && !decl.declared) {
      const entries = decl.members.map(m => m.name.name + (m.initializer ? " = " + source.slice(m.initializer.firstToken!.range.start.offset, m.initializer.lastToken!.range.end.offset) : ""));
      lines.push(prefix(decl.name.name) + "enum " + decl.name.name + " { " + entries.join(", ") + " }");
    }
  }
  // An explicit export list prevents TypeScript from implicitly exposing
  // ambient helper declarations used by the public signatures.
  if (program.body.some(statement => statement.filePrivate)) lines.push("export {};");
  const names = implicit.filter(name => !explicit.has(name.split(" as ").at(-1)!));
  const exportClause = names.length ? "export { " + names.join(", ") + " };" : "";
  return { declaration: (lines.join("\n") || (nested ? "" : "export {};")) + "\n", exportClause };
}
