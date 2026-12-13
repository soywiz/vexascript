package analysis

import (
	"fmt"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type ExtensionCall struct {
	Name         string
	Receiver     syntax.Node
	ReceiverText string
}

type implicitExtension struct {
	Receiver  string
	Type      string
	Extension Extension
}

func (r *Result) receiverLambda(arrow *syntax.Arrow, receiver, label string, visible bool, parent *scope, context callableContext) {
	local := r.extensionScope(receiver, parent)
	alias := fmt.Sprintf("__vexa_receiver_%d", len(r.ReceiverParameters))
	if context.receiver != "" {
		alias = fmt.Sprintf("__vexa_receiver_lambda_%d", len(r.ReceiverParameters))
	}
	local.names["this"].Kind = "receiverAlias"
	r.aliases[local.names["this"]] = alias
	if label != "" {
		local.names["this@"+label] = local.names["this"]
	}
	for name, binding := range local.names {
		if binding.Kind == "extensionMember" {
			r.aliases[binding] = alias + "." + name
		}
	}
	r.bindImplicitExtensions(local, receiver, alias)

	names := []string{alias}
	if arrow.ImplicitParameter && !visible {
		local.functionDepth++
		local.control = controlFlowContext{}
		local.names["it"] = local.names["this"]
	} else {
		local = r.parameterScope(arrow.Parameters, local, false, nil, nil)
		context.bindParameters(r, local, arrow.Parameters)
		for _, parameter := range arrow.Parameters {
			for _, name := range syntax.BindingIdentifiers(parameter.Name) {
				names = append(names, name.Name)
			}
		}
	}
	local.synchronous = arrow.Sync
	local.control.async = arrow.Async || arrow.Sync
	r.ReceiverParameters[arrow] = names
	if block, ok := arrow.Body.(*syntax.Block); ok {
		r.statements(block.Body, local)
	} else {
		r.expression(arrow.Body, local)
	}
}

func (r *Result) bindImplicitExtensions(local *scope, receiver, alias string) {
	for _, candidates := range r.extensions {
		for _, extension := range candidates {
			if extension.Instance || extension.Getter || strings.HasPrefix(extension.Name, "operator") ||
				local.names[extension.Name] != nil {
				continue
			}
			if resolved, found := r.lookupExtension(receiver, extension.Name, "any"); found {
				binding := &Binding{Type: resolved.Type, Kind: "implicitExtension"}
				local.names[extension.Name] = binding
				r.implicitExtensions[binding] = implicitExtension{alias, receiver, resolved}
			}
		}
	}
}

func receiverParameters(parameter *syntax.Parameter) (receiver, visible bool) {
	if parameter.TypeAnnotation == nil {
		return false, false
	}
	_, inner, receiver := strings.Cut(parameter.TypeAnnotation.Name, ".(")
	return receiver, !strings.HasPrefix(inner, ")")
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
	calleeType := r.expressionWithAwait(node.Callee, s, true)
	valueType := "any"
	receiver, label := "", ""
	callback, visible := false, false
	if node.ReceiverBlockShorthand {
		receiver, label, callback, valueType = calleeType, "apply", true, calleeType
	} else {
		switch callee := node.Callee.(type) {
		case *syntax.Identifier:
			if binding := r.Bindings[callee]; binding != nil {
				if binding.Kind == "function" || binding.Kind == "class" || binding.Kind == "method" {
					valueType = binding.Type
					r.ImplicitConstructors[node] = binding.Kind == "class"
					if binding.Kind == "class" {
						r.checkAbstractConstruction(callee)
					}
				}
				if implicit, ok := r.implicitExtensions[binding]; ok {
					receiver, label = implicit.Type, callee.Name
					valueType = implicit.Extension.Type
					callback, visible = implicit.Extension.Callback, implicit.Extension.Visible
					r.ExtensionCalls[node] = ExtensionCall{Name: implicit.Extension.RuntimeName, ReceiverText: implicit.Receiver}
				}
			}
		case *syntax.Member:
			valueType = calleeType
			if name, ok := callee.Property.(*syntax.Identifier); ok && !callee.Computed {
				receiver, label = r.Types[callee.Object], name.Name
				if extension, found := r.extensionMembers[callee]; found && !extension.Getter {
					r.ExtensionCalls[node] = ExtensionCall{Name: extension.RuntimeName, Receiver: callee.Object}
					valueType, callback, visible = extension.Type, extension.Callback, extension.Visible
				} else if binding := r.Bindings[name]; binding != nil {
					if method, ok := binding.Declaration.(*syntax.Method); ok && len(method.Parameters) > 0 {
						callback, visible = receiverParameters(method.Parameters[0])
					}
				} else if extension, ok := r.lookupExtension(receiver, label, "any"); ok && !extension.Getter {
					r.ExtensionCalls[node] = ExtensionCall{Name: extension.RuntimeName, Receiver: callee.Object}
					valueType, callback, visible = extension.Type, extension.Callback, extension.Visible
				}
			}
		}
	}
	signature, origin := r.callSignature(node.Callee, s)
	if r.objectValueTypes != nil && r.ImplicitConstructors[node] {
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
	if r.objectTypes != nil && len(signature.typeParameters) == 0 {
		if name, ok := node.Callee.(*syntax.Identifier); ok {
			if binding := r.Bindings[name]; binding != nil {
				if function, ok := binding.Declaration.(*syntax.Function); ok && !binding.overloaded {
					signature.parameters, origin = function.Parameters, binding.declaredIn
				}
			}
		}
	}
	arrayFrom, standardArrayCall := r.arrayFromSignature(node)
	if standardArrayCall {
		signature, origin = arrayFrom, standardGlobals()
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
	name, direct := node.Callee.(*syntax.Identifier)
	unresolved := direct && r.Bindings[name] == nil
	for index, argument := range node.Args {
		if lambda, ok := argument.(*syntax.Arrow); ok && index == 0 && callback {
			r.receiverLambda(lambda, receiver, label, visible, s, callableContext{unknownParameters: unresolved})
		} else if parameter := callParameter(signature.parameters, argument, index); parameter != nil && parameter.TypeAnnotation != nil {
			r.expressionInContext(argument, s, false, typeMember{name: parameter.TypeAnnotation.Name, scope: contextual})
			if inferred != nil {
				if standardArrayCall && index == 0 {
					r.arrayFromArguments(node, signature, s, inferred)
				}
				inferCallParameter(parameter.TypeAnnotation.Name, r.inferenceType(argument, s), inferred, origin)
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
	r.validateLocalCall(node, s)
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
	if r.ImplicitConstructors[node] {
		r.validateClassConstruction(node.Callee, node.Args, node.TypeArguments, s, node)
		if known, promise := r.standardPromiseConstruction(node.Callee, node.Args, node.TypeArguments, s); promise {
			valueType = known
		} else if callee, ok := node.Callee.(*syntax.Identifier); ok {
			valueType = r.runtimeConstructorType(r.Bindings[callee], node.TypeArguments, node.Args, valueType, s)
		}
		valueType = r.rememberClassInstance(node, node.Callee, node.Args, node.TypeArguments, s, expected, valueType)
	}
	if callee, ok := node.Callee.(*syntax.Identifier); ok {
		if selected, matched := r.resolveOverload(r.Bindings[callee], node.Args); selected.Function != nil {
			if !matched && !r.skipTypeChecks && len(selected.Function.TypeParameters) == 0 {
				if imported, owner := r.importedCalleeType(callee, s); owner != nil && !imported.PackageDependency {
					r.validateCallArguments(node.Args, node, selected.Function.Parameters, owner.importScope(imported), s)
				}
			}
			r.OverloadedCalls[node] = selected
			if signature := genericSignatureOf(selected.Function); len(signature.typeParameters) > 0 {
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
