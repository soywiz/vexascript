package editor

import "github.com/soywiz/vexascript/vexa-go/compiler/syntax"

func baseConstructorInvocation(class *syntax.Class, p Position) bool {
	return class.ExtendsType != nil && class.ExtendsArguments != nil && compare(p, Position{class.ExtendsArgumentsEnd.Line, class.ExtendsArgumentsEnd.Column}) < 0
}
