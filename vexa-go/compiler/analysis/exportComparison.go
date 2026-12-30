package analysis

import "slices"

// EquivalentBundleExports compares the exported information used by another bundle module.
func EquivalentBundleExports(left, right map[string]ImportedType, leftExtensions, rightExtensions map[string][]*Extension) bool {
	if len(left) != len(right) || len(leftExtensions) != len(rightExtensions) {
		return false
	}
	for name, prepared := range left {
		checked, exists := right[name]
		if !exists || prepared.Type != checked.Type || prepared.Function != checked.Function || prepared.Class != checked.Class ||
			!sameBundleMember(prepared.member, checked.member, nil) || !slices.Equal(prepared.Overloads, checked.Overloads) ||
			!sameBundleShapes(prepared.resultShape, checked.resultShape, nil) || !sameBundleClass(prepared.classInfo, checked.classInfo) {
			return false
		}
	}
	for name, prepared := range leftExtensions {
		checked := rightExtensions[name]
		if !slices.EqualFunc(prepared, checked, func(a, b *Extension) bool {
			left, right := *a, *b
			if left.SourcePath() != right.SourcePath() {
				return false
			}
			left.scope, right.scope = nil, nil
			return left == right
		}) {
			return false
		}
	}
	return true
}

func sameBundleClass(left, right *classMembers) bool {
	if left == nil || right == nil {
		return left == right
	}
	if left.Declaration != right.Declaration || left.Parent != right.Parent || len(left.Members) != len(right.Members) {
		return false
	}
	for name, prepared := range left.Members {
		checked := right.Members[name]
		if checked == nil || prepared.Type != checked.Type || prepared.Declaration != checked.Declaration ||
			prepared.Kind != checked.Kind || prepared.setter != checked.setter || !sameBundleMember(prepared.member, checked.member, nil) {
			return false
		}
	}
	return true
}

type bundleMemberComparison struct {
	left, right *typeShape
}

func sameBundleMember(left, right typeMember, compared map[bundleMemberComparison]bool) bool {
	if left.name != right.name || left.displayName != right.displayName || left.declaration != right.declaration ||
		left.declarationPath != right.declarationPath || left.method != right.method {
		return false
	}
	if !sameBundleMemberScope(left.scope, right.scope) ||
		!sameBundleMemberScope(left.instance, right.instance) {
		return false
	}
	return sameBundleShapes(left.shape, right.shape, compared)
}

func sameBundleShapes(left, right *typeShape, compared map[bundleMemberComparison]bool) bool {
	if left == right {
		return true
	}
	if left == nil || right == nil || len(left.fields) != len(right.fields) {
		return false
	}
	if compared == nil {
		compared = make(map[bundleMemberComparison]bool)
	}
	pair := bundleMemberComparison{left, right}
	if compared[pair] {
		return true
	}
	compared[pair] = true
	for index, field := range left.fields {
		other := right.fields[index]
		if field.name != other.name || field.optional != other.optional || field.readonly != other.readonly ||
			!sameBundleMember(field.member, other.member, compared) {
			return false
		}
	}
	return true
}

func sameBundleMemberScope(left, right *scope) bool {
	if left == right {
		return true
	}
	if left == nil || right == nil || left.filePath() != right.filePath() || len(left.arguments) != len(right.arguments) {
		return false
	}
	for key, value := range left.arguments {
		other, exists := right.arguments[key]
		if !exists || value.name != other.name || value.displayName != other.displayName ||
			value.declaration != other.declaration || value.declarationPath != other.declarationPath ||
			value.method != other.method {
			return false
		}
	}
	return true
}
