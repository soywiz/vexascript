package jsemit

import (
	"errors"
	"fmt"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

func annotationTypeName(annotation *syntax.Identifier, fallback string) string {
	if annotation != nil {
		return annotation.Name
	}
	return fallback
}

func ffiType(name string, result bool) string {
	switch name {
	case "int":
		return "i32"
	case "long":
		return "i64"
	case "number":
		return "f64"
	case "boolean":
		return "u8"
	case "FFIPointer":
		return "pointer"
	case "string", "ArrayBuffer":
		if !result {
			return "buffer"
		}
	case "void":
		if result {
			return "void"
		}
	}
	return ""
}

func ffiResult(name string) (string, bool) {
	name = strings.TrimSpace(name)
	if inner, async := strings.CutPrefix(name, "Promise<"); async {
		if result, ok := strings.CutSuffix(inner, ">"); ok {
			return strings.TrimSpace(result), true
		}
	}
	return name, false
}

func (e emitter) foreignLibrary(class *syntax.Class, annotation *syntax.AnnotationApplication) (string, error) {
	name := annotatedName(class, class.Name.Name)
	paths := make([]string, len(annotation.Args))
	for i, argument := range annotation.Args {
		paths[i] = emitLiteral(argument.(*syntax.Literal))
	}
	var signatures, methods []string
	for _, member := range class.Members {
		method, ok := member.(*syntax.Method)
		if !ok {
			continue
		}
		signature, code, err := e.foreignMethod(class, method)
		if err != nil {
			return "", err
		}
		signatures = append(signatures, signature)
		methods = append(methods, code)
	}
	lines := []string{
		"const " + name + " = (() => {",
		"const __vexa_paths = [" + strings.Join(paths, ",") + "];",
		"const __vexa_symbols = { " + strings.Join(signatures, ", ") + " };",
		strings.TrimSuffix(vexascript.ForeignLibraryRuntime, "\n"),
		"throw new Error(\"Unable to open native library for " + name + ": \" + String(__vexa_error ?? __vexa_paths.join(\", \")));",
		"};",
		"return class " + name + " { " + strings.Join(methods, " ") + " };",
		"})();",
	}
	return strings.Join(lines, "\n"), nil
}

func (e emitter) foreignMethod(class *syntax.Class, method *syntax.Method) (string, string, error) {
	const invalid = "@FFILibrary supports static, non-generic signature-only methods with identifier parameters"
	signatureOnly := method.MissingBody || class.Declared && len(method.Body.Body) == 0
	if !method.Static || !signatureOnly || len(method.TypeParameters) != 0 {
		return "", "", errors.New(invalid)
	}
	var parameterNames, parameterTypes, arguments, preamble []string
	for index, parameter := range method.Parameters {
		identifier, ok := parameter.Name.(*syntax.Identifier)
		if !ok || parameter.Rest {
			return "", "", errors.New(invalid)
		}
		typeName := annotationTypeName(parameter.TypeAnnotation, "")
		mapped := ffiType(typeName, false)
		if e.foreignStructs[typeName] {
			mapped = "buffer"
		}
		if mapped == "" {
			return "", "", fmt.Errorf("@FFILibrary cannot map parameter type '%s'", typeName)
		}
		name := identifier.Name
		parameterNames = append(parameterNames, name)
		parameterTypes = append(parameterTypes, quoted(mapped))
		argument := name
		switch typeName {
		case "string":
			argument = fmt.Sprintf("__vexa_argument_%d", index)
			preamble = append(preamble, "const "+argument+" = new TextEncoder().encode("+name+" + \"\\0\");")
		case "ArrayBuffer":
			argument = "new Uint8Array(" + name + ")"
		case "FFIPointer":
			argument = name + "?.pointer ?? null"
		case "boolean":
			argument = "(" + name + " ? 1 : 0)"
		default:
			if e.foreignStructs[typeName] {
				argument = "new Uint8Array(" + name + ".buffer)"
			}
		}
		arguments = append(arguments, argument)
	}

	declared := annotationTypeName(method.ReturnType, "void")
	returnType, async := ffiResult(declared)
	mapped := ffiType(returnType, true)
	if mapped == "" {
		return "", "", fmt.Errorf("@FFILibrary cannot map return type '%s'", declared)
	}
	name := method.Name.Name
	foreignName := ""
	if rename := syntax.FindAnnotation(method, "FFIName"); rename != nil {
		if symbol := emitLiteral(rename.Args[0].(*syntax.Literal)); symbol != quoted(name) {
			foreignName = " name: " + symbol + ","
		}
	}
	descriptor := name + ": {" + foreignName + " parameters: [" + strings.Join(parameterTypes, ",") + "], result: " + quoted(mapped)
	if async {
		descriptor += ", nonblocking: true"
	}
	descriptor += " }"
	invocation := "__vexa_library().symbols." + name + "(" + strings.Join(arguments, ", ") + ")"
	result := invocation + ";"
	if async {
		result = "return " + invocation + ";"
		if returnType != "void" {
			result = "return " + invocation + ".then(__vexa_result => " + convertFFIResult("__vexa_result", returnType) + ");"
		}
	} else if returnType != "void" {
		result = "return " + convertFFIResult(invocation, returnType) + ";"
	}
	code := "static " + name + "(" + strings.Join(parameterNames, ", ") + ") { " + strings.Join(append(preamble, result), " ") + " }"
	return descriptor, code, nil
}

func convertFFIResult(value, returnType string) string {
	switch returnType {
	case "boolean":
		return value + " !== 0"
	case "FFIPointer":
		return "__vexa_pointer(" + value + ")"
	default:
		return value
	}
}
