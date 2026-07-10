import assert from 'node:assert/strict';
import { describe, it, mock } from 'node:test';
import { ecrLogin, listPublishedBuildVersions, resolveBuildVersion, resolvePublishedBuildPair } from '../backend/src/aws/ecr.js';
import { testEnv, fakeClients } from './fixtures.js';

const env = testEnv();

describe('ecrLogin', () => {
  it('decodes the user:password authorization token', async () => {
    const token = Buffer.from('AWS:tok-value', 'utf8').toString('base64');
    const { clients } = fakeClients({
      GetAuthorizationTokenCommand: { authorizationData: [{ authorizationToken: token }] },
    });
    const login = await ecrLogin(clients, env);
    assert.equal(login.username, 'AWS');
    assert.equal(login.password, 'tok-value');
    assert.equal(login.registry, env.ecr.registry);
  });

  it('throws on a malformed token instead of producing garbage credentials', async () => {
    const token = Buffer.from('no-separator-here', 'utf8').toString('base64');
    const { clients } = fakeClients({
      GetAuthorizationTokenCommand: { authorizationData: [{ authorizationToken: token }] },
    });
    await assert.rejects(ecrLogin(clients, env), /malformed/);
  });

  it('throws when no token is returned', async () => {
    const { clients } = fakeClients({ GetAuthorizationTokenCommand: { authorizationData: [] } });
    await assert.rejects(ecrLogin(clients, env), /no token/);
  });
});

