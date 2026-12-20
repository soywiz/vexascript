package jsemit

import (
	"strconv"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/internal/syntax"
)

type decoratorRuntime struct {
	root    syntax.Node
	helper  string
	emitted bool
}

type classDecorators struct {
	state          string
	arguments      string
	prelude        []string
	classicDefault string
	legacyKeys     map[syntax.Node]string
	calls          []string
	replaceClass   bool
	binding        string
	keys           map[syntax.Node]string
	indices        map[syntax.Node]string
}

func (e emitter) withDecoratorRuntime(code string) string {
	state := e.decorators
	if state.helper == "" || state.emitted {
		return code
	}
	state.emitted = true
	if e.options.ExperimentalDecorators {
		helper := strings.ReplaceAll(strings.TrimRight(vexascript.LegacyDecoratorRuntime, "\n"), "__decorate", state.helper)
		return helper + "\n" + code
	}
	return "function " + state.helper + strings.TrimRight(vexascript.DecoratorRuntime, "\n") + "\n" + code
}

func (e emitter) decoratorValues(base *syntax.Base) []string {
	if base.AnnotationMetadata == nil {
		return nil
	}
	var values []string
	for _, item := range base.Annotations {
		if _, runtime := e.types[item]; runtime {
			values = append(values, e.expression(item.DecoratorExpression(), syntax.Precedence("=")))
		}
	}
	return values
}

func replacedClassBinding(node *syntax.Class) string {
	if node.Name != nil {
		for _, member := range node.Members {
			if containsIdentifier(member, node.Name.Name) {
				return annotatedName(node, node.Name.Name)
			}
		}
	}
	return ""
}

func privatePrefixUsed(node *syntax.Class, state string) bool {
	for _, member := range node.Members {
		var name string
		switch m := member.(type) {
		case *syntax.Field:
			name = m.Name.Name
		case *syntax.Method:
			name = m.Name.Name
		}
		if strings.HasPrefix(name, "#"+state) {
			return true
		}
	}
	return false
}

func hasMemberAnnotations(node *syntax.Class) bool {
	for _, member := range node.Members {
		switch m := member.(type) {
		case *syntax.Field:
			if m.AnnotationMetadata != nil {
				return true
			}
		case *syntax.Method:
			if m.AnnotationMetadata != nil {
				return true
			}
		}
	}
	return false
}

