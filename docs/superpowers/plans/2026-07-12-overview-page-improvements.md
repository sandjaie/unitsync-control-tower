# Overview Page Improvements Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make Overview the operator start page: glanceable versions, human-first identity, three-tier severity, freshness with smart auto-refresh, linked metric cards, and a non-repetitive ECS runtime block.

**Architecture:** Keep `loadOverview()` / status snapshot as the data source. Add pure helpers under `web/src/lib/` (tested from `tests/`). Upgrade shared `StatusBadge` to `tone: ok|warn|fail`. Overview components consume helpers for metrics, age, identity, and digests; a small client island handles relative age + auto-refresh (pause when tab hidden or a local operation is running).

**Tech Stack:** Next.js App Router (`web/`), existing shadcn/ui, Lucide, Node test runner (`tests/*.test.ts`), backend `deployTagSha` via `dist/backend` or mirrored pure helper in web lib.

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-12-overview-page-improvements-design.md`
- Backend↔frontend version mismatch is **not** a failure/warn tone
- Probes remain `/healthz` + `/readyz` only (no new `/health` probe)
- Card links: ECS→`/resources`, Probes→`/health`, Versions→`/deploy`, Latest op→`/history`
- Stale threshold: ≥ 5 minutes → warn; auto-refresh every 60s; pause when `document.hidden` or any operation `status === "running"`
- One digest owner when converged: Deployed image only; tasks say “matches deployed image”
- CAC label is `CAC` (not capitalize())
- Source file headers with `File:` / `Purpose:` / `Consumers:` / `Feature:`
- Prefer `.js` suffixes in relative imports; no secrets; no AWS mutations

## File map

| File | Responsibility |
|------|----------------|
| `web/src/lib/overview-format.ts` | Formatting: relative age, short commit, digest truncation, frontend label |
| `web/src/lib/overview-status.ts` | Pure severity + metric/task display derivations |
| `tests/overview-format.test.ts` | Age / sha / label tests |
| `tests/overview-status.test.ts` | Severity, probes, convergence display |
| `web/src/components/status-badge.tsx` | `tone: "ok" \| "warn" \| "fail"` (+ `ok` bool backward compat) |
| `web/src/components/copy-value.tsx` | Click-to-copy control for identifiers |
| `web/src/components/overview/metric-card.tsx` | Linked card + tone indicator |
| `web/src/components/overview/overview-metrics.tsx` | Four cards: ECS, probes, versions, latest op |
| `web/src/components/overview/overview-header.tsx` | Age + refresh controls |
| `web/src/components/overview/overview-auto-refresh.tsx` | Client: 60s refresh with pause rules |
| `web/src/components/overview/overview-ecs-runtime.tsx` | Tag-first deployed image; compact tasks |
| `web/src/components/overview/overview-frontends.tsx` | CAC casing + copy |
| `web/src/components/overview/overview-latest-operation.tsx` | Single Release fact |
| `web/src/components/overview/overview-dashboard.tsx` | Wire header/metrics; drop footer timestamp |
| `web/src/components/overview/overview-service-config.tsx` | Copy on long ids; label size polish |

---

### Task 1: Pure helpers + unit tests

**Files:**
- Modify: `web/src/lib/overview-format.ts`
- Create: `web/src/lib/overview-status.ts`
- Create: `tests/overview-format.test.ts`
- Create: `tests/overview-status.test.ts`

**Interfaces:**
- Produces:
  - `STALE_AFTER_MS = 5 * 60 * 1000`
  - `formatRelativeAge(iso: string, nowMs?: number): string` (e.g. `"53 min ago"`, `"just now"`)
  - `snapshotAgeTone(iso: string \| null \| undefined, nowMs?: number): "ok" \| "warn"`
  - `shortCommit(shaOrTag?: string \| null): string` — prefer raw sha slice; else `deployTagSha` semantics
  - `frontendAppLabel(key: string): string` — `cac` → `CAC`, else title-case word
  - `type StatusTone = "ok" \| "warn" \| "fail"`
  - `ecsServiceTone(service): StatusTone`
  - `probesTone(health): StatusTone`
  - `failingProbePaths(results): string[]`
  - `latestOperationTone(ok: boolean \| undefined): StatusTone`
  - `taskMatchesDeployed(taskDigest, deployedDigest): boolean`
  - `imageShortCommit(image: { sha?: string \| null; tag?: string \| null } \| null): string`

- [ ] **Step 1:** Write failing tests covering relative age / stale threshold, shortCommit from tag, frontendAppLabel, ecs/probes tones, failing paths, task match helper

- [ ] **Step 2:** Run `node --import tsx --test tests/overview-format.test.ts tests/overview-status.test.ts` → expect FAIL

- [ ] **Step 3:** Implement helpers. For commit-from-tag, either import `deployTagSha` from `../../../dist/backend/src/build/docker.js` in the web helper, or copy the exact `DEPLOY_TAG` regex + function into `overview-format.ts` with a comment pointing at the backend source — prefer import from dist if the web package already resolves it (see `control-tower.ts` pattern).

- [ ] **Step 4:** Tests green

- [ ] **Step 5:** Commit `test: add overview format and status helpers`

---

### Task 2: StatusBadge tone + CopyValue

**Files:**
- Modify: `web/src/components/status-badge.tsx`
- Create: `web/src/components/copy-value.tsx`

**Interfaces:**
- `StatusBadge({ tone?, ok?, children, className? })` — if `tone` set use it; else `ok === false` → `warn` (preserve today’s amber-for-false callers until call sites migrate); Overview call sites pass explicit `tone` including `fail`
- Visual: ok=green circle, warn=amber diamond/square, fail=red circle with distinct mark; include `aria-label` from tone
- `CopyValue({ value, display?, className? })` — button copies `value`, shows truncated `display ?? value`, brief “Copied” via local state (~1.5s)

- [ ] **Step 1:** Implement `StatusBadge` tones; keep existing `ok` callers compiling
- [ ] **Step 2:** Implement `CopyValue`
- [ ] **Step 3:** `npm --prefix web run typecheck` (or `npm run web:verify` if fast enough) passes
- [ ] **Step 4:** Commit `feat(web): add status tones and copy-value control`

---

### Task 3: Metric cards + metrics row

**Files:**
- Modify: `web/src/components/overview/metric-card.tsx`
- Modify: `web/src/components/overview/overview-metrics.tsx`

**Interfaces:**
- `MetricCard` accepts `href`, `tone: StatusTone`, `detail` (string | ReactNode), optional custom `value` node for Versions multi-line
- Cards:
  1. ECS → `/resources` — value `running/desired`, detail rollout, tone from `ecsServiceTone`
  2. Probes → `/health` — value `healthy/total`, detail all healthy or failing paths joined, tone from `probesTone` (`fail` when any down)
  3. Versions → `/deploy` — three lines Backend / CAC / Platform with `CopyValue` on stamps; tone always `ok` (informational)
  4. Latest operation → `/history` — needs `latestAudit` prop threaded from dashboard; action + succeeded/failed + relative age; tone from `latestOperationTone`

- [ ] **Step 1:** Update `MetricCard` to Link wrapper + tone indicator (shape+color+sr-only text)
- [ ] **Step 2:** Rewrite `OverviewMetrics` for four cards; extend props with `latestAudit`
- [ ] **Step 3:** Typecheck / lint clean for these files
- [ ] **Step 4:** Commit `feat(web): overview metric cards as linked entry points`

---

### Task 4: Header freshness + auto-refresh

**Files:**
- Modify: `web/src/components/overview/overview-header.tsx`
- Create: `web/src/components/overview/overview-auto-refresh.tsx`
- Modify: `web/src/components/overview/overview-dashboard.tsx` (pass `fetchedAt`; remove footer snapshot line)

**Interfaces:**
- Header shows `Updated {formatRelativeAge(fetchedAt)}` next to Refresh; class warn when `snapshotAgeTone === "warn"`
- `OverviewAutoRefresh`: client component, `useEffect` interval 60s calling `router.refresh()`; skip tick if `document.hidden`; poll `/api/operations` (or lightweight fetch of runs) / reuse pattern from `useOperations` — simplest: fetch `GET /api/operations` each tick and skip refresh when any run `status === "running"`; also listen `visibilitychange`
- Region can stay in header subtitle or drop with footer — prefer small muted region next to age if useful, else omit

- [ ] **Step 1:** Client-ize age display (needs `Date.now()`); keep RefreshButton
- [ ] **Step 2:** Add auto-refresh island with pause rules
- [ ] **Step 3:** Remove bottom `Snapshot …` paragraph from dashboard
- [ ] **Step 4:** Commit `feat(web): overview snapshot age and auto-refresh`

---

### Task 5: ECS runtime redesign

**Files:**
- Modify: `web/src/components/overview/overview-ecs-runtime.tsx`

**Interfaces:**
- Deployed image headline: `tag · shortCommit` (via `imageShortCommit`); muted repo via `imageRepository(ref)`; digest once with `CopyValue`; `StatusBadge tone` for convergence
- Task card: short id + health tone; compact meta row (placement · resources · started · lastStatus); if digest matches deployed → “matches deployed image”; else show mismatch digest + `CopyValue` + warn
- Bump micro labels to `text-xs` (12px)

- [ ] **Step 1:** Implement DeployedImage per spec sketch
- [ ] **Step 2:** Implement RuntimeTaskCard without repeated digest when matched
- [ ] **Step 3:** Commit `feat(web): declutter overview ECS runtime identity`

---

### Task 6: Frontends, latest op, service config polish

**Files:**
- Modify: `web/src/components/overview/overview-frontends.tsx`
- Modify: `web/src/components/overview/overview-latest-operation.tsx`
- Modify: `web/src/components/overview/overview-service-config.tsx` (and `ecs-fact.tsx` if copy belongs there)
- Modify: `web/src/components/overview/overview-dashboard.tsx` (thread `latestAudit` into metrics)

**Interfaces:**
- Frontends: `frontendAppLabel(key)`; copy on version stamp; StatusBadge tones where errors exist (`fail` on `frontend.error`)
- Latest op: one **Release** fact = `sourceRefLabel ?? gitSha?.slice(0,7) ?? "—"`; tone fail when `!ok`
- Service config: `CopyValue` on cluster/service/image refs; optional tone on circuit breaker

- [ ] **Step 1:** Apply polish changes
- [ ] **Step 2:** Ensure dashboard wires metrics + header + auto-refresh
- [ ] **Step 3:** Commit `feat(web): overview polish for frontends audit and config`

---

### Task 7: Verify

- [ ] **Step 1:** `npm test` (includes new overview tests)
- [ ] **Step 2:** `npm run web:verify` (or full `npm run verify` before PR)
- [ ] **Step 3:** Fix any fallout from StatusBadge signature at other call sites
- [ ] **Step 4:** Ready for PR vs `develop`

## Spec coverage checklist

| Spec item | Task |
|-----------|------|
| Versions card (no drift alarm) | 3 |
| Card deep links | 3 |
| Failing probe paths | 1 + 3 |
| Three-tier severity | 1 + 2 + call sites |
| Relative age + amber ≥5m | 1 + 4 |
| Auto-refresh pause rules | 4 |
| Tag-first identity + derive sha | 1 + 5 |
| One digest / matches deployed | 1 + 5 |
| CAC casing | 1 + 6 |
| Collapse audit Source/Commit | 6 |
| Copy affordance | 2 + 5 + 6 |
| Label legibility | 5 + 6 |
| Drop footer snapshot | 4 |
