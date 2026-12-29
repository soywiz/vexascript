package syntax

import (
	"reflect"
	"sync"
)

var astChildFields sync.Map

// Walk visits an AST in preorder. It skips source metadata embedded in Base.
func Walk(root Node, visit func(Node)) {
	WalkNodes(root, func(node Node) bool {
		visit(node)
		return true
	}, nil)
}

// WalkNodes allows a visitor to skip children and process a node after its children.
func WalkNodes(root Node, enter func(Node) bool, leave func(Node)) {
	walkValue(reflect.ValueOf(root), enter, leave)
}

func walkValue(value reflect.Value, enter func(Node) bool, leave func(Node)) {
	if !value.IsValid() {
		return
	}
	switch value.Kind() {
	case reflect.Interface:
		walkValue(value.Elem(), enter, leave)
	case reflect.Pointer:
		if value.IsNil() {
			return
		}
		pointer := value.Interface()
		if node, ok := pointer.(Node); ok {
			if !enter(node) {
				return
			}
			if leave != nil {
				defer leave(node)
			}
		}
		if variable, ok := pointer.(*Variable); ok && len(variable.Declarations) > 0 {
			for _, declarator := range variable.Declarations {
				walkValue(reflect.ValueOf(declarator), enter, leave)
			}
			return
		}
		element := value.Elem()
		if element.Kind() == reflect.Slice {
			walkValue(element, enter, leave)
		} else {
			walkChildren(element, enter, leave)
		}
	case reflect.Struct:
		if node, ok := value.Interface().(Node); ok {
			if !enter(node) {
				return
			}
			if leave != nil {
				defer leave(node)
			}
		}
		walkChildren(value, enter, leave)
	case reflect.Slice:
		switch value.Type().Elem().Kind() {
		case reflect.Interface, reflect.Pointer, reflect.Struct:
			for index := 0; index < value.Len(); index++ {
				walkValue(value.Index(index), enter, leave)
			}
		}
	}
}

func walkChildren(value reflect.Value, enter func(Node) bool, leave func(Node)) {
	if value.Kind() != reflect.Struct {
		return
	}
	nodeType := value.Type()
	cached, found := astChildFields.Load(nodeType)
	if !found {
		var indices []int
		for index := range nodeType.NumField() {
			field := nodeType.Field(index)
			if !field.IsExported() || field.Anonymous || field.Tag.Get("json") == "-" {
				continue
			}
			switch field.Type.Kind() {
			case reflect.Interface, reflect.Pointer, reflect.Struct, reflect.Slice:
				indices = append(indices, index)
			}
		}
		cached, _ = astChildFields.LoadOrStore(nodeType, indices)
	}
	for _, index := range cached.([]int) {
		walkValue(value.Field(index), enter, leave)
	}
}
