# Unified Ink Nav Shell — Implementation Plan (PR set 1)

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Replace the `@clack/prompts` interactive wizard with a single Ink/React app that owns one screen-stack and one navigation contract, so every screen behaves identically: `Esc`/`←` = back (quit only at the root menu), `Enter` = advance, `↑↓` = move/scroll, with a persistent header (env · region · breadcrumb) and footer (key hints) on every screen — and route raw docker/npm output into a fixed scrollable LogPane.

**Architecture:** Today the interactive UI is a hybrid stitched at `index.ts`'s `for(;;)` loop: the wizard/confirm chain is linear `@clack/prompts` (no back-nav; `unwrap` → `process.exit(0)` on Esc), while three views (dashboard, list-picker, deploy-view) are Ink and already treat Esc as "back". This plan lifts the whole interactive session into **one Ink `<Shell>`** driving a `ScreenStack` reducer; the existing Ink views fold in as stack frames. The `DeployReporter` seam (already the single hook `runDeploy(reporter)` uses) gains a `stageLog` method; the two build spawn helpers (`docker.ts::run`, `frontends.ts::runNpm`) switch `stdio:'inherit'` → piped and forward lines to that reporter, which the LogPane renders.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), Ink `^7.1.0`, React `^19.2.7`, `node:test` + `node:assert/strict`, `node:child_process` `spawn`. No new dependencies — bare `ink`'s `useInput` is sufficient for text entry (no `ink-text-input`).

## Global Constraints

- **No new dependencies.** Ink `^7.1.0` + React `^19` only. No `ink-text-input`/`ink-select-input`/`ink-spinner`. Build text entry from `useInput` char accumulation.
- **ESM import specifiers end in `.js`** even for `.ts`/`.tsx` sources (e.g. `import { HINT } from '../help-bar.js'`). This repo compiles with `tsc`; `.tsx` is supported (React `^19`, `jsx` in tsconfig).
- **Tests are `node:test`**: `import { describe, it } from 'node:test'; import assert from 'node:assert/strict';`, files at `tests/*.test.ts`, run by `node --import tsx --test tests/*.test.ts`. AWS is faked by stubbing `clients.<svc>.send` inspecting `cmd.constructor.name` — never a mocking library.
- **Verify gate** after every task: `npm run verify` = `lint && test && typecheck && test:typecheck && build && verify:install`. A task is not done until this passes.
- **Pure logic is unit-tested; Ink components are not rendered in tests.** `@clack/prompts` exports are not mockable in this repo's ESM setup — that is WHY `buildSourceRefOptions`/`toDeployPlan` were split out as pure functions. Follow that pattern: put all screen logic in pure reducers/selectors (`node:test`-covered) and keep `.tsx` components thin (untested wiring).
- **Preserve every existing input/output contract.** The commands (`buildTargetsForSelection`, `deployBackend`, `deployFrontends`, `runDashboard`, `runListPicker`, `showStatus`, etc.) are NOT touched by this plan except: (1) `DeployReporter` gains `stageLog`; (2) `docker.ts::run` and `frontends.ts::runNpm` gain a line-callback param and piped stdio. Command-mode dispatch (`uct deploy --ci`, `--json`, etc.) must remain byte-for-byte identical.
- **Naming:** new shell code lives under `src/ui/shell/`. Screen components are `<XxxScreen>`; the stack reducer is `ScreenStack`.
- **Frontend-app scope unchanged:** the shell renders whatever the config provides; `docs` remains in `FRONTEND_KEYS` and the option lists exactly as today (the artifact-side `docs` exclusion is PR set 2, not here).

---

## File Structure

