# Running prod

What to know when you change prod data, run something in the cluster, or unstick a deploy. Changing prod rows
follows the `change-prod-rows` skill from [cyc-seattle/agent-skills](https://github.com/cyc-seattle/agent-skills): the
maintainer approves each change, and no prod id or figure goes in the repo.

## Scratch files

Put a one-off script, its dry runs and their output in `.scratch/<task>/` in your checkout, which git ignores. Delete
the folder when the task is done. A script worth keeping goes in `scripts/ops/`, once the maintainer agrees to it, with no prod ids or figures: they're its arguments.

## Load a plan

`mise run plan -- <Financial Plan id>` loads a Financial Plan from `DIRECTUS_URL`, with a Plan Reader's token in
`DIRECTUS_TOKEN`, as the frozen-plans hook does. It calculates it with your checkout's engine, and prints the totals,
each area's net, and the count of errors and warnings. Use it for the dry run of a change to a plan's rows, or to the
engine. It only reads. `--out .scratch/<task>/plan.json` also writes what it loaded, which holds prod rows.

## A script in the Directus pod

SQL on prod Postgres, such as a fix to a frozen plan's rows, runs from the Directus pod, which has the database's
`DB_*` env. `kubectl exec` on prod is a write path, so run it only with the maintainer's OK for that change.

- `/tmp` is read-only. `/home/node/.pm2` is writable: use a folder of your own in it, and `rm -rf` it afterwards.
- Copy files in with `kubectl cp`, and compare `md5sum` on both sides. `kubectl exec -i ... sh -c 'cat > file'`
  can cut a large file short without an error.
- `pg` isn't hoisted in the image, since Directus installs with pnpm. Load it with `createRequire` on
  `/directus/node_modules/.pnpm/pg@<version>/node_modules/pg/package.json`, and connect with the `DB_*` env.
- Find the pod with `kubectl -n prod get pod -l app.kubernetes.io/name=directus -o name`.

## A stuck prod deploy

A release run's "deploy to prod" job can sit queued with no runner and nothing to approve. That's GitHub's environment
gate, not `deploy.yml`'s concurrency. Cancel the run, wait for the cancel to finish, then start a new one with
`gh workflow run release.yml --ref main`. `gh run rerun` refuses it. The new run reaches its approval in about 3
minutes. Read its preview before you approve it.

## Previewing Authentik's sign-in pages

Preview a change to the sign-in pages before its PR with Playwright against the live `https://cycsail.team/`:

- Route Authentik's default images, such as `/static/dist/assets/icons/icon_left_brand.svg` and
  `/static/dist/assets/images/flow_background.jpg`, to the new ones.
- Rewrite the JSON from `/api/v3/flows/executor/**`, such as `flow_info.layout`, `application_pre` and
  `sources[].promoted`.
- Don't rewrite the page's HTML. Playwright doesn't intercept the redirected page load, and the background comes from
  it.
- On NixOS, Playwright's own Chromium fails to start. Use Nix's, from `nix build nixpkgs#chromium`.

Authentik 2026.8 fixes some of the page's words, and the platform adds no CSS:

- The email button says "Log in", or "Continue" on a flow that isn't for authentication.
- The promoted Google button says "Continue with" and the source's name.
- "Log in to continue to" and the app's name always shows. The name is the Authentik application's.
- There's no page that offers just the two buttons.
