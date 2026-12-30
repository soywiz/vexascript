import {
  BlockStatement, ClassStatement, EnumStatement, ExportStatement, FunctionStatement, NamespaceStatement,
  Statement, VarStatement
} from "compiler/syntax/ast";
import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import {
  type AnalysisType, ArrayType, FunctionType, FunctionTypeParameter, NamedType, ObjectType, RangeType,
  TupleType, UnionType, IntersectionType, UNKNOWN_TYPE, arrayType, functionType, intersectionType, namedType,
  objectTypeWithProperties, rangeType, tupleType, unionType, UnknownType
} from "./types";
import { declarationIndexForStatements } from "./declarationIndex";
import { transformTypeMap } from "./genericCalls";
import { declarationMemberName, addResolvedMemberType } from "./class";
import type { TypeChecker } from "./TypeChecker";

// Also make declarations in namespaces visible through their unqualified names.
export function collectNestedNamespaceDeclarations(checker: TypeChecker, statements: readonly Statement[], names: Set<string>): void {
  const nested = declarationIndexForStatements(statements).nestedNamespaceDeclarations;
  checker.collectClassStatements(nested, names);
  checker.collectInterfaceStatements(nested, names);
  checker.collectTypeAliasStatements(nested, names);
  checker.collectVarStatements(nested, names);
}

export function collectNamespaceStatements(checker: TypeChecker, statements: readonly Statement[], nameSet?: Set<string>): void {
  const pending: Statement[] = [...statements];
  while (pending.length > 0) {
    const statement = pending.shift()!;
    const candidate = statement instanceof ExportStatement ? (statement as ExportStatement).declaration : statement;
    if (!(candidate instanceof NamespaceStatement)) continue;
    const namespaceStatement = candidate as NamespaceStatement;
    if (!namespaceStatement.globalAugmentation) {
      const name = namespaceStatement.names?.[0]?.name;
      if (name) {
        nameSet?.add(name);
        const existing = checker.namespaceStatementsByName.get(name);
        if (!existing) {
          checker.namespaceStatementsByName.set(name, namespaceStatement);
        } else {
          checker.namespaceStatementsByName.set(name, new NamespaceStatement(
            existing.declarationKind,
            new BlockStatement(
              [...existing.body.body, ...namespaceStatement.body.body],
              existing.body.annotations,
              existing.body.jsName
            ),
            existing.declared,
            existing.globalAugmentation,
            existing.names,
            existing.externalModuleName,
            existing.annotations,
            existing.jsName
          ));
        }
      }
    }
    pending.push(...namespaceStatement.body.body);
  }
}

/**
 * Derives the type of a named member from an exported declaration when there
 * is no bound scope available (e.g. namespace comes from an external .d.ts).
 * Falls back to UNKNOWN_TYPE for unrecognised patterns.
 */
