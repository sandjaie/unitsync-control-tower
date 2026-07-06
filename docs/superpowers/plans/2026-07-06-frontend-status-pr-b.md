# PR B — Frontend Status Section Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking. Depends on PR A (merged): the stamp it reads is populated by the deploy identity feature; an unstamped app renders `unknown`.

## Goal

`uct status` (one-shot text), `uct status --json`, and the live Dashboard grow a **FRONTENDS**
section showing, per *provisioned* Vite app (`cac`, `platform`), the deployed identity stamp,
`index.html` last-modified age, and the CloudFront distribution's propagation state
(`Deployed`/`InProgress` + enabled). Best-effort throughout: an unstamped app renders `unknown`,
a read failure sets an inline `error` on that one row, and neither ever crashes the panel or the
backend sections. This is PR B of the two-PR split in
`docs/superpowers/specs/2026-07-06-frontend-deploy-identity-status-design.md`; it depends on PR A
only for *real* stamp data (without it every app just shows `unknown`).

## Architecture

Read-only, additive. Two new thin AWS shells feed one best-effort fetcher, which becomes the 6th
element of `fetchStatusSnapshot`'s existing `Promise.all`:

```
STATUS (per provisioned app; gated on env.frontends.deployEnabled)
  ├ headObject(clients, bucket, 'index.html')     [clients.s3 — the BUCKET, not the CF URL]
  │   → metadata['uct-version'] (lowercased, unprefixed) + lastModified
  └ distributionStatus(clients, distributionId)   [clients.cloudfront, reuses GetDistribution]
      → { status, enabled }
  frontendStatuses → FrontendStatus[]  ──►  StatusSnapshot.frontends
                                            ├ showStatus text render  (+ destructure, + --json)
                                            ├ Dashboard <Box> FRONTENDS
                                            └ snapshot-diff frontends block (flash on version change)
```

`FrontendStatus` mirrors the spec's data shape (§ Data shape, lines 227-236). `frontendStatuses`
copies the `liveImageTag` best-effort pattern (`status.ts:30-46`): the whole call never rejects;
a per-app throw is captured into that row's `.error` and the loop continues.

**Two silent-drop traps** (`showStatus` hand-lists its fields twice): `frontends` must be added to
BOTH the destructure (`status.ts:82`) AND the `--json` object literal (`status.ts:86`) — each
gets its own dedicated step, each asserted by a dedicated test.

## Tech Stack

- TypeScript (NodeNext ESM, `.js` import specifiers), `@aws-sdk/client-s3` /
  `@aws-sdk/client-cloudfront`, `ink`/`react` for the Dashboard.
- Tests: `node:test` (`describe`/`it`) + `node:assert/strict`, run under `tsx`, in `tests/*.test.ts`.
  AWS I/O is stubbed with `{ s3: { send: () => Promise.resolve(...) } } as never` — the existing
  `tests/s3.test.ts` / `tests/cloudfront.test.ts` convention.

## Global Constraints

- **Reuse, don't reinvent.** Relative time = `relativeAge(isoStart, nowMs)` from
  `src/ui/dashboard/snapshot-diff.ts:227` (returns `"2h 5m"`); append `" ago"` for the text row.
  No new time helper. `FRONTEND_KEYS` (wizard.ts) and `frontendApp` (environments.ts) already exist —
  import them, do not redefine.
- **Best-effort, never crash.** Per-app `try/catch` sets `error` and continues; `frontendStatuses`
  returns `[]` when `deployEnabled` is false; unprovisioned apps (incl. `docs`) are skipped.
- **`version === null` → render `'unknown'`.** No `lastModified` → render `'—'`.
- **HeadObject the BUCKET via `clients.s3`**, never a CloudFront URL (CF strips `x-amz-meta-*`).
- Frontend health is **informational** — it must NOT feed `panelTone`/border color.
- RED before GREEN in every task: a failing test step precedes the implementation step it drives.

---

## Task 1 — `headObject` on the S3 shell

**Files**
- `src/aws/s3.ts` (add import + function)
- `tests/s3.test.ts` (add `describe('headObject')`)

