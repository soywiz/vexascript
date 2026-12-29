package analysis

import (
	"iter"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type classMembers struct {
	Declaration *syntax.Class
	Parent      string
	Members     map[string]*Binding
}

func (r *Result) Interface(name string) *syntax.Interface {
	base, _, _ := strings.Cut(name, "<")
	return r.Interfaces[base]
}

// RuntimeTypeName resolves an emitted constructor reference in decorator metadata.
func (r *Result) RuntimeTypeName(name string) string {
	if class := r.classes[name].Declaration; class != nil && class.JavaScriptName() != nil {
		return *class.JavaScriptName()
	}
	return name
}

func (r *Result) RuntimeBaseName(class *syntax.Class) string {
	base := class.BaseName()
	if !class.TypeScript && r.Interface(base) != nil && r.classes[base].Declaration == nil {
		return ""
	}
	return base
}

// Aliases and their exported names share a declaration. Compare declarations
// to avoid treating unrelated imported classes or enums as interchangeable.
func (r *Result) sameImportedNominal(from, to string) bool {
	if len(r.imports) == 0 {
		return false
	}
	if enum := r.Enums[from]; enum != nil && enum == r.Enums[to] {
		return true
	}
	left := r.classes[from].Declaration
	return left != nil && left == r.classes[to].Declaration
}

func (r *Result) inheritsClass(from, to string) bool {
	for visited := 0; visited < len(r.classes); visited++ {
		from = r.classes[from].Parent
		if from == "" {
			return false
		}
		if from == to {
			return true
		}
	}
	return false
}

func (r *Result) declareClass(class *syntax.Class, s *scope) {
	r.bind(s, class.Name, class, "class", class.Name.Name)
	info := s.declareClassType(class)
	*info = r.collectClassMembers(class, s)
	r.classes[class.Name.Name] = *info
}

func (r *Result) collectClassMembers(class *syntax.Class, s *scope) classMembers {
	info := classMembers{Declaration: class, Parent: class.BaseName(), Members: make(map[string]*Binding)}
	for _, parameter := range class.PrimaryParameters {
		info.Members[parameter.Name.Name] = &Binding{Name: parameter.Name, Declaration: parameter, Type: typeName(parameter.TypeAnnotation, "any"), Kind: "field", declaredIn: s, methodOwner: class}
	}
	for _, member := range class.Members {
		switch member := member.(type) {
		case *syntax.Field:
			binding := &Binding{Name: member.Name, Declaration: member, Type: typeName(member.TypeAnnotation, "any"), Kind: "field", declaredIn: s, methodOwner: class}
			info.Members[member.Name.Name] = binding
			if member.Static {
				r.staticOwners[binding] = class.Name.Name
			}
		case *syntax.Method:
			kind := "method"
			if member.Accessor != "" {
				kind = "field"
			}
			previous := info.Members[member.Name.Name]
			result := typeName(member.ReturnType, "any")
			binding := &Binding{
				Name: member.Name, Declaration: member, Type: callableResult(result, member.Async || member.Sync, member.Generator), Kind: kind,
				declaredIn: s, overloaded: previous != nil && member.Accessor == "", methodOwner: class,
			}
			if member.Accessor == "set" {
				if previous != nil {
					if getter, ok := previous.Declaration.(*syntax.Method); ok && getter.Accessor == "get" {
						binding = previous
					}
				}
				binding.setter = member
				if setterOnly(binding) && len(member.Parameters) == 1 {
					binding.Type = typeName(member.Parameters[0].TypeAnnotation, "any")
				}
			} else if member.Accessor == "get" && previous != nil {
				binding.setter = previous.setter
			}
			info.Members[member.Name.Name] = binding
			if member.Static {
				r.staticOwners[binding] = class.Name.Name
			}
			if member.Name.Name == "constructor" {
				for _, parameter := range member.Parameters {
					if parameter.AccessModifier != "" || parameter.Readonly {
						if id, ok := parameter.Name.(*syntax.Identifier); ok {
							info.Members[id.Name] = &Binding{Name: id, Declaration: parameter, Type: typeName(parameter.TypeAnnotation, "any"), Kind: "field", declaredIn: s, methodOwner: class}
						}
					}
				}
			}
		}
	}
	for _, delegate := range class.Delegates {
		if declaration := r.Interface(delegate.TypeAnnotation.Name); declaration != nil {
			for _, member := range declaration.Members {
				var binding *Binding
				switch member := member.(type) {
				case *syntax.InterfaceProperty:
					binding = &Binding{Name: member.Name, Declaration: member, Type: typeName(member.TypeAnnotation, "any"), Kind: "field"}
				case *syntax.InterfaceMethod:
					binding = &Binding{Name: member.Name, Declaration: member, Type: typeName(member.ReturnType, "any"), Kind: "method"}
				}
				if binding != nil && info.Members[binding.Name.Name] == nil {
					info.Members[binding.Name.Name] = binding
				}
			}
		}
	}
	return info
}

// Resolve each base in its declaring module. A grandparent need not be imported by the caller.
func (r *Result) classHierarchy(name string, origin *scope) iter.Seq2[classMembers, *scope] {
	return func(yield func(classMembers, *scope) bool) {
		seen := make(map[*syntax.Class]bool)
		for name != "" {
			class, owner := origin.classType(name)
			if class == nil || seen[class] {
				return
			}
			seen[class] = true
			info := r.classes[name]
			if info.Declaration != class {
				if imported := owner.classInfo(class); imported != nil {
					info = *imported
				} else {
					info = r.collectClassMembers(class, owner)
				}
			}
			if !yield(info, owner) {
				return
			}
			name, origin = info.Parent, owner
		}
	}
}

func (s *scope) parentName(class *syntax.Class) string {
	if class.ExtendsArguments != nil && class.Name != nil {
		if info := s.classInfo(class); info != nil {
			return info.Parent
		}
	}
	return class.BaseName()
}

func (s *scope) classInfo(class *syntax.Class) *classMembers {
	for current := s; current != nil; current = current.parent {
		if declared := current.classDeclarations[class.Name.Name]; declared != nil && declared.Declaration == class {
			if declared.Members != nil {
				return declared
			}
			if current.lookupValue != nil && !current.packageDependency {
				if info := current.lookupValue(class.Name.Name).classInfo; info != nil && info.Declaration == class {
					return info
				}
			}
			break
		}
	}
	return nil
}

func (s *scope) declareClassType(class *syntax.Class) *classMembers {
	if s.classDeclarations == nil {
		s.classDeclarations = make(map[string]*classMembers)
	}
	info := &classMembers{Declaration: class}
	s.classDeclarations[class.Name.Name] = info
	return info
}

func (s *scope) classType(name string) (*syntax.Class, *scope) {
	if name == "" || primitiveType(name) != "" {
		return nil, nil
	}
	for owner := s; owner != nil; owner = owner.parent {
		if class := owner.classDeclarations[name]; class != nil {
			return class.Declaration, owner
		}
		if namespace, local := owner.namespaceMember(name); namespace != nil {
			if class := namespace.classDeclarations[local]; class != nil {
				return class.Declaration, namespace
			}
		}
		item := owner.importedType(name)
		if class, ok := item.Declaration.(*syntax.Class); ok {
			return class, owner.importScope(item)
		}
	}
	return nil, nil
}

func classAssignable(from string, source *scope, to string, target *scope) bool {
	base, _ := typeReference(from)
	left, origin := source.classType(base)
	if left == nil {
		return false
	}
	targetBase, arguments := typeReference(to)
	right, declaredIn := target.classType(targetBase)
	if right == nil {
		return false
	}
	if len(arguments) == 0 {
		if !classExtends(left, origin, right) {
			return false
		}
		if len(right.TypeParameters) == 0 {
			return true
		}
		actual := classInstanceScope(typeMember{name: from, scope: source}, right, declaredIn)
		for _, parameter := range right.TypeParameters {
			if parameter.DefaultType == nil || actual.resolveType(parameter.Name.Name) != declaredIn.resolveType(parameter.DefaultType.Name) {
				return false
			}
		}
		return true
	}
	return left == right && len(arguments) == len(right.TypeParameters) &&
		!slices.ContainsFunc(arguments, func(argument string) bool { return argument != "any" })
}

func classExtends(class *syntax.Class, origin *scope, target *syntax.Class) bool {
	seen := make(map[*syntax.Class]bool)
	for class != nil && !seen[class] {
		if class == target {
			return true
		}
		seen[class] = true
		base := origin.parentName(class)
		if base == "" {
			return false
		}
		class, origin = origin.classType(base)
	}
	return false
}

func (r *Result) member(class, name string) *Binding {
	class, _ = typeReference(class)
	for checked := 0; checked < len(r.classes) && class != ""; checked++ {
		info := r.classes[class]
		if member := info.Members[name]; member != nil {
			return member
		}
		class = info.Parent
	}
	return nil
}

func (r *Result) analyzeBaseFactory(class *syntax.Class, s *scope) bool {
	base := class.ExtendsType
	if base == nil || class.ExtendsArguments == nil || class.PrimaryParameters != nil {
		return false
	}
	name, typeArgs := typeReference(base.Name)
	parts := strings.Split(name, ".")
	if !class.TypeScript {
		binding := s.lookup(parts[0])
		if binding == nil {
			return false
		}
		if len(parts) != 1 || binding.Kind != "function" {
			member := binding.member
			for _, property := range parts[1:] {
				var ok bool
				member, ok = member.at(strconv.Quote(property), make(map[aliasReference]bool))
				if !ok {
					return false
				}
			}
			if _, callable := callableValueSignature(member); !callable && member.method == nil && member.name != "function" {
				return false
			}
		}
	}
	identifier := func(name string) *syntax.Identifier {
		return &syntax.Identifier{Base: base.Base, Name: name}
	}
	var callee syntax.Node = base
	if len(parts) > 1 || len(typeArgs) > 0 {
		callee = identifier(parts[0])
		for _, part := range parts[1:] {
			callee = &syntax.Member{Base: syntax.Base{Kind: syntax.MemberExpression, Range: base.Range}, Object: callee, Property: identifier(part)}
		}
	}
	call := &syntax.Call{Base: syntax.Base{Kind: syntax.CallExpression, Range: base.Range}, Callee: callee, Args: class.ExtendsArguments}
	for _, argument := range typeArgs {
		call.TypeArguments = append(call.TypeArguments, identifier(argument))
	}
	if r.BaseFactories == nil {
		r.BaseFactories = make(map[*syntax.Identifier]*syntax.Call)
	}
	r.BaseFactories[base] = call
	result := strings.TrimPrefix(r.expression(call, s), "typeof ")
	if !r.skipTypeChecks {
		r.checkPrimitiveInvocation(base, result, "constructable")
	}
	if class.Kind == syntax.ClassStatement {
		info := r.classes[class.Name.Name]
		info.Parent = result
		r.classes[class.Name.Name] = info
		if declaration := s.classInfo(class); declaration != nil {
			declaration.Parent = result
		}
	}
	return true
}

func (r *Result) analyzeClass(class *syntax.Class, s *scope) {
	factory := r.analyzeBaseFactory(class, s)
	if !r.skipTypeChecks {
		r.checkClassDeclaration(class)
	}
	for _, extra := range class.ExtraExtendsTypes {
		r.addIssue(extra, "MYL2000", "A class can only extend a single class")
	}
	for _, extra := range class.ExtraImplementsTypes {
		r.addIssue(extra, "MYL2000", "A class can only have one 'implements' clause; list multiple interfaces separated by commas")
	}
	ctor := s.child()
	ctor.enclosingClass = class
	ctor.declaredTypeParameters = class.TypeParameters
	for _, parameter := range class.PrimaryParameters {
		r.reportUnknownTypes(parameter.TypeAnnotation, ctor)
		inferred := r.expression(parameter.DefaultValue, ctor)
		r.bind(ctor, parameter.Name, parameter, "parameter", typeName(parameter.TypeAnnotation, inferred))
	}
	if !factory {
		for _, argument := range class.ExtendsArguments {
			r.expression(argument, ctor)
		}
	}
	if !factory && !r.skipTypeChecks && class.ExtendsType != nil && (class.PrimaryParameters != nil || len(class.ExtendsArguments) > 0) {
		base, arguments := typeReference(class.ExtendsType.Name)
		if parent, origin := ctor.classType(base); parent != nil {
			if parameters, known := classConstructorParameters(parent); known {
				origin = specializeClass(parent, origin, arguments, ctor)
				r.validateCallArguments(class.ExtendsArguments, class.ExtendsType, parameters, origin, ctor)
			}
		}
	}

	local := s.child()
	local.enclosingClass = class
	local.declaredTypeParameters = class.TypeParameters
	name := class.Name.Name
	local.names["this"] = &Binding{Type: name}
	parent := r.classes[name].Parent
	if parent != "" {
		local.names["super"] = &Binding{Type: parent}
	}
	for info, owner := range r.classHierarchy(name, s) {
		for key, binding := range info.Members {
			if !class.TypeScript && local.names[key] == nil {
				// A cached base class may have been analyzed without the
				// consumer's global augmentations. Keep the declaring file's
				// imports, but use its scope in this analysis.
				if binding.Kind == "field" && binding.declaredIn != nil && binding.declaredIn != owner {
					field := *binding
					field.declaredIn = owner
					binding = &field
				}
				local.names[key] = binding
			}
			r.Bindings[binding.Name] = binding
		}
		if class.TypeScript {
			break
		}
	}
	r.trackScope(class, local)
	for _, delegate := range class.Delegates {
		r.expression(delegate.Expression, local)
	}
	for _, node := range class.Members {
		// Check decorators in source order before the separate method body pass.
		if method, ok := node.(*syntax.Method); ok {
			for _, parameter := range method.Parameters {
				if parameter.AnnotationMetadata == nil {
					continue
				}
				if r.experimentalDecorators || r.skipTypeChecks {
					r.checkNodeAnnotations(parameter, s)
				} else {
					for _, decorator := range parameter.Annotations {
						r.addIssue(decorator.Name, "MYL2000", "Parameter decorators require experimentalDecorators")
					}
				}
			}
			r.checkNodeAnnotations(method, s)
			continue
		}
		if field, ok := node.(*syntax.Field); ok {
			r.checkNodeAnnotations(field, s)
			if !class.Declared && !field.Declared && field.Initializer == nil && (field.DeclarationKind == "val" || field.DeclarationKind == "const") {
				r.addIssue(field.Name, "MYL2000", "'%s' declarations must be initialized", field.DeclarationKind)
			}
			unknownType := r.reportUnknownTypes(field.TypeAnnotation, local)
			inferred := r.expression(field.Initializer, local)
			if !unknownType && field.TypeAnnotation != nil && field.Initializer != nil && !r.skipTypeChecks {
				name := field.TypeAnnotation.Name
				if field.Optional {
					name += " | undefined"
				}
				r.checkWriteType(field.Name, field.Initializer, inferred, typeMember{name: name, scope: local}, local)
			}
			if binding := r.Bindings[field.Name]; binding != nil {
				binding.Type = typeName(field.TypeAnnotation, inferred)
			}
		}
	}
	for _, init := range class.InitBlocks {
		body := local.child()
		body.control = controlFlowContext{allowsReturn: true}
		r.statements(init.Body.Body, body)
	}
	for _, node := range class.Members {
		if method, ok := node.(*syntax.Method); ok {
			if method.Abstract && !class.Abstract && !class.Declared {
				r.addIssue(method.Name, "MYL2000", "Abstract member '%s' can only appear within an abstract class", method.Name.Name)
			}
			if method.MissingBody && !class.Declared && !method.Abstract {
				r.addIssue(method.Name, "MYL2000", "Class method '%s' must have a body", method.Name.Name)
			}
			r.checkAccessorArity(method.Accessor, method.Name.Name, method.Name, method.Parameters)
			if method.Operator != "" && !r.skipTypeChecks {
				r.checkOperatorArity(method.Name, method.Operator, len(method.Parameters))
			}
			r.expression(method.ComputedKey, s)
			methodScope := r.parameterScope(method.Parameters, local, true, method.TypeParameters, method.ReturnType)
			methodScope.hasArguments = true
			methodScope.enclosingMethod = method
			methodScope.synchronous = method.Sync
			async := method.Async || method.Sync
			if method.Generator && method.ReturnType == nil {
				if binding := r.Bindings[method.Name]; binding != nil && binding.Declaration == method {
					methodScope.returns.yield = &yieldInference{binding: binding, async: async}
				}
			}
			if (r.scopedBindings != nil || method.Accessor == "get") && method.Name.Name != "constructor" &&
				method.ReturnType == nil && !method.Generator && !method.MissingBody {
				methodScope.returns.inferred = &returnInference{}
			}
			if r.canUseCallableSignature(method.Body, methodScope.returns) {
				continue
			}
			r.callableBody(method.Body, method.Name, method.ReturnType, methodScope, async, method.Generator,
				class.Declared || method.Abstract || method.MissingBody)
			if inference := methodScope.returns.inferred; inference != nil {
				if r.methodResults == nil {
					r.methodResults = make(map[*syntax.Method]string)
				}
				inferred := inference.result(async)
				r.methodResults[method] = inferred
				if method.Accessor == "get" {
					if binding := r.Bindings[method.Name]; binding != nil && binding.Declaration == method {
						binding.Type = inferred
					}
				}
			}
			if inference := methodScope.returns.yield; inference != nil {
				inference.update()
				r.generators = append(r.generators, inference)
			}
		}
	}
	if !r.skipTypeChecks {
		r.checkExplicitOverrides(class, s)
		r.checkMissingOverrides(class, s)
		r.checkInterfaceContracts(class, s)
		r.checkAbstractMembers(class, s)
	}
}

func setterOnly(binding *Binding) bool {
	return binding.setter != nil && binding.Declaration == binding.setter
}
