import {
  BlockStatement,
  ClassMethodMember,
  ClassStatement,
  ExportStatement,
  FunctionParameter,
  FunctionStatement,
  Identifier,
  InterfaceMethodMember,
  InterfaceStatement,
  NamespaceStatement,
  Program,
  Statement
} from "compiler/syntax/ast";
import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { TokenCommentKind, type TokenComment, type SourcePosition, type SourceRange } from "compiler/lexer/tokenizer";
import { containsPosition, fromSourceRange } from "./ranges";
import { identifiersMatch } from "./documentation";

export interface DocumentationParameterReference {
  parameter: FunctionParameter;
  referenceName: string;
  referenceRange: SourceRange;
}

interface ParameterDocumentationContext {
  parameter: FunctionParameter;
  referenceName: string;
  comments: TokenComment[] | undefined;
}

function parameterIdentifierMatches(parameter: FunctionParameter, identifier: Identifier): Identifier | null {
  return bindingIdentifiers(parameter.name).find((candidate) => identifiersMatch(candidate, identifier)) ?? null;
}

export function documentationIdentifier(reference: DocumentationParameterReference): Identifier | undefined {
  return bindingIdentifiers(reference.parameter.name).find(identifier => identifier.name === reference.referenceName);
}

function advancePosition(position: SourcePosition, text: string): SourcePosition {
  let line = position.line;
  let column = position.column;
  let offset = position.offset;
  for (const character of text) {
    offset += character.length;
    if (character === "\n") {
      line += 1;
      column = 0;
      continue;
    }
    column += character.length;
  }
  return { offset, line, column };
}

function documentationReferenceMatches(comment: TokenComment): Iterable<DocumentationParameterReferenceMatch> {
  return findDocumentationReferenceMatches(comment.value, comment.range.start);
}

interface DocumentationParameterReferenceMatch {
  referenceName: string;
  referenceRange: SourceRange;
}

function* findDocumentationReferenceMatches(
  text: string,
  start: SourcePosition
): Iterable<DocumentationParameterReferenceMatch> {
  const pattern = /\[([A-Za-z_][A-Za-z0-9_]*)\]/g;
  for (const match of text.matchAll(pattern)) {
    const fullMatch = match[0];
    const referenceName = match[1];
    const matchIndex = match.index;
    if (!fullMatch || referenceName === undefined || matchIndex === undefined) {
      continue;
    }
    const before = text.slice(0, matchIndex);
    const bracketStart = advancePosition(start, before);
    const matchStart = advancePosition(bracketStart, "[");
    const matchEnd = advancePosition(matchStart, referenceName);
    yield {
      referenceName,
      referenceRange: {
        start: matchStart,
        end: matchEnd
      }
    };
  }
}

function findParameterByName(parameters: FunctionParameter[], referenceName: string): FunctionParameter | null {
  for (const parameter of parameters) {
    if (bindingIdentifiers(parameter.name).some((identifier) => identifier.name === referenceName)) {
      return parameter;
    }
  }
  return null;
}

function collectDocumentationReferenceRanges(
  comments: TokenComment[] | undefined,
  referenceName: string
): SourceRange[] {
  if (!comments || comments.length === 0) {
    return [];
  }

  const ranges: SourceRange[] = [];
  for (const comment of comments) {
    if (
      (comment.kind !== TokenCommentKind.LINE || !comment.value.startsWith("///")) &&
      (comment.kind !== TokenCommentKind.BLOCK || !comment.value.startsWith("/**"))
    ) {
      continue;
    }

    for (const match of documentationReferenceMatches(comment)) {
      if (match.referenceName === referenceName) {
        ranges.push(match.referenceRange);
      }
    }
  }

  return ranges;
}

function findParameterReferenceInComments(
  comments: TokenComment[] | undefined,
  parameters: FunctionParameter[],
  line: number,
  character: number
): DocumentationParameterReference | null {
  if (!comments || comments.length === 0 || parameters.length === 0) {
    return null;
  }

  for (const comment of comments) {
    if (
      (comment.kind !== TokenCommentKind.LINE || !comment.value.startsWith("///")) &&
      (comment.kind !== TokenCommentKind.BLOCK || !comment.value.startsWith("/**"))
    ) {
      continue;
    }
    if (!containsPosition(fromSourceRange(comment.range), { line, character })) {
      continue;
    }

    for (const match of documentationReferenceMatches(comment)) {
      if (!containsPosition(fromSourceRange(match.referenceRange), { line, character })) {
        continue;
      }
      const parameter = findParameterByName(parameters, match.referenceName);
      if (!parameter) {
        return null;
      }
      return {
        parameter,
        referenceName: match.referenceName,
        referenceRange: match.referenceRange
      };
    }
  }

  return null;
}

