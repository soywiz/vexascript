import { binaryPrecedence, emitExpression, type Emitter, PREC_ASSIGNMENT } from "./emitter";
import { nextGeneratedSymbol, setterWrite, withAssignmentTemps } from "./optionalAssignment";
import { type AnalysisType, FunctionType, NamedType, ObjectType, TupleType } from "compiler/analysis/types";
import {
  AssignmentExpression, ClassMethodMember, ClassStatement, compoundAssignmentBinaryOperator, EnumStatement, Expr,
  FunctionParameter, FunctionStatement, Identifier, type Node, Program, PropertyReferenceExpression, Statement,
  UpdateExpression, VarDeclarator, VarStatement
} from "compiler/syntax/ast";
import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { unwrapExportedDeclaration, walkAst } from "compiler/syntax/traversal";

export interface RuntimeVariableDelegateInfo {
  backingName: string;
  kind: "function" | "tupleFunction" | "tupleValue" | "objectValue" | "unknownTuple";
}

export function withVariableDelegateShadows<T>(e: Emitter, names: readonly string[], emit: (scope: Emitter) => T): T {
  if (names.length === 0) {
    return emit(e);
  }
  const variableDelegates = new Map(e.variableDelegates);
  for (const name of names) {
    variableDelegates.delete(name);
  }
  return emit({ ...e, variableDelegates });
}

export function withVariableDelegateScope<T>(e: Emitter, statements: readonly Statement[], emit: (scope: Emitter) => T): T {
  const variableDelegates = new Map(e.variableDelegates);

  for (const rawStatement of statements) {
    const statement = unwrapExportedDeclaration(rawStatement) ?? rawStatement;
    if (statement instanceof VarStatement) {
      const declarations = statement.declarations && statement.declarations.length > 0
        ? statement.declarations
        : [new VarDeclarator(statement.name, undefined, statement.initializer, statement.delegate)];
      for (const declaration of declarations) {
        const names = bindingIdentifiers(declaration.name).map((identifier) => identifier.name);
        for (const name of names) {
          variableDelegates.delete(name);
        }
        if (!declaration.delegate || !(declaration.name instanceof Identifier)) {
          continue;
        }
        const delegate = e.variableDelegateDeclarations.get(declaration.delegate as unknown as Node);
        if (delegate) {
          variableDelegates.set(declaration.name.name, delegate);
        }
      }
      continue;
    }

    if (
      statement instanceof FunctionStatement ||
      statement instanceof ClassStatement ||
      statement instanceof EnumStatement
    ) {
      variableDelegates.delete(statement.name.name);
    }
  }

  return emit({ ...e, variableDelegates });
}

export function functionParameterBindingNames(parameters: FunctionParameter[]): string[] {
  return parameters.flatMap((parameter) => bindingIdentifiers(parameter.name).map((identifier) => identifier.name));
}

export function variableDelegateBackingName(name: string, jsNames: ReadonlyMap<string, string>): string {
  return `__$delegate_${jsNames.get(name) ?? name}`;
}

export function classHasValueDelegateMember(statement: ClassStatement): boolean {
  return statement.members.some(
    (member) => member instanceof ClassMethodMember
      && member.accessorKind === "get"
      && member.name.name === "value"
  );
}

function variableDelegateKind(
  type: AnalysisType | undefined,
  valueDelegateClassNames: ReadonlySet<string>
): RuntimeVariableDelegateInfo["kind"] {
  if (type instanceof FunctionType) {
    return "function";
  }
  if (type instanceof NamedType && type.name === "Property" && (type.typeArguments?.length ?? 0) === 1) {
    return "objectValue";
  }
  if (type instanceof TupleType) {
    const first = type.elements[0];
    if (first instanceof FunctionType) {
      return "tupleFunction";
    }
    return "tupleValue";
  }
  if (type instanceof ObjectType && type.properties.has("value")) {
    return "objectValue";
  }
  if (type instanceof NamedType && valueDelegateClassNames.has(type.name)) {
    return "objectValue";
  }
  return "unknownTuple";
}