**Interfaces**
```ts
export async function headObject(
  clients: AwsClients,
  bucket: string,
  key: string,
): Promise<{ metadata: Record<string, string>; lastModified: Date | undefined }>
```

**Steps**

- [ ] RED — add to `tests/s3.test.ts`:
  ```ts
  describe('headObject', () => {
    it('parses Metadata and LastModified from the SDK response', async () => {
      const when = new Date('2026-07-06T09:00:00.000Z');
      const clients = {
        s3: {
          send: () => Promise.resolve({ Metadata: { 'uct-version': '0.15.0+develop.f28e0a7' }, LastModified: when }),
        },
      } as never;
      const out = await headObject(clients, 'some-bucket', 'index.html');
      assert.deepEqual(out.metadata, { 'uct-version': '0.15.0+develop.f28e0a7' });
      assert.equal(out.lastModified, when);
    });

    it('defaults metadata to {} when the object has none', async () => {
      const clients = { s3: { send: () => Promise.resolve({}) } } as never;
      const out = await headObject(clients, 'some-bucket', 'index.html');
      assert.deepEqual(out.metadata, {});
      assert.equal(out.lastModified, undefined);
    });
  });
  ```
  Import: extend the existing top-of-file import to
  `import { cacheControlFor, contentTypeFor, staleKeys, syncDir, headBucket, headObject } from '../src/aws/s3.js';`.
  Run `npx tsx --test tests/s3.test.ts` → fails (`headObject` is not exported).

- [ ] GREEN — add `HeadObjectCommand` to the `@aws-sdk/client-s3` import block in `src/aws/s3.ts`:
  ```ts
  import {
    PutObjectCommand,
    DeleteObjectsCommand,
    HeadBucketCommand,
    HeadObjectCommand,
    ListObjectsV2Command,
  } from '@aws-sdk/client-s3';
  ```
  Then add the function (place near `headBucket`):
  ```ts
  /** Read an object's user metadata + last-modified without downloading its body.
   * Status uses this on `index.html` to read the deploy stamp (Metadata keys come
   * back lowercased and un-prefixed, e.g. 'uct-version') and its mtime. */
  export async function headObject(
    clients: AwsClients,
    bucket: string,
    key: string,
  ): Promise<{ metadata: Record<string, string>; lastModified: Date | undefined }> {
    const out = await clients.s3.send(new HeadObjectCommand({ Bucket: bucket, Key: key }));
    return { metadata: out.Metadata ?? {}, lastModified: out.LastModified };
  }
  ```
  Run `npx tsx --test tests/s3.test.ts` → passes.

---

## Task 2 — `distributionStatus` on the CloudFront shell

**Files**
- `src/aws/cloudfront.ts` (add function; `GetDistributionCommand` already imported at line 10)
- `tests/cloudfront.test.ts` (add `describe('distributionStatus')`)

**Interfaces**
```ts
export async function distributionStatus(
  clients: AwsClients,
  id: string,
): Promise<{ status: string | undefined; enabled: boolean | undefined }>
```

**Steps**

- [ ] RED — add to `tests/cloudfront.test.ts`:
  ```ts
  describe('distributionStatus', () => {
    it('maps Status and DistributionConfig.Enabled from GetDistribution', async () => {
      const clients = {
        cloudfront: {
          send: () =>
            Promise.resolve({ Distribution: { Status: 'Deployed', DistributionConfig: { Enabled: true } } }),
        },
      } as never;
      const out = await distributionStatus(clients, 'E1QGCHT7WN13S0');
      assert.equal(out.status, 'Deployed');
      assert.equal(out.enabled, true);
    });

    it('degrades to undefined fields when the SDK omits them', async () => {
      const clients = { cloudfront: { send: () => Promise.resolve({}) } } as never;
      const out = await distributionStatus(clients, 'E1QGCHT7WN13S0');
      assert.equal(out.status, undefined);
      assert.equal(out.enabled, undefined);
    });
  });
  ```
  Import: add `distributionStatus` to the existing
  `import { callerReference, assertDistribution, invalidateIndex } from '../src/aws/cloudfront.js';`.
  Run `npx tsx --test tests/cloudfront.test.ts` → fails.