function findParameterReferenceInStatement(
  statement: Statement,
  line: number,
  character: number
): DocumentationParameterReference | null {
  if (statement instanceof FunctionStatement) {
    return findParameterReferenceInComments(statement.firstToken?.leadingComments, (statement as FunctionStatement).parameters, line, character);
  }

  if (statement instanceof ClassStatement) {
    const classStatement = statement as ClassStatement;
    for (const member of classStatement.members) {
      if (!(member instanceof ClassMethodMember)) {
        continue;
      }
      const reference = findParameterReferenceInComments(member.firstToken?.leadingComments, member.parameters, line, character);
      if (reference) {
        return reference;
      }
    }
  }

  if (statement instanceof InterfaceStatement) {
    const interfaceStatement = statement as InterfaceStatement;
    for (const member of interfaceStatement.members) {
      if (!(member instanceof InterfaceMethodMember)) {
        continue;
      }
      const reference = findParameterReferenceInComments(member.firstToken?.leadingComments, member.parameters, line, character);
      if (reference) {
        return reference;
      }
    }
  }

  if (statement instanceof NamespaceStatement) {
    const namespaceStatement = statement as NamespaceStatement;
    if (namespaceStatement.body instanceof BlockStatement) {
      for (const child of namespaceStatement.body.body) {
        const reference = findParameterReferenceInStatement(child, line, character);
        if (reference) {
          return reference;
        }
      }
      return null;
    }
    return findParameterReferenceInStatement(namespaceStatement.body, line, character);
  }

  if (statement instanceof ExportStatement) {
    const exported = statement as ExportStatement;
    if (exported.declaration) {
      return findParameterReferenceInStatement(exported.declaration, line, character);
    }
  }

  return null;
}

function findParameterDocumentationContextInStatement(
  statement: Statement,
  identifier: Identifier
): ParameterDocumentationContext | null {
  if (statement instanceof FunctionStatement) {
    for (const parameter of (statement as FunctionStatement).parameters) {
      const matchingIdentifier = parameterIdentifierMatches(parameter, identifier);
      if (matchingIdentifier) {
        return {
          parameter,
          referenceName: matchingIdentifier.name,
          comments: statement.firstToken?.leadingComments
        };
      }
    }
    return null;
  }

  if (statement instanceof ClassStatement) {
    const classStatement = statement as ClassStatement;
    for (const member of classStatement.members) {
      if (!(member instanceof ClassMethodMember)) {
        continue;
      }
      for (const parameter of member.parameters) {
        const matchingIdentifier = parameterIdentifierMatches(parameter, identifier);
        if (matchingIdentifier) {
          return {
            parameter,
            referenceName: matchingIdentifier.name,
            comments: member.firstToken?.leadingComments
          };
        }
      }
    }
    return null;
  }

  if (statement instanceof InterfaceStatement) {
    const interfaceStatement = statement as InterfaceStatement;
    for (const member of interfaceStatement.members) {
      if (!(member instanceof InterfaceMethodMember)) {
        continue;
      }
      for (const parameter of member.parameters) {
        const matchingIdentifier = parameterIdentifierMatches(parameter, identifier);
        if (matchingIdentifier) {
          return {
            parameter,
            referenceName: matchingIdentifier.name,
            comments: member.firstToken?.leadingComments
          };
        }
      }
    }
    return null;
  }

  if (statement instanceof NamespaceStatement) {
    const namespaceStatement = statement as NamespaceStatement;
    if (namespaceStatement.body instanceof BlockStatement) {
      for (const child of namespaceStatement.body.body) {
        const context = findParameterDocumentationContextInStatement(child, identifier);
        if (context) {
          return context;
        }
      }
      return null;
    }
    return findParameterDocumentationContextInStatement(namespaceStatement.body, identifier);
  }

  if (statement instanceof ExportStatement) {
    const exported = statement as ExportStatement;
    if (exported.declaration) {
      return findParameterDocumentationContextInStatement(exported.declaration, identifier);
    }
  }

  return null;
}

export function findDocumentationParameterReference(
  program: Program,
  line: number,
  character: number
): DocumentationParameterReference | null {
  for (const statement of program.body) {
    const reference = findParameterReferenceInStatement(statement, line, character);
    if (reference) {
      return reference;
    }
  }
  return null;
}

export function findDocumentationReferenceRangesForIdentifier(
  program: Program,
  identifier: Identifier
): SourceRange[] {
  for (const statement of program.body) {
    const context = findParameterDocumentationContextInStatement(statement, identifier);
    if (!context) {
      continue;
    }
    return collectDocumentationReferenceRanges(
      context.comments,
      context.referenceName
    );
  }
  return [];
}
