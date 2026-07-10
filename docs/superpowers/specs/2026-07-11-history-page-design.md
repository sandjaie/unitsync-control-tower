# Unified History page — design

**Date:** 2026-07-11
**Status:** Draft for review
**Branch target:** `feature/history-page` → `develop`

## Problem

Build and Deploy each carry their own retrospective UI in different shapes:

- `/build` shows **Operation runs** — a list of local web runs that mixes
  build *and* deploy actions, plus live log/output for the selected run.
- `/deploy` shows **Deployment history** — a filterable 30-day table from the
  durable audit log (`~/.uct/audit.log`).

Operators looking for “what happened” have to know which page owns which
history. Build’s run list is also the wrong place for long-term lookup once a
dedicated history surface exists, and its title is misleading when deploy runs
appear there.

## Goals

- One Delivery nav destination for retrospective history: `/history`.
- Two tabs: **Build history** and **Deploy history**.
- `/build` keeps only the **latest build** outcome (running or last finished)
  for in-place monitoring after “Start build”.
- `/deploy` drops the large history card; live deploy monitoring stays in the
  existing deploy dialog.
- Web console is the primary surface; CLI build history is out of scope.

## Non-goals

- Recording builds into `~/.uct/audit.log` (builds stay in `~/.uct/web-runs`).
- CLI parity for build history.
- Merging build and deploy into a single mixed timeline.
- Pagination (30-day deploy window + filters; build runs already capped by the
  existing web-runs list limit unless we raise it for the History tab only).
- Changing deploy/migrate/rollback/prune audit semantics.

## Decisions

| Topic | Choice | Rationale |
|-------|--------|-----------|
| Route | `/history` under Delivery nav | Clear lookup destination next to Build/Deploy |
| Tabs | Build history \| Deploy history | Matches operator mental model; different data sources |
| Build history source | `~/.uct/web-runs` filtered to `build`, `build-cac`, `build-platform` | Already durable across console restarts; no audit schema change |
| Deploy history source | Existing audit loader (`sinceDays: 30`, max rows) | Already implemented with column filters |
| Build page monitor | Rename to **Latest build**; show only newest build* run | Declutter; history lives on `/history` |
| Deploy page | Remove `DeployHistory` card | Avoid duplicate surfaces |
| CLI builds | Not shown | User: web console is the main app |

## Architecture

```text
/history
  ├─ Tab: Build history
  │    listOperationRuns() → filter build* → table + filters + log/detail
  └─ Tab: Deploy history
       loadAudits({ sinceDays: 30, limit: 200 }) → existing DeployHistory UI

/build
  BuildLauncher
    └─ Latest build panel (single run: newest build* from useOperations)

/deploy
  DeployLauncher (catalog + deploy dialog only)
```

### Data notes

- **Build runs** are process-local web operation records under
  `~/.uct/web-runs` (JSON + `.log`). They already survive Next restarts.
- **Deploy audits** remain append-only in `~/.uct/audit.log` and include CLI
  and web mutations (deploy/migrate/rollback/prune/frontend deploys).
- Filtering build* on the Build page and History tab must use the same
  predicate (e.g. `action === "build" \|\| action.startsWith("build-")`).

## UI sketch

**History**

- Page header: “History” / short subtitle.
- Tabs: Build history | Deploy history (default: Build history, or last-used
  via simple client state — default Build is fine for v1).
- Build tab: table or list of build runs (when, action, source/version, status)
  with column filters; selecting a row shows log/outputs (reuse patterns from
  today’s OperationRunMonitor detail pane).
- Deploy tab: reuse `DeployHistory` as-is (moved from `/deploy`).

**Build**

- After the three build action cards: a single **Latest build** card.
- Empty state: “No builds yet.”
- While running: status + streaming log (same polling as today).
- When finished: status, outputs receipt, log — no sibling run list.

**Nav**

```text
Delivery
  Build
  Deploy
  History   ← new
  Resources
```

## Error / empty states

- Build history empty: “No web builds yet. Start one from Build.”
- Deploy history empty: keep current 30-day empty copy.
- Latest build with only deploy runs in the store: treat as empty for Latest
  build (do not show a deploy as the latest build).

## Testing

- Unit: `isBuildAction(action)` (or shared helper) — true for build / build-cac /
  build-platform; false for deploy*.
- Unit: “latest build” selection from a mixed run list.
- Manual: start a build → Latest build updates; History → Build tab lists it;
  deploy still appears only under Deploy history / deploy dialog, not Latest build.

## Docs

- Update `docs/README.md` routes table: add `/history`; note Deploy no longer
  hosts the audit table; Build hosts Latest build only.

## Open questions

None for v1 — resolved in design discussion (web-only builds; Latest build only
on `/build`; two-tab History).
