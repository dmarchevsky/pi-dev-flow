# Guardrails

What dev-flow enforces while a feature is in flight, and what it deliberately doesn't do.

All of this applies only in an initialized repo, one where `.dev-flow/project.md` exists. Without the
playbook, dev-flow stays silent.

## What is enforced

**Nothing lands on main until release.**
- `git commit`, `git merge` and pushes *to* the default branch are blocked at every stage except
  `release`. Tag pushes and feature-branch pushes are fine from any stage.
- One exception: a commit whose only change is `.dev-flow/project.md`, since tracking your playbook
  is setup, not feature work.
- A `pre-commit` hook covers commits made outside Pi.

**Shipping waits for `flow release`.** Before the release stage, tagging, merging the PR
(`gh pr merge`, `glab mr merge`) and creating a forge release are refused. Reads like `git tag -l` or
`git tag --sort=-creatordate` and opening the PR are fine.

**No code before an approved plan.** During plan, the agent can only write in its own
`.dev-flow/<slug>/` folder.

**Work stays in the worktree.**
- During implement and pre-release, the agent can only write in its own feature's worktree. Each
  write is judged by the feature that owns the path, so sessions can't write into each other's
  worktrees.
- Paths are checked after resolving symlinks.
- Scratch files outside the repo (the OS temp dir) are always fine. A bound feature's `TMPDIR`
  points to `.dev-flow/<slug>/tmp/`, which is cleaned up at finish.
- Creating a new branch inside a feature worktree is refused (`checkout -b`, `switch -c` and
  `git branch <name>`). An unrelated fix gets its own flow.
- A worktree only takes its own feature's commits: a commit, merge, cherry-pick or revert while the
  worktree is on any other branch is refused. Once the release is recorded the worktree takes no new
  commits at all; follow-up work is a new flow, and release chores go in the main checkout.

**No work outside a flow.**
- In a repo with `.dev-flow/`, an unbound session can't edit source files. Everything starts with
  `flow start` or `flow use`.
- Files git ignores (like a local secrets file) stay writable.
- `flow start` requires the main checkout to be on the default branch.

**Gates can't be faked.**
- The agent can't write, move or delete `state.json`, `claim.json`, a feature folder or `.dev-flow/`
  itself, through either edit tools or bash.
- A dropped feature is removed by the gate, on your word: `flow abort <slug> --purge` asks Purge?
  and lists what would be lost.
- The playbook is yours. The agent can only edit it inside a docs or patch flow's worktree, and every
  sanctioned overwrite keeps a `project.md.bak`.
- Every check result is tied to a fingerprint of the worktree. Any change, even through `sed -i` or a
  formatter, makes it stale, and the next gate re-runs it.

**Your own rules.** The `deny` / `confirm` / `protect` / `forbid` rules in your playbook's
`flow-guard` block run on every bash command and every edit, at every stage, before dev-flow's own
checks. A block always shows the reason you wrote. See the [playbook](playbook.md). To test a rule
before an agent meets it, `flow guard "<command>"` (or `flow guard --path <file>`) names the rule that
fires, with the same matcher the hooks use, and runs nothing.

**Rules that ask you never wait on a dialog.** A `confirm` or `protect` rule refuses the call at
once with your reason, and the agent asks you in chat. On your yes it re-runs the command prefixed
with `DEV_FLOW_CONFIRMED=1` (or repeats the edit). The prefix counts only after you replied, and only
for the command it was asked about. A dialog used to hold the call, outside its own timeout, for
hours while nobody was there, and a yes in it never reached the agent, so it asked again.

**Force pushes ask you.** `git push --force` / `-f` / `--force-with-lease` needs your OK, asked in
chat. The refusal prints the prefix that marks it as approved: `DEV_FLOW_ALLOW_REWRITE=1`.

**Shell calls can't hang.** The model often omits a timeout, so a `gh` waiting on a prompt could
freeze a session for hours. A shell call without a timeout gets a default for its kind:

| Kind | Timeout |
|---|---|
| quick inspection | 30s |
| local git, unknown commands | 120s |
| network | 180s |
| containers and services | 300s |
| builds, tests, installs | 900s |
| watchers (`gh run watch`) | 1,200s |

Explicit timeouts are capped at 1,800s. A command wrapped in its own `timeout N` gets N + 15s. When
dev-flow's default kills a command, the result says so. Set `bashTimeout = require` in `## global` to
refuse calls without a timeout instead.

