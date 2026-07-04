# Live Status Dashboard (TUI Phase 1) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Selecting **Status** in `uct`'s interactive menu opens a live Ink dashboard — 7 s polling, change-flash highlighting, a rolling event log, and a deploy-aware stage tracker — while command-mode `uct status`/`--json` stays byte-for-byte unchanged.

**Architecture:** Three layers. Data: the five reads `showStatus` already does move behind one `fetchStatusSnapshot()` both views share. Logic: `src/ui/dashboard/snapshot-diff.ts`, pure functions (diff → flash kinds, transitions → events, inference → stage tracker) carrying all the tests. Render: `src/ui/dashboard/Dashboard.tsx`, a thin Ink component + `runDashboard()` mount/unmount, never imported by tests (UCT-12).

**Tech Stack:** TypeScript strict/NodeNext, ink@^7.1.0 + react@^19.2.7 (node ≥22 required; repo runs 24), `node:test`, existing tsc build (`"jsx": "react-jsx"`).

Spec: `docs/superpowers/specs/2026-07-05-live-status-dashboard-design.md` (note: spec says ink v5/react 18 — ink 7.1.0/react 19.2.7 is current and what we install; Task 5 corrects the spec line).

## Global Constraints

- Command-mode `uct status` and `uct status --json` behavior and JSON shape are UNCHANGED. Existing tests must stay green unmodified (except additive new tests).
- `deploy.ts` and all write paths untouched. Dashboard is read-only.
- Poll interval 7000 ms; flash duration ~1500 ms; event log capped at 8 entries.
- Esc or `q` returns to the menu; Ctrl+C exits `uct` (process exit 0), handled with `exitOnCtrlC: false` + our own `useInput`.
- Never import ink/Dashboard.tsx from any test file (UCT-12: no ANSI in the test runner). All logic tests target `snapshot-diff.ts` only.
- Every new source file gets the `File:/Purpose:/Consumers:/Feature:` header; after wiring changes run `node scripts/pre-commit/check-header-consumers.mjs` and fix any flagged `Consumers:` lines (tool output is the truth).
- Green at every commit: `npm run lint && npm run test:typecheck && npm test` before each `git commit`.
- Branch: `feature/uct-live-status-dashboard` (already created; spec+roadmap committed on it).

---

## File Structure

- Modify: `package.json` (+ink, +react, +@types/react), `tsconfig.json` (jsx), `eslint.config.mjs` (tsx globs), `.pre-commit-config.yaml` (tsx regexes), `scripts/pre-commit/check-header-consumers.mjs` (tsx awareness)
- Modify: `src/commands/status.ts` (extract `fetchStatusSnapshot` + `StatusSnapshot`)
- Create: `src/ui/dashboard/snapshot-diff.ts` (pure logic), `src/ui/dashboard/Dashboard.tsx` (Ink render + `runDashboard`)
- Modify: `src/index.ts` (interactive `status` → dashboard)
- Tests: `tests/hooks.test.ts` (tsx fixture), `tests/cli-features.test.ts` (fetchStatusSnapshot), create `tests/snapshot-diff.test.ts`
- Docs: `docs/HOW-TO-USE.md`, `README.md`, `docs/README.md`, `docs/TUI-ROADMAP.md`, spec ink-version correction

### Task 1: Toolchain — ink/react deps, tsx support in tsc/eslint/hooks

**Files:**
- Modify: `package.json`, `tsconfig.json`, `eslint.config.mjs`, `.pre-commit-config.yaml`, `scripts/pre-commit/check-header-consumers.mjs`
- Test: `tests/hooks.test.ts`

**Interfaces:**
- Consumes: nothing (foundation).
- Produces: a repo where `.tsx` files under `src/` compile (`react-jsx`), lint, and are covered by both header hooks; `ink` and `react` installed.

- [ ] **Step 1: Install dependencies**

```bash
npm install ink@^7.1.0 react@^19.2.7
npm install -D @types/react@^19
```

