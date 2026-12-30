import {
  BindingElement, FunctionParameter, Identifier, InterfaceMethodMember, InterfacePropertyMember, JsxAttribute,
  JsxElement, JsxExpressionContainer, JsxSpreadAttribute, nodeStartOffset, ObjectBindingPattern
} from "compiler/syntax/ast";
import { bindingElementPropertyName } from "compiler/syntax/bindingPatterns";
import { AnalysisSymbol, IdentifierResolution, JsxAttributeResolution, JsxElementResolution, Scope } from "./model";
import {
  type AnalysisType, BuiltinType, FunctionType, NamedType, ObjectType, UnionType, IntersectionType,
  builtinType, isUnknownType, namedType, typeToString
} from "./types";
import { isBuiltinTypeNamed } from "./typeClassifiers";
import type { TypeChecker } from "./TypeChecker";

export interface JsxIntrinsicElementInfo {
  props: Map<string, AnalysisType>;
  propsType: AnalysisType;
  symbol: AnalysisSymbol;
}

export function resolveJsxResultType(checker: TypeChecker, scope: Scope): AnalysisType | null {
  const jsxFactory = checker.resolve("h", scope, undefined);
  if (!jsxFactory?.type || !(jsxFactory.type instanceof FunctionType)) {
    return null;
  }
  return jsxFactory.type.returnType;
}

export function checkJSXAttributes(
  checker: TypeChecker,
  jsxElement: JsxElement,
  componentType: FunctionType | null,
  scope: Scope
): void {
  for (const attr of jsxElement.attributes) {
    if (attr instanceof JsxSpreadAttribute) {
      checker.visitExpression((attr as JsxSpreadAttribute).expression, scope);
    }
  }

  if (jsxElement.reference === undefined) {
    const intrinsic = jsxIntrinsicElementInfo(checker, jsxElement.tagName);
    if (intrinsic && !checker.diagnosticsOnly) {
      checker.jsxElementResolutions.push(new JsxElementResolution(jsxElement, intrinsic.symbol));
      checker.jsxPropsByElement.set(jsxElement, intrinsic.props);
    }
    visitJsxAttributeValues(checker,
      jsxElement,
      scope,
      intrinsic?.props,
      intrinsic?.propsType
    );
    return;
  }

  if (!componentType) {
    visitJsxAttributeValues(checker, jsxElement, scope);
    return;
  }

  const propsParameter = componentType.parameters[0];
  if (!propsParameter || propsParameter.rest === true) {
    visitJsxAttributeValues(checker, jsxElement, scope);
    return;
  }

  const propsType = propsParameter.type;
  if (isUnknownType(propsType) || (propsType instanceof BuiltinType && propsType.name === "any")) {
    visitJsxAttributeValues(checker, jsxElement, scope);
    return;
  }

  const expectedProps = propertyMapFromJsxPropsType(checker, propsType);
  if (!expectedProps) {
    visitJsxAttributeValues(checker, jsxElement, scope);
    return;
  }
  if (!checker.diagnosticsOnly) checker.jsxPropsByElement.set(jsxElement, expectedProps);

  const provided = new Set<string>();
  for (const attr of jsxElement.attributes) {
    if (!(attr instanceof JsxAttribute)) {
      continue;
    }
    const attribute = attr as JsxAttribute;
    const expectedType = expectedProps.get(attribute.name);
    if (!expectedType) {
      jsxAttributeValueType(checker, attribute, scope);
      checker.issues.push({
        message: `No parameter named '${attribute.name}'`,
        node: attribute
      });
      continue;
    }

    if (!checker.diagnosticsOnly) {
      const attributeSymbol = resolveJsxAttributeSymbol(checker, jsxElement, attribute, expectedType);
      if (attributeSymbol) checker.jsxAttributeResolutions.push(new JsxAttributeResolution(attribute, attributeSymbol));
    }

    if (provided.has(attribute.name)) {
      checker.issues.push({
        message: `Parameter '${attribute.name}' specified more than once`,
        node: attribute
      });
    }
    provided.add(attribute.name);

    const valueNode = attribute.value instanceof JsxExpressionContainer
      ? (attribute.value as JsxExpressionContainer).expression
      : attribute.value ?? attribute;
    const attributeType = jsxAttributeValueType(checker, attribute, scope, expectedType);
    if (isUnknownType(expectedType) || isUnknownType(attributeType)) {
      continue;
    }
    if (checker.isTypeAssignable(attributeType, expectedType)) {
      continue;
    }
    checker.issues.push({
      message: `Argument of type '${typeToString(attributeType)}' is not assignable to parameter '${attribute.name}' of type '${typeToString(expectedType)}'`,
      node: valueNode
    });
    checker.reportNestedMismatchContext(attributeType, expectedType, valueNode);
  }

  if (jsxElement.children.length > 0 && expectedProps.has("children")) {
    provided.add("children");
  }

  for (const propertyName of expectedProps.keys()) {
    const propertyType = expectedProps.get(propertyName)!;
    if (provided.has(propertyName) || allowsMissingJSXProperty(propertyType)) {
      continue;
    }
    checker.issues.push({
      message: `Missing required argument for parameter '${propertyName}'`,
      node: jsxElement.reference
    });
  }
}

