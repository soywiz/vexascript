package editor

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/analysis"
	"github.com/soywiz/vexascript/vexa-go/lexer"
	"github.com/soywiz/vexascript/vexa-go/modulegraph"
	"github.com/soywiz/vexascript/vexa-go/syntax"
)

type Markup struct {
	Kind  string `json:"kind"`
	Value string `json:"value"`
}

type Hover struct {
	Contents Markup `json:"contents"`
	Range    Range  `json:"range"`
}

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

func (d *Document) Hover(p Position) *Hover {
	if parameter, location := d.documentationParameterAt(p); parameter != nil {
		if binding := d.Analysis.Bindings[parameter]; binding != nil {
			valueType := binding.Type
			if declaration, ok := binding.Declaration.(*syntax.Parameter); ok && declaration.TypeAnnotation != nil {
				valueType = declaration.TypeAnnotation.Name
			}
			return markdownHover("parameter "+parameter.Name+": "+valueType, "", location)
		}
	}
	if property, location := d.intrinsicJSXTagAt(p); property.Declaration != nil {
		kind := "let "
		if property.Intrinsic {
			kind = "class "
		}
		return markdownHover(kind+property.Name+": "+property.Type, "", location)
	}
	if property, location := d.jsxAttributeAt(p); property.Declaration != nil {
		if property.Intrinsic {
			return markdownHover("let "+property.Name+": "+property.Type, "", location)
		}
		return markdownHover("parameter "+property.Name+": "+property.Type, "", location)
	}
	if hover, _ := d.contextualObjectProperty(p); hover != nil {
		return hover
	}
	if declaration, name := d.annotationAt(p); declaration != nil {
		return markdownHover(annotationLabel(declaration), "", LSPRange(name))
	}
	binding, id := d.bindingAt(p)
	if target := d.typeSymbolAt(p, binding); target != nil {
		if alias, ok := target.declaration.(*syntax.TypeAlias); ok {
			parameters := make([]string, len(alias.TypeParameters))
			for i, parameter := range alias.TypeParameters {
				parameters[i] = parameter.Name.Name
			}
			label := "type " + target.name
			if len(parameters) > 0 {
				label += "<" + strings.Join(parameters, ", ") + ">"
			}
			if text := d.Analysis.TypeAliasHoverText(target.name, target.offset); text != "" {
				return markdownHover(label+" = "+text, "", target.span)
			}
		}
	}
	if binding == nil {
		if target := d.operatorAt(p); target != nil {
			return d.operatorHover(target)
		}
		return d.expressionHover(p)
	}
	if current, ok := FilePath(d.URI); ok && binding.Kind == "field" {
		if source := binding.SourcePath(); source != "" && source != current {
			return d.expressionHover(p)
		}
	}
	if imported, ok := binding.Declaration.(*syntax.Import); ok {
		if signatures := d.Analysis.ImportedFunctionSignatures(id); len(signatures) > 0 {
			selected := signatures[0]
			label := "function " + binding.Name.Name + ": (" + strings.Join(selected.Parameters, ", ") + ") => " + selected.ReturnType
			return markdownHover(label, readDocumentation(selected.Comments), LSPRange(id))
		}
		if binding.Type == "any" && modulegraph.IsNodeBuiltin(imported.Path()) {
			return markdownHover("const "+binding.Name.Name+": any", "", LSPRange(id))
		}
	}
	kind := binding.Kind
	switch kind {
	case "val":
		kind = "const"
	case "var":
		kind = "let"
	}
	valueType := binding.Type
	if inferred := d.Analysis.Types[id]; inferred != "" && inferred != "any" {
		valueType = inferred
	}
	name := binding.Name.Name
	if kind != "field" || id == binding.Name {
		name = kind + " " + name
	}
	text := name + ": " + valueType
	documentation := ""
	switch node := binding.Declaration.(type) {
	case *syntax.Function:
		text = "function " + node.Name.Name + ": (" + strings.Join(d.parameterLabels(node.Parameters), ", ") + ") => " + binding.Type
		documentation = readDocumentation(node.Comments)
	case *syntax.Method:
		text = d.methodHoverLabel(node, binding.Type)
		if node.Accessor != "get" {
			text = "method " + text
		}
		documentation = readDocumentation(node.Comments)
	case *syntax.PrimaryParameter:
		text = binding.Name.Name + ": " + valueType
	case *syntax.Class:
		documentation = readDocumentation(node.Comments)
	}
	return markdownHover(text, documentation, LSPRange(id))
}