- [ ] GREEN — add to `src/aws/cloudfront.ts` (`GetDistributionCommand` is already imported):
  ```ts
  /** The distribution's propagation state for the status FRONTENDS section.
   * Enabled is DistributionConfig.Enabled — Distribution.Enabled does NOT exist
   * in the SDK type. Reuses the same GetDistribution call assertDistribution makes. */
  export async function distributionStatus(
    clients: AwsClients,
    id: string,
  ): Promise<{ status: string | undefined; enabled: boolean | undefined }> {
    const out = await clients.cloudfront.send(new GetDistributionCommand({ Id: id }));
    return { status: out.Distribution?.Status, enabled: out.Distribution?.DistributionConfig?.Enabled };
  }
  ```
  Run `npx tsx --test tests/cloudfront.test.ts` → passes.

---

## Task 3 — export `FRONTEND_KEYS`

**Files**
- `src/ui/wizard.ts:63` (add `export`)

Trivial enabling change so `status.ts` can iterate the app keys without redefining them.

**Steps**

- [ ] GREEN — change `src/ui/wizard.ts:63` from
  `const FRONTEND_KEYS: readonly FrontendAppKey[] = ['cac', 'platform', 'docs'];`
  to
  ```ts
  export const FRONTEND_KEYS: readonly FrontendAppKey[] = ['cac', 'platform', 'docs'];
  ```
  No test — a one-line visibility change; `tests/wizard.test.ts` still compiles/passes.
  Run `npx tsx --test tests/wizard.test.ts` → passes.

---

## Task 4 — `FrontendStatus` + `frontendStatuses` fetcher

**Files**
- `src/commands/status.ts` (add type, extend `StatusSnapshot`, add fetcher, wire into `Promise.all`)
- `tests/status.test.ts` (**new file**)

**Interfaces**
```ts
export interface FrontendStatus {
  readonly key: FrontendAppKey;
  readonly version: string | null;
  readonly lastModified: string | null;
  readonly cloudfront: { readonly status: string | undefined; readonly enabled: boolean | undefined };
  readonly error?: string;
}
// StatusSnapshot gains:  readonly frontends: FrontendStatus[];
async function frontendStatuses(clients: AwsClients, env: EnvConfig): Promise<FrontendStatus[]>
```

**Steps**

