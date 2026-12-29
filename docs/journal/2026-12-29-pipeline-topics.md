# Pipeline topics in both compiler backends

The [TC39 draft](https://tc39.es/proposal-pipeline-operator/) uses a
provisional percent sign. The lexer needs to distinguish an operand from a
remainder operator before the parser runs. Treating every percent sign as
an operator made both lexers read the middle of `% / 2 / 2` as a regular
expression. The native fast path also needed the preceding token for
percent. Otherwise it classified both signs in `% % 3` as operands.

The syntax trees use an ordinary binary node. The parser enters a fresh
topic scope for each stage and restores the outer scope on exit, including
on parse failure. The left operand of a nested pipeline is evaluated in
the outer scope. Only the body introduces a new binding. The same rule
drives type checking and emission.

The emitter uses an arrow parameter for ordinary stages so that a closure
can keep its topic after the call returns. Input evaluation must precede
other effects in the body, even if the first use of the topic appears late
in the argument list. Stages that suspend use the surrounding lexical
temporary scope to preserve await and yield. Reusing an unqualified
temporary name caused duplicate declarations in the hygiene fixture.
The name allocator now checks the enclosing source before reserving a
suspending stage's temporary.

The runtime cases passed before editor support did. The TypeScript member
scanner rejected the percent sign as a receiver and offered globals. A
synthetic variable in Go exposed the topic as a declaration in hover.
The shared transcript now checks completion, expression hover, downstream
inference and diagnostics. Testing the installed extension also exercised
the incomplete member, a misspelling and its correction across backend
changes.

The three compilers reached a byte-stable fixed point on the first run,
but checking the source failed. TypeScript's narrowing of a mutable parser
property and an Exclude type in the operator table did not carry over to
both VexaScript checkers. Holding the stage in a local variable and giving
the pipeline its explicit precedence below the binary loop fixed the two
issues. The checked rebuild then matched the transpile-only bundle.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
- Environment — macOS arm64, Node 24.24.0, pnpm 10.25.0, Go 1.27.5 and VS Code 1.151.1.
