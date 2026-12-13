package analysis

import (
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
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

type runtimeMethodKey struct {
	receiver string
	method   string
}

var runtimeInvocationCache sync.Map

func runtimeInvocationSignatures(receiver, method string) []InvocationSignature {
	if receiver == "" {
		return nil
	}
	key := runtimeMethodKey{receiver, method}
	if cached, found := runtimeInvocationCache.Load(key); found {
		return cached.([]InvocationSignature)
	}
	var results []InvocationSignature
	for _, fragment := range strings.Split(vexascript.ECMAScriptDeclarations, "\ninterface "+receiver+" {")[1:] {
		body, _, closed := strings.Cut(fragment, "\n}")
		if !closed {
			continue
		}
		var documentation []string
		var insideDoc bool
		for raw := range strings.SplitSeq(body, "\n") {
			line := strings.TrimSpace(raw)
			if insideDoc || strings.HasPrefix(line, "/**") {
				documentation = append(documentation, line)
				insideDoc = !strings.Contains(line, "*/")
				continue
			}
			if declarationWord(line) == method {
				if parsed := parsePrimitiveMethod(method, line); parsed != nil {
					var comments []lexer.Comment
					if len(documentation) > 0 {
						tokens, err := lexer.Tokenize(strings.Join(documentation, "\n")+"\n"+line, lexer.Options{TypeScript: true})
						if err == nil && len(tokens) > 0 {
							comments = tokens[0].LeadingComments
						}
					}
					results = append(results, invocationSignature(method, genericSignatureOf(parsed), nil, comments))
				}
			}
			documentation = documentation[:0]
		}
	}
	runtimeInvocationCache.Store(key, results)
	return results
}
