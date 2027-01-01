import { AssignmentExpression, CallExpression, Identifier, MemberExpression, NamedArgument } from "compiler/syntax/ast";
import type { ClassStatement, Program } from "compiler/syntax/ast";
import { TokenType } from "compiler/lexer/tokenizer";
import { baseTypeName } from "compiler/analysis/typeNames";
import { walkAst } from "compiler/syntax/traversal";

import type { Analysis } from "compiler/analysis/Analysis";
import { type AnalysisType, typeToString } from "compiler/analysis/types";
import type { CodeAction, Diagnostic } from "vscode-languageserver/node.js";
import { DEFAULT_CANONICAL_SYNTAX, type CanonicalSyntax } from "compiler/project/canonicalSyntax";
import { methodStub } from "./interfaceImplementationFixes";
import { CodeActionKind } from "./codeActionKinds";
import { pathToUri } from "./importFixes";
import {
  createClassResolverCache,
  resolveClassMember,
  resolveClassStatementAcrossFiles,
  type ClassResolverCache,
  type ClassResolverSessionLike
} from "./classResolver";
import { parseMissingMemberDiagnostic as parseDiagnosticMissingMember } from "./diagnosticCodes";
import { bodyEndInsertRange, nodeRange, rangeContains } from "./ranges";

interface ClassResolution {
  classStatement: ClassStatement;
  filePath: string;
  objectTypeName: string;
  cache: ClassResolverCache;
  options: {
    uri: string;
    sourceRoots: string[];
    getSessionForFilePath?: (filePath: string) => ClassResolverSessionLike | null | Promise<ClassResolverSessionLike | null>;
  };
}

interface MissingMemberDiagnosticMatch {
  memberName: string;
  typeName: string;
  className: string;
}

function parseMissingMemberDiagnostic(diagnostic: Diagnostic): MissingMemberDiagnosticMatch | null {
  const match = parseDiagnosticMissingMember(diagnostic);
  return match
    ? { ...match, className: baseTypeName(match.typeName) }
    : null;
}

async function resolveClassTarget(params: {
  currentUri: string;
  currentAst: Program;
  typeName: string;
  sourceRoots: string[];
  getSessionForFilePath?: (filePath: string) => ClassResolverSessionLike | null | Promise<ClassResolverSessionLike | null>;
}): Promise<ClassResolution | null> {
  const cache = createClassResolverCache();
  const options = {
    uri: params.currentUri,
    sourceRoots: params.sourceRoots,
    ...(params.getSessionForFilePath
      ? { getSessionForFilePath: params.getSessionForFilePath }
      : {})
  };
  const classResolution = await resolveClassStatementAcrossFiles(
    params.currentAst,
    baseTypeName(params.typeName),
    options,
    cache
  );
  if (!classResolution) {
    return null;
  }
  return {
    classStatement: classResolution.classStatement,
    filePath: classResolution.filePath,
    objectTypeName: params.typeName,
    cache,
    options
  };
}

function newMemberText(classStatement: ClassStatement, declaration: string): string {
  const last = classStatement.lastToken;
  if (last?.type === TokenType.SYMBOL && last.value === "}") {
    if (classStatement.members.length === 0) {
      return `\n  ${declaration}\n`;
    }
    return `\n  ${declaration}`;
  }
  return ` {\n  ${declaration}\n}`;
}

function isTypeNameUsable(typeName: string | null | undefined): typeName is string {
  if (!typeName) {
    return false;
  }
  return typeName !== "unknown";
}

function normalizeInferredType(type: AnalysisType | undefined): string | null {
  if (!type) {
    return null;
  }
  const typeName = typeToString(type);
  if (!isTypeNameUsable(typeName)) {
    return null;
  }
  return typeName;
}

