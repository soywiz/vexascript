import {
  BlockStatement,
  ClassStatement,
  ExportStatement,
  FunctionParameter,
  FunctionStatement,
  Identifier,
  ImportStatement,
  InterfaceStatement,
  NamespaceStatement,
  Program,
  Statement
} from "compiler/syntax/ast";
import { TokenCommentKind } from "compiler/lexer/tokenizer";
import { nodeBuiltinSpecifierCandidates } from "compiler/modulegraph/moduleResolution";

export interface DocumentationInfo {
  text: string;
  deprecated: boolean;
}

export function documentationContainsDeprecatedTag(text: string): boolean {
  return /(^|\n)\s*@deprecated\b/.test(text);
}

function documentationInfoFromText(text: string | undefined): DocumentationInfo | undefined {
  if (!text) {
    return undefined;
  }
  return {
    text,
    deprecated: documentationContainsDeprecatedTag(text)
  };
}

export function readDocumentationFromIdentifier(identifier: Identifier): string | undefined {
  return readDocumentationInfoFromIdentifier(identifier)?.text;
}

export function readDocumentationInfoFromIdentifier(identifier: Identifier): DocumentationInfo | undefined {
  const comments = identifier.firstToken?.leadingComments;
  if (!comments || comments.length === 0) {
    return undefined;
  }

  const lineDocumentation: string[] = [];
  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index];
    if (!comment || comment.kind !== TokenCommentKind.LINE || !comment.value.startsWith("///")) {
      if (lineDocumentation.length > 0) {
        break;
      }
      continue;
    }

    lineDocumentation.unshift(comment.value.replace(/^\/\/\/\s?/, "").trimEnd());
  }

  const normalizedLineDocumentation = lineDocumentation.join("\n").trim();
  if (normalizedLineDocumentation.length > 0) {
    return documentationInfoFromText(normalizedLineDocumentation);
  }

  for (let index = comments.length - 1; index >= 0; index -= 1) {
    const comment = comments[index];
    if (!comment || comment.kind !== TokenCommentKind.BLOCK || !comment.value.startsWith("/**")) {
      continue;
    }

    const withoutMarkers = comment.value
      .replace(/^\/\*\*/, "")
      .replace(/\*\/$/, "");
    const lines = withoutMarkers
      .split("\n")
      .map((line) => line.replace(/^\s*\*\s?/, "").trimEnd());
    const normalized = lines.join("\n").trim();
    if (normalized.length > 0) {
      return documentationInfoFromText(normalized);
    }
  }

  return undefined;
}

type NamedDocumentationNode = {
  firstToken?: Identifier["firstToken"];
  name?: Identifier;
};

export function readDocumentationFromNamedNode(node: NamedDocumentationNode): string | undefined {
  return readDocumentationInfoFromNamedNode(node)?.text;
}

export function readDocumentationInfoFromNamedNode(node: NamedDocumentationNode): DocumentationInfo | undefined {
  return readDocumentationInfoFromNodeFirstToken(node) ?? (node.name ? readDocumentationInfoFromIdentifier(node.name) : undefined);
}

export function readDocumentationFromFunctionParameter(parameter: FunctionParameter): string | undefined {
  return readDocumentationInfoFromFunctionParameter(parameter)?.text;
}

export function readDocumentationInfoFromFunctionParameter(parameter: FunctionParameter): DocumentationInfo | undefined {
  if (parameter.name instanceof Identifier) {
    return readDocumentationInfoFromNamedNode({
      firstToken: parameter.firstToken,
      name: parameter.name
    });
  }
  return readDocumentationInfoFromNodeFirstToken(parameter);
}

export function readDocumentationFromParameterLike(parameter: {
  firstToken?: Identifier["firstToken"];
  name: FunctionParameter["name"] | Identifier;
}): string | undefined {
  return readDocumentationInfoFromParameterLike(parameter)?.text;
}

