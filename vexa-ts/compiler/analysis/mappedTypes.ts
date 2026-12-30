import type { TypeChecker } from "./TypeChecker";
import { type AnalysisType, builtinType, LiteralType, NamedType, UnionType, typeToString, unionType } from "./types";
import {
  isReadonlyPropertyName, normalizePropertyName, propertyTypeWithoutUndefined,
  stripReadonlyPropertyPrefix, toReadonlyPropertyName
} from "./propertyNames";
import { removeNullishFromType } from "./typeOperations";
import { substituteTypeParametersInComputedName } from "./typeAliases";
import { escapeRegexText, parseObjectTypeAnnotation, parseTypeNameShape } from "./typeNames";

export function applyMappedUtilityOptionalModifier(
  propertyType: AnalysisType,
  optionalModifier: "?" | "+?" | "-?" | undefined
): AnalysisType {
  if (optionalModifier === "-?") {
    const present = removeNullishFromType(propertyType);
    return propertyTypeWithoutUndefined(present) ?? present;
  }
  if (optionalModifier === "?" || optionalModifier === "+?") {
    return unionType([propertyType, builtinType("undefined")]);
  }
  return propertyType;
}

export function applyMappedUtilityReadonlyModifier(
  remappedKey: string,
  sourcePropertyName: string,
  readonlyModifier: "readonly" | "+readonly" | "-readonly" | undefined
): string {
  if (readonlyModifier === "readonly" || readonlyModifier === "+readonly") {
    return toReadonlyPropertyName(remappedKey);
  }
  if (readonlyModifier === "-readonly") {
    return stripReadonlyPropertyPrefix(remappedKey);
  }
  return isReadonlyPropertyName(sourcePropertyName)
    ? toReadonlyPropertyName(remappedKey)
    : stripReadonlyPropertyPrefix(remappedKey);
}

export function mappedUtilitySubstitutedPropertyText(
  typeText: string,
  sourceTypeParameterName: string,
  keyParameterName: string,
  propertyName: string,
  propertyType: AnalysisType,
  substitutions: Map<string, AnalysisType>
): string {
  const indexedPropertyPattern = new RegExp(
    `${sourceTypeParameterName}\\s*\\[\\s*${keyParameterName}\\s*\\]`,
    "g"
  );
  const keyPattern = new RegExp(`\\b${escapeRegexText(keyParameterName)}\\b`, "g");
  const propertyTypeText = typeToString(propertyType).replace(/\s*\}\s*&\s*\{\s*$/, "");
  return substituteTypeParametersInComputedName(
    typeText
      .replace(indexedPropertyPattern, propertyTypeText)
      .replace(keyPattern, JSON.stringify(normalizePropertyName(propertyName))),
    substitutions
  );
}

// The discriminator is a static property. Index it once before projecting
// the instances, which no longer carry those static fields.
export function mappedConstructorInstances(
  checker: TypeChecker,
  text: string,
  key: string,
  substitutions: Map<string, AnalysisType>
): Map<string, AnalysisType> | undefined {
  if (!text.trimStart().startsWith("InstanceType<")) return undefined;
  const utility = parseTypeNameShape(text.trim());
  if (utility.baseName !== "InstanceType" || utility.arrayDepth || utility.typeArguments.length !== 1) return undefined;
  const filter = parseTypeNameShape(utility.typeArguments[0]!);
  if (filter.baseName !== "Extract" || filter.arrayDepth || filter.typeArguments.length !== 2) return undefined;
  const path: string[] = [];
  let pattern = filter.typeArguments[1]!.trim();
  while (pattern !== key) {
    const fields = parseObjectTypeAnnotation(pattern);
    if (fields?.length !== 1 || fields[0]!.optional || fields[0]!.callSignature) return undefined;
    path.push(normalizePropertyName(fields[0]!.name));
    pattern = fields[0]!.typeName.trim();
  }
  if (path.length === 0) return undefined;

  const constructors = checker.typeFromTypeNameLooseWithSubstitutions(filter.typeArguments[0]!, substitutions);
  const instances = new Map<string, AnalysisType>();
  for (const constructor of constructors instanceof UnionType ? constructors.types : [constructors]) {
    if (!(constructor instanceof NamedType)) return undefined;
    const member = checker.findClassMember(constructor.name, path[0]!)?.member;
    if (!member || !("isStatic" in member) || !member.isStatic) return undefined;
    let value: AnalysisType = constructor;
    for (const name of path) {
      const property = checker.memberTypeFromObjectType(value, name);
      if (!property) return undefined;
      value = property;
    }
    if (!(value instanceof LiteralType) || (value.base !== "string" && value.base !== "number")) return undefined;
    const tag = String(value.value);
    const previous = instances.get(tag);
    instances.set(tag, previous ? unionType([previous, constructor]) : constructor);
  }
  return instances;
}
