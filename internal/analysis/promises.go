package analysis

import "strings"

func callableResult(result string, async bool) string {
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
