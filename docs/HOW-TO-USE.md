# How to use UnitSync Control Tower

## Local console (primary)

```bash
cd ~/dev/unitsync-control-tower
npm install
npm --prefix web install
aws sso login --profile unitsync-staging-admin
npm run web:dev
```

Open `http://127.0.0.1:3000`.

The console is deliberately bound to localhost and currently supports staging
only. Pages provide the live overview, doctor checks, deployments, CloudWatch
logs, and the committed resource registry.

### Running an operation

1. Open **Build** to select a UnitSync branch or release tag and publish a
   backend/Flyway pair or frontend artifact.
2. Open **Deploy** to select a published pair/artifact, migrate, deploy,
   rollback, or prune.
3. Review the operation description, type `staging` exactly, and launch.
4. Follow the ordered stages and live output in the centered deployment window.
5. Confirm the durable result in the audit table.

Only one web-launched operation may be active at once. If the local server dies,
its unfinished record is reconciled as failed after the process exits.

Build derives the immutable version from UnitSync's own deployment identity and
publishes the backend/Flyway pair together. Backend deploy performs the guarded
sequence from a selected published digest pair: Flyway plan, migration safety
scan, secret preflight, Flyway gate, ECS rollout, convergence verification,
smoke checks, and pruning. Before scanning SQL, Control Tower runs Flyway `info` from the
selected immutable image against staging RDS. Only versioned migrations Flyway
reports as Pending enter the contract review; an already-current schema shows
zero pending migrations. Contract findings pause the run before `migrate`;
review the listed SQL, type `reviewed`, and explicitly relaunch when the
previous backend remains compatible.

Frontend delivery is split intentionally:

- **Build artifact** builds CAC or Platform from the Build page's selected live
  UnitSync branch or release tag and uploads an immutable archive.
- **Deploy selected** deploys an explicitly selected archive to the app's
  staging S3 bucket and invalidates CloudFront `/index.html`.

## Fallback CLI

Run the interactive CLI from the checkout:

```bash
npm run dev
```

Or build/link the `uct` executable:

```bash
npm run build
npm link
uct --version
```

Common one-shot commands:

```bash
uct build --env staging --ref latest --targets backend,flyway
uct deploy --env staging --ref develop
uct deploy --env staging --ref v1.4.2 --dry-run
uct migrate --env staging --ref develop
uct status --env staging --json
uct logs --env staging --since 30
uct doctor --env staging --json
uct rollback --env staging
uct prune --env staging --keep 20
```

### Choosing CLI source

| Desired source | Flag |
|---|---|
| Tip of develop | `--ref develop` |
| Newest semver release | `--ref latest` |
| Tag, branch, or SHA | `--ref <value>` |
| Exact local checkout | `--repo ~/dev/unitsync` |

Managed refs require `UNITSYNC_READ_TOKEN`. `--ref` and `--repo` are mutually
exclusive; non-interactive usage defaults to `develop` when neither is supplied.
The web Build page lists live GitHub branches and semver release tags; the Deploy
page lets operators select only immutable published builds and artifacts.

## Local data

- Managed source clone: `~/.uct/unitsync-source.git`
- Materialized worktrees: `~/.uct/worktrees/<sha>`
- Shared audit: `~/.uct/audit.log`
- Web operation records/logs: `~/.uct/web-runs`

`UCT_HOME` relocates managed source and web run data. `UCT_AUDIT_DIR` relocates
the audit directory.

## Troubleshooting

- Expired credentials: run `aws sso login --profile unitsync-staging-admin`.
- Missing source token: export `UNITSYNC_READ_TOKEN` or use CLI `--repo`.
- Unknown ref: verify the tag/branch/SHA or use `develop`.
- App-repo identity failure: the selected source predates required build files.
- General AWS issue: open **Doctor** or run `uct doctor --env staging`.
- Stale-looking page: use the page refresh control; live reads are server-side.

Do not expose the local console on a network interface. Remote operation needs
an authentication and authorization design first.