- [ ] RED — create `tests/status.test.ts`:
  ```ts
  import assert from 'node:assert/strict';
  import { describe, it } from 'node:test';
  import { fetchStatusSnapshot } from '../src/commands/status.js';
  import type { EnvConfig } from '../src/config/environments.js';

  // Minimal AWS stub: every backend fetcher resolves to a benign shape so the
  // snapshot builds; we only assert on `frontends`. cloudfront/s3 vary per test.
  function stubClients(over: Partial<Record<'s3' | 'cloudfront', unknown>> = {}) {
    return {
      s3: over.s3 ?? { send: () => Promise.resolve({ Metadata: {}, LastModified: undefined }) },
      cloudfront: over.cloudfront ?? { send: () => Promise.resolve({ Distribution: {} }) },
      ecs: { send: () => Promise.resolve({ services: [{}], taskArns: [], tasks: [] }) },
      ecr: { send: () => Promise.resolve({}) },
      rds: { send: () => Promise.resolve({ DBInstances: [{ DBInstanceStatus: 'available' }] }) },
    } as never;
  }
  const smokeFn = () => Promise.resolve({ ok: true, results: [] });

  // env with two provisioned apps (cac, platform) + docs absent, mirroring STAGING.
  function envWith(deployEnabled: boolean): EnvConfig {
    return {
      key: 'staging', label: 'Staging',
      // only the fields frontendStatuses reads; cast covers the rest.
      frontends: {
        deployEnabled,
        apps: {
          cac: { bucket: 'b-cac', distributionId: 'E-cac' },
          platform: { bucket: 'b-plat', distributionId: 'E-plat' },
        },
      },
    } as unknown as EnvConfig;
  }

  describe('frontendStatuses (via fetchStatusSnapshot)', () => {
    it('returns [] when deployEnabled is false', async () => {
      const snap = await fetchStatusSnapshot(stubClients(), envWith(false), { smokeFn });
      assert.deepEqual(snap.frontends, []);
    });

    it('covers only provisioned apps and excludes docs', async () => {
      const snap = await fetchStatusSnapshot(stubClients(), envWith(true), { smokeFn });
      assert.deepEqual(snap.frontends.map((f) => f.key).sort(), ['cac', 'platform']);
    });

    it('maps a stamped app: version from uct-version meta, lastModified ISO, cloudfront fields', async () => {
      const when = new Date('2026-07-06T09:00:00.000Z');
      const clients = stubClients({
        s3: { send: () => Promise.resolve({ Metadata: { 'uct-version': '0.15.0+develop.f28e0a7' }, LastModified: when }) },
        cloudfront: { send: () => Promise.resolve({ Distribution: { Status: 'Deployed', DistributionConfig: { Enabled: true } } }) },
      });
      const snap = await fetchStatusSnapshot(clients, envWith(true), { smokeFn });
      const cac = snap.frontends.find((f) => f.key === 'cac')!;
      assert.equal(cac.version, '0.15.0+develop.f28e0a7');
      assert.equal(cac.lastModified, when.toISOString());
      assert.deepEqual(cac.cloudfront, { status: 'Deployed', enabled: true });
      assert.equal(cac.error, undefined);
    });

    it('unstamped app → version null (no uct-version meta)', async () => {
      const snap = await fetchStatusSnapshot(stubClients(), envWith(true), { smokeFn });
      assert.equal(snap.frontends[0].version, null);
      assert.equal(snap.frontends[0].lastModified, null);
    });

    it('a per-app throw sets .error and does NOT reject the whole call', async () => {
      const clients = stubClients({ s3: { send: () => Promise.reject(new Error('AccessDenied')) } });
      const snap = await fetchStatusSnapshot(clients, envWith(true), { smokeFn });
      assert.equal(snap.frontends.length, 2);
      for (const f of snap.frontends) assert.match(f.error ?? '', /AccessDenied/);
    });
  });
  ```
  Run `npx tsx --test tests/status.test.ts` → fails (`frontends` absent from snapshot).

- [ ] GREEN — in `src/commands/status.ts`, extend the imports:
  ```ts
  import { frontendApp, type FrontendAppKey } from '../config/environments.js';
  import { headObject } from '../aws/s3.js';
  import { distributionStatus } from '../aws/cloudfront.js';
  import { FRONTEND_KEYS } from '../ui/wizard.js';
  ```
  (The existing `import type { EnvConfig } ...` line stays; add the value import of `frontendApp`
  + `FrontendAppKey` type as shown, or merge into that line.)

- [ ] GREEN — add `FrontendStatus` and extend `StatusSnapshot` in `src/commands/status.ts`
  (right after the existing `StatusSnapshot` interface, and add the field into it):
  ```ts
  export interface FrontendStatus {
    readonly key: FrontendAppKey;
    readonly version: string | null;       // e.g. '0.15.0+develop.f28e0a7', or null → 'unknown'
    readonly lastModified: string | null;  // ISO of index.html LastModified, or null
    readonly cloudfront: { readonly status: string | undefined; readonly enabled: boolean | undefined };
    readonly error?: string;               // set when a read failed; row shows it inline
  }
  ```
  Add to `StatusSnapshot` (as the last field, before `fetchedAt` is fine — keep `fetchedAt` last):
  ```ts
    readonly frontends: FrontendStatus[];
    readonly fetchedAt: string;
  ```

