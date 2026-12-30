import { NamedType, namedType } from "./types";
import type { TypeChecker } from "./TypeChecker";

export function isDomNodeAssignableToContainerLikeType(
  checker: TypeChecker,
  sourceType: NamedType,
  targetType: NamedType
): boolean {
  return isDomNodeLikeNamedType(checker, sourceType) && isContainerNodeLikeNamedType(checker, targetType);
}

function isDomNodeLikeNamedType(checker: TypeChecker, type: NamedType): boolean {
  return type.name === "Node" || checker.isNamedTypeAssignableByDeclaration(type, namedType("Node"));
}

function isContainerNodeLikeNamedType(checker: TypeChecker, type: NamedType): boolean {
  const members = checker.resolveNamedTypeMembers(type);
  if (!members) {
    return false;
  }
  for (const memberName of ["nodeType", "parentNode", "firstChild", "childNodes", "contains", "insertBefore", "appendChild", "removeChild"]) {
    if (!members.has(memberName)) {
      return false;
    }
  }
  return true;
}