**New — `src/ui/shell/`:**
- `screen-stack.ts` — pure: the `Screen` union, `ScreenStack` state, `pushScreen`/`popScreen`/`replaceTop` reducer, `topScreen` selector. The heart of "one nav scheme". Unit-tested.
- `Shell.tsx` — root Ink component: holds the stack in `useReducer`, one root `useInput` (Esc/←=pop, quit-at-root), renders `<Frame>` + the top screen. `runShell(clients, env, deps)` mounts it once.
- `Frame.tsx` — persistent header (env · region · breadcrumb from the stack) + body slot + footer (`HelpBar`). Thin.
- `MenuScreen.tsx` — the action menu (was `pickAction`). Reuses `ACTION_OPTIONS`.
- `SourceRefScreen.tsx` — source-ref picker (was `pickSourceRef`'s select). Reuses `buildSourceRefOptions`. Routes to `TextInputScreen` for `custom`.
- `EnvScreen.tsx` — env picker (new; the build flow gains this in PR set 2, but the component is built here for the deploy flow's env display and reused later).
- `DeployPlanScreen.tsx` — deploy target multiselect (was `pickDeployPlan`). Reuses `DEPLOY_TARGET_OPTIONS` + `toDeployPlan`.
- `BuildTargetsScreen.tsx` — build target multiselect (was `pickBuildTargets`). Reuses `BUILD_TARGET_OPTIONS`.
- `ConfirmScreen.tsx` — the confirm gate (was `confirmDeploy`). Esc pops back to change plan/env.
- `TextInputScreen.tsx` — free-text entry (was `p.text` for custom ref). Built from `useInput`.
- `text-input-state.ts` — pure: `TextInputState`, `reduceTextInput` (char append, backspace, cursor). Unit-tested.
- `LogPane.tsx` — fixed-height, scrollable (`↑↓`/PgUp-PgDn) captured-output pane.
- `log-buffer.ts` — pure: ring buffer of captured lines + a viewport/scroll model (`LogViewport`, `reduceLog`, `visibleLines`). Unit-tested.

**Modified:**
- `src/index.ts` — interactive `main()` mounts `runShell(...)` instead of the `for(;;)` clack loop; command-mode dispatch untouched. Delete the interactive clack `intro/outro/log.error` loop.
- `src/ui/deploy-view/reporter.ts` — add `stageLog(stage, line)` to `DeployReporter`; implement in `silentReporter`, `captureReporter`, `clackReporter`, and add a `DeployEvent` `{ t:'log' }` variant.
- `src/ui/deploy-view/deploy-state.ts` — reduce `{ t:'log' }` into a capped `logLines` field on `DeployViewState`.
- `src/ui/deploy-view/DeployView.tsx` — render `logLines` in a `<LogPane>` (or inline scroll box) so build output shows in-panel.
- `src/build/docker.ts` — `run(...)` gains `onLine?: (line:string)=>void`; when present, `stdio` pipes stdout/stderr and forwards lines. Thread from `buildAndPush` ← `buildBackendImages` (which holds the reporter).
- `src/build/frontends.ts` — `runNpm(...)` gains `onLine?`; same piping. Thread from `buildFrontendTargets` ← `buildTargetsForSelection`.
- `src/commands/build.ts` — pass a line-callback (`(l)=>reporter.stageLog('build', l)`) into the build helpers.
- `src/ui/wizard.ts` — delete the `@clack` prompt functions (`pickAction`, `pickBuildTargets`, `pickDeployPlan`, `confirmDeploy`, `pickSourceRef`, `unwrap`) once the shell replaces them. **Keep** the pure exports (`toDeployPlan`, `buildSourceRefOptions`, `FRONTEND_KEYS`, `Action`, `PromptOption`, `SourceRefPickValue`, the option lists) — the shell imports them.

**Status "unknown" fix:** the trace confirmed the read side is correct (`status.ts:101` reads `metadata['uct-version']`); "unknown" is a *missing stamp on the currently-deployed `index.html`*, not a bug. There is **no code fix** for the "unknown" itself in this PR set — it resolves once a stamped deploy runs. What this PR set adds (Task 12) is surfacing the version more usefully in the dashboard's FRONTENDS section and confirming the read path. No behavior regression.

---

## Task 1: ScreenStack reducer (the nav core)

**Files:**
- Create: `src/ui/shell/screen-stack.ts`
- Test: `tests/screen-stack.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces:
  - `type Screen = { readonly kind: 'menu' } | { readonly kind: 'sourceRef'; readonly next: 'build' | 'deploy' } | { readonly kind: 'buildTargets' } | { readonly kind: 'env' } | { readonly kind: 'deployPlan' } | { readonly kind: 'confirm' } | { readonly kind: 'textInput'; readonly prompt: string } | { readonly kind: 'status' } | { readonly kind: 'output' }` — extend as screens are added; keep the union here.
  - `interface ScreenStack { readonly frames: readonly Screen[] }`
  - `const ROOT: ScreenStack = { frames: [{ kind: 'menu' }] }`
  - `function topScreen(s: ScreenStack): Screen`
  - `function pushScreen(s: ScreenStack, screen: Screen): ScreenStack`
  - `function popScreen(s: ScreenStack): ScreenStack` — never pops below the root menu (returns the same stack when already at root).
  - `function replaceTop(s: ScreenStack, screen: Screen): ScreenStack`
  - `function atRoot(s: ScreenStack): boolean`
  - `function breadcrumb(s: ScreenStack): readonly string[]` — human labels per frame, e.g. `['Menu','Deploy','Env','Confirm']`. Map each `Screen.kind` to a label via a `const CRUMB: Record<Screen['kind'], string>`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/screen-stack.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ROOT, topScreen, pushScreen, popScreen, replaceTop, atRoot, breadcrumb,
  type Screen,
} from '../src/ui/shell/screen-stack.js';

describe('screen-stack', () => {
  it('starts at the menu root', () => {
    assert.equal(topScreen(ROOT).kind, 'menu');
    assert.equal(atRoot(ROOT), true);
  });

  it('pushes and pops screens', () => {
    const s1 = pushScreen(ROOT, { kind: 'sourceRef', next: 'deploy' });
    assert.equal(topScreen(s1).kind, 'sourceRef');
    assert.equal(atRoot(s1), false);
    const s0 = popScreen(s1);
    assert.equal(topScreen(s0).kind, 'menu');
    assert.equal(atRoot(s0), true);
  });

  it('never pops below the root menu', () => {
    const popped = popScreen(ROOT);
    assert.equal(topScreen(popped).kind, 'menu');
    assert.deepEqual(popped.frames, ROOT.frames);
  });

  it('replaceTop swaps the top frame without growing the stack', () => {
    const s1 = pushScreen(ROOT, { kind: 'sourceRef', next: 'build' });
    const s2 = replaceTop(s1, { kind: 'buildTargets' });
    assert.equal(topScreen(s2).kind, 'buildTargets');
    assert.equal(s2.frames.length, s1.frames.length);
  });

  it('breadcrumb lists a label per frame, ending at the top', () => {
    const s = pushScreen(
      pushScreen(ROOT, { kind: 'sourceRef', next: 'deploy' }),
      { kind: 'env' },
    );
    assert.deepEqual(breadcrumb(s), ['Menu', 'Source', 'Environment']);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/screen-stack.test.ts`
Expected: FAIL — cannot find module `../src/ui/shell/screen-stack.js`.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/ui/shell/screen-stack.ts
/**
 * File: src/ui/shell/screen-stack.ts
 * Purpose: Pure screen-stack model for the unified interactive shell. One
 *   navigation contract: push to go forward, pop (Esc/←) to go back, never
 *   below the root menu. Kept pure so the whole nav model is node:test-covered
 *   without rendering Ink.
 * Consumers: src/ui/shell/Shell.tsx, Frame.tsx.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

export type Screen =
  | { readonly kind: 'menu' }
  | { readonly kind: 'sourceRef'; readonly next: 'build' | 'deploy' }
  | { readonly kind: 'buildTargets' }
  | { readonly kind: 'env' }
  | { readonly kind: 'deployPlan' }
  | { readonly kind: 'confirm' }
  | { readonly kind: 'textInput'; readonly prompt: string }
  | { readonly kind: 'status' }
  | { readonly kind: 'output' };

export interface ScreenStack {
  readonly frames: readonly Screen[];
}

export const ROOT: ScreenStack = { frames: [{ kind: 'menu' }] };

const CRUMB: Record<Screen['kind'], string> = {
  menu: 'Menu',
  sourceRef: 'Source',
  buildTargets: 'Build',
  env: 'Environment',
  deployPlan: 'Deploy',
  confirm: 'Confirm',
  textInput: 'Custom ref',
  status: 'Status',
  output: 'Output',
};

export function topScreen(s: ScreenStack): Screen {
  return s.frames[s.frames.length - 1] as Screen;
}

export function atRoot(s: ScreenStack): boolean {
  return s.frames.length <= 1;
}

export function pushScreen(s: ScreenStack, screen: Screen): ScreenStack {
  return { frames: [...s.frames, screen] };
}

export function popScreen(s: ScreenStack): ScreenStack {
  if (atRoot(s)) return s;
  return { frames: s.frames.slice(0, -1) };
}

export function replaceTop(s: ScreenStack, screen: Screen): ScreenStack {
  return { frames: [...s.frames.slice(0, -1), screen] };
}

export function breadcrumb(s: ScreenStack): readonly string[] {
  return s.frames.map((f) => CRUMB[f.kind]);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/screen-stack.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ui/shell/screen-stack.ts tests/screen-stack.test.ts
git commit -m "feat(ui): screen-stack model for the unified nav shell"
```

---

## Task 2: Text-input state reducer

**Files:**
- Create: `src/ui/shell/text-input-state.ts`
- Test: `tests/text-input-state.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces:
  - `interface TextInputState { readonly value: string }`
  - `const EMPTY_TEXT: TextInputState = { value: '' }`
  - `type TextInputEvent = { readonly kind: 'char'; readonly ch: string } | { readonly kind: 'backspace' } | { readonly kind: 'clear' }`
  - `function reduceTextInput(s: TextInputState, e: TextInputEvent): TextInputState`
  - `function textIsValid(s: TextInputState): boolean` — non-empty after trim (mirrors the old `p.text` validate).

- [ ] **Step 1: Write the failing test**

```ts
// tests/text-input-state.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  EMPTY_TEXT, reduceTextInput, textIsValid,
} from '../src/ui/shell/text-input-state.js';

describe('text-input-state', () => {
  it('appends characters', () => {
    let s = EMPTY_TEXT;
    for (const ch of 'v1.4.0') s = reduceTextInput(s, { kind: 'char', ch });
    assert.equal(s.value, 'v1.4.0');
    assert.equal(textIsValid(s), true);
  });

  it('backspace removes the last character', () => {
    let s = reduceTextInput(EMPTY_TEXT, { kind: 'char', ch: 'a' });
    s = reduceTextInput(s, { kind: 'char', ch: 'b' });
    s = reduceTextInput(s, { kind: 'backspace' });
    assert.equal(s.value, 'a');
  });

  it('backspace on empty is a no-op', () => {
    assert.equal(reduceTextInput(EMPTY_TEXT, { kind: 'backspace' }).value, '');
  });

  it('whitespace-only is invalid', () => {
    const s = reduceTextInput(reduceTextInput(EMPTY_TEXT, { kind: 'char', ch: ' ' }), { kind: 'char', ch: ' ' });
    assert.equal(textIsValid(s), false);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/text-input-state.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/ui/shell/text-input-state.ts
/**
 * File: src/ui/shell/text-input-state.ts
 * Purpose: Pure text-input model for the shell's free-text screen (custom
 *   source ref), replacing @clack's p.text. Kept pure so char/backspace/valid
 *   logic is node:test-covered without rendering Ink.
 * Consumers: src/ui/shell/TextInputScreen.tsx.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

export interface TextInputState {
  readonly value: string;
}

export const EMPTY_TEXT: TextInputState = { value: '' };

export type TextInputEvent =
  | { readonly kind: 'char'; readonly ch: string }
  | { readonly kind: 'backspace' }
  | { readonly kind: 'clear' };

export function reduceTextInput(s: TextInputState, e: TextInputEvent): TextInputState {
  switch (e.kind) {
    case 'char':
      return { value: s.value + e.ch };
    case 'backspace':
      return { value: s.value.slice(0, -1) };
    case 'clear':
      return EMPTY_TEXT;
  }
}

export function textIsValid(s: TextInputState): boolean {
  return s.value.trim().length > 0;
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/text-input-state.test.ts`
Expected: PASS (4 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ui/shell/text-input-state.ts tests/text-input-state.test.ts
git commit -m "feat(ui): text-input reducer for the shell's custom-ref screen"
```

---

## Task 3: Log buffer + scroll viewport (LogPane logic)

**Files:**
- Create: `src/ui/shell/log-buffer.ts`
- Test: `tests/log-buffer.test.ts`

**Interfaces:**
- Consumes: nothing (pure).
- Produces:
  - `interface LogViewport { readonly lines: readonly string[]; readonly offset: number; readonly height: number; readonly follow: boolean }` — `offset` = index of the first visible line; `follow` = auto-stick to the tail.
  - `function makeViewport(height: number): LogViewport`
  - `type LogEvent = { readonly kind: 'line'; readonly text: string } | { readonly kind: 'scrollUp' } | { readonly kind: 'scrollDown' } | { readonly kind: 'pageUp' } | { readonly kind: 'pageDown' }`
  - `const LOG_MAX = 500` — ring-buffer cap (drop oldest beyond this).
  - `function reduceLog(v: LogViewport, e: LogEvent): LogViewport` — `line` appends (dropping oldest past `LOG_MAX`) and, when `follow`, keeps the tail visible; scroll events move `offset` (clamped) and set `follow=false`; scrolling back to the bottom re-enables `follow`.
  - `function visibleLines(v: LogViewport): readonly string[]` — the `height` lines starting at `offset`.
  - `function atBottom(v: LogViewport): boolean`

- [ ] **Step 1: Write the failing test**

```ts
// tests/log-buffer.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  makeViewport, reduceLog, visibleLines, atBottom, LOG_MAX,
  type LogViewport,
} from '../src/ui/shell/log-buffer.js';

function feed(v: LogViewport, texts: string[]): LogViewport {
  return texts.reduce((acc, text) => reduceLog(acc, { kind: 'line', text }), v);
}

describe('log-buffer', () => {
  it('follows the tail as lines arrive', () => {
    const v = feed(makeViewport(3), ['a', 'b', 'c', 'd', 'e']);
    assert.deepEqual(visibleLines(v), ['c', 'd', 'e']);
    assert.equal(atBottom(v), true);
  });

  it('scrollUp stops following and reveals older lines', () => {
    let v = feed(makeViewport(3), ['a', 'b', 'c', 'd', 'e']);
    v = reduceLog(v, { kind: 'scrollUp' });
    assert.deepEqual(visibleLines(v), ['b', 'c', 'd']);
    assert.equal(v.follow, false);
  });

  it('scrolling back to the bottom re-enables follow', () => {
    let v = feed(makeViewport(3), ['a', 'b', 'c', 'd', 'e']);
    v = reduceLog(v, { kind: 'scrollUp' });
    v = reduceLog(v, { kind: 'scrollDown' });
    assert.equal(v.follow, true);
    assert.equal(atBottom(v), true);
  });

  it('scrollUp clamps at the top', () => {
    let v = feed(makeViewport(3), ['a', 'b', 'c', 'd']);
    for (let i = 0; i < 10; i++) v = reduceLog(v, { kind: 'scrollUp' });
    assert.deepEqual(visibleLines(v), ['a', 'b', 'c']);
  });

  it('caps the buffer at LOG_MAX, dropping oldest', () => {
    const texts = Array.from({ length: LOG_MAX + 50 }, (_, i) => `line-${i}`);
    const v = feed(makeViewport(3), texts);
    // oldest 50 dropped; tail still visible
    assert.deepEqual(visibleLines(v), [`line-${LOG_MAX + 47}`, `line-${LOG_MAX + 48}`, `line-${LOG_MAX + 49}`]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/log-buffer.test.ts`
Expected: FAIL — module not found.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/ui/shell/log-buffer.ts
/**
 * File: src/ui/shell/log-buffer.ts
 * Purpose: Pure ring-buffer + scroll viewport for the LogPane. Captures build
 *   output lines, caps memory at LOG_MAX, and models tail-follow / manual
 *   scroll. Kept pure so scroll math is node:test-covered without Ink.
 * Consumers: src/ui/shell/LogPane.tsx, deploy-view rendering.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */

export const LOG_MAX = 500;

export interface LogViewport {
  readonly lines: readonly string[];
  readonly offset: number;
  readonly height: number;
  readonly follow: boolean;
}

export function makeViewport(height: number): LogViewport {
  return { lines: [], offset: 0, height: Math.max(1, height), follow: true };
}

export type LogEvent =
  | { readonly kind: 'line'; readonly text: string }
  | { readonly kind: 'scrollUp' }
  | { readonly kind: 'scrollDown' }
  | { readonly kind: 'pageUp' }
  | { readonly kind: 'pageDown' };

function maxOffset(lines: readonly string[], height: number): number {
  return Math.max(0, lines.length - height);
}

function clamp(n: number, lo: number, hi: number): number {
  return Math.min(hi, Math.max(lo, n));
}

export function reduceLog(v: LogViewport, e: LogEvent): LogViewport {
  if (e.kind === 'line') {
    const lines = [...v.lines, e.text].slice(-LOG_MAX);
    const bottom = maxOffset(lines, v.height);
    return { ...v, lines, offset: v.follow ? bottom : v.offset };
  }
  const step = e.kind === 'pageUp' || e.kind === 'pageDown' ? v.height : 1;
  const dir = e.kind === 'scrollUp' || e.kind === 'pageUp' ? -1 : 1;
  const offset = clamp(v.offset + dir * step, 0, maxOffset(v.lines, v.height));
  return { ...v, offset, follow: offset >= maxOffset(v.lines, v.height) };
}

export function visibleLines(v: LogViewport): readonly string[] {
  return v.lines.slice(v.offset, v.offset + v.height);
}

export function atBottom(v: LogViewport): boolean {
  return v.offset >= maxOffset(v.lines, v.height);
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/log-buffer.test.ts`
Expected: PASS (5 tests).

- [ ] **Step 5: Commit**

```bash
git add src/ui/shell/log-buffer.ts tests/log-buffer.test.ts
git commit -m "feat(ui): log ring-buffer + scroll viewport for the LogPane"
```

---

## Task 4: Extend DeployReporter with stageLog (piped-output seam)

**Files:**
- Modify: `src/ui/deploy-view/reporter.ts`
- Modify: `src/ui/deploy-view/deploy-state.ts`
- Test: `tests/deploy-state.test.ts` (extend; if absent, create)

**Interfaces:**
- Consumes: existing `DeployStage`, `DeployReporter`, `DeployEvent`, `reduceDeployEvent`, `INITIAL_DEPLOY_STATE`, `DeployViewState`.
- Produces:
  - `DeployReporter.stageLog(stage: DeployStage, line: string): void` (new method on the interface).
  - `DeployEvent` gains `| { readonly t: 'log'; readonly stage: DeployStage; readonly line: string }`.
  - `DeployViewState` gains `readonly logLines: readonly string[]` (capped at `LOG_MAX` from log-buffer, or a local `LOG_LINES_MAX = 500`).
  - `silentReporter`, `captureReporter`, `clackReporter` all implement `stageLog`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/deploy-state.test.ts  (add this describe block; keep existing tests if any)
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { reduceDeployEvent, INITIAL_DEPLOY_STATE } from '../src/ui/deploy-view/deploy-state.js';
import { captureReporter } from '../src/ui/deploy-view/reporter.js';

describe('deploy-state logLines', () => {
  it('reduces log events into capped logLines', () => {
    let s = INITIAL_DEPLOY_STATE;
    s = reduceDeployEvent(s, { t: 'log', stage: 'build', line: '=> [build 1/5] npm ci' });
    s = reduceDeployEvent(s, { t: 'log', stage: 'build', line: '=> [build 2/5] tsc' });
    assert.deepEqual(s.logLines, ['=> [build 1/5] npm ci', '=> [build 2/5] tsc']);
  });
});

describe('reporter.stageLog', () => {
  it('captureReporter records stageLog as a log event', () => {
    const { reporter, events } = captureReporter();
    reporter.stageLog('build', 'hello');
    assert.deepEqual(events, [{ t: 'log', stage: 'build', line: 'hello' }]);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/deploy-state.test.ts`
Expected: FAIL — `reduceDeployEvent` doesn't handle `t:'log'` / `s.logLines` undefined; `reporter.stageLog` not a function.

- [ ] **Step 3: Write minimal implementation**

In `src/ui/deploy-view/reporter.ts`: add to the interface and every factory.

```ts
// interface DeployReporter — add:
  stageLog(stage: DeployStage, line: string): void;

// DeployEvent union — add:
  | { readonly t: 'log'; readonly stage: DeployStage; readonly line: string }

// silentReporter() — add:
  stageLog() {},

// captureReporter() — add (events is the shared array):
  stageLog(stage, line) { events.push({ t: 'log', stage, line }); },

// clackReporter() — add (route to the active spinner's message or a plain write;
// keep it terse — clack path is non-interactive/CI):
  stageLog(_stage, line) { clack.log?.message?.(line) ?? process.stdout.write(line + '\n'); },
```

> Note: match the exact shape of the existing factories in the file. If `clackReporter` uses a `ClackSurface` without a `log.message`, fall back to `process.stdout.write(line + '\n')`. The CI path does not need pretty log capture — only the Ink path renders the LogPane.

In `src/ui/deploy-view/deploy-state.ts`:

```ts
// add near the other caps:
export const LOG_LINES_MAX = 500;

// INITIAL_DEPLOY_STATE — add:
  logLines: [],

// DeployViewState interface — add:
  readonly logLines: readonly string[];

// reduceDeployEvent switch — add a case:
    case 'log':
      return { ...state, logLines: [...state.logLines, event.line].slice(-LOG_LINES_MAX) };
```

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/deploy-state.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/ui/deploy-view/reporter.ts src/ui/deploy-view/deploy-state.ts tests/deploy-state.test.ts
git commit -m "feat(ui): add stageLog to DeployReporter + logLines to deploy state"
```

---

## Task 5: Pipe docker build output through onLine

**Files:**
- Modify: `src/build/docker.ts` (the `run` helper + `buildAndPush` + `buildBackendImages` call chain)
- Test: `tests/docker-run-online.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `run(cmd, args, opts)` where `opts` gains `onLine?: (line: string) => void`. When `onLine` is set, `stdio` for stdout/stderr becomes `'pipe'` and each newline-terminated chunk is forwarded to `onLine` (and still echoed is NOT required — the LogPane replaces the terminal echo in the Ink path; in CI the reporter writes lines). `buildAndPush(...)` gains an `onLine?` param threaded to `run`. `buildBackendImages(...)` passes `(l) => reporter.stageLog('build', l)`.

- [ ] **Step 1: Write the failing test**

Test the line-splitting behavior in isolation by running a real trivial command (`node -e`) through `run` with `onLine` capturing.

```ts
// tests/docker-run-online.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runForTest } from '../src/build/docker.js';

describe('docker run onLine', () => {
  it('forwards child stdout lines to onLine', async () => {
    const lines: string[] = [];
    await runForTest('node', ['-e', "process.stdout.write('one\\ntwo\\n')"], {
      cwd: process.cwd(),
      onLine: (l) => lines.push(l),
    });
    assert.deepEqual(lines, ['one', 'two']);
  });

  it('rejects on non-zero exit', async () => {
    await assert.rejects(
      runForTest('node', ['-e', 'process.exit(3)'], { cwd: process.cwd(), onLine: () => {} }),
      /exited 3/,
    );
  });
});
```

> `run` is currently module-private. Export a thin test alias `export const runForTest = run;` at the bottom of `docker.ts` (keep `run` internal for production callers). This is the established seam pattern (pure logic exposed for `node:test`).

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/docker-run-online.test.ts`
Expected: FAIL — `runForTest` not exported / `onLine` not honored.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/build/docker.ts — replace the run helper
import { createInterface } from 'node:readline';

function run(
  cmd: string,
  args: string[],
  opts: { cwd: string; input?: string; onLine?: (line: string) => void },
): Promise<void> {
  return new Promise((res, rej) => {
    const capture = Boolean(opts.onLine);
    const stdout = capture ? 'pipe' : 'inherit';
    const child = spawn(cmd, args, {
      cwd: opts.cwd,
      stdio: [opts.input ? 'pipe' : 'inherit', stdout, stdout],
    });
    if (opts.input) {
      child.stdin?.write(opts.input);
      child.stdin?.end();
    }
    if (opts.onLine) {
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream) continue;
        createInterface({ input: stream }).on('line', (line) => opts.onLine?.(line));
      }
    }
    child.on('error', rej);
    child.on('close', (code) =>
      code === 0 ? res() : rej(new Error(`${cmd} ${args[0]} exited ${code}`)),
    );
  });
}

// at the end of the file:
export const runForTest = run;
```

Then thread `onLine` down: give `buildAndPush(target, env, root, gitSha, taggableRef, identity, onLine?)` the extra param and pass `{ ..., onLine }` to each `run(...)` call inside it; in `buildBackendImages`, where the reporter is in scope, pass `(l) => reporter.stageLog('build', l)`.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/docker-run-online.test.ts`
Expected: PASS (2 tests).

- [ ] **Step 5: Commit**

```bash
git add src/build/docker.ts tests/docker-run-online.test.ts
git commit -m "feat(build): pipe docker output through onLine → reporter.stageLog"
```

---

## Task 6: Pipe npm build output through onLine

**Files:**
- Modify: `src/build/frontends.ts` (`runNpm` + `buildFrontendApp` + `buildFrontendTargets`)
- Modify: `src/commands/build.ts` (pass the line callback)
- Test: `tests/npm-run-online.test.ts`

**Interfaces:**
- Consumes: nothing new.
- Produces: `runNpm(args, cwd, env, onLine?)` with the same piping behavior as Task 5's `run`. `buildFrontendApp(root, app, extraEnv, onLine?)` and `buildFrontendTargets(root, targets, extraEnv, onLine?)` thread it. `buildTargetsForSelection` passes `(l) => reporter.stageLog('build', l)`.

- [ ] **Step 1: Write the failing test**

```ts
// tests/npm-run-online.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { runNpmForTest } from '../src/build/frontends.js';

describe('runNpm onLine', () => {
  it('forwards lines', async () => {
    const lines: string[] = [];
    // use `npm` with a no-op that prints deterministically: `npm -v` prints the version.
    await runNpmForTest(['-v'], process.cwd(), process.env, (l) => lines.push(l));
    assert.ok(lines.length >= 1, 'expected at least one captured line');
    assert.match(lines[0], /^\d+\.\d+\.\d+/);
  });
});
```

> Export `export const runNpmForTest = runNpm;` at the bottom of `frontends.ts`, mirroring Task 5.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/npm-run-online.test.ts`
Expected: FAIL — `runNpmForTest` not exported / `onLine` ignored.

- [ ] **Step 3: Write minimal implementation**

```ts
// src/build/frontends.ts — replace runNpm
import { createInterface } from 'node:readline';

function runNpm(
  args: readonly string[],
  cwd: string,
  env: NodeJS.ProcessEnv = process.env,
  onLine?: (line: string) => void,
): Promise<void> {
  return new Promise((res, rej) => {
    const capture = Boolean(onLine);
    const std = capture ? 'pipe' : 'inherit';
    const child = spawn('npm', [...args], { cwd, stdio: ['inherit', std, std], env });
    if (onLine) {
      for (const stream of [child.stdout, child.stderr]) {
        if (!stream) continue;
        createInterface({ input: stream }).on('line', (line) => onLine(line));
      }
    }
    child.on('error', rej);
    child.on('close', (code) =>
      code === 0 ? res() : rej(new Error(`npm ${args.join(' ')} exited ${code}`)),
    );
  });
}

// at the end of the file:
export const runNpmForTest = runNpm;
```

Thread `onLine` through `buildFrontendApp` and `buildFrontendTargets` to each `runNpm(...)`, and in `src/commands/build.ts` pass `(l) => reporter.stageLog('build', l)` where `buildFrontendTargets` is called.

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/npm-run-online.test.ts`
Expected: PASS.

- [ ] **Step 5: Commit**

```bash
git add src/build/frontends.ts src/commands/build.ts tests/npm-run-online.test.ts
git commit -m "feat(build): pipe npm output through onLine → reporter.stageLog"
```

---

## Task 7: LogPane component + render logLines in DeployView

**Files:**
- Create: `src/ui/shell/LogPane.tsx`
- Modify: `src/ui/deploy-view/DeployView.tsx`
- (No new unit test — logic is Task 3; this is thin Ink wiring. Covered by the `verify` build + typecheck.)

**Interfaces:**
- Consumes: `LogViewport`, `visibleLines`, `atBottom` from `log-buffer.js`; `logLines` from `DeployViewState`.
- Produces: `function LogPane({ lines, height }: { readonly lines: readonly string[]; readonly height: number }): React.ReactElement` — a bordered box showing the last `height` lines (tail) with a "● live" / scroll hint header. For the deploy-view integration it renders the tail of `state.logLines` (deploy-view's Esc already means detach; full scroll interaction is exercised in the shell's Output screen, Task 11). Keep `LogPane` presentational: it takes already-resolved lines.

- [ ] **Step 1: Write the component**

```tsx
// src/ui/shell/LogPane.tsx
/**
 * File: src/ui/shell/LogPane.tsx
 * Purpose: Presentational fixed-height pane for captured build output. Shows a
 *   bordered window of the tail lines; scroll state is owned by the caller
 *   (log-buffer viewport). Replaces raw stdio:'inherit' spill.
 * Consumers: DeployView.tsx, the shell's Output screen.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text } from 'ink';

export function LogPane({
  lines,
  height,
  live = true,
}: {
  readonly lines: readonly string[];
  readonly height: number;
  readonly live?: boolean;
}): React.ReactElement {
  const tail = lines.slice(-height);
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="gray" paddingX={1}>
      <Box justifyContent="space-between">
        <Text dimColor>output</Text>
        <Text color={live ? 'green' : 'gray'}>{live ? '● live · ↑↓ PgUp/PgDn' : 'ended'}</Text>
      </Box>
      {tail.length === 0 ? (
        <Text dimColor>(no output yet)</Text>
      ) : (
        tail.map((l, i) => (
          <Text key={i} dimColor>
            {l}
          </Text>
        ))
      )}
    </Box>
  );
}
```

- [ ] **Step 2: Wire it into DeployView**

In `src/ui/deploy-view/DeployView.tsx`, import `LogPane` and, below the active-detail sub-pane, render it when there are log lines:

```tsx
import { LogPane } from '../shell/LogPane.js';
// ...inside the returned JSX, after the activeDetail block:
{state.logLines.length > 0 && <LogPane lines={state.logLines} height={8} live={state.ok === null} />}
```

- [ ] **Step 3: Verify build + typecheck**

Run: `npm run typecheck && npm run build`
Expected: PASS (no type errors; JSX compiles).

- [ ] **Step 4: Commit**

```bash
git add src/ui/shell/LogPane.tsx src/ui/deploy-view/DeployView.tsx
git commit -m "feat(ui): LogPane component; render captured build output in DeployView"
```

---

## Task 8: Frame (persistent header + footer)

**Files:**
- Create: `src/ui/shell/Frame.tsx`
- (Thin Ink wiring; covered by build/typecheck.)

**Interfaces:**
- Consumes: `breadcrumb` from `screen-stack.js`; `HelpBar`, `HINT`, `KeyHint` from `../help-bar.js`.
- Produces: `function Frame({ envLabel, region, crumbs, hints, children }: { readonly envLabel: string; readonly region: string; readonly crumbs: readonly string[]; readonly hints: readonly KeyHint[]; readonly children: React.ReactNode }): React.ReactElement`.

- [ ] **Step 1: Write the component**

```tsx
// src/ui/shell/Frame.tsx
/**
 * File: src/ui/shell/Frame.tsx
 * Purpose: The persistent chrome every shell screen renders inside — header
 *   (env · region · breadcrumb) and footer (HelpBar). This is what makes "one
 *   nav scheme, everywhere" visible: identical header/footer on every screen.
 * Consumers: src/ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text } from 'ink';
import { HelpBar, type KeyHint } from '../help-bar.js';

export function Frame({
  envLabel,
  region,
  crumbs,
  hints,
  children,
}: {
  readonly envLabel: string;
  readonly region: string;
  readonly crumbs: readonly string[];
  readonly hints: readonly KeyHint[];
  readonly children: React.ReactNode;
}): React.ReactElement {
  return (
    <Box flexDirection="column">
      <Box justifyContent="space-between" paddingX={1}>
        <Text>
          env <Text color="green">{envLabel}</Text> · AWS <Text color="cyan">{region}</Text>
        </Text>
        <Text dimColor>{crumbs.join(' › ')}</Text>
      </Box>
      <Box flexDirection="column" paddingX={1} paddingY={1}>
        {children}
      </Box>
      <HelpBar hints={hints} />
    </Box>
  );
}
```

- [ ] **Step 2: Verify build + typecheck**

Run: `npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/ui/shell/Frame.tsx
git commit -m "feat(ui): Frame — persistent header + footer for shell screens"
```

---

## Task 9: Selection screens (Menu, SourceRef, DeployPlan, BuildTargets, Env)

**Files:**
- Create: `src/ui/shell/MenuScreen.tsx`, `SourceRefScreen.tsx`, `DeployPlanScreen.tsx`, `BuildTargetsScreen.tsx`, `EnvScreen.tsx`
- (Thin Ink wiring over the existing `runListPicker` reducers/`PickerRow`; covered by build/typecheck. The pure option-building — `buildSourceRefOptions`, `toDeployPlan` — is already tested.)

**Interfaces:**
- Consumes: `PickerRow`, `reducePicker`, `initialPickerState`, `selectedIds`, `cursorRow` from `../list-picker/list-picker-state.js`; `ACTION_OPTIONS`, `BUILD_TARGET_OPTIONS`, `DEPLOY_TARGET_OPTIONS`, `buildSourceRefOptions`, `toDeployPlan`, `Action`, `PromptOption`, `SourceRefPickValue`, `FRONTEND_KEYS` from `../wizard.js`; `HINT` from `../help-bar.js`; `RefCatalog`, `SourceRefRequest` from `../../build/source-ref.js`; `EnvConfig`, `FrontendAppKey` from `../../config/environments.js`.
- Produces (each a screen component that renders a picker and calls back with a typed result):
  - `MenuScreen({ onPick }: { onPick: (a: Action) => void })`
  - `SourceRefScreen({ catalog, latestRelease, localPath, onPick, onBack }: { catalog: RefCatalog; latestRelease: string | null; localPath: string; onPick: (v: SourceRefPickValue) => void; onBack: () => void })` — when the user picks `{kind:'custom'}`, the parent (Shell) pushes the text-input screen; when `{kind:'local'}` or others, it resolves directly.
  - `DeployPlanScreen({ onPick, onBack }: { onPick: (plan: { deployBackend: boolean; runMigrate: boolean; frontends: FrontendAppKey[] }) => void; onBack: () => void })`
  - `BuildTargetsScreen({ onPick, onBack }: { onPick: (targets: BuildTargetKey[]) => void; onBack: () => void })`
  - `EnvScreen({ envs, onPick, onBack }: { envs: readonly { key: string; label: string; hint: string; enabled: boolean }[]; onPick: (key: string) => void; onBack: () => void })`

Each screen builds `PickerRow[]` from the option list (`id`=value, `label`, `badges`=[hint], `selectable`, `selected`), holds a `useReducer(reducePicker, initialPickerState(rows, mode))`, and a `useInput` matching `ListPicker.tsx` exactly (Esc→onBack, Enter→confirm via `selectedIds`/`cursorRow`, arrows→move, Space→toggle in multi).

- [ ] **Step 1: Write MenuScreen (representative; the others follow the same shape)**

```tsx
// src/ui/shell/MenuScreen.tsx
/**
 * File: src/ui/shell/MenuScreen.tsx
 * Purpose: Root action menu as an Ink screen (replaces wizard.pickAction).
 *   Single-select list over ACTION_OPTIONS; the only screen where Esc = quit
 *   is enforced by the Shell, not here.
 * Consumers: src/ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import {
  reducePicker, initialPickerState, cursorRow, type PickerRow,
} from '../list-picker/list-picker-state.js';
import { HINT } from '../help-bar.js';
import type { Action } from '../wizard.js';

const ACTION_ROWS: PickerRow[] = [
  { id: 'deploy', label: 'Deploy', badges: ['artifact → S3 → CloudFront'], selectable: true, selected: true },
  { id: 'build', label: 'Build', badges: ['version + env → artifact'], selectable: true, selected: false },
  { id: 'migrate', label: 'Migrate', badges: ['run Flyway gate only'], selectable: true, selected: false },
  { id: 'status', label: 'Status', badges: ['service · tasks · health'], selectable: true, selected: false },
  { id: 'logs', label: 'Logs', badges: ['recent backend logs'], selectable: true, selected: false },
  { id: 'doctor', label: 'Doctor', badges: ['preflight checks'], selectable: true, selected: false },
  { id: 'rollback', label: 'Rollback', badges: ['revert to previous revision'], selectable: true, selected: false },
  { id: 'prune', label: 'Prune', badges: ['deregister old revisions'], selectable: true, selected: false },
  { id: 'quit', label: 'Quit', badges: [], selectable: true, selected: false },
];

export function MenuScreen({ onPick }: { readonly onPick: (a: Action) => void }): React.ReactElement {
  const [state, dispatch] = useReducer(reducePicker, initialPickerState(ACTION_ROWS, 'single'));
  useInput((_input, key) => {
    if (key.return) {
      const row = cursorRow(state);
      if (row) onPick(row.id as Action);
    } else if (key.upArrow) dispatch({ kind: 'moveUp' });
    else if (key.downArrow) dispatch({ kind: 'moveDown' });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">What do you want to do?</Text>
      {state.rows.map((r, i) => {
        const active = i === state.cursor;
        return (
          <Box key={r.id}>
            <Text color={active ? 'green' : undefined}>{active ? '› ' : '  '}{r.label}</Text>
            {r.badges[0] ? <Text dimColor>  {r.badges[0]}</Text> : null}
          </Box>
        );
      })}
    </Box>
  );
}
```

> Implement `SourceRefScreen`, `DeployPlanScreen`, `BuildTargetsScreen`, `EnvScreen` with the identical pattern. For multiselect screens (`DeployPlan`, `BuildTargets`) use `mode: 'multi'`, add `else if (input === ' ') dispatch({ kind: 'toggle' })` and `else if (key.escape) onBack()`, and confirm with `selectedIds(state)` mapped through `toDeployPlan` (DeployPlan) or straight to `BuildTargetKey[]` (BuildTargets). For `SourceRefScreen`, build rows from `buildSourceRefOptions(catalog, latestRelease, localPath).options` and map the chosen key back through its `byValue` map to a `SourceRefPickValue`. `MenuScreen` omits `onBack` because the Shell intercepts Esc at the root (quit).

- [ ] **Step 2: Verify build + typecheck after each screen**

Run: `npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 3: Commit**

```bash
git add src/ui/shell/MenuScreen.tsx src/ui/shell/SourceRefScreen.tsx src/ui/shell/DeployPlanScreen.tsx src/ui/shell/BuildTargetsScreen.tsx src/ui/shell/EnvScreen.tsx
git commit -m "feat(ui): selection screens (menu, source, plan, targets, env) as Ink"
```

---

## Task 10: TextInputScreen + ConfirmScreen

**Files:**
- Create: `src/ui/shell/TextInputScreen.tsx`, `src/ui/shell/ConfirmScreen.tsx`
- (Thin wiring over Task 2's `reduceTextInput`; covered by build/typecheck.)

**Interfaces:**
- Consumes: `EMPTY_TEXT`, `reduceTextInput`, `textIsValid` from `./text-input-state.js`; `HINT` from `../help-bar.js`.
- Produces:
  - `TextInputScreen({ prompt, onSubmit, onBack }: { prompt: string; onSubmit: (value: string) => void; onBack: () => void })` — accumulates chars via `useInput`, Enter submits when `textIsValid`, Esc→onBack.
  - `ConfirmScreen({ summary, onConfirm, onBack }: { summary: readonly string[]; onConfirm: () => void; onBack: () => void })` — renders the deploy summary lines; Enter→onConfirm, Esc→onBack (the in-flow-edit affordance).

- [ ] **Step 1: Write TextInputScreen**

```tsx
// src/ui/shell/TextInputScreen.tsx
/**
 * File: src/ui/shell/TextInputScreen.tsx
 * Purpose: Free-text entry screen (custom source ref), replacing @clack p.text.
 *   Built from Ink's useInput char accumulation — no ink-text-input dependency.
 * Consumers: src/ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React, { useReducer } from 'react';
import { Box, Text, useInput } from 'ink';
import { EMPTY_TEXT, reduceTextInput, textIsValid } from './text-input-state.js';

export function TextInputScreen({
  prompt,
  onSubmit,
  onBack,
}: {
  readonly prompt: string;
  readonly onSubmit: (value: string) => void;
  readonly onBack: () => void;
}): React.ReactElement {
  const [state, dispatch] = useReducer(reduceTextInput, EMPTY_TEXT);
  useInput((input, key) => {
    if (key.escape) onBack();
    else if (key.return) {
      if (textIsValid(state)) onSubmit(state.value.trim());
    } else if (key.backspace || key.delete) dispatch({ kind: 'backspace' });
    else if (input && !key.ctrl && !key.meta) dispatch({ kind: 'char', ch: input });
  });
  return (
    <Box flexDirection="column">
      <Text color="green">{prompt}</Text>
      <Text>
        › {state.value}
        <Text inverse> </Text>
      </Text>
      {!textIsValid(state) ? <Text dimColor>required</Text> : null}
    </Box>
  );
}
```

- [ ] **Step 2: Write ConfirmScreen**

```tsx
// src/ui/shell/ConfirmScreen.tsx
/**
 * File: src/ui/shell/ConfirmScreen.tsx
 * Purpose: Deploy confirm gate (replaces wizard.confirmDeploy). Esc pops back to
 *   change env/apps without restarting — the in-flow edit the linear prompts
 *   couldn't do.
 * Consumers: src/ui/shell/Shell.tsx.
 * Feature: UnitSync deploy control tower — unified nav shell.
 */
import React from 'react';
import { Box, Text, useInput } from 'ink';

export function ConfirmScreen({
  summary,
  onConfirm,
  onBack,
}: {
  readonly summary: readonly string[];
  readonly onConfirm: () => void;
  readonly onBack: () => void;
}): React.ReactElement {
  useInput((_input, key) => {
    if (key.escape) onBack();
    else if (key.return) onConfirm();
  });
  return (
    <Box flexDirection="column" borderStyle="round" borderColor="green" paddingX={1}>
      {summary.map((line, i) => (
        <Text key={i}>{line}</Text>
      ))}
      <Text dimColor>Enter deploy · Esc back</Text>
    </Box>
  );
}
```

- [ ] **Step 3: Verify build + typecheck**

Run: `npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 4: Commit**

```bash
git add src/ui/shell/TextInputScreen.tsx src/ui/shell/ConfirmScreen.tsx
git commit -m "feat(ui): TextInputScreen (custom ref) + ConfirmScreen with in-flow back"
```

---

## Task 11: Shell root — screen-stack driver + one root useInput

**Files:**
- Create: `src/ui/shell/Shell.tsx`
- Test: `tests/shell-nav.test.ts` (tests the pure nav-intent helper, not the Ink render)

**Interfaces:**
- Consumes: everything from Tasks 1–10; `runDashboard`, `runListPicker`, `showLogs`, `runDoctor`, `rollbackBackendInteractive`, `pruneTaskDefinitionsInteractive` (existing commands — the shell dispatches to them); `runDeployView` (existing) for the live deploy Output; `AwsClients`, `EnvConfig`.
- Produces:
  - `function navIntent(stack: ScreenStack, key: { escape?: boolean; leftArrow?: boolean }): 'pop' | 'quit' | 'none'` — pure: at root + Esc → `'quit'`; not root + Esc/← → `'pop'`; else `'none'`. Unit-tested.
  - `async function runShell(clients: AwsClients, env: EnvConfig, deps: { repo?: string; opts: ParsedArgs }): Promise<void>` — mounts one Ink app; on `quit`, unmounts and resolves.

- [ ] **Step 1: Write the failing test for navIntent**

```ts
// tests/shell-nav.test.ts
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ROOT, pushScreen } from '../src/ui/shell/screen-stack.js';
import { navIntent } from '../src/ui/shell/Shell.js';

describe('navIntent', () => {
  it('Esc at root quits', () => {
    assert.equal(navIntent(ROOT, { escape: true }), 'quit');
  });
  it('Esc off-root pops', () => {
    const s = pushScreen(ROOT, { kind: 'sourceRef', next: 'deploy' });
    assert.equal(navIntent(s, { escape: true }), 'pop');
    assert.equal(navIntent(s, { leftArrow: true }), 'pop');
  });
  it('other keys do nothing', () => {
    assert.equal(navIntent(ROOT, {}), 'none');
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/shell-nav.test.ts`
Expected: FAIL — `navIntent` not exported from `Shell.js`.

- [ ] **Step 3: Write the Shell**

Implement `navIntent` (pure, exported) and `runShell`. `runShell` holds `useReducer` over `ScreenStack` in a root `<Shell>` component; the root `useInput` computes `navIntent` and dispatches pop/quit **except** when the top screen is one that owns its own text input or a modal command (status/output) — those handle Esc themselves and signal back via callbacks. The Shell renders `<Frame envLabel region crumbs={breadcrumb(stack)} hints={hintsFor(top)}>` wrapping the top screen component, wiring each screen's `onPick`/`onBack`/`onSubmit` to `push`/`pop`/`replaceTop` and, at the leaves (status, logs, doctor, rollback, prune, the live deploy), to the existing command functions.

```tsx
// src/ui/shell/Shell.tsx  (navIntent shown; runShell is wiring)
export function navIntent(
  stack: ScreenStack,
  key: { escape?: boolean; leftArrow?: boolean },
): 'pop' | 'quit' | 'none' {
  const wantsBack = Boolean(key.escape || key.leftArrow);
  if (!wantsBack) return 'none';
  return atRoot(stack) ? 'quit' : 'pop';
}
```

> Dispatch note: for `status`, the shell can either render the dashboard inline as a screen OR (simpler, lower-risk first cut) call the existing `runDashboard(clients, env)` which mounts its own Ink app — but mounting a nested Ink app inside a running one is unsupported. Therefore: the Shell renders the dashboard's `<Dashboard>` component directly as a stack frame (import it), NOT via `runDashboard`. Same for the live deploy: render `<DeployView>` fed by a local reporter/state, reusing `reduceDeployEvent`, rather than calling `runDeployView` (which renders its own root). This is the one place the plan reuses the *components* but not their `run*` mounts. Logs/doctor are one-shot prints — run them, then `pop` back. Keep this cut minimal: wire deploy, build, status, and the read actions; rollback/prune interactive can remain their existing `run*` calls invoked AFTER the shell unmounts if nested-mount proves troublesome (note this in the task's commit if you take that path).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/shell-nav.test.ts`
Expected: PASS (3 tests).

- [ ] **Step 5: Verify build + typecheck**

Run: `npm run typecheck && npm run build`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/ui/shell/Shell.tsx tests/shell-nav.test.ts
git commit -m "feat(ui): Shell root — one screen-stack, one root useInput (Esc=back)"
```

---

## Task 12: Wire index.ts to the shell; delete clack wizard prompts

**Files:**
- Modify: `src/index.ts` (interactive `main()` → `runShell`)
- Modify: `src/ui/wizard.ts` (delete the prompt functions + `unwrap`; keep pure exports)
- Modify: `tests/*` — update/remove any test importing the deleted wizard prompts (grep first)

**Interfaces:**
- Consumes: `runShell` (Task 11).
- Produces: interactive mode goes through `runShell`; command mode (`if (action) { await runAction(...); return; }`) is UNCHANGED.

- [ ] **Step 1: Find tests referencing the deleted symbols**

Run: `grep -rn "pickAction\|pickBuildTargets\|pickDeployPlan\|confirmDeploy\|pickSourceRef\b" tests/ src/`
Expected: a list. Any test asserting on these prompt functions must be deleted or rewritten against the screen reducers (`buildSourceRefOptions`/`toDeployPlan` tests stay — those are the pure exports we keep).

- [ ] **Step 2: Replace the interactive loop in main()**

```ts
// src/index.ts — replace the interactive block (was: banner + p.intro + for(;;) + p.outro)
import { runShell } from './ui/shell/Shell.js';
// ...
process.stdout.write(banner(env.label, env.region));
await runShell(clients, env, { repo, opts });
```

Remove now-unused imports (`p` from `@clack/prompts` if nothing else uses it in `index.ts`, `pickAction`, `pickBuildTargets`, `pickDeployPlan`, `confirmDeploy`, `pickSourceRef`). Leave `runAction` and command-mode dispatch exactly as-is (the shell's leaf dispatch calls into the same command functions, and `runAction` still serves command mode + tests).

- [ ] **Step 3: Delete the clack prompt functions from wizard.ts**

Remove `unwrap`, `pickAction`, `pickBuildTargets`, `pickDeployPlan`, `confirmDeploy`, `pickSourceRef` and the `import * as p from '@clack/prompts'` if unused. **Keep**: `toDeployPlan`, `buildSourceRefOptions`, `FRONTEND_KEYS`, `Action`, `PromptOption`, `SourceRefPickValue`, `ACTION_OPTIONS`, `BUILD_TARGET_OPTIONS`, `DEPLOY_TARGET_OPTIONS` (the shell screens import these).

- [ ] **Step 4: Run the full verify gate**

Run: `npm run verify`
Expected: PASS — lint, all tests, typecheck, test:typecheck, build, verify:install. Fix any dangling imports/tests until green.

- [ ] **Step 5: Manual smoke (the nav contract)**

Run: `npm run dev` (interactive). Walk: Menu → Deploy → Source → (custom → type a ref → Enter) → Env → DeployPlan → Confirm. At each non-root screen press **Esc** and confirm it goes **back one screen, never exits**. At Menu press Esc → confirm quit. Confirm the header/footer show on every screen.
Expected: one consistent nav scheme; no `process.exit` mid-flow.

- [ ] **Step 6: Commit**

```bash
git add src/index.ts src/ui/wizard.ts tests/
git commit -m "feat(ui): mount unified shell in interactive mode; remove clack wizard prompts"
```

---

## Task 13: Surface frontend version in the dashboard (status "unknown" follow-through)

**Files:**
- Modify: `src/ui/dashboard/Dashboard.tsx` (FRONTENDS section) and/or `src/commands/status.ts` (`frontendRowCells`)
- Test: `tests/status.test.ts` (extend if a frontend-row test exists; else add one asserting the version passthrough)

**Interfaces:**
- Consumes: existing `frontendStatuses` → `version: head.metadata['uct-version'] ?? null`.
- Produces: no signature change; the row renders the version when present and a clearer `not yet stamped` (instead of bare `unknown`) when null — so the operator understands it's a missing-stamp state, not an error. This is display-only; the real population happens once a stamped deploy runs (PR set 2 stamps artifacts; existing `deployFrontends` already stamps when `frontendStampBody` is non-null).

- [ ] **Step 1: Write/extend the failing test**

```ts
// tests/status.test.ts — add
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { frontendRowCells } from '../src/commands/status.js';

describe('frontendRowCells version cell', () => {
  it('shows the version when stamped', () => {
    const cells = frontendRowCells({ key: 'platform', version: '1.4.0+develop.abc123f', ageLabel: '2h ago', cfState: 'Deployed', error: null } as any);
    assert.ok(cells.some((c) => String(c).includes('1.4.0+develop.abc123f')));
  });
  it('shows a clear not-stamped hint when null', () => {
    const cells = frontendRowCells({ key: 'platform', version: null, ageLabel: '1d ago', cfState: 'Deployed', error: null } as any);
    assert.ok(cells.some((c) => /not yet stamped/i.test(String(c))));
  });
});
```

> Check the actual `frontendRowCells` signature/shape first (`src/commands/status.ts:139-157`) and adapt the test's input object to match. If the current fallback string is `'unknown'`, this test's second case fails until Step 3.

- [ ] **Step 2: Run test to verify it fails**

Run: `node --import tsx --test tests/status.test.ts`
Expected: FAIL on the `not yet stamped` case.

- [ ] **Step 3: Change the fallback string**

In `frontendRowCells` (`status.ts`) and the dashboard inline (`Dashboard.tsx:354`), replace the `?? 'unknown'` fallback with `?? 'not yet stamped'` (or a short `'—'` plus a note — pick one and use it in both places consistently).

- [ ] **Step 4: Run test to verify it passes**

Run: `node --import tsx --test tests/status.test.ts`
Expected: PASS.

- [ ] **Step 5: Full verify + commit**

```bash
npm run verify
git add src/commands/status.ts src/ui/dashboard/Dashboard.tsx tests/status.test.ts
git commit -m "fix(status): clarify unstamped frontend version (was bare 'unknown')"
```

---

## Task 14: Final verification + PR

**Files:** none (verification only).

- [ ] **Step 1: Full verify**

Run: `npm run verify`
Expected: PASS end-to-end.

- [ ] **Step 2: Manual end-to-end on staging (read-only + one deploy path)**

- `npm run dev` → Status → confirm dashboard renders inside the shell, Esc returns to Menu (not exit).
- Menu → Build → Source (pick develop tip) → targets → run; confirm docker/npm output appears **inside the LogPane**, scrollable with ↑↓/PgUp-PgDn, not spilling raw over the panel.
- Menu → Deploy → … → Confirm → Esc back to change apps → forward again (in-flow edit works).
- Confirm `uct deploy --ci` / `uct status --json` (command mode) are unchanged.

- [ ] **Step 3: Open the PR**

```bash
git push -u origin HEAD
gh pr create --title "Unified Ink nav shell (PR set 1)" --body "$(cat <<'EOF'
Replaces the @clack/prompts wizard with a single Ink screen-stack shell: one
navigation contract everywhere (Esc/← = back, quit only at root), persistent
header/footer, and a fixed scrollable LogPane for captured docker/npm output.
Prerequisite for the artifact split (PR set 2). Command mode unchanged.

Design: docs/build-deploy-artifact-split.md §11.
Plan: docs/superpowers/plans/2026-07-08-unified-ink-nav-shell.md.

🤖 Generated with [Claude Code](https://claude.com/claude-code)
EOF
)"
```

---

## Self-Review

**Spec coverage (design §11):**
- One nav scheme / screen-stack → Tasks 1, 11. ✓
- Persistent header/footer → Task 8 (Frame). ✓
- Esc = back, quit only at root → Task 11 (`navIntent`), Task 12 (delete `unwrap`'s `process.exit`). ✓
- LogPane / captured build output (point #2) → Tasks 3, 4, 5, 6, 7. ✓
- Screens replacing clack prompts (menu/source/env/apps/confirm/text) → Tasks 9, 10; wired Task 12. ✓
- Rich build result (point #3) → **partially deferred**: the LogPane + reporter give the substrate; a dedicated rich result *screen* is PR set 2 territory (it lists artifact keys, which don't exist until PR set 2). Noted — Task 12's Output uses the existing `renderDeployResult`; the artifact-aware result screen ships with the producer. This is intentional, not a gap.
- Status "unknown" (point #4) → Task 13 (clarify string; real fix is a stamped deploy). ✓
- In-flow edit (point #6) → Task 10 (ConfirmScreen Esc→back), Task 11. ✓
- Command-mode unchanged → Task 12 explicitly preserves `runAction` + the `if (action)` short-circuit. ✓

**Placeholder scan:** no "TBD"/"handle edge cases"/"similar to Task N" — each screen's pattern is shown in full in Task 9/10 and the repeated screens are described with the exact reducer/useInput to copy. ✓

**Type consistency:** `PickerRow`/`reducePicker`/`initialPickerState`/`selectedIds`/`cursorRow` used in Task 9 match the trace's `list-picker-state.ts` exports. `DeployReporter.stageLog` added in Task 4 is consumed in Tasks 5/6. `Screen` union in Task 1 is consumed by `topScreen`/`breadcrumb`/`navIntent` in Tasks 1/11. `LogViewport`/`reduceLog`/`visibleLines` in Task 3 consumed by Task 7. `onLine` param name identical across Tasks 5/6. ✓

**Note on Task 11 nested-mount risk:** flagged inline — the Shell renders the `<Dashboard>`/`<DeployView>` *components* directly rather than calling `runDashboard`/`runDeployView` (which mount their own Ink roots). This is the single highest-risk task; the fallback (invoke interactive rollback/prune after unmount) is documented in the task so a reviewer can approve the reduced cut if nested mounting misbehaves.
