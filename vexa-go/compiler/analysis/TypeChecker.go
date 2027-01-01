package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func (r *Result) statement(node syntax.Node, s *scope) {
	r.checkNodeAnnotations(node, s)
	switch node := node.(type) {
	case *syntax.Import:
		if node.DefaultImport != nil {
			r.bind(s, node.DefaultImport, node, "import", importedValueType(r.imports[node.DefaultImport.Name]))
		}
		if node.NamespaceImport != nil {
			r.bind(s, node.NamespaceImport, node, "import", importedValueType(r.imports[node.NamespaceImport.Name]))
		}
		for _, specifier := range node.Specifiers {
			name := specifier.BoundName()
			kind, valueType := "import", "any"
			imported, found := r.imports[name.Name]
			if found {
				valueType = imported.Type
				if imported.Function {
					kind = "function"
				} else if imported.Class {
					kind = "class"
					if info := imported.classInfo; info != nil {
						if r.classes[imported.Type].Declaration == nil {
							r.classes[imported.Type] = *info
							r.registerClassOperators(info.Declaration)
						}
						if name.Name != imported.Type {
							r.classes[name.Name] = *info
							valueType = name.Name
						}
					}
				} else if r.Enums[name.Name] != nil && strings.HasPrefix(valueType, "enum:") {
					valueType = "enum:" + name.Name
				}
			}
			if !found && !node.TypeOnly && !specifier.TypeOnly {
				if item := s.importedType(name.Name); item.ValueDeclaration != nil && item.ValueDeclaration.TypeAnnotation != nil {
					origin := s.importScope(item)
					imported.member = typeMember{name: item.ValueDeclaration.TypeAnnotation.Name, scope: origin}
					valueType = origin.resolveType(imported.member.name)
				}
			}
			binding := r.bind(s, name, node, kind, valueType)
			binding.member = imported.member
			binding.resultShape = imported.resultShape
			if len(imported.Overloads) > 0 {
				r.bindOverloadImport(binding, imported.Overloads)
			}
		}
	case *syntax.Label:
		if s.control.label(node.Label.Name) != nil {
			r.addIssue(node.Label, CodeSemanticError, "Duplicate active statement label '%s'", node.Label.Name)
		}
		outer := s.control.labels
		s.control.labels = &controlFlowLabel{name: node.Label.Name, loop: labelsLoop(node.Body), outer: outer}
		r.statement(node.Body, s)
		s.control.labels = outer
	case *syntax.BranchStatement:
		r.checkControlBranch(node, s.control)
	case *syntax.Class:
		r.recordImportTypes(s, node.ExtendsType)
		r.recordImportTypes(s, node.ImplementsTypes...)
		r.recordImportTypes(s, node.ExtraExtendsTypes...)
		r.recordImportTypes(s, node.ExtraImplementsTypes...)
		r.analyzeClass(node, s)
		r.validateClassicTargets(node)
	case *syntax.TypeAlias:
		if !r.skipTypeChecks {
			local := s.child()
			local.declaredTypeParameters = node.TypeParameters
			r.reportUnknownTypes(node.TargetType, local)
		}
	case *syntax.Interface:
		r.recordImportTypes(s, node.ExtendsTypes...)
		r.checkInterfaceTypes(node, s)
	case *syntax.Namespace:
		r.analyzeNamespace(node, s)
	case *syntax.Enum:
		r.analyzeEnum(node, s)
	case *syntax.Variable:
		if len(node.Declarations) > 0 {
			for _, declarator := range node.Declarations {
				r.statement(declarator, s)
			}
			return
		}
		if node.ReceiverType != nil {
			r.analyzeExtensionProperty(node, s)
			return
		}
		typeScope := s.ambientDeclarationScope(node)
		unknownType := r.reportUnknownTypes(node.TypeAnnotation, typeScope)
		if node.Delegate != nil {
			r.expression(node.Delegate, s)
			r.Delegates[node] = r.delegateKind(node.Delegate)
			valueType := r.delegateValueType(node.Delegate, s)
			r.bindPattern(node.Name, node, s, "delegate", s.annotationType(node.TypeAnnotation, valueType))
			return
		}
		if !node.Declared && node.Initializer == nil {
			switch node.DeclarationKind {
			case "const", "val":
				r.addIssue(node.Name, CodeSemanticError, "'%s' declarations must be initialized", node.DeclarationKind)
			case "var":
				if identifier, ok := node.Name.(*syntax.Identifier); ok && node.TypeAnnotation == nil {
					r.addIssue(identifier, CodeSemanticError, "Variable '%s' implicitly has an 'any' type", identifier.Name)
				}
			}
		}
		var initializing []*Binding
		if node.Initializer != nil {
			for _, name := range syntax.BindingIdentifiers(node.Name) {
				binding := r.bind(s, name, node, node.DeclarationKind, s.annotationType(node.TypeAnnotation, "any"))
				r.initializing[binding] = s.functionDepth
				initializing = append(initializing, binding)
			}
		}
		inferred := r.variableInitializer(node.Initializer, node.TypeAnnotation, s)
		for _, binding := range initializing {
			delete(r.initializing, binding)
		}
		if !r.skipTypeChecks {
			r.checkPrimitiveDestructuring(node.Name, node.Initializer, inferred)
		}
		chosen := typeScope.annotationType(node.TypeAnnotation, inferred)
		if contextual := r.contextualClassInstance(node.Initializer, chosen, s); contextual != "" {
			inferred = contextual
		}
		if !r.skipTypeChecks && !unknownType && node.TypeAnnotation != nil && node.Initializer != nil {
			r.checkVariableInitializer(node, inferred, chosen, s)
		}
		r.bindPattern(node.Name, node, s, node.DeclarationKind, chosen)
		if name, ok := node.Name.(*syntax.Identifier); ok {
			if node.TypeAnnotation != nil {
				r.Bindings[name].unresolvedType = unknownType
				r.Bindings[name].member = typeMember{name: node.TypeAnnotation.Name, scope: typeScope}
			} else {
				binding := r.Bindings[name]
				binding.member = r.typeMembers[node.Initializer]
				if node.DeclarationKind == "const" || node.DeclarationKind == "val" {
					binding.constantLiteral = r.primitiveLiteral(node.Initializer, inferred)
					if alias, ok := node.Initializer.(*syntax.Identifier); ok {
						if signatures := r.overloads[r.Bindings[alias]]; len(signatures) != 0 && signatures[0].Function.MissingBody {
							r.overloads[binding], binding.overloaded = signatures, true
						}
					}
				}
			}
		} else if binding, ok := node.Name.(*syntax.ObjectBinding); ok {
			member := r.inferenceType(node.Initializer, s)
			if node.TypeAnnotation != nil {
				member = typeMember{name: node.TypeAnnotation.Name, scope: s}
			}
			r.refineObjectBinding(binding, member)
		}
	case *syntax.Function:
		if node.Operator != "" && !r.skipTypeChecks {
			r.checkOperatorArity(node.Name, node.Operator, len(syntax.ValueParameters(node.Parameters)))
		}
		if node.ReceiverType != nil {
			s = r.extensionScope(node.ReceiverType.Name, s)
			r.bindImplicitExtensions(s, node.ReceiverType.Name, nil)
			s.declaredTypeParameters = node.TypeParameters
			if r.reportUnknownTypes(node.ReceiverType, s) {
				receiver := s.names["this"]
				receiver.unresolvedType, receiver.Type = true, "unknown"
			}
			if len(node.ReceiverTypeArguments) != 0 {
				arguments := make([]string, len(node.ReceiverTypeArguments))
				for i, argument := range node.ReceiverTypeArguments {
					arguments[i] = argument.Name
				}
				name := node.ReceiverType.Name + "<" + strings.Join(arguments, ", ") + ">"
				s.names["this"].member = typeMember{name: name, scope: s}
			}
		}
		local := r.parameterScope(node.Parameters, s, true, node.TypeParameters, node.ReturnType)
		local.hasArguments = true
		for _, parameter := range node.Parameters {
			if parameter.TypeAnnotation != nil {
				r.trackScope(parameter.TypeAnnotation, local)
			}
		}
		local.synchronous = node.Sync
		inferredResult := r.inferFunctionResult(node, local)
		if node.ReceiverType == nil && r.canUseCallableSignature(node.Body, local.returns) {
			return
		}
		r.callableBody(node.Body, node.Name, node.ReturnType, local, node.Async || node.Sync, node.Generator, node.Declared || node.MissingBody)
		if inferredResult != nil {
			*inferredResult = local.returns.inferred.result(node.Async || node.Sync)
			if binding := r.Bindings[node.Name]; binding != nil && !node.Async && !node.Sync {
				binding.resultShape = local.returns.inferred.resultShape
			}
		}
		if inference := local.returns.yield; inference != nil {
			inference.update()
			r.generators = append(r.generators, inference)
		}
	case *syntax.Block:
		local := s.child()
		r.trackScope(node, local)
		r.statements(node.Body, local)
	case *syntax.Expression:
		if node.Kind == syntax.ReturnStatement {
			r.visitReturn(node, s)
			break
		}
		r.expression(node.Expression, s)
		if call, ok := node.Expression.(*syntax.Call); ok && node.Kind == syntax.ExpressionStatement {
			r.narrowAssertionCall(call, s)
		} else if binary, ok := node.Expression.(*syntax.Binary); ok {
			if binary.Operator == "=" {
				r.narrowAfterInitialization(binary, s, typeMember{})
			} else if binary.Operator == "??=" {
				left := assertedNonNullType(r.Types[binary.Left])
				r.narrowAfterInitialization(binary, s, typeMember{name: left, scope: s})
			} else if r.Types[binary.Right] == "never" {
				r.narrowAfterLogicalGuard(binary, s)
			}
		}
	case *syntax.If:
		r.expression(node.Condition, s)
		r.statement(node.ThenBranch, r.conditionScope(node.Condition, s, true))
		r.statement(node.ElseBranch, r.conditionScope(node.Condition, s, false))
		thenExits, elseExits := r.statementStopsFlow(node.ThenBranch), r.statementStopsFlow(node.ElseBranch)
		if thenExits != elseExits {
			r.narrowCondition(node.Condition, s, elseExits)
		}
		// Only an absent else guarantees that the false path contains no writes.
		var bypass *scope
		if node.ElseBranch == nil && !thenExits {
			bypass = r.conditionScope(node.Condition, s, false)
		} else if !thenExits && !elseExits {
			bypass = s
		}
		if !thenExits {
			r.narrowAfterGuardInitialization(node.ThenBranch, s, bypass)
		}
		if node.ElseBranch != nil && !elseExits {
			r.narrowAfterGuardInitialization(node.ElseBranch, s, bypass)
		}
	case *syntax.While:
		r.expression(node.Condition, s)
		body := r.conditionScope(node.Condition, s, true)
		body.control.inLoop = true
		r.statement(node.Body, body)
	case *syntax.With:
		r.expression(node.Object, s)
		r.statement(node.Body, s.child())
	case *syntax.DoWhile:
		inLoop := s.control.inLoop
		s.control.inLoop = true
		r.statement(node.Body, s)
		s.control.inLoop = inLoop
		r.expression(node.Condition, s)
	case *syntax.Switch:
		r.expression(node.Discriminant, s)
		issueStart := len(r.Issues)
		local := s.child()
		local.control.inSwitch = true
		for i, clause := range node.Cases {
			r.expression(clause.Test, local)
			body := local
			if i == 0 || r.statementsExit(node.Cases[i-1].Consequent, true) {
				body = r.switchClauseScope(node.Discriminant, clause, node.Cases, local)
			}
			r.statements(clause.Consequent, body)
		}
		bodyIssuesEnd := len(r.Issues)
		r.checkSwitchCases(node)
		// Switch diagnostics precede the case body diagnostics.
		if switchIssues := slices.Clone(r.Issues[bodyIssuesEnd:]); len(switchIssues) > 0 {
			r.Issues = slices.Insert(r.Issues[:bodyIssuesEnd], issueStart, switchIssues...)
		}
	case *syntax.ForEach:
		local, async := r.iterationScope(node.Iterator, node.Iterable, s, node.IterationKind)
		local.control.inLoop = true
		if async || node.IsAwait {
			r.AsyncForStatements[node] = true
		}
		r.statement(node.Body, local)
	case *syntax.ForLoop:
		local := s.child()
		if _, isVariable := node.Initializer.(*syntax.Variable); isVariable {
			r.statement(node.Initializer, local)
		} else {
			r.expression(node.Initializer, local)
		}
		r.expression(node.Condition, local)
		body := r.conditionScope(node.Condition, local, true)
		body.control.inLoop = true
		r.expression(node.Update, body)
		r.statement(node.Body, body)
	case *syntax.Try:
		r.statement(node.TryBlock, s)
		if node.CatchClause != nil {
			local := s.child()
			if parameter := node.CatchClause.Parameter; parameter != nil {
				if annotation := node.CatchClause.TypeAnnotation; annotation != nil && annotation.Name != "any" && annotation.Name != "unknown" {
					r.addIssue(annotation, CodeSemanticError, "Catch parameter type must be 'any' or 'unknown'")
				}
				r.bindPattern(parameter, node.CatchClause, local, "parameter", typeName(node.CatchClause.TypeAnnotation, "any"))
			}
			r.statement(node.CatchClause.Body, local)
		}
		if node.FinallyBlock != nil {
			r.statement(node.FinallyBlock, s)
		}
		if r.tryWritesReachContinuation(node) {
			r.narrowAfterInitializations(node.TryBlock.Body, s, nil)
		}
	}
}

