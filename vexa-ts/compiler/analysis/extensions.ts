import { type AnalysisType, ArrayType, BuiltinType, NamedType, TupleType, UnionType } from "./types";
import { parseTypeNameShape } from "./typeNames";
import { isNullishType } from "./typeClassifiers";
import { removeNullishFromType } from "./typeOperations";
import type { TypeChecker } from "./TypeChecker";

export function extensionReceiverNames(checker: TypeChecker, objectType: AnalysisType): string[] {
  const receiverNames: string[] = [];
  const addReceiverName = (name: string): void => {
    if (!receiverNames.includes(name)) {
      receiverNames.push(name);
    }
  };
  if (objectType instanceof BuiltinType) {
    addReceiverName(objectType.name);
    if (objectType.name === "int") addReceiverName("number");
  } else if (objectType instanceof NamedType) {
    const cachedReceiverNames = checker.extensionReceiverNamesByNamedType.get(objectType.name);
    if (cachedReceiverNames) {
      for (const name of cachedReceiverNames) addReceiverName(name);
    } else {
      collectExtensionReceiverNamesForNamedType(checker, objectType.name, receiverNames, new Set<string>());
      checker.extensionReceiverNamesByNamedType.set(objectType.name, [...receiverNames]);
    }
  } else if (objectType instanceof UnionType) {
    for (const member of objectType.types) {
      if (!isNullishType(member)) {
        for (const name of extensionReceiverNames(checker, member)) addReceiverName(name);
      }
    }
  } else if (objectType instanceof ArrayType || objectType instanceof TupleType) {
    addReceiverName("Array");
  }
  return receiverNames;
}

function collectExtensionReceiverNamesForNamedType(
  checker: TypeChecker,
  typeName: string,
  receiverNames: string[],
  visited: Set<string>
): void {
  const normalizedTypeName = parseTypeNameShape(typeName).baseName;
  if (visited.has(normalizedTypeName)) {
    return;
  }
  visited.add(normalizedTypeName);
  if (!receiverNames.includes(normalizedTypeName)) {
    receiverNames.push(normalizedTypeName);
  }

  const classStatement = checker.classStatementsByName.get(normalizedTypeName);
  if (classStatement) {
    if (classStatement.extendsType) {
      collectExtensionReceiverNamesForNamedType(checker, classStatement.extendsType.name, receiverNames, visited);
    }
    for (const implementedType of classStatement.implementsTypes ?? []) {
      collectExtensionReceiverNamesForNamedType(checker, implementedType.name, receiverNames, visited);
    }
  }

  const interfaceStatement = checker.interfaceStatementsByName.get(normalizedTypeName);
  if (!interfaceStatement) {
    return;
  }
  for (const parentType of interfaceStatement.extendsTypes ?? []) {
    collectExtensionReceiverNamesForNamedType(checker, parentType.name, receiverNames, visited);
  }
}

export function shadowsInheritedExtension(checker: TypeChecker, objectType: AnalysisType, receiver: string, name: string): boolean {
  const type = removeNullishFromType(objectType);
  return type instanceof NamedType && type.name !== receiver &&
    checker.resolveNamedTypeMembers(type, name)?.has(name) === true;
}
