import {
  accessorPartner, type AnnotationApplication, type ClassExpression, ClassFieldMember, type ClassMember,
  ClassMethodMember, ClassStatement, type Expr, type FunctionParameter, type Node, type OverloadableOperator
} from "compiler/ast/ast";
import { unusedIdentifierName } from "compiler/ast/traversal";
import type { AnalysisType } from "compiler/analysis/types";

export interface DecoratorOptions {
  experimentalDecorators?: boolean;
  emitDecoratorMetadata?: boolean;
}

export function decoratorOptions(options: DecoratorOptions): DecoratorOptions {
  return options.experimentalDecorators
    ? { experimentalDecorators: true, emitDecoratorMetadata: options.emitDecoratorMetadata === true }
    : {};
}

function decoratorValues(
  items: AnnotationApplication[] | undefined,
  types: ReadonlyMap<Node, AnalysisType>,
  emit: (expr: Expr) => string
): string[] {
  return (items ?? []).filter(item => types.has(item)).map(item => emit(item.decoratorExpression()));
}

export interface ClassDecorators {
  state: string;
  arguments: string;
  prelude: string[];
  keys: Map<ClassMember, number>;
  indices: Map<ClassMember, number>;
}

// Expressions evaluate in source order. The shared runtime then applies
// decorators in the order specified for each kind of class element.
export function classDecorators(
  node: ClassStatement | ClassExpression,
  types: ReadonlyMap<Node, AnalysisType> | undefined,
  emit: (expr: Expr) => string,
  operatorName: (operator: OverloadableOperator, parameters: FunctionParameter[]) => string,
  binding: string,
  inferredName?: string
): ClassDecorators | undefined {
  if (!types || (!node.annotations?.length &&
      !node.members.some(member => member.annotations?.length))) return undefined;

  const classes = decoratorValues(node.annotations, types, emit);
  const indices = new Map<ClassMember, number>();
  const keys = new Map<ClassMember, number>();
  const entries: string[] = [];
  const access: string[] = [];
  let startInstance = false;
  for (const member of node.members) {
    const decorators = decoratorValues(member.annotations, types, emit);
    // Every computed key in a decorated class participates in the same
    // left-to-right evaluation, including keys without decorators.
    if (!decorators.length && !member.computedKey) continue;
    const index = entries.length;
    if (member.computedKey) keys.set(member, index);
    if (!decorators.length && member.computedKey) {
      entries.push(`[[], "key", ${emit(member.computedKey)}]`);
      continue;
    }
    indices.set(member, index);
    const kind = member instanceof ClassFieldMember ? (member.autoAccessor ? "accessor" : "field")
      : member.accessorKind === "get" ? "getter" : member.accessorKind === "set" ? "setter" : "method";
    const name = member instanceof ClassMethodMember && member.operator
      ? operatorName(member.operator, member.parameters) : member.name.name;
    const key = member.computedKey ? emit(member.computedKey) : JSON.stringify(name);
    entries.push(`[[${decorators.join(", ")}], "${kind}", ${key}, ${!!member.isStatic}]`);
    if (!member.isStatic && kind !== "field" && kind !== "accessor") startInstance = true;
    if (name.startsWith("#")) {
      const parts = [`has: obj => ${name} in obj`];
      if (kind !== "setter") parts.push(`get: obj => obj.${name}`);
      if (kind === "field" || kind === "setter" || kind === "accessor") parts.push(`set: (obj, value) => { obj.${name} = value; }`);
      access.push(`${index}: { ${parts.join(", ")} }`);
    }
  }
  if (!classes.length && !indices.size) return undefined;
  let state = unusedIdentifierName(node, "$$dec");
  while (node.members.some(member => member.name.name.startsWith("#" + state))) {
    state = unusedIdentifierName(node, state + "_");
  }
  const privateAccess = access.length ? `, { ${access.join(", ")} }` : "";
  const prelude = [binding
    ? `static { ${binding} = this; ${binding} = ${state}.apply(this${privateAccess || ", undefined"}, ${JSON.stringify(binding)}); }`
    : inferredName ? `static { ${state}.apply(this${privateAccess || ", undefined"}, ${JSON.stringify(inferredName)}); }`
    : `static { ${state}.apply(this${privateAccess}); }`];
  if (startInstance) prelude.push(`#${state}Start = ${state}.start(this);`);
  return { state, indices, keys, prelude, arguments: `[${classes.join(", ")}], [${entries.join(", ")}]` };
}

