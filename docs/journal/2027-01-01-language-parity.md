# Extension receivers, record patterns and delegated writes

## Reproduction

The Cloud checkout started at `850cd88` after verifying the checkpoint
manifest and Git status for all 140 pending paths. The original Cloud
checkout remained separate. Use the shared fixtures from the repository root.

```sh
pnpm build:go
export VEXA_GO="$PWD/dist/vexa-go"
pnpm parity
go test ./vexa-go/compiler/...
pnpm differential --replay testFixtures/parity/compiler/regressions.json
```

Run the build of the JavaScript CLI first with `pnpm build` on a clean checkout.

## Findings

- The Go formatter lost the association between a leading comment and a
  file-private declaration. Looking beyond the original example exposed
  differences with local export lists, delegated variables, generic
  extensions and match-arm separators. The TypeScript printer also dropped
  the receiver parameters, `by` and property references. Shared before and
  after files cover each case, including a second formatting pass.
- Checking only the final value of a delegated variable missed a wrong
  expression result. A setter can return nothing. Prefix updates return
  the new value and postfix updates return the old one. A consumed write
  now uses the same temporary-value handling as optional assignments. A
  discarded compound assignment still needs parentheses around a lower
  precedence operand. A property reference reads its receiver, without
  reading a same-named variable still being initialized.
- The extension `Box<Item>.read(): Item` could leak a free type parameter
  or accept the result type expected by its caller. Bind receiver arguments
  before inferring the remaining parameters. The negative fixture assigns
  both a number and a string to incompatible destinations. The positive
  test changes the parameter name and uses an array as well as a class.
- Matching a literal field of a discriminated union left the wrong arm
  accessible in Go. Both the matched and remaining branches now use the
  existing discriminant rules. Failure of a pattern with multiple tests
  does not exclude the whole variant.
- A comparison reported diverging parser trees for an array pattern with
  a call as its subject. The TypeScript probe retained references that
  lowering later mutated. Taking the snapshot before lowering separated
  that false alarm from a real generated-name collision in Go. The latter
  now uses the existing unused-identifier search.

The first focused compiler check rejected an assertion on a possibly
missing receiver. The formatter now narrows the receiver before printing
it. This preserves the check for every other optional identifier.

See [language design decisions](../tasks/language-design.md) for the open
questions around structural Result types, exhaustiveness, generic receiver
overloads, structured concurrency and macros.

## Final campaigns

All three runs used the same compiler sources. Each starts a fresh pair of
probes. Reproduce one run by changing the seed below.

```sh
pnpm differential --seed 300000 --count 10000 --jobs 1
```

| First seed | Next seed | Distinct programs | Executed | Invalid | TypeScript oracle | Divergences |
| ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| 300000 | 310001 | 10,000 | 7,865 | 2,135 | 5,636 | 0 |
| 500000 | 510000 | 10,000 | 7,888 | 2,112 | 5,694 | 0 |
| 700000 | 710000 | 10,000 | 7,914 | 2,086 | 5,745 | 0 |
| Total | | 30,000 | 23,667 | 6,333 | 17,075 | 0 |

The oracle covers a subset of the generated inputs. Comparing the complete
source strings across runs found 30,000 distinct inputs and one overlap
with the [original campaign](2027-01-01-differential.md). That gives 129,999
unique inputs over 130,000 trials. The initial 100,000 were run at the
earlier checkpoint. The final campaigns include 2,124 mutations and cover
eleven generator families. Separately, the regression replay passed all
18 compiler cases and 336 LSP requests across six projects. The sample
audit passed 24 diagnostic and undo cycles on each backend across 12
libraries.

## Execution metadata

- Provider — OpenAI
- Model — GPT-6
- Environment — Linux x64 Cloud, Node 24.22.3, Go 1.25.5 and pnpm 10.25.0