func markdownHover(text, documentation string, location Range) *Hover {
	markdown := "```typescript\n" + text + "\n```"
	if documentation != "" {
		markdown += "\n\n" + documentation
	}
	return &Hover{Markup{"markdown", markdown}, location}
}

// Hover includes the module and member information available to the language server.
func (w Workspace) Hover(doc *Document, pos Position) *Hover {
	if hover := w.ImportPathHover(doc, pos); hover != nil {
		return hover
	}
	if doc.Analysis == nil {
		return nil
	}
	if opening, closing, found := doc.openingJSXReference(pos); found {
		if hover := w.Hover(doc, opening); hover != nil {
			hover.Range = closing
			return hover
		}
		return nil
	}
	if navigation := w.namedArgumentNavigation(doc, pos); navigation != nil {
		return navigation.hover()
	}
	if navigation := w.baseConstructorNavigation(doc, pos); navigation != nil {
		return navigation.hover()
	}
	if navigation := doc.runtimeConstructorNavigation(pos); navigation != nil {
		return navigation.hover()
	}
	var result *Hover
	syntax.WalkNodes(doc.Program, func(node syntax.Node) bool {
		if result != nil || !LSPRange(node).contains(pos) {
			return false
		}
		if reference, ok := node.(*syntax.PropertyReference); ok && LSPRange(reference.Property).contains(pos) {
			if binding := doc.Analysis.Bindings[reference.Property]; binding != nil {
				result = w.boundMemberHover(doc, reference.Property, binding, binding.Type)
			}
		}
		if member, ok := node.(*syntax.Member); ok && !member.Computed {
			if name, ok := member.Property.(*syntax.Identifier); ok && LSPRange(name).contains(pos) {
				if binding := doc.Analysis.Bindings[name]; binding != nil {
					valueType := doc.Analysis.Types[member]
					if valueType == "" || valueType == "any" || valueType == "unknown" {
						valueType = binding.Type
					}
					result = w.boundMemberHover(doc, name, binding, valueType)
				} else {
					if extension, ok := doc.Analysis.MemberExtension(member); ok && extension.Getter {
						if property, ok := extension.Declaration.(*syntax.Variable); ok {
							owner := doc
							if path := extension.SourcePath(); path != "" && URI(path) != doc.URI {
								owner = w.document(path)
							}
							documentation := ""
							if owner != nil && owner.Program != nil {
								first, _, _ := owner.Program.BoundaryTokens(property.Location())
								documentation = readDocumentation(first.Comments())
							}
							result = markdownHover(name.Name+": "+doc.Analysis.MemberHoverType(member), documentation, LSPRange(name))
							return false
						}
					}
					signature := doc.Analysis.ResolvedMemberInvocation(member)
					if signature == nil {
						signature = doc.Analysis.RuntimeMemberInvocation(member)
					}
					if signature != nil {
						label := signature.Name + ": (" + strings.Join(signature.Parameters, ", ") + ") => " + signature.ReturnType
						result = markdownHover(label, readDocumentation(signature.Comments), LSPRange(name))
					} else if value := doc.Analysis.MemberHoverType(member); value != "" && value != "unknown" {
						var documentation string
						if definition, known := doc.Analysis.RuntimeMemberDeclaration(member); known {
							documentation = readDocumentation(definition.Comments)
						}
						result = markdownHover(name.Name+": "+value, documentation, LSPRange(name))
					}
				}
			}
		}
		return result == nil
	}, nil)
	if result != nil {
		return result
	}
	if path, ok := FilePath(doc.URI); ok {
		if target, label, span := w.inlineImportTypeReference(path, doc, pos); target != nil {
			return markdownHover(label, "", span)
		}
	}
	if navigation := w.typeQueryNavigation(doc, pos); navigation != nil {
		return navigation.hover()
	}
	if navigation := doc.typeNavigationAt(pos); navigation != nil {
		if strings.Contains(navigation.name, ".") {
			return markdownHover("type "+navigation.name, "", navigation.span)
		}
		if _, class := navigation.declaration.(*syntax.Class); class && navigation.heritage && navigation.location.URI != doc.URI {
			return markdownHover("variable "+navigation.name+": "+navigation.name, "", navigation.span)
		}
	}
	return doc.Hover(pos)
}