// Legacy metadata can refer to runtime constructors. Erased types carry
// Object, except for primitives, arrays, functions and an absent return.
function designType(annotation: string | undefined, resolve: (name: string) => string): string {
  if (!annotation) return "Object";
  const name = annotation.trim();
  if (name.endsWith("[]") || name.startsWith("[") || /^(Readonly)?Array</.test(name)) return "Array";
  if (name.includes("=>")) return "Function";
  if (/^(["']|string$)/.test(name)) return "String";
  if (/^(-?\d|number$|int$|float$)/.test(name)) return "Number";
  if (/^(boolean|true|false)$/.test(name)) return "Boolean";
  if (name === "bigint") return "BigInt";
  if (name === "symbol") return "Symbol";
  if (/^(never|void|undefined|null)$/.test(name)) return "void 0";
  if (/^(unknown|any|object|this)$/.test(name)) return "Object";
  const type = name.split("<", 1)[0]!;
  if (!/^[$a-zA-Z_][$a-zA-Z_0-9]*$/.test(type)) return "Object";
  const constructor = resolve(type);
  return `(typeof ${constructor} === "function" ? ${constructor} : Object)`;
}

export interface LegacyDecorators {
  calls: string[];
  replaceClass: boolean;
  keys: Map<ClassMember, string>;
}

export function legacyDecorators(
  node: ClassStatement | ClassExpression, name: string, types: ReadonlyMap<Node, AnalysisType> | undefined,
  emit: (expr: Expr) => string, metadata: boolean, getHelper: () => string,
  resolve: (name: string) => string, reserve: () => string
): LegacyDecorators | undefined {
  if (!types || !name) return undefined;
  const classes = decoratorValues(node.annotations, types, emit);
  const instance: string[] = [], statics: string[] = [];
  const keys = new Map<ClassMember, string>();
  let constructorParameters: FunctionParameter[] = [];
  const parameterTypes = (params: FunctionParameter[]) =>
    `[${params.map(p => designType(p.typeAnnotation?.name, resolve)).join(", ")}]`;
  for (const member of node.members) {
    const method = member instanceof ClassMethodMember ? member : undefined;
    const ctor = method && member.name.name === "constructor";
    const decorators = ctor ? classes : decoratorValues(member.annotations, types, emit);
    const parameters: FunctionParameter[] = method ? method.parameters.filter(p => !p.thisParameter) : [];
    for (let i = 0; i < parameters.length; i++) {
      for (const value of decoratorValues(parameters[i]!.annotations, types, emit)) {
        decorators.push(`${getHelper()}.param(${i}, ${value})`);
      }
    }
    if (ctor) {
      constructorParameters = parameters;
      continue;
    }
    if (!decorators.length) continue;
    const helper = getHelper();
    const field = member instanceof ClassFieldMember ? member : undefined;
    if (metadata) {
      const pair = method?.accessorKind ? accessorPartner(node, method) : undefined;
      const metadataParameters = pair?.accessorKind === "set" ? pair.parameters.filter(p => !p.thisParameter) : parameters;
      const property = field ? designType(field.typeAnnotation?.name, resolve)
        : !method?.accessorKind ? "Function" : designType(method.returnType?.name ?? pair?.returnType?.name ?? metadataParameters[0]?.typeAnnotation?.name, resolve);
      decorators.push(`${helper}.metadata("design:type", ${property})`);
      if (method) {
        decorators.push(`${helper}.metadata("design:paramtypes", ${parameterTypes(metadataParameters)})`);
        if (!method.accessorKind) {
          const result = method.async ? "Promise" : method.returnType ? designType(method.returnType.name, resolve) : "void 0";
          decorators.push(`${helper}.metadata("design:returntype", ${result})`);
        }
      }
    }
    const target = member.isStatic ? name : name + ".prototype";
    const key = member.computed ? reserve() : JSON.stringify(member.name.name);
    if (member.computed) keys.set(member, key);
    const desc = field && !field.autoAccessor ? "void 0" : "null";
    const call = `${helper}([${decorators.join(", ")}], ${target}, ${key}, ${desc});`;
    (member.isStatic ? statics : instance).push(call);
  }
  const calls = [...instance, ...statics];
  if (classes.length) {
    const helper = getHelper();
    if (metadata) classes.push(`${helper}.metadata("design:paramtypes", ${parameterTypes(constructorParameters)})`);
    calls.push(`${name} = ${helper}([${classes.join(", ")}], ${name});`);
  }
  return calls.length ? { calls, replaceClass: classes.length > 0, keys } : undefined;
}
