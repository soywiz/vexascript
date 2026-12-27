# Keep keys precise through chained calls

In the Kysely sample, completion on the database worked while both the
compiled query and its parameters fell back to global suggestions in Go.
The first lost type was the table name passed to selectFrom. A constraint
expressed as a key type or alias allowed the string literal to widen before
a conditional return type inspected it. Preserve constrained string literal
arguments as the TypeScript checker does. A trial that also decomposed
single-element tuples was unnecessary. Preserving the key alone selected
the correct branch.

Fixing the query still left its parameters without library methods when
the installed Node types augmented ReadonlyArray. Treating every interface
as a module-local shadow of a built-in was too broad. Inspect its actual
declaration scope so ambient augmentations keep their runtime members.
Loading a DOM name index up front had no demonstrated benefit here.

Requests 60 and 61 in the shared transcript failed on Go before this change.
The first checks the fields after a conditional generic call and the second
checks the method snippet on an augmented readonly collection. TypeScript
5.9.3 reported both fields and the join method with no semantic errors.
The real query and parameter lists now match across both stdio servers,
with 4 and 32 ordered items and no diagnostics.

## Further probes

Insert a standalone property read in memory before the existing call.
Replacing an argument to eq or calling a schema field like a function can
introduce unrelated diagnostics. The following differences persist on
valid reads.

* PublicUserSchema.shape in the Zod sample yields three fields in Go and
  none in the bundled TypeScript server. The checker can expand the
  qualified mapped type, but the completion guard only sees an unqualified
  helper. Resolving by suffix alone risks binding to a different package.
* In Drizzle, users.id has eight detail differences. Its metadata field
  lacks dialect in Go. Both servers return empty lists on the inferred
  select and insert models. TypeScript 5.9.3 exposes id, name and age.
  The bundled server also diagnoses a SQLite type on this Postgres sample.
  The current tests deliberately avoid recording those outputs as correct.

## Execution metadata

- Provider — OpenAI.
- Model — GPT-6.
