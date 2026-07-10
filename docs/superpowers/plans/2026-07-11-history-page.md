# Unified History Page Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add `/history` with Build and Deploy tabs; slim `/build` to a Latest build panel; remove deploy audit history from `/deploy`.

**Architecture:** Shared `isBuildAction` / `latestBuildRun` helpers select build* web-runs. History page tabs reuse `DeployHistory` for audits and a new build-history client for `~/.uct/web-runs`. Build page keeps live polling via `useOperations` but shows only the newest build* run.

**Tech Stack:** Next.js App Router (`web/`), existing `useOperations` + audit loaders, shadcn Tabs, Node test runner (`tests/`).

## Global Constraints

- Spec: `docs/superpowers/specs/2026-07-11-history-page-design.md`.
- Build history source: `~/.uct/web-runs` filtered to `build` | `build-cac` | `build-platform` only.
- Deploy history source: existing `loadAudits({ sinceDays: 30, limit: 200 })` + `DeployHistory`.
- No new audit records for builds; no CLI build history.
- Do not put a run list back on `/build` — Latest build only.
- Keep deploy dialog live monitoring on `/deploy`.
- Merge gate: `npm run verify` before PR merge (not `npm test` alone).
- Branch: `feature/history-page` (design commit already present).

## File map

| File | Responsibility |
|------|----------------|
| `web/src/lib/build-actions.ts` | `isBuildAction`, `latestBuildRun`, `filterBuildRuns` |
| `tests/build-actions.test.ts` | Unit coverage for helpers |
| `web/src/components/ui/tabs.tsx` | shadcn Tabs (add via CLI) |
| `web/src/components/latest-build.tsx` | Single-run Latest build panel for `/build` |
| `web/src/components/build-history.tsx` | Filterable build-run list + detail for History tab |
| `web/src/components/history-tabs.tsx` | Client tabs shell: Build \| Deploy |
| `web/src/app/history/page.tsx` | History page shell; loads audits for Deploy tab |
| `web/src/components/build-launcher.tsx` | Swap OperationRunMonitor → LatestBuild |
| `web/src/components/operation-run-monitor.tsx` | Delete if unused after swap, or leave only if still imported |
| `web/src/app/deploy/page.tsx` | Remove DeployHistory |
| `web/src/components/app-shell.tsx` | Nav item History |
| `web/src/lib/operation-run-manager.ts` | Optionally raise `listOperationRuns` default used by API to 50 |
| `docs/README.md` | Routes table + flow notes |

---

### Task 1: Build-action helpers (TDD)

**Files:**
- Create: `web/src/lib/build-actions.ts`
- Create: `tests/build-actions.test.ts`

**Interfaces:**
- Produces:
  - `isBuildAction(action: string): boolean`
  - `filterBuildRuns<T extends { action: string }>(runs: readonly T[]): T[]`
  - `latestBuildRun<T extends { action: string }>(runs: readonly T[]): T | null`
- Consumes: none (pure)

- [ ] **Step 1: Write failing tests**

```ts
/**
 * File: tests/build-actions.test.ts
 * Purpose: Cover build-action predicates and latest-build selection.
 * Consumers: npm test
 * Feature: UnitSync control tower history page.
 */
import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filterBuildRuns, isBuildAction, latestBuildRun } from "../web/src/lib/build-actions.js";

describe("isBuildAction", () => {
  it("accepts backend and frontend build actions", () => {
    assert.equal(isBuildAction("build"), true);
    assert.equal(isBuildAction("build-cac"), true);
    assert.equal(isBuildAction("build-platform"), true);
  });
  it("rejects deploy and maintenance actions", () => {
    assert.equal(isBuildAction("deploy"), false);
    assert.equal(isBuildAction("deploy-cac"), false);
    assert.equal(isBuildAction("migrate"), false);
    assert.equal(isBuildAction("rollback"), false);
  });
});

describe("latestBuildRun", () => {
  it("returns the first build* run in newest-first order and ignores deploys", () => {
    const runs = [
      { action: "deploy", id: "1" },
      { action: "build-cac", id: "2" },
      { action: "build", id: "3" },
    ];
    assert.equal(latestBuildRun(runs)?.id, "2");
  });
  it("returns null when only non-build runs exist", () => {
    assert.equal(latestBuildRun([{ action: "deploy", id: "1" }]), null);
  });
});

describe("filterBuildRuns", () => {
  it("keeps only build* actions in order", () => {
    const runs = [
      { action: "build", id: "a" },
      { action: "deploy", id: "b" },
      { action: "build-platform", id: "c" },
    ];
    assert.deepEqual(filterBuildRuns(runs).map((r) => r.id), ["a", "c"]);
  });
});
```