- [ ] GREEN — add the best-effort fetcher next to `liveImageTag` in `src/commands/status.ts`
  (copy its try/catch→safe shape, but per-app so one bad app degrades to a row, not a null list):
  ```ts
  /** Per provisioned Vite app: the deployed stamp (index.html 'uct-version'
   * metadata), its last-modified time, and the CloudFront propagation state.
   * Best-effort like liveImageTag — gated off entirely when frontend deploy is
   * disabled, and a per-app read failure is captured in that row's `error`
   * (never thrown), so status still renders the backend + the other apps. */
  async function frontendStatuses(clients: AwsClients, env: EnvConfig): Promise<FrontendStatus[]> {
    if (!env.frontends.deployEnabled) return [];
    const out: FrontendStatus[] = [];
    for (const key of FRONTEND_KEYS) {
      const app = frontendApp(env, key);
      if (!app) continue; // unprovisioned (e.g. docs) — not shown
      try {
        const [head, cf] = await Promise.all([
          headObject(clients, app.bucket, 'index.html'),
          distributionStatus(clients, app.distributionId),
        ]);
        out.push({
          key,
          version: head.metadata['uct-version'] ?? null,
          lastModified: head.lastModified?.toISOString() ?? null,
          cloudfront: cf,
        });
      } catch (e) {
        out.push({
          key,
          version: null,
          lastModified: null,
          cloudfront: { status: undefined, enabled: undefined },
          error: (e as Error).message,
        });
      }
    }
    return out;
  }
  ```

- [ ] GREEN — wire it into `fetchStatusSnapshot`'s `Promise.all` as the 6th element and thread it
  into the returned object:
  ```ts
    const [service, tasks, rds, health, image, frontends] = await Promise.all([
      serviceStatus(clients, env),
      runningTasks(clients, env),
      rdsStatus(clients, env),
      (deps.smokeFn ?? smoke)(env),
      liveImageTag(clients, env),
      frontendStatuses(clients, env),
    ]);
    return { service, tasks, rds, health, image, frontends, fetchedAt: new Date().toISOString() };
  ```
  Run `npx tsx --test tests/status.test.ts` → all five cases pass.

---

## Task 5 — Trap A: the `showStatus` destructure

**Files**
- `src/commands/status.ts:82` (add `frontends` to the destructure)
- `tests/status.test.ts` (trap assertion — the destructure surfaces `frontends`)

The `showStatus` destructure hand-lists fields; omitting `frontends` here silently drops it from
the text render even though the snapshot carries it. Dedicated step + assertion.

**Steps**

- [ ] RED — add to `tests/status.test.ts`. Since `showStatus` writes to `process.stdout`, assert the
  destructure indirectly by asserting the snapshot carries `frontends` (the field the destructure
  reads) AND that the `--json` path — which reads from the same destructure — emits it (Task 6
  strengthens this). Add here the snapshot-level guard that both traps depend on:
  ```ts
  it('the snapshot carries frontends so showStatus can destructure it (trap A)', async () => {
    const snap = await fetchStatusSnapshot(stubClients(), envWith(true), { smokeFn });
    assert.ok('frontends' in snap, 'StatusSnapshot must expose frontends');
    assert.ok(Array.isArray(snap.frontends));
  });
  ```
  (This already passes after Task 4; it is the regression guard that the field the destructure
  needs exists. The destructure edit itself is verified by the Task 6 `--json` output test, which
  reads through the destructured object.)

- [ ] GREEN — edit `src/commands/status.ts:82`:
  ```ts
  const { service: svc, tasks, rds, health, image, frontends } = await fetchStatusSnapshot(clients, env, deps);
  ```

---

## Task 6 — Trap B: the `--json` object + JSON output test

**Files**
- `src/commands/status.ts:86` (add `frontends` to the hand-listed `--json` object)
- `tests/status.test.ts` (capture stdout, assert `frontends` present in the emitted JSON)

**Steps**

- [ ] RED — add to `tests/status.test.ts` (drive `showStatus(..., json=true)`, capture stdout):
  ```ts
  import { showStatus } from '../src/commands/status.js';

  it('--json output includes the frontends array (trap B)', async () => {
    const chunks: string[] = [];
    const orig = process.stdout.write.bind(process.stdout);
    (process.stdout as unknown as { write: (s: string) => boolean }).write = (s: string) => {
      chunks.push(s);
      return true;
    };
    try {
      const clients = stubClients({
        s3: { send: () => Promise.resolve({ Metadata: { 'uct-version': '0.15.0+develop.f28e0a7' }, LastModified: new Date() }) },
        cloudfront: { send: () => Promise.resolve({ Distribution: { Status: 'Deployed', DistributionConfig: { Enabled: true } } }) },
      });
      await showStatus(clients, envWith(true), true, { smokeFn });
    } finally {
      (process.stdout as unknown as { write: typeof orig }).write = orig;
    }
    const parsed = JSON.parse(chunks.join(''));
    assert.ok(Array.isArray(parsed.frontends), 'json must include frontends[]');
    assert.equal(parsed.frontends.find((f: { key: string }) => f.key === 'cac').version, '0.15.0+develop.f28e0a7');
  });
  ```
  Run `npx tsx --test tests/status.test.ts` → the new case fails (`parsed.frontends` is `undefined`).