function resolveJsxAttributeSymbol(
  checker: TypeChecker,
  jsxElement: JsxElement,
  attribute: JsxAttribute,
  expectedType: AnalysisType
): AnalysisSymbol | null {
  if (!jsxElement.reference || !(jsxElement.reference instanceof Identifier)) {
    return null;
  }

  const referenceIdentifier = jsxElement.reference as Identifier;
  const referenceResolution = checker.identifierResolutions.find(
    (resolution) => resolution.identifier === referenceIdentifier
  ) as IdentifierResolution | undefined;
  const functionStatement = checker.functionStatementsByName.get(referenceIdentifier.name);
  if (!functionStatement || referenceResolution?.symbol.node !== functionStatement.name) {
    return null;
  }

  const propsParameter = functionStatement.parameters.find(
    (parameter) => parameter.thisParameter !== true
  ) as FunctionParameter | undefined;
  if (!propsParameter || !(propsParameter.name instanceof ObjectBindingPattern)) {
    return null;
  }

  const element = propsParameter.name.elements.find((candidate) => {
    if (candidate.rest === true) {
      return false;
    }
    const propertyName = bindingElementPropertyName(candidate);
    return propertyName === attribute.name;
  }) as BindingElement | undefined;
  if (!element) {
    return null;
  }

  const declarationNode = element.propertyName ?? (element.name instanceof Identifier ? element.name : null);
  if (!declarationNode) {
    return null;
  }

  return new AnalysisSymbol(
    attribute.name,
    "parameter",
    declarationNode,
    nodeStartOffset(declarationNode) ?? -1,
    undefined,
    undefined,
    undefined,
    undefined,
    expectedType,
    typeToString(expectedType)
  );
}

function visitJsxAttributeValues(
  checker: TypeChecker,
  jsxElement: JsxElement,
  scope: Scope,
  expectedProps?: Map<string, AnalysisType> | null,
  propsType?: AnalysisType
): void {
  for (const attr of jsxElement.attributes) {
    if (attr instanceof JsxAttribute) {
      const attribute = attr as JsxAttribute;
      const expectedType = expectedProps?.get(attribute.name);
      if (!checker.diagnosticsOnly && expectedType && propsType) {
        const member = findJsxPropsMemberResolution(checker, propsType, attribute.name);
        if (member) {
          checker.jsxAttributeResolutions.push(new JsxAttributeResolution(
            attribute,
            new AnalysisSymbol(
              attribute.name,
              member.symbol.kind,
              member.symbol.node,
              member.symbol.declaredOffset,
              member.symbol.isReadonly,
              undefined,
              undefined,
              undefined,
              expectedType,
              typeToString(expectedType)
            ),
            member.ownerTypeName
          ));
        }
      }
      jsxAttributeValueType(checker, attribute, scope, expectedType);
    }
  }
}

function jsxIntrinsicElementTypeNames(checker: TypeChecker): string[] {
  const conventionalNames = [
    "JSX.IntrinsicElements",
    "JSXInternal.IntrinsicElements",
    "IntrinsicElements"
  ];
  const discoveredNames = [...checker.interfaceStatementsByName.keys()]
    .filter((name) => name.endsWith(".IntrinsicElements"));
  return [...new Set([...conventionalNames, ...discoveredNames])];
}

function jsxIntrinsicElementInfo(checker: TypeChecker, tagName: string): JsxIntrinsicElementInfo | null {
  if (checker.jsxIntrinsicElementInfoCache.has(tagName)) {
    return checker.jsxIntrinsicElementInfoCache.get(tagName) ?? null;
  }
  for (const candidateName of jsxIntrinsicElementTypeNames(checker)) {
    const intrinsicElements = checker.resolveNamedTypeMembers(namedType(candidateName));
    const propsType = intrinsicElements?.get(tagName);
    if (!propsType) {
      continue;
    }
    const props = propertyMapFromJsxPropsType(checker, propsType);
    if (!props) {
      continue;
    }

    const interfaceStatement = checker.interfaceStatementsByName.get(candidateName);
    const member = interfaceStatement?.members.find((candidate) => candidate.name.name === tagName);
    const elementType = findJsxElementType(checker, propsType);
    const elementDeclaration = elementType
      ? checker.interfaceStatementsByName.get(elementType.name) ?? checker.classStatementsByName.get(elementType.name)
      : undefined;
    const declarationNode = elementDeclaration?.name ?? member?.name;
    if (!declarationNode) {
      continue;
    }
    const displayedType = elementType ?? propsType;
    const info = {
      props,
      propsType,
      symbol: new AnalysisSymbol(
        elementType?.name ?? tagName,
        elementType ? "class" : "variable",
        declarationNode,
        nodeStartOffset(declarationNode) ?? -1,
        undefined,
        undefined,
        undefined,
        undefined,
        displayedType,
        typeToString(displayedType)
      )
    };
    checker.jsxIntrinsicElementInfoCache.set(tagName, info);
    return info;
  }

  checker.jsxIntrinsicElementInfoCache.set(tagName, null);
  return null;
}

