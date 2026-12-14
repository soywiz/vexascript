# Fewer passes over TypeScript analysis inputs

The binder already visits nested AST nodes to bind callables. That visit also records explicitly unknown bindings and assignment counts for the checker. A shared assignment node counts once, as it did in the separate checker walk. The module graph reuses declaration membership while adding import contexts and creates a location only when it needs to store one. Simple type names go directly through the existing named-type resolution.

Three paired checked builds of the frozen self-hosting sources measured a median of 15.395 s before and 14.363 s after. Both VexaScript revisions emitted byte-identical bundles. TypeScript 6 took 7.126 s in the same series.

The worker replay matched the diagnostics on all 173 compiler modules. An archive of package declarations avoided reparsing 101 package declaration files. Each worker still needed nearly all the project ASTs. Archiving the project ASTs with packed source spans brought preparation after loading the archive below 110 ms per worker. The combined archive took about 3 s to create and occupied 75 MB. The check replay, including loading the archive, took 8.99 s with one worker and 9.11 s with four. The worker experiments used captured type contexts from a prior full check.

A separate probe ran a signature pass that omitted annotated callable bodies in raw TypeScript modules and reproduced the compiler bundle in about 9.8 s. The omitted bodies still need full validation, so the signature pass is a measurement of one possible stage.

## Execution metadata

- Provider — OpenAI.
- Model — Unavailable (not exposed by runtime).
