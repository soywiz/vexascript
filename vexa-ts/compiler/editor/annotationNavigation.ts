import type { AnnotationStatement, Program } from "compiler/syntax/ast";
import { containsPosition, nodeRange, type NodeRange } from "./ranges";
import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { declarationIndexForStatements } from "compiler/analysis/declarationIndex";
import { programAnnotationApplications } from "compiler/syntax/annotations";
import { getEcmaScriptRuntimeProgram, getVexaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations";

function declaredAnnotation(program: Program, name: string): AnnotationStatement | undefined {
  return declarationIndexForStatements(program.body).annotations.find(statement => statement.name.name === name);
}

export function annotationReferenceAt(
  program: Program | undefined,
  line: number,
  character: number
): {
  declaration: AnnotationStatement;
  referenceRange: NodeRange;
  declarationRange: NodeRange;
} | null {
  if (!program) {
    return null;
  }
  for (const annotation of programAnnotationApplications(program)) {
    const referenceRange = nodeRange(annotation.name);
    if (!referenceRange || !containsPosition(referenceRange, { line, character })) continue;
    const name = annotation.name.name;
    const declaration = declaredAnnotation(program, name)
      ?? declaredAnnotation(getVexaScriptRuntimeProgram(), name)
      ?? declaredAnnotation(getEcmaScriptRuntimeProgram(), name);
    if (!declaration) return null;
    const declarationRange = nodeRange(declaration.name);
    return declarationRange ? { declaration, referenceRange, declarationRange } : null;
  }
  return null;
}

export function annotationHoverValue(annotation: AnnotationStatement): string {
  const parameters = annotation.parameters.map((parameter) => {
    const prefix =
      parameter.accessModifier === "public" && parameter.isReadonly === true
        ? "const "
        : parameter.accessModifier === "public"
          ? "var "
          : "";
    const binding = bindingIdentifiers(parameter.name)[0]?.name ?? "unknown";
    return `${prefix}${binding}: ${parameter.typeAnnotation?.name ?? "unknown"}`;
  });
  return `annotation ${annotation.name.name}(${parameters.join(", ")})`;
}
