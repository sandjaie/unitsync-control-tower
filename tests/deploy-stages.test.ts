import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { deploymentStages, isDeploymentAction } from '../web/src/lib/deploy-stages.js';

describe('deploymentStages', () => {
  it('tracks the active backend stage from reporter output', () => {
    const stages = deploymentStages(
      'deploy',
      '[migration-safety] reviewed\n[migrate] applied\n[register] Registering backend',
      'running',
    );
    assert.deepEqual(stages.map(({ status }) => status), [
      'succeeded', 'succeeded', 'succeeded', 'succeeded', 'running', 'pending', 'pending', 'pending', 'pending',
    ]);
  });

  it('marks a failed frontend stage and supports every deployment action', () => {
    const stages = deploymentStages(
      'deploy-platform',
      '[preflight] ok\n[download] ok\n[sync] FAILED: denied',
      'failed',
    );
    assert.deepEqual(stages.map(({ status }) => status), ['succeeded', 'succeeded', 'failed', 'pending']);
    for (const action of ['deploy', 'migrate', 'rollback', 'prune', 'deploy-cac', 'deploy-platform']) {
      assert.equal(isDeploymentAction(action), true);
    }
    assert.equal(isDeploymentAction('build'), false);
  });
});
