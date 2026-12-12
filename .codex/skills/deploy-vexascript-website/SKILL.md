---
name: deploy-vexascript-website
description: Validate, commit, and publish requested changes to the VexaScript website and Monaco playground. Use for any website change, including homepage copy, examples, documentation, styles, and playground behavior, and for explicit deploy or redeploy requests.
---

# Deploy the VexaScript Website

A request to change the VexaScript website includes making the local change, validating it, committing it, and pushing it to `origin/web`. An explicit local-only request overrides publication. Treat updates to `origin/web` as production deployments.

## Preflight

1. Read `AGENTS.md` and preserve unrelated user changes.
2. Run `git status --short --branch`, `git remote -v`, and `git fetch origin main web`.
3. Check how the source and deployment branches relate to the checkout. If `origin/web` has its own commits, inspect and incorporate them while preserving the requested changes. Use fast-forward pushes to preserve remote history.
4. Install dependencies with `pnpm install --frozen-lockfile` only when dependencies are missing or lockfiles changed.

Do not deploy uncommitted changes. Never force-push the `web` branch.

## Validate the Website

1. Run `pnpm website:build` and require a successful production bundle and Eleventy build.
2. Start the repository server with `pnpm website`. Keep it running while testing.
3. Use a real browser against `http://127.0.0.1:7070/playground`. Smoke-test that:
   - the playground initializes without critical console errors;
   - Monaco, the bundled workspace, runtime declarations, and workers load;
   - running the bundled sample produces its preview or console output.
4. Use the Eleventy server for clean URLs. A basic static server does not rewrite `/playground` to `playground.html` and can produce a misleading 404.
5. Stop the server after browser validation.

Do not add source-inspection tests that pin website copy, template structure, generated HTML, CSS selectors, declarations, or visual layout. The production build and functional playground smoke test are the website acceptance boundary. If the defect is in functional playground/editor or shared compiler logic, reproduce it in a focused behavioral test before changing implementation code.

## Validate the Repository

Run every required gate in the final state:

```bash
pnpm test
pnpm cli vexa testFixtures/sample.vx
pnpm website:build
```

Do not commit, deploy, or report success unless all three commands pass. Recheck `git status --short` and inspect the final diff before committing.

## Deploy

1. Commit the intended changes in English. Include only reviewed files.
2. Record the commit with `git rev-parse HEAD` and confirm each destination can fast-forward with `git merge-base --is-ancestor`.
3. For a website change from the default source branch, push the validated commit with `git push --atomic origin HEAD:main HEAD:web`. Honor an explicitly requested source branch. For a redeploy of an existing commit to `web` only, run `pnpm website:deploy`.
4. Verify the pushed refs match the deployed commit.

```bash
git ls-remote --heads origin main web
```

Report the commit, validation results, and remote verification. Check the live website when it is reachable. If Git rejects the push, identify the reason and resolve branch divergence without a force push.
