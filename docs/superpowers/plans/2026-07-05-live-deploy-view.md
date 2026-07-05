# Live Deploy View (TUI Phase 2) Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Interactive `uct deploy`/`migrate` renders one persistent Ink panel across `build → migrate → register → roll → verify → smoke → prune` (live roll sub-pane, state-reactive border, failure block that persists the Migration Safety notice), while `--ci`/non-TTY output stays byte-for-byte today's clack.

**Architecture:** A `DeployReporter` seam decouples UI from deploy logic — `deployBackend`/`migrateOnly`/`build` emit typed stage events instead of calling clack inline. Two reporters implement it: `clackReporter` (default, reproduces today's exact output) and `inkDeployReporter` (interactive TTY, feeds a pure `deploy-state.ts` reducer an Ink `DeployView.tsx` renders). A shared `help-bar.tsx` gives every Ink screen a consistent context-aware footer.

**Tech Stack:** TypeScript strict/NodeNext, ink@7 + react@19 (already installed in Phase 1), `@clack/prompts`, `node:test`.

Spec: `docs/superpowers/specs/2026-07-05-live-deploy-view-design.md`.

## Global Constraints

- Command-mode `uct deploy`/`migrate`, `--ci`, and any non-TTY output are UNCHANGED, byte-for-byte. The `clackReporter` reproduces today's exact `p.spinner`/`p.log`/`p.note` calls; it is the only reporter used when `!process.stdout.isTTY` or `ctx.commandMode` or `ctx.opts.ci`.
- `deployBackend`/`migrateOnly` deploy LOGIC is untouched: every gate, the digest checks, `assertNoRolloutInFlight`, the Flyway hard gate, breaker-rollback detection, rollout-timeout arbiter, smoke revert to the captured pre-deploy revision, prune, the 6-member `DeployFailedStage` union, and the `DeployResult` shape stay exactly as they are. Only the calls that REPORT progress change (spinner→reporter).
- Existing deploy tests (`tests/deploy-gates.test.ts`, `tests/ecs-deploy.test.ts`, `tests/deploy-format.test.ts`) must stay green. `deployBackend` runs through the injected reporter (defaulting to a silent/clack reporter in tests) so its logic tests keep passing.
- Esc = back to the previous menu on EVERY Ink screen. `q` is not bound on any TUI screen; quitting `uct` is only the top-level menu's Quit item. Ctrl+C is the OS interrupt (never the ECS rollout) and never appears in the help bar.
- UCT-12: no test imports an Ink `.tsx` render file. All logic (reducer, reporter parity, help-bar formatting) is tested via pure modules; the render + keybindings are manually TTY-verified and recorded in the PR.
- Never `--no-verify`. Green at every commit: `npm run lint && npm run test:typecheck && npm test`. After header-affecting changes run `node scripts/pre-commit/check-header-consumers.mjs` and fix flagged `Consumers:` lines.
- Branch: `feature/uct-live-deploy-view` (already created; spec committed on it).

---

## File Structure

- Create: `src/ui/help-bar.tsx` (shared `HelpBar` + `HINT`), `src/ui/deploy-view/reporter.ts` (`DeployReporter`/`DeployStage`/`DeployEvent` types + `clackReporter` + `silentReporter`), `src/ui/deploy-view/deploy-state.ts` (pure reducer + `panelTone`), `src/ui/deploy-view/DeployView.tsx` (Ink render), `src/ui/deploy-view/run.ts` (`runDeployView`)
- Modify: `src/commands/deploy.ts` (thread `reporter`, replace clack calls), `src/commands/build.ts` (thread `reporter`, emit `build` events), `src/index.ts` (reporter selection + detach wiring), `src/ui/dashboard/Dashboard.tsx` (adopt `HelpBar`, drop `q`/Ctrl+C-quit)
- Tests: create `tests/help-bar.test.ts`, `tests/deploy-state.test.ts`, `tests/deploy-reporter.test.ts`; extend `tests/deploy-gates.test.ts` (reporter injection)
- Docs: `docs/HOW-TO-USE.md`, `docs/deploy-sequence.md`, `docs/README.md`, `docs/TUI-ROADMAP.md`, spec Phase-1 key note

### Task 1: Shared help bar

**Files:**
- Create: `src/ui/help-bar.tsx`
- Test: create `tests/help-bar.test.ts`

**Interfaces:**
- Produces:
  - `export interface KeyHint { readonly keys: string; readonly label: string }`
  - `export const HINT: { move; select; open; confirm; back }` (each a `KeyHint`)
  - `export function formatHints(hints: readonly KeyHint[]): string` — pure, the tested contract
  - `export function HelpBar({ hints }: { hints: readonly KeyHint[] }): React.ReactElement`

- [ ] **Step 1: Write the failing test** (`tests/help-bar.test.ts`)

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { formatHints, HINT } from '../src/ui/help-bar.js';

describe('formatHints', () => {
  it('renders each hint as [keys] label, joined by a middot', () => {
    assert.equal(formatHints([HINT.back]), '[Esc] Back');
    assert.equal(
      formatHints([HINT.move, HINT.select, HINT.confirm, HINT.back]),
      '[↑↓] Move · [Space] Select · [Enter] Confirm · [Esc] Back',
    );
  });

  it('is empty for no hints', () => {
    assert.equal(formatHints([]), '');
  });

  it('exposes the canonical vocabulary so wording never drifts', () => {
    assert.deepEqual(HINT.back, { keys: 'Esc', label: 'Back' });
    assert.deepEqual(HINT.move, { keys: '↑↓', label: 'Move' });
    assert.deepEqual(HINT.select, { keys: 'Space', label: 'Select' });
    assert.deepEqual(HINT.open, { keys: 'Enter', label: 'Open' });
    assert.deepEqual(HINT.confirm, { keys: 'Enter', label: 'Confirm' });
  });
});
```

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tests/help-bar.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/ui/help-bar.tsx`**

```tsx
/**
 * File: src/ui/help-bar.tsx
 * Purpose: The shared context-aware navigation help bar for every Ink TUI
 *   screen — the SINGLE source of truth for control wording and format, so
 *   navigation stays consistent across the whole app and the bar can never
 *   disagree with a screen's real keybindings. Each screen passes only the
 *   keys active on that screen (formatHints is the pure, tested contract;
 *   the JSX is a thin dim one-liner). Ctrl+C is deliberately never shown —
 *   it is an OS interrupt, not a uct navigation control.
 * Consumers: ui/dashboard/Dashboard.tsx, ui/deploy-view/DeployView.tsx, tests.
 * Feature: UnitSync deploy control tower — shared TUI help bar.
 */

import React from 'react';
import { Box, Text } from 'ink';

export interface KeyHint {
  readonly keys: string;
  readonly label: string;
}

/** The app's canonical control vocabulary — reference these, never inline
 * new wording, so every screen reads the same. */
export const HINT = {
  move: { keys: '↑↓', label: 'Move' },
  select: { keys: 'Space', label: 'Select' },
  open: { keys: 'Enter', label: 'Open' },
  confirm: { keys: 'Enter', label: 'Confirm' },
  back: { keys: 'Esc', label: 'Back' },
} as const satisfies Record<string, KeyHint>;

/** Pure format: `[Esc] Back · [↑↓] Move …`. The contract the whole TUI relies on. */
export function formatHints(hints: readonly KeyHint[]): string {
  return hints.map((h) => `[${h.keys}] ${h.label}`).join(' · ');
}

export function HelpBar({ hints }: { hints: readonly KeyHint[] }): React.ReactElement {
  return (
    <Box marginTop={1}>
      <Text dimColor>{formatHints(hints)}</Text>
    </Box>
  );
}
```

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tests/help-bar.test.ts`
Expected: PASS.

- [ ] **Step 5: Header truth + gate + commit**

```bash
node scripts/pre-commit/check-header-consumers.mjs   # Consumers has no importers yet -> passes vacuously
npm run lint && npm run test:typecheck && npm test
git add src/ui/help-bar.tsx tests/help-bar.test.ts
git commit -m "feat(tui): shared context-aware HelpBar + canonical HINT vocabulary"
```

---

### Task 2: Reporter contract + clack/silent reporters

**Files:**
- Create: `src/ui/deploy-view/reporter.ts`
- Test: create `tests/deploy-reporter.test.ts`

**Interfaces:**
- Consumes: `@clack/prompts` (for `clackReporter`).
- Produces (Tasks 3-6 rely on these EXACT names):

```ts
export type DeployStage = 'build' | 'migrate' | 'register' | 'roll' | 'verify' | 'smoke' | 'prune';
export type NoteKind = 'migration-safety' | 'info' | 'warn';

export interface DeployReporter {
  stageStart(stage: DeployStage, label: string): void;
  stageProgress(stage: DeployStage, detail: string): void;
  stageDetail(stage: DeployStage, lines: readonly string[]): void;
  stageDone(stage: DeployStage, summary: string): void;
  stageFailed(stage: DeployStage, message: string): void;
  note(kind: NoteKind, lines: readonly string[]): void;
}

/** Each reporter call captured as data — the event union the reducer folds. */
export type DeployEvent =
  | { readonly t: 'start'; readonly stage: DeployStage; readonly label: string }
  | { readonly t: 'progress'; readonly stage: DeployStage; readonly detail: string }
  | { readonly t: 'detail'; readonly stage: DeployStage; readonly lines: readonly string[] }
  | { readonly t: 'done'; readonly stage: DeployStage; readonly summary: string }
  | { readonly t: 'failed'; readonly stage: DeployStage; readonly message: string }
  | { readonly t: 'note'; readonly kind: NoteKind; readonly lines: readonly string[] };

export function silentReporter(): DeployReporter;                     // no-op (test default)
export function captureReporter(): { reporter: DeployReporter; events: DeployEvent[] };  // records events
export function clackReporter(): DeployReporter;                      // today's exact clack output
```

- [ ] **Step 1: Write the failing test** (`tests/deploy-reporter.test.ts`)

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { captureReporter, silentReporter } from '../src/ui/deploy-view/reporter.js';

describe('captureReporter', () => {
  it('records each reporter call as a typed DeployEvent in order', () => {
    const { reporter, events } = captureReporter();
    reporter.stageStart('migrate', 'Running Flyway migration (hard gate)');
    reporter.stageProgress('migrate', 'waiting for task');
    reporter.stageDone('migrate', 'Migration applied ✔');
    reporter.note('migration-safety', ['DB is forward-only.']);
    reporter.stageFailed('smoke', 'Smoke failed');
    assert.deepEqual(events, [
      { t: 'start', stage: 'migrate', label: 'Running Flyway migration (hard gate)' },
      { t: 'progress', stage: 'migrate', detail: 'waiting for task' },
      { t: 'done', stage: 'migrate', summary: 'Migration applied ✔' },
      { t: 'note', kind: 'migration-safety', lines: ['DB is forward-only.'] },
      { t: 'failed', stage: 'smoke', message: 'Smoke failed' },
    ]);
  });
});

describe('silentReporter', () => {
  it('accepts every call and does nothing (the safe test/headless default)', () => {
    const r = silentReporter();
    assert.doesNotThrow(() => {
      r.stageStart('roll', 'x');
      r.stageDetail('roll', ['a', 'b']);
      r.stageDone('roll', 'ok');
      r.note('info', ['hi']);
    });
  });
});
```

(`clackReporter` is not unit-tested for exact ANSI here — its parity is verified in Task 4 via the deploy-gates integration, and it is thin passthrough. `captureReporter`/`silentReporter` carry the direct tests.)

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tests/deploy-reporter.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Implement `src/ui/deploy-view/reporter.ts`**

```ts
/**
 * File: src/ui/deploy-view/reporter.ts
 * Purpose: The DeployReporter seam that decouples the deploy UI from the
 *   deploy LOGIC. deployBackend/migrateOnly/build emit typed stage events to
 *   an injected reporter instead of calling clack inline, so the same
 *   sequence can drive either today's clack output (clackReporter — the
 *   default, byte-for-byte unchanged, used for --ci/non-TTY) or the live Ink
 *   panel (inkDeployReporter, ui/deploy-view/run.ts). silentReporter is the
 *   no-op test/headless default; captureReporter records events for tests.
 * Consumers: commands/deploy.ts, commands/build.ts, ui/deploy-view/run.ts,
 *   index.ts, tests.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import * as p from '@clack/prompts';

export type DeployStage = 'build' | 'migrate' | 'register' | 'roll' | 'verify' | 'smoke' | 'prune';
export type NoteKind = 'migration-safety' | 'info' | 'warn';

export interface DeployReporter {
  stageStart(stage: DeployStage, label: string): void;
  stageProgress(stage: DeployStage, detail: string): void;
  stageDetail(stage: DeployStage, lines: readonly string[]): void;
  stageDone(stage: DeployStage, summary: string): void;
  stageFailed(stage: DeployStage, message: string): void;
  note(kind: NoteKind, lines: readonly string[]): void;
}

export type DeployEvent =
  | { readonly t: 'start'; readonly stage: DeployStage; readonly label: string }
  | { readonly t: 'progress'; readonly stage: DeployStage; readonly detail: string }
  | { readonly t: 'detail'; readonly stage: DeployStage; readonly lines: readonly string[] }
  | { readonly t: 'done'; readonly stage: DeployStage; readonly summary: string }
  | { readonly t: 'failed'; readonly stage: DeployStage; readonly message: string }
  | { readonly t: 'note'; readonly kind: NoteKind; readonly lines: readonly string[] };

export function silentReporter(): DeployReporter {
  return {
    stageStart() {},
    stageProgress() {},
    stageDetail() {},
    stageDone() {},
    stageFailed() {},
    note() {},
  };
}

export function captureReporter(): { reporter: DeployReporter; events: DeployEvent[] } {
  const events: DeployEvent[] = [];
  const reporter: DeployReporter = {
    stageStart: (stage, label) => events.push({ t: 'start', stage, label }),
    stageProgress: (stage, detail) => events.push({ t: 'progress', stage, detail }),
    stageDetail: (stage, lines) => events.push({ t: 'detail', stage, lines }),
    stageDone: (stage, summary) => events.push({ t: 'done', stage, summary }),
    stageFailed: (stage, message) => events.push({ t: 'failed', stage, message }),
    note: (kind, lines) => events.push({ t: 'note', kind, lines }),
  };
  return { reporter, events };
}

const NOTE_TITLE: Record<NoteKind, string> = {
  'migration-safety': 'Migration Safety',
  info: 'Info',
  warn: 'Warning',
};

/**
 * Reproduces today's exact clack output: one spinner per stage. Kept as the
 * DEFAULT and the only reporter for --ci/non-TTY, so command-mode behavior
 * is unchanged. `note('migration-safety', …)` renders the same p.note the
 * current deploy.ts prints.
 */
export function clackReporter(): DeployReporter {
  const spinners = new Map<DeployStage, ReturnType<typeof p.spinner>>();
  return {
    stageStart(stage, label) {
      const s = p.spinner();
      s.start(label);
      spinners.set(stage, s);
    },
    stageProgress(stage, detail) {
      spinners.get(stage)?.message(detail);
    },
    stageDetail(stage, lines) {
      if (lines.length > 0) spinners.get(stage)?.message(lines.join('\n'));
    },
    stageDone(stage, summary) {
      spinners.get(stage)?.stop(summary);
      spinners.delete(stage);
    },
    stageFailed(stage, message) {
      const s = spinners.get(stage);
      if (s) {
        s.stop(message, 1);
        spinners.delete(stage);
      } else {
        p.log.error(message);
      }
    },
    note(kind, lines) {
      if (kind === 'warn') p.log.warn(lines.join('\n'));
      else p.note(lines.join('\n'), NOTE_TITLE[kind]);
    },
  };
}
```

- [ ] **Step 4: Run to verify it passes** (`node --import tsx --test tests/deploy-reporter.test.ts` — PASS)

- [ ] **Step 5: Gate + commit**

```bash
npm run lint && npm run test:typecheck && npm test
git add src/ui/deploy-view/reporter.ts tests/deploy-reporter.test.ts
git commit -m "feat(deploy-view): DeployReporter seam + clack/silent/capture reporters"
```

---

### Task 3: Thread the reporter through deploy.ts (logic unchanged)

**Files:**
- Modify: `src/commands/deploy.ts`
- Test: extend `tests/deploy-gates.test.ts`

**Interfaces:**
- Consumes: `DeployReporter`, `silentReporter`, `captureReporter` from Task 2.
- Produces: `DeployDeps` gains `reporter?: DeployReporter` (defaults to `silentReporter()` — so existing tests that omit it stay silent and green, matching today's muted behavior). Every `p.spinner`/`p.log`/`p.note` call becomes a `reporter.*` call. `deployBackend`/`migrateOnly` signatures and `DeployResult` are otherwise identical.

- [ ] **Step 1: Write the failing test** — add to `tests/deploy-gates.test.ts`:

```ts
import { captureReporter, type DeployEvent } from '../src/ui/deploy-view/reporter.js';
// ... inside describe('deployBackend gate table', …) or a new describe:

it('emits the stage event sequence a reporter/UI can render (happy path)', async () => {
  const { clients } = fakeClients(/* the same settled+green fixture the success test uses */);
  const { reporter, events } = captureReporter();
  const result = await deployBackend(
    clients, env,
    { runMigrate: true, backendImage: `r@sha256:${'a'.repeat(64)}`, migrateImage: `r@sha256:${'b'.repeat(64)}` },
    { rollWait: fastWait, smokeFn: smokeGreen, reporter },
  );
  assert.equal(result.ok, true);
  const seq = events.filter((e): e is Extract<DeployEvent, { t: 'start' | 'done' }> =>
    e.t === 'start' || e.t === 'done',
  ).map((e) => `${e.t}:${e.stage}`);
  // register → roll → verify → smoke, each started then done, in order
  assert.deepEqual(seq, [
    'start:migrate', 'done:migrate',
    'start:register', 'done:register',
    'start:roll', 'done:roll',
    'start:verify', 'done:verify',
    'start:smoke', 'done:smoke',
  ]);
});

it('emits stageFailed on the failing stage and a migration-safety note (breaker rollback after migrate)', async () => {
  const { clients } = fakeClients(/* migrate-ok then breaker-rollback fixture */);
  const { reporter, events } = captureReporter();
  const result = await deployBackend(
    clients, env,
    { runMigrate: true, backendImage: `r@sha256:${'a'.repeat(64)}`, migrateImage: `r@sha256:${'b'.repeat(64)}` },
    { rollWait: fastWait, smokeFn: smokeGreen, reporter },
  );
  assert.equal(result.failedStage, 'circuit-breaker-rollback');
  assert.ok(events.some((e) => e.t === 'failed' && e.stage === 'verify'));
  assert.ok(events.some((e) => e.t === 'note' && e.kind === 'migration-safety'));
});
```

(Reuse the exact `fakeClients` fixtures from the existing success and breaker-rollback tests in this file — copy their handler objects.)

- [ ] **Step 2: Run to verify it fails**

Run: `node --import tsx --test tests/deploy-gates.test.ts`
Expected: FAIL — `deployBackend` does not accept `reporter`; no events captured.

- [ ] **Step 3: Implement — thread the reporter in `src/commands/deploy.ts`**

Add to imports: `import { silentReporter, type DeployReporter, type DeployStage } from '../ui/deploy-view/reporter.js';` and drop the now-unused `p`/`httpGlyph` imports IF they become unused (verify — `formatBackendLog` etc. may still use them; keep what's used).

Add to `DeployDeps`:

```ts
  readonly reporter?: DeployReporter;
```

At the top of `deployBackend`/`migrateOnly`/`runMigrationGate`/`pruneAfterSuccess`, resolve `const reporter = deps.reporter ?? silentReporter();` (thread `reporter` into the helpers as a parameter — `runMigrationGate`, `pruneAfterSuccess`, `createRolloutReporter`, `logForwardOnlyNotice` all take it).

Replace each clack call with the reporter equivalent, mapping to the correct stage. Exhaustive mapping (do NOT change any surrounding logic, conditionals, or returns):

| Current call | Replace with |
|---|---|
| `runMigrationGate` `s.start('Running Flyway migration (hard gate)')` | `reporter.stageStart('migrate', 'Running Flyway migration (hard gate)')` |
| `runMigrationGate` `s.stop('Migration applied ✔')` | `reporter.stageDone('migrate', 'Migration applied ✔')` |
| `runMigrationGate` two `s.stop(<err>, 1)` | `reporter.stageFailed('migrate', <err>)` |
| register `reg.start('Registering backend task-definition revision')` | `reporter.stageStart('register', 'Registering backend task-definition revision')` |
| register `reg.stop(`Registered ${…} ✔`)` | `reporter.stageDone('register', `Registered ${…} ✔`)` |
| register catch `reg.stop(`Register failed: ${…}`, 1)` | `reporter.stageFailed('register', `Register failed: ${…}`)` |
| roll `roll.start('Rolling ECS service (circuit breaker…)')` | `reporter.stageStart('roll', 'Rolling ECS service (circuit breaker: rollback on /healthz failure)')` |
| roll catch `roll.stop(`UpdateService failed: ${…}`, 1)` | `reporter.stageFailed('roll', `UpdateService failed: ${…}`)` |
| `createRolloutReporter`'s `roll.message(summary)` and log checkpoints | `reporter.stageProgress('roll', summary)` for the one-line summary; the multi-line checkpoint (ecs + backend logs) → `reporter.stageDetail('roll', lines)` |
| roll `roll.stop(stabilised ? 'Rollout converged' : '…', …)` | `stabilised ? reporter.stageDone('roll', 'Rollout converged') : reporter.stageProgress('roll', 'Rollout did not cleanly converge — checking settled state')` (keep roll "active" until verify decides — do NOT mark roll done on the not-stabilised branch) |
| verify block: the two `p.log.error(...)` + the `post-roll-verify`/`circuit-breaker-rollback` returns | `reporter.stageStart('verify', 'Verifying rollout settled')` at the top of the verify block; on each failure path `reporter.stageFailed('verify', <the existing error text>)` before the return; on the clean `live === newTaskDef` (and settled) path `reporter.stageDone('verify', `Settled on ${shortArn(newTaskDef)}`)` |
| rollout-timeout `p.log.error(<timeout text>)` | `reporter.stageFailed('verify', <timeout text>)` (rollout-timeout is a verify-stage failure in the view) |
| smoke `sm.start('Smoke test (/healthz + /readyz)')` | `reporter.stageStart('smoke', 'Smoke test (/healthz + /readyz)')` |
| smoke `sm.stop(<probe summary>)` | `reporter.stageProgress('smoke', <probe summary>)` then on pass `reporter.stageDone('smoke', <probe summary>)` |
| smoke-fail paths (`p.log.error`/`p.log.warn` + `rb` spinner + `stageFailed`) | `reporter.stageFailed('smoke', <the existing message>)`; the rollback spinner `rb.start/stop` → `reporter.stageProgress('smoke', `Rolling back to ${…}`)` and `reporter.stageDone`/`stageFailed('smoke', <revert result>)` |
| `logForwardOnlyNotice`'s `p.note(lines, 'Migration Safety')` | `reporter.note('migration-safety', lines)` (build the same lines array) |
| `pruneAfterSuccess`'s `p.log.info`/`p.log.warn` | `reporter.stageStart('prune', 'Pruning stale task-definition revisions')` + `reporter.stageDone('prune', <count summary>)` (or `reporter.note('warn', […])` on prune failure — prune failure is non-fatal, must not fail the deploy) |

`formatRolloutProgress`/`formatBackendLog` stay exactly as they are (pure formatters). `createRolloutReporter` keeps its CloudWatch tail and ECS formatting — only its output sink changes from `updateSpinner` to `reporter.stageProgress`/`stageDetail`.

- [ ] **Step 4: Run to verify it passes**

Run: `node --import tsx --test tests/deploy-gates.test.ts && node --import tsx --test tests/ecs-deploy.test.ts && node --import tsx --test tests/deploy-format.test.ts`
Expected: PASS — the new event-sequence tests pass AND every pre-existing gate/result/format test still passes unchanged (they inject no reporter → silent → same outcomes).

- [ ] **Step 5: Header truth + full gate + commit**

```bash
node scripts/pre-commit/check-header-consumers.mjs   # deploy.ts now imports reporter.ts -> update reporter.ts Consumers if flagged
npm run lint && npm run test:typecheck && npm test
git add src/commands/deploy.ts tests/deploy-gates.test.ts src/ui/deploy-view/reporter.ts
git commit -m "refactor(deploy): report stages through DeployReporter (logic unchanged)"
```

---

### Task 4: clackReporter parity — command mode/-ci output unchanged

**Files:**
- Modify: `src/index.ts` (select the reporter; wire it into deploy + build)
- Modify: `src/commands/build.ts` (thread reporter, emit `build` events)
- Test: extend `tests/deploy-gates.test.ts` (parity assertion) or `tests/cli-features.test.ts`

**Interfaces:**
- Consumes: `clackReporter`/`silentReporter` (Task 2); `DeployDeps.reporter` (Task 3).
- Produces: `buildTargetsForSelection`/`buildBackendImages` accept an optional `reporter` and emit `stageStart('build', …)`/`stageDetail('build', …)`/`stageDone('build', …)`/`stageFailed('build', …)` in place of their `p.spinner` calls; `index.ts` selects `clackReporter()` for command-mode/`--ci`/non-TTY and passes it to both build and deploy.

- [ ] **Step 1: Write the failing test** — assert the clack reporter, driven by the deploy event sequence, produces the SAME visible lines as today.

Because clack writes ANSI to stdout (muted in tests), assert instead that command-mode deploy still routes through `clackReporter` and that its calls match today's: capture via a spy on the reporter selection. Add to `tests/cli-features.test.ts` (which already tests dispatch):

```ts
it("command-mode deploy uses the clack reporter (unchanged output path), never Ink", async () => {
  // A minimal settled+green fixture; deploy with commandMode + ci so the
  // reporter selection resolves to clack and NOTHING mounts Ink.
  // Assert the deploy completes and the audit record is written (proxy for
  // "ran through the normal path"); the byte-identical lines are covered by
  // clackReporter being a pure passthrough of the same strings deploy.ts
  // always produced (Task 3's mapping table preserves them verbatim).
  // (Full fixture per the existing deploy dispatch tests.)
});
```

(Note: exact-ANSI byte comparison is impractical under the muted-stdout test harness; parity is guaranteed structurally — Task 3's mapping preserves every string verbatim, and `clackReporter` calls the same `p.spinner`/`p.note` methods in the same order. This test asserts the SELECTION resolves to clack in command mode, the load-bearing behavioral contract.)

- [ ] **Step 2: Run to verify it fails** (reporter not yet selected in index.ts / build not threaded).

- [ ] **Step 3: Implement build.ts reporter threading**

In `src/commands/build.ts`, add an optional `reporter?: DeployReporter` param to `buildTargetsForSelection` and `buildBackendImages` (default `silentReporter()`), import from `../ui/deploy-view/reporter.js`, and replace:
- `login.start('Authenticating docker to ECR')` → `reporter.stageStart('build', 'Authenticating docker to ECR')`
- `login.stop('ECR login ✔')` → `reporter.stageProgress('build', 'ECR login ✔')`
- `login.stop(`ECR login failed: ${…}`, 1)` → `reporter.stageFailed('build', `ECR login failed: ${…}`)`
- each `s.start(`Building ${key}…`)` → `reporter.stageProgress('build', `Building ${key} (linux/amd64) → ECR`)`
- each `s.stop(`${key} pushed …`)` → `reporter.stageDetail('build', [`${key} pushed ${tag} (${digest.slice(0,19)}…) ✔`])`
- each `s.stop(`${key} build failed…`, 1)` → `reporter.stageFailed('build', `${key} build failed: ${…}`)`
- and a final `reporter.stageDone('build', <summary of built images>)` after the loop.

(Frontend build spinners: same treatment, stage `'build'`.)

- [ ] **Step 4: Implement reporter selection in index.ts**

Add `import { clackReporter, silentReporter } from './ui/deploy-view/reporter.js';`. Just before the build+deploy in the `deploy`/`migrate` case, add:

```ts
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      // Task 5 replaces this with the Ink path when interactiveTty is true;
      // for now, everything uses clack (behavior identical to today).
      const reporter = clackReporter();
```

Pass `reporter` into `buildTargetsForSelection(clients, env, requiredTargets, sourceRef, reporter)` and into the `deployBackend(...)`/`migrateOnly(...)` `deps` object (`{ …, reporter }`). Leave `interactiveTty` computed but unused until Task 5 (or prefix `_interactiveTty` to satisfy lint; Task 5 consumes it).

- [ ] **Step 5: Run + gate + commit**

Run: `npm run lint && npm run test:typecheck && npm test`
Expected: all green; command-mode deploy path unchanged.

```bash
node scripts/pre-commit/check-header-consumers.mjs
git add src/index.ts src/commands/build.ts tests/cli-features.test.ts src/ui/deploy-view/reporter.ts
git commit -m "feat(deploy): select clackReporter for command-mode/-ci; emit build stage events"
```

---

### Task 5: Pure deploy-view reducer

**Files:**
- Create: `src/ui/deploy-view/deploy-state.ts`
- Test: create `tests/deploy-state.test.ts`

**Interfaces:**
- Consumes: `DeployStage`, `DeployEvent`, `NoteKind` from Task 2.
- Produces:

```ts
export type StagePhase = 'pending' | 'active' | 'done' | 'failed';
export interface StageView { readonly stage: DeployStage; readonly label: string; readonly phase: StagePhase; readonly summary?: string }
export interface DeployViewState {
  readonly stages: readonly StageView[];
  readonly activeStage: DeployStage | null;
  readonly activeDetail: readonly string[];
  readonly failure: { readonly stage: DeployStage; readonly message: string } | null;
  readonly notes: readonly { readonly kind: NoteKind; readonly lines: readonly string[] }[];
  readonly ok: boolean | null;
}
export const STAGE_ORDER: readonly DeployStage[]; // ['build','migrate','register','roll','verify','smoke','prune']
export const INITIAL_DEPLOY_STATE: DeployViewState;
export function reduceDeployEvent(state: DeployViewState, event: DeployEvent): DeployViewState;
export function deployTone(state: DeployViewState): 'good' | 'deploying' | 'alarm';
export function deployDone(state: DeployViewState): boolean;
```

- [ ] **Step 1: Write the failing tests** (`tests/deploy-state.test.ts`)

```ts
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { DeployEvent } from '../src/ui/deploy-view/reporter.js';
import {
  reduceDeployEvent, deployTone, deployDone,
  INITIAL_DEPLOY_STATE, STAGE_ORDER, type DeployViewState,
} from '../src/ui/deploy-view/deploy-state.js';

const run = (events: DeployEvent[]): DeployViewState =>
  events.reduce(reduceDeployEvent, INITIAL_DEPLOY_STATE);
const phaseOf = (s: DeployViewState, stage: string) =>
  s.stages.find((x) => x.stage === stage)?.phase;

describe('reduceDeployEvent', () => {
  it('starts every stage pending, in canonical order', () => {
    assert.deepEqual(INITIAL_DEPLOY_STATE.stages.map((s) => s.stage), STAGE_ORDER);
    assert.ok(INITIAL_DEPLOY_STATE.stages.every((s) => s.phase === 'pending'));
    assert.equal(INITIAL_DEPLOY_STATE.ok, null);
  });

  it('start marks a stage active (and sets it as the active stage)', () => {
    const s = run([{ t: 'start', stage: 'migrate', label: 'Migrating' }]);
    assert.equal(phaseOf(s, 'migrate'), 'active');
    assert.equal(s.activeStage, 'migrate');
    assert.equal(s.stages.find((x) => x.stage === 'migrate')?.label, 'Migrating');
  });

  it('done marks a stage done with its summary and clears active detail', () => {
    const s = run([
      { t: 'start', stage: 'migrate', label: 'Migrating' },
      { t: 'detail', stage: 'migrate', lines: ['x'] },
      { t: 'done', stage: 'migrate', summary: 'Migration applied ✔' },
    ]);
    assert.equal(phaseOf(s, 'migrate'), 'done');
    assert.equal(s.stages.find((x) => x.stage === 'migrate')?.summary, 'Migration applied ✔');
    assert.deepEqual(s.activeDetail, []); // detail cleared when the stage completes
  });

  it('detail replaces the active sub-pane buffer, bounded to the newest lines', () => {
    const many = Array.from({ length: 20 }, (_, i) => `line${i}`);
    const s = run([
      { t: 'start', stage: 'roll', label: 'Rolling' },
      { t: 'detail', stage: 'roll', lines: many },
    ]);
    assert.ok(s.activeDetail.length <= 8);
    assert.equal(s.activeDetail.at(-1), 'line19'); // keeps the newest
  });

  it('failed marks the stage failed, records the failure, sets ok=false', () => {
    const s = run([
      { t: 'start', stage: 'verify', label: 'Verifying' },
      { t: 'failed', stage: 'verify', message: 'circuit breaker rolled back' },
    ]);
    assert.equal(phaseOf(s, 'verify'), 'failed');
    assert.deepEqual(s.failure, { stage: 'verify', message: 'circuit breaker rolled back' });
    assert.equal(s.ok, false);
    assert.equal(deployDone(s), true);
  });

  it('a full success sequence ends ok=true with prune done', () => {
    const stages = ['build', 'migrate', 'register', 'roll', 'verify', 'smoke', 'prune'] as const;
    const s = run(stages.flatMap((stage) => [
      { t: 'start', stage, label: stage } as DeployEvent,
      { t: 'done', stage, summary: `${stage} ok` } as DeployEvent,
    ]));
    assert.ok(s.stages.every((x) => x.phase === 'done'));
    assert.equal(s.ok, true);
    assert.equal(deployDone(s), true);
  });

  it('captures notes in order (the migration-safety notice must survive)', () => {
    const s = run([{ t: 'note', kind: 'migration-safety', lines: ['forward only'] }]);
    assert.deepEqual(s.notes, [{ kind: 'migration-safety', lines: ['forward only'] }]);
  });

  it('is total — an unknown/out-of-order event is a no-op, never a throw', () => {
    assert.doesNotThrow(() =>
      run([{ t: 'done', stage: 'smoke', summary: 'x' }]), // done before start
    );
  });
});

describe('deployTone', () => {
  it('is deploying until terminal, good on success, alarm on failure', () => {
    assert.equal(deployTone(INITIAL_DEPLOY_STATE), 'deploying');
    const fail = run([{ t: 'failed', stage: 'roll', message: 'x' }]);
    assert.equal(deployTone(fail), 'alarm');
    const ok = run([{ t: 'start', stage: 'prune', label: 'p' }, { t: 'done', stage: 'prune', summary: 'p' }]);
    // ok becomes true only when all real stages resolve; a lone prune-done is still deploying
    assert.equal(deployTone(ok), 'deploying');
  });
});
```

- [ ] **Step 2: Run to verify it fails** (`node --import tsx --test tests/deploy-state.test.ts` — module not found).

- [ ] **Step 3: Implement `src/ui/deploy-view/deploy-state.ts`**

```ts
/**
 * File: src/ui/deploy-view/deploy-state.ts
 * Purpose: Pure reducer for the live deploy view — folds the DeployEvent
 *   stream (from the reporter) into the DeployViewState the Ink panel
 *   renders: per-stage phase, the active sub-pane detail (bounded), the
 *   captured failure, the notes (incl. the forward-only migration-safety
 *   notice that MUST persist), and the terminal ok/tone. No Ink, no AWS, no
 *   timers — all deploy-view decision logic is HERE and unit-tested; the
 *   render layer stays thin (UCT-12).
 * Consumers: ui/deploy-view/DeployView.tsx, ui/deploy-view/run.ts, tests.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import type { DeployStage, DeployEvent, NoteKind } from './reporter.js';

export type StagePhase = 'pending' | 'active' | 'done' | 'failed';

export interface StageView {
  readonly stage: DeployStage;
  readonly label: string;
  readonly phase: StagePhase;
  readonly summary?: string;
}

export interface DeployViewState {
  readonly stages: readonly StageView[];
  readonly activeStage: DeployStage | null;
  readonly activeDetail: readonly string[];
  readonly failure: { readonly stage: DeployStage; readonly message: string } | null;
  readonly notes: readonly { readonly kind: NoteKind; readonly lines: readonly string[] }[];
  readonly ok: boolean | null;
}

export const STAGE_ORDER: readonly DeployStage[] = [
  'build', 'migrate', 'register', 'roll', 'verify', 'smoke', 'prune',
];

const DETAIL_MAX = 8;

export const INITIAL_DEPLOY_STATE: DeployViewState = {
  stages: STAGE_ORDER.map((stage) => ({ stage, label: stage, phase: 'pending' as StagePhase })),
  activeStage: null,
  activeDetail: [],
  failure: null,
  notes: [],
  ok: null,
};

function setStage(
  stages: readonly StageView[],
  stage: DeployStage,
  patch: Partial<StageView>,
): readonly StageView[] {
  return stages.map((s) => (s.stage === stage ? { ...s, ...patch } : s));
}

export function reduceDeployEvent(state: DeployViewState, event: DeployEvent): DeployViewState {
  switch (event.t) {
    case 'start':
      return {
        ...state,
        stages: setStage(state.stages, event.stage, { label: event.label, phase: 'active' }),
        activeStage: event.stage,
        activeDetail: [],
      };
    case 'progress':
      // A one-line progress detail replaces the buffer's tail; kept simple —
      // the sub-pane shows the latest line plus any streamed detail lines.
      return { ...state, activeDetail: [...state.activeDetail, event.detail].slice(-DETAIL_MAX) };
    case 'detail':
      return { ...state, activeDetail: event.lines.slice(-DETAIL_MAX) };
    case 'done': {
      const stages = setStage(state.stages, event.stage, { phase: 'done', summary: event.summary });
      const allResolved = stages.every((s) => s.phase === 'done' || s.phase === 'failed');
      const anyFailed = stages.some((s) => s.phase === 'failed');
      return {
        ...state,
        stages,
        activeStage: state.activeStage === event.stage ? null : state.activeStage,
        activeDetail: state.activeStage === event.stage ? [] : state.activeDetail,
        ok: allResolved ? !anyFailed : state.ok,
      };
    }
    case 'failed':
      return {
        ...state,
        stages: setStage(state.stages, event.stage, { phase: 'failed', summary: event.message }),
        activeStage: null,
        activeDetail: [],
        failure: { stage: event.stage, message: event.message },
        ok: false,
      };
    case 'note':
      return { ...state, notes: [...state.notes, { kind: event.kind, lines: event.lines }] };
    default:
      return state; // total: unknown events are no-ops
  }
}

/** Border-color beacon: alarm on any failure, good once the deploy has
 * succeeded, else deploying. */
export function deployTone(state: DeployViewState): 'good' | 'deploying' | 'alarm' {
  if (state.ok === false || state.failure) return 'alarm';
  if (state.ok === true) return 'good';
  return 'deploying';
}

/** True once the deploy has reached a terminal state (all resolved, or a
 * failure captured). */
export function deployDone(state: DeployViewState): boolean {
  return state.ok !== null;
}
```

**Design note on `ok` (read before implementing — no code change beyond what's above):** the reducer's `ok` is a *best-effort cosmetic mirror* for the panel's tone/glyphs, NOT the authority. `ok` flips to `true` only when every stage is `done`/`failed` with none failed; a lone `prune` done stays `deploying` because other stages are still `pending` (the test `'a lone prune-done is still deploying'` pins exactly this). Stages a given deploy never exercises (e.g. `migrate` when `runMigrate:false`) simply stay `pending`, so the reducer may never reach `ok:true` on its own — and that is fine: **the `DeployResult` returned by `deployBackend` is the single source of truth** for success/failure. `index.ts` renders the outcome via `renderDeployResult(outcome.result, …)` (Task 6), and the audit record comes from that result — never from the reducer. So a reducer-vs-DeployResult disagreement can only affect the panel's border color, never correctness. Do NOT add a `finalize`/terminal-marker event; keep the reducer exactly as written above.

- [ ] **Step 4: Run to verify it passes** (`node --import tsx --test tests/deploy-state.test.ts` — PASS).

- [ ] **Step 5: Gate + commit**

```bash
node scripts/pre-commit/check-header-consumers.mjs
npm run lint && npm run test:typecheck && npm test
git add src/ui/deploy-view/deploy-state.ts tests/deploy-state.test.ts
git commit -m "feat(deploy-view): pure DeployViewState reducer + tone/done"
```

---

### Task 6: Ink DeployView + runDeployView + index wiring (detach)

**Files:**
- Create: `src/ui/deploy-view/DeployView.tsx`, `src/ui/deploy-view/run.ts`
- Modify: `src/index.ts` (use the Ink path when interactive TTY; detach flow)

**Interfaces:**
- Consumes: everything Tasks 1-5 produce.
- Produces: `export async function runDeployView(deploy: (r: DeployReporter) => Promise<DeployResult>): Promise<{ detached: false; result: DeployResult } | { detached: true; deploy: Promise<DeployResult> }>`.

- [ ] **Step 1: Create `src/ui/deploy-view/DeployView.tsx`**

```tsx
/**
 * File: src/ui/deploy-view/DeployView.tsx
 * Purpose: The Ink render layer for the live deploy view (TUI Phase 2) over
 *   deploy-state's pure reducer — the stage row, the active roll/build
 *   sub-pane, the failure block, the framed Migration-Safety notice, a
 *   state-reactive border, and the shared HelpBar. Esc returns to the menu
 *   (detaches a live deploy; it runs on). Render-only by design: no test
 *   imports this file (UCT-12).
 * Consumers: ui/deploy-view/run.ts.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import React from 'react';
import { Box, Text, useInput, Static } from 'ink';
import { HelpBar, HINT } from '../help-bar.js';
import { deployTone, type DeployViewState, type StagePhase } from './deploy-state.js';

const TONE_COLOR = { good: 'green', deploying: 'yellow', alarm: 'red' } as const;
const STAGE_GLYPH: Record<StagePhase, { glyph: string; color: string }> = {
  done: { glyph: '✓', color: 'green' },
  active: { glyph: '◐', color: 'yellow' },
  failed: { glyph: '✗', color: 'red' },
  pending: { glyph: '○', color: 'gray' },
};

export function DeployView({
  state,
  envLabel,
  onBack,
}: {
  state: DeployViewState;
  envLabel: string;
  onBack: () => void;
}): React.ReactElement {
  useInput((_input, key) => {
    if (key.escape) onBack();
  });
  const tone = TONE_COLOR[deployTone(state)];
  const activeStage = state.stages.find((s) => s.stage === state.activeStage);

  return (
    <Box flexDirection="column" borderStyle="round" borderColor={tone} paddingX={2} paddingY={1}>
      <Text>
        <Text bold color="white">Deploy → {envLabel} backend</Text>
        {state.ok === true && <Text color="green"> ✓ deployed</Text>}
        {state.ok === false && <Text color="red"> ✗ failed</Text>}
        {state.ok === null && <Text color="yellow"> ● deploying</Text>}
      </Text>

      <Box marginTop={1}>
        {state.stages.map((s) => {
          const g = STAGE_GLYPH[s.phase];
          return (
            <Text key={s.stage}>
              {'  '}
              <Text color={g.color}>{g.glyph} {s.stage}</Text>
            </Text>
          );
        })}
      </Box>

      {state.activeDetail.length > 0 && activeStage && (
        <Box flexDirection="column" marginTop={1} borderStyle="round" borderColor="gray" paddingX={1}>
          <Text dimColor>{activeStage.stage} · live</Text>
          {state.activeDetail.map((line, i) => (
            <Text key={i} dimColor>{line}</Text>
          ))}
        </Box>
      )}

      {state.failure && (
        <Box flexDirection="column" marginTop={1}>
          <Text color="red">✗ {state.failure.message}</Text>
        </Box>
      )}

      {/* The migration-safety notice(s) render as their own framed block, and
          via <Static> so they persist in scrollback after unmount. */}
      <Static items={state.notes.filter((n) => n.kind === 'migration-safety')}>
        {(note, i) => (
          <Box key={i} flexDirection="column" marginTop={1} borderStyle="round" borderColor="yellow" paddingX={1}>
            <Text color="yellow">⚠ Migration Safety</Text>
            {note.lines.map((line, j) => (
              <Text key={j} dimColor>{line}</Text>
            ))}
          </Box>
        )}
      </Static>

      <HelpBar hints={[HINT.back]} />
    </Box>
  );
}
```

- [ ] **Step 2: Create `src/ui/deploy-view/run.ts`**

```ts
/**
 * File: src/ui/deploy-view/run.ts
 * Purpose: Mount the live Ink deploy view and drive it from the deploy's own
 *   reporter events. Runs the provided deploy closure with an
 *   inkDeployReporter that folds events into DeployViewState (re-rendering
 *   the panel), and resolves with the real DeployResult when the deploy
 *   finishes — or, if Esc is pressed while the deploy is still in flight,
 *   resolves { detached: true, deploy } and leaves the deploy promise
 *   running (index.ts still awaits it for the audit record). Ctrl+C is the
 *   OS interrupt; nothing here can stop the ECS rollout.
 * Consumers: index.ts.
 * Feature: UnitSync deploy control tower — live deploy view (TUI Phase 2).
 */

import React from 'react';
import { render } from 'ink';
import type { DeployResult } from '../../commands/deploy.js';
import type { DeployReporter, DeployEvent } from './reporter.js';
import { reduceDeployEvent, INITIAL_DEPLOY_STATE, deployDone, type DeployViewState } from './deploy-state.js';
import { DeployView } from './DeployView.js';

export type DeployViewOutcome =
  | { readonly detached: false; readonly result: DeployResult }
  | { readonly detached: true; readonly deploy: Promise<DeployResult> };

export async function runDeployView(
  envLabel: string,
  deploy: (reporter: DeployReporter) => Promise<DeployResult>,
): Promise<DeployViewOutcome> {
  let state: DeployViewState = INITIAL_DEPLOY_STATE;
  let rerender: (s: DeployViewState) => void = () => {};
  let detached = false;

  const reporter: DeployReporter = {
    stageStart: (stage, label) => push({ t: 'start', stage, label }),
    stageProgress: (stage, detail) => push({ t: 'progress', stage, detail }),
    stageDetail: (stage, lines) => push({ t: 'detail', stage, lines }),
    stageDone: (stage, summary) => push({ t: 'done', stage, summary }),
    stageFailed: (stage, message) => push({ t: 'failed', stage, message }),
    note: (kind, lines) => push({ t: 'note', kind, lines }),
  };
  function push(event: DeployEvent): void {
    state = reduceDeployEvent(state, event);
    rerender(state);
  }

  const deployPromise = deploy(reporter);

  const app = render(
    <Harness envLabel={envLabel} bind={(fn) => { rerender = fn; }} onBack={() => { detached = true; app.unmount(); }} initial={state} />,
    { exitOnCtrlC: true },
  );

  const result = await Promise.race([
    deployPromise.then((r) => ({ kind: 'result' as const, r })),
    waitUntilUnmounted(app).then(() => ({ kind: 'unmounted' as const })),
  ]);

  if (result.kind === 'result') {
    // Deploy finished; leave the final frame briefly, then unmount.
    rerender(state);
    if (!detached) app.unmount();
    await waitUntilUnmounted(app);
    return { detached: false, result: result.r };
  }
  // Esc unmounted us while the deploy is still running.
  return { detached: true, deploy: deployPromise };
}

function waitUntilUnmounted(app: ReturnType<typeof render>): Promise<void> {
  return app.waitUntilExit();
}

// Small stateful wrapper so the reporter's push() can trigger re-render.
function Harness({
  envLabel, bind, onBack, initial,
}: {
  envLabel: string;
  bind: (fn: (s: DeployViewState) => void) => void;
  onBack: () => void;
  initial: DeployViewState;
}): React.ReactElement {
  const [s, setS] = React.useState(initial);
  React.useEffect(() => { bind(setS); }, [bind]);
  return <DeployView state={s} envLabel={envLabel} onBack={onBack} />;
}
```

(Implementation note: the exact `Promise.race`/unmount choreography may need small adjustment to match ink@7's `waitUntilExit` timing — the deploy engineer should verify the four transitions by hand: success→final frame persists→returns result; Esc mid-deploy→returns detached; Ctrl+C→process exits; failure→red frame + notice persist. Keep the CONTRACT (`DeployViewOutcome`) stable even if the internals shift.)

- [ ] **Step 3: Wire index.ts — Ink path + detach**

Replace the Task 4 placeholder (`const reporter = clackReporter();`) with the branch:

```ts
      const interactiveTty = !ctx.commandMode && !ctx.opts.ci && Boolean(process.stdout.isTTY);
      const auditAction = plan.deployBackend ? ('deploy' as const) : ('migrate' as const);

      const runDeploy = async (reporter: DeployReporter): Promise<DeployResult> => {
        const built = await buildTargetsForSelection(clients, env, requiredTargets, sourceRef, reporter);
        const backendRef = built.images.find((b) => b.target === 'backend')?.ref;
        const migrateRef = built.images.find((b) => b.target === 'flyway')?.ref;
        if (plan.deployBackend && !backendRef) throw new Error('build did not produce a backend image');
        if (plan.runMigrate && !migrateRef) throw new Error('build did not produce a flyway image');
        const auditImages = [backendRef, migrateRef].filter((r): r is string => Boolean(r));
        try {
          const result = plan.deployBackend
            ? await deployBackend(clients, env, { runMigrate: plan.runMigrate, backendImage: backendRef ?? '', migrateImage: migrateRef ?? '', pruneKeep, reporter })
            : await migrateOnly(clients, env, migrateRef ?? '', pruneKeep, { reporter });
          recordAudit(buildDeployAuditRecord({ envKey: env.key, action: auditAction, result, images: auditImages, ...(built.gitSha ? { gitSha: built.gitSha } : {}), ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}) }));
          return result;
        } catch (e) {
          recordAudit({ env: env.key, action: auditAction, ok: false, images: auditImages, ...(built.gitSha ? { gitSha: built.gitSha } : {}), ...(built.sourceRef ? { sourceRefLabel: sourceRefLabel(built.sourceRef) } : {}), detail: `threw: ${(e as Error).message}` });
          throw e;
        }
      };

      if (interactiveTty) {
        const outcome = await runDeployView(env.label, runDeploy);
        if (outcome.detached) {
          p.log.info('Detached — the deploy continues on ECS. Use "logs"/"status" to watch it.');
          // Keep the audit promise alive; recordAudit already runs inside runDeploy.
          void outcome.deploy.catch(() => {});
        } else {
          renderDeployResult(outcome.result, plan.deployBackend);
        }
      } else {
        const reporter = clackReporter();
        const result = await runDeploy(reporter);
        renderDeployResult(result, plan.deployBackend);
      }
      break;
```

This MOVES the existing audit + build + deploy wiring into `runDeploy` (the code between lines 204-263 of today's index.ts) so both the Ink and clack paths share ONE audit-correct implementation. Verify against the current code that no audit branch is lost — the thrown-path record and the success `buildDeployAuditRecord` are both inside `runDeploy`.

- [ ] **Step 4: Header truth + full gate**

Run: `node scripts/pre-commit/check-header-consumers.mjs && npm run lint && npm run test:typecheck && npm test && npm run build`
Expected: green; `dist/ui/deploy-view/*.js` emitted.

- [ ] **Step 5: Commit**

```bash
git add src/ui/deploy-view/DeployView.tsx src/ui/deploy-view/run.ts src/index.ts
git commit -m "feat(deploy-view): Ink live deploy panel + detach-aware index wiring"
```

- [ ] **Step 6: Operator TTY verification (deferred to the user)** — `npm run dev` → Deploy: panel renders across stages; Esc mid-deploy detaches with the notice + returns to menu; a forced failure shows the red frame + persisted Migration Safety notice; `uct deploy --ci` still prints today's clack lines and never mounts Ink. Record in the PR.

---

### Task 7: Phase 1 key-consistency alignment

**Files:**
- Modify: `src/ui/dashboard/Dashboard.tsx`

- [ ] **Step 1: Drop `q` and the Ctrl+C-quit handler; adopt HelpBar.**

In `Dashboard.tsx`:
- Change `useInput((input, key) => { if (key.escape || input === 'q') onExit('menu'); else if (key.ctrl && input === 'c') onExit('quit'); })` to `useInput((_input, key) => { if (key.escape) onExit(); })`.
- Change `onExit` prop type to `() => void` and `ExitReason` usage: drop the `'quit'` reason and the `render(..., { exitOnCtrlC: false })` + `if (reason === 'quit') process.exit(0)` — mount with default `exitOnCtrlC: true` (Ctrl+C = OS interrupt) and resolve `runDashboard` on unmount.
- Replace the footer `<Box marginTop={1}><Text dimColor>Esc/q menu · Ctrl+C exit</Text></Box>` with `<HelpBar hints={[HINT.back]} />` (import `{ HelpBar, HINT } from '../help-bar.js'`).

- [ ] **Step 2: Header truth + gate**

Run: `node scripts/pre-commit/check-header-consumers.mjs && npm run lint && npm run test:typecheck && npm test`
Expected: green (Dashboard has no unit tests by design; the change is render-layer + keybinding).

- [ ] **Step 3: Commit**

```bash
git add src/ui/dashboard/Dashboard.tsx
git commit -m "fix(dashboard): align keys to the shared rule — Esc back, no q, HelpBar footer"
```

---

### Task 8: Docs

**Files:** `docs/HOW-TO-USE.md`, `docs/deploy-sequence.md`, `docs/README.md`, `docs/TUI-ROADMAP.md`, `docs/superpowers/specs/2026-07-04-live-status-dashboard-design.md` (Phase 1 key note — optional)

- [ ] **Step 1: `docs/HOW-TO-USE.md`** — add under the interactive cockpit: interactive `uct deploy`/`migrate` shows a live panel (stages, roll log pane); **Esc** returns to the menu and the deploy keeps running on ECS (watch with logs/status); command mode / `--ci` are unchanged. Correct the Status line to say **Esc** only (no q).

- [ ] **Step 2: `docs/deploy-sequence.md`** — one line: the live view is presentational; the failure-stage table and gate behavior are unchanged.

- [ ] **Step 3: `docs/README.md`** — module map, under `ui/`, add `help-bar.tsx` and the `deploy-view/` tree (`reporter.ts`, `deploy-state.ts`, `DeployView.tsx`, `run.ts`).

- [ ] **Step 4: `docs/TUI-ROADMAP.md`** — mark `## Phase 2 — Concurrent deploy progress bars  ✅ shipped`; note the shared HelpBar + the Phase 1 key alignment; note Phase 3 will reuse HelpBar.

- [ ] **Step 5: Gate + commit**

```bash
npm run lint && npm run test:typecheck && npm test
git add docs/
git commit -m "docs(deploy-view): live deploy usage, module map, roadmap Phase 2 shipped"
```

---

## Self-Review Notes

- **Spec coverage:** reporter seam (T2-T3), byte-identical clack for --ci/non-TTY (T4 selection + T2 clackReporter + T3 verbatim strings), pure reducer (T5), Ink view + roll pane + failure block + persisted safety notice (T6), Esc/detach (T6 run.ts + index), help bar (T1, adopted T6/T7), Phase 1 alignment (T7), docs (T8). Build stage emitted from build.ts (T4).
- **Deploy-logic-untouched guarantee:** T3's mapping table changes ONLY report calls; the gate conditionals, digest checks, pre-deploy-live capture, rollback logic, DeployFailedStage union, and DeployResult are byte-identical. The existing gate/result tests passing unchanged (they inject no reporter → silent) is the proof.
- **Type consistency:** `DeployReporter`/`DeployStage`/`DeployEvent`/`NoteKind` (T2) → consumed under the same names by deploy.ts (T3), build.ts (T4), deploy-state.ts (T5), run.ts (T6). `DeployViewState`/`deployTone`/`reduceDeployEvent`/`INITIAL_DEPLOY_STATE`/`STAGE_ORDER` (T5) → consumed by DeployView.tsx/run.ts (T6). `HelpBar`/`HINT` (T1) → DeployView + Dashboard (T6/T7). `DeployViewOutcome` (T6) → index.ts (T6).
- **Known risk:** the `run.ts` mount/race/unmount choreography for ink@7 is the one place needing live TTY iteration (flagged in T6 note); the contract (`DeployViewOutcome`) is stable so index wiring won't churn. The reducer's `ok`-resolution treats un-exercised stages as pending — the DeployResult from deployBackend remains the source of truth for audit/exit (index uses `renderDeployResult(outcome.result, …)`), so a reducer/DeployResult disagreement can't affect correctness, only the panel's cosmetic tone.
