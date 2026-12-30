import { type AnalysisType, builtinType, typeToString, unionType } from "./types";
import {
  isReadonlyPropertyName, normalizePropertyName, propertyTypeWithoutUndefined,
  stripReadonlyPropertyPrefix, toReadonlyPropertyName
} from "./propertyNames";
import { removeNullishFromType } from "./typeOperations";
import { substituteTypeParametersInComputedName } from "./typeAliases";
import { escapeRegexText } from "./typeNames";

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
