package syntax

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"

	"github.com/soywiz/vexascript"
	"github.com/soywiz/vexascript/vexa-go/compiler/lexer"
)

var operatorNames = func() map[string]string {
	var names map[string]string
	if err := json.Unmarshal(vexascript.OperatorNames, &names); err != nil {
		panic(err)
	}
	return names
}()

var mangleSeparators = regexp.MustCompile(`[^A-Za-z0-9]+`)

func mangle(value string) string {
	name := strings.Trim(mangleSeparators.ReplaceAllString(value, "$"), "$")
	if name == "" {
		return "unknown"
	}
	return name
}

func OperatorRuntimeName(operator string, parameters []*Parameter) string {
	base := operatorNames[operator]
	if base == "" {
		base = "operator$" + mangle(operator)
	}
	return base + "$$" + mangleParameters(parameters)
}

func mangleParameters(parameters []*Parameter) string {
	var names []string
	for _, parameter := range parameters {
		name := "unknown"
		if parameter.TypeAnnotation != nil {
			name = parameter.TypeAnnotation.Name
		}
		mangled := mangle(name)
		if parameter.Rest {
			mangled = "rest$" + mangled
		}
		names = append(names, mangled)
	}
	if len(names) == 0 {
		return "void"
	}
	return strings.Join(names, "$$")
}

func ReceiverName(label string, index int) string {
	return fmt.Sprintf("__vexa_receiver_%s_%d", mangle(label), index)
}

func (f *Function) OverloadName(name string) string {
	return name + "$$" + mangleParameters(f.Parameters)
}

func (f *Function) RuntimeName() string {
	if f.ReceiverType == nil {
		return f.Name.Name
	}
	base := f.Name.Name + "$$" + mangleParameters(f.Parameters)
	if f.Operator != "" {
		base = OperatorRuntimeName(f.Operator, f.Parameters)
	}
	return mangle(f.ReceiverType.Name) + "$$" + base
}

func (v *Variable) GetterRuntimeName() string {
	return mangle(v.ReceiverType.Name) + "$$" + v.Name.(*Identifier).Name
}

func (v *Variable) SetterRuntimeName() string {
	return v.GetterRuntimeName() + "$set"
}

func (p *parser) overloadedName(name *Identifier) (*Identifier, string) {
	if name.Name != "operator" || p.peek().Kind != lexer.Symbol {
		return name, ""
	}
	operator := p.value()
	if operator == "[" {
		p.advance()
		p.expect("]")
		operator = "[]"
		if p.take("=") {
			operator = "[]="
		}
	} else if operatorNames[operator] != "" {
		p.advance()
	} else {
		return name, ""
	}
	return &Identifier{p.location(IdentifierKind, name.Range.Start), "operator" + operator}, operator
}
