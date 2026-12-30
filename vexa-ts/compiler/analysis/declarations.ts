import { ClassFieldMember, ClassMethodMember, ClassStatement, type Node, FunctionParameter, Identifier } from "compiler/syntax/ast";
import { bindingNameText } from "compiler/syntax/bindingPatterns";
import { ANALYSIS_ISSUE_CODES } from "./issueCodes";
import type { AnalysisIssue } from "./model";
import type { TypeChecker } from "./TypeChecker";

export function reportMissingParameterType(checker: TypeChecker, parameter: FunctionParameter): void {
  if (
    checker.sourceLanguage === "typescript" ||
    parameter.thisParameter === true ||
    parameter.typeAnnotation ||
    parameter.defaultValue !== undefined ||
    !(parameter.name instanceof Identifier)
  ) {
    return;
  }
  checker.issues.push({
    message: `Parameter '${bindingNameText(parameter.name)}' must declare an explicit type annotation`,
    node: parameter.name,
    code: ANALYSIS_ISSUE_CODES.MISSING_PARAMETER_TYPE
  });
}

/**
 * A class may declare at most one `extends` clause and one `implements`
 * clause (the latter listing several interfaces separated by commas). Surplus
 * clauses parse successfully but are reported here.
 */
export function checkHeritageClauses(checker: TypeChecker, classStatement: ClassStatement): void {
  for (const extra of classStatement.extraExtendsTypes ?? []) {
    checker.issues.push({
      message: "A class can only extend a single class",
      node: extra
    });
  }
  for (const extra of classStatement.extraImplementsTypes ?? []) {
    checker.issues.push({
      message: "A class can only have one 'implements' clause; list multiple interfaces separated by commas",
      node: extra
    });
  }
}

export function checkClassDeclaration(
  statement: ClassStatement,
  issues: AnalysisIssue[],
  duplicateClassVariableNodes: WeakSet<Node>
): void {
  const fieldsByName = new Map<string, Identifier[]>();
  for (const member of statement.members) {
    if (!(member instanceof ClassFieldMember) || member.computed) continue;
    const fields: Identifier[] = fieldsByName.get(member.name.name) ?? [];
    fields.push(member.name);
    fieldsByName.set(member.name.name, fields);
  }

  for (const [name, fields] of fieldsByName) {
    if (fields.length < 2) {
      continue;
    }
    for (const field of fields) {
      duplicateClassVariableNodes.add(field);
      issues.push({
        message: `Duplicate class variable '${name}'`,
        node: field,
        code: ANALYSIS_ISSUE_CODES.DUPLICATE_CLASS_VARIABLE
      });
    }
  }
}

export function checkPrimaryConstructor(checker: TypeChecker, statement: ClassStatement): void {
  if (statement.primaryConstructorParameters === undefined) return;
  const constructor = statement.members.find(member => member instanceof ClassMethodMember && member.name.name === "constructor");
  if (constructor) {
    checker.issues.push({
      message: "A class with a primary constructor cannot declare an explicit constructor",
      node: constructor.name
    });
  }
}
