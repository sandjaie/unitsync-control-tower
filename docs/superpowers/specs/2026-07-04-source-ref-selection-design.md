# Source-ref selection for `uct build` / `uct deploy`

Date: 2026-07-04
Status: Approved

## Problem

`uct build`/`uct deploy` always build whatever commit is currently checked out
on disk at the unitsync-core repo (`repoRoot()` in `src/build/docker.ts`,
default `~/dev/unitsync`, overridable via `--repo`/`UNITSYNC_REPO`). The tool
never runs `git fetch`/`git checkout`/`git switch` against that repo — it
only reads `git rev-parse HEAD` after the fact to stamp the image tag and
audit log (`gitSha()` in `src/commands/build.ts`).

There is no way to say "build from the tip of develop" vs. "build from
release tag v1.4.2" without manually checking out the ref in `~/dev/unitsync`
first. CI (`--ci` mode) has no story for this at all, since it has no
guaranteed local checkout of unitsync-core.

## Goals

- Select which unitsync-core ref (develop tip, a recent develop commit, a
  release tag, a feature branch, an arbitrary tag/branch/sha, or "my local
  working copy as-is") to build from, as the **primary interactive flow**
  when running `uct build`/`uct deploy` — not just a CLI flag you have to
  remember.
- Keep a scripting/CI path (`--ref <value>`) that is fully non-interactive.
- Never mutate the user's personal `~/dev/unitsync` working tree as a side
  effect of ref selection.
- Keep the migration-safety audit trail (image tag → source sha) intact for
  any ref kind, not just develop.

## Non-goals

- No per-environment ref policy/gating (e.g. "prod must be a release tag").
  Fully open, matching this repo's existing guardrails-not-gatekeeping
  stance (UCT-9 waiver in `docs/GAP-REGISTER.md`).
- No enumeration of *all* tags/branches in the picker — only a bounded,
  useful subset (see below) plus a custom/free-text escape hatch.
- No change to how frontend targets (`cac`/`platform`/`docs`) resolve their
  source — this is scoped to the backend/flyway build path, which is the
  only path that currently reads `gitSha()`/tags it into ECR.

## Design

### 1. Managed source clone

`uct` maintains its own bare mirror clone of unitsync-core, independent of
`~/dev/unitsync`:

- Location: `~/.uct/unitsync-source.git` (bare mirror).
- Remote: `https://github.com/sandjaie/UnitSync.git`, authenticated via a
  new `UNITSYNC_READ_TOKEN` env var (a read-only PAT, already provisioned).
- On first use, `git clone --bare --mirror` if absent; on every subsequent
  ref-resolution, `git fetch` to refresh tags/branches before listing or
  resolving anything. Never a full re-clone once it exists.
- A resolved ref is materialized into a worktree at
  `~/.uct/worktrees/<sha>` (`git worktree add`), reused across builds of the
  same sha, so repeated builds of the same ref don't re-checkout.

`--repo <path>` / `UNITSYNC_REPO` remain a **separate escape hatch**,
unchanged in meaning: "skip the managed clone entirely, build this exact
local path as-is" (uncommitted changes included). This is the only path
that does not require `UNITSYNC_READ_TOKEN` and does not fetch anything.

### 2. Ref resolution

New concept `SourceRef`, one of:

- `{ kind: 'develop' }` — tip of `develop` in the managed clone.
- `{ kind: 'develop', sha }` — a specific commit on develop (from picker
  history).
- `{ kind: 'release', tag }` — an exact release tag (`vX.Y.Z`).
- `{ kind: 'branch', name }` — an exact branch (feature branch or any
  other).
- `{ kind: 'custom', value }` — whatever the user typed (tag, branch, or
  sha); resolved the same way `git rev-parse` would.
- `{ kind: 'local', path }` — `--repo`/`UNITSYNC_REPO` path, as-is, no
  fetch.

"Latest release" resolves to the highest semver `vX.Y.Z` git tag in the
managed clone (no dependency on GitHub Releases being separately
published).

### 3. Interactive picker

Shown as the *first* prompt in both `uct build` and `uct deploy` when
`--ref` is not passed and not in `--ci` mode (same guard pattern already
used for `pickBuildTargets()`/`pickDeployPlan()` in `index.ts`):

```
? Build unitsync-core from:
  › develop (tip) — a1b2c3d "fix: retry flaky upload" (2h ago)
    develop — f9e8d7c "add unit for X" (1d ago)
    develop — c3b2a1f "merge PR #42" (2d ago)
    ... up to 5 most recent develop commits
    v1.4.2 (latest release)
    v1.4.1
    ... up to 5 most recent release tags
    feature/foo
    feature/bar
    ... any other branches in the managed clone
    custom — type a tag, branch, or commit
    local working copy (~/dev/unitsync, as-is)
```

`@clack/prompts` `select` (v0.7.0, confirmed installed) has no native
section-divider option, so grouping is visual only, via each option's
`hint` text (e.g. `(release)`, `(branch)`) — not literal divider rows.
Picking "custom" follows with a `p.text` free-text prompt, reusing the
existing `unwrap()` cancel-handling convention in `wizard.ts`.

If `UNITSYNC_READ_TOKEN` is unset or the fetch fails, the picker still
offers `local working copy` and `develop (tip)`-via-cached-mirror-if-present,
but surfaces a clear warning rather than silently falling back.

### 4. CLI flag

`--ref <value>` on `build`/`deploy`/`migrate` accepts: `develop`, `latest`,
an exact tag, an exact branch name, or a commit sha. In `--ci` mode, the
picker never runs; `--ref` is read directly and defaults to `develop` if
omitted (today's implicit behavior, now explicit and audited rather than
implicit-and-unrecorded).

`--ref` and `--repo` are mutually exclusive (matches the "managed clone vs.
local-as-is" split above); passing both is a parse error.

### 5. Tag scheme

Generalizes the ECR push tag from the hardcoded `develop-<sha>-<unique>` to
encode the ref kind:

| Ref kind | Tag |
|---|---|
| develop | `develop-<sha7>-<unique>` |
| release | `release-<tag>-<sha7>-<unique>` |
| branch/custom | `ref-<slug>-<sha7>-<unique>` |
| local | `local-<sha7>-<unique>` |

`deployTagSha()` in `src/build/docker.ts` (currently a regex anchored on
the literal `develop-` prefix) is generalized to extract the trailing
`<sha7>` regardless of prefix — migration-safety only ever needed the sha,
never the prefix literal itself.

### 6. Audit trail & deploy visibility

The resolved `SourceRef` (kind + human label + sha) is:

- Printed in the deploy confirmation prompt alongside the existing
  digest/tag info.
- Included in the audit log record (`src/audit.ts`) as a new field,
  alongside the existing git SHA.
- Shown in `uct status`/`--json` output where the currently-deployed image
  tag is already surfaced (parse the generalized tag scheme).

No environment restricts which ref kinds are allowed — fully open, per the
approved design decision.

### 7. New failure modes

- `UNITSYNC_READ_TOKEN` missing when the managed clone needs to
  clone/fetch and `--repo`/`UNITSYNC_REPO` was not given → clear error
  naming the env var, not a generic git failure.
- Requested ref not found after fetch → clear error listing what *was*
  found (e.g. "no tag 'v9.9.9'; latest is v1.4.2").
- Managed clone does not exist yet (first-ever run) → clone it as part of
  the first fetch, populating the mirror before failing forward.
- Managed clone exists but is corrupt/unfetchable (e.g. disk issue,
  network failure mid-fetch) → clear error naming the clone path and the
  underlying git error, suggesting deletion of `~/.uct/unitsync-source.git`
  to force a re-clone.

## Testing

- Unit tests for tag scheme generation/parsing (`deployTag`/`deployTagSha`
  generalization) covering all four ref kinds.
- Unit tests for semver-tag "latest release" resolution (ordering edge
  cases: pre-release suffixes, non-semver tags mixed in, empty tag list).
- Unit tests for `SourceRef` resolution against a local fixture bare repo
  (no real network/GitHub dependency in tests).
- Manual verification: real `uct build --ref latest` and
  `uct build --ref develop` against the actual managed clone once
  `UNITSYNC_READ_TOKEN` is available in the dev environment.

## Docs to update

- `README.md` — mention managed clone + `UNITSYNC_READ_TOKEN` + `--ref`.
- `docs/HANDOFF.md` — new env var in the environment/secrets section.
- `docs/agent-workflow.md` — Deploy Safety Reviewer trigger paths already
  cover `src/build/`; no change needed there, but note the new source-ref
  concept in context if referenced.
- `docs/GAP-REGISTER.md` — no new gap; this closes the implicit gap
  identified during design (no ref-selection existed).
- New `docs/HOW-TO-USE.md` — end-to-end operator guide covering build,
  deploy, ref selection, dry-run, rollback, prune, status/doctor — written
  after implementation lands.