export function readDocumentationInfoFromParameterLike(parameter: {
  firstToken?: Identifier["firstToken"];
  name: FunctionParameter["name"] | Identifier;
}): DocumentationInfo | undefined {
  if (parameter.name instanceof Identifier) {
    return readDocumentationInfoFromNamedNode({
      firstToken: parameter.firstToken,
      name: parameter.name
    });
  }
  return readDocumentationInfoFromNodeFirstToken(parameter);
}

export function identifiersMatch(left: Identifier, right: Identifier): boolean {
  if (left === right) {
    return true;
  }
  if (left.name !== right.name) {
    return false;
  }

  const leftStart = left.firstToken?.range.start;
  const rightStart = right.firstToken?.range.start;
  const leftEnd = left.lastToken?.range.end;
  const rightEnd = right.lastToken?.range.end;
  if (leftStart && rightStart && leftEnd && rightEnd) {
    return (
      leftStart.line === rightStart.line &&
      leftStart.column === rightStart.column &&
      leftEnd.line === rightEnd.line &&
      leftEnd.column === rightEnd.column
    );
  }

  return true;
}

function readDocumentationInfoFromNodeFirstToken(node: { firstToken?: Identifier["firstToken"] }): DocumentationInfo | undefined {
  const firstToken = node.firstToken;
  if (!firstToken) {
    return undefined;
  }
  const identifier = new Identifier("");
  identifier.firstToken = firstToken;
  if (node.firstToken) identifier.lastToken = node.firstToken;
  return readDocumentationInfoFromIdentifier(identifier);
}

function readDocumentationInfoFromStatement(
  statement: Statement,
  identifier: Identifier
): DocumentationInfo | undefined {
  if (statement instanceof FunctionStatement && identifiersMatch((statement as FunctionStatement).name, identifier)) {
    return readDocumentationInfoFromNodeFirstToken(statement) ?? readDocumentationInfoFromIdentifier((statement as FunctionStatement).name);
  }

  if (statement instanceof ClassStatement) {
    const classStatement = statement as ClassStatement;
    if (identifiersMatch(classStatement.name, identifier)) {
      return readDocumentationInfoFromNodeFirstToken(classStatement) ?? readDocumentationInfoFromIdentifier(classStatement.name);
    }
    for (const member of classStatement.members) {
      if (identifiersMatch(member.name, identifier)) {
        return readDocumentationInfoFromNodeFirstToken(member) ?? readDocumentationInfoFromIdentifier(member.name);
      }
    }
  }

  if (statement instanceof InterfaceStatement) {
    const interfaceStatement = statement as InterfaceStatement;
    if (identifiersMatch(interfaceStatement.name, identifier)) {
      return readDocumentationInfoFromNodeFirstToken(interfaceStatement) ?? readDocumentationInfoFromIdentifier(interfaceStatement.name);
    }
    for (const member of interfaceStatement.members) {
      if (identifiersMatch(member.name, identifier)) {
        return readDocumentationInfoFromNodeFirstToken(member) ?? readDocumentationInfoFromIdentifier(member.name);
      }
    }
  }

  if (statement instanceof NamespaceStatement) {
    const namespaceStatement = statement as NamespaceStatement;
    if (namespaceStatement.body instanceof BlockStatement) {
      for (const child of namespaceStatement.body.body) {
        const documentation = readDocumentationInfoFromStatement(child, identifier);
        if (documentation) {
          return documentation;
        }
      }
      return undefined;
    }
    return readDocumentationInfoFromStatement(namespaceStatement.body, identifier);
  }

  if (statement instanceof ExportStatement) {
    const exported = statement as ExportStatement;
    if (exported.declaration) {
      const declarationDocumentation = readDocumentationInfoFromStatement(exported.declaration, identifier);
      if (declarationDocumentation) {
        return declarationDocumentation;
      }

      if (exported.declaration instanceof FunctionStatement) {
        const functionStatement = exported.declaration as FunctionStatement;
        if (identifiersMatch(functionStatement.name, identifier)) {
          return readDocumentationInfoFromNodeFirstToken(exported);
        }
      }

      if (exported.declaration instanceof ClassStatement) {
        const classStatement = exported.declaration as ClassStatement;
        if (identifiersMatch(classStatement.name, identifier)) {
          return readDocumentationInfoFromNodeFirstToken(exported);
        }
      }

      if (exported.declaration instanceof InterfaceStatement) {
        const interfaceStatement = exported.declaration as InterfaceStatement;
        if (identifiersMatch(interfaceStatement.name, identifier)) {
          return readDocumentationInfoFromNodeFirstToken(exported);
        }
      }
    }
  }

  return undefined;
}

