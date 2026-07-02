# UnitSync Control Tower — Gap Register

Findings surfaced during development that are recorded (not fixed in the same change), per the UnitSync same-PR gap doctrine. Each row: ID · title · type · severity · evidence · corrective seed · **Status** · **Addressed-by**.

| ID | Title | Type | Sev | Evidence | Corrective seed | Status | Addressed-by |
|----|-------|------|-----|----------|-----------------|--------|--------------|
| UCT-1 | Unbounded task-def revision growth | Hygiene | Low | Every deploy registers a new backend AND flyway revision; nothing deregisters old ones (`aws/ecs.ts registerRevisionWithImage`) | Add a prune step (keep last N ACTIVE revisions per family) run post-deploy, or a `uct prune` command; or let infra lifecycle it | Open | — |
| UCT-2 | Cross-account ECR repo-policy must grant push | Infra-dep | Med (verify) | ECR repos live in shared account `494506752611`; the app-deploy role is in staging `928747699841`. The digest lookup now passes `registryId` (fixed), but the actual `docker push` needs the shared-account **repository policy** to allow the staging role `ecr:PutImage`/`BatchCheckLayerAvailability`/`InitiateLayerUpload`/`UploadLayerPart`/`CompleteLayerUpload`. Code is correct; this is an infra verification. | Verify/add the repo policy on `us-shared-…-backend-api…` + `…-migrate…` in `unitsync-aws-infra` before the first live push; a gap surfaces only at push time as `denied: not authorized`. Owned by unitsync-aws-infra. | Open | — |
| UCT-3 | Digest resolved by tag re-lookup (narrow race) | Robustness | Low | `commands/build.ts` pushes under the SHA tag, then `imageDigest()` re-queries ECR by that tag. Two concurrent same-SHA builds could resolve a different manifest than this process pushed. | Capture the pushed digest from `docker buildx --metadata-file` (or `docker inspect` of the local build) instead of a follow-up tag lookup. | Open | — |

> Related INFRA gaps live in the **app repo** register (`docs/design/infra/01-gap-register.html`): INFRA-GAP-13 (ECS Exec not enabled) and INFRA-GAP-14 (deployment circuit breaker disabled on the staging service — the tool sets it per-roll, infra should own it durably).
