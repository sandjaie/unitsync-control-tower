# UnitSync Control Tower (`uct`)

An interactive CLI to **build, deploy, and operate** the UnitSync backend on AWS
(ECS Fargate + ECR + RDS + CloudWatch). This is the operator cockpit — it owns
the deploy *logic* (the GitHub Actions workflow becomes a thin wrapper over it).

> Separate tool, separate deps. Lives at `~/dev/unitsync-control-tower`.

## Why this exists

- One **correct**, typed implementation of the deploy sequence (AWS SDK v3 — no
  jq field-stripping, no CLI-text parsing, no `run-task` image-override trap).
- A "control tower" view: status, logs, health, doctor — plus build/deploy/rollback.
- Supersedes the interim `scripts/aws-ops.sh` (read-only ops) over time.

## Install

Two ways to run `uct`, depending on whether you're developing this tool or
just using it.

**Local dev clone** (this repo checked out at `~/dev/unitsync-control-tower`):

```bash
cd ~/dev/unitsync-control-tower
npm install
npm run dev             # interactive, runs src/ directly via tsx — no build step
# or, to get a real `uct` binary on your PATH from this checkout:
npm run build && npm link    # then `uct` works anywhere
```

**Pinned release** (install a specific tagged version without cloning): every
release attaches a pre-built `.tgz` to its GitHub Release (this repo is
private, so `gh` uses your existing repo access — no npm account needed):

```bash
gh release download vX.Y.Z --repo sandjaie/unitsync-control-tower -p '*.tgz'
npm install -g ./unitsync-control-tower-*.tgz
uct --version            # confirms what actually installed
rm ./unitsync-control-tower-*.tgz
```

Substitute the actual release tag you want (check `gh release list --repo
sandjaie/unitsync-control-tower` for the latest). **v0.2.0 and v0.2.1 predate
this `.tgz`-asset process and have no tarball attached** — pick v0.2.2 or
later.

Do **not** use `npm install -g github:sandjaie/unitsync-control-tower#vX.Y.Z`
— that install path re-resolves and re-extracts this package's full ~300-file
dependency tree from scratch, in parallel, on every install, which reliably
hits a race in npm's own git-dependency handling for trees this size (fails
with things like `sh: tsc: command not found` or `ENOENT: Cannot cd into
.../node_modules/@smithy/...`, non-deterministically). The packed `.tgz`
approach installs from one pre-resolved archive — the same mechanism as a
normal npm registry install — and does not have this problem.

Requires an AWS SSO session for the target profile:

```bash
aws sso login --profile unitsync-staging-admin
```

## Upgrading

`uct --version` always reports the exact version you're running — check it
before and after upgrading to confirm the new one took.

- **Local dev clone** (`npm run dev` / `npm link`): pull the latest `develop`,
  reinstall deps if `package.json` changed, and rebuild if you're using the
  linked binary:
  ```bash
  cd ~/dev/unitsync-control-tower
  git pull
  npm install
  npm run build          # only needed if you use the linked `uct`, not `npm run dev`
  ```
- **Pinned release** (`.tgz` release-asset install): download and reinstall
  from the new tag's release once it's out:
  ```bash
  gh release download vX.Y.Z --repo sandjaie/unitsync-control-tower -p '*.tgz' --clobber
  npm install -g ./unitsync-control-tower-*.tgz
  uct --version
  rm ./unitsync-control-tower-*.tgz
  ```

Releases are tagged `vX.Y.Z` on `main` on every promotion (see
`docs/agent-workflow.md` § Release Tagging) — watch the repo's tags/releases
for what's newest, or ask whoever owns the release process.

## Usage

