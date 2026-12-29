import { ExportStatement, NamespaceStatement, NodeKind } from "compiler/syntax/ast";
import type { AnnotationStatement, ClassStatement, EnumStatement, FunctionStatement, InterfaceStatement, Node, Statement, TypeAliasStatement, VarStatement } from "compiler/syntax/ast";
import { walkAst } from "compiler/syntax/traversal";

export interface DeclarationIndex {
  annotations: AnnotationStatement[];
  classes: ClassStatement[];
  enums: EnumStatement[];
  functions: FunctionStatement[];
  globalDeclarations: Statement[];
  interfaces: InterfaceStatement[];
  namespaces: NamespaceStatement[];
  nestedNamespaceDeclarations: Statement[];
  typeAliases: TypeAliasStatement[];
  vars: VarStatement[];
}

const declarationIndexCache = new WeakMap<object, DeclarationIndex>();

function unwrapExportedDeclaration(statement: Statement): Statement | undefined {
  return statement instanceof ExportStatement
    ? (statement as ExportStatement).declaration
    : statement;
}

export function declarationIndexForStatements(statements: readonly Statement[]): DeclarationIndex {
  const cached = declarationIndexCache.get(statements);
  if (cached) {
    return cached;
  }

  const index: DeclarationIndex = {
    annotations: [],
    classes: [],
    enums: [],
    functions: [],
    globalDeclarations: [],
    interfaces: [],
    namespaces: [],
    nestedNamespaceDeclarations: [],
    typeAliases: [],
    vars: []
  };

  const collectNestedNamespaceDeclarations = (items: readonly Statement[]): void => {
    const pendingItems: Statement[] = [...items];
    while (pendingItems.length > 0) {
      const statement = pendingItems.pop()!;
      const candidate: Statement | undefined = unwrapExportedDeclaration(statement);
      if (!(candidate instanceof NamespaceStatement)) {
        continue;
      }
      const namespaceStatement = candidate as NamespaceStatement;
      index.nestedNamespaceDeclarations.push(...namespaceStatement.body.body);
      pendingItems.push(...namespaceStatement.body.body);
    }
  };

  const collect = (items: readonly Statement[]): void => {
    for (const statement of items) {
      const candidate: Statement | undefined = unwrapExportedDeclaration(statement);
      if (!candidate) {
        continue;
      }

      switch (candidate.kind) {
        case NodeKind.AnnotationStatement:
          index.annotations.push(candidate as AnnotationStatement);
          index.globalDeclarations.push(candidate);
          break;
        case NodeKind.ClassStatement:
          index.classes.push(candidate as ClassStatement);
          index.globalDeclarations.push(candidate);
          break;
        case NodeKind.EnumStatement:
          index.enums.push(candidate as EnumStatement);
          index.globalDeclarations.push(candidate);
          break;
        case NodeKind.FunctionStatement:
          index.functions.push(candidate as FunctionStatement);
          index.globalDeclarations.push(candidate);
          break;
        case NodeKind.ImportStatement:
          index.globalDeclarations.push(candidate);
          break;
        case NodeKind.InterfaceStatement:
          index.interfaces.push(candidate as InterfaceStatement);
          index.globalDeclarations.push(candidate);
          break;
        case NodeKind.NamespaceStatement: {
          const namespaceStatement = candidate as NamespaceStatement;
          index.namespaces.push(namespaceStatement);
          index.globalDeclarations.push(namespaceStatement);
          break;
        }
        case NodeKind.TypeAliasStatement:
          index.typeAliases.push(candidate as TypeAliasStatement);
          index.globalDeclarations.push(candidate);
          break;
        case NodeKind.VarStatement:
          index.vars.push(candidate as VarStatement);
          index.globalDeclarations.push(candidate);
          break;
        default:
          break;
      }
    }
  };

  collect(statements);
  collectNestedNamespaceDeclarations(statements);
  declarationIndexCache.set(statements, index);
  return index;
}

export interface ExternalDeclarationPath {
  filePath: string;
  order: number;
}

/** Index the immutable declaration trees shared by the checkers in a compilation. */
export class ExternalDeclarationIndex {
  private readonly indexedStatements = new WeakSet<Statement>();
  private readonly statementsByNode = new WeakMap<Node, Statement | Statement[]>();

  add(statement: Statement): void {
    if (this.indexedStatements.has(statement)) return;
    this.indexedStatements.add(statement);
    walkAst(statement, (node) => {
      const existing = this.statementsByNode.get(node);
      if (!existing) this.statementsByNode.set(node, statement);
      else if (Array.isArray(existing)) existing.push(statement);
      else this.statementsByNode.set(node, [existing, statement]);
    });
  }

  contains(node: Node, declarations: ReadonlySet<Statement>): boolean {
    const statements = this.statementsByNode.get(node);
    if (!statements) return false;
    if (Array.isArray(statements)) return statements.some((statement) => declarations.has(statement));
    return declarations.has(statements);
  }

  filePath(node: Node, locations: ReadonlyMap<Statement, ExternalDeclarationPath>): string | undefined {
    const statements = this.statementsByNode.get(node);
    if (!statements) return undefined;
    if (!Array.isArray(statements)) return locations.get(statements)?.filePath;

    // A synthesized declaration may share nodes with another file. Only
    // examine owners of this node, preserving this checker's last match.
    let latest: ExternalDeclarationPath | undefined;
    for (const statement of statements) {
      const location = locations.get(statement);
      if (location && (!latest || location.order > latest.order)) latest = location;
    }
    return latest?.filePath;
  }
}