- [ ] **Step 2: Run tests — expect FAIL**

```bash
node --import tsx --test tests/build-actions.test.ts
```

Expected: module not found / fails

- [ ] **Step 3: Implement helpers**

```ts
/**
 * File: web/src/lib/build-actions.ts
 * Purpose: Shared predicates for web build operation runs.
 * Consumers: latest-build, build-history, tests/build-actions.test.ts
 * Feature: UnitSync control tower history page.
 */

export function isBuildAction(action: string): boolean {
  return action === "build" || action.startsWith("build-");
}

export function filterBuildRuns<T extends { readonly action: string }>(runs: readonly T[]): T[] {
  return runs.filter((run) => isBuildAction(run.action));
}

export function latestBuildRun<T extends { readonly action: string }>(runs: readonly T[]): T | null {
  return filterBuildRuns(runs)[0] ?? null;
}
```

Note: `action.startsWith("build-")` matches `build-cac` / `build-platform` and will not match `build` alone — hence the explicit `=== "build"` check.

- [ ] **Step 4: Run tests — expect PASS**

```bash
node --import tsx --test tests/build-actions.test.ts
```

- [ ] **Step 5: Commit**

```bash
git add web/src/lib/build-actions.ts tests/build-actions.test.ts
git commit -m "feature(history): add build-action selection helpers"
```

---

### Task 2: Latest build panel on `/build`

**Files:**
- Create: `web/src/components/latest-build.tsx`
- Modify: `web/src/components/build-launcher.tsx`
- Modify or delete: `web/src/components/operation-run-monitor.tsx` (delete only if no remaining imports)

**Interfaces:**
- Consumes: `useOperations()` runs/selected/log; `latestBuildRun`; reuse build output summary UI from current `OperationRunMonitor` (extract or copy the `BuildOutputSummary` block into `latest-build.tsx`)
- Produces: `<LatestBuild runs log />` — no run list; auto-selects latest build*

- [ ] **Step 1: Add `LatestBuild` client component**

Behavior:
- `const run = latestBuildRun(runs)`
- If `null`: card titled **Latest build** with “No builds yet.”
- If present: show action label, status badge, outputs receipt (when succeeded), and the existing log `<pre>` (same polling — parent still uses `useOperations` and should `setSelected(run)` when latest build id changes so `log` tracks it)

Wire selection in the component via `useEffect`:

```ts
useEffect(() => {
  const latest = latestBuildRun(runs);
  if (latest && selected?.id !== latest.id) onSelect(latest);
}, [runs, selected, onSelect]);
```

Props: `{ runs, selected, log, onSelect }` matching what BuildLauncher already has.

- [ ] **Step 2: Swap in BuildLauncher**

Replace:

```tsx
<OperationRunMonitor runs={...} selected={...} log={...} onSelect={...} />
```

with:

```tsx
<LatestBuild runs={operations.runs} selected={operations.selected} log={operations.log} onSelect={operations.setSelected} />
```

- [ ] **Step 3: Remove dead `OperationRunMonitor` if unused**

```bash
rg -n "OperationRunMonitor" web/
```

If only the old file references itself, delete `web/src/components/operation-run-monitor.tsx`.

- [ ] **Step 4: Typecheck**

```bash
npm --prefix web run typecheck
```

Expected: exit 0

- [ ] **Step 5: Commit**

```bash
git add web/src/components/latest-build.tsx web/src/components/build-launcher.tsx
# plus deletion of operation-run-monitor.tsx if removed
git commit -m "feature(build): show Latest build instead of operation run list"
```

---

### Task 3: History page (tabs + both histories)

**Files:**
- Create via CLI: `web/src/components/ui/tabs.tsx` (`cd web && npx shadcn@latest add tabs`)
- Create: `web/src/components/build-history.tsx`
- Create: `web/src/components/history-tabs.tsx`
- Create: `web/src/app/history/page.tsx`
- Modify: `web/src/app/deploy/page.tsx` (remove DeployHistory)
- Modify: `web/src/components/app-shell.tsx` (nav)
- Modify: `web/src/lib/operation-run-manager.ts` — change `listOperationRuns(limit = 20)` default to `50` so History has enough rows (or pass `limit` from `GET /api/operations` if easier; prefer raising default to 50)
- Modify: `docs/README.md` routes table

