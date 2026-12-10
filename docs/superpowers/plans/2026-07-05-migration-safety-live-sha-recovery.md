# Migration-Safety Live-Commit Recovery from Tag-Referenced Images — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the migration-safety preflight scope to "migrations new since live" when the live backend image is tag-referenced (`…:develop-45d504b`), instead of falling back to scanning all 290 migration files.

**Architecture:** Add a narrow, well-tested tag→sha recoverer (`shaFromDeployTag`) beside the existing strict `deployTagSha`. Teach `migrationFilesChangedSinceLive` to recover the live commit directly from the image's tag portion (no ECR round-trip) before its existing digest→ECR-tags path, gated by a `git rev-parse --verify` validation that fails safe to scan-all. Cap the scan-all warning output so the fallback is survivable.

**Tech Stack:** TypeScript (ESM, `.js` import specifiers), Node's built-in `node:test` runner + `node:assert/strict`, `execFileSync` for git, `@clack/prompts` for operator I/O.

## Global Constraints

- **Never weaken the safety invariant.** The candidate set must contain everything the Docker build bakes that live does not have. Recovery may only NARROW the scan when it is certain; any doubt falls back to scan-all (over-scan is harmless, under-scan is a defect). — verbatim intent from spec "Goals" and "Error handling".
- **Do not touch the hardened `DEPLOY_TAG` regex or `deployTagSha`.** The new bare-form recovery is an ADDITIONAL, narrower path layered on top. — spec §Design.1.
- **A recovered sha is trusted only after `git rev-parse --verify <sha>^{commit}` succeeds in the checked-out repo.** — spec §Design.2, "safety gate".
- **Only unambiguous bare forms `develop-<sha>` and `local-<sha>` are recovered.** Slugged forms (`release-…`, `ref-…`) return null → scan-all. — spec §Non-goals.
- **The gate decision and the returned `findings` array are unchanged.** Only the RENDERED warning list is capped. — spec §Design.3.
- Import specifiers use the `.js` extension (ESM). Tests live under `tests/` and run via `npm test`.

---

### Task 1: `shaFromDeployTag` — recover the sha from a deploy tag, including bare unambiguous forms

**Files:**
- Modify: `src/build/docker.ts` (add function after `deployTagSha` at line 166)
- Test: `tests/docker.test.ts` (add cases to the existing `describe('deploy tag scheme …')` block, ends at line 184)

**Interfaces:**
- Consumes: existing `deployTagSha(tag: string): string | null` (line 164).
- Produces: `export function shaFromDeployTag(tag: string): string | null` — returns the 7–40-char git sha from the current full-suffix scheme (via `deployTagSha`) OR from a bare `develop-<sha>` / `local-<sha>` tag; `null` for anything else (including ambiguous `release-…`/`ref-…` bare forms). Task 3 consumes this.

- [ ] **Step 1: Write the failing tests**

Add to `tests/docker.test.ts`. First add `shaFromDeployTag` to the import block at lines 6–14 (insert after `deployTagSha,`):

```ts
  deployTagSha,
  shaFromDeployTag,
```

Then add this `describe` block after the existing deploy-tag block (after line 184):

```ts
describe('shaFromDeployTag (recover the live commit sha, incl. bare legacy tags)', () => {
  const sha = 'abc1234def5678900000000000000000000000ff';

  it('recovers the sha from the current full-suffix scheme (delegates to deployTagSha)', () => {
    const tag = deployTag({ kind: 'develop' }, sha);
    assert.equal(shaFromDeployTag(tag), sha.slice(0, 7));
  });

  it('recovers the sha from a bare develop-<sha> tag (older scheme, no unique suffix)', () => {
    assert.equal(shaFromDeployTag('develop-45d504b'), '45d504b');
    assert.equal(shaFromDeployTag('develop-a1b2c3d4e5'), 'a1b2c3d4e5');
  });

  it('recovers the sha from a bare local-<sha> tag', () => {
    assert.equal(shaFromDeployTag('local-45d504b'), '45d504b');
  });

  it('returns null for ambiguous slugged bare forms (release-/ref-)', () => {
    // The slug/sha boundary is undecidable without guessing; a wrong guess is
    // worse than scan-all, so these deliberately do NOT recover.
    assert.equal(shaFromDeployTag('release-v1-4-2-45d504b'), null);
    assert.equal(shaFromDeployTag('ref-feature-foo-45d504b'), null);
  });

  it('returns null for non-hex, too-short, and non-deploy tags', () => {
    assert.equal(shaFromDeployTag('develop-nothex'), null);
    assert.equal(shaFromDeployTag('develop-abc12'), null); // < 7 hex chars
    assert.equal(shaFromDeployTag('latest'), null);
    assert.equal(shaFromDeployTag(`sha256:${'a'.repeat(64)}`), null);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/docker.test.ts 2>&1 | tail -20`
