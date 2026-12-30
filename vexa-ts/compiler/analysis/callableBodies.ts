import {
  ArrayBindingPattern, BindingElement, BindingHole, BindingName, FunctionParameter, Identifier,
  ObjectBindingPattern, TypeParameter
} from "compiler/syntax/ast";
import { bindingElementPropertyName, bindingNameText } from "compiler/syntax/bindingPatterns";
import { Scope } from "./model";
import {
  type AnalysisType, FunctionType, FunctionTypeParameter, UNKNOWN_TYPE, builtinType, functionType,
  isUnknownType, namedType, objectTypeWithProperties, tupleType
} from "./types";
import { parseTypePredicateTarget } from "./typeNames";
import { combineTypes } from "./typeOperations";
import { typeParameterNameList, constTypeParameterNameSet } from "./callParameters";
import type { TypeChecker } from "./TypeChecker";

// A guard inside the body can narrow a parameter in the local scope.
// Capture the public signature before visiting statements and only fill
// in the inferred return type afterwards.
export function captureFunctionSignature(
  checker: TypeChecker,
  parameters: FunctionParameter[],
  scope: Scope,
  typeParameters: TypeParameter[],
  returnTypeText?: string
): (result: AnalysisType) => FunctionType {
  const params = parameters.filter(parameter => !parameter.thisParameter).map(parameter => new FunctionTypeParameter(
    bindingNameText(parameter.name),
    functionParameterType(checker, parameter, scope),
    undefined,
    parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
    parameter.rest === true
  ));
  const predicate = returnTypeText && parseTypePredicateTarget(returnTypeText) ? namedType(returnTypeText) : undefined;
  const names = typeParameterNameList(typeParameters);
  const constraints = checker.typeParameterConstraintMap(typeParameters, scope);
  const defaults = checker.typeParameterDefaultMap(typeParameters, scope);
  const assertion = checker.assertionTypeFromText(returnTypeText, scope);
  const constant = constTypeParameterNameSet(typeParameters);
  return result => functionType(params, predicate ?? result, names, constraints, defaults, assertion, constant);
}

export function functionParameterType(checker: TypeChecker, parameter: FunctionParameter, scope: Scope): AnalysisType {
  if (parameter.typeAnnotation) {
    return checker.resolveTypeAnnotation(parameter.typeAnnotation, scope) ?? UNKNOWN_TYPE;
  }
  const patternType = bindingPatternAnnotationType(checker, parameter.name, scope);
  if (patternType) {
    return patternType;
  }
  const symbolType = scope.symbols.get(bindingNameText(parameter.name))?.type ?? UNKNOWN_TYPE;
  if (!isUnknownType(symbolType) || !parameter.defaultValue) {
    return symbolType;
  }
  const cachedDefaultType = checker.expressionTypes.get(parameter.defaultValue);
  if (cachedDefaultType && !isUnknownType(cachedDefaultType)) {
    return cachedDefaultType;
  }
  return checker.visitExpression(parameter.defaultValue, scope);
}

function bindingPatternAnnotationType(checker: TypeChecker, binding: BindingName, scope: Scope): AnalysisType | null {
  if (binding instanceof Identifier) {
    return null;
  }
  if (binding instanceof ObjectBindingPattern) {
    const objectBinding = binding as ObjectBindingPattern;
    const properties = new Map<string, AnalysisType>();
    let hasTypedProperty = false;
    for (const element of objectBinding.elements) {
      if (element.rest === true) {
        continue;
      }
      const propertyName = bindingElementPropertyName(element);
      if (!propertyName) {
        continue;
      }
      const annotatedType = element.typeAnnotation
        ? checker.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
        : bindingPatternAnnotationType(checker, element.name, scope);
      if (!annotatedType) {
        continue;
      }
      properties.set(propertyName, element.initializer
        ? combineTypes([annotatedType, builtinType("undefined")])
        : annotatedType);
      hasTypedProperty = true;
    }
    return hasTypedProperty ? objectTypeWithProperties(properties) : null;
  }

  const arrayBinding = binding as ArrayBindingPattern;
  const elements: AnalysisType[] = [];
  let hasTypedElement = false;
  for (let index = 0; index < arrayBinding.elements.length; index += 1) {
    const candidate = arrayBinding.elements[index]!;
    if (candidate instanceof BindingHole) {
      elements[index] = UNKNOWN_TYPE;
      continue;
    }
    const element = candidate as BindingElement;
    const annotatedType = element.typeAnnotation
      ? checker.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
      : bindingPatternAnnotationType(checker, element.name, scope);
    elements[index] = annotatedType ?? UNKNOWN_TYPE;
    if (annotatedType) {
      hasTypedElement = true;
    }
  }
  return hasTypedElement ? tupleType(elements) : null;
}
