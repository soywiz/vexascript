import { operatorRuntimeName } from "compiler/syntax/operator";
import { annotatedName } from "./annotations";
import { callArguments } from "./callArguments";
import { mappedStatement } from "./control";
import { classDecorators, type ClassDecorators, legacyDecorators } from "./decorators";
import { functionParameterBindingNames, withVariableDelegateScope, withVariableDelegateShadows } from "./delegates";
import {
  asyncEmitPrefix, emitExpression, emitFunctionParameters, emitListElement, type Emitter, eraseTypeArguments,
  PREC_MEMBER, statementCode
} from "./emitter";
import {
  nextOptionalAssignmentTemp, optionalAssignmentDeclaration, scopedBlock, withOptionalAssignmentScope
} from "./optionalAssignment";
import {
  ArrowFunctionExpression, CallExpression, ClassExpression, ClassFieldMember, ClassInitBlock, ClassMethodMember,
  ClassPrimaryConstructorParameter, ClassStatement, Expr, ExprStatement, FunctionExpression, FunctionParameter,
  Identifier, InterfaceMember, InterfaceMethodMember, InterfacePropertyMember, ObjectLiteral, ObjectProperty
} from "compiler/syntax/ast";
import { containsIdentifier, unusedIdentifierName } from "compiler/syntax/traversal";

export function namedInitializer(e: Emitter, expression: Expr, name: string | undefined): string {
  return expression instanceof ClassExpression && !expression.name && name
    ? classWithName(e, expression, undefined, name)
    : emitListElement(e, expression);
}

function classInstanceMemberNames(statement: ClassStatement, members: Array<ClassFieldMember | ClassMethodMember>): Set<string> {
  const names = new Set<string>();
  for (const parameter of statement.primaryConstructorParameters ?? []) {
    names.add(parameter.name.name);
  }
  for (const member of members) {
    if (!(member instanceof ClassMethodMember) || member.name.name !== "constructor") continue;
    const constructor = member as ClassMethodMember;
    for (const parameter of constructor.parameters) {
      if (parameter.name instanceof Identifier && (parameter.accessModifier !== undefined || parameter.isReadonly === true)) {
        names.add(parameter.name.name);
      }
    }
  }
  for (const member of members) {
    if (member.name.name !== "constructor" && member.isStatic !== true) {
      names.add(member.name.name);
    }
  }
  return names;
}

function classDelegateTarget(e: Emitter, expression: Expr, instanceMemberNames: Set<string>): string {
  if (expression instanceof ObjectLiteral) {
    const objectLiteral = expression as ObjectLiteral;
    if (objectLiteral.properties.length === 1) {
      const property = objectLiteral.properties[0]!;
      if (property instanceof ObjectProperty && (property as ObjectProperty).shorthand === true) {
        return classDelegateTarget(e, (property as ObjectProperty).value, instanceMemberNames);
      }
    }
  }
  if (expression instanceof Identifier && instanceMemberNames.has((expression as Identifier).name)) {
    return `this.${(expression as Identifier).name}`;
  }
  if (expression instanceof ArrowFunctionExpression || expression instanceof FunctionExpression) {
    return `(${emitExpression(e, expression, PREC_MEMBER, "left")})()`;
  }
  return emitExpression(e, expression, PREC_MEMBER, "left");
}

function classDelegates(e: Emitter, statement: ClassStatement, members: Array<ClassFieldMember | ClassMethodMember>): string[] {
  const existingNames = new Set(members.map((member) => member.name.name));
  const instanceMemberNames = classInstanceMemberNames(statement, members);
  const lines: string[] = [];
  for (const classDelegate of statement.classDelegates ?? []) {
    for (const rawInterfaceMember of e.interfaceMembers.get(classDelegate.typeAnnotation.name) ?? []) {
      const interfaceMember = rawInterfaceMember as InterfaceMember;
      const target = classDelegateTarget(e, classDelegate.expression, instanceMemberNames);
      if (interfaceMember instanceof InterfacePropertyMember) {
        const property = interfaceMember as InterfacePropertyMember;
        if (existingNames.has(property.name.name)) continue;
        existingNames.add(property.name.name);
        lines.push(`get ${property.name.name}() { return ${target}.${property.name.name}; }`);
      } else {
        const method = interfaceMember as InterfaceMethodMember;
        if (existingNames.has(method.name.name)) continue;
        existingNames.add(method.name.name);
        const parameters = emitFunctionParameters(e, method.parameters);
        const argumentNames = method.parameters
          .filter((parameter) => parameter.thisParameter !== true)
          .map((parameter) => (parameter.name as Identifier).name);
        lines.push(`${method.name.name}(${parameters}) { return ${target}.${method.name.name}(${argumentNames.join(", ")}); }`);
      }
    }
  }
  return lines;
}