export function qualifyNamespaceType(checker: TypeChecker, type: AnalysisType, namespaceName: string): AnalysisType {
  if (namespaceName !== "Intl") return type;
  if (type instanceof NamedType) {
    if (type.name.startsWith("keyof ")) {
      const operand = checker.typeFromTypeNameLoose(type.name.slice("keyof ".length).trim());
      return checker.keyofType(qualifyNamespaceType(checker, operand, namespaceName));
    }
    const qualifiedName = type.name.includes(".") ? type.name : `${namespaceName}.${type.name}`;
    const resolvedName = checker.classStatementsByName.has(qualifiedName) ||
        checker.interfaceStatementsByName.has(qualifiedName) ||
        checker.enumStatementsByName.has(qualifiedName) ||
        checker.typeAliasStatementsByName.has(qualifiedName)
      ? qualifiedName
      : type.name;
    return namedType(
      resolvedName,
      type.typeArguments?.map((argument) => qualifyNamespaceType(checker, argument, namespaceName))
    );
  }
  if (type instanceof FunctionType) {
    return functionType(
      type.parameters.map((parameter) => new FunctionTypeParameter(
        parameter.name,
        qualifyNamespaceType(checker, parameter.type, namespaceName),
        parameter.receiver || undefined,
        parameter.optional,
        parameter.rest || undefined
      )),
      qualifyNamespaceType(checker, type.returnType, namespaceName),
      type.typeParameters,
      transformTypeMap(
        type.typeParameterConstraints,
        (constraint) => qualifyNamespaceType(checker, constraint, namespaceName)
      ),
      transformTypeMap(
        type.typeParameterDefaults,
        (defaultType) => qualifyNamespaceType(checker, defaultType, namespaceName)
      ),
      type.assertion
        ? {
            target: type.assertion.target,
            ...(type.assertion.type
              ? { type: qualifyNamespaceType(checker, type.assertion.type, namespaceName) }
              : {})
          }
        : undefined,
      type.constTypeParameters
    );
  }
  if (type instanceof ObjectType) {
    return objectTypeWithProperties(
      transformTypeMap(
        type.properties,
        (memberType) => qualifyNamespaceType(checker, memberType, namespaceName)
      )!,
      type.propertyOwnerTypeNames
    );
  }
  if (type instanceof ArrayType) return arrayType(qualifyNamespaceType(checker, type.elementType, namespaceName), type.isReadonly === true);
  if (type instanceof RangeType) return rangeType(qualifyNamespaceType(checker, type.elementType, namespaceName));
  if (type instanceof TupleType) return tupleType(type.elements.map((element) => qualifyNamespaceType(checker, element, namespaceName)), type.isReadonly === true, type.restIndex);
  if (type instanceof UnionType) return unionType(type.types.map((member) => qualifyNamespaceType(checker, member, namespaceName)));
  if (type instanceof IntersectionType) return intersectionType(type.types.map((member) => qualifyNamespaceType(checker, member, namespaceName)));
  return type;
}

export function resolveNamespaceMembers(checker: TypeChecker, typeName: string, namespaceStatement: NamespaceStatement): Map<string, AnalysisType> {
  const scope = checker.bound.scopeByNode.get(namespaceStatement);
  const members = new Map<string, AnalysisType>();
  for (const child of namespaceStatement.body.body) {
    if (scope && namespaceStatement.declared !== true) {
      // Local namespace with a bound scope: only exported members are visible.
      if (!(child instanceof ExportStatement)) continue;
      const exported = child as ExportStatement;
      const names: string[] = [];
      if (exported.declaration instanceof VarStatement) {
        const variable = exported.declaration as VarStatement;
        if (variable.declarations?.length) {
          for (const declaration of variable.declarations) names.push(...bindingIdentifiers(declaration.name).map((identifier) => identifier.name));
        } else {
          names.push(...bindingIdentifiers(variable.name).map((identifier) => identifier.name));
        }
      } else if (exported.declaration instanceof FunctionStatement || exported.declaration instanceof ClassStatement || exported.declaration instanceof EnumStatement || exported.declaration instanceof NamespaceStatement) {
        const declaration = exported.declaration as FunctionStatement | ClassStatement | EnumStatement | NamespaceStatement;
        names.push(declaration instanceof NamespaceStatement ? declaration.names?.[0]?.name ?? "" : declaration.name.name);
      }
      for (const specifier of exported.specifiers ?? []) names.push(specifier.exported.name);
      for (const name of names.filter(Boolean)) members.set(name, scope.symbols.get(name)?.type ?? UNKNOWN_TYPE);
    } else {
      // External namespace (e.g. from node_modules .d.ts): no bound scope.
      // In ambient .d.ts context all direct declarations are implicitly
      // accessible, so process both ExportStatement children and bare
      // declarations without requiring an explicit export keyword.
      const declaration =
        child instanceof ExportStatement ? (child as ExportStatement).declaration ?? child : child;
      const memberType = checker.memberTypeFromExternalDeclaration(declaration, "", typeName);
      if (memberType instanceof UnknownType) continue;
      const name = declarationMemberName(declaration);
      if (name) addResolvedMemberType(members, name, memberType);
      if (child instanceof ExportStatement) {
        for (const specifier of (child as ExportStatement).specifiers ?? []) {
          addResolvedMemberType(members, specifier.exported.name, UNKNOWN_TYPE);
        }
      }
    }
  }
  return members;
}
