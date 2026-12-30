import type { Identifier, ImportStatement, Program, Statement, StringLiteral } from "compiler/syntax/ast";
import type { ImportedSymbolResolution } from "./importedSymbols";
import { resolveDeclarationImport, type ModuleResolutionOptions } from "./moduleResolution";
import { importableTopLevelDeclarationNames } from "./navigation";
import { isNodeBuiltin, nodeBuiltinSpecifierCandidates } from "./nodeBuiltins";
import { resolveNodeModulesTypingsPath } from "./nodeTypes";

interface ImportDiagnostic<Node> {
  node: Node;
  message: string;
}

interface ImportBindings {
  importedSymbols: ReadonlyMap<string, ImportedSymbolResolution>;
  invalidImportedBindings: ReadonlySet<string>;
  ambientModuleDeclarations: ReadonlyMap<string, Statement[]>;
}

export async function diagnoseMissingModules(
  path: string,
  imports: readonly ImportStatement[],
  options: ModuleResolutionOptions,
  ambient: ReadonlyMap<string, Statement[]>
): Promise<ImportDiagnostic<StringLiteral>[]> {
  const issues: ImportDiagnostic<StringLiteral>[] = [];
  for (const statement of imports) {
    const specifier = statement.from.value;
    if (isNodeBuiltin(specifier) || nodeBuiltinSpecifierCandidates(specifier).some(name => ambient.has(name))) continue;
    if (await resolveDeclarationImport(path, specifier, options)) continue;
    if (await resolveNodeModulesTypingsPath(path, specifier, options)) continue;
    issues.push({ node: statement.from, message: `Cannot find module '${specifier}'` });
  }
  return issues;
}

export async function diagnoseImports(
  path: string,
  imports: readonly ImportStatement[],
  options: ModuleResolutionOptions,
  bindings: ImportBindings,
  program: (target: string) => Promise<Program | null>,
  ambientHasExport: (specifier: string, name: string, declarations: ReadonlyMap<string, Statement[]>) => boolean
): Promise<ImportDiagnostic<Identifier>[]> {
  const issues: ImportDiagnostic<Identifier>[] = [];
  const exportsByPath = new Map<string, Set<string>>();
  for (const statement of imports) {
    const pending = statement.specifiers.filter(binding => {
      const symbol = bindings.importedSymbols?.get((binding.local ?? binding.imported).name);
      return !symbol || symbol.invalid || !(symbol.type || symbol.displayType || symbol.typeAlias || symbol.declarationOrigin);
    });
    if (pending.length === 0) continue;
    const specifier = statement.from.value;
    const target = await resolveDeclarationImport(path, specifier, options);
    if (!target && !bindings.ambientModuleDeclarations) continue;
    for (const binding of pending) {
      const name = binding.imported.name;
      if (!bindings.invalidImportedBindings.has((binding.local ?? binding.imported).name)) {
        if (target) {
          let names = exportsByPath.get(target);
          if (!names) {
            const ast = await program(target);
            names = new Set((ast?.body ?? []).flatMap(node => importableTopLevelDeclarationNames(node, target)));
            exportsByPath.set(target, names);
          }
          if (names.has(name)) continue;
        } else if (ambientHasExport(specifier, name, bindings.ambientModuleDeclarations)) {
          continue;
        }
      }
      issues.push({ node: binding.imported, message: `Module '${specifier}' has no exported symbol '${name}'` });
    }
  }
  return issues;
}
