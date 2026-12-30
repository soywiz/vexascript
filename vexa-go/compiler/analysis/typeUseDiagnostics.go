package analysis

import (
	"fmt"
	"slices"
	"strconv"
	"strings"

	"github.com/soywiz/vexascript/vexa-go/compiler/syntax"
)

const unknownTypeMessage = "Unknown type '%s'. Expected builtin type (int, number, string, boolean, bigint, long, void) or declared class/interface/type parameter"

func (r *Result) reportUnknownTypes(annotation *syntax.Identifier, scope *scope) bool {
	if r.skipTypeChecks || annotation == nil {
		return false
	}
	unknown := false
	for _, name := range annotationTypeNames(annotation.Name) {
		if r.importTypeUses != nil {
			r.recordTypeImportUse(name, scope)
		}
		if r.declaredTypeName(name, scope) {
			continue
		}
		span, found := r.program.IdentifierRange(annotation.Location(), name)
		if !found {
			span = annotation.Location()
		}
		r.Issues = append(r.Issues, Issue{Code: CodeUnknownType, Range: span, Message: fmt.Sprintf(unknownTypeMessage, name)})
		unknown = true
	}
	if !unknown {
		r.checkNamedTypeConstraints(annotation, scope)
		unknown = r.reportMissingIndexedProperties(annotation, scope)
	}
	return unknown
}

func (r *Result) reportMissingIndexedProperties(annotation *syntax.Identifier, scope *scope) bool {
	name := unparenthesizedType(annotation.Name)
	if !strings.HasSuffix(name, "]") {
		return false
	}
	reported := false
	seen := make(map[aliasReference]bool)
	scope.projectIndexedType(name, seen, func(object typeMember, key string) {
		property, err := strconv.Unquote(key)
		if err != nil {
			return
		}
		if _, known := object.record(seen); known {
			r.addIssue(annotation, CodeSemanticError, "Type '%s' has no property '%s'", object.name, property)
			reported = true
		}
	})
	return reported
}

func annotationTypeNames(name string) []string {
	name = strings.TrimSuffix(unparenthesizedType(strings.TrimSpace(name)), "?")
	if strings.Contains(name, " => ") || strings.Contains(name, " extends ") || strings.HasPrefix(name, "{") {
		return nil
	}
	for _, delimiter := range []rune{'|', '&'} {
		if parts := splitTypeList(name, delimiter); len(parts) > 1 {
			var names []string
			for _, part := range parts {
				names = append(names, annotationTypeNames(part)...)
			}
			return names
		}
	}
	if element, _, array := arrayType(name); array {
		return annotationTypeNames(element)
	}
	base, arguments := typeReference(name)
	if _, _, inline := inlineImportType(base); !inline && !typeIdentifier(base) {
		return nil
	}
	names := []string{base}
	for _, argument := range arguments {
		names = append(names, annotationTypeNames(argument)...)
	}
	return names
}

func (r *Result) declaredTypeName(name string, origin *scope) bool {
	if primitiveType(name) != "" {
		return true
	}
	switch name {
	case "any", "numeric", "object", "symbol", "this", "unique", "Property":
		return true
	}
	if standardTypeNames()[name] || r.domLibrary && domTypeNames()[name] || origin.lookup(name) != nil || r.Interface(name) != nil || r.Enums[name] != nil {
		return true
	}
	for scope := origin; scope != nil; scope = scope.parent {
		if _, present := scope.aliases[name]; present || scope.classDeclarations[name] != nil {
			return true
		}
		if scope.importedType(name).Declaration != nil || slices.ContainsFunc(scope.declaredTypeParameters, func(parameter *syntax.TypeParameter) bool {
			return parameter.Name.Name == name
		}) {
			return true
		}
	}
	return false
}

func (r *Result) checkInterfaceTypes(node *syntax.Interface, scope *scope) {
	if r.skipTypeChecks {
		return
	}
	local := scope.child()
	local.declaredTypeParameters = node.TypeParameters
	for _, parent := range node.ExtendsTypes {
		base, arguments := typeReference(parent.Name)
		if typeIdentifier(base) && !r.declaredTypeName(base, local) {
			span, known := r.program.IdentifierRange(parent.Location(), base)
			if !known {
				span = parent.Location()
			}
			r.Issues = append(r.Issues, Issue{
				Code: CodeUnknownType, Range: span, Message: fmt.Sprintf(unknownTypeMessage, parent.Name),
			})
			continue
		}
		r.reportUnknownTypes(parent, local)
		if len(arguments) > 0 {
			if binding := local.lookup(base); binding != nil {
				if _, imported := binding.Declaration.(*syntax.Import); imported {
					item := binding.declaredIn.importedType(base)
					if item.Declaration == nil && item.ValueDeclaration == nil {
						r.addIssue(parent, CodeSemanticError, "Expected at most 0 type argument(s), but got %d", len(arguments))
					}
				}
			}
		}
	}
	for _, member := range node.Members {
		switch member := member.(type) {
		case *syntax.InterfaceProperty:
			r.reportUnknownTypes(member.TypeAnnotation, local)
		case *syntax.InterfaceMethod:
			method := local.child()
			method.declaredTypeParameters = member.TypeParameters
			for _, parameter := range member.Parameters {
				r.reportUnknownTypes(parameter.TypeAnnotation, method)
			}
			r.reportUnknownTypes(member.ReturnType, method)
		}
	}
}