func (r *Result) expression(node syntax.Node, s *scope) string {
	return r.expressionWithAwait(node, s, false)
}

func (r *Result) expressionWithAwait(node syntax.Node, s *scope, preservePromise bool) string {
	return r.expressionInContext(node, s, preservePromise, typeMember{})
}

func (r *Result) expressionInContext(node syntax.Node, s *scope, preservePromise bool, expected typeMember) string {
	return r.visitExpression(node, s, preservePromise, expected, false)
}

// Copy the original literal across immutable aliases once at declaration time.
// Uses in a different scope must never resolve an initializer by its spelling.
func (r *Result) primitiveLiteral(node syntax.Node, inferred string) syntax.Node {
	switch value := node.(type) {
	case *syntax.Identifier:
		if source := r.Bindings[value]; source != nil {
			return source.constantLiteral
		}
	case *syntax.Literal:
		if inferred == "string" || inferred == "number" || inferred == "boolean" {
			return value
		}
	case *syntax.Unary:
		if _, ok := value.Argument.(*syntax.Literal); ok && inferred == "number" && (value.Operator == "-" || value.Operator == "+") {
			return value
		}
	}
	return nil
}

func (r *Result) literalSource(expression syntax.Node) syntax.Node {
	if id, ok := expression.(*syntax.Identifier); ok {
		if binding := r.Bindings[id]; binding != nil && binding.constantLiteral != nil {
			return binding.constantLiteral
		}
	}
	return expression
}