func (w Workspace) boundMemberHover(doc *Document, name *syntax.Identifier, binding *analysis.Binding, valueType string) *Hover {
	location := LSPRange(name)
	switch declaration := binding.Declaration.(type) {
	case *syntax.Method:
		return markdownHover(doc.methodHoverLabel(declaration, valueType), readDocumentation(declaration.Comments), location)
	case *syntax.PrimaryParameter:
		return markdownHover(name.Name+": "+valueType, "", location)
	case *syntax.Field:
		owner := doc
		if target := w.memberReferenceTarget(doc, binding); target.doc != nil {
			owner = target.doc
			declaration, _ = target.binding.Declaration.(*syntax.Field)
		}
		if declaration != nil {
			first, _, _ := owner.Program.BoundaryTokens(declaration.Location())
			return markdownHover(name.Name+": "+valueType, readDocumentation(first.Comments()), location)
		}
	}
	return nil
}

func (d *Document) methodHoverLabel(method *syntax.Method, valueType string) string {
	if method.Accessor == "get" {
		return method.Name.Name + ": " + valueType
	}
	return method.Name.Name + ": (" + strings.Join(d.parameterLabels(method.Parameters), ", ") + ") => " + valueType
}

func (d *Document) expressionHover(p Position) *Hover {
	if d.Analysis == nil {
		return nil
	}
	var result *Hover
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		return LSPRange(node).contains(p)
	}, func(node syntax.Node) {
		name := d.Analysis.Types[node]
		location := LSPRange(node)
		if name != "" && (result == nil || rangeSize(location) < rangeSize(result.Range)) {
			result = markdownHover("expression: "+name, "", location)
		}
	})
	return result
}

func (d *Document) parameterLabels(parameters []*syntax.Parameter) []string {
	labels := make([]string, len(parameters))
	for i, parameter := range parameters {
		if name, ok := parameter.Name.(*syntax.Identifier); ok {
			valueType := "any"
			if binding := d.Analysis.Bindings[name]; binding != nil {
				valueType = binding.Type
			} else if parameter.TypeAnnotation != nil {
				valueType = parameter.TypeAnnotation.Name
			}
			labels[i] = name.Name + ": " + valueType
		} else {
			span := LSPRange(parameter.Name)
			label := d.Source[byteOffset(d.Source, span.Start):byteOffset(d.Source, span.End)]
			labels[i] = label + ": any"
		}
	}
	return labels
}

func readDocumentation(comments []lexer.Comment) string {
	var lines []string
	for i := len(comments) - 1; i >= 0; i-- {
		comment := comments[i].Value.String()
		if strings.HasPrefix(comment, "///") {
			lines = append(lines, strings.TrimSpace(strings.TrimPrefix(comment, "///")))
		} else if len(lines) > 0 {
			break
		}
	}
	slices.Reverse(lines)
	if len(lines) > 0 {
		return strings.TrimSpace(strings.Join(lines, "\n"))
	}
	for i := len(comments) - 1; i >= 0; i-- {
		comment := comments[i].Value.String()
		if strings.HasPrefix(comment, "/**") {
			raw := strings.TrimSuffix(strings.TrimPrefix(comment, "/**"), "*/")
			lines := strings.Split(raw, "\n")
			for i, line := range lines {
				lines[i] = strings.TrimSpace(strings.TrimPrefix(strings.TrimSpace(line), "*"))
			}
			return strings.TrimSpace(strings.Join(lines, "\n"))
		}
	}
	return ""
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
	if binding == nil {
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
		if !found && (variadic || count >= len(call.Args) && (count > active || count == 0 && len(call.Args) == 0)) {
			best, found = index, true
		}
	}
	return &SignatureHelp{signatures, best, min(active, max(0, len(candidates[best].Parameters)-1))}
}

func (d *Document) baseConstructorAt(p Position) (*syntax.Class, string) {
	var selected *syntax.Class
	caret := byteOffset(d.Source, p)
	syntax.WalkNodes(d.Program, func(node syntax.Node) bool {
		if !LSPRange(node).contains(p) {
			return false
		}
		class, ok := node.(*syntax.Class)
		if !ok || class.ExtendsType == nil || class.ExtendsArguments == nil {
			return true
		}
		start := class.ExtendsType.Range.End.Offset
		end := class.Range.End.Offset
		if start < 0 || caret <= start || end < caret || end > len(d.Source) {
			return true
		}
		tokens, err := lexer.Tokenize(d.Source[start:end], lexer.Options{})
		if err != nil || len(tokens) < 2 || tokens[0].Value.String() != "(" {
			return true
		}
		depth := 0
		for _, token := range tokens {
			if token.Kind != lexer.Symbol {
				continue
			}
			switch token.Value.String() {
			case "(":
				depth++
			case ")":
				depth--
				if depth == 0 {
					if caret <= start+token.Range.Start.Offset {
						selected = class
					}
					return false
				}
			}
		}
		return true
	}, nil)
	if selected == nil {
		return nil, ""
	}
	return selected, selected.BaseName()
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
