import { type AnalysisType, FunctionType, functionType, isSameType } from "./types";
import { combineTypes } from "./typeOperations";

export function candidatesForTypeArguments(candidates: FunctionType[], count: number): FunctionType[] {
  if (!count || candidates.length < 2) return candidates;
  // Keep the widest signatures for an accurate diagnostic when every
  // overload rejects the supplied type argument count.
  const maximum = candidates.reduce((size, candidate) =>
    Math.max(size, candidate.typeParameters?.length ?? 0), 0);
  const required = Math.min(count, maximum);
  return candidates.filter(candidate => (candidate.typeParameters?.length ?? 0) >= required);
}

export function mergeContextuallyCompatibleFunctions(
  callableMembers: readonly FunctionType[]
): FunctionType | undefined {
  const firstCallable = callableMembers[0];
  if (!firstCallable) {
    return undefined;
  }
  const firstTypeParameters = firstCallable.typeParameters ?? [];
  const compatible = callableMembers.every((member) => {
    const memberTypeParameters = member.typeParameters ?? [];
    return member.parameters.length === firstCallable.parameters.length
      && memberTypeParameters.length === firstTypeParameters.length
      && memberTypeParameters.every((name, index) => name === firstTypeParameters[index])
      && member.parameters.every((parameter, index) => {
        const firstParameter = firstCallable.parameters[index]!;
        return parameter.optional === firstParameter.optional
          && parameter.rest === firstParameter.rest
          && parameter.receiver === firstParameter.receiver
          && isSameType(parameter.type, firstParameter.type);
      });
  });
  if (!compatible) {
    return undefined;
  }
  return functionType(
    firstCallable.parameters,
    combineTypes(callableMembers.map((member) => member.returnType)),
    firstCallable.typeParameters,
    firstCallable.typeParameterConstraints,
    firstCallable.typeParameterDefaults,
    firstCallable.assertion,
    firstCallable.constTypeParameters
  );
}

export function transformTypeMap(
  source: ReadonlyMap<string, AnalysisType> | undefined,
  transform: (type: AnalysisType) => AnalysisType
): Map<string, AnalysisType> | undefined {
  if (!source) {
    return undefined;
  }
  const result = new Map<string, AnalysisType>();
  for (const name of source.keys()) {
    const type = source.get(name);
    if (type) {
      result.set(name, transform(type));
    }
  }
  return result;
}
