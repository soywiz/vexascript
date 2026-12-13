package analysis

import (
	"slices"
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

func (r *Result) checkDuplicateDeclarations(body []syntax.Node, scope *scope) {
	variables := make(map[string]bool)
	for name, binding := range scope.names {
		variables[name] = binding.Kind == "parameter"
	}
	functions := make(map[string]bool)
	var repeatedGlobals []*syntax.Identifier
	for _, node := range body {
		switch statement := declaration(node).(type) {
		case *syntax.Variable:
			if statement.ReceiverType != nil {
				continue
			}
			for _, variable := range statement.Declarators() {
				for _, name := range syntax.BindingIdentifiers(variable.Name) {
					if variables[name.Name] {
						r.addIssue(name, "MYL2000", "Duplicate declaration of '%s'", name.Name)
						if scope.global {
							repeatedGlobals = append(repeatedGlobals, name)
						}
					}
					variables[name.Name] = true
				}
			}
		case *syntax.Function:
			if statement.ReceiverType != nil {
				continue
			}
			key := duplicateFunctionKey(statement)
			if functions[key] {
				r.addIssue(statement.Name, "MYL2000", "Duplicate function signature for '%s'", statement.Name.Name)
			}
			functions[key] = true
		}
	}
	// The TypeScript binder declares global variables during both its hoisting
	// pass and the ordinary statement traversal.
	for _, name := range repeatedGlobals {
		r.addIssue(name, "MYL2000", "Duplicate declaration of '%s'", name.Name)
	}
}

func duplicateFunctionKey(function *syntax.Function) string {
	var key strings.Builder
	key.WriteString(function.Name.Name)
	key.WriteString("(")
	for _, parameter := range function.Parameters {
		if name, ok := parameter.Name.(*syntax.Identifier); ok && name.Name == "this" {
			continue
		}
		if parameter.Rest {
			key.WriteString("...")
		}
		key.WriteString(typeName(parameter.TypeAnnotation, "unknown"))
		if parameter.Optional || parameter.DefaultValue != nil || parameter.Rest {
			key.WriteString("?")
		}
		key.WriteString(",")
	}
	key.WriteString("):")
	key.WriteString(callableResult(typeName(function.ReturnType, "unknown"), function.Async || function.Sync, function.Generator))
	var constTypes []string
	for _, parameter := range function.TypeParameters {
		if parameter.Const {
			constTypes = append(constTypes, parameter.Name.Name)
		}
	}
	slices.Sort(constTypes)
	key.WriteString("#")
	key.WriteString(strings.Join(constTypes, ","))
	return key.String()
}

func (r *Result) checkClassDeclaration(class *syntax.Class) {
	fields := make(map[string][]*syntax.Identifier)
	var order []string
	var constructor *syntax.Method
	for _, member := range class.Members {
		switch member := member.(type) {
		case *syntax.Field:
			name := member.Name.Name
			if len(fields[name]) == 0 {
				order = append(order, name)
			}
			fields[name] = append(fields[name], member.Name)
		case *syntax.Method:
			if member.Name.Name == "constructor" && constructor == nil {
				constructor = member
			}
		}
	}
	for _, name := range order {
		if duplicates := fields[name]; len(duplicates) > 1 {
			for _, field := range duplicates {
				r.addIssue(field, "MYL2028", "Duplicate class variable '%s'", name)
			}
		}
	}
	if class.PrimaryParameters != nil && constructor != nil {
		r.addIssue(constructor.Name, "MYL2000", "A class with a primary constructor cannot declare an explicit constructor")
	}
}
