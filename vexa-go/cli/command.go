package main

import (
	"fmt"
	"strings"

	"github.com/soywiz/vexascript"
)

func commandHelpRequest(command string, args []string) ([]byte, bool) {
	if len(args) > 0 && (args[0] == "--help" || args[0] == "-h") {
		return vexascript.CommandHelp(command)
	}
	return nil, false
}

type option struct {
	flag       string
	alias      string
	takesValue bool
	initial    string
}

func parseOptions(args []string, options []option) ([]string, map[string]string, error) {
	var inputs []string
	values := make(map[string]string, len(options))
	flags := make(map[string]option, len(options))
	for _, option := range options {
		if option.initial != "" {
			values[option.flag] = option.initial
		}
		flags[option.flag] = option
		if option.alias != "" {
			flags[option.alias] = option
		}
	}
	for i := 0; i < len(args); i++ {
		arg := args[i]
		if arg == "--" {
			inputs = append(inputs, args[i+1:]...)
			break
		}
		if !strings.HasPrefix(arg, "-") {
			inputs = append(inputs, arg)
			continue
		}
		flag, value, hasValue := strings.Cut(arg, "=")
		option, ok := flags[flag]
		if !ok {
			return nil, nil, fmt.Errorf("Unknown option '%s'", arg)
		}
		if option.takesValue && !hasValue {
			i++
			if i == len(args) {
				return nil, nil, fmt.Errorf("Option '%s' expects a value", option.flag)
			}
			value = args[i]
		} else if !option.takesValue {
			value = "true"
		}
		values[option.flag] = value
	}
	return inputs, values, nil
}
