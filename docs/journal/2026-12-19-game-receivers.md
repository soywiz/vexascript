# Receiver regressions in small game scenarios

Running small hero, potion and door examples exposed failures that comparing
the two emitted files alone could miss. Both compilers could emit an update
such as `Hero$$hearts(next()) += 2`. That getter call is an invalid assignment
target in JavaScript. Repeating `next()` for the setter would also select the
wrong hero when the lookup has side effects. The shared hearts fixture counts
lookups, reads, writes and bonuses and checks expression results, including
postfix and short-circuit assignments.

## What failed during the investigation

- Copying the TypeScript optional extension wrapper to Go made the output
  match. Both versions then put an implicit `await fetchKey()` inside a
  synchronous arrow. Keeping a temporary in the caller's scope lets the
  nullish branch skip the request without moving the await. The door fixture
  expects two lookups and one request.
- Stripping nullish alternatives from the receiver for all member lookups
  broke the checked compiler build at `cached?.nodes.has` in
  `DeclarationProgramCache<T>`. Restricting that change to extension lookup
  kept the type information needed by ordinary members.
- Looking up a property by name and comparing the exact receiver type missed
  a mage's inherited health extension. A potion with its own `hearts`
  extension also displaced the hero's getter and setter. Both cases produced
  `NaN` without diagnostics. Use the receiver selected by analysis and keep
  the subclass's own fields ahead of inherited extensions.
- A nested training block updated the outer hero through `this` while
  unqualified fields and `it` updated the trainee. The shared regression
  checks all three references and the outer hero after the block.

## Formatting

Formatting and rerunning the examples exposed dropped receiver punctuation,
implicit returns printed as explicit returns, and inconsistent accessor
parameters. Formatting each expected result again also caught a lost
signature semicolon and a missing line break before a class property.
Both formatter suites now check the second pass. The former TypeScript-only
optional receiver tests are shared runtime fixtures.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
