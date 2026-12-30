package analysis

import (
	"math"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

type enumInteger struct {
	value    float64
	constant bool
}

func (n enumInteger) isInteger() bool {
	return n.constant && math.Trunc(n.value) == n.value
}

// Invalid initializers already have a diagnostic. Only valid members
// determine the underlying type, and at least one must be an integer.
func (r *Result) isIntEnumLikeType(declaration *syntax.Enum) bool {
	hasInteger := false
	for i, member := range declaration.Members {
		actual := r.Types[member.Initializer]
		if actual == "int" || r.enumConstant(declaration, i).isInteger() {
			hasInteger = true
		} else if member.Initializer != nil && r.expressionAssignable(member.Initializer, actual, "string") {
			return false
		}
	}
	return hasInteger
}

func (r *Result) analyzeEnum(declaration *syntax.Enum, scope *scope) {
	name := declaration.Name.Name
	r.Enums[name] = declaration
	r.bind(scope, declaration.Name, declaration, "enum", "enum:"+name)
	local := scope.child()
	numericType := "int"
	if declaration.TypeScript {
		numericType = "number"
	}
	for index, member := range declaration.Members {
		memberType := numericType
		if value := member.Initializer; value != nil {
			actual := r.expression(value, local)
			if identifier, ok := value.(*syntax.Identifier); ok {
				if binding := r.Bindings[identifier]; binding != nil && binding.Kind == "enumMember" {
					actual = name
				}
			}
			if r.expressionAssignable(value, actual, "string") {
				memberType = "string"
			} else if !r.expressionAssignable(value, actual, numericType) {
				if !r.enumConstant(declaration, index).isInteger() {
					r.addIssue(value, CodeSemanticError, "Enum member '%s' initializer must be assignable to %s or string", member.Name.Name, numericType)
				}
			}
		} else if index > 0 && !r.enumConstant(declaration, index-1).constant {
			r.addIssue(member.Name, CodeSemanticError, "Enum member '%s' must have an initializer because the previous member is not a numeric constant", member.Name.Name)
		}
		r.bind(local, member.Name, declaration, "enumMember", memberType)
	}
}

func (s *scope) enumMemberOwner(qualified string) string {
	separator := strings.LastIndexByte(qualified, '.')
	if separator < 0 {
		return ""
	}
	name, member := qualified[:separator], qualified[separator+1:]
	var enumeration *syntax.Enum
	if binding := s.lookup(name); binding != nil {
		enumeration, _ = binding.Declaration.(*syntax.Enum)
		if _, imported := binding.Declaration.(*syntax.Import); enumeration == nil && !imported {
			return ""
		}
	}
	for origin := s; enumeration == nil && origin != nil; origin = origin.parent {
		enumeration, _ = origin.importedType(name).Declaration.(*syntax.Enum)
	}
	if enumeration != nil {
		for _, entry := range enumeration.Members {
			if entry.Name.Name == member {
				return name
			}
		}
	}
	return ""
}

func (r *Result) enumMemberType(receiver string, key *syntax.Identifier, access *syntax.Member, scope *scope) string {
	name, namespace := strings.CutPrefix(receiver, "enum:")
	if declaration := r.Enums[name]; declaration != nil {
		if namespace {
			for _, member := range declaration.Members {
				if member.Name.Name == key.Name {
					if binding := r.Bindings[member.Name]; binding != nil {
						r.Bindings[key] = binding
					} else {
						for owner := scope; owner != nil; owner = owner.parent {
							if imported := owner.imports[name]; imported.Declaration == declaration {
								r.typeMembers[access] = typeMember{name: name, scope: owner, declaration: member.Name, declarationPath: imported.SourcePath}
								break
							}
						}
					}
					return name
				}
			}
		}
		r.addIssue(key, CodeMissingMember, "Property '%s' does not exist on type '%s'", key.Name, name)
		return "any"
	}
	return ""
}

func (r *Result) enumConstant(owner *syntax.Enum, index int) enumInteger {
	if r.enumIntegers == nil {
		r.enumIntegers = make(map[*syntax.Enumerator]enumInteger)
	}
	member := owner.Members[index]
	if cached, found := r.enumIntegers[member]; found {
		return cached
	}
	r.enumIntegers[member] = enumInteger{}
	value := enumInteger{constant: true}
	if initializer := member.Initializer; initializer != nil {
		value = r.enumConstantExpression(owner, initializer)
	} else if index > 0 {
		value = r.enumConstant(owner, index-1)
		value.value++
	}
	r.enumIntegers[member] = value
	return value
}

func (r *Result) enumConstantExpression(owner *syntax.Enum, expression syntax.Node) enumInteger {
	switch expr := expression.(type) {
	case *syntax.Literal:
		switch expr.Kind {
		case syntax.IntLiteral:
			return enumInteger{expr.Value.(float64), true}
		case syntax.CharacterLiteral:
			return enumInteger{float64(expr.Value.(int)), true}
		}
	case *syntax.Identifier:
		return r.enumConstantNamed(owner, expr.Name)
	case *syntax.Member:
		object, objOK := expr.Object.(*syntax.Identifier)
		member, memberOK := expr.Property.(*syntax.Identifier)
		if objOK && memberOK && !expr.Computed {
			return r.enumConstantNamed(r.Enums[object.Name], member.Name)
		}
	case *syntax.Unary:
		value := r.enumConstantExpression(owner, expr.Argument)
		switch expr.Operator {
		case "+":
			return value
		case "-":
			return enumInteger{-value.value, value.constant}
		case "~":
			return enumInteger{-value.value - 1, value.constant}
		}
	case *syntax.Binary:
		left, right := r.enumConstantExpression(owner, expr.Left), r.enumConstantExpression(owner, expr.Right)
		if left.constant && right.constant {
			return foldEnumInteger(expr.Operator, left.value, right.value)
		}
	}
	return enumInteger{}
}

func (r *Result) enumConstantNamed(owner *syntax.Enum, name string) enumInteger {
	if owner != nil {
		for index, member := range owner.Members {
			if member.Name.Name == name {
				return r.enumConstant(owner, index)
			}
		}
	}
	return enumInteger{}
}

func foldEnumInteger(operator string, left, right float64) enumInteger {
	var result float64
	switch operator {
	case "+":
		result = left + right
	case "-":
		result = left - right
	case "*":
		result = left * right
	case "/", "\\":
		result = float64(enumInt32(left / right))
	case "%":
		result = math.Mod(left, right)
	case "<<":
		result = float64(enumInt32(left) << (uint32(enumInt32(right)) & 31))
	case ">>":
		result = float64(enumInt32(left) >> (uint32(enumInt32(right)) & 31))
	case ">>>":
		result = float64(uint32(enumInt32(left)) >> (uint32(enumInt32(right)) & 31))
	case "&":
		result = float64(enumInt32(left) & enumInt32(right))
	case "|":
		result = float64(enumInt32(left) | enumInt32(right))
	case "^":
		result = float64(enumInt32(left) ^ enumInt32(right))
	default:
		return enumInteger{}
	}
	return enumInteger{result, !math.IsNaN(result) && !math.IsInf(result, 0)}
}

func enumInt32(value float64) int32 {
	if math.IsInf(value, 0) || math.IsNaN(value) {
		return 0
	}
	return int32(int64(math.Mod(math.Trunc(value), 1<<32)))
}
