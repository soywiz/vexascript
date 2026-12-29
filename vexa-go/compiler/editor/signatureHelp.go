package editor

import (
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/analysis"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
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
	if application := d.annotationApplicationAt(p); application != nil {
		declaration := d.annotationDeclaration(application.Name.Name)
		if declaration == nil {
			return nil
		}
		active := d.activeArgument(application.Args, p)
		help := buildSignatureHelp(declaration.Name.Name, annotationParameterLabels(declaration), "", "", active)
		help.ActiveParameter = active
		return help
	}
	selected, binding := d.callAt(p)
	if constructor := d.constructorAt(p); constructor != nil &&
		(selected == nil || constructor.Range.Start.Offset > selected.Range.Start.Offset) {
		class := w.resolveConstructor(d, constructor.Callee)
		return d.constructorSignature(class, constructor.Callee, constructor.Args, p, true)
	}
	if base, name := d.baseConstructorAt(p); base != nil {
		class := w.resolveConstructor(d, base.ExtendsType)
		if class == nil {
			hierarchy := newMethodHierarchy(w, d)
			if owner := hierarchy.resolveType(hierarchy.path, name, false); owner != nil {
				class = hierarchy.document(owner.path).classDeclarations()[owner.name]
			}
		}
		return d.constructorSignature(class, base.ExtendsType, base.ExtendsArguments, p, false)
	}
	if selected == nil {
		return nil
	}
	if binding == nil || binding.ImplicitReceiver() {
		return d.callableSignatureHelp(selected, p)
	}
	var labels []string
	var name, result, documentation string
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		name = node.Name.Name
		labels = d.signatureParameterLabels(node.Parameters)
		if node.ReturnType != nil {
			result = ": " + node.ReturnType.Name
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.Method:
		if help := d.callableSignatureHelp(selected, p); help != nil {
			return help
		}
		name = node.Name.Name
		labels = d.signatureParameterLabels(node.Parameters)
		if node.ReturnType != nil {
			result = ": " + node.ReturnType.Name
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.Class:
		return d.constructorSignature(node, selected.Callee, selected.Args, p, false)
	case *syntax.Import:
		if class := w.resolveConstructor(d, selected.Callee); class != nil {
			return d.constructorSignature(class, selected.Callee, selected.Args, p, false)
		}
		return d.callableSignatureHelp(selected, p)
	default:
		return d.callableSignatureHelp(selected, p)
	}

	return buildSignatureHelp(name, labels, result, documentation, d.activeArgument(selected.Args, p))
}

func (d *Document) signatureParameterLabels(parameters []*syntax.Parameter) []string {
	labels := d.parameterLabels(parameters)
	for index, parameter := range parameters {
		if name, annotation, typed := strings.Cut(labels[index], ":"); typed {
			if parameter.Rest {
				name = "..." + name
			} else if parameter.Optional || parameter.DefaultValue != nil {
				name += "?"
			}
			labels[index] = name + ":" + annotation
		}
	}
	return labels
}

func (d *Document) callableSignatureHelp(call *syntax.Call, p Position) *SignatureHelp {
	candidates := d.Analysis.InvocationSignatures(call)
	if len(candidates) == 0 {
		return nil
	}
	active := d.activeArgument(call.Args, p)
	best := 0
	found := false
	signatures := make([]Signature, len(candidates))
	for index, candidate := range candidates {
		result := ""
		if candidate.ReturnType != "" {
			result = ": " + candidate.ReturnType
		}
		signatures[index] = buildSignatureHelp(candidate.Name, candidate.Parameters, result, readDocumentation(candidate.Comments), active).Signatures[0]
		count := len(candidate.Parameters)
		variadic := count > 0 && strings.HasPrefix(candidate.Parameters[count-1], "...")
		if candidate.Selected || !found && (variadic || count >= len(call.Args) && (count > active || count == 0 && len(call.Args) == 0)) {
			best, found = index, true
		}
	}
	return &SignatureHelp{signatures, best, min(active, max(0, len(candidates[best].Parameters)-1))}
}

func buildSignatureHelp(name string, labels []string, result, documentation string, active int) *SignatureHelp {
	parameters := make([]ParameterInformation, len(labels))
	for i, label := range labels {
		parameters[i] = ParameterInformation{label}
	}
	label := name + "(" + strings.Join(labels, ", ") + ")" + result
	return &SignatureHelp{[]Signature{{label, parameters, documentation}}, 0, min(active, max(0, len(labels)-1))}
}

func (d *Document) constructorAt(p Position) *syntax.New {
	var selected *syntax.New
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if !LSPRange(node).contains(p) {
			return false
		}
		if candidate, ok := node.(*syntax.New); ok && compare(p, LSPRange(candidate.Callee).End) > 0 && compare(p, LSPRange(candidate).End) < 0 {
			selected = candidate
		}
		return true
	}, nil)
	return selected
}

