import { extensionPropertyRuntimeName, extensionPropertySetterRuntimeName } from "compiler/syntax/operator";
import { withVariableDelegateScope } from "./delegates";
import {
  emitExpression, type Emitter, extensionPropertyReceiverType, implicitReceiver,
  operatorCallText, PREC_ASSIGNMENT, PREC_MEMBER,
  resolveOperatorMethodForArguments, statementCode
} from "./emitter";
import {
  AssignmentExpression, BlockStatement, compoundAssignmentBinaryOperator, Identifier, isOptionalChain,
  MemberExpression, UpdateExpression
} from "compiler/syntax/ast";

// Keep right operands in their original lexical scope, including await and yield.
export function withAssignmentTemps(e: Emitter, emit: () => string): string {
  if (e.optionalAssignmentTemps) return emit();
  const scope = withOptionalAssignmentScope(e, emit);
  return `(() => { ${optionalAssignmentDeclaration(scope.temps)} return ${scope.result}; })()`;
}

export function extensionPropertyWrite(e: Emitter, write: AssignmentExpression | UpdateExpression, discarded: boolean): string | null {
  if (e.extensionPropertySetters.size === 0) return null;
  const target = write instanceof AssignmentExpression ? write.left : write.argument;
  let receiverType: string;
  let property: string;
  let object: string;
  let optional = false;
  if (target instanceof Identifier) {
    const implicit = e.implicitReceiverExtensionIdentifiers.get(target);
    if (!implicit || !e.extensionPropertySetters.has(target.name)) return null;
    receiverType = implicit;
    property = target.name;
    object = implicitReceiver(e);
  } else if (target instanceof MemberExpression && target.property instanceof Identifier) {
    const explicit = extensionPropertyReceiverType(e, target, e.extensionPropertySetters);
    if (!explicit) return null;
    receiverType = explicit;
    property = target.property.name;
    object = emitExpression(e, target.object, PREC_MEMBER, "left");
    optional = isOptionalChain(target);
  } else {
    return null;
  }
  const setter = extensionPropertySetterRuntimeName(receiverType, property);
  if (write instanceof AssignmentExpression && write.operator === "=" && discarded && !optional) {
    return `${setter}(${object}, ${emitExpression(e, write.right, PREC_ASSIGNMENT, "right")})`;
  }

  return withAssignmentTemps(e, () => {
    const receiver = nextOptionalAssignmentTemp(e);
    const value = nextOptionalAssignmentTemp(e);
    const getter = extensionPropertyRuntimeName(receiverType, property);
    const read = `${value} = ${getter}(${receiver}), `;
    const store = (expression: string): string => `(${setter}(${receiver}, ${expression}), ${value})`;
    let body: string;
    if (write instanceof UpdateExpression) {
      const result = write.prefix ? value : nextOptionalAssignmentTemp(e);
      const update = write.prefix ? `${write.operator}${value}` : `${result} = ${value}${write.operator}`;
      body = `(${read}${update}, ${setter}(${receiver}, ${value}), ${result})`;
    } else {
      const operator = write.operator;
      const right = emitExpression(e, write.right, PREC_ASSIGNMENT, "right");
      if (operator === "=") {
        body = store(`${value} = ${right}`);
      } else if (operator === "&&=" || operator === "||=" || operator === "??=") {
        body = `(${read}${value} ${operator.slice(0, -1)} ${store(`${value} = ${right}`)})`;
      } else {
        const binary = compoundAssignmentBinaryOperator(operator);
        const method = binary && resolveOperatorMethodForArguments(e, target, binary, [write.right]);
        const updated = method
          ? `${value} = ${operatorCallText(method, value, right)}`
          : `${value} ${operator} ${right}`;
        body = `(${read}${store(updated)})`;
      }
    }
    const result = optional ? `${receiver} == null ? undefined : ${body}` : body;
    return `(${receiver} = ${object}, ${result})`;
  });
}

export function optionalAssignment(e: Emitter, assignment: AssignmentExpression): string | null {
  if (!(assignment.left instanceof MemberExpression) || !isOptionalChain(assignment.left)) {
    return null;
  }

  const target = assignment.left as MemberExpression;
  const tempName = nextOptionalAssignmentTemp(e);
  const receiverText = emitExpression(e, target.object, PREC_ASSIGNMENT, "left");
  const normalizedTarget: MemberExpression = {
    ...target,
    object: new Identifier(tempName),
    optional: false,
    nonNullAsserted: false
  };
  const targetText = emitExpression(e, normalizedTarget, PREC_ASSIGNMENT, "left");
  const rightText = emitExpression(e, assignment.right, PREC_ASSIGNMENT, "right");
  const assignmentText = `${tempName} != null ? ${targetText} ${assignment.operator} ${rightText} : undefined`;
  if (e.optionalAssignmentTemps) {
    return `(${tempName} = ${receiverText}, ${assignmentText})`;
  }
  return `(() => { const ${tempName} = ${receiverText}; return ${assignmentText}; })()`;
}

export function scopedBlock(e: Emitter, statement: BlockStatement): string {
  const scope = withVariableDelegateScope(e, statement.body, (e) =>
    withOptionalAssignmentScope<string[]>(e, () =>
      statement.body.map((child) => statementCode(e, child))
    )
  );
  const emittedStatements = scope.result;
  const temps = scope.temps;
  const lines = temps.length > 0
    ? [optionalAssignmentDeclaration(temps), ...emittedStatements]
    : emittedStatements;
  if (lines.length === 0) {
    return "{}";
  }
  return `{
${lines.join("\n")}
}`;
}

export function nextGeneratedSymbol(e: Emitter, prefix: string): string {
  const symbol = `${prefix}_${e.generatedSymbolCounter}`;
  e.generatedSymbolCounter += 1;
  return symbol;
}

export function withOptionalAssignmentScope<T>(e: Emitter, emit: () => T): { result: T; temps: string[] } {
  const previous = e.optionalAssignmentTemps;
  const temps: string[] = [];
  e.optionalAssignmentTemps = temps;
  try {
    return { result: emit(), temps };
  } finally {
    e.optionalAssignmentTemps = previous;
  }
}

export function nextOptionalAssignmentTemp(e: Emitter): string {
  const scope = e.optionalAssignmentTemps;
  let symbol = nextGeneratedSymbol(e, "$$temp");
  if (!scope) return symbol;
  while (scope.includes(symbol)) {
    symbol = nextGeneratedSymbol(e, "$$temp");
  }
  scope.push(symbol);
  return symbol;
}

export function optionalAssignmentDeclaration(temps: string[]): string {
  return `let ${temps.join(", ")};`;
}