describe('published build pairs', () => {
  const backendDigest = `sha256:${'a'.repeat(64)}`;
  const migrateDigest = `sha256:${'b'.repeat(64)}`;

  it('lists only complete backend and Flyway pairs', async () => {
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        {
          imageDetails: [
            { imageDigest: backendDigest, imageTags: ['1.4.0-develop.gabc1234', 'develop'], imagePushedAt: new Date('2026-07-10T10:00:00Z') },
            { imageDigest: `sha256:${'c'.repeat(64)}`, imageTags: ['1.5.0-develop.gdef5678'] },
          ],
        },
        {
          imageDetails: [
            { imageDigest: migrateDigest, imageTags: ['1.4.0-develop.gabc1234', 'develop'], imagePushedAt: new Date('2026-07-10T10:01:00Z') },
          ],
        },
      ],
    });
    const builds = await listPublishedBuildVersions(clients, env, (versions) => Promise.resolve(new Map(versions.map((version) => [version, version]))));
    assert.deepEqual(builds, [{
      version: '1.4.0-develop.gabc1234',
      backendDigest,
      migrateDigest,
      pushedAt: '2026-07-10T10:00:00.000Z',
    }]);
  });

  it('returns only the ten most recently pushed complete pairs by default', async () => {
    const imageDetails = Array.from({ length: 12 }, (_, index) => ({
      imageDigest: `sha256:${index.toString(16).padStart(64, '0')}`,
      imageTags: [`1.4.${index}-develop.gabc1234`],
      imagePushedAt: new Date(Date.UTC(2026, 6, index + 1)),
    }));
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        { imageDetails },
        { imageDetails },
      ],
    });

    const builds = await listPublishedBuildVersions(clients, env, (versions) => Promise.resolve(new Map(versions.map((version) => [version, version]))));

    assert.equal(builds.length, 10);
    assert.equal(builds[0]?.version, '1.4.11-develop.gabc1234');
    assert.equal(builds[9]?.version, '1.4.2-develop.gabc1234');

    const allBuilds = await listPublishedBuildVersions(clients, env, (versions) => Promise.resolve(new Map(versions.map((version) => [version, version]))), null);
    assert.equal(allBuilds.length, 12);
  });

  it('uses backend versions as releases when one unchanged Flyway digest has multiple version tags', async () => {
    const olderBackendDigest = `sha256:${'c'.repeat(64)}`;
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        { imageDetails: [
          { imageDigest: backendDigest, imageTags: ['0.15.0-develop.gabc1234'], imagePushedAt: new Date('2026-07-10T10:00:00Z') },
          { imageDigest: olderBackendDigest, imageTags: ['0.15.0-feature.gdef5678'], imagePushedAt: new Date('2026-07-09T10:00:00Z') },
        ] },
        { imageDetails: [
          { imageDigest: migrateDigest, imageTags: ['0.15.0-develop.gabc1234', '0.15.0-feature.gdef5678'] },
        ] },
      ],
    });

    const builds = await listPublishedBuildVersions(clients, env, (versions) => Promise.resolve(new Map(versions.map((version) => [version, version]))), null);

    assert.deepEqual(builds.map(({ version, migrateDigest: digest }) => ({ version, digest })), [
      { version: '0.15.0-develop.gabc1234', digest: migrateDigest },
      { version: '0.15.0-feature.gdef5678', digest: migrateDigest },
    ]);
  });

  it('uses a legacy Flyway tag when content-tag derivation omitted an unreachable version', async () => {
    const unreachable = '0.15.0-deleted.gdeadbee';
    const healthy = '0.15.0-develop.gabc1234';
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        { imageDetails: [
          { imageDigest: backendDigest, imageTags: [healthy] },
          { imageDigest: `sha256:${'c'.repeat(64)}`, imageTags: [unreachable] },
        ] },
        { imageDetails: [
          { imageDigest: migrateDigest, imageTags: ['flyway-v0298-aaaaaaaa', unreachable] },
        ] },
      ],
    });

    const builds = await listPublishedBuildVersions(
      clients,
      env,
      () => Promise.resolve(new Map([[healthy, 'flyway-v0298-aaaaaaaa']])),
      null,
    );

    assert.deepEqual(builds.map((build) => build.version).sort(), [healthy, unreachable].sort());
  });

  it('warns when a backend build has no Flyway pair', async () => {
    const warning = mock.method(console, 'warn', () => undefined);
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        { imageDetails: [{ imageDigest: backendDigest, imageTags: ['0.15.0-develop.gabc1234'] }] },
        { imageDetails: [] },
      ],
    });
    try {
      const builds = await listPublishedBuildVersions(clients, env, () => Promise.resolve(new Map()));
      assert.deepEqual(builds, []);
      assert.match(String(warning.mock.calls[0]?.arguments[0]), /has no corresponding Flyway image.*omitting/i);
    } finally {
      warning.mock.restore();
    }
  });

  it('resolves Flyway by the selected backend version tag without inspecting its other tags', async () => {
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        { imageDetails: [{ imageDigest: backendDigest }] },
        { imageDetails: [{ imageDigest: migrateDigest }] },
      ],
    });

    assert.deepEqual(
      await resolvePublishedBuildPair(clients, env, '0.15.0-develop.gabc1234', 'flyway-v0298-aaaaaaaa'),
      { version: '0.15.0-develop.gabc1234', backendDigest, migrateDigest },
    );
  });

  it('resolves a floating tag through its digest to exactly one canonical version', async () => {
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        { imageDetails: [{ imageDigest: backendDigest }] },
        { imageDetails: [{ imageDigest: backendDigest, imageTags: ['develop', '1.4.0-develop.gabc1234'] }] },
      ],
    });
    assert.deepEqual(
      await resolveBuildVersion(clients, env, env.ecr.backendRepo, 'develop'),
      { version: '1.4.0-develop.gabc1234', digest: backendDigest },
    );
  });

  it('rejects an ambiguous digest instead of choosing a version arbitrarily', async () => {
    const { clients } = fakeClients({
      DescribeImagesCommand: [
        { imageDetails: [{ imageDigest: backendDigest }] },
        { imageDetails: [{ imageDigest: backendDigest, imageTags: ['1.4.0-develop.gabc1234', '1.4.1-develop.gdef5678'] }] },
      ],
    });
    await assert.rejects(
      resolveBuildVersion(clients, env, env.ecr.backendRepo, 'develop'),
      /exactly one canonical build version/i,
    );
  });
});
