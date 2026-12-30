import {
  type CommonJsRuntimeExportBinding, emitCommonJsExportStatement, extensionReexportNames
} from "../jsmodule/commonJsEmitter";
import { annotatedName, functionName } from "./annotations";
import {
  emitDefaultExpression, type Emitter, extensionProperty, statementCode
} from "./emitter";
import { commonJsEmitterContext, rewriteImportPath } from "./import";
import {
  type BindingName, ClassStatement, EnumStatement, ExportStatement, Expr, ExprStatement, FunctionStatement,
  Identifier, NamespaceStatement, Statement, VarStatement
} from "compiler/syntax/ast";
import { extensionPropertyRuntimeName, extensionPropertySetterRuntimeName } from "compiler/syntax/operator";

export function commonJsRuntimeExportBindings(e: Emitter, statement: Statement): CommonJsRuntimeExportBinding[] {
  if (statement instanceof VarStatement) {
    const variable = statement as VarStatement;
    if (variable.receiverType && variable.name instanceof Identifier) {
      const runtimeName = extensionPropertyRuntimeName(variable.receiverType.name, variable.name.name);
      const bindings = [{ exportedName: runtimeName, valueExpression: runtimeName }];
      if (variable.accessors?.some((accessor) => accessor.accessorKind === "set")) {
        const setterRuntimeName = extensionPropertySetterRuntimeName(variable.receiverType.name, variable.name.name);
        bindings.push({ exportedName: setterRuntimeName, valueExpression: setterRuntimeName });
      }
      return bindings;
    }
    const declarations: Array<{ name: BindingName; delegate?: Expr | undefined }> = [];
    if (variable.declarations && variable.declarations.length > 0) {
      for (const declaration of variable.declarations) declarations.push(declaration);
    } else {
      declarations.push({ name: variable.name, ...(variable.delegate ? { delegate: variable.delegate } : {}) });
    }
    const declarationBindings: CommonJsRuntimeExportBinding[] = [];
    for (const declaration of declarations) {
      if (!(declaration.name instanceof Identifier) || declaration.delegate) {
        continue;
      }
      const name = annotatedName(e, declaration.name.name);
      declarationBindings.push({ exportedName: name, valueExpression: name });
    }
    return declarationBindings;
  }
  if (statement instanceof FunctionStatement) {
    const name = functionName(e, statement);
    return [{ exportedName: name, valueExpression: name }];
  }
  if (statement instanceof ClassStatement || statement instanceof EnumStatement) {
    const name = annotatedName(e, (statement as ClassStatement | EnumStatement).name.name);
    return [{ exportedName: name, valueExpression: name }];
  }
  if (statement instanceof NamespaceStatement) {
    const rootName = (statement as NamespaceStatement).names?.[0]?.name;
    return rootName ? [{ exportedName: rootName, valueExpression: rootName }] : [];
  }
  return [];
}

export function exportCode(e: Emitter, exportStatement: ExportStatement, hoisted?: string[]): string {
  if (e.moduleFormat === "commonjs") {
    return emitCommonJsExportStatement(exportStatement, commonJsEmitterContext(e), hoisted);
  }
  if (exportStatement.typeOnly) {
    return "";
  }
  if (exportStatement.exportAll) {
    if (!exportStatement.from) {
      return "";
    }
    const namespaceClause = exportStatement.namespaceExport ? ` as ${exportStatement.namespaceExport.name}` : "";
    return `export *${namespaceClause} from ${JSON.stringify(rewriteImportPath(e, exportStatement.from.value))};`;
  }
  if (exportStatement.namespaceExport) {
    return "";
  }
  if (exportStatement.specifiers) {
    const names = exportStatement.specifiers
      .map((specifier) => {
        const runtimeNames = extensionReexportNames(exportStatement, specifier, e.extensionBindings);
        if (runtimeNames?.length) return runtimeNames.join(", ");
        // `@JsName` renames the local binding; keep the public exported name
        // stable and point the export at the renamed local when they differ.
        const localName = exportStatement.from ? (specifier.local ?? specifier.exported).name : annotatedName(e, (specifier.local ?? specifier.exported).name);
        return localName === specifier.exported.name ? specifier.exported.name : `${localName} as ${specifier.exported.name}`;
      })
      .join(", ");
    const fromClause = exportStatement.from ? ` from ${JSON.stringify(rewriteImportPath(e, exportStatement.from.value))}` : "";
    return `export { ${names} }${fromClause};`;
  }
  if (!exportStatement.declaration) {
    return "";
  }
  if (exportStatement.isDefault && exportStatement.declaration instanceof ExprStatement) {
    return `export default ${emitDefaultExpression(e, exportStatement.declaration.expression)};`;
  }
  const declaration = exportStatement.declaration;
  if (!exportStatement.isDefault && declaration instanceof VarStatement && declaration.receiverType) {
    return extensionProperty(e, declaration, declaration.receiverType.name, "export ");
  }
  const emitted = statementCode(e, exportStatement.declaration);
  if (!emitted) {
    return "";
  }
  if (exportStatement.isDefault && exportStatement.declaration instanceof ClassStatement && emitted.startsWith("let ")) {
    return `${emitted}\nexport default ${annotatedName(e, exportStatement.declaration.name.name)};`;
  }
  return exportStatement.isDefault ? `export default ${emitted}` : `export ${emitted}`;
}