**There is no `flow` CLI.** A bash command named `flow` is refused. Gates live inside the Pi session.
If your project ships its own `flow` binary, call it by path or through `npx`.

**The rules reach the agent.** Pi loads a skill only when the model decides to read it. So dev-flow
injects the ground rules (about a thousand tokens) into each session once. A compaction dev-flow
writes carries them in its summary; after any other, the next run gets them again. Each stage then
names the one reference file it needs.

**Compaction is flow-aware.** dev-flow writes the summary of every compaction of a bound flow, whether
Pi compacts mid-run at its threshold, recovers from an overflow, or you run `/compact` (your
instructions come first). The summary ends with the flow's state as the disk holds it: stage,
approvals, a standing yolo, the question waiting on you, the release call, checks and the next step.
The ground rules come after that. Mid-run, Pi compacts between turns and the agent carries on.
dev-flow never compacts a running agent itself, since that would stop the run. When a run has
ended near the threshold, dev-flow compacts while you read, so your next message doesn't wait for
it. It uses your effective `reserveTokens`, and if auto-compaction is off in your settings,
dev-flow leaves it off.

## Status bar

In an initialized repo, the footer shows the bound feature:

| Glyph | Means |
|---|---|
| 📝 🔨 🔍 🚀 | plan · implement · pre-release · release (still publishing) |
| 🏁 | released, finish owed: the worktree, branch and `.dev-flow/<slug>/` are still there until `flow finish` |
| ⚡ 📚 🎱 | patch · docs · yolo mode |
| 💬 | a checkpoint is waiting for your answer |
| ⚠️ | a check is failing, or (with 🏁) finish stopped partway |

A finished flow has no glyph at all: finish removes its state, so it drops out of every list.

An unbound session shows `💬 N flow(s) open` or `💬 no flows`, plus `· 🏁 N` when some of those flows only owe a
finish. In pi-web, the footer is a chip you
can click to see the other open flows. `flow status` spells all of it out.

## In pi-web

pi-web 0.21 and later draw dev-flow's own cards (pi-web's web cards for extensions). The pi CLI shows
the same information as text.

- **`/flow board`** opens a tab beside the chat. Typing `/flow ` lists it with the other subcommands,
  in pi-web's composer and in the pi CLI alike. It shows the flow this session is bound to, and only
  that one: its stage, the checklist for the question it waits on, and the plan with its mockups
  inline. Flows of other sessions are not shown or answered there. A session with no flow shows how to
  start or bind one. The session stays free while the tab is open, and the tab
  updates after each turn.
- **Answering on the board.** When a checkpoint is waiting (Approve?, Verified?, Release?, Finish?),
  the board shows **Yes**, **No, with this reason** and **Yolo**. A click is sent as your own chat
  message, such as `Approve? — let-16-…: yes`, so it counts as your answer exactly as typing it would.
  If the question moved on since the board was drawn, the click is dropped and the board redraws.
- **`flow` calls in the transcript** show as a card: the stage as a step bar, the result's lines, and
  the question it waits on. The card only displays. The agent's gate calls never wait on a dialog.
- **Images on the board** come from the feature folder or the repo only, up to about 2 MB per view.
  An image past that, or outside the repo, is named instead of shown. The card has no network
  access, so an image from a URL does not load.

## Limitations

These guards stop the common mistakes an agent makes. They are **not a security sandbox**.

- **Production deploys stay manual.** `flow finish` only closes the flow.
- **The git guard reads shell commands.** It splits commands into segments and understands
  `cd … &&`, `git -C`, quotes, and wrappers like `sh -c`, `env` and `xargs`. An exotic wrapper
  (a subshell, or a command held in a variable) can still slip past.
- **Quoted text is data.** `gh pr create --body "…git commit…"` isn't a commit. That means a command
  built at runtime isn't caught either.
- **`protect` / `forbid` cover edit tools only, judged from the repo root.** A copy inside a
  worktree is a different path. Use a `deny` rule to stop a bash redirect.
- **Read-only commands can still write.** `find -delete` and `awk … > file` can write, so a `deny`
  on `rm` doesn't cover them. Write the rule for the effect you want to prevent.
- **Where gate commands run.** Before the worktree exists, gate commands run in the main checkout.
  After that, they run in the worktree.
- **Keep real validation in CI.** Write rules for common mistakes, and keep checks you truly depend
  on in scripts and CI.
