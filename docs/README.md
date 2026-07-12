# UnitSync Control Tower — developer guide

## Product model

UnitSync Control Tower is now a full-stack local operator application:

- `web/` is the primary console.
- `backend/src/` is the single implementation of control-plane behavior.
- `cli/src/` is the fallback operator interface.

The browser and CLI are adapters around shared backend behavior. UI code must
not copy AWS calls, deploy ordering, migration policy, or audit behavior. New
operations belong in the backend first and are then exposed through one or both
interfaces.

## Architecture

```text
unitsync-control-tower/
├── backend/src/
│   ├── control-tower.ts       web-facing application facade
│   ├── reporter.ts            UI-neutral operation event contract
│   ├── audit.ts               shared JSONL mutation audit
│   ├── config/                environment and infra contract registry
│   ├── aws/                   typed AWS SDK wrappers
│   ├── build/                 source refs, Docker, frontend artifacts
│   └── commands/              deploy/build/status/doctor/log orchestration
├── cli/src/
│   ├── index.ts               `uct` entry and command dispatch
│   ├── cli/                   argument parsing
│   ├── commands/              CLI-only presentation/interactive adapters
│   └── ui/                    Clack/Ink terminal interface
├── web/
│   └── src/
│       ├── app/               Next.js App Router pages and operation APIs
│       ├── components/        responsive shadcn operator UI
│       ├── hooks/             client operation polling and launch helpers
│       └── lib/               server-only reads/run manager + shared stage/audit helpers
├── tests/                     backend, CLI, and web regression suite
└── scripts/                   repository and release guardrails
                               (`scripts/analysis/` — optional AST code-health
                               report; regenerate with `npm run analyze:code-health`,
                               snapshot at `docs/reports/code-health-analysis.html`)
```

The Next.js build first compiles `backend/src` to `dist/backend`; server-only
web modules (`control-tower`, and the public `operation-runs` entry that wraps
`operation-run-manager`) import that compiled ESM.
Browser-safe helpers such as `deploy-stages` and `stage-labels` stay free of
`server-only` so client components can import them.

## Request and operation flow

```text
browser
  → same-origin Next.js route
  → local run manager (~/.uct/web-runs)
  → ControlTowerBackend
  → account guard + shared command orchestration
  → typed AWS wrappers / Docker / npm
  → shared audit (~/.uct/audit.log)
```

Reads are mostly server-rendered against staging. Build and Deploy load their
live catalogs after paint from `/api/sources` and `/api/deploy-catalog`, and
the Doctor page streams preflight results from `/api/doctor`. Mutations are
started through the operation API and continue in the local Next.js process
while the browser polls run metadata and logs. Successful builds persist their
exact ECR image refs or frontend artifact keys in that metadata so the run view
can render a build receipt without parsing log text. A dead prior process is
detected and its unfinished run is marked failed instead of permanently blocking
later work.
A run whose Next.js process stays alive but stops heartbeating is also marked
failed after a short TTL, and the operator can explicitly mark a stuck run
failed from the deployment monitor.
Deployment actions open a centered stage monitor over the catalog. Genuine
contract-migration findings stop before Flyway and are persisted as a structured
review request; the operator can inspect the complete log and explicitly
relaunch the same immutable release after typing `reviewed`.
The candidate set comes from `flyway info -outputType=json` executed by the
selected Flyway image against staging RDS. UCT scans only Flyway-Pending
versioned migrations, not files inferred from the live backend Git commit.

## Web routes

| Route | Purpose |
|---|---|
| `/` | Live ECS, probes, versions, latest operation; RDS in service config |
| `/health` | Doctor/preflight checks (NDJSON live stream) |
| `/build` | Select a live UnitSync branch or release tag, publish immutable artifacts, and monitor the latest build |
| `/deploy` | Search, select, and deploy the complete live ECR backend/Flyway or per-app S3 artifact catalogs; source is never rebuilt |
| `/history` | Build and deploy history (web build runs + 30-day deploy audits) |
| `/deployments` | Compatibility redirect to `/deploy` |
| `/logs` | Recent backend CloudWatch logs |
| `/resources` | Non-secret committed environment identifiers |
| `/api/doctor` | Same-origin NDJSON stream of Doctor preflight checks |
| `/api/operations` | Same-origin operation launch, run listing, and abandon |
| `/api/operations/[id]` | Run log (full log for contract-migration review) |
| `/api/sources` | Live UnitSync branch/tag catalog for Build (credentials stay server-side) |
| `/api/deploy-catalog` | Live ECR + S3 deploy catalogs for Deploy (credentials stay server-side) |

## Safety boundaries

- The local console binds to `127.0.0.1` and exposes only staging.
- Every mutation requires an exact `staging` confirmation.
- The configured AWS profile is pinned; ambient credentials are not a fallback.
- Resource names exist only in `backend/src/config/environments.ts`.
- Web and CLI contract-migration exceptions both require explicit operator
  review; neither bypasses the scan or changes the forward-only DB policy.
- Backend and Flyway deployments use immutable image digests.
- Build derives the canonical version by invoking UnitSync's own
  `scripts/deployment-identity.mjs`; Control Tower does not reimplement it.
- Secrets are never rendered in the UI or persisted in run metadata.
- Production remains unreachable until its environment is deliberately added.

## Local development

```bash
npm install
npm --prefix web install
aws sso login --profile unitsync-staging-admin
npm run web:dev
```

The web dev script builds the backend before starting Next.js. After changing
shared backend code, restart the dev server so the compiled backend is fresh.

Verification (merge gate — see Local Sanity Gates in `docs/agent-workflow.md`):

```bash
npm run verify
pre-commit run --all-files
```

`npm run verify` already includes `web:verify`. `npm test` alone is not enough to merge.
Do not use a browser interaction that launches a mutation merely to test the UI.
Opening and cancelling the confirmation dialog is sufficient for visual checks.

## Working conventions

- Keep shared behavior UI-neutral and under `backend/src`.
- Keep terminal-only prompts/rendering under `cli/src`.
- Keep Next.js server access in server-only modules; client components call
  local routes and never import the backend.
- Keep source headers on backend and CLI TypeScript files.
- Record any discovered but unfixed gap in `docs/GAP-REGISTER.md`.
- Follow `docs/agent-workflow.md` before branches, commits, PRs, or merges.

For exact deploy-stage and failure semantics, read `docs/deploy-sequence.md`.
