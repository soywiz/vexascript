package analysis

import (
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
	"golang.org/x/text/cases"
	"golang.org/x/text/language"
)

func (s *scope) utilityType(name, argument string, seen map[aliasReference]bool) (string, bool) {
	switch name {
	case "Awaited", "ConstructorParameters", "InstanceType", "ThisParameterType", "OmitThisParameter",
		"NoInfer", "ThisType", "Uppercase", "Lowercase", "Capitalize", "Uncapitalize":
	default:
		return "", false
	}
	if class, _ := s.classType(name); class != nil {
		return "", false
	}
	argument = s.resolveAlias(argument, seen)
	switch name {
	case "NoInfer", "ThisType":
		return argument, true
	case "Awaited":
		return awaitedUtilityType(argument), true
	case "ConstructorParameters", "InstanceType":
		instance, parameters, known := s.constructSignature(argument, seen)
		if !known {
			return "", false
		}
		if name == "InstanceType" {
			return instance, true
		}
		return "[" + strings.Join(parameters, ", ") + "]", true
	case "ThisParameterType", "OmitThisParameter":
		return s.thisParameterUtility(name, argument, seen)
	default:
		return stringUtility(name, argument)
	}
}

func (s *scope) constructSignature(argument string, seen map[aliasReference]bool) (instance string, parameters []string, known bool) {
	base, args := typeReference(argument)
	class, origin := s.classType(base)
	if class == nil {
		argument = strings.TrimPrefix(argument, "abstract ")
		if !strings.HasPrefix(argument, "new ") && !strings.HasPrefix(argument, "new<") {
			return "", nil, false
		}
		open := topLevelTypeIndex(argument, "(")
		if open < 0 {
			return "", nil, false
		}
		parts, instance, known := functionTypeParts(argument[open:])
		if !known {
			return "", nil, false
		}
		for _, part := range parts {
			_, annotation, annotated := strings.Cut(part, ":")
			if !annotated {
				return "", nil, false
			}
			parameters = append(parameters, s.resolveAlias(strings.TrimSpace(annotation), seen))
		}
		return s.resolveAlias(instance, seen), parameters, true
	}
	if len(class.TypeParameters) > 0 {
		ref := aliasReference{definition: class, arguments: argument}
		if ref.active(seen) {
			return "", nil, false
		}
		seen[ref] = true
		defer delete(seen, ref)
		origin = origin.child()
		origin.arguments = make(map[string]typeMember, len(args))
		values := make([]string, len(class.TypeParameters))
		for i, parameter := range class.TypeParameters {
			values[i] = parameter.Name.Name
			if i < len(args) {
				values[i] = args[i]
				origin.arguments[parameter.Name.Name] = typeMember{name: args[i], scope: s}
			} else if parameter.DefaultType != nil {
				values[i] = origin.resolveAlias(parameter.DefaultType.Name, seen)
				origin.arguments[parameter.Name.Name] = typeMember{name: values[i], scope: origin.parent}
			}
		}
		argument = base + "<" + strings.Join(values, ", ") + ">"
	}
	for _, member := range class.Members {
		if method, ok := member.(*syntax.Method); ok && method.Name.Name == "constructor" {
			for _, parameter := range method.Parameters {
				parameters = append(parameters, origin.resolveAlias(typeName(parameter.TypeAnnotation, "unknown"), seen))
			}
			return argument, parameters, true
		}
	}
	for _, parameter := range class.PrimaryParameters {
		fallback := "unknown"
		if literal, ok := parameter.DefaultValue.(*syntax.Literal); ok {
			fallback = literalType(literal)
		}
		parameters = append(parameters, origin.resolveAlias(typeName(parameter.TypeAnnotation, fallback), seen))
	}
	return argument, parameters, true
}

func splitReceiverFunctionType(name string) (receiver, function string) {
	if index := topLevelTypeIndex(name, ".("); index > 0 {
		return strings.TrimSpace(name[:index]), name[index+1:]
	}
	return "", name
}

func functionTypeParts(name string) (parameters []string, result string, valid bool) {
	arrow := topLevelTypeIndex(name, " => ")
	if arrow < 0 || !strings.HasPrefix(name, "(") || name[arrow-1] != ')' {
		return nil, "", false
	}
	if inner := name[1 : arrow-1]; inner != "" {
		parameters = splitTypeList(inner, ',')
	}
	return parameters, name[arrow+4:], true
}

func (s *scope) thisParameterUtility(name, argument string, seen map[aliasReference]bool) (string, bool) {
	var results []string
	for _, member := range splitTypeList(argument, '|') {
		member = unparenthesizedType(member)
		receiver, functionText := splitReceiverFunctionType(member)
		parameters, returned, callable := functionTypeParts(functionText)
		result := "unknown"
		if name == "ThisParameterType" {
			if callable && receiver != "" {
				result = s.resolveAlias(receiver, seen)
			}
		} else {
			if !callable {
				continue
			}
			// A TypeScript-style leading this parameter is erased by the
			// TypeScript backend. VexaScript receiver notation is explicit.
			if len(parameters) > 0 && receiver == "" {
				key, _, _ := strings.Cut(parameters[0], ":")
				if strings.TrimSpace(key) == "this" {
					parameters = parameters[1:]
				}
			}
			result = "(" + strings.Join(parameters, ",") + ") => " + returned
		}
		if !slices.Contains(results, result) {
			results = append(results, result)
		}
	}
	return strings.Join(results, " | "), len(results) != 0
}

func stringUtility(name, argument string) (string, bool) {
	var results []string
	upper := name == "Uppercase" || name == "Capitalize"
	transform := cases.Lower(language.Und)
	if upper {
		transform = cases.Upper(language.Und)
	}
	for _, member := range splitTypeList(argument, '|') {
		if member == "string" {
			return "string", true
		}
		if primitive, literal := literalPrimitive(member); !literal || primitive != "string" {
			continue
		}
		value, err := strconv.Unquote(member)
		if err != nil {
			continue
		}
		if name == "Capitalize" || name == "Uncapitalize" {
			first, width := utf8.DecodeRuneInString(value)
			// JavaScript changes the first UTF-16 code unit. A leading
			// surrogate of a supplementary character remains unchanged.
			if width > 0 && first <= 0xffff {
				value = transform.String(value[:width]) + value[width:]
			}
		} else {
			value = transform.String(value)
		}
		result := quoteTypeString(value)
		if !slices.Contains(results, result) {
			results = append(results, result)
		}
	}
	return strings.Join(results, " | "), len(results) != 0
}

func awaitedUtilityType(name string) string {
	if members := splitTypeList(name, '|'); len(members) > 1 {
		for i, member := range members {
			members[i] = awaitedUtilityType(member)
		}
		return joinedTypeUnion(members)
	}
	base, arguments := typeReference(name)
	if len(arguments) == 1 && (base == "Promise" || base == "PromiseLike") {
		return awaitedUtilityType(arguments[0])
	}
	return name
}

func nonNullableType(name string) string {
	if name == "unknown" {
		return "{}"
	}
	var retained []string
	for _, member := range splitTypeList(strings.TrimSuffix(name, "?"), '|') {
		if !isNullishType(member) {
			retained = append(retained, member)
		}
	}
	if len(retained) == 0 {
		return "never"
	}
	return strings.Join(retained, " | ")
}