function inferMissingMemberFromDiagnostic(
  ast: Program,
  analysis: Analysis | null,
  diagnostic: Diagnostic,
  memberName: string
): { type: string; parameters?: string } {
  const inferred: { type: string; parameters?: string } = { type: "unknown" };
  if (!analysis) return inferred;
  const expressionTypes = analysis.getExpressionTypes();

  const matchingProperty = (property: Identifier): boolean => {
    const propertyRange = nodeRange(property);
    return property.name === memberName &&
      !!propertyRange &&
      rangeContains(diagnostic.range, propertyRange);
  };

  walkAst(ast, (node) => {
    if (node instanceof AssignmentExpression) {
      const assignment = node as AssignmentExpression;
      if (
        assignment.left instanceof MemberExpression &&
        (assignment.left as MemberExpression).property instanceof Identifier
      ) {
        const leftMember = assignment.left as MemberExpression;
        const property = leftMember.property as Identifier;
        if (matchingProperty(property)) {
          inferred.type = normalizeInferredType(expressionTypes.get(assignment.right)) ?? "unknown";
        }
      }
      return;
    }

    if (node instanceof CallExpression) {
      const call = node as CallExpression;
      if (
        call.callee instanceof MemberExpression &&
        (call.callee as MemberExpression).property instanceof Identifier
      ) {
        const calleeMember = call.callee as MemberExpression;
        const property = calleeMember.property as Identifier;
        if (matchingProperty(property)) {
          const parameters = call.args.map((argument, index) => {
            const key = argument instanceof NamedArgument ? argument.name.name : "arg" + (index + 1);
            const value = argument instanceof NamedArgument ? argument.value : argument;
            return key + ": " + (normalizeInferredType(expressionTypes.get(value)) ?? "unknown");
          });
          inferred.parameters = parameters.join(", ");
        }
      }
    }
  });

  return inferred;
}

export async function createCreateMemberCodeActions(params: {
  uri: string;
  ast: Program | null;
  analysis?: Analysis | null;
  canonicalSyntax?: CanonicalSyntax;
  diagnostics: Diagnostic[];
  sourceRoots: string[];
  getSessionForFilePath?: (filePath: string) => ClassResolverSessionLike | null | Promise<ClassResolverSessionLike | null>;
}): Promise<CodeAction[]> {
  const { uri, ast, diagnostics, sourceRoots } = params;
  if (!ast || diagnostics.length === 0) {
    return [];
  }

  const actions: CodeAction[] = [];
  const seen = new Set<string>();

  for (const diagnostic of diagnostics) {
    const parsed = parseMissingMemberDiagnostic(diagnostic);
    if (!parsed) {
      continue;
    }
    const { className, memberName, typeName } = parsed;

    const classTarget = await resolveClassTarget({
      currentUri: uri,
      currentAst: ast,
      typeName,
      sourceRoots,
      ...(params.getSessionForFilePath
        ? { getSessionForFilePath: params.getSessionForFilePath }
        : {})
    });
    if (!classTarget) {
      continue;
    }
    const existingMember = await resolveClassMember(
      classTarget.classStatement,
      memberName,
      classTarget.objectTypeName,
      {
        ast,
        options: classTarget.options,
        cache: classTarget.cache
      }
    );
    if (existingMember) {
      continue;
    }

    const range = bodyEndInsertRange(classTarget.classStatement);
    if (!range) {
      continue;
    }
    const inferred = inferMissingMemberFromDiagnostic(ast, params.analysis ?? null, diagnostic, memberName);
    const keyword = (params.canonicalSyntax ?? DEFAULT_CANONICAL_SYNTAX).functionDeclaration;
    const kind = inferred.parameters === undefined ? "member" : "method";
    const declaration = inferred.parameters === undefined
      ? `${memberName}: ${inferred.type}`
      : methodStub(`${keyword} ${memberName}(${inferred.parameters}): ${inferred.type}`);
    const memberText = newMemberText(classTarget.classStatement, declaration);
    const targetUri = pathToUri(classTarget.filePath);
    const key = `${targetUri}:${className}:${memberName}:${range.start.line}:${range.start.character}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    actions.push({
      title: `Create ${kind} '${memberName}' in class '${className}'`,
      kind: CodeActionKind.QuickFix,
      edit: {
        changes: {
          [targetUri]: [
            {
              range,
              newText: memberText
            }
          ]
        }
      }
    });
  }

  return actions;
}
