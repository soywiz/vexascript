package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type ParameterInformation struct {
	Label string `json:"label"`
}

type Signature struct {
	Label         string                 `json:"label"`
	Parameters    []ParameterInformation `json:"parameters"`
	Documentation string                 `json:"documentation,omitempty"`
}

type SignatureHelp struct {
	Signatures      []Signature `json:"signatures"`
	ActiveSignature int         `json:"activeSignature"`
	ActiveParameter int         `json:"activeParameter"`
}

func (w Workspace) SignatureHelp(d *Document, p Position) *SignatureHelp {
	if d == nil || d.Analysis == nil {
		return nil
	}
	context := d.findInvocationContext(p)
	if context == nil {
		return nil
	}
	return w.signatureHelpForInvocation(d, context)
}

func (w Workspace) signatureHelpForInvocation(d *Document, context *invocationContext) *SignatureHelp {
	switch node := context.node.(type) {
	case *syntax.AnnotationApplication:
		declaration := d.annotationDeclaration(node.Name.Name)
		if declaration == nil {
			return nil
		}
		return context.buildSignatureHelp(declaration.Name.Name, annotationParameterLabels(declaration), "", "")
	case *syntax.New:
		class := w.resolveConstructorSignature(d, node.Callee)
		if class == nil {
			if signature := d.Analysis.RuntimeConstructorSignature(node.Callee); signature != nil {
				return context.buildSignatureHelp("new "+signature.Name, signature.Parameters, "", readDocumentation(signature.Comments))
			}
		}
		return context.constructorSignature(d, class, true)
	case *syntax.Class:
		base, name := node, node.BaseName()
		class := w.resolveConstructorSignature(d, base.ExtendsType)
		if class == nil {
			hierarchy := newMethodHierarchy(w, d)
			if owner := hierarchy.resolveType(hierarchy.path, name, false); owner != nil {
				class = hierarchy.document(owner.path).classDeclarations()[owner.name]
			}
		}
		return context.constructorSignature(d, class, false)
	}
	selected, _ := context.node.(*syntax.Call)
	if selected == nil {
		return nil
	}
	binding := context.binding(d)
	if binding == nil || binding.ImplicitReceiver() {
		return d.callableSignatureHelp(selected, context)
	}
	var labels []string
	var name, result, documentation string
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		name = node.Name.Name
		labels = d.parameterLabels(node.Parameters, signatureParameters)
		if node.ReturnType != nil {
			result = ": " + node.ReturnType.Name
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.Method:
		if help := d.callableSignatureHelp(selected, context); help != nil {
			return help
		}
		name = node.Name.Name
		labels = d.parameterLabels(node.Parameters, signatureParameters)
		if node.ReturnType != nil {
			result = ": " + node.ReturnType.Name
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.Class:
		return context.constructorSignature(d, node, false)
	case *syntax.Import:
		if class := w.resolveConstructorSignature(d, selected.Callee); class != nil {
			return context.constructorSignature(d, class, false)
		}
		return d.callableSignatureHelp(selected, context)
	default:
		return d.callableSignatureHelp(selected, context)
	}

	return context.buildSignatureHelp(name, labels, result, documentation)
}

func (d *Document) callableSignatureHelp(call *syntax.Call, context *invocationContext) *SignatureHelp {
	candidates := d.Analysis.InvocationSignatures(call)
	if len(candidates) == 0 {
		return nil
	}
	active := context.activeParameter
	best := 0
	found := false
	signatures := make([]Signature, len(candidates))
	for index, candidate := range candidates {
		result := ""
		if candidate.ReturnType != "" {
			result = ": " + candidate.ReturnType
		}
		signatures[index] = signatureInfo(candidate.Name, candidate.Parameters, result, readDocumentation(candidate.Comments))
		count := len(candidate.Parameters)
		variadic := count > 0 && strings.HasPrefix(candidate.Parameters[count-1], "...")
		if candidate.Selected || !found && (variadic || count >= len(call.Args) && (count > active || count == 0 && len(call.Args) == 0)) {
			best, found = index, true
		}
	}
	return &SignatureHelp{signatures, best, context.activeParameterForSignature(signatures[best])}
}

func (context *invocationContext) buildSignatureHelp(name string, labels []string, result, documentation string) *SignatureHelp {
	signature := signatureInfo(name, labels, result, documentation)
	return &SignatureHelp{[]Signature{signature}, 0, context.activeParameterForSignature(signature)}
}

func signatureInfo(name string, labels []string, result, documentation string) Signature {
	parameters := make([]ParameterInformation, len(labels))
	for i, label := range labels {
		parameters[i] = ParameterInformation{label}
	}
	label := name + "(" + strings.Join(labels, ", ") + ")" + result
	return Signature{label, parameters, documentation}
}

func (context *invocationContext) constructorSignature(d *Document, class *syntax.Class, explicit bool) *SignatureHelp {
	if class == nil {
		return nil
	}
	name, result := class.Name.Name, ": "+class.Name.Name
	if explicit {
		name, result = "new "+name, ""
	} else if identifier, ok := context.callee.(*syntax.Identifier); ok {
		name = identifier.Name
	}
	return context.buildSignatureHelp(name, d.Analysis.ConstructorParameterLabels(context.callee, class), result, "")
}

func (context *invocationContext) activeParameterForSignature(signature Signature) int {
	return min(context.argumentParameterIndex(signature.Parameters), max(0, len(signature.Parameters)-1))
}
