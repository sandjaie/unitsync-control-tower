# Reviewer Agents

This directory is the single source of truth for the reviewer-agent lanes required by
[`docs/agent-workflow.md`](../docs/agent-workflow.md). Each file is a complete, self-contained
prompt: give it to any capable coding agent (Codex, Claude Code, or another) together with
the diff under review, and it produces the lane report the PR process requires.

## Lanes

| Lane | Definition | When required |
|------|------------|---------------|
| Code Reviewer | [`code-reviewer.md`](code-reviewer.md) | Every PR |
| Security Reviewer | [`security-reviewer.md`](security-reviewer.md) | Every PR |
| Test Auditor | [`test-auditor.md`](test-auditor.md) | Every PR |
| Code Rot Auditor | [`code-rot-auditor.md`](code-rot-auditor.md) | Every PR |
| Deploy Safety Reviewer | [`deploy-safety-reviewer.md`](deploy-safety-reviewer.md) | Only when the diff touches deploy-critical paths (listed in the definition) |

## How to run a lane

### With Codex (primary agent for this repo)

Run each lane as a fresh Codex session so the reviewer does not inherit the implementer's
assumptions:

```bash
codex exec "You are a reviewer, not an implementer. Read .agents/code-reviewer.md and \
execute that lane against the diff between this branch and origin/develop. Produce the \
report exactly in the Output Contract format. Do not modify any files."
```

Substitute the definition file for the other lanes. Review lanes are read-only: they report
findings; the implementer (a separate session) applies fixes.

### With Claude Code

Thin wrappers in `.claude/agents/` expose each lane as a native subagent (for example
`Task: code-reviewer`). Each wrapper reads its `.agents/` definition and executes it, so
this directory stays the only place lane behavior is defined.

### With any other agent

Paste the definition file as the system/task prompt and provide the diff. The definitions
assume nothing about the harness beyond read access to the repo and the ability to run
read-only git and npm commands.

## Review-and-fix loop (mandatory before merge)

Whichever agent authored the PR — Codex, Claude, or another — the same loop applies. It is
defined authoritatively in `docs/agent-workflow.md`:

1. Run every required lane against the PR's current HEAD (all four standing lanes, plus
   Deploy Safety when its trigger paths changed).
2. Fix every finding, at any severity, in the same PR. Findings are never deferred to a
   follow-up PR; only the user can waive one, and waivers are recorded in the PR body and
   `docs/GAP-REGISTER.md` when residual risk remains.
3. Re-run the lanes that reported findings (and any lane the fixes newly trigger) against
   the new HEAD. Repeat until every lane reports `Pass` with zero unfixed, unwaived
   findings.
4. Paste the final lane reports (or link them) in the PR body before taking the PR out of
   draft. Also run `npm run verify` on that same HEAD — `npm test` / pre-commit alone is
   not enough to merge (see Local Sanity Gates in `docs/agent-workflow.md`).

The lane is the reviewer; the implementer session applies the fixes. A session never signs
off on its own fixes — after fixing, run a fresh review pass.

## Shared ground rules

Every lane inherits these; the definitions restate the ones they most depend on:

- **Read-only.** Reviewers never edit files, commit, or push. Findings go in the report.
- **No AWS mutation.** Never run mutating AWS operations. Read-only commands are allowed
  only when relevant and credentials already exist (see `AGENTS.md` guardrails).
- **Evidence, not vibes.** Every finding cites `file:line` (or a command plus its output).
  If a claim cannot be evidenced, mark it as a question, not a finding.
- **Scope is the diff.** Review the change and its blast radius. Pre-existing problems
  outside the blast radius belong in `docs/GAP-REGISTER.md` candidates, not in the verdict.

## Shared severity scale

- **Blocker** — merging would break the deploy path, leak a secret, or corrupt state.
- **High** — a real defect or risk likely to bite in normal staging use.
- **Medium** — a real defect or risk with limited blast radius.
- **Low** — minor issue or hardening opportunity.

Severity describes impact and fix urgency. It does not change the loop: under the
review-and-fix loop, every finding at every severity is fixed in the same PR unless the
user explicitly waives it.

## Shared output contract

Every lane report uses this shape (each definition repeats it so it is self-contained):

```markdown
## <Lane Name> — <Pass|Fail>

### Findings
| # | Severity | Location | Finding | Recommendation |
|---|----------|----------|---------|----------------|

### Unresolved risk
<what remains risky even if all findings are fixed, or "None">

### Gap register candidates
<pre-existing issues found outside the diff's blast radius, or "None">
```

The Pass/Fail verdict must follow the lane's merge condition, which mirrors
`docs/agent-workflow.md`. If the two ever disagree, `docs/agent-workflow.md` wins — and
that drift is itself a Code Rot finding.
