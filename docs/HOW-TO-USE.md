# How to Use uct

Operator guide for the UnitSync Control Tower CLI. For architecture and
in-progress engineering context, see `docs/HANDOFF.md`.

## Setup

- `cd ~/dev/unitsync-control-tower && npm install`
- AWS SSO login for the profile the target environment uses (`uct doctor` checks this)
- `export UNITSYNC_READ_TOKEN=<read-only PAT>` — required for `--ref`
  selection (not required if you always pass `--repo`)

## Everyday use: the interactive cockpit

Run `uct` with no arguments. It walks you through:
1. **Action** — deploy, migrate, build, status, logs, doctor, rollback, prune
2. **Source ref** (build/deploy/migrate only) — which unitsync-core commit to
   build: current develop, a recent develop commit, a release tag, a branch,
   a typed-in tag/branch/sha, or your local `~/dev/unitsync` working copy as-is
3. **Targets/plan** — which images to build, or what to deploy. The deploy
   plan also lets you tick **CAC** and/or **Platform Admin** frontends; each
   ticked app runs build → sync to its S3 bucket → CloudFront invalidation.
   (docs-site is not provisioned yet — ticking it is a no-op/SKIP.)
4. **Confirmation** — a live-environment write always asks before mutating

**Status is a live view.** Selecting it opens a dashboard that refreshes
every 7 seconds, flashes anything that changed, keeps a short event log of
what happened (rollout transitions, tasks coming and going, health flips),
and shows a register → roll → verify → smoke → prune stage tracker while a
rollout is converging. Press **Esc** to come back to the menu.
`uct status` / `uct status --json` from the command line are unchanged:
one snapshot, then exit.

**Deploy and migrate are also a live view.** Selecting **deploy** or
**migrate** in the interactive menu opens a persistent panel showing every
stage of the sequence (preflight → build → migrate gate → register → roll →
verify → smoke → prune) with live per-stage state and a scrolling roll-log
pane. Press **Esc** to return to the menu at any time — the deploy itself
keeps running on ECS; it does not stop or roll back just because you left
the panel. Use `uct status` or `uct logs` to keep watching it from outside.
Command mode (`uct deploy`, `uct migrate`, `--ci`) is unchanged: the same
clack spinner/log output as before, no Ink panel.

**Rollback and prune are navigable lists.** Selecting **rollback** or
**prune** in the interactive menu opens an arrow-key list:

- **rollback** — a list of ACTIVE backend revisions (newest first, the live
  one flagged and locked, each with its image sha and age). Move with `↑↓`,
  press **Enter** on the revision you want to revert to, then confirm at the
  usual `Roll … → …?` prompt. A footer note reminds you the DB is
  forward-only — the revision you pick must be schema-compatible with the
  already-migrated database. **Esc** backs out with no change.
- **prune** — a multi-select list of stale revisions, all pre-checked for
  deregistration. Press **Space** to *deselect* (rescue) any you want to
  keep; kept and live revisions are shown locked for context. **Enter**
  deregisters exactly the still-checked set (after a confirm); the live
  revision is never deregistered. **Esc** backs out with no change.

Scripted usage is unchanged: `uct rollback`/`uct prune` with `--ci` (or any
non-TTY / `--dry-run`) keep today's exact behavior — no list, no picker.

## Choosing a source ref

| You want | Pick in the wizard | Or pass |
|---|---|---|
| Tip of develop | "develop (tip)" | `--ref develop` |
| A specific recent develop commit | one of the listed develop commits | `--ref <sha>` |
| The newest release | "vX.Y.Z (latest)" | `--ref latest` |
| A specific release | the tag in the list | `--ref v1.4.2` |
| A feature branch | the branch in the list | `--ref feature/foo` |
| Your exact local checkout, uncommitted changes included | "local working copy" | `--repo ~/dev/unitsync` |

`--ref` and `--repo` cannot be combined. In `--ci` mode, omitting `--ref`
defaults to `develop` with no prompt.

`--ref latest` resolves to the highest semver `vX.Y.Z` git tag in
unitsync-core — it does not guarantee that tag is buildable with the current
`uct` toolchain (e.g. an old release predating a Dockerfile convention change
will fail `assertAppRepo`'s identity check). If the newest tag is known-stale,
use `--ref develop` or an explicit newer tag/branch instead.

`--ref` places no restriction on selecting a commit OLDER than what's
currently live — this is deliberate (no per-environment ref policy, matching
this tool's guardrails-not-gatekeeping stance). The migration-safety
preflight only scans for migrations NEW since the live commit, so an
older-than-live selection naturally has nothing new to scan; it relies
entirely on UnitSync's pre-existing additive-only/forward-only migration
policy (the previous backend must keep working against the current schema)
for safety, not on anything `--ref` adds.

## Common commands

```
uct build --env staging --ref latest --targets backend,flyway
uct deploy --env staging --ref develop
uct deploy --env staging --ref v1.4.2 --dry-run
uct migrate --env staging --ref develop
uct status --env staging --json
uct rollback --env staging
uct prune --env staging --keep 20
```

## Dry runs

Add `--dry-run` to `build`/`deploy`/`migrate`/`rollback`/`prune` to preview
without mutating anything — including the resolved source ref, git sha, and
what would be built/pushed/deregistered. A deploy with frontends ticked also
previews each app as `build → sync s3://<bucket> → invalidate <distributionId>`
(and SKIPs any app not provisioned, e.g. docs).

## Where things live

- Managed unitsync-core clone: `~/.uct/unitsync-source.git`
- Per-ref worktrees: `~/.uct/worktrees/<sha>`
- Audit log: `~/.uct/audit.log` (one JSON line per deploy/migrate/rollback/prune run)

## Troubleshooting

- `UNITSYNC_READ_TOKEN is not set` — export the token, or use `--repo` instead.
- `'<ref>' is not a known unitsync-core ref` — the error lists known tags/branches; check for typos.
- `does not look like the UnitSync app repo` on a `--ref` build — the resolved
  commit predates a required file (e.g. `backend/flyway.Dockerfile`); pick a
  newer ref.
- `uct doctor` — run this first for any AWS/credential issue.
