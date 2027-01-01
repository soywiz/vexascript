import { extensionPropertyRuntimeName, extensionPropertySetterRuntimeName } from "compiler/syntax/operator";
import {
  type CommonJsEmitterContext, emitCommonJsImportStatement, namedImportBindings
} from "../jsmodule/commonJsEmitter";
import { annotatedName } from "./annotations";
import {
  emitDefaultExpression, type Emitter,
  overloadedFunctionNameFromParameterTypes
} from "./emitter";
import { mappedStatement } from "./control";
import { commonJsRuntimeExportBindings } from "./export";
import { nextGeneratedSymbol } from "./optionalAssignment";
import { ImportStatement, Statement } from "compiler/syntax/ast";

// Rewrite source-language import paths so the emitted JS resolves correctly:
// .vx → .js, .ts/.tsx → .js, .mts → .mjs (only for relative paths).
// Only applied when e.rewriteImportExtensions is true (vexa build).
export function rewriteImportPath(e: { rewriteImportExtensions?: boolean }, path: string): string {
  if (!e.rewriteImportExtensions) return path;
  if (!path.startsWith("./") && !path.startsWith("../")) return path;
  return path.replace(/\.(vx|ts|tsx)$/, ".js").replace(/\.mts$/, ".mjs");
}

/**
 * Detects an imported operator-overload binding such as `operator+`. These are
 * synthesized names whose suffix is an operator symbol rather than an
 * identifier character, so they can never collide with a regular function named
 * `operatorFoo`.
 */
function isOperatorImportName(name: string): boolean {
  return /^operator[^A-Za-z0-9_]/.test(name);
}

function extensionRuntimeNames(e: Emitter, importedName: string): string[] {
  return e.importedExtensionRuntimeNames.get(importedName) ?? [];
}

function importedOverloadRuntimeNames(e: Emitter, importedName: string, localName: string): string[] {
  const overloads = e.overloads.get(localName);
  if (!overloads || overloads.length <= 1) {
    return [];
  }
  return overloads
    .filter((overload) => overload.hasBody)
    .map((overload) => {
      if (localName === importedName) {
        return overload.emittedName;
      }
      const importedRuntimeName = overloadedFunctionNameFromParameterTypes(importedName, overload.parameterTypes);
      return `${importedRuntimeName} as ${overload.emittedName}`;
    });
}

function esmImportBindingToCommonJs(binding: string): string {
  const aliasIndex = binding.indexOf(" as ");
  if (aliasIndex < 0) {
    return binding;
  }
  return `${binding.slice(0, aliasIndex)}: ${binding.slice(aliasIndex + 4)}`;
}

function defaultRequireBinding(target: string): string {
  return `${target} && ${target}.__esModule ? ${target}.default : ${target}`;
}

export function commonJsEmitterContext(e: Emitter): CommonJsEmitterContext {
  return {
    extensionBindings: e.extensionBindings,
    rewriteImportPath: (path) => rewriteImportPath(e, path),
    nextGeneratedSymbol: (prefix) => nextGeneratedSymbol(e, prefix),
    emitExpression: (expr) => emitDefaultExpression(e, expr),
    emitStatement: (node: Statement) => mappedStatement(e, node),
    commonJsRuntimeExportBindings: (node) => commonJsRuntimeExportBindings(e, node),
    resolveJsName: (name) => annotatedName(e, name),
    importedOverloadRuntimeNames: (name, local) => importedOverloadRuntimeNames(e, name, local),
    importedExtensionRuntimeNames: (name) => extensionRuntimeNames(e, name),
    getExtensionPropertyReceiverType: (localName: string) => e.extensionProperties.get(localName),
    getExtensionPropertySetterReceiverType: (localName: string) => e.extensionPropertySetters.get(localName),
    extensionPropertyRuntimeName,
    extensionPropertySetterRuntimeName,
    isOperatorImportName,
    defaultRequireBinding,
    esmImportBindingToCommonJs
  };
}

export function importCode(e: Emitter, importStatement: ImportStatement): string {
  if (e.moduleFormat === "commonjs") {
    return emitCommonJsImportStatement(importStatement, commonJsEmitterContext(e));
  }
  if (importStatement.typeOnly) {
    return "";
  }
  const source = JSON.stringify(rewriteImportPath(e, importStatement.from.value));
  if (importStatement.sideEffectOnly) {
    return `import ${source};`;
  }
  const clauses: string[] = [];
  if (importStatement.defaultImport) {
    clauses.push(importStatement.defaultImport.name);
  }
  const namedImports = namedImportBindings(importStatement, commonJsEmitterContext(e));
  const hadOperatorImport = importStatement.specifiers.some((specifier) => !specifier.typeOnly && isOperatorImportName(specifier.imported.name));
  if (importStatement.namespaceImport) {
    clauses.push(`* as ${importStatement.namespaceImport.name}`);
  } else if (namedImports.length > 0) {
    clauses.push(`{ ${namedImports.join(", ")} }`);
  }
  if (clauses.length === 0) {
    // Operator-only import without cross-file declaration context: keep the
    // side-effecting load so bundled/local-module emission keeps working.
    return hadOperatorImport ? `import ${source};` : "";
  }
  return `import ${clauses.join(", ")} from ${source};`;
}