Expected: FAIL — `shaFromDeployTag is not a function` / `SyntaxError: … does not provide an export named 'shaFromDeployTag'`.

- [ ] **Step 3: Write the minimal implementation**

In `src/build/docker.ts`, add immediately after `deployTagSha` (after line 166):

```ts
/**
 * Recover the 7–40-char git sha from a tag the tool may have pushed, covering
 * BOTH the current unique-suffix scheme (via deployTagSha) AND the bare,
 * unambiguous `develop-<sha>` / `local-<sha>` forms an older scheme produced
 * (e.g. a live image tagged `develop-45d504b`). Ambiguous slugged bare forms
 * (`release-<slug>-<sha>`, `ref-<slug>-<sha>`) are NOT parsed here — the
 * slug/sha boundary is undecidable, and a wrong base is worse than scan-all —
 * so they return null and the caller falls back to scanning every migration.
 * Returns null when no sha can be recovered UNAMBIGUOUSLY.
 */
export function shaFromDeployTag(tag: string): string | null {
  const full = deployTagSha(tag);
  if (full) return full;
  return tag.match(/^(?:develop|local)-([0-9a-f]{7,40})$/)?.[1] ?? null;
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/docker.test.ts 2>&1 | tail -20`
Expected: PASS — all `shaFromDeployTag` cases green, and the existing `deploy tag scheme` block still green (nothing in `deployTagSha`/`DEPLOY_TAG` changed).

- [ ] **Step 5: Commit**

```bash
git add src/build/docker.ts tests/docker.test.ts
git commit -m "feat(docker): recover live sha from bare develop-/local- deploy tags

Add shaFromDeployTag layered over the strict deployTagSha: recovers the
git sha from the current full-suffix scheme AND the bare develop-<sha> /
local-<sha> forms an older scheme produced, while leaving ambiguous
release-/ref- slugged tags unrecovered (they fall back to scan-all).
DEPLOY_TAG and deployTagSha are unchanged."
```

---

### Task 2: `shaFromImageRefTag` — extract a deploy-tag sha from a full image ref

**Files:**
- Modify: `src/build/docker.ts` (add function after `shaFromDeployTag` from Task 1)
- Test: `tests/docker.test.ts` (add a `describe` block after the Task 1 block)

**Interfaces:**
- Consumes: `shaFromDeployTag` (Task 1).
- Produces: `export function shaFromImageRefTag(imageRef: string): string | null` — given a full image ref (`registry[:port]/repo:tag` or `registry/repo@sha256:…`), extracts the `:tag` portion and runs it through `shaFromDeployTag`; returns null for digest-only refs, refs with no tag, or tags whose sha is unrecoverable. Task 3 consumes this.

- [ ] **Step 1: Write the failing tests**

Add `shaFromImageRefTag` to the `tests/docker.test.ts` import block (after `shaFromDeployTag,` added in Task 1):

```ts
  shaFromDeployTag,
  shaFromImageRefTag,
```

Add this block after the `shaFromDeployTag` describe:

