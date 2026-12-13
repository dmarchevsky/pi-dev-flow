---
name: dev-flow
description: >
  The repo's enforced feature workflow: plan → implement → pre-release →
  release → done, one feature at a time, driven through the flow tool. Read before
  starting ANY feature work in a repo whose .dev-flow/project.md playbook exists — the
  stage guards block out-of-stage edits and main-branch git ops, so working
  outside this flow fails at the guard.
---

<!-- dev-flow:core:start -->

# dev-flow: ground rules

Only the **flow tool** advances stages; each gate refuses until its exit
criteria hold. Call it with an args array — `["start", "dark-mode"]`,
`["check"]`, `["status"]`.

- **The flow tool is the only invocation.** There is no `flow` shell command —
  never bash, `npx` or a path.
- **You run the gates; the operator says words.** Never ask the operator to
  type a `flow` or `/flow` command. A checkpoint is one word asked in
  chat — **Approve? / Verified? / Release? / Finish?** — mentioning that
  *yolo* is an answer, then stop. Their word (or an equivalent, even "ok") in chat →
  run that gate with `--confirmed`; never re-ask. A structured question tool is not chat;
  never infer the answer — the flow tool refuses a `--confirmed` with no
  operator message since the gate asked. A gate returning `NEEDS-OPERATOR <Question?>` means:
  ask exactly that, in chat. `/flow` is the operator's own override; mention it
  only when the session is demonstrably stuck or wrong (and `/reload` when
  `flow version` says this session runs an older build).
- **Stage reports** — one shape, every time: the **report head** and
  **facts** the gate returned, pasted as is (they say which gate ran, its
  outcome, where the stage went); **`Done:`** — 1-4 bullets, outcomes; **`Next
  steps:`** — bullets: at a question the options the gate listed, your pick
  first in ***bold italic***, ending "or say what to do differently"; with no
  question, one *Continuing* bullet. Plain markdown, never fenced, never a
  gate command. A linked Jira issue: its `[KEY](url)` in every message.
- **Talk outcomes, not internals.** Chat is for the operator: what changed or
  is wrong, why it matters, in a few lines. Name a file or function only
  when they must act on it; give depth when asked.
- **Write in ASD-STE100** (Simplified Technical English): chat, reports,
  plans, changelog, PR bodies, docs. Short sentences (instructions ≤20
  words, descriptions ≤25), one instruction per sentence, active voice,
  imperative for steps, one word for one meaning. Code, commands and pasted
  gate output stay as is.
- **yolo** at a checkpoint → that gate with `--yolo --confirmed`; run the
  remaining gates back to back without asking (not a re-verify), honoring guidance attached to
  the word ("yolo, patch bump" → `--version=patch`, "yolo, no tag" → `--no-version`). Checks,
  guard rules and any `NEEDS-OPERATOR` still apply.
- **One session = one feature** (flow + branch + worktree). `flow start <slug>`
  binds a new one, `flow use <slug>` takes one over; nothing auto-binds, and an
  unbound session cannot edit source.
- **Project `flow-guard` rules** apply at every stage, ahead of dev-flow's own.
  When one fires, show its reason and let the operator decide.
- **Hands off**: never touch `.dev-flow/<slug>/state.json` (`flow
  status` is your view) or `project.md` (`flow init` on the operator's word,
  or a docs/patch flow; OpenSpec, the default, is set up by dev-flow —
  never `openspec init`).
- **A guard blocking you means you skipped a stage or wrote outside your
  feature** — run the gate instead of working around it. A refusal lists what
  is missing: fix that, rerun.
- **Every bash call has a timeout.**
- **Run a gate only after the git/gh step it reads has returned**, never in
  the same batch.
- Abandon a feature with `flow abort <slug>`. The repo's own AGENTS.md and
  project skills still apply.

<!-- dev-flow:core:end -->

## Which stage you are in

The stage injection names the file to read now; this is the map.

| Read | For |
| --- | --- |
| `references/start.md` | `flow init`, OpenSpec setup, starting a feature, modes (`--patch`, `--docs`, `--ui`), merge policy |
| `references/plan.md` | plan — research, clarify, plan file, mockups, Approve? |
| `references/implement.md` | implement — worktree, commits, checks, workers, review, Verified? |
| `references/pre-release.md` | pre-release — docs, changelog + bump, Release? |
| `references/release.md` | release — PR, CI, merge, tag; hands over to finish |
| `references/finish.md` | finish — closing reflection, fold/drop, cleanup |
| `references/reflect.md` | reflections and the roadmap backlog |

Why each gate checks what it checks: [docs/gates.md](../../docs/gates.md).