func contextualLiteralType(expected typeMember, node syntax.Node, fallback string) string {
	target := expected.comparisonType().name
	if target == fallback {
		return fallback
	}
	literal := argumentLiteralName(node, fallback)
	if target == literal || strings.ContainsRune(target, '|') && slices.Contains(splitTypeList(target, '|'), literal) {
		return literal
	}
	return fallback
}

// A method binding stores its result for direct calls. Reading the same
// member as a value needs its whole signature, including parameter types.
func (r *Result) visitExpression(node syntax.Node, s *scope, preservePromise bool, expected typeMember, callee bool) string {
	valueType := "any"
	switch node := node.(type) {
	case nil:
		return valueType
	case *syntax.Literal:
		valueType = literalType(node)
		if expected.scope != nil {
			valueType = contextualLiteralType(expected, node, valueType)
		}
	case syntax.Base:
		switch node.Kind {
		case syntax.NullLiteral:
			valueType = "null"
		case syntax.UndefinedLiteral:
			valueType = "undefined"
		case syntax.MissingExpression:
			r.addIssue(node, CodeSemanticError, "Expected an expression")
			valueType = "unknown"
		}
	case *syntax.ReceiverLabel:
		if binding := s.lookup("this@" + node.Label); binding != nil {
			valueType = binding.Type
			r.ReceiverLabels[node] = r.ReceiverBindings[binding]
		} else {
			r.addIssue(node, CodeUndefinedVariable, "Undefined receiver label '%s'", node.Label)
		}
	case *syntax.Identifier:
		if node.Name == "%" && r.pipeTopic.scope != nil {
			r.typeMembers[node] = r.pipeTopic
			valueType = r.pipeTopic.name
			break
		}
		binding := s.lookup(node.Name)
		if binding == nil && node.Name == "arguments" && s.hasArguments {
			valueType = "IArguments"
			break
		}
		depth, initializing := r.initializing[binding]
		checkedVar := binding != nil && binding.Kind == "var" && !r.program.TypeScript
		if binding != nil && (!initializing || s.functionDepth > depth || checkedVar) {
			r.Bindings[node] = binding
			if binding.member.scope != nil {
				r.typeMembers[node] = binding.member
			}
			if binding.Kind != "function" {
				valueType = s.bindingType(binding)
				if expected.scope != nil && binding.constantLiteral != nil {
					valueType = contextualLiteralType(expected, binding.constantLiteral, valueType)
				}
				if narrowed := s.narrowedType(flowReference{binding: binding}); narrowed.scope != nil {
					r.typeMembers[node] = narrowed
				} else if valueType != binding.Type && binding.member.scope != nil {
					member := binding.member
					member.name = valueType
					r.typeMembers[node] = member
				}
			}
			if (binding.Kind == "function" || binding.Kind == "method" && !callee) && binding.declaredIn != nil && r.typeMembers[node].scope == nil {
				if member := functionDeclarationType(binding); member.scope != nil {
					r.typeMembers[node] = member
					if binding.Kind == "method" {
						valueType = member.name
					}
				}
			}
			if binding.Kind == "enumMember" {
				r.EnumReferences[node] = binding.Declaration.(*syntax.Enum).Name.Name
			}
			if binding.Kind == "field" && binding.declaredIn != nil && r.typeMembers[node].scope == nil {
				r.typeMembers[node] = typeMember{name: valueType, scope: binding.declaredIn}
			}
			if binding.Kind == "field" || binding.Kind == "method" {
				receiver := r.staticOwners[binding]
				if receiver == "" {
					receiver = "this"
				}
				r.ReceiverNames[node] = receiver
			}
		} else {
			r.addIssue(node, CodeUndefinedVariable, "Undefined variable '%s'", node.Name)
		}
	case *syntax.Class:
		r.checkNodeAnnotations(node, s)
		class := *node
		// The expression owns its type and self binding. Two class expressions
		// may share a name without introducing that name in the outer scope.
		local := s.child()
		if class.Name == nil {
			class.Name = &syntax.Identifier{Base: syntax.Base{Kind: syntax.IdentifierKind, Range: node.Range}, Name: "__anonymous"}
		} else {
			r.bind(local, class.Name, &class, "class", class.Name.Name)
		}
		*local.declareClassType(&class) = r.collectClassMembers(&class, local)
		r.analyzeClass(&class, local)
		r.validateClassicTargets(node)
		valueType = "typeof " + class.Name.Name
		r.typeMembers[node] = typeMember{name: valueType, scope: local}
	case *syntax.FunctionValue:
		r.functionValueBody(node, s, callableContextFor(expected))
	case *syntax.Arrow:
		context := callableContextFor(expected)
		if node.ContextualObjectLiteral != nil && !context.callable {
			valueType = r.expressionInContext(node.ContextualObjectLiteral, s, false, expected)
			r.typeMembers[node] = r.typeMembers[node.ContextualObjectLiteral]
		} else if context.receiver == "" {
			r.arrowBody(node, s, context)
		} else {
			r.receiverLambda(node, context.receiver, "lambda", len(context.parameters) != 0, s, context)
			r.typeMembers[node] = expected
		}
	case *syntax.Binary:
		if node.Operator == "|>" {
			r.expression(node.Left, s)
			outer := r.pipeTopic
			r.pipeTopic = r.inferenceType(node.Left, s)
			valueType = r.expressionInContext(node.Right, s, preservePromise, expected)
			r.pipeTopic = outer
			if member, ok := r.typeMembers[node.Right]; ok {
				r.typeMembers[node] = member
			}
			break
		}
		assignment := node.Kind == syntax.AssignmentExpression
		if assignment && node.Operator == "=" && isDestructuringTarget(node.Left) {
			valueType = r.expressionInContext(node.Right, s, false, expected)
			source := r.inferenceType(node.Right, s)
			r.destructuringWrite(node.Left, source, s)
			r.typeMembers[node] = source
			break
		}
		if assignment && !isAssignmentTarget(node.Left) {
			r.addIssue(node.Left, CodeSemanticError, "Invalid assignment target: left side must be an identifier or member access")
		}
		priorWriteTarget := r.pureWriteTarget
		if assignment && node.Operator == "=" {
			r.pureWriteTarget = node.Left
		}
		left := r.expression(node.Left, s)
		r.pureWriteTarget = priorWriteTarget
		readonlyTarget := assignment && !r.skipTypeChecks && r.checkReadonlyWrite(node.Left, s)
		rightScope := s
		if node.Operator == "&&" || node.Operator == "||" {
			rightScope = r.conditionScope(node.Left, s, node.Operator == "&&")
		} else if node.Operator == "??" {
			rightScope = s.child()
			r.narrowReference(node.Left, rightScope, isNullishType)
		}
		var target typeMember
		if assignment && node.Operator == "=" {
			target = r.assignmentType(node, s)
		}
		right := r.expressionInContext(node.Right, rightScope, false, target)
		if r.scopedBindings != nil {
			switch node.Operator {
			case "=":
				r.LiteralContexts = append(r.LiteralContexts, LiteralContext{node.Right, target})
			case "==", "!=", "===", "!==":
				r.LiteralContexts = append(r.LiteralContexts, LiteralContext{node.Right, r.expressionType(node.Left, s)})
				if literal, ok := node.Left.(*syntax.Literal); ok && literal.Kind == syntax.StringLiteral {
					r.LiteralContexts = append(r.LiteralContexts, LiteralContext{node.Left, r.expressionType(node.Right, s)})
				}
			}
		}
		missingSetter := false
		if member, ok := node.Left.(*syntax.Member); ok && member.Computed && !member.Optional && node.Operator == "=" {
			receiver := r.TextualType(member.Object)
			if setter, found := r.lookupExtension(receiver, "operator[]=", right); found {
				r.IndexWrites[node] = setter
			} else {
				missingSetter = r.indexOperatorMismatch(member, receiver, "[]=", right)
			}
		}
		if assignment && !r.skipTypeChecks && !missingSetter && r.IndexWrites[node].Name == "" {
			if readonlyTarget {
				if r.scopedBindings != nil {
					r.checkImportedReadonlyWriteType(node, right, s)
				}
			} else {
				if node.Operator != "=" {
					target = r.assignmentType(node, s)
				}
				r.checkWriteType(node.Right, node.Right, right, target, s)
			}
		}
		if operator, ok := r.operator(node, left, right); ok {
			r.OperatorCalls[node] = operator
			valueType = operator.Type
			if operator.Negate || operator.Comparison != "" {
				valueType = "boolean"
			}
		} else {
			valueType = binaryType(node, left, right)
			if node.Operator == "??" {
				if _, literal := node.Right.(*syntax.Literal); literal && dependsOnLiteral(left) {
					valueType = binaryType(node, left, argumentLiteralName(node.Right, right))
				}
				if member := r.expressionType(node.Left, s); member.scope != nil && valueType == assertedNonNullType(left) {
					member.name = assertedNonNullType(member.name)
					r.typeMembers[node] = member
				} else if member := r.expressionType(node.Right, rightScope); member.scope != nil && valueType == right {
					r.typeMembers[node] = member
				}
			}
			if assignment && node.Operator == "=" && syntax.IsOptionalChain(node.Left) && nullishUnion(left) {
				valueType = optionalTypeLabel(joinedTypeUnion([]string{right, "undefined"}))
			}
			if r.checkArithmetic(node, left, right, s) && valueType != "any" {
				valueType = "unknown"
			}
			r.checkOrderingComparison(node, left, right, s)
		}
		r.recordIntegerDivisionWarning(node, valueType)
	case *syntax.Update:
		if !isLValueExpression(node.Argument) {
			r.addIssue(node.Argument, CodeSemanticError, "The left-hand side of an increment/decrement operator must be a variable or property access")
		}
		valueType = r.expression(node.Argument, s)
		if !r.skipTypeChecks && !r.checkReadonlyWrite(node.Argument, s) {
			operand := valueType
			if syntax.IsOptionalChain(node.Argument) && primitiveType(operand) != "" {
				operand += " | undefined"
			}
			if r.invalidUpdateType(operand, s) {
				r.addIssue(node.Argument, CodeOperatorNotApplicable, "Operator '%s' cannot be applied to type '%s'", node.Operator, optionalTypeLabel(operand))
			}
		}
	case *syntax.Unary:
		valueType = r.expressionWithAwait(node.Argument, s, node.Operator == "await" || node.Operator == "go")
		switch node.Operator {
		case "yield", "yield*":
			if !s.control.generator {
				r.addIssue(node, CodeYieldOutsideGenerator, "The 'yield' keyword is only allowed inside generator functions")
				valueType = "any"
			} else {
				r.observeYield(node, valueType, s)
			}
		case "+", "-":
			valueType = r.unaryOperator(node, valueType, s)
			if expected.scope != nil && valueType == "number" {
				valueType = contextualLiteralType(expected, node, valueType)
			}
		case "!":
			valueType = "boolean"
		case "~":
			valueType = "int"
		case "typeof":
			valueType = "string"
		case "void":
			valueType = "undefined"
		case "await":
			if s.functionDepth > 0 && !s.control.async && !r.skipTypeChecks {
				r.addIssue(node, CodeSemanticError, "The 'await' keyword is only allowed inside async or sync functions or at the top level")
				valueType = "unknown"
				break
			}
			valueType = awaitedUtilityType(valueType)
			if member := r.typeMembers[node.Argument]; member.scope != nil {
				member.name = awaitedUtilityType(member.name)
				r.typeMembers[node] = member
			}
		case "go":
			preservePromise = true
			if !s.synchronous && !r.skipTypeChecks {
				start, end := node.Range.Start, node.Range.Start
				end.Offset += len(node.Operator)
				end.Column += len(node.Operator)
				r.Issues = append(r.Issues, Issue{
					Code: CodeSemanticError, Message: "The 'go' operator is only allowed inside sync functions",
					Range: lexer.Range{Start: start, End: end},
				})
			}
		}
	case *syntax.Chain:
		valueType = r.expression(node.Receiver, s)
		for _, operation := range node.Operations {
			r.expression(operation, s)
		}
	case *syntax.NamedArgument:
		valueType = r.expressionInContext(node.Value, s, false, expected)
	case *syntax.Call:
		valueType = r.call(node, s, expected)
		if syntax.IsOptionalChain(node) {
			valueType = r.optionalExpressionType(node, valueType)
		}
	case *syntax.New:
		valueType = r.expression(node.Callee, s)
		r.checkAbstractConstruction(node.Callee)
		for _, arg := range node.Args {
			r.expression(arg, s)
		}
		r.validateClassConstruction(node.Callee, node.Args, node.TypeArguments, s, node.Callee)
		if known, promise := r.standardPromiseConstruction(node.Callee, node.Args, node.TypeArguments, s); promise {
			valueType = known
		} else if callee, ok := node.Callee.(*syntax.Identifier); ok {
			valueType = r.runtimeConstructorType(r.Bindings[callee], node.TypeArguments, node.Args, valueType, s)
		}
		if reference, query := strings.CutPrefix(valueType, "typeof "); query {
			constructorScope := r.expressionScope(node.Callee, s)
			if class, origin := constructorScope.classType(reference); class != nil {
				if parameters, known := classConstructorParameters(class); known && !r.skipTypeChecks {
					r.validateCallArguments(node.Args, node.Callee, parameters, origin, s)
				}
				valueType = reference
				r.typeMembers[node] = typeMember{name: reference, scope: constructorScope}
			}
		}
		if strings.HasPrefix(valueType, "{") {
			constructor := r.expressionType(node.Callee, s).comparisonType()
			if signature, found := constructor.at("new", make(map[aliasReference]bool)); found {
				if callable, known := callableValueSignature(signature); known && callable.returnType != nil {
					if !r.skipTypeChecks {
						r.validateCallArguments(node.Args, node.Callee, callable.parameters, signature.scope, s)
					}
					result := typeMember{name: callable.returnType.Name, scope: signature.scope}
					valueType = result.resolvedName(make(map[aliasReference]bool))
					r.typeMembers[node] = result
				}
			}
		}
		valueType = r.inferConstructedType(node, node.Callee, node.Args, node.TypeArguments, s, expected, valueType)
	case *syntax.PropertyReference:
		owner := r.expression(node.Object, s)
		target := "any"
		if member := r.member(owner, node.Property.Name, r.expressionScope(node.Object, s)); member != nil {
			target = member.Type
			r.Bindings[node.Property] = member
		}
		valueType = "Property<" + target + ">"
	case *syntax.Member:
		if node.ImportMetadata() {
			valueType = "ImportMeta"
			break
		}
		keepReceiver := false
		if name, ok := node.Property.(*syntax.Identifier); ok && !node.Computed {
			keepReceiver = name.Name == "then" || name.Name == "catch" || name.Name == "finally"
		}
		of := r.expressionWithAwait(node.Object, s, keepReceiver)
		r.checkNullableMemberAccess(node, of)
		if node.NonNullAsserted {
			of = strings.TrimSuffix(of, "?")
		}
		if node.Computed {
			r.expression(node.Property, s)
			receiver := r.TextualType(node.Object)
			if getter, ok := r.lookupExtension(receiver, "operator[]", r.Types[node.Indices()[0]]); ok && !node.Optional {
				r.IndexReads[node] = getter
				valueType = getter.Type
			} else {
				if node != r.pureWriteTarget {
					r.indexOperatorMismatch(node, receiver, "[]", "")
				}
				if element, _, array := arrayType(of); array {
					valueType = element
					if receiver := r.typeMembers[node.Object]; receiver.scope != nil {
						if member, found := receiver.at("number", make(map[aliasReference]bool)); found {
							r.typeMembers[node] = member
							valueType = member.resolvedName(make(map[aliasReference]bool))
						}
					}
				} else if primitiveType(of) == "string" && (r.Types[node.Property] == "int" || r.Types[node.Property] == "number") {
					valueType = "string"
				} else if name := writePropertyName(node); name != "" {
					if binding := r.member(of, name, r.expressionScope(node.Object, s)); binding != nil {
						valueType = binding.Type
					} else if member, found := r.expressionMember(node.Object, name, s, syntax.IsOptionalChain(node)); found {
						valueType = member.resolvedName(make(map[aliasReference]bool))
						r.typeMembers[node] = member
					}
				} else if of == "unknown" {
					valueType = "unknown"
				}
			}
		} else if name, ok := node.Property.(*syntax.Identifier); ok {
			var extension Extension
			var imported bool
			extensionType := extensionTargetType(node, of)
			if len(r.ImportedExtensions) != 0 {
				extension, imported = r.findExtension(extensionType, name.Name, "any", true)
			}
			if !imported {
				r.checkClassMemberAccess(node, name, of, s)
			}
			if owner, ok := node.Object.(*syntax.Identifier); ok && name.Name == "prototype" {
				if binding := r.Bindings[owner]; binding != nil && binding.Kind == "class" {
					valueType = of
					break
				}
			}
			propertyType, property := strings.CutPrefix(of, "Property<")
			if imported {
				valueType = r.resolveExtensionMember(node, extension, s)
			} else if property && name.Name == "value" {
				valueType = strings.TrimSuffix(propertyType, ">")
			} else if property && name.Name == "name" {
				valueType = "string"
			} else if member := r.member(of, name.Name, r.expressionScope(node.Object, s)); member != nil {
				r.Bindings[name] = member
				if setterOnly(member) && node != r.pureWriteTarget {
					r.addIssue(name, CodeSemanticError, "Property '%s' on type '%s' has no getter", name.Name, of)
				}
				valueType = member.Type
				if !callee && member.Kind == "method" && member.declaredIn != nil {
					if callable := functionDeclarationType(member); callable.scope != nil {
						r.typeMembers[node] = callable
						valueType = callable.name
					}
				}
				if member.Kind == "field" && member.declaredIn != nil {
					field := typeMember{name: valueType, scope: member.declaredIn}
					if class := member.methodOwner; class != nil && len(class.TypeParameters) > 0 {
						receiver := r.expressionType(node.Object, s)
						seen := make(map[aliasReference]bool)
						if projected, ok := receiver.projectClassMember(member.Declaration, class, member.declaredIn, seen); ok {
							field = projected
							valueType = field.resolvedName(seen)
						}
					}
					r.typeMembers[node] = field
				}
			} else if member, known := r.importedNamespaceValue(node, s); known {
				valueType = member.resolvedName(make(map[aliasReference]bool))
				r.typeMembers[node] = member
			} else if member, known := r.namespaceValue(node.Object, name); known {
				valueType = member.resolvedName(make(map[aliasReference]bool))
				r.typeMembers[node] = member
			} else if member, found := r.expressionMember(node.Object, name.Name, s, syntax.IsOptionalChain(node) || node.NonNullAsserted || nullishUnion(of)); found {
				valueType = member.resolvedName(make(map[aliasReference]bool))
				r.typeMembers[node] = member
			} else if member, missingOn := r.declaredRuntimeMember(node.Object, name.Name, s); member.scope != nil {
				valueType = member.name
				r.typeMembers[node] = member
			} else if extension, ok := r.memberExtension(node, extensionType, name.Name, s); ok {
				valueType = r.resolveExtensionMember(node, extension, s)
			} else if enumType := r.enumMemberType(of, name, node, s); enumType != "" {
				valueType = enumType
			} else if r.checkMissingMember(node, name, of, s, missingOn) {
				valueType = "unknown"
			}
		}
		if node.Optional || syntax.IsOptionalChain(node) && nullishUnion(of) {
			valueType = r.optionalExpressionType(node, valueType)
		}
		if narrowed := s.narrowedType(r.flowReference(node)); narrowed.name != "" && node != r.pureWriteTarget {
			valueType = narrowed.name
			if narrowed.scope != nil {
				r.typeMembers[node] = narrowed
			} else if member := r.typeMembers[node]; member.scope != nil {
				member.name = narrowed.name
				r.typeMembers[node] = member
			}
		}
	case *syntax.Is:
		r.expression(node.Left, s)
		if node.Right.Kind == syntax.PatternType {
			name := node.Right.Type
			if binding := s.lookup(name.Name); binding != nil && binding.Kind == "class" {
				r.Bindings[name] = binding
			}
		}
		r.bindMatchPattern(node.Right, s.child())
		switch node.Right.Kind {
		case syntax.PatternType:
			if syntax.PrimitiveMatcher(node.Right.Type.Name) == "" {
				if binding := r.Bindings[node.Right.Type]; binding == nil || binding.Kind != "class" {
					r.addIssue(node.Right.Type, CodeSemanticError, "The right side of 'is' must be a class name or built-in matcher pattern")
				}
			}
		case syntax.PatternExpression:
			r.addIssue(node.Right.Operand, CodeSemanticError, "The right side of 'is' must be a class name or built-in matcher pattern")
		}
		valueType = "boolean"
	case *syntax.Match:
		r.expression(node.Subject, s)
		remaining := s.child()
		for index, arm := range node.Arms {
			r.expression(arm.Condition, remaining)
			local := r.conditionScope(arm.Condition, remaining, true)
			r.bindMatchPattern(arm.Pattern, local)
			r.narrowMatchPattern(node.Subject, arm.Pattern, local, true)
			r.trackScope(arm.Body, local)
			armType := r.expression(arm.Body, local)
			if block, ok := arm.Body.(*syntax.Block); ok {
				armType = r.valueBranch(block, local)
			}
			if index == 0 || valueType == "never" {
				valueType = armType
			} else if armType != "never" && valueType != armType {
				valueType = "any"
			}
			r.narrowCondition(arm.Condition, remaining, false)
			r.narrowMatchPattern(node.Subject, arm.Pattern, remaining, false)
		}
	case *syntax.JSX:
		if r.scopedBindings != nil {
			r.JSXElements = append(r.JSXElements, node)
		}
		if node.Reference != nil {
			r.expression(node.Reference, s)
		}
		r.checkJSXAttributes(node, s)
		for _, child := range node.Children {
			r.expression(child, s)
		}
		if r.scopedBindings != nil {
			valueType = "JSX.Element"
		}
	case *syntax.Fragment:
		for _, child := range node.Children {
			r.expression(child, s)
		}
	case *syntax.JSXContainer:
		r.expression(node.Expression, s)
	case *syntax.JSXAttribute:
		r.expression(node.Value, s)
	case *syntax.Object:
		valueType = r.visitObjectLiteral(node, s, expected)
	case *syntax.ObjectEntry:
		if node.Accessor != "" {
			name := staticObjectPropertyName(node, s)
			if name == "" {
				name = "[computed]"
			}
			r.checkAccessorArity(node.Accessor, propertyKey(name), node.Key, node.Value.(*syntax.FunctionValue).Parameters)
		}
		if r.objectValueTypes != nil && expected.scope != nil {
			r.objectValueTypes[node] = expected
		}
		if node.Computed {
			r.expression(node.Key, s)
		}
		valueType = r.expressionInContext(node.Value, s, false, expected)
	case *syntax.ObjectSpread:
		valueType = r.expression(node.Argument, s)
		if slices.ContainsFunc(splitTypeList(valueType, '|'), func(alternative string) bool {
			switch primitiveType(alternative) {
			case "int", "number", "boolean", "bigint", "long", "string":
				return true
			default:
				return false
			}
		}) {
			r.addIssue(node, CodeSemanticError, "Spread types may only be created from object types; got '%s'", valueType)
		}
	case *syntax.Assertion:
		if node.Kind == syntax.SatisfiesExpression {
			target := typeMember{name: typeName(node.TypeAnnotation, "unknown"), scope: s}
			valueType = r.expressionInContext(node.Expression, s, false, target)
			source := r.inferenceType(node.Expression, s)
			r.typeMembers[node] = source
			if !r.skipTypeChecks && !r.recordValueAssignable(source, target, nil) {
				from, to := structuralAssignmentDiagnostic(source), structuralAssignmentDiagnostic(target.comparisonType())
				if shape, mapped := target.scope.mappedShape(target.name, make(map[aliasReference]bool)); mapped {
					for index, field := range shape.fields {
						if field.readonly {
							shape.fields[index].name = "readonly " + field.name
						}
					}
					to = shape.render(func(field typeMember) string { return field.resolvedName(make(map[aliasReference]bool)) })
				}
				if to == "object" && target.name != "object" {
					to = target.name
				}
				r.addIssue(node.TypeAnnotation, CodeSemanticError, "Type '%s' does not satisfy target type '%s'", from, to)
				r.nestedTypeMismatch(node.Expression, from, to)
			}
			break
		}
		valueType = r.expression(node.Expression, s)
		asserted := s.annotationType(node.TypeAnnotation, valueType)
		if asserted == "const" {
			r.typeMembers[node] = r.inferConstType(node.Expression, s)
		} else {
			if !r.skipTypeChecks && valueType != "any" {
				from := r.expressionType(node.Expression, s).comparisonType()
				to := (typeMember{name: typeName(node.TypeAnnotation, valueType), scope: s}).comparisonType()
				if !r.assertionTypesOverlap(node.Expression, from, to) {
					r.addIssue(node.TypeAnnotation, CodeSemanticError, "Type assertion from '%s' to '%s' may be unsafe because neither type is assignable to the other",
						assertionLabel(from, valueType), assertionLabel(to, asserted))
				}
			}
			r.typeMembers[node] = typeMember{name: typeName(node.TypeAnnotation, asserted), scope: s}
			valueType = asserted
		}
	case *syntax.NonNull:
		valueType = assertedNonNullType(r.expression(node.Expression, s))
		if member := r.typeMembers[node.Expression]; member.scope != nil {
			member.name = assertedNonNullType(member.name)
			r.typeMembers[node] = member
		}
	case *syntax.Conditional:
		r.expression(node.Test, s)
		thenScope := r.conditionScope(node.Test, s, true)
		elseScope := r.conditionScope(node.Test, s, false)
		thenType := r.expressionInContext(node.Consequent, thenScope, false, expected)
		elseType := r.expressionInContext(node.Alternate, elseScope, false, expected)
		thenArray, _ := node.Consequent.(*syntax.Array)
		elseArray, _ := node.Alternate.(*syntax.Array)
		_, _, thenArrayType := r.assignmentArrayType(thenType, thenScope, false)
		_, _, elseArrayType := r.assignmentArrayType(elseType, elseScope, false)
		switch {
		case thenType == "any" || elseType == "any":
			valueType = "any"
		case elseArray != nil && len(elseArray.Elements) == 0 && thenArrayType:
			valueType = thenType
		case thenArray != nil && len(thenArray.Elements) == 0 && elseArrayType:
			valueType = elseType
		case thenType == elseType || r.expressionAssignable(node.Consequent, thenType, elseType):
			valueType = elseType
		case r.expressionAssignable(node.Alternate, elseType, thenType):
			valueType = thenType
		default:
			valueType = joinedTypeUnion([]string{thenType, elseType})
		}
		thenMember := r.expressionType(node.Consequent, thenScope)
		elseMember := r.expressionType(node.Alternate, elseScope)
		if thenMember.scope != nil && sharesDeclarationFile(thenMember.scope, elseMember.scope) {
			r.typeMembers[node] = typeMember{name: valueType, scope: thenMember.scope}
		}
	case *syntax.Comma:
		for _, child := range node.Expressions {
			valueType = r.expression(child, s)
		}
	case *syntax.Spread:
		valueType = r.expression(node.Argument, s)
	case *syntax.Comprehension:
		local, _ := r.iterationScope(node.Iterator, node.Iterable, s, "")
		valueType = arrayTypeName(r.expression(node.Body, local), false)
	case *syntax.If:
		r.expression(node.Condition, s)
		thenType := r.valueBranch(node.ThenBranch, r.conditionScope(node.Condition, s, true))
		elseType := r.valueBranch(node.ElseBranch, r.conditionScope(node.Condition, s, false))
		if thenType == elseType || elseType == "never" {
			valueType = thenType
		} else if thenType == "never" {
			valueType = elseType
		}
	case *syntax.Expression:
		if node.Kind == syntax.ReturnStatement {
			r.visitReturn(node, s)
		} else {
			valueType = r.expression(node.Expression, s)
		}
		if node.Kind == syntax.ReturnStatement || node.Kind == syntax.ThrowStatement {
			valueType = "never"
		}
	case *syntax.BranchStatement:
		r.checkControlBranch(node, s.control)
		valueType = "never"
	case *syntax.Array:
		expected = expected.comparisonType()
		var elementType string
		for i, child := range node.Elements {
			childType := r.expressionInContext(child, s, false, expectedArrayElement(expected, i))
			if spread, ok := child.(*syntax.Spread); ok {
				childType = r.arraySpreadElement(spread, s)
			}
			if i == 0 {
				elementType = childType
			} else if childType != elementType {
				if primitive := primitiveType(elementType); primitive != "" && primitive == primitiveType(childType) {
					elementType = primitive
				} else {
					elementType = "any"
				}
			}
		}
		if elementType == "" {
			elementType = "any"
		}
		valueType = arrayTypeName(elementType, false)
	case *syntax.Range:
		r.expression(node.Start, s)
		r.expression(node.End, s)
	case *syntax.RegExp:
		valueType = "RegExp"
	}
	if !preservePromise && s.synchronous {
		if _, isReference := node.(*syntax.Identifier); !isReference {
			if awaited := awaitedUtilityType(valueType); awaited != valueType {
				r.AutoAwaited[node] = true
				valueType = awaited
				if member := r.typeMembers[node]; member.scope != nil {
					member.name = awaitedUtilityType(member.name)
					r.typeMembers[node] = member
				}
			}
		}
	}
	r.Types[node] = valueType
	return valueType
}

func (r *Result) valueBranch(node syntax.Node, s *scope) string {
	switch branch := node.(type) {
	case *syntax.Block:
		if len(branch.Body) == 0 {
			return "undefined"
		}
		local := s.child()
		r.statements(branch.Body, local)
		switch last := branch.Body[len(branch.Body)-1].(type) {
		case *syntax.Expression:
			if last.Kind == syntax.ReturnStatement || last.Kind == syntax.ThrowStatement {
				return "never"
			}
			return r.Types[last.Expression]
		case *syntax.BranchStatement:
			return "never"
		}
		return "undefined"
	case nil:
		return "undefined"
	default:
		return r.expression(branch, s)
	}
}

func (r *Result) reportMissingOperatorOverload(binary *syntax.Binary, left, right string) {
	r.addIssue(r.binaryOperatorNode(binary), CodeOperatorNotDefined, "Operator '%s' is not defined for types '%s' and '%s'",
		binary.Operator, left, right)
}

func (r *Result) orderingOperandLabel(node syntax.Node, name string) string {
	if name == "object" {
		if member := r.typeMembers[node]; member.shape != nil {
			return structuralAssignmentDiagnostic(member)
		}
		return r.TextualType(node)
	}
	return optionalTypeLabel(name)
}
