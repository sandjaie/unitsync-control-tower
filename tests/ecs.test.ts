import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { selectStaleTaskDefinitions } from '../backend/src/aws/ecs.js';

describe('selectStaleTaskDefinitions', () => {
  it('keeps the newest revisions and returns older revisions as stale', () => {
    const arns = [
      taskDefinitionArn('backend', 5),
      taskDefinitionArn('backend', 4),
      taskDefinitionArn('backend', 3),
      taskDefinitionArn('backend', 2),
      taskDefinitionArn('backend', 1),
    ];

    assert.deepEqual(selectStaleTaskDefinitions(arns, 2), {
      kept: [taskDefinitionArn('backend', 5), taskDefinitionArn('backend', 4)],
      stale: [
        taskDefinitionArn('backend', 3),
        taskDefinitionArn('backend', 2),
        taskDefinitionArn('backend', 1),
      ],
    });
  });

  it('rejects unsafe keep counts', () => {
    assert.throws(() => selectStaleTaskDefinitions([], 1), /keep must be an integer >= 2/);
    assert.throws(() => selectStaleTaskDefinitions([], 2.5), /keep must be an integer >= 2/);
  });
});

function taskDefinitionArn(family: string, revision: number): string {
  return `arn:aws:ecs:ap-south-1:111122223333:task-definition/${family}:${revision}`;
}