**Interfaces:**
- Consumes: `DeployHistory`, `filterBuildRuns`, `useOperations`, audits from `loadAudits`
- Produces: `/history` with default tab Build history

- [ ] **Step 1: Add shadcn Tabs**

```bash
cd web && npx shadcn@latest add tabs --yes
```

- [ ] **Step 2: Implement `BuildHistory`**

Client component:
- `const builds = filterBuildRuns(runs)`
- Column filters (When / Action / Version-or-source / Status) using `matchesFilter` from `@/lib/audit-records`
- Row click → `onSelect(run)`; detail pane shows log + outputs (same patterns as Latest build)
- Empty: “No web builds yet. Start one from Build.”
- Header copy: mention these are web console builds

- [ ] **Step 3: Implement `HistoryTabs`**

```tsx
<Tabs defaultValue="build">
  <TabsList>
    <TabsTrigger value="build">Build history</TabsTrigger>
    <TabsTrigger value="deploy">Deploy history</TabsTrigger>
  </TabsList>
  <TabsContent value="build"><BuildHistory /></TabsContent>
  <TabsContent value="deploy"><DeployHistory audits={audits} sinceDays={sinceDays} /></TabsContent>
</Tabs>
```

`BuildHistory` owns its own `useOperations()` (or receive runs from a thin wrapper). Prefer self-contained `useOperations` inside `BuildHistory` so the Deploy tab does not need to poll logs.

- [ ] **Step 4: History page + strip Deploy**

`web/src/app/history/page.tsx`:

```tsx
export default async function HistoryPage() {
  const audits = await loadAudits({ sinceDays: DEPLOY_HISTORY_SINCE_DAYS, limit: DEPLOY_HISTORY_MAX_ROWS });
  return (
    <div className="flex flex-col gap-6">
      {/* header */}
      <HistoryTabs audits={audits} sinceDays={DEPLOY_HISTORY_SINCE_DAYS} />
    </div>
  );
}
```

`deploy/page.tsx`: remove `DeployHistory` import and usage; keep launcher only.

- [ ] **Step 5: Nav**

In `app-shell.tsx` Delivery items, after Deploy:

```ts
{ href: "/history", label: "History", icon: GalleryVerticalEnd }, // or History icon from lucide
```

Import a lucide icon such as `History` if preferred over reusing `GalleryVerticalEnd`.

- [ ] **Step 6: Docs**

Update `docs/README.md` routes:

| `/history` | Build and deploy history (web build runs + 30-day deploy audits) |

Adjust `/build` and `/deploy` blurbs if they mention history panels.

- [ ] **Step 7: Verify + commit**

```bash
npm test
npm run verify
```

Expected: all green (including web build).

```bash
git add web/src/app/history web/src/components/build-history.tsx web/src/components/history-tabs.tsx \
  web/src/components/ui/tabs.tsx web/src/app/deploy/page.tsx web/src/components/app-shell.tsx \
  web/src/lib/operation-run-manager.ts docs/README.md
git commit -m "feature(history): add /history with build and deploy tabs"
```

---

### Task 4: PR

**Files:** none (git/gh only)

- [ ] **Step 1: Push and open PR**

```bash
git push -u origin HEAD
gh pr create --base develop --title "feature(history): unified Build and Deploy history page" --body "..."
```

PR body must include: Summary, Why, Base `develop`, Change type `feature`, **`npm run verify` result**, reviewer-agent status placeholder, AWS impact none, DB impact none, link to design spec.

- [ ] **Step 2: Run four review lanes; fix; re-run; merge**

Per `docs/agent-workflow.md` Review-and-Fix Loop.

---

## Spec coverage check

| Spec requirement | Task |
|------------------|------|
| `/history` route + Delivery nav | 3 |
| Tabs Build \| Deploy | 3 |
| Build history from web-runs build* | 1 + 3 |
| Deploy history moved (30-day filters) | 3 |
| Latest build only on `/build` | 2 |
| Remove history from `/deploy` | 3 |
| Shared isBuildAction predicate | 1 |
| Docs routes | 3 |
| Unit tests for helpers / latest | 1 |
| No CLI audit for builds | Global / non-goal |

## Placeholder scan

None intentional. Implementers must paste real PR body text in Task 4 (not left as `...` in the final PR — expand Summary/Test plan when opening).