export function collectVariableDelegateDeclarations(
  jsNames: ReadonlyMap<string, string>,
  program: Program,
  expressionTypes: ReadonlyMap<Node, AnalysisType> | undefined,
  valueDelegateClassNames: ReadonlySet<string>
): Map<Node, RuntimeVariableDelegateInfo> {
  const delegates = new Map<Node, RuntimeVariableDelegateInfo>();
  walkAst(program, (node) => {
    if (!(node instanceof VarStatement)) return;
    const statement: VarStatement = node;
    const declarations = statement.declarations && statement.declarations.length > 0
      ? statement.declarations
      : [new VarDeclarator(statement.name, undefined, undefined, statement.delegate)];
    for (const declaration of declarations) {
      const declarationName = declaration.name;
      if (!declaration.delegate || !(declarationName instanceof Identifier)) {
        continue;
      }
      const identifierName: Identifier = declarationName;
      const sourceName = identifierName.name;
      delegates.set(declaration.delegate as unknown as Node, {
        backingName: variableDelegateBackingName(sourceName, jsNames),
        kind: variableDelegateKind(
          expressionTypes?.get(declaration.delegate as unknown as Node),
          valueDelegateClassNames
        )
      });
    }
  });
  return delegates;
}

export function read(delegate: RuntimeVariableDelegateInfo): string {
  switch (delegate.kind) {
    case "function":
      return `${delegate.backingName}()`;
    case "tupleFunction":
      return `${delegate.backingName}[0]()`;
    case "objectValue":
      return `${delegate.backingName}.value`;
    case "tupleValue":
    case "unknownTuple":
      return `${delegate.backingName}[0]`;
  }
}

export function write(delegate: RuntimeVariableDelegateInfo, valueText: string): string {
  switch (delegate.kind) {
    case "objectValue":
      return `${delegate.backingName}.value = ${valueText}`;
    case "function":
      return `${delegate.backingName}(${valueText})`;
    case "tupleFunction":
    case "tupleValue":
    case "unknownTuple":
      return `${delegate.backingName}[1](${valueText})`;
  }
}

export function emitPropertyReferenceExpression(e: Emitter, propertyReference: PropertyReferenceExpression): string {
  const receiverName = nextGeneratedSymbol(e, "$$propertyReceiver");
  const receiverText = emitExpression(e, propertyReference.object, PREC_ASSIGNMENT, "right");
  const propertyName = propertyReference.property.name;
  return `((${receiverName}) => ({name: ${JSON.stringify(propertyName)}, get value() { return ${receiverName}.${propertyName}; }, set value(__$propertyValue) { ${receiverName}.${propertyName} = __$propertyValue; }}))(${receiverText})`;
}

function variableDelegate(e: Emitter, target: Expr): RuntimeVariableDelegateInfo | null {
  if (!(target instanceof Identifier)) {
    return null;
  }
  return e.variableDelegates.get((target as Identifier).name) ?? null;
}

export function emitVariableDelegateWrite(e: Emitter, node: AssignmentExpression | UpdateExpression, discarded: boolean): string | null {
  const delegate = variableDelegate(e, node instanceof AssignmentExpression ? node.left : node.argument);
  if (!delegate) return null;
  if (discarded) {
    if (node instanceof UpdateExpression) {
      return write(delegate, `${read(delegate)} ${node.operator === "++" ? "+" : "-"} 1`);
    } else {
      const operator = node.operator;
      if (operator === "=") return write(delegate, emitExpression(e, node.right, PREC_ASSIGNMENT, "right"));
      const binary = compoundAssignmentBinaryOperator(operator);
      if (!binary) return null;
      if (binary !== "&&" && binary !== "||" && binary !== "??") {
        const right = emitExpression(e, node.right, binaryPrecedence(binary), "right");
        return write(delegate, `${read(delegate)} ${binary} ${right}`);
      }
    }
  }
  return withAssignmentTemps(e, () => setterWrite(e, node, read(delegate), value => write(delegate, value)));
}
