import { BlockStatement, ClassFieldMember, FunctionExpression, Identifier, JsxAttribute, JsxElement, JsxExpressionContainer, JsxFragment, JsxSpreadAttribute, MemberExpression, NodeKind, ObjectSpreadProperty, VarStatement } from "compiler/syntax/ast";
import type { AnnotationApplication, AnnotationStatement, ArrayLiteral, ArrowFunctionExpression, AsExpression, AssignmentExpression, BinaryExpression, CallExpression, CatchClause, ChainExpression, ClassMethodMember, ClassStatement, CommaExpression, ConditionalExpression, DoWhileStatement, EnumStatement, ExportStatement, Expr, ExprStatement, ForStatement, FunctionParameter, FunctionStatement, IfStatement, ImportStatement, LabeledStatement, NamespaceStatement, NewExpression, NonNullExpression, ObjectLiteral, ObjectProperty, Program, RangeExpression, ReturnStatement, SatisfiesExpression, Statement, SwitchStatement, ThrowStatement, TryStatement, UnaryExpression, UpdateExpression, VarDeclarator, WhileStatement, WithStatement } from "compiler/syntax/ast";
import { bindingElements, bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import type { ArrayComprehension } from "compiler/syntax/ast";

import { parseSource } from "compiler/parse";
import type { TextDocument } from "vscode-languageserver-textdocument";
import type { Analysis } from "compiler/analysis/Analysis";
import type { Token, TokenizeLanguage } from "compiler/lexer/tokenizer";
import { SourceRange, tokenize, TokenType } from "compiler/lexer/tokenizer";
import type { SemanticTokens, SemanticTokensLegend } from "vscode-languageserver";
import { VEXA_KEYWORD_CONTROLS } from "../syntax/highlighting";
import { comparePosition, type Position } from "./ranges";

class SimpleSemanticTokensBuilder {
  private readonly data: number[] = [];
  private previousLine = 0;
  private previousCharacter = 0;

  push(
    line: number,
    character: number,
    length: number,
    tokenType: number,
    tokenModifiers: number
  ): void {
    const deltaLine = line - this.previousLine;
    const deltaCharacter = deltaLine === 0
      ? character - this.previousCharacter
      : character;
    this.data.push(deltaLine, deltaCharacter, length, tokenType, tokenModifiers);
    this.previousLine = line;
    this.previousCharacter = character;
  }

  build(): SemanticTokens {
    return { data: this.data };
  }
}

const TOKEN_TYPES = [
  "keyword",
  "keywordControl",
  "keywordModifier",
  "keywordFunction",
  "keywordType",
  "variable",
  "parameter",
  "function",
  "method",
  "class",
  "enumMember",
  "property",
  "namespace",
  "type",
  "annotation",
  "number",
  "string",
  "operator",
  "regexp",
  "regexpDelimiter",
  "regexpEscape",
  "regexpCharacterClass",
  "regexpSpecial",
  "regexpFlag",
  "jsxAttribute",
  "stringLiteral"
] as const;

const TOKEN_MODIFIERS = [
  "deprecated"
] as const;

type TokenTypeName = (typeof TOKEN_TYPES)[number];
type TokenModifierName = (typeof TOKEN_MODIFIERS)[number];

const TOKEN_MODIFIER_INDEX: Record<TokenModifierName, number> = TOKEN_MODIFIERS.reduce(
  (indexByType, tokenModifier, index) => {
    indexByType[tokenModifier] = index;
    return indexByType;
  },
  {} as Record<TokenModifierName, number>
);

export const DEPRECATED_TOKEN_MODIFIER = 1 << TOKEN_MODIFIER_INDEX.deprecated;

const TOKEN_TYPE_INDEX: Record<TokenTypeName, number> = TOKEN_TYPES.reduce(
  (indexByType, tokenType, index) => {
    indexByType[tokenType] = index;
    return indexByType;
  },
  {} as Record<TokenTypeName, number>
);

export const VEXA_SEMANTIC_TOKENS_LEGEND: SemanticTokensLegend = {
  tokenTypes: Array.from<string>(TOKEN_TYPES),
  tokenModifiers: Array.from<string>(TOKEN_MODIFIERS)
};

const CONTROL_KEYWORDS = new Set([
  ...VEXA_KEYWORD_CONTROLS,
  "debugger",
  "of"
]);

const MODIFIER_KEYWORDS = new Set([
  "readonly",
  "public",
  "private",
  "protected",
  "static",
  "abstract",
  "get",
  "set",
  "init",
  "async",
  "sync",
  "fun",
  "fn",
  "func",
  "function",
  "let",
  "var",
  "val",
  "const"
]);

const FUNCTION_KEYWORDS = new Set<string>();

const TYPE_KEYWORDS = new Set([
  "declare",
  "namespace",
  "enum",
  "import",
  "from",
  "as",
  "export",
  "class",
  "interface",
  "annotation",
  "type",
  "infer",
  "extends",
  "implements",
  "override",
  "yield",
  "keyof",
  "int",
  "number",
  "numeric",
  "string",
  "boolean",
  "bigint",
  "long",
  "true",
  "false",
  "null",
  "undefined"
]);

const OPERATOR_SYMBOLS = new Set([
  "+",
  "-",
  "*",
  "/",
  "%",
  "**",
  "<<",
  ">>",
  ">>>",
  "<",
  "<=",
  ">",
  ">=",
  "==",
  "!=",
  "===",
  "!==",
  "&",
  "|",
  "^",
  "&&",
  "||",
  "??",
  "=",
  "+=",
  "-=",
  "%=",
  "**=",
  "*=",
  "/=",
  "&=",
  "^=",
  "|=",
  "&&=",
  "||=",
  "??=",
  "=>",
  "->",
  "<=>",
  "?.",
  "!.",
  "::",
  "??",
  "<<=",
  ">>=",
  ">>>=",
  "!",
  "~",
  "++",
  "--",
  "?",
  ":",
  "...",
  "..<",
  ".."
]);

interface DocumentRange {
  start: Position;
  end: Position;
}

interface SemanticTokenParams {
  text: string;
  ast?: Program | null;
  analysis?: Analysis | null;
  jsx?: boolean;
  language?: TokenizeLanguage;
  range?: DocumentRange;
  tokenModifiersByRangeKey?: ReadonlyMap<string, number>;
}

export function semanticTokenRangeKey(range: SourceRange): string {
  return `${range.start.offset}:${range.end.offset}`;
}

function identifierRangeKey(identifier: Identifier): string | null {
  if (!identifier.firstToken || !identifier.lastToken) {
    return null;
  }
  return `${identifier.firstToken.range.start.offset}:${identifier.lastToken.range.end.offset}`;
}

function firstTokenRangeKey(node: { firstToken?: Token }): string | null {
  return node.firstToken ? semanticTokenRangeKey(node.firstToken.range) : null;
}

function markIdentifier(
  kinds: Map<string, TokenTypeName>,
  identifier: Identifier | undefined,
  tokenType: TokenTypeName
): void {
  if (!identifier) {
    return;
  }
  const key = identifierRangeKey(identifier);
  if (!key) {
    return;
  }
  kinds.set(key, tokenType);
}

function markTypeAnnotation(kinds: Map<string, TokenTypeName>, typeAnnotation?: Identifier): void {
  if (!typeAnnotation) {
    return;
  }
  markIdentifier(kinds, typeAnnotation, "type");
}

function isPascalCaseIdentifier(identifier: Identifier | undefined): boolean {
  return identifier !== undefined && /^[A-Z]/.test(identifier.name);
}

function collectTokenKindsFromAst(program: Program, tokens: readonly Token[]): Map<string, TokenTypeName> {
  const kinds = new Map<string, TokenTypeName>();
  const tokenIndexByRange = new Map(
    tokens.map((token, index) => [semanticTokenRangeKey(token.range), index])
  );

  const markClosingJsxComponentTag = (element: JsxElement): void => {
    if (element.selfClosing || !element.lastToken) return;
    const endIndex = tokenIndexByRange.get(semanticTokenRangeKey(element.lastToken.range));
    if (endIndex === undefined) return;

    const identifiers: Token[] = [];
    for (let index = endIndex - 1; index >= 0; index -= 1) {
      const token = tokens[index]!;
      if (token.value === "/") {
        if (tokens[index - 1]?.value === "<") {
          for (const identifier of identifiers) {
            kinds.set(semanticTokenRangeKey(identifier.range), "function");
          }
        }
        return;
      }
      if (token.value === "<") return;
      if (token.type === TokenType.IDENTIFIER) identifiers.push(token);
    }
  };

  const visitVarDeclarator = (declaration: VarDeclarator): void => {
    for (const identifier of bindingIdentifiers(declaration.name)) markIdentifier(kinds, identifier, "variable");
    for (const element of bindingElements(declaration.name)) {
      if (element.computed && element.propertyName) visitExpression(element.propertyName);
      else if (element.propertyName instanceof Identifier) {
        markIdentifier(kinds, element.propertyName, "property");
      }
      if (element.initializer) visitExpression(element.initializer);
    }
    markTypeAnnotation(kinds, declaration.typeAnnotation);
    if (declaration.initializer) {
      visitExpression(declaration.initializer);
    }
  };

  const visitParameter = (parameter: FunctionParameter): void => {
    for (const identifier of bindingIdentifiers(parameter.name)) markIdentifier(kinds, identifier, "parameter");
    for (const element of bindingElements(parameter.name)) {
      if (element.computed && element.propertyName) visitExpression(element.propertyName);
      else if (element.propertyName instanceof Identifier) {
        markIdentifier(kinds, element.propertyName, "property");
      }
      if (element.initializer) visitExpression(element.initializer);
    }
    markTypeAnnotation(kinds, parameter.typeAnnotation);
    if (parameter.defaultValue) {
      visitExpression(parameter.defaultValue);
    }
  };

  const visitClassMember = (member: ClassFieldMember | ClassMethodMember): void => {
    visitAnnotations(member.annotations);
    if (member instanceof ClassFieldMember) {
      markIdentifier(kinds, member.name, "property");
      markTypeAnnotation(kinds, member.typeAnnotation);
      if (member.initializer) {
        visitExpression(member.initializer);
      }
      return;
    }

    markIdentifier(kinds, member.name, "method");
    for (const parameter of member.parameters) {
      if (member.name.name === "constructor" && (parameter.accessModifier !== undefined || parameter.isReadonly === true)) {
        if (parameter.name instanceof Identifier) markIdentifier(kinds, parameter.name, "property");
        markTypeAnnotation(kinds, parameter.typeAnnotation);
        if (parameter.defaultValue) {
          visitExpression(parameter.defaultValue);
        }
      } else {
        visitParameter(parameter);
      }
    }
    markTypeAnnotation(kinds, member.returnType);
    visitBlock(member.body);
  };

  const visitBlock = (block: BlockStatement): void => {
    for (const statement of block.body) {
      visitStatement(statement);
    }
  };

  const visitCatchClause = (catchClause: CatchClause): void => {
    if (catchClause.parameter) {
      for (const name of bindingIdentifiers(catchClause.parameter)) markIdentifier(kinds, name, "parameter");
      markTypeAnnotation(kinds, catchClause.typeAnnotation);
    }
    visitBlock(catchClause.body);
  };

  const visitStatement = (statement: Statement): void => {
    visitAnnotations(statement.annotations);
    switch (statement.kind) {
      case NodeKind.ExportStatement: {
        const exportStatement = statement as ExportStatement;
        if (exportStatement.namespaceExport) {
          markIdentifier(kinds, exportStatement.namespaceExport, "namespace");
        }
        for (const specifier of exportStatement.specifiers ?? []) {
          if (specifier.local) {
            markIdentifier(kinds, specifier.local, "variable");
          }
          markIdentifier(kinds, specifier.exported, "variable");
        }
        if (exportStatement.declaration) {
          visitStatement(exportStatement.declaration);
        }
        return;
      }
      case NodeKind.ImportStatement: {
        const importStatement = statement as ImportStatement;
        if (importStatement.defaultImport) {
          markIdentifier(kinds, importStatement.defaultImport, "variable");
        }
        if (importStatement.namespaceImport) {
          markIdentifier(kinds, importStatement.namespaceImport, "namespace");
        }
        for (const specifier of importStatement.specifiers) {
          const importedType: TokenTypeName = specifier.typeOnly || importStatement.typeOnly
            ? "type"
            : isPascalCaseIdentifier(specifier.imported)
              ? "class"
              : "variable";
          markIdentifier(kinds, specifier.imported, importedType);
          if (specifier.local) {
            markIdentifier(kinds, specifier.local, importedType);
          }
        }
        return;
      }
      case NodeKind.NamespaceStatement: {
        const namespaceStatement = statement as NamespaceStatement;
        for (const name of namespaceStatement.names ?? []) {
          markIdentifier(kinds, name, "namespace");
        }
        visitBlock(namespaceStatement.body);
        return;
      }
      case NodeKind.VarStatement: {
        const variableStatement = statement as VarStatement;
        if (variableStatement.declarations && variableStatement.declarations.length > 0) {
          for (const declaration of variableStatement.declarations) {
            visitVarDeclarator(declaration);
          }
        } else {
          for (const identifier of bindingIdentifiers(variableStatement.name)) markIdentifier(kinds, identifier, "variable");
          for (const element of bindingElements(variableStatement.name)) {
            if (element.computed && element.propertyName) visitExpression(element.propertyName);
            else if (element.propertyName instanceof Identifier) {
              markIdentifier(kinds, element.propertyName, "property");
            }
            if (element.initializer) visitExpression(element.initializer);
          }
          markTypeAnnotation(kinds, variableStatement.typeAnnotation);
          if (variableStatement.initializer) {
            visitExpression(variableStatement.initializer);
          }
        }
        return;
      }
      case NodeKind.FunctionStatement: {
        const functionStatement = statement as FunctionStatement;
        markIdentifier(kinds, functionStatement.name, "function");
        for (const parameter of functionStatement.parameters) {
          visitParameter(parameter);
        }
        markTypeAnnotation(kinds, functionStatement.returnType);
        visitBlock(functionStatement.body);
        return;
      }
      case NodeKind.ClassStatement: {
        const classStatement = statement as ClassStatement;
        markIdentifier(kinds, classStatement.name, "class");
        for (const parameter of classStatement.primaryConstructorParameters ?? []) {
          if (parameter.name instanceof Identifier) markIdentifier(kinds, parameter.name, "property");
          markTypeAnnotation(kinds, parameter.typeAnnotation);
          if (parameter.defaultValue) {
            visitExpression(parameter.defaultValue);
          }
        }
        for (const member of classStatement.members) {
          visitClassMember(member);
        }
        return;
      }
      case NodeKind.EnumStatement: {
        const enumStatement = statement as EnumStatement;
        markIdentifier(kinds, enumStatement.name, "class");
        for (const member of enumStatement.members) {
          markIdentifier(kinds, member.name, "enumMember");
          if (member.initializer) {
            visitExpression(member.initializer);
          }
        }
        return;
      }
      case NodeKind.AnnotationStatement: {
        const annotationStatement = statement as AnnotationStatement;
        markIdentifier(kinds, annotationStatement.name, "annotation");
        for (const parameter of annotationStatement.parameters) {
          visitParameter(parameter);
        }
        return;
      }
      case NodeKind.ExprStatement:
        visitExpression((statement as ExprStatement).expression);
        return;
      case NodeKind.BlockStatement:
        visitBlock(statement as BlockStatement);
        return;
      case NodeKind.WhileStatement: {
        const whileStatement = statement as WhileStatement;
        visitExpression(whileStatement.condition);
        visitStatement(whileStatement.body);
        return;
      }
      case NodeKind.WithStatement: {
        const withStatement = statement as WithStatement;
        visitExpression(withStatement.object);
        visitStatement(withStatement.body);
        return;
      }
      case NodeKind.LabeledStatement: {
        const labeled = statement as LabeledStatement;
        markIdentifier(kinds, labeled.label, "variable");
        visitStatement(labeled.body);
        return;
      }
      case NodeKind.DoWhileStatement: {
        const doWhileStatement = statement as DoWhileStatement;
        visitStatement(doWhileStatement.body);
        visitExpression(doWhileStatement.condition);
        return;
      }
      case NodeKind.ForStatement: {
        const forStatement = statement as ForStatement;
        if (forStatement.iterationKind && forStatement.iterator && forStatement.iterable) {
          if (forStatement.iterator instanceof VarStatement) {
            visitStatement(forStatement.iterator as VarStatement);
          } else if (forStatement.iterator instanceof Identifier) {
            markIdentifier(kinds, forStatement.iterator as Identifier, "variable");
          } else {
            visitExpression(forStatement.iterator as Expr);
          }
          visitExpression(forStatement.iterable);
          visitStatement(forStatement.body);
          return;
        }

        if (forStatement.initializer) {
          if (forStatement.initializer instanceof VarStatement) {
            visitStatement(forStatement.initializer as VarStatement);
          } else {
            visitExpression(forStatement.initializer as Expr);
          }
        }
        if (forStatement.condition) {
          visitExpression(forStatement.condition);
        }
        if (forStatement.update) {
          visitExpression(forStatement.update);
        }
        visitStatement(forStatement.body);
        return;
      }
      case NodeKind.IfStatement: {
        const ifStatement = statement as IfStatement;
        visitExpression(ifStatement.condition);
        visitStatement(ifStatement.thenBranch);
        if (ifStatement.elseBranch) {
          visitStatement(ifStatement.elseBranch);
        }
        return;
      }
      case NodeKind.SwitchStatement: {
        const switchStatement = statement as SwitchStatement;
        visitExpression(switchStatement.discriminant);
        for (const switchCase of switchStatement.cases) {
          if (switchCase.test) {
            visitExpression(switchCase.test);
          }
          for (const consequent of switchCase.consequent) {
            visitStatement(consequent);
          }
        }
        return;
      }
      case NodeKind.ReturnStatement: {
        const returnStatement = statement as ReturnStatement;
        if (returnStatement.expression) {
          visitExpression(returnStatement.expression);
        }
        return;
      }
      case NodeKind.ThrowStatement:
        visitExpression((statement as ThrowStatement).expression);
        return;
      case NodeKind.DeferStatement:
        visitExpression((statement as import("compiler/syntax/ast").DeferStatement).expression);
        return;
      case NodeKind.TryStatement: {
        const tryStatement = statement as TryStatement;
        visitBlock(tryStatement.tryBlock);
        if (tryStatement.catchClause) {
          visitCatchClause(tryStatement.catchClause);
        }
        if (tryStatement.finallyBlock) {
          visitBlock(tryStatement.finallyBlock);
        }
        return;
      }
      default:
        return;
    }
  };

  const visitAnnotationApplication = (annotation: AnnotationApplication): void => {
    markIdentifier(kinds, annotation.name, "annotation");
    for (const argument of annotation.args) {
      visitExpression(argument);
    }
  };

  const visitAnnotations = (annotations?: AnnotationApplication[]): void => {
    for (const annotation of annotations ?? []) {
      visitAnnotationApplication(annotation);
    }
  };

  const visitObjectProperty = (property: ObjectProperty): void => {
    if (!property.computed && property.key instanceof Identifier) {
      markIdentifier(kinds, property.key as Identifier, property.method ? "method" : "property");
    } else {
      visitExpression(property.key);
    }
    if (property.method && property.value instanceof FunctionExpression) {
      const fn = property.value as FunctionExpression;
      for (const parameter of fn.parameters) {
        visitParameter(parameter);
      }
      markTypeAnnotation(kinds, fn.returnType);
      visitBlock(fn.body);
      return;
    }
    visitExpression(property.value);
  };

  const visitCallCallee = (callee: Expr, identifierType: TokenTypeName): void => {
    if (callee instanceof Identifier) {
      const identifier = callee as Identifier;
      markIdentifier(kinds, identifier, isPascalCaseIdentifier(identifier) ? "class" : identifierType);
      return;
    }
    if (callee instanceof MemberExpression) {
      const member = callee as MemberExpression;
      visitExpression(member.object);
      if (member.computed) {
        visitExpression(member.property);
      } else if (member.property instanceof Identifier) {
        markIdentifier(kinds, member.property as Identifier, "method");
      } else {
        visitExpression(member.property);
      }
      return;
    }
    visitExpression(callee);
  };

  const visitJsxComponentReference = (reference: Expr): void => {
    if (reference instanceof Identifier) {
      markIdentifier(kinds, reference, "function");
      return;
    }
    if (reference instanceof MemberExpression) {
      visitExpression(reference.object);
      if (reference.computed) {
        visitExpression(reference.property);
      } else if (reference.property instanceof Identifier) {
        markIdentifier(kinds, reference.property, "function");
      }
      return;
    }
    visitExpression(reference);
  };

  const visitExpression = (expression: Expr): void => {
    switch (expression.kind) {
      case NodeKind.Identifier:
      case NodeKind.IntLiteral:
      case NodeKind.CharacterLiteral:
      case NodeKind.FloatLiteral:
      case NodeKind.BigIntLiteral:
      case NodeKind.LongLiteral:
      case NodeKind.StringLiteral:
        return;
      case NodeKind.CommaExpression:
        for (const child of (expression as CommaExpression).expressions) {
          visitExpression(child);
        }
        return;
      case NodeKind.AsExpression: {
        const assertion = expression as AsExpression;
        visitExpression(assertion.expression);
        markTypeAnnotation(kinds, assertion.typeAnnotation);
        return;
      }
      case NodeKind.SatisfiesExpression: {
        const satisfies = expression as SatisfiesExpression;
        visitExpression(satisfies.expression);
        markTypeAnnotation(kinds, satisfies.typeAnnotation);
        return;
      }
      case NodeKind.NonNullExpression:
        visitExpression((expression as NonNullExpression).expression);
        return;
      case NodeKind.BinaryExpression: {
        const binary = expression as BinaryExpression;
        visitExpression(binary.left);
        visitExpression(binary.right);
        return;
      }
      case NodeKind.RangeExpression: {
        const range = expression as RangeExpression;
        visitExpression(range.start);
        visitExpression(range.end);
        return;
      }
      case NodeKind.ChainExpression: {
        const chain = expression as ChainExpression;
        visitExpression(chain.receiver);
        for (const operation of chain.operations) {
          visitExpression(operation);
        }
        return;
      }
      case NodeKind.AssignmentExpression: {
        const assignment = expression as AssignmentExpression;
        visitExpression(assignment.left);
        visitExpression(assignment.right);
        return;
      }
      case NodeKind.ConditionalExpression: {
        const conditional = expression as ConditionalExpression;
        visitExpression(conditional.test);
        visitExpression(conditional.consequent);
        visitExpression(conditional.alternate);
        return;
      }
      case NodeKind.MemberExpression: {
        const member = expression as MemberExpression;
        visitExpression(member.object);
        if (member.computed) {
          visitExpression(member.property);
        } else if (member.property instanceof Identifier) {
          markIdentifier(kinds, member.property as Identifier, "property");
        } else {
          visitExpression(member.property);
        }
        return;
      }
      case NodeKind.CallExpression: {
        const call = expression as CallExpression;
        visitCallCallee(call.callee, "function");
        for (const argument of call.args) {
          visitExpression(argument);
        }
        return;
      }
      case NodeKind.NewExpression: {
        const newExpression = expression as NewExpression;
        visitCallCallee(newExpression.callee, "class");
        for (const argument of newExpression.args ?? []) {
          visitExpression(argument);
        }
        return;
      }
      case NodeKind.UnaryExpression:
        visitExpression((expression as UnaryExpression).argument);
        return;
      case NodeKind.UpdateExpression:
        visitExpression((expression as UpdateExpression).argument);
        return;
      case NodeKind.ArrayLiteral:
        for (const element of (expression as ArrayLiteral).elements) {
          visitExpression(element);
        }
        return;
      case NodeKind.ArrayComprehension: {
        const comprehension = expression as ArrayComprehension;
        if (comprehension.iterator instanceof VarStatement) {
          visitStatement(comprehension.iterator);
        } else {
          markIdentifier(kinds, comprehension.iterator, "variable");
        }
        visitExpression(comprehension.iterable);
        visitExpression(comprehension.body);
        return;
      }
      case NodeKind.JsxElement: {
        const element = expression as JsxElement;
        if (element.reference) {
          visitJsxComponentReference(element.reference);
          markClosingJsxComponentTag(element);
        }
        for (const attribute of element.attributes) {
          if (attribute instanceof JsxAttribute) {
            const key = firstTokenRangeKey(attribute);
            if (key) kinds.set(key, "jsxAttribute");
            if (attribute.value?.kind === NodeKind.StringLiteral) {
              const valueKey = firstTokenRangeKey(attribute.value);
              if (valueKey) kinds.set(valueKey, "stringLiteral");
            }
            if (attribute.value instanceof JsxExpressionContainer) {
              visitExpression(attribute.value.expression);
            }
          } else if (attribute instanceof JsxSpreadAttribute) {
            visitExpression(attribute.expression);
          }
        }
        for (const child of element.children) {
          if (child instanceof JsxExpressionContainer) {
            visitExpression(child.expression);
          } else if (child instanceof JsxElement || child instanceof JsxFragment) {
            visitExpression(child);
          }
        }
        return;
      }
      case NodeKind.JsxFragment:
        for (const child of (expression as JsxFragment).children) {
          if (child instanceof JsxExpressionContainer) {
            visitExpression(child.expression);
          } else if (child instanceof JsxElement || child instanceof JsxFragment) {
            visitExpression(child);
          }
        }
        return;
      case NodeKind.ObjectLiteral:
        for (const property of (expression as ObjectLiteral).properties) {
          if (property instanceof ObjectSpreadProperty) {
            visitExpression(property.argument);
          } else {
            visitObjectProperty(property);
          }
        }
        return;
      case NodeKind.FunctionExpression: {
        const fn = expression as FunctionExpression;
        if (fn.name) {
          markIdentifier(kinds, fn.name, "function");
        }
        for (const parameter of fn.parameters) {
          visitParameter(parameter);
        }
        markTypeAnnotation(kinds, fn.returnType);
        visitBlock(fn.body);
        return;
      }
      case NodeKind.ArrowFunctionExpression: {
        const arrow = expression as ArrowFunctionExpression;
        for (const parameter of arrow.parameters) {
          visitParameter(parameter);
        }
        if (arrow.body instanceof BlockStatement) {
          visitBlock(arrow.body as BlockStatement);
        } else {
          visitExpression(arrow.body as Expr);
        }
        return;
      }
      default:
        return;
    }
  };

  for (const statement of program.body) {
    visitStatement(statement);
  }

  return kinds;
}

function sameRange(
  left: { start: Position; end: Position },
  right: { start: Position; end: Position }
): boolean {
  return (
    left.start.line === right.start.line &&
    left.start.character === right.start.character &&
    left.end.line === right.end.line &&
    left.end.character === right.end.character
  );
}

function tokenTypeFromAnalysis(token: Token, analysis: Analysis): TokenTypeName | null {
  if (token.type !== TokenType.IDENTIFIER) {
    return null;
  }
  const length = Math.max(1, token.range.end.column - token.range.start.column);
  const queryCharacter = token.range.start.column + Math.floor((length - 1) / 2);
  const match = analysis.getSymbolAt(token.range.start.line, queryCharacter);
  if (!match) {
    return null;
  }
  if (
    !sameRange(match.range, {
      start: {
        line: token.range.start.line,
        character: token.range.start.column
      },
      end: {
        line: token.range.end.line,
        character: token.range.end.column
      }
    })
  ) {
    return null;
  }
  switch (match.symbol.kind) {
    case "parameter":
      return "parameter";
    case "function":
      return "function";
    case "class":
      return "class";
    case "method":
      return "method";
    case "variable":
    default:
      return "variable";
  }
}

function intersectsRange(tokenRange: SourceRange, queryRange?: DocumentRange): boolean {
  if (!queryRange) {
    return true;
  }
  const tokenStart: Position = {
    line: tokenRange.start.line,
    character: tokenRange.start.column
  };
  const tokenEnd: Position = {
    line: tokenRange.end.line,
    character: tokenRange.end.column
  };

  if (comparePosition(tokenEnd, queryRange.start) <= 0) {
    return false;
  }
  if (comparePosition(tokenStart, queryRange.end) >= 0) {
    return false;
  }
  return true;
}

function classifyToken(
  token: Token,
  tokenKinds: Map<string, TokenTypeName>,
  analysis?: Analysis | null
): TokenTypeName | null {
  const astKind = tokenKinds.get(semanticTokenRangeKey(token.range));
  if (astKind) {
    return astKind;
  }
  if (token.type === TokenType.NUMBER) {
    return "number";
  }
  if (token.type === TokenType.CHARACTER && [...token.value].length === 1) {
    return "number";
  }
  if (token.type === TokenType.CHARACTER) {
    return "string";
  }
  if (token.type === TokenType.STRING) {
    return "string";
  }
  if (token.type === TokenType.REGEXP) {
    return "regexp";
  }
  if (token.type === TokenType.SYMBOL) {
    return OPERATOR_SYMBOLS.has(token.value) ? "operator" : null;
  }
  if (token.type !== TokenType.IDENTIFIER) {
    return null;
  }
  if (CONTROL_KEYWORDS.has(token.value)) {
    return "keywordControl";
  }
  if (MODIFIER_KEYWORDS.has(token.value)) {
    return "keywordModifier";
  }
  if (FUNCTION_KEYWORDS.has(token.value)) {
    return "keywordFunction";
  }
  if (TYPE_KEYWORDS.has(token.value)) {
    return "keywordType";
  }
  if (token.value === "is") {
    return "keyword";
  }
  if (token.value === "this" || token.value === "super") {
    return "keyword";
  }

  if (analysis) {
    const symbolKind = tokenTypeFromAnalysis(token, analysis);
    if (symbolKind) {
      return symbolKind;
    }
  }

  return "variable";
}

interface RegExpSemanticPart {
  start: number;
  end: number;
  tokenType: TokenTypeName;
}

function regexBodyEnd(value: string): number {
  let inCharacterClass = false;
  for (let index = 1; index < value.length; index += 1) {
    const character = value[index]!;
    if (character === "\\") {
      index += 1;
      continue;
    }
    if (character === "[") {
      inCharacterClass = true;
      continue;
    }
    if (character === "]") {
      inCharacterClass = false;
      continue;
    }
    if (character === "/" && !inCharacterClass) {
      return index;
    }
  }
  return -1;
}

function regexCharacterClassEnd(value: string, start: number, bodyEnd: number): number {
  for (let index = start + 1; index < bodyEnd; index += 1) {
    if (value[index] === "\\") {
      index += 1;
      continue;
    }
    if (value[index] === "]") {
      return index + 1;
    }
  }
  return bodyEnd;
}

function regularExpressionSemanticParts(value: string): RegExpSemanticPart[] {
  const bodyEnd = regexBodyEnd(value);
  if (bodyEnd <= 1) {
    return [{ start: 0, end: value.length, tokenType: "regexp" }];
  }

  const parts: RegExpSemanticPart[] = [
    { start: 0, end: 1, tokenType: "regexpDelimiter" }
  ];
  let literalStart = 1;
  const flushLiteral = (end: number): void => {
    if (literalStart < end) {
      parts.push({ start: literalStart, end, tokenType: "regexp" });
    }
  };

  let index = 1;
  while (index < bodyEnd) {
    const character = value[index]!;
    if (character === "\\") {
      flushLiteral(index);
      const end = Math.min(index + 2, bodyEnd);
      parts.push({ start: index, end, tokenType: "regexpEscape" });
      index = end;
      literalStart = index;
      continue;
    }
    if (character === "[") {
      flushLiteral(index);
      const end = regexCharacterClassEnd(value, index, bodyEnd);
      parts.push({ start: index, end, tokenType: "regexpCharacterClass" });
      index = end;
      literalStart = index;
      continue;
    }
    if ("^$*+?.()|{}".includes(character)) {
      flushLiteral(index);
      parts.push({ start: index, end: index + 1, tokenType: "regexpSpecial" });
      index += 1;
      literalStart = index;
      continue;
    }
    index += 1;
  }
  flushLiteral(bodyEnd);
  parts.push({ start: bodyEnd, end: bodyEnd + 1, tokenType: "regexpDelimiter" });
  if (bodyEnd + 1 < value.length) {
    parts.push({ start: bodyEnd + 1, end: value.length, tokenType: "regexpFlag" });
  }
  return parts;
}

export function createDocumentSemanticTokens(
  document: TextDocument,
  params: Omit<SemanticTokenParams, "text" | "language" | "jsx"> = {}
): SemanticTokens {
  const text = document.getText();
  if (document.languageId === "typescript" || document.languageId === "typescriptreact") {
    const jsx = document.languageId === "typescriptreact";
    const options = { language: "typescript" as const, jsx };
    return createSemanticTokens({ ...params, ...options, text, ast: parseSource(text, options).ast, analysis: null });
  }
  const ast = params.ast === undefined ? parseSource(text).ast : params.ast;
  return createSemanticTokens({ ...params, text, ast });
}

export function createSemanticTokens(params: SemanticTokenParams): SemanticTokens {
  let tokens: Token[] = [];
  try {
    tokens = tokenize(params.text, { jsx: params.jsx ?? true, ...(params.language ? { language: params.language } : {}) });
  } catch {
    return { data: [] };
  }
  const tokenKinds = params.ast ? collectTokenKindsFromAst(params.ast, tokens) : new Map();
  const builder = new SimpleSemanticTokensBuilder();

  for (let tokenIndex = 0; tokenIndex < tokens.length; tokenIndex += 1) {
    const token = tokens[tokenIndex]!;
    if (token.type === TokenType.END_OF_FILE) {
      continue;
    }
    const nextToken = tokens[tokenIndex + 1];
    const isUncheckedVarKeyword = token.type === TokenType.IDENTIFIER &&
      token.value === "var" &&
      nextToken?.type === TokenType.SYMBOL &&
      nextToken.value === "!" &&
      token.range.end.offset === nextToken.range.start.offset;
    const effectiveRange: SourceRange = isUncheckedVarKeyword
      ? new SourceRange(token.range.start, nextToken.range.end)
      : token.range;
    if (!intersectsRange(effectiveRange, params.range)) {
      continue;
    }

    const tokenModifiers = params.tokenModifiersByRangeKey?.get(semanticTokenRangeKey(token.range)) ?? 0;
    if (isUncheckedVarKeyword) {
      builder.push(
        effectiveRange.start.line,
        effectiveRange.start.column,
        effectiveRange.end.column - effectiveRange.start.column,
        TOKEN_TYPE_INDEX.keywordModifier,
        tokenModifiers
      );
      tokenIndex += 1;
      continue;
    }
    if (token.type === TokenType.REGEXP) {
      for (const part of regularExpressionSemanticParts(token.value)) {
        const partRange: SourceRange = {
          start: {
            offset: token.range.start.offset + part.start,
            line: token.range.start.line,
            column: token.range.start.column + part.start
          },
          end: {
            offset: token.range.start.offset + part.end,
            line: token.range.start.line,
            column: token.range.start.column + part.end
          }
        };
        if (!intersectsRange(partRange, params.range)) {
          continue;
        }
        builder.push(
          partRange.start.line,
          partRange.start.column,
          part.end - part.start,
          TOKEN_TYPE_INDEX[part.tokenType],
          tokenModifiers
        );
      }
      continue;
    }

    const tokenType = classifyToken(token, tokenKinds, params.analysis);
    if (!tokenType) {
      continue;
    }

    const line = token.range.start.line;
    const character = token.range.start.column;
    const length = token.range.end.column - token.range.start.column;
    if (length <= 0) {
      continue;
    }

    builder.push(line, character, length, TOKEN_TYPE_INDEX[tokenType], tokenModifiers);
  }

  return builder.build();
}

export function sliceSemanticTokensByRange(tokens: SemanticTokens, range: DocumentRange): SemanticTokens {
  const builder = new SimpleSemanticTokensBuilder();
  let line = 0;
  let character = 0;
  for (let index = 0; index + 4 < tokens.data.length; index += 5) {
    const deltaLine = tokens.data[index]!;
    const deltaCharacter = tokens.data[index + 1]!;
    const length = tokens.data[index + 2]!;
    const tokenType = tokens.data[index + 3]!;
    const tokenModifiers = tokens.data[index + 4]!;
    line += deltaLine;
    character = deltaLine === 0 ? character + deltaCharacter : deltaCharacter;
    const tokenStart = { line, character };
    const tokenEnd = { line, character: character + length };
    if (comparePosition(tokenEnd, range.start) <= 0) {
      continue;
    }
    if (comparePosition(tokenStart, range.end) >= 0) {
      continue;
    }
    builder.push(line, character, length, tokenType, tokenModifiers);
  }
  return builder.build();
}
