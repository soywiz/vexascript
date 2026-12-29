package editor

import (
	"regexp"
	"strings"
	"unicode"
	"unicode/utf16"
)

var (
	jsxOpeningTag  = regexp.MustCompile(`(?s)^<([A-Za-z_][A-Za-z0-9_.:-]*)(.*)>$`)
	jsxPreviousTag = regexp.MustCompile(`(?s)^<[A-Za-z_][A-Za-z0-9_.:-]*(\s.*)?>$`)
	jsxTag         = regexp.MustCompile(`<(\/?)\s*([A-Za-z_][A-Za-z0-9_.:-]*)\b([^<>]*)>`)
	trailingWord   = regexp.MustCompile(`[A-Za-z_$][A-Za-z0-9_$]*$`)
)

func OnTypeFormatting(source string, point Position, character string) []Edit {
	if character == ">" {
		offset := byteOffset(source, point)
		if offset > 0 && source[offset-1] == '>' {
			if tag := openingTagAt(source, offset); tag != "" && !matchingClosingTag(source[offset:], tag) {
				return []Edit{{Range{point, point}, "</" + tag + ">"}}
			}
		}
		return []Edit{}
	}
	if character != "\n" && character != "}" {
		return []Edit{}
	}
	lines := strings.Split(source, "\n")
	lineAt := func(index int) string {
		if index < 0 || index >= len(lines) {
			return ""
		}
		return strings.TrimSuffix(lines[index], "\r")
	}
	previous := lineAt(point.Line - 1)
	current := lineAt(point.Line)
	indent := leadingWhitespace(current)
	desired := leadingWhitespace(previous)
	if character == "}" {
		desired = strings.TrimSuffix(desired, "  ")
	} else if strings.HasSuffix(strings.TrimRightFunc(previous, formattingSpace), "{") {
		desired += "  "
	}
	if desired == indent {
		return []Edit{}
	}
	width := len(utf16.Encode([]rune(indent)))
	return []Edit{{Range{Position{point.Line, 0}, Position{point.Line, width}}, desired}}
}

func formattingSpace(ch rune) bool {
	return ch == '\ufeff' || ch != '\u0085' && unicode.IsSpace(ch)
}

func leadingWhitespace(line string) string {
	return line[:len(line)-len(strings.TrimLeftFunc(line, formattingSpace))]
}

func openingTagAt(source string, offset int) string {
	for start := strings.LastIndexByte(source[:offset], '<'); start >= 0; start = strings.LastIndexByte(source[:start], '<') {
		if !codePosition(source, start) || !likelyTagStart(source[:start]) {
			continue
		}
		match := jsxOpeningTag.FindStringSubmatch(source[start:offset])
		if match == nil {
			continue
		}
		if strings.HasSuffix(strings.TrimFunc(match[2], formattingSpace), "/") {
			return ""
		}
		return match[1]
	}
	return ""
}

func likelyTagStart(prefix string) bool {
	before := strings.TrimRightFunc(prefix, formattingSpace)
	if before == "" {
		return true
	}
	last := before[len(before)-1]
	if nameStart(last) || last >= '0' && last <= '9' || last == '$' || last == ')' {
		switch trailingWord.FindString(before) {
		case "case", "else", "return", "throw", "yield":
			return true
		}
		start, end := strings.LastIndexByte(prefix, '<'), strings.LastIndexByte(prefix, '>')
		if start < 0 || end < start {
			return false
		}
		tag := prefix[start : end+1]
		return jsxPreviousTag.MatchString(tag) && !strings.HasSuffix(strings.TrimRightFunc(tag[:len(tag)-1], formattingSpace), "/")
	}
	return strings.ContainsRune("([{=:,;!?+-*/%&|^~>", rune(last))
}

func nameStart(ch byte) bool {
	return ch == '_' || ch >= 'a' && ch <= 'z' || ch >= 'A' && ch <= 'Z'
}

func codePosition(source string, offset int) bool {
	var quote byte
	lineComment, blockComment := false, false
	depth := 0
	var tag byte
	selfClosing := false
	for i := 0; i < offset; i++ {
		ch, next := source[i], source[i+1]
		switch {
		case lineComment:
			lineComment = ch != '\n'
		case blockComment:
			if ch == '*' && next == '/' {
				blockComment = false
				i++
			}
		case depth > 0 && tag == 0:
			if ch == '<' && next == '/' {
				tag = '/'
				i++
			} else if ch == '<' && nameStart(next) {
				tag, selfClosing = '<', false
			}
		case quote != 0:
			if ch == '\\' {
				i++
			} else if ch == quote {
				quote = 0
			}
		case ch == '/' && next == '/':
			lineComment = true
			i++
		case ch == '/' && next == '*':
			blockComment = true
			i++
		case ch == '<' && nameStart(next):
			tag, selfClosing = '<', false
		case ch == '"' || ch == '\'' || ch == '`':
			quote = ch
		case tag != 0 && ch == '/':
			selfClosing = true
		case tag != 0 && ch == '>':
			if tag == '/' {
				depth = max(0, depth-1)
			} else if !selfClosing {
				depth++
			}
			tag = 0
		}
	}
	return quote == 0 && !lineComment && !blockComment
}

func matchingClosingTag(source, name string) bool {
	depth := 0
	for _, tag := range jsxTag.FindAllStringSubmatch(source, -1) {
		if tag[1] == "/" {
			if depth == 0 {
				return tag[2] == name
			}
			depth--
		} else if !strings.HasSuffix(strings.TrimRightFunc(tag[3], formattingSpace), "/") {
			depth++
		}
	}
	return false
}
