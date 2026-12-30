import { CallExpression, ClassStatement, Identifier, ImportSpecifier, ImportStatement, StringLiteral } from "compiler/syntax/ast";
import type { InterfaceStatement, Node, Program, Statement } from "compiler/syntax/ast";
import { unwrapExportedDeclaration, walkAst } from "compiler/syntax/traversal";
import { inlineTypeReferences } from "compiler/analysis/typeNames";
import type { AnalysisType } from "compiler/analysis/types";

export interface AmbientClassImport {
  moduleName: string;
  declaration: ClassStatement;
}

const ambientClassImportsByNode = new WeakMap<Node, ReadonlyMap<string, AmbientClassImport>>();

export function setAmbientClassImports(statement: Statement, imports: ReadonlyMap<string, AmbientClassImport>): void {
  walkAst(statement, (node) => ambientClassImportsByNode.set(node, imports));
}

export function getAmbientClassImport(node: Node, name: string): AmbientClassImport | undefined {
  return ambientClassImportsByNode.get(node)?.get(name);
}

const declarationNamespaceInterfacesByNode = new WeakMap<Node, ReadonlyMap<string, InterfaceStatement>>();

export function setDeclarationNamespaceInterfaces(statement: Node, interfaces: ReadonlyMap<string, InterfaceStatement>): void {
  walkAst(statement, (node) => declarationNamespaceInterfacesByNode.set(node, interfaces));
}

export function getDeclarationNamespaceInterface(node: Node, name: string): InterfaceStatement | undefined {
  return declarationNamespaceInterfacesByNode.get(node)?.get(name);
}

export interface ImportedSymbolDeclarationOrigin {
  statement: Statement;
  filePath: string;
  exportedName: string;
  classBases?: ReadonlyMap<Identifier, ClassStatement> | undefined;
}

export interface ImportedSymbolResolution {
  type?: AnalysisType;
  typeAlias?: AnalysisType;
  displayType?: string;
  declarationOrigin?: ImportedSymbolDeclarationOrigin;
  invalid?: boolean;
}

export interface ImportedSymbolSources {
  importedSymbols?: ReadonlyMap<string, ImportedSymbolResolution> | undefined;
  invalidImportedBindings?: ReadonlySet<string> | undefined;
}

export interface ImportedSymbolViews {
  importedSymbols: Map<string, ImportedSymbolResolution>;
  invalidImportedBindings: Set<string>;
}

export function getImportedSymbolResolution(
  importedSymbols: Map<string, ImportedSymbolResolution>,
  localName: string
): ImportedSymbolResolution {
  const existing = importedSymbols.get(localName);
  if (existing) {
    return existing;
  }
  const created: ImportedSymbolResolution = {};
  importedSymbols.set(localName, created);
  return created;
}

export function setImportedSymbolDeclarationOrigin(
  importedSymbols: Map<string, ImportedSymbolResolution>,
  localName: string,
  statement: Statement,
  filePath: string,
  exportedName: string,
  classBases?: ImportedSymbolDeclarationOrigin["classBases"]
): void {
  const resolution = getImportedSymbolResolution(importedSymbols, localName);
  if (resolution.declarationOrigin) {
    return;
  }
  const declaration = unwrapExportedDeclaration(statement);
  resolution.declarationOrigin = {
    statement, filePath, exportedName,
    classBases: declaration instanceof ClassStatement && declaration.extendsType ? classBases : undefined
  };
}

export function setImportedSymbolType(
  importedSymbols: Map<string, ImportedSymbolResolution>,
  localName: string,
  type: AnalysisType
): void {
  const resolution = getImportedSymbolResolution(importedSymbols, localName);
  resolution.type = type;
  delete resolution.invalid;
}

export function markInvalidImportedBinding(
  importedSymbols: Map<string, ImportedSymbolResolution>,
  localName: string
): void {
  const resolution = getImportedSymbolResolution(importedSymbols, localName);
  if (resolution.type || resolution.typeAlias || resolution.displayType || resolution.declarationOrigin) {
    return;
  }
  resolution.invalid = true;
}

export function collectInvalidImportedBindings(
  importedSymbols: ReadonlyMap<string, ImportedSymbolResolution>
): Set<string> {
  const invalidImportedBindings = new Set<string>();

  for (const [localName, resolution] of importedSymbols) {
    if (resolution.invalid) {
      invalidImportedBindings.add(localName);
    }
  }

  return invalidImportedBindings;
}

export function normalizeImportedSymbolSources(sources: ImportedSymbolSources = {}): ImportedSymbolViews {
  const importedSymbols: Map<string, ImportedSymbolResolution> = sources.importedSymbols
    ? new Map(sources.importedSymbols)
    : new Map<string, ImportedSymbolResolution>();

  for (const localName of sources.invalidImportedBindings ?? new Set<string>()) {
    const resolution = getImportedSymbolResolution(importedSymbols, localName);
    if (!resolution.type && !resolution.typeAlias && !resolution.displayType && !resolution.declarationOrigin) {
      resolution.invalid = true;
    }
  }

  return {
    importedSymbols,
    invalidImportedBindings: collectInvalidImportedBindings(importedSymbols)
  };
}

export function dynamicImportSymbolName(specifier: string): string {
  return `typeof import(${JSON.stringify(specifier)})`;
}

interface ModuleImportReferences {
  inlineTypes: readonly ImportStatement[];
  dynamicSpecifiers: readonly string[];
}

const moduleImportReferencesByAst = new WeakMap<Program, ModuleImportReferences>();

export function moduleImportReferences(ast: Program): ModuleImportReferences {
  const cached = moduleImportReferencesByAst.get(ast);
  if (cached) return cached;
  const byModule = new Map<string, Map<string, ImportSpecifier>>();
  const dynamicSpecifiers = new Set<string>();
  for (const statement of ast.body) {
    const collectInlineTypes = !(statement instanceof ImportStatement);
    walkAst(statement, (node) => {
      if (node instanceof CallExpression && node.callee instanceof Identifier
        && node.callee.name === "import" && node.args.length === 1) {
        const argument = node.args[0];
        if (argument instanceof StringLiteral) dynamicSpecifiers.add(argument.value);
      }
      if (!collectInlineTypes || !(node instanceof Identifier) || !node.name.includes("import(")) return;
      for (const { moduleName, exportedName, bindingName } of inlineTypeReferences(node.name)) {
        const specifiers = byModule.get(moduleName) ?? new Map<string, ImportSpecifier>();
        specifiers.set(exportedName, new ImportSpecifier(new Identifier(exportedName), new Identifier(bindingName), true));
        byModule.set(moduleName, specifiers);
      }
    });
  }
  const references = {
    inlineTypes: [...byModule].map(([moduleName, specifiers]) =>
      new ImportStatement([...specifiers.values()], new StringLiteral(moduleName), undefined, undefined, true)
    ),
    dynamicSpecifiers: [...dynamicSpecifiers]
  };
  moduleImportReferencesByAst.set(ast, references);
  return references;
}

export function inlineTypeImports(ast: Program): readonly ImportStatement[] {
  return moduleImportReferences(ast).inlineTypes;
}