function primaryConstructor(
  e: Emitter,
  parameters: ClassPrimaryConstructorParameter[] | undefined,
  members: Array<ClassFieldMember | ClassMethodMember>,
  initBlocks: readonly ClassInitBlock[] = [],
  baseArguments?: Expr[],
  baseClass?: Identifier,
  decorations?: ClassDecorators
): string | null {
  if ((!parameters || parameters.length === 0) && baseArguments === undefined) {
    return null;
  }

  const hasExplicitConstructor = members.some(
    (member) => member instanceof ClassMethodMember && member.name.name === "constructor"
  );
  if (hasExplicitConstructor) {
    return null;
  }

  const primaryParameters = parameters ?? [];
  const params = primaryParameters
    .map((parameter) => {
      const name = parameter.name.name;
      return parameter.defaultValue ? `${name} = ${emitListElement(e, parameter.defaultValue)}` : name;
    })
    .join(", ");
  const assignments: string[] = [];

  if (baseClass) {
    assignments.push(`super(${callArguments(e, baseClass, baseArguments ?? []).join(", ")});`);
  }

  for (const parameter of primaryParameters) {
    assignments.push(`this.${(parameter.name as Identifier).name} = ${(parameter.name as Identifier).name};`);
  }
  for (const member of members) {
    if (
      !(member instanceof ClassFieldMember) ||
      member.isStatic === true ||
      member.computed === true ||
      (!member.initializer && !decorations?.indices.has(member))
    ) {
      continue;
    }
    const index = decorations?.indices.get(member);
    const value = member.initializer ? emitListElement(e, member.initializer) : "void 0";
    if (index !== undefined && decorations) {
      assignments.push(`this.${member.name.name} = ${decorations.state}.init(${index}, this, ${value});`);
      assignments.push(`${decorations.state}.after(${index}, this);`);
    } else {
      assignments.push(`this.${member.name.name} = ${value};`);
    }
  }
  for (const initBlock of initBlocks) {
    assignments.push(...initBlock.body.body.map((statement) => statementCode(e, statement)));
  }

  return `constructor(${params}) {${assignments.length > 0 ? ` ${assignments.join(" ")}` : ""} }`;
}

function isParameterProperty(parameter: FunctionParameter): boolean {
  return parameter.accessModifier !== undefined || parameter.isReadonly === true;
}

function emitConstructorBlock(e: Emitter, method: ClassMethodMember, initBlocks: readonly ClassInitBlock[] = []): string {
  const assignments = method.parameters
    .filter(isParameterProperty)
    .map((parameter) => `this.${(parameter.name as Identifier).name} = ${(parameter.name as Identifier).name};`);
  const scope = withOptionalAssignmentScope<string[]>(e, () =>
    withVariableDelegateScope(e, method.body.body, inner => {
      const statements = method.body.body.map(child => mappedStatement(inner, child));
      e.generatedSymbolCounter = inner.generatedSymbolCounter;
      return statements;
    })
  );
  const emittedStatements = scope.result;
  const temps = scope.temps;
  const firstStatement = method.body.body[0];
  const insertAt = firstStatement instanceof ExprStatement &&
    (firstStatement as ExprStatement).expression instanceof CallExpression &&
    ((firstStatement as ExprStatement).expression as CallExpression).callee instanceof Identifier &&
    (((firstStatement as ExprStatement).expression as CallExpression).callee as Identifier).name === "super"
      ? 1
      : 0;
  if (temps.length > 0) {
    emittedStatements.splice(insertAt, 0, optionalAssignmentDeclaration(temps));
  }
  if (assignments.length > 0) {
    emittedStatements.splice(insertAt, 0, assignments.join("\n"));
  }
  if (initBlocks.length > 0) {
    const emittedInitStatements = initBlocks.flatMap((initBlock) =>
      initBlock.body.body.map((statement) => statementCode(e, statement))
    );
    emittedStatements.splice(insertAt + (assignments.length > 0 ? 1 : 0), 0, ...emittedInitStatements);
  }
  if (emittedStatements.length === 0) return "{}";
  return `{
${emittedStatements.join("\n")}
}`;
}

