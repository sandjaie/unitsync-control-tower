# Overview page improvements — design

**Date:** 2026-07-12
**Status:** Implemented (feature/overview-page-improvements)
**Branch target:** `feature/overview-page-improvements` → `develop`

## Problem

The Overview is the operator’s first look at staging, but several signals are
easy to miss or easy to misread:

- Live versions for backend, CAC, and Platform are scattered; there is no single
  glanceable identity strip.
- Digests dominate headlines while version tags and short commits are demoted;
  the ECS runtime block repeats the same digest and repo under Deployed image
  and again under each task’s Running image when already converged.
- The same digest is repeated when tasks already match the deployed image.
- Snapshot age is a tiny absolute timestamp, so stale data looks current.
- Metric cards summarize state but are not entry points to detail pages.
- Probe failures show a count, not which path failed.
- Status is binary green/amber with color-only dots — no red failure tier and
  weak accessibility.
- Small polish bugs: `Cac` casing, duplicated audit commit fields, hard-to-read
  micro labels, no click-to-copy on long identifiers.

Backend↔frontend version drift is **intentional** (independent deploys from a
monorepo). It must not be framed as unhealthy.

## Goals

- Make Overview the place you start: cards route to the right detail page.
- Show Backend / CAC / Platform live versions in one card at a glance.
- Lead with human-readable identity; digests are secondary / mismatch-only.
- Make snapshot freshness obvious; auto-refresh without fighting in-flight work.
- Use a three-tier severity language (healthy / degraded / failed).
- Name failing probe paths; fix casing, duplicate audit facts, copy, and label
  legibility.

## Non-goals

- Adding `/health` to smoke probes (keep `/healthz` + `/readyz` only).
- Treating backend↔frontend version mismatch as a failure or amber alarm.
- Redesigning Doctor, Deploy, History, or Resources beyond shared status-tone
  support and Overview deep links.
- Changing AWS status snapshot fields except as needed to support display
  (e.g. deriving short SHA from a deploy tag client-side).

## Decisions

| Topic | Choice | Rationale |
|-------|--------|-----------|
| Metric row | ECS · HTTP probes · Versions · Latest operation | Operations-forward; kills digest-led “Live revision”; Postgres demoted from hero row |
| Versions vs drift alarm | Informational Versions card only | Independent FE/BE deploys are normal |
| Version strip placement | Versions **is** the third metric card (no separate header strip) | One identity surface, less chrome |
| Card links | ECS → `/resources`; Probes → `/health`; Versions → `/deploy`; Latest op → `/history` | Next place you’d look for that concern |
| `/deployments` | Ignore (redirects to `/deploy`) | Legacy alias only |
| Probes | Keep `/healthz` + `/readyz`; list failing path(s) in card detail | Matches current smoke; truthful to what we check |
| Postgres | Not a top metric; remains in lower detail/config | Low-signal “available” in the hero row |
| Freshness | Relative age beside Refresh; amber ≥ 5 min | Stale data must not look live |
| Auto-refresh | 60s; pause when tab hidden or any local op is running | Option C from design discussion |
| Severity | `ok` / `warn` / `fail` on shared StatusBadge + metric indicators | Color + shape + text |
| Identity headline | Tag + short commit first; digest secondary | Human-readable first |
| Per-task digest | “matches deployed image” when converged; raw digest only on mismatch | Cut noise |
| Missing image SHA | Derive via `deployTagSha(tag)` when tag encodes commit | Stop showing `—` for known data |
| ECS runtime layout | One digest owner (Deployed image); tag headline; converged tasks drop Running-image panel | Screenshot showed digest + repo repeated three times when healthy |
| Deployed image primary line | Version tag + short commit; long ECR repo muted/secondary or tooltip | Operators read the tag, not the registry path |
| Audit facts | Single **Release** row (`sourceRefLabel` else short `gitSha`) | Collapse duplicate Source/Commit |
| CAC label | `CAC` (not `Cac` / capitalize) | Correct acronym |
| Copy | Click-to-copy on digests, ARNs/names, endpoints, version strings | Strings exist to paste |

## Architecture

```text
Overview (/)
  OverviewHeader
    title + RefreshButton
    SnapshotAge (relative; amber when stale)
    OverviewAutoRefresh (60s; pause hidden / op running)
  OverviewMetrics
    MetricCard → /resources   (ECS)
    MetricCard → /health      (probes + failing paths)
    MetricCard → /deploy      (Backend / CAC / Platform versions)
    MetricCard → /history     (latest audit action + outcome)
  OverviewEcsRuntime
    DeployedImage (tag+sha headline; one digest; muted repo)
    Task cards (compact meta; matches deployed image | mismatch digest only)
  OverviewServiceConfig / OverviewFrontends / OverviewLatestOperation
    polish: CAC casing, Release fact, copy affordances, label sizes
```