```ts
describe('shaFromImageRefTag (pull the sha out of a full image ref)', () => {
  const REG = '222222222222.dkr.ecr.ap-south-1.amazonaws.com';
  const REPO = 'us-shared-ap-south-1-ecr-repository-backend-api-reg-01';

  it('recovers the sha from a tag-referenced image (registry has no port)', () => {
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}:develop-45d504b`), '45d504b');
  });

  it('recovers the sha from a full-suffix tag on an image ref', () => {
    const tag = 'develop-a1b2c3d-20260101120000-4242-9f8e7d';
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}:${tag}`), 'a1b2c3d');
  });

  it('ignores a registry :port colon and reads the real trailing tag', () => {
    assert.equal(shaFromImageRefTag(`localhost:5000/${REPO}:develop-45d504b`), '45d504b');
  });

  it('returns null for a digest-only ref (no tag to parse)', () => {
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}@sha256:${'d'.repeat(64)}`), null);
  });

  it('returns null for an untagged ref and for an unrecoverable tag', () => {
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}`), null);
    assert.equal(shaFromImageRefTag(`${REG}/${REPO}:latest`), null);
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/docker.test.ts 2>&1 | tail -20`
Expected: FAIL — `shaFromImageRefTag is not a function` / no such export.

- [ ] **Step 3: Write the minimal implementation**

In `src/build/docker.ts`, add after `shaFromDeployTag`:

```ts
/**
 * Recover a deploy-tag sha directly from a full image ref
 * (`registry[:port]/repo:tag`). The tag is the substring after the LAST colon
 * only when that colon comes after the final `/` — this skips a `registry:port`
 * colon, which precedes the repo path. A digest ref (`…@sha256:…`) has no
 * deploy tag, so it yields null. Returns null when no sha is recoverable.
 */
export function shaFromImageRefTag(imageRef: string): string | null {
  const lastSlash = imageRef.lastIndexOf('/');
  const lastColon = imageRef.lastIndexOf(':');
  if (lastColon <= lastSlash) return null; // no tag after the repo path (or registry:port only)
  const tag = imageRef.slice(lastColon + 1);
  return shaFromDeployTag(tag);
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/docker.test.ts 2>&1 | tail -20`
Expected: PASS — all `shaFromImageRefTag` cases green.

- [ ] **Step 5: Commit**

```bash
git add src/build/docker.ts tests/docker.test.ts
git commit -m "feat(docker): extract deploy-tag sha from a full image ref

shaFromImageRefTag slices the :tag portion of registry[:port]/repo:tag
(guarding the registry:port colon) and recovers the sha via
shaFromDeployTag; digest-only and untagged refs yield null."
```

---

### Task 3: Recover the live commit from a tag-referenced image in the preflight

**Files:**
- Modify: `src/commands/migration-safety.ts` — import (line 20), `migrationFilesChangedSinceLive` (lines 216–279)
- Test: `tests/migration-candidates.test.ts` — add cases to the existing `describe('scanCandidateMigrations candidate selection …')` block (ends line 141)

**Interfaces:**
- Consumes: `shaFromImageRefTag` (Task 2), existing `liveBackendImage`, `imageTagsForDigest`, `shaFromDeployTag` (Task 1, replaces the current `deployTagSha` use on line 229), the module-local `git(root, args)` (line 409).
- Produces: no new export — behavior change only. `migrationFilesChangedSinceLive` now returns `reliable: true` scoping when the live image is tag-referenced with a recoverable, git-validated sha; still returns `reliable: false` (→ scan-all) on any ambiguity or validation failure.

- [ ] **Step 1: Write the failing tests**

In `tests/migration-candidates.test.ts`, the existing helper `awsHandlersForLive` (lines 73–94) builds a **digest**-referenced live image. Add a sibling helper and tests. Insert this helper right after `awsHandlersForLive` closes (after line 94):

```ts
  // Live image referenced by TAG (…:develop-<sha>) rather than digest — the
  // real staging shape. No DescribeImages round-trip is needed: the sha is
  // already in the tag.
  function awsHandlersForLiveTag(sha: string, tag = `develop-${sha.slice(0, 7)}`) {
    return {
      DescribeServicesCommand: {
        services: [{ taskDefinition: 'arn:aws:ecs:x:1:task-definition/backend-family:7' }],
      },
      DescribeTaskDefinitionCommand: {
        taskDefinition: {
          containerDefinitions: [
            { name: 'backend-api', image: `${env.ecr.registry}/${env.ecr.backendRepo}:${tag}` },
          ],
        },
      },
    };
  }
```

Then add these three `it` blocks after the existing `'includes commits since live …'` test (after line 108):

```ts
  it('scopes to changed-since files when the live image is TAG-referenced (develop-<sha>)', async () => {
    const { clients } = fakeClients(awsHandlersForLiveTag(liveSha));
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    const names = result.scannedFiles.map((f) => f.split('/').pop());
    assert.deepEqual(names, [
      'V0002__committed.sql',
      'V0003__untracked.sql',
      'V0004__ignored.sql',
      'V0005__renamed.sql',
    ]);
    assert.match(result.basis, /tag sha/);
    assert.match(result.basis, /working tree \+ untracked included/);
  });

  it('falls back to scan-all when the tag sha is not a real commit in this checkout', async () => {
    // A recovered-but-unresolvable sha must NOT be trusted as a diff base.
    const { clients } = fakeClients(awsHandlersForLiveTag('deadbee', 'develop-deadbee'));
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    const names = result.scannedFiles.map((f) => f.split('/').pop());
    assert.deepEqual(names, [
      'V0002__committed.sql',
      'V0003__untracked.sql',
      'V0004__ignored.sql',
      'V0005__renamed.sql',
    ]);
    assert.match(result.basis, /ALL .* migration file\(s\) as fallback/);
  });

  it('falls back to scan-all for an ambiguous slugged tag (release-/ref-)', async () => {
    const { clients } = fakeClients(
      awsHandlersForLiveTag(liveSha, `release-v1-4-2-${liveSha.slice(0, 7)}`),
    );
    const result = await scanCandidateMigrations(clients, env, { kind: 'local', path: root });

    assert.match(result.basis, /ALL .* migration file\(s\) as fallback/);
  });
```

Note: the scan-all tests assert on `basis`, not just file names — in this fixture the changed-since set happens to equal the full set, so `basis` is the only signal that distinguishes the code path taken.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- tests/migration-candidates.test.ts 2>&1 | tail -30`
Expected: FAIL — the tag-referenced test fails because current code hits `if (!digest)` and returns `reliable: false` → the basis is the scan-all fallback string, not `/tag sha/`. (The two scan-all tests may pass incidentally today but must stay green after the change — they pin the fail-safe behavior.)

- [ ] **Step 3: Write the implementation**

3a. In `src/commands/migration-safety.ts`, change the import on line 20 from `deployTagSha` to `shaFromDeployTag` and add `shaFromImageRefTag`:

```ts
import { assertAppRepo, shaFromDeployTag, shaFromImageRefTag } from '../build/docker.js';
```

3b. Replace the whole body of `migrationFilesChangedSinceLive` (lines 216–279) with the version below. It factors the shared "diff since a commit" logic into a helper, tries the tag-ref path first (git-validated), then the existing digest path, then fails safe:

```ts
async function migrationFilesChangedSinceLive(
  clients: AwsClients,
  env: EnvConfig,
  root: string,
): Promise<CandidateSelection> {
  try {
    const liveImage = await liveBackendImage(clients, env);

    // Preferred: the live image is TAG-referenced (…:develop-<sha>) — the sha
    // is already IN the ref, so recover it directly with no ECR round-trip.
    const tagSha = shaFromImageRefTag(liveImage);
    if (tagSha) {
      const commit = tryResolveCommit(root, tagSha);
      if (commit) {
        return diffSinceLive(root, commit, `live backend tag sha ${tagSha}`);
      }
      // Recovered a sha but it is not a commit in this checkout — do NOT trust
      // it as a diff base. Fall through to the digest path / scan-all.
    }

    // Fallback: a DIGEST-referenced image (…@sha256:…) — look the digest's ECR
    // tags up and recover the sha from a recognized deploy tag among them.
    const digest = liveImage.match(/@(sha256:[0-9a-f]{64})$/)?.[1];
    if (!digest) {
      return {
        files: [],
        basis: `live backend image tag is not a recognized deploy tag (${liveImage.split('/').pop()})`,
        reliable: false,
      };
    }
    const tags = await imageTagsForDigest(clients, env, env.ecr.backendRepo, digest);
    const shortSha = tags.map((tag) => shaFromDeployTag(tag)).find((sha): sha is string => sha !== null);
    if (!shortSha) {
      return {
        files: [],
        basis: `no develop-<sha> tag found for live backend digest ${digest.slice(0, 19)}`,
        reliable: false,
      };
    }
    const commit = tryResolveCommit(root, shortSha);
    if (!commit) {
      return {
        files: [],
        basis: `live backend digest sha ${shortSha} is not a commit in this checkout`,
        reliable: false,
      };
    }
    return diffSinceLive(root, commit, `live backend ${shortSha}`);
  } catch (e) {
    return {
      files: [],
      basis: `could not derive live backend commit (${(e as Error).message})`,
      reliable: false,
    };
  }
}

/** Resolve a (short or full) sha to a commit in `root`, or null if it is not a
 *  real commit here. This is the safety gate: a recovered sha is trusted as a
 *  diff base only after this succeeds. */
function tryResolveCommit(root: string, sha: string): string | null {
  try {
    return git(root, ['rev-parse', '--verify', `${sha}^{commit}`]);
  } catch {
    return null;
  }
}

/** The candidate set of migrations the build would bake that `liveCommit` does
 *  not have: working-tree changes since liveCommit PLUS untracked files. */
function diffSinceLive(root: string, liveCommit: string, shaLabel: string): CandidateSelection {
  // Diff the WORKING TREE against the live commit (no `..HEAD`): the Docker
  // build bakes the working tree, so uncommitted migration edits MUST be in
  // the candidate set. Untracked migration files are unioned in separately —
  // `git diff` cannot see them.
  // --no-renames: a modified-and-renamed migration would otherwise be
  // classified R and slip past the AM filter — Flyway would run it as a new
  // version, unscanned. With renames off it appears as a plain A.
  const changed = git(root, [
    'diff',
    '--name-only',
    '--no-renames',
    '--diff-filter=AM',
    liveCommit,
    '--',
    MIGRATION_DIR,
  ]).split('\n');
  // No --exclude-standard: even a GITIGNORED migration gets baked into the
  // image by the Docker build, so it must be scanned. The isMigrationFile
  // filter keeps editor droppings out of the candidate set.
  const untracked = git(root, ['ls-files', '--others', '--', MIGRATION_DIR]).split('\n');
  const names = [...new Set([...changed, ...untracked])]
    .filter((name) => isMigrationFile(name))
    .sort();
  return {
    files: names,
    basis: `migrations changed since ${shaLabel} (working tree + untracked included)`,
    reliable: true,
  };
}
```

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- tests/migration-candidates.test.ts 2>&1 | tail -30`
Expected: PASS — the tag-referenced test now scopes and its basis matches `/tag sha/`; the not-a-commit and slugged-tag tests fall back to scan-all; the original digest-path test (`'includes commits since live …'`) still passes (its basis is now `migrations changed since live backend <sha> …`, still matching `/working tree \+ untracked included/`).

- [ ] **Step 5: Run the full suite to catch cross-file regressions**

Run: `npm test 2>&1 | tail -25`
Expected: PASS — all suites green. In particular `tests/docker.test.ts` (Tasks 1–2) and `tests/migration-safety.test.ts` (unchanged gating tests) stay green.

- [ ] **Step 6: Commit**

```bash
git add src/commands/migration-safety.ts tests/migration-candidates.test.ts
git commit -m "fix(migration-safety): scope scan when live image is tag-referenced

The preflight recovered the live commit only from a digest-referenced
image, so on staging (live image tagged :develop-<sha>, not a digest) it
bailed to scanning all 290 migrations. Recover the sha directly from the
image tag via shaFromImageRefTag, git-validate it with rev-parse --verify
before trusting it as a diff base, and fall back to scan-all on any
ambiguity or validation failure. Factor the changed-since-live diff into
diffSinceLive shared by the tag and digest paths."
```

---

### Task 4: Cap the scan-all warning so the fallback is survivable

**Files:**
- Modify: `src/commands/migration-safety.ts` — `formatContractWarning` (lines 393–407)
- Test: `tests/migration-safety.test.ts` — add a `describe`/`it` for the cap

**Interfaces:**
- Consumes: existing `MigrationSafetyResult` (findings + basis).
- Produces: no new export. `formatContractWarning` now renders at most `MAX_SHOWN_FINDINGS` findings, appending a `… and N more` line; the returned `findings` array and the gate decision (in `decideMigrationSafety`) are untouched.

- [ ] **Step 1: Confirm where the warning is rendered (read-only, no edit)**

`formatContractWarning(result)` (line 393) is called once, by `decideMigrationSafety` at line 175 (`p.note(formatContractWarning(result), 'CONTRACT MIGRATION DETECTED')`). Nothing else formats `findings` for display, so capping here caps every operator-facing render. The `--json`/audit path reads `result.findings` directly and is unaffected.

- [ ] **Step 2: Write the failing test**

In `tests/migration-safety.test.ts`, add this block (place it near the other `formatContractWarning`/`decideMigrationSafety` tests; if none import it, add `formatContractWarning` to the import from `../src/commands/migration-safety.js`):

```ts
describe('formatContractWarning output cap (scan-all must stay survivable)', () => {
  function findingsN(n: number) {
    return Array.from({ length: n }, (_, i) => ({
      file: `${'backend/src/db/migrations'}/V${String(i).padStart(4, '0')}__m.sql`,
      rule: 'DROP COLUMN',
      snippet: `ALTER TABLE t DROP COLUMN c${i}`,
    }));
  }

  it('shows every finding when at or under the cap', () => {
    const text = formatContractWarning({
      ok: false,
      scannedFiles: [],
      findings: findingsN(12),
      basis: 'test',
    });
    assert.equal(text.includes('V0000__m.sql'), true);
    assert.equal(text.includes('V0011__m.sql'), true);
    assert.equal(text.includes('and 0 more'), false);
    assert.equal(/and \d+ more/.test(text), false);
  });

  it('caps the rendered list and reports how many more were hidden', () => {
    const text = formatContractWarning({
      ok: false,
      scannedFiles: [],
      findings: findingsN(30),
      basis: 'scanned ALL 290 migration file(s) as fallback',
    });
    assert.equal(text.includes('V0000__m.sql'), true); // first shown
    assert.equal(text.includes('V0011__m.sql'), true); // 12th shown
    assert.equal(text.includes('V0012__m.sql'), false); // 13th hidden
    assert.match(text, /… and 18 more/); // 30 - 12
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `npm test -- tests/migration-safety.test.ts 2>&1 | tail -20`
Expected: FAIL — the 30-findings case currently renders all 30 (no `… and N more` line, and `V0012__m.sql` IS present).

- [ ] **Step 4: Write the implementation**

In `src/commands/migration-safety.ts`, add a constant near the top-level consts (e.g. right after `MIGRATION_FILE` on line 43):

```ts
/** Cap on findings rendered in the operator warning; the fail-safe scan-all
 *  path can surface a large historical backlog and a full dump is unusable.
 *  The gate decision and the returned findings[] are unaffected. */
const MAX_SHOWN_FINDINGS = 12;
```

Then replace `formatContractWarning` (lines 393–407) with:

```ts
function formatContractWarning(result: MigrationSafetyResult): string {
  const shown = result.findings.slice(0, MAX_SHOWN_FINDINGS);
  const hidden = result.findings.length - shown.length;
  const findings = shown
    .map((finding) => `x ${finding.file}\n  ${finding.rule}: ${finding.snippet}`)
    .join('\n');
  const more =
    hidden > 0
      ? `\n… and ${hidden} more (could not scope to new-since-live; full history scanned)`
      : '';
  return [
    'This violates UnitSync\'s additive-only production migration policy.',
    `Basis: ${result.basis}.`,
    '',
    findings + more,
    '',
    'Forward-only deploy means the DB is NOT rolled back if ECS rolls back the app.',
    'The previous backend must keep working against this schema.',
    'Abort and fix unless this is a deliberate, separately reviewed deprecation.',
  ].join('\n');
}
```

- [ ] **Step 5: Run the test to verify it passes**

Run: `npm test -- tests/migration-safety.test.ts 2>&1 | tail -20`
Expected: PASS — both cap cases green; existing `migration-safety.test.ts` tests still green (findings ≤ 12 render unchanged; `basis` line and policy text unchanged).

- [ ] **Step 6: Commit**

```bash
git add src/commands/migration-safety.ts tests/migration-safety.test.ts
git commit -m "feat(migration-safety): cap scan-all warning at 12 findings

When the preflight cannot scope to new-since-live it scans all migrations;
dumping every finding was a ~600-line wall. Render at most 12 with a
'… and N more' summary. The gate decision and the returned findings[]
(consumed by --json/audit) are unchanged."
```

---

### Task 5: Documentation — record the fix in the gap register and deploy sequence

**Files:**
- Modify: `docs/GAP-REGISTER.md` (record/close the gap)
- Modify: `docs/deploy-sequence.md` (one line on recovery basis + capped fallback)

**Interfaces:** none (docs only).

- [ ] **Step 1: Read the two docs to match their existing format**

Run: `sed -n '1,40p' docs/GAP-REGISTER.md; echo '--- deploy-sequence ---'; grep -n -i 'migration\|preflight\|live' docs/deploy-sequence.md | head`
Expected: shows the register's row/entry format and the migration-safety mention in the deploy sequence, so the additions match house style. (If `docs/deploy-sequence.md` does not exist, skip that file and note it in the commit; if the register uses a table, add a row instead of prose.)

- [ ] **Step 2: Add the gap-register entry**

Append an entry (matching the file's existing format) recording:

> Migration-safety preflight could not scope to "new since live" when the live backend image is TAG-referenced (`…:develop-<sha>`) rather than digest-referenced, so every staging deploy scanned all migration files and printed a ~600-line wall. Fixed 2026-07-05: recover the live commit sha directly from the image tag (`shaFromImageRefTag` → `shaFromDeployTag`), git-validate it before use, fall back to scan-all on ambiguity, and cap the scan-all warning at 12 findings.

- [ ] **Step 3: Add the deploy-sequence line (if the file exists)**

Add one line where the migration-safety preflight is described:

> The preflight recovers the live commit from the live image's digest OR a recognized deploy tag; if neither yields a git-valid commit it fails safe to scanning all migrations (output capped at 12 findings).

- [ ] **Step 4: Commit**

```bash
git add docs/GAP-REGISTER.md docs/deploy-sequence.md
git commit -m "docs: record tag-referenced migration-safety scoping fix"
```

---

## Self-Review

**1. Spec coverage:**
- Recover sha from tag-referenced live image → Task 2 (`shaFromImageRefTag`) + Task 3 (wired into preflight). ✓
- Accept bare `develop-<sha>` / `local-<sha>` → Task 1 (`shaFromDeployTag`). ✓
- `git rev-parse --verify` gate, fail safe → Task 3 (`tryResolveCommit`, both paths). ✓
- Don't touch `DEPLOY_TAG`/`deployTagSha`; additive layer → Task 1 (layered), Global Constraints. ✓
- Slugged forms → scan-all → Task 1 (returns null) + Task 3 slugged-tag test. ✓
- Cap scan-all output; gate + `findings[]` unchanged → Task 4. ✓
- Docs (gap register, deploy sequence) → Task 5. ✓
- No `--since-ref` override / no ambiguous-form recovery (non-goals) → not implemented. ✓

**2. Placeholder scan:** No TBD/TODO; every code step shows complete code; every test step shows the assertions. Task 5 Step 1 has a conditional ("if the file does not exist") — acceptable because it's a read-first-then-match-house-style doc task, and both fallbacks are specified. ✓

**3. Type consistency:**
- `shaFromDeployTag(tag: string): string | null` — defined Task 1, consumed Task 2 (`shaFromImageRefTag`) and Task 3 (digest-tags map). ✓
- `shaFromImageRefTag(imageRef: string): string | null` — defined Task 2, consumed Task 3. ✓
- `tryResolveCommit(root, sha): string | null` and `diffSinceLive(root, liveCommit, shaLabel): CandidateSelection` — both defined and consumed within Task 3; `CandidateSelection` is the existing interface (line 135). ✓
- `MAX_SHOWN_FINDINGS` — defined and consumed within Task 4. ✓
- Import change (Task 3, line 20): drops `deployTagSha`, adds `shaFromDeployTag, shaFromImageRefTag`. `deployTagSha` is no longer referenced in `migration-safety.ts` after the swap on line 229 → clean. ✓