function emitClassMember(
  e: Emitter,
  member: ClassFieldMember | ClassMethodMember,
  initBlocks: readonly ClassInitBlock[] = [],
  initializeInstanceFieldInConstructor = false,
  accessorName = "",
  decorations?: ClassDecorators,
  legacyKey?: string
): string {
  const index = decorations?.indices.get(member);
  const state = decorations?.state;
  const computedKey = (key: Expr): string => {
    const slot = decorations?.keys.get(member);
    if (slot !== undefined) return `[${state}.key(${slot})]`;
    const name = emitExpression(e, key);
    return legacyKey ? `[${legacyKey} = ${name}]` : `[${name}]`;
  };
  const staticPrefix = member.isStatic === true ? "static " : "";
  if (member instanceof ClassFieldMember) {
    const field = member as ClassFieldMember;
    const fieldName = field.computed === true
      ? computedKey(field.computedKey!)
      : field.name.name;
    let declaration = fieldName;
    let suffix = "";
    if (field.autoAccessor) {
      declaration = accessorName;
      const hidden = index !== undefined && fieldName.startsWith("#");
      const key = hidden ? `[${state}.hidden(${index})]` : fieldName;
      suffix = `\n${staticPrefix}get ${key}() { return this.${declaration}; }\n${staticPrefix}set ${key}(value) { this.${declaration} = value; }`;
      if (hidden) {
        suffix += `\n${staticPrefix}get ${fieldName}() { return ${state}.descriptor(${index}).get.call(this); }`;
        suffix += `\n${staticPrefix}set ${fieldName}(value) { ${state}.descriptor(${index}).set.call(this, value); }`;
      }
    }
    const value = field.initializer && !initializeInstanceFieldInConstructor ? emitListElement(e, field.initializer) : "";
    if (index !== undefined && !initializeInstanceFieldInConstructor) {
      const after = field.isStatic
        ? `static { ${state}.after(${index}, this); }`
        : `#${state}After${index} = ${state}.after(${index}, this);`;
      return `${staticPrefix}${declaration} = ${state}.init(${index}, this, ${value || "void 0"});\n${after}${suffix}`;
    }
    return `${staticPrefix}${declaration}${value ? " = " + value : ""};${suffix}`;
  }

  const method = member as ClassMethodMember;
  const accessorPrefix = method.accessorKind ? `${method.accessorKind} ` : "";
  const asyncPrefix = asyncEmitPrefix(method.async, method.sync);
  const generatorPrefix = method.generator === true ? "*" : "";
  const methodName = method.computed
    ? computedKey(method.computedKey!)
    : method.operator
      ? operatorRuntimeName(method.operator, method.parameters)
      : method.name.name;
  return withVariableDelegateShadows<string>(e, functionParameterBindingNames(method.parameters), (e) => {
    const body = methodName === "constructor" ? emitConstructorBlock(e, method, initBlocks) : scopedBlock(e, method.body);
    const hidden = index !== undefined && methodName.startsWith("#");
    const key = hidden ? `[${state}.hidden(${index})]` : methodName;
    const code = `${staticPrefix}${asyncPrefix}${accessorPrefix}${generatorPrefix}${key}(${emitFunctionParameters(e, method.parameters)}) ${body}`;
    if (!hidden) return code;
    const descriptor = `${state}.descriptor(${index})`;
    const forward = method.accessorKind === "set"
      ? `set ${methodName}(value) { ${descriptor}.set.call(this, value); }`
      : `get ${methodName}() { return ${descriptor}.${method.accessorKind ? "get.call(this)" : "value"}; }`;
    return `${code}\n${staticPrefix}${forward}`;
  });
}

