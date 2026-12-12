package analysis

import (
	"strings"

	"github.com/soywiz/vexascript/internal/syntax"
)

type Extension struct {
	Name        string
	Receiver    string
	RuntimeName string
	Argument    string
	Type        string
	Instance    bool
	Getter      bool
	Callback    bool
	Visible     bool
	Generic     bool
}

type OperatorCall struct {
	Extension
	Comparison string
	Negate     bool
}

func (r *Result) lookupExtension(receiver, name, argument string) (Extension, bool) {
	original := receiver
	if strings.HasSuffix(receiver, "[]") {
		receiver = "Array"
	} else if base, _, generic := strings.Cut(receiver, "<"); generic {
		receiver = base
	}
	for checked := 0; checked <= len(r.classes) && receiver != ""; checked++ {
		for _, extension := range r.extensions[receiver+"."+name] {
			if extension.Argument == "any" || extension.Argument == argument || argument == "any" {
				if receiver == "Array" && extension.Type == "T" {
					extension.Type = strings.TrimSuffix(original, "[]")
				}
				return extension, true
			}
		}
		receiver = r.classes[receiver].Parent
	}
	for _, extension := range r.extensions["T."+name] {
		if extension.Generic {
			if extension.Type == "T" {
				extension.Type = original
			}
			return extension, true
		}
	}
	return Extension{}, false
}

func (r *Result) installExtension(ext Extension, exported bool) {
	key := ext.Receiver + "." + ext.Name
	r.extensions[key] = append(r.extensions[key], ext)
	if exported {
		r.ExportedExtensions[ext.Name] = append(r.ExportedExtensions[ext.Name], ext)
	}
}

func (r *Result) registerFunctionExtension(node *syntax.Function) {
	result := typeName(node.ReturnType, "any")
	receiver := node.ReceiverType.Name
	name := node.Name.Name
	if node.Operator != "" && result == "any" {
		result = receiver
	}
	callback, visible := false, false
	if len(node.Parameters) > 0 {
		callback, visible = receiverParameters(node.Parameters[0])
	}
	generic := false
	for _, parameter := range node.TypeParameters {
		if parameter.Name.Name == receiver {
			generic = true
		}
	}
	r.installExtension(Extension{
		Name: name, Receiver: receiver, RuntimeName: node.RuntimeName(),
		Argument: firstParameterType(node.Parameters), Type: result, Callback: callback, Visible: visible, Generic: generic,
	}, true)
}

func (r *Result) registerClassOperators(node *syntax.Class) {
	for _, member := range node.Members {
		if method, ok := member.(*syntax.Method); ok && method.Operator != "" {
			r.installExtension(Extension{
				Name: method.Name.Name, Receiver: node.Name.Name,
				RuntimeName: syntax.OperatorRuntimeName(method.Operator, method.Parameters),
				Argument:    firstParameterType(method.Parameters),
				Type:        typeName(method.ReturnType, "any"), Instance: true,
			}, false)
		}
	}
}

func firstParameterType(parameters []*syntax.Parameter) string {
	if len(parameters) == 0 {
		return "any"
	}
	name := typeName(parameters[0].TypeAnnotation, "any")
	if parameters[0].Rest {
		name = strings.TrimSuffix(name, "[]")
	}
	return name
}

func (r *Result) operator(node *syntax.Binary, left, right string) (OperatorCall, bool) {
	if operator, ok := r.lookupExtension(left, "operator"+node.Operator, right); ok {
		return OperatorCall{Extension: operator}, true
	}
	if node.Operator == "!=" {
		if operator, ok := r.lookupExtension(left, "operator==", right); ok {
			return OperatorCall{Extension: operator, Negate: true}, true
		}
	}
	switch node.Operator {
	case "<", "<=", ">", ">=", "==", "!=":
		if operator, ok := r.lookupExtension(left, "operator<=>", right); ok {
			return OperatorCall{Extension: operator, Comparison: node.Operator}, true
		}
	}
	return OperatorCall{}, false
}

func (r *Result) extensionScope(receiver string, parent *scope) *scope {
	local := parent.child()
	local.names["this"] = &Binding{Type: receiver, Kind: "extensionReceiver"}
	if receiver == "Array" {
		local.names["length"] = &Binding{Type: "number", Kind: "extensionMember"}
	}
	for checked := 0; checked < len(r.classes) && receiver != ""; checked++ {
		class := r.classes[receiver]
		for key, binding := range class.Members {
			if local.names[key] == nil {
				copy := *binding
				copy.Kind = "extensionMember"
				local.names[key] = &copy
			}
		}
		receiver = class.Parent
	}
	return local
}
