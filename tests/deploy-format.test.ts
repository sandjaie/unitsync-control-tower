import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { ServiceWaitProgress } from '../backend/src/aws/ecs.js';
import { formatBackendLog, formatRolloutProgress } from '../backend/src/commands/deploy.js';

describe('formatRolloutProgress', () => {
  it('summarizes service counts, target revision, and deployments', () => {
    const target = taskDefinitionArn('backend', 12);
    const progress: ServiceWaitProgress = {
      elapsedSeconds: 60,
      serviceTaskDef: taskDefinitionArn('backend', 11),
      desired: 2,
      running: 1,
      pending: 1,
      stable: false,
      expectedDeploymentGone: false,
      latestEvent: 'service is draining old tasks',
      deployments: [
        {
          status: 'PRIMARY',
          rolloutState: 'IN_PROGRESS',
          taskDef: target,
          desired: 2,
          running: 1,
          pending: 1,
        },
        {
          status: 'ACTIVE',
          rolloutState: 'COMPLETED',
          taskDef: taskDefinitionArn('backend', 11),
          desired: 1,
          running: 1,
          pending: 0,
        },
      ],
    };

    const formatted = formatRolloutProgress(progress, target);

    assert.match(formatted, /Rollout \+60s/);
    assert.match(formatted, /service 1\/2 running 1 pending/);
    assert.match(formatted, /target backend:12/);
    assert.match(formatted, /backend:12 PRIMARY\/IN_PROGRESS 1\/2 run 1 pend/);
    assert.match(formatted, /backend:11 ACTIVE\/COMPLETED 1\/1 run 0 pend/);
  });

  it('calls out when the expected deployment disappears', () => {
    const target = taskDefinitionArn('backend', 12);
    const formatted = formatRolloutProgress(
      {
        elapsedSeconds: 90,
        serviceTaskDef: taskDefinitionArn('backend', 11),
        desired: 1,
        running: 1,
        pending: 0,
        stable: true,
        expectedDeploymentGone: true,
        deployments: [
          {
            status: 'PRIMARY',
            rolloutState: 'COMPLETED',
            taskDef: taskDefinitionArn('backend', 11),
            desired: 1,
            running: 1,
            pending: 0,
          },
        ],
      },
      target,
    );

    assert.match(formatted, /target backend:12 no longer active/);
  });
});

describe('formatBackendLog', () => {
  it('formats structured backend logs with level and error context', () => {
    const formatted = formatBackendLog({
      timestamp: Date.UTC(2026, 0, 1, 8, 5, 9),
      message: JSON.stringify({
        level: 50,
        release: 'develop-abc1234',
        service: 'backend',
        msg: 'boot failed',
        err: { message: 'connection refused' },
      }),
    });

    assert.equal(
      formatted,
      '08:05:09 error develop-abc1234 backend: boot failed (connection refused)',
    );
  });

  it('truncates noisy raw log lines', () => {
    const formatted = formatBackendLog({
      timestamp: Date.UTC(2026, 0, 1, 8, 5, 9),
      message: 'x'.repeat(300),
    });

    assert.equal(formatted.length, 220);
    assert.match(formatted, /^08:05:09 x+/);
  });
});

function taskDefinitionArn(family: string, revision: number): string {
  return `arn:aws:ecs:ap-south-1:111122223333:task-definition/${family}:${revision}`;
}
