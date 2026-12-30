import { accessorPartner, AnnotationApplication, AnnotationStatement, ArrayBindingPattern, ArrayHole, ArrayLiteral, ArrowFunctionExpression, AsExpression, AssignmentExpression, BigIntLiteral, BinaryExpression, BindingElement, BindingHole, BindingName, BlockStatement, BooleanLiteral, BreakStatement, CallExpression, ChainExpression, CharacterLiteral, ClassDelegate, ClassExpression, ClassFieldMember, ClassMethodMember, ClassPrimaryConstructorParameter, ClassStatement, CommaExpression, compoundAssignmentBinaryOperator, ConditionalExpression, ContinueStatement, DoWhileStatement, EnumMember, EnumStatement, ExportSpecifier, ExportStatement, Expr, ExprStatement, FloatLiteral, ForStatement, FunctionExpression, FunctionParameter, FunctionStatement, Identifier, IfStatement, ImportStatement, InterfaceMethodMember, InterfacePropertyMember, InterfaceStatement, IntLiteral, isOptionalChain, JsxAttribute, JsxElement, JsxExpressionContainer, JsxFragment, JsxSpreadAttribute, LabeledStatement, LongLiteral, MatcherBindingPattern, MemberExpression, memberExpressionFromPropertyReference, MissingExpression, NamedArgument, NamespaceStatement, NewExpression, NodeKind, nodeStartOffset, NonNullExpression, NullLiteral, ObjectBindingPattern, ObjectLiteral, ObjectProperty, ObjectSpreadProperty, OverloadableOperator, Program, PropertyReferenceExpression, RangeExpression, RegExpLiteral, ReturnStatement, SatisfiesExpression, SpreadExpression, Statement, StringLiteral, SwitchStatement, ThrowStatement, TryStatement, TypeAliasStatement, TypeParameter, UnaryExpression, UndefinedLiteral, UpdateExpression, VariableDeclarationKind, VarDeclarator, VarStatement, WhileStatement, WithStatement } from "compiler/syntax/ast";
import type { Node } from "compiler/syntax/ast";
import { ClassInitBlock } from "compiler/syntax/ast";
import { ArrayComprehension } from "compiler/syntax/ast";
import { TokenType } from "compiler/lexer/tokenizer";
import { dynamicImportSymbolName } from "compiler/modulegraph/importedSymbols";
import { getAmbientClassImport, getDeclarationNamespaceInterface, type ImportedSymbolResolution } from "compiler/modulegraph/importedSymbols";


import { bindingElementPropertyName, bindingElements, bindingIdentifiers, bindingNameText } from "compiler/syntax/bindingPatterns";

import type {
  AnalysisIssue,
  BoundAnalysis,
  CheckedAnalysis,
} from "./model";
import {
  AnalysisSymbol,
  ExtensionPropertyResolution,
  FlowContext,
  FlowLabel,
  IdentifierResolution,
  JsxAttributeResolution,
  JsxElementResolution,
  OperatorResolution,
  ReceiverLambdaInfo,
  Scope,
  SelectedCallResolution,
  resolveScopeSymbol
} from "./model";
import {
    type AnalysisType,
  ArrayType,
  BuiltinType,
  type BuiltinTypeName,
  FunctionType,
  FunctionTypeParameter,
  NamedType,
  ObjectType,
  RangeType,
  TupleType,
  UnionType,
  IntersectionType,
  BUILTIN_TYPE_NAMES,
  UNKNOWN_TYPE,
  arrayType,
  builtinType,
  functionType,
  intersectionType,
  isSameType,
  isUnknownType,
  literalType,
  namedType,
  namedTypeArgument,
  objectType,
  objectTypeWithProperties,
  rangeType,
  tupleFromAnnotation,
  tupleType,
  typeToString,
  unionType, UnknownType, LiteralType, decoratorContextTarget
} from "./types";
import {
  type ArraySuffixTypeName,
  type ConditionalTypeText,
  type FunctionTypeAnnotationShape,
  type AssertionTypePredicateText,
  type ReadonlyContainerTypeText,
  looksLikeFunctionTypeAnnotation,
  parseAssertionTypePredicateText,
  parseTypePredicateTarget,
  parseTypePredicateText,
  parseReadonlyContainerTypeText,
  parseObjectTypeAnnotation,
  parseFunctionTypeAnnotation,
  parseConditionalTypeText,
  parseMappedTypeMemberText,
  parseTemplateLiteralTypeText,
  parseTypeNameShape,
  splitArraySuffixTypeName,
  splitIndexedAccessTypeName,
  splitOptionalTypeSuffix,
  splitTopLevelDelimitedTypeText,
  splitTopLevelTypeText,
  stripEnclosingTypeParens
} from "./typeNames";
import { ANALYSIS_ISSUE_CODES } from "./issueCodes";
import { getEcmaScriptRuntimeProgram, isEcmaScriptRuntimeNode } from "compiler/runtime/ecmascriptDeclarations.shared";
import { isDomRuntimeNode } from "compiler/runtime/domDeclarations.shared";
import { getVexaScriptRuntimeProgram } from "compiler/runtime/vexascriptDeclarations.shared";
import { declarationIndexForStatements, ExternalDeclarationIndex, type ExternalDeclarationPath } from "./declarationIndex";
import { childNodes, walkAst } from "compiler/syntax/traversal";
import { boxedInterfaceNameForBuiltin, expressionSnippet, isNumberLikeType, typeToDiagnosticLabel } from "./typeDisplay";
import { primitiveMatcherKind } from "./matcherPatterns";
import {
  isDynamicPropertyName,
  isReadonlyPropertyName,
  normalizeIndexSignaturePropertyName,
  normalizePropertyName,
  classMemberAccess,
  propertyEntries,
  propertyTypeAllowsUndefined,
  propertyTypeFrom,
  propertyTypeWithoutUndefined,
  stripReadonlyPropertyPrefix,
  toReadonlyPropertyName
} from "./propertyNames";
import { isBigIntType, isIntType, isLongType, isNullishType, isNumberType, isNumericFamilyType, isNumericType, isPrimitiveLikeOperatorType, isStringLikeType } from "./typeClassifiers";
import { expressionPreventsFallthrough, isAsyncLike, statementAllowsLabeledContinue, statementListAlwaysExits, statementListPreventsSwitchFallthrough, statementPreventsSwitchFallthrough } from "./controlFlow";
import { combineTypes, elementTypeFromIterable, hasNullishUnionMember, isAsyncIteratorType, isTypedArrayTypeName, removeNullishFromType, resolveLiteralTypeName, spreadArgumentElementType, unwrapPromiseType } from "./typeOperations";

export interface TypeCheckerWorkMetrics {
  assignabilityComputations: number;
  distinctTypedArrayRejections: number;
}

function emptyTypeCheckerWorkMetrics(): TypeCheckerWorkMetrics {
  return { assignabilityComputations: 0, distinctTypedArrayRejections: 0 };
}

let typeCheckerWorkMetrics = emptyTypeCheckerWorkMetrics();

export function getTypeCheckerWorkMetrics(): Readonly<TypeCheckerWorkMetrics> {
  return { ...typeCheckerWorkMetrics };
}

export function resetTypeCheckerWorkMetrics(): void {
  typeCheckerWorkMetrics = emptyTypeCheckerWorkMetrics();
}

function typeParameterNameList(typeParameters: readonly TypeParameter[]): string[] {
  const names: string[] = [];
  for (const typeParameter of typeParameters) {
    names.push(typeParameter.name.name);
  }
  return names;
}

function constTypeParameterNameSet(typeParameters: readonly TypeParameter[]): ReadonlySet<string> | undefined {
  const names: string[] = [];
  for (const typeParameter of typeParameters) {
    if (typeParameter.isConst === true) names.push(typeParameter.name.name);
  }
  return names.length > 0 ? new Set(names) : undefined;
}

interface DiagnosticPosition {
  line: number;
  character: number;
}

class IssueRange {
  constructor(public start: number, public end: number) {}
}

class ResolvedOperatorOverload {
  constructor(public type: AnalysisType, public symbol: AnalysisSymbol) {}
}

function advanceSourcePosition(
  startLine: number,
  startCharacter: number,
  value: string
): DiagnosticPosition {
  let line = startLine;
  let character = startCharacter;
  for (const ch of value) {
    if (ch === "\n") {
      line += 1;
      character = 0;
    } else {
      character += 1;
    }
  }
  return { line, character };
}

interface SupertypeMemberContext {
  classSubstitutions: Map<string, AnalysisType>;
  baseClassType: NamedType | null;
  baseMembers: Map<string, AnalysisType> | null;
  interfaceMemberNames: Set<string>;
  hasSupertype: boolean;
}

// Single-property queries on one instantiation share their argument bindings
// and direct bases. Each traversal keeps its own cycle guard.
interface InterfaceLookup {
  members: Map<string, Map<string, AnalysisType> | null>;
  substitutions?: Map<string, AnalysisType>;
  parents: Map<Identifier, AnalysisType>;
}

interface JsxIntrinsicElementInfo {
  props: Map<string, AnalysisType>;
  propsType: AnalysisType;
  symbol: AnalysisSymbol;
}

abstract class EnumResolvedValue {}

class ConstantIntEnumResolvedValue extends EnumResolvedValue {
  constructor(readonly value: number) {
    super();
  }
}

class ConstantStringEnumResolvedValue extends EnumResolvedValue {
  constructor(readonly value: string) {
    super();
  }
}

class ComputedIntEnumResolvedValue extends EnumResolvedValue {}
class ComputedStringEnumResolvedValue extends EnumResolvedValue {}
class InvalidEnumResolvedValue extends EnumResolvedValue {}

type ExtensionPropertyInfo = {
  type: AnalysisType;
  declaration: VarStatement;
  receiverTypeArguments?: Identifier[];
  typeParameterNames: string[];
};

function isSimpleTypeName(name: string): boolean {
  return /^[A-Za-z_$][\w$]*$/.test(name) && name !== "this" && name !== "true" && name !== "false";
}

export class TypeChecker {
  private readonly issues: AnalysisIssue[] = [];
  private readonly identifierResolutions: IdentifierResolution[] = [];
  // Calls can learn the parameter type only after the argument has been visited.
  private readonly constantReferences = new WeakMap<Identifier, LiteralType>();
  // Promise inference needs resolver references even without the editor reference index.
  private promiseResolverReferences: WeakMap<Node, Set<Identifier>> | undefined;
  private readonly jsxAttributeResolutions: JsxAttributeResolution[] = [];
  private readonly jsxElementResolutions: JsxElementResolution[] = [];
  private readonly jsxIntrinsicElementSymbols: Map<string, AnalysisSymbol> = new Map();
  private readonly jsxPropsByElement: Map<JsxElement, ReadonlyMap<string, AnalysisType>> = new Map();
  private readonly jsxIntrinsicElementInfoCache: Map<string, JsxIntrinsicElementInfo | null> = new Map();
  private readonly operatorResolutions: OperatorResolution[] = [];
  private readonly extensionPropertyResolutions: Map<MemberExpression, ExtensionPropertyResolution> = new Map();
  private readonly selectedCallResolutions: SelectedCallResolution[] = [];
  private readonly receiverLambdas: Map<Node, ReceiverLambdaInfo> = new Map();
  private readonly assertionCallEffects: WeakMap<CallExpression, { narrowings: Map<string, AnalysisType>; expressionNarrowings: Map<string, AnalysisType> }> = new WeakMap<CallExpression, { narrowings: Map<string, AnalysisType>; expressionNarrowings: Map<string, AnalysisType> }>();
  private readonly callTypePredicates = new WeakMap<CallExpression, { expression: Expr; type: AnalysisType }>();
  private readonly topLevelTypeAliases = new Map<string, AnalysisType>();
  private readonly expressionTypes: Map<Node, AnalysisType> = new Map();
  private readonly declaredIdentifierTypesByNode = new WeakMap<Node, AnalysisType>();
  private readonly contextualObjectLiteralProperties: Map<ObjectLiteral, ReadonlyMap<string, AnalysisType>> = new Map();
  private readonly contextualObjectLiteralPropertyOwnerTypeNames: Map<ObjectLiteral, ReadonlyMap<string, string>> = new Map();
  private readonly autoAwaitExpressions: Set<Node> = new Set();
  private readonly asyncForStatements: Set<Node> = new Set();
  private readonly narrowedScopes: Scope[] = [];
  private readonly classStatementsByName: Map<string, ClassStatement> = new Map();
  private readonly functionStatementsByName: Map<string, FunctionStatement> = new Map();
  private readonly extensionOperatorsByReceiver: Map<string, FunctionStatement[]> = new Map();
  private readonly extensionMethodsByReceiver: Map<string, Map<string, AnalysisType>> = new Map();
  private readonly genericReceiverExtensionMethods: Map<string, Array<{ receiverTypeParameter: string; type: AnalysisType; declaration: FunctionStatement }>> = new Map();
  private readonly extensionPropertiesByReceiver: Map<string, Map<string, ExtensionPropertyInfo>> = new Map();
  private readonly extensionReceiverNamesByNamedType: Map<string, string[]> = new Map();
  private readonly importedBindingNames = new Map<string, string>();
  private readonly externalNamedTypeNames: Set<string> = new Set();
  private readonly nonExternalNamedTypeNames: Set<string> = new Set();
  private readonly externalDeclarationPaths = new Map<Statement, ExternalDeclarationPath>();
  private readonly activeTypeAliasResolutionNodes: Node[] = [];
  private pipeTopic: AnalysisType | undefined;
  private readonly externalDeclarationStatements: ReadonlySet<Statement>;
  private readonly enumStatementsByName: Map<string, EnumStatement> = new Map();
  private readonly enumMemberResolutionCache: WeakMap<EnumMember, EnumResolvedValue> = new WeakMap<EnumMember, EnumResolvedValue>();
  private readonly enumStatementMemberMapCache: WeakMap<EnumStatement, Map<string, EnumMember>> = new WeakMap<EnumStatement, Map<string, EnumMember>>();
  private readonly namespaceStatementsByName: Map<string, NamespaceStatement> = new Map();
  private readonly interfaceStatementsByName: Map<string, InterfaceStatement> = new Map();
  private readonly typeAliasStatementsByName: Map<string, TypeAliasStatement> = new Map();
  private readonly nonExternalTypeAliasStatementsByName: Map<string, TypeAliasStatement> = new Map();
  private readonly varStatementsByName: Map<string, VarStatement> = new Map();
  private readonly annotationStatementsByName: Map<string, AnnotationStatement> = new Map();
  private readonly activeTypeParameterScopes: Array<Set<string>> = [];
  private readonly activeTypeParameterConstraintScopes: Array<Map<string, AnalysisType>> = [];
  private readonly activeContextualThisTypes: AnalysisType[] = [];
  private readonly namedTypeMembersCache: Map<string, Map<string, AnalysisType> | null> = new Map();
  private readonly interfaceMemberQueries = new Map<string, InterfaceLookup>();
  private readonly resolvingNamedTypeMembers: Set<string> = new Set();
  private readonly setterOnlyMembersCache: Map<string, Set<string>> = new Map();
  private readonly pureWriteTargetNodes = new WeakSet<Node>();
  private readonly activeTypeAliasNames: Set<string> = new Set();
  private readonly visibleExternalTypeArgumentNames: Map<string, number> = new Map();
  private readonly looseTypeNameCache: Map<string, AnalysisType> = new Map();
  private readonly typeParameterWordPatterns = new Map<string, RegExp>();
  private readonly resolvingLooseTypeQueries: Set<string> = new Set();
  private readonly generatorFunctionStack: boolean[] = [];
  private readonly syncFunctionStack: boolean[] = [];
  // Tracks whether the innermost enclosing function is async-like (declared `async` or `sync`).
  // `await` is permitted in those bodies, and they participate in pervasive auto-await of
  // Promise-typed expressions. Plain functions do not (the stack handles nesting).
  private readonly asyncLikeFunctionStack: boolean[] = [];
  private readonly activeFlowContexts: FlowContext[] = [];
  private readonly pendingYieldValidations: Array<{
    expression: UnaryExpression;
    declaredType: AnalysisType;
    scope: Scope;
  }> = [];
  private generatorInferenceFunctions: FunctionStatement[] = [];
  private generatorInferenceElementTypes: AnalysisType[] = [];
  private readonly assignabilityCache = new WeakMap<AnalysisType, WeakMap<AnalysisType, boolean | "pending">>();
  private readonly analysisTypeIds: WeakMap<object, number> = new WeakMap<object, number>();
  private readonly unresolvedImportedIdentifiers: WeakSet<object> = new WeakSet<object>();
  private readonly unresolvedExtensionPropertyImports = new Set<string>();
  private readonly unresolvedUnknownExpressions: WeakSet<object> = new WeakSet<object>();
  private readonly expandedTypeAliasCache = new Map<string, AnalysisType>();
  private readonly expandedTypesBySource = new WeakMap<object, AnalysisType>();
  private readonly typeExpansionsInProgress = new WeakSet<object>();
  private readonly substitutedTypesBySource = new WeakMap<object, Map<string, AnalysisType>>();
  private readonly callTypeArguments = new WeakMap<FunctionType, Map<string, AnalysisType>>();
  private readonly typeSubstitutionsInProgress = new WeakMap<object, Set<string>>();
  private readonly typeInferencePairsInProgress = new WeakMap<object, WeakSet<object>>();
  private readonly interfaceMemberOwnerTypeParameters = new WeakMap<object, readonly TypeParameter[]>();
  private readonly privateModuleInterfaces = new Map<string, InterfaceStatement>();
  private readonly externalModuleInterfaces = new Map<string, Map<string, InterfaceStatement>>();
  private readonly externalModuleNamespaces = new Map<string, Map<string, NamespaceStatement>>();
  private nextAnalysisTypeId = 1;
  constructor(
    private readonly program: Program,
    private readonly bound: BoundAnalysis,
    externalDeclarations: readonly Statement[] = [],
    ambientDeclarations: readonly Statement[] = [],
    private readonly invalidImportedBindings: ReadonlySet<string> = new Set(),
    private readonly sourceLanguage: "vexascript" | "typescript" = "vexascript",
    externalDeclarationLocations: ReadonlyMap<Statement, { filePath: string }> = new Map(),
    private readonly validateTypes: boolean = true,
    private readonly importedSymbols: ReadonlyMap<string, ImportedSymbolResolution> = new Map(),
    private readonly externalDeclarationIndex: ExternalDeclarationIndex = new ExternalDeclarationIndex(),
    private readonly diagnosticsOnly: boolean = false,
    private readonly experimentalDecorators: boolean = false
  ) {
    this.externalDeclarationStatements = new Set(externalDeclarations);
    for (const statement of this.externalDeclarationStatements) this.externalDeclarationIndex.add(statement);
    for (const [statement, location] of externalDeclarationLocations) {
      this.externalDeclarationIndex.add(statement);
      this.externalDeclarationPaths.set(statement, {
        filePath: location.filePath,
        order: this.externalDeclarationPaths.size
      });
      const namespaceName = statement instanceof NamespaceStatement ? statement.names?.[0]?.name : undefined;
      if (namespaceName && statement instanceof NamespaceStatement) {
        let namespaces = this.externalModuleNamespaces.get(location.filePath);
        if (!namespaces) {
          namespaces = new Map();
          this.externalModuleNamespaces.set(location.filePath, namespaces);
        }
        namespaces.set(namespaceName, statement);
      }
      if (statement instanceof InterfaceStatement && statement.declared !== true && !/\.d\.[cm]?ts$/i.test(location.filePath)) {
        let interfaces = this.externalModuleInterfaces.get(location.filePath);
        if (!interfaces) {
          interfaces = new Map();
          this.externalModuleInterfaces.set(location.filePath, interfaces);
        }
        interfaces.set(statement.name.name, statement);
      }
    }
    const runtimeProgram = getEcmaScriptRuntimeProgram();
    const vexaRuntimeProgram = getVexaScriptRuntimeProgram();
    this.collectFunctionStatements(runtimeProgram.body);
    this.collectClassStatements(runtimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectClassStatements(vexaRuntimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectEnumStatements(runtimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectInterfaceStatements(runtimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectInterfaceStatements(vexaRuntimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectTypeAliasStatements(runtimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectTypeAliasStatements(vexaRuntimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectVarStatements(vexaRuntimeProgram.body, this.nonExternalNamedTypeNames);
    this.collectNamespaceStatements(runtimeProgram.body);
    this.collectNamespaceStatements(vexaRuntimeProgram.body);
    const nestedRuntimeDeclarations = this.collectNestedNamespaceDeclarations(runtimeProgram.body);
    const nestedVexaRuntimeDeclarations = this.collectNestedNamespaceDeclarations(vexaRuntimeProgram.body);
    this.collectClassStatements(nestedRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectClassStatements(nestedVexaRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectInterfaceStatements(nestedRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectInterfaceStatements(nestedVexaRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectTypeAliasStatements(nestedRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectTypeAliasStatements(nestedVexaRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectVarStatements(nestedRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectVarStatements(nestedVexaRuntimeDeclarations, this.nonExternalNamedTypeNames);
    this.collectAnnotationStatements(vexaRuntimeProgram.body);
    // An explicit import shadows the ambient runtime declaration of the same
    // name. Drop the runtime declarations first so the imported (external)
    // declarations registered below win, instead of being deleted by this pass.
    this.removeRuntimeDeclarationsShadowedByImports(program);
    // Imported (cross-file) declarations are registered for name/member
    // resolution only. They are never visited or re-checked because the
    // statement walk only traverses this program's body. Local declarations are
    // collected afterwards so they win on name clashes.
    this.collectFunctionStatements(ambientDeclarations);
    this.collectClassStatements(ambientDeclarations, this.nonExternalNamedTypeNames);
    this.collectEnumStatements(ambientDeclarations, this.nonExternalNamedTypeNames);
    this.collectInterfaceStatements(ambientDeclarations, this.nonExternalNamedTypeNames);
    this.collectTypeAliasStatements(ambientDeclarations, this.nonExternalNamedTypeNames);
    this.collectVarStatements(ambientDeclarations, this.nonExternalNamedTypeNames);
    this.collectNamespaceStatements(ambientDeclarations, this.nonExternalNamedTypeNames);
    this.collectAnnotationStatements(ambientDeclarations);
    this.collectFunctionStatements(externalDeclarations);
    this.collectClassStatements(externalDeclarations, this.externalNamedTypeNames);
    this.collectEnumStatements(externalDeclarations, this.externalNamedTypeNames);
    this.collectInterfaceStatements(externalDeclarations, this.externalNamedTypeNames);
    this.collectTypeAliasStatements(externalDeclarations, this.externalNamedTypeNames);
    this.collectVarStatements(externalDeclarations, this.externalNamedTypeNames);
    this.collectNamespaceStatements(externalDeclarations, this.externalNamedTypeNames);
    this.collectAnnotationStatements(externalDeclarations);
    // Also collect declarations nested inside namespace bodies so types like
    // `moment.Moment` (declared as `namespace moment { interface Moment }`) are
    // available for member resolution when referenced as namedType("Moment").
    const nestedAmbientDeclarations = this.collectNestedNamespaceDeclarations(ambientDeclarations);
    const nestedExternalDeclarations = this.collectNestedNamespaceDeclarations(externalDeclarations);
    this.collectClassStatements(nestedAmbientDeclarations, this.nonExternalNamedTypeNames);
    this.collectClassStatements(nestedExternalDeclarations, this.externalNamedTypeNames);
    this.collectInterfaceStatements(nestedAmbientDeclarations, this.nonExternalNamedTypeNames);
    this.collectInterfaceStatements(nestedExternalDeclarations, this.externalNamedTypeNames);
    this.collectTypeAliasStatements(nestedAmbientDeclarations, this.nonExternalNamedTypeNames);
    this.collectTypeAliasStatements(nestedExternalDeclarations, this.externalNamedTypeNames);
    this.collectVarStatements(nestedAmbientDeclarations, this.nonExternalNamedTypeNames);
    this.collectVarStatements(nestedExternalDeclarations, this.externalNamedTypeNames);
    // Imported extension operator overloads (e.g. `import { operator+ }`) are
    // registered so a cross-file operator like `a + b` resolves to the overload.
    this.collectExtensionOperators(ambientDeclarations);
    this.collectExtensionOperators(externalDeclarations);
    this.collectExtensionProperties(externalDeclarations, bound.rootScope);
    this.collectExtensionMethods(externalDeclarations, true);
    this.collectFunctionStatements(program.body);
    this.collectClassStatements(program.body, this.nonExternalNamedTypeNames);
    this.collectExtensionOperators(program);
    this.collectExtensionMethods(program);
    this.collectImportedBindingNames(program, externalDeclarations.length === 0 && importedSymbols.size === 0);
    this.collectUnresolvedImportedIdentifiers(program);
    this.collectEnumStatements(program.body, this.nonExternalNamedTypeNames);
    this.collectNamespaceStatements(program.body, this.nonExternalNamedTypeNames);
    if (program.body.some((statement) => statement instanceof ImportStatement || statement instanceof ExportStatement)) {
      for (const statement of program.body) {
        if (statement instanceof InterfaceStatement && statement.declared !== true) {
          const name = statement.name.name;
          if (!this.privateModuleInterfaces.has(name)) {
            this.interfaceStatementsByName.delete(name);
            this.privateModuleInterfaces.set(name, statement);
          }
        }
      }
    }
    this.collectInterfaceStatements(program.body, this.nonExternalNamedTypeNames);
    for (const name of this.privateModuleInterfaces.keys()) {
      const declaration = this.interfaceStatementsByName.get(name);
      if (declaration) this.privateModuleInterfaces.set(name, declaration);
    }
    this.collectTypeAliasStatements(program.body, this.nonExternalNamedTypeNames);
    this.collectVarStatements(program.body, this.nonExternalNamedTypeNames);
    this.collectAnnotationStatements(program.body);
  }

  private recordIdentifierResolution(identifier: Identifier, symbol: AnalysisSymbol): void {
    this.promiseResolverReferences?.get(symbol.node)?.add(identifier);
    if (!this.diagnosticsOnly) {
      this.identifierResolutions.push(new IdentifierResolution(identifier, symbol));
    }
  }

  private collectUnresolvedImportedIdentifiers(program: Program): void {
    for (const statement of program.body) {
      if (!(statement instanceof ImportStatement)) continue;
      const importStatement = statement as ImportStatement;
      const bindings = [
        ...(importStatement.defaultImport ? [importStatement.defaultImport] : []),
        ...(importStatement.namespaceImport ? [importStatement.namespaceImport] : []),
        ...importStatement.specifiers.map((specifier) => specifier.local ?? specifier.imported)
      ];
      for (const binding of bindings) {
        const symbol = this.bound.rootScope.symbols.get(binding.name);
        if (this.invalidImportedBindings.has(binding.name) && symbol?.type && isUnknownType(symbol.type)) {
          this.unresolvedImportedIdentifiers.add(binding);
        }
      }
    }
  }

  private shouldReportUnknownCallable(callee: Expr, scope: Scope): boolean {
    if (!(callee instanceof Identifier)) {
      return false;
    }
    const identifier = callee as Identifier;
    const usageOffset = nodeStartOffset(identifier);
    const symbol = this.resolve(identifier.name, scope, usageOffset);
    return !!symbol && this.unresolvedImportedIdentifiers.has(symbol.node);
  }

  private collectAnnotationStatements(statements: readonly Statement[]): void {
    for (const statement of declarationIndexForStatements(statements).annotations) {
      this.annotationStatementsByName.set(statement.name.name, statement);
    }
  }

  private knownNamedTypeExists(name: string): boolean {
    return this.typeAliasStatementsByName.has(name)
      || this.interfaceStatementsByName.has(name)
      || this.classStatementsByName.has(name)
      || this.enumStatementsByName.has(name)
      || this.namespaceStatementsByName.has(name);
  }

  private resolveQualifiedTypeMemberType(type: AnalysisType, memberName: string): AnalysisType | null {
    if (type instanceof UnionType) {
      const union = type as UnionType;
      const memberTypes: AnalysisType[] = [];
      for (const unionMember of union.types) {
        const memberType = this.resolveQualifiedTypeMemberType(unionMember, memberName);
        if (memberType) memberTypes.push(memberType);
      }
      if (memberTypes.length === 0) {
        return null;
      }
      return memberTypes.length === 1 ? memberTypes[0]! : unionType(memberTypes);
    }
    if (type instanceof IntersectionType) {
      const intersection = type as IntersectionType;
      const memberTypes: AnalysisType[] = [];
      for (const intersectionMember of intersection.types) {
        const memberType = this.resolveQualifiedTypeMemberType(intersectionMember, memberName);
        if (memberType) memberTypes.push(memberType);
      }
      if (memberTypes.length === 0) {
        return null;
      }
      return memberTypes.length === 1 ? memberTypes[0]! : unionType(memberTypes);
    }
    if (type instanceof ObjectType) {
      return (type as ObjectType).properties.get(memberName) ?? null;
    }
    if (type instanceof NamedType) {
      const members = this.resolveNamedTypeMembers(type as NamedType);
      return members?.get(memberName) ?? null;
    }
    return null;
  }

  private resolveQualifiedTypeName(
    qualifiedTypeName: string,
    resolvedTypeArguments: AnalysisType[],
    node: Node,
    scope: Scope
  ): AnalysisType | null {
    const externalInterface = getDeclarationNamespaceInterface(node, qualifiedTypeName);
    if (externalInterface) return namedType(externalInterface.name.name, resolvedTypeArguments, externalInterface);

    const path = qualifiedTypeName.split(".").map((segment) => segment.trim()).filter(Boolean);
    if (path.length < 2) {
      return null;
    }

    const usageOffset = nodeStartOffset(node);
    const symbol = this.resolve(path[0]!, scope, usageOffset);
    let currentType: AnalysisType | null = symbol?.type ?? null;
    if (!currentType) {
      return null;
    }

    for (const memberName of path.slice(1)) {
      currentType = this.resolveQualifiedTypeMemberType(currentType, memberName);
      if (!currentType) {
        return null;
      }
    }

    if (currentType instanceof NamedType && resolvedTypeArguments.length > 0) {
      const qualifiedAliasName = currentType.name.includes(".")
        ? currentType.name
        : this.uniqueQualifiedTypeAliasName(currentType.name) ?? currentType.name;
      this.validateNamedTypeArgumentConstraints(qualifiedAliasName, resolvedTypeArguments, node, scope);
      const typeAlias = this.typeAliasForResolution(qualifiedAliasName, node);
      return typeAlias
        ? this.resolveTypeAliasTarget(
            typeAlias,
            resolvedTypeArguments,
            scope,
            qualifiedAliasName.slice(0, qualifiedAliasName.lastIndexOf("."))
          )
        : namedType(qualifiedAliasName, resolvedTypeArguments);
    }

    return currentType;
  }

  private resolveInlineModuleType(
    name: string,
    arguments_: AnalysisType[],
    valueQuery = false,
    origin: Node | undefined = this.activeTypeAliasResolutionNodes.at(-1)
  ): AnalysisType | null {
    const declaration = !valueQuery && origin && getDeclarationNamespaceInterface(origin, name);
    if (declaration) return namedType(declaration.name.name, arguments_, declaration);
    const path = splitTopLevelTypeText(name, ".");
    if (path.length < 2) return null;
    const imported = this.importedSymbols.get(path.slice(0, 2).join("."));
    const importedType = valueQuery ? imported?.type : imported?.typeAlias ?? imported?.type;
    let type = importedType ?? null;
    for (const member of path.slice(2)) {
      if (!type) return null;
      type = valueQuery ? this.memberTypeFromObjectType(type, member) : this.resolveQualifiedTypeMemberType(type, member);
    }
    return type instanceof NamedType && arguments_.length > 0
      ? this.expandTypeAliases(namedType(type.name, arguments_))
      : type;
  }

  private uniqueQualifiedTypeAliasName(unqualifiedName: string): string | null {
    const candidates = [...this.typeAliasStatementsByName.keys()].filter((name) =>
      name.endsWith(`.${unqualifiedName}`)
    );
    return candidates.length === 1 ? candidates[0]! : null;
  }

  private isExternalDeclaration(node: Node): boolean {
    return this.externalDeclarationIndex.contains(node, this.externalDeclarationStatements);
  }

  private externalDeclarationPath(node: Node): string | undefined {
    return this.externalDeclarationIndex.filePath(node, this.externalDeclarationPaths);
  }

  private isNameVisibleFromExternalDeclarations(name: string, node: Node): boolean {
    return this.importedBindingNames.has(name)
      || this.nonExternalNamedTypeNames.has(name)
      || !this.externalNamedTypeNames.has(name)
      || this.visibleExternalTypeArgumentNames.has(name)
      || this.isExternalDeclaration(node);
  }

  private withVisibleExternalTypeArguments<T>(
    typeArguments: readonly AnalysisType[],
    operation: () => T
  ): T {
    const names = new Set<string>();
    const visited = new WeakSet<object>();
    const collectNames = (type: AnalysisType): void => {
      if (visited.has(type)) return;
      visited.add(type);
      if (type instanceof NamedType) {
        names.add(type.name);
        for (const typeArgument of type.typeArguments ?? []) collectNames(typeArgument);
      } else if (type instanceof ArrayType) {
        collectNames(type.elementType);
      } else if (type instanceof RangeType) {
        collectNames(type.elementType);
      } else if (type instanceof TupleType) {
        for (const member of type.elements) collectNames(member);
      } else if (type instanceof UnionType) {
        for (const member of type.types) collectNames(member);
      } else if (type instanceof IntersectionType) {
        for (const member of type.types) collectNames(member);
      } else if (type instanceof FunctionType) {
        for (const parameter of type.parameters) collectNames(parameter.type);
        collectNames(type.returnType);
      } else if (type instanceof ObjectType) {
        for (const propertyType of type.properties.values()) collectNames(propertyType);
      }
    };
    for (const typeArgument of typeArguments) collectNames(typeArgument);
    for (const name of names) {
      this.visibleExternalTypeArgumentNames.set(
        name,
        (this.visibleExternalTypeArgumentNames.get(name) ?? 0) + 1
      );
    }
    try {
      return operation();
    } finally {
      for (const name of names) {
        const count = this.visibleExternalTypeArgumentNames.get(name)! - 1;
        if (count === 0) this.visibleExternalTypeArgumentNames.delete(name);
        else this.visibleExternalTypeArgumentNames.set(name, count);
      }
    }
  }

  private isDependencyDeclaration(node: Node | undefined): boolean | undefined {
    if (!node) return undefined;
    const filePath = this.externalDeclarationPath(node);
    if (!filePath) return undefined;
    return filePath.replace(/\\/g, "/").includes("/node_modules/");
  }

  private importedBindingSelectsTypeAlias(name: string): boolean {
    if (!this.importedBindingNames.has(name)) return false;
    const importedType = this.bound.rootScope.symbols.get(name)?.type;
    return !!importedType && !(
      importedType instanceof NamedType
      && importedType.name === name
    );
  }

  private typeAliasForResolution(
    name: string,
    node: Node | undefined = this.activeTypeAliasResolutionNodes.at(-1)
  ): TypeAliasStatement | undefined {
    const importedName = this.importedBindingNames.get(name);
    const typeAlias = this.typeAliasStatementsByName.get(name)
      ?? (importedName && (this.namespaceStatementsByName.has(importedName) || this.varStatementsByName.has(importedName))
        ? this.typeAliasStatementsByName.get(importedName)
        : undefined);
    if (!typeAlias) return undefined;
    const nominalDeclaration = this.classStatementsByName.get(name)
      ?? this.interfaceStatementsByName.get(name)
      ?? this.enumStatementsByName.get(name);
    const dependencyAliasShadowsProjectNominal = nominalDeclaration
      && this.isDependencyDeclaration(typeAlias) === true
      && this.isDependencyDeclaration(nominalDeclaration) === false;
    const nodeDependency = this.isDependencyDeclaration(node);
    const unlocatedExternalNode = !!node
      && nodeDependency === undefined
      && this.isExternalDeclaration(node);
    if (
      dependencyAliasShadowsProjectNominal
      && nodeDependency !== true
      && !unlocatedExternalNode
      && !this.importedBindingSelectsTypeAlias(name)
    ) {
      return undefined;
    }
    const collidesWithLocalOrAmbientType = this.isExternalDeclaration(typeAlias)
      && this.nonExternalNamedTypeNames.has(name);
    if (
      collidesWithLocalOrAmbientType
      && !this.importedBindingNames.has(name)
      && (!node || !this.isExternalDeclaration(node))
    ) {
      return this.nonExternalTypeAliasStatementsByName.get(name);
    }
    return typeAlias;
  }

  private distinctIssues(): AnalysisIssue[] {
    const seen = new Map<Node, Set<string>>();
    return this.issues.filter((issue) => {
      let issueKeys = seen.get(issue.node);
      if (!issueKeys) {
        issueKeys = new Set<string>();
        seen.set(issue.node, issueKeys);
      }
      const key = JSON.stringify([issue.code, issue.severity, issue.message, issue.range]);
      if (issueKeys.has(key)) {
        return false;
      }
      issueKeys.add(key);
      return true;
    });
  }

  check(): CheckedAnalysis {
    this.checkThrough();
    this.resolveRecursiveGeneratorReturnTypes();
    this.validatePendingYieldTypes();
    if (!this.diagnosticsOnly) this.collectJsxIntrinsicElementSymbols();
    // An alias can query the type of a value declared later in the module.
    for (const [name, type] of this.topLevelTypeAliases) {
      if (!isUnknownType(type)) continue;
      const alias = this.typeAliasStatementsByName.get(name);
      const resolved = alias && this.resolveTypeAnnotation(alias.targetType, this.bound.rootScope);
      if (resolved) this.topLevelTypeAliases.set(name, resolved);
    }
    return {
      issues: this.distinctIssues(),
      classDeclarations: this.classStatementsByName,
      topLevelTypeAliases: this.topLevelTypeAliases,
      identifierResolutions: [...this.identifierResolutions],
      jsxAttributeResolutions: [...this.jsxAttributeResolutions],
      jsxElementResolutions: [...this.jsxElementResolutions],
      jsxIntrinsicElementSymbols: new Map(this.jsxIntrinsicElementSymbols),
      jsxPropsByElement: new Map(this.jsxPropsByElement),
      operatorResolutions: [...this.operatorResolutions],
      extensionPropertyResolutions: [...this.extensionPropertyResolutions.values()],
      expressionTypes: this.expressionTypes,
      contextualObjectLiteralProperties: new Map(this.contextualObjectLiteralProperties),
      contextualObjectLiteralPropertyOwnerTypeNames: new Map(this.contextualObjectLiteralPropertyOwnerTypeNames),
      selectedCallResolutions: [...this.selectedCallResolutions],
      receiverLambdas: this.receiverLambdas,
      extensionMethodsByReceiver: this.extensionMethodsByReceiver,
      autoAwaitExpressions: this.autoAwaitExpressions,
      asyncForStatements: this.asyncForStatements,
      narrowedScopes: [...this.narrowedScopes]
    };
  }

  private scopeFor(node: Node, fallback: Scope): Scope {
    if (fallback.node === node) return fallback;
    const boundScope = this.bound.scopeByNode.get(node);
    if (!boundScope) return fallback;
    const mergeFallbackNarrowings = (scope: Scope): Scope => {
      const mergedSymbols = new Map<string, AnalysisSymbol>(scope.symbols);
      fallback.symbols.forEach((fallbackSymbol, name) => {
        const currentSymbol = mergedSymbols.get(name);
        if (
          !currentSymbol ||
          (currentSymbol.declaredOffset !== fallbackSymbol.declaredOffset && currentSymbol.node !== fallbackSymbol.node)
        ) {
          return;
        }
        if (currentSymbol.type === fallbackSymbol.type && currentSymbol.valueType === fallbackSymbol.valueType) {
          return;
        }
        mergedSymbols.set(name, new AnalysisSymbol(
          currentSymbol.name,
          currentSymbol.kind,
          currentSymbol.node,
          currentSymbol.declaredOffset,
          currentSymbol.isReadonly,
          currentSymbol.implicitReceiver,
          currentSymbol.implicitReceiverClassName,
          currentSymbol.implicitReceiverExtensionReceiver,
          fallbackSymbol.type ?? currentSymbol.type,
          fallbackSymbol.valueType ?? currentSymbol.valueType
        ));
      });
      const mergedNarrowedExpressionTypes = fallback.narrowedExpressionTypes
        ? new Map<string, AnalysisType>(fallback.narrowedExpressionTypes)
        : scope.narrowedExpressionTypes;
      return new Scope(
        scope.node,
        mergedSymbols,
        scope.children,
        scope.parent,
        mergedNarrowedExpressionTypes
      );
    };
    if (boundScope.parent && boundScope.parent !== fallback) {
      return mergeFallbackNarrowings(new Scope(
        boundScope.node,
        boundScope.symbols,
        boundScope.children,
        fallback,
        boundScope.narrowedExpressionTypes
      ));
    }
    return mergeFallbackNarrowings(boundScope);
  }

  private isInsideGeneratorFunction(): boolean {
    return this.generatorFunctionStack[this.generatorFunctionStack.length - 1] === true;
  }

  private withGeneratorFunctionResult<T>(isGenerator: boolean, run: () => T): T {
    this.generatorFunctionStack.push(isGenerator);
    let result: T;
    try {
      result = run();
    } finally {
      this.generatorFunctionStack.pop();
    }
    return result;
  }

  // True when traversal is inside a function whose innermost enclosing function is
  // async-like (declared `async` or `sync`). `await` is permitted in those bodies.
  private isInsideAsyncLikeFunction(): boolean {
    return this.asyncLikeFunctionStack[this.asyncLikeFunctionStack.length - 1] === true;
  }

  private withAsyncLikeFunctionResult<T>(isAsyncLike: boolean, run: () => T): T {
    this.asyncLikeFunctionStack.push(isAsyncLike);
    let result: T;
    try {
      result = run();
    } finally {
      this.asyncLikeFunctionStack.pop();
    }
    return result;
  }

  // True when the innermost enclosing function is `sync`. Auto-await and the `go` opt-out are only
  // meaningful inside `sync` functions (Kotlin-suspend-like); `async` behaves like TypeScript.
  private isInsideSyncFunction(): boolean {
    return this.syncFunctionStack[this.syncFunctionStack.length - 1] === true;
  }

  private withSyncFunctionResult<T>(isSync: boolean, run: () => T): T {
    this.syncFunctionStack.push(isSync);
    let result: T;
    try {
      result = run();
    } finally {
      this.syncFunctionStack.pop();
    }
    return result;
  }

  // True when traversal is inside any function body rather than module/global scope.
  // Every function visit pushes onto the sync-function stack, so a non-empty stack
  // means an enclosing function exists.
  private isInsideFunction(): boolean {
    return this.syncFunctionStack.length > 0;
  }

  private beginFunctionAnalysisContext(
    typeParameters: string[],
    constraints: ReadonlyMap<string, AnalysisType> | undefined,
    isGenerator: boolean,
    isSync: boolean,
    isAsyncLike: boolean
  ): boolean {
    this.generatorFunctionStack.push(isGenerator);
    this.syncFunctionStack.push(isSync);
    this.asyncLikeFunctionStack.push(isAsyncLike);
    return this.beginTypeParameterScope(typeParameters, constraints);
  }

  private endFunctionAnalysisContext(typeParameterScopeWasAdded: boolean): void {
    if (typeParameterScopeWasAdded) this.endTypeParameterScope();
    this.asyncLikeFunctionStack.pop();
    this.syncFunctionStack.pop();
    this.generatorFunctionStack.pop();
  }

  private nextStatement = 0;
  private readonly programFlow = new FlowContext(0, 0, []);

  // Keep the same scope and flow across a pause for an editor request.
  checkThrough(stopAt?: Statement): void {
    while (this.nextStatement < this.program.body.length) {
      const statement = this.program.body[this.nextStatement++]!;
      this.visitStatement(statement, this.bound.rootScope, this.programFlow);
      if (statement === stopAt) break;
    }
  }

  private visitStatement(statement: Statement, scope: Scope, flow: FlowContext): void {
    this.activeFlowContexts.push(flow);
    try {
      this.visitStatementAnnotations(statement, scope);
      switch (statement.kind) {
      case NodeKind.ExportStatement: {
        const exportStatement = statement as ExportStatement;
        if (!exportStatement.from) {
          for (const candidate of exportStatement.specifiers ?? []) {
            const specifier = candidate as ExportSpecifier;
            this.resolveIdentifierType(specifier.local ?? specifier.exported, scope);
          }
        }
        if (exportStatement.declaration) {
          this.visitStatement(exportStatement.declaration, scope, flow);
        }
        return;
      }
      case NodeKind.VarStatement:
        this.visitVarStatement(statement as VarStatement, scope);
        return;
      case NodeKind.FunctionStatement:
        this.visitFunctionStatement(statement as FunctionStatement, scope);
        return;
      case NodeKind.ClassStatement:
        this.visitClassStatement(statement as ClassStatement, scope);
        return;
      case NodeKind.EnumStatement:
        this.visitEnumStatement(statement as EnumStatement, scope);
        return;
      case NodeKind.InterfaceStatement:
        this.visitInterfaceStatement(statement as InterfaceStatement, scope);
        return;
      case NodeKind.TypeAliasStatement:
        this.visitTypeAliasStatement(statement as TypeAliasStatement, scope);
        return;
      case NodeKind.NamespaceStatement: {
        const namespaceStatement = statement as NamespaceStatement;
        if (namespaceStatement.globalAugmentation) {
          for (const bodyStatement of namespaceStatement.body.body) {
            this.visitStatement(bodyStatement, scope, flow);
          }
          return;
        }
        const namespaceScope = this.scopeFor(namespaceStatement, scope);
        for (const bodyStatement of namespaceStatement.body.body) {
          this.visitStatement(bodyStatement, namespaceScope, flow);
        }
        return;
      }
      case NodeKind.AnnotationStatement:
        return;
      case NodeKind.ExprStatement:
        this.visitExprStatement(statement as ExprStatement, scope);
        return;
      case NodeKind.BlockStatement:
        this.visitBlockStatement(statement as BlockStatement, scope, flow);
        return;
      case NodeKind.WhileStatement: {
        const whileStatement = statement as WhileStatement;
        this.visitExpression(whileStatement.condition, scope);
        const loopFlow = new FlowContext(
          flow.loopDepth + 1,
          flow.switchDepth,
          flow.labels,
          flow.expectedReturnType,
          flow.inAsync,
          flow.inGenerator,
          flow.contextualVoidReturn
        );
        const loopScope = this.scopeFor(whileStatement, scope);
        const bodyScope = this.scopeForConditionalBranch(
          whileStatement.condition,
          whileStatement.body,
          loopScope,
          true
        );
        this.visitStatement(whileStatement.body, bodyScope, loopFlow);
        return;
      }
      case NodeKind.DoWhileStatement: {
        const doWhileStatement = statement as DoWhileStatement;
        const loopFlow = new FlowContext(
          flow.loopDepth + 1,
          flow.switchDepth,
          flow.labels,
          flow.expectedReturnType,
          flow.inAsync,
          flow.inGenerator,
          flow.contextualVoidReturn
        );
        const loopScope = this.scopeFor(doWhileStatement, scope);
        this.visitStatement(doWhileStatement.body, loopScope, loopFlow);
        this.visitExpression(doWhileStatement.condition, scope);
        return;
      }
      case NodeKind.ForStatement:
        this.visitForStatement(statement as ForStatement, scope, flow);
        return;
      case NodeKind.IfStatement:
        this.visitIfStatement(statement as IfStatement, scope, flow);
        return;
      case NodeKind.SwitchStatement:
        this.visitSwitchStatement(statement as SwitchStatement, scope, flow);
        return;
      case NodeKind.WithStatement: {
        const withStatement = statement as WithStatement;
        this.visitExpression(withStatement.object, scope);
        const withScope = this.scopeFor(withStatement, scope);
        this.visitStatement(withStatement.body, withScope, flow);
        return;
      }
      case NodeKind.LabeledStatement: {
        const labeled = statement as LabeledStatement;
        if (flow.labels?.some((label) => label.name === labeled.label.name)) {
          this.issues.push({
            message: `Duplicate active statement label '${labeled.label.name}'`,
            node: labeled.label
          });
        }
        const labels: FlowLabel[] = [
          ...(flow.labels ?? []),
          new FlowLabel(labeled.label.name, statementAllowsLabeledContinue(labeled.body))
        ];
        this.visitStatement(labeled.body, scope, new FlowContext(
          flow.loopDepth,
          flow.switchDepth,
          labels,
          flow.expectedReturnType,
          flow.inAsync,
          flow.inGenerator,
          flow.contextualVoidReturn
        ));
        return;
      }
      case NodeKind.ReturnStatement: {
        this.visitReturnControl(statement as ReturnStatement, scope, flow);
        return;
      }
      case NodeKind.ThrowStatement: {
        this.visitThrowControl(statement as ThrowStatement, scope);
        return;
      }
      case NodeKind.DeferStatement:
        this.visitExpression((statement as import("compiler/syntax/ast").DeferStatement).expression, scope);
        return;
      case NodeKind.TryStatement:
        this.visitTryStatement(statement as TryStatement, scope, flow);
        return;
      case NodeKind.ContinueStatement: {
        this.visitContinueControl(statement as ContinueStatement, flow);
        return;
      }
      case NodeKind.BreakStatement: {
        this.visitBreakControl(statement as BreakStatement, flow);
        return;
      }
        default:
          return;
      }
    } finally {
      this.activeFlowContexts.pop();
    }
  }

  private visitExprStatement(statement: ExprStatement, scope: Scope): void {
    this.visitExpression(statement.expression, scope);
    this.applyExpressionContinuationNarrowings(statement.expression, scope);
    if (statement.expression instanceof AssignmentExpression) {
      const assignment = statement.expression;
      if (assignment.operator === "=") {
        this.narrowAfterInitialization(assignment, scope);
      } else if (assignment.operator === "??=") {
        const left = this.expressionTypes.get(assignment.left) ?? UNKNOWN_TYPE;
        this.narrowAfterInitialization(assignment, scope, removeNullishFromType(left));
      }
    }
    if (!(statement.expression instanceof CallExpression)) {
      return;
    }
    const effect = this.assertionCallEffects.get(statement.expression as CallExpression);
    if (!effect) {
      return;
    }
    const narrowedScope = this.scopeWithNarrowings(scope, effect.narrowings, effect.expressionNarrowings);
    scope.symbols = narrowedScope.symbols;
    if (narrowedScope.narrowedExpressionTypes) {
      scope.narrowedExpressionTypes = narrowedScope.narrowedExpressionTypes;
    }
  }

  private visitReturnControl(statement: ReturnStatement, scope: Scope, flow: FlowContext): void {
    if (!this.isInsideFunction() && flow.expectedReturnType === undefined) {
      this.issues.push({ message: "Illegal 'return' outside of a function", node: statement });
    }
    const expectedReturnType = flow.expectedReturnType;
    const preservesInferredReturnType = this.preservesInferredContextualReturnType(expectedReturnType, scope);
    const asyncReturnValueType =
      flow.inAsync === true && expectedReturnType && !preservesInferredReturnType
        ? this.getAsyncReturnValueType(expectedReturnType)
        : null;
    if (statement.expression) {
      // A returned Promise is flattened by the surrounding async/sync function, so it is not
      // auto-awaited (mirroring plain `async` semantics).
      const actualReturnType = this.visitExpression(
        statement.expression,
        scope,
        preservesInferredReturnType ? undefined : (asyncReturnValueType ?? expectedReturnType),
        true
      );
      if (
        expectedReturnType &&
        flow.contextualVoidReturn !== true &&
        !preservesInferredReturnType &&
        !isUnknownType(expectedReturnType) &&
        !isUnknownType(actualReturnType) &&
        !this.returnExpressionIsAssignable(actualReturnType, expectedReturnType, asyncReturnValueType, flow.inAsync === true)
      ) {
        this.reportReturnTypeMismatch(actualReturnType, expectedReturnType, statement);
      }
      return;
    }
    if (
      expectedReturnType &&
      !isUnknownType(expectedReturnType) &&
      !(flow.inAsync === true
        ? this.asyncReturnValueIsOptional(expectedReturnType, asyncReturnValueType)
        : this.returnValueIsOptional(expectedReturnType))
    ) {
      this.issues.push({
        message: "A function whose declared return type is neither 'undefined' nor 'void' must return a value",
        node: statement,
        code: ANALYSIS_ISSUE_CODES.RETURN_VALUE_REQUIRED
      });
    }
  }

  private visitThrowControl(statement: ThrowStatement, scope: Scope): void {
    this.visitExpression(statement.expression, scope);
  }

  private visitContinueControl(statement: ContinueStatement, flow: FlowContext): void {
    const statementLabel = statement.label;
    if (statementLabel) {
      const labelName = statementLabel.name;
      const targetExists = flow.labels?.some((label) => label.name === labelName) ?? false;
      const targetAllowsContinue = flow.labels?.some(
        (label) => label.name === labelName && label.allowsContinue
      ) ?? false;
      if (!targetExists) {
        this.issues.push({ message: `Undefined statement label '${labelName}'`, node: statementLabel });
      } else if (!targetAllowsContinue) {
        this.issues.push({
          message: `Illegal 'continue' target '${labelName}' because the label does not reference a loop`,
          node: statementLabel
        });
      }
      return;
    }
    if (flow.loopDepth <= 0) {
      this.issues.push({ message: "Illegal 'continue' statement outside of a loop", node: statement });
    }
  }

  private visitBreakControl(statement: BreakStatement, flow: FlowContext): void {
    const statementLabel = statement.label;
    if (statementLabel) {
      const labelName = statementLabel.name;
      const targetExists = flow.labels?.some((label) => label.name === labelName) ?? false;
      if (!targetExists) {
        this.issues.push({ message: `Undefined statement label '${labelName}'`, node: statementLabel });
      }
      return;
    }
    if (flow.loopDepth <= 0 && flow.switchDepth <= 0) {
      this.issues.push({ message: "Illegal 'break' statement outside of a loop or switch", node: statement });
    }
  }

  private visitStatementAnnotations(statement: Statement, scope: Scope): void {
    for (const annotation of statement.annotations ?? []) {
      this.visitAnnotationApplication(annotation, scope, statement instanceof ClassStatement || statement instanceof ClassExpression ? "class" : undefined);
    }
  }

  private reportMissingParameterType(parameter: FunctionParameter): void {
    if (
      this.sourceLanguage === "typescript" ||
      parameter.thisParameter === true ||
      parameter.typeAnnotation ||
      parameter.defaultValue !== undefined ||
      !(parameter.name instanceof Identifier)
    ) {
      return;
    }
    this.issues.push({
      message: `Parameter '${bindingNameText(parameter.name)}' must declare an explicit type annotation`,
      node: parameter.name,
      code: ANALYSIS_ISSUE_CODES.MISSING_PARAMETER_TYPE
    });
  }

  private validateDecoratorSignature(annotation: AnnotationApplication, value: AnalysisType, target: string): void {
    const node = annotation.name;
    if (target === "constructor") {
      this.issues.push({ message: "Decorators cannot be applied to constructors", node });
      return;
    }
    const primitive = (type: AnalysisType): boolean => type instanceof LiteralType ||
      (type instanceof BuiltinType && ["string", "number", "boolean", "int", "null", "bigint", "symbol"].includes(type.name));
    if (primitive(value) || (value instanceof BuiltinType && (value.name === "void" || value.name === "undefined"))) {
      this.issues.push({ message: "A decorator must be a function", node });
      return;
    }
    if (!(value instanceof FunctionType)) return;
    const arity = !this.experimentalDecorators ? 2 : target === "class" ? 1 : target === "field" ? 2 : 3;
    let required = 0;
    for (let i = 0; i < value.parameters.length; i++) {
      const parameter = value.parameters[i]!;
      if (!parameter.optional && !parameter.rest) required = i + 1;
    }
    if (required > arity) {
      this.issues.push({ message: `The ${target} decorator requires ${required} arguments but receives ${arity}`, node });
      return;
    }
    const context = value.parameters[1]?.type;
    if (!this.experimentalDecorators && context instanceof NamedType) {
      const kind = decoratorContextTarget(context.name);
      if (kind && kind !== target) {
        this.issues.push({ message: `${context.name} is incompatible with decorator target '${target}'`, node });
        return;
      }
    }
    // Classic field and parameter decorators ignore the return value.
    if (primitive(value.returnType) && !(this.experimentalDecorators && (target === "field" || target === "parameter"))) {
      this.issues.push({ message: `The ${target} decorator cannot return a primitive value`, node });
    }
  }

  private validateClassicTargets(owner: ClassStatement | ClassExpression): void {
    if (!this.experimentalDecorators || !this.validateTypes) return;
    const expression = owner instanceof ClassExpression && !this.program.body.some(statement =>
      statement instanceof ExportStatement && statement.isDefault &&
      statement.declaration instanceof ExprStatement && statement.declaration.expression === owner);
    const runtimeDecorator = (items: AnnotationApplication[] | undefined): AnnotationApplication | undefined =>
      items?.find(item => this.expressionTypes.has(item));
    const invalidExpression = "Classic decorators cannot be applied to class expressions";
    const classDecorator = runtimeDecorator(owner.annotations);
    if (expression && classDecorator) this.issues.push({ message: invalidExpression, node: classDecorator.name });
    for (const member of owner.members) {
      const decorator = runtimeDecorator(member.annotations);
      if (!decorator) continue;
      if (expression) {
        this.issues.push({ message: invalidExpression, node: decorator.name });
      } else if (member.name.name.startsWith("#")) {
        this.issues.push({ message: "Classic decorators cannot be applied to private identifiers", node: decorator.name });
      } else if (member instanceof ClassMethodMember && member.accessorKind) {
        const partner = accessorPartner(owner, member);
        if (partner && runtimeDecorator(partner.annotations) && owner.members.indexOf(partner) < owner.members.indexOf(member)) {
          this.issues.push({ message: "Only one accessor in a get/set pair may have classic decorators", node: decorator.name });
        }
      }
    }
  }

  private visitAnnotationApplication(annotation: AnnotationApplication, scope: Scope, target?: string): void {
    const usageOffset = nodeStartOffset(annotation.name);
    const symbol = this.resolve(annotation.name.name, scope, usageOffset);
    if (symbol?.kind === "annotation") {
      this.recordIdentifierResolution(annotation.name, symbol);
    }
    const declaration = annotation.path || annotation.expression ? null : this.resolveAnnotationStatement(annotation.name.name);
    if (!declaration && target && (annotation.expression || symbol || !this.validateTypes)) {
      // Preserve the distinction across lowering. Compile-time annotations
      // visit only their arguments, runtime decorators are value expressions.
      const value = this.visitExpression(annotation.decoratorExpression(), scope);
      this.expressionTypes.set(annotation, value);
      if (this.validateTypes) this.validateDecoratorSignature(annotation, value, target);
      return;
    }
    if (!this.validateTypes) return;
    if (!declaration) {
      this.issues.push({
        message: `Unknown annotation '${annotation.name.name}'`,
        node: annotation.name
      });
      for (const argument of annotation.args) {
        this.visitExpression(argument, scope);
      }
      return;
    }
    const parameterTypes = declaration.parameters.map((parameter): AnalysisType =>
      this.resolveTypeAnnotation(parameter.typeAnnotation, scope) ?? UNKNOWN_TYPE
    );
    const argumentTypes = annotation.args.map((argument): AnalysisType => this.visitExpression(argument, scope));
    this.validateAnnotationArguments(annotation, declaration, parameterTypes, argumentTypes);
  }

  private validateAnnotationArguments(
    annotation: AnnotationApplication,
    declaration: AnnotationStatement,
    parameterTypes: AnalysisType[],
    argumentTypes: AnalysisType[]
  ): void {
    const hasNamedArguments = annotation.args.some((arg) => arg instanceof NamedArgument);

    if (hasNamedArguments) {
      this.validateNamedAnnotationArguments(annotation, declaration, parameterTypes, argumentTypes);
      return;
    }

    const restParameter = declaration.parameters.at(-1)?.rest === true
      ? declaration.parameters.at(-1)
      : undefined;
    const fixedParameterCount: number = restParameter
      ? declaration.parameters.length - 1
      : declaration.parameters.length;
    const requiredCount = declaration.parameters.filter((parameter) =>
      parameter.defaultValue === undefined && parameter.rest !== true).length;
    const providedCount = annotation.args.length;
    const totalCount = declaration.parameters.length;

    if (providedCount < requiredCount) {
      this.issues.push({
        message: `Expected at least ${requiredCount} argument(s), but got ${providedCount}`,
        node: annotation.name
      });
    } else if (!restParameter && providedCount > totalCount) {
      this.issues.push({
        message: `Expected at most ${totalCount} argument(s), but got ${providedCount}`,
        node: annotation.name
      });
      for (let index = totalCount; index < providedCount; index += 1) {
        this.issues.push({
          message: `Unexpected argument ${index + 1}; annotation expects at most ${totalCount} argument(s)`,
          node: annotation.args[index] ?? annotation.name
        });
      }
    }

    const comparableCount = restParameter
      ? argumentTypes.length
      : Math.min(argumentTypes.length, parameterTypes.length);
    for (let index = 0; index < comparableCount; index += 1) {
      const restIndex: number = index - fixedParameterCount;
      const expectedType = restParameter && index >= fixedParameterCount
        ? this.restParameterExpectedTypeAt(parameterTypes.at(-1) ?? UNKNOWN_TYPE, restIndex)
        : parameterTypes[index] ?? UNKNOWN_TYPE;
      const argumentType = argumentTypes[index] ?? UNKNOWN_TYPE;
      const argumentNode = annotation.args[index] ?? annotation.name;
      const parameter = declaration.parameters[Math.min(index, declaration.parameters.length - 1)];
      const parameterName = parameter ? bindingNameText(parameter.name) : `arg${index + 1}`;
      if (isUnknownType(expectedType) || isUnknownType(argumentType) || this.isCallArgumentAssignable(argumentType, expectedType)) {
        continue;
      }
      this.issues.push({
        message: `Argument ${index + 1} of type '${typeToString(argumentType)}' is not assignable to parameter '${parameterName}' of type '${typeToString(expectedType)}'`,
        node: argumentNode
      });
      this.reportNestedMismatchContext(argumentType, expectedType, argumentNode);
    }
  }

  private validateNamedAnnotationArguments(
    annotation: AnnotationApplication,
    declaration: AnnotationStatement,
    parameterTypes: AnalysisType[],
    argumentTypes: AnalysisType[]
  ): void {
    const paramNames = declaration.parameters.map((p) => bindingNameText(p.name));
    const coveredIndices = new Set<number>();
    let seenNamed = false;

    for (let argIndex = 0; argIndex < annotation.args.length; argIndex += 1) {
      const arg = annotation.args[argIndex];
      const argType = argumentTypes[argIndex] ?? UNKNOWN_TYPE;

      if (!(arg instanceof NamedArgument)) {
        if (seenNamed) {
          this.issues.push({
            message: "Positional arguments cannot follow named arguments",
            node: arg ?? annotation.name
          });
          continue;
        }
        const paramIndex = argIndex;
        coveredIndices.add(paramIndex);
        const expectedType = parameterTypes[paramIndex] ?? UNKNOWN_TYPE;
        const paramName = declaration.parameters[paramIndex] ? bindingNameText(declaration.parameters[paramIndex]!.name) : `arg${paramIndex + 1}`;
        if (paramIndex >= declaration.parameters.length) {
          this.issues.push({
            message: `Unexpected argument ${paramIndex + 1}; annotation expects at most ${declaration.parameters.length} argument(s)`,
            node: arg ?? annotation.name
          });
        } else if (!isUnknownType(expectedType) && !isUnknownType(argType) && !this.isCallArgumentAssignable(argType, expectedType)) {
          this.issues.push({
            message: `Argument ${argIndex + 1} of type '${typeToString(argType)}' is not assignable to parameter '${paramName}' of type '${typeToString(expectedType)}'`,
            node: arg ?? annotation.name
          });
          this.reportNestedMismatchContext(argType, expectedType, arg ?? annotation.name);
        }
        continue;
      }

      seenNamed = true;
      const namedArg = arg as NamedArgument;
      const paramIndex = paramNames.indexOf(namedArg.name.name);

      if (paramIndex === -1) {
        this.issues.push({
          message: `Unknown named argument '${namedArg.name.name}'`,
          node: namedArg.name
        });
        continue;
      }
      if (coveredIndices.has(paramIndex)) {
        this.issues.push({
          message: `Duplicate named argument '${namedArg.name.name}'`,
          node: namedArg.name
        });
        continue;
      }
      coveredIndices.add(paramIndex);

      const expectedType = parameterTypes[paramIndex] ?? UNKNOWN_TYPE;
      if (!isUnknownType(expectedType) && !isUnknownType(argType) && !this.isCallArgumentAssignable(argType, expectedType)) {
        this.issues.push({
          message: `Argument of type '${typeToString(argType)}' is not assignable to parameter '${namedArg.name.name}' of type '${typeToString(expectedType)}'`,
          node: namedArg
        });
        this.reportNestedMismatchContext(argType, expectedType, namedArg);
      }
    }

    for (let paramIndex = 0; paramIndex < declaration.parameters.length; paramIndex += 1) {
      const parameter = declaration.parameters[paramIndex];
      if (!coveredIndices.has(paramIndex) && parameter?.defaultValue === undefined) {
        const paramName = parameter ? bindingNameText(parameter.name) : `arg${paramIndex + 1}`;
        this.issues.push({
          message: `Missing named argument '${paramName}'`,
          node: annotation.name
        });
      }
    }
  }

  private resolveAnnotationStatement(name: string): AnnotationStatement | null {
    return this.annotationStatementsByName.get(name) ?? null;
  }

  private validateVarDeclaration(
    declarationKind: VariableDeclarationKind,
    isDeclared: boolean | undefined,
    hasInitializer: boolean,
    hasDelegate: boolean,
    hasTypeAnnotation: boolean,
    nameNode: BindingName
  ): void {
    if (isDeclared) return;
    if ((declarationKind === "const" || declarationKind === "val") && !hasInitializer && !hasDelegate) {
      this.issues.push({
        message: `'${declarationKind}' declarations must be initialized`,
        node: nameNode
      });
    } else if (declarationKind === "var" && !hasInitializer && !hasDelegate && !hasTypeAnnotation) {
      this.issues.push({
        message: `Variable '${bindingNameText(nameNode)}' implicitly has an 'any' type`,
        node: nameNode
      });
    }
  }

  private visitVarStatement(statement: VarStatement, scope: Scope): void {
    if (statement.receiverType) {
      const receiverType = statement.receiverType;
      const typeParameterNames = typeParameterNameList(statement.typeParameters ?? []);
      this.withTypeParameters(typeParameterNames, () => {
        const extensionScope = this.scopeFor(statement, scope);
        this.resolveReceiverTypeAnnotation(receiverType, statement.receiverTypeArguments, extensionScope);
        const explicitType = this.resolveTypeAnnotation(statement.typeAnnotation, extensionScope);
        let initializerType = statement.initializer
          ? this.visitExpression(statement.initializer, extensionScope, explicitType)
          : UNKNOWN_TYPE;
        if (statement.accessors && statement.accessors.length > 0) {
          let getterType: AnalysisType | undefined;
          let setterType: AnalysisType | undefined;
          for (const accessor of statement.accessors) {
            this.validateAccessorArity(accessor.accessorKind, accessor.name.name, accessor.name, accessor.parameters);
            const accessorScope = this.scopeFor(accessor, extensionScope);
            for (const parameter of accessor.parameters) {
              if (parameter.thisParameter === true) {
                continue;
              }
              this.reportMissingParameterType(parameter);
              const parameterType =
                this.resolveTypeAnnotation(parameter.typeAnnotation, accessorScope) ??
                (parameter.defaultValue ? this.visitExpression(parameter.defaultValue, accessorScope) : UNKNOWN_TYPE);
              this.validateRestParameterType(parameter, parameterType);
              for (const identifier of bindingIdentifiers(parameter.name)) {
                this.updateSymbolType(accessorScope, identifier.name, parameterType);
              }
            }

            if (accessor.accessorKind === "get") {
              const declaredGetterType = this.resolveTypeAnnotation(accessor.returnType, accessorScope);
              const actualGetterType = declaredGetterType
                ?? this.inferReturnTypeFromBlock(accessor.body);
              getterType = actualGetterType;
              if (
                explicitType &&
                actualGetterType &&
                !isUnknownType(explicitType) &&
                !isUnknownType(actualGetterType) &&
                !this.isTypeAssignable(actualGetterType, explicitType)
              ) {
                this.reportTypeMismatch(actualGetterType, explicitType, statement.name);
              }
            } else if (accessor.accessorKind === "set") {
              setterType = accessor.parameters[0]
                ? this.resolveTypeAnnotation(accessor.parameters[0].typeAnnotation, accessorScope) ?? UNKNOWN_TYPE
                : UNKNOWN_TYPE;
            }

            const accessorFlow = new FlowContext(
              0,
              0,
              [],
              accessor.accessorKind === "set"
                ? builtinType("void")
                : explicitType ?? getterType ?? UNKNOWN_TYPE,
              false,
              false
            );
            for (const bodyStatement of accessor.body.body) {
              this.visitStatement(bodyStatement, accessorScope, accessorFlow);
            }
          }

          if (
            explicitType &&
            setterType &&
            !isUnknownType(explicitType) &&
            !isUnknownType(setterType) &&
            !this.isTypeAssignable(setterType, explicitType)
          ) {
            this.reportTypeMismatch(setterType, explicitType, statement.name, statement.name);
          }

          initializerType = explicitType ?? getterType ?? setterType ?? UNKNOWN_TYPE;
        }
        if (
          explicitType &&
          statement.initializer &&
          !isUnknownType(explicitType) &&
          !isUnknownType(initializerType) &&
          !this.isTypeAssignable(initializerType, explicitType)
        ) {
          this.reportTypeMismatch(initializerType, explicitType, statement.name, statement.initializer ?? statement.delegate);
        }
        const propertyType = explicitType ?? initializerType;
        this.setExtensionProperty(
          statement,
          receiverType,
          statement.receiverTypeArguments,
          bindingIdentifiers(statement.name)[0]!.name,
          propertyType,
          typeParameterNames
        );
      }, this.typeParameterConstraintMap(statement.typeParameters ?? [], scope));
      return;
    }
    if (statement.declarations && statement.declarations.length > 0) {
      for (const declaration of statement.declarations) {
        this.validateVarDeclaration(
          statement.declarationKind,
          statement.declared,
          !!declaration.initializer,
          !!declaration.delegate,
          !!declaration.typeAnnotation,
          declaration.name
        );
        const explicitType = this.resolveTypeAnnotation(declaration.typeAnnotation, scope);
        const delegateType = declaration.delegate
          ? this.visitExpression(declaration.delegate, scope)
          : undefined;
        const delegateValueType = delegateType ? this.variableDelegateValueType(delegateType) : undefined;
        const initializerType = declaration.initializer
          ? this.visitExpression(declaration.initializer, scope, explicitType)
          : delegateValueType;
        if (
          explicitType &&
          initializerType &&
          !isUnknownType(explicitType) &&
          !isUnknownType(initializerType) &&
          !this.isTypeAssignable(initializerType, explicitType)
        ) {
          this.reportTypeMismatch(initializerType, explicitType, declaration.name, declaration.initializer ?? declaration.delegate);
        }
        this.visitBindingExpressions(declaration.name, scope);
        if (declaration.delegate) {
          this.validateVariableDelegateType(delegateType ?? UNKNOWN_TYPE, declaration.delegate);
          if (bindingIdentifiers(declaration.name).length !== 1) {
            this.issues.push({
              message: "Delegated variables must use a single identifier binding",
              node: declaration.name
            });
          }
        }
        const inferredType = explicitType ?? initializerType ?? UNKNOWN_TYPE;
        this.validateBindingPatternSource(declaration.name, inferredType);
        this.ensureVariableBindingSymbols(scope, declaration, statement.declarationKind, inferredType);
        this.updateBindingSymbolTypes(scope, declaration.name, inferredType);
        if (declaration.initializer) {
          this.applyExpressionContinuationNarrowings(declaration.initializer, scope);
        }
      }
      return;
    }

    this.validateVarDeclaration(
      statement.declarationKind,
      statement.declared,
      !!statement.initializer,
      !!statement.delegate,
      !!statement.typeAnnotation,
      statement.name
    );
    const explicitType = this.resolveTypeAnnotation(statement.typeAnnotation, scope);
    const delegateType = statement.delegate
      ? this.visitExpression(statement.delegate, scope)
      : undefined;
    const delegateValueType = delegateType ? this.variableDelegateValueType(delegateType) : undefined;
    const initializerType = statement.initializer
      ? this.visitExpression(statement.initializer, scope, explicitType)
      : delegateValueType;
    if (
      explicitType &&
      initializerType &&
      !isUnknownType(explicitType) &&
      !isUnknownType(initializerType) &&
      !this.isTypeAssignable(initializerType, explicitType)
    ) {
      this.reportTypeMismatch(initializerType, explicitType, statement.name, statement.initializer ?? statement.delegate);
    }
    this.visitBindingExpressions(statement.name, scope);
    if (statement.delegate) {
      this.validateVariableDelegateType(delegateType ?? UNKNOWN_TYPE, statement.delegate);
      if (bindingIdentifiers(statement.name).length !== 1) {
        this.issues.push({
          message: "Delegated variables must use a single identifier binding",
          node: statement.name
        });
      }
    }
    const inferredType = explicitType ?? initializerType ?? UNKNOWN_TYPE;
    this.validateBindingPatternSource(statement.name, inferredType);
    this.ensureVariableBindingSymbols(scope, statement, statement.declarationKind, inferredType);
    this.updateBindingSymbolTypes(scope, statement.name, inferredType);
    if (statement.initializer) {
      this.applyExpressionContinuationNarrowings(statement.initializer, scope);
    }
  }

  private ensureVariableBindingSymbols(
    scope: Scope,
    declaration: VarStatement | VarDeclarator,
    declarationKind: VariableDeclarationKind,
    type: AnalysisType
  ): void {
    const binding = declaration.name;
    const initializer = declaration.initializer;
    const readonly = declarationKind === "const" || declarationKind === "val";
    for (const identifier of bindingIdentifiers(binding)) {
      let symbol = scope.symbols.get(identifier.name);
      if (!symbol) {
        symbol = new AnalysisSymbol(identifier.name, "variable", identifier, nodeStartOffset(identifier) ?? -1, readonly, undefined, undefined, undefined, type, typeToString(type));
        scope.symbols.set(identifier.name, symbol);
      }
      if (readonly && identifier === binding && initializer) {
        const key = this.computedPropertyType(initializer, UNKNOWN_TYPE);
        if (key instanceof LiteralType) symbol.constantKey = String(key.value);
        if (declaration.typeAnnotation || !(type instanceof BuiltinType)) continue;
        if (initializer instanceof Identifier) {
          const value = this.constantReferences.get(initializer);
          if (value) symbol.constantLiteral = value;
        } else if (type.name === "string" || type.name === "boolean" || type.name === "number") {
          const value = key instanceof LiteralType && !(initializer instanceof CommaExpression)
            ? key
            : this.literalArgumentType(initializer, type);
          if (value instanceof LiteralType) symbol.constantLiteral = value;
        }
      }
    }
  }

  private validateVariableDelegateType(delegateType: AnalysisType, node: Node): void {
    if (isUnknownType(delegateType) || (delegateType instanceof BuiltinType && delegateType.name === "any")) {
      return;
    }
    if (delegateType instanceof TupleType) {
      this.validateTupleDelegateShape(delegateType.elements, node);
      return;
    }
    if (delegateType instanceof NamedType) {
      if (this.memberTypeFromObjectType(delegateType, "value") === null) {
        this.issues.push({
          message: `Type '${delegateType.name}' is not a valid property delegate; it must have a 'value' getter or property`,
          node
        });
        return;
      }
      if (this.isSetterOnlyMember(delegateType.name, "value")) {
        this.issues.push({
          message: `Type '${delegateType.name}' is not a valid property delegate; property 'value' has no getter`,
          node
        });
        return;
      }
      return;
    }
    if (this.isValidVariableDelegateType(delegateType)) {
      return;
    }
    this.issues.push({
      message: `Type '${typeToString(delegateType)}' is not a valid property delegate; expected a function, tuple, or object with a 'value' property`,
      node
    });
  }

  private validateTupleDelegateShape(elements: AnalysisType[], node: Node): void {
    if (elements.length === 0) {
      this.issues.push({
        message: "Property delegate tuple must not be empty",
        node
      });
      return;
    }
    if (elements.length > 2) {
      this.issues.push({
        message: `Property delegate tuple must have 1 or 2 elements, got ${elements.length}`,
        node
      });
      return;
    }
    if (elements.length === 1) {
      return;
    }
    // elements.length === 2: [getter, setter]
    const setter = elements[1]!;
    const setterFunction = this.callableTypeFrom(setter);
    if (!setterFunction) {
      this.issues.push({
        message: `Second element of property delegate tuple must be a setter function, got '${typeToString(setter)}'`,
        node
      });
      return;
    }
    if (setterFunction.parameters.length === 0) {
      this.issues.push({
        message: "Setter function of property delegate tuple must have at least one parameter",
        node
      });
      return;
    }
    const getterOrValue = elements[0]!;
    const getterValueType = getterOrValue instanceof FunctionType ? getterOrValue.returnType : getterOrValue;
    const setterParamType = setterFunction.parameters[0]!.type;
    if (
      !isUnknownType(getterValueType) &&
      !isUnknownType(setterParamType) &&
      !this.isTypeAssignable(getterValueType, setterParamType)
    ) {
      this.issues.push({
        message: `Getter type '${typeToString(getterValueType)}' is not assignable to setter parameter type '${typeToString(setterParamType)}'`,
        node
      });
    }
  }

  private isSetterOnlyMember(typeName: string, propertyName: string): boolean {
    return this.setterOnlyMembersCache.get(typeName)?.has(propertyName) ?? false;
  }

  private isValidVariableDelegateType(delegateType: AnalysisType): boolean {
    if (isUnknownType(delegateType) || (delegateType instanceof BuiltinType && delegateType.name === "any")) {
      return true;
    }
    if (delegateType instanceof FunctionType) {
      return true;
    }
    if (delegateType instanceof ObjectType) {
      return (delegateType as ObjectType).properties.has("value");
    }
    if (delegateType instanceof NamedType) {
      return this.memberTypeFromObjectType(delegateType, "value") !== null &&
        !this.isSetterOnlyMember(delegateType.name, "value");
    }
    if (delegateType instanceof UnionType) {
      const union = delegateType as UnionType;
      return union.types.every((member) => this.isValidVariableDelegateType(member));
    }
    return false;
  }

  private validateBindingPatternSource(binding: BindingName, sourceType: AnalysisType): void {
    if (binding instanceof Identifier) {
      return;
    }
    if (binding instanceof ArrayBindingPattern) {
      if (!this.canDestructureArrayBinding(sourceType)) {
        this.issues.push({
          message: `Type '${typeToString(sourceType)}' cannot be destructured with an array binding pattern`,
          node: binding
        });
      }
      return;
    }
    if (!this.canDestructureObjectBinding(sourceType)) {
      this.issues.push({
        message: `Type '${typeToString(sourceType)}' cannot be destructured with an object binding pattern`,
        node: binding
      });
    }
  }

  private canDestructureArrayBinding(sourceType: AnalysisType): boolean {
    if (isUnknownType(sourceType) || (sourceType instanceof BuiltinType && sourceType.name === "any")) {
      return true;
    }
    if (sourceType instanceof TupleType || sourceType instanceof ArrayType) {
      return true;
    }
    if (sourceType instanceof NamedType && sourceType.name === "Array") {
      return true;
    }
    if (sourceType instanceof UnionType) {
      const union = sourceType as UnionType;
      return union.types.every((member) => this.canDestructureArrayBinding(member));
    }
    return false;
  }

  private canDestructureObjectBinding(sourceType: AnalysisType): boolean {
    if (isUnknownType(sourceType) || (sourceType instanceof BuiltinType && sourceType.name === "any")) {
      return true;
    }
    if (sourceType instanceof ObjectType || sourceType instanceof NamedType) {
      return true;
    }
    if (sourceType instanceof UnionType) {
      const union = sourceType as UnionType;
      return union.types.every((member) => this.canDestructureObjectBinding(member));
    }
    return false;
  }

  private variableDelegateValueType(delegateType: AnalysisType): AnalysisType {
    if (delegateType instanceof FunctionType) {
      return delegateType.returnType;
    }
    if (delegateType instanceof TupleType) {
      const getterOrValueType = delegateType.elements[0] ?? UNKNOWN_TYPE;
      return getterOrValueType instanceof FunctionType ? getterOrValueType.returnType : getterOrValueType;
    }
    if (delegateType instanceof ObjectType) {
      return (delegateType as ObjectType).properties.get("value") ?? UNKNOWN_TYPE;
    }
    if (delegateType instanceof NamedType) {
      return this.memberTypeFromObjectType(delegateType, "value") ?? UNKNOWN_TYPE;
    }
    return UNKNOWN_TYPE;
  }

  private updateBindingSymbolTypes(scope: Scope, binding: BindingName, sourceType: AnalysisType): void {
    if (binding instanceof Identifier) {
      this.declaredIdentifierTypesByNode.set(binding, sourceType);
      this.updateSymbolType(scope, binding.name, sourceType);
      return;
    }

    if (binding instanceof ArrayBindingPattern) {
      this.updateArrayBindingSymbolTypes(scope, binding, sourceType);
      return;
    }

    if (binding instanceof ObjectBindingPattern) {
      this.updateObjectBindingSymbolTypes(scope, binding, sourceType);
    }
  }

  private defineBindingParameterSymbols(scope: Scope, binding: BindingName, sourceType: AnalysisType): void {
    const define = (name: Identifier, type: AnalysisType): void => {
      scope.symbols.set(name.name, new AnalysisSymbol(name.name, "parameter", name, nodeStartOffset(name) ?? -1, undefined, undefined, undefined, undefined, type, typeToString(type)));
    };
    this.visitBindingIdentifiersWithTypes(scope, binding, sourceType, define);
  }

  private updateArrayBindingSymbolTypes(scope: Scope, binding: ArrayBindingPattern, sourceType: AnalysisType): void {
    for (let index = 0; index < binding.elements.length; index += 1) {
      const candidate = binding.elements[index]!;
      if (candidate instanceof BindingHole) {
        continue;
      }
      const element = candidate as BindingElement;
      const inferredElementType = this.arrayBindingElementType(sourceType, index, element.rest === true);
      const elementType = element.typeAnnotation
        ? this.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
        : inferredElementType;
      this.updateBindingSymbolTypes(scope, element.name, elementType);
    }
  }

  private visitBindingExpressions(binding: BindingName, scope: Scope): void {
    for (const element of bindingElements(binding)) {
      if (element.computed && element.propertyName) this.visitExpression(element.propertyName, scope);
      if (element.initializer) this.visitExpression(element.initializer, scope);
    }
  }

  private bindingKey(element: BindingElement, scope: Scope): string | undefined {
    if (element.computed && element.propertyName instanceof Identifier) {
      return this.resolve(element.propertyName.name, scope, nodeStartOffset(element.propertyName))?.constantKey;
    }
    return bindingElementPropertyName(element);
  }

  private updateObjectBindingSymbolTypes(scope: Scope, binding: ObjectBindingPattern, sourceType: AnalysisType): void {
    const excludedNames = new Set<string>();
    for (const element of binding.elements) {
      if (element.rest === true) {
        this.updateBindingSymbolTypes(scope, element.name, this.objectRestBindingType(sourceType, excludedNames));
        continue;
      }
      const propertyName = this.bindingKey(element, scope);
      const inferredPropertyType = propertyName ? this.memberTypeFromObjectType(sourceType, propertyName) ?? UNKNOWN_TYPE : UNKNOWN_TYPE;
      const propertyType = element.typeAnnotation
        ? this.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
        : inferredPropertyType;
      if (propertyName) {
        excludedNames.add(propertyName);
      }
      this.updateBindingSymbolTypes(scope, element.name, propertyType);
    }
  }

  private visitBindingIdentifiersWithTypes(
    scope: Scope,
    binding: BindingName,
    sourceType: AnalysisType,
    visit: (identifier: Identifier, type: AnalysisType) => void
  ): void {
    if (binding instanceof Identifier) {
      visit(binding, sourceType);
      return;
    }

    if (binding instanceof ArrayBindingPattern) {
      const arrayBinding = binding as ArrayBindingPattern;
      for (let index = 0; index < arrayBinding.elements.length; index += 1) {
        const candidate = arrayBinding.elements[index]!;
        if (candidate instanceof BindingHole) {
          continue;
        }
        const element = candidate as BindingElement;
        const inferredElementType = this.arrayBindingElementType(sourceType, index, element.rest === true);
        const elementType = element.typeAnnotation
          ? this.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
          : inferredElementType;
        this.visitBindingIdentifiersWithTypes(
          scope,
          element.name,
          elementType,
          visit
        );
      }
      return;
    }

    const objectBinding = binding as ObjectBindingPattern;
    const excludedNames = new Set<string>();
    for (const element of objectBinding.elements) {
      const propertyName = this.bindingKey(element, scope);
      const inferredPropertyType = element.rest === true
        ? this.objectRestBindingType(sourceType, excludedNames)
        : !propertyName
          ? UNKNOWN_TYPE
        : this.memberTypeFromObjectType(sourceType, propertyName) ?? UNKNOWN_TYPE;
      const propertyType = element.typeAnnotation
        ? this.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
        : inferredPropertyType;
      if (!element.rest && propertyName) {
        excludedNames.add(propertyName);
      }
      this.visitBindingIdentifiersWithTypes(scope, element.name, propertyType, visit);
    }
  }

  private arrayBindingElementType(sourceType: AnalysisType, index: number, rest: boolean): AnalysisType {
    if (sourceType instanceof TupleType) {
      const tupleSource: TupleType = sourceType;
      if (rest) {
        return this.arrayTypeFromElements(tupleSource.elements.slice(index));
      }
      return tupleSource.elements[index] ?? UNKNOWN_TYPE;
    }
    if (sourceType instanceof ArrayType) {
      return rest ? sourceType : sourceType.elementType;
    }
    if (sourceType instanceof NamedType && sourceType.name === "Array" && namedTypeArgument(sourceType, 0)) {
      const elementType = namedTypeArgument(sourceType, 0)!;
      return rest ? arrayType(elementType) : elementType;
    }
    if (sourceType instanceof UnionType) {
      const union = sourceType as UnionType;
      const elementTypes: AnalysisType[] = [];
      for (const member of union.types) {
        elementTypes.push(this.arrayBindingElementType(member, index, rest));
      }
      return elementTypes.length === 1 ? elementTypes[0]! : unionType(elementTypes);
    }
    return UNKNOWN_TYPE;
  }

  private arrayTypeFromElements(elements: AnalysisType[]): AnalysisType {
    if (elements.length === 0) {
      return arrayType(UNKNOWN_TYPE);
    }
    let elementType = elements[0]!;
    for (let index = 1; index < elements.length; index += 1) {
      elementType = this.commonSupertype(elementType, elements[index]!);
    }
    return arrayType(elementType);
  }

  private operatorArityMessage(operator: OverloadableOperator, parameterCount: number): string | null {
    if (operator === "[]=") {
      return parameterCount >= 2 ? null : "Operator '[]=' must declare at least two parameters";
    }
    if (operator === "[]") {
      return parameterCount >= 1 ? null : "Operator '[]' must declare at least one parameter";
    }
    if (operator === "+" || operator === "-") {
      return parameterCount <= 1 ? null : `Operator '${operator}' must declare at most one parameter`;
    }
    return parameterCount === 1 ? null : `Operator '${operator}' must declare exactly one parameter`;
  }

  private visitFunctionStatement(statement: FunctionStatement, scope: Scope): void {
    if (statement.operator) {
      const nonThisParams = statement.parameters.filter((p) => p.thisParameter !== true);
      const arityMessage = this.operatorArityMessage(statement.operator, nonThisParams.length);
      if (arityMessage) {
        this.issues.push({
          message: arityMessage,
          node: statement.name
        });
      }
    }
    const asyncLike = isAsyncLike(statement.async, statement.sync);
    const typeParameters = statement.typeParameters ?? [];
    const contextWasAdded = this.beginFunctionAnalysisContext(
      typeParameterNameList(typeParameters),
      this.typeParameterConstraintMap(typeParameters, scope),
      statement.generator === true,
      statement.sync === true,
      asyncLike
    );
    try {
        const functionScope = this.scopeFor(statement, scope);
        if (statement.receiverType) {
          this.resolveReceiverTypeAnnotation(statement.receiverType, statement.receiverTypeArguments, functionScope);
        }
        const declaredReturnType = this.resolveTypeAnnotation(
          statement.returnType,
          statement.receiverType ? functionScope : scope
        );
        if (asyncLike) {
          this.validateAsyncReturnTypeAnnotation(declaredReturnType, statement.returnType ?? statement.name);
        }
        const returnType = declaredReturnType ?? UNKNOWN_TYPE;
        const signature = this.captureFunctionSignature(statement.parameters, functionScope, statement.typeParameters ?? [], statement.returnType?.name);
        const fnType = signature(returnType);
        const existingSymbolType = scope.symbols.get(statement.name.name)?.type;
        if ((statement.missingBody !== true || statement.declared === true) && !(existingSymbolType instanceof UnionType)) {
          this.updateSymbolType(scope, statement.name.name, fnType);
        }

        for (const parameter of statement.parameters) {
          if (parameter.thisParameter === true) {
            continue;
          }
          if (this.validateTypes) this.reportMissingParameterType(parameter);
          const parameterType = this.functionParameterType(parameter, functionScope);
          const effectiveParameterType = isUnknownType(parameterType) && parameter.defaultValue
            ? this.visitExpression(parameter.defaultValue, functionScope)
            : parameterType;
          if (this.validateTypes) this.validateRestParameterType(parameter, effectiveParameterType);
          this.updateBindingSymbolTypes(functionScope, parameter.name, effectiveParameterType);
          this.visitBindingExpressions(parameter.name, functionScope);
        }

        const functionFlow = new FlowContext(
          0,
          0,
          [],
          returnType,
          asyncLike,
          statement.generator === true
        );
        for (const bodyStatement of statement.body.body) {
          this.visitStatement(bodyStatement, functionScope, functionFlow);
        }
        const resolvedReturnType = this.finalizeFunctionReturnType(
          declaredReturnType,
          statement.body,
          asyncLike,
          statement.generator === true
        );
        if ((statement.missingBody !== true || statement.declared === true) && !(existingSymbolType instanceof UnionType)) {
          const resolvedFunctionType = returnType === resolvedReturnType ? fnType : signature(resolvedReturnType);
          this.updateSymbolType(
            scope,
            statement.name.name,
            resolvedFunctionType
          );
          if (statement.receiverType) {
            const methods = this.extensionMethodsByReceiver.get(statement.receiverType.name) ?? new Map<string, AnalysisType>();
            methods.set(statement.name.name, resolvedFunctionType);
            this.extensionMethodsByReceiver.set(statement.receiverType.name, methods);
          }
        }
        if (this.validateTypes && statement.missingBody !== true) {
          this.reportMissingReturnPath(statement.body, resolvedReturnType, statement.name, asyncLike, statement.generator === true);
        }
    } finally {
      this.endFunctionAnalysisContext(contextWasAdded);
    }
  }

  private visitEnumStatement(statement: EnumStatement, scope: Scope): void {
    const enumScope = this.scopeFor(statement, scope);
    for (let index = 0; index < statement.members.length; index += 1) {
      const member = statement.members[index]!;
      if (member.initializer) {
        const initializerType = this.visitExpression(member.initializer, enumScope);
        const numericEnumType = this.sourceLanguage === "typescript"
          ? builtinType("number")
          : builtinType("int");
        const value = this.resolveEnumMemberValue(statement, member);
        if (!(value instanceof ConstantIntEnumResolvedValue && Number.isInteger(value.value)) &&
            !this.isTypeAssignable(initializerType, numericEnumType) && !this.isTypeAssignable(initializerType, builtinType("string"))) {
          this.issues.push({
            message: `Enum member '${member.name.name}' initializer must be assignable to ${numericEnumType.name} or string`,
            node: member.initializer
          });
        }
        continue;
      }

      if (index === 0) {
        this.enumMemberResolutionCache.set(member, new ConstantIntEnumResolvedValue(0));
        continue;
      }

      const previous = statement.members[index - 1];
      const previousValue: EnumResolvedValue = previous
        ? this.resolveEnumMemberValue(statement, previous)
        : new InvalidEnumResolvedValue();
      if (previousValue instanceof ConstantIntEnumResolvedValue) {
        this.enumMemberResolutionCache.set(
          member,
          new ConstantIntEnumResolvedValue(previousValue.value + 1)
        );
        continue;
      }

      this.enumMemberResolutionCache.set(member, new InvalidEnumResolvedValue());
      this.issues.push({
        message: `Enum member '${member.name.name}' must have an initializer because the previous member is not a numeric constant`,
        node: member.name
      });
    }
  }

  private visitInterfaceStatement(statement: InterfaceStatement, scope: Scope): void {
    const interfaceScope = this.scopeFor(statement, scope);
    const typeParameterNames = typeParameterNameList(statement.typeParameters ?? []);
    this.activeContextualThisTypes.push(namedType(
      statement.name.name,
      typeParameterNames.map((name) => namedType(name))
    ));
    try {
      this.withTypeParameters(typeParameterNames, () => {
      for (const parentType of statement.extendsTypes ?? []) {
        this.resolveTypeAnnotation(parentType, interfaceScope);
      }
      for (const member of statement.members) {
        if (member instanceof InterfacePropertyMember) {
          this.resolveTypeAnnotation(member.typeAnnotation, interfaceScope);
          continue;
        }
        const method = member as InterfaceMethodMember;
        const methodTypeParameterNames = typeParameterNameList(method.typeParameters ?? []);
        this.withTypeParameters(methodTypeParameterNames, () => {
          for (const parameter of method.parameters) {
            if (parameter.thisParameter === true) {
              continue;
            }
            this.resolveTypeAnnotation(parameter.typeAnnotation, interfaceScope);
          }
          if (method.returnType?.name !== "this") {
            this.resolveTypeAnnotation(method.returnType, interfaceScope);
          }
        }, this.typeParameterConstraintMap(method.typeParameters ?? [], interfaceScope));
      }
      }, this.typeParameterConstraintMap(statement.typeParameters ?? [], scope));
    } finally {
      this.activeContextualThisTypes.pop();
    }
  }

  private visitTypeAliasStatement(statement: TypeAliasStatement, scope: Scope): void {
    this.withTypeParameters(typeParameterNameList(statement.typeParameters ?? []), () => {
      const resolvedType = this.resolveTypeAnnotation(statement.targetType, scope);
      if ((statement.typeParameters?.length ?? 0) === 0 && resolvedType) {
        const name = statement.name.name;
        if (scope === this.bound.rootScope) {
          this.topLevelTypeAliases.set(name, resolvedType);
        }
        if (scope.symbols.get(name)?.node === statement.name) {
          this.updateSymbolType(scope, name, resolvedType);
        }
      }
    }, this.typeParameterConstraintMap(statement.typeParameters ?? [], scope));
  }

  private validateAccessorArity(kind: string | undefined, name: string, key: Node, parameters: FunctionParameter[]): void {
    const arity = parameters.length - (parameters[0]?.thisParameter ? 1 : 0);
    if (kind === "get" && arity !== 0) {
      this.issues.push({ message: `Getter '${name}' cannot declare parameters`, node: key });
    }
    if (kind === "set" && arity !== 1) {
      this.issues.push({ message: `Setter '${name}' must declare exactly one parameter`, node: key });
    }
  }

  private visitMemberDecorators(member: ClassFieldMember | ClassMethodMember, scope: Scope): void {
    if (member instanceof ClassMethodMember) {
      for (const parameter of member.parameters) {
        for (const decorator of parameter.annotations ?? []) {
          if (this.validateTypes && !this.experimentalDecorators) {
            this.issues.push({ message: "Parameter decorators require experimentalDecorators", node: decorator.name });
          } else {
            this.visitAnnotationApplication(decorator, scope, "parameter");
          }
        }
      }
    }
    for (const annotation of member.annotations ?? []) {
      const target = member instanceof ClassFieldMember ? (member.autoAccessor ? "accessor" : "field")
        : member.name.name === "constructor" ? "constructor" : member.accessorKind ? member.accessorKind + "ter" : "method";
      this.visitAnnotationApplication(annotation, scope, target);
    }
  }

  private visitBaseFactory(statement: ClassStatement | ClassExpression, scope: Scope): boolean {
    const base = statement.extendsType;
    if (!base || !statement.extendsArguments || statement.primaryConstructorParameters !== undefined) return false;
    const parsed = parseTypeNameShape(base.name);
    const path = parsed.baseName.split(".");
    const target = this.resolve(path[0]!, scope, nodeStartOffset(base));
    if (this.sourceLanguage !== "typescript") {
      const callable = path.length > 1 ? this.resolveQualifiedTypeName(parsed.baseName, [], base, scope) : target?.type;
      if (!(callable instanceof FunctionType) && !(path.length === 1 && target?.kind === "function")) return false;
    }
    const identifier = (name: string): Identifier => {
      const id = new Identifier(name);
      if (base.firstToken) id.firstToken = base.firstToken;
      if (base.lastToken) id.lastToken = base.lastToken;
      return id;
    };
    let callee: Expr = path.length === 1 && !parsed.typeArguments.length ? base : identifier(path[0]!);
    for (const part of path.slice(1)) callee = new MemberExpression(callee, identifier(part), false);
    const call = new CallExpression(callee, statement.extendsArguments, parsed.typeArguments.map(identifier));
    if (base.firstToken) call.firstToken = base.firstToken;
    const close = statement.extendsArgumentsCloseParen ?? base.lastToken;
    if (close) call.lastToken = close;
    const parent = this.visitExpression(call, scope);
    if (this.validateTypes && isPrimitiveLikeOperatorType(parent) && !(parent instanceof BuiltinType && parent.name === "any")) {
      this.issues.push({
        message: `Type '${typeToDiagnosticLabel(parent)}' is not constructable`,
        node: base,
        code: ANALYSIS_ISSUE_CODES.TYPE_NOT_CONSTRUCTABLE
      });
    }
    // The heritage node represents the whole expression for inheritance and emission.
    this.expressionTypes.set(base, parent);
    return true;
  }

  private baseType(base: Identifier, substitutions?: Map<string, AnalysisType>): AnalysisType {
    return this.expressionTypes.get(base) ?? (substitutions
      ? this.typeFromTypeNameLooseWithSubstitutions(base.name, substitutions)
      : this.typeFromTypeNameLoose(base.name));
  }

  private visitClassStatement(statement: ClassStatement, scope: Scope): void {
    const classType = namedType(statement.name.name);
    this.updateSymbolType(scope, statement.name.name, classType);

    const classScope = this.scopeFor(statement, scope);
    const classTypeParameters = statement.typeParameters ?? [];
    const classTypeParameterScopeWasAdded = this.beginTypeParameterScope(
      typeParameterNameList(classTypeParameters),
      this.typeParameterConstraintMap(classTypeParameters, scope)
    );
    try {
      if (this.validateTypes && statement.primaryConstructorParameters !== undefined) {
        const explicitConstructor = statement.members.find(
          (member): member is ClassMethodMember =>
            member instanceof ClassMethodMember && member.name.name === "constructor"
        );
        if (explicitConstructor) {
          this.issues.push({
            message: "A class with a primary constructor cannot declare an explicit constructor",
            node: explicitConstructor.name
          });
        }
      }
      if (statement.extendsType && !this.visitBaseFactory(statement, scope)) {
        this.resolveTypeAnnotation(statement.extendsType, classScope);
      }
      for (const implementedType of statement.implementsTypes ?? []) {
        this.resolveTypeAnnotation(implementedType, classScope);
      }
      for (const candidate of statement.primaryConstructorParameters ?? []) {
        const parameter = candidate as ClassPrimaryConstructorParameter;
        for (const annotation of parameter.annotations ?? []) {
          this.visitAnnotationApplication(annotation, classScope);
        }
        const parameterType = this.resolveTypeAnnotation(parameter.typeAnnotation, classScope)
          ?? (parameter.defaultValue ? this.visitExpression(parameter.defaultValue, classScope) : UNKNOWN_TYPE);
        this.updateSymbolType(classScope, bindingNameText(parameter.name), parameterType);
        this.invalidateNamedTypeMembers(statement);
        if (
          parameter.typeAnnotation &&
          parameter.defaultValue &&
          !isUnknownType(parameterType)
        ) {
          const defaultValueType = this.visitExpression(parameter.defaultValue, classScope, parameterType);
            if (this.validateTypes && !isUnknownType(defaultValueType) && !this.isTypeAssignable(defaultValueType, parameterType)) {
            this.reportTypeMismatch(defaultValueType, parameterType, parameter.name, parameter.defaultValue);
          }
        }
      }
      this.validatePrimaryBaseConstructorCall(statement, classScope);
      for (const candidate of statement.classDelegates ?? []) {
        const classDelegate = candidate as ClassDelegate;
        const expectedDelegateType = this.resolveTypeAnnotation(classDelegate.typeAnnotation, classScope);
        const expressionType = this.classDelegateExpressionType(classDelegate.expression, classScope, expectedDelegateType);
        if (this.validateTypes && expectedDelegateType && !isUnknownType(expressionType) && !this.isTypeAssignable(expressionType, expectedDelegateType)) {
          this.issues.push({
            message: `Class delegate for '${classDelegate.typeAnnotation.name}' has type '${typeToDiagnosticLabel(expressionType)}' but expected '${typeToDiagnosticLabel(expectedDelegateType)}'`,
            node: classDelegate.expression
          });
        }
        if (expectedDelegateType instanceof NamedType) {
          const resolvedMembers = this.resolveNamedTypeMembers(expectedDelegateType);
          if (resolvedMembers) for (const [memberName, memberType] of resolvedMembers) {
            if (!classScope.symbols.has(memberName)) {
              classScope.symbols.set(memberName, new AnalysisSymbol(memberName, memberType instanceof FunctionType ? "method" : "variable", classDelegate.typeAnnotation, -1, undefined, true, undefined, undefined, memberType, typeToString(memberType)));
              continue;
            }
            this.updateSymbolType(classScope, memberName, memberType);
          }
        }
      }

      for (const member of statement.members) {
        this.visitMemberDecorators(member, scope);
        if (member instanceof ClassFieldMember) {
          const field = member as ClassFieldMember;
          if (
            this.validateTypes &&
            statement.declared !== true &&
            field.declared !== true &&
            (field.declarationKind === "val" || field.declarationKind === "const") &&
            !field.initializer
          ) {
            this.issues.push({
              message: `'${field.declarationKind}' declarations must be initialized`,
              node: field.name
            });
          }
          const annotationType = field.typeAnnotation
            ? this.resolveTypeAnnotation(field.typeAnnotation, classScope)
            : undefined;
          const expectedFieldType = annotationType && field.optional === true
            ? unionType([annotationType, builtinType("undefined")])
            : annotationType;
          if (field.initializer) {
            const inferredType = this.visitExpression(field.initializer, classScope, expectedFieldType);
            if (
              this.validateTypes &&
              expectedFieldType &&
              !isUnknownType(expectedFieldType) &&
              !isUnknownType(inferredType) &&
              !this.isTypeAssignable(inferredType, expectedFieldType)
            ) {
              this.reportTypeMismatch(inferredType, expectedFieldType, field.name, field.initializer);
            }
            if (!annotationType) {
              this.updateSymbolType(classScope, field.name.name, inferredType);
              this.invalidateNamedTypeMembers(statement);
            }
          }
          continue;
        }

        const method = member as ClassMethodMember;
        if (method.abstract === true && statement.abstract !== true && statement.declared !== true) {
          this.issues.push({
            message: `Abstract member '${method.name.name}' can only appear within an abstract class`,
            node: method.name
          });
        }
        if (method.missingBody === true && statement.declared !== true && method.abstract !== true) {
          this.issues.push({
            message: `Class method '${method.name.name}' must have a body`,
            node: method.name
          });
        }
        this.validateAccessorArity(method.accessorKind, method.name.name, method.name, method.parameters);
        if (method.operator) {
          const arityMessage = this.operatorArityMessage(method.operator, method.parameters.length);
          if (arityMessage) {
            this.issues.push({
              message: arityMessage,
              node: method.name
            });
          }
        }
        const methodTypeParameterNames = typeParameterNameList(method.typeParameters ?? []);
        const methodIsAsyncLike = isAsyncLike(method.async, method.sync);
        const methodTypeParameters = method.typeParameters ?? [];
        const methodContextWasAdded = this.beginFunctionAnalysisContext(
          methodTypeParameterNames,
          this.typeParameterConstraintMap(methodTypeParameters, classScope),
          method.generator === true,
          method.sync === true,
          methodIsAsyncLike
        );
        try {
            const declaredMethodReturnType = this.resolveTypeAnnotation(method.returnType, classScope);
            if (methodIsAsyncLike) {
              this.validateAsyncReturnTypeAnnotation(declaredMethodReturnType, method.returnType ?? method.name);
            }
            const methodScope = this.scopeFor(method, classScope);
            const parent = statement.extendsType && this.expressionTypes.get(statement.extendsType);
            if (parent) this.updateSymbolType(methodScope, "super", parent);
            const methodSymbolType = method.accessorKind === "get" || method.getterShorthand === true
              ? (result: AnalysisType): AnalysisType => result
              : method.accessorKind === "set"
                ? (): AnalysisType => this.resolveTypeAnnotation(method.parameters[0]?.typeAnnotation, classScope) ?? UNKNOWN_TYPE
                : this.captureFunctionSignature(method.parameters, methodScope, method.typeParameters ?? [], method.returnType?.name);
            this.updateSymbolType(
              classScope,
              method.name.name,
              methodSymbolType(declaredMethodReturnType ?? (
                method.accessorKind === "get" || method.getterShorthand === true
                  ? UNKNOWN_TYPE
                  : builtinType("void")
              ))
            );
            if (!declaredMethodReturnType) {
              this.invalidateNamedTypeMembers(statement);
            }

            for (const parameter of method.parameters) {
              if (parameter.thisParameter === true) {
                continue;
              }
              if (this.validateTypes) this.reportMissingParameterType(parameter);
              const parameterType =
                this.resolveTypeAnnotation(parameter.typeAnnotation, methodScope) ??
                (parameter.defaultValue ? this.visitExpression(parameter.defaultValue, methodScope) : UNKNOWN_TYPE);
              if (this.validateTypes) this.validateRestParameterType(parameter, parameterType);
              for (const identifier of bindingIdentifiers(parameter.name)) this.updateSymbolType(methodScope, identifier.name, parameterType);
              this.visitBindingExpressions(parameter.name, methodScope);
            }
            const methodReturnType = declaredMethodReturnType ?? UNKNOWN_TYPE;
            const methodFlow = new FlowContext(
              0,
              0,
              [],
              methodReturnType,
              methodIsAsyncLike,
              method.generator === true
            );
            for (const bodyStatement of method.body.body) {
              this.visitStatement(bodyStatement, methodScope, methodFlow);
            }
            const resolvedMethodReturnType = this.finalizeFunctionReturnType(
              declaredMethodReturnType,
              method.body,
              methodIsAsyncLike,
              method.generator === true
            );
            this.updateSymbolType(
              classScope,
              method.name.name,
              methodSymbolType(resolvedMethodReturnType)
            );
            if (!declaredMethodReturnType) {
              this.invalidateNamedTypeMembers(statement);
            }
            if (this.validateTypes && statement.declared !== true && method.missingBody !== true && method.abstract !== true) {
              this.reportMissingReturnPath(method.body, resolvedMethodReturnType, method.name, methodIsAsyncLike, method.generator === true);
            }
        } finally {
          this.endFunctionAnalysisContext(methodContextWasAdded);
        }
      }

      for (const initBlock of statement.initBlocks ?? []) {
        const initScope = this.scopeFor(initBlock, classScope);
        const initFlow = new FlowContext(0, 0, [], builtinType("void"), false, false);
        for (const bodyStatement of (initBlock as ClassInitBlock).body.body) {
          this.visitStatement(bodyStatement, initScope, initFlow);
        }
      }

      if (this.validateTypes) {
        this.validateHeritageClauses(statement);
        this.validateOverrideMembers(statement);
        this.validateMissingOverrideModifiers(statement);
        this.validateImplementedInterfaces(statement);
        this.validateAbstractMemberImplementations(statement);
      }
      this.validateClassicTargets(statement);
    } finally {
      if (classTypeParameterScopeWasAdded) this.endTypeParameterScope();
    }
  }

  private invalidateNamedTypeMembers(statement: ClassStatement): void {
    const className = statement.name.name;
    this.namedTypeMembersCache.delete(className);
    if ((statement.typeParameters?.length ?? 0) === 0) {
      return;
    }
    const genericPrefix = `${className}<`;
    for (const cacheKey of this.namedTypeMembersCache.keys()) {
      if (cacheKey.startsWith(genericPrefix)) {
        this.namedTypeMembersCache.delete(cacheKey);
      }
    }
  }

  private classDelegateExpressionType(expression: Expr, scope: Scope, expectedType: AnalysisType | undefined): AnalysisType {
    if (expression instanceof ObjectLiteral) {
      const objectLiteral = expression as ObjectLiteral;
      if (objectLiteral.properties.length === 1) {
        const property = objectLiteral.properties[0]!;
        if (property instanceof ObjectProperty && (property as ObjectProperty).shorthand === true) {
          return this.visitExpression((property as ObjectProperty).value, scope, expectedType);
        }
      }
    }

    const expressionType = this.visitExpression(expression, scope, expectedType);
    if (expressionType instanceof FunctionType && expressionType.parameters.length === 0) {
      return expressionType.returnType;
    }
    return expressionType;
  }

  private visitBlockStatement(statement: BlockStatement, scope: Scope, flow: FlowContext): void {
    const blockScope = this.scopeFor(statement, scope);
    for (const child of statement.body) {
      this.visitStatement(child, blockScope, flow);
    }
  }

  private visitForStatement(statement: ForStatement, scope: Scope, flow: FlowContext): void {
    const loopScope = this.scopeFor(statement, scope);
    const loopFlow = new FlowContext(
      flow.loopDepth + 1,
      flow.switchDepth,
      flow.labels,
      flow.expectedReturnType,
      flow.inAsync,
      flow.inGenerator,
      flow.contextualVoidReturn
    );

    if (statement.iterationKind && statement.iterator && statement.iterable) {
      const iterableType = this.visitExpression(statement.iterable, loopScope);
      const iteration = this.resolveIteration(iterableType);
      if (iteration?.isAsync === true || statement.isAwait === true) {
        this.asyncForStatements.add(statement);
      }
      if (
        !iteration &&
        this.validateTypes &&
        statement.iterationKind === "of" &&
        !isUnknownType(iterableType) &&
        !(iterableType instanceof BuiltinType && iterableType.name === "any")
      ) {
        this.issues.push({
          message: `Type '${typeToDiagnosticLabel(iterableType)}' is not iterable`,
          node: statement.iterable
        });
      }
      const iteratorType = iteration?.elementType ?? UNKNOWN_TYPE;
      if (statement.iterator instanceof VarStatement ||
          statement.iterator instanceof Identifier && loopScope.symbols.has(statement.iterator.name)) {
        this.propagateIteratorType(statement.iterator, iteratorType, loopScope);
      } else {
        const valueType = statement.iterationKind === "in" ? builtinType("string") : iteratorType;
        this.visitDestructuringWrite(statement.iterator, valueType, loopScope);
      }
      this.visitStatement(statement.body, loopScope, loopFlow);
      return;
    }

    if (statement.initializer) {
      if (statement.initializer instanceof VarStatement) {
        this.visitVarStatement(statement.initializer as VarStatement, loopScope);
      } else {
        this.visitExpression(statement.initializer as Expr, loopScope);
      }
    }
    if (!statement.condition) {
      this.visitStatement(statement.body, loopScope, loopFlow);
      if (statement.update) this.visitExpression(statement.update, loopScope);
      return;
    }

    this.visitExpression(statement.condition, loopScope);
    const bodyScope = this.scopeForConditionalBranch(
      statement.condition,
      statement.body,
      loopScope,
      true
    );
    this.visitStatement(statement.body, bodyScope, loopFlow);
    if (statement.update) {
      const updateScope = this.scopeForConditionalBranch(
        statement.condition,
        statement.update,
        loopScope,
        true
      );
      this.visitExpression(statement.update, updateScope);
    }
  }

  private resolveIteration(type: AnalysisType): { elementType: AnalysisType; isAsync: boolean } | null {
    if (type instanceof UnionType) {
      const elementTypes: AnalysisType[] = [];
      let isAsync = false;
      for (const member of type.types) {
        const iteration = this.resolveIteration(member);
        if (!iteration) return null;
        elementTypes.push(iteration.elementType);
        isAsync ||= iteration.isAsync;
      }
      return { elementType: combineTypes(elementTypes), isAsync };
    }

    if (type instanceof ArrayType || type instanceof TupleType || type instanceof RangeType) {
      return { elementType: elementTypeFromIterable(type), isAsync: false };
    }
    if (type instanceof BuiltinType && (type.name === "string" || type.name === "any")) {
      return { elementType: elementTypeFromIterable(type), isAsync: false };
    }
    if (type instanceof NamedType) {
      const directElementType = elementTypeFromIterable(type);
      if (!isUnknownType(directElementType) || isAsyncIteratorType(type)) {
        return { elementType: directElementType, isAsync: isAsyncIteratorType(type) };
      }
      const expanded = this.expandTypeAliases(type);
      if (!isSameType(expanded, type)) {
        const expandedIteration = this.resolveIteration(expanded);
        if (expandedIteration) return expandedIteration;
      }
    }

    const asyncElementType = this.protocolIteratorElementType(type, "[Symbol.asyncIterator]");
    if (asyncElementType) return { elementType: asyncElementType, isAsync: true };
    const syncElementType = this.protocolIteratorElementType(type, "[Symbol.iterator]");
    if (syncElementType) return { elementType: syncElementType, isAsync: false };
    return null;
  }

  private protocolIteratorElementType(type: AnalysisType, memberName: string): AnalysisType | null {
    const returnTypes = this.iteratorProtocolReturnTypes(type, memberName, new Set<string>());
    if (returnTypes.length === 0) return null;
    const elementTypes = returnTypes
      .map((returnType) => this.iteratorResultElementType(returnType, new Set<string>()))
      .filter((elementType) => !isUnknownType(elementType));
    return elementTypes.length > 0 ? combineTypes(elementTypes) : UNKNOWN_TYPE;
  }

  private iteratorResultElementType(type: AnalysisType, visited: Set<string>): AnalysisType {
    const expanded = this.expandTypeAliases(type);
    const element = elementTypeFromIterable(expanded);
    if (!isUnknownType(element) || !(expanded instanceof NamedType)) {
      return element;
    }
    const declaration = this.interfaceStatementsByName.get(expanded.name);
    const name = expanded.name;
    if (!declaration || visited.has(name)) {
      return UNKNOWN_TYPE;
    }
    visited.add(name);
    try {
      const substitutions = this.typeParameterSubstitutions(declaration.typeParameters, expanded);
      for (const parent of declaration.extendsTypes ?? []) {
        const baseType = this.typeFromTypeNameLooseWithSubstitutions(parent.name, substitutions);
        const inherited = this.iteratorResultElementType(baseType, visited);
        if (!isUnknownType(inherited)) return inherited;
      }
      return UNKNOWN_TYPE;
    } finally {
      visited.delete(name);
    }
  }

  private iteratorProtocolReturnTypes(
    type: AnalysisType,
    memberName: string,
    visited: Set<string>
  ): AnalysisType[] {
    if (type instanceof ObjectType) {
      const memberType = this.memberTypeFromObjectType(type, memberName);
      if (memberType instanceof FunctionType) return [memberType.returnType];
      if (memberType instanceof UnionType) {
        return memberType.types
          .filter((member): member is FunctionType => member instanceof FunctionType)
          .map((member) => member.returnType);
      }
      return [];
    }
    if (type instanceof IntersectionType) {
      return type.types.flatMap((member) => this.iteratorProtocolReturnTypes(member, memberName, visited));
    }
    if (!(type instanceof NamedType)) return [];

    const visitKey = `${typeToString(type)}:${memberName}`;
    if (visited.has(visitKey)) return [];
    visited.add(visitKey);

    const classStatement = this.classStatementsByName.get(type.name);
    if (classStatement) {
      const substitutions = this.typeParameterSubstitutions(classStatement.typeParameters, type);
      const classScope = this.bound.scopeByNode.get(classStatement);
      const direct = classStatement.members
        .filter((member): member is ClassMethodMember =>
          member instanceof ClassMethodMember && member.computed === true && member.name.name === memberName
        )
        .flatMap((method) => {
          const annotated = this.typeFromAnnotationLooseWithTypeParameters(
            method.returnType,
            [...substitutions.keys()],
            typeToString(type)
          );
          if (annotated) {
            return [this.substituteTypeParameters(annotated, substitutions)];
          }

          const inferredMemberType = classScope?.symbols.get(method.name.name)?.type;
          const inferredReturnTypes = inferredMemberType instanceof FunctionType
            ? [inferredMemberType.returnType]
            : inferredMemberType instanceof UnionType
              ? inferredMemberType.types
                .filter((member): member is FunctionType => member instanceof FunctionType)
                .map((member) => member.returnType)
              : [];
          return inferredReturnTypes.map((returnType) =>
            this.substituteTypeParameters(returnType, substitutions)
          );
        });
      if (direct.length > 0) return direct;
      if (classStatement.extendsType) {
        const baseType = this.baseType(classStatement.extendsType, substitutions);
        return this.iteratorProtocolReturnTypes(baseType, memberName, visited);
      }
      return [];
    }

    const interfaceStatement = this.interfaceStatementsByName.get(type.name);
    if (!interfaceStatement) return [];
    const substitutions = this.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
    const direct = interfaceStatement.members
      .filter((member): member is InterfaceMethodMember =>
        member instanceof InterfaceMethodMember && member.computed === true && member.name.name === memberName
      )
      .map((method) => this.substituteTypeParameters(
        this.typeFromAnnotationLooseWithTypeParameters(
          method.returnType,
          [...substitutions.keys()],
          typeToString(type)
        ) ?? UNKNOWN_TYPE,
        substitutions
      ));
    if (direct.length > 0) return direct;
    return (interfaceStatement.extendsTypes ?? []).flatMap((parent) =>
      this.iteratorProtocolReturnTypes(
        this.typeFromTypeNameLooseWithSubstitutions(parent.name, substitutions),
        memberName,
        visited
      )
    );
  }

  private readonly callDoesNotReturn = (expression: Expr): boolean => {
    if (!(expression instanceof CallExpression)) return false;
    const result = this.expressionTypes.get(expression);
    return result instanceof BuiltinType && result.name === "never";
  };

  private readonly switchCoversLiteralType = (statement: SwitchStatement): boolean => {
    const discriminant = this.expressionTypes.get(statement.discriminant);
    if (!discriminant) return false;
    const type = this.expandTypeAliases(discriminant);
    const values = type instanceof UnionType ? type.types : [type];
    const cases: AnalysisType[] = [];
    for (const branch of statement.cases) {
      if (branch.test) {
        cases.push(this.literalArgumentType(branch.test, this.expressionTypes.get(branch.test) ?? UNKNOWN_TYPE));
      }
    }
    const covered = (value: AnalysisType): boolean => cases.some((candidate) => isSameType(candidate, value));
    return values.length > 0 && values.every((value) => {
      if (value instanceof BuiltinType && value.name === "boolean") {
        return covered(literalType("boolean", true)) && covered(literalType("boolean", false));
      }
      return (value instanceof LiteralType || isNullishType(value)) && covered(value);
    });
  };

  private visitIfStatement(statement: IfStatement, scope: Scope, flow: FlowContext): void {
    this.visitExpression(statement.condition, scope);
    const truthyNarrowings = this.conditionNarrowings(statement.condition, scope, true);
    const truthyExpressionNarrowings = this.conditionExpressionNarrowings(statement.condition, scope, true);
    const thenScope = this.scopeForConditionalBranch(statement.condition, statement.thenBranch, scope, true);
    this.visitStatement(statement.thenBranch, thenScope, flow);

    const falsyNarrowings = this.conditionNarrowings(statement.condition, scope, false);
    const falsyExpressionNarrowings = this.conditionExpressionNarrowings(statement.condition, scope, false);
    if (statement.elseBranch) {
      const elseScope = this.scopeForConditionalBranch(statement.condition, statement.elseBranch, scope, false);
      this.visitStatement(statement.elseBranch, elseScope, flow);
      if (statementPreventsSwitchFallthrough(statement.thenBranch, this.callDoesNotReturn) && !statementPreventsSwitchFallthrough(statement.elseBranch, this.callDoesNotReturn)) {
        this.applyFlowNarrowings(scope, falsyNarrowings, falsyExpressionNarrowings);
      } else if (!statementPreventsSwitchFallthrough(statement.thenBranch, this.callDoesNotReturn) && statementPreventsSwitchFallthrough(statement.elseBranch, this.callDoesNotReturn)) {
        this.applyFlowNarrowings(scope, truthyNarrowings, truthyExpressionNarrowings);
      }
      return;
    }

    if (statementPreventsSwitchFallthrough(statement.thenBranch, this.callDoesNotReturn)) {
      this.applyFlowNarrowings(scope, falsyNarrowings, falsyExpressionNarrowings);
    } else {
      const thenStatements = statement.thenBranch instanceof BlockStatement ? statement.thenBranch.body : [statement.thenBranch];
      this.narrowAfterInitializations(thenStatements, scope, thenScope,
        name => falsyNarrowings.get(name) ?? falsyExpressionNarrowings.get(name));
    }
  }

  // A catch that leaves this path cannot bypass a write on the way to
  // the next statement. Keep the write's scope to reject shadowed names.
  private tryWritesReachContinuation(statement: TryStatement): boolean {
    return !statement.catchClause || statementPreventsSwitchFallthrough(statement.catchClause.body, this.callDoesNotReturn);
  }

  private narrowAfterInitializations(
    statements: Statement[], scope: Scope, assignmentScope: Scope,
    alternateFor?: (name: string) => AnalysisType | undefined
  ): void {
    for (const child of statements) {
      if (child instanceof TryStatement && this.tryWritesReachContinuation(child)) {
        this.narrowAfterInitializations(child.tryBlock.body, scope, this.scopeFor(child.tryBlock, assignmentScope), alternateFor);
        continue;
      }
      if (!(child instanceof ExprStatement) || !(child.expression instanceof AssignmentExpression) ||
        child.expression.operator !== "=" || !(child.expression.left instanceof Identifier)) continue;
      const alternate = alternateFor?.(child.expression.left.name);
      if (!alternateFor || alternate) this.narrowAfterInitialization(child.expression, scope, alternate, assignmentScope);
    }
  }

  private narrowAfterInitialization(
    assignment: AssignmentExpression,
    scope: Scope,
    alternate?: AnalysisType,
    assignmentScope = scope
  ): void {
    const identifier = assignment.left;
    if (!(identifier instanceof Identifier)) return;
    const symbol = this.resolve(identifier.name, scope, nodeStartOffset(identifier));
    if (!symbol || symbol.kind !== "variable" || symbol.isReadonly || symbol.implicitReceiver ||
      this.resolve(identifier.name, assignmentScope, nodeStartOffset(identifier))?.node !== symbol.node) return;
    const declared = this.declaredIdentifierAssignmentType(identifier, scope);
    const assigned = this.expressionTypes.get(assignment.right);
    const isKnownValue = (type: AnalysisType): boolean =>
      !isUnknownType(type) && !(type instanceof BuiltinType && type.name === "any") && !this.typeIncludesNullish(type);
    if (!declared || !this.typeIncludesNullish(declared) || !assigned) return;
    // A guard may have narrowed the old value to just null or undefined.
    // Replace that fact after a write even when the new value is nullable.
    const replacesNullish = !alternate && assignment.operator === "=" &&
      isNullishType(symbol.type) && hasNullishUnionMember(assigned);
    if ((!replacesNullish && !isKnownValue(assigned)) || (alternate && !isKnownValue(alternate)) ||
      !this.isTypeAssignable(assigned, declared) || !this.hasSingleAssignment(identifier.name)) {
      return;
    }
    const type = !alternate ? assigned : this.isTypeAssignable(assigned, alternate)
      ? alternate : this.combineReachableTypes([alternate, assigned]);
    this.applyFlowNarrowings(scope, this.singleNarrowing(identifier.name, type), this.singleNarrowing(identifier.name, type));
  }

  private hasSingleAssignment(name: string): boolean {
    return this.bound.assignmentCounts.get(name) === 1;
  }

  private activeFlowContext(): FlowContext {
    return this.activeFlowContexts.at(-1) ?? new FlowContext(0, 0, []);
  }

  private expectedYieldType(): AnalysisType | null {
    const flow = this.activeFlowContext();
    const returnType = flow.inGenerator === true ? flow.expectedReturnType : undefined;
    if (!returnType || isUnknownType(returnType)) {
      return null;
    }
    if (
      returnType instanceof NamedType &&
      TypeChecker.isGeneratorTypeName(returnType.name, flow.inAsync === true)
    ) {
      const elementType = namedTypeArgument(returnType, 0);
      return elementType && !isUnknownType(elementType) ? elementType : null;
    }
    return returnType;
  }

  private generatorFunctionForCall(expression: Expr, scope?: Scope): FunctionStatement | null {
    if (!(expression instanceof CallExpression) || !(expression.callee instanceof Identifier)) {
      return null;
    }
    const identifier = expression.callee as Identifier;
    const candidate = this.functionStatementsByName.get(identifier.name);
    if (!candidate || candidate.generator !== true) {
      return null;
    }
    if (scope) {
      const symbol = this.resolve(identifier.name, scope, nodeStartOffset(identifier));
      if (symbol?.node !== candidate.name) {
        return null;
      }
    }
    return candidate;
  }

  private delegatedYieldElementType(
    expression: Expr,
    expressionType: AnalysisType,
    scope?: Scope
  ): AnalysisType {
    const generator = this.generatorFunctionForCall(expression, scope);
    if (generator) {
      const inferenceIndex = this.generatorInferenceFunctions.indexOf(generator);
      if (inferenceIndex >= 0) {
        return this.generatorInferenceElementTypes[inferenceIndex] ?? UNKNOWN_TYPE;
      }
      const declarationScope = this.bound.scopeByNode.get(generator)?.parent;
      const symbolType = declarationScope?.symbols.get(generator.name.name)?.type;
      if (symbolType instanceof FunctionType) {
        return elementTypeFromIterable(symbolType.returnType);
      }
    }
    return elementTypeFromIterable(expressionType);
  }

  private resolveRecursiveGeneratorReturnTypes(): void {
    const functions = declarationIndexForStatements(this.program.body).functions.filter((statement) =>
      statement.generator === true &&
      !statement.returnType &&
      !statement.receiverType &&
      this.functionStatementsByName.get(statement.name.name) === statement
    );
    if (functions.length === 0) {
      return;
    }

    const elementTypes = functions.map((statement) => {
      const declarationScope = this.bound.scopeByNode.get(statement)?.parent;
      const symbolType = declarationScope?.symbols.get(statement.name.name)?.type;
      return symbolType instanceof FunctionType
        ? elementTypeFromIterable(symbolType.returnType)
        : UNKNOWN_TYPE;
    });

    this.generatorInferenceFunctions = functions;
    this.generatorInferenceElementTypes = elementTypes;
    try {
      for (let pass = 0; pass <= functions.length; pass += 1) {
        let changed = false;
        for (let index = 0; index < functions.length; index += 1) {
          const inferredType = this.inferYieldTypeFromBlock(functions[index]!.body);
          if (isUnknownType(inferredType) || isSameType(inferredType, elementTypes[index]!)) {
            continue;
          }
          elementTypes[index] = inferredType;
          changed = true;
        }
        if (!changed) {
          break;
        }
      }

      for (let index = 0; index < functions.length; index += 1) {
        const statement = functions[index]!;
        const elementType = elementTypes[index]!;
        if (isUnknownType(elementType)) {
          continue;
        }
        const functionScope = this.bound.scopeByNode.get(statement);
        const declarationScope = functionScope?.parent;
        if (!functionScope || !declarationScope) {
          continue;
        }
        const returnType = namedType(
          isAsyncLike(statement.async, statement.sync) ? "AsyncGenerator" : "Generator",
          [elementType]
        );
        const signature = declarationScope.symbols.get(statement.name.name)?.type;
        if (signature instanceof FunctionType) {
          this.updateSymbolType(declarationScope, statement.name.name, functionType(
            signature.parameters, returnType, signature.typeParameters, signature.typeParameterConstraints,
            signature.typeParameterDefaults, signature.assertion, signature.constTypeParameters
          ));
        }
      }
    } finally {
      this.generatorInferenceFunctions = [];
      this.generatorInferenceElementTypes = [];
    }
  }

  private validatePendingYieldTypes(): void {
    for (const validation of this.pendingYieldValidations) {
      const expressionType = this.expressionTypes.get(validation.expression.argument) ?? UNKNOWN_TYPE;
      const yieldedType = validation.expression.operator === "yield*"
        ? this.delegatedYieldElementType(validation.expression.argument, expressionType, validation.scope)
        : expressionType;
      if (
        !isUnknownType(yieldedType) &&
        !this.isTypeAssignable(yieldedType, validation.declaredType)
      ) {
        this.reportTypeMismatch(yieldedType, validation.declaredType, validation.expression.argument);
      }
    }
  }

  private withActiveFlowContext<T>(flow: FlowContext, run: () => T): T {
    this.activeFlowContexts.push(flow);
    try {
      return run();
    } finally {
      this.activeFlowContexts.pop();
    }
  }

  private visitValueBranch(
    statement: Statement,
    scope: Scope,
    flow: FlowContext,
    expectedType?: AnalysisType
  ): AnalysisType {
    if (statement instanceof ExprStatement) {
      return this.visitExpression(statement.expression, scope, expectedType);
    }
    if (statement instanceof BlockStatement) {
      const blockScope = this.scopeFor(statement, scope);
      const lastIndex = statement.body.length - 1;
      for (let index = 0; index < lastIndex; index += 1) {
        this.visitStatement(statement.body[index]!, blockScope, flow);
      }
      const last = statement.body[lastIndex];
      return last
        ? this.visitValueBranch(last, blockScope, flow, expectedType)
        : builtinType("undefined");
    }
    if (
      statement instanceof IfStatement ||
      statement instanceof ReturnStatement ||
      statement instanceof ThrowStatement ||
      statement instanceof BreakStatement ||
      statement instanceof ContinueStatement
    ) {
      return this.visitExpression(statement, scope, expectedType);
    }
    this.visitStatement(statement, scope, flow);
    return builtinType("undefined");
  }

  private visitIfExpression(
    statement: IfStatement,
    scope: Scope,
    expectedType?: AnalysisType,
    omitMissingElse: boolean = false
  ): AnalysisType {
    const flow = this.activeFlowContext();
    this.visitExpression(statement.condition, scope);
    const thenScope = this.scopeForConditionalBranch(statement.condition, statement.thenBranch, scope, true);
    const thenType = this.visitValueBranch(statement.thenBranch, thenScope, flow, expectedType);
    if (!statement.elseBranch && omitMissingElse) return thenType;
    const elseType = statement.elseBranch
      ? this.visitValueBranch(
          statement.elseBranch,
          this.scopeForConditionalBranch(statement.condition, statement.elseBranch, scope, false),
          flow,
          expectedType
        )
      : builtinType("undefined");
    if (statement.condition instanceof BooleanLiteral) {
      return statement.condition.value ? thenType : elseType;
    }
    if (this.isTypeAssignable(thenType, elseType)) return elseType;
    if (this.isTypeAssignable(elseType, thenType)) return thenType;
    return combineTypes([thenType, elseType]);
  }

  private applyFlowNarrowings(
    scope: Scope,
    narrowings: Map<string, AnalysisType>,
    expressionNarrowings: Map<string, AnalysisType>
  ): void {
    const narrowedScope = this.scopeWithNarrowings(scope, narrowings, expressionNarrowings);
    scope.symbols = narrowedScope.symbols;
    if (narrowedScope.narrowedExpressionTypes) {
      scope.narrowedExpressionTypes = narrowedScope.narrowedExpressionTypes;
    }
  }

  private applyExpressionContinuationNarrowings(expression: Expr, scope: Scope): void {
    if (!(expression instanceof BinaryExpression)) {
      return;
    }
    const binary = expression as BinaryExpression;
    if (
      (binary.operator !== "||" && binary.operator !== "&&" && binary.operator !== "??") ||
      !expressionPreventsFallthrough(binary.right, this.callDoesNotReturn)
    ) {
      return;
    }

    if (binary.operator === "??") {
      this.applyFlowNarrowings(
        scope,
        this.nullishNarrowings(binary.left, scope, false),
        this.nullishExpressionNarrowings(binary.left, scope, false)
      );
      return;
    }
    const leftMustBeTruthy = binary.operator === "||";
    this.applyFlowNarrowings(
      scope,
      this.conditionNarrowings(binary.left, scope, leftMustBeTruthy),
      this.conditionExpressionNarrowings(binary.left, scope, leftMustBeTruthy)
    );
  }

  private scopeWithNarrowings(
    scope: Scope,
    narrowings: Map<string, AnalysisType>,
    expressionNarrowings: Map<string, AnalysisType> = new Map(),
    positionNode: Node = scope.node
  ): Scope {
    if (narrowings.size === 0 && expressionNarrowings.size === 0) return scope;
    const narrowedScope = new Scope(
      positionNode,
      new Map(scope.symbols),
      scope.children,
      scope.parent,
      scope.narrowedExpressionTypes ? new Map(scope.narrowedExpressionTypes) : undefined
    );
    if (!this.diagnosticsOnly) this.narrowedScopes.push(narrowedScope);
    for (const mappings of [expressionNarrowings, narrowings]) {
      for (const [name, type] of mappings) {
        const symbol = this.resolve(name, scope, undefined);
        if (!symbol) continue;
        narrowedScope.symbols.set(name, new AnalysisSymbol(
          symbol.name,
          symbol.kind,
          symbol.node,
          symbol.declaredOffset,
          symbol.isReadonly,
          symbol.implicitReceiver,
          symbol.implicitReceiverClassName,
          symbol.implicitReceiverExtensionReceiver,
          type,
          typeToString(type)
        ));
      }
    }
    if (expressionNarrowings.size > 0) {
      const narrowedExpressionTypes = narrowedScope.narrowedExpressionTypes ?? new Map<string, AnalysisType>();
      for (const [key, type] of expressionNarrowings) {
        narrowedExpressionTypes.set(key, type);
      }
      narrowedScope.narrowedExpressionTypes = narrowedExpressionTypes;
    }
    return narrowedScope;
  }

  private scopeForConditionalBranch(
    condition: Expr,
    branch: Node,
    scope: Scope,
    truthy: boolean
  ): Scope {
    const resolvedBranchScope = this.scopeFor(branch, scope);
    const branchScope = resolvedBranchScope === scope && branch !== scope.node
      ? new Scope(branch, new Map(), [], scope)
      : resolvedBranchScope;
    return this.scopeWithNarrowings(
      branchScope,
      this.conditionNarrowings(condition, scope, truthy),
      this.conditionExpressionNarrowings(condition, scope, truthy),
      branch
    );
  }

  private conditionNarrowings(condition: Expr, scope: Scope, truthy: boolean): Map<string, AnalysisType> {
    if (condition instanceof UnaryExpression && (condition as UnaryExpression).operator === "!") {
      return this.conditionNarrowings((condition as UnaryExpression).argument, scope, !truthy);
    }
    if (condition instanceof Identifier) {
      const identifier = condition as Identifier;
      const originalType = this.resolve(identifier.name, scope, nodeStartOffset(identifier))?.type ?? UNKNOWN_TYPE;
      const narrowedType = this.truthinessNarrowedType(originalType, truthy);
      if (!narrowedType || isSameType(narrowedType, originalType)) {
        return new Map();
      }
      return this.singleNarrowing(identifier.name, narrowedType);
    }
    if (condition instanceof CallExpression) {
      const narrowed = this.narrowedTypeForPredicateCall(condition, scope, truthy);
      if (narrowed === null) return new Map();
      const expression = narrowed.expression;
      return expression instanceof Identifier ? this.singleNarrowing(expression.name, narrowed.type) : new Map();
    }
    if (!(condition instanceof BinaryExpression)) return new Map();
    const binary = condition as BinaryExpression;
    if (binary.operator === "||" && truthy) {
      return this.unionSharedNarrowings(
        this.conditionNarrowings(binary.left, scope, true),
        this.conditionNarrowings(binary.right, scope, true)
      );
    }
    if (binary.operator === "&&" && !truthy) {
      return this.unionSharedNarrowings(
        this.conditionNarrowings(binary.left, scope, false),
        this.conditionNarrowings(binary.right, scope, false)
      );
    }
    if ((binary.operator === "&&" && truthy) || (binary.operator === "||" && !truthy)) {
      return this.intersectNarrowings(
        this.conditionNarrowings(binary.left, scope, truthy),
        this.conditionNarrowings(binary.right, scope, truthy)
      );
    }
    if (binary.operator === "is" && this.isStructuralMatcherPattern(binary.right) && binary.left instanceof Identifier) {
      const identifier = binary.left as Identifier;
      const originalType = this.resolve(identifier.name, scope, nodeStartOffset(identifier))?.type ?? UNKNOWN_TYPE;
      return this.singleNarrowing(identifier.name, this.narrowedTypeForPattern(originalType, binary.right, truthy));
    }
    if (binary.operator === "in" && binary.left instanceof StringLiteral && binary.right instanceof Identifier) {
      const narrowed = this.narrowedTypeForPropertyMembership(binary, scope, truthy);
      if (narrowed) return this.singleNarrowing(binary.right.name, narrowed);
    }
    const narrowing = this.conditionNarrowingInfo(binary, scope);
    if (!(narrowing?.expression instanceof Identifier)) return new Map();
    const identifier = narrowing.expression as Identifier;
    const originalType = this.resolve(identifier.name, scope, nodeStartOffset(identifier))?.type ?? UNKNOWN_TYPE;
    const narrowedType = this.narrowedTypeForCheck(
      originalType,
      narrowing.checkedType,
      narrowing.matchesWhenTruthy ? truthy : !truthy
    );
    return narrowedType ? this.singleNarrowing(identifier.name, narrowedType) : new Map();
  }

  private nullishNarrowings(expression: Expr, scope: Scope, nullish: boolean): Map<string, AnalysisType> {
    if (!(expression instanceof Identifier)) {
      return new Map();
    }
    const identifier = expression as Identifier;
    const originalType = this.resolve(identifier.name, scope, nodeStartOffset(identifier))?.type ?? UNKNOWN_TYPE;
    const narrowedType = this.nullishNarrowedType(originalType, nullish);
    if (isSameType(narrowedType, originalType)) {
      return new Map();
    }
    return this.singleNarrowing(identifier.name, narrowedType);
  }

  private conditionNarrowingInfo(
    binary: BinaryExpression,
    scope: Scope
  ): { expression: Expr; checkedType: AnalysisType; matchesWhenTruthy: boolean } | null {
    const matchesWhenTruthy = binary.operator !== "!=" && binary.operator !== "!==";
    const checkedType = this.checkedTypeForNarrowing(binary, scope);
    if (checkedType) {
      return { expression: binary.left, checkedType, matchesWhenTruthy };
    }
    if (binary.operator !== "==" && binary.operator !== "===" && binary.operator !== "!=" && binary.operator !== "!==") {
      return null;
    }
    const leftType = this.literalArgumentType(binary.left, this.expressionTypeForNarrowing(binary.left, scope));
    if (!(leftType instanceof LiteralType) && !isNullishType(leftType)) {
      return null;
    }
    return { expression: binary.right, checkedType: leftType, matchesWhenTruthy };
  }

  private narrowedTypeForPropertyMembership(
    condition: BinaryExpression,
    scope: Scope,
    truthy: boolean
  ): AnalysisType | null {
    if (!(condition.left instanceof StringLiteral)) return null;
    const original = this.expandTypeAliases(this.expressionTypeForNarrowing(condition.right, scope));
    const propertyName = condition.left.value;
    if (!(original instanceof UnionType)) {
      if (!truthy || isUnknownType(original) || this.isBuiltinTypeNamed(original, "any") ||
        this.isBuiltinTypeNamed(original, "never") || !this.isTypeAssignable(original, builtinType("object"))) {
        return null;
      }
      const members = this.membersForType(original);
      if (members?.has(propertyName)) return null;
      return intersectionType([original, objectTypeWithProperties(new Map([[propertyName, UNKNOWN_TYPE]]))]);
    }
    const members = original.types.filter((member) => {
      const properties = this.membersForType(member);
      const property = properties?.get(propertyName);
      if (truthy) {
        const knownShape = member instanceof ArrayType || this.typeHasCompleteKnownObjectShape(member);
        return property !== undefined || !knownShape || this.typeAllowsAdditionalObjectProperties(member);
      }
      return !property || this.isTypeAssignable(builtinType("undefined"), property);
    });
    return members.length === original.types.length ? null
      : members.length > 0 ? combineTypes(members) : builtinType("never");
  }

  private checkedTypeForNarrowing(binary: BinaryExpression, scope: Scope): AnalysisType | null {
    if ((binary.operator === "instanceof" || binary.operator === "is") && binary.right instanceof Identifier) {
      return namedType(binary.right.name);
    }
    if (binary.operator === "in") {
      const range = this.expressionTypeForNarrowing(binary.right, scope);
      return range instanceof RangeType ? range.elementType : null;
    }
    if (
      (binary.operator === "==" || binary.operator === "===" || binary.operator === "!=" || binary.operator === "!==")
    ) {
      const checkedType = this.literalArgumentType(binary.right, this.expressionTypeForNarrowing(binary.right, scope));
      return checkedType instanceof LiteralType || isNullishType(checkedType) ? checkedType : null;
    }
    return null;
  }

  private narrowedTypeForCheck(originalType: AnalysisType, checkedType: AnalysisType, truthy: boolean): AnalysisType | null {
    if (truthy) {
      if (originalType instanceof UnionType) {
        return originalType.types.some((member) => this.isTypeAssignable(checkedType, member))
          ? checkedType
          : builtinType("never");
      }
      return checkedType;
    }
    if (!(originalType instanceof UnionType)) return null;
    const remaining = originalType.types.map((member): AnalysisType => {
      if (member instanceof UnionType) {
        return this.narrowedTypeForCheck(member, checkedType, false) ?? member;
      }
      return this.isTypeAssignable(member, checkedType) ? builtinType("never") : member;
    });
    return this.combineReachableTypes(remaining);
  }

  private isStructuralMatcherPattern(pattern: Expr): boolean {
    return (pattern instanceof BinaryExpression && (pattern.matcherCombinator === true || pattern.matcherRelational === true)) ||
      pattern instanceof ObjectLiteral ||
      pattern instanceof ArrayLiteral ||
      pattern instanceof RegExpLiteral ||
      pattern instanceof MatcherBindingPattern ||
      (pattern instanceof Identifier && primitiveMatcherKind(pattern.name) !== null) ||
      pattern.kind === NodeKind.IntLiteral ||
      pattern.kind === NodeKind.CharacterLiteral ||
      pattern.kind === NodeKind.FloatLiteral ||
      pattern.kind === NodeKind.BigIntLiteral ||
      pattern.kind === NodeKind.LongLiteral ||
      pattern.kind === NodeKind.StringLiteral ||
      pattern.kind === NodeKind.BooleanLiteral ||
      pattern.kind === NodeKind.NullLiteral ||
      pattern.kind === NodeKind.UndefinedLiteral;
  }

  private visitMatcherPattern(pattern: Expr, scope: Scope): void {
    if (pattern instanceof MatcherBindingPattern) return;
    if (pattern instanceof Identifier && primitiveMatcherKind(pattern.name) !== null) return;
    if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
      this.visitMatcherPattern(pattern.right, scope);
      return;
    }
    if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
      this.visitMatcherPattern(pattern.left, scope);
      this.visitMatcherPattern(pattern.right, scope);
      return;
    }
    if (pattern instanceof ObjectLiteral) {
      for (const property of pattern.properties) {
        if (property instanceof ObjectSpreadProperty) {
          this.issues.push({ message: "Object rest patterns are not supported yet", node: property });
          continue;
        }
        const objectProperty = property as ObjectProperty;
        if (objectProperty.computed) {
          this.visitExpression(objectProperty.key, scope);
          this.issues.push({ message: "Computed object keys are not supported in matcher patterns yet", node: objectProperty.key });
        }
        if (!objectProperty.shorthand) {
          this.visitMatcherPattern(objectProperty.value, scope);
        }
      }
      return;
    }
    if (pattern instanceof ArrayLiteral) {
      for (const element of pattern.elements) {
        if (element instanceof ArrayHole) continue;
        if (element instanceof SpreadExpression) {
          if (element.matcherWildcard === true) continue;
          this.issues.push({
            message: "Array rest bindings are not supported; use a standalone '...' wildcard",
            node: element
          });
          continue;
        }
        this.visitMatcherPattern(element, scope);
      }
      return;
    }
    if (pattern instanceof RegExpLiteral) {
      if (pattern.flags !== "" && pattern.flags !== "g" && pattern.flags !== "i" &&
        pattern.flags !== "gi" && pattern.flags !== "ig") {
        this.issues.push({
          message: "Regular-expression matcher patterns only support the portable 'g' and 'i' flags",
          node: pattern
        });
      }
    }
    this.visitExpression(pattern, scope);
  }

  private matcherPatternType(pattern: Expr): AnalysisType {
    if (pattern instanceof MatcherBindingPattern) {
      return this.typeFromAnnotationLoose(pattern.typeAnnotation) ?? UNKNOWN_TYPE;
    }
    if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
      const comparedType = this.matcherPatternType(pattern.right);
      if (comparedType instanceof LiteralType) {
        return builtinType(comparedType.base === "number" ? "number" : comparedType.base);
      }
      return comparedType;
    }
    if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
      const types = [this.matcherPatternType(pattern.left), this.matcherPatternType(pattern.right)];
      return pattern.operator === "&&" ? intersectionType(types) : unionType(types);
    }
    switch (pattern.kind) {
      case NodeKind.IntLiteral:
      case NodeKind.CharacterLiteral:
        return literalType("number", (pattern as IntLiteral | CharacterLiteral).value);
      case NodeKind.FloatLiteral:
        return literalType("number", (pattern as FloatLiteral).value);
      case NodeKind.StringLiteral:
        return literalType("string", (pattern as StringLiteral).value);
      case NodeKind.RegExpLiteral:
        return builtinType("string");
      case NodeKind.BooleanLiteral:
        return literalType("boolean", (pattern as BooleanLiteral).value);
      case NodeKind.BigIntLiteral:
        return builtinType("bigint");
      case NodeKind.LongLiteral:
        return builtinType("long");
      case NodeKind.NullLiteral:
        return builtinType("null");
      case NodeKind.UndefinedLiteral:
        return builtinType("undefined");
      case NodeKind.Identifier:
        return primitiveMatcherKind((pattern as Identifier).name) !== null
          ? builtinType((pattern as Identifier).name as BuiltinTypeName)
          : namedType((pattern as Identifier).name);
      case NodeKind.ObjectLiteral: {
        const properties = new Map<string, AnalysisType>();
        for (const property of (pattern as ObjectLiteral).properties) {
          if (!(property instanceof ObjectProperty)) continue;
          const name = this.staticObjectPropertyName(property);
          if (!name) continue;
          properties.set(name, property.shorthand ? UNKNOWN_TYPE : this.matcherPatternType(property.value));
        }
        return objectTypeWithProperties(properties);
      }
      case NodeKind.ArrayLiteral: {
        const arrayPattern = pattern as ArrayLiteral;
        if (arrayPattern.elements.some((element) =>
          element instanceof SpreadExpression && element.matcherWildcard === true
        )) {
          return arrayType(UNKNOWN_TYPE);
        }
        return tupleType(arrayPattern.elements.map((element) =>
          element instanceof ArrayHole || element instanceof SpreadExpression
            ? UNKNOWN_TYPE
            : this.matcherPatternType(element)
        ));
      }
      default:
        return UNKNOWN_TYPE;
    }
  }

  private matcherPatternPossibility(
    type: AnalysisType,
    pattern: Expr
  ): "always" | "maybe" | "never" {
    if (pattern instanceof MatcherBindingPattern) {
      if (!pattern.typeAnnotation) return "always";
      const matcherType = this.matcherPatternType(pattern);
      if (this.isTypeAssignable(type, matcherType)) return "always";
      return this.isTypeAssignable(matcherType, type) ? "maybe" : "never";
    }
    if (pattern instanceof BinaryExpression && pattern.matcherRelational === true) {
      const comparedType = this.matcherPatternType(pattern.right);
      if (type instanceof LiteralType && comparedType instanceof LiteralType && type.base === comparedType.base) {
        const left = type.value;
        const right = comparedType.value;
        const order = left === right ? 0
          : typeof left === "string" && typeof right === "string" ? (left < right ? -1 : 1)
            : Number(left) - Number(right);
        const matches = pattern.operator === "<" ? order < 0
          : pattern.operator === ">" ? order > 0
            : pattern.operator === "<=" ? order <= 0
              : order >= 0;
        return matches ? "always" : "never";
      }
      const patternType = this.matcherPatternType(pattern);
      if (this.isTypeAssignable(type, patternType) || this.isTypeAssignable(patternType, type)) return "maybe";
      return "never";
    }
    if (pattern instanceof BinaryExpression && pattern.matcherCombinator === true) {
      const left = this.matcherPatternPossibility(type, pattern.left);
      const right = this.matcherPatternPossibility(type, pattern.right);
      if (pattern.operator === "&&") {
        if (left === "never" || right === "never") return "never";
        return left === "always" && right === "always" ? "always" : "maybe";
      }
      if (left === "always" || right === "always") return "always";
      return left === "never" && right === "never" ? "never" : "maybe";
    }
    if (type instanceof UnionType) {
      const possibilities = type.types.map((member) => this.matcherPatternPossibility(member, pattern));
      if (possibilities.every((possibility) => possibility === "always")) return "always";
      if (possibilities.every((possibility) => possibility === "never")) return "never";
      return "maybe";
    }
    if (isUnknownType(type) || (type instanceof BuiltinType && (type.name === "any" || type.name === "unknown"))) {
      return "maybe";
    }
    if (pattern instanceof RegExpLiteral) {
      if (type instanceof LiteralType) {
        if (type.base !== "string") return "never";
        try {
          return new RegExp(pattern.pattern, pattern.flags).test(String(type.value)) ? "always" : "never";
        } catch {
          return "maybe";
        }
      }
      const stringType = builtinType("string");
      return this.isTypeAssignable(type, stringType) || this.isTypeAssignable(stringType, type)
        ? "maybe"
        : "never";
    }
    if (pattern instanceof ObjectLiteral) {
      if (!(type instanceof ObjectType)) {
        return type instanceof NamedType || (type instanceof BuiltinType && type.name === "object") ? "maybe" : "never";
      }
      let result: "always" | "maybe" = "always";
      for (const property of pattern.properties) {
        if (!(property instanceof ObjectProperty)) return "maybe";
        const name = this.staticObjectPropertyName(property);
        if (!name) return "maybe";
        const propertyType = type.properties.get(name);
        if (!propertyType) return "never";
        if (property.shorthand) continue;
        const possibility = this.matcherPatternPossibility(propertyType, property.value);
        if (possibility === "never") return "never";
        if (possibility === "maybe") result = "maybe";
      }
      return result;
    }
    if (pattern instanceof ArrayLiteral) {
      const wildcardIndex = pattern.elements.findIndex((element) =>
        element instanceof SpreadExpression && element.matcherWildcard === true
      );
      const minimumLength = pattern.elements.length - (wildcardIndex >= 0 ? 1 : 0);
      if (type instanceof TupleType) {
        if (wildcardIndex >= 0
          ? type.elements.length < minimumLength
          : type.elements.length !== pattern.elements.length) return "never";
        let result: "always" | "maybe" = "always";
        for (let index = 0; index < pattern.elements.length; index += 1) {
          const element = pattern.elements[index]!;
          if (element instanceof ArrayHole) continue;
          if (element instanceof SpreadExpression) {
            if (element.matcherWildcard === true) continue;
            return "maybe";
          }
          const tupleIndex = wildcardIndex >= 0 && index > wildcardIndex
            ? type.elements.length - (pattern.elements.length - index)
            : index;
          const possibility = this.matcherPatternPossibility(type.elements[tupleIndex]!, element);
          if (possibility === "never") return "never";
          if (possibility === "maybe") result = "maybe";
        }
        return result;
      }
      if (type instanceof ArrayType) {
        for (const element of pattern.elements) {
          if (element instanceof ArrayHole || element instanceof SpreadExpression) continue;
          if (this.matcherPatternPossibility(type.elementType, element) === "never") return "never";
        }
        return "maybe";
      }
      return "never";
    }
    const matcherType = this.matcherPatternType(pattern);
    if (type instanceof LiteralType && matcherType instanceof LiteralType) {
      return isSameType(type, matcherType) ? "always" : "never";
    }
    if (pattern instanceof Identifier) {
      if (this.isTypeAssignable(type, matcherType)) return "always";
      return this.isTypeAssignable(matcherType, type) ? "maybe" : "never";
    }
    return this.isTypeAssignable(matcherType, type) ? "maybe" : "never";
  }

  private narrowedTypeForPattern(originalType: AnalysisType, pattern: Expr, truthy: boolean): AnalysisType {
    if (originalType instanceof UnionType) {
      const remaining = originalType.types.filter((member) => {
        const possibility = this.matcherPatternPossibility(member, pattern);
        return truthy ? possibility !== "never" : possibility !== "always";
      });
      if (remaining.length === 0) return builtinType("never");
      return remaining.length === 1 ? remaining[0]! : unionType(remaining);
    }
    const possibility = this.matcherPatternPossibility(originalType, pattern);
    if ((truthy && possibility === "never") || (!truthy && possibility === "always")) {
      return builtinType("never");
    }
    if (
      truthy &&
      (isUnknownType(originalType) || (originalType instanceof BuiltinType && (originalType.name === "any" || originalType.name === "unknown")))
    ) {
      return this.matcherPatternType(pattern);
    }
    return originalType;
  }

  private singleNarrowing(name: string, type: AnalysisType): Map<string, AnalysisType> {
    const result = new Map<string, AnalysisType>();
    result.set(name, type);
    return result;
  }

  private unionSharedNarrowings(
    left: Map<string, AnalysisType>,
    right: Map<string, AnalysisType>
  ): Map<string, AnalysisType> {
    const result = new Map<string, AnalysisType>();
    for (const [key, leftType] of left) {
      const rightType = right.get(key);
      if (rightType) {
        result.set(key, unionType([leftType, rightType]));
      }
    }
    return result;
  }

  private intersectNarrowings(
    left: Map<string, AnalysisType>,
    right: Map<string, AnalysisType>
  ): Map<string, AnalysisType> {
    const result = new Map(left);
    for (const [key, rightType] of right) {
      const leftType = result.get(key);
      result.set(key, leftType ? this.intersectNarrowedTypes(leftType, rightType) : rightType);
    }
    return result;
  }

  private intersectNarrowedTypes(left: AnalysisType, right: AnalysisType): AnalysisType {
    if (this.isTypeAssignable(left, right)) return left;
    if (this.isTypeAssignable(right, left)) return right;
    if (left instanceof UnionType) {
      return this.combineReachableTypes(left.types.map((member): AnalysisType => this.intersectNarrowedTypes(member, right)));
    }
    if (right instanceof UnionType) {
      return this.combineReachableTypes(right.types.map((member): AnalysisType => this.intersectNarrowedTypes(left, member)));
    }
    return builtinType("never");
  }

  private conditionExpressionNarrowings(condition: Expr, scope: Scope, truthy: boolean): Map<string, AnalysisType> {
    if (condition instanceof UnaryExpression && (condition as UnaryExpression).operator === "!") {
      return this.conditionExpressionNarrowings((condition as UnaryExpression).argument, scope, !truthy);
    }
    if (condition instanceof CallExpression) {
      const narrowed = this.narrowedTypeForPredicateCall(condition, scope, truthy);
      if (narrowed) {
        return this.expressionNarrowingWithOptionalReceivers(narrowed.expression, scope, narrowed.type);
      }
    }
    if (condition instanceof BinaryExpression) {
      const binary = condition as BinaryExpression;
      if (binary.operator === "||" && truthy) {
        return this.unionSharedNarrowings(
          this.conditionExpressionNarrowings(binary.left, scope, true),
          this.conditionExpressionNarrowings(binary.right, scope, true)
        );
      }
      if (binary.operator === "&&" && !truthy) {
        return this.unionSharedNarrowings(
          this.conditionExpressionNarrowings(binary.left, scope, false),
          this.conditionExpressionNarrowings(binary.right, scope, false)
        );
      }
      if ((binary.operator === "&&" && truthy) || (binary.operator === "||" && !truthy)) {
        return this.intersectNarrowings(
          this.conditionExpressionNarrowings(binary.left, scope, truthy),
          this.conditionExpressionNarrowings(binary.right, scope, truthy)
        );
      }
      if (binary.operator === "is" && this.isStructuralMatcherPattern(binary.right)) {
        const originalType = this.expressionTypeForNarrowing(binary.left, scope);
        const narrowedType = this.narrowedTypeForPattern(originalType, binary.right, truthy);
        return this.expressionNarrowingWithOptionalReceivers(binary.left, scope, narrowedType);
      }
      if (binary.operator === "in" && binary.left instanceof StringLiteral) {
        const narrowed = this.narrowedTypeForPropertyMembership(binary, scope, truthy);
        if (narrowed) return this.expressionNarrowingWithOptionalReceivers(binary.right, scope, narrowed);
      }
      const comparison = binary.operator === "===" || binary.operator === "!==" ||
        binary.operator === "==" || binary.operator === "!=";
      const receivers = comparison ? this.optionalComparisonReceiverNarrowings(binary, scope, truthy) : new Map<string, AnalysisType>();
      if (comparison) {
        const check = this.primitiveTypeofCheck(binary.left, binary.right)
          ?? this.primitiveTypeofCheck(binary.right, binary.left);
        if (check) {
          const matches = truthy === (binary.operator === "===" || binary.operator === "==");
          const original = this.expandTypeAliases(this.expressionTypeForNarrowing(check.expression, scope));
          const members = original instanceof UnionType ? original.types : [original];
          const checked: AnalysisType = check.name === "object"
            ? unionType([builtinType("object"), builtinType("null")])
            : builtinType(check.name);
          const narrowed: AnalysisType[] = [];
          for (const member of members) {
            const unknown = isUnknownType(member) ||
              (member instanceof BuiltinType && (member.name === "any" || member.name === "unknown"));
            if (check.name === "object") {
              if (unknown) {
                narrowed.push(matches ? checked : member);
              } else {
                const callable = member instanceof FunctionType ||
                  (member instanceof NamedType && this.callableTypeFrom(member) !== null);
                const object = !callable && this.isTypeAssignable(member, checked);
                const broadObject = member instanceof BuiltinType && member.name === "object";
                if (matches ? object : !object || broadObject) narrowed.push(member);
              }
              continue;
            }
            if (!unknown && this.isTypeAssignable(member, checked)) {
              if (matches) narrowed.push(member);
            } else if (matches) {
              if (unknown || this.isTypeAssignable(checked, member)) narrowed.push(checked);
            } else {
              narrowed.push(member);
            }
          }
          return this.expressionNarrowingWithOptionalReceivers(
            check.expression, scope, narrowed.length > 0 ? combineTypes(narrowed) : builtinType("never")
          );
        }
      }
      const narrowing = this.conditionNarrowingInfo(binary, scope);
      if (!narrowing) return receivers;
      const originalType = this.expressionTypeForNarrowing(narrowing.expression, scope);
      const narrowedType = this.narrowedTypeForCheck(
        originalType,
        narrowing.checkedType,
        narrowing.matchesWhenTruthy ? truthy : !truthy
      );
      if (!narrowedType) return receivers;
      if (comparison) {
        const strict = binary.operator === "===" || binary.operator === "!==";
        const matched = narrowing.matchesWhenTruthy === truthy;
        const stableKey = this.stableExpressionKey(narrowing.expression, strict && matched && !isNullishType(narrowing.checkedType));
        if (stableKey) receivers.set(stableKey, narrowedType);
        return receivers;
      }
      return this.expressionNarrowingWithOptionalReceivers(narrowing.expression, scope, narrowedType);
    }

    const originalType = this.expressionTypeForNarrowing(condition, scope);
    const narrowedType = this.truthinessNarrowedType(originalType, truthy);
    if (!narrowedType || isSameType(narrowedType, originalType)) {
      return new Map();
    }
    return this.expressionNarrowingWithOptionalReceivers(condition, scope, narrowedType);
  }

  private primitiveTypeofCheck(expression: Expr, value: Expr): { expression: Expr; name: BuiltinTypeName } | null {
    if (!(expression instanceof UnaryExpression) || expression.operator !== "typeof" || !(value instanceof StringLiteral)) {
      return null;
    }
    switch (value.value) {
      case "string":
      case "number":
      case "bigint":
      case "boolean":
      case "symbol":
      case "undefined":
      case "object":
        return { expression: expression.argument, name: value.value };
      default:
        return null;
    }
  }

  private optionalComparisonReceiverNarrowings(
    condition: BinaryExpression,
    scope: Scope,
    truthy: boolean
  ): Map<string, AnalysisType> {
    const strict = condition.operator === "===" || condition.operator === "!==";
    const equal = truthy === (condition.operator === "===" || condition.operator === "==");
    const result = new Map<string, AnalysisType>();
    const include = (expression: Expr, other: Expr): void => {
      const receivers = this.optionalChainReceiverNarrowings(expression, scope);
      if (!receivers.size) return;
      const type = this.expandTypeAliases(this.expressionTypeForNarrowing(other, scope));
      const undefinedType = builtinType("undefined");
      const nullType = builtinType("null");
      const couldEqualUndefined = this.isTypeAssignable(undefinedType, type) ||
        (!strict && this.isTypeAssignable(nullType, type));
      const mustEqualUndefined = isSameType(type, undefinedType) ||
        (!strict && isSameType(type, nullType));
      if (equal ? !couldEqualUndefined : mustEqualUndefined) {
        for (const [key, narrowed] of receivers) result.set(key, narrowed);
      }
    };
    include(condition.left, condition.right);
    include(condition.right, condition.left);
    return result;
  }

  private expressionNarrowingWithOptionalReceivers(
    expression: Expr,
    scope: Scope,
    narrowedType: AnalysisType
  ): Map<string, AnalysisType> {
    const result = new Map<string, AnalysisType>();
    const excludesNullish = !this.typeIncludesNullish(narrowedType);
    const stableKey = this.stableExpressionKey(expression, excludesNullish);
    if (stableKey) {
      result.set(stableKey, narrowedType);
    }
    if (excludesNullish) {
      for (const [key, type] of this.optionalChainReceiverNarrowings(expression, scope)) {
        result.set(key, type);
      }
    }
    return result;
  }

  private typeIncludesNullish(type: AnalysisType): boolean {
    const expanded = type instanceof NamedType ? this.expandTypeAliases(type) : type;
    return isNullishType(expanded) || hasNullishUnionMember(expanded);
  }

  private optionalChainReceiverNarrowings(expression: Expr, scope: Scope): Map<string, AnalysisType> {
    const result = new Map<string, AnalysisType>();
    const visit = (current: Expr): void => {
      let receiver: Expr | null = null;
      if (current instanceof MemberExpression) {
        const member = current as MemberExpression;
        if (member.optional === true) {
          receiver = member.object;
        }
        visit(member.object);
      } else if (current instanceof CallExpression) {
        const call = current as CallExpression;
        if (call.optional === true) {
          receiver = call.callee;
        }
        visit(call.callee);
      } else if (current instanceof NonNullExpression) {
        visit((current as NonNullExpression).expression);
      } else if (current instanceof AsExpression) {
        visit((current as AsExpression).expression);
      } else if (current instanceof SatisfiesExpression) {
        visit((current as SatisfiesExpression).expression);
      }
      if (!receiver) {
        return;
      }
      const stableKey = this.stableExpressionKey(receiver, true);
      if (!stableKey) {
        return;
      }
      const originalType = this.expressionTypeForNarrowing(receiver, scope);
      const narrowedReceiverType = this.nullishNarrowedType(originalType, false);
      if (!isSameType(narrowedReceiverType, originalType)) {
        result.set(stableKey, narrowedReceiverType);
      }
    };
    visit(expression);
    return result;
  }

  private nullishExpressionNarrowings(
    expression: Expr,
    scope: Scope,
    nullish: boolean
  ): Map<string, AnalysisType> {
    const stableKey = this.stableExpressionKey(expression);
    if (!stableKey) {
      return new Map();
    }
    const originalType = this.expressionTypeForNarrowing(expression, scope);
    const narrowedType = this.nullishNarrowedType(originalType, nullish);
    if (isSameType(narrowedType, originalType)) {
      return new Map();
    }
    return this.singleNarrowing(stableKey, narrowedType);
  }

  private expressionTypeForNarrowing(expression: Expr, scope: Scope): AnalysisType {
    const cached = this.expressionTypes.get(expression);
    if (cached) {
      return cached;
    }
    return this.visitExpression(expression, scope);
  }

  private truthinessNarrowedType(type: AnalysisType, truthy: boolean): AnalysisType | null {
    const original = type instanceof NamedType && type.name.includes("|")
      ? this.typeFromTypeNameLoose(type.name)
      : type;
    const narrowedType = this.narrowTypeByTruthiness(original, truthy);
    return isSameType(narrowedType, original) ? null : narrowedType;
  }

  private narrowTypeByTruthiness(type: AnalysisType, truthy: boolean): AnalysisType {
    if (type instanceof UnionType) {
      return this.combineReachableTypes(
        type.types.map((member) => this.narrowTypeByTruthiness(member, truthy))
      );
    }

    const possibilities = this.truthinessPossibilities(type);
    if (!(truthy ? possibilities.truthy : possibilities.falsy)) {
      return builtinType("never");
    }
    if (truthy) {
      if (type instanceof BuiltinType && type.name === "boolean") {
        return literalType("boolean", true);
      }
      return type;
    }
    if (type instanceof BuiltinType) {
      if (type.name === "boolean") return literalType("boolean", false);
      if (type.name === "string") return literalType("string", "");
      if (type.name === "int") return literalType("number", 0);
    }
    return type;
  }

  private truthinessPossibilities(type: AnalysisType): { truthy: boolean; falsy: boolean } {
    if (type instanceof UnionType) {
      let truthy = false;
      let falsy = false;
      for (const member of type.types) {
        const possibilities = this.truthinessPossibilities(member);
        truthy ||= possibilities.truthy;
        falsy ||= possibilities.falsy;
      }
      return { truthy, falsy };
    }
    if (type instanceof IntersectionType) {
      let truthy = true;
      let falsy = true;
      for (const member of type.types) {
        const possibilities = this.truthinessPossibilities(member);
        truthy &&= possibilities.truthy;
        falsy &&= possibilities.falsy;
      }
      return { truthy, falsy };
    }
    if (type instanceof LiteralType) {
      return { truthy: Boolean(type.value), falsy: !type.value };
    }
    if (type instanceof UnknownType) {
      return { truthy: true, falsy: true };
    }
    if (type instanceof BuiltinType) {
      switch (type.name) {
        case "never":
          return { truthy: false, falsy: false };
        case "null":
        case "undefined":
        case "void":
          return { truthy: false, falsy: true };
        case "object":
        case "symbol":
          return { truthy: true, falsy: false };
        default:
          return { truthy: true, falsy: true };
      }
    }
    if (type instanceof NamedType && this.isActiveTypeParameter(type.name)) {
      return { truthy: true, falsy: true };
    }
    return { truthy: true, falsy: false };
  }

  private nullishNarrowedType(type: AnalysisType, nullish: boolean): AnalysisType {
    if (type instanceof UnionType) {
      return this.combineReachableTypes(
        type.types.map((member) => this.nullishNarrowedType(member, nullish))
      );
    }
    if (type instanceof UnknownType ||
      (type instanceof BuiltinType && (type.name === "unknown" || type.name === "any"))) {
      return type;
    }
    const memberIsNullish = isNullishType(type);
    return memberIsNullish === nullish ? type : builtinType("never");
  }

  private combineReachableTypes(types: AnalysisType[]): AnalysisType {
    const flattened: AnalysisType[] = [];
    const pending: AnalysisType[] = [...types].reverse();
    while (pending.length > 0) {
      const type = pending.pop()!;
      if (type instanceof UnionType) {
        for (let index = type.types.length - 1; index >= 0; index -= 1) {
          pending.push(type.types[index]!);
        }
        continue;
      }
      if (type instanceof BuiltinType && type.name === "never") {
        continue;
      }
      flattened.push(type);
    }
    if (flattened.length === 0) {
      return builtinType("never");
    }
    const anyType = flattened.find(
      (type) => type instanceof BuiltinType && type.name === "any"
    );
    if (anyType) return anyType;
    const unknownType = flattened.find(
      (type) => type instanceof UnknownType ||
        (type instanceof BuiltinType && type.name === "unknown")
    );
    if (unknownType) return unknownType;

    const result: AnalysisType[] = [];
    for (const candidate of flattened) {
      if (result.some((existing) => this.isTypeAssignable(candidate, existing))) {
        continue;
      }
      for (let index = result.length - 1; index >= 0; index -= 1) {
        if (this.isTypeAssignable(result[index]!, candidate)) {
          result.splice(index, 1);
        }
      }
      result.push(candidate);
    }
    return combineTypes(result);
  }

  private stableExpressionKey(expression: Expr, allowOptional = false): string | null {
    switch (expression.kind) {
      case NodeKind.Identifier:
        return (expression as Identifier).name;
      case NodeKind.MemberExpression: {
        const member = expression as MemberExpression;
        if (!allowOptional && member.optional === true || member.computed) {
          return null;
        }
        const objectKey = this.stableExpressionKey(member.object, allowOptional);
        if (!objectKey) {
          return null;
        }
        if (member.property instanceof Identifier) {
          return `${objectKey}.${(member.property as Identifier).name}`;
        }
        if (member.property instanceof StringLiteral) {
          return `${objectKey}.${(member.property as StringLiteral).value}`;
        }
        if (member.property instanceof IntLiteral || member.property instanceof CharacterLiteral || member.property instanceof FloatLiteral) {
          return `${objectKey}.${String(member.property.value)}`;
        }
        return null;
      }
      case NodeKind.NonNullExpression:
        return this.stableExpressionKey((expression as NonNullExpression).expression, allowOptional);
      case NodeKind.AsExpression:
        return this.stableExpressionKey((expression as AsExpression).expression, allowOptional);
      case NodeKind.SatisfiesExpression:
        return this.stableExpressionKey((expression as SatisfiesExpression).expression, allowOptional);
      default:
        return null;
    }
  }

  private narrowedExpressionType(scope: Scope, expression: Expr): AnalysisType | null {
    const stableKey = this.stableExpressionKey(expression);
    if (!stableKey) {
      return null;
    }
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      const narrowed = current.narrowedExpressionTypes?.get(stableKey);
      if (narrowed) {
        return narrowed;
      }
    }
    return null;
  }

  private narrowedDiscriminatedObjectUnionType(
    scope: Scope,
    expression: Expr,
    type: AnalysisType
  ): AnalysisType | null {
    const expandedType = type instanceof NamedType ? this.expandTypeAliases(type) : type;
    if (!(expandedType instanceof UnionType)) {
      return null;
    }
    const objectKey = this.stableExpressionKey(expression);
    if (!objectKey) {
      return null;
    }
    const prefix = `${objectKey}.`;
    for (let current: Scope | undefined = scope; current; current = current.parent) {
      const narrowedExpressionTypes = current.narrowedExpressionTypes;
      if (!narrowedExpressionTypes) {
        continue;
      }
      for (const [key, narrowedType] of narrowedExpressionTypes) {
        if (!key.startsWith(prefix)) {
          continue;
        }
        const propertyName = key.slice(prefix.length);
        if (!propertyName || propertyName.includes(".")) {
          continue;
        }
        const matchingMembers: AnalysisType[] = [];
        let hasInvalidDiscriminant = false;
        for (const member of expandedType.types) {
          const propertyType = this.objectLikePropertyEntries(member)?.get(propertyName);
          if (!propertyType || !this.isLiteralDiscriminantType(propertyType)) {
            hasInvalidDiscriminant = true;
            break;
          }
          if (this.isTypeAssignable(narrowedType, propertyType)) {
            matchingMembers.push(member);
          }
        }
        if (hasInvalidDiscriminant) {
          continue;
        }
        if (matchingMembers.length > 0) {
          return matchingMembers.length === 1 ? matchingMembers[0]! : unionType(matchingMembers);
        }
      }
    }
    return null;
  }

  private isLiteralDiscriminantType(type: AnalysisType): boolean {
    const expandedType = type instanceof NamedType ? this.expandTypeAliases(type) : type;
    if (expandedType instanceof LiteralType || isNullishType(expandedType)) {
      return true;
    }
    return expandedType instanceof UnionType
      && expandedType.types.every((member) => this.isLiteralDiscriminantType(member));
  }

  private assertionEffectForCall(
    call: CallExpression,
    calleeType: FunctionType,
    scope: Scope
  ): { narrowings: Map<string, AnalysisType>; expressionNarrowings: Map<string, AnalysisType> } | null {
    const assertion = calleeType.assertion;
    if (!assertion) {
      return null;
    }
    const targetExpression = this.callNarrowingTarget(call, calleeType, assertion.target);
    if (!targetExpression) {
      return null;
    }
    const originalType = this.expressionTypeForNarrowing(targetExpression, scope);
    const narrowedType = assertion.type
      ?? this.truthinessNarrowedType(originalType, true);
    if (!narrowedType || isSameType(narrowedType, originalType)) {
      return null;
    }

    const narrowings = new Map<string, AnalysisType>();
    const expressionNarrowings = new Map<string, AnalysisType>();
    if (targetExpression instanceof Identifier) {
      narrowings.set((targetExpression as Identifier).name, narrowedType);
    }
    const stableKey = this.stableExpressionKey(targetExpression);
    if (stableKey) {
      expressionNarrowings.set(stableKey, narrowedType);
    }
    return narrowings.size > 0 || expressionNarrowings.size > 0
      ? { narrowings, expressionNarrowings }
      : null;
  }

  private narrowedTypeForPredicateCall(
    call: CallExpression,
    scope: Scope,
    truthy: boolean
  ): { expression: Expr; type: AnalysisType } | null {
    const predicate = this.callTypePredicates.get(call);
    if (!predicate || !truthy && isOptionalChain(call)) return null;
    const original = this.expandTypeAliases(this.expressionTypeForNarrowing(predicate.expression, scope));
    const members = original instanceof UnionType ? original.types : [original];
    const asserted = predicate.type;
    const comparable = asserted instanceof ArrayType && asserted.elementType instanceof BuiltinType && asserted.elementType.name === "any"
      ? arrayType(asserted.elementType, true)
      : asserted;
    const types: AnalysisType[] = [];
    for (const member of members) {
      if (isUnknownType(member) || member instanceof BuiltinType && member.name === "any") {
        types.push(truthy ? asserted : member);
      } else if (this.isTypeAssignable(member, comparable)) {
        if (truthy) types.push(member);
      } else if (!truthy) {
        types.push(member);
      } else if (this.isTypeAssignable(asserted, member)) {
        types.push(asserted);
      }
    }
    return { expression: predicate.expression, type: types.length ? combineTypes(types) : builtinType("never") };
  }

  private callNarrowingTarget(
    call: CallExpression,
    calleeType: FunctionType,
    targetName: string
  ): Expr | null {
    if (targetName === "this") {
      return call.callee instanceof MemberExpression
        ? (call.callee as MemberExpression).object
        : null;
    }

    const parameterIndex = calleeType.parameters.findIndex((parameter) => parameter.name === targetName);
    if (parameterIndex < 0) {
      return null;
    }
    const parameter = calleeType.parameters[parameterIndex]!;
    const argument = call.args.find((candidate, index) =>
      candidate instanceof NamedArgument
        ? ((candidate as NamedArgument).name.name === targetName)
        : index === parameterIndex && !call.args.some((other) => other instanceof NamedArgument)
    );
    if (!argument) {
      return null;
    }
    return argument instanceof NamedArgument
      ? (argument as NamedArgument).value
      : parameter.rest === true && argument instanceof SpreadExpression
        ? (argument as SpreadExpression).argument
        : argument;
  }

  private visitSwitchStatement(statement: SwitchStatement, scope: Scope, flow: FlowContext): void {
    this.visitExpression(statement.discriminant, scope);
    const issueStart = this.issues.length;
    const switchIssues: AnalysisIssue[] = [];
    let sawDefaultCase = false;
    const switchScope = this.scopeFor(statement, scope);
    const switchFlow = new FlowContext(
      flow.loopDepth,
      flow.switchDepth + 1,
      flow.labels,
      flow.expectedReturnType,
      flow.inAsync,
      flow.inGenerator,
      flow.contextualVoidReturn
    );
    const discriminantKey = this.stableExpressionKey(statement.discriminant);
    const discriminantType = this.expressionTypeForNarrowing(statement.discriminant, switchScope);
    const caseTypes = statement.cases
      .map((switchCase): AnalysisType | null => switchCase.test
        ? this.literalArgumentType(switchCase.test, this.expressionTypeForNarrowing(switchCase.test, switchScope))
        : null)
      .filter((type): type is LiteralType => type instanceof LiteralType);

    for (const [index, switchCase] of statement.cases.entries()) {
      const caseScope = this.scopeFor(switchCase, switchScope);
      if (switchCase.test) {
        this.visitExpression(switchCase.test, caseScope);
      } else {
        if (sawDefaultCase) {
          switchIssues.push({
            message: "Switch statement cannot contain multiple default clauses",
            node: switchCase,
            code: ANALYSIS_ISSUE_CODES.DUPLICATE_SWITCH_DEFAULT
          });
        }
        sawDefaultCase = true;
      }
      const caseType = switchCase.test
        ? this.literalArgumentType(switchCase.test, this.expressionTypeForNarrowing(switchCase.test, caseScope))
        : this.remainingSwitchDiscriminantType(discriminantType, caseTypes);
      const narrowedCaseScope = discriminantKey && caseType
        ? this.scopeWithNarrowings(caseScope, new Map(), this.singleNarrowing(discriminantKey, caseType))
        : caseScope;
      for (const consequent of switchCase.consequent) {
        this.visitStatement(consequent, narrowedCaseScope, switchFlow);
      }
      if (
        index < statement.cases.length - 1 &&
        switchCase.consequent.length > 0 &&
        !statementListPreventsSwitchFallthrough(switchCase.consequent, this.callDoesNotReturn)
      ) {
        switchIssues.push({
          message: "Switch case falls through to the next case; add 'break', 'return', 'throw', or 'continue' to make control flow explicit",
          node: switchCase,
          code: ANALYSIS_ISSUE_CODES.SWITCH_CASE_FALLTHROUGH
        });
      }
    }
    // Preserve switch diagnostics ahead of diagnostics inside the case bodies.
    this.issues.splice(issueStart, 0, ...switchIssues);
  }

  private remainingSwitchDiscriminantType(
    discriminantType: AnalysisType,
    caseTypes: readonly LiteralType[]
  ): AnalysisType | null {
    if (!(discriminantType instanceof UnionType) || caseTypes.length === 0) {
      return null;
    }
    const remaining = discriminantType.types.filter((member) =>
      !caseTypes.some((caseType) => this.isTypeAssignable(member, caseType))
    );
    if (remaining.length === 0) {
      return null;
    }
    return remaining.length === 1 ? remaining[0]! : unionType(remaining);
  }

  private visitTryStatement(statement: TryStatement, scope: Scope, flow: FlowContext): void {
    const tryScope = this.scopeFor(statement.tryBlock, scope);
    for (const child of statement.tryBlock.body) {
      this.visitStatement(child, tryScope, flow);
    }

    if (statement.catchClause) {
      const catchScope = this.scopeFor(statement.catchClause, scope);
      const { parameter, typeAnnotation } = statement.catchClause;
      if (parameter) {
        this.visitBindingExpressions(parameter, catchScope);
        if (typeAnnotation && typeAnnotation.name !== "any" && typeAnnotation.name !== "unknown") {
          this.issues.push({ message: "Catch parameter type must be 'any' or 'unknown'", node: typeAnnotation });
        }
        if (typeAnnotation?.name === "any") {
          for (const identifier of bindingIdentifiers(parameter)) this.updateSymbolType(catchScope, identifier.name, builtinType("any"));
        }
      }
      for (const child of statement.catchClause.body.body) {
        this.visitStatement(child, catchScope, flow);
      }
    }

    if (statement.finallyBlock) {
      const finallyScope = this.scopeFor(statement.finallyBlock, scope);
      for (const child of statement.finallyBlock.body) {
        this.visitStatement(child, finallyScope, flow);
      }
    }
    if (this.tryWritesReachContinuation(statement)) {
      this.narrowAfterInitializations(statement.tryBlock.body, scope, tryScope);
    }
  }

  private visitExpression(
    expression: Expr,
    scope: Scope,
    expectedType?: AnalysisType,
    suppressAutoAwait: boolean = false
  ): AnalysisType {
    let result: AnalysisType = UNKNOWN_TYPE;
    switch (expression.kind) {
      case NodeKind.CommaExpression: {
        const comma = expression as CommaExpression;
        result = UNKNOWN_TYPE;
        for (let index = 0; index < comma.expressions.length; index += 1) {
          const childExpectedType = index === comma.expressions.length - 1 ? expectedType : undefined;
          result = this.visitExpression(comma.expressions[index]!, scope, childExpectedType);
        }
        break;
      }
      case NodeKind.BinaryExpression: {
        const binary = expression as BinaryExpression;
        const leftType = this.visitExpression(binary.left, scope);
        if (binary.operator === "|>") {
          const outer = this.pipeTopic;
          this.pipeTopic = leftType;
          try {
            result = this.visitExpression(binary.right, scope, expectedType, suppressAutoAwait);
          } finally {
            this.pipeTopic = outer;
          }
          break;
        }
        if (binary.operator === "is" && this.isStructuralMatcherPattern(binary.right)) {
          this.visitMatcherPattern(binary.right, scope);
          result = builtinType("boolean");
          break;
        }
        if (binary.operator === "is" && binary.right instanceof Identifier) {
          const identifier = binary.right as Identifier;
          const symbol = this.resolve(identifier.name, scope, nodeStartOffset(identifier));
          const rightType = this.visitExpression(identifier, scope);
          const namedClass = rightType instanceof NamedType && (
            this.classStatementsByName.has(rightType.name) ||
            this.classStatementsByName.has(parseTypeNameShape(rightType.name).baseName)
          );
          const nominalConstructor = this.classStatementsByName.has(identifier.name) ||
            namedClass ||
            rightType instanceof FunctionType;
          if (symbol && !nominalConstructor) {
            this.issues.push({
              message: "The right side of 'is' must be a class name or built-in matcher pattern",
              node: binary.right
            });
          }
          result = builtinType("boolean");
          break;
        }
        if (binary.operator === "is" && !(binary.right instanceof Identifier)) {
          this.visitExpression(binary.right, scope);
          this.issues.push({
            message: "The right side of 'is' must be a class name or built-in matcher pattern",
            node: binary.right
          });
          result = builtinType("boolean");
          break;
        }
        const rightExpectedType =
          (binary.operator === "||" || binary.operator === "&&" || binary.operator === "??") && expectedType
            ? expectedType
            : binary.operator === "??" && !isUnknownType(leftType)
              ? removeNullishFromType(leftType)
              : undefined;
        let rightScope = scope;
        if (binary.operator === "&&") {
          rightScope = this.scopeWithNarrowings(
            scope,
            this.conditionNarrowings(binary.left, scope, true),
            this.conditionExpressionNarrowings(binary.left, scope, true)
          );
        } else if (binary.operator === "||") {
          rightScope = this.scopeWithNarrowings(
            scope,
            this.conditionNarrowings(binary.left, scope, false),
            this.conditionExpressionNarrowings(binary.left, scope, false)
          );
        } else if (binary.operator === "??") {
          rightScope = this.scopeWithNarrowings(
            scope,
            this.nullishNarrowings(binary.left, scope, true),
            this.nullishExpressionNarrowings(binary.left, scope, true)
          );
        }
        const rightType = this.visitExpression(binary.right, rightScope, rightExpectedType);
        const overload = this.resolveOperatorOverload(binary.operator, leftType, rightType, scope);
        if (overload) {
          this.operatorResolutions.push(new OperatorResolution(binary, overload.symbol));
          result = overload.type;
        } else {
          const derivedOverload = this.resolveDerivedComparisonOverload(binary.operator, leftType, rightType, scope);
          if (derivedOverload) {
            this.operatorResolutions.push(new OperatorResolution(binary, derivedOverload.symbol));
          }
          result = this.inferBinaryType(binary.operator, leftType, rightType);
          if (this.shouldReportUndefinedOperator(binary.operator, leftType, rightType, result)) {
            this.issues.push({
              message: `Operator '${binary.operator}' is not defined for types '${typeToDiagnosticLabel(leftType)}' and '${typeToDiagnosticLabel(rightType)}'`,
              node: this.operatorDiagnosticNode(binary),
              code: ANALYSIS_ISSUE_CODES.OPERATOR_NOT_DEFINED
            });
          } else if (this.shouldReportUndefinedComparison(binary.operator, leftType, rightType, scope)) {
            this.reportMissingOperatorOverload(
              binary.operator,
              this.operatorDiagnosticNode(binary),
              leftType,
              [rightType]
            );
          }
        }
        break;
      }
      case NodeKind.RangeExpression: {
        const range = expression as RangeExpression;
        const startType = this.visitExpression(range.start, scope);
        const endType = this.visitExpression(range.end, scope);
        result = rangeType(isIntType(startType) && isIntType(endType)
          ? builtinType("int")
          : builtinType("number"));
        break;
      }
      case NodeKind.ChainExpression: {
        const chain = expression as ChainExpression;
        result = this.visitExpression(chain.receiver, scope, expectedType);
        for (const operation of chain.operations) {
          this.visitExpression(operation, scope);
        }
        break;
      }
      case NodeKind.AssignmentExpression: {
        const assignment = expression as AssignmentExpression;
        if (assignment.operator === "=" && (assignment.left instanceof ArrayLiteral || assignment.left instanceof ObjectLiteral)) {
          result = this.visitExpression(assignment.right, scope, expectedType);
          this.visitDestructuringWrite(assignment.left, result, scope);
          break;
        }
        if (!this.isAssignmentTargetExpression(assignment.left)) {
          this.issues.push({
            message: "Invalid assignment target: left side must be an identifier or member access",
            node: assignment.left
          });
        }
        if (assignment.operator === "=" && assignment.left instanceof MemberExpression) {
          this.pureWriteTargetNodes.add(assignment.left);
        }
        const resolvedLeftType = this.visitExpression(assignment.left, scope);
        const readonlyTarget = this.validateTypes
          && this.validateReadonlyAssignmentTarget(assignment.left, scope);
        const leftType = assignment.left instanceof Identifier &&
          (assignment.operator === "=" || resolvedLeftType instanceof LiteralType)
          ? this.declaredIdentifierAssignmentType(assignment.left, scope) ?? resolvedLeftType
          : resolvedLeftType;
        const rightType = this.visitExpression(assignment.right, scope, leftType);
        const compoundOperator = compoundAssignmentBinaryOperator(assignment.operator);
        const compoundOverload = compoundOperator
          ? this.resolveOperatorOverload(compoundOperator, leftType, rightType, scope)
          : null;
        if (compoundOverload) {
          const symbol: AnalysisSymbol = compoundOverload.symbol;
          this.operatorResolutions.push(new OperatorResolution(assignment, symbol));
        }
        const indexSetterOverload = assignment.operator === "="
          ? this.resolveIndexSetterOperatorOverload(assignment.left, rightType, scope)
          : null;
        if (indexSetterOverload) {
          const symbol: AnalysisSymbol = indexSetterOverload.symbol;
          this.operatorResolutions.push(new OperatorResolution(assignment, symbol));
        }
        const hasIndexSetterCandidates = assignment.operator === "=" &&
          this.hasIndexOperatorCandidates(assignment.left, "[]=");
        if (!indexSetterOverload && hasIndexSetterCandidates && assignment.left instanceof MemberExpression) {
          const member = assignment.left as MemberExpression;
          const rawObjectType = this.expressionTypes.get(member.object as unknown as Node) ?? UNKNOWN_TYPE;
          const objectType = member.nonNullAsserted === true ? removeNullishFromType(rawObjectType) : rawObjectType;
          const indexTypes = this.computedMemberIndexArgumentTypes(member);
          this.reportMissingOperatorOverload("[]=", assignment.left, objectType, [rightType, ...indexTypes]);
        }
        if (
          this.validateTypes &&
          !readonlyTarget &&
          !indexSetterOverload &&
          !hasIndexSetterCandidates &&
          !isUnknownType(leftType) &&
          !isUnknownType(rightType) &&
          !this.isTypeAssignable(rightType, leftType)
        ) {
          const definedLeftType = propertyTypeWithoutUndefined(leftType);
          if (!definedLeftType || !this.isTypeAssignable(rightType, definedLeftType)) {
            this.reportTypeMismatch(rightType, leftType, assignment.right, assignment.right);
          }
        }
        if (assignment.left instanceof Identifier && isUnknownType(leftType) && !isUnknownType(rightType)) {
          const identifier = assignment.left as Identifier;
          this.updateResolvedSymbolType(scope, identifier, rightType);
        }
        const assignmentResultType = compoundOverload?.type ?? rightType;
        result = isOptionalChain(assignment.left)
          ? unionType([assignmentResultType, builtinType("undefined")])
          : assignmentResultType;
        break;
      }
      case NodeKind.AsExpression: {
        const assertion = expression as AsExpression;
        const expressionType = this.visitExpression(assertion.expression, scope);
        if (assertion.typeAnnotation.name === "const") {
          result = this.constAssertionType(assertion.expression, expressionType);
          break;
        }
        const assertedType = this.resolveTypeAnnotation(assertion.typeAnnotation, scope) ?? UNKNOWN_TYPE;
        if (
          this.validateTypes &&
          !isUnknownType(expressionType) &&
          !isUnknownType(assertedType) &&
          !this.assertionTypesOverlap(expressionType, assertedType)
        ) {
          this.issues.push({
            message: `Type assertion from '${typeToDiagnosticLabel(expressionType)}' to '${typeToDiagnosticLabel(assertedType)}' may be unsafe because neither type is assignable to the other`,
            node: assertion.typeAnnotation
          });
        }
        result = assertedType;
        break;
      }
      case NodeKind.SatisfiesExpression: {
        const satisfies = expression as SatisfiesExpression;
        const targetType = this.resolveTypeAnnotation(satisfies.typeAnnotation, scope) ?? UNKNOWN_TYPE;
        const expressionType = this.visitExpression(satisfies.expression, scope, targetType);
        if (
          !isUnknownType(expressionType) &&
          !isUnknownType(targetType) &&
          !this.isTypeAssignable(expressionType, targetType)
        ) {
          this.issues.push({
            message: `Type '${typeToDiagnosticLabel(expressionType)}' does not satisfy target type '${typeToDiagnosticLabel(targetType)}'`,
            node: satisfies.typeAnnotation
          });
          this.reportNestedMismatchContext(expressionType, targetType, satisfies.expression);
        }
        result = expressionType;
        break;
      }
      case NodeKind.NonNullExpression: {
        const nonNull = expression as NonNullExpression;
        result = removeNullishFromType(this.visitExpression(nonNull.expression, scope));
        break;
      }
      case NodeKind.NamedArgument: {
        // A named call argument (`name: value`) carries the type of its value;
        // matching it to the target parameter happens during call validation.
        result = this.visitExpression((expression as NamedArgument).value, scope, expectedType);
        break;
      }
      case NodeKind.IfStatement:
        result = this.visitIfExpression(expression as IfStatement, scope, expectedType);
        break;
      case NodeKind.ReturnStatement:
        this.visitReturnControl(expression as ReturnStatement, scope, this.activeFlowContext());
        result = builtinType("never");
        break;
      case NodeKind.ThrowStatement:
        this.visitThrowControl(expression as ThrowStatement, scope);
        result = builtinType("never");
        break;
      case NodeKind.ContinueStatement:
        this.visitContinueControl(expression as ContinueStatement, this.activeFlowContext());
        result = builtinType("never");
        break;
      case NodeKind.BreakStatement:
        this.visitBreakControl(expression as BreakStatement, this.activeFlowContext());
        result = builtinType("never");
        break;
      case NodeKind.ConditionalExpression: {
        const conditional = expression as ConditionalExpression;
        this.visitExpression(conditional.test, scope);
        const consequentScope = this.scopeWithNarrowings(
          scope,
          this.conditionNarrowings(conditional.test, scope, true),
          this.conditionExpressionNarrowings(conditional.test, scope, true)
        );
        const alternateScope = this.scopeWithNarrowings(
          scope,
          this.conditionNarrowings(conditional.test, scope, false),
          this.conditionExpressionNarrowings(conditional.test, scope, false)
        );
        const consequentType = this.visitExpression(conditional.consequent, consequentScope, expectedType);
        const alternateType = this.visitExpression(conditional.alternate, alternateScope, expectedType);
        if (this.isBuiltinTypeNamed(consequentType, "any") || this.isBuiltinTypeNamed(alternateType, "any")) {
          result = builtinType("any");
          break;
        }
        if (consequentType instanceof ArrayType && conditional.alternate instanceof ArrayLiteral && conditional.alternate.elements.length === 0) {
          result = consequentType;
          break;
        }
        if (alternateType instanceof ArrayType && conditional.consequent instanceof ArrayLiteral && conditional.consequent.elements.length === 0) {
          result = alternateType;
          break;
        }
        if (this.isTypeAssignable(consequentType, alternateType)) {
          result = alternateType;
          break;
        }
        if (this.isTypeAssignable(alternateType, consequentType)) {
          result = consequentType;
          break;
        }
        result = combineTypes([consequentType, alternateType]);
        break;
      }
      case NodeKind.MemberExpression: {
        const member = expression as MemberExpression;
        if (!member.computed
          && member.object instanceof Identifier && member.object.name === "import"
          && member.property instanceof Identifier && member.property.name === "meta") {
          result = namedType("ImportMeta");
          break;
        }
        // Accessing `.then`/`.catch`/`.finally` means the Promise is being consumed explicitly, so
        // the receiver keeps its Promise type instead of being auto-awaited.
        const suppressObjectAutoAwait =
          !member.computed &&
          member.property instanceof Identifier &&
          this.isPromiseMethodName((member.property as Identifier).name);
        const rawObjectType = this.visitExpression(member.object, scope, undefined, suppressObjectAutoAwait);
        this.validateNullableMemberAccess(member, rawObjectType);
        const narrowedObjectType = this.narrowedDiscriminatedObjectUnionType(scope, member.object, rawObjectType);
        const objectType = member.nonNullAsserted === true
          ? removeNullishFromType(narrowedObjectType ?? rawObjectType)
          : narrowedObjectType ?? rawObjectType;
        if (member.computed) {
          const computedEnum = objectType instanceof NamedType
            ? this.enumStatementsByName.get(objectType.name)
            : undefined;
          if (
            objectType instanceof NamedType &&
            computedEnum &&
            member.property instanceof StringLiteral &&
            computedEnum.members.some(
              (enumMember) => enumMember.name.name === (member.property as StringLiteral).value
            )
          ) {
            result = namedType(objectType.name);
            break;
          }
          const propertyType = this.visitExpression(member.property, scope);
          const indexArgumentTypes = this.computedMemberIndexArgumentTypes(member, propertyType);
          if (objectType instanceof NamedType) {
            const enumStatement = this.enumStatementsByName.get(objectType.name);
            if (enumStatement) {
              result = this.resolveOptionalAccessType(
                this.resolveEnumComputedAccessType(enumStatement, member.property, propertyType),
                isOptionalChain(member)
              );
              break;
            }
          }
          const indexGetterOverload = this.resolveOperatorOverloadForArguments("[]", objectType, indexArgumentTypes, scope);
          if (indexGetterOverload) {
            this.operatorResolutions.push(new OperatorResolution(member, indexGetterOverload.symbol));
            result = this.resolveOptionalAccessType(indexGetterOverload.type, isOptionalChain(member));
            if (!this.pureWriteTargetNodes.has(member)) {
              result = this.narrowedExpressionType(scope, member) ?? result;
            }
            break;
          }
          if (!this.pureWriteTargetNodes.has(member) && this.hasOperatorOverloadCandidates("[]", objectType)) {
            this.reportMissingOperatorOverload("[]", member, objectType, indexArgumentTypes);
          }
          result = this.resolveOptionalAccessType(
            this.resolveComputedMemberType(objectType, this.computedPropertyType(member.property, propertyType)),
            isOptionalChain(member)
          );
          if (!this.pureWriteTargetNodes.has(member)) {
            result = this.narrowedExpressionType(scope, member) ?? result;
          }
          break;
        }
        if (member.property instanceof Identifier && member.property.name === "prototype" &&
            member.object instanceof Identifier && this.resolve(member.object.name, scope, nodeStartOffset(member.object))?.kind === "class") {
          result = objectType;
          break;
        }
        this.validateKnownMemberAccess(member, objectType, scope);
        // The emitter needs the resolved symbol to dispatch extensions inherited from a base type.
        const needsExtensionSymbol = this.sourceLanguage === "vexascript" &&
          (this.extensionMethodsByReceiver.size > 0 || this.genericReceiverExtensionMethods.size > 0);
        let memberSymbol = !this.diagnosticsOnly && (this.validateTypes || needsExtensionSymbol)
          ? this.resolveKnownMemberSymbol(member, objectType)
          : null;
        if (memberSymbol && member.property instanceof Identifier) {
          this.recordIdentifierResolution(member.property as Identifier, memberSymbol);
        }
        const readableMemberType = this.resolveKnownMemberType(member, objectType);
        const memberTypeIsUnresolved = readableMemberType !== null &&
          isUnknownType(readableMemberType) && !isUnknownType(objectType);
        if (this.diagnosticsOnly && this.validateTypes && memberTypeIsUnresolved) {
          memberSymbol = this.resolveKnownMemberSymbol(member, objectType);
        }
        if (
          this.validateTypes &&
          memberTypeIsUnresolved &&
          memberSymbol &&
          this.memberSymbolHasUnresolvedAnnotatedType(memberSymbol)
        ) {
          const memberName = member.property instanceof Identifier
            ? member.property.name
            : "<computed>";
          this.issues.push({
            message: `Type of member '${memberName}' on type '${typeToDiagnosticLabel(objectType)}' resolves to 'unknown'`,
            node: member.property
          });
          this.unresolvedUnknownExpressions.add(member);
        }
        const writeMemberType = this.pureWriteTargetNodes.has(member) && member.property instanceof Identifier
          ? this.setterMemberTypeFromObjectType(objectType, member.property.name)
          : null;
        result = this.resolveOptionalAccessType(
          writeMemberType ?? readableMemberType ?? UNKNOWN_TYPE,
          isOptionalChain(member)
        );
        if (!this.pureWriteTargetNodes.has(member)) {
          result = this.narrowedExpressionType(scope, member) ?? result;
        }
        break;
      }
      case NodeKind.PropertyReferenceExpression: {
        const propertyReference = expression as PropertyReferenceExpression;
        const member = memberExpressionFromPropertyReference(propertyReference);
        const rawObjectType = this.visitExpression(propertyReference.object, scope);
        this.validateNullableMemberAccess(member, rawObjectType);
        const objectType = this.narrowedDiscriminatedObjectUnionType(scope, propertyReference.object, rawObjectType) ?? rawObjectType;
        this.validateKnownMemberAccess(member, objectType, scope);
        const memberSymbol = this.validateTypes && !this.diagnosticsOnly ? this.resolveKnownMemberSymbol(member, objectType) : null;
        if (memberSymbol) {
          this.recordIdentifierResolution(propertyReference.property, memberSymbol);
        }
        result = namedType("Property", [this.resolveKnownMemberType(member, objectType) ?? UNKNOWN_TYPE]);
        break;
      }
      case NodeKind.CallExpression: {
        const call = expression as CallExpression;
        if (call.callee instanceof Identifier && call.callee.name === "import") {
          for (const argument of call.args) {
            this.visitExpression(argument, scope);
          }
          const specifier = call.args[0];
          const imported = specifier instanceof StringLiteral
            ? this.importedSymbols.get(dynamicImportSymbolName(specifier.value))?.type
            : undefined;
          result = namedType("Promise", [imported ?? builtinType("any")]);
          break;
        }
        if (call.templateParts) {
          const tagType = this.visitExpression(call.callee, scope);
          const argumentTypes = [
            namedType("TemplateStringsArray"),
            ...call.args.map((argument) => this.visitExpression(argument, scope))
          ];
          result = this.callableTypeFrom(tagType, argumentTypes)?.returnType ?? UNKNOWN_TYPE;
          break;
        }
        if (
          call.matchSubjectLowering === true &&
          call.callee instanceof ArrowFunctionExpression &&
          call.args.length === 1
        ) {
          const subjectType = this.visitExpression(call.args[0]!, scope);
          const arrow = call.callee as ArrowFunctionExpression;
          const name = arrow.parameters[0]?.name;
          const parameterName = name instanceof Identifier ? name.name : "subject";
          const expectedArrowType = functionType(
            [new FunctionTypeParameter(parameterName, subjectType)],
            expectedType ?? UNKNOWN_TYPE
          );
          // The synthetic parameter binds the subject once, but the arms
          // share the enclosing function's await, return and loop context.
          const matchScope = this.createFunctionLikeExpressionScope(scope, arrow, arrow.parameters, expectedArrowType);
          result = this.visitExpression(arrow.body as Expr, matchScope, expectedType);
          break;
        }
        if (
          call.receiverBlockShorthand === true &&
          call.args[0] instanceof ArrowFunctionExpression
        ) {
          const receiver = call.callee;
          const receiverType = this.visitExpression(receiver, scope);
          const block = call.args[0] as ArrowFunctionExpression;
          const blockReceiverType = call.optional === true
            ? removeNullishFromType(receiverType)
            : receiverType;
          this.receiverLambdas.set(block, new ReceiverLambdaInfo(
            blockReceiverType,
            "apply",
            this.hasImplicitBraceLambdaParameter(block)
          ));
          const blockType = functionType(
            [new FunctionTypeParameter("this", blockReceiverType, true)],
            builtinType("void")
          );
          this.visitExpression(block, scope, blockType);
          result = receiverType;
          break;
        }
        const rawCalleeType = this.visitExpression(call.callee, scope);
        const calleeType = call.callee instanceof MemberExpression
          && this.typeContainsTypeParameterReference(rawCalleeType, new Set(["this"]))
          ? this.substituteTypeParameters(rawCalleeType, new Map([
              ["this", this.visitExpression((call.callee as MemberExpression).object, scope)]
            ]))
          : rawCalleeType;
        if (call.callee instanceof Identifier && call.callee.name === "Promise") {
          this.trackPromiseResolver(call);
        }
        const argumentTypes: AnalysisType[] = [];
        const initialArgumentIssueRanges: Array<IssueRange | null> = [];
        for (const argument of call.args) {
          const issueStart = this.issues.length;
          argumentTypes.push(this.visitExpression(argument, scope));
          const issueEnd = this.issues.length;
          if (this.validateTypes) {
            initialArgumentIssueRanges.push(issueEnd > issueStart ? new IssueRange(issueStart, issueEnd) : null);
          }
        }
        const calledClass =
          call.optional !== true && call.callee instanceof Identifier
            ? this.classStatementsByName.get((call.callee as Identifier).name)
            : undefined;
        if (calledClass) {
          this.validateAbstractClassConstruction(calledClass, call.callee);
          const explicitTypeArguments = this.resolveTypeArguments(call.typeArguments ?? [], scope);
          if (this.validateTypes) {
            let typeParameterCount = 0.0;
            if (calledClass.typeParameters) {
              const typeParameters: TypeParameter[] = calledClass.typeParameters;
              typeParameterCount = typeParameters.length;
            }
            this.validateExplicitTypeArgumentArity(
              typeParameterCount,
              explicitTypeArguments.length,
              call.callee
            );
          }
          result = this.inferConstructedType(
            call,
            calledClass,
            explicitTypeArguments,
            scope,
            expectedType
          );
          break;
        }
        // Checked calls rank the whole candidate list. Resolving a provisional
        // overload first would build the same declarations again and could
        // validate type arguments against a different signature.
        const typeArgumentCount = call.typeArguments?.length ?? 0;
        const callableCandidates = this.validateTypes || typeArgumentCount > 0
          ? this.callableCandidatesFrom(calleeType)
          : [];
        const candidatePool = this.candidatesForTypeArguments(callableCandidates, typeArgumentCount);
        let selectedCallableType: FunctionType | null = candidatePool[0] ?? null;
        if (!this.validateTypes && !typeArgumentCount) {
          selectedCallableType = this.callableTypeFrom(calleeType, argumentTypes);
          if (!(calleeType instanceof FunctionType)) {
            const literalTypes = this.preserveCallLiteralArgumentTypes(call.args, argumentTypes);
            if (literalTypes !== argumentTypes) {
              const literalCallable = this.callableTypeFrom(calleeType, literalTypes);
              if (literalCallable && (!selectedCallableType || this.isCallableOverloadMatch(literalCallable, literalTypes))) {
                selectedCallableType = literalCallable;
              }
            }
          }
        }
        if (selectedCallableType) {
          const explicitTypeArguments = this.resolveTypeArguments(call.typeArguments ?? [], scope);
          const hasNamedArguments = call.args.some((argument) => argument instanceof NamedArgument);
          // Named arguments are written in any order; reorder their types into
          // the callee's positional parameter order so generic inference and
          // argument validation operate as if the call were positional.
          const preferredInferenceArguments = this.classConstructorInferenceArgumentTypes(
            call.args,
            argumentTypes,
            scope
          );
          const bestCallableType = this.validateTypes
            ? this.selectBestCallableCandidate(
                candidatePool,
                call,
                scope,
                explicitTypeArguments,
                argumentTypes,
                preferredInferenceArguments,
                expectedType
              ) ?? selectedCallableType
            : selectedCallableType;
          if (this.validateTypes) {
            this.validateExplicitTypeArgumentArity(
              bestCallableType.typeParameters?.length ?? 0,
              explicitTypeArguments.length,
              call.callee
            );
          }
          const overloadIndex = Math.max(0, callableCandidates.findIndex((candidate) => candidate === bestCallableType));
          const inferenceArgumentTypes = hasNamedArguments
            ? this.reorderNamedArgumentTypes(call.args, preferredInferenceArguments, bestCallableType)
            : this.literalSensitiveInferenceArgumentTypes(
                bestCallableType,
                call.args,
                preferredInferenceArguments
              );
          const firstPassInferenceArgumentTypes = hasNamedArguments
            ? inferenceArgumentTypes
            : this.deferContextualCallArgumentInference(call, bestCallableType, inferenceArgumentTypes);
          const firstPassCalleeType = this.instantiateFunctionType(
            bestCallableType,
            explicitTypeArguments,
            firstPassInferenceArgumentTypes,
            expectedType,
            false,
            true,
            false
          );
          const contextualArgumentTypes = hasNamedArguments
            ? inferenceArgumentTypes
            : this.applyCallArgumentContext(
                call,
                scope,
                firstPassCalleeType,
                inferenceArgumentTypes,
                bestCallableType.typeParameters?.length
                  ? (refinedArgumentTypes, nextArgumentIndex) => this.instantiateFunctionType(
                      bestCallableType,
                      explicitTypeArguments,
                      this.deferContextualCallArgumentInference(
                        call,
                        bestCallableType,
                        this.literalSensitiveInferenceArgumentTypes(
                          bestCallableType,
                          call.args,
                          refinedArgumentTypes
                        ),
                        nextArgumentIndex
                      ),
                      expectedType,
                      false,
                      true,
                      false
                    )
                  : undefined
              );
          if (this.validateTypes && !hasNamedArguments) {
            const contextualizedIssues: IssueRange[] = [];
            for (let index = 0; index < initialArgumentIssueRanges.length; index += 1) {
              const range = initialArgumentIssueRanges[index];
              if (!range) continue;
              const contextualExpectedType = this.contextualExpectedTypeForCallArgument(
                call.args[index]!,
                this.expectedTypeForCallArgument(firstPassCalleeType, index),
                firstPassCalleeType.typeParameters ?? []
              );
              if (contextualExpectedType) contextualizedIssues.push(range);
            }
            for (let index = contextualizedIssues.length - 1; index >= 0; index -= 1) {
              const range = contextualizedIssues[index]!;
              this.issues.splice(range.start, range.end - range.start);
            }
          }
          const literalFinalInferenceArgumentTypes = hasNamedArguments
            ? contextualArgumentTypes
            : this.literalSensitiveInferenceArgumentTypes(
                bestCallableType,
                call.args,
                contextualArgumentTypes
              );
          const finalInferenceArgumentTypes = literalFinalInferenceArgumentTypes;
          const instantiatedCalleeType = finalInferenceArgumentTypes === argumentTypes
            ? this.instantiateFunctionType(
                bestCallableType,
                explicitTypeArguments,
                inferenceArgumentTypes,
                expectedType
              )
            : this.instantiateFunctionType(bestCallableType, explicitTypeArguments, finalInferenceArgumentTypes, expectedType);
          if (this.validateTypes && !this.diagnosticsOnly) {
            this.selectedCallResolutions.push(new SelectedCallResolution(
              call,
              call.callee,
              bestCallableType,
              overloadIndex,
              instantiatedCalleeType
            ));
          }
          const constraintDiagnosticNode = call.callee instanceof MemberExpression
            ? (call.callee as MemberExpression).property
            : call.callee;
          if (this.validateTypes) {
            this.validateFunctionTypeArgumentConstraints(bestCallableType, instantiatedCalleeType, constraintDiagnosticNode);
            if (hasNamedArguments) {
              this.validateNamedCallArguments(call, instantiatedCalleeType, argumentTypes);
            } else {
              const validationArgumentTypes = contextualArgumentTypes === argumentTypes
                ? inferenceArgumentTypes
                : contextualArgumentTypes;
              this.validateCallArguments(call, instantiatedCalleeType, validationArgumentTypes);
            }
          }
          this.evolveArrayElementTypeFromMutation(call, scope, contextualArgumentTypes);
          const assertionEffect = this.assertionEffectForCall(call, instantiatedCalleeType, scope);
          if (assertionEffect) {
            this.assertionCallEffects.set(call, assertionEffect);
          }
          let resolvedReturnType = instantiatedCalleeType.returnType;
          if (resolvedReturnType instanceof NamedType) {
            const predicate = parseTypePredicateText(typeToString(resolvedReturnType));
            if (predicate) {
              const expression = this.callNarrowingTarget(call, instantiatedCalleeType, predicate.parameter);
              if (expression) {
                this.callTypePredicates.set(call, { expression, type: this.typeFromTypeNameLoose(predicate.typeText) });
              }
              resolvedReturnType = builtinType("boolean");
            }
          }
          if (call.callee instanceof MemberExpression) {
            const memberExpression = call.callee as MemberExpression;
            const property = memberExpression.property as Expr;
            if (property instanceof Identifier && (property as Identifier).name === "parse") {
              const receiverType = this.visitExpression(memberExpression.object, scope);
              const syntheticOutputType = this.syntheticSchemaOutputType(receiverType);
              if (syntheticOutputType) {
                resolvedReturnType = syntheticOutputType;
              }
            }
            if (
              property instanceof Identifier &&
              (property as Identifier).name === "resolve" &&
              memberExpression.object instanceof Identifier &&
              (memberExpression.object as Identifier).name === "Promise" &&
              argumentTypes.length > 0
            ) {
              const resolvedValueType = explicitTypeArguments[0] ?? argumentTypes[0]!;
              resolvedReturnType = namedType("Promise", [this.awaitedUtilityType(resolvedValueType)]);
            }
            if (
              property instanceof Identifier &&
              ["all", "race", "any", "allSettled"].includes((property as Identifier).name) &&
              memberExpression.object instanceof Identifier &&
              (memberExpression.object as Identifier).name === "Promise" &&
              argumentTypes[0]
            ) {
              const collectionArgumentType = call.args[0] instanceof ArrayLiteral
                ? this.tupleTypeFromArrayLiteral(call.args[0] as ArrayLiteral)
                : argumentTypes[0]!;
              const isEmptyArrayLiteral = call.args[0] instanceof ArrayLiteral && (call.args[0] as ArrayLiteral).elements.length === 0;
              const elementType = elementTypeFromIterable(collectionArgumentType);
              if (!isUnknownType(elementType)) {
                const awaitedElementType = this.awaitedUtilityType(elementType);
                let resultValueType: AnalysisType = isEmptyArrayLiteral ? builtinType("never") : awaitedElementType;
                if ((property as Identifier).name === "all") {
                  resultValueType = isEmptyArrayLiteral
                    ? tupleType([])
                    : collectionArgumentType instanceof TupleType
                    ? tupleType(collectionArgumentType.elements.map((element) => this.awaitedUtilityType(element)))
                    : arrayType(awaitedElementType);
                } else if ((property as Identifier).name === "allSettled") {
                  const settledResultType = (element: AnalysisType): AnalysisType => unionType([
                    namedType("PromiseFulfilledResult", [this.awaitedUtilityType(element)]),
                    namedType("PromiseRejectedResult")
                  ]);
                  resultValueType = isEmptyArrayLiteral
                    ? tupleType([])
                    : collectionArgumentType instanceof TupleType
                    ? tupleType(collectionArgumentType.elements.map(settledResultType))
                    : arrayType(settledResultType(awaitedElementType));
                }
                resolvedReturnType = namedType("Promise", [
                  resultValueType
                ]);
              }
            }
          }
          result = this.resolveOptionalAccessType(
            resolvedReturnType,
            call.optional === true || hasNullishUnionMember(calleeType)
          );
          break;
        }
        if (calleeType instanceof BuiltinType && calleeType.name === "any") {
          result = calleeType;
          break;
        }
        const constructableOnlyType = this.interfaceConstructorTypeForNewExpression(call, calleeType, scope);
        if (constructableOnlyType) {
          const explicitTypeArguments = this.resolveTypeArguments(call.typeArguments ?? [], scope);
          this.validateExplicitTypeArgumentArity(
            constructableOnlyType.typeParameters?.length ?? 0,
            explicitTypeArguments.length,
            call.callee
          );
          const isPromiseConstructor =
            call.callee instanceof Identifier &&
            (call.callee as Identifier).name === "Promise";
          if (!isPromiseConstructor) {
            const inferenceArgumentTypes = argumentTypes;
            const instantiatedConstructorType = this.instantiateFunctionType(
              constructableOnlyType,
              explicitTypeArguments,
              inferenceArgumentTypes,
              expectedType,
              false
            );
            const contextualArgumentTypes = this.applyCallArgumentContext(
              call,
              scope,
              instantiatedConstructorType,
              inferenceArgumentTypes
            );
            if (this.validateTypes) {
              this.validateFunctionTypeArgumentConstraints(constructableOnlyType, instantiatedConstructorType, call);
              this.validateCallArguments(call, instantiatedConstructorType, contextualArgumentTypes);
            }
            result = instantiatedConstructorType.returnType;
            break;
          }
          const typeParameterNames = constructableOnlyType.typeParameters ?? [];
          const substitutions = new Map<string, AnalysisType>();
          const explicitTypeParameterNames = new Set<string>();
          for (let index = 0; index < typeParameterNames.length; index += 1) {
            const typeParameterName = typeParameterNames[index]!;
            const explicitTypeArgument = explicitTypeArguments[index];
            if (explicitTypeArgument) {
              substitutions.set(typeParameterName, explicitTypeArgument);
              explicitTypeParameterNames.add(typeParameterName);
            } else {
              substitutions.set(typeParameterName, namedType(typeParameterName));
            }
          }
          this.inferPromiseConstructorTypeArgumentFromExecutor(
            call,
            substitutions,
            explicitTypeParameterNames,
            { scope, signature: constructableOnlyType }
          );
          const instantiatedConstructorType = this.substituteTypeParameters(
            constructableOnlyType,
            substitutions
          ) as FunctionType;
          const contextualArgumentTypes = this.visitConstructorArgumentsWithContext(
            call,
            scope,
            instantiatedConstructorType
          );
          if (this.validateTypes) {
            this.validateFunctionTypeArgumentConstraints(constructableOnlyType, instantiatedConstructorType, call);
            this.validateCallArguments(call, instantiatedConstructorType, contextualArgumentTypes);
          }
          result = instantiatedConstructorType.returnType;
          break;
        }
        if (this.validateTypes && (!isUnknownType(calleeType) || this.shouldReportUnknownCallable(call.callee, scope))) {
          this.issues.push({
            message: `Type '${typeToDiagnosticLabel(calleeType)}' is not callable`,
            node: call.callee,
            code: ANALYSIS_ISSUE_CODES.TYPE_NOT_CALLABLE
          });
        }
        result = UNKNOWN_TYPE;
        break;
      }
      case NodeKind.ClassExpression: {
        const cls = expression as ClassExpression;
        this.visitStatementAnnotations(cls, scope);
        const factory = this.visitBaseFactory(cls, scope);
        for (const member of cls.members) this.visitMemberDecorators(member, scope);
        this.validateClassicTargets(cls);
        if (cls.extendsType) {
          // A mixin can return a local class extending a constructor parameter.
          // Keep the lexical parent and give each expression a private identity
          // so normal member and constructor lookup can follow the same chain.
          const parent = factory ? this.baseType(cls.extendsType)
            : this.resolve(cls.extendsType.name, scope, nodeStartOffset(cls.extendsType))?.type;
          if (parent instanceof NamedType && this.classStatementsByName.has(parent.name)) {
            const name = new Identifier(`<class ${this.classStatementsByName.size}>`);
            const declaration = new ClassStatement(name, cls.members, false, cls.abstract, cls.typeParameters,
              new Identifier(typeToString(parent)), cls.implementsTypes);
            if (cls.primaryConstructorParameters) declaration.primaryConstructorParameters = cls.primaryConstructorParameters;
            this.classStatementsByName.set(name.name, declaration);
            result = namedType(name.name);
          }
        }
        break;
      }
      case NodeKind.NewExpression: {
        const newExpression = expression as NewExpression;
        const calleeType = this.visitExpression(newExpression.callee, scope);
        const explicitTypeArguments = this.resolveTypeArguments(newExpression.typeArguments ?? [], scope);

        const classStatement = this.classStatementForNewExpression(newExpression, calleeType);
        if (classStatement) {
          this.validateAbstractClassConstruction(classStatement, newExpression.callee);
          if (this.validateTypes) {
            this.validateExplicitTypeArgumentArity(
              classStatement.typeParameters?.length ?? 0,
              explicitTypeArguments.length,
              newExpression.callee
            );
          }
          const constructedType = this.inferConstructedType(
            newExpression,
            classStatement,
            explicitTypeArguments,
            scope,
            expectedType
          );
          result = constructedType;
          break;
        }

        const constructorInterfaceType = this.interfaceConstructorTypeForNewExpression(newExpression, calleeType, scope);
        if (constructorInterfaceType) {
          const typeParameterNames = constructorInterfaceType.typeParameters ?? [];
          const substitutions = new Map<string, AnalysisType>();
          const explicitTypeParameterNames = new Set<string>();
          for (let index = 0; index < typeParameterNames.length; index += 1) {
            const typeParameterName = typeParameterNames[index]!;
            const explicitTypeArgument = explicitTypeArguments[index];
            if (explicitTypeArgument) {
              substitutions.set(typeParameterName, explicitTypeArgument);
              explicitTypeParameterNames.add(typeParameterName);
            } else {
              substitutions.set(typeParameterName, namedType(typeParameterName));
            }
          }
          const isPromiseConstructor =
            newExpression.callee instanceof Identifier &&
            (newExpression.callee as Identifier).name === "Promise";
          if (isPromiseConstructor) {
            this.inferPromiseConstructorTypeArgumentFromExecutor(
              newExpression,
              substitutions,
              explicitTypeParameterNames,
              { scope, signature: constructorInterfaceType }
            );
          }
          if (expectedType) {
            this.inferTypeParameterSubstitutions(
              constructorInterfaceType.returnType,
              expectedType,
              new Set(typeParameterNames),
              explicitTypeParameterNames,
              substitutions
            );
          }
          let provisionalConstructorType = this.substituteTypeParameters(
            constructorInterfaceType,
            substitutions
          ) as FunctionType;
          let argumentTypes = this.visitConstructorArgumentsWithContext(
            newExpression,
            scope,
            provisionalConstructorType
          );
          if (!isPromiseConstructor) {
            const instantiatedConstructorType = this.instantiateFunctionType(
              constructorInterfaceType,
              explicitTypeArguments,
              argumentTypes,
              expectedType
            );
            if (this.validateTypes) {
              this.validateCallArguments(newExpression, instantiatedConstructorType, argumentTypes);
            }
            result = instantiatedConstructorType.returnType;
            break;
          }
          const finalConstructorType = this.substituteTypeParameters(
            constructorInterfaceType,
            substitutions
          ) as FunctionType;
          if (this.validateTypes || (newExpression.args ?? []).some((argument) => this.isFunctionLikeExpression(argument))) {
            argumentTypes = this.visitConstructorArgumentsWithContext(
              newExpression,
              scope,
              finalConstructorType
            );
          }
          if (this.validateTypes) {
            this.validateCallArguments(newExpression, finalConstructorType, argumentTypes);
          }
          result = finalConstructorType.returnType;
          break;
        }

        for (const argument of newExpression.args ?? []) {
          this.visitExpression(argument, scope);
        }
        if (calleeType instanceof BuiltinType && calleeType.name === "any") {
          result = calleeType;
          break;
        }
        if (!isUnknownType(calleeType)) {
          if (calleeType instanceof FunctionType) {
            result = calleeType.returnType;
            break;
          }
          this.issues.push({
            message: `Type '${typeToDiagnosticLabel(calleeType)}' is not constructable`,
            node: newExpression.callee,
            code: ANALYSIS_ISSUE_CODES.TYPE_NOT_CONSTRUCTABLE
          });
          result = calleeType;
          break;
        }

        if (newExpression.callee instanceof Identifier) {
          const calleeIdentifier = newExpression.callee as Identifier;
          this.validateNamedTypeArgumentConstraints(
            calleeIdentifier.name,
            explicitTypeArguments,
            calleeIdentifier,
            scope
          );
          result = namedType(calleeIdentifier.name, explicitTypeArguments);
          break;
        }

        result = calleeType;
        break;
      }
      case NodeKind.UnaryExpression: {
        const unary = expression as UnaryExpression;
        // `await x` and `go x` consume the Promise directly, so their operand must not be
        // auto-awaited (which would otherwise unwrap it before they see it).
        const suppressArgumentAutoAwait = unary.operator === "await" || unary.operator === "go";
        const expectedYieldType = unary.operator === "yield" ? this.expectedYieldType() : null;
        const argumentType = this.visitExpression(
          unary.argument,
          scope,
          expectedYieldType ?? undefined,
          suppressArgumentAutoAwait
        );
        if (unary.operator === "!") {
          result = builtinType("boolean");
          break;
        }
        if (unary.operator === "typeof") {
          result = builtinType("string");
          break;
        }
        if (unary.operator === "void") {
          result = builtinType("undefined");
          break;
        }
        if (unary.operator === "delete") {
          result = builtinType("boolean");
          break;
        }
        if (unary.operator === "await") {
          // `await` is allowed at module/global scope and inside async or sync functions,
          // but not inside normal functions or normal (non-async) generators.
          if (this.isInsideFunction() && !this.isInsideAsyncLikeFunction()) {
            this.issues.push({
              message: "The 'await' keyword is only allowed inside async or sync functions or at the top level",
              node: expression,
              code: ANALYSIS_ISSUE_CODES.AWAIT_OUTSIDE_ASYNC
            });
            result = UNKNOWN_TYPE;
            break;
          }
          result = this.awaitedUtilityType(argumentType);
          break;
        }
        if (unary.operator === "go") {
          // `go expr` opts out of sync auto-await and yields the underlying Promise unchanged.
          // It is only meaningful inside sync functions: not in normal or async functions, and
          // not at the top level.
          if (!this.isInsideSyncFunction()) {
            this.issues.push({
              message: "The 'go' operator is only allowed inside sync functions",
              node: expression,
              code: ANALYSIS_ISSUE_CODES.GO_OUTSIDE_SYNC
            });
            result = UNKNOWN_TYPE;
            break;
          }
          result = argumentType;
          break;
        }
        if (unary.operator === "yield" || unary.operator === "yield*") {
          if (!this.isInsideGeneratorFunction()) {
            this.issues.push({
              message: "The 'yield' keyword is only allowed inside generator functions",
              node: expression,
              code: ANALYSIS_ISSUE_CODES.YIELD_OUTSIDE_GENERATOR
            });
            result = UNKNOWN_TYPE;
            break;
          }
          const declaredYieldType = expectedYieldType ?? this.expectedYieldType();
          if (this.validateTypes && declaredYieldType) {
            this.pendingYieldValidations.push({
              expression: unary,
              declaredType: declaredYieldType,
              scope
            });
          }
          result = argumentType;
          break;
        }
        if (unary.operator === "+" || unary.operator === "-") {
          let literalValue: number | undefined;
          if (unary.argument instanceof IntLiteral && unary.argument.explicitInt !== true) {
            literalValue = unary.argument.value;
          } else if (unary.argument instanceof FloatLiteral) {
            literalValue = unary.argument.value;
          }
          if (literalValue !== undefined) {
            const contextualType = this.contextualLiteralType(
              literalType("number", unary.operator === "-" ? -literalValue : literalValue),
              expectedType
            );
            if (contextualType) {
              result = contextualType;
              break;
            }
          }
        }
        if ((unary.operator === "+" || unary.operator === "-") && isIntType(argumentType)) {
          result = builtinType("int");
          break;
        }
        if ((unary.operator === "+" || unary.operator === "-") && isNumberType(argumentType)) {
          result = builtinType("number");
          break;
        }
        if (unary.operator === "-" && isBigIntType(argumentType)) {
          result = builtinType("bigint");
          break;
        }
        if (unary.operator === "-" && isLongType(argumentType)) {
          result = builtinType("long");
          break;
        }
        if (unary.operator === "+" || unary.operator === "-") {
          const overload = this.resolveUnaryOperatorOverload(unary.operator, argumentType, scope);
          if (overload) {
            this.operatorResolutions.push(new OperatorResolution(unary, overload.symbol));
            result = overload.type;
            break;
          }
          if (argumentType instanceof NamedType) {
            this.issues.push({
              message: `Unary operator '${unary.operator}' is not defined for type '${typeToDiagnosticLabel(argumentType)}'`,
              node: unary,
              code: ANALYSIS_ISSUE_CODES.OPERATOR_NOT_DEFINED
            });
          }
        }
        result = UNKNOWN_TYPE;
        break;
      }
      case NodeKind.SpreadExpression: {
        const spread = expression as SpreadExpression;
        result = this.visitExpression(spread.argument, scope);
        break;
      }
      case NodeKind.UpdateExpression: {
        const updateExpr = expression as UpdateExpression;
        if (!this.isLValueExpression(updateExpr.argument)) {
          this.issues.push({
            message: `The left-hand side of an increment/decrement operator must be a variable or property access`,
            node: updateExpr.argument
          });
        }
        const updateOperandType = this.visitExpression(updateExpr.argument, scope);
        const readonlyTarget = this.validateReadonlyAssignmentTarget(updateExpr.argument, scope);
        if (
          !readonlyTarget &&
          !isUnknownType(updateOperandType) &&
          !(updateOperandType instanceof BuiltinType && updateOperandType.name === "any") &&
          !isNumericFamilyType(updateOperandType)
        ) {
          this.issues.push({
            message: `Operator '${updateExpr.operator}' cannot be applied to type '${typeToString(updateOperandType)}'`,
            node: updateExpr.argument,
            code: ANALYSIS_ISSUE_CODES.OPERATOR_NOT_APPLICABLE
          });
        }
        result = updateOperandType;
        break;
      }
      case NodeKind.ArrayLiteral:
        result = this.inferArrayLiteralType(expression as ArrayLiteral, scope, expectedType);
        break;
      case NodeKind.ArrayComprehension: {
        const comprehension = expression as ArrayComprehension;
        const iterableType = this.visitExpression(comprehension.iterable, scope);
        const iteratorType = elementTypeFromIterable(iterableType);
        const iteratorStatement = comprehension.iterator instanceof VarStatement
          ? comprehension.iterator as VarStatement
          : undefined;
        const iteratorName = iteratorStatement?.name ?? comprehension.iterator as Identifier;
        const parameter = new FunctionParameter(
          iteratorName,
          undefined,
          undefined,
          undefined,
          undefined,
          undefined,
          iteratorStatement?.typeAnnotation
        );
        const expectedIterator = functionType(
          [new FunctionTypeParameter(bindingNameText(iteratorName), iteratorType)],
          UNKNOWN_TYPE
        ) as FunctionType;
        const comprehensionScope = this.createFunctionLikeExpressionScope(
          scope,
          comprehension,
          [parameter],
          expectedIterator
        );
        const expectedElementType = this.expectedArrayElementType(expectedType);
        const filter = comprehension.body instanceof IfStatement && !comprehension.body.elseBranch
          ? comprehension.body
          : undefined;
        const bodyType = filter
          ? this.visitIfExpression(filter, comprehensionScope, expectedElementType, true)
          : this.visitExpression(comprehension.body, comprehensionScope, expectedElementType);
        if (filter) this.expressionTypes.set(filter, bodyType);
        result = arrayType(bodyType);
        break;
      }
      case NodeKind.ArrayHole:
        result = builtinType("undefined");
        break;
      case NodeKind.ObjectLiteral:
        result = this.inferObjectLiteralType(expression as ObjectLiteral, scope, expectedType);
        break;
      case NodeKind.ArrowFunctionExpression: {
        const arrow = expression as ArrowFunctionExpression;
        const arrowIsAsyncLike = isAsyncLike(arrow.async, arrow.sync);
        const arrowTypes = arrow.typeParameters ?? [];
        result = this.withTypeParametersResult(typeParameterNameList(arrowTypes), () =>
          this.withGeneratorFunctionResult<AnalysisType>(false, () =>
            this.withSyncFunctionResult<AnalysisType>(arrow.sync === true, () =>
              this.withAsyncLikeFunctionResult<AnalysisType>(arrowIsAsyncLike, (): AnalysisType => {
          const expectedFunctionType = this.contextualFunctionTypeForExpression(
            this.contextualFunctionExpectedType(expectedType),
            scope
          );
          let contextualReceiver: FunctionTypeParameter | undefined;
          if (expectedFunctionType) {
            contextualReceiver = expectedFunctionType.parameters.find(
              (parameter) => parameter.receiver === true
            );
          }
          if (contextualReceiver && !this.receiverLambdas.has(arrow)) {
            this.receiverLambdas.set(arrow, new ReceiverLambdaInfo(
              contextualReceiver.type,
              "lambda",
              this.hasImplicitReceiverAlias(arrow, expectedFunctionType)
            ));
          }
          if (arrow.contextualObjectLiteral && !expectedFunctionType) {
            return this.inferObjectLiteralType(arrow.contextualObjectLiteral, scope, expectedType);
          }
          const arrowScope = this.createFunctionLikeExpressionScope(scope, arrow, arrow.parameters, expectedFunctionType);
          const valueParameters = this.contextualValueParameters(arrow, arrow.parameters, expectedFunctionType);
          const signature = this.captureFunctionSignature(valueParameters, arrowScope, arrowTypes, arrow.returnType?.name);
          const declaredReturnType = this.resolveTypeAnnotation(arrow.returnType, arrowScope);
          if (arrowIsAsyncLike && arrow.returnType) {
            this.validateAsyncReturnTypeAnnotation(declaredReturnType, arrow.returnType);
          }
          let returnType: AnalysisType;
          if (arrow.body instanceof BlockStatement) {
            const expectedReturnType = declaredReturnType ?? expectedFunctionType?.returnType ?? UNKNOWN_TYPE;
            const arrowFlow = new FlowContext(0, 0, [], expectedReturnType, arrowIsAsyncLike, false);
            if (!declaredReturnType && expectedReturnType instanceof BuiltinType && expectedReturnType.name === "void") {
              arrowFlow.contextualVoidReturn = true;
            }
            for (const bodyStatement of (arrow.body as BlockStatement).body) {
              this.visitStatement(bodyStatement, arrowScope, arrowFlow);
            }
            const preservesInferredReturnType = arrowIsAsyncLike || this.preservesInferredContextualReturnType(
              expectedFunctionType?.returnType,
              arrowScope
            );
            returnType = this.finalizeFunctionReturnType(
              declaredReturnType ?? (preservesInferredReturnType ? undefined : expectedFunctionType?.returnType),
              arrow.body as BlockStatement,
              arrowIsAsyncLike
            );
            this.reportMissingReturnPath(arrow.body as BlockStatement, returnType, arrow, arrowIsAsyncLike);
          } else if (declaredReturnType) {
            const body = arrow.body as Expr;
            const asyncReturnValueType = arrowIsAsyncLike ? this.getAsyncReturnValueType(declaredReturnType) : null;
            const flow = new FlowContext(0, 0, [], declaredReturnType, arrowIsAsyncLike, false);
            const actualReturnType = this.withActiveFlowContext(flow, () =>
              this.visitExpression(body, arrowScope, asyncReturnValueType ?? declaredReturnType, true)
            );
            if (!isUnknownType(actualReturnType) && !isUnknownType(declaredReturnType) &&
              !this.returnExpressionIsAssignable(actualReturnType, declaredReturnType, asyncReturnValueType, arrowIsAsyncLike)) {
              this.reportReturnTypeMismatch(actualReturnType, declaredReturnType, body);
            }
            returnType = declaredReturnType;
          } else {
            const expressionFlow = new FlowContext(
              0,
              0,
              [],
              expectedFunctionType?.returnType ?? UNKNOWN_TYPE,
              arrowIsAsyncLike,
              false
            );
            returnType = this.withActiveFlowContext(expressionFlow, () =>
              this.visitExpression(
                arrow.body as Expr,
                arrowScope,
                expectedFunctionType
                  && !isUnknownType(expectedFunctionType.returnType)
                  && typeToString(expectedFunctionType.returnType) !== "unknown"
                  ? expectedFunctionType.returnType
                  : undefined
              )
            );
            if (arrow.async === true || arrowIsAsyncLike &&
              (!expectedFunctionType || isUnknownType(expectedFunctionType.returnType))) {
              returnType = namedType("Promise", [this.awaitedUtilityType(returnType)]);
            }
            if (
              expectedFunctionType &&
              !isUnknownType(expectedFunctionType.returnType) &&
              this.returnValueIsOptional(expectedFunctionType.returnType)
            ) {
              returnType = expectedFunctionType.returnType;
            } else if (
              expectedFunctionType &&
              !isUnknownType(returnType) &&
              !isUnknownType(expectedFunctionType.returnType) &&
              !(arrowIsAsyncLike || this.preservesInferredContextualReturnType(expectedFunctionType.returnType, arrowScope)) &&
              !this.isTypeAssignable(returnType, expectedFunctionType.returnType)
            ) {
              this.reportReturnTypeMismatch(returnType, expectedFunctionType.returnType, arrow.body as Expr);
              returnType = expectedFunctionType.returnType;
            }
          }
          const receiverInfo = this.receiverLambdas.get(arrow);
          const inferredFunction = signature(returnType);
          if (receiverInfo) {
            inferredFunction.parameters.unshift(new FunctionTypeParameter("this", receiverInfo.receiverType, true));
          }
          return inferredFunction;
              })
            )
          ), this.typeParameterConstraintMap(arrowTypes, scope)
        );
        break;
      }
      case NodeKind.FunctionExpression: {
        const fn = expression as FunctionExpression;
        const fnIsAsyncLike = isAsyncLike(fn.async, fn.sync);
        const fnTypes = fn.typeParameters ?? [];
        result = this.withTypeParametersResult(typeParameterNameList(fnTypes), () =>
          this.withGeneratorFunctionResult<AnalysisType>(fn.generator === true, () =>
            this.withSyncFunctionResult<AnalysisType>(fn.sync === true, () =>
              this.withAsyncLikeFunctionResult<AnalysisType>(fnIsAsyncLike, (): AnalysisType => {
          const expectedFunctionType = this.contextualFunctionTypeForExpression(
            this.contextualFunctionExpectedType(expectedType),
            scope
          );
          const functionScope = this.createFunctionLikeExpressionScope(scope, fn, fn.parameters, expectedFunctionType);
          const signature = this.captureFunctionSignature(fn.parameters, functionScope, fnTypes, fn.returnType?.name);
          const declaredReturnType = this.resolveTypeAnnotation(fn.returnType, functionScope);
          let diagnosticNode: Node = fn;
          if (fn.name) diagnosticNode = fn.name;
          if (fn.returnType) diagnosticNode = fn.returnType;
          if (fnIsAsyncLike) {
            this.validateAsyncReturnTypeAnnotation(declaredReturnType, diagnosticNode);
          }
          const expectedReturnType =
            declaredReturnType ?? expectedFunctionType?.returnType ?? UNKNOWN_TYPE;
          const functionFlow = new FlowContext(
            0,
            0,
            [],
            expectedReturnType,
            fnIsAsyncLike,
            fn.generator === true
          );
          for (const bodyStatement of fn.body.body) {
            this.visitStatement(bodyStatement, functionScope, functionFlow);
          }
          const preservesInferredReturnType = declaredReturnType === undefined && (
            fnIsAsyncLike || this.preservesInferredContextualReturnType(
            expectedFunctionType?.returnType,
            functionScope
          ));
          const returnType = this.finalizeFunctionReturnType(
            declaredReturnType ?? (preservesInferredReturnType ? undefined : expectedFunctionType?.returnType),
            fn.body,
            fnIsAsyncLike,
            fn.generator === true
          );
          this.reportMissingReturnPath(fn.body, returnType, diagnosticNode, fnIsAsyncLike, fn.generator === true);
          return signature(returnType);
              })
            )
          ), this.typeParameterConstraintMap(fnTypes, scope)
        );
        break;
      }
      case NodeKind.Identifier:
        result = this.resolveIdentifierType(expression as Identifier, scope, expectedType);
        break;
      case NodeKind.MissingExpression:
        this.issues.push({
          message: "Expected an expression",
          node: expression as MissingExpression
        });
        result = UNKNOWN_TYPE;
        break;
      case NodeKind.IntLiteral:
        result = (expression as IntLiteral).explicitInt === true
          ? builtinType("int")
          : this.contextualLiteralType(
              literalType("number", (expression as IntLiteral).value),
              expectedType
            ) ?? builtinType("number");
        break;
      case NodeKind.CharacterLiteral:
        result = builtinType("int");
        break;
      case NodeKind.FloatLiteral:
        result = this.contextualLiteralType(
          literalType("number", (expression as FloatLiteral).value),
          expectedType
        ) ?? builtinType("number");
        break;
      case NodeKind.BigIntLiteral:
        result = builtinType("bigint");
        break;
      case NodeKind.LongLiteral:
        result = builtinType("long");
        break;
      case NodeKind.StringLiteral:
        result = this.contextualLiteralType(
          literalType("string", (expression as StringLiteral).value),
          expectedType
        ) ?? builtinType("string");
        break;
      case NodeKind.RegExpLiteral:
        result = namedType("RegExp");
        break;
      case NodeKind.BooleanLiteral:
        result = this.contextualLiteralType(
          literalType("boolean", (expression as BooleanLiteral).value),
          expectedType
        ) ?? builtinType("boolean");
        break;
      case NodeKind.NullLiteral:
        result = builtinType("null");
        break;
      case NodeKind.UndefinedLiteral:
        result = builtinType("undefined");
        break;
      case NodeKind.JsxElement: {
        const jsxElement = expression as JsxElement;
        const componentType = jsxElement.reference ? this.visitExpression(jsxElement.reference, scope) : undefined;
        const callableComponentType = componentType ? this.callableTypeFrom(componentType) : null;
        this.validateJsxComponentAttributes(jsxElement, callableComponentType, scope);
        for (const child of jsxElement.children) {
          if (child instanceof JsxExpressionContainer) {
            this.visitExpression((child as JsxExpressionContainer).expression, scope);
          } else if (child instanceof JsxElement || child instanceof JsxFragment) {
            this.visitExpression(child, scope);
          }
        }
        result = this.resolveJsxResultType(scope) ?? namedType("JSX.Element");
        break;
      }
      case NodeKind.JsxFragment: {
        for (const child of (expression as JsxFragment).children) {
          if (child instanceof JsxExpressionContainer) {
            this.visitExpression((child as JsxExpressionContainer).expression, scope);
          } else if (child instanceof JsxElement || child instanceof JsxFragment) {
            this.visitExpression(child, scope);
          }
        }
        result = this.resolveJsxResultType(scope) ?? namedType("JSX.Element");
        break;
      }
      default:
        result = UNKNOWN_TYPE;
        break;
    }

    if (
      expression instanceof CallExpression &&
      result instanceof FunctionType &&
      (result.typeParameters?.length ?? 0) > 0 &&
      expectedType instanceof FunctionType
    ) {
      const instantiatedResult = this.instantiateFunctionType(
        result,
        [],
        expectedType.parameters.map((parameter) => parameter.type),
        expectedType.returnType
      );
      result = functionType(instantiatedResult.parameters, instantiatedResult.returnType);
    }

    // Pervasive auto-await: inside a `sync` function body (Kotlin-suspend-like), any expression
    // that evaluates to a Promise is implicitly awaited wherever it is used as a value (call
    // arguments, operands, initializers, ...). `async` functions behave like TypeScript and require
    // explicit `await`. Callers (and tooling such as hover/inlay hints) observe the unwrapped value
    // type, while the set of auto-awaited nodes tells the emitter where to insert `await`. `go expr`
    // opts out (it is never added here), and positions such as `await`/`go` operands, `.then`-style
    // member receivers and `return` expressions pass `suppressAutoAwait`.
    const awaitedResult = this.awaitedUtilityType(result);
    const resultIsAwaitable = !isSameType(awaitedResult, result);
    if (
      !suppressAutoAwait &&
      this.isInsideSyncFunction() &&
      !this.isGoExpression(expression) &&
      !this.isLocalValueReference(expression, scope) &&
      resultIsAwaitable
    ) {
      this.autoAwaitExpressions.add(expression);
      result = awaitedResult;
    }

    this.expressionTypes.set(expression, result);
    return result;
  }

  private isGoExpression(expression: Expr): boolean {
    return expression instanceof UnaryExpression && (expression as UnaryExpression).operator === "go";
  }

  private resolveJsxResultType(scope: Scope): AnalysisType | null {
    const jsxFactory = this.resolve("h", scope, undefined);
    if (!jsxFactory?.type || !(jsxFactory.type instanceof FunctionType)) {
      return null;
    }
    return jsxFactory.type.returnType;
  }

  // A bare reference to a local variable or parameter is never auto-awaited: once a Promise has
  // been stored in a variable, it keeps its `Promise<T>` type until it is awaited explicitly (or
  // consumed inline). Auto-await only applies to expressions that *produce* a Promise (calls, ...).
  private isLocalValueReference(expression: Expr, scope: Scope): boolean {
    if (!(expression instanceof Identifier)) {
      return false;
    }
    const identifier = expression as Identifier;
    const symbol = this.resolve(identifier.name, scope, nodeStartOffset(identifier));
    return symbol?.kind === "variable" || symbol?.kind === "parameter";
  }

  private isPromiseMethodName(name: string): boolean {
    return name === "then" || name === "catch" || name === "finally";
  }

  private resolveOperatorOverload(
    operator: BinaryExpression["operator"],
    leftType: AnalysisType,
    rightType: AnalysisType,
    scope: Scope
  ): ResolvedOperatorOverload | null {
    return this.resolveOperatorOverloadForArguments(operator, leftType, [rightType], scope);
  }

  private resolveOperatorOverloadForArguments(
    operator: OverloadableOperator,
    leftType: AnalysisType,
    argumentTypes: AnalysisType[],
    scope: Scope
  ): ResolvedOperatorOverload | null {
    if (leftType instanceof NamedType) {
      const classStatement = this.classStatementsByName.get(leftType.name);
      const classSubstitutions = classStatement
        ? this.typeParameterSubstitutions(classStatement.typeParameters, leftType)
        : new Map<string, AnalysisType>();
      for (const member of classStatement?.members ?? []) {
        if (!(member instanceof ClassMethodMember)) {
          continue;
        }
        const method = member as ClassMethodMember;
        if (method.operator !== operator || !this.operatorParametersMatch(method.parameters, argumentTypes, scope, classSubstitutions)) {
          continue;
        }
        return new ResolvedOperatorOverload(
          method.returnType
            ? this.resolveOperatorTypeAnnotation(method.returnType, scope, classSubstitutions) ?? UNKNOWN_TYPE
            : namedType(leftType.name),
          this.createMethodSymbol(method)
        );
      }
    }
    for (const receiverName of this.extensionReceiverNames(leftType)) {
      for (const extension of this.extensionOperatorsByReceiver.get(receiverName) ?? []) {
        if (extension.operator !== operator || !this.operatorParametersMatch(extension.parameters, argumentTypes, scope)) {
          continue;
        }
        return new ResolvedOperatorOverload(
          extension.returnType
            ? this.resolveTypeAnnotation(extension.returnType, scope) ?? UNKNOWN_TYPE
            : leftType,
          this.createFunctionSymbol(extension)
        );
      }
    }
    return null;
  }

  private resolveIndexSetterOperatorOverload(
    left: Expr,
    valueType: AnalysisType,
    scope: Scope
  ): ResolvedOperatorOverload | null {
    if (!(left instanceof MemberExpression)) {
      return null;
    }
    const member = left as MemberExpression;
    if (!member.computed) {
      return null;
    }
    const rawObjectType = this.expressionTypes.get(member.object as unknown as Node) ?? UNKNOWN_TYPE;
    const objectType = member.nonNullAsserted === true ? removeNullishFromType(rawObjectType) : rawObjectType;
    const indexTypes = this.computedMemberIndexArgumentTypes(member);
    return this.resolveOperatorOverloadForArguments("[]=", objectType, [valueType, ...indexTypes], scope);
  }

  private computedMemberIndexArguments(member: MemberExpression): Expr[] {
    return member.property instanceof CommaExpression
      ? (member.property as CommaExpression).expressions
      : [member.property];
  }

  private computedMemberIndexArgumentTypes(
    member: MemberExpression,
    singlePropertyType?: AnalysisType
  ): AnalysisType[] {
    const indexArguments = this.computedMemberIndexArguments(member);
    if (indexArguments.length === 1 && indexArguments[0] === member.property && singlePropertyType) {
      return [singlePropertyType];
    }
    return indexArguments.map((argument: Expr): AnalysisType =>
      this.expressionTypes.get(argument as unknown as Node) ?? UNKNOWN_TYPE
    );
  }

  private hasIndexOperatorCandidates(left: Expr, operator: "[]" | "[]="): boolean {
    if (!(left instanceof MemberExpression)) {
      return false;
    }
    const member = left as MemberExpression;
    if (!member.computed) {
      return false;
    }
    const rawObjectType = this.expressionTypes.get(member.object as unknown as Node) ?? UNKNOWN_TYPE;
    const objectType = member.nonNullAsserted === true ? removeNullishFromType(rawObjectType) : rawObjectType;
    return this.hasOperatorOverloadCandidates(operator, objectType);
  }

  private hasOperatorOverloadCandidates(operator: OverloadableOperator, leftType: AnalysisType): boolean {
    if (leftType instanceof NamedType) {
      const classStatement = this.classStatementsByName.get(leftType.name);
      if (classStatement && classStatement.members.some((member) =>
        member instanceof ClassMethodMember && (member as ClassMethodMember).operator === operator
      )) {
        return true;
      }
    }
    return this.extensionReceiverNames(leftType).some((receiverName) =>
      (this.extensionOperatorsByReceiver.get(receiverName) ?? []).some((extension) => extension.operator === operator)
    );
  }

  private reportMissingOperatorOverload(
    operator: OverloadableOperator,
    node: Node,
    leftType: AnalysisType,
    argumentTypes: readonly AnalysisType[]
  ): void {
    if ([leftType, ...argumentTypes].some(isUnknownType)) {
      return;
    }
    const labels = [leftType, ...argumentTypes].map((type) => `'${typeToDiagnosticLabel(type)}'`);
    let joinedLabels: string;
    if (labels.length <= 2) {
      joinedLabels = labels.join(" and ");
    } else {
      joinedLabels = `${labels.slice(0, -1).join(", ")}, and ${labels[labels.length - 1]}`;
    }
    this.issues.push({
      message: `Operator '${operator}' is not defined for types ${joinedLabels}`,
      node,
      code: ANALYSIS_ISSUE_CODES.OPERATOR_NOT_DEFINED
    });
  }

  private resolveUnaryOperatorOverload(
    operator: "+" | "-",
    argumentType: AnalysisType,
    scope: Scope
  ): ResolvedOperatorOverload | null {
    if (!(argumentType instanceof NamedType)) {
      return null;
    }
    const classStatement = this.classStatementsByName.get(argumentType.name);
    for (const member of classStatement?.members ?? []) {
      if (!(member instanceof ClassMethodMember)) {
        continue;
      }
      const method = member as ClassMethodMember;
      if (method.operator === operator && method.parameters.length === 0) {
        return new ResolvedOperatorOverload(
          method.returnType
            ? this.resolveTypeAnnotation(method.returnType, scope) ?? UNKNOWN_TYPE
            : namedType(argumentType.name),
          this.createMethodSymbol(method)
        );
      }
    }
    for (const extension of this.extensionOperatorsByReceiver.get(argumentType.name) ?? []) {
      if (extension.operator === operator && extension.parameters.length === 0) {
        return new ResolvedOperatorOverload(
          extension.returnType
            ? this.resolveTypeAnnotation(extension.returnType, scope) ?? UNKNOWN_TYPE
            : namedType(argumentType.name),
          this.createFunctionSymbol(extension)
        );
      }
    }
    return null;
  }

  private shouldReportUndefinedOperator(
    operator: BinaryExpression["operator"],
    leftType: AnalysisType,
    rightType: AnalysisType,
    inferredType: AnalysisType
  ): boolean {
    if (!(inferredType instanceof UnknownType)) {
      return false;
    }
    if (
      (leftType instanceof BuiltinType && leftType.name === "any") ||
      (rightType instanceof BuiltinType && rightType.name === "any")
    ) {
      return false;
    }
    if (leftType instanceof UnknownType && isPrimitiveLikeOperatorType(rightType)) {
      return false;
    }
    if (rightType instanceof UnknownType && isPrimitiveLikeOperatorType(leftType)) {
      return false;
    }
    return operator === "+" ||
      operator === "-" ||
      operator === "*" ||
      operator === "/" ||
      operator === "\\" ||
      operator === "%" ||
      operator === "**" ||
      operator === "<<" ||
      operator === ">>" ||
      operator === ">>>" ||
      operator === "&" ||
      operator === "|" ||
      operator === "^";
  }

  private isOrderingComparisonOperator(operator: BinaryExpression["operator"]): boolean {
    return (
      operator === "<" ||
      operator === ">" ||
      operator === "<=" ||
      operator === ">=" ||
      operator === "<=>"
    );
  }

  /**
   * Operands whose comparison capabilities cannot (or should not) be policed:
   * `any`, untyped (`unknown`) expressions, and bare generic type parameters
   * (which may be instantiated with a comparable type). These never trigger an
   * undefined-comparison diagnostic.
   */
  private isUncheckableComparisonOperand(type: AnalysisType): boolean {
    if (isUnknownType(type) || (type instanceof BuiltinType && type.name === "any")) {
      return true;
    }
    return type instanceof NamedType && this.isActiveTypeParameter(type.name);
  }

  /**
   * Built-in ordering category of a type. Numbers (the whole numeric family plus
   * int-backed enums), strings, and Date timestamps support
   * `< > <= >= <=>` without an operator overload; both sides must share the
   * same category. Returns null for anything else.
   */
  private orderingCategory(type: AnalysisType): "numeric" | "string" | "date" | null {
    const expanded = this.expandTypeAliases(type);
    if (expanded instanceof UnionType) {
      const categories = expanded.types
        .filter((member) => !(member instanceof BuiltinType && member.name === "never"))
        .map((member) => this.orderingCategory(member));
      const category = categories[0] ?? null;
      return category !== null && categories.every((memberCategory) => memberCategory === category)
        ? category
        : null;
    }
    if (expanded instanceof NamedType && expanded.name === "Date") {
      return "date";
    }
    if (isStringLikeType(expanded)) {
      return "string";
    }
    if (isNumericFamilyType(expanded) || this.isIntEnumLikeType(expanded)) {
      return "numeric";
    }
    return null;
  }

  /**
   * Ordering comparisons (`< > <= >= <=>`) are only meaningful when an operator
   * overload applies or the operands have built-in comparability. A direct overload
   * has already been resolved (and consumed) by the caller, so this additionally
   * honours `operator<=>` (which derives the four relational operators) and the
   * built-in rule: number-with-number, string-with-string, or an
   * `any`/untyped/generic operand. Comparing two unrelated class instances, or a
   * `string` against a `number`, is reported as an undefined operator.
   */
  private shouldReportUndefinedComparison(
    operator: BinaryExpression["operator"],
    leftType: AnalysisType,
    rightType: AnalysisType,
    scope: Scope
  ): boolean {
    if (!this.isOrderingComparisonOperator(operator)) {
      return false;
    }
    if (this.isUncheckableComparisonOperand(leftType) || this.isUncheckableComparisonOperand(rightType)) {
      return false;
    }
    if (this.resolveDerivedComparisonOverload(operator, leftType, rightType, scope)) {
      return false;
    }
    const leftCategory = this.orderingCategory(leftType);
    return leftCategory === null || leftCategory !== this.orderingCategory(rightType);
  }

  private resolveDerivedComparisonOverload(
    operator: BinaryExpression["operator"],
    leftType: AnalysisType,
    rightType: AnalysisType,
    scope: Scope
  ): ResolvedOperatorOverload | null {
    if (!["<", "<=", ">", ">=", "==", "!="].includes(operator)) {
      return null;
    }
    const spaceship = this.resolveOperatorOverload("<=>", leftType, rightType, scope);
    if (spaceship) return spaceship;
    return operator === "!=" ? this.resolveOperatorOverload("==", leftType, rightType, scope) : null;
  }

  private operatorDiagnosticNode(binary: BinaryExpression): Node {
    const token = binary.operatorToken;
    if (!token) {
      return binary;
    }
    const diagnosticNode = new BinaryExpression(binary.operator, binary.left, binary.right, token);
    diagnosticNode.firstToken = token;
    diagnosticNode.lastToken = token;
    return diagnosticNode;
  }

  private createMethodSymbol(method: ClassMethodMember): AnalysisSymbol {
    if (method.accessorKind === "get" || method.getterShorthand === true) {
      const propertyType = this.typeFromAnnotationLoose(method.returnType, this.classNameForMember(method)) ?? UNKNOWN_TYPE;
      return new AnalysisSymbol(method.name.name, "variable", method.name, nodeStartOffset(method.name) ?? -1, undefined, undefined, undefined, undefined, propertyType, typeToString(propertyType));
    }
    if (method.accessorKind === "set") {
      const propertyType = this.typeFromAnnotationLoose(method.parameters[0]?.typeAnnotation) ?? UNKNOWN_TYPE;
      return new AnalysisSymbol(method.name.name, "variable", method.name, nodeStartOffset(method.name) ?? -1, undefined, undefined, undefined, undefined, propertyType, typeToString(propertyType));
    }

    const symbolType = functionType(
      method.parameters.filter((parameter) => parameter.thisParameter !== true).map((parameter) => new FunctionTypeParameter(
        bindingNameText(parameter.name),
        this.functionParameterTypeLoose(parameter),
        undefined,
        parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
        parameter.rest === true
      )),
      this.typeFromAnnotationLoose(method.returnType, this.classNameForMember(method)) ?? UNKNOWN_TYPE,
      method.typeParameters ? typeParameterNameList(method.typeParameters) : undefined,
      this.typeParameterConstraintMapLoose(method.typeParameters ?? [], typeParameterNameList(method.typeParameters ?? [])),
      this.typeParameterDefaultMapLoose(method.typeParameters ?? [], typeParameterNameList(method.typeParameters ?? [])),
      undefined,
      constTypeParameterNameSet(method.typeParameters ?? [])
    );
    return new AnalysisSymbol(method.name.name, "method", method.name, nodeStartOffset(method.name) ?? -1, undefined, undefined, undefined, undefined, symbolType, typeToString(symbolType));
  }

  private createFunctionSymbol(statement: FunctionStatement): AnalysisSymbol {
    const symbolType = functionType(
      statement.parameters.filter((parameter) => parameter.thisParameter !== true).map((parameter) => new FunctionTypeParameter(
        bindingNameText(parameter.name),
        this.functionParameterTypeLoose(parameter),
        undefined,
        parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
        parameter.rest === true
      )),
      this.typeFromAnnotationLoose(statement.returnType, statement.receiverType?.name) ?? UNKNOWN_TYPE,
      statement.typeParameters ? typeParameterNameList(statement.typeParameters) : undefined,
      this.typeParameterConstraintMapLoose(statement.typeParameters ?? [], typeParameterNameList(statement.typeParameters ?? [])),
      this.typeParameterDefaultMapLoose(statement.typeParameters ?? [], typeParameterNameList(statement.typeParameters ?? [])),
      undefined,
      constTypeParameterNameSet(statement.typeParameters ?? [])
    );
    return new AnalysisSymbol(statement.name.name, "function", statement.name, nodeStartOffset(statement.name) ?? -1, undefined, undefined, undefined, undefined, symbolType, typeToString(symbolType));
  }


  private functionParameterTypeLoose(parameter: FunctionParameter): AnalysisType {
    if (parameter.typeAnnotation) {
      return this.typeFromAnnotationLoose(parameter.typeAnnotation) ?? UNKNOWN_TYPE;
    }
    const patternType = this.bindingPatternAnnotationTypeLoose(parameter.name);
    if (patternType) {
      return patternType;
    }
    if (!parameter.defaultValue) {
      return UNKNOWN_TYPE;
    }
    switch (parameter.defaultValue.kind) {
      case NodeKind.IntLiteral:
        return (parameter.defaultValue as IntLiteral).explicitInt === true
          ? builtinType("int")
          : builtinType("number");
      case NodeKind.FloatLiteral:
        return builtinType("number");
      case NodeKind.BigIntLiteral:
        return builtinType("bigint");
      case NodeKind.LongLiteral:
        return builtinType("long");
      case NodeKind.CharacterLiteral:
        return builtinType("int");
      case NodeKind.StringLiteral:
        return builtinType("string");
      case NodeKind.BooleanLiteral:
        return builtinType("boolean");
      case NodeKind.NullLiteral:
        return builtinType("null");
      case NodeKind.UndefinedLiteral:
        return builtinType("undefined");
      default:
        return UNKNOWN_TYPE;
    }
  }

  private bindingPatternAnnotationTypeLoose(binding: BindingName): AnalysisType | null {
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
          ? this.typeFromAnnotationLoose(element.typeAnnotation) ?? UNKNOWN_TYPE
          : this.bindingPatternAnnotationTypeLoose(element.name);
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
        ? this.typeFromAnnotationLoose(element.typeAnnotation) ?? UNKNOWN_TYPE
        : this.bindingPatternAnnotationTypeLoose(element.name);
      elements[index] = annotatedType ?? UNKNOWN_TYPE;
      if (annotatedType) {
        hasTypedElement = true;
      }
    }
    return hasTypedElement ? tupleType(elements) : null;
  }

  private operatorParameterMatches(parameter: FunctionParameter | undefined, rightType: AnalysisType, scope: Scope): boolean {
    const parameterType = this.operatorParameterType(parameter, scope);
    return isUnknownType(parameterType) || isUnknownType(rightType) || this.isTypeAssignable(rightType, parameterType);
  }

  private operatorParameterType(
    parameter: FunctionParameter | undefined,
    scope: Scope,
    substitutions: Map<string, AnalysisType> = new Map()
  ): AnalysisType {
    if (!parameter) {
      return UNKNOWN_TYPE;
    }
    if (!parameter.typeAnnotation) {
      return UNKNOWN_TYPE;
    }
    return this.resolveOperatorTypeAnnotation(parameter.typeAnnotation, scope, substitutions) ?? UNKNOWN_TYPE;
  }

  private resolveOperatorTypeAnnotation(
    annotation: Identifier | undefined,
    scope: Scope,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType | undefined {
    if (!annotation) {
      return undefined;
    }
    if (substitutions.has(annotation.name)) {
      return substitutions.get(annotation.name);
    }
    if (substitutions.size > 0) {
      return this.substituteTypeParameters(this.typeFromTypeNameLoose(annotation.name), substitutions);
    }
    return this.resolveTypeAnnotation(annotation, scope);
  }

  private operatorParametersMatch(
    parameters: readonly FunctionParameter[],
    argumentTypes: readonly AnalysisType[],
    scope: Scope,
    substitutions: Map<string, AnalysisType> = new Map()
  ): boolean {
    const restParameter = parameters[parameters.length - 1]?.rest === true
      ? parameters[parameters.length - 1]
      : undefined;
    const fixedParameters = restParameter ? parameters.slice(0, -1) : parameters;
    if (argumentTypes.length < fixedParameters.filter((parameter) =>
      parameter.optional !== true && parameter.defaultValue === undefined
    ).length) {
      return false;
    }
    if (!restParameter && argumentTypes.length > fixedParameters.length) {
      return false;
    }
    for (let index = 0; index < fixedParameters.length; index += 1) {
      const parameter = fixedParameters[index]!;
      const argumentType = argumentTypes[index];
      if (!argumentType) {
        if (parameter.optional === true || parameter.defaultValue !== undefined) {
          continue;
        }
        return false;
      }
      if (!this.operatorParameterMatchesWithSubstitutions(parameter, argumentType, scope, substitutions)) {
        return false;
      }
    }
    if (!restParameter) {
      return true;
    }
    const restParameterType = this.operatorParameterType(restParameter, scope, substitutions);
    for (let index = fixedParameters.length; index < argumentTypes.length; index += 1) {
      const expectedType = this.restParameterExpectedTypeAt(restParameterType, index - fixedParameters.length);
      if (
        !isUnknownType(expectedType) &&
        !isUnknownType(argumentTypes[index]!) &&
        !this.isTypeAssignable(argumentTypes[index]!, expectedType)
      ) {
        return false;
      }
    }
    return true;
  }

  private operatorParameterMatchesWithSubstitutions(
    parameter: FunctionParameter | undefined,
    argumentType: AnalysisType,
    scope: Scope,
    substitutions: Map<string, AnalysisType>
  ): boolean {
    if (substitutions.size === 0) {
      return this.operatorParameterMatches(parameter, argumentType, scope);
    }
    const parameterType = this.operatorParameterType(parameter, scope, substitutions);
    return isUnknownType(parameterType) || isUnknownType(argumentType) || this.isTypeAssignable(argumentType, parameterType);
  }

  private inferBinaryType(
    operator: BinaryExpression["operator"],
    leftType: AnalysisType,
    rightType: AnalysisType
  ): AnalysisType {
    if (operator === "||") {
      if (!this.truthinessPossibilities(leftType).falsy) {
        return leftType;
      }
      return this.combineReachableTypes([
        this.narrowTypeByTruthiness(leftType, true),
        rightType
      ]);
    }

    if (operator === "&&") {
      if (!this.truthinessPossibilities(leftType).truthy) {
        return leftType;
      }
      return this.combineReachableTypes([
        this.narrowTypeByTruthiness(leftType, false),
        rightType
      ]);
    }

    if (operator === "??") {
      if (isUnknownType(leftType)) {
        return rightType;
      }
      const nullishLeftType = this.nullishNarrowedType(leftType, true);
      if (nullishLeftType instanceof BuiltinType && nullishLeftType.name === "never") {
        return leftType;
      }
      return this.combineReachableTypes([
        this.nullishNarrowedType(leftType, false),
        rightType
      ]);
    }

    if (
      operator === "+" &&
      (isStringLikeType(leftType) || isStringLikeType(rightType))
    ) {
      return builtinType("string");
    }

    if (
      operator === "+" ||
      operator === "-" ||
      operator === "*" ||
      operator === "/" ||
      operator === "\\" ||
      operator === "%" ||
      operator === "**" ||
      operator === "<<" ||
      operator === ">>" ||
      operator === ">>>" ||
      operator === "&" ||
      operator === "|" ||
      operator === "^"
    ) {
      if (
        (leftType instanceof BuiltinType && leftType.name === "any") ||
        (rightType instanceof BuiltinType && rightType.name === "any")
      ) {
        return builtinType("any");
      }
      if (operator === "\\") {
        return this.isNumberOperatorType(leftType) && this.isNumberOperatorType(rightType)
          ? builtinType("int")
          : UNKNOWN_TYPE;
      }
      if (this.isIntEnumLikeType(leftType) && this.isIntEnumLikeType(rightType)) {
        return builtinType("int");
      }
      if (isIntType(leftType) && isIntType(rightType)) {
        return builtinType("int");
      }
      if (
        operator === "<<" ||
        operator === ">>" ||
        operator === ">>>" ||
        operator === "&" ||
        operator === "|" ||
        operator === "^"
      ) {
        if (this.isNumberOperatorType(leftType) && this.isNumberOperatorType(rightType)) {
          return builtinType("int");
        }
      }
      if (this.isNumberOperatorType(leftType) && this.isNumberOperatorType(rightType)) {
        return builtinType("number");
      }
      if (isNumberLikeType(leftType) || isNumberLikeType(rightType)) {
        return builtinType("number");
      }
      if (isBigIntType(leftType) && isBigIntType(rightType)) {
        return builtinType("bigint");
      }
      if (isLongType(leftType) && isLongType(rightType)) {
        return builtinType("long");
      }
      return UNKNOWN_TYPE;
    }

    // The three-way comparison (spaceship) operator yields an ordering: -1, 0,
    // or 1.
    if (operator === "<=>") {
      return builtinType("int");
    }

    if (
      operator === "<" ||
      operator === ">" ||
      operator === "<=" ||
      operator === ">=" ||
      operator === "in" ||
      operator === "is" ||
      operator === "instanceof" ||
      operator === "==" ||
      operator === "!=" ||
      operator === "===" ||
      operator === "!=="
    ) {
      return builtinType("boolean");
    }

    return UNKNOWN_TYPE;
  }

  private isNumberOperatorType(type: AnalysisType): boolean {
    const expanded = this.expandTypeAliases(type);
    if (!(expanded instanceof UnionType)) {
      return isNumberType(expanded);
    }
    const reachableMembers = expanded.types.filter((member) =>
      !(member instanceof BuiltinType && member.name === "never")
    );
    return reachableMembers.length > 0 && reachableMembers.every((member) => this.isNumberOperatorType(member));
  }

  private isTypeAssignable(sourceType: AnalysisType, targetType: AnalysisType): boolean {
    if (sourceType === targetType) return true;
    const existingResults = this.assignabilityCache.get(sourceType);
    const sourceResults = existingResults ?? new WeakMap<AnalysisType, boolean | "pending">();
    if (!existingResults) this.assignabilityCache.set(sourceType, sourceResults);
    const cached = sourceResults.get(targetType);
    if (cached !== undefined) return cached === "pending" || cached;
    sourceResults.set(targetType, "pending");
    try {
      const result = this.computeTypeAssignable(sourceType, targetType);
      sourceResults.set(targetType, result);
      return result;
    } catch (error) {
      sourceResults.delete(targetType);
      throw error;
    }
  }

  private sameImportedNominal(left: string, right: string): boolean {
    if (!this.importedBindingNames.has(left) && !this.importedBindingNames.has(right)) return false;
    const declaration = this.classStatementsByName.get(left) ?? this.enumStatementsByName.get(left);
    return !!declaration && declaration === (this.classStatementsByName.get(right) ?? this.enumStatementsByName.get(right));
  }

  private computeTypeAssignable(sourceType: AnalysisType, targetType: AnalysisType): boolean {
    typeCheckerWorkMetrics.assignabilityComputations += 1;
    if (isSameType(sourceType, targetType)) {
      return true;
    }
    const expectedPredicate = this.typePredicateTarget(targetType);
    if (expectedPredicate) {
      const actualPredicate = this.typePredicateTarget(sourceType);
      return actualPredicate !== null && this.isTypeAssignable(actualPredicate, expectedPredicate);
    }
    if (this.isTypePredicateType(sourceType)) {
      return this.isTypeAssignable(builtinType("boolean"), targetType);
    }
    if (
      sourceType instanceof NamedType &&
      targetType instanceof NamedType &&
      sourceType.name !== targetType.name &&
      isTypedArrayTypeName(sourceType.name) &&
      isTypedArrayTypeName(targetType.name)
    ) {
      typeCheckerWorkMetrics.distinctTypedArrayRejections += 1;
      return false;
    }
    const expandedSourceType = this.expandTypeAliases(sourceType);
    const expandedTargetType = this.expandTypeAliases(targetType);
    if (
      sourceType instanceof ObjectType
      && targetType instanceof NamedType
      && this.typeContainsNever(expandedTargetType)
    ) {
      const structuralHead = this.structuralAliasHeadType(targetType);
      if (structuralHead) {
        return this.isTypeAssignable(sourceType, structuralHead);
      }
    }
    if (!isSameType(expandedSourceType, sourceType) || !isSameType(expandedTargetType, targetType)) {
      return this.isTypeAssignable(expandedSourceType, expandedTargetType);
    }

    const normalizedSourceType = this.normalizeLooseNamedType(sourceType);
    const normalizedTargetType = this.normalizeLooseNamedType(targetType);
    if (!isSameType(normalizedSourceType, sourceType) || !isSameType(normalizedTargetType, targetType)) {
      return this.isTypeAssignable(normalizedSourceType, normalizedTargetType);
    }

    if (isSameType(sourceType, targetType)) {
      return true;
    }
    if (isUnknownType(targetType)) {
      return true;
    }

    if (targetType instanceof NamedType && this.isActiveTypeParameter(targetType.name)) {
      return true;
    }

    if (sourceType instanceof NamedType && this.isActiveTypeParameter(sourceType.name)) {
      return true;
    }

    if (sourceType instanceof UnionType) {
      return sourceType.types.every((member) => this.isTypeAssignable(member, targetType));
    }

    if (targetType instanceof UnionType) {
      return targetType.types.some((member) => this.isTypeAssignable(sourceType, member));
    }

    if (targetType instanceof IntersectionType) {
      const intersection = targetType as IntersectionType;
      return intersection.types.every((member) => this.isTypeAssignable(sourceType, member));
    }

    if (sourceType instanceof IntersectionType) {
      const intersection = sourceType as IntersectionType;
      return intersection.types.some((member) => this.isTypeAssignable(member, targetType));
    }

    if (sourceType instanceof LiteralType) {
      if (targetType instanceof LiteralType) {
        return sourceType.base === targetType.base && sourceType.value === targetType.value;
      }
      if (targetType instanceof BuiltinType && targetType.name === sourceType.base) {
        return true;
      }
      if (
        targetType instanceof BuiltinType &&
        targetType.name === "int" &&
        sourceType.base === "number" &&
        Number.isInteger(sourceType.value)
      ) {
        return true;
      }
    }

    if (sourceType instanceof TupleType && targetType instanceof ArrayType) {
      if (sourceType.isReadonly === true && targetType.isReadonly !== true) {
        return false;
      }
      const targetElementType = targetType.elementType;
      if (
        isUnknownType(targetElementType)
        || (targetElementType instanceof BuiltinType && targetElementType.name === "unknown")
      ) {
        return true;
      }
      return sourceType.elements.every((element) => this.isTypeAssignable(element, targetType.elementType));
    }

    if (
      sourceType instanceof TupleType &&
      targetType instanceof NamedType &&
      targetType.name === "Iterable" &&
      (targetType.typeArguments?.length ?? 0) === 1
    ) {
      return sourceType.elements.every((element) => this.isTypeAssignable(element, targetType.typeArguments![0]!));
    }

    if (sourceType instanceof TupleType && targetType instanceof TupleType) {
      return this.tupleTypeIsAssignableToTuple(sourceType, targetType);
    }

    if (sourceType instanceof ArrayType && targetType instanceof TupleType) {
      return this.arrayTypeIsAssignableToTuple(sourceType, targetType);
    }

    if (targetType instanceof BuiltinType && targetType.name === "any") {
      return true;
    }

    if (sourceType instanceof BuiltinType && sourceType.name === "any") {
      return true;
    }

    if (sourceType instanceof BuiltinType && sourceType.name === "never") {
      return true;
    }

    if (targetType instanceof BuiltinType && targetType.name === "unknown") {
      return true;
    }

    if (sourceType instanceof NamedType) {
      const expandedSourceType = this.expandTypeAliases(sourceType);
      if ((!(expandedSourceType instanceof NamedType) || !isSameType(expandedSourceType, sourceType))) {
        return this.isTypeAssignable(expandedSourceType, targetType);
      }
    }

    if (targetType instanceof NamedType) {
      const expandedTargetType = this.expandTypeAliases(targetType);
      if ((!(expandedTargetType instanceof NamedType) || !isSameType(expandedTargetType, targetType))) {
        return this.isTypeAssignable(sourceType, expandedTargetType);
      }
    }

    if (
      sourceType instanceof FunctionType &&
      targetType instanceof NamedType &&
      (targetType.name === "Function" || targetType.name === "CallableFunction" || targetType.name === "NewableFunction")
    ) {
      return true;
    }

    if (
      targetType instanceof BuiltinType &&
      targetType.name === "object" &&
      (
        sourceType instanceof ObjectType ||
        sourceType instanceof NamedType ||
        sourceType instanceof ArrayType ||
        sourceType instanceof TupleType ||
        sourceType instanceof FunctionType
      )
    ) {
      return true;
    }

    if (sourceType instanceof NamedType && targetType instanceof FunctionType) {
      const sourceCallable = this.callableTypeFrom(sourceType);
      if (sourceCallable) {
        return this.isTypeAssignable(sourceCallable, targetType);
      }
    }

    if (sourceType instanceof FunctionType && targetType instanceof NamedType) {
      const targetCallable = this.callableTypeFrom(targetType);
      if (targetCallable) {
        return this.isTypeAssignable(sourceType, targetCallable);
      }
    }

    if (sourceType instanceof FunctionType && targetType instanceof FunctionType) {
      const sourceFunction = sourceType as FunctionType;
      const targetFunction = targetType as FunctionType;
      if ((sourceFunction.typeParameters?.length ?? 0) > 0) {
        const instantiatedSource = this.instantiateFunctionType(
          sourceFunction,
          [],
          targetFunction.parameters.map((parameter) => parameter.type),
          targetFunction.returnType
        );
        return this.isTypeAssignable(
          functionType(instantiatedSource.parameters, instantiatedSource.returnType),
          targetFunction
        );
      }
      if (targetFunction.parameters.length === 0 && this.returnValueIsOptional(targetFunction.returnType)) {
        return true;
      }
      const sourceRequiredCount = sourceFunction.parameters.filter((parameter) => !parameter.optional).length;
      if (sourceRequiredCount > targetFunction.parameters.length) {
        return false;
      }

      const comparableParameterCount = Math.min(sourceFunction.parameters.length, targetFunction.parameters.length);
      for (let index = 0; index < comparableParameterCount; index += 1) {
        const targetParameter = targetFunction.parameters[index];
        const sourceParameter = sourceFunction.parameters[index];
        if (!targetParameter || !sourceParameter) {
          return false;
        }
        const parameterAssignable =
          this.isTypeAssignable(targetParameter.type, sourceParameter.type)
          || this.isTypeAssignable(sourceParameter.type, targetParameter.type);
        if (!parameterAssignable) {
          return false;
        }
        if ((targetParameter.optional ?? false) === true && (sourceParameter.optional ?? false) === false) {
          return false;
        }
      }

      return this.isTypeAssignable(sourceFunction.returnType, targetFunction.returnType);
    }

    if (sourceType instanceof ArrayType && targetType instanceof ArrayType) {
      if (sourceType.isReadonly === true && targetType.isReadonly !== true) {
        return false;
      }
      // An array whose element type is `unknown` (for example the empty array
      // literal `[]`, or an explicit `unknown[]`) is assignable to any array
      // type, mirroring how an empty array can be widened to any element type.
      const element = sourceType.elementType;
      if (isUnknownType(element) || (element instanceof BuiltinType && element.name === "unknown")) {
        return true;
      }
      return this.isTypeAssignable(sourceType.elementType, targetType.elementType);
    }

    if (sourceType instanceof RangeType && targetType instanceof RangeType) {
      return this.isTypeAssignable(sourceType.elementType, targetType.elementType);
    }

    if (sourceType instanceof RangeType && targetType instanceof ArrayType) {
      return this.isTypeAssignable(sourceType.elementType, targetType.elementType);
    }

    if (
      (sourceType instanceof BuiltinType || sourceType instanceof LiteralType)
      && targetType instanceof ObjectType
    ) {
      const sourceMembers = this.membersForType(sourceType);
      if (sourceMembers) {
        const targetProperties = targetType.properties;
        if (
          targetProperties.size > 0
          && ![...targetProperties.keys()].some((name) => propertyTypeFrom(sourceMembers, name) !== undefined)
        ) {
          return false;
        }
        return this.objectPropertiesAreAssignable(sourceMembers, targetProperties);
      }
    }

    if (sourceType instanceof TupleType && targetType instanceof ObjectType) {
      const positions = new Map<string, AnalysisType>();
      for (let index = 0; index < sourceType.elements.length; index += 1) {
        positions.set(String(index), sourceType.elements[index]!);
      }
      return this.objectPropertiesAreAssignable(positions, targetType.properties);
    }

    if (sourceType instanceof ObjectType && targetType instanceof ObjectType) {
      return this.objectPropertiesAreAssignable(
        (sourceType as ObjectType).properties,
        (targetType as ObjectType).properties
      );
    }

    if (sourceType instanceof NamedType && targetType instanceof ObjectType) {
      const properties = targetType.properties;
      const sourceMembers = this.sourceMembersForAssignment(sourceType, properties);
      if (!sourceMembers) {
        return false;
      }
      return this.objectPropertiesAreAssignable(this.publicInstanceProperties(sourceType, sourceMembers), properties);
    }

    if (sourceType instanceof ObjectType && targetType instanceof NamedType) {
      const namedTarget = targetType as NamedType;
      const namedMembers = this.resolveNamedTypeMembers(namedTarget);
      if (!namedMembers) {
        return false;
      }
      let instanceProperties = this.withOptionalInterfaceMembers(namedTarget, namedMembers);
      if (this.classStatementsByName.has(namedTarget.name) && instanceProperties.has("constructor")) {
        const members = new Map(instanceProperties);
        members.delete("constructor");
        instanceProperties = members;
      }
      return this.objectPropertiesAreAssignable((sourceType as ObjectType).properties, instanceProperties);
    }

    if (
      targetType instanceof NamedType && targetType.name === "Iterable" && targetType.typeArguments?.[0] &&
      (sourceType instanceof ArrayType || sourceType instanceof TupleType || sourceType instanceof RangeType) &&
      this.isTypeAssignable(elementTypeFromIterable(sourceType), targetType.typeArguments[0])
    ) {
      return true;
    }

    if (sourceType instanceof ArrayType && targetType instanceof NamedType) {
      if (
        (targetType.name === "Array" || targetType.name === "ReadonlyArray" || targetType.name === "ConcatArray" || targetType.name === "ArrayLike")
        && (targetType.typeArguments?.length ?? 0) === 1
      ) {
        if (sourceType.isReadonly === true && targetType.name === "Array") {
          return false;
        }
        return this.isTypeAssignable(sourceType.elementType, targetType.typeArguments![0]!);
      }
      return this.isTypeAssignable(namedType("Array", [sourceType.elementType]), targetType);
    }

    if (
      sourceType instanceof TupleType
      && targetType instanceof NamedType
      && (sourceType.elements.length === 0 || namedTypeArgument(targetType, 0))
      && (targetType.name === "Array" || targetType.name === "ReadonlyArray")
    ) {
      if (sourceType.isReadonly === true && targetType.name !== "ReadonlyArray") {
        return false;
      }
      const targetElementType = namedTypeArgument(targetType, 0) ?? UNKNOWN_TYPE;
      if (
        isUnknownType(targetElementType)
        || (targetElementType instanceof BuiltinType && targetElementType.name === "unknown")
      ) {
        return true;
      }
      return sourceType.elements.every((element) => this.isTypeAssignable(element, targetElementType));
    }

    if (
      sourceType instanceof NamedType
      && targetType instanceof ArrayType
      && sourceType.name === "Array"
      && (sourceType.typeArguments?.length ?? 0) === 1
    ) {
      return this.isTypeAssignable(sourceType.typeArguments![0]!, targetType.elementType);
    }

    if (sourceType instanceof NamedType && targetType instanceof NamedType) {
      if (targetType.name === "AsyncIterable" && targetType.typeArguments?.[0]) {
        const iteration = this.resolveIteration(sourceType);
        if (iteration && !isUnknownType(iteration.elementType)) {
          return iteration.isAsync && this.isTypeAssignable(iteration.elementType, targetType.typeArguments[0]);
        }
      }
      if (this.isDomNodeAssignableToContainerLikeType(sourceType, targetType)) {
        return true;
      }
      if (sourceType.name === "JSX.Element" && targetType.name === "VNode") {
        return true;
      }
      if (
        (targetType.name === "ReadonlySetLike" &&
          (sourceType.name === "Set" || sourceType.name === "ReadonlySet")) ||
        (targetType.name === "ReadonlySet" && sourceType.name === "Set" &&
          !this.classStatementsByName.has("Set") && !this.privateModuleInterfaces.has("ReadonlySet"))
      ) {
        return this.isTypeAssignable(
          sourceType.typeArguments?.[0] ?? UNKNOWN_TYPE,
          targetType.typeArguments?.[0] ?? UNKNOWN_TYPE
        );
      }
      if (targetType.name === "ReadonlyMap" && sourceType.name === "Map" &&
        !this.classStatementsByName.has("Map") && !this.privateModuleInterfaces.has("ReadonlyMap")) {
        return this.areNamedTypeArgumentsAssignable(
          this.namedTypeArgumentsWithDefaults(sourceType),
          this.namedTypeArgumentsWithDefaults(targetType)
        );
      }
      if (
        targetType.name === "PromiseLike" &&
        (sourceType.name === "Promise" || sourceType.name === "PromiseLike")
      ) {
        return this.isTypeAssignable(
          sourceType.typeArguments?.[0] ?? UNKNOWN_TYPE,
          targetType.typeArguments?.[0] ?? UNKNOWN_TYPE
        );
      }
      const sameName = sourceType.name === targetType.name || this.sameImportedNominal(sourceType.name, targetType.name);
      if (sameName && sourceType.interfaceDeclaration === targetType.interfaceDeclaration) {
        const sourceTypeArguments = this.namedTypeArgumentsWithDefaults(sourceType);
        const targetTypeArguments = this.namedTypeArgumentsWithDefaults(targetType);
        return this.areNamedTypeArgumentsAssignable(sourceTypeArguments, targetTypeArguments);
      }
      if (this.isNamedTypeAssignableByDeclaration(sourceType, targetType)) {
        return true;
      }
      return this.isNamedTypeStructurallyAssignable(sourceType, targetType);
    }

    if (
      sourceType instanceof BuiltinType &&
      sourceType.name === "string" &&
      targetType instanceof NamedType &&
      (targetType.name === "ArrayLike" || targetType.name === "Iterable") &&
      (targetType.typeArguments?.length ?? 0) === 1
    ) {
      return this.isTypeAssignable(sourceType, targetType.typeArguments![0]!);
    }

    if (isIntType(sourceType) && isNumberType(targetType)) {
      return true;
    }

    if (isLongType(sourceType) && isBigIntType(targetType)) {
      return true;
    }

    // `numeric` is the common supertype of the integer (`int`/`number`) and
    // big-integer (`long`/`bigint`) numeric families.
    if (isNumericType(targetType) && isNumericFamilyType(sourceType)) {
      return true;
    }

    return false;
  }

  private arrayTypeIsAssignableToTuple(
    sourceType: ArrayType,
    targetType: TupleType
  ): boolean {
    if (sourceType.isReadonly === true && targetType.isReadonly !== true) {
      return false;
    }
    if (targetType.elements.length === 0) {
      return false;
    }
    const sourceElementType = sourceType.elementType;
    if (isUnknownType(sourceElementType) || (sourceElementType instanceof BuiltinType && sourceElementType.name === "unknown")) {
      return true;
    }

    const collapsedRestElementType = this.collapsedRestTupleElementType(targetType);
    if (collapsedRestElementType) {
      const fixedElements = targetType.elements.slice(0, -1);
      return fixedElements.every((element) => this.isTypeAssignable(sourceElementType, element))
        && this.isTypeAssignable(sourceElementType, collapsedRestElementType);
    }

    return targetType.elements.every((element) => this.isTypeAssignable(sourceElementType, element));
  }

  private tupleTypeIsAssignableToTuple(
    sourceType: TupleType,
    targetType: TupleType
  ): boolean {
    if (sourceType.isReadonly === true && targetType.isReadonly !== true) {
      return false;
    }

    const collapsedRestElementType = this.collapsedRestTupleElementType(targetType);
    if (!collapsedRestElementType) {
      return sourceType.elements.length === targetType.elements.length
        && sourceType.elements.every((element, index) =>
          this.isTypeAssignable(element, targetType.elements[index]!)
        );
    }

    const fixedElements = targetType.elements.slice(0, -1);
    if (sourceType.elements.length < fixedElements.length) {
      return false;
    }
    return fixedElements.every((element, index) =>
      this.isTypeAssignable(sourceType.elements[index]!, element)
    ) && sourceType.elements.slice(fixedElements.length).every((element) =>
      this.isTypeAssignable(element, collapsedRestElementType)
    );
  }

  private collapsedRestTupleElementType(targetType: TupleType): AnalysisType | null {
    const lastElement = targetType.elements[targetType.elements.length - 1];
    if (!lastElement) {
      return null;
    }
    const normalizedLastElement = this.normalizeLooseNamedType(this.expandTypeAliases(lastElement));
    if (normalizedLastElement instanceof ArrayType) {
      return normalizedLastElement.elementType;
    }
    if (
      normalizedLastElement instanceof NamedType
      && (normalizedLastElement.name === "Array" || normalizedLastElement.name === "ReadonlyArray")
      && namedTypeArgument(normalizedLastElement, 0)
    ) {
      return namedTypeArgument(normalizedLastElement, 0)!;
    }
    return null;
  }

  private isDomNodeAssignableToContainerLikeType(
    sourceType: NamedType,
    targetType: NamedType
  ): boolean {
    if (!this.isDomNodeLikeNamedType(sourceType) || !this.isContainerNodeLikeNamedType(targetType)) {
      return false;
    }
    return true;
  }

  private isDomNodeLikeNamedType(type: NamedType): boolean {
    return type.name === "Node" || this.isNamedTypeAssignableByDeclaration(type, namedType("Node"));
  }

  private isContainerNodeLikeNamedType(type: NamedType): boolean {
    const members = this.resolveNamedTypeMembers(type);
    if (!members) {
      return false;
    }
    for (const memberName of ["nodeType", "parentNode", "firstChild", "childNodes", "contains", "insertBefore", "appendChild", "removeChild"]) {
      if (!members.has(memberName)) {
        return false;
      }
    }
    return true;
  }

  private normalizeLooseNamedType(type: AnalysisType): AnalysisType {
    if (!(type instanceof NamedType)) {
      return type;
    }
    const normalizedName = this.normalizeLooseNamedTypeReference(type.name);
    if (normalizedName !== type.name) {
      return namedType(
        normalizedName,
        type.typeArguments?.map((typeArgument) => this.normalizeLooseNamedType(typeArgument))
      );
    }
    if (isSimpleTypeName(type.name)) return type;
    const computed = this.typeFromComputedTypeNameLoose(type.name);
    if (computed) {
      return computed;
    }
    const functionType = this.functionTypeFromAnnotationText(type.name);
    if (functionType) {
      return functionType;
    }
    const objectType = this.objectTypeFromAnnotationText(type.name);
    if (objectType) {
      return objectType;
    }
    return type;
  }

  private analysisTypeId(type: object): number {
    const existing = this.analysisTypeIds.get(type);
    if (existing !== undefined) return existing;
    const newId = this.nextAnalysisTypeId;
    this.nextAnalysisTypeId += 1;
    this.analysisTypeIds.set(type, newId);
    return newId;
  }

  // A small structural constraint should only instantiate the requested
  // interface members. Index signatures need the complete source, and for
  // wider targets one traversal is cheaper than many individual lookups.
  private sourceMembersForAssignment(
    source: NamedType,
    target: ReadonlyMap<string, AnalysisType>
  ): ReadonlyMap<string, AnalysisType> | null {
    if (target.size === 0 || target.size > 3) return this.resolveNamedTypeMembers(source);
    const selected = new Map<string, AnalysisType>();
    for (const key of target.keys()) {
      if (isDynamicPropertyName(key)) return this.resolveNamedTypeMembers(source);
      const members = this.resolveNamedTypeMembers(source, key);
      if (!members || target.size === 1) return members;
      for (const [name, type] of members) selected.set(name, type);
    }
    return selected;
  }

  private isNamedTypeStructurallyAssignable(
    sourceType: NamedType,
    targetType: NamedType
  ): boolean {
    const declaration = targetType.interfaceDeclaration ?? this.interfaceStatementsByName.get(targetType.name);
    if (declaration?.members.length === 0 && declaration.extendsTypes?.length &&
      !this.classStatementsByName.has(targetType.name)) {
      const substitutions = this.typeParameterSubstitutions(declaration.typeParameters, targetType);
      const satisfiesParents = declaration.extendsTypes.every((parent) => {
        const type = this.typeFromTypeNameLooseWithSubstitutions(parent.name, substitutions);
        return !isSameType(type, targetType) && this.isTypeAssignable(sourceType, type);
      });
      if (satisfiesParents) return true;
    }
    const resolvedTargetMembers = this.resolveNamedTypeMembers(targetType);
    if (!resolvedTargetMembers) {
      return false;
    }
    const targetMembers = this.withOptionalInterfaceMembers(targetType, resolvedTargetMembers);
    const sourceMembers = this.sourceMembersForAssignment(sourceType, targetMembers);
    if (!sourceMembers) {
      return false;
    }
    if (!this.objectPropertiesAreAssignable(sourceMembers, targetMembers)) {
      return false;
    }
    const targetCallables = this.collectInterfaceCallableOverloads(targetType);
    if (targetCallables.length === 0) {
      return true;
    }
    const sourceCallables = this.callableCandidatesFrom(sourceType);
    return sourceCallables.length > 0 && targetCallables.every((targetCallable) =>
      sourceCallables.some((sourceCallable) => this.isTypeAssignable(sourceCallable, targetCallable))
    );
  }

  private isNamedTypeAssignableByDeclaration(
    sourceType: NamedType,
    targetType: NamedType,
    visited = new Set<string>()
  ): boolean {
    const visitKey = `${typeToString(sourceType)}=>${typeToString(targetType)}`;
    if (visited.has(visitKey)) {
      return false;
    }
    visited.add(visitKey);

    for (const parentType of this.directNamedSuperTypes(sourceType)) {
      if (parentType.name === targetType.name) {
        const parentArguments = parentType.typeArguments ?? [];
        const targetArguments = targetType.typeArguments ?? [];
        if (this.areNamedTypeArgumentsAssignable(parentArguments, targetArguments)) {
          return true;
        }
      }
      if (this.isNamedTypeAssignableByDeclaration(parentType, targetType, visited)) {
        return true;
      }
    }

    return false;
  }

  private areNamedTypeArgumentsAssignable(sourceArguments: AnalysisType[], targetArguments: AnalysisType[]): boolean {
    if (targetArguments.length === 0) {
      return true;
    }
    if (sourceArguments.length === targetArguments.length) {
      return sourceArguments.every((sourceArgument, index) =>
        this.isTypeAssignable(sourceArgument, targetArguments[index]!)
      );
    }
    return sourceArguments.length === 0 && targetArguments.every((targetArgument) =>
      targetArgument instanceof BuiltinType && targetArgument.name === "any"
    );
  }

  private namedTypeArgumentsWithDefaults(type: NamedType): AnalysisType[] {
    const typeParameters = this.typeParametersForNamedType(type.name);
    if (!typeParameters || typeParameters.length === 0) {
      return type.typeArguments ?? [];
    }
    const substitutions = this.typeParameterSubstitutions(typeParameters, type);
    return typeParameters.map((parameter) =>
      substitutions.get(parameter.name.name) ?? namedType(parameter.name.name)
    );
  }

  private directNamedSuperTypes(type: NamedType): NamedType[] {
    const parents: NamedType[] = [];

    const classStatement = this.classStatementsByName.get(type.name);
    if (classStatement) {
      const substitutions = this.typeParameterSubstitutions(classStatement.typeParameters, type);
      if (classStatement.extendsType?.name) {
        const parentType = this.ambientImportedClassType(classStatement.extendsType.name, classStatement.extendsType)
          ?? this.baseType(classStatement.extendsType, substitutions);
        if (parentType instanceof NamedType) parents.push(parentType);
      }
      for (const implementedType of classStatement.implementsTypes ?? []) {
        if (!implementedType?.name) continue;
        const parentType = this.typeFromTypeNameLooseWithSubstitutions(implementedType.name, substitutions);
        if (parentType instanceof NamedType) parents.push(parentType);
      }
    }

    const interfaceStatement = this.interfaceStatementsByName.get(type.name);
    if (interfaceStatement) {
      const substitutions = this.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
      const separator = type.name.lastIndexOf(".");
      const namespace = separator >= 0 ? type.name.slice(0, separator) : "";
      for (const parentTypeName of interfaceStatement.extendsTypes ?? []) {
        if (!parentTypeName?.name) continue;
        const baseName = parseTypeNameShape(parentTypeName.name).baseName;
        const reference = namespace && !baseName.includes(".") && this.knownNamedTypeExists(`${namespace}.${baseName}`)
          ? `${namespace}.${parentTypeName.name}`
          : parentTypeName.name;
        const parentType = this.ambientImportedClassType(parentTypeName.name, parentTypeName)
          ?? this.typeFromTypeNameLooseWithSubstitutions(reference, substitutions);
        if (parentType instanceof NamedType) parents.push(parentType);
      }
    }

    return parents;
  }

  private namedSuperTypeWithName(
    type: NamedType,
    targetName: string,
    visited = new Set<string>()
  ): NamedType | null {
    const visitKey = type.name;
    if (visited.has(visitKey)) {
      return null;
    }
    visited.add(visitKey);

    for (const parentType of this.directNamedSuperTypes(type)) {
      if (parentType.name === targetName) {
        return parentType;
      }
      const inheritedMatch = this.namedSuperTypeWithName(parentType, targetName, visited);
      if (inheritedMatch) {
        return inheritedMatch;
      }
    }
    return null;
  }

  private publicInstanceProperties(
    type: NamedType,
    members: ReadonlyMap<string, AnalysisType>
  ): ReadonlyMap<string, AnalysisType> {
    if (!this.classStatementsByName.has(type.name)) {
      return members;
    }
    const properties = new Map<string, AnalysisType>();
    for (const [name, memberType] of members) {
      const propertyName = normalizePropertyName(name);
      const declaration = this.findClassMember(type.name, propertyName, new Set(), false, true)?.member
        ?? this.findClassMember(type.name, propertyName)?.member;
      if (!declaration || (
        (!("isStatic" in declaration) || declaration.isStatic !== true)
        && classMemberAccess(propertyName, declaration.accessModifier) === "public"
      )) {
        properties.set(name, memberType);
      }
    }
    return properties;
  }

  private objectPropertiesAreAssignable(
    sourceProperties: ReadonlyMap<string, AnalysisType>,
    targetProperties: ReadonlyMap<string, AnalysisType>
  ): boolean {
    const explicitTargetPropertyNames = new Set<string>();
    const dynamicTargetPropertyTypes: AnalysisType[] = [];
    for (const [propertyName, targetPropertyType] of targetProperties) {
      if (isDynamicPropertyName(propertyName)) {
        dynamicTargetPropertyTypes.push(targetPropertyType);
      } else {
        explicitTargetPropertyNames.add(normalizePropertyName(propertyName));
      }
    }

    for (const [propertyName, targetPropertyType] of targetProperties) {
      if (isDynamicPropertyName(propertyName)) continue;
      const sourcePropertyType = propertyTypeFrom(sourceProperties, propertyName);
      if (!sourcePropertyType) {
        if (propertyTypeAllowsUndefined(targetPropertyType)) {
          continue;
        }
        return false;
      }
      if (this.isPropertyAssignableToTargetType(sourcePropertyType, targetPropertyType)) {
        continue;
      }
      return false;
    }

    if (dynamicTargetPropertyTypes.length === 0) {
      return true;
    }

    for (const [sourcePropertyName, sourcePropertyType] of sourceProperties) {
      if (explicitTargetPropertyNames.has(normalizePropertyName(sourcePropertyName))) {
        continue;
      }
      if (!dynamicTargetPropertyTypes.some((dynamicTargetPropertyType) =>
        this.isPropertyAssignableToTargetType(sourcePropertyType, dynamicTargetPropertyType)
      )) {
        return false;
      }
    }
    return true;
  }

  private optionalInterfaceMemberNames(
    type: NamedType,
    visited = new Set<string>()
  ): Set<string> {
    const result = new Set<string>();
    if (visited.has(type.name)) return result;
    visited.add(type.name);
    const statement = this.interfaceStatementsByName.get(type.name);
    if (!statement) return result;
    for (const member of statement.members) {
      if (member.optional === true) result.add(member.name.name);
    }
    const substitutions = this.typeParameterSubstitutions(statement.typeParameters, type);
    for (const parent of statement.extendsTypes ?? []) {
      const resolved = this.typeFromTypeNameLooseWithSubstitutions(parent.name, substitutions);
      if (!(resolved instanceof NamedType)) continue;
      for (const name of this.optionalInterfaceMemberNames(resolved, visited)) result.add(name);
    }
    return result;
  }

  private withOptionalInterfaceMembers(
    type: NamedType,
    members: ReadonlyMap<string, AnalysisType>
  ): ReadonlyMap<string, AnalysisType> {
    const optionalNames = this.optionalInterfaceMemberNames(type);
    if (optionalNames.size === 0) return members;
    const result = new Map(members);
    for (const name of optionalNames) {
      const memberType = result.get(name);
      if (memberType && !propertyTypeAllowsUndefined(memberType)) {
        result.set(name, unionType([memberType, builtinType("undefined")]));
      }
    }
    return result;
  }

  private isPropertyAssignableToTargetType(sourceType: AnalysisType, targetType: AnalysisType): boolean {
    if (
      isUnknownType(targetType)
      || (targetType instanceof BuiltinType && targetType.name === "unknown")
      || (targetType instanceof NamedType && targetType.name === "unknown")
    ) {
      return true;
    }
    if (
      sourceType instanceof UnionType
      && sourceType.types.length > 0
      && sourceType.types.every((member) => member instanceof FunctionType)
    ) {
      const definedTargetType = propertyTypeWithoutUndefined(targetType) ?? targetType;
      return sourceType.types.some((member) => this.isTypeAssignable(member, definedTargetType));
    }
    if (this.isTypeAssignable(sourceType, targetType)) {
      return true;
    }
    const definedTargetType = propertyTypeWithoutUndefined(targetType);
    return definedTargetType ? this.isTypeAssignable(sourceType, definedTargetType) : false;
  }

  // A guard inside the body can narrow a parameter in the local scope.
  // Capture the public signature before visiting statements and only fill
  // in the inferred return type afterwards.
  private captureFunctionSignature(
    parameters: FunctionParameter[],
    scope: Scope,
    typeParameters: TypeParameter[],
    returnTypeText?: string
  ): (result: AnalysisType) => FunctionType {
    const params = parameters.filter(parameter => !parameter.thisParameter).map(parameter => new FunctionTypeParameter(
      bindingNameText(parameter.name),
      this.functionParameterType(parameter, scope),
      undefined,
      parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
      parameter.rest === true
    ));
    const predicate = returnTypeText && parseTypePredicateTarget(returnTypeText) ? namedType(returnTypeText) : undefined;
    const names = typeParameterNameList(typeParameters);
    const constraints = this.typeParameterConstraintMap(typeParameters, scope);
    const defaults = this.typeParameterDefaultMap(typeParameters, scope);
    const assertion = this.assertionTypeFromText(returnTypeText, scope);
    const constant = constTypeParameterNameSet(typeParameters);
    return result => functionType(params, predicate ?? result, names, constraints, defaults, assertion, constant);
  }

  private functionParameterType(parameter: FunctionParameter, scope: Scope): AnalysisType {
    if (parameter.typeAnnotation) {
      return this.resolveTypeAnnotation(parameter.typeAnnotation, scope) ?? UNKNOWN_TYPE;
    }
    const patternType = this.bindingPatternAnnotationType(parameter.name, scope);
    if (patternType) {
      return patternType;
    }
    const symbolType = scope.symbols.get(bindingNameText(parameter.name))?.type ?? UNKNOWN_TYPE;
    if (!isUnknownType(symbolType) || !parameter.defaultValue) {
      return symbolType;
    }
    const cachedDefaultType = this.expressionTypes.get(parameter.defaultValue);
    if (cachedDefaultType && !isUnknownType(cachedDefaultType)) {
      return cachedDefaultType;
    }
    return this.visitExpression(parameter.defaultValue, scope);
  }

  private assertionTypeFromText(
    returnTypeText: string | undefined,
    scope: Scope
  ): { target: string; type?: AnalysisType } | undefined {
    if (!returnTypeText) {
      return undefined;
    }
    const parsed = parseAssertionTypePredicateText(returnTypeText);
    if (!parsed) {
      return undefined;
    }
    return {
      target: parsed.targetText,
      ...(parsed.assertedTypeText
        ? { type: this.resolveTypeNameText(parsed.assertedTypeText, scope.node, scope, false) }
        : {})
    };
  }

  private bindingPatternAnnotationType(binding: BindingName, scope: Scope): AnalysisType | null {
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
          ? this.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
          : this.bindingPatternAnnotationType(element.name, scope);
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
        ? this.resolveTypeAnnotation(element.typeAnnotation, scope) ?? UNKNOWN_TYPE
        : this.bindingPatternAnnotationType(element.name, scope);
      elements[index] = annotatedType ?? UNKNOWN_TYPE;
      if (annotatedType) {
        hasTypedElement = true;
      }
    }
    return hasTypedElement ? tupleType(elements) : null;
  }

  private typeParameterConstraintMap(
    typeParameters: TypeParameter[],
    scope: Scope
  ): ReadonlyMap<string, AnalysisType> | undefined {
    return this.withTypeParametersResult(typeParameterNameList(typeParameters), () => {
      const constraints = new Map<string, AnalysisType>();
      for (const typeParameter of typeParameters) {
        if (!typeParameter.constraint) continue;
        constraints.set(
          typeParameter.name.name,
          this.resolveTypeAnnotation(typeParameter.constraint, scope) ?? UNKNOWN_TYPE
        );
      }
      return constraints.size > 0 ? constraints : undefined;
    });
  }

  private typeParameterDefaultMap(
    typeParameters: TypeParameter[],
    scope: Scope
  ): ReadonlyMap<string, AnalysisType> | undefined {
    return this.withTypeParametersResult(typeParameterNameList(typeParameters), () => {
      const defaults = new Map<string, AnalysisType>();
      for (const typeParameter of typeParameters) {
        if (!typeParameter.defaultType) continue;
        defaults.set(
          typeParameter.name.name,
          this.resolveTypeAnnotation(typeParameter.defaultType, scope) ?? UNKNOWN_TYPE
        );
      }
      return defaults.size > 0 ? defaults : undefined;
    });
  }

  private typeFromAnnotationLooseWithTypeParameters(
    typeAnnotation: Identifier | undefined,
    localTypeParameterNames: readonly string[],
    contextualThisType?: string | NamedType,
    preserveDirectIndexedObjectParameter: boolean = false
  ): AnalysisType | undefined {
    if (!typeAnnotation) {
      return undefined;
    }
    return this.withTypeOrigin(typeAnnotation, () => this.typeFromTypeNameLooseWithTypeParameters(
      typeAnnotation.name,
      new Set(localTypeParameterNames),
      contextualThisType,
      preserveDirectIndexedObjectParameter
    ));
  }

  private typeFromTypeNameLooseWithTypeParameters(
    typeName: string,
    localTypeParameterNames: ReadonlySet<string>,
    contextualThisType?: string | NamedType,
    preserveDirectIndexedObjectParameter: boolean = false
  ): AnalysisType | undefined {
    if (!typeName) {
      return undefined;
    }
    const normalizedTypeName = typeName.trim();
    if (BUILTIN_TYPE_NAMES.has(normalizedTypeName)) {
      return builtinType(normalizedTypeName as BuiltinTypeName);
    }
    const referencesLocalTypeParameter = this.referencesTypeParameterWord(normalizedTypeName, localTypeParameterNames);
    if (isSimpleTypeName(normalizedTypeName)) {
      return this.typeFromNamedShapeWithTypeParameters(
        typeName,
        localTypeParameterNames,
        referencesLocalTypeParameter,
        contextualThisType,
        preserveDirectIndexedObjectParameter
      );
    }
    const functionType = this.functionTypeFromAnnotationText(
      typeName,
      localTypeParameterNames,
      contextualThisType
    );
    if (functionType) {
      return functionType;
    }
    if (referencesLocalTypeParameter && parseConditionalTypeText(normalizedTypeName)) {
      return namedType(normalizedTypeName);
    }
    if (normalizedTypeName === "this" && contextualThisType) {
      return typeof contextualThisType === "string" ? this.typeFromTypeNameLoose(contextualThisType) : contextualThisType;
    }
    const mappedBody = normalizedTypeName.startsWith("{") && normalizedTypeName.endsWith("}")
      ? normalizedTypeName.slice(1, -1).trim().replace(/;$/, "").trim()
      : "";
    if (
      mappedBody &&
      parseMappedTypeMemberText(mappedBody) &&
      referencesLocalTypeParameter
    ) {
      return namedType(normalizedTypeName);
    }
    const objectType = referencesLocalTypeParameter && !normalizedTypeName.startsWith("{")
      ? null
      : this.objectTypeFromAnnotationText(typeName, localTypeParameterNames, preserveDirectIndexedObjectParameter);
    if (objectType) {
      return objectType;
    }
    const unionParts = splitTopLevelTypeText(normalizedTypeName, "|");
    if (unionParts.length > 1) {
      return unionType(unionParts.map((part): AnalysisType =>
        this.typeFromTypeNameLooseWithTypeParameters(part, localTypeParameterNames, contextualThisType, preserveDirectIndexedObjectParameter) ?? UNKNOWN_TYPE
      ));
    }
    const intersectionParts = splitTopLevelTypeText(normalizedTypeName, "&");
    if (intersectionParts.length > 1) {
      return this.intersectionWithNonNullishObjectIdentity(
        intersectionParts.map((part): AnalysisType =>
          this.typeFromTypeNameLooseWithTypeParameters(part, localTypeParameterNames, contextualThisType, preserveDirectIndexedObjectParameter) ?? UNKNOWN_TYPE
        )
      );
    }
    const typeQueryType = this.typeFromTypeQueryNameLoose(typeName);
    if (typeQueryType) {
      return typeQueryType;
    }
    const readonlyContainer: ReadonlyContainerTypeText | null = parseReadonlyContainerTypeText(normalizedTypeName);
    if (readonlyContainer?.kind === "tuple") {
      return tupleFromAnnotation(readonlyContainer, (part) => this.typeFromTypeNameLooseWithTypeParameters(
        part, localTypeParameterNames, contextualThisType, preserveDirectIndexedObjectParameter
      ) ?? UNKNOWN_TYPE);
    }
    if (readonlyContainer?.kind === "array" && readonlyContainer.elementTypeText) {
      return arrayType(
        this.typeFromTypeNameLooseWithTypeParameters(
          readonlyContainer.elementTypeText,
          localTypeParameterNames,
          contextualThisType,
          preserveDirectIndexedObjectParameter
        ) ?? UNKNOWN_TYPE,
        true
      );
    }
    const optionalSuffix = splitOptionalTypeSuffix(normalizedTypeName);
    if (optionalSuffix.optional) {
      return unionType([
        this.typeFromTypeNameLooseWithTypeParameters(
          optionalSuffix.typeName,
          localTypeParameterNames,
          contextualThisType,
          preserveDirectIndexedObjectParameter
        ) ?? UNKNOWN_TYPE,
        builtinType("undefined")
      ]);
    }
    const arraySuffix = splitArraySuffixTypeName(normalizedTypeName);
    if (arraySuffix) {
      let elementType = this.typeFromTypeNameLooseWithTypeParameters(
        arraySuffix.elementTypeName,
        localTypeParameterNames,
        contextualThisType,
        preserveDirectIndexedObjectParameter
      ) ?? UNKNOWN_TYPE;
      for (let i = 0; i < arraySuffix.arrayDepth; i += 1) {
        elementType = arrayType(elementType);
      }
      return elementType;
    }
    const literal = resolveLiteralTypeName(normalizedTypeName);
    if (literal) {
      return literal;
    }
    if (normalizedTypeName.startsWith("keyof ")) {
      const keyofTargetText = normalizedTypeName.slice("keyof ".length).trim();
      if (this.referencesTypeParameterWord(keyofTargetText, localTypeParameterNames)) {
        return namedType(normalizedTypeName);
      }
      const targetType = this.typeFromTypeNameLooseWithTypeParameters(
        keyofTargetText,
        localTypeParameterNames,
        contextualThisType,
        preserveDirectIndexedObjectParameter
      ) ?? UNKNOWN_TYPE;
      return this.keyofType(targetType);
    }
    const indexedAccess = splitIndexedAccessTypeName(normalizedTypeName);
    if (indexedAccess) {
      if (
        (preserveDirectIndexedObjectParameter && localTypeParameterNames.has(indexedAccess.objectTypeName.trim()))
        || localTypeParameterNames.has(indexedAccess.indexTypeName.trim())
      ) {
        return namedType(normalizedTypeName);
      }
      const objectType = this.typeFromTypeNameLooseWithTypeParameters(
        indexedAccess.objectTypeName,
        localTypeParameterNames,
        contextualThisType,
        preserveDirectIndexedObjectParameter
      ) ?? UNKNOWN_TYPE;
      const indexType = this.typeFromTypeNameLooseWithTypeParameters(
        indexedAccess.indexTypeName,
        localTypeParameterNames,
        contextualThisType,
        preserveDirectIndexedObjectParameter
      ) ?? UNKNOWN_TYPE;
      return this.indexedAccessType(objectType, indexType);
    }
    const computedType = referencesLocalTypeParameter
      ? null
      : this.typeFromComputedTypeNameLoose(typeName);
    if (computedType) {
      return computedType;
    }
    if (looksLikeFunctionTypeAnnotation(typeName)) {
      return UNKNOWN_TYPE;
    }
    if (
      normalizedTypeName.startsWith("[")
      && normalizedTypeName.endsWith("]")
      && !splitIndexedAccessTypeName(normalizedTypeName)
    ) {
      return tupleFromAnnotation(normalizedTypeName, (part) => this.typeFromTypeNameLooseWithTypeParameters(
        part, localTypeParameterNames, contextualThisType, preserveDirectIndexedObjectParameter
      ) ?? UNKNOWN_TYPE);
    }
    return this.typeFromNamedShapeWithTypeParameters(
      typeName,
      localTypeParameterNames,
      referencesLocalTypeParameter,
      contextualThisType,
      preserveDirectIndexedObjectParameter
    );
  }

  private typeFromNamedShapeWithTypeParameters(
    typeName: string,
    localTypeParameterNames: ReadonlySet<string>,
    referencesLocalTypeParameter: boolean,
    contextualThisType?: string | NamedType,
    preserveDirectIndexedObjectParameter: boolean = false
  ): AnalysisType {
    const parsed = parseTypeNameShape(typeName.trim());
    const resolvedTypeArguments = parsed.typeArguments.map((typeArgument): AnalysisType =>
      this.typeFromTypeNameLooseWithTypeParameters(typeArgument, localTypeParameterNames, contextualThisType, preserveDirectIndexedObjectParameter) ?? UNKNOWN_TYPE
    );
    if (BUILTIN_TYPE_NAMES.has(parsed.baseName)) {
      let resolved: AnalysisType = builtinType(parsed.baseName as BuiltinTypeName);
      for (let i = 0; i < parsed.arrayDepth; i += 1) {
        resolved = arrayType(resolved);
      }
      return resolved;
    }
    if (localTypeParameterNames.has(parsed.baseName) || this.isActiveTypeParameter(parsed.baseName)) {
      let resolved: AnalysisType = namedType(parsed.baseName, resolvedTypeArguments);
      for (let i = 0; i < parsed.arrayDepth; i += 1) {
        resolved = arrayType(resolved);
      }
      return resolved;
    }
    // A polymorphic receiver is also a type parameter. Expanding its
    // arguments here erases the aliases carried through wrappers like Box<this>.
    if (referencesLocalTypeParameter || (contextualThisType instanceof NamedType && /\bthis\b/.test(typeName))) {
      let resolved: AnalysisType = namedType(parsed.baseName, resolvedTypeArguments);
      for (let i = 0; i < parsed.arrayDepth; i += 1) {
        resolved = arrayType(resolved);
      }
      return resolved;
    }
    const receiverName = contextualThisType instanceof NamedType ? contextualThisType.name : contextualThisType;
    const contextualNamespaceSeparator = receiverName?.lastIndexOf(".") ?? -1;
    const contextualNamespace = contextualNamespaceSeparator > 0
      ? receiverName!.slice(0, contextualNamespaceSeparator)
      : "";
    const qualifiedBaseName = contextualNamespace === "Intl" && !parsed.baseName.includes(".")
      ? `${contextualNamespace}.${parsed.baseName}`
      : parsed.baseName;
    if (qualifiedBaseName !== parsed.baseName && this.knownNamedTypeExists(qualifiedBaseName)) {
      let resolved: AnalysisType = namedType(qualifiedBaseName, resolvedTypeArguments);
      for (let i = 0; i < parsed.arrayDepth; i += 1) {
        resolved = arrayType(resolved);
      }
      if (this.typeContainsTypeParameterReference(resolved, localTypeParameterNames)) {
        return resolved;
      }
      return this.expandTypeAliases(resolved);
    }
    if (this.knownNamedTypeExists(parsed.baseName)) {
      let resolved: AnalysisType = namedType(parsed.baseName, resolvedTypeArguments);
      for (let i = 0; i < parsed.arrayDepth; i += 1) {
        resolved = arrayType(resolved);
      }
      if (this.typeContainsTypeParameterReference(resolved, localTypeParameterNames)) {
        return resolved;
      }
      return this.expandTypeAliases(resolved);
    }
    return this.typeFromTypeNameLoose(typeName);
  }


  private typeParameterConstraintMapLoose(
    typeParameters: readonly TypeParameter[],
    localTypeParameterNames: readonly string[],
    contextualThisType?: string | NamedType
  ): ReadonlyMap<string, AnalysisType> | undefined {
    const constraints = new Map<string, AnalysisType>();
    for (const typeParameter of typeParameters) {
      if (!typeParameter.constraint) {
        continue;
      }
      constraints.set(typeParameter.name.name, this.typeFromAnnotationLooseWithTypeParameters(
        typeParameter.constraint,
        localTypeParameterNames,
        contextualThisType
      ) ?? UNKNOWN_TYPE);
    }
    return constraints.size > 0 ? constraints : undefined;
  }

  private typeParameterDefaultMapLoose(
    typeParameters: readonly TypeParameter[],
    localTypeParameterNames: readonly string[],
    contextualThisType?: string | NamedType
  ): ReadonlyMap<string, AnalysisType> | undefined {
    const defaults = new Map<string, AnalysisType>();
    for (const typeParameter of typeParameters) {
      if (!typeParameter.defaultType) {
        continue;
      }
      defaults.set(typeParameter.name.name, this.typeFromAnnotationLooseWithTypeParameters(
        typeParameter.defaultType,
        localTypeParameterNames,
        contextualThisType
      ) ?? UNKNOWN_TYPE);
    }
    return defaults.size > 0 ? defaults : undefined;
  }

  private applyCallArgumentContext(
    call: CallExpression,
    scope: Scope,
    calleeType: FunctionType,
    argumentTypes: AnalysisType[],
    refineCalleeType?: (argumentTypes: AnalysisType[], nextArgumentIndex: number) => FunctionType
  ): AnalysisType[] {
    let contextualArgumentTypes: AnalysisType[] | undefined;
    let activeCalleeType = calleeType;

    for (let index = 0; index < call.args.length; index += 1) {
      const argument = call.args[index]!;
      const contextualExpectedType = this.contextualExpectedTypeForCallArgument(
        argument,
        this.expectedTypeForCallArgument(activeCalleeType, index),
        activeCalleeType.typeParameters ?? []
      );
      if (!contextualExpectedType) {
        continue;
      }

      if (argument instanceof ArrowFunctionExpression) {
        const expectedFunction = this.contextualFunctionExpectedType(contextualExpectedType);
        const receiver = expectedFunction
          ? expectedFunction.parameters.find((parameter) => parameter.receiver === true)
          : undefined;
        if (receiver) {
          const arrow = argument as ArrowFunctionExpression;
          this.receiverLambdas.set(arrow, new ReceiverLambdaInfo(
            receiver.type,
            this.receiverLabelForCall(call),
            this.hasImplicitReceiverAlias(arrow, expectedFunction)
          ));
        }
      }

      let contextualArgumentType = this.visitExpression(argument, scope, contextualExpectedType);
      if (contextualArgumentType instanceof FunctionType && contextualArgumentType.typeParameters?.length) {
        const callback = this.contextualFunctionExpectedType(contextualExpectedType);
        if (callback && !callback.typeParameters?.length) {
          const instantiated = this.instantiateFunctionType(
            contextualArgumentType, [], callback.parameters.map(parameter => parameter.type)
          );
          if (this.validateTypes) this.validateFunctionTypeArgumentConstraints(contextualArgumentType, instantiated, argument);
          contextualArgumentType = instantiated;
        }
      }
      if (!contextualArgumentTypes) {
        contextualArgumentTypes = [...argumentTypes];
      }
      contextualArgumentTypes[index] = contextualArgumentType;
      if (refineCalleeType && index + 1 < call.args.length) {
        activeCalleeType = refineCalleeType(contextualArgumentTypes, index + 1);
      }
    }

    return contextualArgumentTypes ?? argumentTypes;
  }

  private deferContextualCallArgumentInference(
    call: CallExpression,
    calleeType: FunctionType,
    argumentTypes: AnalysisType[],
    fromIndex: number = 0
  ): AnalysisType[] {
    if (!calleeType.typeParameters?.length) return argumentTypes;
    let deferred: AnalysisType[] | null = null;
    for (let index = 0; index < call.args.length; index += 1) {
      const argument = call.args[index]!;
      if (index < fromIndex) {
        continue;
      }
      const expectedType = this.expectedTypeForCallArgument(calleeType, index);
      const constrainedExpectedType = expectedType instanceof NamedType
        ? calleeType.typeParameterConstraints?.get(expectedType.name)
        : undefined;
      const contextualFunctionType = expectedType instanceof FunctionType
        ? expectedType
        : constrainedExpectedType
          ? this.contextualFunctionExpectedType(constrainedExpectedType)
          : expectedType
            ? this.contextualFunctionExpectedType(expectedType)
            : null;
      const shouldDefer = argument instanceof CallExpression || argument instanceof NewExpression
        ? contextualFunctionType !== null
        : this.isFunctionLikeExpression(argument) && contextualFunctionType !== null && (
            constrainedExpectedType !== undefined ||
            !!argument.typeParameters?.length ||
            argument.parameters.every((parameter) => parameter.typeAnnotation === undefined)
          );
      if (
        !expectedType ||
        !shouldDefer
      ) {
        continue;
      }
      deferred ??= [...argumentTypes];
      deferred[index] = UNKNOWN_TYPE;
    }
    return deferred ?? argumentTypes;
  }

  private expectedTypeForCallArgument(calleeType: FunctionType, index: number): AnalysisType | undefined {
    const lastParameter = calleeType.parameters.at(-1);
    const restParameter = lastParameter?.rest === true ? lastParameter : undefined;
    const fixedParameterCount = restParameter
      ? calleeType.parameters.length - 1
      : calleeType.parameters.length;
    if (restParameter && index >= fixedParameterCount) {
      const restIndex: number = index - fixedParameterCount;
      return this.restParameterExpectedTypeAt(restParameter.type, restIndex);
    }
    const parameter = calleeType.parameters[index];
    return parameter ? this.expectedTypeForFunctionParameter(parameter) : undefined;
  }

  private expectedTypeForFunctionParameter(
    parameter: FunctionTypeParameter,
    expectedType: AnalysisType = parameter.type
  ): AnalysisType {
    if (
      parameter.optional !== true ||
      parameter.rest === true ||
      propertyTypeAllowsUndefined(expectedType)
    ) {
      return expectedType;
    }
    return unionType([expectedType, builtinType("undefined")]);
  }

  private receiverLabelForCall(call: CallExpression): string {
    if (call.callee instanceof Identifier) {
      return (call.callee as Identifier).name;
    }
    if (call.callee instanceof MemberExpression) {
      const property = (call.callee as MemberExpression).property;
      if (property instanceof Identifier) return (property as Identifier).name;
    }
    return "receiver";
  }

  private hasImplicitBraceLambdaParameter(arrow: ArrowFunctionExpression): boolean {
    if (arrow.parameters.length !== 1) return false;
    const parameter = arrow.parameters[0];
    return parameter !== undefined &&
      parameter.name instanceof Identifier &&
      (parameter.name as Identifier).name === "it" &&
      parameter.firstToken?.type === TokenType.SYMBOL &&
      parameter.firstToken.value === "{";
  }

  private hasImplicitReceiverAlias(
    arrow: ArrowFunctionExpression,
    expectedFunctionType: FunctionType | null | undefined
  ): boolean {
    return this.hasImplicitBraceLambdaParameter(arrow) &&
      expectedFunctionType !== null &&
      expectedFunctionType !== undefined &&
      expectedFunctionType.parameters.every((parameter) => parameter.receiver === true);
  }

  private contextualExpectedTypeForCallArgument(
    argument: Expr,
    expectedParameterType: AnalysisType | undefined,
    typeParameters: string[]
  ): AnalysisType | null {
    if (!expectedParameterType) {
      return null;
    }
    const contextualType = this.contextualTypeForExpressionArgument(argument, expectedParameterType);
    return contextualType
      ? this.contextualTypeWithoutUnresolvedReturnType(contextualType, typeParameters)
      : null;
  }

  private preserveCallLiteralArgumentTypes(args: readonly Expr[], argumentTypes: AnalysisType[]): AnalysisType[] {
    let preserved = argumentTypes;
    for (let index = 0; index < args.length; index += 1) {
      if (args[index] instanceof IntLiteral || args[index] instanceof FloatLiteral) {
        continue;
      }
      const narrowed = this.literalArgumentType(args[index]!, argumentTypes[index] ?? UNKNOWN_TYPE);
      if (narrowed === argumentTypes[index]) {
        continue;
      }
      if (preserved === argumentTypes) {
        preserved = [...argumentTypes];
      }
      preserved[index] = narrowed;
    }
    return preserved;
  }

  private classConstructorInferenceArgumentTypes(
    args: readonly Expr[],
    argumentTypes: AnalysisType[],
    scope: Scope
  ): AnalysisType[] {
    let inferred: AnalysisType[] | null = null;
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index];
      if (!(argument instanceof Identifier)) {
        continue;
      }
      const classStatement = this.classStatementsByName.get(argument.name);
      if (!classStatement) {
        continue;
      }
      inferred ??= [...argumentTypes];
      inferred[index] = this.constructorFunctionType(classStatement, scope);
    }
    return inferred ?? argumentTypes;
  }

  private literalSensitiveInferenceArgumentTypes(
    calleeType: FunctionType,
    args: readonly Expr[],
    argumentTypes: AnalysisType[]
  ): AnalysisType[] {
    const constraints = calleeType.typeParameterConstraints;
    if (args.length === 0) {
      return argumentTypes;
    }
    let preserved = argumentTypes;
    for (let index = 0; index < args.length && index < calleeType.parameters.length; index += 1) {
      const argument = args[index]!;
      const parameterType = calleeType.parameters[index]?.type;
      const referencedConstParameter = parameterType && calleeType.constTypeParameters
        ? this.typeContainsTypeParameterReference(parameterType, calleeType.constTypeParameters)
        : false;
      if (argument instanceof ArrayLiteral) {
        const narrowed = this.tupleTypeFromArrayLiteral(argument as ArrayLiteral, referencedConstParameter);
        if (narrowed !== argumentTypes[index]) {
          if (preserved === argumentTypes) preserved = [...argumentTypes];
          preserved[index] = narrowed;
        }
      }
      if (referencedConstParameter && !(argument instanceof ArrayLiteral)) {
        const narrowed = this.literalArgumentType(argument, argumentTypes[index] ?? UNKNOWN_TYPE);
        if (narrowed !== argumentTypes[index]) {
          if (preserved === argumentTypes) preserved = [...argumentTypes];
          preserved[index] = narrowed;
        }
      }
      if (!constraints) {
        continue;
      }
      if (!parameterType) {
        continue;
      }
      const referencedTypeParameters = (calleeType.typeParameters ?? []).filter((name) =>
        this.typeContainsTypeParameterReference(parameterType, new Set([name]))
      );
      if (
        argument instanceof StringLiteral
        && referencedTypeParameters.some((name) => constraints.has(name))
      ) {
        const narrowed = this.literalArgumentType(argument, argumentTypes[index] ?? UNKNOWN_TYPE);
        if (narrowed !== argumentTypes[index]) {
          if (preserved === argumentTypes) preserved = [...argumentTypes];
          preserved[index] = narrowed;
        }
      }
      const parameterName = parameterType instanceof NamedType && constraints.has(parameterType.name)
        ? parameterType.name
        : referencedTypeParameters.length === 1
          ? referencedTypeParameters[0]
          : undefined;
      const constraint = parameterName ? constraints.get(parameterName) : undefined;
      const directPrimitiveConstraint = parameterType instanceof NamedType
        && parameterName === parameterType.name
        && constraint instanceof BuiltinType
        && ["string", "number", "boolean"].includes(constraint.name);
      if (!constraint || (!directPrimitiveConstraint && !this.expectedTypeDependsOnLiteral(constraint))) {
        continue;
      }
      const narrowed = this.literalArgumentType(argument, argumentTypes[index] ?? UNKNOWN_TYPE);
      if (narrowed === argumentTypes[index]) {
        continue;
      }
      if (preserved === argumentTypes) {
        preserved = [...argumentTypes];
      }
      preserved[index] = narrowed;
    }
    return preserved;
  }

  private literalArgumentType(argument: Expr, fallback: AnalysisType): AnalysisType {
    if (argument instanceof NamedArgument) {
      return this.literalArgumentType((argument as NamedArgument).value, fallback);
    }
    switch (argument.kind) {
      case NodeKind.StringLiteral:
        return literalType("string", (argument as StringLiteral).value);
      case NodeKind.BooleanLiteral:
        return literalType("boolean", (argument as BooleanLiteral).value);
      case NodeKind.IntLiteral:
        return (argument as IntLiteral).explicitInt === true
          ? builtinType("int")
          : literalType("number", (argument as IntLiteral).value);
      case NodeKind.FloatLiteral:
        return literalType("number", (argument as FloatLiteral).value);
      case NodeKind.UnaryExpression: {
        const unary = argument as UnaryExpression;
        if (unary.operator !== "+" && unary.operator !== "-") {
          return fallback;
        }
        if (unary.argument instanceof IntLiteral && unary.argument.explicitInt !== true) {
          const value = unary.argument.value;
          return literalType("number", unary.operator === "-" ? -value : value);
        }
        if (unary.argument instanceof FloatLiteral) {
          const value = unary.argument.value;
          return literalType("number", unary.operator === "-" ? -value : value);
        }
        return fallback;
      }
      case NodeKind.ObjectLiteral: {
        let changed = false;
        const properties = new Map<string, AnalysisType>();
        if (fallback instanceof ObjectType) {
          const objectFallback = fallback as ObjectType;
          for (const propertyName of objectFallback.properties.keys()) {
            properties.set(propertyName, objectFallback.properties.get(propertyName)!);
          }
        }
        for (const property of (argument as ObjectLiteral).properties) {
          if (!(property instanceof ObjectProperty)) {
            continue;
          }
          const objectProperty = property as ObjectProperty;
          const propertyName = this.staticObjectPropertyName(objectProperty);
          if (!propertyName) {
            continue;
          }
          const currentType = properties.get(propertyName) ?? this.expressionTypes.get(objectProperty.value) ?? UNKNOWN_TYPE;
          const narrowedType = this.literalArgumentType(objectProperty.value, currentType);
          changed = changed || narrowedType !== currentType || !(fallback instanceof ObjectType);
          properties.set(propertyName, narrowedType);
        }
        if (!changed) {
          return fallback;
        }
        return objectTypeWithProperties(properties);
      }
      default:
        return fallback;
    }
  }

  private constAssertionType(argument: Expr, fallback: AnalysisType): AnalysisType {
    if (!(argument instanceof ArrayLiteral)) {
      return this.literalArgumentType(argument, fallback);
    }
    const elements = argument.elements.map((element): AnalysisType => {
      if (element instanceof ArrayHole) {
        return builtinType("undefined");
      }
      const currentType = this.expressionTypes.get(element) ?? UNKNOWN_TYPE;
      if (element instanceof SpreadExpression) {
        return spreadArgumentElementType(currentType);
      }
      return this.constAssertionType(element, currentType);
    });
    return tupleType(elements, true);
  }

  private transformTypeMap(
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

  private contextualTypeWithoutUnresolvedReturnType(
    expectedType: AnalysisType,
    typeParameters: string[]
  ): AnalysisType {
    if (expectedType instanceof FunctionType) {
      return functionType(
        expectedType.parameters.map((parameter) => new FunctionTypeParameter(
          parameter.name,
          this.contextualTypeWithoutUnresolvedReturnType(parameter.type, typeParameters),
          parameter.receiver || undefined,
          parameter.optional,
          parameter.rest || undefined
        )),
        this.shouldEraseContextualFunctionReturnType(expectedType.returnType, typeParameters)
          ? UNKNOWN_TYPE
          : expectedType.returnType,
        expectedType.typeParameters,
        expectedType.typeParameterConstraints,
        expectedType.typeParameterDefaults,
        expectedType.assertion,
        expectedType.constTypeParameters
      );
    }
    if (expectedType instanceof ObjectType) {
      return objectTypeWithProperties(
        this.transformTypeMap(
          expectedType.properties,
          (propertyType) => this.contextualTypeWithoutUnresolvedReturnType(propertyType, typeParameters)
        )!,
        expectedType.propertyOwnerTypeNames
      );
    }
    if (expectedType instanceof UnionType) {
      return unionType(expectedType.types.map((member) =>
        this.contextualTypeWithoutUnresolvedReturnType(member, typeParameters)
      ));
    }
    if (expectedType instanceof IntersectionType) {
      return intersectionType(expectedType.types.map((member) =>
        this.contextualTypeWithoutUnresolvedReturnType(member, typeParameters)
      ));
    }
    return expectedType;
  }

  private shouldEraseContextualFunctionReturnType(
    returnType: AnalysisType,
    typeParameters: string[]
  ): boolean {
    return this.typeContainsTypeParameterReference(returnType, new Set(typeParameters)) ||
      this.typeContainsUnknown(returnType) ||
      this.isTypePredicateType(returnType);
  }

  private typeParametersInContextualReturns(
    parameters: readonly FunctionTypeParameter[],
    typeParameters: readonly string[]
  ): ReadonlySet<string> {
    const candidates = new Set(typeParameters);
    const found = new Set<string>();
    const visitedInput = new Set<AnalysisType>();
    const visitedReturn = new Set<AnalysisType>();
    const visit = (type: AnalysisType, inFunctionReturn: boolean): void => {
      const visited = inFunctionReturn ? visitedReturn : visitedInput;
      if (visited.has(type)) return;
      visited.add(type);
      if (type instanceof NamedType) {
        if (inFunctionReturn && candidates.has(type.name)) found.add(type.name);
        for (const argument of type.typeArguments ?? []) visit(argument, inFunctionReturn);
        return;
      }
      if (type instanceof FunctionType) {
        for (const parameter of type.parameters) visit(parameter.type, false);
        visit(type.returnType, true);
        return;
      }
      if (type instanceof ObjectType) {
        for (const propertyType of type.properties.values()) visit(propertyType, inFunctionReturn);
        return;
      }
      if (type instanceof UnionType) {
        for (const member of type.types) visit(member, inFunctionReturn);
        return;
      }
      if (type instanceof IntersectionType) {
        for (const member of type.types) visit(member, inFunctionReturn);
        return;
      }
      if (type instanceof TupleType) {
        for (const element of type.elements) visit(element, inFunctionReturn);
        return;
      }
      if (type instanceof ArrayType) {
        visit(type.elementType, inFunctionReturn);
        return;
      }
      if (type instanceof RangeType) {
        visit(type.elementType, inFunctionReturn);
      }
    };
    for (const parameter of parameters) {
      const normalized = this.expandTypeAliases(this.normalizeLooseNamedType(parameter.type));
      const namedMembers = normalized instanceof NamedType
        ? this.resolveNamedTypeMembers(normalized)
        : null;
      visit(namedMembers ? objectTypeWithProperties(namedMembers) : normalized, false);
    }
    return found;
  }

  private isTypePredicateType(type: AnalysisType): boolean {
    return this.typePredicateTarget(type) !== null;
  }

  private typePredicateTarget(type: AnalysisType): AnalysisType | null {
    if (!(type instanceof NamedType) || !type.name.includes(" is ")) return null;
    const assertedType = parseTypePredicateTarget(typeToString(type));
    return assertedType ? this.typeFromTypeNameLoose(assertedType) : null;
  }

  private isFunctionLikeExpression(
    expression: Expr
  ): expression is ArrowFunctionExpression | FunctionExpression {
    return expression instanceof ArrowFunctionExpression || expression instanceof FunctionExpression;
  }

  private contextualTypeForExpressionArgument(
    argument: Expr,
    expectedType: AnalysisType
  ): AnalysisType | null {
    if (argument instanceof CallExpression || argument instanceof NewExpression) {
      return expectedType;
    }
    if (this.isFunctionLikeExpression(argument)) {
      const arrow = argument instanceof ArrowFunctionExpression ? argument as ArrowFunctionExpression : undefined;
      return this.contextualFunctionExpectedType(expectedType) ?? (arrow?.contextualObjectLiteral ? expectedType : null);
    }
    if (argument instanceof ObjectLiteral) {
      return this.contextualObjectLiteralExpectedType(expectedType);
    }
    if (argument instanceof ArrayLiteral) {
      return this.contextualArrayLiteralExpectedType(expectedType);
    }
    if (argument instanceof ConditionalExpression) {
      return expectedType;
    }
    return null;
  }

  private contextualArrayLiteralExpectedType(expectedType: AnalysisType): AnalysisType | null {
    if (expectedType instanceof NamedType && this.isActiveTypeParameter(expectedType.name)) {
      const constraint = this.activeTypeParameterConstraint(expectedType.name);
      if (constraint && !isSameType(constraint, expectedType)) {
        return this.contextualArrayLiteralExpectedType(constraint);
      }
    }
    const expandedExpectedType = this.expandTypeAliases(this.normalizeLooseNamedType(expectedType));
    if (
      expandedExpectedType instanceof ArrayType ||
      expandedExpectedType instanceof RangeType ||
      expandedExpectedType instanceof TupleType
    ) {
      return expandedExpectedType;
    }
    if (
      expandedExpectedType instanceof NamedType &&
      (expandedExpectedType.name === "Iterable" || expandedExpectedType.name === "ArrayLike") &&
      (expandedExpectedType.typeArguments?.length ?? 0) === 1
    ) {
      return arrayType(expandedExpectedType.typeArguments![0]!);
    }
    if (!(expandedExpectedType instanceof UnionType)) {
      return null;
    }
    const nonNullishMembers = expandedExpectedType.types.filter((member) => !isNullishType(member));
    const contextualMembers = nonNullishMembers
      .map((member) => this.contextualArrayLiteralExpectedType(member))
      .filter((member): member is AnalysisType => member !== null);
    return contextualMembers.length > 0 && contextualMembers.every((member) => isSameType(member, contextualMembers[0]!))
      ? contextualMembers[0]!
      : null;
  }

  private contextualObjectLiteralExpectedType(expectedType: AnalysisType): AnalysisType | null {
    if (expectedType instanceof NamedType && this.isActiveTypeParameter(expectedType.name)) {
      const constraint = this.activeTypeParameterConstraint(expectedType.name);
      if (constraint && !isSameType(constraint, expectedType)) {
        return this.contextualObjectLiteralExpectedType(constraint);
      }
    }
    const expandedExpectedType: AnalysisType = this.expandTypeAliases(this.normalizeLooseNamedType(expectedType));
    if (expectedType instanceof NamedType && this.typeContainsNever(expandedExpectedType)) {
      const structuralHead = this.structuralAliasHeadType(expectedType);
      if (structuralHead) {
        const properties = this.transformTypeMap(structuralHead.properties, (propertyType) => propertyType)!;
        properties.set("[string]", UNKNOWN_TYPE);
        return objectTypeWithProperties(properties);
      }
    }
    if (expandedExpectedType instanceof ObjectType || expandedExpectedType instanceof NamedType) {
      return expandedExpectedType;
    }
    if (expandedExpectedType instanceof IntersectionType) {
      const contextualMembers = expandedExpectedType.types
        .map((member) => this.contextualObjectLiteralExpectedType(member))
        .filter((member): member is AnalysisType => member !== null);
      if (contextualMembers.length === 0) {
        return null;
      }
      return contextualMembers.length === 1 ? contextualMembers[0]! : intersectionType(contextualMembers);
    }
    if (expandedExpectedType instanceof UnionType) {
      const contextualMembers = expandedExpectedType.types
        .map((member) => this.contextualObjectLiteralExpectedType(member))
        .filter((member): member is AnalysisType => member !== null);
      if (contextualMembers.length === 0) {
        return null;
      }
      return contextualMembers.length === 1 ? contextualMembers[0]! : unionType(contextualMembers);
    }
    return null;
  }

  private typeContainsNever(type: AnalysisType): boolean {
    if (type instanceof BuiltinType) {
      return type.name === "never";
    }
    if (type instanceof UnionType || type instanceof IntersectionType) {
      return type.types.some((member) => this.typeContainsNever(member));
    }
    if (type instanceof ObjectType) {
      return [...type.properties.values()].some((propertyType) => this.typeContainsNever(propertyType));
    }
    return false;
  }

  private structuralAliasHeadType(type: NamedType): ObjectType | null {
    const typeAlias = this.typeAliasForResolution(type.name);
    if (!typeAlias) {
      return null;
    }
    const structuralHeadText = splitTopLevelTypeText(typeAlias.targetType.name, "&")
      .map((part) => part.trim())
      .find((part) => part.startsWith("{") && part.endsWith("}"));
    const structuralHead = structuralHeadText
      ? this.objectTypeFromAnnotationText(structuralHeadText)
      : null;
    if (!(structuralHead instanceof ObjectType)) {
      return null;
    }
    const instantiated = this.substituteTypeParameters(
      structuralHead,
      this.typeParameterSubstitutions(typeAlias.typeParameters, type)
    );
    return instantiated instanceof ObjectType ? instantiated : null;
  }

  private contextualFunctionExpectedType(
    expectedType: AnalysisType | undefined
  ): FunctionType | undefined {
    if (!expectedType || isUnknownType(expectedType)) {
      return undefined;
    }
    const callableMembers: FunctionType[] = [];
    const visited = new Set<AnalysisType>();
    const collectCallableMembers = (type: AnalysisType): void => {
      if (isNullishType(type)) return;
      if (visited.has(type)) return;
      visited.add(type);
      if (type instanceof NamedType && this.isActiveTypeParameter(type.name)) {
        const constraint = this.activeTypeParameterConstraint(type.name);
        if (constraint && !isSameType(constraint, type)) {
          collectCallableMembers(constraint);
        }
        return;
      }
      const expanded = this.expandTypeAliases(this.normalizeLooseNamedType(type));
      if (!isSameType(expanded, type)) {
        collectCallableMembers(expanded);
        return;
      }
      if (expanded instanceof UnionType) {
        for (const member of expanded.types) collectCallableMembers(member);
        return;
      }
      if (expanded instanceof IntersectionType) {
        for (const member of expanded.types) collectCallableMembers(member);
        return;
      }
      if (expanded instanceof FunctionType) {
        callableMembers.push(expanded);
      } else if (expanded instanceof NamedType) {
        callableMembers.push(...this.collectInterfaceCallableOverloads(expanded));
      }
    };
    collectCallableMembers(expectedType);
    return this.mergeContextuallyCompatibleFunctions(callableMembers);
  }

  private mergeContextuallyCompatibleFunctions(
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

  private preservesInferredContextualReturnType(
    expectedReturnType: AnalysisType | undefined,
    scope: Scope
  ): boolean {
    return !!expectedReturnType
      && !isUnknownType(expectedReturnType)
      && this.typeContainsUnresolvedNamedReference(expectedReturnType, scope, new Set<string>());
  }

  private contextualFunctionTypeForExpression(
    expectedFunctionType: FunctionType | undefined,
    scope: Scope
  ): FunctionType | undefined {
    if (!expectedFunctionType) {
      return undefined;
    }
    const localTypeParameters = new Set(expectedFunctionType.typeParameters ?? []);
    const expectedReturnType = expectedFunctionType.returnType;
    if (!this.typeContainsUnresolvedNamedReference(expectedReturnType, scope, localTypeParameters)) {
      return expectedFunctionType;
    }
    const contextualReturnType = expectedReturnType instanceof TupleType
      ? tupleType(expectedReturnType.elements.map((element) =>
          this.typeContainsUnresolvedNamedReference(element, scope, localTypeParameters) ? UNKNOWN_TYPE : element
        ), expectedReturnType.isReadonly === true)
      : UNKNOWN_TYPE;
    return functionType(
      expectedFunctionType.parameters,
      contextualReturnType,
      expectedFunctionType.typeParameters,
      expectedFunctionType.typeParameterConstraints,
      expectedFunctionType.typeParameterDefaults,
      expectedFunctionType.assertion,
      expectedFunctionType.constTypeParameters
    );
  }

  private instantiateFunctionType(
    calleeType: FunctionType,
    explicitTypeArguments: AnalysisType[],
    argumentTypes: AnalysisType[],
    expectedReturnType?: AnalysisType,
    resolveDependentSubstitutions: boolean = true,
    applyTypeParameterDefaults: boolean = true,
    substituteReturnType: boolean = true
  ): FunctionType {
    const typeParameters = calleeType.typeParameters ?? [];
    if (typeParameters.length === 0) {
      return calleeType;
    }

    const substitutions = new Map<string, AnalysisType>();
    const explicitlyProvidedTypeParameters = new Set<string>();
    for (let index = 0; index < typeParameters.length; index += 1) {
      const parameterName = typeParameters[index]!;
      const explicitTypeArgument = explicitTypeArguments[index];
      if (!explicitTypeArgument) {
        continue;
      }
      substitutions.set(parameterName, explicitTypeArgument);
      explicitlyProvidedTypeParameters.add(parameterName);
    }

    const typeParameterSet = new Set(typeParameters);
    for (let index = 0; index < calleeType.parameters.length; index += 1) {
      const parameter = calleeType.parameters[index]!;
      const restArguments = parameter.rest ? argumentTypes.slice(index) : [];
      const argumentType = parameter.rest
        ? restArguments.length === 1 && restArguments[0] instanceof TupleType
          ? restArguments[0]
          : tupleType(restArguments)
        : argumentTypes[index];
      if (!argumentType) {
        continue;
      }
      this.inferTypeParameterSubstitutions(
        parameter.type,
        argumentType,
        typeParameterSet,
        explicitlyProvidedTypeParameters,
        substitutions
      );
      if (parameter.rest) {
        break;
      }
    }

    if (expectedReturnType && !isUnknownType(expectedReturnType)) {
      const contextualReturnType = calleeType.returnType instanceof ArrayType
        ? removeNullishFromType(expectedReturnType)
        : expectedReturnType;
      const constraints = calleeType.typeParameterConstraints;
      const contextualSubstitutions = constraints?.size ? new Map(substitutions) : substitutions;
      this.inferTypeParameterSubstitutions(
        calleeType.returnType,
        contextualReturnType,
        typeParameterSet,
        explicitlyProvidedTypeParameters,
        contextualSubstitutions
      );
      if (constraints?.size) {
        for (const [parameter, inferredType] of contextualSubstitutions) {
          const argumentType = substitutions.get(parameter);
          const constraint = constraints.get(parameter);
          if (argumentType && argumentType !== inferredType && constraint) {
            const argumentBound = this.substituteTypeParameters(constraint, substitutions);
            const contextualBound = this.substituteTypeParameters(constraint, contextualSubstitutions);
            if (this.isTypeAssignable(argumentType, argumentBound) &&
              !this.isTypeAssignable(inferredType, contextualBound)) {
              continue;
            }
          }
          substitutions.set(parameter, inferredType);
        }
      }
    }

    // Supplied and inferred arguments belong to the caller. Only declaration
    // defaults and bounds can refer to this function's other type parameters.
    const deferredDefaults = !substituteReturnType && applyTypeParameterDefaults
      ? this.typeParametersInContextualReturns(calleeType.parameters, typeParameters)
      : new Set<string>();
    for (const typeParameter of typeParameters) {
      if (!substitutions.has(typeParameter)) {
        const defaultType = calleeType.typeParameterDefaults?.get(typeParameter);
        const constraintType = calleeType.typeParameterConstraints?.get(typeParameter);
        let resolvedType: AnalysisType = namedType(typeParameter);
        if (
          applyTypeParameterDefaults &&
          defaultType !== undefined &&
          !deferredDefaults.has(typeParameter)
        ) resolvedType = defaultType;
        else if (constraintType !== undefined) resolvedType = constraintType;
        // Callback inputs can depend on an earlier argument even in the
        // first pass. Keep the return type deferred while binding those names.
        if (substitutions.size > 0 && (defaultType || constraintType)) {
          resolvedType = resolveDependentSubstitutions
            ? this.substituteTypeParameters(resolvedType, substitutions)
            : this.substituteTypeParametersDeferred(resolvedType, substitutions);
        }
        substitutions.set(typeParameter, resolvedType);
      }
    }

    const substitutedConstraints = this.transformTypeMap(
      calleeType.typeParameterConstraints,
      (constraint) => this.substituteTypeParameters(constraint, substitutions)
    );
    const substitutedDefaults = this.transformTypeMap(
      calleeType.typeParameterDefaults,
      (defaultType) => this.substituteTypeParameters(defaultType, substitutions)
    );
    const parameters: FunctionTypeParameter[] = [];
    for (const parameter of calleeType.parameters) {
      const parameterType: AnalysisType = substituteReturnType
        ? this.substituteTypeParameters(parameter.type, substitutions)
        : this.substituteTypeParametersDeferred(parameter.type, substitutions);
      parameters.push(new FunctionTypeParameter(
        parameter.name,
        parameterType,
        parameter.receiver || undefined,
        parameter.optional,
        parameter.rest || undefined
      ));
    }
    const instantiated = functionType(
      parameters,
      substituteReturnType
        ? this.substituteTypeParameters(calleeType.returnType, substitutions)
        : calleeType.returnType,
      calleeType.typeParameters,
      substitutedConstraints,
      substitutedDefaults,
      calleeType.assertion
        ? {
            target: calleeType.assertion.target,
            ...(calleeType.assertion.type
              ? { type: this.substituteTypeParameters(calleeType.assertion.type, substitutions) }
              : {})
          }
        : undefined,
      calleeType.constTypeParameters
    );
    // A type argument can be absent from every parameter and the return
    // type. Keep the actual substitution for checking and overload ranking.
    if (substituteReturnType && calleeType.typeParameterConstraints?.size) {
      this.callTypeArguments.set(instantiated, substitutions);
    }
    return instantiated;
  }

  private resolveTypeArguments(typeArguments: readonly Identifier[], scope: Scope): AnalysisType[] {
    const resolved: AnalysisType[] = [];
    for (const typeArgument of typeArguments) {
      resolved.push(this.resolveTypeAnnotation(typeArgument, scope) ?? UNKNOWN_TYPE);
    }
    return resolved;
  }

  private validateExplicitTypeArgumentArity(
    typeParameterCount: number,
    typeArgumentCount: number,
    node: Node
  ): void {
    if (typeArgumentCount <= typeParameterCount) {
      return;
    }
    this.issues.push({
      message: `Expected at most ${typeParameterCount} type argument(s), but got ${typeArgumentCount}`,
      node
    });
  }

  private identityTypeParameterInConditionalTypeText(
    typeText: string,
    typeParameters: ReadonlySet<string>,
    depth: number = 0
  ): string | undefined {
    const trimmedTypeText = stripEnclosingTypeParens(typeText.trim());
    if (typeParameters.has(trimmedTypeText)) {
      return trimmedTypeText;
    }
    if (depth >= 8) {
      return undefined;
    }
    const conditional = parseConditionalTypeText(trimmedTypeText);
    return conditional
      ? this.identityTypeParameterInConditionalTypeText(conditional.trueTypeText, typeParameters, depth + 1)
        ?? this.identityTypeParameterInConditionalTypeText(conditional.falseTypeText, typeParameters, depth + 1)
      : undefined;
  }

  private inferTypeParameterSubstitutions(
    parameterType: AnalysisType,
    argumentType: AnalysisType,
    typeParameters: Set<string>,
    explicitlyProvidedTypeParameters: Set<string>,
    substitutions: Map<string, AnalysisType>
  ): void {
    let argumentsInProgress = this.typeInferencePairsInProgress.get(parameterType);
    if (!argumentsInProgress) {
      argumentsInProgress = new WeakSet<object>();
      this.typeInferencePairsInProgress.set(parameterType, argumentsInProgress);
    }
    if (argumentsInProgress.has(argumentType)) {
      return;
    }
    argumentsInProgress.add(argumentType);
    try {
      this.inferTypeParameterSubstitutionsUncached(
        parameterType,
        argumentType,
        typeParameters,
        explicitlyProvidedTypeParameters,
        substitutions
      );
    } finally {
      argumentsInProgress.delete(argumentType);
    }
  }

  private inferTypeParameterSubstitutionsUncached(
    parameterType: AnalysisType,
    argumentType: AnalysisType,
    typeParameters: Set<string>,
    explicitlyProvidedTypeParameters: Set<string>,
    substitutions: Map<string, AnalysisType>
  ): void {
    if (isUnknownType(parameterType) || isUnknownType(argumentType)) {
      return;
    }

    if (parameterType instanceof NamedType && typeParameters.has(parameterType.name)) {
      if (!explicitlyProvidedTypeParameters.has(parameterType.name)) {
        this.mergeInferredTypeParameterSubstitution(parameterType.name, argumentType, substitutions);
      }
      return;
    }

    const mappedTupleText = argumentType instanceof TupleType ? typeToString(parameterType).trim() : "";
    const mappedTupleMember = mappedTupleText.startsWith("{") && mappedTupleText.endsWith("}")
      ? parseMappedTypeMemberText(mappedTupleText.slice(1, -1).trim())
      : null;
    const mappedTupleSource = mappedTupleMember
      ? /^keyof\s+([A-Za-z_$][\w$]*)$/.exec(mappedTupleMember.keySourceText.trim())
      : null;
    const mappedTupleParameter = mappedTupleSource?.[1];
    if (
      mappedTupleMember
      && mappedTupleParameter
      && typeParameters.has(mappedTupleParameter)
      && !explicitlyProvidedTypeParameters.has(mappedTupleParameter)
      && argumentType instanceof TupleType
    ) {
      const indexedElementPattern = new RegExp(
        `${mappedTupleParameter}\\s*\\[\\s*${mappedTupleMember.keyParameterName}\\s*\\]`,
        "g"
      );
      if (indexedElementPattern.test(mappedTupleMember.valueTypeText)) {
        const tupleElements: AnalysisType[] = [];
        for (let index = 0; index < argumentType.elements.length; index += 1) {
          const syntheticParameter = `__mappedTupleElement${index}`;
          const elementPatternText = mappedTupleMember.valueTypeText.replace(
            indexedElementPattern,
            syntheticParameter
          );
          const elementSubstitutions = new Map(substitutions);
          const nestedTypeParameters = new Set<string>();
          for (const name of typeParameters) {
            nestedTypeParameters.add(name);
          }
          nestedTypeParameters.add(syntheticParameter);
          this.inferTypeParameterSubstitutions(
            this.typeFromTypeNameLoose(elementPatternText),
            argumentType.elements[index]!,
            nestedTypeParameters,
            explicitlyProvidedTypeParameters,
            elementSubstitutions
          );
          tupleElements.push(elementSubstitutions.get(syntheticParameter) ?? UNKNOWN_TYPE);
          for (const [name, type] of elementSubstitutions) {
            if (name !== syntheticParameter && typeParameters.has(name)) {
              this.mergeInferredTypeParameterSubstitution(name, type, substitutions);
            }
          }
        }
        substitutions.set(mappedTupleParameter, tupleType(tupleElements, argumentType.isReadonly));
        return;
      }
    }

    const predicate = this.typePredicateTarget(parameterType);
    const suppliedPredicate = predicate && this.typePredicateTarget(argumentType);
    if (predicate && suppliedPredicate) {
      this.inferTypeParameterSubstitutions(predicate, suppliedPredicate, typeParameters, explicitlyProvidedTypeParameters, substitutions);
      return;
    }

    const conditionalParameter = parameterType instanceof NamedType
      ? parseConditionalTypeText(stripEnclosingTypeParens(typeToString(parameterType)))
      : null;
    if (conditionalParameter) {
      const branchTexts = [conditionalParameter.trueTypeText, conditionalParameter.falseTypeText];
      const identityTypeParameter = branchTexts
        .map((branchText) => this.identityTypeParameterInConditionalTypeText(branchText, typeParameters))
        .find((name): name is string => name !== undefined);
      if (identityTypeParameter && !explicitlyProvidedTypeParameters.has(identityTypeParameter)) {
        if (this.typeContainsTypeParameterReference(argumentType, typeParameters)) {
          return;
        }
        this.mergeInferredTypeParameterSubstitution(identityTypeParameter, argumentType, substitutions);
        return;
      }
      for (const branchText of branchTexts) {
        const branchType = this.typeFromTypeNameLoose(branchText);
        if (!this.typeContainsTypeParameterReference(branchType, typeParameters)) {
          continue;
        }
        this.inferTypeParameterSubstitutions(
          branchType,
          argumentType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof NamedType && argumentType instanceof ObjectType) {
      const parameterAlias = this.typeAliasForResolution(parameterType.name);
      const structuralAliasHeadText = parameterAlias
        ? splitTopLevelTypeText(parameterAlias.targetType.name, "&")
          .map((part) => part.trim())
          .find((part) => part.startsWith("{") && part.endsWith("}"))
        : undefined;
      const structuralAliasHead = structuralAliasHeadText
        ? this.objectTypeFromAnnotationText(structuralAliasHeadText)
        : null;
      if (parameterAlias && structuralAliasHead instanceof ObjectType) {
        const instantiatedAliasHead = this.substituteTypeParameters(
          structuralAliasHead,
          this.typeParameterSubstitutions(parameterAlias.typeParameters, parameterType)
        );
        if (instantiatedAliasHead instanceof ObjectType) {
          const hasSharedProperty = [...instantiatedAliasHead.properties.keys()]
            .some((propertyName) => argumentType.properties.has(propertyName));
          if (hasSharedProperty) {
            this.inferTypeParameterSubstitutions(
              instantiatedAliasHead,
              argumentType,
              typeParameters,
              explicitlyProvidedTypeParameters,
              substitutions
            );
          }
        }
      }
    }

    const expandedParameterType = parameterType instanceof NamedType
      ? this.expandTypeAliases(this.normalizeLooseNamedType(parameterType))
      : parameterType;
    if (!isSameType(expandedParameterType, parameterType)) {
      this.inferTypeParameterSubstitutions(
        expandedParameterType,
        argumentType,
        typeParameters,
        explicitlyProvidedTypeParameters,
        substitutions
      );
      return;
    }

    const expandedArgumentType = argumentType instanceof NamedType
      ? this.expandTypeAliases(this.normalizeLooseNamedType(argumentType))
      : argumentType;
    if (!isSameType(expandedArgumentType, argumentType)) {
      this.inferTypeParameterSubstitutions(
        parameterType,
        expandedArgumentType,
        typeParameters,
        explicitlyProvidedTypeParameters,
        substitutions
      );
      return;
    }

    if (parameterType instanceof UnionType) {
      if (argumentType instanceof UnionType) {
        const inferredTypes = new Map<string, AnalysisType[]>();
        for (const member of argumentType.types) {
          const memberSubstitutions = new Map<string, AnalysisType>();
          this.inferTypeParameterSubstitutions(
            parameterType,
            member,
            typeParameters,
            explicitlyProvidedTypeParameters,
            memberSubstitutions
          );
          for (const [name, inferredType] of memberSubstitutions) {
            const types = inferredTypes.get(name);
            if (types) types.push(inferredType);
            else inferredTypes.set(name, [inferredType]);
          }
        }
        for (const [name, types] of inferredTypes) {
          this.mergeInferredTypeParameterSubstitution(name, combineTypes(types), substitutions);
        }
        return;
      }
      const branchesWithTypeParameters: AnalysisType[] = [];
      for (const branch of parameterType.types) {
        if (this.typeContainsTypeParameterReference(branch, typeParameters)) {
          branchesWithTypeParameters.push(branch);
        } else if (this.isTypeAssignable(argumentType, branch)) {
          return;
        }
      }
      const structurallyMatchingBranches: AnalysisType[] = [];
      for (const branch of branchesWithTypeParameters) {
        if (this.inferenceBranchCanMatchArgument(branch, argumentType, typeParameters)) {
          structurallyMatchingBranches.push(branch);
        }
      }
      const candidateBranches: AnalysisType[] = structurallyMatchingBranches.length > 0
        ? structurallyMatchingBranches
        : branchesWithTypeParameters;
      for (const branch of candidateBranches) {
        if (!this.typeContainsTypeParameterReference(branch, typeParameters)) {
          continue;
        }
        this.inferTypeParameterSubstitutions(
          branch,
          argumentType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof IntersectionType) {
      if (argumentType instanceof IntersectionType) {
        for (let index = 0; index < parameterType.types.length && index < argumentType.types.length; index += 1) {
          this.inferTypeParameterSubstitutions(
            parameterType.types[index]!,
            argumentType.types[index]!,
            typeParameters,
            explicitlyProvidedTypeParameters,
            substitutions
          );
        }
        return;
      }
      for (const branch of parameterType.types) {
        if (!this.typeContainsTypeParameterReference(branch, typeParameters)) {
          continue;
        }
        this.inferTypeParameterSubstitutions(
          branch,
          argumentType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (argumentType instanceof IntersectionType) {
      for (const branch of argumentType.types) {
        if (!this.inferenceBranchCanMatchArgument(parameterType, branch, typeParameters)) {
          continue;
        }
        this.inferTypeParameterSubstitutions(
          parameterType,
          branch,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
        return;
      }
    }

    if (parameterType instanceof ArrayType && argumentType instanceof ArrayType) {
      this.inferTypeParameterSubstitutions(
        parameterType.elementType,
        argumentType.elementType,
        typeParameters,
        explicitlyProvidedTypeParameters,
        substitutions
      );
      return;
    }

    if (parameterType instanceof ArrayType && argumentType instanceof TupleType) {
      for (const elementType of argumentType.elements) {
        const elementSubstitutions = new Map<string, AnalysisType>();
        this.inferTypeParameterSubstitutions(
          parameterType.elementType,
          elementType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          elementSubstitutions
        );
        for (const [typeParameter, inferredType] of elementSubstitutions) {
          const previousType = substitutions.get(typeParameter);
          if (
            previousType &&
            !this.isTypeAssignable(inferredType, previousType) &&
            !this.isTypeAssignable(previousType, inferredType)
          ) {
            substitutions.set(typeParameter, combineTypes([previousType, inferredType]));
            continue;
          }
          this.mergeInferredTypeParameterSubstitution(typeParameter, inferredType, substitutions);
        }
      }
      return;
    }

    if (parameterType instanceof RangeType && argumentType instanceof RangeType) {
      this.inferTypeParameterSubstitutions(
        parameterType.elementType,
        argumentType.elementType,
        typeParameters,
        explicitlyProvidedTypeParameters,
        substitutions
      );
      return;
    }

    if (parameterType instanceof TupleType && argumentType instanceof TupleType) {
      for (let index = 0; index < parameterType.elements.length && index < argumentType.elements.length; index += 1) {
        this.inferTypeParameterSubstitutions(
          parameterType.elements[index]!,
          argumentType.elements[index]!,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof NamedType && argumentType instanceof ObjectType) {
      const parameterMembers = this.resolveNamedTypeMembers(parameterType as NamedType);
      if (!parameterMembers) {
        return;
      }
      const argumentObject = argumentType as ObjectType;
      for (const propertyName of parameterMembers.keys()) {
        const nestedParameterType = parameterMembers.get(propertyName)!;
        const nestedArgumentType = propertyTypeFrom(argumentObject.properties, propertyName);
        if (!nestedArgumentType) {
          continue;
        }
        this.inferTypeParameterSubstitutions(
          nestedParameterType,
          nestedArgumentType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof ObjectType && argumentType instanceof NamedType) {
      const argumentMembers = this.resolveNamedTypeMembers(argumentType as NamedType);
      if (!argumentMembers) {
        return;
      }
      const parameterObject = parameterType as ObjectType;
      for (const propertyName of parameterObject.properties.keys()) {
        const nestedParameterType = parameterObject.properties.get(propertyName)!;
        const nestedArgumentType = propertyTypeFrom(argumentMembers, propertyName);
        if (!nestedArgumentType) {
          continue;
        }
        this.inferTypeParameterSubstitutions(
          nestedParameterType,
          nestedArgumentType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof NamedType && parameterType.name === "Iterable") {
      const elementType = elementTypeFromIterable(argumentType);
      const parameterElementType = parameterType.typeArguments?.[0];
      if (parameterElementType && !isUnknownType(elementType)) {
        const promiseValueTypeParameter = this.promiseLikeIterableValueTypeParameter(parameterElementType, typeParameters);
        if (promiseValueTypeParameter) {
          this.mergeInferredTypeParameterSubstitution(
            promiseValueTypeParameter,
            this.awaitedUtilityType(elementType),
            substitutions
          );
          return;
        }
        this.inferTypeParameterSubstitutions(
          parameterElementType,
          elementType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
        return;
      }
    }

    if (
      parameterType instanceof NamedType &&
      (parameterType.name === "Array" || parameterType.name === "ReadonlyArray") &&
      (argumentType instanceof ArrayType || argumentType instanceof TupleType)
    ) {
      const parameterElementType = parameterType.typeArguments?.[0];
      if (parameterElementType) {
        this.inferTypeParameterSubstitutions(
          arrayType(parameterElementType),
          argumentType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof NamedType && parameterType.name === "ArrayLike") {
      const parameterElementType = parameterType.typeArguments?.[0];
      const argumentElementType = elementTypeFromIterable(argumentType);
      if (parameterElementType && !isUnknownType(argumentElementType)) {
        this.inferTypeParameterSubstitutions(
          parameterElementType,
          argumentElementType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (
      parameterType instanceof NamedType &&
      parameterType.name === "ReadonlySetLike" &&
      argumentType instanceof NamedType &&
      (argumentType.name === "Set" || argumentType.name === "ReadonlySet")
    ) {
      const parameterElementType = parameterType.typeArguments?.[0];
      const argumentElementType = argumentType.typeArguments?.[0];
      if (parameterElementType && argumentElementType) {
        this.inferTypeParameterSubstitutions(
          parameterElementType,
          argumentElementType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof NamedType && argumentType instanceof NamedType) {
      const parameterNamed = parameterType as NamedType;
      const argumentNamed = argumentType as NamedType;
      const parameterTypeArguments = this.namedTypeArgumentsWithDefaults(parameterNamed);
      const argumentTypeArguments = this.namedTypeArgumentsWithDefaults(argumentNamed);
      const promiseLikeArgument = parameterNamed.name === "PromiseLike" && argumentNamed.name === "Promise";
      if (parameterNamed.name !== argumentNamed.name && !promiseLikeArgument) {
        const matchingParameterSuperType = this.namedSuperTypeWithName(parameterNamed, argumentNamed.name);
        if (matchingParameterSuperType) {
          this.inferTypeParameterSubstitutions(
            matchingParameterSuperType,
            argumentNamed,
            typeParameters,
            explicitlyProvidedTypeParameters,
            substitutions
          );
          return;
        }

        const matchingArgumentSuperType = this.namedSuperTypeWithName(argumentNamed, parameterNamed.name);
        if (matchingArgumentSuperType) {
          this.inferTypeParameterSubstitutions(
            parameterNamed,
            matchingArgumentSuperType,
            typeParameters,
            explicitlyProvidedTypeParameters,
            substitutions
          );
          return;
        }
      }
      if (
        parameterNamed.name !== argumentNamed.name && !promiseLikeArgument
      ) {
        const parameterCallable = this.interfaceCallableTypeForNamedType(parameterNamed, []);
        const argumentCallable = this.interfaceCallableTypeForNamedType(argumentNamed, []);
        if (parameterCallable && argumentCallable) {
          this.inferTypeParameterSubstitutions(
            parameterCallable,
            argumentCallable,
            typeParameters,
            explicitlyProvidedTypeParameters,
            substitutions
          );
        }
        const parameterMembers = this.resolveNamedTypeMembers(parameterNamed);
        const argumentMembers = this.resolveNamedTypeMembers(argumentNamed);
        if (parameterMembers && argumentMembers) {
          for (const [propertyName, nestedParameterType] of parameterMembers) {
            const nestedArgumentType = propertyTypeFrom(argumentMembers, propertyName);
            if (!nestedArgumentType) {
              continue;
            }
            this.inferTypeParameterSubstitutions(
              nestedParameterType,
              nestedArgumentType,
              typeParameters,
              explicitlyProvidedTypeParameters,
              substitutions
            );
          }
        }
        return;
      }
      const sharedTypeArgumentCount = Math.min(parameterTypeArguments.length, argumentTypeArguments.length);
      for (let index = 0; index < sharedTypeArgumentCount; index += 1) {
        this.inferTypeParameterSubstitutions(
          parameterTypeArguments[index]!,
          argumentTypeArguments[index]!,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      return;
    }

    if (parameterType instanceof FunctionType && argumentType instanceof FunctionType) {
      const parameterFunction = parameterType as FunctionType;
      const argumentFunction = argumentType as FunctionType;
      const parameterLast = parameterFunction.parameters[parameterFunction.parameters.length - 1];
      const restParameter = parameterLast?.rest === true
        ? parameterLast
        : undefined;
      const fixedParameters = restParameter
        ? parameterFunction.parameters.slice(0, -1)
        : parameterFunction.parameters;
      for (let index = 0; index < fixedParameters.length && index < argumentFunction.parameters.length; index += 1) {
        this.inferTypeParameterSubstitutions(
          fixedParameters[index]!.type,
          argumentFunction.parameters[index]!.type,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      if (restParameter) {
        const argumentLast = argumentFunction.parameters[argumentFunction.parameters.length - 1];
        const argumentRestParameter = argumentLast?.rest === true
          ? argumentLast
          : undefined;
        const trailingArgumentTypes: AnalysisType[] = [];
        for (let index = fixedParameters.length; index < argumentFunction.parameters.length; index += 1) {
          trailingArgumentTypes.push(argumentFunction.parameters[index]!.type);
        }
        this.inferTypeParameterSubstitutions(
          restParameter.type,
          argumentRestParameter && argumentFunction.parameters.length - 1 === fixedParameters.length
            ? argumentRestParameter.type
            : tupleType(trailingArgumentTypes),
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
      this.inferTypeParameterSubstitutions(
        parameterFunction.returnType,
        argumentFunction.returnType,
        typeParameters,
        explicitlyProvidedTypeParameters,
        substitutions
      );
      return;
    }

    if (parameterType instanceof ObjectType && argumentType instanceof ObjectType) {
      const parameterObject = parameterType as ObjectType;
      const argumentObject = argumentType as ObjectType;
      for (const propertyName of parameterObject.properties.keys()) {
        const nestedParameterType = parameterObject.properties.get(propertyName)!;
        const nestedArgumentType = propertyTypeFrom(argumentObject.properties, propertyName);
        if (!nestedArgumentType) {
          continue;
        }
        this.inferTypeParameterSubstitutions(
          nestedParameterType,
          nestedArgumentType,
          typeParameters,
          explicitlyProvidedTypeParameters,
          substitutions
        );
      }
    }
  }

  private inferenceBranchCanMatchArgument(
    parameterType: AnalysisType,
    argumentType: AnalysisType,
    typeParameters: Set<string>
  ): boolean {
    if (parameterType instanceof NamedType && typeParameters.has(parameterType.name)) {
      return false;
    }

    const expandedParameterType = parameterType instanceof NamedType
      ? this.expandTypeAliases(this.normalizeLooseNamedType(parameterType))
      : parameterType;
    const expandedArgumentType = argumentType instanceof NamedType
      ? this.expandTypeAliases(this.normalizeLooseNamedType(argumentType))
      : argumentType;

    if (!isSameType(expandedParameterType, parameterType)) {
      return this.inferenceBranchCanMatchArgument(expandedParameterType, expandedArgumentType, typeParameters);
    }
    if (!isSameType(expandedArgumentType, argumentType)) {
      return this.inferenceBranchCanMatchArgument(expandedParameterType, expandedArgumentType, typeParameters);
    }

    if (expandedParameterType instanceof NamedType && expandedArgumentType instanceof NamedType) {
      if (
        expandedParameterType.name !== expandedArgumentType.name &&
        !(expandedParameterType.name === "PromiseLike" && expandedArgumentType.name === "Promise")
      ) {
        return false;
      }
      const parameterTypeArguments = expandedParameterType.typeArguments ?? [];
      const argumentTypeArguments = expandedArgumentType.typeArguments ?? [];
      return parameterTypeArguments.length === argumentTypeArguments.length;
    }

    if (expandedParameterType instanceof ArrayType && expandedArgumentType instanceof ArrayType) {
      return true;
    }
    if (expandedParameterType instanceof ArrayType && expandedArgumentType instanceof TupleType) {
      return true;
    }
    if (
      expandedParameterType instanceof NamedType &&
      (expandedParameterType.name === "Array" || expandedParameterType.name === "ReadonlyArray") &&
      (expandedArgumentType instanceof ArrayType || expandedArgumentType instanceof TupleType)
    ) {
      return (expandedParameterType.typeArguments?.length ?? 0) === 1;
    }
    if (expandedParameterType instanceof RangeType && expandedArgumentType instanceof RangeType) {
      return true;
    }
    if (expandedParameterType instanceof TupleType && expandedArgumentType instanceof TupleType) {
      return true;
    }
    if (expandedParameterType instanceof FunctionType && expandedArgumentType instanceof FunctionType) {
      return true;
    }
    const parameterProperties = expandedParameterType instanceof ObjectType
      ? expandedParameterType.properties
      : expandedParameterType instanceof NamedType && expandedArgumentType instanceof ObjectType
        ? this.resolveNamedTypeMembers(expandedParameterType)
        : null;
    const argumentProperties = expandedArgumentType instanceof ObjectType
      ? expandedArgumentType.properties
      : expandedArgumentType instanceof NamedType && expandedParameterType instanceof ObjectType
        ? this.resolveNamedTypeMembers(expandedArgumentType)
        : null;
    if (!parameterProperties || !argumentProperties) {
      return false;
    }
    for (const [name, type] of parameterProperties) {
      if (!isDynamicPropertyName(name) && !propertyTypeAllowsUndefined(type) &&
        propertyTypeFrom(argumentProperties, name) === undefined) {
        return false;
      }
    }
    return true;
  }

  private typeContainsUnresolvedNamedReference(
    type: AnalysisType,
    scope: Scope,
    localTypeParameters: ReadonlySet<string>
  ): boolean {
    if (isUnknownType(type)) {
      return false;
    }
    if (type instanceof NamedType) {
      if (
        (type.typeArguments?.length ?? 0) === 0 &&
        !localTypeParameters.has(type.name) &&
        !BUILTIN_TYPE_NAMES.has(type.name as BuiltinTypeName) &&
        !this.classStatementsByName.has(type.name) &&
        !this.interfaceStatementsByName.has(type.name) &&
        !this.typeAliasStatementsByName.has(type.name) &&
        !this.enumStatementsByName.has(type.name) &&
        !this.namespaceStatementsByName.has(type.name) &&
        !this.varStatementsByName.has(type.name) &&
        !this.resolve(type.name, scope, undefined)
      ) {
        return true;
      }
      for (const argument of type.typeArguments ?? []) {
        if (this.typeContainsUnresolvedNamedReference(argument, scope, localTypeParameters)) return true;
      }
      return false;
    }
    if (type instanceof ArrayType || type instanceof RangeType) {
      return this.typeContainsUnresolvedNamedReference(type.elementType, scope, localTypeParameters);
    }
    if (type instanceof TupleType) {
      for (const element of type.elements) {
        if (this.typeContainsUnresolvedNamedReference(element, scope, localTypeParameters)) return true;
      }
      return false;
    }
    if (type instanceof UnionType || type instanceof IntersectionType) {
      for (const member of type.types) {
        if (this.typeContainsUnresolvedNamedReference(member, scope, localTypeParameters)) return true;
      }
      return false;
    }
    if (type instanceof FunctionType) {
      const functionType = type as FunctionType;
      const nestedTypeParameters = new Set(localTypeParameters);
      for (const typeParameter of functionType.typeParameters ?? []) {
        nestedTypeParameters.add(typeParameter);
      }
      for (const parameter of functionType.parameters) {
        if (this.typeContainsUnresolvedNamedReference(parameter.type, scope, nestedTypeParameters)) return true;
      }
      return this.typeContainsUnresolvedNamedReference(functionType.returnType, scope, nestedTypeParameters);
    }
    if (type instanceof ObjectType) {
      for (const property of (type as ObjectType).properties.values()) {
        if (this.typeContainsUnresolvedNamedReference(property, scope, localTypeParameters)) return true;
      }
      return false;
    }
    return false;
  }

  private typeContainsTypeParameterReference(
    type: AnalysisType,
    typeParameters: ReadonlySet<string>
  ): boolean {
    if (type instanceof NamedType) {
      for (const typeParameter of typeParameters) {
        if (
          type.name === typeParameter
          || type.name.includes(typeParameter) && new RegExp(`(?:^|[^A-Za-z0-9_$])${this.escapeRegexText(typeParameter)}(?![A-Za-z0-9_$])`).test(type.name)
        ) {
          return true;
        }
      }
      for (const argument of type.typeArguments ?? []) {
        if (this.typeContainsTypeParameterReference(argument, typeParameters)) return true;
      }
      return false;
    }
    if (type instanceof ArrayType || type instanceof RangeType) {
      return this.typeContainsTypeParameterReference(type.elementType, typeParameters);
    }
    if (type instanceof TupleType) {
      for (const element of type.elements) {
        if (this.typeContainsTypeParameterReference(element, typeParameters)) return true;
      }
      return false;
    }
    if (type instanceof UnionType || type instanceof IntersectionType) {
      for (const member of type.types) {
        if (this.typeContainsTypeParameterReference(member, typeParameters)) return true;
      }
      return false;
    }
    if (type instanceof FunctionType) {
      const functionType = type as FunctionType;
      for (const parameter of functionType.parameters) {
        if (this.typeContainsTypeParameterReference(parameter.type, typeParameters)) return true;
      }
      return this.typeContainsTypeParameterReference(functionType.returnType, typeParameters);
    }
    if (type instanceof ObjectType) {
      for (const property of (type as ObjectType).properties.values()) {
        if (this.typeContainsTypeParameterReference(property, typeParameters)) return true;
      }
      return false;
    }
    return false;
  }

  private typeContainsActiveTypeParameterReference(type: AnalysisType): boolean {
    return this.activeTypeParameterScopes.some((scope) =>
      this.typeContainsTypeParameterReference(type, scope)
    );
  }

  private escapeRegexText(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  }

  private referencesTypeParameterWord(text: string, names: ReadonlySet<string>): boolean {
    for (const name of names) {
      const cached = this.typeParameterWordPatterns.get(name);
      const pattern = cached ?? new RegExp(`\\b${this.escapeRegexText(name)}\\b`);
      if (!cached) this.typeParameterWordPatterns.set(name, pattern);
      if (pattern.test(text)) return true;
    }
    return false;
  }

  private typeContainsUnknown(type: AnalysisType): boolean {
    if (isUnknownType(type)) {
      return true;
    }
    if (type instanceof BuiltinType && (type.name === "unknown" || type.name === "any")) {
      return true;
    }
    if (type instanceof NamedType) {
      return (type.typeArguments ?? []).some((argument) => this.typeContainsUnknown(argument));
    }
    if (type instanceof ArrayType || type instanceof RangeType) {
      return this.typeContainsUnknown(type.elementType);
    }
    if (type instanceof TupleType) {
      return type.elements.some((element) => this.typeContainsUnknown(element));
    }
    if (type instanceof UnionType || type instanceof IntersectionType) {
      return type.types.some((member) => this.typeContainsUnknown(member));
    }
    if (type instanceof FunctionType) {
      return type.parameters.some((parameter) => this.typeContainsUnknown(parameter.type)) ||
        this.typeContainsUnknown(type.returnType);
    }
    if (type instanceof ObjectType) {
      return [...type.properties.values()].some((property) => this.typeContainsUnknown(property));
    }
    return false;
  }

  private mergeInferredTypeParameterSubstitution(
    typeParameter: string,
    inferredType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): void {
    const previousType = substitutions.get(typeParameter);
    if (!previousType) {
      substitutions.set(typeParameter, inferredType);
      return;
    }

    if (previousType instanceof NamedType && previousType.name === typeParameter) {
      substitutions.set(typeParameter, inferredType);
      return;
    }

    if (isUnknownType(previousType) && !isUnknownType(inferredType)) {
      substitutions.set(typeParameter, inferredType);
      return;
    }

    if (!isUnknownType(previousType) && isUnknownType(inferredType)) {
      return;
    }

    if (this.isTypeAssignable(inferredType, previousType)) {
      return;
    }

    if (this.isTypeAssignable(previousType, inferredType)) {
      substitutions.set(typeParameter, inferredType);
    }
  }

  private validateFunctionTypeArgumentConstraints(
    genericType: FunctionType,
    instantiatedType: FunctionType,
    node: Node
  ): void {
    const typeParameters = genericType.typeParameters ?? [];
    const constraints = genericType.typeParameterConstraints;
    if (!constraints || typeParameters.length === 0) {
      return;
    }
    const substitutions = this.inferredFunctionTypeConstraintSubstitutions(genericType, instantiatedType);
    if (!substitutions) {
      return;
    }
    this.withTypeParameters(typeParameters, () => {
      for (const typeParameter of typeParameters) {
        const constraint = constraints.get(typeParameter);
        const typeArgument = substitutions.get(typeParameter);
        if (!constraint || !typeArgument) {
          continue;
        }
        if (typeArgument instanceof NamedType && typeParameters.includes(typeArgument.name)) {
          continue;
        }
        this.validateTypeArgumentConstraint(
          typeParameter,
          typeArgument,
          this.substituteTypeParameters(constraint, substitutions),
          node
        );
      }
    }, constraints);
  }

  private inferredFunctionTypeConstraintSubstitutions(
    genericType: FunctionType,
    instantiatedType: FunctionType
  ): Map<string, AnalysisType> | null {
    const argumentsForCall = this.callTypeArguments.get(instantiatedType);
    if (argumentsForCall) return argumentsForCall;
    const typeParameters = genericType.typeParameters ?? [];
    if (typeParameters.length === 0) {
      return null;
    }
    const substitutions = new Map<string, AnalysisType>();
    for (const typeParameter of typeParameters) {
      substitutions.set(typeParameter, namedType(typeParameter));
    }
    this.inferTypeParameterSubstitutions(
      genericType,
      instantiatedType,
      new Set(typeParameters),
      new Set(),
      substitutions
    );
    return substitutions;
  }

  private satisfiesFunctionTypeArgumentConstraints(
    genericType: FunctionType,
    instantiatedType: FunctionType
  ): boolean {
    const typeParameters = genericType.typeParameters ?? [];
    const constraints = genericType.typeParameterConstraints;
    if (!constraints || typeParameters.length === 0) {
      return true;
    }
    const substitutions = this.inferredFunctionTypeConstraintSubstitutions(genericType, instantiatedType);
    if (!substitutions) {
      return true;
    }
    return this.withTypeParametersResult<boolean>(typeParameters, () => {
      for (const typeParameter of typeParameters) {
        const constraint = constraints.get(typeParameter);
        const typeArgument = substitutions.get(typeParameter);
        if (!constraint || !typeArgument) {
          continue;
        }
        if (typeArgument instanceof NamedType && typeParameters.includes(typeArgument.name)) {
          continue;
        }
        const substitutedConstraint = this.substituteTypeParameters(constraint, substitutions);
        const assignable = this.isTypeAssignable(typeArgument, substitutedConstraint);
        if (!assignable) {
          return false;
        }
      }
      return true;
    }, constraints);
  }


  private callableTypeFrom(type: AnalysisType, argumentTypes: AnalysisType[] = []): FunctionType | null {
    if (type instanceof FunctionType) {
      return type;
    }
    if (type instanceof IntersectionType) {
      for (const member of type.types) {
        const callable = this.callableTypeFrom(member, argumentTypes);
        if (callable) {
          return callable;
        }
      }
      return null;
    }
    if (type instanceof NamedType) {
      const expanded = this.expandTypeAliases(this.normalizeLooseNamedType(type));
      if (!isSameType(expanded, type)) {
        return this.callableTypeFrom(expanded, argumentTypes);
      }
      const classCallable = this.classCallableTypeForNamedType(type);
      if (classCallable) {
        return classCallable;
      }
      const interfaceCallable = this.interfaceCallableTypeForNamedType(type, argumentTypes);
      if (interfaceCallable) {
        return interfaceCallable;
      }
    }
    if (!(type instanceof UnionType)) {
      return null;
    }
    const callableMembers: FunctionType[] = [];
    for (const member of type.types) {
      callableMembers.push(...this.callableCandidatesFrom(member));
    }
    for (const member of callableMembers) {
      if (this.isCallableOverloadMatch(member, argumentTypes)) return member;
    }
    return callableMembers.length > 0 ? callableMembers[0]! : null;
  }

  private callableCandidatesFrom(type: AnalysisType): FunctionType[] {
    if (type instanceof FunctionType) {
      return [type];
    }
    if (type instanceof IntersectionType) {
      const candidates: FunctionType[] = [];
      for (const member of type.types) candidates.push(...this.callableCandidatesFrom(member));
      return candidates;
    }
    if (type instanceof NamedType) {
      const expanded = this.expandTypeAliases(this.normalizeLooseNamedType(type));
      if (!isSameType(expanded, type)) {
        return this.callableCandidatesFrom(expanded);
      }
      const classCallable = this.classCallableTypeForNamedType(type);
      const interfaceOverloads = this.collectInterfaceCallableOverloads(type);
      return classCallable ? [classCallable, ...interfaceOverloads] : interfaceOverloads;
    }
    if (type instanceof UnionType) {
      const callableMembers: FunctionType[] = [];
      for (const member of type.types) {
        callableMembers.push(...this.callableCandidatesFrom(member));
      }
      return callableMembers;
    }
    return [];
  }

  private interfaceCallableTypeForNamedType(
    type: NamedType,
    argumentTypes: AnalysisType[]
  ): FunctionType | null {
    const overloads = this.collectInterfaceCallableOverloads(type);
    if (overloads.length === 0) {
      return null;
    }
    for (const member of overloads) {
      if (this.isCallableOverloadMatch(member, argumentTypes)) return member;
    }
    return overloads[0]!;
  }

  private classCallableTypeForNamedType(type: NamedType): FunctionType | null {
    const classStatement = this.classStatementsByName.get(type.name);
    if (!classStatement) {
      return null;
    }
    const typeParameterNames = typeParameterNameList(classStatement.typeParameters ?? []);
    if (typeParameterNames.length === 0) {
      return this.constructorFunctionType(classStatement, this.bound.rootScope);
    }
    const substitutions = new Map<string, AnalysisType>();
    for (let index = 0; index < typeParameterNames.length; index += 1) {
      const typeParameterName = typeParameterNames[index]!;
      substitutions.set(typeParameterName, namedTypeArgument(type, index) ?? namedType(typeParameterName));
    }
    return this.substituteTypeParameters(
      this.constructorFunctionType(classStatement, this.bound.rootScope),
      substitutions
    ) as FunctionType;
  }

  private isCallableOverloadMatch(
    calleeType: FunctionType,
    argumentTypes: AnalysisType[]
  ): boolean {
    if (this.isCallableMatch(calleeType, argumentTypes)) {
      return true;
    }
    if ((calleeType.typeParameters?.length ?? 0) === 0) {
      return false;
    }
    const instantiated = this.instantiateFunctionType(calleeType, [], argumentTypes);
    return this.isCallableMatch(instantiated, argumentTypes)
      && this.satisfiesFunctionTypeArgumentConstraints(calleeType, instantiated);
  }

  private candidatesForTypeArguments(candidates: FunctionType[], count: number): FunctionType[] {
    if (!count || candidates.length < 2) return candidates;
    // Keep the widest signatures for an accurate diagnostic when every
    // overload rejects the supplied type argument count.
    const maximum = candidates.reduce((size, candidate) =>
      Math.max(size, candidate.typeParameters?.length ?? 0), 0);
    const required = Math.min(count, maximum);
    return candidates.filter(candidate => (candidate.typeParameters?.length ?? 0) >= required);
  }

  private selectBestCallableCandidate(
    candidates: FunctionType[],
    call: CallExpression,
    scope: Scope,
    explicitTypeArguments: AnalysisType[],
    argumentTypes: AnalysisType[],
    preferredArgumentTypes: AnalysisType[],
    expectedType?: AnalysisType
  ): FunctionType | null {
    if (candidates.length <= 1) {
      return candidates[0] ?? null;
    }

    const arityCompatibleCandidates = candidates.filter((candidate) =>
      this.callArgumentCountIsCompatible(call, candidate)
    );
    if (arityCompatibleCandidates.length === 1) return arityCompatibleCandidates[0]!;
    if (arityCompatibleCandidates.length > 0) {
      candidates = arityCompatibleCandidates;
    }

    let best: { candidate: FunctionType; score: number; suppliesFunctionContext: boolean } | null = null;
    for (const candidate of candidates) {
      const baseline = this.issues.length;
      const hasNamedArguments = call.args.some((argument) => argument instanceof NamedArgument);
      const baseInferenceArgumentTypes = hasNamedArguments
        ? this.reorderNamedArgumentTypes(call.args, preferredArgumentTypes, candidate)
        : preferredArgumentTypes;
      const inferenceArgumentTypes = hasNamedArguments
        ? baseInferenceArgumentTypes
        : this.literalSensitiveInferenceArgumentTypes(
            candidate,
            call.args,
            baseInferenceArgumentTypes
          );
      const firstPassInferenceArgumentTypes = hasNamedArguments
        ? inferenceArgumentTypes
        : this.deferContextualCallArgumentInference(call, candidate, inferenceArgumentTypes);
      const firstPass = this.instantiateFunctionType(
        candidate,
        explicitTypeArguments,
        firstPassInferenceArgumentTypes,
        expectedType,
        false,
        true,
        false
      );
      const suppliesFunctionContext = call.args.every((argument, index) =>
        !this.isFunctionLikeExpression(argument)
        || argument.parameters.some((parameter) => parameter.typeAnnotation !== undefined)
        || this.contextualFunctionExpectedType(this.expectedTypeForCallArgument(firstPass, index)) !== undefined
      );
      const contextualArgumentTypes = hasNamedArguments
        ? inferenceArgumentTypes
        : this.applyCallArgumentContext(call, scope, firstPass, inferenceArgumentTypes);
      const contextualIssueCount = this.issues.length - baseline;
      this.issues.length = baseline;
      const instantiated = contextualArgumentTypes === argumentTypes
        ? this.instantiateFunctionType(
            candidate,
            explicitTypeArguments,
            inferenceArgumentTypes,
            expectedType,
            true,
            true,
            true
          )
        : this.instantiateFunctionType(
            candidate,
            explicitTypeArguments,
            contextualArgumentTypes,
            expectedType,
            true,
            true,
            true
          );
      const score =
        contextualIssueCount +
        this.nonContextualCallArgumentMismatchCount(call, firstPass, preferredArgumentTypes) +
        this.functionTypeConstraintMismatchCount(call.callee, candidate, instantiated) +
        this.callArgumentMismatchCount(
          call,
          candidate,
          instantiated,
          hasNamedArguments ? argumentTypes : contextualArgumentTypes
        );
      if (
        !best
        || (suppliesFunctionContext && !best.suppliesFunctionContext)
        || (suppliesFunctionContext === best.suppliesFunctionContext && score < best.score)
      ) {
        best = { candidate, score, suppliesFunctionContext };
        if (score === 0 && suppliesFunctionContext) {
          break;
        }
      }
    }
    return best?.candidate ?? candidates[0] ?? null;
  }

  private callArgumentCountIsCompatible(
    call: CallExpression,
    calleeType: FunctionType
  ): boolean {
    const providedCount = call.args.length;
    const lastParameter = calleeType.parameters[calleeType.parameters.length - 1];
    const restParameter = lastParameter?.rest ? lastParameter : undefined;
    const fixedParameters = restParameter ? calleeType.parameters.slice(0, -1) : calleeType.parameters;
    const requiredCount = fixedParameters.filter((parameter) => !parameter.optional).length;
    if (providedCount < requiredCount) {
      return false;
    }
    if (restParameter?.type instanceof TupleType) {
      const restElements = restParameter.type.elements;
      const lastRestElement = restElements[restElements.length - 1];
      const hasVariadicTail = lastRestElement instanceof ArrayType;
      let minimumRestCount = restElements.length - (hasVariadicTail ? 1 : 0);
      while (minimumRestCount > 0) {
        const element = restElements[minimumRestCount - 1]!;
        const isOptional = element instanceof UnionType && element.types.some(
          (member) => member instanceof BuiltinType && member.name === "undefined"
        );
        if (!isOptional) break;
        minimumRestCount -= 1;
      }
      const providedRestCount = providedCount - fixedParameters.length;
      if (providedRestCount < minimumRestCount) {
        return false;
      }
      if (!hasVariadicTail && providedRestCount > restElements.length) {
        return false;
      }
    }
    if (!restParameter && providedCount > fixedParameters.length) {
      return false;
    }
    return true;
  }

  private nonContextualCallArgumentMismatchCount(
    call: CallExpression,
    calleeType: FunctionType,
    argumentTypes: AnalysisType[]
  ): number {
    let count = 0;
    for (let index = 0; index < call.args.length; index += 1) {
      const argument = call.args[index]!;
      const expectedType = this.expectedTypeForCallArgument(calleeType, index);
      const argumentType = argumentTypes[index];
      if (
        !expectedType ||
        !argumentType ||
        this.contextualTypeForExpressionArgument(argument, expectedType) !== null ||
        isUnknownType(expectedType) ||
        isUnknownType(argumentType)
      ) {
        continue;
      }
      const predicate = expectedType instanceof FunctionType && this.typePredicateTarget(expectedType.returnType);
      if (predicate && this.typeContainsTypeParameterReference(predicate, new Set(calleeType.typeParameters ?? []))) {
        continue;
      }
      const comparableType = this.effectiveArgumentTypeForValidation(argument, argumentType, expectedType);
      if (!this.isCallArgumentAssignable(comparableType, expectedType)) {
        count += 1;
      }
    }
    return count;
  }

  private functionTypeConstraintMismatchCount(
    node: Node,
    genericType: FunctionType,
    instantiatedType: FunctionType
  ): number {
    const baseline = this.issues.length;
    this.validateFunctionTypeArgumentConstraints(genericType, instantiatedType, node);
    const count = this.issues.length - baseline;
    this.issues.length = baseline;
    return count;
  }

  private callArgumentMismatchCount(
    call: CallExpression,
    genericType: FunctionType,
    calleeType: FunctionType,
    argumentTypes: AnalysisType[]
  ): number {
    const baseline = this.issues.length;
    if (call.args.some((argument) => argument instanceof NamedArgument)) {
      this.validateNamedCallArguments(call, calleeType, argumentTypes);
    } else {
      this.validateCallArguments(call, calleeType, argumentTypes);
    }
    let count = this.issues.length - baseline;
    this.issues.length = baseline;
    if (!this.satisfiesFunctionTypeArgumentConstraints(genericType, calleeType)) {
      count += 1000;
    }
    return count;
  }

  private collectInterfaceCallableOverloads(
    type: NamedType,
    visited = new Set<string>()
  ): FunctionType[] {
    const cacheKey = typeToString(type);
    if (visited.has(cacheKey)) {
      return [];
    }
    visited.add(cacheKey);

    const interfaceStatement = this.interfaceStatementsByName.get(type.name);
    if (!interfaceStatement) {
      return [];
    }

    const interfaceSubstitutions = this.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
    const overloads: FunctionType[] = [];

    for (const interfaceMember of interfaceStatement.members) {
      if (!(interfaceMember instanceof InterfaceMethodMember) || interfaceMember.name.name !== "call") {
        continue;
      }
      const methodMember = interfaceMember as InterfaceMethodMember;
      const ownerTypeParameters = this.interfaceMemberOwnerTypeParameters.get(methodMember)
        ?? interfaceStatement.typeParameters;
      // Merged declarations can bind their own type parameters.
      const substitutions = ownerTypeParameters === interfaceStatement.typeParameters
        ? interfaceSubstitutions
        : this.typeParameterSubstitutions(ownerTypeParameters, type);

      const methodTypeParameterNames = typeParameterNameList(methodMember.typeParameters ?? []);
      const availableTypeParameterNames: string[] = [...substitutions.keys(), ...methodTypeParameterNames];
      const methodType = this.withTypeParametersResult<FunctionType>(availableTypeParameterNames, (): FunctionType => {
        const methodParameters: FunctionTypeParameter[] = [];
        for (const parameter of methodMember.parameters) {
          if (parameter.thisParameter === true) continue;
          methodParameters.push(new FunctionTypeParameter(
            bindingNameText(parameter.name),
            this.typeFromAnnotationLooseWithTypeParameters(
              parameter.typeAnnotation,
              availableTypeParameterNames,
              cacheKey
            ) ?? UNKNOWN_TYPE,
            undefined,
            parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
            parameter.rest === true
          ));
        }
        return functionType(
          methodParameters,
          this.typeFromAnnotationLooseWithTypeParameters(
            methodMember.returnType,
            availableTypeParameterNames,
            cacheKey
          ) ?? builtinType("void"),
          methodTypeParameterNames,
          this.typeParameterConstraintMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, cacheKey),
          this.typeParameterDefaultMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, cacheKey),
          undefined,
          constTypeParameterNameSet(methodMember.typeParameters ?? [])
        );
      });
      const resolvedOverload = functionType(
        methodType.parameters.map((parameter) => new FunctionTypeParameter(
          parameter.name,
          this.substituteTypeParameters(parameter.type, substitutions),
          parameter.receiver || undefined,
          parameter.optional,
          parameter.rest || undefined
        )),
        this.substituteTypeParametersDeferred(methodType.returnType, substitutions),
        methodType.typeParameters,
        this.transformTypeMap(
          methodType.typeParameterConstraints,
          (constraint) => this.substituteTypeParameters(constraint, substitutions)
        ),
        this.transformTypeMap(
          methodType.typeParameterDefaults,
          (defaultType) => this.substituteTypeParameters(defaultType, substitutions)
        ),
        methodType.assertion,
        methodType.constTypeParameters
      );
      overloads.push(resolvedOverload);
    }

    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      const resolvedParentType = this.substituteTypeParameters(
        this.typeFromTypeNameLoose(parentType.name),
        interfaceSubstitutions
      );
      if (!(resolvedParentType instanceof NamedType)) {
        continue;
      }
      overloads.push(...this.collectInterfaceCallableOverloads(resolvedParentType, visited));
    }

    return overloads;
  }

  private isOmittableFunctionParameter(parameter: FunctionTypeParameter): boolean {
    if (parameter.optional) {
      return true;
    }
    const type = this.expandTypeAliases(parameter.type);
    if (this.isBuiltinTypeNamed(type, "void")) {
      return true;
    }
    return type instanceof UnionType && type.types.some((member) =>
      this.isBuiltinTypeNamed(member, "void")
    );
  }

  private isCallableMatch(calleeType: FunctionType, argumentTypes: AnalysisType[]): boolean {
    const lastParameter = calleeType.parameters.at(-1);
    const restParameter = lastParameter?.rest ? lastParameter : undefined;
    const fixedParameters = restParameter ? calleeType.parameters.slice(0, -1) : calleeType.parameters;
    const requiredCount = fixedParameters.filter((parameter) => !this.isOmittableFunctionParameter(parameter)).length;
    if (argumentTypes.length < requiredCount || (!restParameter && argumentTypes.length > fixedParameters.length)) {
      return false;
    }
    for (let index = 0; index < argumentTypes.length; index += 1) {
      const parameter = fixedParameters[index] ?? restParameter;
      if (!parameter) {
        return false;
      }
      const expectedType = restParameter && index >= fixedParameters.length
        ? this.restParameterExpectedTypeAt(restParameter.type, index - fixedParameters.length)
        : this.expectedTypeForFunctionParameter(parameter);
      const argumentType = argumentTypes[index]!;
      if (!isUnknownType(expectedType) && !isUnknownType(argumentType) && !this.isCallArgumentAssignable(argumentType, expectedType)) {
        return false;
      }
    }
    return true;
  }

  private isCallArgumentAssignable(argumentType: AnalysisType, expectedType: AnalysisType): boolean {
    const expectedFunctionType = argumentType instanceof FunctionType && !(expectedType instanceof FunctionType)
      ? this.contextualFunctionExpectedType(expectedType)
      : undefined;
    const effectiveExpectedType = expectedFunctionType ?? expectedType;
    if (!(argumentType instanceof FunctionType) || !(effectiveExpectedType instanceof FunctionType)) {
      return this.isTypeAssignable(argumentType, effectiveExpectedType);
    }
    if (effectiveExpectedType.parameters.length === 0 && this.returnValueIsOptional(effectiveExpectedType.returnType)) {
      return true;
    }

    const expandTupleRestParameters = (parameters: FunctionTypeParameter[]): FunctionTypeParameter[] => {
      const restParameter = parameters[parameters.length - 1];
      if (restParameter?.rest !== true || !(restParameter.type instanceof TupleType)) {
        return parameters;
      }
      const tupleRestType = restParameter.type as TupleType;
      const expanded = parameters.slice(0, -1);
      for (let index = 0; index < tupleRestType.elements.length; index += 1) {
        expanded.push(new FunctionTypeParameter(
          `${restParameter.name}${index + 1}`,
          tupleRestType.elements[index]!
        ));
      }
      return expanded;
    };
    const argumentParameters = expandTupleRestParameters(argumentType.parameters);
    const expectedParameters = expandTupleRestParameters(effectiveExpectedType.parameters);
    const expectedRestParameter = expectedParameters.at(-1)?.rest === true
      ? expectedParameters.at(-1)
      : undefined;
    const expectedFixedParameterCount = expectedRestParameter
      ? expectedParameters.length - 1
      : expectedParameters.length;
    const argumentRequiredCount = argumentParameters.filter((parameter) => !parameter.optional).length;
    if (!expectedRestParameter && argumentRequiredCount > expectedParameters.length) {
      return false;
    }

    for (let index = 0; index < argumentParameters.length; index += 1) {
      const argumentParameter = argumentParameters[index];
      const expectedParameter = expectedParameters[index] ?? expectedRestParameter;
      if (!argumentParameter || !expectedParameter) {
        return false;
      }
      const expectedParameterType = expectedRestParameter && index >= expectedFixedParameterCount
        ? this.restParameterExpectedTypeAt(expectedRestParameter.type, index - expectedFixedParameterCount)
        : expectedParameter.type;
      if (!this.isTypeAssignable(expectedParameterType, argumentParameter.type)) {
        return false;
      }
      if (
        expectedParameter !== expectedRestParameter
        && (expectedParameter.optional ?? false) === true
        && (argumentParameter.optional ?? false) === false
      ) {
        return false;
      }
    }

    if (effectiveExpectedType.returnType instanceof BuiltinType && effectiveExpectedType.returnType.name === "void") {
      return true;
    }
    return this.isTypeAssignable(argumentType.returnType, effectiveExpectedType.returnType);
  }

  private effectiveArgumentTypeForValidation(
    argumentExpression: Expr | undefined,
    argumentType: AnalysisType,
    expectedType: AnalysisType
  ): AnalysisType {
    if (!argumentExpression) {
      return argumentType;
    }
    if (
      this.isFunctionLikeExpression(argumentExpression) &&
      argumentType instanceof FunctionType &&
      argumentExpression.parameters.every((parameter) => parameter.typeAnnotation === undefined)
    ) {
      const contextualFunction = this.contextualFunctionExpectedType(expectedType);
      if (contextualFunction && contextualFunction.parameters.length >= argumentType.parameters.length) {
        return functionType(
          contextualFunction.parameters.slice(0, argumentType.parameters.length),
          argumentType.returnType
        );
      }
    }
    if (!this.expectedTypeDependsOnLiteral(expectedType)) {
      return argumentType;
    }
    if (argumentExpression instanceof Identifier) {
      const value = this.constantReferences.get(argumentExpression);
      return value ? this.contextualLiteralType(value, expectedType) ?? argumentType : argumentType;
    }
    return this.literalArgumentType(argumentExpression, argumentType);
  }

  private expectedTypeDependsOnLiteral(type: AnalysisType, visited = new Set<string>()): boolean {
    const visitKey = `${type.kind}:${typeToString(type)}`;
    if (visited.has(visitKey)) {
      return false;
    }
    visited.add(visitKey);
    if (type instanceof NamedType) {
      const expanded = this.expandTypeAliases(this.normalizeLooseNamedType(type));
      if (!isSameType(expanded, type)) {
        return this.expectedTypeDependsOnLiteral(expanded, visited);
      }
    }
    if (type instanceof LiteralType) {
      return true;
    }
    if (type instanceof UnionType) {
      return type.types.some((member) => this.expectedTypeDependsOnLiteral(member, visited));
    }
    if (type instanceof IntersectionType) {
      return type.types.some((member) => this.expectedTypeDependsOnLiteral(member, visited));
    }
    if (type instanceof ObjectType) {
      for (const member of (type as ObjectType).properties.values()) {
        if (this.expectedTypeDependsOnLiteral(member, visited)) {
          return true;
        }
      }
    }
    return false;
  }



  private validateJsxComponentAttributes(
    jsxElement: JsxElement,
    componentType: FunctionType | null,
    scope: Scope
  ): void {
    for (const attr of jsxElement.attributes) {
      if (attr instanceof JsxSpreadAttribute) {
        this.visitExpression((attr as JsxSpreadAttribute).expression, scope);
      }
    }

    if (jsxElement.reference === undefined) {
      const intrinsic = this.jsxIntrinsicElementInfo(jsxElement.tagName);
      if (intrinsic && !this.diagnosticsOnly) {
        this.jsxElementResolutions.push(new JsxElementResolution(jsxElement, intrinsic.symbol));
        this.jsxPropsByElement.set(jsxElement, intrinsic.props);
      }
      this.visitJsxAttributeValues(
        jsxElement,
        scope,
        intrinsic?.props,
        intrinsic?.propsType
      );
      return;
    }

    if (!componentType) {
      this.visitJsxAttributeValues(jsxElement, scope);
      return;
    }

    const propsParameter = componentType.parameters[0];
    if (!propsParameter || propsParameter.rest === true) {
      this.visitJsxAttributeValues(jsxElement, scope);
      return;
    }

    const propsType = propsParameter.type;
    if (isUnknownType(propsType) || (propsType instanceof BuiltinType && propsType.name === "any")) {
      this.visitJsxAttributeValues(jsxElement, scope);
      return;
    }

    const expectedProps = this.propertyMapFromJsxPropsType(propsType);
    if (!expectedProps) {
      this.visitJsxAttributeValues(jsxElement, scope);
      return;
    }
    if (!this.diagnosticsOnly) this.jsxPropsByElement.set(jsxElement, expectedProps);

    const provided = new Set<string>();
    for (const attr of jsxElement.attributes) {
      if (!(attr instanceof JsxAttribute)) {
        continue;
      }
      const attribute = attr as JsxAttribute;
      const expectedType = expectedProps.get(attribute.name);
      if (!expectedType) {
        this.jsxAttributeValueType(attribute, scope);
        this.issues.push({
          message: `No parameter named '${attribute.name}'`,
          node: attribute
        });
        continue;
      }

      if (!this.diagnosticsOnly) {
        const attributeSymbol = this.resolveJsxAttributeSymbol(jsxElement, attribute, expectedType);
        if (attributeSymbol) this.jsxAttributeResolutions.push(new JsxAttributeResolution(attribute, attributeSymbol));
      }

      if (provided.has(attribute.name)) {
        this.issues.push({
          message: `Parameter '${attribute.name}' specified more than once`,
          node: attribute
        });
      }
      provided.add(attribute.name);

      const valueNode = attribute.value instanceof JsxExpressionContainer
        ? (attribute.value as JsxExpressionContainer).expression
        : attribute.value ?? attribute;
      const attributeType = this.jsxAttributeValueType(attribute, scope, expectedType);
      if (isUnknownType(expectedType) || isUnknownType(attributeType)) {
        continue;
      }
      if (this.isTypeAssignable(attributeType, expectedType)) {
        continue;
      }
      this.issues.push({
        message: `Argument of type '${typeToString(attributeType)}' is not assignable to parameter '${attribute.name}' of type '${typeToString(expectedType)}'`,
        node: valueNode
      });
      this.reportNestedMismatchContext(attributeType, expectedType, valueNode);
    }

    if (jsxElement.children.length > 0 && expectedProps.has("children")) {
      provided.add("children");
    }

    for (const propertyName of expectedProps.keys()) {
      const propertyType = expectedProps.get(propertyName)!;
      if (provided.has(propertyName) || this.isOptionalJsxPropType(propertyType)) {
        continue;
      }
      this.issues.push({
        message: `Missing required argument for parameter '${propertyName}'`,
        node: jsxElement.reference
      });
    }
  }

  private resolveJsxAttributeSymbol(
    jsxElement: JsxElement,
    attribute: JsxAttribute,
    expectedType: AnalysisType
  ): AnalysisSymbol | null {
    if (!jsxElement.reference || !(jsxElement.reference instanceof Identifier)) {
      return null;
    }

    const referenceIdentifier = jsxElement.reference as Identifier;
    const referenceResolution = this.identifierResolutions.find(
      (resolution) => resolution.identifier === referenceIdentifier
    ) as IdentifierResolution | undefined;
    const functionStatement = this.functionStatementsByName.get(referenceIdentifier.name);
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

  private visitJsxAttributeValues(
    jsxElement: JsxElement,
    scope: Scope,
    expectedProps?: Map<string, AnalysisType> | null,
    propsType?: AnalysisType
  ): void {
    for (const attr of jsxElement.attributes) {
      if (attr instanceof JsxAttribute) {
        const attribute = attr as JsxAttribute;
        const expectedType = expectedProps?.get(attribute.name);
        if (!this.diagnosticsOnly && expectedType && propsType) {
          const member = this.findJsxPropsMemberResolution(propsType, attribute.name);
          if (member) {
            this.jsxAttributeResolutions.push(new JsxAttributeResolution(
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
        this.jsxAttributeValueType(attribute, scope, expectedType);
      }
    }
  }

  private jsxIntrinsicElementTypeNames(): string[] {
    const conventionalNames = [
      "JSX.IntrinsicElements",
      "JSXInternal.IntrinsicElements",
      "IntrinsicElements"
    ];
    const discoveredNames = [...this.interfaceStatementsByName.keys()]
      .filter((name) => name.endsWith(".IntrinsicElements"));
    return [...new Set([...conventionalNames, ...discoveredNames])];
  }

  private jsxIntrinsicElementInfo(tagName: string): JsxIntrinsicElementInfo | null {
    if (this.jsxIntrinsicElementInfoCache.has(tagName)) {
      return this.jsxIntrinsicElementInfoCache.get(tagName) ?? null;
    }
    for (const candidateName of this.jsxIntrinsicElementTypeNames()) {
      const intrinsicElements = this.resolveNamedTypeMembers(namedType(candidateName));
      const propsType = intrinsicElements?.get(tagName);
      if (!propsType) {
        continue;
      }
      const props = this.propertyMapFromJsxPropsType(propsType);
      if (!props) {
        continue;
      }

      const interfaceStatement = this.interfaceStatementsByName.get(candidateName);
      const member = interfaceStatement?.members.find((candidate) => candidate.name.name === tagName);
      const elementType = this.findJsxElementType(propsType);
      const elementDeclaration = elementType
        ? this.interfaceStatementsByName.get(elementType.name) ?? this.classStatementsByName.get(elementType.name)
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
      this.jsxIntrinsicElementInfoCache.set(tagName, info);
      return info;
    }

    this.jsxIntrinsicElementInfoCache.set(tagName, null);
    return null;
  }

  private collectJsxIntrinsicElementSymbols(): void {
    for (const candidateName of this.jsxIntrinsicElementTypeNames()) {
      const statement = this.interfaceStatementsByName.get(candidateName);
      if (!statement) {
        continue;
      }
      for (const member of statement.members) {
        if (this.jsxIntrinsicElementSymbols.has(member.name.name)) {
          continue;
        }
        const declaredTypeName = member instanceof InterfacePropertyMember
          ? member.typeAnnotation.name
          : member.returnType?.name ?? "unknown";
        this.jsxIntrinsicElementSymbols.set(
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

  private findJsxElementType(type: AnalysisType, visited = new Set<string>()): NamedType | null {
    if (type instanceof NamedType) {
      const key = typeToString(type);
      if (visited.has(key)) {
        return null;
      }
      visited.add(key);
      for (const argument of type.typeArguments ?? []) {
        const elementType = this.findJsxElementType(argument, visited);
        if (elementType) {
          return elementType;
        }
      }
      if (
        type.name.endsWith("Element") &&
        (this.interfaceStatementsByName.has(type.name) || this.classStatementsByName.has(type.name))
      ) {
        return type;
      }
      const expanded = this.expandTypeAliases(type);
      if (expanded !== type) {
        return this.findJsxElementType(expanded, visited);
      }
      return null;
    }
    if (type instanceof IntersectionType || type instanceof UnionType) {
      for (const member of type.types) {
        const elementType = this.findJsxElementType(member, visited);
        if (elementType) {
          return elementType;
        }
      }
    }
    return null;
  }

  private findJsxPropsMemberResolution(
    type: AnalysisType,
    memberName: string,
    visited = new Set<string>()
  ): { symbol: AnalysisSymbol; ownerTypeName: string } | null {
    if (type instanceof IntersectionType || type instanceof UnionType) {
      for (const candidate of type.types) {
        const resolution = this.findJsxPropsMemberResolution(candidate, memberName, visited);
        if (resolution) {
          return resolution;
        }
      }
      return null;
    }
    if (type instanceof ObjectType) {
      const ownerTypeName = type.propertyOwnerTypeNames?.get(memberName);
      return ownerTypeName
        ? this.findJsxPropsMemberResolution(namedType(ownerTypeName), memberName, visited)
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
    const statement = this.interfaceStatementsByName.get(type.name);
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
        const resolvedParent = this.typeFromTypeNameLoose(parentType.name);
        const inherited = this.findJsxPropsMemberResolution(resolvedParent, memberName, visited);
        if (inherited) {
          return inherited;
        }
      }
    }

    const expanded = this.expandTypeAliases(type);
    return expanded === type ? null : this.findJsxPropsMemberResolution(expanded, memberName, visited);
  }

  private objectTypeWithPropertyOrigins(
    properties: ReadonlyMap<string, AnalysisType>,
    sourceType: AnalysisType
  ): ObjectType {
    const propertyOwnerTypeNames = new Map<string, string>();
    for (const propertyName of properties.keys()) {
      const resolution = this.findJsxPropsMemberResolution(sourceType, propertyName);
      if (resolution) {
        propertyOwnerTypeNames.set(propertyName, resolution.ownerTypeName);
      }
    }
    return objectTypeWithProperties(properties, propertyOwnerTypeNames);
  }

  private jsxAttributeValueType(attribute: JsxAttribute, scope: Scope, expectedType?: AnalysisType): AnalysisType {
    if (!attribute.value) {
      return builtinType("boolean");
    }
    if (attribute.value instanceof JsxExpressionContainer) {
      return this.visitExpression((attribute.value as JsxExpressionContainer).expression, scope, expectedType);
    }
    return this.visitExpression(attribute.value, scope, expectedType);
  }

  private propertyMapFromJsxPropsType(propsType: AnalysisType): Map<string, AnalysisType> | null {
    if (propsType instanceof ObjectType) {
      return new Map((propsType as ObjectType).properties);
    }
    if (propsType instanceof NamedType) {
      return this.resolveNamedTypeMembers(propsType);
    }
    if (propsType instanceof IntersectionType) {
      const merged = new Map<string, AnalysisType>();
      for (const member of propsType.types) {
        const memberMap = this.propertyMapFromJsxPropsType(member);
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

  private isOptionalJsxPropType(type: AnalysisType): boolean {
    return type instanceof UnionType && type.types.some((member) =>
      this.isBuiltinTypeNamed(member, "undefined")
    );
  }

  private isBuiltinTypeNamed(
    type: AnalysisType | null | undefined,
    name: BuiltinType["name"]
  ): boolean {
    return Boolean(type && type instanceof BuiltinType && type.name === name);
  }

  private validateCallArguments(
    call: CallExpression | NewExpression,
    calleeType: FunctionType,
    argumentTypes: AnalysisType[]
  ): void {
    const diagnosticNode = call.callee instanceof MemberExpression
      ? (call.callee as MemberExpression).property
      : call instanceof CallExpression
        ? call
        : call.callee;
    const args = call.args ?? [];
    const lastParameter = calleeType.parameters[calleeType.parameters.length - 1];
    const restParameter = lastParameter?.rest ? lastParameter : undefined;
    const fixedParameters = restParameter ? calleeType.parameters.slice(0, -1) : calleeType.parameters;
    const requiredCount = fixedParameters.filter((parameter) => !this.isOmittableFunctionParameter(parameter)).length;
    const providedCount = argumentTypes.length;
    const totalCount = fixedParameters.length;

    if (providedCount < requiredCount) {
      this.issues.push({
        message: `Expected at least ${requiredCount} argument(s), but got ${providedCount}`,
        node: diagnosticNode
      });
    } else if (!restParameter && providedCount > totalCount) {
      this.issues.push({
        message: `Expected at most ${totalCount} argument(s), but got ${providedCount}`,
        node: diagnosticNode
      });
      for (let index = totalCount; index < providedCount; index += 1) {
        this.issues.push({
          message: `Unexpected argument ${index + 1}; function expects at most ${totalCount} argument(s)`,
          node: args[index] ?? call
        });
      }
    }

    const comparableCount: number = restParameter ? providedCount : Math.min(providedCount, totalCount);
    for (let index = 0; index < comparableCount; index += 1) {
      const argumentExpression = args[index];
      const parameter = fixedParameters[index] ?? restParameter;
      if (!parameter) {
        continue;
      }
      const argumentType = argumentTypes[index]!;
      const expectedType = restParameter && index >= fixedParameters.length
        ? this.restParameterExpectedTypeAt(restParameter.type, index - fixedParameters.length)
        : this.expectedTypeForFunctionParameter(parameter);
      const rawComparableArgumentType = argumentExpression instanceof SpreadExpression
        ? spreadArgumentElementType(argumentType)
        : argumentType;
      const comparableArgumentType = this.effectiveArgumentTypeForValidation(
        argumentExpression,
        rawComparableArgumentType,
        expectedType
      );
      if (isUnknownType(expectedType) || isUnknownType(comparableArgumentType)) {
        continue;
      }
      if (this.isCallArgumentAssignable(comparableArgumentType, expectedType)) {
        continue;
      }

      this.issues.push({
        message: `Argument ${index + 1} of type '${typeToString(comparableArgumentType)}' is not assignable to parameter '${parameter.name}' of type '${typeToString(expectedType)}'`,
        node: argumentExpression ?? call
      });
      if (argumentExpression) {
        this.reportNestedMismatchContext(comparableArgumentType, expectedType, argumentExpression);
      }
    }
  }

  /**
   * Reorders the written-order argument types of a call that uses named
   * arguments into the callee's positional parameter order. Positional
   * arguments fill parameters left to right; named arguments target the
   * parameter matching their name. Slots without a provided value keep
   * `UNKNOWN_TYPE`. Used to feed generic inference as if the call were
   * positional.
   */
  private reorderNamedArgumentTypes(
    args: Expr[],
    argumentTypes: AnalysisType[],
    calleeType: FunctionType
  ): AnalysisType[] {
    const parameterNames = calleeType.parameters.map((parameter) => parameter.name);
    const ordered: AnalysisType[] = parameterNames.map((): AnalysisType => UNKNOWN_TYPE);
    let positionalIndex = 0;
    for (let index = 0; index < args.length; index += 1) {
      const argument = args[index]!;
      const argumentType = argumentTypes[index] ?? UNKNOWN_TYPE;
      if (argument instanceof NamedArgument) {
        const parameterIndex = parameterNames.indexOf((argument as NamedArgument).name.name);
        if (parameterIndex >= 0) {
          ordered[parameterIndex] = argumentType;
        }
        continue;
      }
      if (positionalIndex < ordered.length) {
        ordered[positionalIndex] = argumentType;
      }
      positionalIndex += 1;
    }
    return ordered;
  }

  /**
   * Validates a call whose arguments include named arguments. Each named
   * argument is matched to the parameter sharing its name; positional
   * arguments fill parameters left to right. Reports unknown parameter names,
   * duplicate assignments, missing required parameters and per-argument type
   * mismatches.
   */
  private validateNamedCallArguments(
    call: CallExpression,
    calleeType: FunctionType,
    argumentTypes: AnalysisType[]
  ): void {
    const parameters = calleeType.parameters;
    const parameterIndexByName = new Map<string, number>();
    parameters.forEach((parameter, index) => parameterIndexByName.set(parameter.name, index));
    const lastParameter = parameters[parameters.length - 1];
    const restParameter = lastParameter?.rest ? lastParameter : undefined;
    const provided = new Set<number>();
    let positionalIndex = 0;

    for (let index = 0; index < call.args.length; index += 1) {
      const argument = call.args[index]!;
      const argumentType = argumentTypes[index] ?? UNKNOWN_TYPE;
      let parameterIndex: number;
      let parameter: (typeof parameters)[number] | undefined;

      if (argument instanceof NamedArgument) {
        const name = (argument as NamedArgument).name.name;
        const resolvedIndex = parameterIndexByName.get(name);
        if (resolvedIndex === undefined) {
          this.issues.push({
            message: `No parameter named '${name}'`,
            node: (argument as NamedArgument).name
          });
          continue;
        }
        parameterIndex = resolvedIndex;
        parameter = parameters[resolvedIndex];
      } else {
        parameterIndex = positionalIndex;
        parameter = parameters[positionalIndex] ?? restParameter;
        positionalIndex += 1;
      }

      if (parameter !== restParameter && provided.has(parameterIndex)) {
        this.issues.push({
          message: `Parameter '${parameter?.name ?? String(parameterIndex)}' specified more than once`,
          node: argument
        });
      }
      provided.add(parameterIndex);

      if (!parameter) {
        continue;
      }
      const valueNode = argument instanceof NamedArgument ? (argument as NamedArgument).value : argument;
      const comparableArgumentType = valueNode instanceof SpreadExpression
        ? spreadArgumentElementType(argumentType)
        : argumentType;
      const expectedType = this.expectedTypeForFunctionParameter(parameter);
      const effectiveArgumentType = this.effectiveArgumentTypeForValidation(
        valueNode,
        comparableArgumentType,
        expectedType
      );
      if (isUnknownType(expectedType) || isUnknownType(effectiveArgumentType)) {
        continue;
      }
      if (this.isCallArgumentAssignable(effectiveArgumentType, expectedType)) {
        continue;
      }
      this.issues.push({
        message: `Argument of type '${typeToString(effectiveArgumentType)}' is not assignable to parameter '${parameter.name}' of type '${typeToString(expectedType)}'`,
        node: valueNode
      });
      this.reportNestedMismatchContext(effectiveArgumentType, expectedType, valueNode);
    }

    const diagnosticNode = call.callee instanceof MemberExpression
      ? (call.callee as MemberExpression).property
      : call;
    for (let index = 0; index < parameters.length; index += 1) {
      const parameter = parameters[index]!;
      if (parameter.optional || parameter.rest || provided.has(index)) {
        continue;
      }
      this.issues.push({
        message: `Missing required argument for parameter '${parameter.name}'`,
        node: diagnosticNode
      });
    }
  }

  private classStatementForNewExpression(newExpression: NewExpression | CallExpression, calleeType: AnalysisType): ClassStatement | undefined {
    if (calleeType instanceof NamedType) {
      const classStatement = this.classStatementsByName.get(calleeType.name);
      if (classStatement) {
        return classStatement;
      }
    }
    if (!(newExpression.callee instanceof Identifier)) {
      return undefined;
    }
    return this.classStatementsByName.get((newExpression.callee as Identifier).name);
  }

  private inferConstructedType(
    newExpression: NewExpression | CallExpression,
    classStatement: ClassStatement,
    explicitTypeArguments: AnalysisType[],
    scope: Scope,
    expectedType?: AnalysisType
  ): AnalysisType {
    const instanceName = newExpression.callee instanceof Identifier &&
      this.classStatementsByName.get(newExpression.callee.name) === classStatement
      ? newExpression.callee.name : classStatement.name.name;
    const typeParameters = classStatement.typeParameters ?? [];
    const typeParameterNames = typeParameterNameList(typeParameters);
    const substitutions = new Map<string, AnalysisType>();
    const explicitTypeParameterNames = new Set<string>();
    for (let index = 0; index < typeParameterNames.length; index += 1) {
      const typeParameterName = typeParameterNames[index]!;
      const explicitTypeArgument = explicitTypeArguments[index];
      if (explicitTypeArgument) {
        substitutions.set(typeParameterName, explicitTypeArgument);
        explicitTypeParameterNames.add(typeParameterName);
      }
    }

    let constructorType = this.constructorFunctionType(classStatement, scope);
    if (substitutions.size > 0) {
      constructorType = this.substituteTypeParameters(constructorType, substitutions) as FunctionType;
    }

    if (classStatement.name.name === "Promise" && !explicitTypeParameterNames.has("T")) {
      this.trackPromiseResolver(newExpression);
    }
    const argumentTypes = this.withTypeParametersResult<AnalysisType[]>(typeParameterNames, (): AnalysisType[] =>
      this.visitConstructorArgumentsWithContext(newExpression, scope, constructorType)
    );

    const typeParameterSet = new Set(typeParameterNames);
    if (expectedType) {
      this.inferTypeParameterSubstitutions(
        namedType(instanceName, typeParameterNames.map((name) => namedType(name))),
        expectedType,
        typeParameterSet,
        explicitTypeParameterNames,
        substitutions
      );
    }
    for (let index = 0; index < constructorType.parameters.length && index < argumentTypes.length; index += 1) {
      this.inferTypeParameterSubstitutions(
        constructorType.parameters[index]!.type,
        argumentTypes[index]!,
        typeParameterSet,
        explicitTypeParameterNames,
        substitutions
      );
    }
    this.inferPromiseConstructorTypeArgument(newExpression, classStatement, substitutions, explicitTypeParameterNames);

    // Infer against the declared parameter first. Keep a compatible named
    // default as the contextual type for a structural object literal.
    for (const parameter of typeParameters) {
      const name = parameter.name.name;
      const inferred = substitutions.get(name);
      if (inferred && (!(inferred instanceof ObjectType) || !parameter.defaultType || explicitTypeParameterNames.has(name))) continue;
      const fallback = this.defaultTypeArgumentForTypeParameter(parameter, scope);
      if (!inferred || (fallback instanceof NamedType && this.isTypeAssignable(inferred, fallback))) {
        substitutions.set(name, fallback);
      }
    }

    const finalConstructorType = this.substituteTypeParameters(
      this.constructorFunctionType(classStatement, scope),
      substitutions
    ) as FunctionType;
    const finalArgumentTypes = this.visitConstructorArgumentsWithContext(newExpression, scope, finalConstructorType);
    this.validateCallArguments(newExpression, finalConstructorType, finalArgumentTypes);

    const typeArguments = typeParameterNames.map((typeParameterName): AnalysisType =>
      substitutions.get(typeParameterName) ?? namedType(typeParameterName));
    this.validateTypeParameterConstraints(typeParameters, typeArguments, newExpression.callee, scope);
    return namedType(instanceName, typeArguments);
  }

  private defaultTypeArgumentForTypeParameter(
    typeParameter: TypeParameter | undefined,
    scope: Scope
  ): AnalysisType {
    if (!typeParameter) {
      return UNKNOWN_TYPE;
    }
    return this.resolveTypeAnnotation(typeParameter.defaultType, scope)
      ?? namedType(typeParameter.name.name);
  }

  private constructorFunctionType(
    classStatement: ClassStatement,
    scope: Scope,
    derived = new Set<ClassStatement>()
  ): FunctionType {
    const typeParameterNames = typeParameterNameList(classStatement.typeParameters ?? []);
    return this.withTypeParametersResult<FunctionType>(typeParameterNames, (): FunctionType => {
      const constructorMember = classStatement.members.find(
        (member): member is ClassMethodMember => member instanceof ClassMethodMember && member.name.name === "constructor"
      );
      const parameters: FunctionTypeParameter[] = [];
      if (constructorMember) {
        const concreteConstructor = constructorMember as ClassMethodMember;
        for (const parameter of concreteConstructor.parameters) {
          parameters.push(new FunctionTypeParameter(
            bindingNameText(parameter.name),
            this.resolveTypeAnnotation(parameter.typeAnnotation, scope) ?? UNKNOWN_TYPE,
            undefined,
            parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
            parameter.rest === true
          ));
        }
      } else {
        const classScope = this.bound.scopeByNode.get(classStatement);
        for (const parameter of classStatement.primaryConstructorParameters ?? []) {
          const parameterName = bindingNameText(parameter.name);
          const boundParameterType = classScope?.symbols.get(parameterName)?.type;
          parameters.push(new FunctionTypeParameter(
            parameterName,
            this.resolveTypeAnnotation(parameter.typeAnnotation, scope)
              ?? (boundParameterType && !isUnknownType(boundParameterType) ? boundParameterType : undefined)
              ?? this.inferLooseInitializerType(parameter.defaultValue)
              ?? UNKNOWN_TYPE,
            undefined,
            parameter.defaultValue !== undefined,
            false
          ));
        }
      }
      if (!constructorMember && classStatement.primaryConstructorParameters === undefined &&
          classStatement.extendsType && (!classStatement.extendsArguments || this.expressionTypes.has(classStatement.extendsType)) &&
          !derived.has(classStatement)) {
        derived.add(classStatement);
        const baseType = this.baseType(classStatement.extendsType);
        if (this.expressionTypes.has(classStatement.extendsType) &&
            (!(baseType instanceof NamedType) || !this.classStatementsByName.has(baseType.name))) {
          parameters.push(new FunctionTypeParameter("args", arrayType(UNKNOWN_TYPE), undefined, true, true));
        }
        if (baseType instanceof NamedType) {
          const base = this.classStatementsByName.get(baseType.name);
          if (base && !derived.has(base)) {
            const baseScope = this.bound.scopeByNode.get(base)?.parent ?? scope;
            const baseConstructor = this.constructorFunctionType(base, baseScope, derived);
            const inherited = this.substituteTypeParameters(baseConstructor, this.typeParameterSubstitutions(base.typeParameters, baseType));
            if (inherited instanceof FunctionType) parameters.push(...inherited.parameters);
          }
        }
      }
      return functionType(
        parameters,
        namedType(classStatement.name.name, typeParameterNames.map((typeParameterName) => namedType(typeParameterName))),
        typeParameterNames,
        this.typeParameterConstraintMap(classStatement.typeParameters ?? [], scope)
      );
    });
  }

  private validatePrimaryBaseConstructorCall(statement: ClassStatement, scope: Scope): void {
    if (
      statement.primaryConstructorParameters === undefined ||
      !statement.extendsType
    ) {
      return;
    }
    const resolvedBaseType = this.typeFromTypeNameLoose(statement.extendsType.name);
    if (!(resolvedBaseType instanceof NamedType)) {
      return;
    }
    const baseClass = this.classStatementsByName.get(resolvedBaseType.name);
    if (!baseClass) {
      return;
    }
    const parameterSymbols = new Map<string, AnalysisSymbol>();
    for (const parameter of statement.primaryConstructorParameters ?? []) {
      const parameterType = this.resolveTypeAnnotation(parameter.typeAnnotation, scope)
        ?? (parameter.defaultValue ? this.visitExpression(parameter.defaultValue, scope) : UNKNOWN_TYPE);
      parameterSymbols.set(parameter.name.name, new AnalysisSymbol(
        parameter.name.name,
        "parameter",
        parameter.name,
        -1,
        parameter.isReadonly === true || parameter.declarationKind === "const" || parameter.declarationKind === "val",
        false,
        undefined,
        undefined,
        parameterType,
        typeToString(parameterType)
      ));
    }
    const constructorScope = new Scope(statement, parameterSymbols, [], scope.parent ?? scope);
    const substitutions = this.typeParameterSubstitutions(baseClass.typeParameters, resolvedBaseType);
    const constructorType = this.substituteTypeParameters(
      this.constructorFunctionType(baseClass, constructorScope),
      substitutions
    ) as FunctionType;
    const call = new NewExpression(statement.extendsType, statement.extendsArguments ?? []);
    const argumentTypes = this.visitConstructorArgumentsWithContext(call, constructorScope, constructorType);
    if (this.validateTypes) {
      this.validateCallArguments(call, constructorType, argumentTypes);
    }
  }

  private validateAbstractClassConstruction(classStatement: ClassStatement, node: Expr): void {
    if (!this.validateTypes || classStatement.abstract !== true) {
      return;
    }
    this.issues.push({
      message: `Cannot instantiate abstract class '${classStatement.name.name}'`,
      node
    });
  }

  private interfaceConstructorTypeForNewExpression(
    newExpression: NewExpression | CallExpression,
    calleeType: AnalysisType,
    scope: Scope
  ): FunctionType | null {
    const directConstructSignature = this.constructableTypeFrom(calleeType);
    if (directConstructSignature) {
      return directConstructSignature;
    }

    const preferredInterfaceName: string | null = calleeType instanceof NamedType
      ? calleeType.name
      : newExpression.callee instanceof Identifier
        ? (newExpression.callee as Identifier).name
        : null;
    if (!preferredInterfaceName) {
      return null;
    }
    const candidateNames: string[] = [preferredInterfaceName];
    if (newExpression.callee instanceof Identifier) {
      const constructorName = newExpression.callee.name === "super" ? preferredInterfaceName : newExpression.callee.name;
      candidateNames.push(`${constructorName}Constructor`);
    }
    let constructorMembers: InterfaceMethodMember[] = [];
    let constructorInterfaceName: string | null = null;
    for (const candidateName of candidateNames) {
      const interfaceStatement = this.interfaceStatementsByName.get(candidateName);
      if (!interfaceStatement) {
        continue;
      }
      const candidates = interfaceStatement.members.filter(
        (member): member is InterfaceMethodMember =>
          member instanceof InterfaceMethodMember && member.name.name === "constructor"
      );
      if (candidates.length > 0) {
        constructorMembers = candidates;
        constructorInterfaceName = candidateName;
        break;
      }
    }
    if (constructorMembers.length === 0) {
      return null;
    }
    const constructorMember = this.selectBestConstructorOverload(constructorMembers, newExpression, scope);
    const typeParameterNames = typeParameterNameList(constructorMember.typeParameters ?? []);
    if (constructorInterfaceName === "PromiseConstructor") {
      return functionType(
        [new FunctionTypeParameter(
          "executor",
          functionType(
            [
              new FunctionTypeParameter(
                "resolve",
                functionType([new FunctionTypeParameter("arg1", namedType("T"))], builtinType("void"))
              ),
              new FunctionTypeParameter(
                "reject",
                functionType([new FunctionTypeParameter("arg1", namedType("Error"))], builtinType("void"))
              )
            ],
            builtinType("void")
          )
        )],
        namedType("Promise", [namedType("T")]),
        ["T"]
      );
    }
    return this.withTypeParametersResult<FunctionType>(typeParameterNames, (): FunctionType => {
      const constructorType = functionType(
        constructorMember.parameters.map((parameter) => new FunctionTypeParameter(
          bindingNameText(parameter.name),
          this.typeFromAnnotationLooseWithTypeParameters(parameter.typeAnnotation, typeParameterNames) ?? UNKNOWN_TYPE,
          undefined,
          parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
          parameter.rest === true
        )),
        this.typeFromAnnotationLooseWithTypeParameters(constructorMember.returnType, typeParameterNames) ?? UNKNOWN_TYPE,
        typeParameterNames,
        this.typeParameterConstraintMapLoose(constructorMember.typeParameters ?? [], typeParameterNames),
        this.typeParameterDefaultMapLoose(constructorMember.typeParameters ?? [], typeParameterNames),
        undefined,
        constTypeParameterNameSet(constructorMember.typeParameters ?? [])
      );
      const namespaceSeparator = constructorInterfaceName?.lastIndexOf(".") ?? -1;
      return namespaceSeparator > 0
        ? this.qualifyNamespaceType(constructorType, constructorInterfaceName!.slice(0, namespaceSeparator)) as FunctionType
        : constructorType;
    });
  }

  private constructableTypeFrom(type: AnalysisType): FunctionType | null {
    if (type instanceof FunctionType) {
      return type;
    }
    if (type instanceof NamedType && type.name.trim().startsWith("{")) {
      const objectLiteralType = this.objectTypeFromAnnotationText(type.name);
      if (objectLiteralType) {
        return this.constructableTypeFrom(objectLiteralType);
      }
    }
    if (type instanceof ObjectType) {
      const constructorType = (type as ObjectType).properties.get("constructor");
      return constructorType instanceof FunctionType ? constructorType : null;
    }
    if (type instanceof IntersectionType) {
      for (const member of type.types) {
        const constructable = this.constructableTypeFrom(member);
        if (constructable) {
          return constructable;
        }
      }
      return null;
    }
    if (!(type instanceof UnionType)) {
      return null;
    }
    for (const member of type.types) {
      const constructable = this.constructableTypeFrom(member);
      if (constructable) {
        return constructable;
      }
    }
    return null;
  }

  private selectBestConstructorOverload(
    overloads: InterfaceMethodMember[],
    newExpression: NewExpression | CallExpression,
    scope: Scope
  ): InterfaceMethodMember {
    const explicitTypeArgumentCount = newExpression.typeArguments?.length ?? 0;
    if (explicitTypeArgumentCount > 0) {
      const candidates = overloads.filter((overload) =>
        (overload.typeParameters?.length ?? 0) >= explicitTypeArgumentCount
      );
      if (candidates.length > 0) {
        overloads = candidates;
      } else {
        const largestOverload = overloads.reduce((largest, overload) =>
          (overload.typeParameters?.length ?? 0) > (largest.typeParameters?.length ?? 0) ? overload : largest
        );
        return largestOverload;
      }
    }
    if (overloads.length === 1) {
      return overloads[0]!;
    }
    if (!this.validateTypes) {
      const argumentCount = newExpression.args?.length ?? 0;
      for (const overload of overloads) {
        const parameters = overload.parameters;
        const requiredCount = parameters.filter((parameter) =>
          parameter.optional !== true && parameter.defaultValue === undefined && parameter.rest !== true
        ).length;
        const hasRestParameter = parameters[parameters.length - 1]?.rest === true;
        if (argumentCount >= requiredCount && (hasRestParameter || argumentCount <= parameters.length)) {
          return overload;
        }
      }
      return overloads[0]!;
    }
    const argTypes: AnalysisType[] = (newExpression.args ?? []).map(
      (arg: Expr): AnalysisType => this.visitExpression(arg, scope)
    );
    for (const overload of overloads) {
      const typeParameters = overload.typeParameters ?? [];
      const typeParamNames = typeParameterNameList(typeParameters);
      const constraints = this.typeParameterConstraintMap(typeParameters, scope);
      const params = overload.parameters.map((parameter) => {
        const type = this.typeFromAnnotationLooseWithTypeParameters(parameter.typeAnnotation, typeParamNames) ?? UNKNOWN_TYPE;
        const expected = type instanceof NamedType && typeParamNames.includes(type.name)
          ? constraints?.get(type.name) ?? UNKNOWN_TYPE
          : type;
        return {
          type: expected,
          optional: parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
          rest: parameter.rest === true
        };
      });
      const restParam = params[params.length - 1]?.rest ? params[params.length - 1] : undefined;
      const fixedParams = restParam ? params.slice(0, -1) : params;
      const requiredCount = fixedParams.filter((p) => !p.optional).length;
      if (argTypes.length < requiredCount) continue;
      if (!restParam && argTypes.length > fixedParams.length) continue;
      const allMatch = argTypes.every((argType: AnalysisType, index: number): boolean => {
        const param = fixedParams[index] ?? restParam;
        if (!param) return false;
        const paramType = restParam && index >= fixedParams.length
          ? this.restParameterExpectedTypeAt(restParam.type, index - fixedParams.length)
          : param.type;
        return isUnknownType(paramType) || isUnknownType(argType) || this.isTypeAssignable(argType, paramType);
      });
      if (allMatch) return overload;
    }
    return overloads[0]!;
  }

  private visitConstructorArgumentsWithContext(
    newExpression: NewExpression | CallExpression,
    scope: Scope,
    constructorType: FunctionType
  ): AnalysisType[] {
    const args: Expr[] = newExpression instanceof NewExpression
      ? (newExpression as NewExpression).args ?? []
      : (newExpression as CallExpression).args ?? [];
    return args.map((argument, index): AnalysisType => {
      const expectedParameterType = constructorType.parameters[index]?.type;
      const contextualExpectedType = expectedParameterType
        ? this.contextualTypeForExpressionArgument(argument, expectedParameterType)
        : null;
      return this.visitExpression(argument, scope, contextualExpectedType ?? undefined);
    });
  }

  private inferPromiseConstructorTypeArgument(
    newExpression: NewExpression | CallExpression,
    classStatement: ClassStatement,
    substitutions: Map<string, AnalysisType>,
    explicitTypeParameterNames: Set<string>
  ): void {
    if (classStatement.name.name !== "Promise" || explicitTypeParameterNames.has("T")) {
      return;
    }
    this.inferPromiseConstructorTypeArgumentFromExecutor(newExpression, substitutions, explicitTypeParameterNames);
  }

  private trackPromiseResolver(call: NewExpression | CallExpression): Set<Identifier> | undefined {
    const executor = call.args?.[0];
    if (!executor || !this.isFunctionLikeExpression(executor)) return undefined;
    const resolver = executor.parameters[0]?.name;
    if (!(resolver instanceof Identifier)) return undefined;
    const referencesByResolver = this.promiseResolverReferences ??= new WeakMap<Node, Set<Identifier>>();
    let references = referencesByResolver.get(resolver);
    if (!references) {
      references = new Set<Identifier>();
      referencesByResolver.set(resolver, references);
    }
    return references;
  }

  private inferPromiseConstructorTypeArgumentFromExecutor(
    newExpression: NewExpression | CallExpression,
    substitutions: Map<string, AnalysisType>,
    explicitTypeParameterNames: Set<string>,
    contextual?: { scope: Scope; signature: FunctionType }
  ): void {
    if (explicitTypeParameterNames.has("T")) return;
    const executor = newExpression.args?.[0];
    if (!executor || !this.isFunctionLikeExpression(executor)) return;
    const references = this.trackPromiseResolver(newExpression);
    if (!references) return;

    if (contextual) {
      const provisional = this.substituteTypeParameters(contextual.signature, new Map([["T", UNKNOWN_TYPE]])) as FunctionType;
      const issueStart = this.issues.length;
      this.visitConstructorArgumentsWithContext(newExpression, contextual.scope, provisional);
      this.issues.length = issueStart;
    }

    const resolvedTypes: AnalysisType[] = [];
    walkAst(executor, (node) => {
      if (!(node instanceof CallExpression) || !(node.callee instanceof Identifier)) return;
      if (!references.has(node.callee)) return;
      const argument = node.args[0];
      const type = argument ? this.expressionTypes.get(argument) : undefined;
      if (type) resolvedTypes.push(type);
    });
    if (resolvedTypes.length > 0) {
      substitutions.set("T", combineTypes(resolvedTypes));
    } else {
      const current = substitutions.get("T");
      if (!current || (current instanceof NamedType && current.name === "T")) substitutions.set("T", builtinType("any"));
    }
  }

  private restParameterExpectedTypeAt(restParameterType: AnalysisType, restIndex: number): AnalysisType {
    if (restParameterType instanceof TupleType) {
      return restParameterType.elements[restIndex] ?? UNKNOWN_TYPE;
    }
    if (restParameterType instanceof ArrayType) {
      return restParameterType.elementType;
    }
    if (restParameterType instanceof NamedType && restParameterType.name === "Array" && namedTypeArgument(restParameterType, 0)) {
      return namedTypeArgument(restParameterType, 0)!;
    }
    if (restParameterType instanceof NamedType) {
      const constraint = this.activeTypeParameterConstraint(restParameterType.name);
      if (constraint) {
        return this.restParameterExpectedTypeAt(constraint, restIndex);
      }
    }
    return restParameterType;
  }

  private reportReturnTypeMismatch(
    sourceType: AnalysisType,
    targetType: AnalysisType,
    node: Node
  ): void {
    this.issues.push({
      message: `Type '${typeToString(sourceType)}' is not assignable to return type '${typeToString(targetType)}'`,
      node,
      code: ANALYSIS_ISSUE_CODES.RETURN_TYPE_MISMATCH
    });
  }

  private returnValueIsOptional(returnType: AnalysisType): boolean {
    return this.isTypeAssignable(builtinType("undefined"), returnType) ||
      this.isTypeAssignable(builtinType("void"), returnType);
  }

  private validateAsyncReturnTypeAnnotation(_returnType: AnalysisType | undefined, _node: Node): void {
    // Non-Promise return type annotations on async functions are allowed; they are automatically
    // wrapped in Promise<T> by finalizeFunctionReturnType.
  }

  private static isGeneratorTypeName(name: string, inAsync: boolean): boolean {
    return inAsync
      ? name === "AsyncIterable" || name === "AsyncGenerator" || name === "AsyncIterator" || name === "AsyncIteratorObject"
      : name === "Iterable" || name === "Generator" || name === "Iterator" || name === "IteratorObject" || name === "IterableIterator";
  }

  private finalizeFunctionReturnType(
    declaredOrExpectedReturnType: AnalysisType | undefined,
    body: BlockStatement,
    inAsync: boolean,
    inGenerator: boolean = false
  ): AnalysisType {
    if (inGenerator) {
      const wrapperName = inAsync ? "AsyncGenerator" : "Generator";
      if (declaredOrExpectedReturnType && !isUnknownType(declaredOrExpectedReturnType)) {
        if (
          declaredOrExpectedReturnType instanceof NamedType &&
          TypeChecker.isGeneratorTypeName(declaredOrExpectedReturnType.name, inAsync)
        ) {
          return declaredOrExpectedReturnType;
        }
        return namedType(wrapperName, [declaredOrExpectedReturnType]);
      }
      const yieldType = this.inferYieldTypeFromBlock(body);
      return namedType(wrapperName, [yieldType]);
    }
    if (declaredOrExpectedReturnType && !isUnknownType(declaredOrExpectedReturnType)) {
      if (inAsync && !this.getAsyncReturnValueType(declaredOrExpectedReturnType)) {
        return namedType("Promise", [declaredOrExpectedReturnType]);
      }
      return declaredOrExpectedReturnType;
    }
    const inferredReturnType = this.inferReturnTypeFromBlock(body);
    return inAsync ? namedType("Promise", [this.awaitedUtilityType(inferredReturnType)]) : inferredReturnType;
  }

  private inferYieldTypeFromBlock(body: BlockStatement): AnalysisType {
    const yieldTypes = this.collectYieldTypesFromStatements(body.body);
    if (yieldTypes.length === 0) return UNKNOWN_TYPE;
    return combineTypes(yieldTypes);
  }

  private collectYieldTypesFromStatements(statements: Statement[]): AnalysisType[] {
    const collected: AnalysisType[] = [];
    for (const statement of statements) {
      this.collectYieldTypesFromStatement(statement, collected);
    }
    return collected;
  }

  private collectYieldTypesFromStatement(statement: Statement, collected: AnalysisType[]): void {
    if (statement instanceof ExprStatement) {
      this.collectYieldTypesFromExpression((statement as ExprStatement).expression, collected);
    } else if (statement instanceof BlockStatement) {
      for (const t of this.collectYieldTypesFromStatements((statement as BlockStatement).body)) collected.push(t);
    } else if (statement instanceof IfStatement) {
      const ifStmt = statement as IfStatement;
      this.collectYieldTypesFromStatement(ifStmt.thenBranch, collected);
      if (ifStmt.elseBranch) this.collectYieldTypesFromStatement(ifStmt.elseBranch, collected);
    } else if (statement instanceof ForStatement) {
      this.collectYieldTypesFromStatement((statement as ForStatement).body, collected);
    } else if (statement instanceof WhileStatement) {
      this.collectYieldTypesFromStatement((statement as WhileStatement).body, collected);
    } else if (statement instanceof DoWhileStatement) {
      this.collectYieldTypesFromStatement((statement as DoWhileStatement).body, collected);
    }
  }

  private collectYieldTypesFromExpression(expr: Expr | JsxExpressionContainer, collected: AnalysisType[]): void {
    if (expr instanceof JsxExpressionContainer) {
      this.collectYieldTypesFromExpression(expr.expression, collected);
      return;
    }
    switch (expr.kind) {
      case NodeKind.UnaryExpression: {
        const unary = expr as UnaryExpression;
        if (unary.operator === "yield" || unary.operator === "yield*") {
          const expressionType = this.expressionTypes.get(unary.argument);
          const yieldedType = expressionType && unary.operator === "yield*"
            ? this.delegatedYieldElementType(unary.argument, expressionType)
            : expressionType;
          if (yieldedType && !isUnknownType(yieldedType)) {
            collected.push(yieldedType);
          }
        }
        this.collectYieldTypesFromExpression(unary.argument, collected);
        return;
      }
      case NodeKind.BinaryExpression:
        this.collectYieldTypesFromExpression((expr as BinaryExpression).left, collected);
        this.collectYieldTypesFromExpression((expr as BinaryExpression).right, collected);
        return;
      case NodeKind.AssignmentExpression:
        this.collectYieldTypesFromExpression((expr as AssignmentExpression).left, collected);
        this.collectYieldTypesFromExpression((expr as AssignmentExpression).right, collected);
        return;
      case NodeKind.MemberExpression:
        this.collectYieldTypesFromExpression((expr as MemberExpression).object, collected);
        this.collectYieldTypesFromExpression((expr as MemberExpression).property, collected);
        return;
      case NodeKind.CallExpression:
        this.collectYieldTypesFromExpression((expr as CallExpression).callee, collected);
        for (const argument of (expr as CallExpression).args) {
          this.collectYieldTypesFromExpression(argument, collected);
        }
        return;
      case NodeKind.ConditionalExpression:
        this.collectYieldTypesFromExpression((expr as ConditionalExpression).test, collected);
        this.collectYieldTypesFromExpression((expr as ConditionalExpression).consequent, collected);
        this.collectYieldTypesFromExpression((expr as ConditionalExpression).alternate, collected);
        return;
      case NodeKind.ArrayLiteral:
        for (const element of (expr as ArrayLiteral).elements) {
          if (!(element instanceof ArrayHole)) {
            this.collectYieldTypesFromExpression(element, collected);
          }
        }
        return;
      case NodeKind.ObjectLiteral:
        for (const property of (expr as ObjectLiteral).properties) {
          if (property instanceof ObjectSpreadProperty) {
            this.collectYieldTypesFromExpression((property as ObjectSpreadProperty).argument, collected);
            continue;
          }
          const objectProperty = property as ObjectProperty;
          this.collectYieldTypesFromExpression(objectProperty.key, collected);
          this.collectYieldTypesFromExpression(objectProperty.value, collected);
        }
        return;
      case NodeKind.SpreadExpression:
        this.collectYieldTypesFromExpression((expr as SpreadExpression).argument, collected);
        return;
      case NodeKind.NamedArgument:
        this.collectYieldTypesFromExpression((expr as NamedArgument).value, collected);
        return;
      case NodeKind.NonNullExpression:
        this.collectYieldTypesFromExpression((expr as NonNullExpression).expression, collected);
        return;
      case NodeKind.AsExpression:
        this.collectYieldTypesFromExpression((expr as AsExpression).expression, collected);
        return;
      case NodeKind.SatisfiesExpression:
        this.collectYieldTypesFromExpression((expr as SatisfiesExpression).expression, collected);
        return;
      case NodeKind.ArrowFunctionExpression: {
        const arrow = expr as ArrowFunctionExpression;
        if (arrow.body instanceof BlockStatement) {
          for (const statement of (arrow.body as BlockStatement).body) {
            this.collectYieldTypesFromStatement(statement, collected);
          }
        } else {
          this.collectYieldTypesFromExpression(arrow.body as Expr, collected);
        }
        return;
      }
      case NodeKind.FunctionExpression:
        for (const statement of (expr as FunctionExpression).body.body) {
          this.collectYieldTypesFromStatement(statement, collected);
        }
        return;
      case NodeKind.JsxElement:
        for (const child of (expr as JsxElement).children) {
          if (child instanceof JsxExpressionContainer || child instanceof JsxElement || child instanceof JsxFragment) {
            this.collectYieldTypesFromExpression(child, collected);
          }
        }
        return;
      case NodeKind.JsxFragment:
        for (const child of (expr as JsxFragment).children) {
          if (child instanceof JsxExpressionContainer || child instanceof JsxElement || child instanceof JsxFragment) {
            this.collectYieldTypesFromExpression(child, collected);
          }
        }
        return;
      default:
        return;
    }
  }

  private inferReturnTypeFromBlock(body: BlockStatement): AnalysisType {
    const returnExpressionTypes = this.collectReturnExpressionTypes(body.body);
    if (returnExpressionTypes.length === 0) {
      return builtinType("void");
    }
    return combineTypes(returnExpressionTypes);
  }

  private collectReturnExpressionTypes(statements: Statement[]): AnalysisType[] {
    const collected: AnalysisType[] = [];
    for (const statement of statements) {
      this.collectReturnExpressionTypesFromStatement(statement, collected);
    }
    return collected;
  }


  private returnExpressionType(expression: Expr): AnalysisType {
    if (expression instanceof ArrayLiteral && !expression.elements.some((element) => element instanceof SpreadExpression)) {
      return this.tupleTypeFromArrayLiteral(expression);
    }
    return this.expressionTypes.get(expression) ?? UNKNOWN_TYPE;
  }

  private tupleTypeFromArrayLiteral(arrayLiteral: ArrayLiteral, preserveLiterals = false): AnalysisType {
    const elementTypes: AnalysisType[] = [];
    for (const element of arrayLiteral.elements) {
      if (element instanceof ArrayHole) {
        elementTypes.push(builtinType("undefined"));
        continue;
      }
      const inferredElementType = this.expressionTypes.get(element) ?? UNKNOWN_TYPE;
      const elementType = preserveLiterals && !(element instanceof SpreadExpression)
        ? this.literalArgumentType(element, inferredElementType)
        : inferredElementType;
      elementTypes.push(element instanceof SpreadExpression
        ? spreadArgumentElementType(elementType)
        : elementType);
    }
    return tupleType(elementTypes);
  }

  private collectReturnExpressionTypesFromStatement(statement: Statement, collected: AnalysisType[]): void {
    switch (statement.kind) {
      case NodeKind.ExprStatement:
        this.collectReturnExpressionTypesFromExpression((statement as ExprStatement).expression, collected);
        return;
      case NodeKind.ReturnStatement: {
        const expression = (statement as ReturnStatement).expression;
        if (expression) {
          collected.push(this.returnExpressionType(expression));
          this.collectReturnExpressionTypesFromExpression(expression, collected);
        } else {
          collected.push(builtinType("undefined"));
        }
        return;
      }
      case NodeKind.BlockStatement:
        for (const child of (statement as BlockStatement).body) {
          this.collectReturnExpressionTypesFromStatement(child, collected);
        }
        return;
      case NodeKind.IfStatement: {
        const ifStatement = statement as IfStatement;
        this.collectReturnExpressionTypesFromStatement(ifStatement.thenBranch, collected);
        if (ifStatement.elseBranch) {
          this.collectReturnExpressionTypesFromStatement(ifStatement.elseBranch, collected);
        }
        return;
      }
      case NodeKind.ForStatement:
      case NodeKind.WhileStatement:
      case NodeKind.DoWhileStatement:
      case NodeKind.WithStatement:
      case NodeKind.LabeledStatement:
        this.collectReturnExpressionTypesFromStatement(
          (statement as ForStatement | WhileStatement | DoWhileStatement | WithStatement | LabeledStatement).body,
          collected
        );
        return;
      case NodeKind.SwitchStatement:
        for (const switchCase of (statement as SwitchStatement).cases) {
          for (const consequent of switchCase.consequent) {
            this.collectReturnExpressionTypesFromStatement(consequent, collected);
          }
        }
        return;
      case NodeKind.TryStatement: {
        const tryStatement = statement as TryStatement;
        this.collectReturnExpressionTypesFromStatement(tryStatement.tryBlock, collected);
        if (tryStatement.catchClause) {
          this.collectReturnExpressionTypesFromStatement(tryStatement.catchClause.body, collected);
        }
        if (tryStatement.finallyBlock) {
          this.collectReturnExpressionTypesFromStatement(tryStatement.finallyBlock, collected);
        }
        return;
      }
      case NodeKind.DeferStatement:
        return;
      default:
        return;
    }
  }

  private collectReturnExpressionTypesFromExpression(expression: Expr, collected: AnalysisType[]): void {
    const pending: Node[] = [expression];
    const visited = new WeakSet<object>();
    while (pending.length > 0) {
      const node = pending.pop()!;
      if (visited.has(node)) continue;
      visited.add(node);
      if (
        node instanceof ArrowFunctionExpression ||
        node instanceof FunctionExpression ||
        node instanceof ClassExpression
      ) {
        continue;
      }
      if (node instanceof ReturnStatement) {
        collected.push(node.expression
          ? this.returnExpressionType(node.expression)
          : builtinType("undefined"));
      }
      const children = childNodes(node);
      for (let index = children.length - 1; index >= 0; index -= 1) {
        pending.push(children[index]!);
      }
    }
  }

  private getAsyncReturnValueType(returnType: AnalysisType): AnalysisType | null {
    if (returnType instanceof UnionType) {
      const asyncMemberTypes: AnalysisType[] = [];
      let sawPromiseLikeMember = false;
      for (const member of returnType.types) {
        const unwrapped = unwrapPromiseType(member);
        if (unwrapped !== null) {
          asyncMemberTypes.push(unwrapped);
          sawPromiseLikeMember = true;
          continue;
        }
        asyncMemberTypes.push(member);
      }
      return sawPromiseLikeMember
        ? combineTypes(asyncMemberTypes)
        : null;
    }
    return unwrapPromiseType(returnType);
  }

  private returnExpressionIsAssignable(
    actualReturnType: AnalysisType,
    expectedReturnType: AnalysisType,
    asyncReturnValueType: AnalysisType | null,
    inAsync: boolean = false
  ): boolean {
    if (this.isTypeAssignable(actualReturnType, expectedReturnType)) {
      return true;
    }
    if (!inAsync) {
      return false;
    }
    return this.isTypeAssignable(
      this.awaitedUtilityType(actualReturnType),
      asyncReturnValueType ?? expectedReturnType
    );
  }

  private asyncReturnValueIsOptional(
    expectedReturnType: AnalysisType,
    asyncReturnValueType: AnalysisType | null
  ): boolean {
    return asyncReturnValueType
      ? this.returnValueIsOptional(asyncReturnValueType)
      : this.returnValueIsOptional(expectedReturnType);
  }

  private reportMissingReturnPath(body: BlockStatement, returnType: AnalysisType, node: Node, inAsync: boolean = false, inGenerator: boolean = false): void {
    if (inGenerator) return; // generators don't need explicit returns
    const asyncReturnValueType = inAsync ? this.getAsyncReturnValueType(returnType) : null;
    if (
      isUnknownType(returnType) ||
      (inAsync
        ? this.asyncReturnValueIsOptional(returnType, asyncReturnValueType)
        : this.returnValueIsOptional(returnType)) ||
      statementListAlwaysExits(body.body, this.callDoesNotReturn, this.switchCoversLiteralType)
    ) {
      return;
    }
    this.issues.push({
      message: "Not all code paths return a value",
      node,
      code: ANALYSIS_ISSUE_CODES.NOT_ALL_CODE_PATHS_RETURN
    });
  }

  private reportTypeMismatch(
    sourceType: AnalysisType,
    targetType: AnalysisType,
    node: Node,
    expressionForContext?: Node
  ): void {
    this.issues.push({
      message: `Type '${typeToString(sourceType)}' is not assignable to type '${typeToString(targetType)}'`,
      node
    });
    if (!expressionForContext) {
      return;
    }
    this.reportNestedMismatchContext(sourceType, targetType, expressionForContext);
  }

  private reportNestedMismatchContext(
    sourceType: AnalysisType,
    targetType: AnalysisType,
    expression: Node
  ): void {
    const snippet = expressionSnippet(expression);
    if (!snippet) {
      return;
    }
    this.issues.push({
      message: `Nested type mismatch: expression '${snippet}' is '${typeToString(sourceType)}' but expected '${typeToString(targetType)}'`,
      node: expression
    });
  }

  private resolveTypeAnnotation(
    typeAnnotation: (Identifier) | undefined,
    scope: Scope
  ): AnalysisType | undefined {
    if (!typeAnnotation) {
      return undefined;
    }

    return this.resolveTypeName(typeAnnotation, scope);
  }

  private resolveTypeName(
    typeNameIdentifier: Identifier,
    scope: Scope
  ): AnalysisType {
    return this.resolveTypeNameText(typeNameIdentifier.name, typeNameIdentifier, scope, true);
  }

  private intersectionWithNonNullishObjectIdentity(types: AnalysisType[]): AnalysisType {
    const hasEmptyTypeLiteral = types.some((type) =>
      type instanceof ObjectType && type.properties.size === 0
    );
    const meaningfulTypes: AnalysisType[] = [];
    for (const type of types) {
      if (isUnknownType(type)
        || (type instanceof BuiltinType && type.name === "unknown")
        || (hasEmptyTypeLiteral && type instanceof ObjectType && type.properties.size === 0)) {
        continue;
      }
      meaningfulTypes.push(hasEmptyTypeLiteral ? removeNullishFromType(type) : type);
    }
    if (meaningfulTypes.length === 0) {
      return hasEmptyTypeLiteral ? objectType() : builtinType("unknown");
    }
    return meaningfulTypes.length === 1
      ? meaningfulTypes[0]!
      : intersectionType(meaningfulTypes);
  }

  private resolveTypeNameText(
    typeName: string,
    node: Node,
    scope: Scope,
    captureResolution: boolean
  ): AnalysisType {
    const normalizedTypeName = stripEnclosingTypeParens(typeName);
    if (BUILTIN_TYPE_NAMES.has(normalizedTypeName)) {
      return builtinType(normalizedTypeName as BuiltinTypeName);
    }
    if (!isSimpleTypeName(normalizedTypeName)) {
      const compound = this.resolveCompoundTypeName(normalizedTypeName, node, scope, captureResolution);
      if (compound) return compound;
    }

    const parsed = parseTypeNameShape(normalizedTypeName);
    let resolvedBase: AnalysisType;

    const resolvedTypeArguments = parsed.typeArguments.map((typeArgument): AnalysisType =>
      this.resolveTypeNameText(typeArgument, node, scope, false)
    );

    if (parsed.baseName.startsWith("import(")) {
      let type = this.resolveInlineModuleType(parsed.baseName, resolvedTypeArguments, false, node);
      if (type) {
        for (let i = 0; i < parsed.arrayDepth; i += 1) type = arrayType(type);
        return type;
      }
    }
    const specialResolved = this.resolveSpecialNamedType(parsed.baseName, resolvedTypeArguments);

    if (BUILTIN_TYPE_NAMES.has(parsed.baseName)) {
      resolvedBase = builtinType(
        parsed.baseName as BuiltinTypeName
      );
    } else if (specialResolved) {
      resolvedBase = specialResolved;
    } else if (this.isActiveTypeParameter(parsed.baseName)) {
      resolvedBase = namedType(parsed.baseName);
    } else {
      const qualifiedImportedType = this.resolveQualifiedTypeName(
        parsed.baseName,
        resolvedTypeArguments,
        node,
        scope
      );
      if (qualifiedImportedType) {
        let resolved: AnalysisType = qualifiedImportedType;
        for (let i = 0; i < parsed.arrayDepth; i += 1) {
          resolved = arrayType(resolved);
        }
        return resolved;
      }

      const symbol = this.resolve(parsed.baseName, scope, undefined);
      const typeAlias = this.typeAliasForResolution(parsed.baseName, node);
      const hasKnownNamedType = this.knownNamedTypeExists(parsed.baseName)
        && this.isNameVisibleFromExternalDeclarations(parsed.baseName, node);
      const reexportedAliasType = !typeAlias && resolvedTypeArguments.length === 0 &&
        !this.nonExternalNamedTypeNames.has(parsed.baseName) && this.importedBindingNames.has(parsed.baseName)
        ? this.importedSymbols.get(parsed.baseName)?.typeAlias
        : undefined;
      if ((symbol && (symbol.kind === "class" || symbol.kind === "variable")) || hasKnownNamedType || reexportedAliasType) {
        if (captureResolution && node instanceof Identifier && !this.isExternalDeclaration(node)) {
          if (symbol) {
            this.recordIdentifierResolution(node as Identifier, symbol);
          }
        }
        const deferAliasResolution = resolvedTypeArguments.some((argument) =>
          this.typeContainsActiveTypeParameterReference(argument)
        );
        if (!deferAliasResolution) {
          this.validateNamedTypeArgumentConstraints(parsed.baseName, resolvedTypeArguments, node, scope);
        }
        if (typeAlias) {
          const isImportedAlias = resolvedTypeArguments.length === 0
            && this.isExternalDeclaration(typeAlias);
          const importedAliasType = isImportedAlias
            ? this.importedSymbols.get(parsed.baseName)?.typeAlias
            : undefined;
          const importedSymbolType = isImportedAlias
            && !this.namespaceStatementsByName.has(typeAlias.name.name)
            && !this.varStatementsByName.has(typeAlias.name.name)
            && symbol?.type
            && !isUnknownType(symbol.type)
            && !(symbol.type instanceof NamedType && symbol.type.name === parsed.baseName)
            ? symbol.type
            : null;
          // A project import has already resolved its exported alias in the
          // declaring module. Reusing that type preserves imports referenced by
          // the alias instead of reinterpreting its text in the consumer scope.
          resolvedBase = importedAliasType
            ?? importedSymbolType
            ?? (deferAliasResolution
              ? namedType(parsed.baseName, resolvedTypeArguments)
              : this.resolveTypeAliasTarget(typeAlias, resolvedTypeArguments, scope));
        } else {
          resolvedBase = reexportedAliasType ?? namedType(
            parsed.baseName, resolvedTypeArguments, this.scopedInterface(parsed.baseName, node)
          );
        }
      } else {
        const unknownTypeRange = this.rangeWithinNodeText(node, parsed.baseName);
        this.issues.push({
          message: `Unknown type '${normalizedTypeName}'. Expected builtin type (int, number, string, boolean, bigint, long, void) or declared class/interface/type parameter`,
          node,
          ...(unknownTypeRange ? { range: unknownTypeRange } : {})
        });
        return UNKNOWN_TYPE;
      }
    }

    let resolved: AnalysisType = resolvedBase;
    for (let i = 0; i < parsed.arrayDepth; i += 1) {
      resolved = arrayType(resolved);
    }
    return resolved;
  }

  private resolveCompoundTypeName(
    normalizedTypeName: string,
    node: Node,
    scope: Scope,
    captureResolution: boolean
  ): AnalysisType | null {
    if (parseTypePredicateTarget(normalizedTypeName)) return builtinType("boolean");
    const optionalSuffix = splitOptionalTypeSuffix(normalizedTypeName);
    if (optionalSuffix.optional) {
      return unionType([
        this.resolveTypeNameText(optionalSuffix.typeName, node, scope, captureResolution),
        builtinType("undefined")
      ]);
    }

    if (normalizedTypeName === "this") {
      const thisType = this.resolveContextualThisType(scope);
      if (thisType) {
        return thisType;
      }
    }
    if (this.isDeferredAdvancedTypeName(normalizedTypeName)) {
      return this.enumMappedTypeFromText(normalizedTypeName) ?? UNKNOWN_TYPE;
    }
    const readonlyContainer: ReadonlyContainerTypeText | null = parseReadonlyContainerTypeText(normalizedTypeName);
    if (readonlyContainer?.kind === "tuple") {
      return tupleFromAnnotation(readonlyContainer, (part) => this.resolveTypeNameText(part, node, scope, false));
    }
    if (readonlyContainer?.kind === "array" && readonlyContainer.elementTypeText) {
      return arrayType(
        this.resolveTypeNameText(readonlyContainer.elementTypeText, node, scope, false),
        true
      );
    }
    const functionAnnotation = this.resolveFunctionTypeAnnotation(normalizedTypeName, node, scope);
    if (functionAnnotation) {
      return functionAnnotation;
    }
    const unionParts = splitTopLevelTypeText(normalizedTypeName, "|");
    if (unionParts.length > 1) {
      return unionType(unionParts.map((part): AnalysisType =>
        this.resolveTypeNameText(part, node, scope, false)
      ));
    }

    const intersectionParts = splitTopLevelTypeText(normalizedTypeName, "&");
    if (intersectionParts.length > 1) {
      return this.intersectionWithNonNullishObjectIdentity(
        intersectionParts.map((part): AnalysisType =>
          this.resolveTypeNameText(part, node, scope, false)
        )
      );
    }

    const arraySuffix = splitArraySuffixTypeName(normalizedTypeName);
    if (arraySuffix) {
      let elementType = this.resolveTypeNameText(arraySuffix.elementTypeName, node, scope, false);
      for (let i = 0; i < arraySuffix.arrayDepth; i += 1) {
        elementType = arrayType(elementType);
      }
      return elementType;
    }

    if (
      normalizedTypeName.startsWith("[")
      && normalizedTypeName.endsWith("]")
      && !splitIndexedAccessTypeName(normalizedTypeName)
    ) {
      return tupleFromAnnotation(normalizedTypeName, (part) => this.resolveTypeNameText(part, node, scope, false));
    }

    const keyofType = this.resolveKeyofTypeName(normalizedTypeName, node, scope);
    if (keyofType) {
      return keyofType;
    }

    const typeofType = this.resolveTypeQueryName(normalizedTypeName, node, scope);
    if (typeofType) {
      return typeofType;
    }

    const indexedAccessType = this.resolveIndexedAccessTypeName(normalizedTypeName, node, scope);
    if (indexedAccessType) {
      return indexedAccessType;
    }

    const literal = resolveLiteralTypeName(normalizedTypeName);
    if (literal) {
      return literal;
    }
    if (normalizedTypeName === "unique symbol") {
      return builtinType("symbol");
    }
    if (normalizedTypeName.startsWith("asserts ")) {
      return builtinType("void");
    }
    const templateLiteralType = this.templateLiteralTypeFromText(normalizedTypeName);
    if (templateLiteralType) {
      return templateLiteralType;
    }

    const objectAnnotation = this.resolveObjectTypeAnnotation(normalizedTypeName, node, scope);
    if (objectAnnotation) {
      return objectAnnotation;
    }
    if (looksLikeFunctionTypeAnnotation(normalizedTypeName)) {
      return UNKNOWN_TYPE;
    }
    return null;
  }

  private rangeWithinNodeText(
    node: Node,
    text: string
  ): { start: { line: number; character: number }; end: { line: number; character: number } } | undefined {
    if (!(node instanceof Identifier) || !node.firstToken) {
      return undefined;
    }

    const sourceText = (node as Identifier).name;
    const matchIndex = sourceText.indexOf(text);
    if (matchIndex < 0) {
      return undefined;
    }

    const rangeStart = advanceSourcePosition(
      node.firstToken.range.start.line,
      node.firstToken.range.start.column,
      sourceText.slice(0, matchIndex)
    );
    const rangeEnd = advanceSourcePosition(rangeStart.line, rangeStart.character, text);
    return {
      start: { line: rangeStart.line, character: rangeStart.character },
      end: { line: rangeEnd.line, character: rangeEnd.character }
    };
  }

  private resolveContextualThisType(scope: Scope): AnalysisType | null {
    const activeContextualThisType = this.activeContextualThisTypes.at(-1);
    if (activeContextualThisType) {
      return activeContextualThisType;
    }
    const thisSymbol = this.resolve("this", scope, undefined);
    if (thisSymbol?.type) {
      return thisSymbol.type;
    }

    for (let current: Scope | undefined = scope; current; current = current.parent) {
      if (current.node instanceof ClassStatement) {
        return namedType((current.node as ClassStatement).name.name);
      }
      if (current.node instanceof InterfaceStatement) {
        const statement = current.node as InterfaceStatement;
        return namedType(
          statement.name.name,
          typeParameterNameList(statement.typeParameters ?? []).map((name) => namedType(name))
        );
      }
    }
    return null;
  }


  private resolveKeyofTypeName(typeName: string, node: Node, scope: Scope): AnalysisType | null {
    if (!typeName.startsWith("keyof ")) {
      return null;
    }
    const target = typeName.slice("keyof ".length).trim();
    // A dependent key set becomes concrete when the call substitutes its type arguments.
    if (this.isActiveTypeParameter(target)) return namedType(typeName);
    const targetType = this.resolveTypeNameText(target, node, scope, false);
    return this.keyofType(targetType);
  }

  private resolveTypeQueryName(typeName: string, node: Node, scope: Scope): AnalysisType | null {
    if (!typeName.startsWith("typeof ")) {
      return null;
    }

    const indexedAccess = splitIndexedAccessTypeName(typeName);
    if (indexedAccess) {
      const objectType = this.resolveTypeNameText(indexedAccess.objectTypeName, node, scope, false);
      const indexType = this.resolveTypeNameText(indexedAccess.indexTypeName, node, scope, false);
      return this.indexedAccessType(objectType, indexType, node);
    }

    const reference = typeName.slice("typeof ".length).trim();
    if (reference.startsWith("import(")) {
      return this.resolveInlineModuleType(reference, [], true) ?? UNKNOWN_TYPE;
    }

    const path = reference.split(".").filter((part) => part.length > 0);
    const baseName = path.shift();
    if (!baseName) {
      return UNKNOWN_TYPE;
    }

    const declarationPath = this.externalDeclarationPath(node);
    const namespace = declarationPath ? this.externalModuleNamespaces.get(declarationPath)?.get(baseName) : undefined;
    const symbol = namespace ? undefined : this.resolve(baseName, scope, undefined);
    if (!symbol && !namespace) {
      this.issues.push({
        message: `Undefined variable '${baseName}'`,
        node
      });
      return UNKNOWN_TYPE;
    }

    const rootType = namespace ? objectTypeWithProperties(this.resolveNamespaceMembers(baseName, namespace))
      : symbol?.type ?? UNKNOWN_TYPE;
    let currentType = rootType;
    for (const memberName of path) {
      currentType = this.memberTypeFromObjectType(currentType, memberName) ?? UNKNOWN_TYPE;
      if (isUnknownType(currentType)) {
        this.issues.push({
          message: `Type '${typeToString(rootType)}' has no member '${memberName}'`,
          node
        });
        return UNKNOWN_TYPE;
      }
    }
    return currentType;
  }

  private resolveIndexedAccessTypeName(typeName: string, node: Node, scope: Scope): AnalysisType | null {
    const indexedAccess = splitIndexedAccessTypeName(typeName);
    if (!indexedAccess) {
      return null;
    }

    const objectType = this.resolveTypeNameText(indexedAccess.objectTypeName, node, scope, false);
    const indexType = this.resolveTypeNameText(indexedAccess.indexTypeName, node, scope, false);
    if (objectType instanceof NamedType && objectType.name.endsWith("]")) {
      const bound = this.indexedTypeBound(objectType.name);
      if (bound) {
        if (!isUnknownType(bound) && !(bound instanceof BuiltinType && bound.name === "any")) {
          this.indexedAccessType(bound, indexType, node);
        }
        return namedType(`${objectType.name}[${this.indexedAccessTypeText(indexType)}]`);
      }
    }
    return this.indexedAccessType(objectType, indexType, node);
  }

  private typeFromComputedTypeNameLoose(typeName: string): AnalysisType | null {
    const normalizedTypeName = stripEnclosingTypeParens(typeName);
    if (this.isDeferredAdvancedTypeName(normalizedTypeName)) {
      return UNKNOWN_TYPE;
    }

    if (normalizedTypeName === "unique symbol") {
      return builtinType("symbol");
    }
    if (normalizedTypeName.startsWith("asserts ")) {
      return builtinType("void");
    }

    const readonlyContainer: ReadonlyContainerTypeText | null = parseReadonlyContainerTypeText(normalizedTypeName);
    if (readonlyContainer?.kind === "tuple") {
      return tupleFromAnnotation(readonlyContainer, (part) => this.typeFromTypeNameLoose(part));
    }
    if (readonlyContainer?.kind === "array" && readonlyContainer.elementTypeText) {
      return arrayType(this.typeFromTypeNameLoose(readonlyContainer.elementTypeText), true);
    }

    const unionParts = splitTopLevelTypeText(normalizedTypeName, "|");
    if (unionParts.length > 1) {
      return unionType(unionParts.map((part): AnalysisType => this.typeFromTypeNameLoose(part)));
    }

    const intersectionParts = splitTopLevelTypeText(normalizedTypeName, "&");
    if (intersectionParts.length > 1) {
      return this.intersectionWithNonNullishObjectIdentity(
        intersectionParts.map((part): AnalysisType => this.typeFromTypeNameLoose(part))
      );
    }

    const arraySuffix = splitArraySuffixTypeName(normalizedTypeName);
    if (arraySuffix) {
      let elementType = this.typeFromTypeNameLoose(arraySuffix.elementTypeName);
      for (let i = 0; i < arraySuffix.arrayDepth; i += 1) {
        elementType = arrayType(elementType);
      }
      return elementType;
    }

    if (normalizedTypeName.startsWith("keyof ")) {
      return this.keyofType(this.typeFromTypeNameLoose(normalizedTypeName.slice("keyof ".length).trim()));
    }

    const indexedAccess = splitIndexedAccessTypeName(normalizedTypeName);
    if (indexedAccess) {
      return this.indexedAccessType(
        this.typeFromTypeNameLoose(indexedAccess.objectTypeName),
        this.typeFromTypeNameLoose(indexedAccess.indexTypeName)
      );
    }

    if (normalizedTypeName.startsWith("[") && normalizedTypeName.endsWith("]")) {
      return tupleFromAnnotation(normalizedTypeName, (part) => this.typeFromTypeNameLoose(part));
    }

    const literal = resolveLiteralTypeName(normalizedTypeName);
    if (literal) {
      return literal;
    }
    const templateLiteralType = this.templateLiteralTypeFromText(normalizedTypeName);
    if (templateLiteralType) {
      return templateLiteralType;
    }

    if (normalizedTypeName.startsWith("typeof ")) {
      return UNKNOWN_TYPE;
    }

    return null;
  }

  private isDeferredAdvancedTypeName(typeName: string): boolean {
    const trimmedTypeName = typeName.trim();
    const isMappedObjectType = trimmedTypeName.startsWith("{") &&
      trimmedTypeName.endsWith("}") &&
      parseMappedTypeMemberText(
        trimmedTypeName.slice(1, -1).trim().replace(/;$/, "").trim()
      ) !== null;
    return (
      typeName.startsWith("infer ") ||
      isMappedObjectType ||
      parseConditionalTypeText(typeName) !== null
    );
  }

  private keyofType(targetType: AnalysisType): AnalysisType {
    const keys = this.propertyNamesForType(targetType);
    if (keys.length === 0) {
      return builtinType("never");
    }
    const keyTypes: AnalysisType[] = keys.map((key) => {
      const indexSignature = normalizeIndexSignaturePropertyName(key);
      if (key === "[string]" || indexSignature === "[string]") {
        return builtinType("string");
      }
      if (
        key === "[number]" || key === "[int]" ||
        indexSignature === "[number]" || indexSignature === "[int]"
      ) {
        return builtinType("number");
      }
      return literalType("string", key);
    });
    return combineTypes(keyTypes);
  }

  private assertionTypesOverlap(source: AnalysisType, target: AnalysisType): boolean {
    // Assignment allows unresolved type parameters. Their bounds can still rule out an assertion.
    const from = this.resolveConstrainedNamedExpressionType(null, source) ?? source;
    const to = this.resolveConstrainedNamedExpressionType(null, target) ?? target;
    return this.isTypeAssignable(from, to) || this.isTypeAssignable(to, from) ||
      this.indexedTypeBoundIsAssignable(target, source);
  }

  // Keep the symbolic path for substitution, but check nested indices
  // against the constraint of the root parameter while it is in scope.
  private indexedTypeBound(name: string): AnalysisType | null {
    const indices: string[] = [];
    let projection = splitIndexedAccessTypeName(name);
    while (projection) {
      indices.push(projection.indexTypeName);
      name = projection.objectTypeName;
      projection = splitIndexedAccessTypeName(name);
    }
    if (!indices.length || !this.isActiveTypeParameter(name)) return null;
    let bound = this.activeTypeParameterConstraint(name) ?? UNKNOWN_TYPE;
    for (const index of indices.reverse()) {
      if (isUnknownType(bound) || (bound instanceof BuiltinType && bound.name === "any")) return UNKNOWN_TYPE;
      bound = this.indexedAccessType(bound, this.typeFromTypeNameLoose(index));
    }
    return bound;
  }

  private indexedTypeBoundIsAssignable(projectedType: AnalysisType, targetType: AnalysisType): boolean {
    if (!(projectedType instanceof NamedType)) return false;
    const bound = this.indexedTypeBound(projectedType.name);
    return bound !== null && !isUnknownType(bound) && this.isTypeAssignable(bound, targetType);
  }

  private indexedAccessType(objectType: AnalysisType, indexType: AnalysisType, node?: Node): AnalysisType {
    if (isUnknownType(objectType) || isUnknownType(indexType)) {
      return UNKNOWN_TYPE;
    }

    if (indexType instanceof BuiltinType && indexType.name === "never") {
      return builtinType("never");
    }

    if (objectType instanceof NamedType && this.isActiveTypeParameter(objectType.name)) {
      return namedType(`${typeToString(objectType)}[${this.indexedAccessTypeText(indexType)}]`);
    }

    if (indexType instanceof UnionType) {
      const unionIndexType = indexType as UnionType;
      const memberTypes: AnalysisType[] = unionIndexType.types.map((member): AnalysisType =>
        this.indexedAccessType(objectType, member, node)
      );
      return memberTypes.length === 1 ? memberTypes[0]! : unionType(memberTypes);
    }

    if (indexType instanceof LiteralType) {
      if (indexType.base === "number" && typeof indexType.value === "number" && Number.isInteger(indexType.value)) {
        if (objectType instanceof ArrayType) {
          return objectType.elementType;
        }
        if (objectType instanceof RangeType) {
          return objectType.elementType;
        }
      }
      const propertyName = String(indexType.value);
      if (propertyName === "_zod") {
        const syntheticOutputType = this.syntheticSchemaOutputType(objectType);
        if (syntheticOutputType) {
          return objectTypeWithProperties({ output: syntheticOutputType });
        }
      }
      if (propertyName === "_output") {
        const syntheticOutputType = this.syntheticSchemaOutputType(objectType);
        if (syntheticOutputType) {
          return syntheticOutputType;
        }
      }
      const propertyType = this.memberTypeFromObjectType(objectType, propertyName);
      if (propertyType) {
        return this.expandTypeAliases(propertyType);
      }
      if (node) {
        this.issues.push({
          message: `Type '${typeToString(objectType)}' has no property '${propertyName}'`,
          node
        });
      }
      return UNKNOWN_TYPE;
    }

    if (indexType instanceof BuiltinType && indexType.name === "number") {
      if (objectType instanceof ArrayType) {
        return objectType.elementType;
      }
      if (objectType instanceof TupleType) {
        if (objectType.elements.length === 0) return UNKNOWN_TYPE;
        if (objectType.restIndex === undefined) return unionType(objectType.elements);
        const elements = objectType.elements.map((element, index) =>
          objectType.restIndex === index && element instanceof ArrayType ? element.elementType : element
        );
        return combineTypes(elements);
      }
      const numericMemberType = this.memberTypeFromObjectType(objectType, "0");
      if (numericMemberType) {
        return numericMemberType;
      }
    }

    if (indexType instanceof BuiltinType && indexType.name === "string") {
      const stringMemberType = this.memberTypeFromObjectType(objectType, "[key: string]");
      if (stringMemberType) {
        return stringMemberType;
      }
    }

    if (indexType instanceof BuiltinType && indexType.name === "int") {
      return this.indexedAccessType(objectType, builtinType("number"), node);
    }

    return UNKNOWN_TYPE;
  }

  private syntheticSchemaOutputType(
    type: AnalysisType,
    visited: Set<string> = new Set()
  ): AnalysisType | null {
    return this.syntheticSchemaIndexedType(type, "output", visited);
  }

  private syntheticSchemaIndexedType(
    type: AnalysisType,
    memberName: "input" | "output",
    visited: Set<string> = new Set()
  ): AnalysisType | null {
    const visitKey = typeToString(type);
    if (visited.has(visitKey)) {
      return null;
    }
    visited.add(visitKey);
    const shapeType = this.declaredInterfacePropertyType(type, "shape")
      ?? this.memberTypeFromObjectType(type, "shape");
    let shapeProperties = shapeType ? this.objectLikePropertyEntries(shapeType) : null;
    if (shapeProperties && type instanceof NamedType) {
      for (const typeArgument of type.typeArguments ?? []) {
        const sourceProperties = this.nestedObjectLikeProperties(typeArgument);
        if (!sourceProperties) {
          continue;
        }
        const selectedPropertyNames = new Set(
          [...shapeProperties.keys()].map((propertyName) => normalizePropertyName(propertyName.replace(/^,\s*/, "")))
        );
        const selectedSourceProperties = new Map<string, AnalysisType>();
        for (const [propertyName, propertyType] of sourceProperties) {
          if (selectedPropertyNames.has(normalizePropertyName(propertyName))) {
            selectedSourceProperties.set(propertyName, propertyType);
          }
        }
        if (selectedSourceProperties.size === selectedPropertyNames.size) {
          shapeProperties = selectedSourceProperties;
          break;
        }
      }
    }
    if (shapeProperties) {
      const properties = new Map<string, AnalysisType>();
      for (const [propertyName, schemaMemberType] of shapeProperties) {
        const schemaMemberTypeText = typeToString(schemaMemberType);
        const normalizedSchemaMemberTypeText = schemaMemberTypeText.replace(/\s*}\s*&\s*{\s*$/, "");
        const effectiveSchemaMemberType = normalizedSchemaMemberTypeText === schemaMemberTypeText
          ? schemaMemberType
          : this.typeFromTypeNameLoose(normalizedSchemaMemberTypeText);
        const directOutputType = this.memberTypeFromObjectType(
          effectiveSchemaMemberType,
          memberName === "output" ? "_output" : "_input"
        );
        if (directOutputType && !isUnknownType(directOutputType)) {
          properties.set(propertyName, directOutputType);
          continue;
        }
        const nestedOutputType = this.syntheticSchemaIndexedType(effectiveSchemaMemberType, memberName, visited);
        if (nestedOutputType) {
          properties.set(propertyName, nestedOutputType);
          continue;
        }
        const parseType = memberName === "output"
          ? this.memberTypeFromObjectType(effectiveSchemaMemberType, "parse")
          : null;
        if (parseType instanceof FunctionType && !isUnknownType(parseType.returnType)) {
          properties.set(propertyName, parseType.returnType);
          continue;
        }
        properties.clear();
        break;
      }
      if (properties.size === shapeProperties.size) {
        visited.delete(visitKey);
        return objectTypeWithProperties(properties);
      }
    }

    const elementSchemaType = this.declaredInterfacePropertyType(type, "element")
      ?? this.memberTypeFromObjectType(type, "element");
    if (elementSchemaType) {
      const elementOutputType = this.syntheticSchemaIndexedType(elementSchemaType, memberName, visited);
      if (elementOutputType) {
        visited.delete(visitKey);
        return arrayType(elementOutputType);
      }
    }

    const internalsType = this.memberTypeFromObjectType(type, "_zod");
    const schemaDefinitionType = internalsType
      ? this.memberTypeFromObjectType(internalsType, "def")
      : null;
    const tupleItemsType = schemaDefinitionType
      ? this.memberTypeFromObjectType(schemaDefinitionType, "items")
      : null;
    if (tupleItemsType instanceof TupleType) {
      const itemOutputTypes: AnalysisType[] = [];
      let hasUnresolvedItem = false;
      for (const itemType of tupleItemsType.elements) {
        const itemOutputType = this.syntheticSchemaIndexedType(itemType, memberName, visited);
        if (!itemOutputType) {
          hasUnresolvedItem = true;
          break;
        }
        itemOutputTypes.push(itemOutputType);
      }
      if (!hasUnresolvedItem) {
        visited.delete(visitKey);
        return tupleType(itemOutputTypes, tupleItemsType.isReadonly === true);
      }
    }

    const optionsType = this.memberTypeFromObjectType(type, "options");
    const optionSchemaTypes = optionsType instanceof TupleType
      ? optionsType.elements
      : optionsType instanceof ArrayType
        ? [optionsType.elementType]
        : [];
    if (optionSchemaTypes.length > 0) {
      const optionOutputTypes: AnalysisType[] = [];
      let hasUnresolvedOption = false;
      for (const optionType of optionSchemaTypes) {
        const optionOutputType = this.syntheticSchemaIndexedType(optionType, memberName, visited);
        if (!optionOutputType) {
          hasUnresolvedOption = true;
          break;
        }
        optionOutputTypes.push(optionOutputType);
      }
      if (!hasUnresolvedOption) {
        visited.delete(visitKey);
        return unionType(optionOutputTypes);
      }
    }

    const leftSchemaType = schemaDefinitionType
      ? this.memberTypeFromObjectType(schemaDefinitionType, "left")
      : null;
    const rightSchemaType = schemaDefinitionType
      ? this.memberTypeFromObjectType(schemaDefinitionType, "right")
      : null;
    if (leftSchemaType && rightSchemaType) {
      const leftOutputType = this.syntheticSchemaIndexedType(leftSchemaType, memberName, visited);
      const rightOutputType = this.syntheticSchemaIndexedType(rightSchemaType, memberName, visited);
      if (leftOutputType && rightOutputType) {
        visited.delete(visitKey);
        return this.intersectionWithNonNullishObjectIdentity([leftOutputType, rightOutputType]);
      }
    }

    const declaredIndexedType = this.declaredSchemaIndexedType(type, memberName, visited);
    if (declaredIndexedType) {
      visited.delete(visitKey);
      return declaredIndexedType;
    }

    const internalsOutputType = internalsType
      ? this.memberTypeFromObjectType(internalsType, memberName)
      : null;
    if (internalsOutputType && !isUnknownType(internalsOutputType)) {
      visited.delete(visitKey);
      return this.expandTypeAliases(internalsOutputType);
    }
    visited.delete(visitKey);
    return null;
  }

  private declaredSchemaIndexedType(
    type: AnalysisType,
    memberName: "input" | "output",
    visited: Set<string>
  ): AnalysisType | null {
    if (!(type instanceof NamedType)) {
      return null;
    }
    const interfaceStatement = this.interfaceStatementsByName.get(type.name);
    if (!interfaceStatement) {
      return null;
    }
    const substitutions = this.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
    for (const member of interfaceStatement.members) {
      if (!(member instanceof InterfacePropertyMember) || member.name.name !== "_zod") {
        continue;
      }
      const ownerTypeParameters = this.interfaceMemberOwnerTypeParameters.get(member)
        ?? interfaceStatement.typeParameters
        ?? [];
      const ownerSubstitutions = this.typeParameterSubstitutions(ownerTypeParameters, type);
      const internalsType = this.typeFromAnnotationLooseWithTypeParameters(
        member.typeAnnotation,
        [...ownerSubstitutions.keys()],
        typeToString(type)
      );
      if (!internalsType) {
        continue;
      }
      const resolvedInternalsType = this.substituteTypeParameters(internalsType, ownerSubstitutions);
      const indexedType = this.memberTypeFromObjectType(resolvedInternalsType, memberName);
      if (indexedType && !isUnknownType(indexedType)) {
        return this.expandTypeAliases(indexedType);
      }
    }
    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      const resolvedParentType = this.typeFromTypeNameLooseWithSubstitutions(parentType.name, substitutions);
      const indexedType = this.syntheticSchemaIndexedType(resolvedParentType, memberName, visited);
      if (indexedType) {
        return indexedType;
      }
    }
    return null;
  }

  private declaredInterfacePropertyType(
    type: AnalysisType,
    propertyName: string
  ): AnalysisType | null {
    if (!(type instanceof NamedType)) {
      return null;
    }
    const interfaceStatement = this.interfaceStatementsByName.get(type.name);
    if (!interfaceStatement) {
      return null;
    }
    for (const member of interfaceStatement.members) {
      if (!(member instanceof InterfacePropertyMember) || member.name.name !== propertyName) {
        continue;
      }
      const ownerTypeParameters = this.interfaceMemberOwnerTypeParameters.get(member)
        ?? interfaceStatement.typeParameters
        ?? [];
      const substitutions = this.typeParameterSubstitutions(ownerTypeParameters, type);
      const propertyType = this.typeFromAnnotationLooseWithTypeParameters(
        member.typeAnnotation,
        [...substitutions.keys()],
        typeToString(type)
      );
      return propertyType ? this.substituteTypeParameters(propertyType, substitutions) : null;
    }
    return null;
  }

  private nestedObjectLikeProperties(
    type: AnalysisType,
    visited: Set<string> = new Set()
  ): ReadonlyMap<string, AnalysisType> | null {
    const visitKey = typeToString(type);
    if (visited.has(visitKey)) {
      return null;
    }
    visited.add(visitKey);
    if (type instanceof ObjectType && type.properties.size > 0) {
      return type.properties;
    }
    if (type instanceof NamedType) {
      for (const typeArgument of type.typeArguments ?? []) {
        const nested = this.nestedObjectLikeProperties(typeArgument, visited);
        if (nested) {
          return nested;
        }
      }
    }
    const direct = this.objectLikePropertyEntries(type);
    return direct && direct.size > 0 ? direct : null;
  }

  private structuralIndexedOutputAliasTarget(
    typeAlias: TypeAliasStatement,
    typeArguments: readonly AnalysisType[],
    scope: Scope
  ): AnalysisType | null {
    const indexedMember = /\[\s*["']_zod["']\s*\]\s*\[\s*["'](input|output)["']\s*\]/.exec(
      typeAlias.targetType.name
    )?.[1] as "input" | "output" | undefined;
    if (typeArguments.length !== 1 || !indexedMember) {
      return null;
    }
    const typeArgument = typeArguments[0]!;
    const sourceType = typeArgument instanceof NamedType && typeArgument.name.startsWith("typeof ")
      ? this.resolveTypeNameText(typeToString(typeArgument), typeAlias.targetType, scope, false)
      : typeArgument;
    const resolved = this.syntheticSchemaIndexedType(sourceType, indexedMember);
    return resolved;
  }

  private indexedAccessTypeText(indexType: AnalysisType): string {
    if (indexType instanceof LiteralType) {
      if (indexType.base === "string") {
        return JSON.stringify(String(indexType.value));
      }
      return String(indexType.value);
    }
    return typeToString(indexType);
  }

  private propertyNamesForType(type: AnalysisType): string[] {
    if (type instanceof ObjectType) {
      return [...(type as ObjectType).properties.keys()].map((key) => normalizePropertyName(key)).sort();
    }
    if (type instanceof NamedType) {
      const expanded = this.expandTypeAliases(type);
      if (!isSameType(expanded, type)) {
        return this.propertyNamesForType(expanded);
      }
      const structuralObject = this.objectTypeFromAnnotationText(type.name);
      if (structuralObject instanceof ObjectType) {
        return [...structuralObject.properties.keys()].map((key) => normalizePropertyName(key)).sort();
      }
      const members = this.resolveNamedTypeMembers(type);
      if (!members) return [];
      const names: string[] = [];
      for (const key of members.keys()) names.push(normalizePropertyName(key));
      return names.sort();
    }
    if (type instanceof TupleType) {
      return type.elements.map((_, index) => String(index));
    }
    if (type instanceof IntersectionType) {
      return [...new Set(type.types.flatMap((member) => this.propertyNamesForType(member)))].sort();
    }
    return [];
  }

  private memberTypeFromObjectType(type: AnalysisType, propertyName: string): AnalysisType | null {
    propertyName = normalizePropertyName(propertyName);
    if (type instanceof UnionType) {
      const memberTypes = type.types
        .map((memberType) => this.memberTypeFromObjectType(memberType, propertyName))
        .filter((memberType): memberType is AnalysisType => memberType != null);
      if (memberTypes.length === 0) {
        return null;
      }
      return combineTypes(memberTypes);
    }
    if (type instanceof IntersectionType) {
      const memberTypes = type.types
        .map((memberType) => this.memberTypeFromObjectType(memberType, propertyName))
        .filter((memberType): memberType is AnalysisType => memberType != null);
      if (memberTypes.length === 0) {
        return null;
      }
      return combineTypes(memberTypes);
    }
    if (type instanceof ObjectType) {
      return this.memberTypeFromProperties((type as ObjectType).properties, propertyName);
    }
    if (type instanceof NamedType) {
      const constraint = this.activeTypeParameterConstraint(type.name);
      if (constraint) {
        const constrainedMember = this.memberTypeFromObjectType(constraint, propertyName);
        if (constrainedMember) {
          return constrainedMember;
        }
      }
      const expanded = this.expandTypeAliases(type);
      if (!(expanded instanceof NamedType)) {
        return this.memberTypeFromObjectType(expanded, propertyName);
      }
      if (!isSameType(expanded, type)) {
        return this.memberTypeFromObjectType(expanded, propertyName);
      }
      const structuralObject = this.objectTypeFromAnnotationText(expanded.name);
      if (structuralObject instanceof ObjectType) {
        return this.memberTypeFromProperties(structuralObject.properties, propertyName);
      }
      const namedMembers = this.resolveNamedTypeMembers(expanded, propertyName) ?? new Map();
      if (propertyName === "parse") {
        const syntheticOutputType = this.syntheticSchemaOutputType(expanded);
        const parseMember = this.memberTypeFromProperties(namedMembers, propertyName);
        if (syntheticOutputType && parseMember instanceof FunctionType) {
          return functionType(
            parseMember.parameters,
            syntheticOutputType,
            parseMember.typeParameters,
            parseMember.typeParameterConstraints,
            parseMember.typeParameterDefaults,
            parseMember.assertion
          );
        }
      }
      return this.memberTypeFromProperties(namedMembers, propertyName);
    }
    if (propertyName === "length") {
      if (type instanceof TupleType) {
        return literalType("number", type.elements.length);
      }
      if (type instanceof ArrayType) {
        return builtinType("number");
      }
    }
    if (type instanceof TupleType && /^\d+$/.test(propertyName)) {
      return type.elements[Number(propertyName)] ?? null;
    }
    if (type instanceof BuiltinType) {
      const boxedName = boxedInterfaceNameForBuiltin(type.name);
      if (boxedName) {
        const members = this.resolveNamedTypeMembers(namedType(boxedName));
        return members ? members.get(propertyName) ?? null : null;
      }
    }
    if (type instanceof LiteralType) {
      const boxedName = boxedInterfaceNameForBuiltin(type.base);
      if (boxedName) {
        const members = this.resolveNamedTypeMembers(namedType(boxedName));
        return members ? members.get(propertyName) ?? null : null;
      }
    }
    return null;
  }

  private setterMemberTypeFromObjectType(
    type: AnalysisType,
    propertyName: string,
    visited: Set<string> = new Set<string>()
  ): AnalysisType | null {
    propertyName = normalizePropertyName(propertyName);
    if (type instanceof UnionType || type instanceof IntersectionType) {
      const memberTypes = type.types
        .map((memberType) => this.setterMemberTypeFromObjectType(memberType, propertyName, new Set(visited)))
        .filter((memberType): memberType is AnalysisType => memberType !== null);
      return memberTypes.length === 0 ? null : combineTypes(memberTypes);
    }
    if (!(type instanceof NamedType)) {
      return null;
    }

    const expanded = this.expandTypeAliases(type);
    if (!isSameType(expanded, type)) {
      return this.setterMemberTypeFromObjectType(expanded, propertyName, visited);
    }

    const visitKey = typeToString(type);
    if (visited.has(visitKey)) {
      return null;
    }
    visited.add(visitKey);

    const substitutionsFor = (
      parameters: readonly TypeParameter[] | undefined
    ): Map<string, AnalysisType> => this.typeParameterSubstitutions(parameters, type);
    const setterTypeFromMembers = (
      members: readonly (ClassFieldMember | ClassMethodMember | InterfacePropertyMember | InterfaceMethodMember)[],
      substitutions: Map<string, AnalysisType>
    ): AnalysisType | null => {
      for (const member of members) {
        if (
          (member instanceof ClassMethodMember || member instanceof InterfaceMethodMember) &&
          member.accessorKind === "set" &&
          normalizePropertyName(member.name.name) === propertyName
        ) {
          const parameterType = this.typeFromAnnotationLooseWithTypeParameters(
            member.parameters[0]?.typeAnnotation,
            [...substitutions.keys()],
            visitKey
          ) ?? UNKNOWN_TYPE;
          return this.substituteTypeParameters(parameterType, substitutions);
        }
      }
      return null;
    };

    const classStatement = this.classStatementsByName.get(type.name);
    if (classStatement) {
      const substitutions = substitutionsFor(classStatement.typeParameters);
      const directSetterType = setterTypeFromMembers(classStatement.members, substitutions);
      if (directSetterType) {
        return directSetterType;
      }
      if (classStatement.extendsType) {
        const parentType = this.baseType(classStatement.extendsType, substitutions);
        const inheritedSetterType = this.setterMemberTypeFromObjectType(parentType, propertyName, new Set(visited));
        if (inheritedSetterType) {
          return inheritedSetterType;
        }
      }
    }

    const interfaceStatement = this.interfaceStatementsByName.get(type.name);
    if (interfaceStatement) {
      const substitutions = substitutionsFor(interfaceStatement.typeParameters);
      const directSetterType = setterTypeFromMembers(interfaceStatement.members, substitutions);
      if (directSetterType) {
        return directSetterType;
      }
      for (const parentTypeName of interfaceStatement.extendsTypes ?? []) {
        const parentType = this.typeFromTypeNameLooseWithSubstitutions(parentTypeName.name, substitutions);
        const inheritedSetterType = this.setterMemberTypeFromObjectType(parentType, propertyName, new Set(visited));
        if (inheritedSetterType) {
          return inheritedSetterType;
        }
      }
    }

    return null;
  }

  private memberTypeFromProperties(
    properties: Record<string, AnalysisType> | ReadonlyMap<string, AnalysisType>,
    propertyName: string
  ): AnalysisType | null {
    const direct = propertyTypeFrom(properties, propertyName);
    if (direct !== undefined) {
      return direct;
    }

    if (/^\d+$/.test(propertyName)) {
      return propertyTypeFrom(properties, "[number]")
        ?? propertyTypeFrom(properties, "[string]")
        ?? null;
    }

    return propertyTypeFrom(properties, "[string]") ?? null;
  }

  private objectRestBindingType(sourceType: AnalysisType, excludedNames: ReadonlySet<string>): AnalysisType {
    const members = this.membersForType(sourceType);
    if (!members) {
      return UNKNOWN_TYPE;
    }
    const properties = new Map<string, AnalysisType>();
    for (const [memberName, memberType] of members.entries()) {
      if (excludedNames.has(normalizePropertyName(memberName))) {
        continue;
      }
      properties.set(memberName, memberType);
    }
    return objectTypeWithProperties(properties);
  }

  private validateNamedTypeArgumentConstraints(
    typeName: string,
    typeArguments: AnalysisType[],
    node: Node,
    scope: Scope
  ): void {
    if (typeArguments.length === 0) {
      return;
    }
    const typeParameters = this.typeParametersForNamedType(typeName);
    const typeParameterCount = typeParameters?.length ?? 0;
    this.validateExplicitTypeArgumentArity(typeParameterCount, typeArguments.length, node);
    if (!typeParameters || typeParameters.length === 0) {
      return;
    }
    const alias = this.typeAliasForResolution(typeName, node);
    const declarationScope = alias ? this.bound.scopeByNode.get(alias) : undefined;
    this.validateTypeParameterConstraints(typeParameters, typeArguments, node, declarationScope ?? scope);
  }

  private resolveReceiverTypeAnnotation(
    receiverType: Identifier,
    receiverTypeArguments: Identifier[] | undefined,
    scope: Scope
  ): AnalysisType {
    if (!receiverTypeArguments || receiverTypeArguments.length === 0) {
      return this.resolveTypeAnnotation(receiverType, scope) ?? namedType(receiverType.name);
    }
    const typeArguments = receiverTypeArguments.map((argument): AnalysisType =>
      this.resolveTypeAnnotation(argument, scope) ?? UNKNOWN_TYPE
    );
    this.validateNamedTypeArgumentConstraints(receiverType.name, typeArguments, receiverType, scope);
    return namedType(receiverType.name, typeArguments);
  }

  private typeParametersForNamedType(typeName: string): TypeParameter[] | null {
    return this.classStatementsByName.get(typeName)?.typeParameters
      ?? this.interfaceStatementsByName.get(typeName)?.typeParameters
      ?? this.typeAliasForResolution(typeName)?.typeParameters
      ?? null;
  }

  private validateTypeParameterConstraints(
    typeParameters: TypeParameter[],
    typeArguments: AnalysisType[],
    node: Node,
    scope: Scope
  ): void {
    const typeParameterNames = typeParameterNameList(typeParameters);
    const substitutions = new Map<string, AnalysisType>();
    for (let index = 0; index < typeParameters.length; index += 1) {
      const typeParameterName = typeParameters[index]?.name.name;
      if (!typeParameterName) {
        continue;
      }
      substitutions.set(typeParameterName, typeArguments[index] ?? namedType(typeParameterName));
    }

    this.withTypeParameters(typeParameterNames, () => {
      for (let index = 0; index < typeParameters.length && index < typeArguments.length; index += 1) {
        const typeParameter = typeParameters[index]!;
        if (!typeParameter.constraint) {
          continue;
        }
        const typeArgument = typeArguments[index]!;
        const rawConstraint = this.resolveTypeAnnotation(typeParameter.constraint, scope) ?? UNKNOWN_TYPE;
        const constraint = this.substituteTypeParameters(rawConstraint, substitutions);
        if (
          constraint instanceof BuiltinType
          && constraint.name === "never"
          && /\bkeyof\b/.test(typeParameter.constraint.name)
        ) {
          continue;
        }
        this.validateTypeArgumentConstraint(
          typeParameter.name.name,
          typeArgument,
          constraint,
          node
        );
      }
    });
  }

  private validateTypeArgumentConstraint(
    typeParameterName: string,
    typeArgument: AnalysisType,
    constraint: AnalysisType,
    node: Node
  ): void {
    if (isUnknownType(typeArgument) || isUnknownType(constraint)) {
      return;
    }
    const expandedConstraint = this.expandTypeAliases(constraint);
    if (
      !this.canReliablyValidateTypeArgumentConstraint(expandedConstraint) ||
      !this.canReliablyValidateTypeArgumentConstraint(typeArgument)
    ) {
      return;
    }
    if (typeArgument instanceof NamedType && (typeArgument.name === typeParameterName || this.isActiveTypeParameter(typeArgument.name))) {
      return;
    }
    if (this.isTypeAssignable(typeArgument, constraint)) {
      return;
    }
    this.issues.push({
      message: `Type argument '${typeToString(typeArgument)}' does not satisfy constraint '${typeToString(constraint)}' for type parameter '${typeParameterName}'`,
      node
    });
  }

  private canReliablyValidateTypeArgumentConstraint(type: AnalysisType): boolean {
    if (isUnknownType(type) || this.typeContainsUnknown(type)) {
      return false;
    }
    if (type instanceof UnionType || type instanceof IntersectionType) {
      return type.types.every((member) => this.canReliablyValidateTypeArgumentConstraint(member));
    }
    if (type instanceof TupleType) {
      return type.elements.every((member) => this.canReliablyValidateTypeArgumentConstraint(member));
    }
    if (type instanceof ArrayType) {
      return this.canReliablyValidateTypeArgumentConstraint(type.elementType);
    }
    if (type instanceof ObjectType) {
      for (const [propertyName, propertyType] of type.properties) {
        if (isDynamicPropertyName(propertyName) && this.typeContainsLiteral(propertyType)) {
          return false;
        }
      }
      return true;
    }
    if (type instanceof NamedType && (type.name.includes(".") || type.name.includes("["))) {
      // Qualified and computed constraints are deferred until namespace aliases,
      // indexed access, and inherited generic members have been materialized.
      return false;
    }
    return true;
  }

  private typeContainsLiteral(type: AnalysisType): boolean {
    if (type instanceof LiteralType) return true;
    if (type instanceof UnionType || type instanceof IntersectionType) {
      return type.types.some((member) => this.typeContainsLiteral(member));
    }
    if (type instanceof ArrayType) return this.typeContainsLiteral(type.elementType);
    if (type instanceof TupleType) return type.elements.some((member) => this.typeContainsLiteral(member));
    if (type instanceof NamedType) return (type.typeArguments ?? []).some((member) => this.typeContainsLiteral(member));
    if (type instanceof ObjectType) return [...type.properties.values()].some((member) => this.typeContainsLiteral(member));
    return false;
  }

  private resolveTypeAliasTarget(
    typeAlias: TypeAliasStatement,
    typeArguments: AnalysisType[],
    scope: Scope,
    namespaceName: string = ""
  ): AnalysisType {
    return this.withVisibleExternalTypeArguments(typeArguments, () => {
      const target = this.resolveTypeAliasTargetWithVisibleTypeArguments(
        typeAlias,
        typeArguments,
        scope,
        namespaceName
      );
      return namespaceName ? this.qualifyNamespaceType(target, namespaceName) : target;
    });
  }

  private resolveTypeAliasTargetWithVisibleTypeArguments(
    typeAlias: TypeAliasStatement,
    typeArguments: AnalysisType[],
    scope: Scope,
    namespaceName: string
  ): AnalysisType {
    const qualifiedAliasName = namespaceName
      ? `${namespaceName}.${typeAlias.name.name}`
      : typeAlias.name.name;
    if (this.activeTypeAliasNames.has(typeAlias.name.name) || this.activeTypeAliasNames.has(qualifiedAliasName)) {
      return namedType(qualifiedAliasName, typeArguments);
    }

    const structuralOutputTarget = this.structuralIndexedOutputAliasTarget(typeAlias, typeArguments, scope);
    if (structuralOutputTarget) {
      return structuralOutputTarget;
    }

    const substitutions = new Map<string, AnalysisType>();
    const typeParameters = typeAlias.typeParameters ?? [];
    const typeParameterNames = typeParameterNameList(typeParameters);
    for (let index = 0; index < typeParameters.length; index += 1) {
      const parameterName = typeParameters[index]?.name.name;
      if (!parameterName) {
        continue;
      }
      const defaultType = typeParameters[index]?.defaultType;
      const defaultReferencesTypeParameter = defaultType
        ? typeParameterNames.some((name) =>
            new RegExp(`\\b${this.escapeRegexText(name)}\\b`).test(defaultType.name)
          )
        : false;
      substitutions.set(
        parameterName,
        typeArguments[index]
          ?? (defaultType && defaultReferencesTypeParameter
            ? this.resolveConditionalTypeText(defaultType.name, substitutions, scope) ?? namedType(parameterName)
            : defaultType ? this.resolveTypeAnnotation(defaultType, scope) ?? namedType(parameterName) : namedType(parameterName))
      );
    }
    const mappedUtilityTarget = this.resolveMappedUtilityAliasTarget(typeAlias, substitutions);
    if (mappedUtilityTarget) {
      return mappedUtilityTarget;
    }

    const conditionalTarget = this.resolveConditionalTypeAliasTarget(typeAlias, substitutions, scope);
    if (conditionalTarget) {
      return conditionalTarget;
    }

    const substitutedComputedTarget = this.substitutedComputedTypeAliasTargetText(typeAlias, substitutions);
    if (substitutedComputedTarget) {
      this.activeTypeAliasNames.add(typeAlias.name.name);
      // Concrete arguments synthesized inside an installed declaration
      // retain their types. Checking their printed form as user syntax can
      // bind a private constraint to a different package entry point.
      const targetType = this.isDependencyDeclaration(typeAlias)
        ? this.typeFromTypeNameLoose(substitutedComputedTarget)
        : this.resolveTypeNameText(substitutedComputedTarget, typeAlias.targetType, scope, false);
      this.activeTypeAliasNames.delete(typeAlias.name.name);
      return targetType;
    }

    this.activeTypeAliasNames.add(typeAlias.name.name);
    this.activeTypeAliasNames.add(qualifiedAliasName);
    const targetType = this.withTypeParametersResult<AnalysisType>(
      typeParameterNameList(typeParameters),
      () => namespaceName
        ? this.typeFromTypeNameLooseWithTypeParameters(
            typeAlias.targetType.name,
            new Set(typeParameterNameList(typeParameters)),
            qualifiedAliasName
          ) ?? UNKNOWN_TYPE
        : this.resolveTypeNameText(typeAlias.targetType.name, typeAlias.targetType, scope, false),
      this.typeParameterConstraintMap(typeParameters, scope)
    );
    this.activeTypeAliasNames.delete(typeAlias.name.name);
    this.activeTypeAliasNames.delete(qualifiedAliasName);

    const substitutedTarget = this.substituteTypeParameters(targetType, substitutions);
    const expandedTarget = this.expandTypeAliases(substitutedTarget);
    return expandedTarget;
  }

  private substitutedComputedTypeAliasTargetText(
    typeAlias: TypeAliasStatement,
    substitutions: Map<string, AnalysisType>
  ): string | null {
    const targetText = typeAlias.targetType.name.trim();
    const hasStructuralIntersectionMember = splitTopLevelTypeText(targetText, "&").some((part) => {
      const normalizedPart = part.trim();
      return normalizedPart.startsWith("{") && normalizedPart.replace(/\s/g, "") !== "{}";
    });
    if (hasStructuralIntersectionMember) {
      return null;
    }
    const hasComputedTypeParameterTarget = (typeAlias.typeParameters ?? []).some((parameter) => {
      const escapedName = this.escapeRegexText(parameter.name.name);
      return new RegExp(`(?:\\bkeyof\\s+${escapedName}\\b|\\b${escapedName}\\s*\\[)`).test(
        targetText
      );
    });
    return hasComputedTypeParameterTarget
      ? this.substituteTypeParametersInComputedName(targetText, substitutions)
      : null;
  }

  private typeAliasResolutionScope(typeAlias: TypeAliasStatement): Scope {
    return this.bound.scopeByNode.get(typeAlias) ?? this.bound.rootScope;
  }

  private resolveConditionalTypeAliasTarget(
    typeAlias: TypeAliasStatement,
    substitutions: Map<string, AnalysisType>,
    scope: Scope
  ): AnalysisType | null {
    return this.resolveConditionalTypeText(typeAlias.targetType.name, substitutions, scope);
  }

  private resolveConditionalTypeText(
    typeText: string,
    substitutions: Map<string, AnalysisType>,
    scope: Scope
  ): AnalysisType | null {
    const conditional = parseConditionalTypeText(stripEnclosingTypeParens(typeText.trim()));
    if (!conditional) {
      return null;
    }

    const distributiveSource = this.distributiveConditionalSourceType(conditional.checkTypeText.trim(), substitutions);
    if (distributiveSource instanceof UnionType) {
      const unionSource = distributiveSource as UnionType;
      return combineTypes(unionSource.types.map((member): AnalysisType => {
        const distributedSubstitutions = new Map<string, AnalysisType>(substitutions);
        distributedSubstitutions.set(conditional.checkTypeText.trim(), member);
        return this.resolveConditionalTypeBranch(conditional, member, distributedSubstitutions, scope);
      }));
    }

    const checkType = this.typeFromTypeNameLoose(
      this.substituteTypeParametersInComputedName(conditional.checkTypeText, substitutions)
    );
    return this.resolveConditionalTypeBranch(conditional, checkType, substitutions, scope);
  }

  private resolveConditionalTypeBranch(
    conditional: ConditionalTypeText,
    checkType: AnalysisType,
    substitutions: Map<string, AnalysisType>,
    scope: Scope
  ): AnalysisType {
    const inferSubstitutions = this.inferConditionalPatternSubstitutions(
      checkType,
      conditional.extendsTypeText,
      substitutions
    );
    const templatePattern = parseTemplateLiteralTypeText(conditional.extendsTypeText.trim());
    const templateSubstitutions = templatePattern && checkType instanceof LiteralType && checkType.base === "string"
      ? this.templateLiteralConditionalSubstitutions(String(checkType.value), templatePattern)
      : undefined;
    const keyofSubstitutionName = /^keyof\s+([A-Za-z_$][\w$]*)$/.exec(
      conditional.extendsTypeText.trim()
    )?.[1];
    const structuredKeyofSource = keyofSubstitutionName
      ? substitutions.get(keyofSubstitutionName)
      : undefined;
    const substitutedExtendsTypeText = this.substituteTypeParametersInComputedName(
      conditional.extendsTypeText,
      substitutions
    );
    const extendsType = structuredKeyofSource
      ? this.keyofType(this.expandTypeAliases(structuredKeyofSource))
      : this.resolveConditionalTypeText(substitutedExtendsTypeText, substitutions, scope)
        ?? this.typeFromTypeNameLoose(substitutedExtendsTypeText);
    const branchSubstitutions = inferSubstitutions
      ?? (templateSubstitutions !== undefined
        ? templateSubstitutions
        : this.isTypeAssignable(checkType, extendsType)
          ? new Map<string, AnalysisType>()
          : null);

    const selectedBranch = branchSubstitutions !== null
      ? conditional.trueTypeText
      : conditional.falseTypeText;
    if (
      selectedBranch === conditional.trueTypeText
      && /\[\s*["']_zod["']\s*\]\s*\[\s*["']output["']\s*\]$/.test(selectedBranch.trim())
    ) {
      const structuralOutputType = this.syntheticSchemaOutputType(checkType);
      if (structuralOutputType) {
        return structuralOutputType;
      }
    }
    const finalSubstitutions = new Map<string, AnalysisType>(substitutions);
    if (branchSubstitutions) {
      for (const [name, type] of branchSubstitutions.entries()) {
        finalSubstitutions.set(name, type);
      }
    }
    const directBranchSubstitution = finalSubstitutions.get(selectedBranch.trim());
    if (directBranchSubstitution) {
      return directBranchSubstitution;
    }
    const indexedBranch = splitIndexedAccessTypeName(selectedBranch.trim());
    if (indexedBranch) {
      const structuredObjectType = finalSubstitutions.get(indexedBranch.objectTypeName.trim());
      const structuredIndexType = finalSubstitutions.get(indexedBranch.indexTypeName.trim());
      if (structuredObjectType || structuredIndexType) {
        const objectType = structuredObjectType ?? this.typeFromTypeNameLoose(
          this.substituteTypeParametersInComputedName(indexedBranch.objectTypeName, finalSubstitutions)
        );
        const indexType = structuredIndexType ?? this.typeFromTypeNameLoose(
          this.substituteTypeParametersInComputedName(indexedBranch.indexTypeName, finalSubstitutions)
        );
        return this.indexedAccessType(objectType, indexType);
      }
    }
    const mappedBranch = this.resolveMappedUtilityIntersectionTypeText(
      selectedBranch.trim(),
      finalSubstitutions,
      scope
    ) ?? this.resolveMappedUtilityTypeText(selectedBranch.trim(), finalSubstitutions);
    if (mappedBranch) {
      return mappedBranch;
    }
    const nestedConditionalBranch = this.resolveConditionalTypeText(selectedBranch, finalSubstitutions, scope);
    if (nestedConditionalBranch) {
      return nestedConditionalBranch;
    }
    const substitutedBranchText = this.substituteTypeParametersInComputedName(selectedBranch, finalSubstitutions);
    return this.typeFromTypeNameLoose(substitutedBranchText);
  }

  private distributiveConditionalSourceType(
    checkTypeText: string,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType | null {
    if (!/^[A-Za-z_$][\w$]*$/.test(checkTypeText)) {
      return null;
    }
    return substitutions.get(checkTypeText) ?? null;
  }

  private resolveMappedUtilityAliasTarget(
    typeAlias: TypeAliasStatement,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType | null {
    const trimmedTarget = stripEnclosingTypeParens(typeAlias.targetType.name.trim());
    const mappedIntersectionTarget = this.resolveMappedUtilityIntersectionTypeText(
      trimmedTarget,
      substitutions,
      this.typeAliasResolutionScope(typeAlias)
    );
    if (mappedIntersectionTarget) {
      return mappedIntersectionTarget;
    }
    const indexedMappedTarget = this.resolveMappedUtilityIndexedAccessAliasTarget(trimmedTarget, substitutions);
    if (indexedMappedTarget) {
      return indexedMappedTarget;
    }
    const directMappedTarget = this.resolveMappedUtilityTypeText(trimmedTarget, substitutions);
    if (directMappedTarget) {
      return directMappedTarget;
    }

    const wrappedTarget = parseTypeNameShape(trimmedTarget);
    if (wrappedTarget.arrayDepth === 0 && wrappedTarget.typeArguments.length === 1) {
      const argument = wrappedTarget.typeArguments[0]!;
      const mappedArgument = this.resolveMappedUtilityTypeText(argument, substitutions)
        ?? (argument.includes(" in ")
          ? this.resolveConditionalTypeText(argument, substitutions, this.typeAliasResolutionScope(typeAlias))
          : null);
      if (mappedArgument) {
        const wrapperName = this.normalizeLooseNamedTypeReference(wrappedTarget.baseName);
        const wrapperAlias = this.typeAliasForResolution(wrapperName);
        if (wrapperAlias && wrapperAlias !== typeAlias) {
          return this.resolveTypeAliasTarget(
            wrapperAlias,
            [mappedArgument],
            this.typeAliasResolutionScope(wrapperAlias)
          );
        }
        return this.resolveSpecialNamedType(wrapperName, [mappedArgument]);
      }
    }
    return null;
  }

  private resolveMappedUtilityIntersectionTypeText(
    trimmedTarget: string,
    substitutions: Map<string, AnalysisType>,
    scope: Scope
  ): AnalysisType | null {
    const intersectionParts = splitTopLevelTypeText(trimmedTarget, "&");
    if (intersectionParts.length > 1) {
      const resolvedParts: AnalysisType[] = [];
      let hasMappedPart = false;
      for (const part of intersectionParts) {
        const normalizedPart = stripEnclosingTypeParens(part.trim());
        const mappedPart = this.resolveMappedUtilityTypeText(normalizedPart, substitutions);
        const structuralPart = mappedPart ? null : this.objectTypeFromAnnotationText(normalizedPart);
        const resolvedPart = mappedPart
          ?? (structuralPart ? this.substituteTypeParameters(structuralPart, substitutions) : null)
          ?? this.resolveConditionalTypeText(normalizedPart, substitutions, scope)
          ?? this.typeFromTypeNameLooseWithSubstitutions(normalizedPart, substitutions);
        hasMappedPart ||= mappedPart !== null;
        resolvedParts.push(resolvedPart);
      }
      if (hasMappedPart) {
        return this.intersectionWithNonNullishObjectIdentity(resolvedParts);
      }
    }
    return null;
  }

  // The discriminator is a static property. Index it once before projecting
  // the instances, which no longer carry those static fields.
  private mappedConstructorInstances(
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

    const constructors = this.typeFromTypeNameLooseWithSubstitutions(filter.typeArguments[0]!, substitutions);
    const instances = new Map<string, AnalysisType>();
    for (const constructor of constructors instanceof UnionType ? constructors.types : [constructors]) {
      if (!(constructor instanceof NamedType)) return undefined;
      const member = this.findClassMember(constructor.name, path[0]!)?.member;
      if (!member || !("isStatic" in member) || !member.isStatic) return undefined;
      let value: AnalysisType = constructor;
      for (const name of path) {
        const property = this.memberTypeFromObjectType(value, name);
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

  private resolveMappedUtilityTypeText(
    trimmedTarget: string,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType | null {
    if (!trimmedTarget.startsWith("{") || !trimmedTarget.endsWith("}")) {
      return null;
    }
    const body = trimmedTarget.slice(1, -1).trim().replace(/;$/, "").trim();
    const mappedMember = parseMappedTypeMemberText(body);
    if (!mappedMember) {
      return null;
    }

    const keyParameterName = mappedMember.keyParameterName;
    const keySourceText = mappedMember.keySourceText;
    const keyRemapText = mappedMember.keyRemapText;
    const readonlyModifier = mappedMember.readonlyModifier;
    const optionalModifier = mappedMember.optionalModifier;
    const valueTypeText = mappedMember.valueTypeText;
    if (!keyParameterName || !keySourceText || !valueTypeText) {
      return null;
    }

    const keyDomain = stripEnclosingTypeParens(keySourceText.trim());
    const directKeySourceParameterName = /^([A-Za-z_$][\w$]*)$/.exec(keyDomain)?.[1];
    const keyAlias = /^([\w$.]+)<.+>$/.exec(keyDomain)?.[1];
    const literalKeys = /^["']/.test(keyDomain);
    if (directKeySourceParameterName || literalKeys || (keyAlias && !keyDomain.includes("keyof ") && this.typeAliasForResolution(keyAlias))) {
      const keySource = directKeySourceParameterName
        ? substitutions.get(directKeySourceParameterName) ?? namedType(directKeySourceParameterName)
        : this.typeFromTypeNameLooseWithSubstitutions(keyDomain, substitutions);
      const expandedKeySource = this.expandTypeAliases(keySource);
      const keyTypes: AnalysisType[] = [];
      const enumeration = expandedKeySource instanceof NamedType
        ? this.enumStatementsByName.get(expandedKeySource.name)
        : undefined;
      if (enumeration) {
        for (const member of enumeration.members) {
          const value = this.resolveEnumMemberValue(enumeration, member);
          if (!(value instanceof ConstantIntEnumResolvedValue)) return null;
          keyTypes.push(literalType("number", value.value));
        }
      } else if (expandedKeySource instanceof UnionType) {
        keyTypes.push(...expandedKeySource.types);
      } else {
        keyTypes.push(expandedKeySource);
      }
      const instances = this.mappedConstructorInstances(valueTypeText, keyParameterName, substitutions);
      const properties = new Map<string, AnalysisType>();
      for (const keyType of keyTypes) {
        let propertyName: string;
        if (
          keyType instanceof LiteralType &&
          (keyType.base === "string" || keyType.base === "number")
        ) {
          propertyName = String(keyType.value);
        } else if (
          keyType instanceof BuiltinType &&
          (keyType.name === "string" || keyType.name === "number" || keyType.name === "int")
        ) {
          propertyName = `[${keyParameterName}: ${keyType.name === "int" ? "number" : keyType.name}]`;
        } else {
          return null;
        }

        const propertySubstitutions = new Map(substitutions);
        propertySubstitutions.set(keyParameterName, keyType);
        const mappedPropertyType = instances?.get(propertyName)
          ?? this.typeFromTypeNameLooseWithSubstitutions(valueTypeText.trim(), propertySubstitutions);
        const remappedKeys = this.resolveMappedUtilityRemappedKeys(
          keyRemapText,
          keyParameterName,
          propertyName,
          propertySubstitutions
        );
        if (!remappedKeys) {
          return null;
        }
        const finalPropertyType = this.applyMappedUtilityOptionalModifier(mappedPropertyType, optionalModifier);
        for (const remappedKey of remappedKeys) {
          properties.set(
            this.applyMappedUtilityReadonlyModifier(remappedKey, propertyName, readonlyModifier),
            finalPropertyType
          );
        }
      }
      return objectTypeWithProperties(properties);
    }

    const keyofUnionParts = splitTopLevelTypeText(keySourceText.trim(), "|")
      .map((part) => part.trim());
    const keyofUnionSourceTypeTexts: string[] = [];
    let everyUnionPartIsKeyof = true;
    for (const part of keyofUnionParts) {
      const sourceTypeText = /^keyof\s+(.+)$/.exec(part)?.[1]?.trim();
      if (!sourceTypeText) {
        everyUnionPartIsKeyof = false;
        break;
      }
      keyofUnionSourceTypeTexts.push(sourceTypeText);
    }
    if (
      keyofUnionParts.length > 1
      && everyUnionPartIsKeyof
    ) {
      const propertyNames = new Set<string>();
      for (const sourceTypeText of keyofUnionSourceTypeTexts) {
        const sourceType = this.expandTypeAliases(
          this.typeFromTypeNameLooseWithSubstitutions(sourceTypeText, substitutions)
        );
        const sourceEntries = this.objectLikePropertyEntries(sourceType);
        if (!sourceEntries) continue;
        for (const [propertyName] of sourceEntries) {
          propertyNames.add(normalizePropertyName(propertyName));
        }
      }

      const properties = new Map<string, AnalysisType>();
      for (const propertyName of propertyNames) {
        const propertySubstitutions = new Map(substitutions);
        propertySubstitutions.set(keyParameterName, literalType("string", propertyName));
        const mappedPropertyType = this.resolveConditionalTypeText(
          valueTypeText.trim(),
          propertySubstitutions,
          this.bound.rootScope
        ) ?? this.typeFromTypeNameLooseWithSubstitutions(valueTypeText.trim(), propertySubstitutions);
        const remappedKeys = this.resolveMappedUtilityRemappedKeys(
          keyRemapText,
          keyParameterName,
          propertyName,
          propertySubstitutions
        );
        if (!remappedKeys) {
          return null;
        }
        const finalPropertyType = this.applyMappedUtilityOptionalModifier(mappedPropertyType, optionalModifier);
        for (const remappedKey of remappedKeys) {
          properties.set(
            this.applyMappedUtilityReadonlyModifier(remappedKey, propertyName, readonlyModifier),
            finalPropertyType
          );
        }
      }
      return objectTypeWithProperties(properties);
    }

    const nestedFilteredKeyofParameterName = /^(?:Exclude|Extract)\s*</.test(keySourceText.trim())
      ? /\bkeyof\s+([A-Za-z_$][\w$]*)\b/.exec(keySourceText.trim())?.[1]
      : undefined;
    const valueSourceParameterName = /^keyof\s+.+\[/.test(keySourceText.trim())
      ? undefined
      : /^([A-Za-z_$][\w$]*)\s*\[/.exec(valueTypeText.trim())?.[1];
    const sourceTypeParameterName = /^keyof\s+([A-Za-z_$][\w$]*)(?:\s*&\s*string)?$/.exec(keySourceText.trim())?.[1]
      ?? nestedFilteredKeyofParameterName
      ?? valueSourceParameterName;
    if (sourceTypeParameterName) {
      const substitutedSourceType = substitutions.get(sourceTypeParameterName);
      if (!substitutedSourceType) {
        return null;
      }
      const sourceType = this.expandTypeAliases(substitutedSourceType);

      const sourceEntries = this.objectLikePropertyEntries(sourceType);
      if (!sourceEntries) {
        return null;
      }

      const selectedKeys = this.mappedUtilitySelectedKeys(
        keySourceText.trim(),
        sourceType,
        substitutions
      );
      if (!selectedKeys) {
        return null;
      }

      const selectedKeySet = new Set(selectedKeys.map((key) => normalizePropertyName(key)));
      const properties = new Map<string, AnalysisType>();
      for (const [propertyName, propertyType] of sourceEntries) {
        if (!selectedKeySet.has(normalizePropertyName(propertyName))) {
          continue;
        }
        const mappedPropertyType = this.resolveMappedUtilityPropertyType(
          valueTypeText.trim(),
          sourceTypeParameterName,
          keyParameterName,
          propertyName,
          propertyType,
          substitutions
        );
        const remappedKeys = this.resolveMappedUtilityRemappedKeys(
          keyRemapText,
          keyParameterName,
          propertyName,
          substitutions
        );
        if (!remappedKeys) {
          return null;
        }
        const finalPropertyType = this.applyMappedUtilityOptionalModifier(mappedPropertyType, optionalModifier);
        for (const remappedKey of remappedKeys) {
          properties.set(
            this.applyMappedUtilityReadonlyModifier(remappedKey, propertyName, readonlyModifier),
            finalPropertyType
          );
        }
      }
      if (
        sourceType instanceof TupleType
        && !keyRemapText
        && !readonlyModifier
        && !optionalModifier
      ) {
        return tupleType(
          sourceType.elements.map((_, index) => properties.get(String(index)) ?? UNKNOWN_TYPE),
          sourceType.isReadonly === true
        );
      }
      return this.objectTypeWithPropertyOrigins(properties, sourceType);
    }

    const trimmedKeySourceText = keySourceText.trim();
    const keyofSeparator = trimmedKeySourceText.charAt("keyof".length);
    const hasKeyofPrefix = trimmedKeySourceText.startsWith("keyof")
      && (keyofSeparator === " "
        || keyofSeparator === "\t"
        || keyofSeparator === "\n"
        || keyofSeparator === "\r");
    const rawSourceObjectText = hasKeyofPrefix
      ? trimmedKeySourceText.slice("keyof".length + 1).trim()
      : "";
    const keyofIntersectionParts = splitTopLevelTypeText(rawSourceObjectText, "&")
      .map((part) => part.trim());
    const sourceObjectText = keyofIntersectionParts.length > 1
      && keyofIntersectionParts.slice(1).every((part) => ["string", "number", "symbol"].includes(part))
      ? keyofIntersectionParts[0]!
      : rawSourceObjectText;
    if (!sourceObjectText) {
      return null;
    }
    const resolvedSourceObjectText = this.substituteTypeParametersInComputedName(sourceObjectText, substitutions);
    const sourceType = this.expandTypeAliases(this.typeFromTypeNameLoose(resolvedSourceObjectText));
    if (isUnknownType(sourceType)) {
      return null;
    }
    const sourceEntries = this.objectLikePropertyEntries(sourceType);
    if (!sourceEntries) {
      return null;
    }
    const selectedKeySet = new Set(this.propertyNamesForType(sourceType).map((key) => normalizePropertyName(key)));
    const properties = new Map<string, AnalysisType>();
    for (const [propertyName, propertyType] of sourceEntries) {
      if (!selectedKeySet.has(normalizePropertyName(propertyName))) {
        continue;
      }
      const mappedPropertyType = this.resolveMappedUtilityExpressionPropertyType(
        valueTypeText.trim(),
        resolvedSourceObjectText,
        keyParameterName,
        propertyName,
        propertyType,
        substitutions
      );
      const remappedKeys = this.resolveMappedUtilityRemappedKeys(
        keyRemapText,
        keyParameterName,
        propertyName,
        substitutions
      );
      if (!remappedKeys) {
        return null;
      }
      const finalPropertyType = this.applyMappedUtilityOptionalModifier(mappedPropertyType, optionalModifier);
      for (const remappedKey of remappedKeys) {
        properties.set(
          this.applyMappedUtilityReadonlyModifier(remappedKey, propertyName, readonlyModifier),
          finalPropertyType
        );
      }
    }
    if (
      sourceType instanceof TupleType
      && !keyRemapText
      && !readonlyModifier
      && !optionalModifier
    ) {
      return tupleType(
        sourceType.elements.map((_, index) => properties.get(String(index)) ?? UNKNOWN_TYPE),
        sourceType.isReadonly === true
      );
    }
    return this.objectTypeWithPropertyOrigins(properties, sourceType);
  }

  private resolveMappedUtilityIndexedAccessAliasTarget(
    trimmedTarget: string,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType | null {
    const indexedAccess = splitIndexedAccessTypeName(trimmedTarget);
    if (!indexedAccess) {
      return null;
    }

    const objectTypeName = stripEnclosingTypeParens(indexedAccess.objectTypeName.trim());
    if (!objectTypeName.startsWith("{") || !objectTypeName.endsWith("}")) {
      return null;
    }

    const objectType = this.resolveMappedUtilityAliasTarget(new TypeAliasStatement(new Identifier("<mapped>"), new Identifier(objectTypeName)), substitutions);
    if (!objectType) {
      return null;
    }

    const indexTypeText = this.substituteTypeParametersInComputedName(
      indexedAccess.indexTypeName,
      substitutions
    );
    return this.indexedAccessType(
      objectType,
      this.expandTypeAliases(this.typeFromTypeNameLoose(indexTypeText))
    );
  }

  private resolveMappedUtilityRemappedKeys(
    keyRemapText: string | undefined,
    keyParameterName: string,
    propertyName: string,
    substitutions: Map<string, AnalysisType>
  ): string[] | null {
    if (!keyRemapText) {
      return [propertyName];
    }

    const remapSubstitutions = new Map<string, AnalysisType>(substitutions);
    remapSubstitutions.set(keyParameterName, literalType("string", normalizePropertyName(propertyName)));
    const remappedKeyType = this.resolveConditionalTypeText(
      keyRemapText,
      remapSubstitutions,
      this.bound.rootScope
    ) ?? this.typeFromTypeNameLoose(
      this.substituteTypeParametersInComputedName(keyRemapText, remapSubstitutions)
    );
    const expandedKey = this.expandTypeAliases(remappedKeyType);
    if (expandedKey instanceof BuiltinType && expandedKey.name === "never") {
      return [];
    }
    return this.literalPropertyNamesFromType(expandedKey);
  }

  private applyMappedUtilityOptionalModifier(
    propertyType: AnalysisType,
    optionalModifier: "?" | "+?" | "-?" | undefined
  ): AnalysisType {
    if (optionalModifier === "-?") {
      return propertyTypeWithoutUndefined(removeNullishFromType(propertyType))
        ?? removeNullishFromType(propertyType);
    }
    if (optionalModifier === "?" || optionalModifier === "+?") {
      return unionType([propertyType, builtinType("undefined")]);
    }
    return propertyType;
  }

  private applyMappedUtilityReadonlyModifier(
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

  private resolveMappedUtilityPropertyType(
    valueTypeText: string,
    sourceTypeParameterName: string,
    keyParameterName: string,
    propertyName: string,
    propertyType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType {
    const directValuePattern = new RegExp(
      `^${sourceTypeParameterName}\\s*\\[\\s*${keyParameterName}\\s*\\]$`
    );
    if (directValuePattern.test(valueTypeText)) {
      return propertyType;
    }

    const conditional = parseConditionalTypeText(valueTypeText);
    if (conditional) {
      const conditionalSubstitutions = new Map(substitutions);
      conditionalSubstitutions.set(
        keyParameterName,
        literalType("string", normalizePropertyName(propertyName))
      );
      const resolvedConditional = this.resolveConditionalTypeText(
        valueTypeText,
        conditionalSubstitutions,
        this.bound.rootScope
      );
      if (resolvedConditional) {
        return resolvedConditional;
      }
      const checkType = this.typeFromTypeNameLoose(this.mappedUtilitySubstitutedPropertyText(
        conditional.checkTypeText,
        sourceTypeParameterName,
        keyParameterName,
        propertyName,
        propertyType,
        substitutions
      ));
      const extendsType = this.typeFromTypeNameLoose(this.mappedUtilitySubstitutedPropertyText(
        conditional.extendsTypeText,
        sourceTypeParameterName,
        keyParameterName,
        propertyName,
        propertyType,
        substitutions
      ));
      const selectedBranch = this.isTypeAssignable(checkType, extendsType)
        ? conditional.trueTypeText
        : conditional.falseTypeText;
      return this.resolveMappedUtilityBranchType(
        selectedBranch,
        sourceTypeParameterName,
        keyParameterName,
        propertyName,
        propertyType,
        substitutions
      );
    }

    const substitutedValueText = this.mappedUtilitySubstitutedPropertyText(
      valueTypeText,
      sourceTypeParameterName,
      keyParameterName,
      propertyName,
      propertyType,
      substitutions
    );
    return this.expandTypeAliases(this.typeFromTypeNameLoose(substitutedValueText));
  }

  private resolveMappedUtilityBranchType(
    branchText: string,
    sourceTypeParameterName: string,
    keyParameterName: string,
    propertyName: string,
    propertyType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType {
    return this.typeFromTypeNameLoose(this.mappedUtilitySubstitutedPropertyText(
      branchText,
      sourceTypeParameterName,
      keyParameterName,
      propertyName,
      propertyType,
      substitutions
    ));
  }

  private mappedUtilitySubstitutedPropertyText(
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
    const keyPattern = new RegExp(`\\b${this.escapeRegexForTypePattern(keyParameterName)}\\b`, "g");
    const propertyTypeText = typeToString(propertyType).replace(/\s*\}\s*&\s*\{\s*$/, "");
    return this.substituteTypeParametersInComputedName(
      typeText
        .replace(indexedPropertyPattern, propertyTypeText)
        .replace(keyPattern, JSON.stringify(normalizePropertyName(propertyName))),
      substitutions
    );
  }

  private resolveMappedUtilityExpressionPropertyType(
    valueTypeText: string,
    sourceObjectText: string,
    keyParameterName: string,
    propertyName: string,
    propertyType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType {
    const escapedSourceObjectText = this.escapeRegexForTypePattern(sourceObjectText);
    const indexedPropertyPattern = new RegExp(
      `${escapedSourceObjectText}\\s*\\[\\s*${keyParameterName}\\s*\\]`,
      "g"
    );
    const propertyTypeText = typeToString(propertyType).replace(/\s*\}\s*&\s*\{\s*$/, "");
    const keyPattern = new RegExp(`\\b${this.escapeRegexForTypePattern(keyParameterName)}\\b`, "g");
    const substitutePropertyText = (text: string): string => this.substituteTypeParametersInComputedName(
      text
        .replace(indexedPropertyPattern, propertyTypeText)
        .replace(keyPattern, JSON.stringify(normalizePropertyName(propertyName))),
      substitutions
    );
    const conditional = parseConditionalTypeText(valueTypeText);
    if (conditional) {
      const checkType = this.typeFromTypeNameLoose(substitutePropertyText(conditional.checkTypeText));
      const extendsType = this.typeFromTypeNameLoose(substitutePropertyText(conditional.extendsTypeText));
      const selectedBranch = this.isTypeAssignable(checkType, extendsType)
        ? conditional.trueTypeText
        : conditional.falseTypeText;
      return this.expandTypeAliases(this.typeFromTypeNameLoose(substitutePropertyText(selectedBranch)));
    }
    const substitutedValueText = substitutePropertyText(valueTypeText);
    return this.expandTypeAliases(this.typeFromTypeNameLoose(substitutedValueText));
  }

  private escapeRegexForTypePattern(text: string): string {
    let escaped = "";
    for (const character of text) {
      if (character === "."
        || character === "*"
        || character === "+"
        || character === "?"
        || character === "^"
        || character === "$"
        || character === "{"
        || character === "}"
        || character === "("
        || character === ")"
        || character === "|"
        || character === "["
        || character === "]"
        || character === "\\") {
        escaped += "\\";
      }
      escaped += character;
    }
    return escaped;
  }

  private objectLikePropertyEntries(type: AnalysisType): ReadonlyMap<string, AnalysisType> | null {
    if (type instanceof ObjectType) {
      return (type as ObjectType).properties;
    }
    if (type instanceof IntersectionType) {
      const properties = new Map<string, AnalysisType>();
      for (const member of type.types) {
        // The builtin object contributes no keys to an intersection.
        if (member instanceof BuiltinType && member.name === "object") continue;
        const memberProperties = this.objectLikePropertyEntries(member);
        if (!memberProperties) {
          return null;
        }
        for (const [propertyName, propertyType] of memberProperties) {
          const propertyTypeText = typeToString(propertyType);
          const normalizedPropertyTypeText = propertyTypeText.replace(/\s*\}\s*&\s*\{\s*$/, "");
          properties.set(
            propertyName.replace(/^,\s*/, ""),
            normalizedPropertyTypeText === propertyTypeText
              ? propertyType
              : this.typeFromTypeNameLoose(normalizedPropertyTypeText)
          );
        }
      }
      return properties;
    }
    if (type instanceof TupleType) {
      const properties = new Map<string, AnalysisType>();
      for (let index = 0; index < type.elements.length; index += 1) {
        properties.set(String(index), type.elements[index]!);
      }
      return properties;
    }
    if (type instanceof NamedType) {
      const expanded = this.expandTypeAliases(type);
      if (!isSameType(expanded, type)) {
        return this.objectLikePropertyEntries(expanded);
      }
      const structuralObject = this.objectTypeFromAnnotationText(type.name);
      if (structuralObject instanceof ObjectType) {
        return structuralObject.properties;
      }
      const members = this.resolveNamedTypeMembers(type);
      return members ?? new Map();
    }
    return null;
  }

  private mappedUtilitySelectedKeys(
    keySourceText: string,
    sourceType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): string[] | null {
    if (keySourceText.startsWith("keyof ")) {
      return this.propertyNamesForType(sourceType);
    }

    const keyFilter = parseTypeNameShape(keySourceText);
    if (
      keyFilter.arrayDepth === 0
      && (keyFilter.baseName === "Exclude" || keyFilter.baseName === "Extract")
      && keyFilter.typeArguments.length === 2
      && keyFilter.typeArguments[0]!.trim().startsWith("keyof ")
    ) {
      const filterType = this.expandTypeAliases(this.typeFromTypeNameLoose(
        this.substituteTypeParametersInComputedName(keyFilter.typeArguments[1]!, substitutions)
      ));
      const filteredNames = new Set(this.stringLiteralKeysFromType(filterType));
      const keepsFilteredNames = keyFilter.baseName === "Extract";
      return this.propertyNamesForType(sourceType).filter((propertyName) =>
        filteredNames.has(normalizePropertyName(propertyName)) === keepsFilteredNames
      );
    }

    const keyType = substitutions.get(keySourceText);
    if (keyType) {
      return this.literalPropertyNamesFromType(keyType);
    }
    const resolvedKeyType = this.expandTypeAliases(this.typeFromTypeNameLoose(
      this.substituteTypeParametersInComputedName(keySourceText, substitutions)
    ));
    return this.literalPropertyNamesFromType(resolvedKeyType);
  }

  private literalPropertyNamesFromType(type: AnalysisType): string[] | null {
    if (type instanceof LiteralType) {
      return [String(type.value)];
    }
    if (type instanceof UnionType) {
      const names: string[] = [];
      for (const member of type.types) {
        const memberNames = this.literalPropertyNamesFromType(member);
        if (!memberNames) {
          return null;
        }
        names.push(...memberNames);
      }
      return names;
    }
    return null;
  }

  private inferConditionalPatternSubstitutions(
    sourceType: AnalysisType,
    patternText: string,
    substitutions: Map<string, AnalysisType>
  ): Map<string, AnalysisType> | null {
    const substitutedPattern = this.substituteTypeParametersInComputedName(patternText, substitutions).trim();

    if (substitutedPattern.startsWith("{") && substitutedPattern.includes("infer ")) {
      const fields = parseObjectTypeAnnotation(substitutedPattern);
      const field = fields?.length === 1 ? fields[0] : undefined;
      if (field && !field.optional && field.typeName.startsWith("infer ")) {
        const value = this.memberTypeFromObjectType(sourceType, field.name);
        if (value) return this.inferConditionalPatternSubstitutions(value, field.typeName, substitutions);
      }
    }

    const directInferMatch = /^infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+))?$/.exec(substitutedPattern);
    if (directInferMatch?.[1]) {
      return this.constrainedInferSubstitution(
        directInferMatch[1],
        sourceType,
        directInferMatch[2]?.trim()
      );
    }

    const arrayMatch = /^\(?infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+?))?\)?\[\]$/.exec(substitutedPattern);
    if (arrayMatch?.[1]) {
      const elementType = this.arrayElementTypeForInferPattern(sourceType);
      return elementType
        ? this.constrainedInferSubstitution(arrayMatch[1], elementType, arrayMatch[2]?.trim())
        : null;
    }

    const readonlyArrayMatch = /^readonly\s+\(?infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+?))?\)?\s*\[\]$/.exec(substitutedPattern);
    if (readonlyArrayMatch?.[1]) {
      const elementType = this.arrayElementTypeForInferPattern(sourceType);
      return elementType
        ? this.constrainedInferSubstitution(readonlyArrayMatch[1], elementType, readonlyArrayMatch[2]?.trim())
        : null;
    }

    const tupleHeadRestMatch = /^(?:readonly\s+)?\[\s*infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+?))?\s*,\s*\.\.\.\s*infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+?))?\s*\]$/.exec(
      substitutedPattern
    );
    if (tupleHeadRestMatch?.[1] && tupleHeadRestMatch[3] && sourceType instanceof TupleType && sourceType.elements.length > 0) {
      const head = this.constrainedInferSubstitution(
        tupleHeadRestMatch[1],
        sourceType.elements[0]!,
        tupleHeadRestMatch[2]?.trim()
      );
      const rest = this.constrainedInferSubstitution(
        tupleHeadRestMatch[3],
        tupleType(sourceType.elements.slice(1), sourceType.isReadonly),
        tupleHeadRestMatch[4]?.trim()
      );
      if (!head || !rest) {
        return null;
      }
      return new Map([...head, ...rest]);
    }

    if (sourceType instanceof FunctionType) {
      const parsedPattern = parseTypeNameShape(substitutedPattern);
      const patternAlias = this.typeAliasForResolution(parsedPattern.baseName);
      const aliasTypeParameters = patternAlias?.typeParameters ?? [];
      if (
        patternAlias &&
        parsedPattern.arrayDepth === 0 &&
        parsedPattern.typeArguments.length === aliasTypeParameters.length &&
        parsedPattern.typeArguments.some((argument) => /^infer\s+/.test(argument.trim()))
      ) {
        const aliasSubstitutions = new Map<string, AnalysisType>();
        for (let index = 0; index < aliasTypeParameters.length; index += 1) {
          const parameterName = aliasTypeParameters[index]!.name.name;
          const argumentText = parsedPattern.typeArguments[index]!.trim();
          aliasSubstitutions.set(
            parameterName,
            /^infer\s+/.test(argumentText)
              ? namedType(argumentText)
              : this.typeFromTypeNameLoose(argumentText)
          );
        }
        const expandedPatternText = this.substituteTypeParametersInComputedName(
          patternAlias.targetType.name,
          aliasSubstitutions
        );
        const expandedFunctionPattern = parseFunctionTypeAnnotation(expandedPatternText);
        if (expandedFunctionPattern) {
          const inferred = this.inferFunctionConditionalPatternSubstitutions(
            sourceType,
            expandedFunctionPattern
          );
          if (inferred) {
            return inferred;
          }
        }
      }
    }

    const genericPattern = parseTypeNameShape(substitutedPattern);
    if (
      genericPattern.arrayDepth === 0
      && genericPattern.typeArguments.some((argument) => /^infer\s+/.test(argument.trim()))
    ) {
      const expandedSourceType = sourceType instanceof NamedType
        ? this.expandTypeAliases(sourceType)
        : sourceType;
      const sourceCandidates: NamedType[] = [];
      if (sourceType instanceof NamedType) {
        sourceCandidates.push(sourceType);
      }
      if (expandedSourceType instanceof NamedType) {
        sourceCandidates.push(expandedSourceType);
      } else if (expandedSourceType instanceof IntersectionType) {
        sourceCandidates.push(...expandedSourceType.types.filter(
          (member): member is NamedType => member instanceof NamedType
        ));
      }
      let sourceGeneric: NamedType | null = null;
      for (const candidate of sourceCandidates) {
        sourceGeneric = candidate.name === genericPattern.baseName
          ? candidate
          : this.namedSuperTypeWithName(candidate, genericPattern.baseName);
        if (sourceGeneric) {
          break;
        }
      }
      if (sourceGeneric) {
        const sourceArguments = this.namedTypeArgumentsWithDefaults(sourceGeneric);
        if (sourceArguments.length >= genericPattern.typeArguments.length) {
          const inferred = new Map<string, AnalysisType>();
          for (let index = 0; index < genericPattern.typeArguments.length; index += 1) {
            const patternArgument = genericPattern.typeArguments[index]!.trim();
            const sourceArgument = sourceArguments[index]!;
            const inferMatch = /^infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+))?$/.exec(patternArgument);
            if (inferMatch?.[1]) {
              const constrained = this.constrainedInferSubstitution(
                inferMatch[1],
                sourceArgument,
                inferMatch[2]?.trim()
              );
              if (!constrained) {
                return null;
              }
              for (const [name, type] of constrained) {
                inferred.set(name, type);
              }
              continue;
            }
            const expectedArgument = this.typeFromTypeNameLoose(patternArgument);
            if (!this.isTypeAssignable(sourceArgument, expectedArgument)) {
              return null;
            }
          }
          return inferred.size > 0 ? inferred : null;
        }
      }
    }

    const genericInferMatch = /^([A-Za-z_$][\w$.]*)<\s*infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+?))?\s*>$/.exec(substitutedPattern);
    if (genericInferMatch?.[1] && genericInferMatch[2]) {
      const inferred = this.genericInferTypeArgument(sourceType, genericInferMatch[1]);
      return inferred
        ? this.constrainedInferSubstitution(genericInferMatch[2], inferred, genericInferMatch[3]?.trim())
        : null;
    }

    const functionArgsInferMatch = /^\(\s*\.\.\.[^:]+:\s*infer\s+([A-Za-z_$][\w$]*)\s*\)\s*=>\s*any$/.exec(substitutedPattern);
    if (functionArgsInferMatch?.[1] && sourceType instanceof FunctionType) {
      const functionSource = sourceType as FunctionType;
      const parameterTypes: AnalysisType[] = functionSource.parameters.map((parameter): AnalysisType => parameter.type);
      return this.singleNarrowing(functionArgsInferMatch[1], tupleType(parameterTypes));
    }

    const functionReturnInferMatch = /^\(\s*\.\.\.[^:]+:\s*any\s*\)\s*=>\s*infer\s+([A-Za-z_$][\w$]*)$/.exec(substitutedPattern);
    if (functionReturnInferMatch?.[1] && sourceType instanceof FunctionType) {
      const functionSource = sourceType as FunctionType;
      return this.singleNarrowing(functionReturnInferMatch[1], functionSource.returnType);
    }

    const functionInferMatch = parseFunctionTypeAnnotation(substitutedPattern);
    if (functionInferMatch && sourceType instanceof FunctionType) {
      return this.inferFunctionConditionalPatternSubstitutions(sourceType, functionInferMatch);
    }

    const constructorParamsMatch = /^(?:abstract\s+)?new\s*\(\s*\.\.\.[^:]+:\s*infer\s+([A-Za-z_$][\w$]*)\s*\)\s*=>\s*any$/.exec(substitutedPattern);
    if (constructorParamsMatch?.[1]) {
      const constructSignature = this.constructSignatureForUtility(sourceType);
      return constructSignature
        ? this.singleNarrowing(
          constructorParamsMatch[1],
          tupleType(constructSignature.parameters.map((parameter): AnalysisType => parameter.type))
        )
        : null;
    }

    const constructorReturnMatch = /^(?:abstract\s+)?new\s*\(\s*\.\.\.[^:]+:\s*any\s*\)\s*=>\s*infer\s+([A-Za-z_$][\w$]*)$/.exec(substitutedPattern);
    if (constructorReturnMatch?.[1]) {
      const constructSignature = this.constructSignatureForUtility(sourceType);
      return constructSignature
        ? this.singleNarrowing(constructorReturnMatch[1], constructSignature.returnType)
        : null;
    }

    return null;
  }

  private templateLiteralConditionalSubstitutions(
    source: string,
    segments: readonly { kind: "text" | "type"; value: string }[]
  ): Map<string, AnalysisType> | null {
    const inferredNames: string[] = [];
    let pattern = "^";
    for (const segment of segments) {
      if (segment.kind === "text") {
        pattern += segment.value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        continue;
      }
      const inferMatch = /^infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+.+)?$/.exec(segment.value.trim());
      if (inferMatch?.[1]) {
        inferredNames.push(inferMatch[1]);
        pattern += "(.+?)";
        continue;
      }
      if (["string", "number", "bigint", "boolean"].includes(segment.value.trim())) {
        pattern += ".*?";
        continue;
      }
      const literalValues = this.stringifiableTemplateLiteralValues(
        this.typeFromTypeNameLoose(segment.value.trim())
      );
      if (!literalValues) {
        return null;
      }
      pattern += `(?:${literalValues.map((value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})`;
    }
    const match = new RegExp(`${pattern}$`).exec(source);
    if (!match) {
      return null;
    }
    const result = new Map<string, AnalysisType>();
    for (let index = 0; index < inferredNames.length; index += 1) {
      result.set(inferredNames[index]!, literalType("string", match[index + 1]!));
    }
    return result;
  }

  private constrainedInferSubstitution(
    name: string,
    inferredType: AnalysisType,
    constraintText?: string
  ): Map<string, AnalysisType> | null {
    if (constraintText) {
      const constraintType = this.typeFromTypeNameLoose(constraintText);
      if (!this.isTypeAssignable(inferredType, constraintType)) {
        return null;
      }
    }
    return this.singleNarrowing(name, inferredType);
  }

  private inferFunctionConditionalPatternSubstitutions(
    sourceType: FunctionType,
    pattern: FunctionTypeAnnotationShape | null
  ): Map<string, AnalysisType> | null {
    if (!pattern) {
      return null;
    }
    const result = new Map<string, AnalysisType>();

    if (pattern.parameters.length === 1 && pattern.parameters[0]?.rest === true) {
      const parameterTypeName = pattern.parameters[0].typeName.trim();
      const restInferMatch = /^infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+))?$/.exec(parameterTypeName);
      if (restInferMatch?.[1]) {
        const constrained = this.constrainedInferSubstitution(
          restInferMatch[1],
          tupleType(sourceType.parameters.map((parameter): AnalysisType => parameter.type)),
          restInferMatch[2]?.trim()
        );
        if (!constrained) {
          return null;
        }
        for (const [name, type] of constrained.entries()) {
          result.set(name, type);
        }
      } else if (parameterTypeName !== "any") {
        return null;
      }
    }

    const returnInferMatch = /^infer\s+([A-Za-z_$][\w$]*)(?:\s+extends\s+(.+))?$/.exec(pattern.returnTypeName.trim());
    if (returnInferMatch?.[1]) {
      const constrained = this.constrainedInferSubstitution(
        returnInferMatch[1],
        sourceType.returnType,
        returnInferMatch[2]?.trim()
      );
      if (!constrained) {
        return null;
      }
      for (const [name, type] of constrained.entries()) {
        result.set(name, type);
      }
    } else if (pattern.returnTypeName.trim() !== "any") {
      const expectedReturnType = this.typeFromTypeNameLoose(pattern.returnTypeName);
      if (!this.isTypeAssignable(sourceType.returnType, expectedReturnType)) {
        return null;
      }
    }

    return result.size > 0 ? result : null;
  }

  private arrayElementTypeForInferPattern(sourceType: AnalysisType): AnalysisType | null {
    if (sourceType instanceof ArrayType) {
      return sourceType.elementType;
    }
    if (sourceType instanceof TupleType) {
      return sourceType.elements.length === 1 ? sourceType.elements[0]! : combineTypes(sourceType.elements);
    }
    if (sourceType instanceof NamedType && (sourceType.name === "Array" || sourceType.name === "ReadonlyArray")) {
      return namedTypeArgument(sourceType, 0) ?? UNKNOWN_TYPE;
    }
    return null;
  }

  private genericInferTypeArgument(sourceType: AnalysisType, genericName: string): AnalysisType | null {
    if (sourceType instanceof ArrayType && (genericName === "Array" || genericName === "ReadonlyArray")) {
      return sourceType.elementType;
    }
    if (sourceType instanceof TupleType && (genericName === "Array" || genericName === "ReadonlyArray")) {
      return sourceType.elements.length === 1 ? sourceType.elements[0]! : combineTypes(sourceType.elements);
    }
    if (!(sourceType instanceof NamedType) || sourceType.name !== genericName) {
      return null;
    }
    return namedTypeArgument(sourceType, 0) ?? UNKNOWN_TYPE;
  }

  private beginTypeParameterScope(
    typeParameters: string[],
    constraints?: ReadonlyMap<string, AnalysisType>
  ): boolean {
    if (typeParameters.length <= 0) {
      return false;
    }
    this.activeTypeParameterScopes.push(new Set(typeParameters));
    this.activeTypeParameterConstraintScopes.push(new Map(constraints));
    return true;
  }

  private endTypeParameterScope(): void {
    this.activeTypeParameterConstraintScopes.pop();
    this.activeTypeParameterScopes.pop();
  }

  private withTypeParameters(
    typeParameters: string[],
    action: () => void,
    constraints?: ReadonlyMap<string, AnalysisType>
  ): void {
    const scopeWasAdded = this.beginTypeParameterScope(typeParameters, constraints);
    try {
      action();
    } finally {
      if (scopeWasAdded) this.endTypeParameterScope();
    }
  }

  private withTypeParametersResult<T>(
    typeParameters: string[],
    action: () => T,
    constraints?: ReadonlyMap<string, AnalysisType>
  ): T {
    const scopeWasAdded = this.beginTypeParameterScope(typeParameters, constraints);
    let result: T;
    try {
      result = action();
    } finally {
      if (scopeWasAdded) this.endTypeParameterScope();
    }
    return result;
  }

  private isActiveTypeParameter(name: string): boolean {
    for (let i = this.activeTypeParameterScopes.length - 1; i >= 0; i -= 1) {
      const scope = this.activeTypeParameterScopes[i];
      if (scope?.has(name)) {
        return true;
      }
    }
    return false;
  }

  private activeTypeParameterConstraint(name: string): AnalysisType | null {
    for (let i = this.activeTypeParameterScopes.length - 1; i >= 0; i -= 1) {
      if (this.activeTypeParameterScopes[i]?.has(name)) {
        return this.activeTypeParameterConstraintScopes[i]?.get(name) ?? null;
      }
    }
    return null;
  }

  private isLValueExpression(expression: Expr): boolean {
    return this.isAssignmentTargetExpression(expression) && !isOptionalChain(expression);
  }

  private visitDestructuringWrite(target: Expr, source: AnalysisType, scope: Scope): void {
    if (target instanceof ArrayLiteral) {
      target.elements.forEach((element, index) => {
        if (element instanceof ArrayHole) return;
        const member = this.arrayBindingElementType(source, index, element instanceof SpreadExpression);
        this.visitDestructuringWrite(element instanceof SpreadExpression ? element.argument : element, member, scope);
      });
      return;
    }
    if (target instanceof ObjectLiteral) {
      const excluded = new Set<string>();
      for (const property of target.properties) {
        if (property instanceof ObjectSpreadProperty) {
          this.visitDestructuringWrite(property.argument, this.objectRestBindingType(source, excluded), scope);
          continue;
        }
        const keyType = property.computed ? this.visitExpression(property.key, scope) : undefined;
        const key = this.staticObjectPropertyName(property, keyType, scope);
        if (key !== undefined) excluded.add(key);
        const member = key !== undefined ? this.memberTypeFromObjectType(source, key) : undefined;
        this.visitDestructuringWrite(property.value, member ?? UNKNOWN_TYPE, scope);
      }
      return;
    }
    if (target instanceof AssignmentExpression && target.operator === "=") {
      const fallback = this.visitExpression(target.right, scope);
      const defined = propertyTypeWithoutUndefined(source);
      this.visitDestructuringWrite(target.left, defined && !isUnknownType(defined) ? combineTypes([defined, fallback]) : fallback, scope);
      return;
    }
    if (!this.isLValueExpression(target)) {
      this.issues.push({ message: "Invalid assignment target: left side must be an identifier or member access", node: target });
      return;
    }
    if (target instanceof MemberExpression) this.pureWriteTargetNodes.add(target);
    const resolved = this.visitExpression(target, scope);
    if (!this.validateTypes || this.validateReadonlyAssignmentTarget(target, scope)) return;
    const expected = target instanceof Identifier ? this.declaredIdentifierAssignmentType(target, scope) ?? resolved : resolved;
    if (!isUnknownType(source) && !isUnknownType(expected) && !this.isTypeAssignable(source, expected)) {
      this.reportTypeMismatch(source, expected, target);
    }
  }

  private isAssignmentTargetExpression(expression: Expr): boolean {
    if (expression instanceof Identifier) {
      return true;
    }
    return expression instanceof MemberExpression;
  }

  private isReadonlyExtension(property: VarStatement): boolean {
    return !property.accessors?.some((accessor) => accessor.accessorKind === "set");
  }

  private validateReadonlyAssignmentTarget(expression: Expr, scope: Scope): boolean {
    if (expression instanceof Identifier) {
      const identifier = expression as Identifier;
      const usageOffset = nodeStartOffset(identifier);
      const symbol = this.resolve(identifier.name, scope, usageOffset);
      if (!symbol || symbol.kind !== "variable" || symbol.isReadonly !== true) {
        return false;
      }

      this.issues.push({
        message: symbol.implicitReceiverExtensionReceiver
          ? `Cannot assign to readonly member '${identifier.name}'`
          : `Cannot assign to '${identifier.name}' because it is a constant`,
        node: identifier
      });
      return true;
    }

    if (!(expression instanceof MemberExpression)) {
      return false;
    }

    const member = expression as MemberExpression;
    if (member.computed) {
      const objectType = this.expressionTypes.get(member.object) ?? UNKNOWN_TYPE;
      const propertyType = this.expressionTypes.get(member.property) ?? UNKNOWN_TYPE;
      if (this.isReadonlyIndexedAccess(objectType, propertyType)) {
        this.issues.push({
          message: "Cannot assign through readonly index access",
          node: member.property
        });
        return true;
      } else {
        const readonlyPropertyName = this.readonlyPropertyNameFromComputedAccess(objectType, propertyType);
        if (readonlyPropertyName) {
          this.issues.push({
            message: `Cannot assign to readonly member '${readonlyPropertyName}'`,
            node: member.property
          });
          return true;
        } else {
          const staticPropertyName = this.staticComputedPropertyName(member.property);
          if (staticPropertyName && this.hasReadonlyProperty(objectType, staticPropertyName)) {
            this.issues.push({
              message: `Cannot assign to readonly member '${staticPropertyName}'`,
              node: member.property
            });
            return true;
          }
        }
      }
      return false;
    }

    if (!(member.property instanceof Identifier)) {
      return false;
    }

    const propertyName = (member.property as Identifier).name;
    const receiverType = this.expressionTypes.get(member.object) ?? UNKNOWN_TYPE;
    const extension = this.extensionPropertyResolutions.get(member);
    if (extension ? this.isReadonlyExtension(extension.declaration) : this.hasReadonlyProperty(receiverType, propertyName)) {
      this.issues.push({
        message: `Cannot assign to readonly member '${propertyName}'`,
        node: member.property
      });
      return true;
    }

    const simpleObjectType = this.inferSimpleObjectType(member.object, scope);
    if (!simpleObjectType || !(simpleObjectType instanceof NamedType)) {
      return false;
    }
    const classStatement = this.classStatementsByName.get(simpleObjectType.name);
    if (!classStatement) return false;
    const classField = classStatement.members.find(
      (candidate): candidate is ClassFieldMember =>
        candidate instanceof ClassFieldMember && candidate.name.name === propertyName
    );
    let parameterProperty: FunctionParameter | undefined;
    for (const candidate of classStatement.members) {
      if (!(candidate instanceof ClassMethodMember) || candidate.name.name !== "constructor") continue;
      const constructor = candidate as ClassMethodMember;
      parameterProperty = constructor.parameters.find((parameter) =>
        (parameter.accessModifier !== undefined || parameter.isReadonly === true) &&
        bindingNameText(parameter.name) === propertyName
      );
      if (parameterProperty) break;
    }
    if (classField?.isReadonly !== true && parameterProperty?.isReadonly !== true) {
      return false;
    }
    if (member.object instanceof Identifier && (member.object as Identifier).name === "this" && this.enclosingMethodName(scope) === "constructor") {
      return false;
    }

    this.issues.push({
      message: `Cannot assign to readonly member '${propertyName}'`,
      node: member.property
    });
    return true;
  }

  private isReadonlyIndexedAccess(objectType: AnalysisType, propertyType: AnalysisType): boolean {
    if (objectType instanceof UnionType) {
      return objectType.types.some((member) =>
        !isNullishType(member) && this.isReadonlyIndexedAccess(member, propertyType)
      );
    }
    if (objectType instanceof TupleType && isIntType(propertyType)) {
      return objectType.isReadonly === true;
    }
    if (objectType instanceof ArrayType && isIntType(propertyType)) {
      return objectType.isReadonly === true;
    }
    if (
      objectType instanceof NamedType
      && objectType.name === "ReadonlyArray"
      && isIntType(propertyType)
    ) {
      return true;
    }
    return false;
  }

  private hasReadonlyProperty(type: AnalysisType, propertyName: string): boolean {
    if (type instanceof UnionType) {
      return type.types.some((member) =>
        !isNullishType(member) && this.hasReadonlyProperty(member, propertyName)
      );
    }
    if (type instanceof IntersectionType) {
      return type.types.some((member) => this.hasReadonlyProperty(member, propertyName));
    }
    if (type instanceof NamedType) {
      const expanded = this.expandTypeAliases(type);
      if (!isSameType(expanded, type)) {
        return this.hasReadonlyProperty(expanded, propertyName);
      }
      const declaredMember = this.findClassMember(type.name, propertyName)?.member;
      if (
        declaredMember instanceof ClassPrimaryConstructorParameter &&
        (declaredMember.isReadonly === true || declaredMember.declarationKind === "const" || declaredMember.declarationKind === "val")
      ) {
        return true;
      }
      const members = this.resolveNamedTypeMembers(type);
      if (!members) {
        return false;
      }
      for (const candidateName of members.keys()) {
        if (normalizePropertyName(candidateName) === propertyName && isReadonlyPropertyName(candidateName)) return true;
      }
      return false;
    }
    if (!(type instanceof ObjectType)) {
      return false;
    }
    return propertyEntries((type as ObjectType).properties).some(([candidateName]) =>
      normalizePropertyName(candidateName) === propertyName && isReadonlyPropertyName(candidateName)
    );
  }

  private readonlyPropertyNameFromComputedAccess(objectType: AnalysisType, propertyType: AnalysisType): string | null {
    const propertyNames = this.literalPropertyNamesFromType(propertyType);
    if (!propertyNames || propertyNames.length !== 1) {
      return null;
    }
    const propertyName = propertyNames[0]!;
    return this.hasReadonlyProperty(objectType, propertyName) ? propertyName : null;
  }

  private staticComputedPropertyName(propertyExpression: Expr): string | null {
    if (propertyExpression instanceof StringLiteral) {
      return (propertyExpression as StringLiteral).value;
    }
    if (propertyExpression instanceof Identifier) {
      return (propertyExpression as Identifier).name;
    }
    return null;
  }

  private inferSimpleObjectType(expression: Expr, scope: Scope): AnalysisType | null {
    if (!(expression instanceof Identifier)) {
      return null;
    }

    const identifier = expression as Identifier;
    const symbol = this.resolve(identifier.name, scope, nodeStartOffset(identifier));
    return symbol?.type ?? null;
  }

  private enclosingMethodName(scope: Scope): string | null {
    let current: Scope | undefined = scope;
    while (current) {
      if (current.node instanceof ClassMethodMember) {
        return (current.node as ClassMethodMember).name.name;
      }
      current = current.parent;
    }
    return null;
  }

  private resolve(
    name: string,
    scope: Scope,
    usageOffset: number | undefined
  ): AnalysisSymbol | null {
    return resolveScopeSymbol(name, scope, usageOffset, this.sourceLanguage === "typescript");
  }

  private resolveIdentifierType(
    identifier: Identifier,
    scope: Scope,
    expectedType?: AnalysisType
  ): AnalysisType {
    if (identifier.name === "%" && this.pipeTopic) return this.pipeTopic;
    const usageOffset = nodeStartOffset(identifier);
    const lookupName = identifier.receiverLabel
      ? `${identifier.name}@${identifier.receiverLabel}`
      : identifier.name;
    const symbol = this.resolve(lookupName, scope, usageOffset);
    if (symbol) {
      this.recordIdentifierResolution(identifier, symbol);
      const type = symbol.type ?? UNKNOWN_TYPE;
      if (symbol.constantLiteral) {
        this.constantReferences.set(identifier, symbol.constantLiteral);
        return this.contextualLiteralType(symbol.constantLiteral, expectedType) ?? type;
      }
      if (symbol.declaredOffset < 0 && type instanceof NamedType && type.name.startsWith("typeof globalThis extends ")) {
        return this.ambientConditionalFallback(type.name, symbol.node) ?? type;
      }
      return type;
    }
    if (identifier.name === "arguments") {
      for (let current: Scope | undefined = scope; current; current = current.parent) {
        const owner = current.node;
        if (owner instanceof FunctionStatement || owner instanceof FunctionExpression || owner instanceof ClassMethodMember) {
          return namedType("IArguments");
        }
      }
    }
    this.issues.push({
      message: `Undefined variable '${identifier.name}'`,
      node: identifier
    });
    return UNKNOWN_TYPE;
  }

  private ambientImportedClassType(name: string, node: Node): NamedType | null {
    const imported = getAmbientClassImport(node, name);
    if (!imported) return null;
    const qualifiedName = `import(${JSON.stringify(imported.moduleName)}).${imported.declaration.name.name}`;
    this.classStatementsByName.set(qualifiedName, imported.declaration);
    return namedType(qualifiedName);
  }

  private ambientConditionalFallback(typeName: string, declaration: Node): AnalysisType | null {
    const conditional = parseConditionalTypeText(typeName);
    if (!conditional || conditional.checkTypeText.trim() !== "typeof globalThis") return null;
    const members = parseObjectTypeAnnotation(conditional.extendsTypeText);
    const missingRequiredMember = members?.some((member) => {
      if (member.optional || member.callSignature || !/^[A-Za-z_$][\w$]*$/.test(member.name)) return false;
      const global = this.bound.rootScope.symbols.get(member.name);
      return !global || global.declaredOffset >= 0;
    });
    if (!missingRequiredMember) return null;
    const reference = conditional.falseTypeText.trim();
    const importedClass = reference.startsWith("typeof ")
      ? this.ambientImportedClassType(reference.slice("typeof ".length).trim(), declaration)
      : null;
    const fallback = importedClass ?? this.typeFromTypeNameLoose(reference);
    return isUnknownType(fallback) ? null : fallback;
  }

  private declaredIdentifierAssignmentType(identifier: Identifier, scope: Scope): AnalysisType | null {
    const usageOffset = nodeStartOffset(identifier);
    const resolved = this.resolve(identifier.name, scope, usageOffset);
    if (!resolved) {
      return null;
    }
    const recordedType = this.declaredIdentifierTypesByNode.get(resolved.node);
    if (recordedType) {
      return recordedType;
    }
    let declaredType = resolved.type ?? UNKNOWN_TYPE;
    for (let current = scope.parent; current; current = current.parent) {
      const candidate = this.resolve(identifier.name, current, usageOffset);
      if (
        candidate?.node === resolved.node &&
        candidate.declaredOffset === resolved.declaredOffset
      ) {
        declaredType = candidate.type ?? declaredType;
      }
    }
    return declaredType;
  }

  private updateSymbolType(scope: Scope, name: string, type: AnalysisType): void {
    const symbol = scope.symbols.get(name);
    if (!symbol) {
      return;
    }
    symbol.type = type;
    symbol.valueType = typeToString(type);
  }

  private updateResolvedSymbolType(
    scope: Scope,
    identifier: Identifier,
    type: AnalysisType
  ): void {
    const usageOffset = nodeStartOffset(identifier);
    const symbol = this.resolve(identifier.name, scope, usageOffset);
    if (!symbol) {
      return;
    }
    symbol.type = type;
    symbol.valueType = typeToString(type);
  }

  /**
   * Evolving array inference: when a variable whose element type is still
   * unknown (for example `const array: unknown[] = []` or `let xs = []`) is
   * mutated through `push`/`unshift`, refine the variable's element type from
   * the inserted value. This mirrors how TypeScript lets an implicitly typed
   * empty array "evolve" from how it is used, so `array.push(10)` updates the
   * inferred type of `array` to `int[]`.
   */
  private evolveArrayElementTypeFromMutation(
    call: CallExpression,
    scope: Scope,
    argumentTypes: AnalysisType[]
  ): void {
    if (call.optional === true) {
      return;
    }
    const callee = call.callee;
    if (!(callee instanceof MemberExpression)) {
      return;
    }
    const member = callee as MemberExpression;
    if (member.computed || member.optional === true) {
      return;
    }
    if (!(member.object instanceof Identifier) || !(member.property instanceof Identifier)) {
      return;
    }
    const methodName = (member.property as Identifier).name;
    if (methodName !== "push" && methodName !== "unshift") {
      return;
    }
    if (argumentTypes.length === 0) {
      return;
    }
    const identifier = member.object as Identifier;
    const usageOffset = nodeStartOffset(identifier);
    const symbol = this.resolve(identifier.name, scope, usageOffset);
    if (!symbol || !(symbol.type instanceof ArrayType)) {
      return;
    }
    const element = symbol.type.elementType;
    const elementIsUnknown = isUnknownType(element) || (element instanceof BuiltinType && element.name === "unknown");
    if (!elementIsUnknown) {
      return;
    }
    const firstArgument = argumentTypes[0]!;
    const elementType = this.widenForArrayElement(call.args[0] instanceof SpreadExpression
      ? spreadArgumentElementType(firstArgument)
      : firstArgument);
    if (isUnknownType(elementType) || (elementType instanceof BuiltinType && elementType.name === "unknown")) {
      return;
    }
    const evolved = arrayType(elementType);
    symbol.type = evolved;
    symbol.valueType = typeToString(evolved);
  }

  /** Widen a literal value type to its underlying primitive for array element inference. */
  private widenForArrayElement(type: AnalysisType): AnalysisType {
    if (type instanceof LiteralType) {
      if (type.base === "string") {
        return builtinType("string");
      }
      if (type.base === "boolean") {
        return builtinType("boolean");
      }
      return builtinType("number");
    }
    return type;
  }

  private readonly callableDeclarations = new WeakMap<Scope, Map<string, AnalysisSymbol>>();

  private createFunctionLikeExpressionScope(
    parentScope: Scope,
    node: Node,
    parameters: FunctionParameter[],
    expectedFunctionType?: FunctionType
  ): Scope {
    const existingScope = this.bound.scopeByNode.get(node);
    const functionScope = existingScope ?? new Scope(
      node,
      new Map<string, AnalysisSymbol>(),
      [],
      parentScope
    );
    functionScope.parent = parentScope;
    let declarations = this.callableDeclarations.get(functionScope);
    if (!declarations) {
      declarations = new Map(functionScope.symbols);
      this.callableDeclarations.set(functionScope, declarations);
    }
    functionScope.symbols.clear();
    for (const [name, declaration] of declarations) {
      functionScope.symbols.set(name, declaration);
    }
    if (!existingScope) {
      parentScope.children.push(functionScope);
      this.bound.scopeByNode.set(node, functionScope);
    }
    const receiverInfo = this.receiverLambdas.get(node);
    const expectedParameters: FunctionTypeParameter[] = expectedFunctionType
      ? expectedFunctionType.parameters
      : [];
    const receiverParameter = receiverInfo
      ? expectedParameters.find((parameter) => parameter.receiver === true)
      : undefined;
    if (receiverInfo && receiverParameter) {
      this.declareReceiverLambdaSymbols(functionScope, node, parameters, receiverInfo, declarations);
    }
    const receiver = parameters[0];
    if (receiver?.thisParameter) {
      const type = this.resolveTypeAnnotation(receiver.typeAnnotation, functionScope) ?? UNKNOWN_TYPE;
      this.defineBindingParameterSymbols(functionScope, receiver.name, type);
    }
    const valueParameters = this.contextualValueParameters(node, parameters, expectedFunctionType);
    const expectedValueParameters = expectedParameters.filter((parameter) => parameter.receiver !== true);
    for (let index = 0; index < valueParameters.length; index += 1) {
      const parameter = valueParameters[index]!;
      const expectedParameterType = index < expectedValueParameters.length
        ? expectedValueParameters[index]?.type
        : undefined;
      const parameterType =
        this.resolveTypeAnnotation(parameter.typeAnnotation, functionScope) ??
        expectedParameterType ??
        (parameter.defaultValue ? this.visitExpression(parameter.defaultValue, functionScope) : UNKNOWN_TYPE);
      this.validateRestParameterType(parameter, parameterType);
      this.visitBindingExpressions(parameter.name, functionScope);
      this.defineBindingParameterSymbols(functionScope, parameter.name, parameterType);
    }
    return functionScope;
  }

  private contextualValueParameters(
    node: Node,
    parameters: FunctionParameter[],
    expectedFunctionType?: FunctionType
  ): FunctionParameter[] {
    const receiverInfo = this.receiverLambdas.get(node);
    const valueParameters = receiverInfo?.implicitReceiverAlias || parameters[0]?.thisParameter ? parameters.slice(1) : parameters;
    if (
      !(node instanceof ArrowFunctionExpression)
      || !expectedFunctionType
      || !this.hasImplicitBraceLambdaParameter(node)
    ) {
      return valueParameters;
    }
    const expectsValueParameter = expectedFunctionType.parameters.some((parameter) => parameter.receiver !== true);
    return expectsValueParameter ? valueParameters : [];
  }

  private declareReceiverLambdaSymbols(
    scope: Scope,
    node: Node,
    parameters: FunctionParameter[],
    info: ReceiverLambdaInfo,
    declarations: ReadonlyMap<string, AnalysisSymbol>
  ): void {
    const receiverType = this.expandTypeAliases(this.normalizeLooseNamedType(info.receiverType));
    const receiverName = receiverType instanceof NamedType
      ? receiverType.name
      : receiverType instanceof ArrayType
        ? "Array"
        : typeToString(receiverType);
    const receiverNames = this.extensionReceiverNames(receiverType);
    const members = receiverType instanceof NamedType
      ? this.resolveNamedTypeMembers(receiverType as NamedType)
      : null;
    if (members) {
      for (const [name, type] of members) {
        // The binder has already recorded block locals. An implicit receiver
        // supplies fallback names only when the block has no such declaration.
        if (declarations.has(name) || name === "constructor") continue;
        const member = this.findClassMember(receiverName, name);
        if (member) {
          const declaration = member.member;
          if ((declaration instanceof ClassMethodMember || declaration instanceof ClassFieldMember) && declaration.isStatic) continue;
          if (!this.canAccessClassMember(scope, member.declaringClassName, classMemberAccess(name, declaration.accessModifier))) continue;
        }
        const extensionReceiver = this.extensionMethodsByReceiver.get(receiverName)?.has(name) === true
          ? receiverName
          : undefined;
        scope.symbols.set(name, new AnalysisSymbol(
          name,
          type instanceof FunctionType ? "method" : "variable",
          node,
          -1,
          undefined,
          true,
          undefined,
          extensionReceiver,
          type,
          typeToString(type)
        ));
      }
    }
    const declaredExtensionNames = new Set<string>();
    for (const extensionReceiverName of receiverNames) {
      const extensionMethods = this.extensionMethodsByReceiver.get(extensionReceiverName);
      if (extensionMethods) {
        for (const [name, type] of extensionMethods) {
          if (declarations.has(name) || declaredExtensionNames.has(name)) continue;
          declaredExtensionNames.add(name);
          scope.symbols.set(name, new AnalysisSymbol(name, "method", node, -1, undefined, true, undefined, extensionReceiverName, type, typeToString(type)));
        }
      }
      const extensionProperties = this.extensionPropertiesByReceiver.get(extensionReceiverName);
      if (extensionProperties) {
        for (const [name, property] of extensionProperties) {
          if (declarations.has(name) || declaredExtensionNames.has(name)) continue;
          declaredExtensionNames.add(name);
          const type = this.specializeExtensionPropertyType(receiverType, extensionReceiverName, property);
          scope.symbols.set(name, new AnalysisSymbol(name, "variable", property.declaration.name, -1, this.isReadonlyExtension(property.declaration), true, undefined, extensionReceiverName, type, typeToString(type)));
        }
      }
    }
    for (const [name, methods] of this.genericReceiverExtensionMethods) {
      const method = methods[0];
      if (!method || scope.symbols.has(name)) continue;
      const type = this.substituteTypeParameter(
        method.type,
        method.receiverTypeParameter,
        receiverType
      );
      scope.symbols.set(name, new AnalysisSymbol(name, "method", node, -1, undefined, true, undefined, method.receiverTypeParameter, type, typeToString(type)));
    }
    const receiverSymbol: AnalysisSymbol = new AnalysisSymbol("this", "variable", node, -1, undefined, undefined, undefined, undefined, receiverType, typeToString(receiverType));
    scope.symbols.set("this", receiverSymbol);
    scope.symbols.set(`this@${info.label}`, new AnalysisSymbol(
      `this@${info.label}`,
      receiverSymbol.kind,
      receiverSymbol.node,
      receiverSymbol.declaredOffset,
      receiverSymbol.isReadonly,
      receiverSymbol.implicitReceiver,
      receiverSymbol.implicitReceiverClassName,
      receiverSymbol.implicitReceiverExtensionReceiver,
      receiverSymbol.type,
      receiverSymbol.valueType
    ));
    if (info.implicitReceiverAlias && parameters[0]?.name instanceof Identifier) {
      const identifier = parameters[0]!.name as Identifier;
      scope.symbols.set(identifier.name, new AnalysisSymbol(identifier.name, "parameter", identifier, -1, undefined, undefined, undefined, undefined, receiverType, typeToString(receiverType)));
    }
  }

  private validateRestParameterType(parameter: FunctionParameter, parameterType: AnalysisType): void {
    if (parameter.rest !== true || this.isValidRestParameterType(parameterType)) {
      return;
    }
    this.issues.push({
      message: `Rest parameter '${bindingNameText(parameter.name)}' must have an array type`,
      node: parameter.typeAnnotation ?? parameter.name
    });
  }

  private isValidRestParameterType(parameterType: AnalysisType): boolean {
    if (
      isUnknownType(parameterType) ||
      parameterType instanceof ArrayType ||
      parameterType instanceof TupleType
    ) {
      return true;
    }
    if (parameterType instanceof NamedType && parameterType.name === "Array" && namedTypeArgument(parameterType, 0)) {
      return true;
    }
    if (parameterType instanceof NamedType) {
      const constraint = this.activeTypeParameterConstraint(parameterType.name);
      return constraint ? this.isValidRestParameterType(constraint) : false;
    }
    return false;
  }

  private isIntEnumLikeType(type: AnalysisType): boolean {
    if (isIntType(type)) {
      return true;
    }
    return type instanceof NamedType && this.enumUnderlyingValueTypeName(type.name) === "int";
  }

  /**
   * Computes the most specific common supertype of two types for type
   * unification (for example, when inferring the element type of an array
   * literal). When neither type is assignable to the other but both belong to
   * the numeric tower, the common supertype is `numeric`. Otherwise, when the
   * types are genuinely incompatible (for example `int` and `string`), it falls
   * back to `any` so the resulting array stays usable.
   */
  private commonSupertype(a: AnalysisType, b: AnalysisType): AnalysisType {
    if (
      (a instanceof BuiltinType && a.name === "any") ||
      (b instanceof BuiltinType && b.name === "any")
    ) {
      return builtinType("any");
    }
    if (this.isTypeAssignable(a, b)) {
      return b;
    }
    if (this.isTypeAssignable(b, a)) {
      return a;
    }
    if (isNumericFamilyType(a) && isNumericFamilyType(b)) {
      return builtinType("numeric");
    }
    return builtinType("any");
  }

  private contextualLiteralType(
    literal: AnalysisType,
    expectedType?: AnalysisType,
    visited?: Set<AnalysisType>
  ): AnalysisType | null {
    if (!expectedType || expectedType instanceof BuiltinType || !(literal instanceof LiteralType)) {
      return null;
    }
    const expandedExpectedType = this.expandTypeAliases(this.normalizeLooseNamedType(expectedType));
    if (expandedExpectedType instanceof LiteralType && this.isTypeAssignable(literal, expandedExpectedType)) {
      return expandedExpectedType;
    }
    if (expandedExpectedType instanceof UnionType) {
      const seen = visited ?? new Set<AnalysisType>();
      if (seen.has(expectedType)) return null;
      seen.add(expectedType);
      for (const member of expandedExpectedType.types) {
        const contextualMember = this.contextualLiteralType(literal, member, seen);
        if (contextualMember) return contextualMember;
      }
      return null;
    }
    return null;
  }


  private inferArrayLiteralType(
    arrayLiteral: ArrayLiteral,
    scope: Scope,
    expectedType?: AnalysisType
  ): AnalysisType {
    if (expectedType instanceof TupleType) {
      return tupleType(arrayLiteral.elements.map((element, index): AnalysisType =>
        this.visitExpression(element, scope, expectedType.elements[index])
      ));
    }

    let inferredElementType: AnalysisType | undefined;
    const expectedElementType = this.expectedArrayElementType(expectedType);
    const expectedElementNeedsInference = expectedElementType !== undefined
      && this.typeContainsActiveTypeParameterReference(expectedElementType);
    const preservesUnresolvedExpectedElement = expectedElementType instanceof NamedType
      && this.typeContainsUnresolvedNamedReference(expectedElementType, scope, new Set<string>());
    const actualElementTypes: AnalysisType[] = [];
    let hasExpectedElementMismatch = false;

    for (const element of arrayLiteral.elements) {
      if (element instanceof ArrayHole) {
        this.expressionTypes.set(element, builtinType("undefined"));
      }
      const visitedType = element instanceof ArrayHole
        ? builtinType("undefined")
        : this.visitExpression(element, scope, expectedElementType);
      const currentType = element instanceof SpreadExpression
        ? spreadArgumentElementType(visitedType)
        : visitedType;
      actualElementTypes.push(currentType);
      if (expectedElementType && !expectedElementNeedsInference && this.isTypeAssignable(currentType, expectedElementType)) {
        inferredElementType = expectedElementType;
        continue;
      }
      if (expectedElementType instanceof TupleType) {
        hasExpectedElementMismatch = true;
      }
      if (!inferredElementType) {
        inferredElementType = currentType;
        continue;
      }

      inferredElementType = preservesUnresolvedExpectedElement
        ? combineTypes([inferredElementType, currentType])
        : this.commonSupertype(inferredElementType, currentType);
    }

    if (hasExpectedElementMismatch) {
      return tupleType(actualElementTypes);
    }
    return arrayType(inferredElementType ?? expectedElementType ?? UNKNOWN_TYPE);
  }

  private inferObjectLiteralType(
    objectLiteral: ObjectLiteral,
    scope: Scope,
    expectedType?: AnalysisType
  ): AnalysisType {
    const expectedProperties = this.expectedObjectProperties(expectedType);
    if (!this.diagnosticsOnly && expectedProperties) {
      this.contextualObjectLiteralProperties.set(objectLiteral, new Map(expectedProperties));
    }
    if (objectLiteral.properties.length === 0) {
      return objectType();
    }

    const allowsAdditionalProperties = this.expectedObjectLiteralAllowsAdditionalProperties(expectedType);
    const canReportUnknownProperties = this.canReportUnknownObjectLiteralProperties(expectedType);
    const properties = new Map<string, AnalysisType>();
    let receiverProperties: Map<string, AnalysisType> | undefined;
    for (const property of objectLiteral.properties) {
      if (property instanceof ObjectSpreadProperty) {
        const spreadType = this.visitExpression((property as ObjectSpreadProperty).argument, scope);
        const spreadProperties = this.objectSpreadProperties(spreadType);
        if (spreadProperties) {
          for (const [name, type] of spreadProperties) {
            properties.set(name, type);
            receiverProperties?.set(name, type);
          }
        } else {
          this.issues.push({
            message: `Spread types may only be created from object types; got '${typeToString(spreadType)}'`,
            node: property
          });
        }
        continue;
      }

      const objectProperty = property as ObjectProperty;
      const keyType = objectProperty.computed ? this.visitExpression(objectProperty.key, scope) : undefined;
      const propertyName = this.staticObjectPropertyName(objectProperty, keyType, scope);
      if (!this.diagnosticsOnly && propertyName && expectedType) {
        const resolution = this.findJsxPropsMemberResolution(expectedType, propertyName);
        if (resolution) {
          const ownerTypeNames = new Map(
            this.contextualObjectLiteralPropertyOwnerTypeNames.get(objectLiteral) ?? []
          );
          ownerTypeNames.set(propertyName, resolution.ownerTypeName);
          this.contextualObjectLiteralPropertyOwnerTypeNames.set(objectLiteral, ownerTypeNames);
        }
      }
      let propertyScope = scope;
      if (objectProperty.value instanceof FunctionExpression) {
        if (objectProperty.accessorKind) {
          this.validateAccessorArity(objectProperty.accessorKind, propertyName ?? "[computed]", objectProperty.key, objectProperty.value.parameters);
        }
        // Methods run after construction. Seed the receiver with later fields
        // without visiting their initializers twice or changing spread order.
        if (!expectedType && !receiverProperties) {
          receiverProperties = new Map(properties);
          for (const field of objectLiteral.properties) {
            if (!(field instanceof ObjectProperty)) continue;
            const key = this.staticObjectPropertyName(field, undefined, scope);
            if (key !== undefined && !receiverProperties.has(key)) {
              receiverProperties.set(key, this.inferLooseInitializerType(field.value) ?? UNKNOWN_TYPE);
            }
          }
        }
        const receiver = expectedType ?? objectTypeWithProperties(receiverProperties!);
        const symbol = new AnalysisSymbol("this", "variable", objectProperty, -1, undefined, undefined, undefined, undefined, receiver, typeToString(receiver));
        propertyScope = new Scope(objectProperty, new Map([["this", symbol]]), [], scope);
      }
      let propertyType = this.visitExpression(
        objectProperty.value,
        propertyScope,
        propertyName && expectedProperties ? propertyTypeFrom(expectedProperties, propertyName) : undefined
      );
      if (objectProperty.accessorKind && propertyType instanceof FunctionType) {
        if (objectProperty.accessorKind === "get") {
          propertyType = propertyType.returnType;
        } else {
          // A paired accessor exposes the getter's type for reads in either declaration order.
          if (propertyName && properties.has(propertyName)) continue;
          propertyType = propertyType.parameters[0]?.type ?? UNKNOWN_TYPE;
        }
      }
      if (propertyName) {
        if (
          expectedProperties
          && canReportUnknownProperties
          && propertyTypeFrom(expectedProperties, propertyName) === undefined
          && !allowsAdditionalProperties
        ) {
          this.issues.push({
            message: `Object literal property '${propertyName}' does not exist in type '${typeToString(expectedType!)}'`,
            node: objectProperty.key
          });
        }
        properties.set(propertyName, propertyType);
        receiverProperties?.set(propertyName, propertyType);
      }
    }
    return objectTypeWithProperties(properties);
  }

  private objectSpreadProperties(source: AnalysisType): ReadonlyMap<string, AnalysisType> | undefined {
    const type = this.expandTypeAliases(source);
    if (type instanceof ObjectType) return type.properties;
    if (type instanceof NamedType) return this.resolveNamedTypeMembers(type) ?? new Map();
    if (isUnknownType(type) || (type instanceof BuiltinType && (type.name === "any" || type.name === "object"))) {
      return new Map();
    }
    if (!(type instanceof UnionType)) return undefined;

    const alternatives: ReadonlyMap<string, AnalysisType>[] = [];
    const names = new Set<string>();
    for (const member of type.types) {
      const properties = this.objectSpreadProperties(member);
      if (!properties) return undefined;
      alternatives.push(properties);
      for (const name of properties.keys()) names.add(normalizePropertyName(name));
    }
    const result = new Map<string, AnalysisType>();
    for (const name of names) {
      result.set(name, combineTypes(alternatives.map((properties) =>
        propertyTypeFrom(properties, name) ?? builtinType("undefined")
      )));
    }
    return result;
  }

  private staticObjectPropertyName(property: ObjectProperty, keyType?: AnalysisType, scope?: Scope): string | undefined {
    if (property.computed) {
      if (scope && property.key instanceof Identifier) {
        const symbol = this.resolve(property.key.name, scope, nodeStartOffset(property.key));
        if (symbol?.constantKey !== undefined) return symbol.constantKey;
      }
      const key = this.computedPropertyType(property.key, keyType ?? UNKNOWN_TYPE);
      return key instanceof LiteralType ? String(key.value) : undefined;
    }
    if (property.key instanceof Identifier) {
      return (property.key as Identifier).name;
    }
    if (property.key instanceof StringLiteral) {
      return (property.key as StringLiteral).value;
    }
    if (property.key instanceof IntLiteral) {
      return String((property.key as IntLiteral | FloatLiteral).value);
    }
    if (property.key instanceof FloatLiteral) {
      return String((property.key as IntLiteral | FloatLiteral).value);
    }
    return undefined;
  }

  private expectedArrayElementType(expectedType: AnalysisType | undefined): AnalysisType | undefined {
    if (!expectedType || isUnknownType(expectedType)) {
      return undefined;
    }
    if (expectedType instanceof NamedType && this.isActiveTypeParameter(expectedType.name)) {
      const constraint = this.activeTypeParameterConstraint(expectedType.name);
      if (constraint && !isSameType(constraint, expectedType)) {
        return this.expectedArrayElementType(constraint);
      }
    }
    if (expectedType instanceof UnionType) {
      const contextualType = this.contextualArrayLiteralExpectedType(expectedType);
      return contextualType ? this.expectedArrayElementType(contextualType) : undefined;
    }
    if (expectedType instanceof ArrayType) {
      return expectedType.elementType;
    }
    if (
      expectedType instanceof NamedType &&
      (expectedType.name === "Array" || expectedType.name === "ReadonlyArray")
    ) {
      return namedTypeArgument(expectedType, 0) ?? undefined;
    }
    if (expectedType instanceof RangeType) {
      return expectedType.elementType;
    }
    return undefined;
  }

  isInterfaceOnly(name: string): boolean {
    return this.interfaceStatementsByName.has(name) && !this.classStatementsByName.has(name);
  }

  // Use instantiated property types where a string-based declaration lookup
  // loses mapped keys or the common members of a union.
  completionMembers(type: AnalysisType): {
    properties: ReadonlyMap<string, AnalysisType>;
    isUnion: boolean;
    branches: ReadonlyArray<ReadonlyMap<string, AnalysisType>>;
    alias: TypeAliasStatement | undefined;
  } | undefined {
    const alias = type instanceof NamedType ? this.typeAliasForResolution(this.normalizeLooseNamedTypeReference(type.name)) : undefined;
    if (type instanceof NamedType && !alias) {
      return undefined;
    }
    if (!(type instanceof NamedType || type instanceof UnionType || type instanceof IntersectionType)) return undefined;
    const expanded = this.expandTypeAliases(type);
    const branches: ReadonlyMap<string, AnalysisType>[] = [];
    const properties = this.completionProperties(expanded, branches);
    return properties ? { properties, isUnion: expanded instanceof UnionType, branches, alias } : undefined;
  }

  private completionProperties(
    type: AnalysisType,
    branches?: ReadonlyMap<string, AnalysisType>[]
  ): ReadonlyMap<string, AnalysisType> | undefined {
    if (type instanceof UnionType) {
      let common: Map<string, AnalysisType> | undefined;
      for (const branch of type.types) {
        if (isNullishType(branch)) continue;
        const properties = this.completionProperties(branch);
        if (!properties) return undefined;
        branches?.push(properties);
        if (!common) common = new Map(properties);
        else {
          for (const name of common.keys()) {
            if (!properties.has(name)) common.delete(name);
          }
        }
      }
      return common;
    }
    if (type instanceof IntersectionType) {
      const members = new Map<string, AnalysisType>();
      for (const branch of type.types) {
        const properties = this.completionProperties(branch);
        branches?.push(properties ?? new Map());
        if (!properties) continue;
        for (const [name, value] of properties) {
          const previous = members.get(name);
          // A wider union in a later intersection cannot remove an
          // earlier literal constraint on the same property.
          if (previous && value instanceof UnionType && value.types.some((part) => isSameType(part, previous))) continue;
          members.set(name, value);
        }
      }
      return members;
    }
    if (type instanceof NamedType) {
      const properties = this.resolveNamedTypeMembers(type);
      return properties ? this.publicInstanceProperties(type, properties) : undefined;
    }
    return type instanceof ObjectType ? type.properties : undefined;
  }

  private expectedObjectProperties(
    expectedType: AnalysisType | undefined
  ): Map<string, AnalysisType> | undefined {
    if (!expectedType || isUnknownType(expectedType)) {
      return undefined;
    }
    const contextualExpectedType = this.contextualObjectLiteralExpectedType(expectedType);
    if (!contextualExpectedType || isUnknownType(contextualExpectedType)) {
      return undefined;
    }
    if (contextualExpectedType instanceof ObjectType) {
      return new Map((contextualExpectedType as ObjectType).properties);
    }
    if (contextualExpectedType instanceof NamedType) {
      return this.resolveNamedTypeMembers(contextualExpectedType) ?? undefined;
    }
    if (contextualExpectedType instanceof IntersectionType) {
      let merged: Map<string, AnalysisType> | undefined;
      for (const member of contextualExpectedType.types) {
        const memberProperties = this.expectedObjectProperties(member);
        if (!memberProperties) {
          continue;
        }
        if (!merged) {
          merged = new Map(memberProperties);
          continue;
        }
        for (const [name, type] of memberProperties) {
          const existing = merged.get(name);
          merged.set(name, existing ? intersectionType([existing, type]) : type);
        }
      }
      return merged;
    }
    if (contextualExpectedType instanceof UnionType) {
      const memberPropertyMaps: Map<string, AnalysisType>[] = [];
      for (const member of contextualExpectedType.types) {
        const properties = this.expectedObjectProperties(member);
        if (properties !== undefined) memberPropertyMaps.push(properties);
      }
      if (memberPropertyMaps.length === 0) {
        return undefined;
      }
      const combined = new Map<string, AnalysisType[]>();
      for (const properties of memberPropertyMaps) {
        for (const [name, type] of properties) {
          const existing = combined.get(name);
          if (existing) {
            existing.push(type);
          } else {
            combined.set(name, [type]);
          }
        }
      }
      const merged = new Map<string, AnalysisType>();
      for (const [name, types] of combined) {
        merged.set(name, types.length === 1 ? types[0]! : unionType(types));
      }
      return merged;
    }
    return undefined;
  }

  private expectedObjectLiteralAllowsAdditionalProperties(expectedType: AnalysisType | undefined): boolean {
    if (!expectedType || isUnknownType(expectedType)) {
      return true;
    }
    const contextualExpectedType = this.contextualObjectLiteralExpectedType(expectedType);
    if (!contextualExpectedType || isUnknownType(contextualExpectedType)) {
      return true;
    }
    return this.typeAllowsAdditionalObjectProperties(contextualExpectedType);
  }

  private canReportUnknownObjectLiteralProperties(expectedType: AnalysisType | undefined): boolean {
    if (!expectedType || isUnknownType(expectedType)) {
      return false;
    }
    const contextualExpectedType = this.contextualObjectLiteralExpectedType(expectedType);
    if (!contextualExpectedType || isUnknownType(contextualExpectedType)) {
      return false;
    }
    return this.typeHasCompleteKnownObjectShape(contextualExpectedType);
  }

  private typeHasCompleteKnownObjectShape(type: AnalysisType): boolean {
    if (isUnknownType(type)) {
      return false;
    }
    if (type instanceof ObjectType) {
      const properties = (type as ObjectType).properties;
      return propertyEntries(properties).length > 0 && !this.objectPropertiesHaveDynamicKeys(properties);
    }
    if (type instanceof BuiltinType) {
      return false;
    }
    if (type instanceof NamedType) {
      const normalized = this.normalizeLooseNamedType(type);
      if (normalized !== type) {
        return this.typeHasCompleteKnownObjectShape(normalized);
      }
      return this.namedTypeHasCompleteKnownObjectShape(type, new Set<string>());
    }
    if (type instanceof IntersectionType || type instanceof UnionType) {
      return type.types.every((member) => this.typeHasCompleteKnownObjectShape(member));
    }
    return false;
  }

  private namedTypeHasCompleteKnownObjectShape(
    type: NamedType,
    visited: Set<string>
  ): boolean {
    const visitKey = typeToString(type);
    if (visited.has(visitKey)) {
      return true;
    }
    visited.add(visitKey);

    const interfaceStatement = this.interfaceStatementsByName.get(type.name);
    if (interfaceStatement) {
      const substitutions = this.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
      for (const parentType of interfaceStatement.extendsTypes ?? []) {
        const resolvedParent = this.substituteTypeParameters(
          this.typeFromTypeNameLoose(parentType.name),
          substitutions
        );
        if (!(resolvedParent instanceof NamedType)) {
          continue;
        }
        if (!this.namedTypeHasCompleteKnownObjectShape(resolvedParent, visited)) {
          return false;
        }
      }
      return true;
    }

    const classStatement = this.classStatementsByName.get(type.name);
    if (classStatement) {
      const substitutions = this.typeParameterSubstitutions(classStatement.typeParameters, type);
      if (classStatement.extendsType) {
        const resolvedParent = this.substituteTypeParameters(
          this.baseType(classStatement.extendsType),
          substitutions
        );
        if (resolvedParent instanceof NamedType && !this.namedTypeHasCompleteKnownObjectShape(resolvedParent, visited)) {
          return false;
        }
      }
      for (const implementedType of classStatement.implementsTypes ?? []) {
        const resolvedInterface = this.substituteTypeParameters(
          this.typeFromTypeNameLoose(implementedType.name),
          substitutions
        );
        if (resolvedInterface instanceof NamedType && !this.namedTypeHasCompleteKnownObjectShape(resolvedInterface, visited)) {
          return false;
        }
      }
      return true;
    }

    return false;
  }

  private typeAllowsAdditionalObjectProperties(type: AnalysisType): boolean {
    if (isUnknownType(type)) {
      return true;
    }
    if (type instanceof BuiltinType) {
      return type.name === "any" || type.name === "unknown" || type.name === "object";
    }
    if (type instanceof ObjectType) {
      const properties = (type as ObjectType).properties;
      return propertyEntries(properties).length === 0 || this.objectPropertiesHaveDynamicKeys(properties);
    }
    if (type instanceof NamedType) {
      if (this.objectTypeTextHasDynamicProperties(type.name)) {
        return true;
      }
      const normalized = this.normalizeLooseNamedType(type);
      if (normalized !== type) return this.typeAllowsAdditionalObjectProperties(normalized);
      const members = this.resolveNamedTypeMembers(type);
      return members?.has("[string]") === true;
    }
    if (type instanceof IntersectionType || type instanceof UnionType) {
      return type.types.some((member) => this.typeAllowsAdditionalObjectProperties(member));
    }
    return false;
  }

  private objectTypeTextHasDynamicProperties(typeName: string): boolean {
    const trimmed = stripEnclosingTypeParens(typeName);
    if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
      return false;
    }
    const body = trimmed.slice(1, -1).trim();
    if (body.length === 0) {
      return false;
    }
    return splitTopLevelDelimitedTypeText(body, new Set([",", ";"])).some((part) => {
      const member = part.trim();
      return member.startsWith("[") || member.startsWith("readonly [");
    });
  }

  private objectPropertiesHaveDynamicKeys(
    properties: Record<string, AnalysisType> | ReadonlyMap<string, AnalysisType>
  ): boolean {
    return propertyEntries(properties).some(([propertyName]) => {
      const trimmed = propertyName.trim();
      return trimmed.startsWith("[") || trimmed.startsWith("readonly [");
    });
  }

  private propagateIteratorType(
    iterator: ForStatement["iterator"],
    iteratorType: AnalysisType,
    scope: Scope
  ): void {
    if (!iterator || isUnknownType(iteratorType)) {
      return;
    }

    if (iterator instanceof Identifier) {
      this.updateResolvedSymbolType(
        scope,
        iterator as Identifier,
        iteratorType
      );
      return;
    }

    if (!(iterator instanceof VarStatement)) {
      return;
    }

    const varStatement = iterator as VarStatement;
    if (varStatement.declarations && varStatement.declarations.length > 0) {
      for (const declaration of varStatement.declarations) {
        this.updateBindingSymbolTypes(scope, declaration.name, iteratorType);
      }
      return;
    }

    this.updateBindingSymbolTypes(scope, varStatement.name, iteratorType);
  }

  private collectNamespaceStatements(statements: readonly Statement[], nameSet?: Set<string>): void {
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
          const existing = this.namespaceStatementsByName.get(name);
          if (!existing) {
            this.namespaceStatementsByName.set(name, namespaceStatement);
          } else {
            this.namespaceStatementsByName.set(name, new NamespaceStatement(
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
   * Recursively collects all declarations nested inside namespace bodies from
   * the given statement list. Used to make types declared inside namespaces
   * (e.g. `interface Moment` inside `namespace moment`) available for member
   * resolution when referenced as plain named types.
   */
  private collectNestedNamespaceDeclarations(statements: readonly Statement[]): Statement[] {
    return declarationIndexForStatements(statements).nestedNamespaceDeclarations;
  }

  private collectFunctionStatements(statements: readonly Statement[]): void {
    for (const functionStatement of declarationIndexForStatements(statements).functions) {
      if (!functionStatement.receiverType) {
        this.functionStatementsByName.set(functionStatement.name.name, functionStatement);
      }
    }
  }

  private collectClassStatements(
    statements: readonly Statement[],
    nameSet?: Set<string>,
    namespacePrefix = ""
  ): void {
    const localClassesByName = new Map<string, ClassStatement>();
    const directlyExportedNames = new Set<string>();
    const qualifiedNameFor = (name: string): string => namespacePrefix
      ? `${namespacePrefix}.${name}`
      : name;
    for (const statement of statements) {
      const candidate = statement instanceof ExportStatement
        ? (statement as ExportStatement).declaration
        : statement;
      if (!candidate) {
        if (statement instanceof ExportStatement) {
          for (const specifier of (statement as ExportStatement).specifiers ?? []) {
            const localName = specifier.local?.name ?? specifier.exported.name;
            const aliasedClass = localClassesByName.get(localName);
            if (!aliasedClass) {
              continue;
            }
            const qualifiedAlias = qualifiedNameFor(specifier.exported.name);
            nameSet?.add(qualifiedAlias);
            this.classStatementsByName.set(qualifiedAlias, aliasedClass);
            directlyExportedNames.add(qualifiedAlias);
          }
        }
        continue;
      }
      if (candidate instanceof NamespaceStatement) {
        const namespaceStatement = candidate as NamespaceStatement;
        const namespaceName = namespaceStatement.names?.[0]?.name;
        this.collectClassStatements(
          namespaceStatement.body.body,
          nameSet,
          namespaceName
            ? namespacePrefix
              ? `${namespacePrefix}.${namespaceName}`
              : namespaceName
            : namespacePrefix
        );
        continue;
      }
      if (!(candidate instanceof ClassStatement)) {
        continue;
      }
      const classStatement = candidate as ClassStatement;
      const qualifiedName = qualifiedNameFor(classStatement.name.name);
      const exportSpecifiers = statement instanceof ExportStatement
        ? (statement as ExportStatement).specifiers ?? []
        : [];
      const directlyExportsOwnName = statement instanceof ExportStatement && exportSpecifiers.length === 0;
      localClassesByName.set(classStatement.name.name, classStatement);
      nameSet?.add(qualifiedName);
      if (directlyExportsOwnName || !directlyExportedNames.has(qualifiedName)) {
        this.classStatementsByName.set(qualifiedName, classStatement);
      }
      if (directlyExportsOwnName) {
        directlyExportedNames.add(qualifiedName);
      }
      for (const specifier of exportSpecifiers) {
        const localName = specifier.local?.name ?? specifier.exported.name;
        if (localName !== classStatement.name.name) {
          continue;
        }
        const qualifiedAlias = qualifiedNameFor(specifier.exported.name);
        nameSet?.add(qualifiedAlias);
        this.classStatementsByName.set(qualifiedAlias, classStatement);
        directlyExportedNames.add(qualifiedAlias);
      }
    }
  }


  private collectImportedBindingNames(program: Program, allowUnresolvedExtensions: boolean): void {
    for (const statement of program.body) {
      if (!(statement instanceof ImportStatement)) continue;
      const importStatement = statement as ImportStatement;
      if (importStatement.defaultImport) {
        this.importedBindingNames.set(importStatement.defaultImport.name, importStatement.defaultImport.name);
      }
      if (importStatement.namespaceImport) {
        this.importedBindingNames.set(importStatement.namespaceImport.name, importStatement.namespaceImport.name);
      }
      for (const specifier of importStatement.specifiers) {
        const name = (specifier.local ?? specifier.imported).name;
        this.importedBindingNames.set(name, specifier.imported.name);
        // A named import can use a different local spelling in annotations.
        // Share the resolved declaration so arity and member lookup follow it.
        const importedOrigin = this.importedSymbols.get(name)?.declarationOrigin;
        if (importedOrigin && name !== importedOrigin.exportedName) {
          const origin = importedOrigin.statement;
          const nominal = origin instanceof ExportStatement ? origin.declaration : origin;
          if (nominal instanceof ClassStatement) this.classStatementsByName.set(name, nominal);
          if (nominal instanceof InterfaceStatement) {
            // The local spelling is private to this module. Keep its declaration
            // on exported signatures so callers can check their arguments.
            this.interfaceStatementsByName.set(name, nominal);
            this.privateModuleInterfaces.set(name, nominal);
          }
          if (nominal instanceof EnumStatement) this.enumStatementsByName.set(name, nominal);
        }
        if (allowUnresolvedExtensions && !statement.typeOnly && !specifier.typeOnly &&
            !this.invalidImportedBindings.has(name) && isUnknownType(this.bound.rootScope.symbols.get(name)?.type)) {
          this.unresolvedExtensionPropertyImports.add(name);
        }
      }
    }
  }

  private collectExtensionProperties(statements: readonly Statement[], fallbackScope: Scope): void {
    for (const statement of declarationIndexForStatements(statements).vars) {
      if (!statement.receiverType) continue;
      const receiverType = statement.receiverType;
      const typeParameterNames = typeParameterNameList(statement.typeParameters ?? []);
      this.withTypeParameters(typeParameterNames, () => {
        const extensionScope = this.scopeFor(statement, fallbackScope);
        const propertyType = this.resolveTypeAnnotation(statement.typeAnnotation, extensionScope)
          ?? this.inferExternalExtensionPropertyType(statement.initializer);
        const propertyName = bindingIdentifiers(statement.name)[0]?.name;
        if (!propertyName) return;
        this.setExtensionProperty(
          statement,
          receiverType,
          statement.receiverTypeArguments,
          propertyName,
          propertyType,
          typeParameterNames
        );
      }, this.typeParameterConstraintMap(statement.typeParameters ?? [], fallbackScope));
    }
  }

  private setExtensionProperty(
    declaration: VarStatement,
    receiverType: Identifier,
    receiverTypeArguments: Identifier[] | undefined,
    propertyName: string,
    propertyType: AnalysisType,
    typeParameterNames: string[]
  ): void {
    const properties = this.extensionPropertiesByReceiver.get(receiverType.name) ?? new Map<string, ExtensionPropertyInfo>();
    const info: ExtensionPropertyInfo = {
      type: propertyType,
      declaration,
      typeParameterNames
    };
    if (receiverTypeArguments && receiverTypeArguments.length > 0) {
      info.receiverTypeArguments = receiverTypeArguments;
    }
    properties.set(propertyName, info);
    this.extensionPropertiesByReceiver.set(receiverType.name, properties);
  }

  private inferExternalExtensionPropertyType(initializer: Expr | undefined): AnalysisType {
    if (!initializer) {
      return UNKNOWN_TYPE;
    }
    if (initializer instanceof CallExpression) {
      const call = initializer as CallExpression;
      if (call.callee instanceof Identifier) {
        return this.typeFromTypeNameLoose((call.callee as Identifier).name);
      }
    }
    return UNKNOWN_TYPE;
  }

  private extensionReceiverNames(objectType: AnalysisType): string[] {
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
      const cachedReceiverNames = this.extensionReceiverNamesByNamedType.get(objectType.name);
      if (cachedReceiverNames) {
        for (const name of cachedReceiverNames) addReceiverName(name);
      } else {
        this.collectExtensionReceiverNamesForNamedType(objectType.name, receiverNames, new Set<string>());
        this.extensionReceiverNamesByNamedType.set(objectType.name, [...receiverNames]);
      }
    } else if (objectType instanceof UnionType) {
      for (const member of objectType.types) {
        if (!isNullishType(member)) {
          for (const name of this.extensionReceiverNames(member)) addReceiverName(name);
        }
      }
    } else if (objectType instanceof ArrayType || objectType instanceof TupleType) {
      addReceiverName("Array");
    }
    return receiverNames;
  }

  private collectExtensionReceiverNamesForNamedType(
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

    const classStatement = this.classStatementsByName.get(normalizedTypeName);
    if (classStatement) {
      if (classStatement.extendsType) {
        this.collectExtensionReceiverNamesForNamedType(classStatement.extendsType.name, receiverNames, visited);
      }
      for (const implementedType of classStatement.implementsTypes ?? []) {
        this.collectExtensionReceiverNamesForNamedType(implementedType.name, receiverNames, visited);
      }
    }

    const interfaceStatement = this.interfaceStatementsByName.get(normalizedTypeName);
    if (!interfaceStatement) {
      return;
    }
    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      this.collectExtensionReceiverNamesForNamedType(parentType.name, receiverNames, visited);
    }
  }

  private shadowsInheritedExtension(objectType: AnalysisType, receiver: string, name: string): boolean {
    const type = removeNullishFromType(objectType);
    return type instanceof NamedType && type.name !== receiver &&
      this.resolveNamedTypeMembers(type, name)?.has(name) === true;
  }

  private resolveExtensionPropertyType(
    objectType: AnalysisType,
    propertyName: string,
    expression?: MemberExpression
  ): AnalysisType | null {
    if (this.extensionPropertiesByReceiver.size === 0) return null;
    const receiverNames = this.extensionReceiverNames(objectType);
    for (const receiverName of receiverNames) {
      const properties = this.extensionPropertiesByReceiver.get(receiverName);
      if (!properties) continue;
      const property = properties.get(propertyName);
      if (property) {
        if (this.shadowsInheritedExtension(objectType, receiverName, propertyName)) return null;
        if (expression) {
          this.extensionPropertyResolutions.set(expression, new ExtensionPropertyResolution(
            expression,
            property.declaration,
            this.extensionReceiverTypeArguments(objectType, receiverName)
          ));
        }
        return this.specializeExtensionPropertyType(objectType, receiverName, property);
      }
    }
    return null;
  }

  private specializeExtensionPropertyType(
    objectType: AnalysisType,
    receiverName: string,
    property: ExtensionPropertyInfo
  ): AnalysisType {
    if (property.typeParameterNames.length === 0 || !property.receiverTypeArguments) {
      return property.type;
    }
    const receiverTypeArguments = this.extensionReceiverTypeArguments(objectType, receiverName);
    if (receiverTypeArguments.length === 0) {
      return property.type;
    }

    const localTypeParameterNames = new Set(property.typeParameterNames);
    const substitutions = new Map<string, AnalysisType>();
    for (let index = 0; index < property.receiverTypeArguments.length; index += 1) {
      const receiverArgument = property.receiverTypeArguments[index];
      if (!receiverArgument || !localTypeParameterNames.has(receiverArgument.name)) {
        continue;
      }
      substitutions.set(receiverArgument.name, receiverTypeArguments[index] ?? namedType(receiverArgument.name));
    }
    return substitutions.size > 0
      ? this.substituteTypeParameters(property.type, substitutions)
      : property.type;
  }

  private extensionReceiverTypeArguments(objectType: AnalysisType, receiverName: string): AnalysisType[] {
    if (objectType instanceof ArrayType && receiverName === "Array") {
      return [objectType.elementType];
    }
    if (objectType instanceof TupleType && receiverName === "Array") {
      if (objectType.elements.length === 0) {
        return [UNKNOWN_TYPE];
      }
      return [objectType.elements.length === 1 ? objectType.elements[0]! : combineTypes(objectType.elements)];
    }
    if (objectType instanceof NamedType && objectType.name === receiverName) {
      return objectType.typeArguments ?? [];
    }
    return [];
  }


  private resolveExtensionMemberType(objectType: AnalysisType, memberName: string): AnalysisType | null {
    const propertyType = this.resolveExtensionPropertyType(objectType, memberName);
    if (propertyType) {
      return propertyType;
    }
    if (this.extensionMethodsByReceiver.size === 0) return null;
    const receiverNames = this.extensionReceiverNames(objectType);
    for (const receiverName of receiverNames) {
      const methodType = this.extensionMethodsByReceiver.get(receiverName)?.get(memberName);
      if (methodType && !this.shadowsInheritedExtension(objectType, receiverName, memberName)) return methodType;
    }
    return null;
  }

  private resolveGenericReceiverExtensionMemberType(objectType: AnalysisType, memberName: string): AnalysisType | null {
    const method = this.genericReceiverExtensionMethods.get(memberName)?.[0];
    return method
      ? this.substituteTypeParameter(method.type, method.receiverTypeParameter, objectType)
      : null;
  }

  private collectExtensionMethods(
    statements: readonly Statement[] | Program,
    useImportedSymbolTypes = false
  ): void {
    const body = "body" in statements ? statements.body : statements;
    const extensions = declarationIndexForStatements(body).functions.filter(
      (extension) => !!extension.receiverType && !extension.operator
    );
    const extensionCountsByName = new Map<string, number>();
    for (const extension of extensions) {
      extensionCountsByName.set(
        extension.name.name,
        (extensionCountsByName.get(extension.name.name) ?? 0) + 1
      );
    }
    for (const extension of extensions) {
      const receiverType = extension.receiverType!;
      const methods = this.extensionMethodsByReceiver.get(receiverType.name) ?? new Map<string, AnalysisType>();
      const importedType = useImportedSymbolTypes && extensionCountsByName.get(extension.name.name) === 1
        ? this.bound.rootScope.symbols.get(extension.name.name)?.type
        : undefined;
      const methodType = importedType instanceof FunctionType
        ? importedType
        : functionType(
            extension.parameters.filter((parameter) => parameter.thisParameter !== true).map((parameter) => new FunctionTypeParameter(
              bindingNameText(parameter.name),
              this.typeFromAnnotationLoose(parameter.typeAnnotation) ?? UNKNOWN_TYPE,
              undefined,
              parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
              parameter.rest === true
            )),
            this.typeFromAnnotationLoose(extension.returnType, receiverType.name) ?? UNKNOWN_TYPE,
            extension.typeParameters ? typeParameterNameList(extension.typeParameters) : undefined
          );
      methods.set(extension.name.name, methodType);
      this.extensionMethodsByReceiver.set(receiverType.name, methods);
      if ((extension.typeParameters ?? []).some((parameter) => parameter.name.name === receiverType.name)) {
        const genericMethods = this.genericReceiverExtensionMethods.get(extension.name.name) ?? [];
        genericMethods.push({ receiverTypeParameter: receiverType.name, type: methodType, declaration: extension });
        this.genericReceiverExtensionMethods.set(extension.name.name, genericMethods);
      }
    }
  }


  private collectExtensionOperators(statements: readonly Statement[] | Program): void {
    const body = "body" in statements ? statements.body : statements;
    for (const extension of declarationIndexForStatements(body).functions) {
      if (!extension.receiverType || !extension.operator) {
        continue;
      }
      const receiverName = extension.receiverType.name;
      const existing = this.extensionOperatorsByReceiver.get(receiverName);
      if (existing) {
        existing.push(extension);
        continue;
      }
      this.extensionOperatorsByReceiver.set(receiverName, [extension]);
    }
  }


  private collectEnumStatements(statements: readonly Statement[], nameSet?: Set<string>): void {
    for (const enumStatement of declarationIndexForStatements(statements).enums) {
      nameSet?.add(enumStatement.name.name);
      this.enumStatementsByName.set(enumStatement.name.name, enumStatement);
    }
  }

  private collectInterfaceStatements(
    statements: readonly Statement[],
    nameSet?: Set<string>,
    namespacePrefix = ""
  ): void {
    for (const statement of statements) {
      const candidate = statement instanceof ExportStatement
        ? (statement as ExportStatement).declaration
        : statement;
      if (!candidate) {
        continue;
      }
      if (candidate instanceof NamespaceStatement) {
        const namespaceStatement = candidate as NamespaceStatement;
        const namespaceName = namespaceStatement.names?.[0]?.name;
        this.collectInterfaceStatements(
          namespaceStatement.body.body,
          nameSet,
          namespaceName
            ? namespacePrefix
              ? `${namespacePrefix}.${namespaceName}`
              : namespaceName
            : namespacePrefix
        );
        continue;
      }
      if (!(candidate instanceof InterfaceStatement)) {
        continue;
      }
      const interfaceStatement = candidate as InterfaceStatement;
      for (const member of interfaceStatement.members) {
        this.interfaceMemberOwnerTypeParameters.set(member, interfaceStatement.typeParameters ?? []);
      }
      const qualifiedName = namespacePrefix
        ? `${namespacePrefix}.${interfaceStatement.name.name}`
        : interfaceStatement.name.name;
      nameSet?.add(qualifiedName);
      const existing = this.interfaceStatementsByName.get(qualifiedName);
      if (!existing) {
        this.interfaceStatementsByName.set(qualifiedName, interfaceStatement);
        continue;
      }
      const merged = new InterfaceStatement(
        existing.name,
        [...existing.members, ...interfaceStatement.members],
        existing.declared,
        existing.typeParameters,
        existing.extendsTypes,
        existing.annotations,
        existing.jsName
      );
      const existingTypeParameters = existing.typeParameters;
      const incomingTypeParameters = interfaceStatement.typeParameters;
      const mergedTypeParameters =
        existingTypeParameters && existingTypeParameters.length > 0
          ? existingTypeParameters
          : incomingTypeParameters && incomingTypeParameters.length > 0
            ? incomingTypeParameters
            : existingTypeParameters ?? incomingTypeParameters;
      if (mergedTypeParameters) {
        merged.typeParameters = mergedTypeParameters;
      }
      const mergedExtendsTypes = [
        ...(existing.extendsTypes ?? []),
        ...(interfaceStatement.extendsTypes ?? [])
      ];
      if (mergedExtendsTypes.length > 0) {
        merged.extendsTypes = mergedExtendsTypes;
      }
      this.interfaceStatementsByName.set(qualifiedName, merged);
    }
  }

  private collectTypeAliasStatements(statements: readonly Statement[], nameSet?: Set<string>): void {
    for (const typeAliasStatement of declarationIndexForStatements(statements).typeAliases) {
      nameSet?.add(typeAliasStatement.name.name);
      if (nameSet === this.nonExternalNamedTypeNames) {
        this.nonExternalTypeAliasStatementsByName.set(typeAliasStatement.name.name, typeAliasStatement);
      }
      this.typeAliasStatementsByName.set(typeAliasStatement.name.name, typeAliasStatement);
    }

    const pending: Array<{ statement: Statement; namespacePrefix: string }> = statements.map((statement) => ({
      statement,
      namespacePrefix: ""
    }));
    for (let index = 0; index < pending.length; index += 1) {
      const { statement, namespacePrefix } = pending[index]!;
      const exportStatement = statement instanceof ExportStatement ? statement as ExportStatement : null;
      const declaration = exportStatement?.declaration ?? statement;
      if (declaration instanceof NamespaceStatement) {
        const namespaceName = declaration.names?.[0]?.name;
        const nestedPrefix = namespaceName
          ? namespacePrefix
            ? `${namespacePrefix}.${namespaceName}`
            : namespaceName
          : namespacePrefix;
        pending.push(...declaration.body.body.map((nestedStatement) => ({
          statement: nestedStatement,
          namespacePrefix: nestedPrefix
        })));
      }
      if (declaration instanceof TypeAliasStatement) {
        const qualifiedName = namespacePrefix
          ? `${namespacePrefix}.${declaration.name.name}`
          : declaration.name.name;
        nameSet?.add(qualifiedName);
        if (nameSet === this.nonExternalNamedTypeNames) {
          this.nonExternalTypeAliasStatementsByName.set(qualifiedName, declaration);
        }
        this.typeAliasStatementsByName.set(qualifiedName, declaration);
      }
      for (const specifier of exportStatement?.specifiers ?? []) {
        const localName = specifier.local?.name ?? specifier.exported.name;
        const aliasedType = declaration instanceof TypeAliasStatement && localName === declaration.name.name
          ? declaration
          : this.typeAliasStatementsByName.get(localName);
        if (!aliasedType) {
          continue;
        }
        const exportedName = namespacePrefix
          ? `${namespacePrefix}.${specifier.exported.name}`
          : specifier.exported.name;
        nameSet?.add(exportedName);
        if (nameSet === this.nonExternalNamedTypeNames) {
          this.nonExternalTypeAliasStatementsByName.set(exportedName, aliasedType);
        }
        this.typeAliasStatementsByName.set(exportedName, aliasedType);
      }
    }
  }

  private collectVarStatements(
    statements: readonly Statement[],
    _nameSet?: Set<string>,
    namespacePrefix = ""
  ): void {
    for (const statement of statements) {
      const candidate = statement instanceof ExportStatement
        ? (statement as ExportStatement).declaration
        : statement;
      if (!candidate) {
        continue;
      }
      if (candidate instanceof NamespaceStatement) {
        const namespaceStatement = candidate as NamespaceStatement;
        const namespaceName = namespaceStatement.names?.[0]?.name;
        this.collectVarStatements(
          namespaceStatement.body.body,
          _nameSet,
          namespaceName
            ? namespacePrefix
              ? `${namespacePrefix}.${namespaceName}`
              : namespaceName
            : namespacePrefix
        );
        continue;
      }
      if (!(candidate instanceof VarStatement) || (candidate as VarStatement).receiverType) {
        continue;
      }
      const varStatement = candidate as VarStatement;
      const variableName = bindingIdentifiers(varStatement.name)[0]?.name;
      if (!variableName) {
        continue;
      }
      const qualifiedName = namespacePrefix
        ? `${namespacePrefix}.${variableName}`
        : variableName;
      this.varStatementsByName.set(qualifiedName, varStatement);
    }
  }

  private removeRuntimeDeclarationsShadowedByImports(program: Program): void {
    for (const statement of program.body) {
      if (!(statement instanceof ImportStatement)) {
        continue;
      }
      const importStatement = statement as ImportStatement;
      const importedNames = importStatement.specifiers.map((specifier) =>
        (specifier.local ?? specifier.imported).name
      );
      if (importStatement.defaultImport) {
        importedNames.push(importStatement.defaultImport.name);
      }
      if (importStatement.namespaceImport) {
        importedNames.push(importStatement.namespaceImport.name);
      }
      for (const name of importedNames) {
        this.classStatementsByName.delete(name);
        this.enumStatementsByName.delete(name);
        this.interfaceStatementsByName.delete(name);
        this.typeAliasStatementsByName.delete(name);
        this.varStatementsByName.delete(name);
        this.namedTypeMembersCache.delete(name);
      }
    }
  }

  private resolveOptionalAccessType(type: AnalysisType, optional: boolean): AnalysisType {
    if (!optional || isUnknownType(type) || (type instanceof BuiltinType && type.name === "any")) {
      return type;
    }
    if (type instanceof UnionType && type.types.some((member) =>
      this.isBuiltinTypeNamed(member, "undefined")
    )) {
      return type;
    }
    return unionType([type, builtinType("undefined")]);
  }

  private validateNullableMemberAccess(member: MemberExpression, objectType: AnalysisType): void {
    if (!this.validateTypes) {
      return;
    }
    if (
      member.nonNullAsserted === true ||
      isOptionalChain(member) ||
      !hasNullishUnionMember(objectType)
    ) {
      return;
    }
    const objectLastToken = member.object.groupCloseToken ?? member.object.lastToken;
    const propertyFirstToken = member.property.firstToken;
    const range =
      objectLastToken && propertyFirstToken
        ? {
            start: {
              line: objectLastToken.range.end.line,
              character: objectLastToken.range.end.column
            },
            end: {
              line: objectLastToken.range.end.line,
              character: Math.min(propertyFirstToken.range.start.column, objectLastToken.range.end.column + 1)
            }
          }
        : null;
    this.issues.push({
      message: "Object is possibly 'null' or 'undefined'. Use optional access '?.' or a non-null assertion '!'",
      node: member.property,
      ...(range ? { range } : {})
    });
  }

  private validateKnownMemberAccess(member: MemberExpression, objectType: AnalysisType, scope: Scope): void {
    if (!this.validateTypes) {
      return;
    }
    if (member.computed || !(member.property instanceof Identifier)) {
      return;
    }

    const propertyName = (member.property as Identifier).name;
    const resolvedObjectType = this.resolveConstrainedNamedExpressionType(member.object, objectType) ?? objectType;
    if (isUnknownType(resolvedObjectType) || (resolvedObjectType instanceof BuiltinType && resolvedObjectType.name === "unknown")) {
      if (this.unresolvedUnknownExpressions.has(member.object)) {
        return;
      }
      if (member.object instanceof Identifier) {
        const baseIdentifier = member.object as Identifier;
        const usageOffset = nodeStartOffset(baseIdentifier);
        const symbol = this.resolve(baseIdentifier.name, scope, usageOffset);
        if (!symbol || !this.bound.explicitlyUnknownIdentifiers.has(symbol.node)) {
          return;
        }
      }
      this.issues.push({
        message: `Property '${propertyName}' does not exist on type 'unknown'`,
        node: member.property
      });
      return;
    }

    if (this.reportNonStaticClassMemberAccess(member, propertyName, scope)) {
      return;
    }

    if (propertyName === "constructor" && resolvedObjectType instanceof NamedType) {
      return;
    }

    if (
      this.resolveExtensionMemberType(resolvedObjectType, propertyName) ||
      this.resolveGenericReceiverExtensionMemberType(resolvedObjectType, propertyName)
    ) {
      return;
    }

    if (this.enumValueMemberAccessType(member, resolvedObjectType) !== null) {
      this.issues.push({
        message: `Property '${propertyName}' does not exist on type '${resolvedObjectType instanceof NamedType ? resolvedObjectType.name : typeToString(resolvedObjectType)}'`,
        node: member.property
      });
      return;
    }

    if (
      resolvedObjectType instanceof UnionType &&
      this.resolveKnownMemberType(member, resolvedObjectType) === null
    ) {
      this.issues.push({
        message: `Property '${propertyName}' does not exist on type '${typeToString(resolvedObjectType)}'`,
        node: member.property
      });
      return;
    }

    const knownMembers = resolvedObjectType instanceof ObjectType
      ? resolvedObjectType.properties
      : this.membersForType(resolvedObjectType, propertyName);
    if (!knownMembers) {
      return;
    }
    if (knownMembers.has(propertyName)) {
      this.validateMemberVisibility(member, resolvedObjectType, propertyName, scope);
      if (
        resolvedObjectType instanceof NamedType &&
        this.isSetterOnlyMember(resolvedObjectType.name, propertyName) &&
        !this.pureWriteTargetNodes.has(member)
      ) {
        this.issues.push({
          message: `Property '${propertyName}' on type '${resolvedObjectType.name}' has no getter`,
          node: member.property
        });
      }
      return;
    }

    if (this.memberTypeFromObjectType(resolvedObjectType, propertyName) !== null ||
        this.domObjectMemberType(resolvedObjectType, propertyName) !== null ||
        this.unresolvedExtensionPropertyImports.has(propertyName)) {
      return;
    }

    const displayType = resolvedObjectType instanceof NamedType ? resolvedObjectType.name : typeToString(resolvedObjectType);
    this.issues.push({
      message: `Property '${propertyName}' does not exist on type '${displayType}'`,
      node: member.property
    });
  }

  private memberSymbolHasUnresolvedAnnotatedType(symbol: AnalysisSymbol): boolean {
    const annotationIncludesUnknown = (annotation: { name: string } | undefined): boolean =>
      annotation !== undefined && /(^|[^A-Za-z0-9_$])unknown([^A-Za-z0-9_$]|$)/.test(annotation.name);
    const annotationIsUnresolved = (annotation: { name: string } | undefined): boolean =>
      annotation !== undefined && !annotationIncludesUnknown(annotation);

    for (const classStatement of new Set(this.classStatementsByName.values())) {
      for (const member of classStatement.members) {
        if (member instanceof ClassFieldMember && member.name === symbol.node) {
          return annotationIsUnresolved(member.typeAnnotation);
        }
        if (member instanceof ClassMethodMember && member.name === symbol.node) {
          return annotationIsUnresolved(member.returnType);
        }
      }
      for (const parameter of classStatement.primaryConstructorParameters ?? []) {
        if (bindingIdentifiers(parameter.name).some((identifier) => identifier === symbol.node)) {
          return annotationIsUnresolved(parameter.typeAnnotation);
        }
      }
    }

    for (const interfaceStatement of this.interfaceStatementsByName.values()) {
      for (const member of interfaceStatement.members) {
        if (member instanceof InterfacePropertyMember && member.name === symbol.node) {
          return annotationIsUnresolved(member.typeAnnotation);
        }
        if (member instanceof InterfaceMethodMember && member.name === symbol.node) {
          return annotationIsUnresolved(member.returnType);
        }
      }
    }
    return false;
  }

  private reportNonStaticClassMemberAccess(
    member: MemberExpression,
    propertyName: string,
    scope: Scope
  ): boolean {
    if (propertyName === "constructor") {
      return false;
    }
    if (!(member.object instanceof Identifier)) {
      return false;
    }
    const object = member.object as Identifier;
    const symbol = this.resolve(object.name, scope, nodeStartOffset(object));
    if (symbol?.kind !== "class") {
      return false;
    }
    const className = symbol.type instanceof NamedType && this.classStatementsByName.has(symbol.type.name)
      ? symbol.type.name
      : this.classStatementsByName.has(object.name)
        ? object.name
        : null;
    if (!className) {
      return false;
    }
    const classMember = this.findClassMember(className, propertyName, new Set(), true)?.member;
    if (!classMember || (
      (classMember instanceof ClassFieldMember || classMember instanceof ClassMethodMember) &&
      classMember.isStatic === true
    )) {
      return false;
    }
    this.issues.push({
      message: `Member '${propertyName}' is not static and cannot be accessed on class '${className}'`,
      node: member.property
    });
    return true;
  }

  private resolveConstrainedNamedExpressionType(
    expression: Expr | null,
    type: AnalysisType | null | undefined
  ): AnalysisType | null {
    if (!type) {
      return null;
    }
    if (type instanceof UnionType) {
      const union = type as UnionType;
      const resolvedTypes: AnalysisType[] = union.types.map((member: AnalysisType): AnalysisType =>
        this.resolveConstrainedNamedExpressionType(expression, member) ?? member
      );
      return unionType(resolvedTypes);
    }
    if (!(type instanceof NamedType)) {
      return null;
    }
    const constrainedCall = expression ? this.constraintSourceCallExpression(expression) : null;
    const calleeType = constrainedCall && !this.knownNamedTypeExists(type.name)
      ? this.expressionTypes.get(constrainedCall.callee)
      : undefined;
    let constrained = this.constraintForNamedTypeParameter(calleeType, type.name)
      ?? this.activeTypeParameterConstraint(type.name);
    if (!(constrained instanceof NamedType)) {
      return constrained;
    }
    const seen = new Set([type.name]);
    while (constrained instanceof NamedType) {
      if (seen.has(constrained.name)) {
        return null;
      }
      seen.add(constrained.name);
      const constraint = this.activeTypeParameterConstraint(constrained.name);
      if (!constraint) {
        break;
      }
      constrained = constraint;
    }
    return constrained;
  }

  private constraintSourceCallExpression(expression: Expr): CallExpression | null {
    switch (expression.kind) {
      case NodeKind.CallExpression:
        return expression as CallExpression;
      case NodeKind.NonNullExpression:
        return this.constraintSourceCallExpression((expression as NonNullExpression).expression);
      case NodeKind.AsExpression:
        return this.constraintSourceCallExpression((expression as AsExpression).expression);
      case NodeKind.SatisfiesExpression:
        return this.constraintSourceCallExpression((expression as SatisfiesExpression).expression);
      default:
        return null;
    }
  }

  private constraintForNamedTypeParameter(
    calleeType: AnalysisType | undefined,
    typeParameterName: string
  ): AnalysisType | null {
    if (!calleeType) {
      return null;
    }
    if (calleeType instanceof FunctionType) {
      return calleeType.typeParameterConstraints?.get(typeParameterName) ?? null;
    }
    if (calleeType instanceof UnionType) {
      for (const member of calleeType.types) {
        if (!(member instanceof FunctionType)) {
          continue;
        }
        const constraint = member.typeParameterConstraints?.get(typeParameterName);
        if (constraint) {
          return constraint;
        }
      }
    }
    return null;
  }

  private validateMemberVisibility(member: MemberExpression, objectType: AnalysisType, propertyName: string, scope: Scope): void {
    if (!(objectType instanceof NamedType)) {
      return;
    }

    const classMember = this.findClassMember(objectType.name, propertyName);
    if (!classMember) {
      return;
    }
    const accessModifier = classMemberAccess(propertyName, classMember.member.accessModifier);
    if (accessModifier === "public") return;
    if (this.canAccessClassMember(scope, classMember.declaringClassName, accessModifier)) return;
    if (accessModifier === "private") {
      this.issues.push({
        message: `Member '${propertyName}' is private and can only be accessed within class '${classMember.declaringClassName}'`,
        node: member.property
      });
      return;
    }

    this.issues.push({
      message: `Member '${propertyName}' is protected and can only be accessed within class '${classMember.declaringClassName}' or its subclasses`,
      node: member.property
    });
  }

  private findClassMember(
    className: string,
    memberName: string,
    visited = new Set<string>(),
    preferStatic = false,
    instanceOnly = false
  ): { member: ClassFieldMember | ClassMethodMember | ClassPrimaryConstructorParameter | FunctionParameter; declaringClassName: string } | null {
    const classStatement = this.classStatementsByName.get(className);
    if (!classStatement || visited.has(className)) {
      return null;
    }
    if (preferStatic) {
      const match = classStatement.members.find(item => item.isStatic && item.name.name === memberName);
      if (match) return { member: match, declaringClassName: className };
    }
    visited.add(className);
    for (const parameter of classStatement.primaryConstructorParameters ?? []) {
      if (bindingNameText(parameter.name) === memberName) {
        return { member: parameter, declaringClassName: className };
      }
    }
    for (const member of classStatement.members) {
      if (member.name.name === memberName && (!instanceOnly || !member.isStatic)) {
        return { member, declaringClassName: className };
      }
      if (member instanceof ClassMethodMember && member.name.name === "constructor") {
        const constructorMember = member as ClassMethodMember;
        let parameterProperty: FunctionParameter | null = null;
        for (const parameter of constructorMember.parameters) {
          if ((parameter.accessModifier !== undefined || parameter.isReadonly === true) && bindingNameText(parameter.name) === memberName) {
            parameterProperty = parameter;
            break;
          }
        }
        if (parameterProperty) {
          return { member: parameterProperty, declaringClassName: className };
        }
      }
    }
    if (!classStatement.extendsType) {
      return null;
    }
    const extendsType = this.baseType(classStatement.extendsType);
    if (!(extendsType instanceof NamedType)) {
      return null;
    }
    return this.findClassMember(extendsType.name, memberName, visited, preferStatic, instanceOnly);
  }

  canAccessClassMember(scope: Scope, owner: string, access: string): boolean {
    if (access !== "private" && access !== "protected") return true;
    const current = this.enclosingClassName(scope);
    return current === owner || (access === "protected" && current !== null && this.isClassDerivedFrom(current, owner));
  }

  private enclosingClassName(scope: Scope): string | null {
    let current: Scope | undefined = scope;
    while (current) {
      if (current.node instanceof ClassStatement) {
        return (current.node as ClassStatement).name.name;
      }
      current = current.parent;
    }
    return null;
  }

  private classNameForMember(member: ClassMethodMember): string | undefined {
    for (const classStatement of this.classStatementsByName.values()) {
      const concreteClass = classStatement as ClassStatement;
      for (const candidate of concreteClass.members) {
        if (candidate === member) return concreteClass.name.name;
      }
    }
    return undefined;
  }

  private isClassDerivedFrom(className: string, baseClassName: string): boolean {
    let current = this.classStatementsByName.get(className);
    const visited = new Set<string>();
    while (current?.extendsType) {
      const extendsType = this.baseType(current.extendsType);
      if (!extendsType || !(extendsType instanceof NamedType) || visited.has(extendsType.name)) {
        return false;
      }
      if (extendsType.name === baseClassName) {
        return true;
      }
      visited.add(extendsType.name);
      current = this.classStatementsByName.get(extendsType.name);
    }
    return false;
  }

  private resolveKnownMemberType(member: MemberExpression, objectType: AnalysisType): AnalysisType | null {
    if (member.computed || !(member.property instanceof Identifier)) {
      return null;
    }

    // Structural object types have no named extension receiver. Expanding
    // a namespace here would visit every unrelated export before lookup.
    if (objectType instanceof ObjectType) {
      const field = this.memberTypeFromProperties(objectType.properties, member.property.name);
      if (field) return this.expandTypeAliases(field);
    }
    const receiver = this.resolveConstrainedNamedExpressionType(member.object, objectType) ?? objectType;
    // Looking up a method on a known interface only requires its declaration.
    // Keep the receiver's named arguments intact until an operation needs
    // their structure (for example, keyof or indexed access).
    const resolvedObjectType = receiver instanceof NamedType &&
        (receiver.interfaceDeclaration || this.interfaceStatementsByName.has(receiver.name)) &&
        !this.typeAliasForResolution(receiver.name)
      ? receiver
      : this.normalizeLooseNamedType(this.expandTypeAliases(receiver));
    if (resolvedObjectType instanceof BuiltinType && resolvedObjectType.name === "any") {
      return resolvedObjectType;
    }
    const memberName = (member.property as Identifier).name;
    if (this.enumValueMemberAccessType(member, resolvedObjectType) !== null) {
      return null;
    }
    const extensionType = this.resolveExtensionPropertyType(resolvedObjectType, memberName, member)
      ?? this.resolveExtensionMemberType(resolvedObjectType, memberName);
    const fallbackExtensionType = (): AnalysisType | null =>
      extensionType ?? this.resolveGenericReceiverExtensionMemberType(resolvedObjectType, memberName)
        ?? (this.unresolvedExtensionPropertyImports.has(memberName) ? UNKNOWN_TYPE : null);
    if (extensionType && !isUnknownType(extensionType)) {
      return extensionType;
    }
    if (resolvedObjectType instanceof UnionType) {
      const unionObjectType = resolvedObjectType as UnionType;
      if (unionObjectType.types.some((type: AnalysisType): boolean => this.isBuiltinTypeNamed(type, "any"))) {
        return builtinType("any");
      }
      const nonNullishMembers = unionObjectType.types
        .filter((type: AnalysisType): boolean => !isNullishType(type));
      const memberTypes = nonNullishMembers
        .map((type: AnalysisType): AnalysisType | null => this.resolveKnownMemberType(member, type))
        .filter((type: AnalysisType | null): type is AnalysisType => type !== null);
      if (memberTypes.length !== nonNullishMembers.length) {
        return null;
      }
      return memberTypes.length === 1 ? memberTypes[0]! : unionType(memberTypes);
    }
    if (resolvedObjectType instanceof IntersectionType) {
      const intersectionObjectType = resolvedObjectType as IntersectionType;
      const memberTypes = intersectionObjectType.types
        .map((type: AnalysisType): AnalysisType | null =>
          this.resolveKnownMemberType(member, this.expandTypeAliases(type))
        )
        .filter((type: AnalysisType | null): type is AnalysisType => type !== null);
      if (memberTypes.length === 0) {
        return null;
      }
      const concreteMemberTypes = memberTypes.filter((type) => !isUnknownType(type));
      const resolvedMemberTypes = concreteMemberTypes.length > 0 ? concreteMemberTypes : memberTypes;
      return resolvedMemberTypes.length === 1 ? resolvedMemberTypes[0]! : unionType(resolvedMemberTypes);
    }
    if (resolvedObjectType instanceof FunctionType && memberName === "call") {
      // The leading TypeScript this parameter is erased from the function
      // signature. Function.prototype.call supplies it as a separate argument.
      return new FunctionType(
        [new FunctionTypeParameter("thisArg", UNKNOWN_TYPE), ...resolvedObjectType.parameters],
        resolvedObjectType.returnType, resolvedObjectType.typeParameters,
        resolvedObjectType.typeParameterConstraints, resolvedObjectType.typeParameterDefaults
      );
    }
    if (resolvedObjectType instanceof ObjectType) {
      return this.memberTypeFromProperties(
        (resolvedObjectType as ObjectType).properties,
        memberName
      ) ?? fallbackExtensionType();
    }
    if (resolvedObjectType instanceof ArrayType) {
      const arrayMembers = this.membersForArrayAlias(resolvedObjectType, memberName);
      if (!arrayMembers) {
        return fallbackExtensionType();
      }
      return this.memberTypeFromProperties(arrayMembers, memberName) ?? fallbackExtensionType();
    }
    if (resolvedObjectType instanceof BuiltinType) {
      const boxedName = boxedInterfaceNameForBuiltin(resolvedObjectType.name);
      if (!boxedName) {
        return fallbackExtensionType();
      }
      const boxedMembers = this.resolveNamedTypeMembers(namedType(boxedName), memberName);
      return boxedMembers
        ? this.memberTypeFromProperties(boxedMembers, memberName) ?? fallbackExtensionType()
        : fallbackExtensionType();
    }
    if (resolvedObjectType instanceof LiteralType) {
      const boxedName = boxedInterfaceNameForBuiltin(resolvedObjectType.base);
      if (!boxedName) {
        return fallbackExtensionType();
      }
      const boxedMembers = this.resolveNamedTypeMembers(namedType(boxedName), memberName);
      return boxedMembers
        ? this.memberTypeFromProperties(boxedMembers, memberName) ?? fallbackExtensionType()
        : fallbackExtensionType();
    }
    if (!(resolvedObjectType instanceof NamedType)) {
      return fallbackExtensionType();
    }

    if (memberName === "constructor") {
      return namedType("Function");
    }

    const classMembers = this.resolveNamedTypeMembers(resolvedObjectType, memberName);
    if (!classMembers) {
      return fallbackExtensionType();
    }
    return this.memberTypeFromProperties(classMembers, memberName) ?? fallbackExtensionType()
      ?? this.domObjectMemberType(resolvedObjectType, memberName);
  }

  // DOM interfaces inherit Object methods without declaring them in extends.
  // Look up a single missing name so prototype members do not enter keyof.
  private domObjectMemberType(type: AnalysisType, name: string): AnalysisType | null {
    if (!(type instanceof NamedType) || this.classStatementsByName.has(type.name)) return null;
    const declaration = type.interfaceDeclaration ?? this.interfaceStatementsByName.get(type.name);
    if (!declaration || !isDomRuntimeNode(declaration)) return null;
    const object = this.interfaceStatementsByName.get("Object");
    if (!object || !isEcmaScriptRuntimeNode(object)) return null;
    return this.resolveNamedTypeMembers(namedType("Object"), name)?.get(name) ?? null;
  }

  private enumValueMemberAccessType(member: MemberExpression, objectType: AnalysisType): AnalysisType | null {
    if (!(objectType instanceof NamedType) || member.computed || !(member.property instanceof Identifier)) {
      return null;
    }
    if (!this.enumStatementsByName.has(objectType.name)) {
      return null;
    }
    const object = member.object;
    if (!(object instanceof Identifier)) {
      return objectType;
    }
    const symbol = this.resolve(
      object.name,
      this.bound.rootScope,
      nodeStartOffset(object)
    );
    if (this.importedBindingNames.has(object.name)) {
      return null;
    }
    return symbol?.kind === "class" ? null : objectType;
  }

  private resolveKnownMemberSymbol(member: MemberExpression, objectType: AnalysisType): AnalysisSymbol | null {
    if (member.computed || !(member.property instanceof Identifier)) {
      return null;
    }

    const resolvedObjectType = this.resolveConstrainedNamedExpressionType(member.object, objectType) ?? objectType;
    const memberName = (member.property as Identifier).name;
    if (
      resolvedObjectType instanceof BuiltinType &&
      (resolvedObjectType.name === "any" || resolvedObjectType.name === "unknown")
    ) {
      return null;
    }
    if (
      resolvedObjectType instanceof ObjectType &&
      propertyTypeFrom((resolvedObjectType as ObjectType).properties, memberName) !== undefined
    ) {
      return null;
    }
    const receiverNames = this.extensionMethodsByReceiver.size > 0 ? this.extensionReceiverNames(resolvedObjectType) : [];
    for (const receiverName of receiverNames) {
      const type = this.extensionMethodsByReceiver.get(receiverName)?.get(memberName);
      if (type && !this.shadowsInheritedExtension(resolvedObjectType, receiverName, memberName)) {
        return new AnalysisSymbol(
          memberName,
          "method",
          member.property,
          -1,
          undefined,
          undefined,
          undefined,
          receiverName,
          type,
          typeToString(type)
        );
      }
    }
    const genericExtensionSymbol = (): AnalysisSymbol | null => {
      const method = this.genericReceiverExtensionMethods.get(memberName)?.[0];
      if (!method) return null;
      const type = this.substituteTypeParameter(
        method.type,
        method.receiverTypeParameter,
        resolvedObjectType
      );
      return new AnalysisSymbol(
        memberName,
        "method",
        method.declaration.name,
        -1,
        undefined,
        undefined,
        undefined,
        method.receiverTypeParameter,
        type,
        typeToString(type)
      );
    };

    if (resolvedObjectType instanceof UnionType) {
      for (const type of resolvedObjectType.types) {
        if (isNullishType(type)) {
          continue;
        }
        const symbol = this.resolveKnownMemberSymbol(member, type);
        if (symbol) {
          return symbol;
        }
      }
      return null;
    }

    if (resolvedObjectType instanceof IntersectionType) {
      for (const type of resolvedObjectType.types) {
        const symbol = this.resolveKnownMemberSymbol(member, type);
        if (symbol) {
          return symbol;
        }
      }
      return null;
    }

    if (!(resolvedObjectType instanceof NamedType)) {
      if (resolvedObjectType instanceof BuiltinType) {
        const boxedName = boxedInterfaceNameForBuiltin(resolvedObjectType.name);
        const symbol = boxedName ? this.findNamedTypeMemberSymbol(boxedName, memberName) : null;
        if (symbol || this.membersForType(resolvedObjectType, memberName)?.has(memberName)) {
          return symbol;
        }
        return genericExtensionSymbol();
      }
      if (resolvedObjectType instanceof LiteralType) {
        const boxedName = boxedInterfaceNameForBuiltin(resolvedObjectType.base);
        const symbol = boxedName ? this.findNamedTypeMemberSymbol(boxedName, memberName) : null;
        if (symbol || this.membersForType(resolvedObjectType, memberName)?.has(memberName)) {
          return symbol;
        }
        return genericExtensionSymbol();
      }
      return genericExtensionSymbol();
    }

    const symbol = this.findNamedTypeMemberSymbol(resolvedObjectType.name, memberName);
    if (symbol?.type && symbol.valueType !== "unknown") return symbol;
    const memberType = this.membersForType(resolvedObjectType, memberName)?.get(memberName);
    if (symbol && memberType && (!symbol.type || symbol.valueType === "unknown")) {
      return new AnalysisSymbol(
        symbol.name,
        symbol.kind,
        symbol.node,
        symbol.declaredOffset,
        symbol.isReadonly,
        symbol.implicitReceiver,
        symbol.implicitReceiverClassName,
        symbol.implicitReceiverExtensionReceiver,
        memberType,
        typeToString(memberType)
      );
    }
    if (symbol || memberType) {
      return symbol;
    }
    return genericExtensionSymbol();
  }

  private findNamedTypeMemberSymbol(typeName: string, memberName: string, visited = new Set<string>()): AnalysisSymbol | null {
    const visitKey = `${typeName}.${memberName}`;
    if (visited.has(visitKey)) {
      return null;
    }
    visited.add(visitKey);

    const enumStatement = this.enumStatementsByName.get(typeName);
    if (enumStatement) {
      const enumScope = this.bound.scopeByNode.get(enumStatement);
      const enumSymbol = enumScope ? enumScope.symbols.get(memberName) : undefined;
      if (enumSymbol) {
        return enumSymbol;
      }
      const member = this.enumMemberNamed(enumStatement, memberName);
      if (member) {
        const enumType = namedType(enumStatement.name.name);
        return new AnalysisSymbol(
          memberName,
          "variable",
          member.name,
          nodeStartOffset(member.name) ?? -1,
          true,
          undefined,
          undefined,
          undefined,
          enumType,
          typeToString(enumType)
        );
      }
    }

    const mergedInterfaceSymbol = this.findInterfaceMemberSymbol(
      this.interfaceStatementsByName.get(typeName),
      memberName,
      visited
    );
    if (mergedInterfaceSymbol) {
      return mergedInterfaceSymbol;
    }

    const classStatement = this.classStatementsByName.get(typeName);
    if (!classStatement) {
      return null;
    }

    const classScope = this.bound.scopeByNode.get(classStatement);
    const classSymbol = classScope ? classScope.symbols.get(memberName) : undefined;
    if (classSymbol) {
      return classSymbol;
    }

    if (classStatement.extendsType) {
      const extendsType = this.baseType(classStatement.extendsType);
      if (extendsType instanceof NamedType) {
        const inheritedClassSymbol = this.findNamedTypeMemberSymbol(extendsType.name, memberName, visited);
        if (inheritedClassSymbol) {
          return inheritedClassSymbol;
        }
      }
    }

    for (const implementedType of this.implementedInterfaceTypesForClass(classStatement)) {
      const implementedSymbol = this.findNamedTypeMemberSymbol(implementedType.name, memberName, visited);
      if (implementedSymbol) {
        return implementedSymbol;
      }
    }

    return null;
  }

  private findInterfaceMemberSymbol(
    interfaceStatement: InterfaceStatement | undefined,
    memberName: string,
    visited: Set<string>
  ): AnalysisSymbol | null {
    if (!interfaceStatement) {
      return null;
    }

    for (const member of interfaceStatement.members) {
      if (member.name.name !== memberName) {
        continue;
      }
      return new AnalysisSymbol(
        memberName,
        member instanceof InterfaceMethodMember ? "method" : "variable",
        member.name,
        nodeStartOffset(member.name) ?? -1
      );
    }

    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      const resolvedParentType = this.typeFromTypeNameLoose(parentType.name);
      if (!(resolvedParentType instanceof NamedType)) {
        continue;
      }
      const inheritedSymbol = this.findNamedTypeMemberSymbol(resolvedParentType.name, memberName, visited);
      if (inheritedSymbol) {
        return inheritedSymbol;
      }
    }

    return null;
  }

  private resolveComputedMemberType(objectType: AnalysisType, propertyType: AnalysisType): AnalysisType {
    const normalizedObjectType = this.normalizeLooseNamedType(this.expandTypeAliases(objectType));
    const normalizedPropertyType = this.normalizeLooseNamedType(this.expandTypeAliases(propertyType));

    if (normalizedObjectType instanceof BuiltinType && normalizedObjectType.name === "any") {
      return normalizedObjectType;
    }
    if (normalizedObjectType instanceof UnionType) {
      const unionObjectType = normalizedObjectType as UnionType;
      if (unionObjectType.types.some((type: AnalysisType): boolean => this.isBuiltinTypeNamed(type, "any"))) {
        return builtinType("any");
      }
      const memberTypes = unionObjectType.types
        .filter((type: AnalysisType): boolean => !isNullishType(type))
        .map((type: AnalysisType): AnalysisType => this.resolveComputedMemberType(type, normalizedPropertyType))
        .filter((type: AnalysisType): boolean => !isUnknownType(type));
      if (memberTypes.length === 0) {
        return UNKNOWN_TYPE;
      }
      return memberTypes.length === 1 ? memberTypes[0]! : unionType(memberTypes);
    }

    if (this.isBuiltinTypeNamed(normalizedObjectType, "string") ||
      normalizedObjectType instanceof LiteralType && normalizedObjectType.base === "string") {
      if (this.isNumberOperatorType(normalizedPropertyType)) return builtinType("string");
    }

    const indexedType = this.indexedAccessType(normalizedObjectType, normalizedPropertyType);
    if (!isUnknownType(indexedType)) {
      return indexedType;
    }

    if (
      normalizedObjectType instanceof RangeType
      && (
        (normalizedPropertyType instanceof BuiltinType && normalizedPropertyType.name === "int")
        || (normalizedPropertyType instanceof BuiltinType && normalizedPropertyType.name === "number")
      )
    ) {
      return normalizedObjectType.elementType;
    }

    if (normalizedObjectType instanceof NamedType) {
      const enumStatement = this.enumStatementsByName.get(normalizedObjectType.name);
      if (!enumStatement) {
        return UNKNOWN_TYPE;
      }
      return this.resolveEnumComputedAccessType(enumStatement, undefined, normalizedPropertyType);
    }
    return UNKNOWN_TYPE;
  }

  private computedPropertyType(property: Expr, fallback: AnalysisType): AnalysisType {
    if (property instanceof CommaExpression && property.expressions.length > 0) {
      return this.computedPropertyType(property.expressions[property.expressions.length - 1]!, fallback);
    }
    switch (property.kind) {
      case NodeKind.IntLiteral:
      case NodeKind.CharacterLiteral:
        return literalType("number", (property as IntLiteral | CharacterLiteral).value);
      case NodeKind.FloatLiteral:
        return literalType("number", (property as FloatLiteral).value);
      case NodeKind.StringLiteral:
        return literalType("string", (property as StringLiteral).value);
      default:
        return fallback;
    }
  }

  private resolveEnumComputedAccessType(
    enumStatement: EnumStatement,
    propertyExpression: Expr | undefined,
    propertyType: AnalysisType
  ): AnalysisType {
    if (propertyExpression instanceof IntLiteral || propertyExpression instanceof CharacterLiteral) {
      return unionType([namedType(enumStatement.name.name), builtinType("undefined")]);
    }
    if (propertyExpression instanceof StringLiteral) {
      const value = (propertyExpression as StringLiteral).value;
      if (enumStatement.members.some((member) => member.name.name === value)) {
        return namedType(enumStatement.name.name);
      }
      if (enumStatement.members.some((member) => this.enumMemberStringValue(member) === value)) {
        return namedType(enumStatement.name.name);
      }
    }
    if (propertyType instanceof NamedType && propertyType.name === enumStatement.name.name) {
      return this.enumUnderlyingValueType(enumStatement);
    }
    if (isIntType(propertyType)) {
      return unionType([namedType(enumStatement.name.name), builtinType("undefined")]);
    }
    if (isStringLikeType(propertyType)) {
      return enumStatement.members.some((member) => this.enumMemberStringValue(member) !== null)
        ? namedType(enumStatement.name.name)
        : builtinType("undefined");
    }
    return UNKNOWN_TYPE;
  }

  private enumUnderlyingValueType(enumStatement: EnumStatement): AnalysisType {
    const uniqueTypes: AnalysisType[] = [];
    for (const member of enumStatement.members) {
      const memberType = this.enumMemberValueType(member);
      if (!memberType) {
        continue;
      }
      if (!uniqueTypes.some((existing) => isSameType(existing, memberType))) {
        uniqueTypes.push(memberType);
      }
    }
    if (uniqueTypes.length === 0) {
      return UNKNOWN_TYPE;
    }
    return uniqueTypes.length === 1 ? uniqueTypes[0]! : unionType(uniqueTypes);
  }

  private enumUnderlyingValueTypeName(enumName: string): "int" | "string" | "mixed" | "unknown" {
    const enumStatement = this.enumStatementsByName.get(enumName);
    if (!enumStatement) {
      return "unknown";
    }
    const underlying = this.enumUnderlyingValueType(enumStatement);
    if (isIntType(underlying)) {
      return "int";
    }
    if (isStringLikeType(underlying)) {
      return "string";
    }
    return underlying instanceof UnionType ? "mixed" : "unknown";
  }

  private enumMemberValueType(member: EnumMember): AnalysisType | null {
    const resolved = this.resolveEnumMemberValueByMember(member);
    if (resolved instanceof ConstantIntEnumResolvedValue || resolved instanceof ComputedIntEnumResolvedValue) {
      return builtinType("int");
    }
    if (resolved instanceof ConstantStringEnumResolvedValue || resolved instanceof ComputedStringEnumResolvedValue) {
      return builtinType("string");
    }
    return null;
  }

  private enumMemberStringValue(member: EnumMember): string | null {
    const resolved = this.resolveEnumMemberValueByMember(member);
    return resolved instanceof ConstantStringEnumResolvedValue ? resolved.value : null;
  }

  private resolveEnumMemberValueByMember(member: EnumMember): EnumResolvedValue {
    const parentEnum = this.enumStatementForMember(member);
    return parentEnum ? this.resolveEnumMemberValue(parentEnum, member) : new InvalidEnumResolvedValue();
  }

  private resolveEnumMemberValue(
    enumStatement: EnumStatement,
    member: EnumMember,
    visiting: Set<EnumMember> = new Set<EnumMember>()
  ): EnumResolvedValue {
    const cached = this.enumMemberResolutionCache.get(member);
    if (cached) {
      return cached;
    }
    if (visiting.has(member)) {
      return new InvalidEnumResolvedValue();
    }
    visiting.add(member);

    let resolved: EnumResolvedValue;
    if (!member.initializer) {
      const index = enumStatement.members.indexOf(member);
      if (index === 0) {
        resolved = new ConstantIntEnumResolvedValue(0);
      } else {
        const previous = enumStatement.members[index - 1];
        const previousValue: EnumResolvedValue = previous
          ? this.resolveEnumMemberValue(enumStatement, previous, visiting)
          : new InvalidEnumResolvedValue();
        resolved = previousValue instanceof ConstantIntEnumResolvedValue
          ? new ConstantIntEnumResolvedValue(previousValue.value + 1)
          : new InvalidEnumResolvedValue();
      }
    } else {
      resolved = this.resolveEnumInitializerValue(enumStatement, member.initializer, visiting);
    }

    visiting.delete(member);
    this.enumMemberResolutionCache.set(member, resolved);
    return resolved;
  }

  private resolveEnumInitializerValue(
    enumStatement: EnumStatement,
    expression: Expr,
    visiting: Set<EnumMember>
  ): EnumResolvedValue {
    switch (expression.kind) {
      case NodeKind.IntLiteral:
        return new ConstantIntEnumResolvedValue((expression as IntLiteral).value);
      case NodeKind.CharacterLiteral:
        return new ConstantIntEnumResolvedValue((expression as CharacterLiteral).value);
      case NodeKind.StringLiteral:
        return new ConstantStringEnumResolvedValue((expression as StringLiteral).value);
      case NodeKind.UnaryExpression: {
        const unary = expression as UnaryExpression;
        const argument = this.resolveEnumInitializerValue(enumStatement, unary.argument, visiting);
        if (!(argument instanceof ConstantIntEnumResolvedValue)) {
          return this.enumComputedValueFromExpression(expression);
        }
        const argumentValue = argument.value;
        switch (unary.operator) {
          case "+":
            return new ConstantIntEnumResolvedValue(+argumentValue);
          case "-":
            return new ConstantIntEnumResolvedValue(-argumentValue);
          case "~":
            return new ConstantIntEnumResolvedValue(-argumentValue - 1);
          default:
            return this.enumComputedValueFromExpression(expression);
        }
      }
      case NodeKind.BinaryExpression: {
        const binary = expression as BinaryExpression;
        const left = this.resolveEnumInitializerValue(enumStatement, binary.left, visiting);
        const right = this.resolveEnumInitializerValue(enumStatement, binary.right, visiting);
        const constant = this.foldConstantEnumBinary(binary.operator, left, right);
        return constant ?? this.enumComputedValueFromExpression(expression);
      }
      case NodeKind.Identifier: {
        const memberRef = this.enumMemberNamed(enumStatement, (expression as Identifier).name);
        return memberRef ? this.resolveEnumMemberValue(enumStatement, memberRef, visiting) : this.enumComputedValueFromExpression(expression);
      }
      case NodeKind.MemberExpression: {
        const memberExpression = expression as MemberExpression;
        if (memberExpression.computed || !(memberExpression.object instanceof Identifier) || !(memberExpression.property instanceof Identifier)) {
          return this.enumComputedValueFromExpression(expression);
        }
        const targetEnum = this.enumStatementsByName.get((memberExpression.object as Identifier).name);
        const targetMember = targetEnum
          ? this.enumMemberNamed(targetEnum, (memberExpression.property as Identifier).name)
          : undefined;
        return targetEnum && targetMember
          ? this.resolveEnumMemberValue(targetEnum, targetMember, visiting)
          : this.enumComputedValueFromExpression(expression);
      }
      default:
        return this.enumComputedValueFromExpression(expression);
    }
  }

  private foldConstantEnumBinary(
    operator: BinaryExpression["operator"],
    left: EnumResolvedValue,
    right: EnumResolvedValue
  ): EnumResolvedValue | null {
    if (!(left instanceof ConstantIntEnumResolvedValue) || !(right instanceof ConstantIntEnumResolvedValue)) {
      return null;
    }
    const leftValue = left.value;
    const rightValue = right.value;
    let value: number;
    switch (operator) {
      case "+":
        value = leftValue + rightValue;
        break;
      case "-":
        value = leftValue - rightValue;
        break;
      case "*":
        value = leftValue * rightValue;
        break;
      case "/":
        value = (leftValue / rightValue) | 0;
        break;
      case "\\":
        value = (leftValue / rightValue) | 0;
        break;
      case "%":
        value = leftValue % rightValue;
        break;
      case "<<":
        value = leftValue << rightValue;
        break;
      case ">>":
        value = leftValue >> rightValue;
        break;
      case ">>>":
        value = leftValue >>> rightValue;
        break;
      case "&":
        value = leftValue & rightValue;
        break;
      case "|":
        value = leftValue | rightValue;
        break;
      case "^":
        value = leftValue ^ rightValue;
        break;
      default:
        return null;
    }
    return Number.isFinite(value)
      ? new ConstantIntEnumResolvedValue(value)
      : new InvalidEnumResolvedValue();
  }

  private enumComputedValueFromExpression(expression: Expr): EnumResolvedValue {
    const initializerType = this.expressionTypes.get(expression) ?? UNKNOWN_TYPE;
    if (isIntType(initializerType)) {
      return new ComputedIntEnumResolvedValue();
    }
    if (isStringLikeType(initializerType)) {
      return new ComputedStringEnumResolvedValue();
    }
    return new InvalidEnumResolvedValue();
  }

  private enumStatementForMember(member: EnumMember): EnumStatement | null {
    for (const enumStatement of this.enumStatementsByName.values()) {
      const concreteEnum = enumStatement as EnumStatement;
      for (const candidate of concreteEnum.members) {
        if (candidate === member) return concreteEnum;
      }
    }
    return null;
  }

  private enumMemberNamed(enumStatement: EnumStatement, name: string): EnumMember | undefined {
    let memberMap = this.enumStatementMemberMapCache.get(enumStatement);
    if (!memberMap) {
      memberMap = new Map<string, EnumMember>();
      for (const member of enumStatement.members) {
        memberMap.set(member.name.name, member);
      }
      this.enumStatementMemberMapCache.set(enumStatement, memberMap);
    }
    return memberMap.get(name);
  }

  private membersForType(type: AnalysisType, memberName?: string): Map<string, AnalysisType> | null {
    if (type instanceof UnionType) {
      const union = type as UnionType;
      const memberMaps: Map<string, AnalysisType>[] = [];
      for (const memberType of union.types) {
        if (isNullishType(memberType)) continue;
        const members = this.membersForType(memberType);
        if (!members) {
          return null;
        }
        memberMaps.push(members);
      }
      const allNames = new Set<string>();
      for (const members of memberMaps) {
        for (const memberName of members.keys()) {
          allNames.add(memberName);
        }
      }
      const merged = new Map<string, AnalysisType>();
      for (const memberName of allNames) {
        const variants: AnalysisType[] = memberMaps.map(
          (members: Map<string, AnalysisType>): AnalysisType =>
            members.get(memberName) ?? builtinType("undefined")
        );
        merged.set(memberName, combineTypes(variants));
      }
      return merged.size > 0 ? merged : null;
    }
    if (type instanceof IntersectionType) {
      const intersection = type as IntersectionType;
      const merged = new Map<string, AnalysisType>();
      for (const memberType of intersection.types) {
        const members = this.membersForType(memberType);
        if (!members) {
          continue;
        }
        for (const memberName of members.keys()) {
          const memberValueType = members.get(memberName)!;
          const existing = merged.get(memberName);
          merged.set(memberName, existing ? combineTypes([existing, memberValueType]) : memberValueType);
        }
      }
      return merged.size > 0 ? merged : null;
    }
    if (type instanceof ObjectType) {
      return new Map((type as ObjectType).properties);
    }
    if (type instanceof ArrayType) {
      return this.membersForArrayAlias(type, memberName);
    }
    if (type instanceof NamedType) {
      return this.resolveNamedTypeMembers(type, memberName);
    }
    if (type instanceof BuiltinType && type.name !== "any" && type.name !== "unknown") {
      const boxedName = boxedInterfaceNameForBuiltin(type.name);
      if (boxedName) {
        return this.resolveNamedTypeMembers(namedType(boxedName), memberName) ?? new Map();
      }
      return new Map();
    }
    return null;
  }

  private membersForArrayAlias(type: ArrayType, memberName?: string): Map<string, AnalysisType> | null {
    if (!this.classStatementsByName.has("Array") && !this.interfaceStatementsByName.has("Array")) {
      return null;
    }
    return this.resolveNamedTypeMembers(namedType("Array", [type.elementType]), memberName);
  }

  /** Returns the declared name of a statement, or null if it has none. */
  private declarationMemberName(statement: Statement): string | null {
    if (statement instanceof FunctionStatement) {
      const name = statement.name;
      if (!name) return null;
      return name.name;
    }
    if (statement instanceof VarStatement) {
      const v = statement as VarStatement;
      const ids: Identifier[] = [];
      if (v.declarations?.length) {
        for (const declaration of v.declarations) ids.push(...bindingIdentifiers(declaration.name));
      } else {
        ids.push(...bindingIdentifiers(v.name));
      }
      return ids.length > 0 ? ids[0]!.name : null;
    }
    if (statement instanceof ClassStatement) return (statement as ClassStatement).name.name;
    if (statement instanceof EnumStatement) return (statement as EnumStatement).name.name;
    if (statement instanceof NamespaceStatement) {
      const names = statement.names;
      if (!names) return null;
      const name = names[0];
      if (!name) return null;
      return name.name;
    }
    if (statement instanceof InterfaceStatement) return (statement as InterfaceStatement).name.name;
    return null;
  }

  /**
   * Derives the type of a named member from an exported declaration when there
   * is no bound scope available (e.g. namespace comes from an external .d.ts).
   * Falls back to UNKNOWN_TYPE for unrecognised patterns.
   */
  private qualifyNamespaceType(type: AnalysisType, namespaceName: string): AnalysisType {
    if (namespaceName !== "Intl") return type;
    if (type instanceof NamedType) {
      if (type.name.startsWith("keyof ")) {
        const operand = this.typeFromTypeNameLoose(type.name.slice("keyof ".length).trim());
        return this.keyofType(this.qualifyNamespaceType(operand, namespaceName));
      }
      const qualifiedName = type.name.includes(".") ? type.name : `${namespaceName}.${type.name}`;
      const resolvedName = this.classStatementsByName.has(qualifiedName) ||
          this.interfaceStatementsByName.has(qualifiedName) ||
          this.enumStatementsByName.has(qualifiedName) ||
          this.typeAliasStatementsByName.has(qualifiedName)
        ? qualifiedName
        : type.name;
      return namedType(
        resolvedName,
        type.typeArguments?.map((argument) => this.qualifyNamespaceType(argument, namespaceName))
      );
    }
    if (type instanceof FunctionType) {
      return functionType(
        type.parameters.map((parameter) => new FunctionTypeParameter(
          parameter.name,
          this.qualifyNamespaceType(parameter.type, namespaceName),
          parameter.receiver || undefined,
          parameter.optional,
          parameter.rest || undefined
        )),
        this.qualifyNamespaceType(type.returnType, namespaceName),
        type.typeParameters,
        this.transformTypeMap(
          type.typeParameterConstraints,
          (constraint) => this.qualifyNamespaceType(constraint, namespaceName)
        ),
        this.transformTypeMap(
          type.typeParameterDefaults,
          (defaultType) => this.qualifyNamespaceType(defaultType, namespaceName)
        ),
        type.assertion
          ? {
              target: type.assertion.target,
              ...(type.assertion.type
                ? { type: this.qualifyNamespaceType(type.assertion.type, namespaceName) }
                : {})
            }
          : undefined,
        type.constTypeParameters
      );
    }
    if (type instanceof ObjectType) {
      return objectTypeWithProperties(
        this.transformTypeMap(
          type.properties,
          (memberType) => this.qualifyNamespaceType(memberType, namespaceName)
        )!,
        type.propertyOwnerTypeNames
      );
    }
    if (type instanceof ArrayType) return arrayType(this.qualifyNamespaceType(type.elementType, namespaceName), type.isReadonly === true);
    if (type instanceof RangeType) return rangeType(this.qualifyNamespaceType(type.elementType, namespaceName));
    if (type instanceof TupleType) return tupleType(type.elements.map((element) => this.qualifyNamespaceType(element, namespaceName)), type.isReadonly === true, type.restIndex);
    if (type instanceof UnionType) return unionType(type.types.map((member) => this.qualifyNamespaceType(member, namespaceName)));
    if (type instanceof IntersectionType) return intersectionType(type.types.map((member) => this.qualifyNamespaceType(member, namespaceName)));
    return type;
  }

  private memberTypeFromExternalDeclaration(
    declaration: Statement,
    memberName: string,
    namespaceName: string = ""
  ): AnalysisType {
    const candidate =
      declaration instanceof ExportStatement
        ? (declaration as ExportStatement).declaration
        : declaration;
    if (!candidate) return UNKNOWN_TYPE;

    if (candidate instanceof FunctionStatement) {
      const fn = candidate as FunctionStatement;
      const typeParameterNames = typeParameterNameList(fn.typeParameters ?? []);
      const availableTypeParameterNames: string[] = [...typeParameterNames];
      const functionMemberType = this.withTypeParametersResult<FunctionType>(typeParameterNames, (): FunctionType => {
        const params = (fn.parameters ?? []).filter((parameter) => parameter.thisParameter !== true).map((p) => {
          const parameterName = p.name instanceof Identifier ? p.name.name : memberName;
          return new FunctionTypeParameter(
            parameterName,
            this.typeFromAnnotationLooseWithTypeParameters(
              p.typeAnnotation,
              availableTypeParameterNames,
              fn.receiverType?.name
            ) ?? UNKNOWN_TYPE,
            undefined,
            p.optional === true || p.defaultValue !== undefined || p.rest === true,
            p.rest === true
          );
        });
        return functionType(
          params,
          this.typeFromAnnotationLooseWithTypeParameters(
            fn.returnType,
            availableTypeParameterNames,
            fn.receiverType?.name
          ) ?? UNKNOWN_TYPE,
          typeParameterNames,
          this.typeParameterConstraintMapLoose(fn.typeParameters ?? [], availableTypeParameterNames),
          this.typeParameterDefaultMapLoose(fn.typeParameters ?? [], availableTypeParameterNames),
          undefined,
          constTypeParameterNameSet(fn.typeParameters ?? [])
        );
      });
      return this.qualifyNamespaceType(functionMemberType, namespaceName);
    }
    if (candidate instanceof VarStatement) {
      const v = candidate as VarStatement;
      const declarator = v.declarations?.[0] ?? v;
      const initializer = declarator.initializer ?? v.initializer;
      const inferred = this.inferLooseInitializerType(initializer) ?? UNKNOWN_TYPE;
      const inferredType = initializer && v.declarationKind === "const"
        ? this.literalArgumentType(initializer, inferred)
        : inferred;
      const type = this.typeFromAnnotationLoose(declarator.typeAnnotation ?? v.typeAnnotation) ?? inferredType;
      return this.qualifyNamespaceType(type, namespaceName);
    }
    if (candidate instanceof ClassStatement) {
      return namedType((candidate as ClassStatement).name.name);
    }
    if (candidate instanceof NamespaceStatement) {
      const ns = candidate as NamespaceStatement;
      const name = ns.names?.[0]?.name;
      return name ? namedType(name) : UNKNOWN_TYPE;
    }
    if (candidate instanceof EnumStatement) {
      return namedType((candidate as EnumStatement).name.name);
    }
    return UNKNOWN_TYPE;
  }

  private inferLooseInitializerType(initializer: Expr | undefined): AnalysisType | null {
    if (!initializer) {
      return null;
    }
    if (initializer instanceof IntLiteral) {
      return initializer.explicitInt === true ? builtinType("int") : builtinType("number");
    }
    if (initializer instanceof CharacterLiteral) {
      return builtinType("int");
    }
    if (initializer instanceof FloatLiteral) {
      return builtinType("number");
    }
    if (initializer instanceof BigIntLiteral) {
      return builtinType("bigint");
    }
    if (initializer instanceof LongLiteral) {
      return builtinType("long");
    }
    if (initializer instanceof StringLiteral) {
      return builtinType("string");
    }
    if (initializer instanceof BooleanLiteral) {
      return builtinType("boolean");
    }
    if (initializer instanceof NullLiteral) {
      return builtinType("null");
    }
    if (initializer instanceof UndefinedLiteral) {
      return builtinType("undefined");
    }
    if (initializer instanceof NewExpression || initializer instanceof CallExpression) {
      const callee = initializer instanceof NewExpression
        ? (initializer as NewExpression).callee
        : (initializer as CallExpression).callee;
      if (callee instanceof Identifier) {
        const className = (callee as Identifier).name;
        if (this.classStatementsByName.has(className)) {
          return namedType(className);
        }
      }
      if (
        initializer instanceof CallExpression &&
        callee instanceof MemberExpression &&
        callee.computed !== true &&
        callee.object instanceof Identifier &&
        callee.property instanceof Identifier
      ) {
        const ownerType = namedType(callee.object.name);
        if (this.classStatementsByName.has(ownerType.name)) {
          const memberType = this.resolveNamedTypeMembers(ownerType)?.get(callee.property.name);
          return memberType ? this.returnTypeUtilityType(memberType) : null;
        }
      }
    }
    return null;
  }

  private scopedInterface(
    name: string,
    node: Node | undefined = this.activeTypeAliasResolutionNodes.at(-1)
  ): InterfaceStatement | undefined {
    const path = node && this.externalDeclarationPath(node);
    const imported = node && getDeclarationNamespaceInterface(node, name);
    return imported ?? (path ? this.externalModuleInterfaces.get(path)?.get(name) : this.privateModuleInterfaces.get(name));
  }

  private namedTypeResolutionKey(type: NamedType): string {
    const label = typeToString(type);
    return type.interfaceDeclaration ? `${this.analysisTypeId(type.interfaceDeclaration)}:${label}` : label;
  }

  private resolveNamedTypeMembers(type: NamedType, memberName?: string): Map<string, AnalysisType> | null {
    const cacheKey = this.namedTypeResolutionKey(type);
    if (this.namedTypeMembersCache.has(cacheKey)) {
      return this.namedTypeMembersCache.get(cacheKey) ?? null;
    }
    if (this.resolvingNamedTypeMembers.has(cacheKey)) {
      return null;
    }

    this.resolvingNamedTypeMembers.add(cacheKey);
    try {
      if (memberName !== undefined && !this.classStatementsByName.has(type.name)
        && (type.interfaceDeclaration !== undefined || this.interfaceStatementsByName.has(type.name))) {
        return this.resolveInterfaceMember(type, cacheKey, memberName);
      }
      const resolved = this.resolveNamedTypeMembersInternal(type, new Set<string>(), undefined, cacheKey);
      this.namedTypeMembersCache.set(cacheKey, resolved);
      return resolved;
    } finally {
      this.resolvingNamedTypeMembers.delete(cacheKey);
    }
  }

  private interfaceLookup(typeKey: string): InterfaceLookup {
    let lookup = this.interfaceMemberQueries.get(typeKey);
    if (!lookup) {
      lookup = { members: new Map(), parents: new Map() };
      this.interfaceMemberQueries.set(typeKey, lookup);
    }
    return lookup;
  }

  private resolveInterfaceMember(type: NamedType, typeKey: string, memberName: string): Map<string, AnalysisType> | null {
    const queries = this.interfaceLookup(typeKey).members;
    const name = normalizePropertyName(memberName);
    const cached = queries.get(name);
    if (cached !== undefined) return cached;
    const resolved = this.resolveNamedTypeMembersInternal(type, new Set<string>(), name, typeKey);
    queries.set(name, resolved);
    return resolved;
  }

  private addResolvedMemberType(
    members: Map<string, AnalysisType>,
    memberName: string,
    memberType: AnalysisType
  ): void {
    memberName = normalizePropertyName(memberName);
    const existing = members.get(memberName);
    if (!existing) {
      members.set(memberName, memberType);
      return;
    }
    if ((existing instanceof FunctionType || existing instanceof UnionType) && memberType instanceof FunctionType) {
      const existingMembers: AnalysisType[] = [];
      if (existing instanceof UnionType) existingMembers.push(...existing.types);
      else existingMembers.push(existing);
      const callableMembers: FunctionType[] = [];
      for (const type of existingMembers) {
        if (type instanceof FunctionType) callableMembers.push(type);
      }
      if (callableMembers.length === existingMembers.length) {
        const mergedMembers: AnalysisType[] = [];
        for (const callableMember of callableMembers) mergedMembers.push(callableMember);
        mergedMembers.push(memberType);
        members.set(memberName, unionType(mergedMembers));
        return;
      }
    }
    if (existing instanceof FunctionType && memberType instanceof FunctionType) {
      members.set(memberName, unionType([existing, memberType]));
      return;
    }
    members.set(memberName, memberType);
  }

  private collectInterfaceMembersInto(
    members: Map<string, AnalysisType>,
    interfaceStatement: InterfaceStatement,
    substitutions: Map<string, AnalysisType>,
    visited: Set<string>,
    preferExistingMembers: boolean,
    declaringTypeName: string,
    contextualThisType: NamedType,
    memberNameFilter?: string,
    lookup?: InterfaceLookup
  ): void {
    // Unqualified names belong to the declaring interface even when
    // polymorphic this comes from a child in another namespace.
    const namespaceSeparator = declaringTypeName.lastIndexOf(".");
    const namespaceName = namespaceSeparator > 0
      ? declaringTypeName.slice(0, namespaceSeparator)
      : "";
    const qualifyMemberType = (memberType: AnalysisType): AnalysisType =>
      namespaceName ? this.qualifyNamespaceType(memberType, namespaceName) : memberType;
    const interfaceTypeParameters = [...substitutions.keys()];
    for (const interfaceMember of interfaceStatement.members) {
      if (interfaceMember instanceof InterfaceMethodMember && interfaceMember.computed) {
        continue;
      }
      if (memberNameFilter !== undefined) {
        const name = normalizePropertyName(interfaceMember.name.name);
        if (name !== memberNameFilter && name !== "[string]" && name !== "[number]") continue;
      }
      if (interfaceMember instanceof InterfacePropertyMember) {
        const rawMemberType = qualifyMemberType(this.typeFromAnnotationLooseWithTypeParameters(
          interfaceMember.typeAnnotation,
          interfaceTypeParameters,
          contextualThisType
        ) ?? UNKNOWN_TYPE);
        const memberType = interfaceMember.optional === true
          ? unionType([rawMemberType, builtinType("undefined")])
          : rawMemberType;
        const resolvedMemberType = this.substituteTypeParameters(memberType, substitutions);
        if (!preferExistingMembers || !members.has(interfaceMember.name.name)) {
          this.addResolvedMemberType(members, interfaceMember.name.name, resolvedMemberType);
        }
        continue;
      }
      const methodMember = interfaceMember as InterfaceMethodMember;
      if (methodMember.accessorKind === "get") {
        const memberType = qualifyMemberType(
          this.typeFromAnnotationLoose(methodMember.returnType, contextualThisType) ?? UNKNOWN_TYPE
        );
        if (!preferExistingMembers || !members.has(methodMember.name.name)) {
          this.addResolvedMemberType(
            members,
            methodMember.name.name,
            this.substituteTypeParameters(memberType, substitutions)
          );
        }
        continue;
      }
      if (methodMember.accessorKind === "set") {
        const memberType = qualifyMemberType(
          this.typeFromAnnotationLoose(methodMember.parameters[0]?.typeAnnotation) ?? UNKNOWN_TYPE
        );
        if (members.has(methodMember.name.name)) {
          continue;
        }
        this.addResolvedMemberType(
          members,
          methodMember.name.name,
          this.substituteTypeParameters(memberType, substitutions)
        );
        continue;
      }

      const methodTypeParameterNames = typeParameterNameList(methodMember.typeParameters ?? []);
      const availableTypeParameterNames: string[] = [...interfaceTypeParameters, ...methodTypeParameterNames];
      const methodType = this.withTypeParametersResult<FunctionType>(availableTypeParameterNames, (): FunctionType => {
        const parameters: FunctionTypeParameter[] = [];
        for (const parameter of methodMember.parameters) {
          if (parameter.thisParameter === true) continue;
          parameters.push(new FunctionTypeParameter(
            bindingNameText(parameter.name),
            qualifyMemberType(this.typeFromAnnotationLooseWithTypeParameters(
              parameter.typeAnnotation,
              availableTypeParameterNames,
              contextualThisType
            ) ?? UNKNOWN_TYPE),
            undefined,
            parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
            parameter.rest === true
          ));
        }
        const returnTypeText = methodMember.returnType?.name;
        const returnType = returnTypeText && parseTypePredicateTarget(returnTypeText)
          ? namedType(returnTypeText)
          : qualifyMemberType(this.typeFromAnnotationLooseWithTypeParameters(
              methodMember.returnType,
              availableTypeParameterNames,
              contextualThisType
            ) ?? builtinType("void"));
        return functionType(
          parameters,
          returnType,
          methodTypeParameterNames,
          this.typeParameterConstraintMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, contextualThisType),
          this.typeParameterDefaultMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, contextualThisType),
          undefined,
          constTypeParameterNameSet(methodMember.typeParameters ?? [])
        );
      });
      if (!preferExistingMembers || !members.has(methodMember.name.name)) {
        this.addResolvedMemberType(
          members,
          methodMember.name.name,
          this.specializeMethod(methodType, substitutions, methodMember, availableTypeParameterNames)
        );
      }
    }

    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      // Parent declarations only fill missing members. A direct match wins
      // over inherited index signatures and later parents.
      if (memberNameFilter !== undefined && members.has(memberNameFilter)) break;
      let resolvedParentType = lookup?.parents.get(parentType);
      if (!resolvedParentType) {
        resolvedParentType = qualifyMemberType(
          this.ambientImportedClassType(parentType.name, parentType)
          ?? this.typeFromTypeNameLooseWithSubstitutions(parentType.name, substitutions, parentType)
        );
        lookup?.parents.set(parentType, resolvedParentType);
      }
      const parentMembers = resolvedParentType instanceof NamedType
        // Inherited signatures use the parent's generic bindings but keep
        // the original receiver for polymorphic `this`, including Box<this>.
        ? this.resolveNamedTypeMembersInternal(resolvedParentType, visited, memberNameFilter, undefined, contextualThisType)
        : this.membersForType(resolvedParentType, memberNameFilter);
      if (!parentMembers) {
        continue;
      }
      for (const [memberName, memberType] of parentMembers.entries()) {
        if (!members.has(memberName)) {
          members.set(memberName, memberType);
        }
      }
    }
  }

  private resolveNamespaceMembers(typeName: string, namespaceStatement: NamespaceStatement): Map<string, AnalysisType> {
    const scope = this.bound.scopeByNode.get(namespaceStatement);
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
        const memberType = this.memberTypeFromExternalDeclaration(declaration, "", typeName);
        if (memberType instanceof UnknownType) continue;
        const name = this.declarationMemberName(declaration);
        if (name) this.addResolvedMemberType(members, name, memberType);
        if (child instanceof ExportStatement) {
          for (const specifier of (child as ExportStatement).specifiers ?? []) {
            this.addResolvedMemberType(members, specifier.exported.name, UNKNOWN_TYPE);
          }
        }
      }
    }
    return members;
  }

  private resolveNamedTypeMembersInternal(
    type: NamedType,
    visited: Set<string>,
    memberNameFilter?: string,
    visitKey = this.namedTypeResolutionKey(type),
    receiverType: NamedType = type
  ): Map<string, AnalysisType> | null {
    if (visited.has(visitKey)) {
      return null;
    }
    const includeNamespace = visited.size === 0;
    visited.add(visitKey);

    const namespaceStatement = this.namespaceStatementsByName.get(type.name);
    if (namespaceStatement && !this.classStatementsByName.has(type.name) && !this.interfaceStatementsByName.has(type.name)) {
      return this.resolveNamespaceMembers(type.name, namespaceStatement);
    }

    const enumStatement = this.enumStatementsByName.get(type.name);
    if (enumStatement) {
      const members = new Map<string, AnalysisType>();
      for (const enumMember of enumStatement.members) {
        members.set(enumMember.name.name, namedType(type.name));
      }
      return members;
    }

    const classStatement = this.classStatementsByName.get(type.name);
    if (classStatement) {
      const substitutions = this.typeParameterSubstitutions(classStatement.typeParameters, type);
      const members = new Map<string, AnalysisType>();
      const readableNames = new Set<string>();
      const setterNames = new Set<string>();
      for (const parameter of classStatement.primaryConstructorParameters ?? []) {
        const parameterName = bindingNameText(parameter.name);
        const classScope = this.bound.scopeByNode.get(classStatement);
        const parameterType = this.typeFromAnnotationLoose(parameter.typeAnnotation)
          ?? classScope?.symbols.get(parameterName)?.type
          ?? this.inferLooseInitializerType(parameter.defaultValue)
          ?? UNKNOWN_TYPE;
        members.set(parameterName, this.substituteTypeParameters(parameterType, substitutions));
      }
      for (const candidate of classStatement.members) {
        if (!(candidate instanceof ClassMethodMember) || candidate.name.name !== "constructor") continue;
        const constructor = candidate as ClassMethodMember;
        for (const parameter of constructor.parameters) {
          if (parameter.accessModifier === undefined && parameter.isReadonly !== true) continue;
          const declaredType = this.typeFromAnnotationLoose(parameter.typeAnnotation) ?? UNKNOWN_TYPE;
          const parameterType = parameter.optional ? unionType([declaredType, builtinType("undefined")]) : declaredType;
          members.set(bindingNameText(parameter.name), this.substituteTypeParameters(parameterType, substitutions));
        }
      }

      for (const classMember of classStatement.members) {
        if (classMember instanceof ClassMethodMember && classMember.computed) {
          continue;
        }
        if (classMember instanceof ClassFieldMember) {
          readableNames.add(classMember.name.name);
          let fieldType = this.typeFromAnnotationLooseWithTypeParameters(
            classMember.typeAnnotation,
            [...substitutions.keys()],
            receiverType,
            true
          );
          if (!fieldType) {
            const classScope = this.bound.scopeByNode.get(classStatement);
            fieldType = (classScope ? classScope.symbols.get(classMember.name.name)?.type : undefined)
              ?? this.inferLooseInitializerType(classMember.initializer)
              ?? UNKNOWN_TYPE;
          }
          members.set(
            classMember.name.name,
            this.substituteTypeParameters(fieldType, substitutions)
          );
          continue;
        }

        const methodMember = classMember as ClassMethodMember;
        if (methodMember.accessorKind === "get" || methodMember.getterShorthand === true) {
          readableNames.add(methodMember.name.name);
        } else if (methodMember.accessorKind === "set") {
          setterNames.add(methodMember.name.name);
        } else {
          readableNames.add(methodMember.name.name);
        }

        const classScope = this.bound.scopeByNode.get(classStatement);
        const symbolType = classScope ? classScope.symbols.get(methodMember.name.name)?.type : undefined;
        const methodTypeParameterNames = typeParameterNameList(methodMember.typeParameters ?? []);
        const availableTypeParameterNames: string[] = [...substitutions.keys(), ...methodTypeParameterNames];
        const returnTypeText = methodMember.returnType?.name;
        let rawReturnType = returnTypeText && parseTypePredicateTarget(returnTypeText)
          ? namedType(returnTypeText)
          : this.withTypeParametersResult<AnalysisType>(methodTypeParameterNames, (): AnalysisType =>
              this.typeFromAnnotationLooseWithTypeParameters(
                methodMember.returnType,
                availableTypeParameterNames,
                receiverType,
                true
              ) ?? UNKNOWN_TYPE
            );
        if (!methodMember.returnType && symbolType) {
          rawReturnType = classMember.accessorKind === "get" || classMember.getterShorthand === true
            ? symbolType
            : symbolType instanceof FunctionType
              ? symbolType.returnType
              : UNKNOWN_TYPE;
        }
        if (!methodMember.returnType && !symbolType) rawReturnType = builtinType("void");
        const returnType = isAsyncLike(methodMember.async, methodMember.sync) && !this.getAsyncReturnValueType(rawReturnType)
          ? namedType("Promise", [rawReturnType])
          : rawReturnType;
        if (methodMember.accessorKind === "get" || methodMember.getterShorthand === true) {
          members.set(methodMember.name.name, this.substituteTypeParameters(returnType, substitutions));
          continue;
        }
        if (methodMember.accessorKind === "set") {
          const parameterType = this.withTypeParametersResult<AnalysisType>(methodTypeParameterNames, (): AnalysisType =>
            this.typeFromAnnotationLooseWithTypeParameters(
              methodMember.parameters[0]?.typeAnnotation,
              availableTypeParameterNames,
              receiverType
            ) ?? UNKNOWN_TYPE
          );
          if (!readableNames.has(methodMember.name.name)) {
            members.set(methodMember.name.name, this.substituteTypeParameters(parameterType, substitutions));
          }
          continue;
        }
        const methodType = this.withTypeParametersResult<FunctionType>(availableTypeParameterNames, (): FunctionType => {
          const parameters: FunctionTypeParameter[] = [];
          for (const parameter of methodMember.parameters) {
            if (parameter.thisParameter === true) continue;
            parameters.push(new FunctionTypeParameter(
              bindingNameText(parameter.name),
              this.typeFromAnnotationLooseWithTypeParameters(
                parameter.typeAnnotation,
                availableTypeParameterNames,
                receiverType
              ) ?? UNKNOWN_TYPE,
              undefined,
              parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
              parameter.rest === true
            ));
          }
          return functionType(
            parameters,
            returnType,
            methodTypeParameterNames,
            this.typeParameterConstraintMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, receiverType),
            this.typeParameterDefaultMapLoose(methodMember.typeParameters ?? [], availableTypeParameterNames, receiverType),
            undefined,
            constTypeParameterNameSet(methodMember.typeParameters ?? [])
          );
        });
        this.addResolvedMemberType(
          members,
          methodMember.name.name,
          this.specializeMethod(methodType, substitutions, methodMember, availableTypeParameterNames)
        );
      }

      for (const classDelegate of classStatement.classDelegates ?? []) {
        const delegateType = this.typeFromTypeNameLooseWithSubstitutions(classDelegate.typeAnnotation.name, substitutions);
        if (!(delegateType instanceof NamedType)) {
          continue;
        }
        const delegatedMembers = this.resolveNamedTypeMembersInternal(delegateType, visited);
        if (!delegatedMembers) {
          continue;
        }
        for (const [memberName, memberType] of delegatedMembers.entries()) {
          if (!members.has(memberName)) {
            members.set(memberName, memberType);
          }
        }
      }

      if (classStatement.extendsType) {
        const resolvedExtendsType = this.ambientImportedClassType(classStatement.extendsType.name, classStatement.extendsType)
          ?? this.baseType(classStatement.extendsType, substitutions);
        if (resolvedExtendsType instanceof NamedType) {
          const inheritedMembers = this.resolveNamedTypeMembersInternal(resolvedExtendsType, visited, undefined, undefined, receiverType);
          if (inheritedMembers) {
            for (const [memberName, memberType] of inheritedMembers.entries()) {
              if (!members.has(memberName)) {
                members.set(memberName, memberType);
              }
            }
          }
        }
      }

      const mergedInterfaceStatement = this.interfaceStatementsByName.get(type.name);
      if (mergedInterfaceStatement) {
        this.collectInterfaceMembersInto(
          members,
          mergedInterfaceStatement,
          substitutions,
          visited,
          true,
          type.name,
          receiverType
        );
      }

      const setterOnlyNames = new Set<string>();
      for (const name of setterNames) {
        if (!readableNames.has(name)) {
          setterOnlyNames.add(name);
        }
      }
      this.setterOnlyMembersCache.set(classStatement.name.name, setterOnlyNames);

      // Namespace exports belong to the class value. A derived instance
      // inherits only the members declared by the base class and interface.
      if (includeNamespace && namespaceStatement) {
        for (const child of namespaceStatement.body.body) {
          const declaration = child instanceof ExportStatement
            ? (child as ExportStatement).declaration ?? child
            : child;
          const name = this.declarationMemberName(declaration);
          if (!name || members.has(name)) {
            continue;
          }
          const qualifiedName = `${type.name}.${name}`;
          const namespaceMemberType = this.classStatementsByName.has(qualifiedName)
            || this.interfaceStatementsByName.has(qualifiedName)
            || this.enumStatementsByName.has(qualifiedName)
            ? namedType(qualifiedName)
            : this.memberTypeFromExternalDeclaration(declaration, type.name, type.name);
          if (!(namespaceMemberType instanceof UnknownType)) {
            this.addResolvedMemberType(members, name, namespaceMemberType);
          }
        }
      }

      return members;
    }

    const typeAliasStatement = this.typeAliasForResolution(type.name);
    if (typeAliasStatement) {
      const namespaceSeparator = type.name.lastIndexOf(".");
      const aliasTarget = this.resolveTypeAliasTarget(
        typeAliasStatement,
        type.typeArguments ?? [],
        this.typeAliasResolutionScope(typeAliasStatement),
        namespaceSeparator > 0 ? type.name.slice(0, namespaceSeparator) : ""
      );
      if (aliasTarget instanceof NamedType && aliasTarget.name === type.name) {
        return null;
      }
      const aliasMembers = this.membersForType(aliasTarget);
      return aliasMembers ? new Map(aliasMembers) : null;
    }

    const members = new Map<string, AnalysisType>();
    const interfaceStatement = type.interfaceDeclaration ?? this.interfaceStatementsByName.get(type.name);
    if (!interfaceStatement) {
      return null;
    }
    const lookup = memberNameFilter === undefined ? undefined : this.interfaceLookup(visitKey);
    const substitutions = lookup?.substitutions ?? this.typeParameterSubstitutions(interfaceStatement.typeParameters, type);
    if (lookup) lookup.substitutions = substitutions;
    this.collectInterfaceMembersInto(
      members, interfaceStatement, substitutions, visited, false, type.name, receiverType, memberNameFilter, lookup
    );
    return members;
  }

  private implementedInterfaceTypesForClass(classStatement: ClassStatement): NamedType[] {
    const implementedTypes: NamedType[] = [];
    const seenInterfaceNames = new Set<string>();

    const addIfInterface = (typeName: Identifier | undefined): void => {
      if (!typeName) {
        return;
      }
      const resolvedType = this.typeFromTypeNameLoose(typeName.name);
      if (!(resolvedType instanceof NamedType) || seenInterfaceNames.has(resolvedType.name)) {
        return;
      }
      if (!this.interfaceStatementsByName.has(resolvedType.name)) {
        return;
      }
      seenInterfaceNames.add(resolvedType.name);
      implementedTypes.push(resolvedType);
    };

    const resolvedExtendsType = classStatement.extendsType
      ? this.baseType(classStatement.extendsType)
      : null;
    if (!resolvedExtendsType || !(resolvedExtendsType instanceof NamedType) || !this.classStatementsByName.has(resolvedExtendsType.name)) {
      addIfInterface(classStatement.extendsType as Identifier);
    }
    for (const implementedType of classStatement.implementsTypes ?? []) {
      addIfInterface(implementedType as Identifier);
    }

    return implementedTypes;
  }

  private classTypeArguments(classStatement: ClassStatement): NamedType[] {
    const result: NamedType[] = [];
    for (const typeParameter of classStatement.typeParameters ?? []) {
      result.push(namedType(typeParameter.name.name));
    }
    return result;
  }

  private validateImplementedInterfaces(classStatement: ClassStatement): void {
    const classTypeArguments = this.classTypeArguments(classStatement);
    const classType = namedType(classStatement.name.name, classTypeArguments);
    const classMembers = this.resolveNamedTypeMembers(classType);
    if (!classMembers) {
      return;
    }

    for (const resolvedImplementedType of this.implementedInterfaceTypesForClass(classStatement)) {
      const interfaceStatement = this.interfaceStatementsByName.get(resolvedImplementedType.name);
      if (!interfaceStatement) {
        continue;
      }

      const interfaceMembers = this.resolveNamedTypeMembers(resolvedImplementedType);
      if (!interfaceMembers) {
        continue;
      }

      for (const memberName of interfaceMembers.keys()) {
        const expectedType = interfaceMembers.get(memberName)!;
        const classMemberType = classMembers.get(memberName);
        if (!classMemberType) {
          if (
            propertyTypeAllowsUndefined(expectedType) ||
            this.optionalInterfaceMemberNames(resolvedImplementedType).has(memberName)
          ) {
            continue;
          }
          this.issues.push({
            message: `Class '${classStatement.name.name}' incorrectly implements interface '${resolvedImplementedType.name}'. Property '${memberName}' is missing`,
            node: classStatement.name,
            code: ANALYSIS_ISSUE_CODES.IMPLEMENTS_MISSING_MEMBER,
            data: {
              className: classStatement.name.name,
              interfaceName: resolvedImplementedType.name,
              memberName
            }
          });
          continue;
        }

        if (this.satisfiesMemberContract(classMemberType, expectedType)) {
          continue;
        }

        const memberNode = this.findOwnClassMemberNameNode(classStatement, memberName);
        const actualType = typeToDiagnosticLabel(classMemberType);
        const expected = typeToDiagnosticLabel(expectedType);
        this.issues.push({
          message: `Class '${classStatement.name.name}' incorrectly implements interface '${resolvedImplementedType.name}'. Property '${memberName}' is of type '${actualType}' but expected '${expected}'`,
          node: memberNode ?? classStatement.name,
          code: ANALYSIS_ISSUE_CODES.IMPLEMENTS_INCOMPATIBLE_MEMBER,
          data: {
            className: classStatement.name.name,
            interfaceName: resolvedImplementedType.name,
            memberName,
            actualType,
            expectedType: expected
          }
        });
      }
    }
  }

  /**
   * Concrete (non-abstract) member names a class provides directly: primary
   * constructor properties, its own non-abstract members, and members supplied
   * through class delegates. Used to decide which inherited abstract members are
   * still unimplemented.
   */
  private collectConcreteMemberNames(classStatement: ClassStatement, names: Set<string>): void {
    for (const parameter of classStatement.primaryConstructorParameters ?? []) {
      const parameterName = bindingNameText(parameter.name);
      if (parameterName.length > 0) {
        names.add(parameterName);
      }
    }
    for (const member of classStatement.members) {
      if (member.abstract === true) {
        continue;
      }
      names.add(member.name.name);
    }
    for (const delegate of classStatement.classDelegates ?? []) {
      const delegateType = this.typeFromTypeNameLoose(delegate.typeAnnotation.name);
      if (!(delegateType instanceof NamedType)) {
        continue;
      }
      const delegateMembers = this.resolveNamedTypeMembers(delegateType);
      if (!delegateMembers) {
        continue;
      }
      for (const memberName of delegateMembers.keys()) {
        names.add(memberName);
      }
    }
  }

  /**
   * A concrete (non-abstract, non-ambient) class must implement every abstract
   * member it inherits from its abstract base-class chain. Interfaces are
   * validated separately by {@link validateImplementedInterfaces}; this only
   * walks the `extends` chain of classes.
   */
  private validateAbstractMemberImplementations(classStatement: ClassStatement): void {
    if (classStatement.abstract === true || classStatement.declared === true || !classStatement.extendsType) {
      return;
    }
    const baseType = this.baseType(classStatement.extendsType);
    if (!(baseType instanceof NamedType) || !this.classStatementsByName.has(baseType.name)) {
      // Extending an interface (or an unknown/ambient type) is not an abstract
      // class obligation and is handled elsewhere.
      return;
    }

    const concreteNames = new Set<string>();
    this.collectConcreteMemberNames(classStatement, concreteNames);

    const classTypeArguments = this.classTypeArguments(classStatement);
    const classType = namedType(classStatement.name.name, classTypeArguments);
    const classSubstitutions = this.typeParameterSubstitutions(classStatement.typeParameters, classType);
    const substitutedBaseType = this.substituteTypeParameters(baseType, classSubstitutions);
    const baseMembers = substitutedBaseType instanceof NamedType ? this.resolveNamedTypeMembers(substitutedBaseType) : null;

    // Abstract obligations gathered from the base-class chain, keyed by member
    // name so each missing member is reported once. The value records the class
    // that declared the member abstract, for the diagnostic message.
    const abstractObligations = new Map<string, string>();
    const visited = new Set<string>();
    let current: ClassStatement | undefined = this.classStatementsByName.get(baseType.name);
    while (current && !visited.has(current.name.name)) {
      visited.add(current.name.name);
      this.collectConcreteMemberNames(current, concreteNames);
      if (current.declared !== true) {
        for (const member of current.members) {
          if (member.abstract === true && !abstractObligations.has(member.name.name)) {
            abstractObligations.set(member.name.name, current.name.name);
          }
        }
      }
      const parentType = current.extendsType ? this.baseType(current.extendsType) : null;
      current = parentType instanceof NamedType ? this.classStatementsByName.get(parentType.name) : undefined;
    }

    for (const [memberName, baseClassName] of abstractObligations) {
      if (!concreteNames.has(memberName)) {
        this.issues.push({
          message: `Non-abstract class '${classStatement.name.name}' does not implement inherited abstract member '${memberName}' from class '${baseClassName}'`,
          node: classStatement.name,
          code: ANALYSIS_ISSUE_CODES.ABSTRACT_MEMBER_NOT_IMPLEMENTED,
          data: {
            className: classStatement.name.name,
            baseClassName,
            memberName
          }
        });
        continue;
      }

      // The member is implemented somewhere. When the current class implements it
      // directly without `override`, its signature must match the abstract
      // declaration. Members declared with `override` are signature-checked by
      // validateOverrideMembers; members supplied by a concrete ancestor were
      // checked when that ancestor was analysed.
      const ownMember = classStatement.members.find((member) => member.name.name === memberName);
      if (!ownMember || ownMember.override === true) {
        continue;
      }
      const expectedType = baseMembers?.get(memberName);
      const ownType = this.declaredClassMemberType(classStatement, memberName, classSubstitutions);
      if (expectedType && ownType && !this.satisfiesMemberContract(ownType, expectedType)) {
        this.issues.push({
          message: `Class '${classStatement.name.name}' does not correctly implement abstract member '${memberName}' from class '${baseClassName}'. Expected signature '${typeToDiagnosticLabel(expectedType)}'`,
          node: ownMember.name,
          code: ANALYSIS_ISSUE_CODES.ABSTRACT_MEMBER_SIGNATURE_MISMATCH,
          data: {
            className: classStatement.name.name,
            baseClassName,
            memberName,
            expectedType: typeToDiagnosticLabel(expectedType)
          }
        });
      }
    }
  }

  // A method can ignore arguments supplied by the caller. It cannot require
  // an argument that the base declaration allows the caller to omit.
  private satisfiesMemberContract(actual: AnalysisType, expected: AnalysisType): boolean {
    if (!(actual instanceof FunctionType) || !(expected instanceof FunctionType)) {
      return this.isTypeAssignable(actual, expected);
    }
    for (let index = 0; index < actual.parameters.length; index++) {
      const parameter = actual.parameters[index]!;
      const supplied = expected.parameters[index];
      if (!supplied) {
        if (!parameter.optional && !parameter.rest) return false;
        continue;
      }
      if (supplied.optional && !parameter.optional || !!parameter.rest !== !!supplied.rest) return false;
      if (!this.isTypeAssignable(supplied.type, parameter.type)) return false;
    }
    return this.isTypeAssignable(actual.returnType, expected.returnType);
  }

  private findOwnClassMemberNameNode(
    classStatement: ClassStatement,
    memberName: string
  ): Identifier | null {
    for (const parameter of classStatement.primaryConstructorParameters ?? []) {
      if (bindingNameText(parameter.name) === memberName) {
        return parameter.name;
      }
    }
    for (const member of classStatement.members) {
      if (member.name.name === memberName) {
        return member.name;
      }
    }
    return null;
  }

  private declaredClassMemberType(
    classStatement: ClassStatement,
    memberName: string,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType | null {
    const classScope = this.bound.scopeByNode.get(classStatement);
    for (const classMember of classStatement.members) {
      if (classMember.name.name !== memberName) {
        continue;
      }

      if (classMember instanceof ClassFieldMember) {
        const fieldType = this.typeFromAnnotationLoose(classMember.typeAnnotation) ?? UNKNOWN_TYPE;
        return this.substituteTypeParameters(fieldType, substitutions);
      }

      const methodMember = classMember as ClassMethodMember;
      const symbolType = classScope ? classScope.symbols.get(methodMember.name.name)?.type : undefined;
      const isGetter = methodMember.accessorKind === "get" || methodMember.getterShorthand === true;
      const returnType =
        this.typeFromAnnotationLoose(methodMember.returnType, classStatement.name.name) ??
        (isGetter ? symbolType : symbolType instanceof FunctionType ? symbolType.returnType : undefined) ??
        builtinType("void");
      if (isGetter) {
        return this.substituteTypeParameters(returnType, substitutions);
      }
      if (methodMember.accessorKind === "set") {
        const parameterType = this.typeFromAnnotationLoose(methodMember.parameters[0]?.typeAnnotation) ?? UNKNOWN_TYPE;
        return this.substituteTypeParameters(parameterType, substitutions);
      }
      const parameters: FunctionTypeParameter[] = [];
      for (const parameter of methodMember.parameters) {
        if (parameter.thisParameter === true) continue;
        parameters.push(new FunctionTypeParameter(
          bindingNameText(parameter.name),
          this.typeFromAnnotationLoose(parameter.typeAnnotation) ?? UNKNOWN_TYPE,
          undefined,
          parameter.optional === true || parameter.defaultValue !== undefined || parameter.rest === true,
          parameter.rest === true
        ));
      }
      return this.substituteTypeParameters(functionType(
        parameters,
        returnType,
        methodMember.typeParameters ? typeParameterNameList(methodMember.typeParameters) : undefined
      ), substitutions);
    }

    return null;
  }

  /**
   * Shared resolution of a class's supertype members: the base-class member map
   * (including the inherited chain), the set of implemented-interface member
   * names, and whether the class has any supertype at all. Used by both the
   * `override`-keyword checks below.
   */
  private supertypeMemberContext(classStatement: ClassStatement): SupertypeMemberContext {
    const classTypeArguments = this.classTypeArguments(classStatement);
    const classType = namedType(classStatement.name.name, classTypeArguments);
    const classSubstitutions = this.typeParameterSubstitutions(classStatement.typeParameters, classType);

    const resolvedExtends = classStatement.extendsType
      ? this.substituteTypeParameters(this.baseType(classStatement.extendsType), classSubstitutions)
      : null;
    const baseClassType = resolvedExtends instanceof NamedType && this.classStatementsByName.has(resolvedExtends.name)
      ? resolvedExtends
      : null;
    const baseMembers = baseClassType ? this.resolveNamedTypeMembers(baseClassType) : null;

    const interfaceMemberNames = new Set<string>();
    for (const interfaceType of this.implementedInterfaceTypesForClass(classStatement)) {
      const interfaceMembers = this.resolveNamedTypeMembers(interfaceType);
      if (!interfaceMembers) continue;
      for (const memberName of interfaceMembers.keys()) {
        interfaceMemberNames.add(memberName);
      }
    }

    const hasSupertype = resolvedExtends !== null || interfaceMemberNames.size > 0 || (classStatement.implementsTypes?.length ?? 0) > 0;
    return { classSubstitutions, baseClassType, baseMembers, interfaceMemberNames, hasSupertype };
  }

  private validateOverrideMembers(classStatement: ClassStatement): void {
    const overrideMembers = classStatement.members.filter((member) => member.override === true);
    if (overrideMembers.length === 0) {
      return;
    }

    // Interface members are valid `override` targets too. Their signatures are
    // validated by validateImplementedInterfaces, so here interfaces only
    // contribute the set of names that legitimize `override`.
    const supertypeContext = this.supertypeMemberContext(classStatement);
    const classSubstitutions = supertypeContext.classSubstitutions;
    const baseClassType = supertypeContext.baseClassType;
    const baseMembers = supertypeContext.baseMembers;
    const baseClassStatement = baseClassType
      ? this.classStatementsByName.get(baseClassType.name)
      : undefined;
    const baseClassOrigin = this.isDependencyDeclaration(baseClassStatement);
    const validateBaseClassSignature = !baseClassStatement
      || !this.isExternalDeclaration(baseClassStatement)
      || baseClassOrigin === false;
    const interfaceMemberNames = supertypeContext.interfaceMemberNames;
    const hasSupertype = supertypeContext.hasSupertype;

    for (const member of overrideMembers) {
      const baseType = baseMembers?.get(member.name.name);
      if (baseType) {
        // External declaration files often model JavaScript framework hooks
        // with intentionally broad or optional signatures (for example Preact's
        // render method). Unless provenance proves this is another project file,
        // the member name is authoritative for `override`; VexaScript must not
        // impose stricter variance than the declaration's TypeScript semantics.
        if (!validateBaseClassSignature) {
          continue;
        }
        const ownType = this.declaredClassMemberType(classStatement, member.name.name, classSubstitutions);
        if (ownType && !this.satisfiesMemberContract(ownType, baseType)) {
          this.issues.push({
            message: `Member '${member.name.name}' override type '${typeToDiagnosticLabel(ownType)}' does not match base type '${typeToDiagnosticLabel(baseType)}'`,
            node: member.name,
            code: ANALYSIS_ISSUE_CODES.OVERRIDE_INCOMPATIBLE_MEMBER,
            data: {
              className: classStatement.name.name,
              baseClassName: typeToString(baseClassType!),
              memberName: member.name.name,
              expectedType: typeToDiagnosticLabel(baseType)
            }
          });
        }
        continue;
      }

      if (interfaceMemberNames.has(member.name.name)) {
        // Valid override of an interface member; the interface conformance pass
        // checks its signature.
        continue;
      }

      // The member exists in no supertype.
      if (!hasSupertype) {
        this.issues.push({
          message: `Member '${member.name.name}' cannot use 'override' because class '${classStatement.name.name}' does not extend another class`,
          node: member.name
        });
      } else if (baseClassType && baseMembers) {
        this.issues.push({
          message: `Member '${member.name.name}' cannot override because no member with that name exists in base type '${typeToString(baseClassType)}'`,
          node: member.name
        });
      } else if (!baseClassType) {
        this.issues.push({
          message: `Member '${member.name.name}' cannot override because no member with that name exists in the base class or implemented interfaces`,
          node: member.name
        });
      }
      // If the base class members are unresolvable we cannot prove absence, so
      // we stay silent to avoid false positives.
    }
  }

  /**
   * A class may declare at most one `extends` clause and one `implements`
   * clause (the latter listing several interfaces separated by commas). Surplus
   * clauses parse successfully but are reported here.
   */
  private validateHeritageClauses(classStatement: ClassStatement): void {
    for (const extra of classStatement.extraExtendsTypes ?? []) {
      this.issues.push({
        message: "A class can only extend a single class",
        node: extra
      });
    }
    for (const extra of classStatement.extraImplementsTypes ?? []) {
      this.issues.push({
        message: "A class can only have one 'implements' clause; list multiple interfaces separated by commas",
        node: extra
      });
    }
  }

  private baseClassStatementOf(classStatement: ClassStatement): ClassStatement | undefined {
    if (!classStatement.extendsType) {
      return undefined;
    }
    const baseType = this.baseType(classStatement.extendsType);
    return baseType instanceof NamedType ? this.classStatementsByName.get(baseType.name) : undefined;
  }

  private collectSupertypeInterfaceMemberNames(interfaceName: string, names: Set<string>, visited: Set<string>): void {
    if (visited.has(interfaceName)) {
      return;
    }
    visited.add(interfaceName);
    const interfaceStatement = this.interfaceStatementsByName.get(interfaceName);
    if (!interfaceStatement) {
      return;
    }
    for (const member of interfaceStatement.members) {
      names.add(member.name.name);
    }
    for (const parentType of interfaceStatement.extendsTypes ?? []) {
      const resolved = this.typeFromTypeNameLoose(parentType.name);
      if (resolved instanceof NamedType) {
        this.collectSupertypeInterfaceMemberNames(resolved.name, names, visited);
      }
    }
  }

  /**
   * Member names contributed by all resolved supertypes, including imported
   * declaration files. Override semantics should not depend on whether the base
   * class lives in the current source file or a dependency.
   */
  private supertypeMemberNames(classStatement: ClassStatement): Set<string> {
    const names = new Set<string>();
    const visitedClasses = new Set<string>();
    let current = this.baseClassStatementOf(classStatement);
    while (current && !visitedClasses.has(current.name.name)) {
      visitedClasses.add(current.name.name);
      for (const member of current.members) {
        names.add(member.name.name);
      }
      for (const parameter of current.primaryConstructorParameters ?? []) {
        const parameterName = bindingNameText(parameter.name);
        if (parameterName.length > 0) {
          names.add(parameterName);
        }
      }
      current = this.baseClassStatementOf(current);
    }
    const visitedInterfaces = new Set<string>();
    for (const interfaceType of this.implementedInterfaceTypesForClass(classStatement)) {
      this.collectSupertypeInterfaceMemberNames(interfaceType.name, names, visitedInterfaces);
    }
    return names;
  }

  /**
   * A class member that implements or redefines a member from any resolved
   * supertype (an abstract or concrete base-class member, or an interface
   * member) must be declared with `override`. Reports the missing modifier on
   * the member name. Only enforced for VexaScript sources; TypeScript-mode files
   * follow TypeScript rules where `override` is optional.
   */
  private validateMissingOverrideModifiers(classStatement: ClassStatement): void {
    if (classStatement.declared === true || this.sourceLanguage === "typescript") {
      return;
    }
    const inheritedMemberNames = this.supertypeMemberNames(classStatement);
    if (inheritedMemberNames.size === 0) {
      return;
    }
    for (const member of classStatement.members) {
      if (member.override === true || member.isStatic === true || member.abstract === true) {
        continue;
      }
      if (member instanceof ClassMethodMember && (member.name.name === "constructor" || member.operator)) {
        continue;
      }
      if (inheritedMemberNames.has(member.name.name)) {
        this.issues.push({
          message: `Member '${member.name.name}' must be declared with 'override' because it overrides a member from a base class or interface`,
          node: member.name,
          code: ANALYSIS_ISSUE_CODES.MISSING_OVERRIDE_MODIFIER,
          severity: "warning",
          data: {
            className: classStatement.name.name,
            memberName: member.name.name
          }
        });
      }
    }
  }

  private typeFromAnnotationLoose(
    typeAnnotation: (Identifier) | undefined,
    contextualThisType?: string | NamedType
  ): AnalysisType | undefined {
    if (!typeAnnotation) {
      return undefined;
    }
    return this.withTypeOrigin(typeAnnotation, () => this.computeTypeFromAnnotationLoose(typeAnnotation, contextualThisType));
  }

  private withTypeOrigin<T>(origin: Node, resolve: () => T): T {
    this.activeTypeAliasResolutionNodes.push(origin);
    try {
      return resolve();
    } finally {
      this.activeTypeAliasResolutionNodes.pop();
    }
  }

  private computeTypeFromAnnotationLoose(
    typeAnnotation: Identifier,
    contextualThisType?: string | NamedType
  ): AnalysisType | undefined {
    const normalizedTypeName = typeAnnotation.name.trim();
    if (normalizedTypeName === "this" && contextualThisType) {
      return typeof contextualThisType === "string" ? this.typeFromTypeNameLoose(contextualThisType) : contextualThisType;
    }
    if (isSimpleTypeName(normalizedTypeName)) {
      return this.computeTypeFromTypeNameLoose(normalizedTypeName);
    }
    const functionType = this.functionTypeFromAnnotationText(typeAnnotation.name);
    if (functionType) {
      return functionType;
    }
    const objectType = this.objectTypeFromAnnotationText(typeAnnotation.name);
    if (objectType) {
      return objectType;
    }
    const unionParts = splitTopLevelTypeText(normalizedTypeName, "|");
    if (unionParts.length > 1) {
      return unionType(unionParts.map((part): AnalysisType => this.typeFromTypeNameLoose(part)));
    }
    const intersectionParts = splitTopLevelTypeText(normalizedTypeName, "&");
    if (intersectionParts.length > 1) {
      return this.intersectionWithNonNullishObjectIdentity(
        intersectionParts.map((part): AnalysisType => this.typeFromTypeNameLoose(part))
      );
    }
    const typeQueryType = this.typeFromTypeQueryNameLoose(typeAnnotation.name);
    if (typeQueryType) {
      return typeQueryType;
    }
    const computedType = this.typeFromComputedTypeNameLoose(typeAnnotation.name);
    if (computedType) {
      return computedType;
    }
    if (looksLikeFunctionTypeAnnotation(typeAnnotation.name)) {
      return UNKNOWN_TYPE;
    }

    const readonlyContainer: ReadonlyContainerTypeText | null = parseReadonlyContainerTypeText(normalizedTypeName);
    if (readonlyContainer?.kind === "tuple") {
      return tupleFromAnnotation(readonlyContainer, (part) => this.typeFromTypeNameLoose(part));
    }
    if (readonlyContainer?.kind === "array" && readonlyContainer.elementTypeText) {
      return arrayType(this.typeFromTypeNameLoose(readonlyContainer.elementTypeText), true);
    }

    const optionalSuffix = splitOptionalTypeSuffix(normalizedTypeName);
    if (optionalSuffix.optional) {
      return unionType([
        this.typeFromTypeNameLoose(optionalSuffix.typeName),
        builtinType("undefined")
      ]);
    }

    const arraySuffix = splitArraySuffixTypeName(normalizedTypeName);
    if (arraySuffix) {
      let elementType = this.typeFromTypeNameLoose(arraySuffix.elementTypeName);
      for (let i = 0; i < arraySuffix.arrayDepth; i += 1) {
        elementType = arrayType(elementType);
      }
      return elementType;
    }
    if (normalizedTypeName.startsWith("[") && normalizedTypeName.endsWith("]")) {
      return tupleFromAnnotation(normalizedTypeName, (part) => this.typeFromTypeNameLoose(part));
    }

    const literal = resolveLiteralTypeName(normalizedTypeName);
    if (literal) {
      return literal;
    }
    const templateLiteralType = this.templateLiteralTypeFromText(normalizedTypeName);
    if (templateLiteralType) {
      return templateLiteralType;
    }

    const parsed = parseTypeNameShape(normalizedTypeName);
    let resolvedBase: AnalysisType;
    const specialResolved = this.resolveSpecialNamedTypeLoose(parsed.baseName, parsed.typeArguments);
    if (specialResolved) {
      resolvedBase = specialResolved;
    } else if (BUILTIN_TYPE_NAMES.has(parsed.baseName)) {
      resolvedBase = builtinType(
        parsed.baseName as BuiltinTypeName
      );
    } else {
      const normalizedBaseName = this.normalizeLooseNamedTypeReference(parsed.baseName);
      resolvedBase = namedType(
        normalizedBaseName,
        parsed.typeArguments.map((typeArgument): AnalysisType => this.typeFromTypeNameLoose(typeArgument)),
        this.scopedInterface(normalizedBaseName)
      );
    }

    let resolved: AnalysisType = resolvedBase;
    for (let i = 0; i < parsed.arrayDepth; i += 1) {
      resolved = arrayType(resolved);
    }
    return this.expandTypeAliases(resolved);
  }

  private typeFromTypeNameLoose(typeName: string): AnalysisType {
    const normalizedTypeName = stripEnclosingTypeParens(typeName);
    if (BUILTIN_TYPE_NAMES.has(normalizedTypeName)) {
      return builtinType(normalizedTypeName as BuiltinTypeName);
    }
    if (this.activeTypeParameterScopes.length === 0 && this.activeTypeAliasNames.size === 0 &&
      !this.activeTypeAliasResolutionNodes.some((node) => this.externalDeclarationPath(node) !== undefined)) {
      const cached = this.looseTypeNameCache.get(normalizedTypeName);
      if (cached) return cached;
      const resolved = this.computeTypeFromTypeNameLoose(normalizedTypeName);
      this.looseTypeNameCache.set(normalizedTypeName, resolved);
      return resolved;
    }
    return this.computeTypeFromTypeNameLoose(normalizedTypeName);
  }

  private computeTypeFromTypeNameLoose(typeName: string): AnalysisType {
    const normalizedTypeName = typeName.trim();
    if (!isSimpleTypeName(normalizedTypeName)) {
      const compound = this.computeCompoundTypeNameLoose(typeName, normalizedTypeName);
      if (compound) return compound;
    }

    const parsed = parseTypeNameShape(normalizedTypeName);
    if (parsed.baseName.startsWith("import(")) {
      const arguments_ = parsed.typeArguments.map((argument) => this.typeFromTypeNameLoose(argument));
      let type = this.resolveInlineModuleType(parsed.baseName, arguments_);
      if (type) {
        for (let i = 0; i < parsed.arrayDepth; i += 1) type = arrayType(type);
        return type;
      }
    }
    let resolved: AnalysisType;
    const specialResolved = this.resolveSpecialNamedTypeLoose(parsed.baseName, parsed.typeArguments);
    if (specialResolved) {
      resolved = specialResolved;
    } else if (BUILTIN_TYPE_NAMES.has(parsed.baseName)) {
      resolved = builtinType(
        parsed.baseName as BuiltinTypeName
      );
    } else {
      const normalizedBaseName = this.normalizeLooseNamedTypeReference(parsed.baseName);
      resolved = namedType(
        normalizedBaseName,
        parsed.typeArguments.map((typeArgument): AnalysisType => this.typeFromTypeNameLoose(typeArgument)),
        this.scopedInterface(normalizedBaseName)
      );
    }
    for (let i = 0; i < parsed.arrayDepth; i += 1) {
      resolved = arrayType(resolved);
    }
    return this.expandTypeAliases(resolved);
  }

  private computeCompoundTypeNameLoose(typeName: string, normalizedTypeName: string): AnalysisType | null {
    const functionType = this.functionTypeFromAnnotationText(typeName);
    if (functionType) {
      return functionType;
    }
    const objectType = this.objectTypeFromAnnotationText(typeName);
    if (objectType) {
      return objectType;
    }
    const unionParts = splitTopLevelTypeText(normalizedTypeName, "|");
    if (unionParts.length > 1) {
      return unionType(unionParts.map((part): AnalysisType => this.typeFromTypeNameLoose(part)));
    }
    const intersectionParts = splitTopLevelTypeText(normalizedTypeName, "&");
    if (intersectionParts.length > 1) {
      return this.intersectionWithNonNullishObjectIdentity(intersectionParts.map((part): AnalysisType => this.typeFromTypeNameLoose(part)));
    }
    const typeQueryType = this.typeFromTypeQueryNameLoose(typeName);
    if (typeQueryType) {
      return typeQueryType;
    }
    const computedType = this.typeFromComputedTypeNameLoose(typeName);
    if (computedType) {
      return computedType;
    }
    if (looksLikeFunctionTypeAnnotation(typeName)) {
      return UNKNOWN_TYPE;
    }

    const readonlyContainer: ReadonlyContainerTypeText | null = parseReadonlyContainerTypeText(normalizedTypeName);
    if (readonlyContainer?.kind === "tuple") {
      return tupleFromAnnotation(readonlyContainer, (part) => this.typeFromTypeNameLoose(part));
    }
    if (readonlyContainer?.kind === "array" && readonlyContainer.elementTypeText) {
      return arrayType(this.typeFromTypeNameLoose(readonlyContainer.elementTypeText), true);
    }

    const optionalSuffix = splitOptionalTypeSuffix(normalizedTypeName);
    if (optionalSuffix.optional) {
      return unionType([
        this.typeFromTypeNameLoose(optionalSuffix.typeName),
        builtinType("undefined")
      ]);
    }

    const arraySuffix = splitArraySuffixTypeName(normalizedTypeName);
    if (arraySuffix) {
      let elementType = this.typeFromTypeNameLoose(arraySuffix.elementTypeName);
      for (let i = 0; i < arraySuffix.arrayDepth; i += 1) {
        elementType = arrayType(elementType);
      }
      return elementType;
    }
    if (normalizedTypeName.startsWith("[") && normalizedTypeName.endsWith("]")) {
      return tupleFromAnnotation(normalizedTypeName, (part) => this.typeFromTypeNameLoose(part));
    }

    const literal = resolveLiteralTypeName(normalizedTypeName);
    if (literal) {
      return literal;
    }
    const templateLiteralType = this.templateLiteralTypeFromText(normalizedTypeName);
    if (templateLiteralType) {
      return templateLiteralType;
    }
    return null;
  }

  private typeFromTypeQueryNameLoose(typeName: string): AnalysisType | null {
    const normalizedTypeName = stripEnclosingTypeParens(typeName.trim());
    if (!normalizedTypeName.startsWith("typeof ")) {
      return null;
    }

    const indexedAccess = splitIndexedAccessTypeName(normalizedTypeName);
    if (indexedAccess) {
      const objectType = this.typeFromTypeQueryNameLoose(indexedAccess.objectTypeName)
        ?? this.typeFromTypeNameLoose(indexedAccess.objectTypeName);
      const indexType = this.typeFromTypeNameLoose(indexedAccess.indexTypeName);
      return this.indexedAccessType(objectType, indexType);
    }

    const reference = normalizedTypeName.slice("typeof ".length).trim();
    if (reference.startsWith("import(")) {
      const resolved = this.resolveInlineModuleType(reference, [], true);
      if (resolved) return resolved;
      const node = this.activeTypeAliasResolutionNodes.at(-1);
      const imported = node && getAmbientClassImport(node, reference);
      if (!node || !imported) return UNKNOWN_TYPE;
      const name = imported.declaration.name.name;
      return this.classStatementsByName.get(name) === imported.declaration
        ? namedType(name)
        : this.ambientImportedClassType(reference, node);
    }

    const path = reference.split(".").filter((part) => part.length > 0);
    const baseName = path.shift();
    if (!baseName) {
      return UNKNOWN_TYPE;
    }

    const queryKey = `${baseName}.${path.join(".")}`;
    if (this.resolvingLooseTypeQueries.has(queryKey)) {
      return UNKNOWN_TYPE;
    }
    this.resolvingLooseTypeQueries.add(queryKey);
    try {
      let currentType = this.valueTypeFromLooseTypeQueryBase(baseName);
      if (!currentType) {
        return UNKNOWN_TYPE;
      }
      for (const memberName of path) {
        currentType = this.memberTypeFromObjectType(currentType, memberName) ?? UNKNOWN_TYPE;
        if (isUnknownType(currentType)) {
          return UNKNOWN_TYPE;
        }
      }
      return currentType;
    } finally {
      this.resolvingLooseTypeQueries.delete(queryKey);
    }
  }

  private valueTypeFromLooseTypeQueryBase(baseName: string): AnalysisType | null {
    const functionStatement = this.functionStatementsByName.get(baseName);
    if (functionStatement) {
      return this.memberTypeFromExternalDeclaration(functionStatement, baseName);
    }

    const varStatement = this.varStatementsByName.get(baseName);
    if (varStatement) {
      const declarator = varStatement.declarations?.find((candidate) =>
        bindingIdentifiers(candidate.name).some((identifier) => identifier.name === baseName)
      );
      const annotation = declarator?.typeAnnotation ?? varStatement.typeAnnotation;
      const initializer = declarator?.initializer ?? varStatement.initializer;
      const explicitType = this.typeFromAnnotationLoose(annotation);
      if (explicitType) return explicitType;
      if (initializer) {
        const inferredType = this.expressionTypes.get(initializer);
        if (inferredType && !isUnknownType(inferredType)) return inferredType;
        if (initializer instanceof AsExpression && initializer.typeAnnotation.name === "const") {
          return this.constAssertionType(initializer.expression, UNKNOWN_TYPE);
        }
      }
      return UNKNOWN_TYPE;
    }

    if (this.classStatementsByName.has(baseName)) {
      return namedType(baseName);
    }
    if (this.enumStatementsByName.has(baseName)) {
      return namedType(baseName);
    }
    if (this.namespaceStatementsByName.has(baseName)) {
      return namedType(baseName);
    }

    return this.bound.rootScope.symbols.get(baseName)?.type ?? null;
  }

  private typeFromTypeNameLooseWithSubstitutions(
    typeName: string,
    substitutions: Map<string, AnalysisType>,
    origin?: Node
  ): AnalysisType {
    const specialized = this.substituteTypeParametersInComputedName(typeName, substitutions);
    if (!origin) return this.typeFromTypeNameLoose(specialized);
    // Two declarations can use identical text for imports relative to different files.
    return this.withTypeOrigin(origin, () => this.computeTypeFromTypeNameLoose(specialized));
  }

  private resolveSpecialNamedTypeLoose(baseName: string, typeArguments: readonly string[]): AnalysisType | null {
    if (baseName === "ReactNode" || baseName === "React.ReactNode") {
      return unionType([
        namedType("JSX.Element"),
        namedType("ReactElement"),
        builtinType("string"),
        builtinType("number"),
        builtinType("boolean"),
        builtinType("null"),
        builtinType("undefined")
      ]);
    }
    if (["Exclude", "Extract", "NonNullable", "Readonly", "Record", "ReturnType", "Parameters", "ConstructorParameters", "InstanceType", "ThisParameterType", "OmitThisParameter", "Awaited", "NoInfer", "ThisType", "Uppercase", "Lowercase", "Capitalize", "Uncapitalize", "Omit", "OmitKeyof", "Pick", "Partial", "Required", "WithRequired"].includes(baseName) && typeArguments.length > 0) {
      const resolvedTypeArguments = typeArguments.map(
        (typeArgument): AnalysisType => this.typeFromTypeNameLoose(typeArgument)
      );
      const resolvedSpecial = this.resolveSpecialNamedType(baseName, resolvedTypeArguments);
      if (resolvedSpecial) {
        return resolvedSpecial;
      }
      return this.mappedObjectUtilityType(baseName, resolvedTypeArguments);
    }
    if (baseName !== "ExtractRendererOptions" || typeArguments.length !== 1) {
      return null;
    }
    return this.resolveExtractRendererOptionsType(typeArguments[0]!);
  }

  private resolveSpecialNamedType(baseName: string, typeArguments: AnalysisType[]): AnalysisType | null {
    if (
      ["Exclude", "Extract", "NonNullable", "Readonly", "Record", "ReturnType", "Parameters", "ConstructorParameters", "InstanceType", "ThisParameterType", "OmitThisParameter", "Awaited", "NoInfer", "ThisType", "Uppercase", "Lowercase", "Capitalize", "Uncapitalize", "Omit", "OmitKeyof", "Pick", "Partial", "Required", "WithRequired"].includes(baseName) &&
      typeArguments.some((typeArgument) => this.typeContainsActiveTypeParameterReference(typeArgument))
    ) {
      return namedType(baseName, typeArguments);
    }
    if (baseName === "Exclude" && typeArguments.length >= 2) {
      return this.filterUtilityTypeMembers(typeArguments[0]!, typeArguments[1]!, false);
    }
    if (baseName === "Extract" && typeArguments.length >= 2) {
      return this.filterUtilityTypeMembers(typeArguments[0]!, typeArguments[1]!, true);
    }
    if (baseName === "NonNullable") {
      return this.nonNullableUtilityType(typeArguments[0]!);
    }
    if (baseName === "Readonly") {
      if (typeArguments[0]! instanceof ArrayType) {
        const arrayArgument = typeArguments[0]! as ArrayType;
        return arrayType(arrayArgument.elementType, true);
      }
      if (typeArguments[0]! instanceof TupleType) {
        const tupleArgument = typeArguments[0]! as TupleType;
        return tupleType(tupleArgument.elements, true, tupleArgument.restIndex);
      }
      const readonlyMembers = this.membersForType(typeArguments[0]!);
      if (!readonlyMembers) return typeArguments[0]!;
      const properties = new Map<string, AnalysisType>();
      for (const [name, type] of readonlyMembers.entries()) {
        properties.set(toReadonlyPropertyName(name), type);
      }
      return this.objectTypeWithPropertyOrigins(properties, typeArguments[0]!);
    }
    if (baseName === "Record" && typeArguments.length >= 2) {
      return this.recordUtilityType(typeArguments[0]!, typeArguments[1]!);
    }
    if (baseName === "ReturnType") {
      return this.returnTypeUtilityType(typeArguments[0]!);
    }
    if (baseName === "Parameters") {
      return this.parametersUtilityType(typeArguments[0]!);
    }
    if (baseName === "ConstructorParameters") {
      return this.constructorParametersUtilityType(typeArguments[0]!);
    }
    if (baseName === "InstanceType") {
      return this.instanceTypeUtilityType(typeArguments[0]!);
    }
    if (baseName === "ThisParameterType") {
      return this.thisParameterTypeUtilityType(typeArguments[0]!);
    }
    if (baseName === "OmitThisParameter") {
      return this.omitThisParameterUtilityType(typeArguments[0]!);
    }
    if (baseName === "Awaited") {
      return this.awaitedUtilityType(typeArguments[0]!);
    }
    if (baseName === "NoInfer") {
      return typeArguments[0]!;
    }
    if (baseName === "ThisType") {
      return typeArguments[0]!;
    }
    if (baseName === "Uppercase") {
      return this.stringTransformUtilityType(typeArguments[0]!, (value) => value.toUpperCase());
    }
    if (baseName === "Lowercase") {
      return this.stringTransformUtilityType(typeArguments[0]!, (value) => value.toLowerCase());
    }
    if (baseName === "Capitalize") {
      return this.stringTransformUtilityType(
        typeArguments[0]!,
        (value) => value === "" ? value : value[0]!.toUpperCase() + value.slice(1)
      );
    }
    if (baseName === "Uncapitalize") {
      return this.stringTransformUtilityType(
        typeArguments[0]!,
        (value) => value === "" ? value : value[0]!.toLowerCase() + value.slice(1)
      );
    }
    return null;
  }

  private mappedObjectUtilityType(baseName: string, typeArguments: AnalysisType[]): AnalysisType | null {
    if (!["Omit", "OmitKeyof", "Pick", "Partial", "Required", "WithRequired"].includes(baseName)) {
      return null;
    }
    const sourceType = typeArguments[0];
    if (!sourceType) {
      return null;
    }
    const sourceMembers = this.membersForType(sourceType);
    if (!sourceMembers) {
      return null;
    }
    if (baseName === "Partial") {
      const properties = new Map<string, AnalysisType>();
      for (const [name, type] of sourceMembers) {
        properties.set(name, this.propertyTypeWithUndefined(type));
      }
      return this.objectTypeWithPropertyOrigins(properties, sourceType);
    }
    if (baseName === "Required" || (baseName === "WithRequired" && typeArguments.length < 2)) {
      const properties = new Map<string, AnalysisType>();
      for (const [name, type] of sourceMembers) {
        properties.set(name, propertyTypeWithoutUndefined(type) ?? type);
      }
      return this.objectTypeWithPropertyOrigins(properties, sourceType);
    }
    const keyType = typeArguments[1];
    if (!keyType) {
      return null;
    }
    const selectedKeys = new Set(this.stringLiteralKeysFromType(keyType));
    const properties = new Map<string, AnalysisType>();
    for (const [name, type] of sourceMembers) {
      const selected = selectedKeys.has(normalizePropertyName(name));
      if (baseName === "WithRequired") {
        properties.set(name, selected ? propertyTypeWithoutUndefined(type) ?? type : type);
      } else if ((baseName === "Pick") === selected) {
        properties.set(name, type);
      }
    }
    return this.objectTypeWithPropertyOrigins(properties, sourceType);
  }

  private propertyTypeWithUndefined(type: AnalysisType): AnalysisType {
    return propertyTypeAllowsUndefined(type) ? type : unionType([type, builtinType("undefined")]);
  }

  private filterUtilityTypeMembers(
    sourceType: AnalysisType,
    targetType: AnalysisType,
    keepAssignable: boolean
  ): AnalysisType {
    if (sourceType instanceof UnionType) {
      const filtered = sourceType.types.filter((member) => this.isTypeAssignable(member, targetType) === keepAssignable);
      return combineTypes(filtered.length > 0 ? filtered : [builtinType("never")]);
    }
    return this.isTypeAssignable(sourceType, targetType) === keepAssignable
      ? sourceType
      : builtinType("never");
  }

  private nonNullableUtilityType(sourceType: AnalysisType): AnalysisType {
    if (sourceType instanceof BuiltinType && (sourceType.name === "null" || sourceType.name === "undefined")) {
      return builtinType("never");
    }
    return removeNullishFromType(sourceType);
  }

  private recordUtilityType(
    keyType: AnalysisType | null | undefined,
    valueType: AnalysisType | null | undefined
  ): AnalysisType {
    const effectiveKeyType: AnalysisType = keyType ?? UNKNOWN_TYPE;
    const effectiveValueType: AnalysisType = valueType ?? UNKNOWN_TYPE;
    const properties = new Map<string, AnalysisType>();
    for (const key of this.stringLiteralKeysFromType(effectiveKeyType)) {
      properties.set(key, effectiveValueType);
    }
    if (effectiveKeyType instanceof BuiltinType && (effectiveKeyType.name === "string" || effectiveKeyType.name === "number" || effectiveKeyType.name === "symbol")) {
      properties.set(`[${effectiveKeyType.name}]`, effectiveValueType);
    }
    if (effectiveKeyType instanceof UnionType) {
      for (const member of effectiveKeyType.types) {
        if (member instanceof BuiltinType && (member.name === "string" || member.name === "number" || member.name === "symbol")) {
          properties.set(`[${member.name}]`, effectiveValueType);
        }
      }
    }
    return objectTypeWithProperties(properties);
  }

  private returnTypeUtilityType(sourceType: AnalysisType): AnalysisType | null {
    if (sourceType instanceof FunctionType) {
      return sourceType.returnType;
    }
    if (sourceType instanceof UnionType) {
      const returnTypes: AnalysisType[] = [];
      for (const member of sourceType.types) {
        if (member instanceof FunctionType) returnTypes.push(member.returnType);
      }
      return returnTypes.length > 0 ? combineTypes(returnTypes) : null;
    }
    return null;
  }

  private parametersUtilityType(sourceType: AnalysisType): AnalysisType | null {
    if (sourceType instanceof FunctionType) {
      return this.parameterTypesTuple(sourceType);
    }
    if (sourceType instanceof UnionType) {
      const tuples: AnalysisType[] = [];
      for (const member of sourceType.types) {
        if (member instanceof FunctionType) tuples.push(this.parameterTypesTuple(member));
      }
      return tuples.length > 0 ? combineTypes(tuples) : null;
    }
    return null;
  }

  private parameterTypesTuple(signature: FunctionType): TupleType {
    return tupleType(signature.parameters.map((parameter) =>
      parameter.optional && !parameter.rest ? this.propertyTypeWithUndefined(parameter.type) : parameter.type
    ));
  }

  private awaitedUtilityType(sourceType: AnalysisType): AnalysisType {
    if (sourceType instanceof UnionType) {
      const awaitedTypes: AnalysisType[] = [];
      let changed = false;
      for (const member of sourceType.types) {
        const awaitedType = this.awaitedUtilityType(member);
        awaitedTypes.push(awaitedType);
        changed ||= !isSameType(awaitedType, member);
      }
      return changed ? combineTypes(awaitedTypes) : sourceType;
    }
    if (sourceType instanceof BuiltinType && (sourceType.name === "any" || sourceType.name === "unknown" || sourceType.name === "null" || sourceType.name === "undefined")) {
      return sourceType;
    }
    const unwrapped = unwrapPromiseType(sourceType)
      ?? (sourceType instanceof NamedType && sourceType.name === "PromiseLike" ? namedTypeArgument(sourceType, 0) ?? UNKNOWN_TYPE : null);
    return unwrapped ? this.awaitedUtilityType(unwrapped) : sourceType;
  }

  private promiseLikeIterableValueTypeParameter(
    elementType: AnalysisType,
    typeParameters: Set<string>
  ): string | null {
    if (!(elementType instanceof UnionType)) {
      return null;
    }
    for (const member of elementType.types) {
      if (!(member instanceof NamedType) || member.name !== "PromiseLike") {
        continue;
      }
      const valueType = member.typeArguments?.[0];
      if (valueType instanceof NamedType && typeParameters.has(valueType.name)) {
        return valueType.name;
      }
    }
    return null;
  }

  private constructorParametersUtilityType(sourceType: AnalysisType): AnalysisType | null {
    const constructorType = this.constructSignatureForUtility(sourceType);
    return constructorType
      ? this.parameterTypesTuple(constructorType)
      : null;
  }

  private instanceTypeUtilityType(sourceType: AnalysisType): AnalysisType | null {
    const constructorType = this.constructSignatureForUtility(sourceType);
    return constructorType?.returnType ?? null;
  }

  private thisParameterTypeUtilityType(sourceType: AnalysisType): AnalysisType {
    if (sourceType instanceof UnionType) {
      const thisTypes = sourceType.types.map((member) => this.thisParameterTypeUtilityType(member));
      return combineTypes(thisTypes);
    }
    if (!(sourceType instanceof FunctionType)) {
      return UNKNOWN_TYPE;
    }
    const firstParameter = sourceType.parameters[0];
    return firstParameter?.name === "this" ? firstParameter.type : UNKNOWN_TYPE;
  }

  private omitThisParameterUtilityType(sourceType: AnalysisType): AnalysisType | null {
    if (sourceType instanceof UnionType) {
      const members = sourceType.types
        .map((member) => this.omitThisParameterUtilityType(member))
        .filter((member): member is AnalysisType => member !== null);
      return members.length > 0 ? combineTypes(members) : null;
    }
    if (!(sourceType instanceof FunctionType)) {
      return null;
    }
    if (sourceType.parameters[0]?.name !== "this") {
      return sourceType;
    }
    const functionSource: FunctionType = sourceType;
    return functionType(
      functionSource.parameters.slice(1),
      functionSource.returnType,
      functionSource.typeParameters,
      functionSource.typeParameterConstraints,
      functionSource.typeParameterDefaults,
      functionSource.assertion,
      functionSource.constTypeParameters
    );
  }

  private constructSignatureForUtility(sourceType: AnalysisType): FunctionType | null {
    if (sourceType instanceof NamedType) {
      const classStatement = this.classStatementsByName.get(sourceType.name);
      if (classStatement) {
        return this.classCallableTypeForNamedType(sourceType);
      }
    }
    return this.constructableTypeFrom(sourceType);
  }

  private stringTransformUtilityType(
    sourceType: AnalysisType,
    transform: (value: string) => string
  ): AnalysisType | null {
    if (sourceType instanceof LiteralType && sourceType.base === "string") {
      return literalType("string", transform(String(sourceType.value)));
    }
    if (sourceType instanceof BuiltinType && sourceType.name === "string") {
      return builtinType("string");
    }
    if (sourceType instanceof UnionType) {
      const members = sourceType.types
        .map((member) => this.stringTransformUtilityType(member, transform))
        .filter((member): member is AnalysisType => member !== null);
      return members.length > 0 ? combineTypes(members) : null;
    }
    return null;
  }

  private templateLiteralTypeFromText(typeName: string): AnalysisType | null {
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

      const placeholderValues = this.stringifiableTemplateLiteralValues(
        this.typeFromTypeNameLoose(segment.value)
      );
      if (!placeholderValues) {
        return builtinType("string");
      }

      const nextVariants: string[] = [];
      for (const variant of variants) {
        for (const placeholderValue of placeholderValues) {
          nextVariants.push(variant + placeholderValue);
        }
      }
      variants = nextVariants;
    }

    return combineTypes(variants.map((variant) => literalType("string", variant)));
  }

  private stringifiableTemplateLiteralValues(type: AnalysisType): string[] | null {
    if (type instanceof LiteralType) {
      return [String(type.value)];
    }
    if (type instanceof UnionType) {
      const values: string[] = [];
      for (const member of type.types) {
        const memberValues = this.stringifiableTemplateLiteralValues(member);
        if (!memberValues) {
          return null;
        }
        values.push(...memberValues);
      }
      return values;
    }
    if (type instanceof BuiltinType && (type.name === "string" || type.name === "number" || type.name === "boolean" || type.name === "bigint" || type.name === "long")) {
      return null;
    }
    return null;
  }

  private stringLiteralKeysFromType(type: AnalysisType | null | undefined): string[] {
    if (!type) {
      return [];
    }
    if (type instanceof LiteralType && type.base === "string") {
      return [String(type.value)];
    }
    if (type instanceof UnionType) {
      const keys: string[] = [];
      for (const member of type.types) {
        keys.push(...this.stringLiteralKeysFromType(member));
      }
      return keys;
    }
    return [];
  }

  private normalizeLooseNamedTypeReference(baseName: string): string {
    const separator = baseName.lastIndexOf(".");
    if (separator < 0) {
      return baseName;
    }
    const enumName = baseName.slice(0, separator);
    const enumeration = this.enumStatementsByName.get(enumName);
    if (enumeration) {
      const memberName = baseName.slice(separator + 1);
      return this.enumMemberNamed(enumeration, memberName) ? enumName : baseName;
    }
    if (
      this.classStatementsByName.has(baseName)
      || this.interfaceStatementsByName.has(baseName)
      || this.enumStatementsByName.has(baseName)
      || this.typeAliasStatementsByName.has(baseName)
      || this.namespaceStatementsByName.has(baseName)
    ) {
      return baseName;
    }
    const segments = baseName.split(".");
    const lastSegment = segments.length > 0 ? segments[segments.length - 1]!.trim() : "";
    if (lastSegment === "") {
      return baseName;
    }
    if (
      this.classStatementsByName.has(lastSegment)
      || this.interfaceStatementsByName.has(lastSegment)
      || this.enumStatementsByName.has(lastSegment)
      || this.typeAliasStatementsByName.has(lastSegment)
      || this.namespaceStatementsByName.has(lastSegment)
    ) {
      return lastSegment;
    }
    const qualifiedCandidates = new Set<string>();
    const registryKeyGroups = [
      [...this.classStatementsByName.keys()],
      [...this.interfaceStatementsByName.keys()],
      [...this.enumStatementsByName.keys()],
      [...this.typeAliasStatementsByName.keys()],
      [...this.namespaceStatementsByName.keys()]
    ];
    for (const registryKeys of registryKeyGroups) {
      for (const candidate of registryKeys) {
        if (candidate.endsWith(`.${lastSegment}`)) {
          qualifiedCandidates.add(candidate);
        }
      }
    }
    if (qualifiedCandidates.size === 1) {
      return [...qualifiedCandidates][0]!;
    }
    return baseName;
  }

  private resolveExtractRendererOptionsType(typeArgumentText: string): AnalysisType | null {
    const defaultOptionTypes = this.rendererSystemDefaultOptionTypes(typeArgumentText, new Set<string>());
    if (!defaultOptionTypes || defaultOptionTypes.length === 0) {
      return null;
    }
    return intersectionType(defaultOptionTypes);
  }

  private rendererSystemDefaultOptionTypes(typeQueryText: string, visited: Set<string>): AnalysisType[] | null {
    const systemListName = this.systemListNameFromTypeQuery(typeQueryText);
    if (!systemListName || visited.has(systemListName)) {
      return null;
    }
    visited.add(systemListName);

    const systemListDeclaration = this.varStatementsByName.get(systemListName);
    const systemListTypeAnnotation = systemListDeclaration?.typeAnnotation?.name;
    if (!systemListTypeAnnotation) {
      return null;
    }

    const normalizedListType = stripEnclosingTypeParens(systemListTypeAnnotation.trim());
    const arraySuffix = splitArraySuffixTypeName(normalizedListType) as ArraySuffixTypeName | null;
    const arrayElementTypeName = arraySuffix ? arraySuffix.elementTypeName : normalizedListType;
    const unionSource = stripEnclosingTypeParens(arrayElementTypeName);
    const systemTypeQueries = splitTopLevelTypeText(unionSource, "|").map((part) => stripEnclosingTypeParens(part.trim()));

    const optionTypes: AnalysisType[] = [];
    for (const systemTypeQuery of systemTypeQueries) {
      const systemClassName = this.systemListNameFromTypeQuery(systemTypeQuery);
      if (!systemClassName) {
        continue;
      }
      const systemClass = this.classStatementsByName.get(systemClassName);
      const defaultOptionsMember = systemClass ? systemClass.members.find((member): member is ClassFieldMember =>
        member.isStatic === true &&
        member instanceof ClassFieldMember &&
        member.name.name === "defaultOptions"
      ) : undefined;
      const defaultOptionsType = defaultOptionsMember
        ? this.typeFromAnnotationLoose(defaultOptionsMember.typeAnnotation)
        : null;
      if (defaultOptionsType) {
        optionTypes.push(defaultOptionsType);
      }
    }

    return optionTypes.length > 0 ? optionTypes : null;
  }

  private systemListNameFromTypeQuery(typeQueryText: string): string | null {
    const normalized = stripEnclosingTypeParens(typeQueryText.trim());
    const directMatch = /^typeof\s+([A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*)$/.exec(normalized);
    if (directMatch?.[1]) {
      return directMatch[1];
    }
    const importedMatch = /^typeof\s+import\([^)]*\)\.([A-Za-z_$][\w$]*)$/.exec(normalized);
    return importedMatch?.[1] ?? null;
  }

  private isTypeParameterName(name: string): boolean {
    return (
      !this.typeAliasStatementsByName.has(name) &&
      !this.interfaceStatementsByName.has(name) &&
      !this.classStatementsByName.has(name) &&
      !this.enumStatementsByName.has(name) &&
      !this.namespaceStatementsByName.has(name) &&
      !BUILTIN_TYPE_NAMES.has(name as BuiltinTypeName)
    );
  }

  private expandTypeAliases(type: AnalysisType | null | undefined): AnalysisType {
    if (!type) {
      return UNKNOWN_TYPE;
    }
    if (type instanceof BuiltinType || type instanceof LiteralType || type instanceof UnknownType) return type;
    const cached = this.expandedTypesBySource.get(type);
    if (cached) {
      return cached;
    }
    if (this.typeExpansionsInProgress.has(type)) {
      return type;
    }
    const isActiveRecursiveAliasReference =
      type instanceof NamedType && this.activeTypeAliasNames.has(type.name);
    this.typeExpansionsInProgress.add(type);
    try {
      const expanded = this.expandTypeAliasesUncached(type);
      if (!isActiveRecursiveAliasReference || !isSameType(expanded, type)) {
        this.expandedTypesBySource.set(type, expanded);
      }
      return expanded;
    } finally {
      this.typeExpansionsInProgress.delete(type);
    }
  }

  private expandTypeAliasesUncached(type: AnalysisType): AnalysisType {
    if (type instanceof NamedType) {
      const namedSource = type as NamedType;
      const normalizedName = this.normalizeLooseNamedTypeReference(namedSource.name);
      if (normalizedName !== namedSource.name) {
        return this.expandTypeAliases(namedType(normalizedName, namedSource.typeArguments));
      }
      if (namedSource.name === "Awaited" && (namedSource.typeArguments?.length ?? 0) === 1) {
        const innerExpanded = this.expandTypeAliases(namedSource.typeArguments![0]!);
        if (innerExpanded instanceof NamedType) {
          const innerNamed = innerExpanded as NamedType;
          if (this.isTypeParameterName(innerNamed.name) && (innerNamed.typeArguments?.length ?? 0) === 0) {
            return namedType("Awaited", [innerNamed]);
          }
        }
        return this.evaluateAwaitedType(innerExpanded);
      }
      const sourceArguments = namedSource.typeArguments;
      const expandedArguments = sourceArguments?.map((typeArgument): AnalysisType => this.expandTypeAliases(typeArgument));
      if (expandedArguments?.length) {
        if (["Omit", "OmitKeyof", "Pick", "Partial", "Required", "WithRequired"].includes(namedSource.name)) {
          const unresolvedTypeParameter = expandedArguments.some(
            (typeArgument) => typeArgument instanceof NamedType &&
              !typeArgument.typeArguments &&
              this.isTypeParameterName(typeArgument.name)
          );
          if (!unresolvedTypeParameter) {
            const mappedObjectUtility = this.mappedObjectUtilityType(namedSource.name, expandedArguments);
            if (mappedObjectUtility) {
              return this.expandTypeAliases(mappedObjectUtility);
            }
          }
        }
        const specialResolved = this.resolveSpecialNamedType(namedSource.name, expandedArguments);
        if (specialResolved) {
          if (
            specialResolved instanceof NamedType &&
            specialResolved.name === namedSource.name &&
            specialResolved.typeArguments?.length === expandedArguments.length &&
            specialResolved.typeArguments.every((typeArgument, index) => typeArgument === expandedArguments[index])
          ) {
            return sourceArguments!.every(
              (typeArgument, index) => typeArgument === expandedArguments[index]
            ) ? namedSource : specialResolved;
          }
          return this.expandTypeAliases(specialResolved);
        }
      }
      const typeAlias = this.typeAliasForResolution(namedSource.name);
      // Declaration graphs may contain an unrelated private alias and a
      // generic class with the same spelling. A non-generic alias cannot
      // describe a reference with explicit class type arguments.
      const classReference = typeAlias && expandedArguments?.length && !typeAlias.typeParameters?.length &&
        this.classStatementsByName.get(namedSource.name)?.typeParameters?.length;
      if (!typeAlias || classReference || this.activeTypeAliasNames.has(namedSource.name)) {
        return !expandedArguments || sourceArguments!.every((argument, index) => argument === expandedArguments[index])
          ? namedSource
          : namedType(namedSource.name, expandedArguments, namedSource.interfaceDeclaration);
      }
      const aliasCacheKey = typeToString(namedSource);
      const cacheAliasExpansion = !this.typeContainsActiveTypeParameterReference(namedSource);
      const cachedAliasExpansion = cacheAliasExpansion
        ? this.expandedTypeAliasCache.get(aliasCacheKey)
        : undefined;
      if (cachedAliasExpansion) {
        return cachedAliasExpansion;
      }
      const rememberAliasExpansion = (expanded: AnalysisType): AnalysisType => {
        if (cacheAliasExpansion) {
          this.expandedTypeAliasCache.set(aliasCacheKey, expanded);
        }
        return expanded;
      };
      this.activeTypeAliasNames.add(namedSource.name);
      try {
        const substitutions = this.typeParameterSubstitutions(typeAlias.typeParameters, namedSource);
        const structuralOutputTarget = this.structuralIndexedOutputAliasTarget(
          typeAlias,
          namedSource.typeArguments ?? [],
          this.typeAliasResolutionScope(typeAlias)
        );
        if (structuralOutputTarget) {
          return rememberAliasExpansion(this.expandTypeAliases(structuralOutputTarget));
        }
        const mappedUtilityTarget = this.resolveMappedUtilityAliasTarget(typeAlias, substitutions);
        if (mappedUtilityTarget) {
          return rememberAliasExpansion(this.expandTypeAliases(mappedUtilityTarget));
        }
        const conditionalTarget = this.resolveConditionalTypeAliasTarget(
          typeAlias,
          substitutions,
          this.typeAliasResolutionScope(typeAlias)
        );
        if (
          conditionalTarget &&
          !this.typeContainsUnresolvedNamedReference(
            conditionalTarget,
            this.typeAliasResolutionScope(typeAlias),
            new Set()
          )
        ) {
          return rememberAliasExpansion(this.expandTypeAliases(conditionalTarget));
        }
        const substitutedComputedTarget = this.substitutedComputedTypeAliasTargetText(typeAlias, substitutions);
        if (substitutedComputedTarget) {
          return rememberAliasExpansion(this.expandTypeAliases(this.typeFromTypeNameLoose(substitutedComputedTarget)));
        }
        const typeParameterNames = typeParameterNameList(typeAlias.typeParameters ?? []);
        const targetType = this.withTypeParametersResult<AnalysisType>(typeParameterNames, (): AnalysisType =>
          this.typeFromTypeNameLooseWithTypeParameters(
            typeAlias.targetType.name,
            new Set(typeParameterNames)
          ) ?? UNKNOWN_TYPE
        );
        const substitutedTarget = this.substituteTypeParameters(targetType, substitutions);
        const namespaceSeparator = namedSource.name.lastIndexOf(".");
        const namespacedTarget = namespaceSeparator > 0
          ? this.qualifyNamespaceType(substitutedTarget, namedSource.name.slice(0, namespaceSeparator))
          : substitutedTarget;
        const expandedTarget = this.expandTypeAliases(namespacedTarget);
        return rememberAliasExpansion(expandedTarget);
      } finally {
        this.activeTypeAliasNames.delete(namedSource.name);
      }
    }

    if (type instanceof ArrayType) {
      const elementType = this.expandTypeAliases(type.elementType);
      return elementType === type.elementType ? type : arrayType(elementType, type.isReadonly === true);
    }

    if (type instanceof RangeType) {
      const elementType = this.expandTypeAliases(type.elementType);
      return elementType === type.elementType ? type : rangeType(elementType);
    }

    if (type instanceof FunctionType) {
      const localTypeParameters = type.typeParameters?.length ? new Set(type.typeParameters) : undefined;
      const expandNestedType = (nestedType: AnalysisType): AnalysisType =>
        localTypeParameters && this.typeContainsTypeParameterReference(nestedType, localTypeParameters)
          ? nestedType
          : this.expandTypeAliases(nestedType);
      let parameters = type.parameters;
      for (let index = 0; index < type.parameters.length; index += 1) {
        const parameter = type.parameters[index]!;
        const expanded = expandNestedType(parameter.type);
        if (expanded === parameter.type) continue;
        if (parameters === type.parameters) parameters = [...parameters];
        parameters[index] = new FunctionTypeParameter(
          parameter.name, expanded, parameter.receiver, parameter.optional, parameter.rest
        );
      }
      const expandedConstraints = this.expandAliasProperties(type.typeParameterConstraints, expandNestedType);
      const expandedDefaults = this.expandAliasProperties(type.typeParameterDefaults, expandNestedType);
      const returnType = expandNestedType(type.returnType);
      const assertionType = type.assertion?.type ? this.expandTypeAliases(type.assertion.type) : undefined;
      const assertion = type.assertion && assertionType !== undefined && assertionType !== type.assertion.type
        ? { target: type.assertion.target, type: assertionType }
        : type.assertion;
      if (parameters === type.parameters && expandedConstraints === type.typeParameterConstraints &&
          expandedDefaults === type.typeParameterDefaults && returnType === type.returnType && assertion === type.assertion) {
        return type;
      }
      return functionType(parameters, returnType, type.typeParameters, expandedConstraints, expandedDefaults,
        assertion, type.constTypeParameters);
    }

    if (type instanceof ObjectType) {
      const properties = this.expandAliasProperties(type.properties, (property) => this.expandTypeAliases(property));
      return !properties || properties === type.properties ? type : objectTypeWithProperties(properties, type.propertyOwnerTypeNames);
    }

    return type;
  }

  private expandAliasProperties(
    source: ReadonlyMap<string, AnalysisType> | undefined,
    transform: (type: AnalysisType) => AnalysisType
  ): ReadonlyMap<string, AnalysisType> | undefined {
    if (!source) return undefined;
    let expanded: Map<string, AnalysisType> | undefined;
    for (const [name, type] of source) {
      const result = transform(type);
      if (result === type) continue;
      expanded ??= new Map(source);
      expanded.set(name, result);
    }
    return expanded ?? source;
  }

  private specializeMethod(
    method: FunctionType,
    substitutions: Map<string, AnalysisType>,
    declaration: ClassMethodMember | InterfaceMethodMember,
    typeParameters: readonly string[]
  ): AnalysisType {
    // Method type parameters bind inside the class or interface scope.
    if (method.typeParameters?.some((name) => substitutions.has(name))) {
      substitutions = new Map(substitutions);
      for (const name of method.typeParameters) substitutions.delete(name);
    }
    const specialized = this.substituteTypeParameters(method, substitutions);
    if (specialized instanceof FunctionType) {
      specialized.methodOrigin = { declaration, typeParameters };
    }
    return specialized;
  }

  private typeParameterSubstitutions(
    typeParameters: readonly TypeParameter[] | undefined,
    type: NamedType
  ): Map<string, AnalysisType> {
    const substitutions = new Map<string, AnalysisType>();
    if (!typeParameters) return substitutions;
    const typeArguments = type.typeArguments ?? [];
    for (let i = 0; i < typeParameters.length; i += 1) {
      const typeParameter = typeParameters[i];
      const parameterName = typeParameter?.name.name;
      if (!parameterName) {
        continue;
      }
      const provided = typeArguments[i];
      if (provided) {
        substitutions.set(parameterName, provided);
        continue;
      }
      const fallback = typeParameter?.defaultType;
      substitutions.set(parameterName, fallback
        ? this.resolveConditionalTypeText(fallback.name, substitutions, this.bound.rootScope)
          ?? this.substituteTypeParameters(this.typeFromTypeNameLoose(fallback.name), substitutions)
        : namedType(parameterName));
    }
    return substitutions;
  }

  private substituteTypeParameter(sourceType: AnalysisType, name: string, type: AnalysisType): AnalysisType {
    const substitutions = new Map<string, AnalysisType>();
    substitutions.set(name, type);
    return this.substituteTypeParameters(sourceType, substitutions);
  }

  private substituteTypeParameters(
    sourceType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType {
    const cacheable =
      sourceType instanceof ObjectType ||
      sourceType instanceof UnionType ||
      sourceType instanceof IntersectionType ||
      sourceType instanceof TupleType ||
      sourceType instanceof ArrayType ||
      sourceType instanceof RangeType ||
      (sourceType instanceof NamedType && (sourceType.typeArguments?.length ?? 0) > 0);
    if (!cacheable || substitutions.size === 0) {
      return this.substituteTypeParametersUncached(sourceType, substitutions);
    }
    const cacheKeyParts: string[] = [];
    for (const name of substitutions.keys()) {
      cacheKeyParts.push(`${name}=${this.analysisTypeId(substitutions.get(name)!)}`);
    }
    const cacheKey = cacheKeyParts.sort().join(";");
    const cached = this.substitutedTypesBySource.get(sourceType)?.get(cacheKey);
    if (cached) {
      return cached;
    }
    const inProgress = this.typeSubstitutionsInProgress.get(sourceType) ?? new Set<string>();
    if (inProgress.has(cacheKey)) {
      return sourceType;
    }
    inProgress.add(cacheKey);
    this.typeSubstitutionsInProgress.set(sourceType, inProgress);
    try {
      const substituted = this.substituteTypeParametersUncached(sourceType, substitutions);
      const sourceCache = this.substitutedTypesBySource.get(sourceType) ?? new Map<string, AnalysisType>();
      sourceCache.set(cacheKey, substituted);
      this.substitutedTypesBySource.set(sourceType, sourceCache);
      return substituted;
    } finally {
      inProgress.delete(cacheKey);
    }
  }

  private substituteTypeParametersUncached(
    sourceType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType {
    if (sourceType instanceof NamedType) {
      const namedSource = sourceType as NamedType;
      const namedSourceText = typeToString(namedSource);
      if (parseConditionalTypeText(namedSourceText)) {
        const substitutionNames = new Set<string>();
        for (const name of substitutions.keys()) {
          substitutionNames.add(name);
        }
        const identityTypeParameter = this.identityTypeParameterInConditionalTypeText(
          namedSourceText,
          substitutionNames
        );
        const identitySubstitution = identityTypeParameter
          ? substitutions.get(identityTypeParameter)
          : undefined;
        if (
          identityTypeParameter
          && identitySubstitution
          && !this.typeContainsTypeParameterReference(
            identitySubstitution,
            new Set([identityTypeParameter])
          )
        ) {
          return identitySubstitution;
        }
        const substitutedConditionalText = this.substituteTypeParametersInComputedName(
          namedSourceText,
          substitutions
        );
        if (substitutedConditionalText !== namedSourceText) {
          return this.resolveConditionalTypeText(
            substitutedConditionalText,
            new Map(),
            this.bound.rootScope
          ) ?? namedType(substitutedConditionalText);
        }
      }
      if (!namedSource.typeArguments || namedSource.typeArguments.length === 0) {
        const directSubstitution = substitutions.get(namedSource.name);
        if (directSubstitution) {
          return directSubstitution;
        }
        const keyofTargetText = namedSource.name.startsWith("keyof ")
          ? namedSource.name.slice("keyof ".length).trim()
          : null;
        const keyofIndexedAccess = keyofTargetText
          ? splitIndexedAccessTypeName(keyofTargetText)
          : null;
        if (keyofIndexedAccess) {
          const objectType = substitutions.get(keyofIndexedAccess.objectTypeName.trim())
            ?? this.typeFromTypeNameLooseWithSubstitutions(keyofIndexedAccess.objectTypeName, substitutions);
          const indexType = substitutions.get(keyofIndexedAccess.indexTypeName.trim())
            ?? this.typeFromTypeNameLooseWithSubstitutions(keyofIndexedAccess.indexTypeName, substitutions);
          const indexedType = this.expandTypeAliases(this.indexedAccessType(objectType, indexType));
          return this.keyofType(indexedType);
        }
        const directKeyofParameter = /^keyof\s+([A-Za-z_$][\w$]*)$/.exec(namedSource.name)?.[1];
        const directKeyofSubstitution = directKeyofParameter
          ? substitutions.get(directKeyofParameter)
          : undefined;
        if (directKeyofSubstitution) {
          return this.keyofType(this.expandTypeAliases(directKeyofSubstitution));
        }
        const substitutedComputedName = this.substituteTypeParametersInComputedName(namedSource.name, substitutions);
        if (substitutedComputedName !== namedSource.name) {
          const substitutedComputedType = namedType(substitutedComputedName);
          if (this.typeContainsActiveTypeParameterReference(substitutedComputedType)) {
            return substitutedComputedType;
          }
          return this.resolveConditionalTypeText(substitutedComputedName, new Map(), this.bound.rootScope)
            ?? this.resolveMappedUtilityTypeText(substitutedComputedName, new Map())
            ?? this.typeFromTypeNameLoose(substitutedComputedName);
        }
        return namedSource;
      }
      if (namedSource.name === "Awaited" && namedSource.typeArguments.length === 1) {
        const inner = this.substituteTypeParameters(namedSource.typeArguments[0]!, substitutions);
        return this.evaluateAwaitedType(inner);
      }
      return namedType(
        namedSource.name,
        namedSource.typeArguments.map((typeArgument: AnalysisType): AnalysisType =>
          this.substituteTypeParameters(typeArgument, substitutions)
        ),
        namedSource.interfaceDeclaration
      );
    }

    if (sourceType instanceof ArrayType) {
      const arraySource = sourceType as ArrayType;
      return arrayType(this.substituteTypeParameters(arraySource.elementType, substitutions), arraySource.isReadonly === true);
    }

    if (sourceType instanceof RangeType) {
      const rangeSource = sourceType as RangeType;
      return rangeType(this.substituteTypeParameters(rangeSource.elementType, substitutions));
    }

    if (sourceType instanceof ObjectType) {
      const objectSource = sourceType as ObjectType;
      const substitutedProperties = new Map<string, AnalysisType>();
      for (const propertyName of objectSource.properties.keys()) {
        substitutedProperties.set(
          propertyName,
          this.substituteTypeParameters(objectSource.properties.get(propertyName)!, substitutions)
        );
      }
      return objectTypeWithProperties(
        substitutedProperties,
        objectSource.propertyOwnerTypeNames
      );
    }
    if (sourceType instanceof FunctionType) {
      const functionSource = sourceType as FunctionType;
      const nestedTypeParameters = functionSource.typeParameters ?? [];
      if (nestedTypeParameters.length > 0 && !this.activeTypeParameterScopes.some((scope) =>
        nestedTypeParameters.every((name) => scope.has(name))
      )) {
        return this.withTypeParametersResult<AnalysisType>(nestedTypeParameters, () =>
          this.substituteTypeParameters(functionSource, substitutions)
        );
      }
      const substitutedConstraints = this.transformTypeMap(
        functionSource.typeParameterConstraints,
        (constraint) => this.substituteTypeParameters(constraint, substitutions)
      );
      const substitutedDefaults = this.transformTypeMap(
        functionSource.typeParameterDefaults,
        (defaultType) => this.substituteTypeParameters(defaultType, substitutions)
      );
      const parameters: FunctionTypeParameter[] = [];
      for (const parameter of functionSource.parameters) {
        parameters.push(new FunctionTypeParameter(
          parameter.name,
          this.substituteTypeParameters(parameter.type, substitutions),
          parameter.receiver || undefined,
          parameter.optional,
          parameter.rest || undefined
        ));
      }
      return functionType(
        parameters,
        this.substituteTypeParameters(functionSource.returnType, substitutions),
        functionSource.typeParameters,
        substitutedConstraints,
        substitutedDefaults,
        functionSource.assertion
          ? {
              target: functionSource.assertion.target,
              ...(functionSource.assertion.type
                ? { type: this.substituteTypeParameters(functionSource.assertion.type, substitutions) }
                : {})
            }
          : undefined,
        functionSource.constTypeParameters
      );
    }

    if (sourceType instanceof UnionType) {
      const unionSource = sourceType as UnionType;
      return unionType(unionSource.types.map(
        (type: AnalysisType): AnalysisType => this.substituteTypeParameters(type, substitutions)
      ));
    }

    if (sourceType instanceof IntersectionType) {
      const intersectionSource = sourceType as IntersectionType;
      return this.intersectionWithNonNullishObjectIdentity(intersectionSource.types.map(
        (type: AnalysisType): AnalysisType => this.substituteTypeParameters(type, substitutions)
      ));
    }

    if (sourceType instanceof TupleType) {
      const tupleSource = sourceType as TupleType;
      return tupleType(
        tupleSource.elements.map(
          (element: AnalysisType): AnalysisType => this.substituteTypeParameters(element, substitutions)
        ),
        tupleSource.isReadonly === true, tupleSource.restIndex
      );
    }

    return sourceType;
  }

  private substituteTypeParametersDeferred(
    sourceType: AnalysisType,
    substitutions: Map<string, AnalysisType>
  ): AnalysisType {
    if (sourceType instanceof NamedType) {
      if (!sourceType.typeArguments || sourceType.typeArguments.length === 0) {
        const directSubstitution = substitutions.get(sourceType.name);
        if (directSubstitution) {
          return directSubstitution;
        }
        const substitutedName = this.substituteTypeParametersInComputedName(sourceType.name, substitutions);
        if (substitutedName === sourceType.name) {
          return sourceType;
        }
        return this.resolveMappedUtilityTypeText(substitutedName, new Map())
          ?? this.typeFromComputedTypeNameLoose(substitutedName)
          ?? namedType(substitutedName);
      }
      return namedType(
        sourceType.name,
        sourceType.typeArguments.map((argument) => this.substituteTypeParametersDeferred(argument, substitutions))
      );
    }
    if (sourceType instanceof ArrayType) {
      return arrayType(
        this.substituteTypeParametersDeferred(sourceType.elementType, substitutions),
        sourceType.isReadonly === true
      );
    }
    if (sourceType instanceof RangeType) {
      return rangeType(this.substituteTypeParametersDeferred(sourceType.elementType, substitutions));
    }
    if (sourceType instanceof ObjectType) {
      return objectTypeWithProperties(
        this.transformTypeMap(
          sourceType.properties,
          (propertyType) => this.substituteTypeParametersDeferred(propertyType, substitutions)
        )!,
        sourceType.propertyOwnerTypeNames
      );
    }
    if (sourceType instanceof FunctionType) {
      const nestedTypeParameters = new Set(sourceType.typeParameters ?? []);
      const outerSubstitutions = new Map<string, AnalysisType>();
      for (const name of substitutions.keys()) {
        if (nestedTypeParameters.has(name)) {
          continue;
        }
        const substitution = substitutions.get(name);
        if (substitution) {
          outerSubstitutions.set(name, substitution);
        }
      }
      const contextualResult = sourceType.returnType instanceof NamedType
        ? outerSubstitutions.get(sourceType.returnType.name)
        : undefined;
      return functionType(
        sourceType.parameters.map((parameter) => new FunctionTypeParameter(
          parameter.name,
          this.substituteTypeParametersDeferred(parameter.type, outerSubstitutions),
          parameter.receiver || undefined,
          parameter.optional,
          parameter.rest || undefined
        )),
        contextualResult instanceof TupleType ? contextualResult : sourceType.returnType,
        sourceType.typeParameters,
        sourceType.typeParameterConstraints,
        sourceType.typeParameterDefaults,
        sourceType.assertion,
        sourceType.constTypeParameters
      );
    }
    if (sourceType instanceof UnionType) {
      return unionType(sourceType.types.map((member) => this.substituteTypeParametersDeferred(member, substitutions)));
    }
    if (sourceType instanceof IntersectionType) {
      return this.intersectionWithNonNullishObjectIdentity(
        sourceType.types.map((member) => this.substituteTypeParametersDeferred(member, substitutions))
      );
    }
    if (sourceType instanceof TupleType) {
      return tupleType(
        sourceType.elements.map((element) => this.substituteTypeParametersDeferred(element, substitutions)),
        sourceType.isReadonly === true, sourceType.restIndex
      );
    }
    return sourceType;
  }

  private evaluateAwaitedType(inner: AnalysisType): AnalysisType {
    const seen = new Set<AnalysisType>();
    let current = inner;
    while (current instanceof NamedType) {
      if (seen.has(current)) return current;
      seen.add(current);
      if ((current.name !== "Promise" && current.name !== "PromiseLike") || current.typeArguments?.length !== 1) {
        return current;
      }
      current = current.typeArguments[0]!;
    }
    return current;
  }

  private substituteTypeParametersInComputedName(
    typeName: string,
    substitutions: Map<string, AnalysisType>
  ): string {
    if (!substitutions.size) return typeName;
    // Replace each original identifier once, preserving quoted literal types.
    // For Pair<B, number>, replacing A with B must not rewrite that B again.
    return typeName.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[A-Za-z_$][\w$]*/g, (name) => {
      const substitution = substitutions.get(name);
      if (!substitution) return name;
      const text = typeToString(substitution);
      return substitution instanceof UnionType
        || substitution instanceof IntersectionType
        || substitution instanceof FunctionType
        ? `(${text})`
        : text;
    });
  }

  private resolveFunctionTypeAnnotation(typeName: string, node: Node, scope: Scope): AnalysisType | null {
    const parsed = parseFunctionTypeAnnotation(typeName);
    if (!parsed) {
      return null;
    }
    return this.withTypeParametersResult(parsed.typeParameters ?? [], () => {
      const parameters: FunctionTypeParameter[] = parsed.receiverTypeName
        ? [new FunctionTypeParameter(
            "this",
            this.resolveTypeNameText(parsed.receiverTypeName, node, scope, false),
            true
          )]
        : [];
      parameters.push(...parsed.parameters.map((parameter) => new FunctionTypeParameter(
        parameter.name,
        this.resolveTypeNameText(parameter.typeName, node, scope, false),
        undefined,
        parameter.optional || undefined,
        parameter.rest || undefined
      )));
      const constraints = new Map<string, AnalysisType>();
      if (parsed.typeParameterConstraints) {
        for (const name of Object.keys(parsed.typeParameterConstraints)) {
          const constraintTypeName = parsed.typeParameterConstraints[name];
          if (constraintTypeName !== undefined) {
            constraints.set(name, this.resolveTypeNameText(constraintTypeName, node, scope, false));
          }
        }
      }
      const defaults = new Map<string, AnalysisType>();
      if (parsed.typeParameterDefaults) {
        for (const name of Object.keys(parsed.typeParameterDefaults)) {
          const defaultTypeName = parsed.typeParameterDefaults[name];
          if (defaultTypeName !== undefined) {
            defaults.set(name, this.resolveTypeNameText(defaultTypeName, node, scope, false));
          }
        }
      }
      return functionType(
        parameters,
        parseTypePredicateTarget(parsed.returnTypeName)
          ? namedType(parsed.returnTypeName)
          : this.resolveTypeNameText(parsed.returnTypeName, node, scope, false),
        parsed.typeParameters,
        constraints.size > 0 ? constraints : undefined,
        defaults.size > 0 ? defaults : undefined,
        this.assertionTypeFromText(parsed.returnTypeName, scope)
      );
    });
  }

  private canonicalIndexPropertyName(propertyName: string): string {
    const indexName = normalizeIndexSignaturePropertyName(propertyName);
    if (!indexName) {
      return propertyName;
    }
    const keyName = indexName.slice(1, -1);
    const keyType = this.expandTypeAliases(namedType(keyName));
    if (!(keyType instanceof BuiltinType) || keyType.name === keyName) {
      return propertyName;
    }
    return `[${keyType.name}]`;
  }

  private resolveObjectTypeAnnotation(typeName: string, node: Node, scope: Scope): AnalysisType | null {
    const members = parseObjectTypeAnnotation(typeName);
    if (!members) {
      return null;
    }
    const properties = new Map<string, AnalysisType>();
    const callSignatures: FunctionType[] = [];
    for (const member of members) {
      if (member.callSignature) {
        const callSignature = this.resolveFunctionTypeAnnotation(member.typeName, node, scope);
        if (callSignature instanceof FunctionType) {
          callSignatures.push(callSignature);
        }
        continue;
      }
      const propertyType = this.resolveTypeNameText(member.typeName, node, scope, false);
      const indexPropertyName = this.canonicalIndexPropertyName(member.name);
      const propertyName = member.readonly ? toReadonlyPropertyName(indexPropertyName) : indexPropertyName;
      const resolvedPropertyType = member.optional
        ? unionType([propertyType, builtinType("undefined")])
        : propertyType;
      const existingPropertyType = properties.get(propertyName);
      properties.set(propertyName, existingPropertyType
        ? unionType([existingPropertyType, resolvedPropertyType])
        : resolvedPropertyType);
    }
    const objectType = objectTypeWithProperties(properties);
    if (callSignatures.length === 0) {
      return objectType;
    }
    const callableType: AnalysisType = callSignatures.length === 1
      ? callSignatures[0]!
      : unionType(callSignatures);
    return properties.size === 0
      ? callableType
      : intersectionType([callableType, objectType]);
  }

  private functionTypeFromAnnotationText(
    typeName: string,
    localTypeParameterNames?: ReadonlySet<string>,
    contextualThisType?: string | NamedType
  ): AnalysisType | null {
    const parsed = parseFunctionTypeAnnotation(stripEnclosingTypeParens(typeName.trim()));
    if (!parsed) {
      return null;
    }
    const nestedTypeParameterNames = new Set<string>();
    if (localTypeParameterNames) {
      for (const name of localTypeParameterNames) {
        nestedTypeParameterNames.add(name);
      }
    }
    for (const name of parsed.typeParameters ?? []) {
      nestedTypeParameterNames.add(name);
    }
    const resolveNestedType = (nestedTypeName: string): AnalysisType =>
      nestedTypeParameterNames.size > 0
        ? this.typeFromTypeNameLooseWithTypeParameters(
            nestedTypeName,
            nestedTypeParameterNames,
            contextualThisType
          ) ?? UNKNOWN_TYPE
        : this.typeFromTypeNameLoose(nestedTypeName);
    const parsedAssertion = parseAssertionTypePredicateText(parsed.returnTypeName) as AssertionTypePredicateText | null;
    const parameters: FunctionTypeParameter[] = [];
    if (parsed.receiverTypeName) {
      parameters.push(new FunctionTypeParameter(
        "this",
        resolveNestedType(parsed.receiverTypeName),
        true
      ));
    }
    for (const parameter of parsed.parameters) {
      parameters.push(new FunctionTypeParameter(
        parameter.name,
        resolveNestedType(parameter.typeName),
        undefined,
        parameter.optional === true,
        parameter.rest === true
      ));
    }
    const resolvedReturnType = resolveNestedType(parsed.returnTypeName);
    let resolvedTypeParameterConstraints: Map<string, AnalysisType> | undefined;
    if (parsed.typeParameterConstraints) {
      const constraints = new Map<string, AnalysisType>();
      for (const name of Object.keys(parsed.typeParameterConstraints)) {
        const constraintTypeName = parsed.typeParameterConstraints[name];
        if (constraintTypeName !== undefined) {
          constraints.set(name, resolveNestedType(constraintTypeName));
        }
      }
      if (constraints.size > 0) {
        resolvedTypeParameterConstraints = constraints;
      }
    }
    let resolvedTypeParameterDefaults: Map<string, AnalysisType> | undefined;
    if (parsed.typeParameterDefaults) {
      const defaults = new Map<string, AnalysisType>();
      for (const name of Object.keys(parsed.typeParameterDefaults)) {
        const defaultTypeName = parsed.typeParameterDefaults[name];
        if (defaultTypeName !== undefined) {
          defaults.set(name, resolveNestedType(defaultTypeName));
        }
      }
      if (defaults.size > 0) {
        resolvedTypeParameterDefaults = defaults;
      }
    }
    return functionType(
      parameters,
      resolvedReturnType,
      parsed.typeParameters,
      resolvedTypeParameterConstraints,
      resolvedTypeParameterDefaults,
      parsedAssertion
        ? {
            target: parsedAssertion.targetText,
            ...(parsedAssertion.assertedTypeText
              ? { type: resolveNestedType(parsedAssertion.assertedTypeText) }
              : {})
          }
        : undefined
    );
  }

  private enumMappedTypeFromText(text: string): AnalysisType | null {
    if (!text.startsWith("{") || !text.endsWith("}")) return null;
    const mapped = parseMappedTypeMemberText(text.slice(1, -1).trim());
    return mapped && this.enumStatementsByName.has(mapped.keySourceText.trim())
      ? this.resolveMappedUtilityTypeText(text, new Map())
      : null;
  }

  private objectTypeFromAnnotationText(
    typeName: string,
    localParameters?: ReadonlySet<string>,
    preserveIndexes = false
  ): AnalysisType | null {
    const text = stripEnclosingTypeParens(typeName.trim());
    const enumMappedType = this.enumMappedTypeFromText(text);
    if (enumMappedType) return enumMappedType;
    const members = parseObjectTypeAnnotation(text);
    if (!members) {
      return null;
    }
    const properties = new Map<string, AnalysisType>();
    const callSignatures: FunctionType[] = [];
    const activeTypeParameterNames = new Set(
      [...this.activeTypeParameterScopes.flatMap((scope) => [...scope]), ...(localParameters ?? [])]
    );
    for (const member of members) {
      if (member.callSignature) {
        const callSignature = this.functionTypeFromAnnotationText(member.typeName);
        if (callSignature instanceof FunctionType) {
          callSignatures.push(callSignature);
        }
        continue;
      }
      const propertyType = activeTypeParameterNames.size > 0
        ? this.typeFromTypeNameLooseWithTypeParameters(member.typeName, activeTypeParameterNames, undefined, preserveIndexes) ?? UNKNOWN_TYPE
        : (member.typeName.includes(" extends ")
          ? this.resolveConditionalTypeText(member.typeName, new Map(), this.bound.rootScope)
          : null) ?? this.typeFromTypeNameLoose(member.typeName);
      const indexPropertyName = this.canonicalIndexPropertyName(member.name);
      const propertyName = member.readonly ? toReadonlyPropertyName(indexPropertyName) : indexPropertyName;
      const resolvedPropertyType = member.optional
        ? unionType([propertyType, builtinType("undefined")])
        : propertyType;
      const existingPropertyType = properties.get(propertyName);
      properties.set(propertyName, existingPropertyType
        ? unionType([existingPropertyType, resolvedPropertyType])
        : resolvedPropertyType);
    }
    const objectType = objectTypeWithProperties(properties);
    if (callSignatures.length === 0) {
      return objectType;
    }
    const callableType: AnalysisType = callSignatures.length === 1
      ? callSignatures[0]!
      : unionType(callSignatures);
    return properties.size === 0
      ? callableType
      : intersectionType([callableType, objectType]);
  }

}