- [ ] GREEN — edit the `--json` object literal at `src/commands/status.ts:86`:
  ```ts
  `${JSON.stringify({ env: env.key, service: svc, tasks, rds, health, image, frontends })}\n`,
  ```
  Run `npx tsx --test tests/status.test.ts` → passes.

---

## Task 7 — FRONTENDS text render in `showStatus`

**Files**
- `src/commands/status.ts` (append rows to the existing `lines` array)

Row format (spec §Data shape, line 242): `  cac       0.15.0+develop.f28e0a7   2h 5m ago   CF Deployed`.
Pad the app key (widest is `platform` = 8 chars); `version ?? 'unknown'`; `relativeAge(lastModified, now)+' ago'`
or `'—'` when no `lastModified`; `'CF ' + status` or `'CF —'`; when `error` is set show `⚠ <error>` inline.

**Steps**

- [ ] GREEN — add the `relativeAge` import to `src/commands/status.ts`:
  ```ts
  import { relativeAge } from '../ui/dashboard/snapshot-diff.js';
  ```

- [ ] GREEN — build the rows and splice them into the existing `lines` array in `showStatus`
  (after the `health.results` map entry, still inside the `lines` literal), so a `FRONTENDS`
  heading + rows only appear when there are provisioned apps:
  ```ts
    const now = Date.now();
    const feRows = frontends.map((f) => {
      const key = f.key.padEnd(9);
      if (f.error) return `${c.label('  ' + key)} ⚠ ${f.error}`;
      const ver = f.version ?? 'unknown';
      const age = f.lastModified ? `${relativeAge(f.lastModified, now)} ago` : '—';
      const cf = f.cloudfront.status ? `CF ${f.cloudfront.status}` : 'CF —';
      return `  ${key} ${ver}   ${age}   ${cf}`;
    });
  ```
  Then extend the `lines` array's tail:
  ```ts
      ...health.results.map((r) => `${c.label('http')}      ${r.path} ${httpGlyph(r.status)}`),
      ...(feRows.length ? [c.label('FRONTENDS'), ...feRows] : []),
    ];
  ```
  (`c.label` dims the `FRONTENDS` heading, matching how other rows dim their labels.)
  Verify end-to-end: `printf 'q\n' | npx tsx src/index.ts status --env staging --json` still emits
  valid JSON, and the non-`--json` path renders a FRONTENDS block (real AWS or manual eyeball;
  covered structurally by the Task 6 JSON test).

---

## Task 8 — `snapshot-diff` frontends block (flash on version change)

**Files**
- `src/ui/dashboard/snapshot-diff.ts` (add `frontend:${key}` comparisons in `diffSnapshots`; update the `ChangedFields` doc comment)
- `tests/snapshot-diff.test.ts` (add frontends-flash cases)

**Steps**

- [ ] RED — add to `tests/snapshot-diff.test.ts` (reuse the file's existing snapshot fixture/factory;
  a `mk`/`base` helper already exists there — extend it to carry `frontends`, defaulting to `[]`):
  ```ts
  describe('diffSnapshots — frontends', () => {
    const fe = (key: string, version: string | null) => ({
      key, version, lastModified: null, cloudfront: { status: 'Deployed', enabled: true },
    });

    it('flashes frontend:<key> identity when the version changes', () => {
      const prev = base({ frontends: [fe('cac', '0.15.0+develop.aaaaaaa')] });
      const next = base({ frontends: [fe('cac', '0.16.0+develop.bbbbbbb')] });
      assert.equal(diffSnapshots(prev, next).get('frontend:cac'), 'identity');
    });

    it('does not flash when the version is unchanged', () => {
      const prev = base({ frontends: [fe('cac', '0.15.0+develop.aaaaaaa')] });
      const next = base({ frontends: [fe('cac', '0.15.0+develop.aaaaaaa')] });
      assert.equal(diffSnapshots(prev, next).has('frontend:cac'), false);
    });
  });
  ```
  (If the existing fixture factory does not yet accept `frontends`, add `frontends: over.frontends ?? []`
  to it — a one-line default so every prior test still constructs a valid snapshot.)
  Run `npx tsx --test tests/snapshot-diff.test.ts` → the frontends cases fail.

