package analysis

import (
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type ExtensionCall struct {
	Name     string
	Receiver syntax.Node
	Lambda   *syntax.Arrow
}

type ReceiverLambda struct {
	Label         string
	ImplicitAlias bool
}

type implicitExtension struct {
	Lambda    *syntax.Arrow
	Type      string
	Extension Extension
}

func (r *Result) receiverLambda(arrow *syntax.Arrow, receiver, label string, visible bool, parent *scope, context callableContext) {
	local := r.extensionScope(receiver, parent)
	if label != "" {
		local.names["this@"+label] = local.names["this"]
	}
	for _, binding := range local.names {
		r.ReceiverBindings[binding] = arrow
	}
	r.bindImplicitExtensions(local, receiver, arrow)
	implicit := arrow.ImplicitParameter && !visible
	if implicit {
		local.functionDepth++
		local.control = controlFlowContext{}
		local.names["it"] = &Binding{Type: receiver, Kind: "parameter"}
	} else {
		local = r.parameterScope(arrow.Parameters, local, false, nil, nil)
		context.bindParameters(r, local, arrow.Parameters)
	}
	local.synchronous = arrow.Sync
	local.control.async = arrow.Async || arrow.Sync
	r.ReceiverLambdas[arrow] = ReceiverLambda{Label: label, ImplicitAlias: implicit}
	r.trackScope(arrow.Body, local)
	if block, ok := arrow.Body.(*syntax.Block); ok {
		r.statements(block.Body, local)
	} else {
		r.expression(arrow.Body, local)
	}
}

func (r *Result) bindImplicitExtensions(local *scope, receiver string, lambda *syntax.Arrow) {
	for _, candidates := range r.extensions {
		for _, extension := range candidates {
			if extension.Instance || strings.HasPrefix(extension.Name, "operator") {
				continue
			}
			resolved, found := r.receiverExtension(receiver, extension.Name, local)
			if !found || resolved.Getter && lambda == nil {
				continue
			}
			if previous := local.names[extension.Name]; previous != nil && !(resolved.imported && resolved.Getter && previous.Kind == "extensionMember") {
				continue
			}
			binding := &Binding{Name: resolved.NameIdentifier(), Type: resolved.Type, Kind: "implicitExtension", Declaration: resolved.Declaration, declaredIn: resolved.scope}
			local.names[extension.Name] = binding
			r.implicitExtensions[binding] = implicitExtension{lambda, receiver, resolved}
		}
	}
}

// ImplicitProperty returns the extension accessor selected inside a receiver block.
func (r *Result) ImplicitProperty(name *syntax.Identifier) (Extension, *syntax.Arrow, bool) {
	implicit := r.implicitExtensions[r.Bindings[name]]
	return implicit.Extension, implicit.Lambda, implicit.Extension.Getter
}

// Strip nullish alternatives only for extension lookup. Member projection
// needs the original receiver to resolve constrained type parameters.
func extensionTargetType(member *syntax.Member, receiver string) string {
	if member.Optional || member.NonNullAsserted {
		return assertedNonNullType(receiver)
	}
	return receiver
}

func receiverParameters(parameter *syntax.Parameter) (receiver, visible bool) {
	if parameter.TypeAnnotation == nil {
		return false, false
	}
	_, inner, receiver := strings.Cut(parameter.TypeAnnotation.Name, ".(")
	return receiver, !strings.HasPrefix(inner, ")")
}

// Only callbacks need the fallback for an uninferred type parameter. Applying
// constraints to object arguments can expand a recursive mapped type before
// that very object has supplied the information needed to specialize it.
func callbackArgumentScope(contextual *scope, parameters []*syntax.TypeParameter, inferred map[string]typeMember) *scope {
	for _, parameter := range parameters {
		name := parameter.Name.Name
		if inferred[name].scope != nil {
			continue
		}
		fallback := typeName(parameter.DefaultType, typeName(parameter.Constraint, ""))
		if fallback == "" {
			continue
		}
		// A default can refer to an earlier fallback. Keep each binding
		// outside its own declaration so recursive constraints terminate.
		previous := contextual
		contextual = previous.child()
		contextual.arguments = map[string]typeMember{name: {name: fallback, scope: previous}}
	}
	return contextual
}

func (r *Result) call(node *syntax.Call, s *scope, expected typeMember) string {
	r.Calls = append(r.Calls, node)
	if node.DynamicImport() {
		for _, argument := range node.Args {
			r.expression(argument, s)
		}
		if specifier, static := node.StaticImportPath(); static {
			module := s.typeModule(specifier)
			if module.NamespaceProgram != nil && !module.PackageDependency &&
				(strings.HasSuffix(module.SourcePath, ".vx") || strings.HasSuffix(module.SourcePath, ".ts") || strings.HasSuffix(module.SourcePath, ".tsx")) {
				name := "Promise<typeof import(" + strconv.Quote(specifier) + ")>"
				r.typeMembers[node] = typeMember{name: name, scope: s}
				return name
			}
		}
		return "Promise<any>"
	}
	calleeType := r.visitExpression(node.Callee, s, true, typeMember{}, true)
	valueType := "any"
	receiver, label := "", ""
	callback, visible := false, false
	if node.ReceiverBlockShorthand {
		receiver, label, callback, valueType = calleeType, "apply", true, calleeType
		if node.Optional {
			receiver = assertedNonNullType(receiver)
		}
	} else {
		switch callee := node.Callee.(type) {
		case *syntax.Identifier:
			if binding := r.Bindings[callee]; binding != nil {
				if binding.Kind == "function" || binding.Kind == "class" || binding.Kind == "method" {
					valueType = binding.Type
					if binding.resultShape != nil {
						r.typeMembers[node] = typeMember{name: valueType, scope: s, shape: binding.resultShape}
					}
					r.ImplicitConstructors[node] = binding.Kind == "class"
					if binding.Kind == "class" {
						r.checkAbstractConstruction(callee)
					}
				}
				if implicit, ok := r.implicitExtensions[binding]; ok && !implicit.Extension.Getter {
					receiver, label = implicit.Type, callee.Name
					valueType = implicit.Extension.Type
					callback, visible = implicit.Extension.Callback, implicit.Extension.Visible
					r.ExtensionCalls[node] = ExtensionCall{Name: implicit.Extension.RuntimeName, Lambda: implicit.Lambda}
				}
			}
		case *syntax.Member:
			valueType = calleeType
			if name, ok := callee.Property.(*syntax.Identifier); ok && !callee.Computed {
				receiver, label = extensionTargetType(callee, r.Types[callee.Object]), name.Name
				if extension, found := r.extensionMembers[callee]; found && !extension.Getter {
					r.ExtensionCalls[node] = ExtensionCall{Name: extension.RuntimeName, Receiver: callee.Object}
					valueType, callback, visible = extension.Type, extension.Callback, extension.Visible
				} else if binding := r.Bindings[name]; binding != nil {
					if method, ok := binding.Declaration.(*syntax.Method); ok && len(method.Parameters) > 0 {
						callback, visible = receiverParameters(method.Parameters[0])
					}
				} else if extension, ok := r.receiverExtension(receiver, label, s); ok && !extension.Getter {
					r.ExtensionCalls[node] = ExtensionCall{Name: extension.RuntimeName, Receiver: callee.Object}
					valueType, callback, visible = extension.Type, extension.Callback, extension.Visible
				}
			}
		}
	}
	signature, origin := r.invocationSignatureForCall(node, s)
	if member, _ := r.getSelectedCallResolution(node.Callee); member.methodOwner != nil {
		if selected := discriminatedMethod(node, member); selected != nil {
			signature, origin = genericSignatureOf(selected), member.scope
		}
	}
	if signature.returnType == nil {
		// Callable objects can infer their result from ordinary arguments
		// even without a trailing callback or explicit type arguments.
		if selected, owner := interfaceSignature(r.expressionType(node.Callee, s), "call", node, true); owner != nil {
			signature, origin = selected, owner
		}
	}
	alternateInterface := false
	_, interfaceMethod := r.typeMembers[node.Callee].method.(*syntax.InterfaceMethod)
	extraValues := interfaceMethod && len(node.Args) > len(signature.parameters) &&
		(len(signature.parameters) == 0 || !signature.parameters[len(signature.parameters)-1].Rest)
	if len(node.TypeArguments) > len(signature.typeParameters) || extraValues {
		if selected, owner := r.alternateInterfaceSignature(node, s); owner != nil {
			signature, origin, alternateInterface = selected, owner, true
		}
	}
	// A function with an inferred result may have no invocation signature.
	// Its declared parameter types still provide context for object literals.
	objectArgument := slices.ContainsFunc(node.Args, func(argument syntax.Node) bool {
		return objectLiteralForExpression(argument) != nil
	})
	if r.ImplicitConstructors[node] && objectArgument {
		if name, ok := node.Callee.(*syntax.Identifier); ok {
			if class, owner := s.classType(name.Name); class != nil {
				if parameters, known := classConstructorParameters(class); known {
					signature.parameters = parameters
					arguments := make([]string, len(node.TypeArguments))
					for index, argument := range node.TypeArguments {
						arguments[index] = argument.Name
					}
					origin = specializeClass(class, owner, arguments, s)
				}
			}
		}
	}
	if len(signature.typeParameters) == 0 && objectArgument {
		name := calleeIdentifier(node.Callee)
		if binding := r.Bindings[name]; binding != nil && !binding.overloaded {
			switch binding.Declaration.(type) {
			case *syntax.Function, *syntax.Method:
				declared, owner := r.declaredCallSignature(node.Callee, binding, s)
				signature.parameters, origin = declared.parameters, owner
			case *syntax.Import:
				if len(signature.parameters) == 0 {
					if item, owner := r.importedCalleeType(node.Callee, s); owner != nil && !item.PackageDependency {
						if function, ok := item.Declaration.(*syntax.Function); ok && len(function.TypeParameters) == 0 {
							signature.parameters, origin = function.Parameters, owner.importScope(item)
						}
					}
				}
			}
		}
	}
	arrayFrom, standardArrayCall := r.arrayFromSignature(node)
	if standardArrayCall {
		signature, origin = arrayFrom, standardGlobals()
	}
	// A generic array reduction gets its callback context from the initial
	// accumulator, which can differ from the array element type.
	seeded := false
	if member, ok := node.Callee.(*syntax.Member); ok && !member.Computed && len(node.Args) == 2 && len(signature.parameters) == 1 {
		name, _ := member.Property.(*syntax.Identifier)
		if candidate, owner := r.runtimeArraySignature(member, name, s, false, true); owner != nil {
			signature, origin, seeded = candidate, owner, true
		}
	}
	contextual := origin
	var inferred map[string]typeMember
	if len(signature.typeParameters) > 0 {
		contextual = origin.child()
		contextual.arguments = make(map[string]typeMember, len(signature.typeParameters))
		inferred = make(map[string]typeMember, len(signature.typeParameters))
		for index, parameter := range signature.typeParameters {
			name := parameter.Name.Name
			if index < len(node.TypeArguments) {
				inferred[name] = typeMember{name: node.TypeArguments[index].Name, scope: s}
				contextual.arguments[name] = inferred[name]
			} else {
				inferred[name] = typeMember{}
				contextual.arguments[name] = typeMember{name: "any", scope: origin}
			}
		}
	}
	if seeded {
		r.expression(node.Args[1], s)
		if len(node.TypeArguments) == 0 {
			name := signature.typeParameters[0].Name.Name
			inferred[name] = r.inferenceType(node.Args[1], s)
			contextual.arguments[name] = inferred[name]
		}
	}
	name, direct := node.Callee.(*syntax.Identifier)
	unresolved := direct && r.Bindings[name] == nil
	for index, argument := range node.Args {
		if seeded && index == 1 {
			continue
		}
		if lambda, ok := argument.(*syntax.Arrow); ok && index == 0 && callback {
			r.receiverLambda(lambda, receiver, label, visible, s, callableContext{unknownParameters: unresolved})
		} else if parameter := callParameter(signature.parameters, argument, index); parameter != nil && parameter.TypeAnnotation != nil {
			argumentScope := contextual
			switch argument.(type) {
			case *syntax.Arrow, *syntax.FunctionValue:
				if inferred != nil {
					argumentScope = callbackArgumentScope(contextual, signature.typeParameters, inferred)
				}
			}
			target := typeMember{name: parameter.TypeAnnotation.Name, scope: argumentScope}
			if objectLiteralForExpression(argument) != nil {
				target = r.objectArgumentContext(node, index, s, target)
			}
			r.expressionInContext(argument, s, false, target)
			if inferred != nil {
				if standardArrayCall && index == 0 {
					r.arrayFromArguments(node, signature, s, inferred)
				}
				if len(genericSignatureOf(argument).typeParameters) > 0 {
					continue // typedCallResult specializes generic callbacks after the other arguments.
				}
				actual := r.callInferenceType(argument, parameter.TypeAnnotation.Name, signature.typeParameters, s)
				inferCallParameter(parameter.TypeAnnotation.Name, actual, inferred, origin)
				for name, inferredType := range inferred {
					if inferredType.scope != nil {
						contextual.arguments[name] = inferredType
					}
				}
			}
		} else if _, lambda := argument.(*syntax.Arrow); unresolved && lambda {
			r.expressionInContext(argument, s, false, typeMember{name: "unknown", scope: s})
		} else {
			r.expression(argument, s)
		}
	}
	if binding, changed := r.selectMemberOverload(node, s); binding != nil {
		signature, origin = r.declaredCallSignature(node.Callee, binding, s)
		valueType = binding.Type
	} else if changed {
		signature, origin = r.callSignature(node.Callee, s)
	}
	if alternateInterface {
		r.validateCallSignature(node, signature, origin, s)
	} else {
		r.validateLocalCall(node, s, objectArgument)
	}
	if inferred != nil && !r.skipTypeChecks {
		if standardArrayCall {
			r.arrayFromArguments(node, signature, s, inferred)
			r.checkArrayFromCallback(node, signature, inferred, origin, s)
		} else {
			r.checkContextualObjectArguments(node, signature, inferred, origin, s)
		}
	}
	if selected, owner := r.selectedAmbientOverload(node, s); selected != nil {
		signature, origin = genericSignatureOf(selected), owner
	}
	if result := r.domIndexedReturn(node); result != "" {
		return result
	}
	if result, known := r.runtimeRecordCall(node, s); known {
		return result
	}
	if result, known := r.standardPromiseCall(node, s); known {
		return result
	}
	if result, known := r.promiseMethodResult(node, s); known {
		return result
	}
	if member, ok := node.Callee.(*syntax.Member); ok && !member.Computed && signature.returnType == nil {
		if property, ok := member.Property.(*syntax.Identifier); ok {
			if method := r.runtimeGlobalMethod(member.Object, property.Name); method != nil {
				signature, origin = genericSignatureOf(method), standardGlobals()
			}
		}
	}
	if r.ImplicitConstructors[node] {
		r.validateClassConstruction(node.Callee, node.Args, node.TypeArguments, s, node)
		if known, promise := r.standardPromiseConstruction(node.Callee, node.Args, node.TypeArguments, s); promise {
			valueType = known
		} else if callee, ok := node.Callee.(*syntax.Identifier); ok {
			valueType = r.runtimeConstructorType(r.Bindings[callee], node.TypeArguments, node.Args, valueType, s)
		}
		valueType = r.inferConstructedType(node, node.Callee, node.Args, node.TypeArguments, s, expected, valueType)
	}
	if callee, ok := node.Callee.(*syntax.Identifier); ok {
		if selected, matched := r.resolveOverload(r.Bindings[callee], node, s); selected.Function != nil {
			signature := genericSignatureOf(selected.Function)
			if len(node.TypeArguments) > 0 {
				r.validateCallSignature(node, signature, s, s)
			} else if !matched && !r.skipTypeChecks && len(signature.typeParameters) == 0 {
				if imported, owner := r.importedCalleeType(callee, s); owner != nil && !imported.PackageDependency {
					r.validateCallArguments(node.Args, node, signature.parameters, owner.importScope(imported), s)
				} else if selected.Function.MissingBody {
					r.validateCallArguments(node.Args, callee, signature.parameters, r.Bindings[callee].declaredIn, s)
				}
			}
			if selected.RuntimeName != "" {
				r.OverloadedCalls[node] = selected
			}
			if len(signature.typeParameters) > 0 {
				if result, specialized := r.typedCallResult(node, signature, s, s, expected); specialized {
					return result
				}
			}
			return selected.Type
		}
	}
	if predicate, owner := r.runtimeArrayPredicateSignature(node, s); owner != nil {
		if result, specialized := r.typedCallResult(node, predicate, owner, s, expected); specialized {
			return result
		}
	}
	if result, specialized := r.typedCallResult(node, signature, origin, s, expected); specialized {
		return result
	}
	return valueType
}
