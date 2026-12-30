/**
 * Shared textual parameter/signature rendering used by LSP surfaces that show
 * function-like shapes as labels rather than rich structured data.
 */
export interface DisplayParameterLike {
  name: string;
  typeName: string;
  optional?: boolean;
  rest?: boolean;
}

// Normalize separators in nested type text without rewriting literal values.
const typeSeparator = /"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[ \t]*[|&][ \t]*|:[ \t]*/g;

export function formatMethodLabel(label: string): string {
  return label.replace(typeSeparator, token => {
    const separator = token.trim();
    if (separator === ":") return ": ";
    if (separator === "|" || separator === "&") return " " + separator + " ";
    return token;
  });
}

export function formatParameterLabel(parameter: DisplayParameterLike): string {
  const restPrefix = parameter.rest === true ? "..." : "";
  const optionalSuffix = parameter.optional === true && parameter.rest !== true ? "?" : "";
  return `${restPrefix}${parameter.name}${optionalSuffix}: ${parameter.typeName}`;
}

export function formatTypeParameters(names?: readonly string[]): string {
  return names?.length ? "<" + names.join(", ") + ">" : "";
}

export function formatFunctionTypeLabel(
  parameters: ReadonlyArray<DisplayParameterLike>,
  returnTypeName: string,
  typeParameters?: readonly string[]
): string {
  const typeParameterPrefix = formatTypeParameters(typeParameters);
  return `${typeParameterPrefix}(${parameters.map((parameter) => formatParameterLabel(parameter)).join(", ")}) => ${returnTypeName}`;
}
