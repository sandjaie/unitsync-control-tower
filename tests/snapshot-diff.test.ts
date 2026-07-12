import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { StatusSnapshot } from '../backend/src/commands/status.js';
import {
  diffSnapshots,
  deriveEvents,
  nextTracker,
  isRolloutActive,
  panelTone,
  localClock,
  relativeAge,
  INITIAL_TRACKER,
  type StageTrackerState,
} from '../cli/src/ui/dashboard/snapshot-diff.js';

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
    image: {
      ref: `registry/backend@sha256:${'a'.repeat(64)}`,
      digest: `sha256:${'a'.repeat(64)}`,
      tag: 'develop-abc1234-20260705120000-1-aaaa',
      sha: 'abc1234',
    },
    frontends: [],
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
    const d2 = diffSnapshots(base(), base({ image: {
      ref: `registry/backend@sha256:${'b'.repeat(64)}`,
      digest: `sha256:${'b'.repeat(64)}`,
      tag: 'develop-d4e5f60-x',
      sha: 'd4e5f60',
    } }));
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
      image: {
        ref: `registry/backend@sha256:${'b'.repeat(64)}`,
        digest: `sha256:${'b'.repeat(64)}`,
        tag: 'develop-d4e5f60-x',
        sha: 'd4e5f60',
      },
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
    // Mid-roll the probes still hit the OLD tasks (rolling's health is
    // green) — that must NOT mark smoke done for the new revision.
    assert.equal(t.smoke, 'pending');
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

  it('marks roll failed on rollout FAILED, leaving smoke pending despite green probes', () => {
    const mid = nextTracker(INITIAL_TRACKER, settled, rolling);
    const failed = nextTracker(mid, rolling, svc({ rollout: 'FAILED', taskDef: `${TD}:43` }));
    assert.equal(failed.roll, 'failed');
    // The FAILED snapshot's probes are green, but they hit the OLD tasks —
    // the new revision never took traffic, so its smoke never ran.
    assert.equal(failed.smoke, 'pending');
  });

  it('resets and restarts when a NEW rollout begins after a completed one', () => {
    const mid = nextTracker(INITIAL_TRACKER, settled, rolling);
    const done = nextTracker(mid, rolling, svc({ taskDef: `${TD}:43` }));
    const again = nextTracker(done, svc({ taskDef: `${TD}:43` }), svc({ rollout: 'IN_PROGRESS', taskDef: `${TD}:44` }));
    assert.equal(again.roll, 'active');
    assert.equal(again.verify, 'pending');
    assert.equal(again.smoke, 'pending'); // previous rollout's smoke result must not leak in
  });
});

describe('isRolloutActive', () => {
  it('is active exactly when rollout is not COMPLETED', () => {
    assert.equal(isRolloutActive(base()), false);
    assert.equal(isRolloutActive(svc({ rollout: 'IN_PROGRESS' })), true);
    assert.equal(isRolloutActive(svc({ rollout: 'FAILED' })), true);
  });
});

describe('panelTone (the at-a-glance outage beacon)', () => {
  const unhealthyProbe = {
    ok: false,
    results: [
      { path: 'healthz', url: 'u', status: 200, ok: true },
      { path: 'readyz', url: 'u', status: 503, ok: false },
    ],
  };

  it('is good when settled and fully healthy', () => {
    assert.equal(panelTone(base()), 'good');
  });

  it('is deploying when a rollout is active and nothing is unhealthy', () => {
    assert.equal(panelTone(svc({ rollout: 'IN_PROGRESS' })), 'deploying');
  });

  it('is alarm on EACH unhealthy signal independently', () => {
    // rds not available
    assert.equal(panelTone(base({ rds: { status: 'rebooting', endpoint: 'x' } })), 'alarm');
    // any probe down (uses the canonical health.ok field)
    assert.equal(panelTone(base({ health: unhealthyProbe })), 'alarm');
    // any task not HEALTHY
    assert.equal(
      panelTone(base({ tasks: [{ taskArn: ARN_A, lastStatus: 'RUNNING', health: 'UNHEALTHY' }] })),
      'alarm',
    );
    // rollout FAILED
    assert.equal(panelTone(svc({ rollout: 'FAILED' })), 'alarm');
  });

  it('alarm WINS over deploying — a FAILED rollout is red, not amber', () => {
    // FAILED is both "rollout active" (isRolloutActive) and unhealthy;
    // the unhealthy check must be evaluated first so it shows red.
    assert.equal(panelTone(svc({ rollout: 'FAILED' })), 'alarm');
    // a healthy IN_PROGRESS rollout with a sick task is still red, not amber.
    assert.equal(
      panelTone(
        base({
          service: { ...base().service, rollout: 'IN_PROGRESS' },
          tasks: [{ taskArn: ARN_A, lastStatus: 'RUNNING', health: 'UNKNOWN' }],
        }),
      ),
      'alarm',
    );
  });
});

describe('localClock', () => {
  it('renders the LOCAL wall clock (HH:MM:SS), not a UTC slice of the ISO string', () => {
    // A fixed UTC instant; assert HH:MM:SS shape and that it reflects the
    // local zone conversion rather than the raw ISO substring.
    const iso = '2026-07-05T10:00:00.000Z';
    const out = localClock(iso);
    assert.match(out, /^\d{2}:\d{2}:\d{2}$/);
    const expected = new Date(iso).toLocaleTimeString('en-GB', { hour12: false });
    assert.equal(out, expected);
  });
});

describe('relativeAge', () => {
  const start = new Date('2026-07-05T10:00:00.000Z').getTime();
  const after = (secs: number) => start + secs * 1000;

  it('formats each magnitude band and clamps a future start to 0s', () => {
    assert.equal(relativeAge(new Date(start).toISOString(), after(45)), '45s');
    assert.equal(relativeAge(new Date(start).toISOString(), after(12 * 60)), '12m');
    assert.equal(relativeAge(new Date(start).toISOString(), after(2 * 3600 + 5 * 60)), '2h 5m');
    assert.equal(relativeAge(new Date(start).toISOString(), after(3 * 86400 + 4 * 3600)), '3d 4h');
    assert.equal(relativeAge(new Date(start).toISOString(), after(-100)), '0s'); // future start clamped
  });

  it('is exact at each boundary', () => {
    assert.equal(relativeAge(new Date(start).toISOString(), after(59)), '59s');
    assert.equal(relativeAge(new Date(start).toISOString(), after(60)), '1m');
    assert.equal(relativeAge(new Date(start).toISOString(), after(3599)), '59m');
    assert.equal(relativeAge(new Date(start).toISOString(), after(3600)), '1h 0m');
    assert.equal(relativeAge(new Date(start).toISOString(), after(86400)), '1d 0h');
  });
});

describe('diffSnapshots — frontends', () => {
  const fe = (key: 'cac' | 'platform', version: string | null) => ({
    key,
    version,
    lastModified: null,
    cloudfront: { status: 'Deployed' as string | undefined, enabled: true as boolean | undefined, invalidating: false },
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
