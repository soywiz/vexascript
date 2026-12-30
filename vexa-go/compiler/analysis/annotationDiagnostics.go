package analysis

import (
	"slices"
	"strings"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

var runtimeAnnotations = sync.OnceValue(func() map[string]*syntax.AnnotationStatement {
	annotations := make(map[string]*syntax.AnnotationStatement)
	program, err := syntax.Parse(vexascript.RuntimeDeclarations, lexer.Options{})
	if err == nil {
		for _, node := range program.Body {
			if annotation, ok := node.(*syntax.AnnotationStatement); ok {
				annotations[annotation.Name.Name] = annotation
			}
		}
	}
	return annotations
})

func (r *Result) checkNodeAnnotations(node syntax.Node, scope *scope) {
	base, ok := node.(interface{ Metadata() *syntax.Base })
	if !ok || base.Metadata().AnnotationMetadata == nil {
		return
	}
	for _, annotation := range base.Metadata().Annotations {
		var declaration *syntax.AnnotationStatement
		if len(annotation.Path) == 0 && annotation.Expression == nil {
			declaration = resolveAnnotation(annotation.Name.Name, scope)
		}
		if declaration == nil && (annotation.Expression != nil || r.skipTypeChecks || scope.lookup(annotation.Name.Name) != nil) {
			switch node.(type) {
			case *syntax.Class, *syntax.Field, *syntax.Method, *syntax.Parameter:
				expr := annotation.DecoratorExpression()
				value := r.expression(expr, scope)
				r.Types[annotation] = value
				if !r.skipTypeChecks {
					r.validateDecoratorSignature(node, annotation, expr, value, scope)
				}
				continue
			}
		}
		if r.skipTypeChecks {
			continue
		}
		if declaration == nil {
			r.addIssue(annotation.Name, CodeSemanticError, "Unknown annotation '%s'", annotation.Name.Name)
		}
		for _, argument := range annotation.Args {
			r.expression(argument, scope)
		}
		if declaration == nil {
			continue
		}
		if slices.ContainsFunc(annotation.Args, func(node syntax.Node) bool {
			_, named := node.(*syntax.NamedArgument)
			return named
		}) {
			r.checkNamedAnnotationArguments(annotation, declaration.Parameters, scope)
		} else {
			r.checkPositionalAnnotationArguments(annotation, declaration.Parameters, scope)
		}
	}
}

func decoratorTarget(node syntax.Node) string {
	switch member := node.(type) {
	case *syntax.Class:
		return "class"
	case *syntax.Parameter:
		return "parameter"
	case *syntax.Field:
		if member.AutoAccessor {
			return "accessor"
		}
		return "field"
	case *syntax.Method:
		if member.Name.Name == "constructor" {
			return "constructor"
		}
		if member.Accessor != "" {
			return member.Accessor + "ter"
		}
	}
	return "method"
}

func decoratorContextTarget(context string) string {
	switch context {
	case "ClassDecoratorContext":
		return "class"
	case "ClassMethodDecoratorContext", "ClassGetterDecoratorContext", "ClassSetterDecoratorContext", "ClassAccessorDecoratorContext", "ClassFieldDecoratorContext":
		return strings.ToLower(strings.TrimSuffix(strings.TrimPrefix(context, "Class"), "DecoratorContext"))
	}
	return ""
}

// DecoratorMetadataResolver classifies direct constructor references and
// erased aliases in the scope of a class, including in transpile-only builds.
func (r *Result) DecoratorMetadataResolver(class *syntax.Class) func(string) string {
	var aliases map[string]*syntax.TypeAlias
	resolved := make(map[string]string)
	var lookup func(string, []*syntax.TypeParameter, bool) string
	lookup = func(name string, parameters []*syntax.TypeParameter, erased bool) string {
		for _, p := range parameters {
			if p.Name.Name == name {
				return "Object"
			}
		}
		if result, found := resolved[name]; found {
			return result
		}
		if enum := r.Enums[name]; enum != nil {
			count := 0
			for _, member := range enum.Members {
				if value, ok := member.Initializer.(*syntax.Literal); ok && value.Kind == syntax.StringLiteral {
					count++
				}
			}
			switch count {
			case 0:
				resolved[name] = "Number"
			case len(enum.Members):
				resolved[name] = "String"
			default:
				resolved[name] = "Object"
			}
			return resolved[name]
		}
		if aliases == nil {
			aliases = make(map[string]*syntax.TypeAlias)
			for _, statement := range r.program.Body {
				if alias, ok := declaration(statement).(*syntax.TypeAlias); ok {
					aliases[alias.Name.Name] = alias
				}
			}
		}
		if alias := aliases[name]; alias != nil {
			// A recursive alias may refer back to itself through a union.
			resolved[name] = "Object"
			resolved[name] = DecoratorMetadataType(alias.TargetType.Name, false, func(target string) string {
				return lookup(target, alias.TypeParameters, true)
			})
			return resolved[name]
		}
		if erased {
			return "Object"
		}
		return name
	}
	return func(name string) string { return lookup(name, class.TypeParameters, false) }
}

// DecoratorMetadataType returns the runtime constructor name used for
// classic decorator metadata. Rest parameters describe a single argument.
func DecoratorMetadataType(text string, rest bool, resolve func(string) string) string {
	name := unparenthesizedType(strings.TrimSpace(text))
	if rest {
		if element, array := strings.CutSuffix(name, "[]"); array {
			return DecoratorMetadataType(element, false, resolve)
		}
		if _, args := typeReference(name); len(args) == 1 {
			return DecoratorMetadataType(args[0], false, resolve)
		}
		return "Object"
	}
	if topLevelTypeIndex(name, "=>") >= 0 {
		return "Function"
	}
	for _, separator := range []rune{'|', '&'} {
		parts := splitTypeList(name, separator)
		if len(parts) <= 1 {
			continue
		}
		common := ""
		for _, part := range parts {
			if separator == '|' && part == "never" || separator == '&' && part == "unknown" {
				continue
			}
			if separator == '&' && part == "never" {
				return "undefined"
			}
			typ := DecoratorMetadataType(part, false, resolve)
			if common != "" && common != typ {
				return "Object"
			}
			common = typ
		}
		if common == "" {
			return "undefined"
		}
		return common
	}
	switch name {
	case "string":
		return "String"
	case "number", "int", "float":
		return "Number"
	case "boolean", "true", "false":
		return "Boolean"
	case "bigint":
		return "BigInt"
	case "symbol":
		return "Symbol"
	case "never", "void", "undefined", "null":
		return "undefined"
	case "unknown", "any", "object", "this", "":
		return "Object"
	}
	switch {
	case strings.HasSuffix(name, "[]"), strings.HasPrefix(strings.TrimPrefix(name, "readonly "), "["), strings.HasPrefix(name, "Array<"), strings.HasPrefix(name, "ReadonlyArray<"):
		return "Array"
	case name[0] == '"' || name[0] == '\'':
		return "String"
	case name[0] >= '0' && name[0] <= '9' || name[0] == '-':
		if strings.HasSuffix(name, "n") {
			return "BigInt"
		}
		return "Number"
	}
	typ, _, _ := strings.Cut(name, "<")
	for i, c := range typ {
		if !(c >= '0' && c <= '9' && i > 0 || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_' || c == '$') {
			return "Object"
		}
	}
	switch typ {
	case "":
		return "Object"
	case "Array", "String", "Number", "Boolean", "Function", "Object", "BigInt", "Symbol":
		return typ
	}
	return resolve(typ)
}

func decoratorPrimitive(name string) bool {
	switch name {
	case "string", "number", "boolean", "int", "null", "bigint", "symbol":
		return true
	}
	return false
}

func (r *Result) validateDecoratorSignature(node syntax.Node, item *syntax.AnnotationApplication, expr syntax.Node, value string, s *scope) {
	target := decoratorTarget(node)
	if target == "constructor" {
		r.addIssue(item.Name, CodeSemanticError, "Decorators cannot be applied to constructors")
		return
	}
	signature, known := callableValueSignature(r.expressionType(expr, s))
	if !known {
		if id, ok := expr.(*syntax.Identifier); ok {
			if binding := r.Bindings[id]; binding != nil && binding.Kind == "function" && !binding.overloaded {
				signature = genericSignatureOf(binding.Declaration)
				known = true
			}
		}
	}
	if !known {
		if decoratorPrimitive(value) || value == "void" || value == "undefined" {
			r.addIssue(item.Name, CodeSemanticError, "A decorator must be a function")
		}
		return
	}
	arity := 2
	if r.experimentalDecorators {
		if target == "class" {
			arity = 1
		} else if target != "field" {
			arity = 3
		}
	}
	required := 0
	for i, parameter := range signature.parameters {
		if !parameter.Rest && !parameter.Optional && parameter.DefaultValue == nil {
			required = i + 1
		}
	}
	if required > arity {
		r.addIssue(item.Name, CodeSemanticError, "The %s decorator requires %d arguments but receives %d", target, required, arity)
		return
	}
	if !r.experimentalDecorators && len(signature.parameters) > 1 {
		context, _ := typeReference(typeName(signature.parameters[1].TypeAnnotation, ""))
		if kind := decoratorContextTarget(context); kind != "" && kind != target {
			r.addIssue(item.Name, CodeSemanticError, "%s is incompatible with decorator target '%s'", context, target)
			return
		}
	}
	if decoratorPrimitive(typeName(signature.returnType, "")) && !(r.experimentalDecorators && (target == "field" || target == "parameter")) {
		r.addIssue(item.Name, CodeSemanticError, "The %s decorator cannot return a primitive value", target)
	}
}

func (r *Result) runtimeDecorator(base *syntax.Base) *syntax.AnnotationApplication {
	if base.AnnotationMetadata != nil {
		for _, annotation := range base.Annotations {
			if _, ok := r.Types[annotation]; ok {
				return annotation
			}
		}
	}
	return nil
}

func (r *Result) validateClassicTargets(class *syntax.Class) {
	if !r.experimentalDecorators || r.skipTypeChecks {
		return
	}
	expression := class.Kind == syntax.ClassExpression && !slices.ContainsFunc(r.program.Body, func(stmt syntax.Node) bool {
		export, ok := stmt.(*syntax.Export)
		if !ok || !export.Default {
			return false
		}
		expr, ok := export.Declaration.(*syntax.Expression)
		return ok && expr.Expression == class
	})
	const invalidExpression = "Classic decorators cannot be applied to class expressions"
	if item := r.runtimeDecorator(&class.Base); expression && item != nil {
		r.addIssue(item.Name, CodeSemanticError, invalidExpression)
	}
	for i, member := range class.Members {
		var item *syntax.AnnotationApplication
		var name string
		switch m := member.(type) {
		case *syntax.Method:
			item, name = r.runtimeDecorator(&m.Base), m.Name.Name
		case *syntax.Field:
			item, name = r.runtimeDecorator(&m.Base), m.Name.Name
		}
		if item == nil {
			continue
		}
		if expression {
			r.addIssue(item.Name, CodeSemanticError, invalidExpression)
		} else if strings.HasPrefix(name, "#") {
			r.addIssue(item.Name, CodeSemanticError, "Classic decorators cannot be applied to private identifiers")
		} else if method, ok := member.(*syntax.Method); ok && method.Accessor != "" {
			if pair := class.AccessorPartner(method); pair != nil && r.runtimeDecorator(&pair.Base) != nil && slices.Contains(class.Members[:i], syntax.Node(pair)) {
				r.addIssue(item.Name, CodeSemanticError, "Only one accessor in a get/set pair may have classic decorators")
			}
		}
	}
}

func resolveAnnotation(name string, scope *scope) *syntax.AnnotationStatement {
	for current := scope; current != nil; current = current.parent {
		if declaration := current.annotations[name]; declaration != nil {
			return declaration
		}
		if declaration, ok := current.importedType(name).Declaration.(*syntax.AnnotationStatement); ok {
			return declaration
		}
	}
	return runtimeAnnotations()[name]
}

func (r *Result) checkPositionalAnnotationArguments(annotation *syntax.AnnotationApplication, parameters []*syntax.Parameter, scope *scope) {
	required, provided := 0, len(annotation.Args)
	rest := len(parameters) > 0 && parameters[len(parameters)-1].Rest
	for _, parameter := range parameters {
		if parameter.DefaultValue == nil && !parameter.Rest {
			required++
		}
	}
	if provided < required {
		r.addIssue(annotation.Name, CodeCallTooFewArguments, "Expected at least %d argument(s), but got %d", required, provided)
	} else if !rest && provided > len(parameters) {
		r.addIssue(annotation.Name, CodeCallTooManyArguments, "Expected at most %d argument(s), but got %d", len(parameters), provided)
		for index := len(parameters); index < provided; index++ {
			r.addIssue(annotation.Args[index], CodeSemanticError, "Unexpected argument %d; annotation expects at most %d argument(s)", index+1, len(parameters))
		}
	}
	for index, argument := range annotation.Args {
		if parameter := callParameter(parameters, argument, index); parameter != nil {
			r.checkAnnotationArgument(argument, argument, parameter, index+1, scope)
		}
	}
}

func (r *Result) checkNamedAnnotationArguments(annotation *syntax.AnnotationApplication, parameters []*syntax.Parameter, scope *scope) {
	covered := make(map[*syntax.Parameter]bool, len(parameters))
	seenNamed := false
	for index, argument := range annotation.Args {
		if named, ok := argument.(*syntax.NamedArgument); ok {
			seenNamed = true
			parameter := callParameter(parameters, named, index)
			if parameter == nil {
				r.addIssue(named.Name, CodeSemanticError, "Unknown named argument '%s'", named.Name.Name)
				continue
			}
			if covered[parameter] {
				r.addIssue(named.Name, CodeSemanticError, "Duplicate named argument '%s'", named.Name.Name)
				continue
			}
			covered[parameter] = true
			r.checkAnnotationArgument(named, named.Value, parameter, 0, scope)
		} else if seenNamed {
			r.addIssue(argument, CodeSemanticError, "Positional arguments cannot follow named arguments")
		} else if index >= len(parameters) {
			r.addIssue(argument, CodeSemanticError, "Unexpected argument %d; annotation expects at most %d argument(s)", index+1, len(parameters))
		} else {
			parameter := parameters[index]
			covered[parameter] = true
			r.checkAnnotationArgument(argument, argument, parameter, index+1, scope)
		}
	}
	for _, parameter := range parameters {
		if !covered[parameter] && parameter.DefaultValue == nil && !parameter.Rest {
			r.addIssue(annotation.Name, CodeSemanticError, "Missing named argument '%s'", parameterDisplayName(parameter))
		}
	}
}

func (r *Result) checkAnnotationArgument(location, value syntax.Node, parameter *syntax.Parameter, index int, scope *scope) {
	actual := r.Types[value]
	target := typeMember{name: typeName(parameter.TypeAnnotation, "any"), scope: scope}.comparisonType()
	// Named arguments supply the whole array. Positions start at one.
	if parameter.Rest && index > 0 {
		if element, _, array := arrayType(target.name); array {
			target.name = element
		}
	}
	if actual == "any" || actual == "unknown" || r.annotatedAssignable(value, actual, scope, target) {
		return
	}
	name := parameterDisplayName(parameter)
	if index == 0 {
		r.addIssue(location, CodeSemanticError, "Argument of type '%s' is not assignable to parameter '%s' of type '%s'", actual, name, target.name)
	} else {
		r.addIssue(location, CodeCallArgumentTypeMismatch, "Argument %d of type '%s' is not assignable to parameter '%s' of type '%s'", index, actual, name, target.name)
	}
	r.nestedTypeMismatch(location, actual, target.name)
}
