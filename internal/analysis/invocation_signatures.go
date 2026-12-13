package analysis

import (
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
)

type InvocationSignature struct {
	Name       string
	Parameters []string
	ReturnType string
	Comments   []lexer.Comment
}

func (r *Result) InvocationSignatures(call *syntax.Call) []InvocationSignature {
	caller := r.lexicalScope(call.Range.Start.Offset)
	if caller == nil {
		return nil
	}
	if signatures := r.importedInvocationSignatures(call.Callee, caller); len(signatures) > 0 {
		return signatures
	}
	signature, origin := r.callSignature(call.Callee, caller)
	var name *syntax.Identifier
	var comments []lexer.Comment
	switch callee := call.Callee.(type) {
	case *syntax.Identifier:
		name = callee
		if signature.returnType == nil {
			value := r.expressionType(callee, caller)
			if callable, known := callableValueSignature(value); known {
				signature, origin = callable, value.scope
				if receiver, _ := splitReceiverFunctionType(value.name); receiver != "" && len(signature.parameters) > 0 {
					signature.parameters[0].Name = &syntax.Identifier{Name: "this"}
				}
			}
		}
	case *syntax.Member:
		name, _ = callee.Property.(*syntax.Identifier)
		if binding := r.Bindings[name]; binding != nil {
			if method, ok := binding.Declaration.(*syntax.Method); ok {
				comments = method.Comments
				if signature.returnType == nil {
					signature, origin = genericSignatureOf(method), binding.declaredIn
				}
			}
		}
		if name != nil && signature.returnType == nil {
			receiver := primitiveBox(r.Types[callee.Object])
			if receiver == "" {
				if id, ok := callee.Object.(*syntax.Identifier); ok {
					if binding := r.Bindings[id]; binding != nil {
						receiver = binding.runtimeType
					}
				}
			}
			return runtimeInvocationSignatures(receiver, name.Name)
		}
	}
	if name == nil || signature.returnType == nil {
		return nil
	}
	return []InvocationSignature{invocationSignature(name.Name, signature, origin, comments)}
}

func (r *Result) importedInvocationSignatures(callee syntax.Node, caller *scope) []InvocationSignature {
	item, _ := r.importedCalleeType(callee, caller)
	var signatures []InvocationSignature
	for _, declaration := range item.AmbientSignatures {
		signatures = append(signatures, invocationSignature(declaration.Name.Name, genericSignatureOf(declaration), nil, declaration.Comments))
	}
	return signatures
}

// RuntimeConstructorSignature returns the declaration used for a standard constructor.
func (r *Result) RuntimeConstructorSignature(callee syntax.Node) *InvocationSignature {
	name, ok := callee.(*syntax.Identifier)
	if !ok {
		return nil
	}
	if binding := r.Bindings[name]; binding != nil && binding.constructor != nil {
		declaration := binding.constructor
		signature := invocationSignature(name.Name, genericSignatureOf(declaration), nil, declaration.Comments)
		return &signature
	}
	return nil
}

func invocationSignature(name string, signature genericSignature, origin *scope, comments []lexer.Comment) InvocationSignature {
	result := InvocationSignature{Name: name, Comments: comments}
	for _, parameter := range signature.parameters {
		label := bindingNameText(parameter.Name)
		if parameter.Rest {
			label = "..." + label
		} else if parameter.Optional || parameter.DefaultValue != nil {
			label += "?"
		}
		annotation := typeName(parameter.TypeAnnotation, "unknown")
		if origin != nil {
			annotation = origin.resolveType(annotation)
		}
		result.Parameters = append(result.Parameters, label+": "+annotation)
	}
	result.ReturnType = typeName(signature.returnType, "")
	if result.ReturnType != "" && origin != nil {
		result.ReturnType = origin.resolveType(result.ReturnType)
	}
	return result
}

func runtimeInvocationSignatures(receiver, method string) []InvocationSignature {
	if receiver == "" {
		return nil
	}
	var signatures []InvocationSignature
	for _, declaration := range runtimeInterfaceDeclarations(receiver) {
		for _, node := range declaration.Members {
			if candidate, ok := node.(*syntax.InterfaceMethod); ok && candidate.Name.Name == method {
				signatures = append(signatures, invocationSignature(method, genericSignatureOf(candidate), nil, candidate.Comments))
			}
		}
	}
	return signatures
}
