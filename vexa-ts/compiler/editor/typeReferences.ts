import { ArrayTypeAnnotation, Identifier, TypeReference, type Node } from "compiler/syntax/ast";
import { walkAst } from "compiler/syntax/traversal";

const TYPE_ANNOTATION_KEYS = [
  "typeAnnotation", "targetType", "returnType", "extendsType", "extendsTypes", "implementsTypes",
  "receiverType", "receiverTypeArguments", "typeArguments", "constraint", "defaultType"
] as const;

// Navigation and diagnostics must agree about which identifiers occur in
// type positions. Nested TypeReference arguments are visited by walkAst.
export function visitTypeAnnotations(root: Node, visit: (identifier: Identifier) => void): void {
  function annotation(value: unknown): void {
    if (value instanceof Identifier) visit(value);
    else if (value instanceof TypeReference) visit(value.name);
    else if (value instanceof ArrayTypeAnnotation) annotation(value.elementType);
    else if (Array.isArray(value)) {
      for (const entry of value) annotation(entry);
    }
  }

  walkAst(root, node => {
    const fields = node as Partial<Record<typeof TYPE_ANNOTATION_KEYS[number], unknown>>;
    for (const key of TYPE_ANNOTATION_KEYS) {
      if (fields[key]) annotation(fields[key]);
    }
  });
}