### Data notes

- Status snapshot already provides `image.{tag,sha,digest,ref}`,
  `frontends[].{key,version}`, `health.results[]`, `service`, `tasks`,
  `fetchedAt`, and latest audit via `loadOverview()`.
- Short commit derivation reuses backend `deployTagSha` semantics (same regex
  as `backend/src/build/docker.ts`); prefer importing/sharing a pure helper
  rather than duplicating the pattern in the web layer.
- In-flight pause uses the existing operations list/hook (`running` runs under
  `~/.uct/web-runs`), not AWS deployment state.
- `/health` Doctor page remains the probes card destination even though Doctor
  is broader than HTTP probes.

### Severity mapping

| Signal | ok | warn | fail |
|--------|----|------|------|
| ECS | running == desired, healthy/complete rollout | pending / incomplete capacity or rollout | failed or stuck rollout |
| Probes | all results ok | (unused — partial isn’t soft) | any probe not ok |
| Versions | informational (neutral/`ok` chrome without alarm) | never from mismatch alone | never from mismatch alone |
| Latest operation | `ok: true` | — | `ok: false` |
| Snapshot age | &lt; 5 min | ≥ 5 min | — |
| Task image | digest matches deployed | any task digest differs | — |

## UI sketch

**Header**

```text
Live operations
Control overview
[ Updated 53 min ago ]  [ Refresh ]
         ^ amber if ≥ 5 min
```

**Metric cards**

```text
┌─────────────┐ ┌─────────────┐ ┌──────────────────┐ ┌─────────────────┐
│ ECS service │ │ HTTP probes │ │ Versions         │ │ Latest operation│
│ 1/1         │ │ 2/2         │ │ Backend  …tag    │ │ deploy          │
│ completed   │ │ All healthy │ │ CAC      …stamp  │ │ Succeeded · 2h  │
│ →/resources │ │ or /readyz  │ │ Platform …stamp  │ │ →/history       │
└─────────────┘ └─────────────┘ └──────────────────┘ └─────────────────┘
```

**ECS runtime (Deployed image + tasks)**

```text
ECS runtime                                    ACTIVE

┌ Deployed image ──────────────── Tasks match ─┐
│ 0.15.0-develop.g705051c · 705051c            │  ← tag + short commit
│ digest sha256:af0d…0626  [copy]              │  ← sole digest on the page when converged
│ repo …-backend-api-reg-01 (muted)            │
└──────────────────────────────────────────────┘

Desired capacity     1 running · 0 pending
████████████████████

┌ Task b80c8297… ────────────────── HEALTHY ───┐
│ task def …:12                                │
│ FARGATE · ap-south-1b · 0.5 vCPU · 1 GiB     │
│ Started 09:48 PM · RUNNING                   │
│ Image: matches deployed image                │  ← no second digest/repo
└──────────────────────────────────────────────┘
```

Rules:

1. **One digest owner** — only Deployed image prints the digest (truncated + copy).
2. **Headline is the tag** — version tag + short commit (derive commit from tag when `sha` is null). Long ECR repository path is muted secondary text or tooltip, not the hero line.
3. **Converged tasks** — replace the “Running image” mini-panel with one line: **matches deployed image**.
4. **Diverged tasks only** — show that task’s digest (+ copy) and warn tone; omit repeating the full repo string when the repository is unchanged.
5. **Task chrome** — keep short task id + health badge; fold placement / resources / started into a compact meta row.

## Error / empty states

- AWS unavailable: keep existing SSO alert; cards show `—` / muted detail.
- No frontends / not stamped: `Not stamped` muted text in Versions card.
- No audits: Latest operation value `—`, detail “No operations yet”.
- Auto-refresh errors: do not toast-spam; next successful refresh clears stale
  age when `fetchedAt` updates.

## Testing

- Unit: relative age / staleness threshold (≥ 5 min → warn).
- Unit: `deployTagSha` (or shared helper) fills short commit when `sha` null.
- Unit: failing probe paths listed from `health.results`.
- Unit: task digest display — converged vs mismatch.
- Unit: severity mapping for ECS / probes / latest audit.
- Manual: Overview auto-refresh pauses when a deploy run is active and when
  the tab is hidden; resumes when idle and visible.
- Manual: each metric card navigates to the agreed route.
- Manual: copy control places full digest/version on clipboard.

## Docs

- No route table change required (Overview already documented).
- Optional one-line note in `docs/HANDOFF.md` / README only if Overview
  behavior summary is listed there; otherwise skip doc churn.

## Open questions

None for v1 — resolved in design discussion (Approach 3 cards; link set A;
probes stay `/healthz`+`/readyz`; freshness option C; no drift alarm).
