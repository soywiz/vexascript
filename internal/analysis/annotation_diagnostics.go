package analysis

import (
	"slices"
	"sync"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/lexer"
	"github.com/soywiz/vexascript/internal/syntax"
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
			switch target := node.(type) {
			case *syntax.Class, *syntax.Field, *syntax.Method, *syntax.Parameter:
				value := r.expression(annotation.DecoratorExpression(), scope)
				r.Types[annotation] = value
				if r.skipTypeChecks {
					continue
				}
				if method, ok := target.(*syntax.Method); ok && method.Name.Name == "constructor" {
					r.addIssue(annotation.Name, "MYL2000", "Decorators cannot be applied to constructors")
					continue
				}
				switch value {
				case "string", "number", "boolean", "int", "void", "undefined", "null", "bigint":
					r.addIssue(annotation.Name, "MYL2000", "A decorator must be a function")
				}
				continue
			}
		}
		if r.skipTypeChecks {
			continue
		}
		if declaration == nil {
			r.addIssue(annotation.Name, "MYL2000", "Unknown annotation '%s'", annotation.Name.Name)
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
		r.addIssue(annotation.Name, "MYL2005", "Expected at least %d argument(s), but got %d", required, provided)
	} else if !rest && provided > len(parameters) {
		r.addIssue(annotation.Name, "MYL2006", "Expected at most %d argument(s), but got %d", len(parameters), provided)
		for index := len(parameters); index < provided; index++ {
			r.addIssue(annotation.Args[index], "MYL2000", "Unexpected argument %d; annotation expects at most %d argument(s)", index+1, len(parameters))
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
				r.addIssue(named.Name, "MYL2000", "Unknown named argument '%s'", named.Name.Name)
				continue
			}
			if covered[parameter] {
				r.addIssue(named.Name, "MYL2000", "Duplicate named argument '%s'", named.Name.Name)
				continue
			}
			covered[parameter] = true
			r.checkAnnotationArgument(named, named.Value, parameter, 0, scope)
		} else if seenNamed {
			r.addIssue(argument, "MYL2000", "Positional arguments cannot follow named arguments")
		} else if index >= len(parameters) {
			r.addIssue(argument, "MYL2000", "Unexpected argument %d; annotation expects at most %d argument(s)", index+1, len(parameters))
		} else {
			parameter := parameters[index]
			covered[parameter] = true
			r.checkAnnotationArgument(argument, argument, parameter, index+1, scope)
		}
	}
	for _, parameter := range parameters {
		if !covered[parameter] && parameter.DefaultValue == nil {
			r.addIssue(annotation.Name, "MYL2000", "Missing named argument '%s'", parameterDisplayName(parameter))
		}
	}
}

func (r *Result) checkAnnotationArgument(location, value syntax.Node, parameter *syntax.Parameter, index int, scope *scope) {
	actual := r.Types[value]
	target := typeMember{name: typeName(parameter.TypeAnnotation, "any"), scope: scope}.comparisonType()
	if parameter.Rest {
		if element, _, array := arrayType(target.name); array {
			target.name = element
		}
	}
	if actual == "any" || actual == "unknown" || r.annotatedAssignable(value, actual, scope, target) {
		return
	}
	name := parameterDisplayName(parameter)
	if index == 0 {
		r.addIssue(location, "MYL2000", "Argument of type '%s' is not assignable to parameter '%s' of type '%s'", actual, name, target.name)
	} else {
		r.addIssue(location, "MYL2008", "Argument %d of type '%s' is not assignable to parameter '%s' of type '%s'", index, actual, name, target.name)
	}
	r.nestedTypeMismatch(location, actual, target.name)
}