func (w Workspace) resolveConstructor(d *Document, callee syntax.Node) *syntax.Class {
	id, ok := callee.(*syntax.Identifier)
	if !ok {
		return nil
	}
	if binding := d.Analysis.Bindings[id]; binding != nil {
		if class, ok := binding.Declaration.(*syntax.Class); ok {
			return class
		}
		// A resolved value import is authoritative. Looking for a constructor
		// on disk would reanalyze the runtime module for every call argument.
		if declaration := binding.ImportedDeclaration(); declaration != nil {
			class, _ := declaration.(*syntax.Class)
			return class
		}
		if binding.Kind == "class" || binding.Kind == "import" {
			hierarchy := newMethodHierarchy(w, d)
			if owner := hierarchy.resolveType(hierarchy.path, id.Name, false); owner != nil {
				return hierarchy.document(owner.path).classDeclarations()[owner.name]
			}
		}
	}
	return nil
}

func (d *Document) constructorSignature(class *syntax.Class, callee syntax.Node, arguments []syntax.Node, p Position, explicit bool) *SignatureHelp {
	if class == nil {
		return nil
	}
	name, result := class.Name.Name, ": "+class.Name.Name
	if explicit {
		name, result = "new "+name, ""
	} else if identifier, ok := callee.(*syntax.Identifier); ok {
		name = identifier.Name
	}
	return buildSignatureHelp(name, constructorParameterLabels(class), result, "", d.activeArgument(arguments, p))
}

func constructorParameterLabels(class *syntax.Class) []string {
	var labels []string
	for _, parameter := range class.PrimaryParameters {
		labels = append(labels, constructorParameterLabel(parameter.Name.Name, parameter.TypeAnnotation, parameter.DefaultValue != nil, false))
	}
	if class.PrimaryParameters == nil {
		if method := classConstructor(class); method != nil {
			for _, parameter := range method.Parameters {
				if identifier, ok := parameter.Name.(*syntax.Identifier); ok && identifier.Name != "this" {
					labels = append(labels, constructorParameterLabel(identifier.Name, parameter.TypeAnnotation, parameter.Optional || parameter.DefaultValue != nil, parameter.Rest))
				}
			}
		}
	}
	return labels
}

func constructorParameterLabel(name string, annotation *syntax.Identifier, optional, rest bool) string {
	if rest {
		name = "..." + name
	}
	if optional {
		name += "?"
	}
	typeName := "unknown"
	if annotation != nil {
		typeName = annotation.Name
	}
	return name + ": " + typeName
}

func (d *Document) callAt(p Position) (*syntax.Call, *analysis.Binding) {
	if d.Analysis == nil {
		return nil, nil
	}
	var selected *syntax.Call
	for _, call := range d.Analysis.Calls {
		if LSPRange(call).contains(p) && compare(p, LSPRange(call.Callee).End) > 0 && compare(p, LSPRange(call).End) < 0 &&
			(selected == nil || call.Range.Start.Offset >= selected.Range.Start.Offset) {
			selected = call
		}
	}
	if selected == nil {
		return nil, nil
	}
	var id *syntax.Identifier
	switch callee := selected.Callee.(type) {
	case *syntax.Identifier:
		id = callee
	case *syntax.Member:
		id, _ = callee.Property.(*syntax.Identifier)
	}
	return selected, d.Analysis.Bindings[id]
}

func (d *Document) activeArgument(arguments []syntax.Node, p Position) int {
	offset := byteOffset(d.Source, p)
	active := 0
	for i := 1; i < len(arguments); i++ {
		previous := byteOffset(d.Source, LSPRange(arguments[i-1]).End)
		start := byteOffset(d.Source, LSPRange(arguments[i]).Start)
		if offset >= start {
			active = i
			continue
		}
		if previous <= offset {
			tokens, err := lexer.Tokenize(d.Source[previous:offset], lexer.Options{})
			if err == nil && len(tokens) == 2 && tokens[0].Kind == lexer.Symbol && tokens[0].Value.String() == "," {
				active = i
			}
		}
		break
	}
	if len(arguments) > 0 && active == len(arguments)-1 {
		last := byteOffset(d.Source, LSPRange(arguments[active]).End)
		if last <= offset {
			tokens, err := lexer.Tokenize(d.Source[last:offset], lexer.Options{})
			if err == nil && len(tokens) == 2 && tokens[0].Kind == lexer.Symbol && tokens[0].Value.String() == "," {
				active++
			}
		}
	}
	return active
}