```bash
uct                      # interactive wizard (default env: staging)
uct deploy               # build → migrate gate → register → roll → smoke → prune
uct deploy --ci          # same path, noninteractive (for CI wrapper)
uct deploy --ci --allow-contract-migrations # reviewed override for additive-only violations
uct deploy --skip-migrate # backend-only rollout
uct migrate              # build flyway image + run migration gate only
uct build                # prompt for backend images and/or local frontend artifacts
uct build --targets backend,flyway
uct build --targets frontends
uct deploy --dry-run     # read-only preview: repo/sha, preflight, service state — mutates nothing
uct status               # one-shot snapshot (interactive menu opens the LIVE dashboard instead)
uct status --json        # same, machine-readable (doctor supports --json too)
uct logs --since 30      # recent backend CloudWatch logs
uct doctor               # preflight: creds, ECR, service, ALB health-check path, RDS, secret
uct rollback             # revert to the previous task-def revision (--dry-run previews)
uct prune --keep 20      # deregister stale task-def revisions (--dry-run lists candidates)
uct --version            # print the running uct version
uct <action> --env staging --ref develop        # tip of unitsync-core develop
uct <action> --env staging --ref latest         # highest semver release tag
uct <action> --env staging --ref v1.4.2         # exact tag, branch, or commit sha
uct <action> --env staging --repo /path/to/unitsync   # local working copy, as-is (no fetch)
```

`--ref` selects which unitsync-core git ref to build from (`develop`, `latest`,
or an exact tag/branch/sha), fetched via a managed read-only clone
(`~/.uct/unitsync-source.git`, authenticated with `UNITSYNC_READ_TOKEN`).
`--repo` (or `UNITSYNC_REPO`) bypasses this entirely and builds a local path
as-is; `--ref` and `--repo` are mutually exclusive. Omitting both in
interactive mode shows a picker; `--ci` mode defaults to `develop`.

Every deploy/migrate/rollback/prune run that reaches its mutation phase —
including ones that end in a thrown refusal there — appends a JSON audit line
to `~/.uct/audit.log` (`UCT_AUDIT_DIR` overrides); `--ci` also prints it to
stdout. Runs cancelled before mutating (confirm gate, preflight block, build
failure, flag validation) append nothing. (`uct build` pushes are not audited;
the pushed ECR tags are their record.)

## Deploy sequence (the safety gates)

0. **Single-actor guard.** Refuses to start while another rollout is already
   in flight on the service (more than one deployment, or a sole deployment
   still converging).
1. **Migration safety preflight.** Before anything is built, scans candidate
   migration SQL (including uncommitted working-tree changes) for contract/
   destructive statements (`DROP`, `RENAME`, `SET NOT NULL`, etc.) and requires
   an explicit confirmation or `--allow-contract-migrations`.
2. **Build + push** both images to ECR by immutable digest (after verifying the
   resolved `--repo` actually is the app repo).
3. **Secret-reference preflight.** Renders the committed backend task spec and
   verifies every SSM and Secrets Manager `valueFrom` before task placement.
4. **Flyway migrate — hard gate.** Renders and validates a fresh migrate task-def
   revision at the built digest, runs it, **aborts unless exit 0**.
5. **Register** the already-rendered UCT-owned backend task definition. No prior
   revision supplies its shape.
6. **Roll** the service with the deployment **circuit breaker** (auto-rollback on
   the ALB `/healthz` check).
7. **Rollback detection** — if the service settles on a different task-def, the
   breaker reverted it; report failure. If the rollout never verifiably settles
   on the new revision, fail as `rollout-timeout` rather than declaring success.
8. **Smoke** `/healthz` + `/readyz` — and on smoke failure **actively re-point** to
   the previous revision (the breaker only reacts to `/healthz`, so a broken
   `/readyz` needs an explicit revert).
9. **Prune** stale backend + Flyway task-definition revisions, keeping the newest
   20 per family by default (`--keep` overrides; the live revision is never pruned).

## Scope today

- **Implemented:** build/deploy backend + flyway, migration safety preflight, migrate-only, status, logs, doctor, rollback, prune, CI flags.
- **Working (live staging):** read paths (`status`, `logs`, `doctor`) and backend build/deploy behavior have been exercised against staging.
- **Frontends (staging):** `cac` and `platform` deploy end-to-end (build → S3 sync →
  CloudFront `/index.html` invalidation). Docs-site is not provisioned or a supported
  UCT build/deploy target. Production remains unreachable (Phase E).

## Resource registry

All AWS resource names live in `src/config/environments.ts`, sourced from the infra
repo's `dump-staging-outputs.sh --flat`. When infra renames a resource, update there.

`npm run verify:infra-contract` executes that dump and fails if any Terraform output
consumed by UCT differs from the committed staging registry. Without an active AWS SSO
session, save the complete flat dump to a file and run
`npm run verify:infra-contract -- --input <file>`. Before each UnitSync release, run
this gate manually until the UnitSync release workflow handoff has been implemented
and verified in that repository.
