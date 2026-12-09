> Part of the **dev-flow** playbook. Ground rules: [../SKILL.md](../SKILL.md).

## Stage: implement

Work only in the feature's worktree (path in `flow status` and the stage
note). Other sessions' worktrees are theirs.

### Building it

1. Follow the approved plan, the project's conventions and the stage guidance
   injected at stage start.
2. **Commit as you go** — small reviewable commits. `flow verify` refuses a
   branch with no commit (except a release-only flow: a versioned project
   whose code is already on main, unreleased since the last tag). OpenSpec
   flow: tick the task in `.dev-flow/<slug>/plan/tasks.md` in the same step
   as the commit that lands it — not in a batch at the end (`flow check`
   shows the count; `flow spec sync` refuses an open box). A ticked box
   leaves the fold standing; only a changed delta spec asks for it again.
3. **Write tests as you go.** Scratch files go in `$TMPDIR` / `mktemp` (it is
   `.dev-flow/<slug>/tmp/`, removed at finish) — never a hard-coded `/tmp/...`.
4. `flow check` runs every tier-1 check (test, health with seeded data, named
   `flow-check` blocks) and records them against the worktree; any later edit
   makes them stale, and verify reruns stale ones itself. It also says when
   the branch fell behind the default branch and which files a rebase would
   conflict in — resolve those now (`git rebase`), not inside verify.
5. UI feature → a real browser visual pass, not just a typecheck.
6. Walk the **tier-2 checklist** (`- [ ]` items) with the operator honestly —
   it cannot be scripted.
7. **Review before Verified?**: once `flow check` is green, run the playbook's
   review step (`/flow-review`, or `flow_stage` op `"review"` for a fresh
   reviewer); fix every **Must fix** and **Should fix**, `flow check` again,
   then record it: `flow review done "<verdict in a line>"` (a worker records
   itself). `flow verify` refuses until a review is on record, so the
   operator's Verified? covers the reviewed tree and review fixes never re-ask
   it. Run the review once; skipping it is the operator's word
   (`flow review --skip`, asked as **Skip review?**).

### Verified? — two calls

1. `flow verify` prepares the review: rebases onto the default branch when
   behind (a conflict aborts and hands it to you), runs build, the `dev`
   deploy and the health probe against what it deployed, and returns
   `NEEDS-OPERATOR Verified?`. It never opens a dialog.
   - **`flow verify` is the only deploy for review.** Never rebuild or `up`
     the review stack by hand: a hand deploy skips the reservation and the
     served-build proof, and verify redoes it anyway.
   - It deploys what the change needs (`deploy scope:` in its output):
     nothing for docs/tests/`noDeployPaths` (Verified? is then asked and
     recorded without a deploy), `devFull` when the diff reaches
     `fullDeployPaths` or the plan's `flow-verify` says `deploy = full`, else
     `dev`.
   - `devInstance = per-flow`: the flow gets its own instance (its own port,
     data under `.dev-flow/<slug>/dev-data`), reserved here and **brought
     down on the Verified? answer**. All instances taken → it waits up to
     `devLockWait`, then names the holders; never replaces one.
   - A flow past its Verified? holding the dev port is replaced without a
     question (the result says so). One still under review →
     `NEEDS-OPERATOR Dev port?` with free
     RAM/disk: ask, stop, then re-run with `--port=<n>` or `--replace` on
     their answer. "wait" means wait; a later "proceed" about the feature is
     not a yes to replacing another flow's stack.
   - The health probe retries every 2s up to `healthWait` (default 30s); a
     service that needs a moment is not a broken deploy.
   - The gate runs the plan's `run` steps and finds its `test` steps first; a
     failure refuses before anything is asked. Fix the code (or a wrong step
     in the plan's flow-verify block: tasks.md, or plan.md), then `flow
     verify` again. Results land in `.dev-flow/<slug>/verify.md`, the gate's
     record. Never write a verification record into the plan.
2. Look at the change yourself — walk the plan's `look` steps — **keep the
   app running**, ask **Verified?** with those steps: what changed for the
   user and how to see it (port, where to click), not which modules changed.
   Name the `defer` steps as not checked here, and any requirement the gate
   says changed since Approve?.
   Report: the gate's head (**💬 Ready for your check**) and Next steps.
   - The release call was made at Approve? and is not asked again. Only a flow
     approved by an older dev-flow, with no call on record, gets it asked here.
     If the operator changes it now, pass `--version=<kind>` / `--no-version`
     with the answer.
3. Answer → `flow verify --confirmed` (yolo → `--yolo --confirmed`). A no →
   `flow verify --failed="R2: <what they saw>"`: recorded, the flow stays in
   implement with the instance up; fix, `flow check`, `flow verify` again.
   A yolo records the looks as owed, not done: they are named at Release?,
   in the PR and at finish. `flow verify --confirmed` does not
   deploy again when the tree is the one it deployed for review — it only
   probes that the app still answers. If the
   default branch moved since the review deploy it refuses: run `flow verify`
   again first. Fixes → iterate and re-verify. Behaviour committed after
   `flow review done` re-arms the review: verify names the files and refuses
   until the review is recorded again over them (docs and tests do not).

Verify lands the feature in **pre-release**. A `--docs` feature runs no
project command and asks only the question.

### The feature grew, or a new problem appeared

- **Same feature, more scope** → stay here, add the new outcome as the next
  `R<n>. … (added mid-stage)` line under `## Requirements` with a verify step
  that proves it, implement, `flow check` again. Verified? names every
  requirement added or changed since Approve?. OpenSpec project: add the
  `### Requirement:` (with a scenario, `(added mid-stage)` in its text) to the
  change's delta spec in `.dev-flow/<slug>/plan/specs/`, its step to
  `tasks.md`'s flow-verify block, and tick `tasks.md` boxes as tasks land
  (Verified? lists the open ones; `flow spec sync` refuses while any is open).
- **Different problem** → once the operator agrees to split it, park it:
  `flow roadmap add "<title>" --slug=<new-slug> --brief=<notes>`; finish this
  feature, then `flow start <new-slug>` seeds its plan from the brief. Never
  create `.dev-flow/<new-slug>/` by hand.
- **Plan heavily amended** → show it and get Approve? again in chat; verify
  stays the checkpoint.

### Optional: a fresh-session worker (`flow_stage`)

Delegate a slice when it is in the plan, provable by `flow check`, needs no
operator input, and is big (≈4+ files or heavy reading) — especially past
~40–50% of this session's context. Stay inline for small fixes, mid-debug
work, undecided approaches, anything the operator judges, and the final
wiring before Verified?.

- `flow_stage({ op: "implement", note, label })` — a fresh pi session in the
  worktree edits and commits one slice. It gets the plan, commits and checks
  itself; your `note` is the slice plus any operator answers. On return it
  reruns `flow check` and lists new commits.
- `flow_stage({ op: "review", note })` — a read-only reviewer: findings plus
  `verdict: PASS|FAIL`. Advisory. Run one before Verified? on a non-trivial
  feature, and always when workers wrote most of the code.
- `flow_stage({ op: "reflect", note })` — a read-only review of this session's
  transcripts; finish runs it for you.
- One worker at a time; read each diff before briefing the next; slice along
  plan steps. A worker that fails or stalls → take the slice inline. A
  `model failed: stopReason=error` means the provider is down, not slow.
- Budget (`budgetMin`; default 60 implement, 30 review, 20 reflect; review
  and reflect grow with the diff and the transcripts, up to 90 and 60):
  steered to wrap up at 75% (implement) or 60% (review, reflect), asked once
  for its report when cut; a reflection's rows already written survive a cut.
