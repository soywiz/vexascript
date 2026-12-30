import foreignLibraryRuntime from "../foreign-library-runtime.txt?text";
import { type Emitter } from "./emitter";
import { ClassMethodMember, ClassStatement, Identifier, StringLiteral } from "compiler/syntax/ast";

export interface ForeignLibraryDefinition {
  paths: string[];
}

export interface ForeignReturnDefinition {
  async: boolean;
  valueTypeName: string;
}

export function foreignLibraryForClass(statement: ClassStatement): ForeignLibraryDefinition | null {
  const annotation = (statement.annotations ?? []).find((candidate) => candidate.name.name === "FFILibrary");
  if (!annotation) return null;
  const paths = annotation.args
    .filter((argument): argument is StringLiteral => argument instanceof StringLiteral)
    .map((argument) => argument.value);
  return paths.length > 0 ? { paths } : null;
}

export function foreignSymbolName(method: ClassMethodMember): string {
  const annotation = (method.annotations ?? []).find((candidate) => candidate.name.name === "FFIName");
  const argument = annotation ? annotation.args[0] : undefined;
  return argument instanceof StringLiteral ? argument.value : method.name.name;
}

export function foreignDenoType(typeName: string, result = false): string | null {
  switch (typeName) {
    case "int": return "i32";
    case "long": return "i64";
    case "number": return "f64";
    case "boolean": return "u8";
    case "string": return result ? null : "buffer";
    case "ArrayBuffer": return result ? null : "buffer";
    case "FFIPointer": return "pointer";
    case "void": return result ? "void" : null;
    default: return null;
  }
}

export function foreignReturnDefinition(typeName: string): ForeignReturnDefinition {
  const trimmed = typeName.trim();
  if (trimmed.startsWith("Promise<") && trimmed.endsWith(">")) {
    return { async: true, valueTypeName: trimmed.slice(8, -1).trim() };
  }
  return { async: false, valueTypeName: trimmed };
}

export function foreignLibrary(e: Emitter, statement: ClassStatement, resolvedName: string): string {
  const library = foreignLibraryForClass(statement)!;
  const methods = statement.members.filter((member): member is ClassMethodMember => member instanceof ClassMethodMember);
  const descriptors: string[] = [];
  const methodLines: string[] = [];
  for (const method of methods) {
    const symbolName = foreignSymbolName(method);
    const signatureOnly = method.missingBody || (statement.declared && method.body.body.length === 0);
    if (!method.isStatic || !signatureOnly || method.typeParameters?.length || method.parameters.some((parameter) =>
      !(parameter.name instanceof Identifier) || parameter.rest)) {
      throw new Error("@FFILibrary supports static, non-generic signature-only methods with identifier parameters");
    }
    const parameterTypes = method.parameters.map((parameter) => {
      const typeName = parameter.typeAnnotation?.name ?? "";
      const mapped = e.foreignStructNames.has(typeName) ? "buffer" : foreignDenoType(typeName);
      if (!mapped) throw new Error(`@FFILibrary cannot map parameter type '${typeName}'`);
      return mapped;
    });
    const declaredReturnTypeName = method.returnType?.name ?? "void";
    const returnDefinition = foreignReturnDefinition(declaredReturnTypeName);
    const returnTypeName = returnDefinition.valueTypeName;
    const resultType = foreignDenoType(returnTypeName, true);
    if (!resultType) throw new Error(`@FFILibrary cannot map return type '${declaredReturnTypeName}'`);
    descriptors.push(`${method.name.name}: {${symbolName !== method.name.name ? ` name: ${JSON.stringify(symbolName)},` : ""} parameters: ${JSON.stringify(parameterTypes)}, result: ${JSON.stringify(resultType)}${returnDefinition.async ? ", nonblocking: true" : ""} }`);

    const parameters = method.parameters.map((parameter) => (parameter.name as Identifier).name);
    const preamble: string[] = [];
    const argumentsText = method.parameters.map((parameter, index) => {
      const name = (parameter.name as Identifier).name;
      if (parameter.typeAnnotation?.name === "string") {
        const encodedName = `__vexa_argument_${index}`;
        preamble.push(`const ${encodedName} = new TextEncoder().encode(${name} + "\\0");`);
        return encodedName;
      }
      if (parameter.typeAnnotation?.name === "ArrayBuffer") return `new Uint8Array(${name})`;
      if (parameter.typeAnnotation?.name === "FFIPointer") return `${name}?.pointer ?? null`;
      if (e.foreignStructNames.has(parameter.typeAnnotation?.name ?? "")) return `new Uint8Array(${name}.buffer)`;
      if (parameter.typeAnnotation?.name === "boolean") return `(${name} ? 1 : 0)`;
      return name;
    }).join(", ");
    const invocation = `__vexa_library().symbols.${method.name.name}(${argumentsText})`;
    const convertResult = (value: string): string => returnTypeName === "boolean"
      ? `${value} !== 0`
      : returnTypeName === "FFIPointer"
        ? `__vexa_pointer(${value})`
        : value;
    const result = returnDefinition.async
      ? returnTypeName === "void"
        ? `return ${invocation};`
        : `return ${invocation}.then(__vexa_result => ${convertResult("__vexa_result")});`
      : returnTypeName === "void"
        ? `${invocation};`
        : `return ${convertResult(invocation)};`;
    methodLines.push(`static ${method.name.name}(${parameters.join(", ")}) { ${[...preamble, result].join(" ")} }`);
  }
  return [
    `const ${resolvedName} = (() => {`,
    `const __vexa_paths = ${JSON.stringify(library.paths)};`,
    `const __vexa_symbols = { ${descriptors.join(", ")} };`,
    foreignLibraryRuntime.trimEnd(),
    `throw new Error("Unable to open native library for ${resolvedName}: " + String(__vexa_error ?? __vexa_paths.join(", ")));`,
    "};",
    `return class ${resolvedName} { ${methodLines.join(" ")} };`,
    "})();",
  ].join("\n");
}