export function readDocumentationFromProgramDeclaration(
  program: Program,
  identifier: Identifier
): string | undefined {
  return readDocumentationInfoFromProgramDeclaration(program, identifier)?.text;
}

export function readDocumentationInfoFromProgramDeclaration(
  program: Program,
  identifier: Identifier
): DocumentationInfo | undefined {
  for (const statement of program.body) {
    const documentation = readDocumentationInfoFromStatement(statement, identifier);
    if (documentation) {
      return documentation;
    }
  }
  return readDocumentationInfoFromIdentifier(identifier);
}

function importedDocumentationCandidates(
  program: Program,
  identifier: Identifier
): { importPath: string; importedName: string }[] {
  const matches: { importPath: string; importedName: string }[] = [];
  for (const statement of program.body) {
    if (!(statement instanceof ImportStatement)) {
      continue;
    }
    const importStatement = statement as Statement & {
      from: { value: string };
      specifiers: Array<{ imported: Identifier; local?: Identifier }>;
    };
    for (const specifier of importStatement.specifiers) {
      if (specifier.imported === identifier || specifier.local === identifier) {
        matches.push({
          importPath: importStatement.from.value,
          importedName: specifier.imported.name
        });
      }
    }
  }
  return matches;
}

function readDocumentationInfoFromStatementsByName(
  statements: readonly Statement[],
  name: string
): DocumentationInfo | undefined {
  return readDocumentationInfoFromProgramDeclaration(
    new Program([...statements]),
    new Identifier(name)
  );
}

export function readDocumentationForSymbol(
  program: Program,
  identifier: Identifier,
  options: {
    externalDeclarations?: readonly Statement[] | undefined;
    ambientModuleDeclarations?: ReadonlyMap<string, Statement[]> | undefined;
  } = {}
): string | undefined {
  return readDocumentationInfoForSymbol(program, identifier, options)?.text;
}

export function readDocumentationInfoForSymbol(
  program: Program,
  identifier: Identifier,
  options: {
    externalDeclarations?: readonly Statement[] | undefined;
    ambientModuleDeclarations?: ReadonlyMap<string, Statement[]> | undefined;
  } = {}
): DocumentationInfo | undefined {
  const localDocumentation = readDocumentationInfoFromProgramDeclaration(program, identifier);
  if (localDocumentation) {
    return localDocumentation;
  }

  for (const candidate of importedDocumentationCandidates(program, identifier)) {
    const externalDocumentation = options.externalDeclarations
      ? readDocumentationInfoFromStatementsByName(options.externalDeclarations, candidate.importedName)
      : undefined;
    if (externalDocumentation) {
      return externalDocumentation;
    }

    for (const moduleName of nodeBuiltinSpecifierCandidates(candidate.importPath)) {
      const ambientDeclarations = options.ambientModuleDeclarations?.get(moduleName);
      if (!ambientDeclarations) {
        continue;
      }
      const ambientDocumentation = readDocumentationInfoFromStatementsByName(
        ambientDeclarations,
        candidate.importedName
      );
      if (ambientDocumentation) {
        return ambientDocumentation;
      }
    }
  }

  return readDocumentationInfoFromIdentifier(identifier);
}
