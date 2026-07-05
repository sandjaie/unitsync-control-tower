# Migration-Safety Live-Commit Recovery from Tag-Referenced Images

Date: 2026-07-05
Status: Approved

A focused fix, independent of the TUI phases. Surfaced live: `uct deploy`
against staging dumped all 290 migration files in the contract-safety
preflight because it could not scope to "new since live."

## Problem

The migration-safety preflight (`migrationFilesChangedSinceLive` in
`src/commands/migration-safety.ts`) recovers the live backend's git commit
so it can diff ONLY the migrations that are new since what's deployed. It
does this by:

1. reading the live backend image ref,
2. extracting a `@sha256:…` **digest** from it,
3. looking up that digest's ECR tags,
4. parsing a git sha out of a tag via `deployTagSha`.

When any step fails, it falls back to scanning EVERY migration file
(`allMigrationFiles`) — a fail-SAFE over-scan (it never misses a real
contract migration; it just floods the operator with historical ones).

Two real failures make that fallback the *normal* path on staging:

- **The live image is tag-referenced, not digest-referenced.** Staging's
  ECS task-def points at
  `…/backend-api-reg-01:develop-45d504b` (a `:tag`, not `@sha256:…`), so
  step 2 fails immediately with "live backend image is not a digest ref".
- **The tag is a bare `develop-<sha>` from an older scheme.** Even if the
  digest→tags path ran, `deployTagSha`'s current regex requires the full
  unique-suffix shape (`develop-<sha7>-<timestamp>-<pid>-<nonce>`); the bare
  `develop-45d504b` doesn't match, returning null.

Result: the preflight scans all 290 files and prints ~600 unactionable
lines on every staging deploy.

## Goals

- Recover the live commit sha from a TAG-referenced live image (not only a
  digest-referenced one), so the "new since live" scoping works on staging.
- Accept the bare `develop-<sha>` / `local-<sha>` tag form (older scheme, no
  unique suffix) in addition to the current full-suffix scheme.
- Preserve the safety invariant: a RECOVERED sha is used only if
  `git rev-parse --verify <sha>^{commit}` confirms it is a real commit in
  the checked-out repo. Any ambiguity or failure falls back to scan-all
  (fail safe — never diff against a wrong base).
- Cap/clarify the scan-all fallback output so that when it must run, it is
  survivable rather than a 600-line wall.

## Non-goals

- No new `--since-ref` operator override (deferred — auto-recovery covers
  staging; revisit if a truly foreign tag ever appears).
- No recovery from ambiguous bare forms (`release-<slug>-<sha>`,
  `ref-<slug>-<sha>`): the slug/sha boundary is undecidable without guessing,
  and a wrong guess is worse than scan-all. Those fall back to scan-all.
- No change to the contract-SQL rules, the additive-only policy, or the
  gate's block/allow behavior — only WHICH files are scanned, and how the
  fallback is presented.

## Design

### 1. Extract the sha from a tag-form image ref (docker.ts)

Add a small, well-tested helper beside `deployTagSha`:

```ts
// src/build/docker.ts
/**
 * Recover the 7–40-char git sha from a TAG the tool may have pushed —
 * covering BOTH the current unique-suffix scheme (via deployTagSha) AND the
 * bare, unambiguous `develop-<sha>` / `local-<sha>` forms an older scheme
 * produced. Ambiguous slugged bare forms (release-/ref-) are NOT parsed here
 * (undecidable boundary) — they return null so the caller falls back to
 * scan-all. Returns null when no sha can be recovered UNAMBIGUOUSLY.
 */
export function shaFromDeployTag(tag: string): string | null;
```

Implementation: first try `deployTagSha(tag)` (the strict full-suffix
scheme, unchanged). If null, match the bare unambiguous forms only:
`/^(?:develop|local)-([0-9a-f]{7,40})$/` → capture group. Else null. The
existing hardened `DEPLOY_TAG` regex is untouched — this is an ADDITIONAL,
narrower fallback, not a loosening of `deployTagSha`.

### 2. Recover from a tag-referenced live image (migration-safety.ts)

In `migrationFilesChangedSinceLive`, before the digest path, handle the
tag-referenced case:

```ts
const liveImage = await liveBackendImage(clients, env);
// A live image may be referenced by digest (…@sha256:…) OR by tag
// (…:develop-45d504b). Try to recover the sha from the tag first — it's
// already IN the ref, no ECR round-trip needed.
const tagSha = shaFromImageRefTag(liveImage);   // parses the :tag portion via shaFromDeployTag
if (tagSha) {
  const commit = tryResolveCommit(root, tagSha); // git rev-parse --verify; null if not a real commit
  if (commit) return diffSince(root, commit, `live backend tag sha ${tagSha}`);
  // recovered a sha but it's not in this checkout -> fall through, do not trust it
}
const digest = liveImage.match(/@(sha256:[0-9a-f]{64})$/)?.[1];
// … existing digest → ECR tags → deployTagSha path, unchanged, as the
// second attempt (also routed through shaFromDeployTag for the bare form) …
// … else scan-all fallback, unchanged.
```

- `shaFromImageRefTag(ref)`: slice the `:tag` after the last `:` that
  follows the repo path (guard against the `registry:port` colon), then
  `shaFromDeployTag(tag)`.
- `tryResolveCommit(root, sha)`: `git rev-parse --verify <sha>^{commit}` in a
  try/catch; returns the full commit or null. This is the safety gate — a
  recovered-but-unresolvable sha is discarded, never used as a diff base.
- `diffSince`/the existing changed+untracked union is factored so both the
  tag path and the digest path share it (no logic duplication).

### 3. Make the scan-all fallback survivable (migration-safety.ts)

When the fallback runs (no sha recoverable), the warning currently lists
every finding. Cap the DISPLAYED findings and say why:

- Show at most the first N (e.g. 12) contract findings, then
  `… and <M> more (full history scanned — could not scope to new-since-live;
  the live image tag '<tag>' is not a recognized deploy tag).`
- The GATE decision is unchanged (any finding still blocks/prompts); only
  the rendered list is capped. The full set remains available via the
  returned `MigrationSafetyResult.findings` for `--json`/audit.

## Error handling

- Every git call in recovery is in a try/catch that degrades to the next
  attempt, then to scan-all. A recovery failure never throws out of the
  preflight.
- The scan-all fallback remains the ultimate fail-safe: it can over-scan
  (harmless) but never under-scan.

## Testing

- `shaFromDeployTag` (docker.test.ts): recovers `develop-45d504b` →
  `45d504b`, `local-<sha>`; still recovers the full-suffix scheme; returns
  null for `release-v1-4-2-45d504b` (ambiguous), `develop-nothex`, and a
  bare digest.
- `shaFromImageRefTag` / recovery in migration-safety (migration-candidates
  .test.ts): a tag-referenced live image (`…:develop-<sha>`) whose sha
  resolves to a real commit scopes to the changed-since files; a
  tag-referenced image whose sha is NOT a real commit falls back to
  scan-all; the digest path still works.
- The fallback cap: a scan-all result with > N findings renders the capped
  summary but the returned `findings` array is complete.
- Existing migration-safety tests stay green.

## Docs to update

- `docs/GAP-REGISTER.md` — close/record: migration-safety could not scope to
  new-since-live when the live image is tag-referenced; fixed by
  tag-sha recovery.
- `docs/deploy-sequence.md` — one line: the preflight recovers the live
  commit from a digest OR a recognized deploy tag; scan-all is the fail-safe
  fallback and is now capped in output.
