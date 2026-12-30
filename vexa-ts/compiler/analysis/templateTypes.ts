import { type AnalysisType, UnionType, builtinType, literalType, LiteralType } from "./types";
import { parseTemplateLiteralTypeText } from "./typeNames";
import { combineTypes } from "./typeOperations";

export function templateLiteralType(typeName: string, resolve: (name: string) => AnalysisType): AnalysisType | null {
  const segments = parseTemplateLiteralTypeText(typeName);
  if (!segments) {
    return null;
  }

  let variants = [""];
  for (const segment of segments) {
    if (segment.kind === "text") {
      variants = variants.map((variant) => variant + segment.value);
      continue;
    }

    const placeholderValues = templateLiteralValues(resolve(segment.value));
    if (!placeholderValues) {
      return builtinType("string");
    }

    const nextVariants = new Set<string>();
    for (const variant of variants) {
      for (const placeholderValue of placeholderValues) {
        nextVariants.add(variant + placeholderValue);
      }
    }
    variants = Array.from(nextVariants);
  }

  return combineTypes(variants.map((variant) => literalType("string", variant)));
}

export function templateLiteralValues(type: AnalysisType): string[] | null {
  if (type instanceof LiteralType) {
    return [String(type.value)];
  }
  if (type instanceof UnionType) {
    const values: string[] = [];
    for (const member of type.types) {
      const memberValues = templateLiteralValues(member);
      if (!memberValues) {
        return null;
      }
      values.push(...memberValues);
    }
    return values;
  }
  return null;
}
