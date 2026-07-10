## Summary


## Change Type

- [ ] feature
- [ ] fix
- [ ] chore
- [ ] docs
- [ ] test
- [ ] refactor
- [ ] security
- [ ] ci
- [ ] build

## Base Branch

- [ ] This PR targets `develop`.

## Local Verification

Merge-blocking (must pass on the final HEAD, or quote a user-approved exception):

- [ ] `npm run verify` — record pass/fail and any residual risk below
- [ ] `pre-commit run --all-files`

`npm test` alone is **not** sufficient to merge.

Results / notes:

Other (optional while debugging):


## Required Reviewer Agents

Lane definitions live in `.agents/` (see `.agents/README.md`). All lanes must run before
merge, and every finding must be fixed in this PR (or carry a user-approved waiver quoted
below), per the Review-and-Fix Loop in `docs/agent-workflow.md`.

- [ ] Code Reviewer: pass, all findings fixed in this PR
- [ ] Security Reviewer: pass, all findings fixed in this PR
- [ ] Test Auditor: pass, all findings fixed in this PR
- [ ] Code Rot Auditor: pass, all findings fixed in this PR
- [ ] Deploy Safety Reviewer: pass or not triggered (required when deploy-critical paths changed)
- [ ] Final lane reports pasted or linked in this PR

User-approved waivers (quote the user's approval, or "None"):

## AWS Impact

- [ ] None
- [ ] Read-only
- [ ] Mutating

Notes:


## Database Migration Impact

- [ ] None
- [ ] Additive
- [ ] Contract/destructive

Notes:


## Rollback Notes


## Known Gaps Or Accepted Risk