export function classWithName(e: Emitter, classLike: ClassStatement | ClassExpression, resolvedName?: string, inferredName?: string): string {
  const members = classLike.members.filter(member =>
    !(member instanceof ClassFieldMember) || member.declared !== true
  );
  const initBlocks = classLike.initBlocks ?? [];
  let runtimeBaseName = classLike.extendsType &&
    (e.sourceLanguage === "typescript" ||
      !e.interfaceNames.has(classLike.extendsType.name) ||
      e.classNames.has(classLike.extendsType.name) ||
      e.runtimeConstructorNames.has(eraseTypeArguments(classLike.extendsType.name)))
    ? eraseTypeArguments(classLike.extendsType.name)
    : null;
  const factory = classLike.extendsType && classLike.extendsArguments &&
    (e.sourceLanguage === "typescript" || e.expressionTypes?.has(classLike.extendsType));
  if (factory && classLike.extendsType && classLike.extendsArguments) {
    const callee = new Identifier(eraseTypeArguments(classLike.extendsType.name));
    runtimeBaseName = emitListElement(e, new CallExpression(callee, classLike.extendsArguments));
  }
  const explicitConstructor = members.some(
    (member) => member instanceof ClassMethodMember && member.name.name === "constructor"
  );
  const name = resolvedName ?? classLike.name?.name ?? "";
  const mode = e.decorators;
  // A named class expression has an immutable self binding. Methods of a
  // replaced class must instead close over the final decorated constructor.
  const binding = classLike instanceof ClassStatement && classLike.annotations?.some(item => e.expressionTypes?.has(item)) &&
    members.some(member => containsIdentifier(member, classLike.name.name)) ? name : "";
  const classicDefault = mode.experimentalDecorators && classLike instanceof ClassExpression && inferredName === "default"
    ? unusedIdentifierName(classLike, "default_1") : "";
  const legacy = mode.experimentalDecorators && (classLike instanceof ClassStatement || classicDefault)
    ? legacyDecorators(classLike, classicDefault || name, e.expressionTypes, expr => emitListElement(e, expr), !!mode.emitDecoratorMetadata,
        () => mode.helper ??= unusedIdentifierName(mode.root ?? classLike, "__decorate"), name => annotatedName(e, name), () => nextOptionalAssignmentTemp(e), mode.root)
    : undefined;
  const decorations = mode.experimentalDecorators ? undefined
    : classDecorators(classLike, e.expressionTypes, expr => emitListElement(e, expr), operatorRuntimeName, binding, inferredName, runtimeBaseName);
  if (decorations && !e.decorators.helper) {
    e.decorators.helper = unusedIdentifierName(e.decorators.root ?? classLike, "$$vexaDecorate");
  }
  const syntheticConstructor = primaryConstructor(e,
    classLike.primaryConstructorParameters,
    members,
    initBlocks,
    factory ? undefined : classLike.extendsArguments,
    runtimeBaseName === null ? undefined : new Identifier(runtimeBaseName),
    decorations
  );
  const initStatements = (): string => initBlocks.flatMap((block) =>
    block.body.body.map((statement) => statementCode(e, statement))
  ).join("\n");
  const defaultInitConstructor = !explicitConstructor && !syntheticConstructor && initBlocks.length > 0
    ? classLike.extendsType
      ? `constructor(...args) {\nsuper(...args);\n${initStatements()}\n}`
      : `constructor() {\n${initStatements()}\n}`
    : null;
  const memberLines: string[] = [];
  const initializeInstanceFieldsInPrimaryConstructor = syntheticConstructor !== null &&
    (classLike.primaryConstructorParameters?.length ?? 0) > 0;
  if (decorations) memberLines.push(...decorations.prelude);
  if (syntheticConstructor) {
    if (classLike.name) e.blockStatements?.push({ statement: classLike.name, emitted: syntheticConstructor });
    memberLines.push(syntheticConstructor);
  }
  if (defaultInitConstructor) memberLines.push(defaultInitConstructor);
  memberLines.push(
    ...members.map((member, memberIndex) => {
      const pair = member instanceof ClassMethodMember && e.blockStatements ? { statement: member, emitted: "" } : undefined;
      if (pair) e.blockStatements?.push(pair);
      const code = emitClassMember(e,
        member,
        member instanceof ClassMethodMember && member.name.name === "constructor" ? initBlocks : [],
        initializeInstanceFieldsInPrimaryConstructor &&
          member instanceof ClassFieldMember &&
          member.isStatic !== true &&
          member.computed !== true &&
          (member.initializer !== undefined || decorations?.indices.has(member) === true),
        member instanceof ClassFieldMember && member.autoAccessor
          ? unusedIdentifierName(classLike, `#$$accessor${memberIndex}`) : "",
        decorations,
        legacy?.keys.get(member)
      );
      if (pair) pair.emitted = code;
      return code;
    }),
    ...classDelegates(e, classLike as ClassStatement, members)
  );
  const extendsClause = runtimeBaseName ? ` extends ${decorations ? decorations.state + ".base" : runtimeBaseName}` : "";
  const internalName = binding ? "" : name;
  if (binding && legacy?.replaceClass) memberLines.unshift(`static { ${name} = this; }`);
  const code = `class${internalName.length > 0 ? ` ${internalName}` : ""}${extendsClause} {${memberLines.length > 0 ? `\n${memberLines.join("\n")}\n` : ""}}`;
  if (legacy) {
    if (classicDefault) {
      return `(() => {\nlet ${classicDefault} = ${code};\n${legacy.calls.join("\n")}\nreturn ${classicDefault};\n})()`;
    }
    const declaration = !legacy.replaceClass ? code
      : binding ? `let ${name};\n${name} = ${code};` : `let ${name} = ${code};`;
    return [declaration, ...legacy.calls].join("\n");
  }
  if (!decorations) return code;
  const definition = binding ? `{ let ${binding}; return ${code}; }` : code;
  const decorated = `${e.decorators.helper}(${decorations.arguments}, ${decorations.state} => ${definition})`;
  return classLike instanceof ClassStatement ? `let ${name} = ${decorated};` : decorated;
}
