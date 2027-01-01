import ts from "typescript";

// The shared subset is self-contained. No ambient packages, default libs or
// project settings should leak into these independent TypeScript modules.
export function checkTypescript(sources: string[]) {
  if (!sources.length) return [];
  const files = new Map(sources.map((source, i) => {
    const name = "case-" + i + ".ts";
    return [name, ts.createSourceFile(name, source + "\nexport {};", ts.ScriptTarget.ESNext, true)];
  }));
  const options = { strict: true, noLib: true, noEmit: true, types: [], target: ts.ScriptTarget.ESNext };
  const host: ts.CompilerHost = {
    fileExists: name => files.has(name),
    readFile: name => files.get(name)?.text,
    getSourceFile: name => files.get(name),
    getDefaultLibFileName: () => "lib.d.ts",
    getCurrentDirectory: () => "",
    getCanonicalFileName: name => name,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => "\n",
    writeFile: () => { throw Error("Unexpected TypeScript emission"); }
  };
  const program = ts.createProgram([...files.keys()], options, host);
  const checker = program.getTypeChecker();
  return [...files.values()].map(file => {
    const diagnostics = [...program.getSyntacticDiagnostics(file), ...program.getSemanticDiagnostics(file)];
    let type = "";
    let exact = "";
    for (const statement of file.statements) {
      if (!ts.isVariableStatement(statement)) continue;
      for (const decl of statement.declarationList.declarations) {
        if (ts.isIdentifier(decl.name) && decl.name.text === "answer") {
          const inferred = checker.getTypeAtLocation(decl.name);
          exact = checker.typeToString(inferred);
          type = checker.typeToString(checker.getBaseTypeOfLiteralType(inferred));
        }
      }
    }
    return { type, exact, errors: diagnostics.map(d => d.code) };
  });
}