func (e emitter) classDecorators(node *syntax.Class, inferredName string) classDecorators {
	var plan classDecorators
	if e.options.ExperimentalDecorators {
		return e.legacyDecorators(node, inferredName)
	}
	classes := e.decoratorValues(&node.Base)
	if len(classes) != 0 {
		if node.Kind == syntax.ClassStatement {
			plan.binding = replacedClassBinding(node)
		}
	} else if !hasMemberAnnotations(node) {
		return plan
	}
	var entries, access []string
	startInstance := false
	for _, member := range node.Members {
		var kind, name string
		var static bool
		var key syntax.Node
		var decorators []string
		switch m := member.(type) {
		case *syntax.Field:
			if m.AnnotationMetadata == nil && m.ComputedKey == nil {
				continue
			}
			decorators = e.decoratorValues(&m.Base)
			kind, name, static, key = "field", m.Name.Name, m.Static, m.ComputedKey
			if m.AutoAccessor {
				kind = "accessor"
			}
		case *syntax.Method:
			if m.AnnotationMetadata == nil && m.ComputedKey == nil {
				continue
			}
			decorators = e.decoratorValues(&m.Base)
			kind, name, static, key = "method", m.Name.Name, m.Static, m.ComputedKey
			if m.Accessor != "" {
				kind = m.Accessor + "ter"
			}
			if m.Operator != "" {
				name = syntax.OperatorRuntimeName(m.Operator, m.Parameters)
			}
		}
		if len(decorators) == 0 && key == nil {
			continue
		}
		index := strconv.Itoa(len(entries))
		property := quoted(name)
		if key != nil {
			if plan.keys == nil {
				plan.keys = make(map[syntax.Node]string)
			}
			plan.keys[member] = index
			property = e.expression(key, syntax.Precedence("="))
			if len(decorators) == 0 {
				entries = append(entries, `[[], "key", `+property+"]")
				continue
			}
		}
		if plan.indices == nil {
			plan.indices = make(map[syntax.Node]string)
		}
		plan.indices[member] = index
		entries = append(entries, "[["+strings.Join(decorators, ", ")+"], "+quoted(kind)+", "+property+", "+strconv.FormatBool(static)+"]")
		if !static && kind != "field" && kind != "accessor" {
			startInstance = true
		}
		if strings.HasPrefix(name, "#") {
			parts := []string{"has: obj => " + name + " in obj"}
			if kind != "setter" {
				parts = append(parts, "get: obj => obj."+name)
			}
			if kind == "field" || kind == "setter" || kind == "accessor" {
				parts = append(parts, "set: (obj, value) => { obj."+name+" = value; }")
			}
			access = append(access, index+": { "+strings.Join(parts, ", ")+" }")
		}
	}
	if len(classes) == 0 && len(plan.indices) == 0 {
		return classDecorators{}
	}
	if e.decorators.helper == "" {
		e.decorators.helper = unusedIdentifierName(e.decorators.root, "$$vexaDecorate")
	}
	state := unusedIdentifierName(node, "$$dec")
	for privatePrefixUsed(node, state) {
		state = unusedIdentifierName(node, state+"_")
	}
	plan.state = state
	privateAccess := ""
	if len(access) > 0 {
		privateAccess = ", { " + strings.Join(access, ", ") + " }"
	}
	prefix := ""
	if plan.binding != "" {
		prefix = plan.binding + " = this; " + plan.binding + " = "
		inferredName = plan.binding
	}
	if inferredName != "" {
		if privateAccess == "" {
			privateAccess = ", undefined"
		}
		privateAccess += ", " + quoted(inferredName)
	}
	plan.prelude = []string{"static { " + prefix + state + ".apply(this" + privateAccess + "); }"}
	if startInstance {
		plan.prelude = append(plan.prelude, "#"+state+"Start = "+state+".start(this);")
	}
	plan.arguments = "[" + strings.Join(classes, ", ") + "], [" + strings.Join(entries, ", ") + "]"
	return plan
}

func (e emitter) decoratedInitialValue(state, index string, field *syntax.Field) string {
	value := "void 0"
	if field.Initializer != nil {
		value = e.expression(field.Initializer, syntax.Precedence("="))
	}
	return state + ".init(" + index + ", this, " + value + ")"
}

func (e emitter) legacyHelper() string {
	if e.decorators.helper == "" {
		e.decorators.helper = unusedIdentifierName(e.decorators.root, "__decorate")
	}
	return e.decorators.helper
}

func (e emitter) designType(annotation *syntax.Identifier) string {
	if annotation == nil {
		return "Object"
	}
	name := strings.TrimSpace(annotation.Name)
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
		return "void 0"
	case "unknown", "any", "object", "this", "":
		return "Object"
	}
	switch {
	case strings.HasSuffix(name, "[]"), strings.HasPrefix(name, "["), strings.HasPrefix(name, "Array<"), strings.HasPrefix(name, "ReadonlyArray<"):
		return "Array"
	case strings.Contains(name, "=>"):
		return "Function"
	case name[0] == '"' || name[0] == '\'':
		return "String"
	case name[0] >= '0' && name[0] <= '9' || name[0] == '-':
		return "Number"
	}
	typ, _, _ := strings.Cut(name, "<")
	for i, c := range typ {
		if !(c >= '0' && c <= '9' && i > 0 || c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c == '_' || c == '$') {
			return "Object"
		}
	}
	if typ == "" {
		return "Object"
	}
	typ = e.analysis.RuntimeTypeName(typ)
	return "(typeof " + typ + " === \"function\" ? " + typ + " : Object)"
}

func (e emitter) parameterMetadata(parameters []*syntax.Parameter) string {
	types := make([]string, len(parameters))
	for i, p := range parameters {
		types[i] = e.designType(p.TypeAnnotation)
	}
	return e.legacyHelper() + ".metadata(\"design:paramtypes\", [" + strings.Join(types, ", ") + "])"
}

