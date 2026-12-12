package syntax

import "reflect"

// Walk visits an AST in preorder. It skips source metadata embedded in Base.
func Walk(root Node, visit func(Node)) {
	walkValue(reflect.ValueOf(root), visit)
}

func walkValue(value reflect.Value, visit func(Node)) {
	if !value.IsValid() {
		return
	}
	switch value.Kind() {
	case reflect.Interface:
		walkValue(value.Elem(), visit)
	case reflect.Pointer:
		if !value.IsNil() {
			if node, ok := value.Interface().(Node); ok {
				visit(node)
			}
			element := value.Elem()
			if element.Kind() == reflect.Slice {
				walkValue(element, visit)
			} else {
				walkChildren(element, visit)
			}
		}
	case reflect.Struct:
		if node, ok := value.Interface().(Node); ok {
			visit(node)
		}
		walkChildren(value, visit)
	case reflect.Slice:
		switch value.Type().Elem().Kind() {
		case reflect.Interface, reflect.Pointer, reflect.Struct:
			for index := 0; index < value.Len(); index++ {
				walkValue(value.Index(index), visit)
			}
		}
	}
}

func walkChildren(value reflect.Value, visit func(Node)) {
	if value.Kind() != reflect.Struct {
		return
	}
	for index := 0; index < value.NumField(); index++ {
		field := value.Type().Field(index)
		if field.IsExported() && !field.Anonymous && field.Tag.Get("json") != "-" {
			walkValue(value.Field(index), visit)
		}
	}
}
