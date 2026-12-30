import type { AnnotationStatement, Program } from "compiler/syntax/ast";
import { containsPosition, nodeRange, type NodeRange } from "./ranges";
import { bindingIdentifiers } from "compiler/syntax/bindingPatterns";
import { declarationIndexForStatements } from "compiler/analysis/declarationIndex";
import { programAnnotationApplications } from "compiler/syntax/annotations";
import { getEcmaScriptRuntimeProgram, getVexaScriptRuntimeProgram } from "compiler/runtime/ecmascriptDeclarations";

export function declaredAnnotations(program: Program): AnnotationStatement[] {
  return [program, getVexaScriptRuntimeProgram(), getEcmaScriptRuntimeProgram()]
    .flatMap(source => declarationIndexForStatements(source.body).annotations);
}

export function annotationDeclaration(program: Program, name: string): AnnotationStatement | undefined {
  return declaredAnnotations(program).find(statement => statement.name.name === name);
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
    const declaration = annotationDeclaration(program, annotation.name.name);
    if (!declaration) return null;
    const declarationRange = nodeRange(declaration.name);
    return declarationRange ? { declaration, referenceRange, declarationRange } : null;
  }
  return null;
}

export function annotationParameterLabels(annotation: AnnotationStatement): string[] {
  return annotation.parameters.map(parameter => {
    const modifier = parameter.accessModifier === "public" ? (parameter.isReadonly ? "const " : "var ") : "";
    const prefix = parameter.rest ? "..." : modifier;
    const binding = bindingIdentifiers(parameter.name)[0]?.name ?? "unknown";
    return `${prefix}${binding}: ${parameter.typeAnnotation?.name ?? "unknown"}`;
  });
}

export function annotationLabel(annotation: AnnotationStatement): string {
  return `annotation ${annotation.name.name}(${annotationParameterLabels(annotation).join(", ")})`;
}
