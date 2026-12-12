package analysis

import "strings"

func callableResult(result string, async, generator bool) string {
	if generator {
		name, _ := typeReference(result)
		if async {
			switch name {
			case "AsyncGenerator", "AsyncIterator", "AsyncIteratorObject":
				return result
			}
			return "AsyncGenerator<" + result + ">"
		}
		switch name {
		case "Generator", "Iterator", "IteratorObject", "IterableIterator":
			return result
		}
		return "Generator<" + result + ">"
	}
	if async && result == awaitedType(result) {
		return "Promise<" + result + ">"
	}
	return result
}

func awaitedType(value string) string {
	for {
		inner, promise := strings.CutPrefix(value, "Promise<")
		if !promise || !strings.HasSuffix(inner, ">") {
			return value
		}
		value = strings.TrimSuffix(inner, ">")
	}
}

type promiseReturnInference struct {
	result     string
	incomplete bool
}

func (inference *promiseReturnInference) observe(value string) {
	if awaitedType(value) == value {
		inference.incomplete = true
		return
	}
	if inference.result == "" || value == inference.result {
		inference.result = value
	} else {
		inference.result = "Promise<any>"
	}
}
