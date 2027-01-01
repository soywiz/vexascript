import { NodeKind } from "compiler/syntax/ast";
import type { ClassStatement, Identifier, JsxAttribute, JsxElement, MemberExpression, Node, ObjectLiteral, VarStatement } from "compiler/syntax/ast";
import type { AnalysisRange } from "./Analysis";
import type { AnalysisType, FunctionType, LiteralType } from "./types";
import type { AnalysisIssueCode, AnalysisIssueData } from "./issueCodes";

export type AnalysisSymbolKind = "variable" | "parameter" | "function" | "class" | "method" | "annotation";
export type AnalysisValueType = string;

export class AnalysisSymbol {
  /** Stable property name for a const string or number, even when its displayed type widens. */
  constantKey?: string;
  /** A primitive constant can satisfy a literal context without changing its default type. */
  constantLiteral?: LiteralType;

  constructor(
    public name: string,
    public kind: AnalysisSymbolKind,
    public node: Node,
    public declaredOffset: number = -1,
    public isReadonly?: boolean,
    public implicitReceiver?: boolean,
    public implicitReceiverClassName?: string,
    /** Set when this implicit receiver symbol is a user-defined extension method/property on a receiver type. */
    public implicitReceiverExtensionReceiver?: string,
    public type?: AnalysisType,
    public valueType: AnalysisValueType = "unknown"
  ) {}
}

export interface AnalysisIssue {
  message: string;
  node: Node;
  range?: AnalysisRange;
  code?: AnalysisIssueCode;
  data?: AnalysisIssueData;
  severity?: "error" | "warning";
}

export class Scope {
  constructor(
    public node: Node,
    public symbols: Map<string, AnalysisSymbol>,
    public children: Scope[],
    public parent?: Scope,
    public narrowedExpressionTypes?: Map<string, AnalysisType | null>
  ) {}
}

export class FlowLabel {
  constructor(public name: string, public allowsContinue: boolean) {}
}

export class FlowContext {
  constructor(
    public loopDepth: number,
    public switchDepth: number,
    public labels?: FlowLabel[],
    public expectedReturnType?: AnalysisType,
    public inAsync?: boolean,
    public inGenerator?: boolean,
    public contextualVoidReturn?: boolean
  ) {}
}

export interface BoundAnalysis {
  rootScope: Scope;
  scopeByNode: WeakMap<Node, Scope>;
  issues: AnalysisIssue[];
  explicitlyUnknownIdentifiers: WeakSet<Node>;
  assignmentCounts: Map<string, number>;
}

export function resolveScopeSymbol(
  name: string,
  scope: Scope,
  usageOffset: number | undefined,
  typeScriptSource = false,
): AnalysisSymbol | null {
  let current: Scope | undefined = scope;
  let crossedFunctionBoundary = false;
  while (current) {
    const implicitClassMember = typeScriptSource &&
      (current.node.kind === NodeKind.ClassStatement || current.node.kind === NodeKind.ClassExpression) &&
      name !== "this" && name !== "super";
    const symbol = implicitClassMember ? undefined : current.symbols.get(name);
    if (symbol) {
      if (!current.parent || crossedFunctionBoundary || symbol.kind === "function" || symbol.implicitReceiver === true ||
          usageOffset === undefined || symbol.declaredOffset < 0 || symbol.declaredOffset <= usageOffset) {
        return symbol;
      }
    }
    if (!crossedFunctionBoundary) {
      switch (current.node.kind) {
        case NodeKind.ArrowFunctionExpression:
        case NodeKind.FunctionExpression:
        case NodeKind.FunctionStatement:
        case NodeKind.ClassMethodMember:
          crossedFunctionBoundary = true;
          break;
      }
    }
    current = current.parent;
  }
  return null;
}

export class IdentifierResolution {
  constructor(public identifier: Identifier, public symbol: AnalysisSymbol) {}
}

export class JsxAttributeResolution {
  constructor(
    public attribute: JsxAttribute,
    public symbol: AnalysisSymbol,
    public ownerTypeName?: string
  ) {}
}

export class JsxElementResolution {
  constructor(public element: JsxElement, public symbol: AnalysisSymbol) {}
}

export class OperatorResolution {
  constructor(public expression: Node, public symbol: AnalysisSymbol) {}
}

export class ExtensionPropertyResolution {
  constructor(
    public expression: MemberExpression,
    public declaration: VarStatement,
    public receiverTypeArguments: AnalysisType[]
  ) {}
}

export class SelectedCallResolution {
  constructor(
    public call: Node,
    public callee: Node,
    public overload: FunctionType,
    public overloadIndex: number,
    public resolvedOverload: FunctionType = overload,
    public isConstructor: boolean = false
  ) {}
}

export class ReceiverLambdaInfo {
  constructor(
    public receiverType: AnalysisType,
    public label: string,
    public implicitReceiverAlias: boolean
  ) {}
}

export interface CheckedAnalysis {
  classDeclarations: ReadonlyMap<string, ClassStatement>;
  topLevelTypeAliases: ReadonlyMap<string, AnalysisType>;
  issues: AnalysisIssue[];
  identifierResolutions: IdentifierResolution[];
  jsxAttributeResolutions: JsxAttributeResolution[];
  jsxElementResolutions: JsxElementResolution[];
  jsxIntrinsicElementSymbols: ReadonlyMap<string, AnalysisSymbol>;
  jsxPropsByElement: ReadonlyMap<JsxElement, ReadonlyMap<string, AnalysisType>>;
  operatorResolutions: OperatorResolution[];
  extensionPropertyResolutions: ExtensionPropertyResolution[];
  expressionTypes: Map<Node, AnalysisType>;
  contextualObjectLiteralProperties: ReadonlyMap<ObjectLiteral, ReadonlyMap<string, AnalysisType>>;
  /** Declaration owners resolved by the checker for existing contextual object keys. */
  contextualObjectLiteralPropertyOwnerTypeNames: ReadonlyMap<ObjectLiteral, ReadonlyMap<string, string>>;
  selectedCallResolutions: ReadonlyMap<Node, SelectedCallResolution>;
  receiverLambdas: ReadonlyMap<Node, ReceiverLambdaInfo>;
  extensionMethodsByReceiver: ReadonlyMap<string, ReadonlyMap<string, AnalysisType>>;
  // Expressions that receive an implicit `await` because they evaluate to a Promise inside a
  // `sync` function body (and were not opted out via the `go` operator or `.then`-style usage).
  autoAwaitExpressions: Set<Node>;
  // ForStatements whose iterable is an AsyncIterator/AsyncGenerator and that therefore need
  // to be emitted as `for await (... of ...)` and decorated with a suspension gutter icon.
  asyncForStatements: Set<Node>;
  // Flow-sensitive scope snapshots used by editor features such as completion.
  narrowedScopes: Scope[];
}