func (e emitter) legacyDecorators(node *syntax.Class, inferredName string) classDecorators {
	var plan classDecorators
	var name string
	if node.Kind == syntax.ClassExpression {
		if inferredName != "default" {
			return plan
		}
		name = unusedIdentifierName(node, "default_1")
		plan.classicDefault = name
	} else {
		name = annotatedName(node, node.Name.Name)
	}
	classes := e.decoratorValues(&node.Base)
	classDecorated := len(classes) > 0
	var statics []string
	var constructorParameters []*syntax.Parameter
	for _, member := range node.Members {
		var values []string
		var key, desc string
		var static, computed bool
		var params []*syntax.Parameter
		var property *syntax.Identifier
		var method *syntax.Method
		switch m := member.(type) {
		case *syntax.Field:
			values = e.decoratorValues(&m.Base)
			key, static, computed, property = m.Name.Name, m.Static, m.Computed, m.TypeAnnotation
			desc = "void 0"
			if m.AutoAccessor {
				desc = "null"
			}
		case *syntax.Method:
			method = m
			params = syntax.ValueParameters(m.Parameters)
			values = e.decoratorValues(&m.Base)
			key, static, computed = m.Name.Name, m.Static, m.Computed
			desc = "null"
			for i, p := range params {
				for _, value := range e.decoratorValues(&p.Base) {
					values = append(values, e.legacyHelper()+".param("+strconv.Itoa(i)+", "+value+")")
				}
			}
			if key == "constructor" {
				constructorParameters = params
				classes = append(classes, values...)
				continue
			}
			property = m.ReturnType
			if property == nil && len(params) > 0 {
				property = params[0].TypeAnnotation
			}
		}
		if len(values) == 0 {
			continue
		}
		helper := e.legacyHelper()
		if e.options.EmitDecoratorMetadata {
			if method != nil && method.Accessor != "" {
				if pair := node.AccessorPartner(method); pair != nil {
					if pair.Accessor == "set" {
						params = syntax.ValueParameters(pair.Parameters)
						if property == nil && len(params) > 0 {
							property = params[0].TypeAnnotation
						}
					} else if pair.ReturnType != nil {
						property = pair.ReturnType
					}
				}
			}
			typ := "Function"
			if method == nil || method.Accessor != "" {
				typ = e.designType(property)
			}
			values = append(values, helper+".metadata(\"design:type\", "+typ+")")
			if method != nil {
				values = append(values, e.parameterMetadata(params))
				if method.Accessor == "" {
					result := "void 0"
					if method.Async {
						result = "Promise"
					} else if method.ReturnType != nil {
						result = e.designType(method.ReturnType)
					}
					values = append(values, helper+".metadata(\"design:returntype\", "+result+")")
				}
			}
		}
		target := name
		if !static {
			target += ".prototype"
		}
		if computed {
			key = e.nextOptionalAssignmentTemp()
			if plan.legacyKeys == nil {
				plan.legacyKeys = make(map[syntax.Node]string)
			}
			plan.legacyKeys[member] = key
		} else {
			key = quoted(key)
		}
		call := helper + "([" + strings.Join(values, ", ") + "], " + target + ", " + key + ", " + desc + ");"
		if static {
			statics = append(statics, call)
		} else {
			plan.calls = append(plan.calls, call)
		}
	}
	plan.calls = append(plan.calls, statics...)
	if len(classes) > 0 {
		helper := e.legacyHelper()
		if e.options.EmitDecoratorMetadata {
			classes = append(classes, e.parameterMetadata(constructorParameters))
		}
		if classDecorated {
			plan.binding = replacedClassBinding(node)
			if plan.binding != "" {
				plan.prelude = []string{"static { " + plan.binding + " = this; }"}
			}
		}
		plan.replaceClass = true
		plan.calls = append(plan.calls, name+" = "+helper+"(["+strings.Join(classes, ", ")+"], "+name+");")
	}
	return plan
}