- [ ] GREEN — in `src/ui/dashboard/snapshot-diff.ts`, extend the `ChangedFields` doc comment
  (line 18-19) to mention the new key:
  ```ts
  /** Keyed by field: 'service.status' | 'service.counts' | 'service.rollout' |
   * 'service.taskDef' | 'image' | 'breaker' | 'rds' | `task:${arn}` |
   * `http:${path}` | `frontend:${key}`. */
  ```
  Then add the frontends comparison block inside `diffSnapshots` (before `return changed;`),
  mirroring the task-by-key pattern; identity change = `'identity'` flash (frontend health is
  informational, so it is never `'good'`/`'bad'`):
  ```ts
    const prevFe = new Map(prev.frontends.map((f) => [f.key, f]));
    for (const f of next.frontends) {
      const before = prevFe.get(f.key);
      if (before && before.version !== f.version) changed.set(`frontend:${f.key}`, 'identity');
    }
  ```
  Run `npx tsx --test tests/snapshot-diff.test.ts` → passes.

---

## Task 9 — Dashboard FRONTENDS `<Box>`

**Files**
- `src/ui/dashboard/Dashboard.tsx` (add a FRONTENDS section mirroring the HEALTH block)

Render-only, no test imports this file by design (UCT-12). Mirror the HEALTH `<Box>`: a `Section`
heading, one `<Text>` row per `snap.frontends` entry, each version wrapped in a
`<Flash id={`frontend:${f.key}`}>` so a diff flash lands. `relativeAge` is already imported.

**Steps**

- [ ] GREEN — add a FRONTENDS `<Box>` in `src/ui/dashboard/Dashboard.tsx`, after the HEALTH `<Box>`
  (closes at line 338) and before the EVENTS block, guarded so it only shows when there are apps:
  ```tsx
        {/* FRONTENDS — per provisioned Vite app: stamp, index.html age, CF state.
            Informational: does NOT drive panelTone/border. */}
        {snap.frontends.length > 0 && (
          <Box flexDirection="column" marginTop={1}>
            <Section title="FRONTENDS" />
            {snap.frontends.map((f) => (
              <Text key={f.key}>
                {'  '}
                <Text bold>{f.key.padEnd(9)}</Text>{' '}
                {f.error ? (
                  <Text color={DEPLOYING}>⚠ {f.error}</Text>
                ) : (
                  <>
                    <Flash id={`frontend:${f.key}`} flashes={flashes}>
                      <Text>{f.version ?? 'unknown'}</Text>
                    </Flash>
                    {f.lastModified && <Text dimColor>   {relativeAge(f.lastModified, now)} ago</Text>}
                    <Text dimColor>   CF {f.cloudfront.status ?? '—'}</Text>
                  </>
                )}
              </Text>
            ))}
          </Box>
        )}
  ```
  Verify: `npx tsc --noEmit` compiles (JSX/prop types), then eyeball the live dashboard against
  staging (`npx tsx src/index.ts` → Status) — a FRONTENDS section appears under HEALTH; deploying a
  frontend flashes its `frontend:<key>` row on the next poll.

---

## Final verification

- [ ] `npx tsc --noEmit` clean.
- [ ] `npx tsx --test tests/s3.test.ts tests/cloudfront.test.ts tests/status.test.ts tests/snapshot-diff.test.ts`
      all pass.
- [ ] Full suite: `npm test` green (no regression in the touched files — `wizard`, `status`, `s3`,
      `cloudfront`, `snapshot-diff`).
- [ ] Run all `.agents/` reviewer lanes on the branch diff and fix findings before opening the PR
      (standing rule). PR body notes: PR B of the frontend-deploy-identity spec; unstamped apps
      render `unknown` until PR A lands.