Expected: clean install (ink's `@types/react`/`react-devtools-core` peers are optional — no warnings needing action).

- [ ] **Step 2: Enable JSX in tsc**

In `tsconfig.json` `compilerOptions`, after `"resolveJsonModule": true` add:

```json
    "jsx": "react-jsx",
```

(`tsconfig.test.json` extends this file — no change needed there.)

- [ ] **Step 3: Lint `.tsx`**

In `eslint.config.mjs` change `files: ['src/**/*.ts'],` to:

```js
    files: ['src/**/*.ts', 'src/**/*.tsx'],
```

(The `tests/**/*.ts` glob stays as-is — no `.tsx` tests will ever exist per UCT-12.)

- [ ] **Step 4: Header hooks see `.tsx`**

In `.pre-commit-config.yaml`, both header hooks currently have `files: ^src/.*\.ts$` (lines ~31 and ~37). Change both to:

```yaml
        files: ^src/.*\.tsx?$
```

- [ ] **Step 5: Write the failing hook test (tsx importer)**

In `tests/hooks.test.ts`, inside `describe('check-header-consumers hook', …)`, extend `fixtureRepo` and add cases. Replace the existing `fixtureRepo` function with:

```ts
  function fixtureRepo(consumersLine: string, withTsxImporter = false): string {
    const root = mkdtempSync(join(tmpdir(), 'uct-hdr-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(
      join(root, 'src/a.ts'),
      `/**\n * File: src/a.ts\n * Purpose: fixture.\n * Consumers: ${consumersLine}\n * Feature: fixture.\n */\nexport const a = 1;\n`,
    );
    writeFileSync(
      join(root, 'src/b.ts'),
      `/**\n * File: src/b.ts\n * Purpose: fixture.\n * Consumers: (many)\n * Feature: fixture.\n */\nimport { a } from './a.js';\nexport const b = a;\n`,
    );
    if (withTsxImporter) {
      writeFileSync(
        join(root, 'src/c.tsx'),
        `/**\n * File: src/c.tsx\n * Purpose: fixture.\n * Consumers: (many)\n * Feature: fixture.\n */\nimport { a } from './a.js';\nexport const c = a;\n`,
      );
    }
    return root;
  }
```

Then add after the existing `it('passes a truthful header', …)` block:

```ts
  it('sees .tsx importers (a real .tsx importer must be named, and naming it passes)', () => {
    const missing = fixtureRepo('b.ts.', true); // c.tsx imports a.ts but is not named
    try {
      assert.equal(runChecker(missing), 1);
    } finally {
      rmSync(missing, { recursive: true, force: true });
    }
    const truthful = fixtureRepo('b.ts, c.tsx.', true);
    try {
      assert.equal(runChecker(truthful), 0);
    } finally {
      rmSync(truthful, { recursive: true, force: true });
    }
  });
```

- [ ] **Step 6: Run to verify it fails**

Run: `node --import tsx --test tests/hooks.test.ts`
Expected: the new test FAILS — the `missing` fixture exits 0 (walker skips `.tsx`, so the missing importer is invisible) and/or `truthful` exits 1 (`c.tsx` token is "stale" because the scanner never saw c.tsx's import).

- [ ] **Step 7: Make `check-header-consumers.mjs` tsx-aware**

Three edits in `scripts/pre-commit/check-header-consumers.mjs`:

1. Walker — replace the `walk` return line:

```js
    return entry.isFile() && /\.tsx?$/.test(entry.name) ? [full] : [];
```

2. Import-spec resolution — a NodeNext import of `'./x.js'` may point at `x.ts` OR `x.tsx`. Replace the loop body that computes `spec`/`target`/`key` with (add `fileKeys` just after `const files = walk(SRC);`):

```js
const fileKeys = new Set(files.map((f) => relative(SRC, f).split(sep).join('/')));
```

and inside the `for (const match of …)` loop:

```js
    const base = match[1].replace(/\.js$/, '');
    const baseKey = relative(SRC, resolve(dirname(file), base)).split(sep).join('/');
    const key = fileKeys.has(`${baseKey}.tsx`) ? `${baseKey}.tsx` : `${baseKey}.ts`;
```

(then keep the existing `if (!importers.has(key)) …` lines, deleting the old `spec`/`target`/`key` lines they replace).

3. Path-token regex:

```js
const PATHISH = /[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*\.tsx?\b/g;
```

Also update the script's own header `Purpose:` first line from `src/**/*.ts` to `src/**/*.{ts,tsx}`.

- [ ] **Step 8: Run to verify it passes**

Run: `node --import tsx --test tests/hooks.test.ts`
Expected: PASS (all hook tests, including both new cases).

- [ ] **Step 9: Full gate + commit**

```bash
npm run lint && npm run test:typecheck && npm test
git add package.json package-lock.json tsconfig.json eslint.config.mjs .pre-commit-config.yaml scripts/pre-commit/check-header-consumers.mjs tests/hooks.test.ts
git commit -m "build(tui): add ink/react and teach tsc, eslint, and header hooks about .tsx"
```

---

### Task 2: Extract `fetchStatusSnapshot` in status.ts

**Files:**
- Modify: `src/commands/status.ts`
- Test: `tests/cli-features.test.ts`

**Interfaces:**
- Consumes: existing `serviceStatus`/`runningTasks`/`rdsStatus`/`smoke`/`liveImageTag` (unchanged).
- Produces (Tasks 3–4 rely on these exact names):

```ts
export interface StatusSnapshot {
  readonly service: ServiceStatus;
  readonly tasks: TaskStatus[];
  readonly rds: { readonly status: string; readonly endpoint: string | undefined };
  readonly health: { readonly ok: boolean; readonly results: ProbeResult[] };
  readonly image: { readonly tag: string; readonly sha: string } | null;
  readonly fetchedAt: string; // ISO timestamp
}
export async function fetchStatusSnapshot(
  clients: AwsClients, env: EnvConfig, deps?: { smokeFn?: typeof smoke },
): Promise<StatusSnapshot>
```

- [ ] **Step 1: Write the failing test**

In `tests/cli-features.test.ts`, add `fetchStatusSnapshot` to the existing `import { showStatus } from '../src/commands/status.js';` line (making it `import { showStatus, fetchStatusSnapshot } from …`), and add inside `describe('--json output', …)` (it has the fixtures in scope):

```ts
  it('fetchStatusSnapshot returns the same typed data showStatus renders, plus fetchedAt', async () => {
    const { clients } = fakeClients({
      DescribeServicesCommand: {
        services: [
          {
            status: 'ACTIVE',
            taskDefinition: `${FAMILY}:42`,
            desiredCount: 2,
            runningCount: 2,
            pendingCount: 0,
            deployments: [{ status: 'PRIMARY', rolloutState: 'COMPLETED' }],
            deploymentConfiguration: { deploymentCircuitBreaker: { enable: true } },
          },
        ],
      },
      ListTasksCommand: { taskArns: [] },
      DescribeDBInstancesCommand: {
        DBInstances: [{ DBInstanceStatus: 'available', Endpoint: { Address: 'db.internal' } }],
      },
    });
    const snap = await fetchStatusSnapshot(clients, env, { smokeFn: smokeGreen });
    assert.equal(snap.service.rollout, 'COMPLETED');
    assert.equal(snap.service.running, 2);
    assert.equal(snap.rds.status, 'available');
    assert.equal(snap.health.ok, true);
    assert.equal(snap.image, null); // no task-def/ECR handlers -> best-effort null
    assert.match(snap.fetchedAt, /^\d{4}-\d{2}-\d{2}T/);
  });
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tests/cli-features.test.ts`
Expected: FAIL — `fetchStatusSnapshot` is not exported.

- [ ] **Step 3: Implement the extraction**

In `src/commands/status.ts`: add imports `import type { ServiceStatus, TaskStatus } from '../aws/status.js';` (merge with the existing value import) and `import type { ProbeResult } from '../aws/health.js';`. Then insert above `showStatus`:

```ts
/** One consistent snapshot of everything the status views show. Shared by
 * the one-shot command and the live dashboard so the two can never drift. */
export interface StatusSnapshot {
  readonly service: ServiceStatus;
  readonly tasks: TaskStatus[];
  readonly rds: { readonly status: string; readonly endpoint: string | undefined };
  readonly health: { readonly ok: boolean; readonly results: ProbeResult[] };
  readonly image: { readonly tag: string; readonly sha: string } | null;
  readonly fetchedAt: string;
}

export async function fetchStatusSnapshot(
  clients: AwsClients,
  env: EnvConfig,
  deps: { smokeFn?: typeof smoke } = {},
): Promise<StatusSnapshot> {
  const [service, tasks, rds, health, image] = await Promise.all([
    serviceStatus(clients, env),
    runningTasks(clients, env),
    rdsStatus(clients, env),
    (deps.smokeFn ?? smoke)(env),
    liveImageTag(clients, env),
  ]);
  return { service, tasks, rds, health, image, fetchedAt: new Date().toISOString() };
}
```

Refactor `showStatus` to consume it — replace its `Promise.all` destructuring with:

```ts
  const { service: svc, tasks, rds, health, image } = await fetchStatusSnapshot(clients, env, deps);
```

The `json` branch keeps emitting EXACTLY `{ env: env.key, service: svc, tasks, rds, health, image }` (no `fetchedAt` — the CI JSON contract does not change). The human-format lines are untouched.

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tests/cli-features.test.ts`
Expected: PASS — new test green, all existing status tests unchanged and green.

- [ ] **Step 5: Full gate + commit**

```bash
npm run lint && npm run test:typecheck && npm test
git add src/commands/status.ts tests/cli-features.test.ts
git commit -m "refactor(status): extract fetchStatusSnapshot shared by one-shot and dashboard"
```

---

### Task 3: Pure logic — `snapshot-diff.ts`

**Files:**
- Create: `src/ui/dashboard/snapshot-diff.ts`
- Test: create `tests/snapshot-diff.test.ts`

**Interfaces:**
- Consumes: `StatusSnapshot` from Task 2; `shortArn` from `src/ui/format.ts`.
- Produces (Task 4 relies on these exact names):
  - `type FlashKind = 'good' | 'bad' | 'identity'`
  - `type ChangedFields = Map<string, FlashKind>` — keys: `'service.status' | 'service.counts' | 'service.rollout' | 'service.taskDef' | 'image' | 'breaker' | 'rds'` plus `` `task:${taskArn}` `` and `` `http:${path}` ``
  - `diffSnapshots(prev: StatusSnapshot, next: StatusSnapshot): ChangedFields`
  - `interface DashboardEvent { readonly at: string; readonly text: string; readonly kind: 'good' | 'warn' | 'info' }`
  - `deriveEvents(prev: StatusSnapshot, next: StatusSnapshot): DashboardEvent[]`
  - `type StagePhase = 'pending' | 'active' | 'done' | 'failed' | 'unknown'`
  - `interface StageTrackerState { readonly register: StagePhase; readonly roll: StagePhase; readonly verify: StagePhase; readonly smoke: StagePhase; readonly prune: StagePhase }`
  - `const INITIAL_TRACKER: StageTrackerState`
  - `nextTracker(tracker: StageTrackerState, prev: StatusSnapshot, next: StatusSnapshot): StageTrackerState`
  - `isRolloutActive(snap: StatusSnapshot): boolean`

- [ ] **Step 1: Write the failing tests**

Create `tests/snapshot-diff.test.ts`:

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StatusSnapshot } from '../src/commands/status.js';
import {
  diffSnapshots,
  deriveEvents,
  nextTracker,
  isRolloutActive,
  INITIAL_TRACKER,
  type StageTrackerState,
} from '../src/ui/dashboard/snapshot-diff.js';

const ARN_A = 'arn:aws:ecs:ap-south-1:1:task/cluster/aaaa1111';
const ARN_B = 'arn:aws:ecs:ap-south-1:1:task/cluster/bbbb2222';
const TD = 'arn:aws:ecs:ap-south-1:1:task-definition/backend-family';

/** A settled, healthy baseline snapshot; override any branch per test. */
function base(over: Partial<StatusSnapshot> = {}): StatusSnapshot {
  return {
    service: {
      status: 'ACTIVE', desired: 2, running: 2, pending: 0,
      taskDef: `${TD}:42`, rollout: 'COMPLETED', circuitBreakerEnabled: true,
    },
    tasks: [
      { taskArn: ARN_A, lastStatus: 'RUNNING', health: 'HEALTHY' },
      { taskArn: ARN_B, lastStatus: 'RUNNING', health: 'HEALTHY' },
    ],
    rds: { status: 'available', endpoint: 'db.internal' },
    health: {
      ok: true,
      results: [
        { path: 'healthz', url: 'u', status: 200, ok: true },
        { path: 'readyz', url: 'u', status: 200, ok: true },
      ],
    },
    image: { tag: 'develop-abc1234-20260705120000-1-aaaa', sha: 'abc1234' },
    fetchedAt: '2026-07-05T10:00:00.000Z',
    ...over,
  };
}
function svc(over: Partial<StatusSnapshot['service']>): StatusSnapshot {
  return base({ service: { ...base().service, ...over } });
}

describe('diffSnapshots', () => {
  it('returns an empty map for identical snapshots', () => {
    assert.equal(diffSnapshots(base(), base()).size, 0);
  });

  it('classifies identity changes (taskDef, image) as identity', () => {
    const d1 = diffSnapshots(base(), svc({ taskDef: `${TD}:43` }));
    assert.equal(d1.get('service.taskDef'), 'identity');
    const d2 = diffSnapshots(base(), base({ image: { tag: 'develop-d4e5f60-x', sha: 'd4e5f60' } }));
    assert.equal(d2.get('image'), 'identity');
  });

  it('classifies count convergence as good and a drop below desired as bad', () => {
    const up = diffSnapshots(svc({ running: 1 }), svc({ running: 2 }));
    assert.equal(up.get('service.counts'), 'good');
    const down = diffSnapshots(base(), svc({ running: 1 }));
    assert.equal(down.get('service.counts'), 'bad');
  });

  it('classifies rollout COMPLETED as good, FAILED as bad, IN_PROGRESS as identity', () => {
    assert.equal(diffSnapshots(svc({ rollout: 'IN_PROGRESS' }), base()).get('service.rollout'), 'good');
    assert.equal(diffSnapshots(base(), svc({ rollout: 'FAILED' })).get('service.rollout'), 'bad');
    assert.equal(diffSnapshots(base(), svc({ rollout: 'IN_PROGRESS' })).get('service.rollout'), 'identity');
  });

  it('flags task appearance good, disappearance bad, health flip by direction', () => {
    const oneTask = base({ tasks: [base().tasks[0]!] });
    assert.equal(diffSnapshots(oneTask, base()).get(`task:${ARN_B}`), 'good');
    assert.equal(diffSnapshots(base(), oneTask).get(`task:${ARN_B}`), 'bad');
    const sick = base({
      tasks: [base().tasks[0]!, { taskArn: ARN_B, lastStatus: 'RUNNING', health: 'UNHEALTHY' }],
    });
    assert.equal(diffSnapshots(base(), sick).get(`task:${ARN_B}`), 'bad');
    assert.equal(diffSnapshots(sick, base()).get(`task:${ARN_B}`), 'good');
  });

  it('flags an http flip by direction, keyed by path', () => {
    const readyzDown = base({
      health: {
        ok: false,
        results: [
          { path: 'healthz', url: 'u', status: 200, ok: true },
          { path: 'readyz', url: 'u', status: 503, ok: false },
        ],
      },
    });
    assert.equal(diffSnapshots(base(), readyzDown).get('http:readyz'), 'bad');
    assert.equal(diffSnapshots(base(), readyzDown).has('http:healthz'), false);
    assert.equal(diffSnapshots(readyzDown, base()).get('http:readyz'), 'good');
  });

  it('flags rds and breaker transitions by direction', () => {
    const rdsDown = base({ rds: { status: 'rebooting', endpoint: 'db.internal' } });
    assert.equal(diffSnapshots(base(), rdsDown).get('rds'), 'bad');
    assert.equal(diffSnapshots(rdsDown, base()).get('rds'), 'good');
    assert.equal(diffSnapshots(base(), svc({ circuitBreakerEnabled: false })).get('breaker'), 'bad');
  });
});

describe('deriveEvents', () => {
  it('derives nothing for identical snapshots', () => {
    assert.deepEqual(deriveEvents(base(), base()), []);
  });

  it('narrates a rollout start with warn and completion with good, stamped with next.fetchedAt', () => {
    const rolling = svc({ rollout: 'IN_PROGRESS' });
    const start = deriveEvents(base(), rolling);
    assert.equal(start.length, 1);
    assert.equal(start[0]?.kind, 'warn');
    assert.match(start[0]?.text ?? '', /rollout → IN_PROGRESS/);
    assert.equal(start[0]?.at, rolling.fetchedAt);
    const done = deriveEvents(rolling, base());
    assert.equal(done[0]?.kind, 'good');
    assert.match(done[0]?.text ?? '', /rollout → COMPLETED/);
  });

  it('narrates taskDef, image, counts, task, http, and rds transitions', () => {
    const oneUnhealthy = base({
      service: { ...base().service, running: 1, taskDef: `${TD}:43` },
      tasks: [{ taskArn: ARN_A, lastStatus: 'RUNNING', health: 'UNKNOWN' }],
      image: { tag: 'develop-d4e5f60-x', sha: 'd4e5f60' },
      rds: { status: 'rebooting', endpoint: 'db.internal' },
      health: {
        ok: false,
        results: [
          { path: 'healthz', url: 'u', status: 200, ok: true },
          { path: 'readyz', url: 'u', status: 0, ok: false },
        ],
      },
    });
    const texts = deriveEvents(base(), oneUnhealthy).map((e) => e.text).join('\n');
    assert.match(texts, /taskDef → backend-family:43/);
    assert.match(texts, /image → develop-d4e5f60-x/);
    assert.match(texts, /running 2\/2 → 1\/2/);
    assert.match(texts, /task .* HEALTHY → UNKNOWN/);
    assert.match(texts, /task stopped/);
    assert.match(texts, /readyz 200 → ✗/);
    assert.match(texts, /rds → rebooting/);
  });
});

describe('nextTracker (read-only rollout stage inference)', () => {
  const settled = base();
  const rolling = svc({ rollout: 'IN_PROGRESS', taskDef: `${TD}:43`, running: 1 });

  it('marks register done and roll active when a rollout starts', () => {
    const t = nextTracker(INITIAL_TRACKER, settled, rolling);
    assert.equal(t.register, 'done');
    assert.equal(t.roll, 'active');
    assert.equal(t.verify, 'pending');
    assert.equal(t.prune, 'unknown');
  });

  it('marks roll and verify done when the rollout completes, smoke done when probes are green', () => {
    const mid = nextTracker(INITIAL_TRACKER, settled, rolling);
    const done = nextTracker(mid, rolling, svc({ taskDef: `${TD}:43` }));
    assert.deepEqual(done, {
      register: 'done', roll: 'done', verify: 'done', smoke: 'done', prune: 'unknown',
    } satisfies StageTrackerState);
  });

  it('marks smoke failed when the rollout completed but probes are red', () => {
    const completedRed = base({
      service: { ...base().service, taskDef: `${TD}:43` },
      health: { ok: false, results: [{ path: 'healthz', url: 'u', status: 0, ok: false }] },
    });
    const mid = nextTracker(INITIAL_TRACKER, settled, rolling);
    assert.equal(nextTracker(mid, rolling, completedRed).smoke, 'failed');
  });

  it('marks roll failed on rollout FAILED', () => {
    const mid = nextTracker(INITIAL_TRACKER, settled, rolling);
    assert.equal(nextTracker(mid, rolling, svc({ rollout: 'FAILED', taskDef: `${TD}:43` })).roll, 'failed');
  });

  it('resets and restarts when a NEW rollout begins after a completed one', () => {
    const mid = nextTracker(INITIAL_TRACKER, settled, rolling);
    const done = nextTracker(mid, rolling, svc({ taskDef: `${TD}:43` }));
    const again = nextTracker(done, svc({ taskDef: `${TD}:43` }), svc({ rollout: 'IN_PROGRESS', taskDef: `${TD}:44` }));
    assert.equal(again.roll, 'active');
    assert.equal(again.verify, 'pending');
  });
});

describe('isRolloutActive', () => {
  it('is active exactly when rollout is not COMPLETED', () => {
    assert.equal(isRolloutActive(base()), false);
    assert.equal(isRolloutActive(svc({ rollout: 'IN_PROGRESS' })), true);
    assert.equal(isRolloutActive(svc({ rollout: 'FAILED' })), true);
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tests/snapshot-diff.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/ui/dashboard/snapshot-diff.ts`**

```ts
/**
 * File: src/ui/dashboard/snapshot-diff.ts
 * Purpose: Pure logic for the live status dashboard — diff two consecutive
 *   StatusSnapshots into flash kinds, derive event-log entries for observed
 *   transitions, and advance the inferred rollout stage tracker
 *   (register/roll/verify/smoke/prune) from read-only AWS state. No Ink, no
 *   AWS, no timers: all dashboard decision logic is HERE and unit-tested;
 *   the render layer stays thin (UCT-12 — tests never render ANSI).
 * Consumers: ui/dashboard/Dashboard.tsx, tests.
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import type { StatusSnapshot } from '../../commands/status.js';
import { shortArn } from '../format.js';

export type FlashKind = 'good' | 'bad' | 'identity';

/** Keyed by field: 'service.status' | 'service.counts' | 'service.rollout' |
 * 'service.taskDef' | 'image' | 'breaker' | 'rds' | `task:${arn}` | `http:${path}`. */
export type ChangedFields = Map<string, FlashKind>;

const counts = (s: StatusSnapshot) => `${s.service.running}/${s.service.desired}`;

export function diffSnapshots(prev: StatusSnapshot, next: StatusSnapshot): ChangedFields {
  const changed: ChangedFields = new Map();

  if (prev.service.status !== next.service.status) {
    changed.set('service.status', next.service.status === 'ACTIVE' ? 'good' : 'bad');
  }
  if (counts(prev) !== counts(next)) {
    const converged = next.service.running >= next.service.desired;
    changed.set('service.counts', converged ? 'good' : 'bad');
  }
  if (prev.service.rollout !== next.service.rollout) {
    changed.set(
      'service.rollout',
      next.service.rollout === 'COMPLETED' ? 'good' : next.service.rollout === 'FAILED' ? 'bad' : 'identity',
    );
  }
  if (prev.service.taskDef !== next.service.taskDef) changed.set('service.taskDef', 'identity');
  if ((prev.image?.tag ?? null) !== (next.image?.tag ?? null)) changed.set('image', 'identity');
  if (prev.service.circuitBreakerEnabled !== next.service.circuitBreakerEnabled) {
    changed.set('breaker', next.service.circuitBreakerEnabled ? 'good' : 'bad');
  }
  if (prev.rds.status !== next.rds.status) {
    changed.set('rds', next.rds.status === 'available' ? 'good' : 'bad');
  }

  const prevTasks = new Map(prev.tasks.map((t) => [t.taskArn, t]));
  const nextTasks = new Map(next.tasks.map((t) => [t.taskArn, t]));
  for (const [arn, task] of nextTasks) {
    const before = prevTasks.get(arn);
    if (!before) changed.set(`task:${arn}`, 'good');
    else if (before.health !== task.health || before.lastStatus !== task.lastStatus) {
      changed.set(`task:${arn}`, task.health === 'HEALTHY' ? 'good' : 'bad');
    }
  }
  for (const arn of prevTasks.keys()) {
    if (!nextTasks.has(arn)) changed.set(`task:${arn}`, 'bad');
  }

  const prevHttp = new Map(prev.health.results.map((r) => [r.path, r]));
  for (const result of next.health.results) {
    const before = prevHttp.get(result.path);
    if (before && (before.ok !== result.ok || before.status !== result.status)) {
      changed.set(`http:${result.path}`, result.ok ? 'good' : 'bad');
    }
  }
  return changed;
}

export interface DashboardEvent {
  readonly at: string;
  readonly text: string;
  readonly kind: 'good' | 'warn' | 'info';
}

/** Human event-log entries for transitions between two polls, newest-first
 * ordering is the caller's concern; entries are stamped with next.fetchedAt. */
export function deriveEvents(prev: StatusSnapshot, next: StatusSnapshot): DashboardEvent[] {
  const at = next.fetchedAt;
  const events: DashboardEvent[] = [];
  const push = (text: string, kind: DashboardEvent['kind']) => events.push({ at, text, kind });

  if (prev.service.rollout !== next.service.rollout) {
    push(`rollout → ${next.service.rollout}`, next.service.rollout === 'COMPLETED' ? 'good' : 'warn');
  }
  if (prev.service.taskDef !== next.service.taskDef) {
    push(`taskDef → ${shortArn(next.service.taskDef)}`, 'info');
  }
  if ((prev.image?.tag ?? null) !== (next.image?.tag ?? null)) {
    push(`image → ${next.image?.tag ?? '(unknown)'}`, 'info');
  }
  if (counts(prev) !== counts(next)) {
    push(
      `running ${counts(prev)} → ${counts(next)}`,
      next.service.running >= next.service.desired ? 'good' : 'info',
    );
  }

  const prevTasks = new Map(prev.tasks.map((t) => [t.taskArn, t]));
  const nextTasks = new Map(next.tasks.map((t) => [t.taskArn, t]));
  for (const [arn, task] of nextTasks) {
    const before = prevTasks.get(arn);
    if (!before) {
      push(`new task ${task.lastStatus}/${task.health}`, task.health === 'HEALTHY' ? 'good' : 'info');
    } else if (before.health !== task.health) {
      push(
        `task ${shortArn(arn)} ${before.health} → ${task.health}`,
        task.health === 'HEALTHY' ? 'good' : 'warn',
      );
    }
  }
  for (const arn of prevTasks.keys()) {
    if (!nextTasks.has(arn)) push(`task stopped ${shortArn(arn)}`, 'warn');
  }

  const prevHttp = new Map(prev.health.results.map((r) => [r.path, r]));
  for (const result of next.health.results) {
    const before = prevHttp.get(result.path);
    if (before && (before.ok !== result.ok || before.status !== result.status)) {
      const show = (s: number) => (s === 0 ? '✗' : String(s));
      push(`${result.path} ${show(before.status)} → ${show(result.status)}`, result.ok ? 'good' : 'warn');
    }
  }
  if (prev.rds.status !== next.rds.status) {
    push(`rds → ${next.rds.status}`, next.rds.status === 'available' ? 'good' : 'warn');
  }
  if (prev.service.circuitBreakerEnabled !== next.service.circuitBreakerEnabled) {
    push(
      `circuit breaker ${next.service.circuitBreakerEnabled ? 'enabled' : 'disabled'}`,
      next.service.circuitBreakerEnabled ? 'info' : 'warn',
    );
  }
  return events;
}

export type StagePhase = 'pending' | 'active' | 'done' | 'failed' | 'unknown';

export interface StageTrackerState {
  readonly register: StagePhase;
  readonly roll: StagePhase;
  readonly verify: StagePhase;
  readonly smoke: StagePhase;
  readonly prune: StagePhase;
}

/** prune is 'unknown' by design in Phase 1: not inferable from read-only AWS
 * state. Phase 2's stage-event file upgrades it (docs/TUI-ROADMAP.md). */
export const INITIAL_TRACKER: StageTrackerState = {
  register: 'pending', roll: 'pending', verify: 'pending', smoke: 'pending', prune: 'unknown',
};

/** The dashboard auto-expands its deploy-aware layout while this is true. */
export function isRolloutActive(snap: StatusSnapshot): boolean {
  return snap.service.rollout !== 'COMPLETED';
}

/**
 * Advance the stage tracker from one poll to the next. Inference rules
 * (read-only; see spec — roll vs verify cannot be split more precisely):
 * a rollout in progress implies a registered revision (register=done,
 * roll=active); IN_PROGRESS→COMPLETED marks roll+verify done; FAILED marks
 * roll failed; smoke reflects the dashboard's own probes once the roll is
 * done. A COMPLETED→IN_PROGRESS transition is a NEW rollout: reset first.
 */
export function nextTracker(
  tracker: StageTrackerState,
  prev: StatusSnapshot,
  next: StatusSnapshot,
): StageTrackerState {
  const startedRolling = prev.service.rollout === 'COMPLETED' && next.service.rollout !== 'COMPLETED';
  const t = startedRolling ? INITIAL_TRACKER : tracker;

  let register = t.register;
  let roll = t.roll;
  let verify = t.verify;

  if (next.service.rollout !== 'COMPLETED' || prev.service.taskDef !== next.service.taskDef) {
    register = 'done';
  }
  if (next.service.rollout === 'IN_PROGRESS') roll = 'active';
  if (prev.service.rollout === 'IN_PROGRESS' && next.service.rollout === 'COMPLETED') {
    roll = 'done';
    verify = 'done';
  }
  if (next.service.rollout === 'FAILED') roll = 'failed';

  const smoke: StagePhase = next.health.ok
    ? roll === 'pending' ? t.smoke : 'done'
    : roll === 'done' ? 'failed' : t.smoke === 'done' ? 'failed' : 'pending';

  return { register, roll, verify, smoke, prune: 'unknown' };
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tests/snapshot-diff.test.ts`
Expected: PASS (all describes). If a smoke/tracker edge disagrees with a test, fix the IMPLEMENTATION to match the tests — the tests encode the spec'd inference rules.

- [ ] **Step 5: Full gate + commit**

```bash
npm run lint && npm run test:typecheck && npm test
git add src/ui/dashboard/snapshot-diff.ts tests/snapshot-diff.test.ts
git commit -m "feat(dashboard): pure snapshot diff, event derivation, and stage inference"
```

---

### Task 4: Render layer — `Dashboard.tsx` + menu wiring

**Files:**
- Create: `src/ui/dashboard/Dashboard.tsx`
- Modify: `src/index.ts` (status case + import), `src/commands/status.ts` (Consumers header)

**Interfaces:**
- Consumes: everything Task 2 + Task 3 produce, exactly as named there; `render/Box/Text/useInput` from `ink`.
- Produces: `export async function runDashboard(clients: AwsClients, env: EnvConfig): Promise<void>` — resolves when the operator leaves via Esc/q; calls `process.exit(0)` on Ctrl+C.

- [ ] **Step 1: Create `src/ui/dashboard/Dashboard.tsx`**

```tsx
/**
 * File: src/ui/dashboard/Dashboard.tsx
 * Purpose: Live status dashboard (TUI Phase 1) — the Ink render layer over
 *   snapshot-diff's pure logic. Polls fetchStatusSnapshot every 7s, flashes
 *   changed fields ~1.5s, keeps a rolling 8-entry event log, and expands a
 *   register→roll→verify→smoke→prune stage tracker while a rollout is
 *   converging. Esc/q resolves runDashboard (back to the menu); Ctrl+C
 *   exits uct. A failed poll keeps the last snapshot and retries — never
 *   crashes. Render-only by design: no test imports this file (UCT-12).
 * Consumers: index.ts (interactive Status).
 * Feature: UnitSync deploy control tower — live status dashboard (TUI Phase 1).
 */

import React, { useEffect, useRef, useState } from 'react';
import { render, Box, Text, useInput } from 'ink';
import type { AwsClients } from '../../aws/clients.js';
import type { EnvConfig } from '../../config/environments.js';
import { fetchStatusSnapshot, type StatusSnapshot } from '../../commands/status.js';
import { shortArn } from '../format.js';
import {
  diffSnapshots,
  deriveEvents,
  nextTracker,
  isRolloutActive,
  INITIAL_TRACKER,
  type ChangedFields,
  type DashboardEvent,
  type StagePhase,
  type StageTrackerState,
} from './snapshot-diff.js';

const POLL_MS = 7000;
const FLASH_MS = 1500;
const MAX_EVENTS = 8;

type ExitReason = 'menu' | 'quit';

/** Flash background per kind; changed fields briefly invert for the eye. */
function Flash({ id, flashes, children }: { id: string; flashes: ChangedFields; children: React.ReactNode }) {
  const kind = flashes.get(id);
  if (!kind) return <Text>{children}</Text>;
  const bg = kind === 'good' ? 'green' : kind === 'bad' ? 'red' : 'blue';
  return (
    <Text backgroundColor={bg} color="black">
      {children}
    </Text>
  );
}

const STAGE_GLYPH: Record<StagePhase, { glyph: string; color: string }> = {
  done: { glyph: '✓', color: 'green' },
  active: { glyph: '◐', color: 'yellow' },
  failed: { glyph: '✗', color: 'red' },
  pending: { glyph: '○', color: 'gray' },
  unknown: { glyph: '·', color: 'gray' },
};

function Stage({ name, phase }: { name: string; phase: StagePhase }) {
  const { glyph, color } = STAGE_GLYPH[phase];
  return (
    <Text>
      {'  '}
      <Text color={color}>
        {glyph} {name}
      </Text>
    </Text>
  );
}

function EventLine({ event }: { event: DashboardEvent }) {
  const color = event.kind === 'good' ? 'green' : event.kind === 'warn' ? 'yellow' : 'gray';
  return (
    <Text>
      <Text dimColor>{event.at.slice(11, 19)}</Text> <Text color={color}>{event.text}</Text>
    </Text>
  );
}

interface DashboardProps {
  readonly clients: AwsClients;
  readonly env: EnvConfig;
  readonly onExit: (reason: ExitReason) => void;
}

function Dashboard({ clients, env, onExit }: DashboardProps) {
  const [snap, setSnap] = useState<StatusSnapshot | null>(null);
  const [flashes, setFlashes] = useState<ChangedFields>(new Map());
  const [events, setEvents] = useState<DashboardEvent[]>([]);
  const [tracker, setTracker] = useState<StageTrackerState>(INITIAL_TRACKER);
  const [pollError, setPollError] = useState<string | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const prevRef = useRef<StatusSnapshot | null>(null);
  const inFlight = useRef(false);
  const lastFetch = useRef(0);

  useInput((input, key) => {
    if (key.escape || input === 'q') onExit('menu');
    else if (key.ctrl && input === 'c') onExit('quit');
  });

  useEffect(() => {
    let cancelled = false;
    const tick = async () => {
      if (inFlight.current) return; // a slow poll must not stack requests
      inFlight.current = true;
      try {
        const next = await fetchStatusSnapshot(clients, env);
        if (cancelled) return;
        const prev = prevRef.current;
        if (prev) {
          const changed = diffSnapshots(prev, next);
          if (changed.size > 0) {
            setFlashes(changed);
            setTimeout(() => {
              if (!cancelled) setFlashes(new Map());
            }, FLASH_MS);
          }
          setEvents((existing) => [...deriveEvents(prev, next), ...existing].slice(0, MAX_EVENTS));
          setTracker((t) => nextTracker(t, prev, next));
        }
        prevRef.current = next;
        lastFetch.current = Date.now();
        setSnap(next);
        setPollError(null);
      } catch (e) {
        if (!cancelled) setPollError((e as Error).message);
      } finally {
        inFlight.current = false;
      }
    };
    void tick();
    const poll = setInterval(() => void tick(), POLL_MS);
    const clock = setInterval(() => setNow(Date.now()), 1000);
    return () => {
      cancelled = true;
      clearInterval(poll);
      clearInterval(clock);
    };
  }, [clients, env]);

  if (!snap) {
    return (
      <Box padding={1}>
        <Text dimColor>{pollError ? `⚠ ${pollError} — retrying…` : 'Fetching status…'}</Text>
      </Box>
    );
  }

  const svc = snap.service;
  const agoS = Math.max(0, Math.round((now - lastFetch.current) / 1000));
  const nextS = Math.max(0, Math.ceil((lastFetch.current + POLL_MS - now) / 1000));
  const deploying = isRolloutActive(snap);
  const countGlyph = svc.running >= svc.desired ? '✓' : '◐';

  return (
    <Box flexDirection="column" paddingX={1} paddingY={1}>
      <Box justifyContent="space-between">
        <Text>
          <Text bold color="cyan">
            {env.label} backend
          </Text>
          {deploying && <Text color="yellow"> ● deploying</Text>}
        </Text>
        <Text dimColor>
          updated {agoS}s ago · next in {nextS}s
        </Text>
      </Box>
      {pollError && <Text color="yellow">⚠ poll failed — showing last data, retrying: {pollError}</Text>}
      <Box height={1} />

      {(deploying || tracker.roll !== 'pending') && (
        <Box flexDirection="column" marginBottom={1}>
          <Text dimColor>rollout stages</Text>
          <Box>
            <Stage name="register" phase={tracker.register} />
            <Stage name="roll" phase={tracker.roll} />
            <Stage name="verify" phase={tracker.verify} />
            <Stage name="smoke" phase={tracker.smoke} />
            <Stage name="prune" phase={tracker.prune} />
          </Box>
        </Box>
      )}

      <Box flexDirection="column">
        <Text>
          <Text color="blueBright">service</Text>{'   '}
          <Flash id="service.status" flashes={flashes}>{svc.status}</Flash>{'   '}
          <Flash id="service.counts" flashes={flashes}>
            {countGlyph} {svc.running}/{svc.desired} running
          </Flash>{'   '}
          <Text color="blueBright">rollout</Text>{' '}
          <Flash id="service.rollout" flashes={flashes}>{svc.rollout}</Flash>
        </Text>
        <Text>
          <Text color="blueBright">taskDef</Text>{'   '}
          <Flash id="service.taskDef" flashes={flashes}>{shortArn(svc.taskDef)}</Flash>
        </Text>
        {snap.image && (
          <Text>
            <Text color="blueBright">image</Text>{'     '}
            <Flash id="image" flashes={flashes}>
              {snap.image.tag} (sha {snap.image.sha})
            </Flash>
          </Text>
        )}
        <Text>
          <Text color="blueBright">breaker</Text>{'   '}
          <Flash id="breaker" flashes={flashes}>
            {svc.circuitBreakerEnabled ? 'enabled' : 'disabled (INFRA-GAP-14)'}
          </Flash>
        </Text>
        <Text>
          <Text color="blueBright">rds</Text>{'       '}
          <Flash id="rds" flashes={flashes}>
            {snap.rds.status === 'available' ? '✓' : '◐'} {snap.rds.status}
          </Flash>
        </Text>
        {snap.tasks.map((task) => (
          <Text key={task.taskArn}>
            <Text color="blueBright">task</Text>{'      '}
            <Flash id={`task:${task.taskArn}`} flashes={flashes}>
              {task.health === 'HEALTHY' ? '✓' : '◐'} {task.lastStatus}/{task.health} {task.startedAt ?? ''}
            </Flash>
          </Text>
        ))}
        {snap.health.results.map((result) => (
          <Text key={result.path}>
            <Text color="blueBright">http</Text>{'      '}
            <Flash id={`http:${result.path}`} flashes={flashes}>
              /{result.path} {result.ok ? `✓ ${result.status}` : `✗ ${result.status || 'unreachable'}`}
            </Flash>
          </Text>
        ))}
      </Box>

      {events.length > 0 && (
        <Box flexDirection="column" marginTop={1}>
          <Text dimColor>{'┄'.repeat(56)}</Text>
          {events.map((event, i) => (
            <EventLine key={`${event.at}-${i}`} event={event} />
          ))}
        </Box>
      )}

      <Box marginTop={1}>
        <Text dimColor>Esc/q back to menu · Ctrl+C exit</Text>
      </Box>
    </Box>
  );
}

/** Mount the dashboard; resolve when the operator returns to the menu.
 * Ctrl+C exits the whole process (matching clack's cancel behavior). */
export async function runDashboard(clients: AwsClients, env: EnvConfig): Promise<void> {
  let reason: ExitReason = 'menu';
  const app = render(
    <Dashboard
      clients={clients}
      env={env}
      onExit={(r) => {
        reason = r;
        app.unmount();
      }}
    />,
    { exitOnCtrlC: false },
  );
  await app.waitUntilExit();
  if (reason === 'quit') process.exit(0);
}
```

- [ ] **Step 2: Wire the interactive menu**

In `src/index.ts`: add `import { runDashboard } from './ui/dashboard/Dashboard.js';` next to the other ui imports, and replace the `case 'status':` body:

```ts
    case 'status':
      // Command mode keeps the one-shot/JSON contract; the interactive menu
      // opens the live dashboard (Esc/q returns here).
      if (ctx.commandMode) await showStatus(clients, env, ctx.opts.json);
      else await runDashboard(clients, env);
      break;
```

- [ ] **Step 3: Truthful Consumers headers**

Run: `node scripts/pre-commit/check-header-consumers.mjs`
Fix every complaint it prints — expected: `commands/status.ts` must add `ui/dashboard/Dashboard.tsx` to its `Consumers:`; `ui/format.ts` must add the dashboard files (or already says `(many)`); `aws/clients.ts`/`config/environments.ts` are `(many)` hubs. Re-run until silent.

- [ ] **Step 4: Full gate**

Run: `npm run lint && npm run test:typecheck && npm test && npm run build`
Expected: all clean — 0 test failures, tsc emits `dist/ui/dashboard/Dashboard.js`.

- [ ] **Step 5: Commit**

```bash
git add src/ui/dashboard/Dashboard.tsx src/index.ts src/commands/status.ts src/ui/format.ts
git commit -m "feat(dashboard): Ink live status dashboard wired into the interactive menu"
```

(Only include `src/ui/format.ts` if Step 3 actually changed it.)

- [ ] **Step 6: Operator TTY verification (deferred to the user)**

Real-TTY check cannot run in this sandbox (precedent: clack wizard). The user runs `npm run dev` → Status: dashboard renders, refreshes ~7 s, Esc returns to menu, q returns to menu, Ctrl+C exits, and `uct status --json` still prints one line and exits. Record the outcome in the PR body.

---

### Task 5: Docs

**Files:**
- Modify: `docs/HOW-TO-USE.md`, `README.md`, `docs/README.md`, `docs/TUI-ROADMAP.md`, `docs/superpowers/specs/2026-07-05-live-status-dashboard-design.md`

- [ ] **Step 1: `docs/HOW-TO-USE.md`** — in "Everyday use: the interactive cockpit", replace the numbered list's first bullet-adjacent text for Status by appending after the numbered list:

```markdown
**Status is a live view.** Selecting it opens a dashboard that refreshes
every 7 seconds, flashes anything that changed, keeps a short event log of
what happened (rollout transitions, tasks coming and going, health flips),
and shows a register → roll → verify → smoke → prune stage tracker while a
rollout is converging. Press **Esc** or **q** to come back to the menu.
`uct status` / `uct status --json` from the command line are unchanged:
one snapshot, then exit.
```

- [ ] **Step 2: `README.md`** — in the Usage block, change the `uct status` comment line to:

```bash
uct status               # one-shot snapshot (interactive menu opens the LIVE dashboard instead)
```

- [ ] **Step 3: `docs/README.md`** — module map, under `└── ui/`, add:

```text
    ├── dashboard/
    │   ├── snapshot-diff.ts  pure diff/events/stage-inference for the live dashboard (all tested)
    │   └── Dashboard.tsx     Ink render layer + runDashboard (interactive Status)
```

- [ ] **Step 4: `docs/TUI-ROADMAP.md`** — change the Phase 1 heading line to `## Phase 1 — Live status dashboard  ✅ shipped` once Task 4's gate is green.

- [ ] **Step 5: Spec correction** — in `docs/superpowers/specs/2026-07-05-live-status-dashboard-design.md`, replace the dependency line `New runtime deps: \`ink\` (v5) + \`react\` (v18 peer).` with `New runtime deps: \`ink\` (v7) + \`react\` (v19 peer) — v5/v18 at design time; v7/v19 was current at implementation.` and note that `run.ts` was folded into `Dashboard.tsx` (single JSX file): append to the render-layer section: `(Implementation note: runDashboard lives in Dashboard.tsx rather than a separate run.ts — one JSX file.)`

- [ ] **Step 6: Full gate + commit**

```bash
npm run lint && npm run test:typecheck && npm test
git add docs/HOW-TO-USE.md README.md docs/README.md docs/TUI-ROADMAP.md docs/superpowers/specs/2026-07-05-live-status-dashboard-design.md
git commit -m "docs(dashboard): live Status view usage, module map, roadmap Phase 1 shipped"
```

---

## Self-Review Notes

- **Spec coverage:** trigger/exit keys (T4), 7 s poll + flash + event log + tracker (T3 logic, T4 render), command-mode unchanged (T2 keeps JSON shape; T4 guards on `ctx.commandMode`), resilience (T4 poll catch), deps/build (T1), testing strategy (T3 pure tests; T4 render untested by design + operator TTY step), docs (T5). Deviations from spec, both recorded in T5 Step 5: ink 7/react 19 instead of 5/18; `run.ts` folded into `Dashboard.tsx`.
- **Type consistency:** `StatusSnapshot` (T2) → consumed by T3/T4 under the same name; `ChangedFields`/`DashboardEvent`/`StageTrackerState`/`StagePhase`/`INITIAL_TRACKER` defined once in T3 and imported by T4; `runDashboard(clients, env)` produced in T4 and consumed in T4's own index wiring.
- **Known risk:** ink 7 API surface (`render` options, `useInput` key shape) is used narrowly (`exitOnCtrlC`, `key.escape`, `key.ctrl`) — all stable across ink 5→7. If tsc flags an ink typing mismatch, fix at the call site; do not pin back to ink 5.