export function collectJSXIntrinsicElements(checker: TypeChecker): void {
  for (const candidateName of jsxIntrinsicElementTypeNames(checker)) {
    const statement = checker.interfaceStatementsByName.get(candidateName);
    if (!statement) {
      continue;
    }
    for (const member of statement.members) {
      if (checker.jsxIntrinsicElementSymbols.has(member.name.name)) {
        continue;
      }
      const declaredTypeName = member instanceof InterfacePropertyMember
        ? member.typeAnnotation.name
        : member.returnType?.name ?? "unknown";
      checker.jsxIntrinsicElementSymbols.set(
        member.name.name,
        new AnalysisSymbol(
          member.name.name,
          "variable",
          member.name,
          nodeStartOffset(member.name) ?? -1,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          declaredTypeName
        )
      );
    }
  }
}

function findJsxElementType(checker: TypeChecker, type: AnalysisType, visited = new Set<string>()): NamedType | null {
  if (type instanceof NamedType) {
    const key = typeToString(type);
    if (visited.has(key)) {
      return null;
    }
    visited.add(key);
    for (const argument of type.typeArguments ?? []) {
      const elementType = findJsxElementType(checker, argument, visited);
      if (elementType) {
        return elementType;
      }
    }
    if (
      type.name.endsWith("Element") &&
      (checker.interfaceStatementsByName.has(type.name) || checker.classStatementsByName.has(type.name))
    ) {
      return type;
    }
    const expanded = checker.expandTypeAliases(type);
    if (expanded !== type) {
      return findJsxElementType(checker, expanded, visited);
    }
    return null;
  }
  if (type instanceof IntersectionType || type instanceof UnionType) {
    for (const member of type.types) {
      const elementType = findJsxElementType(checker, member, visited);
      if (elementType) {
        return elementType;
      }
    }
  }
  return null;
}

export function findJsxPropsMemberResolution(
  checker: TypeChecker,
  type: AnalysisType,
  memberName: string,
  visited = new Set<string>()
): { symbol: AnalysisSymbol; ownerTypeName: string } | null {
  if (type instanceof IntersectionType || type instanceof UnionType) {
    for (const candidate of type.types) {
      const resolution = findJsxPropsMemberResolution(checker, candidate, memberName, visited);
      if (resolution) {
        return resolution;
      }
    }
    return null;
  }
  if (type instanceof ObjectType) {
    const ownerTypeName = type.propertyOwnerTypeNames?.get(memberName);
    return ownerTypeName
      ? findJsxPropsMemberResolution(checker, namedType(ownerTypeName), memberName, visited)
      : null;
  }
  if (!(type instanceof NamedType)) {
    return null;
  }

  const visitKey = `${typeToString(type)}.${memberName}`;
  if (visited.has(visitKey)) {
    return null;
  }
  visited.add(visitKey);
  const statement = checker.interfaceStatementsByName.get(type.name);
  if (statement) {
    const member = statement.members.find((candidate) => candidate.name.name === memberName);
    if (member) {
      return {
        ownerTypeName: type.name,
        symbol: new AnalysisSymbol(
          memberName,
          member instanceof InterfaceMethodMember ? "method" : "variable",
          member.name,
          nodeStartOffset(member.name) ?? -1
        )
      };
    }
    for (const parentType of statement.extendsTypes ?? []) {
      const resolvedParent = checker.typeFromTypeNameLoose(parentType.name);
      const inherited = findJsxPropsMemberResolution(checker, resolvedParent, memberName, visited);
      if (inherited) {
        return inherited;
      }
    }
  }

  const expanded = checker.expandTypeAliases(type);
  return expanded === type ? null : findJsxPropsMemberResolution(checker, expanded, memberName, visited);
}

function jsxAttributeValueType(checker: TypeChecker, attribute: JsxAttribute, scope: Scope, expectedType?: AnalysisType): AnalysisType {
  if (!attribute.value) {
    return builtinType("boolean");
  }
  if (attribute.value instanceof JsxExpressionContainer) {
    return checker.visitExpression((attribute.value as JsxExpressionContainer).expression, scope, expectedType);
  }
  return checker.visitExpression(attribute.value, scope, expectedType);
}

function propertyMapFromJsxPropsType(checker: TypeChecker, propsType: AnalysisType): Map<string, AnalysisType> | null {
  if (propsType instanceof ObjectType) {
    return new Map((propsType as ObjectType).properties);
  }
  if (propsType instanceof NamedType) {
    return checker.resolveNamedTypeMembers(propsType);
  }
  if (propsType instanceof IntersectionType) {
    const merged = new Map<string, AnalysisType>();
    for (const member of propsType.types) {
      const memberMap = propertyMapFromJsxPropsType(checker, member);
      if (!memberMap) {
        return null;
      }
      for (const propertyName of memberMap.keys()) {
        merged.set(propertyName, memberMap.get(propertyName)!);
      }
    }
    return merged;
  }
  return null;
}

function allowsMissingJSXProperty(type: AnalysisType): boolean {
  return type instanceof UnionType && type.types.some((member) =>
    isBuiltinTypeNamed(member, "undefined")
  );
}
