# Changelog

Format: newest first. `Unreleased` collects what's merged but not yet tagged.

## [Unreleased]

## [0.120.1] - 2026-12-18

### Fixed
- **A feature PR is titled after the feature, not its last commit.** `flow release` titled the PR with the
  newest commit subject. On a 42-commit feature branch that was a small docs cleanup, so the PR for a whole
  scheduler was called "docs(scheduler): the fair path is unchanged…". The title now comes from the `# heading`
  on the first line of `pr-body.md` (the body no longer repeats it). Without one, it comes from the bold lead
  of the changelog entry's first bullet. Only when neither exists does the newest commit subject title the PR,
  as before.

## [0.120.0] - 2026-12-18

### Added
- **Finish can file dev-flow issues for you.** When the closing review finds a problem in dev-flow itself, it
  only named it for you to file. Nobody did, and seven findings were lost in three days. Opt in once with
  `{ "pluginFeedback": "file" }` in `~/.pi/agent/dev-flow/settings.json`. Finish then searches the dev-flow
  issues (open and closed) for the same problem. If none covers it, finish files a new issue with the finding,
  why it matters and its evidence, and gives you the link. The default is still to ask you. If gh is not
  available, finish names the finding as before.

### Fixed
- **The agent cannot approve a plan you never saw.** An agent wrote a whole plan, never asked **Approve?**, and
  recorded your approval with a note that said you had answered in Jira. You had not. The gate accepted it
  because no gate had asked yet. Now `flow approve --confirmed` is refused when the plan was written after
  your last message. An answer you give in chat or in Jira after the plan still counts. A plan the agent fixes
  after your answer (because the gate refused it) keeps your answer.
- **Mockups reach Jira again.** On Dec 15 the Atlassian server changed how uploads work, and every mockup and
  final plan document failed to attach. dev-flow now uses the new upload link. If the server changes the
  format again, the error names what it sent.
- **After a release, the agent does the release-stage items first.** The hint said "run flow finish right
  away" even when release-stage items were open, so finish stopped once on every release. The hint now
  lists the items. When the agent reports them with `flow finish --note="…"`, finish continues.
- **A rebase does not cancel the review.** `flow verify` rebases the branch when main moves. The review then
  counted the rebased commits as new and asked for a second review of the same changes. Now the review
  follows its commits through the rebase. Only commits with new changes need a review.
- **Workers can use their own scratch folder and tick their tasks.** A `flow_stage` worker was told to put
  scratch files in `.dev-flow/<slug>/tmp/` and to tick `plan/tasks.md`, and the guard refused both. A worker
  now writes as the feature it works for.
- **The closing review no longer reports the finish that runs it.** It saw the last `flow finish` without a
  result and reported "released but never finished". It now knows that this call is still running.
- **A shell that kills itself says so.** `pkill -f <pattern>` also matches the shell command that contains
  the pattern. The shell stops with exit code 143 and nothing after the kill runs. The result now says this
  and tells the agent to stop the process by its port or a saved pid instead.
- **`git branch <name>` is allowed in a feature worktree.** A safety branch before a risky merge was refused
  as a side branch. A new branch name does not move the worktree, and commits on any other branch are still
  refused.
- **Spec check says each problem once.** A duplicated requirement made the same line appear up to six times,
  with a fix that did not apply. Spec check now names the duplicated block once, with its file.
- **Reflection notes stop growing forever.** Each new occurrence added its evidence to the note, and some
  notes grew to 8 KB. A note now keeps the two newest occurrences in full and counts the older ones.

## [0.119.2] - 2026-12-13

### Fixed
- **You confirm a new Jira issue once.** Before, "create a bug" was not enough. The gate showed its preview,
  asked **Create Jira issue?**, and refused your earlier message as the answer. So you had to say "create it"
  again. Now a message that asks for an issue ("create a bug", "file a ticket", "open an issue") is the answer.
  The agent creates the issue with no second question. A message that does not ask for an issue still needs
  the question.

## [0.119.1] - 2026-12-12

### Fixed
- **Finish no longer leaves a ghost folder.** A container can write files into a feature folder that only
  root can delete. Before, `flow finish` deleted `state.json`, then failed on those files. The folder stayed,
  and no command could close it. Now finish deletes `state.json` last. If some files stay, finish names them
  and gives the command to remove them. Run `flow finish` again and it completes. `flow abort` works the same way.
- **`flow status` does not crash on a folder it cannot read.** A root-owned `dev-data/` folder stopped it
  with `EACCES`. Such a folder now counts as "not empty", and dev-flow never removes it.
- **`flow init` removes merged worktrees that no flow owns.** A worktree made by hand under `.dev-flow/` stayed
  after its PR merged. Now `flow init` removes it, its local branch and its empty folder. It does this only when
  the tree is clean and the branch is merged into `origin/<default>`. Other orphans stay a doctor finding.

## [0.119.0] - 2026-12-12

### Changed
- **Flow sessions write in ASD-STE100.** The always-on ground rules now tell every session to use
  Simplified Technical English. The rule applies to chat, stage reports, plans, changelog entries, PR
  bodies and docs. Sentences are short, active and use one word for one meaning. Code, commands and
  pasted gate output do not change.

## [0.118.1] - 2026-12-10

### Fixed
- **Stage workers have a name on a priority proxy.** A reviewer, implementer or reflect worker is a
  pi session of its own, and it sent none of pi-session's headers, so ollamaMQ listed every worker as a
  bare id. Each worker now sends its own `x-session-id`, its name as `x-session-name`
  (`let-34-file-attachments-review`), and its driver's `/prio` level. When the pi-session package is
  installed, it stays the only source of these headers.

## [0.118.0] - 2026-12-09

### Added
- **Design systems.** The playbook can now point at the project's design system instead of
  describing it. `designSystem` names the stylesheets every `--ui` mockup must link. Approve? refuses
  a mockup that links none of them, or that sets its own colours or fonts. `mockupWidths` makes every
  screen render at each width. `designCatalog` tells the plan stage where the controls are shown, so
  mockups are built from them and a new control becomes a requirement. `flow init` offers the keys
  when it finds a tokens stylesheet, Tailwind or Storybook. `flow doctor` flags a path that isn't
  there. Without the keys the mockup gate is unchanged.
- **`/flow-design` skill.** It builds the design system in its own flow. It either extracts the tokens
  and controls an existing UI already uses, or makes a small set from brand inputs. Then it writes the
  tokens stylesheet, a rendered catalog page and a token check, and sets the playbook keys.

## [0.117.0] - 2026-12-09

### Fixed
- **A plan can end in "drop it", and drop is asked once** (LET-32). When research found an idea not feasible, the agent still recommended approving a docs flow that only said "it doesn't apply". The plan playbook now has a "don't do it" verdict: Approve? leads with it and recommends ***Drop***. Answering Approve? with "drop" used to be refused at the abort gate as "a word given before the question", so you had to say it twice. A "drop" answer to Approve? now counts as your word for the gate's Drop plan? too. A plain "yes" still deletes no plan.

## [0.116.0] - 2026-12-09

### Fixed
- **An operator's answer is no longer spent by a work refusal** (gh#338). A `--confirmed` call that a gate refused for its work ("release gate FAILED: … re-run with --no-marker-check on the operator's word") re-armed the question, so after the fix the same answer was refused and asked again. Only a real question re-arms it now.
- **Verified? is not re-answered over later commits** (gh#310). After one Verified?, `flow verify --confirmed` was accepted over every later head with no new operator message, and each one was recorded as the operator's answer. At pre-release a `--confirmed` now needs an operator message after the last Verified?. This holds across a reload, and a bare `flow verify` re-asks over the fixes.
- **Dev port? can't be answered with `--confirmed`** (gh#284). The question now says it picks a stack and records no Verified?. A `--confirmed` after it is refused, since that would have recorded Verified? over a deploy nobody had seen.
- **The guard's refusal no longer cites gh#190** (gh#362). The bare citation read as if the refusal were the bug, and an agent retried around it.
- **The yolo texts agree on the re-verify** (gh#305). The ground rules, the context notes and the re-verify question all say a standing yolo never answers a re-verify at pre-release.
- **A playbook with no version file releases bare with its entry under Unreleased** (gh#304). Such a repo has no version heading to fold Unreleased into, yet a bare `flow release` demanded a fold "under the vnew heading". That demand is gone, and the fold refusal no longer prints a placeholder heading.
- **`flow <gate> --help` is help** (gh#307). `flow release --help` ran the release. A `--help` or `-h` now prints that gate's usage and changes nothing.
- **No CI run is a stop, not an all-clear** (gh#353). When a repo's workflows run on every pull request and no check has appeared after 10 minutes, the publish stops before merging and names the likely cause (the checks service is down). Before, it read "no CI checks on the PR" as nothing to wait for and went on to merge. A repo with no such workflow still passes after a minute.
- **`flow jira init` in a docs flow writes that flow's playbook** (gh#352). It wrote the main checkout's copy, which dirtied `main` and left the change off the branch. It now writes and commits the bound docs or patch flow's worktree copy. Bound to a feature flow, it refuses and points to a docs flow.
- **Levelling a remote-only branch with main is not a merge into main** (gh#332). After a finish, `git checkout team-test && git merge main` was refused when team-test existed only on origin. A checkout of a branch only origin has, and `--track origin/<b>`, now count as a switch. The refusal on `main` names `git push origin main:<branch>`.
- **The doctor's orphan-worktree remedy is a full command** (gh#308): `git worktree remove --force <path>`. `flow abort`'s wording follows whether the worktree is still on disk. An aborted flow shows as ⏸️ `aborted (at <stage>)`, and its next hint is the operator's call rather than its stage's work.
- **Worker briefs name the worker's tools and budget** (gh#309, gh#306). Another extension's prompt told workers to call a `compress` tool they don't have; the brief now lists the tools they do have. Review workers spent most of their budget probing; the brief now says when to stop and write the REPORT.

## [0.115.0] - 2026-12-09

### Added
- **A flow's Jira issue is named, as a link, in every report.** When a flow is linked to Jira, the report head carries `[KEY](https://<site>/browse/KEY)` right after the slug, so every gate report the agent pastes links the issue, including finish's. The gate's agent text, the compaction state block and the skill's report rule tell the agent to name it as that link (never a bare key) in every other message about the flow too. The card and TUI headers show the key as plain text.

## [0.114.0] - 2026-12-09

### Added
- **`flow spec check` validates a change without approving it.** It runs what Approve? runs (dev-flow's own checks, the new-capability check, and `openspec validate --strict` against the main checkout's baseline) at any stage, and asks and records nothing. In lettuce, nearly every OpenSpec flow tried to dry-run `openspec validate` by hand-staging its plan under some `openspec/changes/` and was refused.
- **A spec's prose is folded too.** A delta spec may carry `## Purpose`, `## Where it lives` or any other `## <heading>` besides the requirement deltas. `flow spec sync` writes each over the baseline section of the same name. The CLI drops these sections, and `--strict` refuses all of them except Purpose, so they never reach it. Before, a fold left a spec's "Where it lives" naming an env var the same flow had removed, and nothing could fix it: the guard refuses hand edits. A change can carry only context sections, to fix stale prose.
- **Approve? names every new capability**, with the existing ones whose names share a word with it (`conversation-deletion`, with `conversation-transcript` already there), so the operator decides whether it belongs in one of them. A new capability without a `## Purpose` is refused, since the fold would write "TBD" into the baseline.
- `flow check` on an OpenSpec flow in implement says how many tasks in `tasks.md` are ticked. Flows had ticked none until Verified? listed all of them as open.

### Changed
- **Release prep is not a task.** Approve? refuses a `tasks.md` task about the changelog, the version, `flow spec sync` or the release. The gates own those, and such a task can't be ticked before pre-release, yet `flow spec sync` refuses an open one and Verified? listed it as owed.
- **Ticking a task after the fold no longer asks for another.** `flow release` used to refuse with "the OpenSpec change moved since spec sync" after any edit under `plan/`, and the re-sync then had nothing to commit. Now only a change to the delta specs or `.openspec.yaml` counts.

### Fixed
- **The OpenSpec bash guard refused scratch trees and `--help`.** It refused a write to any path containing `openspec/changes/`, including `/tmp/x/openspec/changes/…` and `$S/openspec/changes/…`, and refused `openspec new --help`. It now guards only the repo's own `openspec/` (relative paths and the main checkout's or a worktree's absolute ones), and a writer's `--help` or `-h` passes. The refusal names `flow spec check` and the context-section route.

## [0.113.0] - 2026-12-09

### Changed
- **Every gate report has one shape, and the gate builds most of it.** Reports used to open with the full stage line. It repeated defaults (`normal` ✓playbook, ui `off`, the merge style) every time, and never said which gate ran or whether the stage was entered or done. Next steps was sometimes a list and sometimes prose. Now every report is:
  - a **head**: the outcome (✅ passed, 💬 waiting on you, ⏳ in progress, ❌ refused), what happened (`Plan approved`, `Release prep done`, `Finished`, …), the flow, and where the stage went (`📝 plan → 🔨 implement`, `🔍 pre-release (stays)`, `🏁 done`);
  - a **facts** line with only the values that need a look, the ones waiting on you first;
  - **Done:** as bullets;
  - **Next steps:** as bullets. At a question, the gate lists the options (yolo last, then "or say what to do differently") and the agent bolds its pick. A refusal lists the ways to unblock it. With no question, there is one *Continuing* bullet.

  The tool row in the pi CLI and the pi-web card show the same head. `flow status` keeps the full stage line. The per-stage "Report opening" patterns in the playbook references are gone; some of them named lines the gates never produced.

## [0.112.0] - 2026-12-09

### Changed
- **A clean release finishes itself.** When `flow release` records the release and nothing is left for the operator (Finish? would answer itself, no release-stage item is open, the forge release did not fail), the same call goes on to finish: worktree, branch and `.dev-flow/<slug>/` are removed. If that finish stops, the release still stands and the result says why.

### Fixed
- **A released flow that was never finished looked the same as one still publishing.** Both showed `🚀`, and nothing flagged them once the session ended. A released flow that still owes `flow finish` now shows **🏁** in the footer, the pi-web chip and panel, `flow status` (`finish owed`) and `flow status --json` (`finishOwed`). The unbound footer adds `· 🏁 N` to the open count.
- **A finish that stopped partway left no trace.** Finish now records why it stopped (a dirty checkout, a failed after-merge check, a reflection that did not report, Finish? declined, a worktree that would not go). The footer shows 🏁⚠️ and the next hint names the reason.
- **Nothing reminded anyone about hanging flows.** An unbound session's context now names released-but-unfinished flows, and so does a bound session's context for other flows. `flow doctor` lists each one with how long ago it was released, plus any unreleased flow that has been idle for 14 days or more.

## [0.111.3] - 2026-12-08

### Fixed
- **A yolo given at Verified? recorded the plan's looks as checked.** The gate took `--yolo --confirmed` as a plain yes, so a look nobody made was missing from the owed checks at Release?, in the PR, on Jira and at finish. A yolo at the checkpoint now answers it with the looks owed, as a standing yolo does, and counts as the yolo's word (so `yolo = until-release` still holds Release?).
- **A release call named before a refused approve was recorded as the agent's proposal.** The gate read only the operator's newest message: "approve minor", refused for a gate reason, then "go", lost the kind. It now reads every operator message since the plan last changed.

## [0.111.2] - 2026-12-07

0.111.1 was tagged but never published: its release build failed on this fix's own test. Everything listed under 0.111.1 ships in this version.

### Fixed
- **Verify's rebase didn't drop the fold commit on newer git.** Since git 2.48 the rebase todo list reads `pick <sha> # <subject>`, so the fold commit wasn't recognized, and a rebase whose only conflicts were in `openspec/specs/` still stopped with "rebase by hand". Both forms are recognized now.

## [0.111.1] - 2026-12-07

### Fixed
- **Two flows rewriting one OpenSpec requirement could undo each other.** A MODIFIED, REMOVED or RENAMED delta copies the baseline as Approve? saw it. Folded after another flow changed that requirement, it silently replaced the other flow's edit. Approve? now records what the baseline said, and `flow spec sync` refuses a delta whose baseline moved, naming the requirement; `--rebased` folds it once the delta is rewritten from the current text.
- **A fold could go stale after a rebase.** `flow spec sync` now records the baseline it folded over, and `flow release` asks for the fold again when the branch was rebased onto a default branch where another fold landed.
- **Verify stopped on a rebase whose only conflicts were in `openspec/specs/`**, with "rebase by hand". It now drops the flow's own fold commit, rebases the rest and asks for `flow spec sync` again.
- **Patch and fold flows changed code without a word about the spec.** When one changes code in a repo whose baseline describes capabilities, the Verified? question now names them. A delta-only change in `plan/` is folded by `flow spec sync`, and `flow release` refuses until it is.
- The mockup embed message for an OpenSpec plan named design.md while any file of the change counts; it now says so.

## [0.111.0] - 2026-12-07

### Changed
- **Plans are OpenSpec changes by default.** A playbook with no `specs` key now plans every feature as an OpenSpec change (proposal, delta specs, design, tasks) whose deltas fold into the committed `openspec/specs/` baseline. `specs = plan` under `## plan` keeps plan.md.
- **A repo needs no OpenSpec setup up front.** The first flow's `flow spec sync` creates `openspec/config.yaml`, the baseline and the `openspec/changes/` line in `.gitignore` on its branch, and commits them with the fold. `flow init` only sets OpenSpec up in the main checkout when the playbook names `specs = openspec`.
- **A flow's plan format is fixed at Approve?, not at start.** Until then it follows the plan on disk (a `proposal.md` means OpenSpec; a plan.md written before a switch stays plan.md), else the playbook. An approved flow keeps its format to the end.

### Fixed
- **A flow started before the playbook switched to OpenSpec lost its plan.** It counted as a plan.md flow for life, so its OpenSpec change never reached Jira and Approve? refused with "plan/plan.md is missing". It now plans as the change it wrote.
- **The `flow status` "plans:" line contradicted the flow.** It described the playbook while the gates used the flow's own format; it now names the bound flow's format when it differs.
- **The review worker checked an OpenSpec change for `R<n>` requirements.** It now checks each ADDED or MODIFIED `### Requirement:` by name, against its scenarios.
- **An Approve? ask with options after it was not mirrored to Jira.** A gate question anywhere in the closing message now counts, not only a line that ends in `?`.
- `flow start <slug> --ui` on an OpenSpec flow said to embed mockups in plan.md (design.md), and the agent's start and implement references sent the Jira seed and verify-step fixes to plan.md.

## [0.110.1] - 2026-12-07

### Changed
- **A spec capture runs on one word.** A `flow start <slug> --baseline` flow changes no code and proves each requirement with a test or command step, yet it still owed a code review and asked Verified? over text you had already approved. Now:
  - it owes no review, like a docs flow;
  - Verified? answers itself when every verify step is a `run` or `test` that passed, nothing is deferred, no checklist item applies, no requirement changed since Approve? and no release call is open;
  - its pre-release hint asks only for the fold and the release, not for review fixes or docs.
- **`yolo = until-release` holds only a flow that cuts a version.** The hold guards a release tagged under an earlier word. A flow that merges unreleased cuts nothing, so a standing yolo now carries it through Release?.

## [0.110.0] - 2026-12-07

### Fixed
- **An aborted flow's Jira issue no longer lands in Done.** Done says the work shipped, so an abandoned feature showed up as finished. The Jira mapping has a new stage, `dropped`, for where an aborted flow's issue goes:
  - `flow jira init` suggests a cancel-style status for it (Won't Do, Cancelled, Dropped…) and never for `done`. Re-running init on an existing playbook moves such a status from `done` to `dropped`. When the workflow has none, init says so: add one in Jira, or map one with `--map=<Type>.dropped=<Status>`.
  - `flow abort` moves the issue to `dropped`. With nothing mapped there, the issue stays where it is and the abort says why.
  - Moving an issue into its `dropped` status in Jira answers nothing. The agent is told to ask you whether to abort the flow.

## [0.109.2] - 2026-12-07

### Fixed
- **A verify test step can name its test the way the runner prints it.** A step like `test R4: tools.test.ts › curated Google tools › every tool a curated tool needs exists` failed with "has no test named". The gate searched the file for the whole path, but the file holds the `describe` name and the test name as separate strings. LET-17's verify failed this way and the agent had to rewrite the step. Now each part of the path must be in the file; a bare test name works as before.

## [0.109.1] - 2026-12-07

### Fixed
- **Setting up OpenSpec by hand no longer leaves it half on.** In lettuce, "initialize OpenSpec" ran as a docs flow. The agent followed OpenSpec's own web docs: it ran `openspec init` itself, installed OpenSpec's workflow skills and wrote the baseline by hand. It never set `specs = openspec`, the switch dev-flow reads. Every later flow planned in plan.md, no delta reached the baseline, one flow hand-edited a spec, and a later "enable OpenSpec" check wrongly reported it was already on. Nothing in dev-flow said a word, because every OpenSpec check required the switch. Now:
  - `flow doctor`, and so `flow start`'s playbook gaps, flag an `openspec/config.yaml` the playbook never switched on, and say how to turn it on: `flow init --answers specs=openspec`.
  - In a dev-flow repo without the switch, the agent can't run `openspec init` or `update`. The refusal points at `flow init`.
  - The ground rules and the start reference say how to set OpenSpec up: ask, `flow init --answers specs=openspec`, then fill the baseline with `flow start <slug> --baseline`.
  - `flow status` says which format plans use, and an OpenSpec flow's stage line shows `specs openspec`. The plan reference already promised both.

## [0.109.0] - 2026-12-07

### Fixed
- **A flow no longer stalls after a compaction.** dev-flow compacted at "safe points" while the agent was still working, and pi's compaction stops a running agent first. Nothing started it again, so a yolo flow sat idle until you said "Continue". This happened four times in three weeks of lettuce sessions. pi already compacts between turns without stopping the run, so dev-flow now leaves mid-run compaction to pi. It compacts by itself only once a run has ended.
- **Every compaction of a bound flow keeps the flow's state.** Before, only pi's threshold compactions got dev-flow's summary with the state from disk. dev-flow's own compactions, your `/compact` and overflow recovery got a plain summary. Now all of them do, and your `/compact` instructions come first. The state now also says whether a yolo stands, which question is waiting on you, the release call, the linked Jira issue, and whether the flow was aborted.
- **The ground rules survive a mid-run compaction.** They ride in the summary, so a long run no longer goes on without them until you next speak. An older summary's state is no longer fed back to the summarizer as input.

## [0.108.4] - 2026-12-07

### Fixed
- **Answering a checkpoint the agent asked in chat no longer gets refused.** An agent often asks `Release?` (or Approve?/Verified?/Finish?) in its own closing message before running the gate. Your answer then came before the gate's formal question, so `--confirmed` was refused as "a word given before the question" and you had to answer twice. dev-flow now notes the checkpoint the agent's closing message asks, and your next message answers the gate that asks the same word. A question asked in chat answers only that word, and only once.

## [0.108.3] - 2026-12-07

### Added
- **Aborting a Jira-linked flow closes its issue.** `flow abort` moves the issue to the type's Done status, choosing a cancel-style one (Won't Do, Cancelled) when the mapping lists one, and comments that the feature was aborted and what was left behind. Before, an abort at the plan stage or with `--purge` was reported on the issue as "finished", and a plain abort left the issue where it was. The issue's watch stops too. `flow use` on an aborted flow resumes it and moves the issue back to its stage's status.

## [0.108.2] - 2026-12-07

### Changed
- **`/flow board` shows this session's flow only.** It listed every open flow in the repo and let you pick one, so a board could show, and answer, another session's question. Now it shows the flow the session is bound to, and an answer is accepted only for that flow. A session with no flow gets a line on how to start or bind one.

## [0.108.1] - 2026-12-07

### Added
- **`/flow ` lists its subcommands.** Typing `/flow ` in pi-web's composer or the pi CLI's editor shows every subcommand with a line on what it does, `board` first; `jira`, `reflect`, `roadmap`, `review`, `bump` and `spec` list their second word too (`/flow jira in` → `jira init`). Before, nothing appeared after `/flow `, so you had to know the word.

## [0.108.0] - 2026-12-07

**dev-flow in pi-web's own controls: a `/flow board` tab to review plans with their mockups and answer checkpoints in one click.**

### Added
- **`/flow board` in pi-web.** A tab beside the chat lists every open flow and shows the one on show with its plan, mockups inline, and the checklist of the question it waits on. A waiting checkpoint gets **Yes**, **No, with this reason** and **Yolo** buttons. A click is sent as your own chat message, so it counts as your answer, and a click on a question that has since moved on is dropped. Uses pi-web 0.21's web cards for extensions; the pi CLI shows the same list as text.
- **`flow` calls render as a card in pi-web**: the stage as a step bar, the result's lines, and the question waiting. Display only — gate calls still never wait on a dialog.

### Fixed
- **The flow chip is back in pi-web 0.21.** pi-web now reports extensions as running in a terminal (`ctx.mode` `tui`), so dev-flow drew the plain footer instead of the clickable chip. dev-flow now recognises pi-web by its server process.

## [0.107.1] - 2026-12-07

### Fixed
- **Plan screenshots show inline on Jira again after a one-off refusal.** Atlassian once refused LET-16's plan comment with "This HTML would lose inline media", a transient failure: the same comment posts fine now. dev-flow read that as a site that takes no HTML comments and posted every later plan version as markdown, each screenshot reduced to an `[image: …, attached]` line. Only a real "HTML not enabled" error turns inline images off now. A media refusal is retried once after a few seconds. If it holds, only that plan version goes as markdown with its images attached, and the next version tries inline again. Flows already switched off by this bug try inline again on their next plan version.

## [0.107.0] - 2026-12-06

**Parallel releases stop asking: the gate re-cuts the version prep when another flow takes the number.**

### Added
- **A parallel release no longer costs you a question.** When another flow tags the number this branch had cut, the release gate re-cuts the prep itself. It merges the default branch in, then moves the version file (and `package-lock.json`), the new `versionSites` files and the changelog heading one step of your release call past the newest tag. Lines the default branch holds under Unreleased are folded into the entry. It commits that as `chore(release): <tag>` and carries on. This works before Release?, before the push, and when the PR turns conflicting during the CI wait. A conflict in anything beyond the release literal still stops, with the merge aborted.
- **`versionSites`** (under `## pre-release`): files besides `versionFile` that carry the release literal, such as a compose image-tag default. They count as release prep, so commits that move them never re-ask Release?.

### Fixed
- **Release? answers itself after your own Verified?, even with a standing yolo.** Under `yolo = until-release`, a flow approved with a yolo was always asked Release?, even when you had answered Verified? yourself and only release prep landed since. The docs already said otherwise. Only a Verified? the yolo answered still holds Release? back.
- **The release call is shown as a step, not a fixed number.** "a patch release (1.0.1 if nothing else releases first)" replaces "(1.0.0 → 1.0.1)". The old wording read like a promise of that exact number, so agents asked again when a parallel release moved it.

## [0.106.2] - 2026-12-06

### Fixed
- **OpenSpec tasks are tracked to the end.** Nothing read `tasks.md` progress after Approve?, and `flow spec sync` runs `openspec archive --yes`, which folds over unticked tasks with only a warning. Now `flow verify` lists the open tasks in the Verified? question, and `flow spec sync` refuses until every task is ticked, or removed from `tasks.md` if it won't land in this flow.
- **Images embedded in a delta spec show on Jira.** A relative image path in `specs/<capability>/spec.md` was resolved from `plan/`, so the image was missing from the plan comment. Paths in nested files are now rewritten relative to `plan/` when the change is rendered.

## [0.106.1] - 2026-12-06

### Fixed
- **A plan with bold italics no longer loses its structure on Jira.** `***text***` rendered as mis-nested `<strong><em>…</strong></em>`, and Jira's HTML import then dropped every heading and paragraph after it, keeping only the lists. LET-13's plan reached Jira that way. Bold italics now nest correctly. Emphasis that still cannot nest cleanly is left as plain text instead of breaking the comment.

## [0.106.0] - 2026-12-06

**Fill the OpenSpec baseline from the code you have, and plan thin tickets by asking first.**

### Added
- **`flow start <slug> --baseline` captures what the code already does.** In an existing codebase the OpenSpec baseline starts empty. A capture flow fills it: the start gate seeds a draft proposal, and Approve? accepts only ADDED requirements, proven by `run` or `test` steps against the existing code. `flow spec sync` is the branch's only commit. Verify and release refuse until the change is folded, and refuse a branch that touches anything but `openspec/specs/` and release prep. `flow init` suggests it when it sets OpenSpec up. Spec text never triggers a deploy at verify.

### Fixed
- **A thin brief is clarified before a plan is drafted.** When a flow starts from a Jira issue or a roadmap item with under 30 words of description, the start gate tells the agent to ask its questions first (outcome, scope, how you'll check it's done) and stop. It no longer fills the gaps with guesses you only see at Approve?. With Jira linked, the questions are posted on the issue and your reply there is the answer.
- **`flow init` sets OpenSpec up on a playbook that already says `specs = openspec`.** Running it again on an existing playbook now runs `openspec init` and ignores `openspec/changes/` when they're missing, as the doctor finding already said it would. This covers a key added by hand, or a clone where `openspec/` was never committed. A second run changes nothing.
- **`flow start` says when the baseline isn't on the default branch.** An OpenSpec flow whose default branch has no `openspec/config.yaml` is told at start to have you run `flow init` and commit `openspec/`, instead of finding out at `flow spec sync`.

## [0.105.0] - 2026-12-06

**Specs live in OpenSpec: a committed baseline, and each feature's change kept with the flow and on Jira.**

### Added
- **OpenSpec specs (opt-in).** With `specs = openspec` under `## plan` in the playbook, a code plan is an [OpenSpec](https://github.com/Fission-AI/OpenSpec) change in `.dev-flow/<slug>/plan/` (proposal, delta specs, design, tasks) instead of plan.md. The OpenSpec CLI ships with dev-flow.
  - **The baseline is in git.** `flow init` runs `openspec init --tools none` and ignores `openspec/changes/`. `openspec/specs/` holds what the system does today.
  - **The change is never in git.** Approve? checks the change's files, its sections and that each ADDED or MODIFIED requirement has a verify step, named by its requirement name (`look "Theme selection": …`). It also runs `openspec validate --strict` against the baseline in a scratch copy.
  - **`flow spec sync`** folds the deltas into `openspec/specs/` on the feature branch at pre-release and commits them. Release? refuses a change that was not folded or moved since. A baseline-only commit counts as release prep.
  - **The change is saved on Jira.** When the flow is linked, each plan version's comment renders the whole change, the change's files are attached verbatim as `openspec-<slug>-v<n>.md`, and the change as released is attached as `openspec-<slug>-final.md`.
  - **Only dev-flow writes the baseline.** The agent can't edit `openspec/specs/` or `openspec/changes/`, or run `openspec archive`, `init` or `update`.
  - A flow keeps the plan format it started with. Projects without the key keep plan.md unchanged.

### Changed
- dev-flow needs Node.js 22.20 or newer (the OpenSpec CLI's minimum).

## [0.104.1] - 2026-12-06

### Fixed
- **A written plan always reaches Jira.** At the plan stage, a plan version the linked issue has not seen is posted with the agent's next closing message, as the Approve? ask with the reply watch armed, even when `mirror = asks` and the message ends without a question mark or the agent asked Approve? in chat before running `flow approve`. LET-13's plan stayed off Jira that way.

## [0.104.0] - 2026-12-06

**Every code plan is a spec, and verify checks what it can itself.**

### Changed
- **Every code plan is a spec.** Approve? requires `## Goal`, `## Requirements`, `## Out of scope`, `## Approach`, `## Risks` and `## Verify`. Requirements are numbered outcomes someone can check (`R1. …`). Every flow-verify step names its kind and the requirements it proves: `run R1: <command>`, `test R1: <file> › <test>`, `look R2: <what you see>`, or `defer R3 (<why>): <what>`. A requirement with no step, a step with no kind, or a step naming an unknown requirement is refused. Patch, docs and fold flows are exempt. The `verifySteps` playbook key no longer changes anything. A plan approved under an older dev-flow still verifies: its steps are asked as looks.
- **Verify runs what it can and keeps its own record.** `flow verify` runs the plan's `run` steps after the deploy and checks its `test` steps exist, refusing before Verified? when one fails. Results go to `.dev-flow/<slug>/verify.md`, which the gate writes, not plan.md. Verified? asks only the `look` steps, names the `defer` steps, and names any requirement added, reworded or dropped since Approve?. `flow verify --failed="R2: …"` records a failed look and keeps the flow in implement with its instance up.
- **A yolo no longer counts as having looked.** A standing yolo answers Verified?, but its looks are recorded as owed, not done. Owed looks and `defer` steps are named in the Release? question, the release output, a `## Verification` section in the PR body, the Jira comment and the finish output.
- **The review checks each requirement.** `/flow-review` and the `flow_stage` reviewer report, for each requirement, where the diff delivers it and which step proves it. A missing one is a finding.

## [0.103.0] - 2026-12-05

**Jira gets the plan in the comment, mockups inline, instead of a PDF.**

### Changed
- **The plan is posted in the Jira comment itself, with its mockups shown inline, instead of attached as a PDF.** Each new round of the plan is a "Plan vN" comment, with a line naming what changed since the version before. An image unchanged since an earlier version is shown again from its first upload. A re-rendered one goes up under a versioned name (`login-390.v3.png`), so every version's comment keeps showing its own copy. An unchanged plan is linked to, not posted again. A plan longer than a Jira comment goes out in parts. A site that refuses HTML comments gets the plan as markdown, with its images attached once each. Printing the plan to PDF with headless chromium is gone. Flows that already attached PDFs keep their numbering: after `DEV-7-plan-v2.pdf` comes plan v3.

## [0.102.1] - 2026-12-05

**`flow doctor` no longer flags a per-flow `dev` that calls a script.**

### Fixed
- **`flow doctor` no longer flags a per-flow `dev` that calls a script.** With `devInstance = per-flow`, doctor warned when the `dev` command's text did not mention `$DEV_FLOW_SUFFIX`, so a `dev` that runs a wrapper script reading the variable itself (lettuce's `scripts/review-instance.sh up`) was flagged as putting every flow's instance in one project. The check is gone: dev-flow always exports the variable, and only the command can say what it does with it.

## [0.102.0] - 2026-12-05

**Verification is planned, deploys only what the change needs, and can run on one instance per flow.**

### Added
- **The plan says how the change is verified.** A `flow-verify` block in plan.md lists what the operator checks, how much needs deploying (`deploy = none | app | full`) and any compose profiles the check needs. Verified? lists those steps, and a re-verify also lists the commits since the last Verified?. With `verifySteps = required` in the playbook's `## plan` flow block, Approve? refuses a code plan without the block.
- **One review instance per flow (`devInstance = per-flow`).** Every `flow verify` reserves the flow's own instance: its own port from `port … port + maxInstances - 1`, `$DEV_FLOW_SUFFIX` always set, and throwaway data in `$DEV_FLOW_DATA`. Verify holds it through the Verified? answer, and `flow verify --confirmed` runs `devDown`, removes the data and frees it. A re-verify at pre-release brings an instance back up and down again. When all instances are taken, verify waits up to `devLockWait`; it never replaces another flow's review. `flow check` and `flow release` don't run `health` in this mode.
- **`devFull`, `fullDeployPaths`, `noDeployPaths`.** Verify deploys nothing when every changed path needs no deploy (docs and tests by default), so Verified? can be recorded without a deploy. It runs `devFull` instead of `dev` when the change reaches `fullDeployPaths`, so a full rebuild goes through the gate instead of a hand-typed command. `devTimeout` lets the deploy run longer than the default 15 minutes, for a first full image build.

### Changed
- **Behaviour committed after the review re-arms it.** `flow verify` refuses when commits after `flow review done` change code the review never read, and names the files. Docs and tests committed after it don't count.

## [0.101.3] - 2026-12-04

**Moving a Jira issue on approves even when the agent asked in its own words.**

### Fixed
- **Moving a Jira issue on approves even when the agent asked in its own words.** A status move answered a checkpoint only when the agent had formally asked it, for example Approve? from `flow approve`. When the agent asked its plan questions in plain chat and you moved the issue to the implement status, the move was shown as information only and nothing happened. Now, when no question is formally pending, a move into the next stage's status answers the checkpoint the flow's current stage ends on: Approve? at plan, Verified? at implement, Release? at pre-release, Finish? at release. The agent then runs the gate and asks in chat only for what it still needs, such as the release call.

## [0.101.2] - 2026-12-04

**Your Jira comments count as answers when dev-flow posts as a separate account.**

### Fixed
- **Your Jira comments count as answers when dev-flow posts as a separate account.** dev-flow treated only the token owner's comments as your answer. With a token made for a separate agent account, your own comments were shown as "information only" and never answered a question or approved a gate. A new `answerers` key in the `flow-jira` block names the accounts whose comments count: Jira account ids, or `token` for the token's own account (the default). `flow jira init` now asks **Who answers?** and lists the people on the project's recent issues with their account ids. A project already set up with a separate agent account adds the key by hand, or re-runs `flow jira init`.

## [0.101.1] - 2026-12-04

**A reply in Jira reaches the session within about a minute.**

### Changed
- **A reply in Jira reaches the session within about a minute.** dev-flow used to check for your answer after 30 minutes, then 1, 2 and every 4 hours, so a quick answer could wait hours. Now, while a question is open, it probes the issue every minute with one small call that reads only when the issue last changed. When that moves, it reads the comments and status at once. Jira gives that time only to the minute, so a change is checked once more a minute later, and an answer in the same minute is not missed. The old schedule stays as the backstop. `probe = 2m` in the `flow-jira` block sets the interval (15 seconds at least); `probe = off` turns it off. A failing probe backs off to every 15 minutes.

### Fixed
- **The doctor no longer misses an empty feature dir made the same millisecond it looks.** It compared the dir's age against zero, and a filesystem time a fraction of a millisecond past the clock made a brand-new dir look younger than that. With no minimum age asked for, the age is no longer checked. This also made a test fail now and then, which once stopped a release publish.

## [0.101.0] - 2026-12-04

**Jira issues get the plan as a PDF, mockups included, one per round of the plan discussion.**

### Changed
- **Jira issues get the plan as a PDF, mockups included, one per round of the plan discussion.** dev-flow used to attach the raw `plan.md` only with the Approve? question, and Jira can't show the mockups it embeds. Other questions about the plan said "see plan.md" with nothing on the issue to see. Now, at the plan stage, each mirrored question carries the plan as it stands. A changed plan is printed to a new PDF with its mockups in it and attached as `<KEY>-plan-v1.pdf`, `-v2.pdf` and so on. An unchanged plan is named, not attached again, and a re-rendered mockup counts as a change. The issue's own seeded description gets no PDF. The approval comment attaches the approved round's PDF unless that round is already on the issue. The PDF is printed with the headless chromium the plan stage uses for mockups; `DEV_FLOW_CHROMIUM` can name the binary. With no chromium, `plan.md` and the mockups are attached as files, as before, and the note says why.

## [0.100.2] - 2026-12-04

**Jira sync has one path: the Atlassian MCP server with a scoped token.**

### Changed
- **Jira sync has one path: the Atlassian MCP server with a scoped token.** dev-flow used to retry some calls through Jira's REST API. Those calls were statuses, comments, attachments and issue creation. 0.100.1 also tried a Basic header when Bearer failed. But a token works on only one of these paths: a scoped token works only on MCP, and a plain one gets only the MCP search tool. So the fallbacks could never succeed, and when they failed they hid the real error. They are gone, and `/flow jira login` now asks only for the site and the token. Older `jira.json` files still load; the `email` and `auth` fields in them are ignored. `JIRA_EMAIL` is no longer needed.
- **Login and `flow jira init` check everything sync needs up front.** They confirm the token reaches the site and the server offers every tool dev-flow calls. If a tool is missing, they name the scope the token lacks. An unreachable site and a non-scoped token each get an error that says how to fix it.
- **MCP calls retry transient failures.** 429s, 5xx answers, timeouts and dropped connections are retried with backoff, honouring `Retry-After`. A write is retried only when the server said it did not run it (429 or 503), so a lost answer never posts a comment or creates an issue twice. Reply checks now page through the newest 100 comments instead of 20.

## [0.100.1] - 2026-12-04

**Jira sync works with a scoped API token.**

### Fixed
- **Jira sync works with a scoped API token.** dev-flow sent the token to Atlassian's MCP server as Basic `email:token`. With a scoped token, which is the kind the setup asks for, the server accepted the connection but saw no site, so every call failed with *Cloud id … isn't explicitly granted by the user*. That broke `flow jira init`, linking and creating issues, status moves, mirrored questions and the reply watch. It also broke the `atlassian` tools given to the agent. dev-flow now sends the token as `Bearer`. It keeps Basic as a fallback for a plain token, using whichever one can see the site. The scheme that worked is saved with the login. Jira REST calls still use Basic.

## [0.100.0] - 2026-12-03

**Flows on one machine no longer deploy over each other at verify.**

### Fixed
- **Flows on one machine no longer deploy over each other at verify.** `flow verify` used to check who held the dev stack and record itself as the holder only after the build, deploy and health probe, minutes later. Two verifies in that gap both deployed to the same port, and each one's probe could catch the other's container. Now a verify holds a per-port lock from that check until its deploy is proven and recorded, and `flow status` shows the port as *deploying now*. A second verify goes alongside when `parallelDev = yes` and a second instance fits. Otherwise it waits for the first one to finish, up to `devLockWait` seconds (a new playbook key, default 900). Registry writes are locked too, so two flows recording themselves at once no longer drop an entry.

## [0.99.2] - 2026-12-03

**The approved plan reaches the linked Jira issue in every case.**

### Fixed
- **The approved plan now reaches the linked Jira issue in every case.** It used to go only with a mirrored Approve? question. That question is mirrored only when the agent closes its turn on it in a flow that is already linked. When an answer like "approve minor, yes to Jira" created the issue and approved in one go, the plan never got to the issue. Now every approval of a linked flow posts the plan, with `plan.md` and the mockups attached, unless the identical copy is already there. A flow linked after approval gets its plan posted when the link is made.

## [0.99.1] - 2026-12-03

**Jira attachments work with the token the Atlassian MCP server needs.**

### Fixed
- **Jira attachments now work with a token scoped to the Atlassian MCP app.** That token is the one the MCP server needs, and Jira's REST API refuses it, so the plan, mockups and screenshots were never attached. They now go through the MCP server's two-step upload. dev-flow reads the short-lived Atlassian Media request it returns (an https request to `api.media.atlassian.com`, never run as a command), sends the file itself, then attaches it. REST remains the fallback.

## [0.99.0] - 2026-12-03

**Opt-in Jira sync: start a flow from an issue, or have one created; get questions on the issue with the plan attached; answer by commenting or by moving the issue.**

### Added
- **Jira sync, off by default.** `flow jira init` sets it up for a project, writing a `flow-jira` block to `project.md`:
  - it checks your login (`/flow jira login` stores an Atlassian API token outside the repo)
  - asks for the Jira project and issue types
  - suggests a Jira status for each flow stage from each type's workflow

  Once it is on:
  - `flow start --jira=KEY` starts a flow from an issue, and its description seeds the plan.
  - The agent's questions are posted on the issue as comments, with the plan, mockups and named screenshots attached.
  - You can answer by commenting ("Approved") or by moving the issue to the status mapped to the next stage.
  - Stage changes move the issue in turn.

  dev-flow can also create issues:
  - **A flow started without an issue:** the agent offers to create one in the synced project (`flow jira create`, after you see the summary), or to link an existing one.
  - **Roadmap items:** `flow jira create --roadmap=<n>,…` makes one issue per item and stamps the item with its key. Starting a picked item links its issue.

  While a question waits, dev-flow checks for your reply after 30m, 1h, 2h, then every 4h for up to 72h, and keeps the pi-web session alive in the meantime. A session that ended anyway catches up when it is next opened. It uses Atlassian's official Rovo MCP server. See [docs/jira.md](docs/jira.md).

## [0.98.0] - 2026-11-29

**A `confirm` or `protect` rule asks in chat instead of a dialog that held the call for hours. Also: `flow guard` tests a playbook rule, a release call the operator never named is shown before it counts, a hand rebase keeps the Verified? word, and five smaller fixes to workers, briefs and cleanup.**

### Changed
- **A `confirm` or `protect` rule never opens a dialog inside the agent's call** (fixes #289). The dialog held the call before the command ran, outside its own timeout: 2h53m, 14h43m and about 10 hours in three sessions while nobody was there, with nothing in the transcript to say why. A yes in it also never reached the agent, so one session asked the same question 12 times. Now the call is refused at once as `NEEDS-OPERATOR Run it?` with the rule's reason, and the agent asks you in chat. On your yes it re-runs the same command prefixed with `DEV_FLOW_CONFIRMED=1`, or repeats the same edit. The yes counts only once you have replied since the refusal, and only for that exact command or path. A worker is never granted one. Every rule a call trips is one question. A force push and a merge with no style flag are asked in chat the same way.

### Added
- **`flow guard "<command>"` and `flow guard --path <file>`** name the playbook `flow-guard` rule a command or an edit would trip, through the same matcher the hooks use, and run nothing. A playbook no longer hand-imports `guardBash` from `src/core.ts` to test its own rules (gh#287).

### Fixed
- **A release call you never named is shown to you before it counts.** When your Approve? answer names no kind (a bare "approve") and the agent passed `--version=<kind>` from its own proposal, the gate records it as the agent's proposal, says so, and shows it with Verified? to keep or change. Your answer there, or `flow bump <kind> --confirmed`, settles it. If a yolo skips Verified?, the pre-release hint says to ask the kind before cutting the release prep (gh#299).
- **A hand rebase no longer re-asks Release?** A rebase replays the verified commits under new ids, and the gate listed them as "landed after Verified?". It now compares diffs (`git patch-id`, with the changelog and version file left out): a replayed commit with the patch you verified rides under your Verified?, and a commit whose content changed still asks (gh#298).
- **Resuming a stopped publish no longer asks for a word already given.** The red-CI "publish stopped" message mentions "the operator's word" (for a real failure's way forward), and that wording re-armed the rule that refuses an unanswered `--confirmed`. After a flaky job was re-run green, the resume was refused and Release? asked again. A stopped or waiting publish now never counts as a question (gh#283).
- **Release? over changed code asks one question.** When code landed after Verified?, the Release? refusal now tells the agent to ask one thing: re-verify and ask Verified? if behaviour changed, since Release? then answers itself, or else ask Release? with the commits named. Asking Release? first and then re-verifying spent the answer (gh#288).
- **`flow_stage` with no `op` says what to pass.** It was refused with pi's bare `op: missing`. The schema now lets the call through, so the refusal names the field and the three ops (gh#286).
- **A worker brief gives its scratch dir as a real path.** It said `$TMPDIR`, which a worker's shell does not set, so `mkdir "$TMPDIR/x"` tried `/x`. The brief now names the feature's tmp dir and says the project playbook's scratch rule wins (gh#281).
- **A review worker no longer re-runs checks the driver already ran green.** A check that passed against the exact tree under review is marked green in the brief, with "do not re-run it". A read-only reviewer is no longer handed the health probe, since the driver owns the deploy (gh#285).
- **Empty feature folders are found and cleaned up.** A `.dev-flow/<slug>/` with no file anywhere inside was neither a feature nor a ghost, so nothing named it. `flow doctor` now lists it, and `flow init` removes it without asking once it is ten minutes old. A `plan/` with no file in it counts as empty, not as a ghost (gh#282).

## [0.97.0] - 2026-11-23

**A standard flow asks two questions, Approve? and Verified?, and runs the rest to done. Release? answers itself over docs and test commits and a stale build. Finish files the closing reflection's own fold/drop recommendations and does release-stage items as work. Dev port? is asked only while another flow's deploy is under review.**

### Changed
- **A standard flow asks two questions: Approve? and Verified?** The rest runs to done unless something new comes up. Measured over ~50 real flows, the operator also answered Release? most of the time, "fold as suggested" at nearly every fold/drop list, and Finish? in chat.
  - **Verified? is the release word.** Release? (`ask = on-change`) now also answers itself when the only commits after Verified? are docs (`docs/`, README, CHANGELOG) or tests, and the release output names those commits. `yolo = until-release` now holds back only a standing yolo, not a Verified? the operator gave themselves. A session running an older dev-flow build is a note on the release output instead of a question. Release? is still asked for a code change after Verified?, a major bump the playbook made, and `ask = always`.
  - **Finish files the closing reflection's own fold/drop recommendations** instead of asking. A fold records a note, or counts a recurrence on the row it duplicates. A drop records nothing. The output lists each one with how to undo it. A plugin finding outside the dev-flow repo is named for the operator to file upstream, never filed by the gate. `finish = always` asks fold/drop as before.
  - **Release-stage checklist items are work, not a question.** The first `flow finish` stops once to list them, to be done from the main checkout. The next `flow finish` closes out, and Finish? then answers itself.
  - **Dev port? is asked only while another flow's deploy is under review and running alongside is not possible.** A holder that isn't waiting on its Verified? is replaced with a note, as one past Verified? already was. A holder under review gets a second instance next to it on the next free port when `parallelDev = yes` and the measured RAM and disk fit.
  - **Skill rules:** a bare "continue", "proceed", "ok" or "yes" at a pending checkpoint is its answer. Never ask before `flow start`. Never pre-ask Release? or Finish?: run the gate, which asks only when something is open.

## [0.96.1] - 2026-11-23

**A fold flow (started with `--reflections`) always merges unreleased with no release call, and finishes without the closing reflection.**

### Changed
- **A fold flow merges unreleased and skips the closing reflection.** A flow started with `--reflections` (the start `flow reflect plan` prints) fixes reflection notes. On a versioned project it now always merges unreleased: Approve? asks no release call, the entry goes under Unreleased, and `--version=<kind>` or `flow bump <kind>` is refused. `flow finish` no longer runs the closing reflection on it, whatever the friction or `reflect = always`, so a clean fold flow's Finish? answers itself. `flow doctor` and the "fix the open reflections now?" nudge point at `flow reflect plan` instead of a bare `flow start … --docs|--patch`, so every fold flow is linked to the notes it closes.

## [0.96.0] - 2026-11-23

**The release call is a kind of bump (patch, minor, major or unreleased) made at Approve?, changeable until the tag; the tag takes the number the merge commit's version file carries. Also: lettuce-style versions order and bump by their x.y.z part, and a tag-push run no longer counts as the merge commit's CI.**

### Changed
- **The release call is a kind of bump, made at Approve?, and no number is fixed before the tag.** On a versioned project, Approve? now also asks *patch, minor or major, or merge unreleased?* (`flow approve --confirmed --version=<kind>` or `--no-version`). An Approve? answer without the call is refused and nothing is kept. No later gate asks it again. The operator can change it at any point until the tag: `flow bump <patch|minor|major|none> --confirmed`, or `--version` / `--no-version` on a confirmed `verify` or `release` call, including a resumed publish. An exact number (`--version=1.2.0`) is no longer accepted, because the number is always counted from the newest tag. A flow approved by an older dev-flow, with no call on record, is still asked at Verified?.

### Fixed
- **`flow release` no longer tags a number the merged tree doesn't carry.** Release? used to fix the version it saw at that moment. If another flow released first, the publish step stopped on a conflict and the agent re-bumped the branch, as told. The gate then tagged the old number anyway, on a merge commit whose version file said otherwise. CI refused to publish it, and every re-run pushed the stale tag again. Now no number is fixed at Release?. Before the merge, the gate checks the branch's version against the newest tag and names the number to re-bump to (alongside the conflict, when there is one). At the tag, it reads the version file at the merge commit and checks it against the call once more. A tag of the same name already on another commit stops the release instead of being taken as done.
- **Release-gate version checks read the x.y.z part.** A version such as `v0.49.1-letta_0.34.68` broke the bump arithmetic (the call went unchecked) and the newest-tag ordering (the suffix decided which tag was newest). Versions now order and bump by their x.y.z core, with any prefix or suffix kept by the project.
- **A failed run started by a tag push no longer counts as the merge commit's CI.** That run is the release's publish job, not a check on the merge. A refused tag used to block the next tag attempt as "merge commit checks failed".

## [0.95.2] - 2026-11-20

**`flow release` stops waiting on a check that GitHub left stuck at "in progress" after its job finished.**

### Fixed
- **`flow release` no longer waits on a check that GitHub left stuck at "in progress" (gh#275).** Sometimes a check run on the PR keeps saying `in_progress` after its Actions job has finished. In one case the gate spent three 30-minute waits on `actionlint` this way. Now, when a check has been pending for 5 minutes, the gate asks GitHub for the job's own result (`gh api …/actions/jobs/<id>`). If the job has finished, the gate uses that result, so a pass counts as green and a failure counts as red, and the release note names the stale check. A wait that still runs out of time now also says how to clear a stale check: push a new commit to the branch.

## [0.95.1] - 2026-11-20

**`flow release` waits for the merge commit's CI to go green before it cuts the tag; `tagWait = none` opts out.**

### Fixed
- **`flow release` tags only once the merge commit's CI is green (gh#271).** The gate merged, then cut and pushed the tag in the same call. A playbook rule like "test green on the merge commit before the tag" could therefore never be met, and the checklist printed it as open next to "tag pushed". The gate now waits for the CI that the merge commit started.
  - Green, or no CI on that commit after a minute: it tags.
  - Still running: it reports `publish waiting`, and a re-run resumes at the tag step.
  - Red: it stops with the PR merged and no tag, and says what to do: re-run a flaky job, or fix forward and tag on the operator's word.

  `tagWait = none` under `## release` keeps the old behavior, for a project whose tag publishes nothing.

## [0.95.0] - 2026-11-20

**Reflections are tied to the flow that fixes them: `flow start --reflections` links rows and `finish` closes them, rows have ids that never change, `tidy` archives and `reopen` undoes, repeats count on their row, evidence is kept, and `flow reflect plan` groups the open rows into flows. Also: a long reflection keeps what it found when it runs out of time, `flow release` checks for merge conflicts before waiting on CI, a fresh clone no longer blocks `finish`, and a docs flow that edits code runs the checks.**

### Changed
- **A flow states which reflections it fixes, and `finish` closes them.** `flow start <slug> --reflections=r3,r7` links rows to the flow, and its hints carry them until finish. `finish` then closes each one as fixed by the flow, noting the PR. A row the flow won't fix is `flow reflect defer <id> "<why>"`: it stays open with the reason on it. Before this, a flow that fixed 30 code reflections shipped with all 30 still open. Closing them by hand afterwards hit the wrong rows, and the agent misreported its progress twice.
- **Reflections have stable ids.** Every row gets an id, `[r42]`, the first time the ledger is read. Ids are never reused, and `list`, `done`, `move`, the reflect worker's brief and doctor all use them. A tidy or move in any session can no longer shift the row a number points to (gh#263, where a batch `done` closed seven wrong rows).
- **`tidy` archives instead of deleting, and `flow reflect reopen <id>` undoes a mistaken close.** Closed rows move to `.dev-flow/reflections-archive.md` with their `— fixed:` note. `reopen` brings a row back from the ledger or the archive, and keeps its history on the row.
- **A recurrence counts on its row.** `flow reflect --same <id> "<evidence>"` adds `· seen again <date> <slug>: <evidence>` to the row. `list` and `plan` show the hit count. Finish's fold/drop instructions now use `--same` for a finding the worker marked as a duplicate, instead of filing a fourth copy of the same defect.
- **Reflections keep their evidence.** `flow reflect … --evidence="<file:line>"` stores the transcript line the reflect worker cited. A fold flow can re-check a claim before turning it into a rule; one fold's review failed on rules written from paraphrases.
- **`flow reflect plan` groups the open rows into flows.** Code rows that share a file or code name form a group, and the playbook rows form one docs flow. Groups are ranked by hit count, and each comes with the `flow start … --reflections=` command that links its rows. The "fix the open reflections now?" nudge points at it.

### Fixed
- **A docs flow whose diff reaches code runs the checks.** `--docs` skipped every check whatever the branch changed, and a playbook fold that also edited `scripts/harness.ts` and `scripts/verify.ts` shipped with no checks. The gates now read the branch's changed paths. Anything that isn't documentation (markdown, plain text, license files or images) puts the checks back for that flow: `flow check` runs them and names the paths, and `verify` and `release` require them green. A docs-only diff keeps the docs contract.
- **The release gate names the version as written.** The fold-the-Unreleased refusal printed `vv0.46.2-…`. Its two version refusals now also give the unversioned way out (`flow release --no-version`, on the operator's word) when no release call is recorded or the flow is a docs flow. Before, they only offered the versioned repair.
- **A gate no longer says "nothing bound" while the context shows the binding.** The per-turn context and the guards fall back to the session's claim when the in-memory binding is gone; the gates did not. Gates now resolve the bound flow the same way, and the binding is restored.
- **A fresh clone no longer makes `flow finish` refuse on other flows' state.** `.dev-flow/.gitignore` was never tracked, because it ignores itself. A re-clone brought `project.md` back without it, so every feature folder under `.dev-flow/` showed up as untracked. In ollamaMQ, two flows' `finish` each refused on "uncommitted changes" that were the two flows' own folders. Four changes:
  - Any gate now recreates the file if it's missing, and says so.
  - `flow init --track` commits the file together with the playbook.
  - `flow doctor` reports the file when it isn't tracked.
  - `finish`'s clean-checkout check ignores dev-flow's own folder, except the playbook.

  The bash guard's playbook-chore exception now also covers committing the ignore file. Because the file ignores itself, it has to be added with `git add -f` in one call and committed in the next.
- **`flow release` finds a merge conflict before the push and the CI wait (gh#259).** The gate pushed the branch, opened the PR and waited for CI to go green, and only then did `gh pr merge` report the conflict, which was there from the start. Parallel flows collide on the changelog and version file all the time. The gate now fetches the default branch and runs `git merge-tree` before pushing. On a conflict it names the files, pushes nothing, and says how to resolve. Once the PR is open, GitHub's own `mergeable` check runs before the wait, because the default branch can move after the local check. A re-run picks up from where it stopped.
- **A long flow's reflection is no longer cut off with nothing to show (gh#252).** Every reflection got 20 minutes and every review 30, whatever the size. Three closing reflections ran out of time in one day, the salvage step returned nothing, and `flow finish` removed nothing. The default limit now grows with the work. A reflection gets 5 more minutes for every 250 KB of transcript past the first 250 KB, up to 60. A review gets 10 more minutes for every 500 changed lines past the first 500, up to 90. An explicit `budgetMin` still wins. Review and reflect workers now get the wrap-up warning at 60% instead of 75%: the warning only arrives between turns, and a worker spends minutes on one long thinking turn. Before the salvage request, the queued warning is now cleared and the worker's thinking level is lowered, so the 3 minutes go to writing the report. If the salvage still returns nothing, the finding rows the reflection already wrote are shown as a partial report.

## [0.94.3] - 2026-11-19

**Fold or drop? shows the findings you're answering about: a short list, folds grouped by plugin, playbook and code, then the drops.**

### Fixed
- **Fold or drop? lists the findings you're answering about (gh#260).** The closing reflection suggested "fold 2", but your view didn't show what 2 was. A finding that quoted a flow command (such as "`flow finish` removed nothing") lost its headline line, because the view hides command text. Finish now starts with a short list: one line per finding, with folds grouped by plugin, playbook and code, and drops after them. The header shows the suggested `fold … · drop …` answer. Only the agent sees each finding's full route, duplicate and reason.

## [0.94.2] - 2026-11-19

**Publishes 0.94.1's fix: you're asked Release? once. 0.94.1 never reached npm because a flaky test failed its publish run.**

### Fixed
- **A malformed session pid always reads as dead.** `pidAlive("123")` was meant to treat a malformed pid as dead, but `process.kill` turned it into pid 123. On a machine where a process with that pid existed, the claim read as alive, and that failed the 0.94.1 publish run. `pidAlive` now treats anything but a positive integer as dead without checking for the process.

## [0.94.1] - 2026-11-19

**You're asked Release? once: the gate asks it, never the agent ahead of the call, and your answer after Verified? stands even when the agent carries a yolo onto it.**

### Fixed
- **You're asked Release? once (gh#254, gh#253).** The pre-release hint told the agent to ask Release? in chat and then run `flow release`. The gate never saw that question, so when it needed your word (`yolo = until-release`, commits after Verified?, a stale build) it asked again, and you answered twice. A PR-body refusal could also land after your answer. The hint now says to run `flow release` first and ask only when it returns `NEEDS-OPERATOR Release?`. Under `yolo = until-release` the injected yolo note no longer claims Release? is pre-confirmed, and says to run `flow release` without `--yolo`. When the agent still adds `--yolo` to your answer, the gate accepts it if you've sent a message since Verified?. A yolo replayed with nothing said since is still asked first (gh#219).

## [0.94.0] - 2026-11-19

**The review runs before Verified?, so you're asked Verified? once; an unanswered re-verify holds the release; your Release? word stands on the first call under `yolo = until-release`; and `flow roadmap done` closes the items you named.**

### Changed
- **The review runs before Verified?, so you're asked Verified? once (gh#248).** The review step ran after your Verified?, so every finding changed the tree you had already approved and the agent asked again. One flow asked three times. The review now runs in implement once `flow check` is green, and the first `flow verify` refuses until one is on record (a review worker records itself; an inline one is recorded with `flow review done "<verdict>"`). Your one look covers the tree that ships. A flow already at pre-release without a review still owes it at release.

### Fixed
- **An unanswered re-verify holds the release (gh#249).** When `flow verify` at pre-release asked Verified? again, nothing recorded that it was waiting. The agent took your "verified", went straight to release prep and shipped without recording it, so the release went out under the older word with only a warning. `flow release` now refuses until the answer is recorded with `flow verify --confirmed`.
- **Your Release? word stands on the first call under `yolo = until-release` (gh#206).** On a yolo flow the knob made the gate ask Release? itself first, so an answer you had already given in chat was refused twice and you had to repeat it. A plain `--confirmed` now stands like on any flow. A replayed `--yolo --confirmed` (gh#219) and a release with commits after Verified? or a stale build are still asked first.
- **`flow roadmap done` closes the items you named (gh#245).** The list was numbered over open items only, so closing item 6 renumbered the rest: for "close 6 and 7", a second `done 7` hit the item that used to be 8. Numbers are now row numbers: a done item keeps its row, so the other numbers stay where the list printed them. `done 6,7` closes several in one call, and one bad number closes none. `drop` takes a batch too, and `drop` and `tidy` say the numbers changed.

## [0.93.0] - 2026-11-18

**`flow release` needs a review on record and opens the PR with the body your template asks for; checks stay passed across a commit of the same tree; feature worktrees take only their own feature's work; and `flow finish` names what is really wrong.**

### Fixed
- **The flow tool names a wrongly shaped `args` (gh#238).** An `args` array that arrived marshalled as one JSON string was dispatched with the whole blob as the subcommand, and the reply was the full usage with the diagnosis buried in it. The tool now refuses with "args must be an array of strings; this arrived as one string holding an array" and shows the elements to pass. An unknown subcommand gets a one-line reply that leads with the word and lists the known ones.
- **The reflection digest marks only real guard blocks as `GUARD` (gh#239).** A successful command whose output happened to contain `NEEDS-OPERATOR` (a grep of the source, a quoted refusal) was tagged as a guard event, and a review worker went looking for a block that never happened. Guard blocks reach the transcript as error results, so `GUARD` is now only an error result that begins with the guard's marker.
- **A passing check survives committing the tree it passed on (gh#231).** A check's record was tied to HEAD plus the uncommitted diff. Running `flow check` over a fix and then committing that same fix made the record stale, and `flow release` re-ran a minute-long suite over an identical tree. The record is now tied to the tree's content (every file's blob, computed without writing to the repo), so only a real change makes it stale. When the gate does re-run a check it says why: the tree changed, the last run failed, or no run is on record.
- **`flow release` opens the PR with the body your repo's template asks for (gh#240).** The gate built the PR body from the changelog entry, so a repo's `.github/pull_request_template.md` gate list (what changed, who verified it, over which commit) never reached the PR. It had to be patched in after the merge. The gate now uses `.dev-flow/<slug>/pr-body.md` when the agent wrote one. In a repo with a PR template it refuses, before Release? is asked, until that file exists. The publish result says which body the PR got.
- **A flow's scratch dir no longer piles up `mktemp` leftovers (gh#243).** Every process a flow runs gets `.dev-flow/<slug>/tmp` as `TMPDIR`, and tooling that never removes its `mktemp` directories left over a thousand of them after one flow. Each check run now sweeps entries that look like `mktemp` output and haven't been touched for an hour. A name the project chose (a dev server's cache) is never swept, and neither is anything recent. Worker briefs also say to remove what they create there.
- **The ground rules say not to batch a gate with the git step it reads (gh#236).** In one session the agent put gates in the same tool batch as the command they depend on (commit then verify, merge then finish, checkout main then start, verify then release). The gate ran first and refused, four times across flows. The injected rules now say to call a gate only after that step has returned.
- **The stage line names the open checklist items (gh#241).** It showed tier-2 as a bare count (`tier-2 \`4 open\` ?`), and since implement and pre-release have different lists the count changed with no explanation. Finding the items meant re-reading `project.md`. The stage line now names the current stage's items, clipped, up to four plus a count.
- **`flow doctor` checks a script against the package.json it runs in (gh#227).** `cd storefront && npm run build` was checked against the root package.json and flagged on every start, status and doctor run. A leading relative `cd`, `npm --prefix`, `pnpm -C` and `yarn --cwd` now pick the package.json. A directory it can't resolve (an absolute or `$VAR` path) is skipped, not flagged.
- **`flow release` requires a review on record (gh#233).** The pre-release hint said to run the review step, but nothing checked it ran, and a 566-line change shipped unreviewed. The release gate now refuses until a review is recorded: a `flow_stage` review worker records itself, and an inline `/flow-review` is recorded with `flow review done "<verdict>"`. The verdict stays advisory. Shipping without a review is the operator's word (`flow review --skip`, asked as **Skip review?**). Docs flows and release-only cuts owe none, and `review = ""` under `## release` turns the requirement off.
- **A failing check shows its errors, not just its last lines (gh#242).** `flow check` printed the last 15 lines of a failing command, and for a lint step those were pre-existing warnings and "exited with code 1". The two files it refused were 200 lines up, and finding them took running the linter by hand. A failing check or build now lifts the error-level lines from the part of the output that gets cut, each with the line before it (where formatters name the file), above the usual tail.
- **A branch switch earlier in a command decides where a later merge lands (gh#235).** The guard read each directory's branch before the command ran, so `git checkout team-test && git merge feat/x` in the main checkout was refused as "merging into main". The agent then merged in a /tmp worktree the guard couldn't see. A `checkout`/`switch` to a branch earlier in the chain now moves the branch the later segments are judged on. A path restore (`git checkout -- f`) doesn't.
- **An empty playbook value turns the setting off (gh#226, gh#229).** `changelog =` was read as a single space and `changelog = ""` as a literal `""`, so a project couldn't opt out of a changelog, though the gate's own hint said to. An empty `health =` likewise showed up as `health: PASS ( )`. An empty value, `""` or `''` now means unset for the command and release keys (`changelog`, `review`, `health`, `test`, …). The missing-changelog refusal names the opt-out, and `flow verify` no longer claims it re-probed a live app when no dev deploy or health probe is configured.
- **`flow finish` no longer blames a squash merge for a PR that just merged (gh#237).** Under `merge = merge`, a branch missing from main was always reported as squash- or rebase-merged, even when the forge reported no merged PR yet or a real merge commit that this clone hadn't fetched. The refusal now says which: not merged yet, main behind the forge (fetch and re-run), or the squash or rebase the forge reports.
- **`flow finish` checks the local default branch, not wherever the main checkout happens to be (gh#234, gh#228).** With the main checkout on another branch, finish said "push the release (git push origin main)", which was wrong. And the playbook commit from `flow init --track` sat on local main, so finish sent the agent to merge origin into local main and push main directly. Finish now compares local main with origin wherever the checkout is, and names the local-only commits and the checkout's branch. Playbook-only commits are a note, not a block, and fast-forwarding local main works off-branch too.
- **A feature worktree takes only its own feature's work (gh#232).** After a release was recorded, an agent created a branch in the same worktree, committed a redesign and merged it to production with no plan, check, review or Verified?. The guard now refuses `git branch <name>` in a feature worktree (as it already did `checkout -b`), any commit, merge, cherry-pick or revert while the worktree is on another branch, and any commit once the release is recorded. Each refusal says to start a new flow.

## [0.92.1] - 2026-11-14

**Stage workers are told your guard rules, a docs flow's worker runs no project checks, and `flow reflect done` closes a batch.**

### Changed
- **`flow reflect done` closes several notes at once (gh#220).** A fold that fixed nine notes checked them off by patching `reflections.md` with a script, because nothing pointed the session at the command. `flow reflect done 3,4,7 "<what fixed them>"` now closes a batch, and one bad number closes none. `flow reflect list` tells the agent to use it instead of editing the file.

### Fixed
- **Worker briefs carry your guard rules (gh#214).** A `flow_stage` worker has no operator, so a command your `confirm` rule matches can never be granted. A review worker chained a read-only check with a `docker compose down`; the guard refused the whole call and the check was silently dropped. Every worker brief now lists the playbook's `deny`, `confirm`, `protect` and `forbid` rules, says not to try or work around them, says to run each probe as its own call, and has the worker report a blocked check under `checks not run:`.
- **A docs flow's worker is no longer told to run project checks (gh#211).** On a `--docs` flow the gates skip the project's commands and no setup runs in the worktree, but the review brief still listed the test and health commands. The worker installed every dependency to run checks its own gate had skipped. The brief now says there are none to run.

## [0.92.0] - 2026-11-14

**The gates stop repeating work and asking empty questions, and on GitHub `flow release` publishes the release itself.**

### Changed
- **Verified? no longer builds and deploys twice.** `flow verify` deploys the app for your review, and the `--confirmed` run after your answer used to build and deploy it all over again. That doubled the wait and could fail after you had already said yes. Now, when the tree is the one that was deployed for review, the confirmed run only checks that the app still answers. If the tree changed or the app stopped answering, it deploys again as before.
- **`flow release` runs the checks it needs.** After a commit at pre-release the release gate used to refuse with "run flow check" and wait for a second call. It now runs stale or missing checks itself, the way `flow verify` does, after the quick proofs (version, changelog, clean tree) so a wrong version is refused before a slow suite starts.
- **A version bump no longer re-runs the whole suite.** Checks that passed before a commit holding only release prep (the version file, the changelog, `package-lock.json`) stay green, and the release result says they were kept. Set `recheck = always` under `## release` to re-run them every time.
- **The closing reflection runs only on flows that had real friction.** Any gate error counted as friction, including a `flow check` that found a failing test, so nearly every flow ran the reflection worker at finish. A red test, build or deploy now counts only when the same gate refuses twice in a row. Guard blocks, self-granted answers and process refusals (wrong stage, missing plan, a proof that doesn't hold) count as before.
- **A patch or docs flow asks one question before work starts, not two.** `--patch` and `--docs` needed your OK at start, and then Approve? came right after. Nothing those modes relax can happen before you approve, so the agent now proposes the mode on the start call and the Approve? question names it ("this is proposed as a patch flow — no written plan"). Your Approve? answer grants it. Dropping the mockup gate (`--no-ui`) and writing the merge policy still need their own answer.
- **Finish? answers itself on a clean flow.** When the release is recorded, the flow had no friction, no `## release` checklist item is open and nothing was skipped, `flow finish` closes the feature in one call and says so. It still asks when a reflection ran, an item is open or a forge release failed. Set `finish = always` under `## release` to be asked every time.
- **`flow release` publishes the release itself on GitHub.** After Release? the agent used to push the branch, open the PR, watch CI, merge and tag by hand, and most of the release reference was a list of mistakes made in those steps. The gate now does it in the same call: it pushes, opens the PR with the changelog entry as its body, waits for the PR's CI (up to 30 minutes), merges in the playbook's style, tags the PR's merge commit and records the release. Each step first asks GitHub whether it is already done, so re-running `flow release` resumes after a red check, a long CI run, or a PR you merged yourself. Set `publish = manual` under `## release` to keep the agent running these steps; GitLab and self-hosted forges work as before.
- **`release-done` is no longer part of what the agent is told.** `flow release` (GitHub) or `flow finish` (manual publishing) records the release. `/flow release-done` stays as your manual override.
- **Fewer plan rounds for obvious work.** The plan stage confirmed a direction in chat before writing the plan, even with nothing to clarify. The agent now does that only when there are open questions or more than one sound approach.

### Added
- **After-merge checks (gh#210).** A `flow-check` block under `## release` runs from the main checkout when `flow finish` closes the feature, before anything is removed. A post-merge build or deploy check is now proven by the gate instead of listed as an open item you wave through. A red check stops finish and removes nothing.
- **`flow abort --purge` cleans up a dropped feature.** After approval, `flow abort` keeps the worktree, branch and state, and removing them was left to you with hand-typed git commands. `flow abort <slug> --purge` asks **Purge?**, lists what would be lost (commits not on main, uncommitted files, the plan), and on your answer removes the worktree, the local branch and the feature folder. It never deletes anything on origin.
- **`flow check` says when the branch fell behind (gh#209).** It reports how many commits behind the default branch the feature is and which files a rebase would conflict in, so a conflict is found during implement and not inside `flow verify`'s rebase.
- **Every gate names a stale session build (gh#218).** A session running an older dev-flow than the installed one heard about it only from `start` and `status`. Every gate result now carries the warning for the agent.

### Fixed
- **`yolo = until-release` holds against a replayed `--confirmed` (gh#219).** `flow release --yolo --confirmed` published on a yolo given earlier even with `yolo = until-release`, as long as the gate had never asked. Where a question must be put (a held yolo, or a stale build), a `--confirmed` given before the gate asked no longer counts: the gate asks Release? first.
- **A stale build is no longer recorded as your choice when nobody asked (gh#217).** Under a standing yolo the release went ahead on an older build and the result said "by operator choice". The gate now asks update-or-proceed first, and the record says you were asked.
- **Reading tags is allowed before release (gh#221).** `git tag --sort=-creatordate` was blocked as tagging, so an agent working out the next version ran the query in another clone where the guard couldn't see it. The guard now blocks only calls that create a tag (a tag name, or `-a`/`-s`/`-m`/`-f`), and the refusal says that reads are allowed.
- **A reflection worker that dies no longer leaves finish with an empty result (gh#216).** If the closing reflection worker failed before it started, `flow finish --confirmed` returned nothing, and the session stayed marked as "a worker is already running". Finish now reports the failure, removes nothing, and can be re-run.

## [0.91.1] - 2026-11-11

**A revised plan reads as one clean plan, without the dropped options from earlier rounds.**

### Changed
- **A revised plan reads as one clean plan.** When you ask for changes at the plan stage, the agent now rewrites plan.md into the current plan instead of appending each round. Dropped options, requirements and mockups are removed, and nothing is marked "v2" or "previously". A changed screen is re-rendered over its old files, and a dropped one's html and screenshots are deleted. The mockup gate's errors now say a dropped render can be deleted. Before, they only said to embed it, which pushed old screenshots back into the plan.

## [0.91.0] - 2026-11-11

**Fewer needless questions: the agent turns `--ui` on itself, takes a dev port from a flow already past review, and waits for CI instead of ending its turn.**

### Changed
- **`--ui` no longer needs your OK; turning it off does.** `--ui` only adds a check (rendered mockups at the plan gate), so the agent now passes it by itself whenever screens change, at start or later at plan. Before, a UI feature started without it had to stop and ask, and a "proceed" you had already given didn't count because it came before the question. Removing the mockup gate is now the step that needs you: `flow start <slug> --no-ui --confirmed` at plan, and aborting a ui feature at plan (which a restart without `--ui` would otherwise use to drop the gate) asks too.
- **A dev port held by a flow past its review is taken without asking.** `flow verify` asked *Dev port?* (replace or wait) even when the flow holding the port was at pre-release or release, so its deploy had already been verified and nobody was looking at it. It now replaces that deploy and says so in the result. It still asks when the holder is in implement or is re-asking Verified?.
- **The release stage waits for CI instead of ending the turn.** The release reference now says to keep watching CI inside the turn, never to end it with "I'll keep watching" (nothing wakes the agent after the turn ends), and to re-trigger runs stuck in `queued` for about 15 minutes instead of waiting on them.

## [0.90.1] - 2026-11-11

**Docs only: a shorter README and readable docs pages.**

### Changed
- **Shorter, friendlier docs.** The README is half its old length and covers the essentials. `docs/gates.md` is now an overview plus one short section per gate instead of one giant table. The other docs are tightened, issue numbers have moved out of them, and reflections have their own page (`docs/reflections.md`). The README's doc links now point to GitHub, so they render on npm and pi.dev instead of opening raw markdown.

## [0.90.0] - 2026-11-10

**Operator answers are checked everywhere they are given, docs flows stop being asked for impossible checks, and stage workers get the project's setup.**

### Added
- **Playbook setup for stage workers (gh#201).** A `flow-worker` block under `## global` in `project.md` holds the setup lines a stage worker needs before it can run your checks, for example exporting a test password read from a gitignored file. `flow_stage` copies those lines into every worker brief, so the driver no longer has to remember them. A review worker that still couldn't run a check now has to name it under `checks not run:` instead of returning a quiet PASS.

### Fixed
- **`--replace` and `--port=<n>` need your answer too (gh#203).** When another flow holds the dev port, `flow verify` asks *Dev port?* and takes `--replace` or `--port=<n>` as the answer. Unlike `--confirmed`, those two were accepted without any message from you, and the deploy record then said the replacement was "the operator's answer". They now bind the same way: a re-run carrying either one is refused until you have sent a message since the question.
- **A docs flow is no longer asked to tick checks it cannot run, and an open checklist says which items are open (gh#207).** A `--docs` flow skips build, deploy and health at implement, but the `## implement` checklist items (container tests, click-throughs) still counted as open. The stage line showed `tier-2 3 open` with no way to find them, since "tier-2" appears nowhere in `project.md`. On a docs flow, implement items now stand down unless you tag one `(docs)`. Wherever the count shows up (the verify and release refusals, the next-step hint, the stage guidance), it now lists the open items by their text and the `## <stage>` section that holds them.
- **`flow reflect done <n>` no longer closes the wrong item in a batch (gh#197).** The numbers counted only the open items, so after the first `done` every later number pointed one row further down than the list you were reading, and each closing note landed on the wrong item. Numbers are now row numbers that stay put when an item is checked off, so a batch of `done` calls read off one `list` closes exactly the rows it named. A number that points at a row already checked off is refused and names that row's note, and the confirmation line repeats the note and what fixed it. `move` and `tidy` still renumber, and they now say so.
- **Finish no longer skips the after-merge checklist (gh#205).** Items under `## release` in the playbook (for example a build and deploy check run from the default branch after the merge) were named only by `flow release-done`. An unversioned flow, or any flow that let `flow finish` record the release itself, did the recording and the cleanup in one call. The items were never shown while the worktree still stood. Now, when finish records the release and release-stage items are open, it stops before removing anything, lists them, and asks Finish?. The Finish? question also names the items its answer closes.
- **The deploy record names the stack it touched (gh#204).** The `dev ran (…)` line printed the playbook command as written, `$DEV_FLOW_SUFFIX` and all. On the default port that variable is empty, which is the difference between a private stack and the machine's one shared stack, and after a failed deploy the only way to find out which one was hit was to read dev-flow's source. The `dev ran` and `dev deploy FAILED` lines now add what the command resolved to: the `DEV_FLOW_*` values it reads and the compose project it lands on.
- **An operator-granted refusal says when a grant counts (gh#206).** A `flow start --docs` (or `--patch`, `--ui`) without `--confirmed` is refused, and since gh#190 an immediate `--confirmed` re-run is refused too, because only a message sent after the refusal counts. The agent used to learn that by burning a second call, then had to ask you to repeat a permission you had already given. The refusal now says so up front, and the playbook tells the agent to pass `--confirmed` on the first call when your request already grants the mode.

## [0.89.0] - 2026-11-09

**The release call is made with Verified?, and Release? answers itself when nothing but the release prep changed.**

- The versioned-or-unreleased call is now made with Verified? instead of at Release? (gh#198). On a versioned project the Verified? question also asks "a patch, minor or major release, or merge unreleased?", and `flow verify --confirmed --version=patch|minor|major` (or an exact version) / `--no-version` records the answer, so pre-release prepares the right bump (or the Unreleased line) the first time. A playbook can make the call for every flow with `version = versioned | unversioned`. A patch/minor/major call is counted from the newest tag at release time, so when another flow ships the number first the gate names the next one instead of looping between "already tagged" and "not the chosen version". The release gate refuses a bump that doesn't match the call, an exact version another flow already took (with a request to ask the operator again), and a bump on a flow that merges unreleased.
- Release? now answers itself by default (`ask = on-change` in `## release`) when the call is on record and nothing but release prep landed after Verified?. It still asks, and says why, when code changed after Verified?, no call is recorded, the session build is stale, `yolo = until-release` is set, or a playbook-made versioned call turns out to be a major bump. Set `ask = always` to have Release? asked on every flow, as before.

## [0.88.0] - 2026-11-09

**Recording a release waits for its CI, review fixes can be re-verified, and `--confirmed` needs your actual word.**

### Fixed
- **A feature folder that lost its state file is no longer a dead end (gh#178).** If `.dev-flow/<slug>/` survived without `state.json` and had no `plan/`, the two commands sent you in a circle. `flow start` said "already exists, flow use it", and `flow use` said "no unfinished feature". Both now say the folder is a ghost and list what's in it. `flow start <slug> --confirmed` adopts it and keeps its files. A leftover `worktree/` is the one exception: a new start would collide with it, so `flow start` refuses and names the cleanup to run first.
- **`--confirmed` needs an actual operator message (gh#190).** `--confirmed` means "the operator answered in chat", but nothing checked that, so the agent could grant an operator-only option to itself. Two sessions showed it. In one, a `flow start --ui` refusal came straight back with `--confirmed`. In the other, a plain `flow start` was switched to `--ui --confirmed` without asking. The flow tool now counts your messages in the session and refuses two things. First, a `--confirmed` re-run of a gate that asked for your word, when you haven't sent a message since it asked. Second, turning on `--ui`, `--patch` or `--docs` for a feature this session started, when you haven't sent a message since the start. It doesn't judge what you said: one message after the question is enough. The refusal counts as friction for the closing reflection.
- **Review fixes can be verified before release (gh#187).** The pre-release review often turns up fixes that change behaviour, but `flow verify` refused at pre-release. Those fixes shipped under a Verified? you had given over the earlier build, and nothing could re-ask it. At pre-release, `flow verify` now redeploys the current tree and asks Verified? again. Your answer moves the verdict to that tree, and the flow stays in pre-release. A yolo given earlier doesn't answer this question, because it was given before the fixes existed.
- **The "commits after Verified?" warning no longer counts the release-prep commit.** The version bump and changelog entry always land after Verified?, so the warning fired on every versioned release. That made a real unverified fix look the same as routine release prep. The warning now leaves out a commit that touches the version file, or that touches only the version file and changelog. That includes bump commits that also rewrite an image tag elsewhere. The warning still names those commits, as "release prep … not counted". The same rule decides whether the closing reflection treats a post-Verified? commit as friction.
- **Recording a release waits for the publish CI instead of failing on it (gh#179).** The tag push is what starts the CI that publishes the artifact, so the artifact check in `flow release-done` (and in `flow finish`, which runs the same proofs) used to fail right after the tag with "not found". The agent then had to watch the CI run by hand and re-run the gate. On GitHub, a missing artifact now makes the gate look for the CI runs that the tag started. If one is still running, the gate waits for it, up to 15 minutes plus a minute's grace for a registry that lags the run, and then checks again. If a run failed, the refusal names it with its URL. If the run is still going when the wait ends, the refusal points at it. If the tag started no run at all, the gate says so after a minute. Without GitHub, or without `gh`, the check behaves as before.

## [0.87.0] - 2026-11-09

**Fewer false alarms, more reflections where they matter, and a way to drop a roadmap item.**

### Fixed
- **The "don't ask the operator to type commands" note stops firing on plain reports.** After a final reply, dev-flow checks whether the agent handed you a flow command to type and, if so, adds a hidden correction. In recent sessions every one of these corrections was wrong. The agent was only reporting what it had run, for example "`bun run build`, `docker compose up -d --no-deps`" or "`flow check`: PASS". Three things caused it: any `--flag` counted as a dev-flow flag, words inside inline code such as `bun run` counted as instructions to you, and stage workers hosted by pi-web were not recognised as workers. Now only dev-flow's own gate flags count, the check reads only the words outside code, each clause is judged separately, reflection report rows are skipped, and pi-web workers are excluded.
- **The closing reflection now runs on flows that had real friction.** Finish skips the reflection when a flow went smoothly, but it judged that too narrowly. A refusal made before `flow start` was dropped, because no feature existed yet to count it against. Code changes committed after you answered Verified? also didn't count. Both now count: the pre-start refusal goes to the feature that `start` creates, and a post-Verified? commit that touches more than the version bump and changelog counts when you answer Release?.

### Added
- **`flow roadmap drop <n>`** (alias `remove`) deletes an open roadmap item and its brief. Before this, the only way to remove an idea you no longer wanted was `done`, which recorded it as shipped.

## [0.86.3] - 2026-11-09

**dev-flow talks to you in outcomes, not internals.**

### Changed
- **Chat reports are shorter and plainer.** Messages to you often walked through module names, function names and code paths you didn't need. The always-on rules now tell the agent to lead with what changed or is wrong and why it matters, in a few plain lines, and to name a file or function only when you have to act on it. The plan direction, Verified?, Release? and finish findings each got the same nudge. The full technical detail is still in plan.md, the commits and the diff, and the agent gives it in full when you ask.

## [0.86.2] - 2026-11-09

**Stale stage chips in pi-web clear themselves after a dropped connection.**

### Fixed
- **pi-web no longer piles up old stage chips beside the current one.** dev-flow's chip in pi-web is labelled with the stage, so each stage change removes the old chip and adds a new one. If the browser's connection was down at that moment (a phone in the background, say), it missed the removal, and pi-web does not re-sync chips on reconnect, so one stale chip was left per missed stage change. Every repaint now re-sends the removal for the last few chips the session showed, so a missed one disappears at the next turn.

## [0.86.1] - 2026-11-08

**A reply that stops mid-thought resumes on its own instead of stalling the flow.**

### Fixed
- **A reply that stops mid-thought no longer stalls a flow.** Some providers end a reply inside the model's reasoning with a normal "stop": no answer, no tool call. pi took that as a finished turn and went idle, so the flow sat mid-stage until you typed "continue". With a flow bound, dev-flow now shows a one-line note and asks pi for one more request. It does this once in a row: a second hollow stop is reported instead of retried, so a broken model cannot loop. Errors, aborts and stage workers (which have their own nudges) are left alone.

## [0.86.0] - 2026-11-08

**Gate results show you facts and the one question waiting on you, never a command to type, and the stage line is written by the gate.**

### Changed
- **Gate results are split between you and the agent.** Every `flow` tool row now shows a header (`✅ Verification · dark-mode`, `❌ … refused`, `💬` when it waits on you), the stage line, the facts, and the question to answer in chat. The agent's instructions ("ask Verified? and run flow verify --confirmed") stay in the model's copy and appear dimmed only when you expand the row. The test suite checks every gate it drives: no operator view names a flow command.
- **The gate writes the stage line.** It is built from state (mode, ui, plan and mockups, commits ahead and uncommitted, checks, tier-2, version, merge style, `branch@sha`, what is waiting on you), so reports open with the same line every time instead of one the model rebuilt from memory.
- **An answer that asks you to type a flow command gets corrected.** The next run carries a hidden note telling the agent to ask the checkpoint word and run the gate itself.
- **`flow status` is one readable row per feature**, and its hints read as things to say ("say “check the playbook”") instead of commands.
- **`flow start` asks every grant in one question**: mode, `--ui` and the merge policy, with one re-run.
- **`flow finish` records the release itself** when it was published but `release-done` never ran — that gate asks nothing, so it was a round trip with no decision in it.
- **A flow with no friction skips the closing reflection worker.** Friction is a gate refusal or a guard block on the feature; `--note` still runs it. `reflect = always` under `## release` keeps the old behavior.
- **The stage context is sent in full only when it changed** (or after a compaction); an unchanged run gets one line instead of the ~200-word note.
- **The skill is shorter.** The always-on core drops from ~4,500 to ~2,700 characters and the stage files are short rule lists; the reasons live in `docs/gates.md`.
- `extensions/dev-flow.ts` is the pi wiring only (~840 lines); the runtime moved to `src/runtime/`.

## [0.85.1] - 2026-11-08

**dev-flow's bash timeout says so when it kills a command, and a command's own `timeout N` sets the cap.**

### Fixed
- **A command's own `timeout N` sets its cap.** `timeout 600 bun test` used to get the 120s default class, because `timeout` was read as the command, so dev-flow would kill a long test run at two minutes even though the agent had asked for ten. A `timeout`/`gtimeout` wrapper now gives N + 15s, so the shell's own timer fires first. Option forms such as `-k 5` and `-s KILL` and `s`/`m`/`h` suffixes are understood, and an unreadable N falls back to the wrapped command's class.
- **dev-flow loads outside pi on pi 1.5.0.** The extension imported TypeBox's `Type` from `@earendil-works/pi-ai`, which the published 1.5.0 package no longer exports; only pi's own loader still provided it. It now imports from `typebox`, which is declared as a peer dependency, and the tests run against pi 1.5.0, the version pi-web runs.

### Changed
- **dev-flow's silent bash timeout says so when it kills a command.** The timeout dev-flow arms on a call that states none never appears in the transcript or pi-web's tool card, so since 0.73.0 it looked as if no timeout was being set. It was: an end-to-end run under pi 1.5.0 killed a 60s command at 30s. Now a kill by that default appends `[dev-flow] stopped at <N>s: dev-flow's default for <class> commands…` to the result, and the always-on ground rules tell the agent the default exists and how to ask for longer. A new end-to-end test drives a real pi session to prove the kill happens.

## [0.85.0] - 2026-11-08

**`flow verify` deploys for review without a dialog, catches up with main first, and asks before taking another flow's dev port.**

### Fixed
- **The agent's `flow` call never opens a dialog** (fixes #181). In pi-web a bare `flow verify` deployed, then sat in a Yes/No dialog inside the tool call: once for 87 minutes, during which nobody could talk to the agent. Another time the operator clicked Yes, the result did not say so, and the agent reported that the stage had advanced on its own. Now every gate the agent calls answers with `NEEDS-OPERATOR <Question?>` and the agent asks in chat. A `/flow` command you type still asks in a dialog, and its answer is labelled `(confirmed in dialog)`.
- **`flow verify` reviews the tree that ships.** A branch 18 commits behind main was deployed for review, without the two releases that had just shipped, and verified that way. Now `flow verify` fetches and rebases a branch that is behind before it deploys. A conflict aborts the rebase and leaves the branch as it was. `flow verify --confirmed` refuses when main moved since the review deploy.
- **The post-Verified? warning at `flow release` lists only the branch's own commits** (fixes #180). Commits merged in from main are a count (`+N merged in from main, not listed`).

### Added
- **The bare `flow verify` is the review deploy.** It runs checks, build, `dev` and the health probe, then returns `deployed for review` with the question to ask. `flow verify --confirmed` records the answer.
- **Parallel flows no longer overwrite each other's dev deploy silently.** `flow verify` records who deployed on which port, and `flow status` shows it. When the port belongs to another live flow, verify asks first, with the free RAM and disk against the playbook's `instanceMem`/`instanceDisk`. The options are: run alongside on the next free port (`--port=<n>`), replace (`--replace`), or wait. New `## implement` keys: `port`, `parallelDev`, `instanceMem`, `instanceDisk`, `devDown` (run by `flow finish` for a side-port instance) and `servedBuild`. `dev`, `health` and `servedBuild` get `$DEV_FLOW_PORT`, `$DEV_FLOW_INSTANCE` and `$DEV_FLOW_SUFFIX`.
- **`servedBuild`** proves the deployed app serves the worktree's HEAD. Verify refuses when it doesn't.

## [0.84.0] - 2026-11-05

**A yolo given early no longer ships commits nobody saw, and per-machine ignored files are writable without a flow.**

### Fixed
- **A yolo given early no longer ships commits nobody saw** (fixes #176). In this case a yolo at plan pre-answered Release?, and a fix that landed after Verified? shipped with only an after-the-fact warning. Now a standing yolo does not answer Release? while non-prep commits sit after Verified?: the gate asks Release? and names those commits. `--confirmed` (the operator's own answer, including a yolo said at Release?) still passes.
- **An unbound session can write a path git ignores** (fixes #175). This covers a per-machine file such as a local secrets note listed in `.git/info/exclude`. Before this, the guard refused it, so agents wrote it from bash instead. Tracked and untracked-unignored paths are still refused, and the refusal now names the `.git/info/exclude` route.

### Added
- **`yolo = until-release`** in a playbook's `## release` block. In that project a yolo given at an earlier checkpoint never answers Release?, for repos whose rules want the release word given after the commits exist. A junk value warns and keeps the default, `all`.

## [0.83.1] - 2026-11-05

**A worker whose model is down is reported as down, not nudged as a stall.**

### Fixed
- **A worker whose model is failing is reported as such, not nudged as a stall** (fixes #173). A review worker's turns all ended in `stopReason: "error"` ("Request timed out.", after pi's own retries). `flow_stage` spent both nudges on it, which only bought two more retry storms, and then printed `ended without REPORT after 2 nudge(s)` with empty last words. The driver read that as a stall, re-briefed the slice and lost the review. Now when the newest turn ended in a model error, the worker stops at once: no nudges, no salvage prompt. The result says `model failed: stopReason=error "<message>" (N consecutive error turn(s)) — not a stall` and tells the driver to take the work inline or retry later. The pi-web Agents row records the same error.

## [0.83.0] - 2026-11-05

**`flow finish` reflects before it cleans up, so a session's review can no longer be lost.**

### Fixed
- **`flow finish` runs the closing reflection itself, before it removes anything.** Before this, the reflection was a step the agent had to remember. `release-done` said "ask Finish? and run flow finish" without mentioning it, and the only reminder was a note inside the Finish? dialog. An agent that skipped it called `flow_stage reflect` after finish, which refused because the session was already unbound, and the session's review was lost. Now, while no reflection is recorded for the flow, the first `flow finish` runs the reflect worker while the worktree, `.dev-flow/<slug>/` and the binding still exist. It then stops for the operator's fold/drop, or for Finish? when nothing was found, and the re-run with `--confirmed` cleans up. If the worker fails, nothing is removed. `--no-reflect --confirmed` skips the reflection, but only on the operator's explicit word; yolo never skips it. `--note=` passes the operator's friction notes to the worker.

## [0.82.1] - 2026-11-05

**pi-web shows one dev-flow chip per session again.**

### Fixed
- **A stage change no longer leaves the previous stage's chip behind in pi-web.** The chip's label is its widget key, and the "previous key" to clear on repaint was one slot for the whole server process; when another session (a chat, a worker) repainted in between, the next repaint cleared that session's key instead, so e.g. `🔨telegram-settings` stayed beside `🚀telegram-settings`. The previous key is now kept per session (and survives `/reload`); a session's slot is dropped at shutdown.

## [0.82.0] - 2026-11-05

**A feature split off mid-flow is parked in the roadmap with its notes, and a hand-made feature dir can be adopted instead of deleted.**

### Fixed
- **A feature split off mid-flow no longer ends up as an unpickable ghost.** An agent asked for "a separate flow" wrote `.dev-flow/<new>/plan/` by hand; the next session's `flow start` said it already existed, `flow use` found no state, and doctor offered to delete it. A bound session can no longer write another feature's dir or a hand-made `<x>/plan/` (the refusal names the roadmap route); `flow start <slug> --confirmed` adopts an existing ghost and keeps its plan files; `flow use` on a ghost points there.

### Added
- **Roadmap spin-offs carry a brief.** `flow roadmap add "<title>" --slug=<slug> --brief=<notes>` (or `--brief-file=<path>`) adds and stamps the item in one call, records `— split from <bound slug>`, and keeps the notes under it as quoted lines. `flow start <slug>` seeds `plan/plan.md` with the item and brief. Tidy removes a done item's brief with it.

## [0.81.0] - 2026-11-04

**Temp-dir fixtures stay outside the repo for git; a UI flag can be added at plan; compaction keeps the real stage.**

### Fixed
- **Tests that make temp dirs no longer find the enclosing repo under dev-flow.** Since 0.79.0 a bound feature's commands run with `TMPDIR` in `.dev-flow/<slug>/tmp/`, inside the checkout, so git walked up out of a test's `mkdtemp` fixture and answered with the project's repo; a suite asserting "no repository here" failed only under the gates. That dir is now also the commands' `GIT_CEILING_DIRECTORIES` (an inherited list is kept).
- **The "this session runs an older dev-flow" warning named the versions backwards** in projects that install dev-flow: after an in-place update it said the session ran the new build and the install shipped the old one. The loaded version is now the one read at load, and the shipped one is read fresh.
- **A flow-aware compaction can no longer carry a stale stage forward.** Its summary ends with a block written from `state.json` (stage, approvals, checks, next) that says it outranks the prose above it; one pre-release summary had still said "implement, next: flow verify".
- **An implement worker sharing a dirty worktree is told the uncommitted paths are the driver's**: commit only its own paths by name, never `git add -A` / `commit -a`.

### Added
- `flow start <slug> --ui --confirmed` on the plan-stage feature this session drives switches the mockup gate on instead of refusing with "already exists". Past plan it refuses, and a plain re-start names `flow use`.
- The approve gate refuses a mockup that links another feature's worktree (href, src or `@import`); at plan, link the main checkout's stylesheet.

## [0.80.0] - 2026-11-03

**A reflection that runs out of time still hands back its findings; release-only flows pass verify.**

### Fixed
- **A reflection cut at its budget no longer loses its findings.** `flow_stage` workers are steered at 75% of their budget to wrap up and write the REPORT (the gh#142 grace, lost in the 0.73 slim-down, is back for every op). A worker still cut at the budget gets one tool-less prompt for its REPORT, and the result comes back marked partial instead of "aborted".
- **The reflect worker reads instead of digging.** Before it starts, the tool writes a line-tagged digest of the driver and every worker transcript into `.dev-flow/<slug>/tmp/reflect/`: operator messages, flow calls and answers, tool errors, NEEDS-OPERATOR, repeated commands. A 2.5 MB driver transcript digests to about 25 KB. The upstream issue list (all states) is prefetched into the brief, the brief states the budget, and the worker is told it reviews the session, not the product.
- **Release refuses leftover merge-conflict markers** (#164). A `<<<<<<<` / `|||||||` / `>>>>>>>` line the branch adds is named with `file:line`; `--no-marker-check` is the operator's escape.
- **A review worker on a `--docs` / `--patch` flow is no longer sent after a missing plan.md** (#167). The brief says the flow has no plan file and to judge the work against the task.
- **`--docs --no-version` no longer owes a changelog line** (#163), and the pre-release hint for a docs flow says unversioned is the usual path instead of "bump version" (#166).

### Added
- `flow reflect done <n> ["<what>"]` checks a fixed item off, so doctor stops re-reporting it (#165).
- `- [ ] (versioned) item` in the playbook: a checklist item that only applies when the flow ships a version. It stands down on `--no-version`, so release-done stops listing tag/image proofs an unversioned flow can never satisfy (#166).
- **Release-only flows** (#161): on a versioned project, `flow verify` accepts an empty branch when the default branch has unreleased commits since the newest version tag. The version bump is the pre-release commit, as the playbook says, and the release gate does not count it as a post-verify change. With nothing unreleased, verify says there is nothing to release.
- `flow release` names commits made after the operator's Verified? (verify now stamps the HEAD it was given over). It warns and never refuses (#162).

## [0.79.0] - 2026-11-03

**Scratch files live in the feature folder and go away at finish.**

### Changed
- **Scratch files now go in the feature folder, not `/tmp`.** A bound session's bash calls, and every project command a gate runs (`flow test`, checks, build, dev, seed, health), now run with `TMPDIR` set to `.dev-flow/<slug>/tmp/`. Throwaway scripts, `mktemp` output and test fixtures created with `os.tmpdir()` (the smoke suite alone makes about 40 per run) land there instead of piling up in the OS temp dir. `flow finish` removes the folder with the feature, and `flow abort` drops it when it unbinds. The prefix goes on after the guards have judged the command, so no guard ever sees it. Unbound sessions are unchanged.

## [0.78.0] - 2026-11-03

**`flow init` asks better questions and writes your answers itself.**

### Fixed
- npm drafts wrote `build = npm build` / `run = npm dev`, which npm rejects with "Unknown command". Scripts now run as `npm run <script>` (only `test`/`start` keep the shorthand), and bun's test is `bun run test`, because `bun test` is bun's own runner, not your script.
- The draft no longer invents `versionFile = package.json` when no version file exists (doctor flagged it on day one).
- The "app runs locally; visual pass" checklist item is now `(ui)`-only, so libraries and CLIs aren't asked about screens.
- With a UI, the draft dialog no longer appears before the setup questions are shown.
- With husky or lefthook setting `core.hooksPath`, init no longer installs a hook git never runs. It prints the lines to add to the manager's hook instead.

### Added
- `flow init --answers key=value …` / `--answers-file <path>` apply setup answers as targeted edits (merge, forge, version, artifact, preflight, commands, `check.<name>` blocks). They preview the summary and a diff, and write only with `--confirmed`. `--write-file <path>` writes a whole file. `--track` commits the playbook. Every write prints its diff.
- Setup questions carry `detected:` / `accept:` / `why:` lines. The interactive first init accepts every detected value in one dialog, then offers the commit.
- Detection reads:
  - lint/typecheck/format scripts (and clippy, `go vet`, ruff/mypy) → `flow-check` blocks
  - Makefile/justfile/Taskfile targets
  - CI workflow commands and publish steps → a suggested `artifact` check
  - Dockerfile/compose → suggested `preflight`/`dev`
  - `.env`/`secrets/` on disk → drafted `protect`/`forbid` guard rules
  - existing tags → `versionTag`
  - the changelog file, monorepo workspaces, and CLAUDE.md/AGENTS.md/CONTRIBUTING.md
- The summary shown in the init dialog lists safety rules, and says when no version file is set.
- `docs/playbook.md` opens with a Quickstart and four typical playbooks.

## [0.77.3] - 2026-11-03

### Changed
- pi-web's footer chip is packed to fit its fixed width (longer labels were clipped with `…`): unbound reads `💬 N open` instead of `💬 N flows open`; bound puts every glyph first with no spaces, then the slug — `🔨⚡⚠️my-feature` instead of `🔨 my-feature ⚡` — so a clip only ever cuts the slug's tail, never the stage or markers (hover shows it whole). The terminal footer is unchanged.

## [0.77.2] - 2026-11-03

### Changed
- In pi-web the flow list now lives in the footer itself: the `💬 N flows open` (or bound `<glyph> <slug>`) footer is the clickable chip that expands to the per-flow list, instead of a separate `dev-flow` chip beside it. The panel lists only the flows other than the bound one (that one is the chip's label); alone, it reads `no other flows open`. With nothing open it reads `💬 no flows` and has nothing to expand. The terminal footer is unchanged.

## [0.77.1] - 2026-11-03

### Changed
- The implement stage spells out when to hand a slice to a `flow_stage` worker and when to stay inline: delegate a slice that is in the plan, provable by `flow check`, needs no operator input and is big enough (≈4+ files or heavy reading) to crowd the driver's context; keep small fixes, mid-debug work, operator-judged work, exploration and final integration inline. Plus how to run workers (one slice at a time, read each diff, review before Verified?). Still advisory: no gate asks who wrote a commit.

## [0.77.0] - 2026-11-03

**The finish reflection is done by a separate reviewer, and plugin feedback goes upstream.** The driving agent used to review its own session inline (biased, and blind to its workers' transcripts), wrote findings straight into the project's `reflections.md` — dev-flow complaints included — and reminded the operator about open reflections on every turn.

### Added
- `flow_stage` op `reflect`: a fresh read-only pi session reviews the driver's transcript and every `flow_stage` worker transcript (found by their `parentSession` header), re-checks the open items, dedupes against them and the upstream issues, and returns numbered findings — each **docs** / **code** / **plugin** with a **fold** or **drop** recommendation. It runs in the main checkout at any stage; finish is its standard moment. A reported run is recorded on the flow, and a finish question without one says so (advisory, never a block).
- At finish the operator decides fold or drop per finding: fold docs → `## playbook` (docs flow), fold code → `## code` (patch flow), fold plugin → a GitHub issue on the dev-flow repo; drop records nothing.
- `flow reflect --code "<note>"` and a `## code` section for fixes that touch project code.
- Timed nudges: *fix the open reflections now?* fires when an item recurred this session, is ≥ 14 days old, ≥ 3 playbook items wait (one docs flow), or a code item waits between flows; *tidy* fires at ≥ 5 closed, closed ≥ open (≥ 3), or a closed item ≥ 30 days old.

### Changed
- `flow reflect --plugin` never writes `reflections.md`: it prints the upstream recipe (search, then `gh issue create` with the `— reflection from` tail the fold matches). A plugin-shaped note without a flag does the same. In the dev-flow repo itself plugin is code and files under `## code`. `--both` is gone; `reflect move` takes `--playbook|--code`.
- Existing `## plugin` rows are kept verbatim, never added to, and flagged by `flow doctor` and `reflect list` to be filed upstream (or moved to `## code` in the dev-flow repo).
- Open-reflection reminders left the per-turn stage context of a feature in progress; they surface at the release stage, at finish, in an unbound session, and in `flow status` / `flow doctor`.

## [0.76.1] - 2026-11-03

**pi-web workers read Running while they run.** Since 0.75.0 a `flow_stage` worker's Agents-menu row read *Interrupted* for its whole run, and its label repeated the slug.

### Fixed
- While a `flow_stage` worker runs, its pi-web Agents row now reads running. pi-web shows a persisted `running` as interrupted unless it can confirm the run is alive in-process, so the worker now registers itself in pi-web's live run map for the run and leaves it only after its result entry is written. Plain pi is unchanged. Stop/steer from the Agents menu still answer "not running"; the driving session's Stop aborts the worker.
- Worker labels read `<glyph> <slug> <what>`: a `label` that repeats the slug is trimmed (`🔍 flow-list-widget · flow-list-widget review` → `🔍 flow-list-widget review`), and with no label the op names the run.

## [0.76.0] - 2026-11-03

**The status bar now lists the flows.** In pi-web the footer was text — nothing to click, and no way to see what was in flight without asking the agent.

### Added
- In pi-web, dev-flow carries a collapsible flow-list widget beside the footer: a `dev-flow` chip in the status shelf whose panel shows one line per unfinished flow — `→` marks the session's bound flow, the stage word is spelled out, footer markers (`⚡ 📚 🎱 💬`) and `⚠️` on failing checks read exactly as in the footer. It repaints at session start, at every run start and after every gate, and hides while nothing is open. The terminal keeps the footer as its only surface.

## [0.75.0] - 2026-11-03

**`flow_stage` workers are now visible in pi-web.** A delegated worker used to be a session pi-web never mentioned — the operator watched the driving session go quiet.

### Added
- `flow_stage` workers register themselves as pi-web subagents: the worker's session file carries the `pi-web:subagent` meta where pi-web's scanner looks for it (first data entry) and a terminal result when the run ends, so the worker appears in the session's Agents menu under profile `flow-implement` / `flow-review` — ✓ with its REPORT, ✗ failed, or interrupted. The row settles when the run ends; while it runs pi-web displays it as interrupted, because only pi-web's own sessions can prove liveness. Plain pi is unchanged, and a stamp that cannot write never breaks a worker.

## [0.74.0] - 2026-11-03

**Audit: gaps closed, dead code out.** A full read of the extension, core and playbook parser after 0.73.0's reset.

### Fixed
- `flow approve --yolo` and `flow release --no-version` now take effect only after the operator answers the checkpoint. Before, a refused or headless call still saved yolo/no-version, so it applied to the next gate.
- A session opened inside a feature worktree now drives the main checkout's flow. Before, `flow` gates, the footer, the context injection, compaction and claims read the worktree's own `.dev-flow/`; only the guards resolved the main checkout.
- `flow health` now runs a `flow-check health` block (it used to require `health =`). The health probe inside `flow check` now seeds first and retries within `healthWait`, the same probe verify runs.
- A `health =` key plus a `flow-check health` block no longer produce two `health` checks.
- The drafted mockup checklist item is now `(ui)`-only, so non-UI features no longer have to confirm it.
- Aborting a plan-stage feature that has a written plan now needs the operator's word (`--confirmed`, or a dialog).

### Removed
- The unreachable `done` stage. `flow finish` deletes the state, so nothing ever wrote it.
- Legacy compatibility:
  - the `project.json` refusal and doctor finding;
  - the `.current` cleanup;
  - the `github` / `release.github` alias for `releases`;
  - `release.*` keys under `## global` (use `## release` / `## pre-release`);
  - inline `(plugin)` markers in flat `reflections.md` files;
  - release-done re-reading the manifest for flows approved before the release gate recorded their version.
- Re-running `flow init` on an existing playbook no longer offers to regenerate it. It always refused for a hand-edited file anyway, and now it prints the doctor's findings.
- An edit-tool write in a worktree no longer wipes recorded checks on the spot. The worktree fingerprint at verify/release is the single staleness check, and it already catches bash edits.
- An auto-compaction no longer queues a `reflections.md` item.

### Changed
- Repeated git, forge and registry probes now go through shared helpers.
- `flow help` is shorter.
- The checkout guard sees a branch behind leading flags (`git checkout -f feat/x`) and ignores paths after `--`.

## [0.73.0] - 2026-11-03

**Back to a simple worktree flow.** 0.67–0.72 grew a worker system (about 1.9k source lines) on top of a flow that was meant to be simple. A real session (`audit-hardening`: 6 h of implement across 9 workers and 4 verify rounds, then a release the flow could not close) showed that machinery costing more than it saved. This release starts again from 0.66.0, keeps the fixes from that range that are not about workers, and adds one small optional worker.

### Removed
- `flow_stage` ops `run`, `verify` and `reflect`, as they were: the verify PASS stamp and its tree/HEAD/plan fingerprints, the delegation ledger and **required delegation** (verify no longer asks who wrote a commit; the driver may edit its worktree again), worker lineage/family listing, the live card, footer beat, grace steer, budget clamp and tree snapshots, `stage-sessions/` transcripts.log, and `docs/stage-agent.md`.

### Added
- **`flow_stage` (optional, slim).** `op: "implement"` (stage implement): a fresh pi session in the worktree with read/bash/edit/write edits and commits one slice. `op: "review"` (implement or pre-release): a fresh read-only reviewer returns findings and `verdict: PASS|FAIL`. This verdict is **advice, no gate depends on it**. The tool briefs the facts itself (absolute plan path in the main checkout, commits so far, uncommitted paths, project checks), so `note` is just the slice. A worker whose turn ends in prose is nudged to continue (up to twice), and an implement run ends with `flow check` plus the new commits. One wall-clock budget (default 60/30 min).
- **`release.preflight = <cmd>`**: `flow release` runs it in the worktree before anything ships (e.g. `docker build .`); a failure refuses the gate. In `audit-hardening` the tag-triggered image build broke twice after tagging.

### Changed
- **Shipping waits for `flow release`.** For a bound feature before the release stage, `git tag <name>`, tag pushes, `gh pr merge` / `glab mr merge` and `gh|glab release create` are refused ("run flow release first"). Shipping by hand at pre-release left `flow release` refusing "already tagged" and the flow unable to close. The skill now says yolo never skips a gate.
- **A feature worktree keeps its branch**: `git checkout -b` / `git switch -c` inside one is refused; an unrelated fix is its own `--patch` flow.
- **`--ui` is operator-granted** (`--confirmed`), like `--patch`/`--docs`: it adds a rendered-mockup requirement to the plan gate.
- **`bashTimeout` defaults to `inject`.** The class default timeout was always armed; refusing a call that did not state it cost about 35 wasted turns in one session. `bashTimeout = require` keeps the old behaviour.

### Kept from 0.67–0.72
- A session inside a feature worktree is judged by the **main checkout's** `.dev-flow/` (fixes "no active flow" on every edit/write in a worktree).
- The release gate proves a clean worktree (gh#131); the release recipe merges only once CI is green (gh#134); doctor treats an aborted feature as a designed state (gh#138).

## [0.72.0] - 2026-11-03

- **The implement stage must be worked, not just driven.** A session could always judge its own implement work too small to delegate and author it inline — `flow verify` proved the tree, never who wrote it. Now a normal feature's verify refuses unless every commit the branch holds falls inside a `flow_stage` worker's recorded run window: each finished worker appends its window to a dev-flow-owned `stage-sessions/delegations.log` (a session cannot sign its own proof — the ledger is refused to edit/write tools and counted as state tampering in bash), and an after-the-fact amend or rebase surfaces as an uncovered sha no write guard could ever see. While a normal feature is at implement, its own worktree is closed to its driver's edit/write tools and open to the worker that was sent to do it; the injected implement hint, the playbook and the skill no longer offer the inline escape. `--docs` and `--patch` — the operator-granted inline modes — are exempt, and there is no flag or yolo path around the rule. Heads-up for flows already at implement when you upgrade: their existing commits precede any ledger, so their next `flow verify` refuses — delegate a worker that finishes (or redoes) the work.
- **A session inside a feature worktree is judged by the main checkout's flow truth.** Workers run with cwd = the worktree, whose own tracked `.dev-flow/` holds only `project.md` — so the guard found zero features and every worker since worktrees existed heard `no active flow` when it reached for the edit tool: real workers authored everything through bash, the one surface the guard never policed. A linked worktree now resolves to its main checkout for feature, binding and state reads, and the write guard's worker half fires for the first time. A plain human session opened inside a worktree reads as a driver there — deliberate: worker-ness is a registration, not a location.

## [0.71.0] - 2026-11-02

- **A running worker finally wears its `⏳` name.** pi fires `session_start` only for sessions a host binds, never for the SDK-built worker, so the live name dev-flow hung on that event never landed: every worker since 0.68 ran as whatever an auto-namer made of its brief (`you-are-a-dev`), and only the final `✓`/`✗` rename showed. The name is now written onto the session before its first prompt.
- **Workers get their brief, not the driver's context.** A worker loads the operator's extensions, dev-flow included (its guards must hold there too), and dev-flow injected into it what it injects into an unbound driver: about 5k characters of playbook core, "pre-plan first… `flow start`", and a false "main checkout is on feat/…, not main — surface this to the operator" (it read the worktree as the checkout). dev-flow now registers each worker it spawns and stays silent in it. Separately, a human session opened in a linked worktree is no longer told the main checkout is on the wrong branch.
- **Verify rounds are numbered** like runs: `✓ 🔍 #3 · PASS · <label>`, so a feature that takes six rounds reads as a sequence.
- **The family view reads headers, not history.** Finding a session's workers used to parse every transcript in the driver's bucket (~15 ms per MB; the dev-flow checkout's bucket was 55 MB, so ~0.8 s for every idle status and settled card, growing with every worker). It now reads the first line of each transcript and only the workers in full.
- **A recycled pid no longer holds a dead session's claim.** A claim now records its process's start identity (`/proc/<pid>/stat` starttime); a live pid with a different start is somebody else's process and the claim is void. Refusals name the claim's age (`pid 854, claim 3 days old`), and atomic writes use a per-process temp name.
- **`flow doctor` names worker buckets nothing will show again.** Workers from before 0.70 sit in a session bucket per worktree, invisible from the checkout's folder scope and left behind by `flow finish`; the doctor lists those whose feature is finished or whose worktree is gone, with the `rm -r` that removes them. It never removes them.

## [0.70.0] - 2026-10-31

- **A flow's workers are one family in the picker.** Every `flow_stage` worker is now stamped as a child of the session that delegated it: its header carries `parentSession` → the driver's session file, and its transcript lands in the driver's own session bucket. `pi --resume` therefore nests the whole family under the driver in its default **Current Folder** scope, Threaded sort, with no scope switch — and because the worker's name carries its outcome (`✓ 🔍 · PASS · stamp attack`, `✗ 🔨 #3 · hard-cut`), the tree reads without opening a single row. One layout boundary: with a configured session directory that is not the checkout's default, the folder scope filters by each session's own cwd, so workers — whose cwd is the worktree — sit one Tab away under **All**, still threaded.
- **The family has a text view for hosts without a tree.** The settled card and `flow_stage { op: "status" }` list every worker this session spawned: picker name, message count, last-write time (local wall-clock), transcript path, newest first, older ones folded behind one counted line. The run the card or status is reporting on is left out — it is the section above it — and the section appears only inside a flow. A host with no file-backed session gets the flow's own `transcripts.log` instead, labelled as the coarser source it is. Reading a bucket costs ~15 ms per MB of its history, so a polled live view re-reads at most once per two seconds while the settled card and an idle status always read fresh.

## [0.69.0] - 2026-10-30

- **Workers, so the conversation that talks to you stays lean.** `flow_stage` now delegates to disposable worker sessions with a fresh context, and the skill makes delegation the default for non-trivial implement work: the driver keeps the claim, the gates and the checkpoints, and receives one bounded stage report. A **verify worker** (`op: "verify"`) is an independent, check-only checker of the implement work — and its PASS is now a hard precondition of `flow verify`: the stamp belongs to the exact tree it read (worktree *and* the plan dir it judged against), so any edit anywhere — including a mid-stage plan amendment — drops it like a tier-1 record; a fresh FAIL deletes a contradicted PASS; a reviewer that moves the tree through bash anyway (file, HEAD, branch pointer or plan) voids its own verdict and gets snapshotted. A **reflect worker** (`op: "reflect"`) reviews the finished flow — driver transcript plus every worker transcript, durably indexed in `stage-sessions/transcripts.log` — returning tagged findings to route through Fold?/Fix?/Drop?.
- **Workers are visible while they work.** The tool card streams the live tail (current tool, last assistant line, ✓/✗ results, elapsed against budget, usage); the picker shows a live session named by role, ordinal and purpose — `⏳ 🔍 · stamp attack`, `⏳ 🔨 #2 · wire ops` — renamed at the end with its outcome: `✓ 🔍 · PASS · stamp attack`, `✓ 🔨 #2 · 3 commits · wire ops`, `✗ 🔨 #3 · hard-cut`. A footer beat ticks while a worker runs, `stage-live.log` is tail-able, `flow_stage { op: "status" }` prints the same on any host, and `dev-flow:worker-*` events put every run on the bus for other extensions.
- **Pre-plan discipline:** an unbound session may plan freely but writes nothing — `plan.md` belongs to the flow folder and is only written after `flow start` binds the slug, so discussing an idea can never leave edits behind.

## [0.68.1] - 2026-10-28

- **`flow abort` leaves no ghost (gh#138).** Aborting a feature whose worktree exists now stamps `aborted` on the kept state, and the doctor's git-consistency sweep skips stamped states — doing the cleanup the abort echo prints (`git worktree remove`, `git branch -D`) no longer becomes a `has no worktree` finding that every later `flow doctor` repeats.
- **`flow release` proves a clean worktree (gh#131).** A merge ships the branch, not the working tree — an uncommitted fix at the Release gate is a fix that never ships. The gate now refuses while the worktree holds uncommitted paths (listing them), and the approved line prints `commits: N ahead of <default>, M uncommitted path(s)` next to what verify prints; `flow finish`'s worktree-cleanup refusal names the paths too, not just the count.
- **Merging waits for green CI (gh#134).** The shipped release recipe and the release-stage hint now print `gh pr checks <n> --watch` beside the merge command: a locally-green branch can still fail checks that only CI runs, and merging with them red turns the default branch red.

## [0.68.0] - 2026-10-28

- **`flow_stage` workers are visible while they run — and they land on their feet (gh#142).** The 45 minutes of silence followed by a mid-edit cliff are gone. The worker is now a real, named pi session — `⏳ stage worker · implement · <slug>` in pi's standard session dir, shown live in the pi/pi-web picker, renamed `✓`/`✗` when it ends; the result names the transcript and its `pi export` command, so no raw-JSONL archaeology remains. The driving session's footer beats `⏳ mm:ss · <tool> · <slug>` while the worker runs, every worker tool call appends one line to `.dev-flow/<slug>/stage-live.log`, and `flow_stage { op: "status" }` answers elapsed, budget, live tail, worktree state and recent commits with no model call — the floor for headless hosts. The budget is per-call (`budgetMin`, 5–120, default 45), and at 75% of it the worker is no longer killed but **steered to a soft landing**: finish the edit in hand, commit everything done (a `wip(stage):` commit is expected), close with the STAGE REPORT — the hard cut is only the backstop for a worker that ignores the steer. Whatever the exit, a dirty worktree is never handed back: it is snapshotted (tracked *and* untracked, via a throwaway index — no WIP commit on the branch) to a `.diff` the result names. The brief now mandates a commit per completed unit, so a cut costs one unit, never a worktree.


## [0.67.0] - 2026-10-27

- **`flow_stage`: a heavy stage's work runs in a disposable worker session.** A big implement no longer spends the driving session's whole context: `flow_stage` spawns a fresh coding-tools-only sub-session that reads the plan, works the worktree and commits, then returns one bounded `STAGE REPORT` (done / files / notes / blockers). The worker never holds the flow — gates, checkpoint answers and the claim stay with the driving session, which reruns tier-1 checks after the worker and still faces the normal verify gate. A worker that skips the report block or crashes is surfaced, not trusted; every worker transcript persists under `.dev-flow/<slug>/stage-sessions/` for audit. See [docs/stage-agent.md](docs/stage-agent.md).

## [0.66.0] - 2026-10-27

### Changed

- **The approve gate now proves what the plan prose always demanded.** A regular feature needs `plan/plan.md` **by name** — a preliminary direction belongs inside plan.md (marked draft); a separate `pre-plan`/`direction.md` file no longer opens the gate (the old check accepted any `*.md`, which let a direction draft stand in for the plan). For `--ui` features the gate opens plan.md itself and refuses every render file under `plan/` that is not embedded with `![...](…)` and every `mockups/<screen>.html` that carries no embedded `<screen>-<width>.` shot — an unrendered or unembedded screenshot is one the operator never saw. Glob matching (incl. `mockupGlobs`) is case-insensitive, so `Screenshot.PNG` can no longer slip the `*.png` proof.
- **`flow verify` proves a live app before asking Verified?.** With a `health` command configured and no `dev` deploy, verify now re-probes the app itself (`health: live re-probe PASS`) instead of trusting the `flow check` record — a green record survives a killed server (process death dirties no worktree fingerprint), so a dead app now refuses with `live probe FAILED … start it and rerun` rather than letting the operator be asked to review nothing. With `dev` configured the existing post-deploy probe still proves liveness. The implement nextHint and stage reference state the rule the gates now enforce: keep the app running until the checkpoint is answered.

### Changed

- **No plugin code change — a dogfood playbook fold.** The tracked playbook (`.dev-flow/project.md`) records two operational rules the reflection queue had caught: release merges read `gh pr merge <n> --merge` (PR number first — a positional after the style flag is read as the PR selector), and version bumps edit the version fields of `package.json` and `package-lock.json` in place instead of `npm install`-ing the lock (npm rewrites it to package.json's tab indentation, turning a bump into a ~5000-line diff).

## [0.65.0] - 2026-10-27

### Added

- **Open GitHub issues fold into the reflection review.** `.dev-flow/reflections.md` is gitignored and per-machine, while external reports arrive on GitHub — the two drifted unseen: the same problem could sit in both lists in different words, and nothing stopped it being fixed twice (the dogfood checkout: 4 local reflections, 7 open issues, the one overlap visible only to someone diffing both lists by hand). The fold is a read-time view, never an import — each item keeps exactly one home and is resolved where it lives. With a GitHub remote, `flow doctor` and `flow reflect list` fetch `gh issue list --state open` (10 s timeout, a 5-minute cache per repo, gates and per-turn status lines stay local and offline): a local row an open issue already covers carries `⟷ gh#120` — matched by an explicit `#N` reference, a normalized title, or the `— reflection from …` body tail (backticks and dash kinds can't defeat a match); unmatched issues list below as `gh#N` rows with a route; a near-miss gets `~ gh#121 may duplicate local item 3` and is never auto-merged — the operator decides. The bare `flow reflect` protocol gained the matching rule: open issues count as already filed, an issue filed from a local item ends its body with `— reflection from <slug> <date>` (the fold's match key) and the item checks off `— filed: gh#NNN`. No GitHub remote stays silent; missing or failing `gh` prints one skip line with the reason instead of guessing; `DEV_FLOW_NO_ISSUES=1` is the operator kill switch — and what keeps the tests hermetic (smoke stub a `gh` on PATH, never the network).

## [0.64.6] - 2026-10-26

### Changed

- **The changelog writer reviews the branch, not its commit list.** Changelog prose was the one part of the release the agent wrote from nothing but a clause — *update the changelog* — while every real rule was a gate proof (the heading names the version, this branch prepared the entry, folded lines survive verbatim, nothing left under `Unreleased`). Proofs check structure and never granularity, so the entry kept the shape its branch was built from: a change that landed as the fix, its follow-up and the test chasing it read as three near-identical lines — and that entry is also the forge release body, so the noise published verbatim. The pre-release reference now tells the writer to read `git log` *and* `git diff <default>…HEAD` and write the net change in the reader's terms (what was broken, what works now): **one entry per net change, never one per commit**, two lines sharing a subject being the tell to merge them, and work that never reached the reader (reverted mid-branch, dropped on the way, pure moves) getting no line at all. The rule is stated as fold-safe on purpose — the fold proofs guard lines that were already pending under `Unreleased` (another flow's, moved verbatim), never the wording of the entry this flow is writing — and `docs/gates.md` says so where the proofs are documented, so their verbatim discipline is not read as *one line per commit, forever*. `docs/playbook.md` adds the human counterpart: what an entry *is* stays the project's own prose, the gate asks only for the heading and the branch's hand in it. A consistency test locks the clause, the diff step, the one-per-change rule and the fold-safe note into the stage reference.

## [0.64.5] - 2026-10-25

### Fixed

- **A heredoc body is an argument's prose, not a command.** `bashSegments` splits on newlines outside quotes, so every line of `git commit -F - <<'MSG' … MSG` was judged as its own command: a commit message whose line began with `flow status` was refused with *there is no "flow" shell command*, and one that named `.dev-flow/<slug>/state.json` tripped the state-tamper block. `stripHeredocBodies` now blanks heredoc bodies (line count kept, so segment order survives) before the split, which every guard inherits — flow invocation, state/playbook tamper, project deny rules, git parsing, merge style and force-push detection. A head that executes its argument (`sh`, `node`, `python`…) is never masked: a heredoc fed to an interpreter really runs, and prose-is-argument is a rule about data, not a licence to unsee code. Unterminated bodies are left judged — masking less is the safe direction.
- **`.dev-flow/` is no longer a free write area for an unbound session.** The write guard allowed anything under `.dev-flow/`, and the folder gitignores everything, so an unbound session could park arbitrary files there (`.dev-flow/COMMUNICATION-PLAN.md` was one) — a folder whose whole purpose is flow state doubled as untracked scratch space. Only the two advisory files the agent owns (`reflections.md`, `roadmap.md`) stay writable with no binding; anything else in the folder is refused, and the refusal names the writable pair. A bound session keeps the folder exactly as it had it — the flow-owned paths inside it were, and stay, refused by their own rules.
- **`gh pr merge --merge main` merges nothing, so every hint now spells `gh pr merge <n> --merge`.** A positional after the style flag is read by gh as the PR selector ("no pull requests found for main"), which turned the form the release reference and the release-stage hint showed into a silent no-op at the one step of the release. The skill's release reference, the merge-policy section of `docs/playbook.md` and `nextHint` all put the number first and say why the order matters.

### Added

- **💬 in the footer while the operator's word is outstanding.** The legend already said 💬 means "operator, your turn" (stage lines open with it); the footer never did, so a flow parked on an unanswered checkpoint looked exactly like one with nothing pending. A gate that tells the agent to go ask now records the word it wants (`FlowState.pendingAsk`), the footer renders `🔨 slug 💬`, and `flow status` prints `💬 Approve?` — set for a chat question or an interactive dialog alike, cleared when the word arrives or the answer comes back no, and dropped when another session takes the feature over (the question belonged to whoever asked it). An unbound session shows the same pre-flow glyph: `💬 no flows`, `💬 N flow(s) open` — an unbound session is parked on the operator by definition, so `⧖` leaves the legend. Presentation only: no gate, guard or verdict reads the field.

## [0.64.4] - 2026-10-25

### Added

- **Stage reports: a uniform output contract for every gate message, carried by the skill itself.** A gate message is now a stage line (the statusbar's own stage glyph 💬 pre-flow / 📝 / 🔨 / 🔍 / 🚀 / 🏁 + slug + `·`-separated decision fields with provenance marks `✓` operator, `✓playbook`/`✓detected` rule, `~` agent-assumed, `?` pending) plus an event title and `Done:`/`Next steps:` blocks — operator verbs in italics (recommended one bold italic), never gate commands, recommended first, *yolo* last, plain "or say what to do differently" closing line. The norm lives in the `SKILL.md` ground rules (budget raised 4000→4500 with the reason noted), each stage reference file names its own fields, the stage-context injection carries a one-line reminder, and `docs/playbook.md` holds the human long form with the worked example — so every repo gets the protocol without writing playbook prose. A consistency test locks the clause, the markers, and every stage file's glyph.

## [0.64.3] - 2026-10-25

### Changed

- **`runFlow` is now a dispatcher: 938 lines → 74, one handler per gate.** The 0.64.1 simplify pass named the one structural weight left in the repo — a single ~940-line function holding all twenty verbs — and this is the dedicated flow that split it: every case body moved verbatim into a top-level `gateInit`/`gateStart`/…/`gateAbort` handler sharing one small `GateCtx` (`root, ui, sess, cfg, rest, flag, slugArg, takeYoloWord`), and `runFlow` keeps only arg parsing, the help/no-playbook guards, the preamble helpers and a switch of one-line dispatches. Zero behavior change by construction, and auditable rather than promised: the extraction was scripted by a brace-matching, string/comment/template-aware splitter (the file defeats indentation-based tooling — roadmap's closer is misindented, init's draft help sits at column 0 inside a template literal), and an independent audit re-compared all 17 handler bodies against the base — verbatim, de-indent only. Same-file split by design: a `src/gates/*.ts` module layout would export half the extension's IO plumbing for the same readability, and can ride later wholesale if ever wanted.

## [0.64.2] - 2026-10-25

### Changed

- **Structured stage reports — a tier-3 communication convention, documented and injected.** `docs/playbook.md` gains a "Structured stage reports" section: every stage report opens with one inline `◆ <stage> · <slug>` line (mode + grant mark, ui, then per-stage decision fields — plan status, commits/tier-1/deploy, the version decision with its pending/bump/no-version states, PR/tag/artifact proofs, finish cleanup state) and closes with exactly one plain-chat checkpoint rendered as three markdown bullets (context / options incl. yolo / recommend) plus the single verb. The shape is plain markdown, never fenced — fenced header blocks rendered as horizontal-scroll boxes in web UIs. This repo's `project.md` carries the matching per-stage prose so every session inherits the contract at stage start; gates and guardrails are untouched — the contract is advisory like all tier-3 prose.
- **Repo dogfood of `/flow-simplify`, shipped as a patch**: dropped the one dead import `tsc --noUnusedLocals` reports repo-wide (`unreleasedBody` in `test/core.test.ts`), and collapsed the thrice-duplicated yolo-word intake — the byte-identical `--yolo` acceptance block and its error string in the verify, release and finish gates — into one `takeYoloWord` helper, so the operator-word wording lives in one place. Also committed the `package-lock.json` version fields `npm install` rewrites in every worktree since the 0.64.1 bump left them unsynced.

## [0.64.1] - 2026-10-24

### Changed

- **Whole-repo `/flow-simplify` pass on dev-flow itself.** A full simplification sweep (dead-code hunt with grep + semantic confirmation, sliding-window duplication scan across `src/` and `extensions/`) found a lean codebase and three honest cuts: the `STAGES` constant in core was a zero-reference export (stage order lives in the state transitions and `MD_STAGES`), and `changelogEntry`/`MergeStyle` were imported by files that never used them (tsc `--noUnusedLocals`-confirmed). The one real duplication — the recorded `seedData` step written twice, once in the verify deploy probe and once in `flow health` — now lives in a single `seedStep` helper; as a side effect `flow health` names the seed command in its failure message the way verify always did. Cross-file duplicate blocks of four or more lines: none found; the one remaining structural weight (`runFlow`'s size) is an architecture reshuffle left for its own flow.

## [0.64.0] - 2026-10-24

### Fixed

- **Reflections land where they are filed, and `flow doctor` reads the file.** The `## playbook` / `## plugin` section was a keyword guess, and it was re-guessed on every surface instead of being read back: `reflectionRoutes` classified the whole item line, ` — <slug> <date>` tail included, so one slug full of trigger words (`fix-versioning-guard` = "versioning" + "guard") made **every** open item read as `playbook+plugin` and routed every fix — a drifted project command included — to "file an issue against pi-dev-flow upstream". Meanwhile the heading the note actually sits under, which `appendReflection` has treated as authoritative since #69, was flattened away by the reader, so doctor's table argued with the file it had just read. Open items now come back from one section-aware reader that carries its heading, routing labels from that heading, and the classifier only ever sees the note body — an item's verdict can no longer change because of what its slug spells. A note that describes dev-flow without saying one of the old magic words also stopped being misfiled quietly: dev-flow's own commands and files (`flow doctor`, `.dev-flow`, `state.json`, gate/guard, worktree) are high-precision plugin signals, so "doctor prints the same finding twice" is a plugin item now, while "the deploy gate in CI is flaky" and "our repo's commit hook rejects rebases" stay the project's own business.

### Added

- **`flow reflect --playbook|--plugin "<note>"` — you file it, the tool does not guess.** The session-reflection protocol tells the agent to decide playbook-or-plugin for every finding, and then the tool re-guessed from the sentence. An explicit flag now wins, and a note queued without one prints the guess and its reason — `reflected (plugin — "gate" names dev-flow itself)`, `reflected (playbook — nothing plugin-shaped in the note — if it is a dev-flow bug: flow reflect move <n> --plugin)` — so a wrong filing is visible at the moment it is filed instead of months later in a queue nobody re-reads. `--both` stays for a genuine two-ticket note (it then gets one route per section).
- **`flow reflect list` and `flow reflect move <n> --plugin|--playbook`.** The queue numbered (same convention as `flow roadmap`), and one command to re-file an item under the other heading — correcting a misfile used to mean hand-editing markdown and hoping the next rewrite kept it where you put it. An item outside both sections (a legacy flat line, or under a `## Plugin notes` heading nobody recognises) is reported by `flow doctor` instead of silently inheriting the previous bucket on the next write.

### Changed

- **A both-shaped note has one home.** When both keyword sets matched, the note was written under *both* headings — the operator checked the same issue off twice, and only the plugin half was ever routed (`reflectionRoutes` returned one route and picked the plugin branch first). A guess now picks a primary section (plugin on a strong dev-flow signal, otherwise the playbook, where the operator notices and moves it), and the printed line names the reason.

## [0.63.0] - 2026-10-24

### Added

- **`/flow-simplify` — the review skill that actually cuts.** `/flow-review` and `/flow-audit` only report; the new third sibling edits: dead code, no-op placeholder subsystems, misplaced dev scaffolding, genuine duplication (reuse the existing helper before inventing one) and speculative abstractions, removed in a risk-ascending order with the safe levers first. The rails are the feature: a green baseline before any cut (red → stop), behavior-preserving only — a test touched to pass is a reverted cut, Chesterton's fence for anything you cannot explain, semantic dead-code tooling with grep demoted to confirmation, one cut → checks → commit so every regression names its cut, and a structural-vs-cheap self-audit that forces the skill to admit when it shrank the number instead of the system (reformatting, comment-trimming-as-strategy and counted-path moves are named as gaming). Deleting a feature is always escalated, never done. Default target: what you name, else the bound flow's branch diff — whole-repo stays `/flow-audit`'s job. Adapts maxim-saplin/goal-sloc (MIT), addyosmani/agent-skills code-simplification (MIT) and Anthropic's code-simplifier plugin (Apache-2.0).

## [0.62.2] - 2026-10-24

### Added

- **The plan stage now lands its spec on disk early.** Step 2 told agents to draft only after the direction is confirmed, and many read that as "hold the discussion in the conversation and write `plan/plan.md` at the end, just before Approve?" — when pi auto-compacts mid-stage, undrafted plan discussion is gone before the implement stage ever sees it (hit on a live flow). The plan-stage reference now says: create `plan/plan.md` the moment the direction is confirmed — don't wait for the finished plan — and let the rest of the discussion land as in-file amendments, because the gate reviews the file, not the memory (#116).

## [0.62.1] - 2026-10-24

### Fixed

- **The release-done version-skew warning is now self-contained.** When the release gate passed unstamped but `flow release-done` found the session behind the checkout, the warning said only "this session runs dev-flow X, not the build the disk ships" — naming no second version and no second source, so it was not actionable where it printed (`flow status` said the pair; the release output did not). It now prints both versions — `this session runs dev-flow X, <this checkout|the dev-flow install> ships Y` — and appends the two-copies warning when another dev-flow copy is registered in the process, since that duplicate was the real source of the reported confusion (#117).

## [0.62.0] - 2026-10-24

### Added

- **A bound session wears its feature's name.** `flow start` and `flow use` now rename the pi session to the flow slug (pi's public `setSessionName` API), so the session picker always says which feature each session holds — the missing surface of one-session-one-feature: the footer, the branch and the worktree already named the feature, the picker named nothing. A previous name (pi's auto-title or a hand-set `/rename`) is overwritten — under the flow's model the slug *is* the session's identity; unbind (`abort`/`finish`) keeps the name as the trace of what the session held. The rename rides the binding seam and stays a courtesy: a host without the naming API degrades to a silent no-op and cannot fail a gate, and re-binding the slug a session already carries writes nothing.

## [0.61.1] - 2026-10-23

### Changed

- **The newest dev-flow copy judges the guards alone.** When one process runs several copies (the documented two-sources situation — a checkout's own `pi.extensions` manifest beside the npm install is the common one), every copy's event hooks now run an election first: a copy with a lower registered version answers nothing — no guard vetoes, no context injection, no footer, no compaction takeover. Stale code judging alongside fresh was the real hazard the two-sources warning hinted at: on a 22-hour-old pi-web server a 0.57.0-era copy blocked tool calls beside the current one, and nobody could say which copy answered. Node cannot unload a loaded module and pi cannot unregister its hooks, so silence is the most in-package removal can be — only a host restart drops the stale code, and the warnings now say so. Equal versions both judge; a copy whose version cannot be read is never outranked; gate tool handlers stay live on every copy (the host dispatches those per session, and the stale-build warnings already cover them).

### Fixed

- **The duplicate-copy warning names its speaker** — `this call served by <dir> (v); this copy is the newest and judges the guards` (or admits it is the older one and stays silent) — and the stale-build notes across `start`, `status` and `version` tell the truth about what fixes skew: `/reload` re-binds session state, but in a shared-process host (pi-web) only restarting the host swaps loaded code; docs/development.md and the README's two-sources section now say the same. Proven on the live server: a working-tree stamp frozen at 0.57.0 survived a day of reloads while the checkout shipped two versions.

## [0.61.0] - 2026-10-23

### Fixed

- **A green now belongs to the tree it ran against.** Every recorded check carries a fingerprint of its worktree — `status --porcelain`, a hash of the uncommitted diff, and HEAD — and `verify`/`release` drop records the tree has outgrown before deciding what is pending, then rerun them at the gate and say so (`stale record(s) rerun after a worktree change: …`). Edits through the edit tools already cleared records at once, but a write through bash — `sed -i`, a formatter, codegen — fires no hook, and the whole #84 sequence (check green, a bash-side fix, `verify`) rode a PASS measured against code that no longer existed. A commit after the check now re-proves at the gate too, so a green standing at a gate means the committed state. A record with no fingerprint (older build, or git could not answer) is never proven stale — the same measurement-failure stance as `commitsAhead`.
- **The delete guard reads absolute paths.** `rm -rf /abs/repo/.dev-flow/<slug>` deleted a feature — plan included — while the relative form was refused: `DF_FOLDER` demanded whitespace or a quote before `.dev-flow`, and absolute paths are the shape harnesses hand the agent. The boundary now accepts `/` too; quoted prose stays prose (the masked-payload exemption, #53, survives).
- **`flow abort` honors a live claim, and `claim.json` is now guarded.** Every gate refused another session's in-flight feature — except the one verb that deletes the whole feature: an unbound or other-session abort could erase a plan-stage directory while its owner was still writing it. The claim now locks `abort` exactly as it locks the gates (`flow use` remains the only takeover), and `claim.json` joins `state.json` as flow-owned in both guards — a lock is not unlocked by whoever it locks out.
- **`writeGuard` judges where the bytes land, not where the path points.** A symlink inside the worktree laundered a write anywhere: the stage rules compared lexical strings, so a worktree symlink into the main checkout passed a main-checkout write as confined — while `guardPath` had resolved the same symlink through realpath all along. The target, the feature worktrees and `.dev-flow` are now compared as realpaths (`realAbs`), and a symlinked escape gets the refusal its real target deserves.

### Changed

- **The UI plan hint names its file instead of eating it.** With `--ui`, the hint's mockup clause replaced the sentence's tail, leaving "write the plan into .dev-flow/<slug>/plan/" pointing at a directory; it now reads `plan/plan.md` and appends the mockup clause. Approval always demanded a real file — the hint just stopped saying so.
- **`buildConfig` leaves production code.** Nothing at runtime has built a `Config` from a raw object since `project.md` became the only config source — the tests keep the shorthand as a test helper. `getPath` (dead once the `project.json` loader was gone) and `gitInvocation`'s unused top-level last-cd-wins `dir` (the guard judges each segment's own dir) were deleted with it.

## [0.60.0] - 2026-10-23

### Changed

- **dev-flow is fully dormant until the playbook exists — and fully present after.** *Initiated* now means exactly one thing: `.dev-flow/project.md` (written by `flow init`) exists. Until then a folder hears nothing at all: no context injection, no footer, and no guards — the stage discipline, main-branch git rules and the bash-timeout refusal and its silent arming included (`flow init` is the opt-in; a stray `.dev-flow/` without the playbook keeps the folder asleep), and every gate verb but `flow init`/`flow version` says so plainly instead of half-running. Once initiated, the footer never goes silent: bound sessions see the stage glyph + slug as before, unbound ones the `⧖ N flow(s) open` count, and a repo with nothing in flight now shows `⧖ no flows` instead of nothing — you can see dev-flow is watching. The footer also repaints at the **start** of every agent run, not just at session start and turn end: `setStatus` is a fire-and-forget push in pi-web, and run start is the earliest moment a late-attaching web client is certainly listening (a push the browser missed before attaching could leave the bar blank until the next gate).

## [0.59.1] - 2026-10-23

### Fixed

- **A session running an older dev-flow build than the checkout now says so — including in the dev-flow repo, where it never could.** `flow start` carried a behind-the-checkout warning and `flow release` carried the update-or-proceed question, but both compared the loaded build against `pluginVersion(import.meta.dirname)` — the `package.json` sitting beside the running code, which is the same file `loadedVersion()` reads — so the comparison was X against X and only the `DEV_FLOW_LOADED_VERSION` test seam ever made it unequal. A session that loaded 0.54.0 while this checkout already shipped 0.58.1 started, released and finished looking current, and the gate proofs shipped in between silently did not run. `checkoutBuild(root)` now answers what the disk says to run: this checkout's own manifest in the dev-flow repo, the installed package's everywhere else. `start`, `status`, `version`, `release` and `release-done` read it, the stamp in `state.json` records the build that actually ran rather than the one the disk claims, and `flow version` names the directory the stale code lives in. The stale release question stays a question — an operator who ships from behind is a choice, never a block.
- **Scratch outside the checkout is stage-free.** With a flow bound at `implement` or `pre-release`, the write guard refused every path that was not the worktree or `.dev-flow/` — `/tmp/split_skill.py` included — so an agent doing a mechanical multi-file rewrite had nowhere to keep a throwaway script and learned to park junk inside the checkout instead. A path whose realpath is under the OS temp dir is now allowed at every stage and with no flow bound, checked after the dev-flow-owned refusals and after per-path owner attribution, so neither a symlink out of the temp dir nor a `worktreeDir` an operator parked there reaches those rules; a repository that merely lives under the temp dir (every smoke-test repo) keeps the stage rules untouched. The refusal that remains names the temp dir as its own way out.

## [0.59.0] - 2026-10-23

### Added

- **The playbook's ground rules are now handed to the session, not left waiting to be read.** Pi lists a skill's name, description and path and loads the file only if the model chooses to — so a session could open in a dev-flow repo having never seen the rules the guards enforce, guess at a checkpoint, and then argue with the refusal that followed. `skills/dev-flow/SKILL.md` now carries a marker-delimited **core**: flow-is-a-tool-not-a-shell-command, you-run-the-gates with the checkpoint verbs and yolo, binds are explicit, `state.json` and `project.md` are read-only, project `flow-guard` rules outrank flow, the bash `timeout` rule, `flow abort` for abandonment. The extension extracts that block and appends it to the hidden `[dev-flow]` line it already writes — **once per session**: a `dev-flow-skill` entry records the injection so a reload, resume or fork does not pay the ~1k tokens twice; a compaction that summarizes it away re-arms exactly one re-injection, recorded on the branch as well as in memory, so a session that survives a compaction as a reload gets the rules back instead of quietly running without them; a branch rewound or forked past the injection gets them back too. A copy shipped without its `skills/` directory, or a skill whose markers were damaged, leaves every message exactly as it was — the extractor returns nothing rather than throwing inside a guard hook — and `package.test.ts` refuses a core over 4,000 characters, because that budget is what every session in a dev-flow repo pays.

### Changed

- **The rest of the skill is one file per stage, and each stage names its own.** The stage detail moved verbatim into `skills/dev-flow/references/{start,plan,implement,pre-release,release,finish,reflect}.md` (SKILL.md: 25,817 → 5,085 chars), and a bound session's stage turn now ends with the absolute path of the one file its stage needs (`…/references/plan.md` at plan), so the model reads a 3k-char stage brief instead of either guessing what a gate wants or hauling the whole playbook into context. pi never advertises the reference files — only `SKILL.md` registers as a skill, and a directory holding one is not scanned deeper — and the tests keep both halves honest: every stage has a file, the map in `SKILL.md` names every file, and `release.md` hands over to `finish.md`, because the state machine has no finish stage that could name it.

## [0.58.1] - 2026-10-23

### Fixed

- `flow finish` now closes with a prompt to **re-read `flow status` before reporting open flows** — a sibling feature finished while a session was running, and the agent reported the session-start status, naming the shipped flow as open while the footer count was already correct. A stale after-finish report can no longer mislead the operator about what is still in flight.

## [0.58.0] - 2026-10-23

### Added

- **Bundled review skills — dev-flow now ships its own code review, no companion plugin needed.** `/flow-review` reviews a change (default: the bound flow's branch diff against the default branch, plus uncommitted work) as a read-only senior-engineer report — correct, safe, holds under load, tested, fast, lean — judged also against the feature's `plan/plan.md`; every finding must carry a concrete triggering case (refute-before-report), grouped Must fix / Should fix / Nice to have, with a verdict and a `Not checked:` line. `/flow-audit` audits the whole repo in the same style: map first, expected-load assessment, at most 20 ranked findings, changes nothing.
- **Built-in implement-stage senior discipline**: when the playbook sets no `prose.implement`, the stage guidance injected each turn now carries a compact writing-discipline block (smallest complete change, no speculative abstraction, finish what your change breaks, failing-first test for risky logic, `shortcut:` markers for deliberate deferrals); operator prose still replaces it wholesale. The injected line names its source (`project.md` vs `dev-flow default`).

### Changed

- The pre-release review step defaults to `/flow-review` (was `/ponytail-review` — dev-flow no longer assumes the ponytail plugin; `release.review` remains operator-settable). The review rules adapt ponytail, obra/superpowers and jwilger/pi-development-system (all MIT), credited in the skill files.

## [0.57.1] - 2026-10-23

### Removed

- **The dogfood shim is gone — one global dev-flow copy is the only source.** `.pi/extensions/dev-flow.ts`, the committed one-line re-export that made every session in this checkout load the working tree, was itself a second registered extension beside the global npm install — the exact two-sources hazard the README warns about (pi dedupes extensions by path, not by package), and the copy `flow version` had started naming in this very repo. Sessions here now load the single global install (`pi update --extensions` reconciles it after a release, `/reload` carries it into a running session); `pi -e .` stays the explicit way to dogfood the working tree. The `flow doctor` probe that demanded the shim, its test, and the `development.md` dogfood paragraph were removed with it.

## [0.57.0] - 2026-10-23

### Changed

- **The footer now tells the truth about bindings: a slug only when bound, a count when not — and nothing binds itself anymore.** The status bar rendered only for a session's bound feature, so an unbound session saw a blank footer however much work was in flight — and `boundFeature` made that blank worse than it looked: with exactly one unfinished feature it silently auto-bound *and claimed* it, so merely opening a new session steered the lone feature nobody handed it. Sessions now bind **explicitly and only** — `flow start` binds its own feature, `flow use <slug>` takes one over; `boundFeature` lost its lone-feature fallback and its claim-writing side effect, and slugless gates answer `nothing bound — flow use <slug> or pass an explicit slug (unfinished: …)` instead of quietly picking the one left. The unbound footer reads `⧖ N flow(s) open` — the count of unfinished features, never a slug, no `⚠️` (the failing-check marker stays the bound flow's own signal); with nothing unfinished the footer stays clear, and rendering stays a pure read that can never claim anything. `flow status --json`'s `current` follows the same rule — only a bound session has a current feature — and the guardrails, concurrency and headless docs plus the skill teach the explicit-bind model (`flow use <slug>` is now the *only* way onto a feature, not the takeover of an auto-bind).

## [0.56.0] - 2026-10-22

### Added

- **`flow reflect tidy` drops the closed reflections.** Checking items off was the end of their story — the `- [x]` lines just piled up in `reflections.md` while every surface counts only open ones, so the checked-off history was invisible weight the agent kept walking past. Now the verb mirrors `roadmap tidy`: it deletes every `- [x]` item (the `— fixed:` note has already recorded the outcome), leaves the preamble and the open lines verbatim, and drops a `## playbook`/`## plugin` heading left empty. And the pile no longer waits to be noticed: queueing a note, the bare `reflect` protocol and `flow doctor` all print `↻ N closed reflection(s) — flow reflect tidy drops them` while any closed items exist — exactly the surfaces where items get checked off, quiet once the file is clean.

### Fixed

- **The guard no longer mistakes an unattributed command for a stage violation.** pi can register dev-flow twice in one process (the documented two-sources hazard — a project pointer beside the installed package), and *every* copy evaluates every guard hook: the copy that never served the flow call judges with an empty in-memory binding, and whenever a second unfinished feature exists — which kills the single-feature auto-bind that used to mask it — `git merge`/`push` to the default branch was refused with *'requires stage release'* while the bound feature sat at release the whole time (it blocked the v0.55.0 release's own chore git, live). The on-disk claim is now a binding: an unfinished feature whose `claim.json` carries this session's key attributes the call regardless of how many features are unfinished, so a second copy judges from disk instead of guessing. When attribution truly fails, the refusal says so — *not attributed to a bound feature (session key, which dev-flow, what to do)* — instead of lying about the stage. `flow version`, `status` and `start` also name every dev-flow copy registered in the process, and the README's two-sources warning says which copy to remove.
- **`flow finish` fast-forwards a main checkout that trails origin.** Close-out used to probe only `origin/<default>` (tag there, HEAD an ancestor), so a local main left behind by the release — exactly what a guard misattribution produces — passed silently and rotted. Now, once the checkout is clean and proven pushed, `finish` fast-forwards local `<default>` to `origin/<default>` with its own git (never a merge: a diverged or not-checked-out main prints the operator's exact `git pull --ff-only` command instead of touching it).

## [0.55.0] - 2026-10-22

### Changed

- **A stale session build is a question at `flow release`, not a stop.** Gates execute the dev-flow build the session loaded at start, and the checkout moves past it with every release — and shipping from behind had already cost releases: 0.53.0 and 0.53.1 were both published under 0.52.2 code (so #97's changelog proofs never fired and the release pages took tag annotations), and the 0.54.0 release itself ran under loaded 0.53.0, so its own new proofs (merge shape, artifact freshness) never fired in-session. The old answer was prose — *stop and ask the operator to `/reload` before publishing* — a refusal with no gate behind it, and a refusal is the wrong shape: publishing under an older gate is a legitimate operator choice (hotfix, offline reload), exactly the emergency the relaxed modes exist for. Now, when the loaded build is **behind** the checkout's, `flow release` prints both builds, lists the changelog versions that shipped between them (the proofs that will not run this release), and folds *update (`/reload`, then re-run) or proceed with the old release?* into the Release? question — still exactly one checkpoint. The decision is stamped into the release (`staleBuild`) and `release-done` repeats the acknowledgement in place of its bare after-the-fact warning, which stays as the backstop for headless runs; a session build **ahead** of the checkout's manifest is asked nothing, because no proof is missing there. `DEV_FLOW_LOADED_VERSION` lets the smoke suite stand in for an old session — the override can only ever make a gate more cautious, never lift a proof.

## [0.54.0] - 2026-10-22

### Added

- **The playbook says how a merged PR lands, and the gates hold it to that.** Every repo has a merge style; almost none has ever written it down, so the answer was whatever the last click chose — and dev-flow could only react afterwards, asking at `flow finish` whether commits missing from the default branch were a squash merge. `merge = squash | merge | rebase` (or `any` for "no policy, stop asking") now lives under `## release`, and four places read it. **`flow init` suggests it from your own history** — a first-parent log counts merge commits against `(#NN)` squash commits and asks with that evidence (`merge history: 17 merge commit(s), 6 squash(es) — the most recent PR landed as merge`) instead of asking blind. **`flow start` asks once and writes the answer**: while the key is unset the gate refuses with the question, the suggestion and the exact re-run, and `flow start <slug> --merge=<style> --confirmed` inserts one line into `## release` — a surgical insert, not a draft regeneration, so hand-written prose and checklist items cannot be dropped, validated before the write with `.bak` kept, committed as the playbook chore only when the playbook is the only dirty path. **The guard enforces the style where the decision is made**: `gh pr merge --squash` against `merge = merge` is a hard block, a merge carrying no style flag (the forge default decides) needs the operator, and a local `git merge --squash` only ever confirms, because folding main into a branch is ordinary work. **`release-done` proves what actually shipped** matched it — branch ancestry for `merge`, plus what the forge itself reports (`gh pr list --json squashCommit,rebaseCommit,mergeCommit`, GitLab through `glab api`) for the two styles that erase ancestry — so a squash under a merge policy refuses to record the release, while a shape dev-flow cannot see (`forge = self`, no CLI, unfetched branch) prints an advisory instead: an invisible topology never blocks a legal release. Only a human clicking the button in the Web UI stays beyond its reach — that needs the forge's own require-a-merge-strategy setting, and docs say so plainly.
- **`flow start` preflights before it creates anything.** It warns when this session runs an older dev-flow build than the checkout (the gates execute the loaded code, so `/reload` first), prints the playbook gaps `flow doctor` would report instead of promising them later, and stamps the build as before. `flow start --check-upstream` and `flow version --check-upstream` add the published npm version, opt-in so both stay instant and offline by default.

### Changed

- **`flow finish` reads unmerged-looking commits against the policy**: commits that never reached the default branch are *expected* under `squash`/`rebase` instead of a shrug, and a **violation** under `merge` — one `yolo` cannot answer for, only the operator can. The verdict needs measurable ancestry, so a local-only repo is never accused of squashing.
- **`flow doctor` gains two findings**: a playbook with no merge policy (the one knob a repo can silently lack), and a `squash`/`rebase` policy on `forge = self`, which is unprovable by construction.
- The release hint and the skill now spell the playbook's style at the stage where the PR is merged (`gh pr merge --squash`), and the guard-rule examples in the docs no longer claim "PRs squash-merge" — this repo merge-commits, and an example that contradicts the playbook it documents teaches the wrong lesson.

## [0.53.2] - 2026-10-22

### Fixed

- **A claim now dies with its session, not with the process.** Dev-flow's session state is module-level, and pi runs many sessions inside one long-lived Node process (pi-web's agent lives in the server) — so bindings and the compaction flag outlived the session that wrote them, and claim liveness asked only `pidAlive(claim.pid)`, a pid that never goes away in a shared host. The result was a lock nobody could see the owner of: one pi-web session starts a feature, that session ends, and every later session in the repo is refused the auto-bind and told the feature `is claimed by another live session` — forever, because the claim's pid is the server itself. `session_shutdown` now releases the dead session's binding, its compaction flag and every claim it held; a restored session (reload, resume, fork) reclaims what its own branch history says it holds, and a foreign live claim still wins, because restoring is not a takeover.
- **Claim keys say what kind of identity they are.** A key was either pi's session id or, when the host hands out none, the working directory — indistinguishable in `claim.json`, which made a shared-directory collision read exactly like a session that had gone missing. Keys are now `sid:<session id>` and `cwd:<directory>`, and `flow status` prints the session's own key (saying plainly when it is the directory one, because then every pi session in that directory shares a single dev-flow binding and must pass `flow use <slug>`). One migration seam, expected and harmless: a claim written by an older build carries the old bare key, so the first rival session after this upgrade needs one explicit `flow use` — the same path a takeover already takes.

## [0.53.1] - 2026-10-22

### Fixed

- **`flow check` no longer runs tier-1 checks for a `--docs` flow.** Every other gate already exempted docs flows — `pendingChecks`, verify and the release gate all skip the check requirement there, and verify says `docs mode: project commands skipped` — but `flow check` ran the project's commands anyway. In a fresh checkout that has never built anything, a CHANGELOG-only change therefore came back `health: FAIL` (`/bin/sh: kill: No such process` from a probe aimed at a binary that does not exist), which reads exactly like a broken deploy. It now answers in verify's words: `docs mode: project commands skipped`, and says plainly that CI on the tag and the artifact proof are what still stand behind the release. Nothing about the docs contract changed — this removed a command surface that contradicted it.

## [0.53.0] - 2026-10-22

### Fixed

- **The release gate now proves the changelog instead of asking for it.** The stage told the agent to keep manifest, changelog and tag in step, but the machine checked almost none of that, and the gap showed up in the wild: a project shipped `v0.14.0` with **no changelog entry at all** while `flow check`, verify, release and `release-done` (artifact probe and all) stayed green. Four holes closed at the gate (#97): a versioned release never had to **touch** the changelog — the proof existed and was wired only to `--no-version`, so a merge commit could inherit whatever `CHANGELOG.md` main already carried; "mentions the version" was a substring test, so prose, a link reference or an older entry naming the number all passed without an entry existing (and `## [1.2.0-beta]` could stand in for the `1.2.0` release); an unversioned release could satisfy its rule by editing some unrelated older section instead of putting its line under `Unreleased`; and "folded" only meant `Unreleased` was empty, so **deleting** the pending entries passed where moving them was required. Now the gate wants a heading that names the version, an entry this branch actually prepared, and every line that was pending before the release still present inside that entry — compared on normalized lines, so re-indenting a fold is free while rewording or dropping one is refused by quoting the line that vanished.
- **The forge release page now says what the changelog says.** `release-done` published the **tag annotation** first and fell back to the changelog entry, which meant any `git tag -a` body shipped instead of the entry, and nothing ever checked what the release page ended up holding. The changelog entry for the version is now the body of record, the annotation stands in only when the changelog has no entry for that version, and the gate **reads the stored body back** and refuses a mismatch (normalized first — the forge reflows markdown — with the missing body's own text quoted so `gh release edit` is one copy-paste away).

### Added

- **`flow release --no-fold-check`** — the operator's escape from the line-level fold proofs, for the case where a pending entry is deliberately rewritten rather than moved. Same convention as `--no-release-create` and `--no-artifact-check`: one flow, granted in chat, and the gate output carries the note that the proofs were skipped. The entry-heading and touched proofs are not escapable.

### Changed

- **A baseline that cannot be resolved is an advisory, not a refusal.** The fold comparison needs to know what was pending before the release: it reads the changelog at the **newest tag** (what actually shipped), falling back to the branch's merge base. A rebased or squash-merged branch — or a clone that has not fetched the tag — used to be the shape where a git-topology accident would block a legal release, so when no baseline resolves the two git-dependent proofs are skipped **out loud** (`Warning: no tag or merge base to compare against…`) while the content proofs — the heading exists, its body is not empty — always run. Changelogs that never adopted the `Unreleased` convention stay vacuously clean, as before.

## [0.52.3] - 2026-10-22

### Fixed

- **The `healthWait` smoke test stopped racing the clock.** It deploys a service that only becomes healthy 3 seconds later, then asserts the verify gate printed `3 attempts` — but the gate schedules probes on a 2s sleep, so *which* attempt goes green depends on how long this box takes to spawn a shell. Under load the first probe landed past the 3s mark and the gate reported 2 attempts (or 1, which prints no count at all): a red test describing correct behavior, and it failed 2 of 6 full runs while unrelated work landed. Readiness is now counted instead of timed — the deploy resets a counter and the probe goes green on its third call — so both halves of the test assert a fixed attempt count on any machine, and the budget is wide enough that the wait is exercised without being the thing under test. The budget-to-attempts arithmetic stays pinned by `healthRetry`'s unit test, which is where that rule actually lives.

## [0.52.2] - 2026-10-21

### Fixed

- **The `[dev-flow]` stage line printed twice per prompt.** One package reaches one runtime twice as fast as you install it — a project `git:` pin beside the global `npm:` package, or a dogfood checkout whose `.pi/extensions` pointer sits next to the installed copy — and pi dedupes extensions by **file path**, not by package, so both copies register and both answers were appended: two `[dev-flow]` lines in every prompt, in the logs and to the model. The stage-context handler now claims the run: pi builds **one ctx object per `before_agent_start`** and hands it to every registered handler, so the first pass stamps it and a rival copy answers nothing. The claim is per run rather than per process on purpose — pi-web hosts many sessions inside one Node process (dev-flow's own session map is keyed by session id for that reason), and a process-wide "only the first copy registers" rule would leave every later session without guards, without the `flow` tool and without stage context. Each copy still registers its guards, tool and command: their verdicts are identical, and pi exposes no runtime identity during load to dedupe them against.

## [0.52.1] - 2026-10-21

### Changed

- **The npm listing describes the flow instead of the pipeline.** The pi.dev package gallery builds its cards from name + description + keywords — its search box matches exactly that text, and the page renders no images — so the manifest now carries a description that says what the flow *is* (gated checkpoints, self-improvement reflections, one worktree per feature, changelog + publish as part of the release) plus thirteen keywords in the shape the other pi packages use. It also ships a banner (`banner.svg`, rasterized to `banner.png`, declared as `pi.image`): the five stages with the four checkpoint words over the gates, and the release stage pointing at "registry · image · release page" — deliberately generic, because where a release ships is the project's playbook, not dev-flow's. The package now names its resource directories explicitly under `pi` rather than relying on conventional discovery (the packed tarball was loaded against the real pi binary).

## [0.52.0] - 2026-10-21

### Added

- **The release publishes the package.** `pi-dev-flow` is on npm, and `.github/workflows/release.yml` is what puts it there: the `v*` tag `flow release` pushes triggers a job that checks the tag against the manifest version, proves the tag is on the default branch (an npm version is immutable — a tag cut from a feature branch would burn the number and ship code main never had), runs `npm ci && npm run build && npm test`, and publishes with `--provenance`. Authorization is npm **trusted publishing**: the job's OIDC identity is the credential, so there is no token in the repo to leak or rotate. Nothing publishes from a developer machine, and a failed publish is re-run on the same tag rather than re-tagged. The published manifest finally says what it ships (`files`), carries the `LICENSE` it had only claimed, states `engines.node`, and names the renamed repository; a new guard test refuses a pi-discoverable resource directory that `files` would silently drop, since that break is invisible to the author and fatal to whoever installs the package.

### Changed

- **`flow reflect` sends updates to npm.** The session-reflection protocol probed `git ls-remote` tags and recommended `pi install git:github.com/<upstream>`, because git was the only channel. It now compares the running version with `npm view pi-dev-flow version` and recommends `pi install npm:pi-dev-flow` then `/reload`, with the git probe kept as the fallback for git-installed copies (an installed fork still carries the same package name, so the probe stays correct). The README install section leads with the npm source and names the update path (`pi update --extensions`), and the publish workflow is documented for maintainers.

## [0.51.2] - 2026-10-21

### Changed

- **`release-done` proves the forge release exists instead of trusting the attempt.** A repository carried an annotated tag, published images and a **completely empty Releases page** — the playbook had the forge-release key off, `release-done` verified the registry artifact, printed `release recorded as complete`, and nobody looked at the web page. Three earlier failures (#51, #60, #63 — quoting that shipped a shell error as the body, quoting that killed `gh release create`, and a create whose failure was stamped as a note the release rode past) are the same shape: recorded, nothing published. The gate now asks the forge (`gh release view <tag>` / `glab release view <tag>`) and refuses when nothing is there, naming both ways out: create it, or say publication is manual with `release.releases = false`. Skipping stays deliberate and loud — `--no-release-create`, `release.releases = false` and `forge = self` each print that no release was created, and the proof is skipped for them. This replaces #63's advisory note: a failed create is no longer something a release can ride past, so `finish`'s "the forge release was not created" warning can only fire for flows released by an older build.

## [0.51.1] - 2026-10-21

### Changed

- **`flow verify` runs the checks it gates on.** Entering a stage — and every edit of the worktree since — clears the recorded results, so the gate answered "check `test` has not passed — run flow check" and made the agent run it and come back: three round trips to say what one could, and the operator answering **Verified?** about a state the gate had never seen that round. A check with no passing record is now run by `flow verify` itself, the PASS is recorded like `flow check` records it, and the line says `checks ran at the gate (test)`. A check that fails there refuses the gate with its output instead of a pointer. `health` is left to the post-deploy probe when there is a deploy to prove — probing twice only waits twice.

## [0.51.0] - 2026-10-21

### Added

- **`protect`/`forbid` can name a sibling set: `protect docker/.env*`.** A playbook guarded `docker/.env`, a session flipped a variable by copying the file aside to `docker/.env.bak-<date>`, and the backup went into a commit and out to a public repository. The guard never spoke: the path rule was prefix-only, so `.env*` was not expressible, and no `deny` regex could have caught it either — the commit (`git add -A`) never names the file. A glob in the **last** segment now matches the basenames in that directory (realpath'd like every other path rule, so a symlinked or `..`-reached directory cannot dodge it); a glob anywhere else in the pattern still means one literal path, and `flow init` / `flow doctor` now say so instead of letting a rule silently guard nothing.

## [0.50.0] - 2026-10-21

### Added

- **A forced push asks the operator instead of being someone's regex problem.** A secret reached a pushed branch and the only way back was a rewrite of that branch — which the guard chain refused with no authorised path: the playbook's own deny rule is unconditional, and the refusal's advice ("update it by merging main into it") is exactly the option that cannot be taken when the commits are the leak. The workaround the session found (scrub locally, push `-v2`, second PR, close the first) split one feature's audit trail and left the blob reachable on the old branch anyway. dev-flow now confirms `git push` carrying `--force`, `--force-with-lease…` or `-f` with the operator itself, and the refusal prints the one prefix that answers for it — `DEV_FLOW_ALLOW_REWRITE=1`, the same "the operator said so" contract as `DEV_FLOW_ALLOW_MAIN`, so it works headless too.

### Changed

- **Playbook guidance anchors a guard rule on the verb, not on a flag.** The documented example was `deny \bgit\b[^\n]*--force`, which also refuses `git filter-branch --force` (a purely local rewrite) and `git show -f` — and a rule that blocks unrelated commands gets routed around until it means nothing. The example now reads `\bgit\b[^\n]*\bpush\b[^\n]*--force`, and the docs say plainly that a project needs no force-push rule of its own now that dev-flow confirms it.

## [0.49.1] - 2026-10-21

### Fixed

- **A `cd ~/<worktree> && git commit` was judged from the session cwd and refused as a commit on the default branch.** The git guard took the `cd` / `git -C` target verbatim, and `path.resolve` treats `~/wt` as a relative path — it became `<session cwd>/~/wt`, where the branch probe could not answer. The probe then fell back to the session's own branch, so a legal worktree commit was blocked with "direct commits to main are forbidden": a message about a rule the command was never near. `~`, `$HOME` and `${HOME}` are now expanded where the directory is captured (any other `$VAR` stays literal — resolving it needs a shell, and guessing is how the wrong path appeared), the silent session-cwd fallback is gone (a directory git cannot answer for yields no verdict, and git itself fails there), and the commit refusal names the directory it judged so a future misjudgment reads as one.

## [0.49.0] - 2026-10-21

### Changed

- **The operator answers words; the agent runs the gates.** The stage hints injected into the model's context every minute ended with "ask the operator to run `/flow approve`" / `/flow verify`", which trained exactly the hand-off the skill forbids — the operator reading a command line instead of a question. The plan and implement hints now end with the checkpoint word and the gate the agent runs itself (`ask the operator Approve? in chat and run flow approve --confirmed`), and the every-turn rules line says outright that gates run through the flow tool, that the operator never types commands, and that `/flow` is their manual override. Same for the stage-context header's `/flow init` pointer.
- **README rewritten human-first, reference detail split into `docs/`.** It now leads with the idea (spec before code, gated phases, git hygiene, parallel worktrees) and a stage/gate diagram with what each gate refuses, one table of stage → what the agent does → the word it asks you, your checkpoint answers (`yes`/`no`/`yolo`/`no version`), what reflections are and what you do with them, and a short enforcement list. The gate table, playbook reference, full guardrail list, concurrency, headless contract and development notes moved to `docs/{gates,playbook,guardrails,concurrency,headless,development}.md` — moved, not rewritten, so nothing was lost in the move.

### Added

- **A bash segment whose head is `flow` is refused.** There is no `flow` CLI — gates live inside the session — but agents kept calling `flow status` in a shell, collecting an exit 127 with no pointer, and repeating the mistake. The refusal names the call that works (`flow {args:["status"]}`), the same shape as the `bashTimeout` hint. Matching is the head token of a masked segment: `grep flow status`, a `skills/dev-flow/SKILL.md` path and a commit message quoting a gate are arguments, not invocations; a project that really ships a `flow` binary calls it by path or through `npx` (see Limitations).

## [0.48.0] - 2026-10-21

### Changed

- **`flow verify` refuses a branch with nothing committed.** Checks describe the working tree, so an agent that committed nothing could ask **Verified?** about a state no gate had ever seen — the first hard commit wall was `flow finish`, long after the answer. The gate now counts the branch's commits over its merge base with the default branch (local refs only, so it stays offline-safe) and refuses at zero **before** build / `dev` / health spend minutes on a deploy; a branch whose merge base cannot be resolved prints `commits: unknown` and is never blocked on a measurement failure. Every verify line now names `commits: N ahead of <default>, M uncommitted path(s)` alongside what it ran, so the operator sees what they are approving — uncommitted paths are reported, not gated, so fixing something the operator spotted still costs a re-verify and not a commit ceremony. `--docs` features follow the same rule.

## [0.47.0] - 2026-10-21

### Changed

- **`release --no-version` now ships merge + changelog instead of skipping both.** The flow still cuts no version, tag or forge release, but the Release? gate refuses until the branch changes the changelog — the entry rides under `Unreleased` until the next versioned release folds it. The versioned gate grew the matching rule: it refuses while the `Unreleased` section (`## Unreleased` / `## [Unreleased]`, nested `###` sub-headings included) still holds entries — several `--no-version` flows accumulate there and a full release must gather them under its new version heading. `release.changelog` defaults to `CHANGELOG.md` (set it empty in project.md to opt out); with no changelog file at all an unversioned release is refused, since its changelog line is all it ships.

## [0.46.3] - 2026-10-21

### Fixed

- **Skill release step now forbids `gh pr merge --delete-branch`** — it aborts with "'main' is already used by worktree" whenever the default branch is checked out in the main checkout (hit in two consecutive flows), and `flow finish` deletes the merged feature branch on proof anyway.

## [0.46.2] - 2026-10-20

### Changed

- **Reflection is now part of every finish.** Before `flow finish` deletes `.dev-flow/<slug>/` and the session context with it, the agent runs the end-of-session reflection and parks real issues via `flow reflect`. With issues parked the closing question becomes **Fold? Fix? Drop?** (fold = queue them in `reflections.md`, fix = route them now via `flow doctor`, drop = discard) and its answer replaces **Finish?** — no second question; with nothing parked, Finish? stays as before.

## [0.46.1] - 2026-10-20

### Changed

- **The skill now states the rules the plugin only enforced silently.** Every shell call must pass an explicit `timeout` (the `bashTimeout = require` guard, shipped in 0.45.0, was undocumented in the skill). Checkpoint grammar is enforced: the agent asks the one-verb question (Approve?/Verified?/Release?/Finish?) in plain chat, mentions that **yolo** is an available answer, and runs the gate when the operator answers — it never routes the operator to a `/flow` command at a checkpoint. `skills/dev-flow/SKILL.md` was also compacted ~18% with every rule kept: the checkpoint/`--confirmed`/mode-grant grammar that was stated up to four times now lives once in the ground rules, and rationale prose was trimmed.

## [0.46.0] - 2026-10-20

### Fixed

- **A type error shipped in 0.45.2 because nothing typechecked.** The compaction takeover passed pi's `ProviderHeaders` (values may be `null`) into `compact()`, which takes plain string headers — `npx tsc --noEmit` failed on main and every gate stayed green, because tier-1 was only `npm test`. Null headers are dropped at the call site and `npm run build` (`tsc --noEmit`) is now a script; add `build = npm run build` under `## implement` in your playbook to gate on it.
- **Deleting flow state was not blocked; reading it was.** The state guard matched one path shape plus a loose verb list: `rm -rf .dev-flow/<slug>` (state *and* plan, gitignored, unrecoverable) and `cd .dev-flow/<slug> && mv state.json /tmp/bak` passed it, while `jq -e .stage .dev-flow/x/state.json` — a read — was refused for a `-e`. Both tamper checks now share one per-segment, target-based verdict (the same shape the playbook check learned in #53): the folder, the feature directory and `state.json` are owned, reads and backups stay free, and the block message names what was actually touched. Writing state files is now atomic (tmp + rename), so a kill mid-write no longer truncates a feature out of existence.
- **`flow init --force` overwrote the operator playbook with no confirmation and no backup** — an agent that misread a doctor finding could replace every `flow-guard` rule, checklist item and piece of guidance with a detection draft. It now needs the operator's word (`--confirmed`, or one confirm dialog for a human) and every sanctioned playbook overwrite keeps the previous file as `project.md.bak`.
- **A release could be recorded from tags that never left the laptop.** When `git ls-remote` failed (offline, no ssh agent) the tag list silently fell back to local tags, so `release-done` declared a release whose tag had not been pushed. An origin that exists but cannot be asked now refuses both release gates.
- **`mdDigest` skipped `## pre-release` entirely** — `buildDraft` writes `versionFile`/`versionTag` there, so the init dialog never showed the version rules, the tag pattern or that stage's checklist items. Pre-release now renders like release.
- **`<!-- operator notes -->` in project.md were injected as stage guidance** on every turn of every session (this repo's own `<!-- tier-3: standing guidance -->` placeholder included). HTML comments are inert again; real prose still injects.
- **`flow test` / `flow health` pointed at `.dev-flow/project.json`** — a file the plugin no longer reads and the guard refuses to create. Both messages now name `## implement` in project.md.
- **A failed `ctx.compact()` left the in-flight mark set**, switching off flow-aware self-compaction (and the takeover) for the rest of the session.

### Changed

- **Gates follow the session claim.** Passing another live session's slug to `flow approve`/`verify`/`finish` is refused with "flow use <slug> takes it over explicitly" — before, two sessions drove one feature and clobbered each other's state file, which is exactly what claims exist to prevent.
- **`deny`/`confirm` rules now see write-capable read-only heads**: `find -delete`, `find -exec …`, `sort -o FILE` and `awk 'BEGIN{system(…)}'` no longer slip past the read-only skip list, while `grep "git push --force" docs/` stays a search.
- A plan-stage session may only write inside **its own** `.dev-flow/<slug>/` — it can no longer edit another feature's plan and let that feature's approval gate accept text it never wrote.
- The bash guard parses each git segment once instead of four times, and `featureRefs` is built once per call.

### Removed

- The duplicate `StageCheck` interface in `projectmd.ts` (core's is imported) and the always-empty `findings` field of `loadProject`, which nothing read.

## [0.45.2] - 2026-10-20

### Fixed

- **A flow-bound threshold compaction deadlocked the session instead of compacting it.** The takeover awaited `ctx.compact()` from inside `session_before_compact` — but pi's `compact()` opens with `abort()` + `waitForIdle()`, and the run awaiting the hook can only go idle once the hook returns: a full cycle. The summarize request was never issued (nothing ever reached the provider), no compaction entry landed, the UI spun on "Compacting…" forever, and Stop could not free it — the takeover ignored the very abort signal compaction events carry. The unit test mocked the exact `ctx.compact` call that deadlocked, which is how a 100%-deadlocking takeover shipped. The takeover now never re-enters `compact()`: it calls the same `compact()` pi itself calls — same split-turn merge, file lists and structured prompts — with the flow-aware instructions and the event's signal, and returns the summary through the event's custom-compaction channel, which pi appends itself (no cancel dance; Stop now really cancels the summarize call). Any takeover failure returns `undefined` and pi's own compaction proceeds — a broken takeover can no longer block compaction at all. The rewritten test drives the real path through a one-line seam and asserts auth and signal forwarding, the fallback, and that a failed takeover releases the in-flight mark.

## [0.45.1] - 2026-10-20

### Fixed

- **A redirect to somewhere else is not a write to the playbook.** The playbook guard's loose fallback tested a verb list whose first term was a bare `>`, so *any* segment that merely mentioned `.dev-flow/project.md` was refused the moment it contained any redirect at all — it blocked `gh pr create --title … --body "…prose about the playbook…" 2>&1 | tail -1` during the 0.45.0 release, and would have refused `> /tmp/out.log` just as happily. The dangerous form was never the problem: a redirect whose target *is* the playbook (plain, quoted, or inside a `sh -c` payload) is caught by the dedicated check two lines earlier, so the fallback now looks for write **tools** only (`tee rm mv cp sed -i truncate dd python node`) and ignores redirection. Reads, backups and heredocs that discuss the path keep passing exactly as before; `> .dev-flow/project.md`, `>> '.dev-flow/project.md'`, `sh -c "echo x > .dev-flow/project.md"`, `tee` and `truncate` into it still refuse — and the new test fails against the old pattern, so the fix is pinned from both sides.

## [0.45.0] - 2026-10-20

### Changed

- **BREAKING: a shell call must state its own timeout** — `bashTimeout = require` is the new default. v0.43.0 started arming a deterministic class default whenever a call arrived without one, which ended the hangs but left the call line looking unarmed: the value is written into `event.input` by the `tool_call` handler *after* the transcript recorded the call, so neither operator nor model ever saw a `timeout` on it — a bare call read as "nothing will kill this". Now the call is **refused** until the model states one, and the refusal quotes the exact number the class table would have armed (`pass an explicit timeout on shell calls — the class default here is 900s …`), so the retry is a one-token fix and every shell call in the transcript shows the timer that is really running. The silent injection stays in place underneath both modes and is what protects a project that opts back — `bashTimeout = inject` in `## global` restores the 0.43.0 behaviour exactly. A session with no `.dev-flow/project.md` cannot opt out (no playbook to put the key in), so it applies to every agent loading this build; for that reason the guard is judged **after** the project's own `flow-guard` deny/confirm rules — an operator deny still answers with the operator's reason even on a call that forgot the timeout. The injected value also finally has a test asserting it lands on `input.timeout`: the smoke suite drove this handler for guard verdicts for two releases without ever checking the injection reached the call.

## [0.44.0] - 2026-10-20

### Added

- **The plan stage now teaches the mockup harness, not just the gate** (#70). Step 4 of the plan stage said "build mockups, render them, embed them" — correct as a gate, silent about the tool, and an agent mocking *stateful* UI paid for the gap: ~20 render attempts in one session, a List-view shot showing a control the real code hides, an "after" shot of a stale teardown state, renders written as bare filenames (prose, not `![]()` — broken links the operator flagged twice), a shared chromium profile leaking localStorage between shots, and below-the-fold regions coming back blank because a headless shot always captures from the page's top-left. Step 4 now carries the checklist that makes those impossible to hit blind: an embed is the image syntax and every tag is re-checked against the filesystem before Approve?; a component question gets a **static strip** against the project's real stylesheet instead of driving the app's state machine through the harness; nothing scrolls, so hide what is above the region or render a strip; one fresh profile dir per intended UI state; a shot of planned behavior must show it and be captioned as such; freeze the app's own repaint to catch a transient state (an inline editor); and when the harness fights the same shot twice, verify that state via DOM/code and move on — screenshots are a spot-check, not a test loop. Step 4's first sub-bullet, which rendered inside its sentence, is fixed on the way.

## [0.43.1] - 2026-10-20

### Fixed

- **`flow reflect` files notes where it says it does** (#69). `appendReflection` rebuilt `reflections.md` from two buckets and re-derived the bucket of **every existing line** from an inline `(plugin)` marker — which new-style items never carry, because the `## playbook` / `## plugin` heading above them is the only information. So each write re-moved the whole `## plugin` section into `## playbook` (a both-sections note then showed up twice under `## playbook`, and a checked-off plugin item wandered off too), and a file whose playbook section was empty lost its plugin items on the next reflect — while the printed `reflected (plugin)` line was the only feedback the agent got, and it was wrong. A heading is now authoritative for the lines under it, order is preserved and nothing relocates; an identical note already open in a section is not written there again (the call reports `already reflected (duplicate)` instead, and a checked-off note may be reported again when it comes back). Items above every heading keep the inline-marker reading, so the legacy flat-file migration is untouched. An unbound session also stopped signing notes `— - <date>` — no slug now means no slug, `— <date>`.

## [0.43.0] - 2026-10-20

### Added

- **Shell calls can no longer hang a session forever** (operator request). pi arms its kill timer only when the model passed a `timeout`, and it omits one in ~75% of calls — this host's session logs showed hangs of hours (`gh pr merge` waiting on a prompt, `curl` to a dead port, `git push` on a credential prompt, foreground watchers). The `tool_call` handler now injects a **deterministic class default** whenever a shell call has no timeout, and clamps explicit ones to 1,800s: 30s quick inspection (ls/grep/`git status`) · 120s local git and anything unrecognized · 180s network (`git push`, curl, gh) · 300s containers/services (docker, systemctl) · 900s builds/tests/installs · 1,200s watchers (`gh run watch`, `logs -f`, `compose up` without `-d`). Compound commands split on `&&`/`;`/`|` and the slowest class wins; wrappers (`cd`, `export`, `sudo`) don't count. The numbers come from the measured duration distribution (99% of no-timeout calls end under ~70s; real builds under ~400s), so a premature kill is rare and self-correcting — the model sees `timeout:` and reruns with an explicit value. Sensible explicit timeouts pass through untouched. The policy applies to every session that loads the package, flow-bound or not.

## [0.42.0] - 2026-10-19

### Added

- **Machine surfaces for headless orchestrators** (driving dev-flow from a remote agent via a Pi SDK session). `flow status --json` answers the prose view as stable JSON — bound slug plus per-feature stage, mode flags, branch, worktree, approvals, checks (name→ok) and the next hint — parseable in every case, an empty repo included; `flow help --json` returns the gate contract as data (the command list split from the one `GATE_HELP` source, the checkpoint questions, the flag names) so an orchestrator learns the interface without grepping prose. Both are additive: the human views are unchanged.
- **`NEEDS-OPERATOR` refusal marker.** Every no-UI refusal that needs the operator's word now starts with the stable token `NEEDS-OPERATOR <Question?> — …` (the four checkpoint gates, and a project flow-guard `confirm` rule met without UI). A remote driver routes on the token — relay the question, then re-run the gate with `--confirmed` — instead of string-matching prose that is free to drift. The human-readable sentence follows the marker unchanged.
- **README: “Driving dev-flow from an orchestrator (headless)”** — the refuse → relay → `--confirmed` loop, the honor-system trust of `--confirmed`, one-session-one-feature binding for reconnecting drivers, long-gate timeouts, check invalidation and version skew, and the read-only-safe command set.

## [0.41.0] - 2026-10-19

### Added

- **yolo works at any gate** (operator request). Until now `“you said yolo” could only be recorded at Approve? (`approve --yolo`); saying yolo later meant answering every remaining checkpoint one by one. Now **every state gate accepts `--yolo`** — `verify --yolo --confirmed`, `release --yolo --confirmed`, `finish --yolo --confirmed` answer that question and pre-confirm all later ones, so “yolo” at Verified? runs verify → release → release-done → finish to the end with no further questions. `--yolo` without `--confirmed` is refused — the flag is the operator's word, never self-granted. Guidance attached to the yolo word (“yolo, create a patch version release”) is a binding directive for the gate chain, and the YOLO stage guidance now spells the chaining rule out to the agent. Checks and guardrails stay fully enforced: tier-1 gates, version/changelog validation and flow-guard `confirm` rules are untouched by yolo.

## [0.40.0] - 2026-10-19

### Added

- **Roadmap: a flow-aware backlog of future features** (operator request). `.dev-flow/roadmap.md` is a gitignored `- [ ]` checklist of features to build later — advisory like `reflections.md`, it never gates. `flow roadmap` lists the open items numbered; `add "<feature>"` appends one; `pick <n> <slug>` stamps open item *n* with the slug and prints the `flow start` line (one verb — it starts nothing itself), and when a flow with that slug reaches `finish`, **the stamped item checks itself off** (`— done: <date>`) — a picked feature closes its backlog line with no extra ceremony; `done <n>` checks off by hand for items shipped outside a flow, `tidy` drops the checked lines. The open count is surfaced in `flow status` (including the no-features answer — a backlog is most useful before a flow exists) and in the per-turn session context, bound and unbound; direct edits of the file are equally fine.

## [0.39.2] - 2026-10-19

### Fixed

- **A failed forge release can no longer slip past the flow** (#63). `release-done` created the forge release *advisory* — a failed `gh`/`glab release create` printed `github release skipped: <error>` and the release was recorded anyway; an operator who skimmed the line finished the feature with a tag but no release page. A failed create now **stamps the flow state** (`forgeReleaseSkipped`, cleared by a successful re-run of `release-done`) and **`finish` names it in the Finish? question**, in the no-UI refusal and in the `--confirmed` output — intentional skips (`--no-release-create`, `release.releases = false`, `forge = self`) stay silent, because declining is the operator's call, a failure never is.

## [0.39.1] - 2026-10-18

### Fixed

- **Every argument that reaches `/bin/sh` is now a real shell literal** (the #51 leftover, from an open reflection). Gates built commands with `${JSON.stringify(x)}` — JavaScript quoting, which `/bin/sh` strips before expanding what is inside: an annotated tag whose body held backticks had its code spans *executed* by `gh release create` (v0.37.1), a semicolon killed it outright (v0.38.0); the #51 fix had quoted the notes on the way in, not the way out. A `sq()` helper (POSIX single quotes, `'\''` for embedded quotes) now escapes all 19 such embeddings — release commands, tag lookups, worktree and branch paths, remote refs — and the smoke round-trip runs a tag body full of backticks, `$()` and `;` through real `/bin/sh`, asserting it prints verbatim and nothing runs.

## [0.39.0] - 2026-10-18

### Fixed

- **The compaction pacing now counts the way pi counts** (operator report). The 0.35 safe-point compaction compared against the *built-in* `reserveTokens` default while pi compares against the effective one — settings and per-model overrides included. Any reserve above 16384 ate the 16 KiB margin directly; above 32768 pi's threshold sat *below* dev-flow's and always won. The trigger now reads the effective reserve through pi's own `SettingsManager`, and a `compaction.enabled = false` in settings is honored — dev-flow no longer compacts behind an operator who turned auto-compaction off. A malformed compaction setting bails the check instead of crashing every turn end.
- **Safe points at pi's frequency.** pi checks its threshold between *every* turn, after tool results land; dev-flow only checked after a gate and when a run settled — a long implement run without a `flow` call got no check, and one fat tool batch (two 50 KB-capped reads already approach 16 KiB) jumped past the margin mid-run. `turn_end` is now a safe point too.
- **A forced threshold compaction gets taken over.** The chat-only states (open tier-2 dialog, undigested plan discussion) deliberately never self-compact — but pi force-compacted that same transcript blind, and the plan dialog is the most token-hungry state there is. `session_before_compact` now redoes a threshold compaction with the flow-aware instructions (awaited before cancelling pi's, so it never races `prepareNextTurn`; if ours fails, pi's proceeds). Overflow recovery is left alone — cancelling it would drop pi's compact-and-retry.

## [0.38.0] - 2026-10-18

### Fixed

- **The guards read commands, not prose.** `bashSegments` split on `;`, `|`, `&` and newlines without respecting quotes, so every line inside a quoted argument became a segment of its own: a `gh pr create --body "…"` whose body discussed a commit was refused as a main-branch commit, and `playbookTamper` — matching a write verb anywhere in a segment against the playbook path anywhere else — refused a PR body that quoted a copy of the playbook. Both fired during the v0.37.0 release, on the text describing the fix. Splitting now respects quotes, and quoted argument contents are masked before the playbook check, so the operator's words about a command are data.
- **A wrapper cannot carry a git command past the guard.** `sh -c "git push origin main"` used to slip through: the guard only recognised `git` as the first word of a segment. Segments whose head executes its argument (`sh`, `bash`, `node`, `python`, `env`, `xargs`, `sudo`, …) are now judged on their payload, and their quoted text stays code rather than being masked. Unbalanced quoting keeps the old plain split, so a stray quote cannot be used to hide a command either.

## [0.37.1] - 2026-10-18

### Fixed

- **`flow version` says which build is running.** A session keeps the code it loaded at start while the manifest on disk moves past it after a release, so a long-lived session reported the new version while executing the old gates — twice in a row that meant shipping release notes generated by the previous session's broken code. `flow version` now names both when they disagree (`dev-flow 0.37.0 … — but this session runs 0.36.0; /reload to run 0.37.0`), `flow release-done` prints the same warning before it publishes anything, and the skill tells the agent to stop and ask for `/reload` instead of releasing from behind.
- **Release-stage checklist items are no longer uncatchable.** No gate records a `release`-stage confirmation, so a release-stage item nagged from `release-done` to `finish` with nothing able to mark it handled, and the checklist itself vanished at the last objective gate. `release-done` now lists the still-open release-stage items, and the nag says plainly that the operator's **Finish?** answer is what closes them.

## [0.37.0] - 2026-10-18

### Fixed

- **The playbook-tracking chore finally has a legal path** (#53). `flow doctor` said *`.dev-flow/project.md is not tracked in git — git add -f .dev-flow/project.md`* while every route to doing it was closed: commits on the default branch are forbidden with no flow bound, and a docs flow's worktree cannot contain a file that is untracked in the checkout it was cut from. A commit whose **only** change in that checkout is the playbook is now allowed — tracking the operator's playbook is setup, not feature work — and any other dirty path closes the lane (`--amend` never uses it: that rewrites the default branch's history). Doctor, `flow init` and the skill now print the command that works: `git add -f .dev-flow/project.md && DEV_FLOW_ALLOW_MAIN=1 git commit -m "track project.md"` (the env prefix is for the installed hook only).
- **The playbook guard no longer blocks reads and backups** (#53). `playbookTamper` matched a write verb *anywhere* in the command against the path *anywhere else*, so `cp .dev-flow/project.md /tmp/project.md.bak` — the safety copy to make before a write — was refused, along with `grep -e health .dev-flow/project.md`, `git ls-files --error-unmatch .dev-flow/project.md` (a bare `-e` in the verb list), `sed -n 1,10p …` and a `cat > /tmp/issue.md` heredoc that merely mentions the path. Writes are now decided per segment and by target: redirect into the playbook, a copy/replace verb whose destination is the playbook, or a real write tool (`python -c`, `node -e`, `sed -i`) — everything else reads.

## [0.36.0] - 2026-10-18

### Fixed

- **`release-done` publishes the version the release gate approved** (#52). The `release` gate read the manifest under the feature worktree, `release-done` read it from the main checkout — so a main checkout whose default branch was still behind republished the *previous* version, its `release.artifact` probe verified the previous artifact, and the gate reported `Artifact verified.` while nothing new shipped (this happened in the wild: a `v0.9.0` release came out as `v0.8.1`). The gate now stamps its validated version into the flow state (`releaseVersion`) and `release-done` publishes exactly that; the artifact line names what it probed (`Artifact verified for 0.9.0.`).
- **Tags are judged by what origin holds, not by one clone** (#52): "already tagged" and "the tag exists" now come from `git ls-remote --tags origin` (local tags only when there is no remote), and a release older than the newest matching tag on origin is refused outright — `v9.9.9 is already tagged — refusing to release v9.9.8 behind it`.
- **Forge release bodies stopped being shell errors** (#51). `git tag -l --format=%(contents)` is a `/bin/sh` syntax error (the unquoted `(`), and `sh()` folds stderr into its output, so `/bin/sh: 1: Syntax error: "(" unexpected` became the stored release notes — on two repos, including dev-flow's own `v0.34.0` and `v0.35.0`. The format is now quoted, notes are taken only from a *successful* tag command, and a body that looks like a shell complaint is dropped and reported instead of published. When a tag carries no annotation (a lightweight tag silently produced an empty body), the body falls back to that version's `release.changelog` entry, and if there is none the gate says so: `no release notes (tag v0.9.0 carries no annotation … — tag with git tag -a)`.

## [0.35.0] - 2026-10-18

### Added

- **`healthWait` in playbook `## implement`** (#42): the seconds the post-deploy health probe may keep retrying — one immediate shot plus a retry every 2s, default 30, `healthWait = 0` restores the single shot. A service whose readiness lags its container start (a BFF answering `/readyz` only after its upstream connects) no longer needs a poll loop hand-written into the playbook, and the gate says how it tried: `health: PASS (curl … , 3 attempts)` / `gave up after 16 attempt(s), healthWait 30s`. `flow health` waits the same way; `flow check` stays single-shot — before any deploy there is nothing to wait for.

### Fixed

- **`approve` retries a setup that never succeeded** (#49). A failed `commands.setup` left the worktree behind and the next `approve` reused it in silence — "fix it and run approve again" was a no-op, and the damage (no `.env`, no `node_modules`) only surfaced later as an unrelated-looking `flow check` failure. Setup now stamps `setupAt` when it first exits 0 and reruns until it does.
- **A `--docs` feature runs no project command** (#49 #43). Docs mode's contract was always "no tier-1 checks", but `approve` still copied `.env` and installed dependencies and `verify` still built, deployed and probed. Now: `setup skipped (docs mode)`, `docs mode: project commands skipped (build/dev/health)` — and the verify prompt no longer claims a dev deploy is up for review when none ran.
- **`flow reflect "<note>" --confirmed` no longer pastes `--confirmed` into the note** (#43) — the flag belonged to the state gates and made the operator's own sentence in `reflections.md` read like a command line. A flags-only `reflect` is a bare reflect.

## [0.34.0] - 2026-10-17

### Changed

- **Status bar is emoji-only: `<stage glyph> <slug>` plus markers.** Stages render as 📝 plan, 🔨 implement, 🔍 pre-release, 🚀 release, with ⚡ patch, 📚 docs, 🎱 yolo and ⚠️ while a check fails — no `◆` anchor, no stage word, no theme stage color (color-emoji ignore `theme.fg`). `flow status` is now the spelled-out surface (`stage=implement`, the `[ui]`/`[yolo]`/`[no-version]` tags, the `flow=<ver>` stamp).

### Removed

- **The `ctrl+,` detail panel is gone** (overlay, shortcut, `STAGE_COLORS`). It needed a real terminal — `ui.custom()` is a no-op in RPC/web mode — so the footer and `flow status` are the only status surfaces now. README's Status bar line is the glyph legend.

## [0.33.3] - 2026-10-17

### Fixed

- **Stale section headers in `reflections.md` no longer duplicate.** Everything above the first item is the verbatim preamble, so empty `## playbook` / `## plugin` headers left there by an older rewrite were copied back on every append — headers multiplied with each `flow reflect "<note>"`. `appendReflection` now drops bare section headers from the preamble; the rebuilt sections below are the only headers.
- **Bare `/flow reflect` now executes instead of just rendering.** The command bar sends gate output as a display-only box with no model turn — for `reflect`, whose entire output is a work instruction for the agent, that meant the protocol printed and nothing happened. Bare `reflect` from the bar now triggers a model turn so the agent runs the protocol; every other command keeps the display-only behavior.

## [0.33.2] - 2026-10-16

### Fixed

- **`flow reflect`'s output now says so in the first line: it is a work instruction, execute it.** The protocol listed the steps but never told the agent to run them — an agent that only echoed the printed protocol looked like "the command did nothing". The preamble now opens with "this output is your work instruction: execute these steps now — do not echo the protocol and do not ask to begin."

## [0.33.1] - 2026-10-16

### Fixed

- **Release chores finally have a lane in the main checkout.** The bash guard blocked `git commit` on the default branch at **every** stage — including `release`, where the stage hint tells the agent to "commit and push the release chores in the main checkout" and pushing to the default branch is explicitly allowed: a dead allowance, since the commit to push could never be created. Commits on the default branch now carry the same stage exception as push and merge — only at stage `release` — and the release hint names the `DEV_FLOW_ALLOW_MAIN=1` prefix the installed pre-commit hook requires.

## [0.33.0] - 2026-10-16

### Added

- **`flow reflect` — the full session-reflection protocol.** Bare `flow reflect` prints what the agent must do at the end of a session and the facts it cannot guess: running plugin version, upstream repo, and the open `reflections.md` items with their routes. The protocol: review the session log in full (messages, tool calls, results); re-check every open item against the current playbook and **newer dev-flow versions** — dev-flow ships from git, so the probe is `git ls-remote --tags --sort=-v:refname <upstream> | head -1` against the running version, and a newer tag covering an item means recommending the operator update (`pi install git:github.com/<upstream>` + `/reload`) — check items off in reflections.md (gitignored, agent-editable); dedupe new findings against open items before queueing them; report playbook vs plugin items to the operator structurally; ask whether to fix now — yes: plugin items search upstream first (`gh issue list --repo <upstream> --state all --search …`, an author-addressed match is reported back, never re-filed; no match → `gh issue create` with a detailed description, session evidence and a suggested fix), playbook items go through `flow doctor` to their docs flow. The command writes nothing and runs no network calls — the protocol is the agent's, the facts are the plugin's. `pluginVersion` now also reports the manifest's upstream `owner/slug` (package.json carries a `repository` field).

### Removed

- **`flow doctor reflect "<note>"` — queue notes with `flow reflect "<note>"`** (same section routing by wording; plain `flow doctor` still reviews and routes open reflections). The old form lost its special case: `flow doctor reflect x` now prints a fresh-note investigation brief for an observation literally named "reflect x" and touches nothing.

## [0.32.0] - 2026-10-17

### Added

- **Guided setup on `flow init`.** A first init no longer writes a detection draft silently: it prints a **setup brief** — the detection report plus one question per knob detection cannot decide (git forge, version manifest and tag convention, automatic forge releases, registry artifacts like Docker Hub, the real test/build/lint/health commands, tier-2 items and prose). The agent relays the questions to the operator and applies the answers through the validated `flow init --write`; an interactive init can review the draft with one confirm dialog and write it there. Nothing touches disk before the operator confirms.
- **Forge support end-to-end.** New global key `forge = github | gitlab | self` (auto-detected from the `origin` URL at the moment of use when unset). `flow release-done` creates the forge release from the verified tag via `gh` or `glab release create` — and stays hands-off for `self`, where publication is manual. `flow finish` proves a squash-merged branch via `gh pr list`, or the GitLab API via `glab api projects/:id/merge_requests?source_branch=…&state=merged`, or ancestry alone — an unverifiable branch is still never deleted.
- **`flow doctor` reviews reflections and routes the fixes.** Bare doctor now lists every open `reflections.md` item with its section and a fix route: playbook item → a docs flow (`flow start fold-<topic> --docs --confirmed`), plugin item → an upstream issue in your repo or a patch/normal flow inside the dev-flow repo. It still never writes, never asks — CI-safe. `flow doctor "<observation>"` (new form) prints an investigation brief and a fix route for a fresh note without queueing it; `flow doctor reflect "<note>"` still parks raw notes.

### Changed

- **`.dev-flow/project.md` now lives in git** — the one tracked file under `.dev-flow/`. The self-ignoring `.gitignore` heals to `*` + `!project.md`, doctor finds an untracked playbook (tracking is `git add -f` — a root `.gitignore` may exclude `.dev-flow/` wholesale, and a tracked file outranks the ignore), and write discipline is enforced instead of conventional: the main-checkout playbook is blocked for agent edits and bash writes outright, and the worktree copy is writable only inside an operator-granted **docs or patch flow** — playbook updates go through the docs flow, with its gates as the confirmation.
- **`release.github` is renamed `release.releases`** (operator's call): the old key still parses, with a rename warning from doctor.

### Removed

- **`project.json` is gone.** It is no longer read at all (`loadConfig`/`mergeConfig` deleted); a leftover file is a doctor finding — fold the values into `project.md` and delete it. `flow init --write` was already the only sanctioned write path and stays it.

## [0.31.0] - 2026-10-15

### Added

- **`flow verify` re-probes the deploy it just made.** `flow check` records `health` PASS *before* the deploy, so a `commands.dev` that failed to restart the container, brought it back unhealthy, or left it serving the previous image used to walk through the gate on evidence about a container that no longer exists. Verify now runs the project's own probe — `commands.health`, or a `flow-check` block named `health` (`seedData` first when set) — right after a successful dev deploy, in the worktree, records it, and **refuses the gate** when it fails: `post-deploy probe FAILED (<cmd>):` plus the output tail. What "healthy and serving the expected version" means stays project knowledge, not plugin knowledge: the probe runs with the worktree as cwd, so the project's script waits for readiness and compares the served build stamp with `git rev-parse HEAD`. No new config key.
- **Success output names it**: `dev ran (bun run build:bff && docker compose -f docker/compose.yml up -d); health: PASS (./scripts/probe-dev.sh)`, or `health: none configured` — a missing probe is a notice, never a block (the gate must stay walkable for playbooks that deploy without a probe).
- **doctor finding**: `dev` deploy configured with no health check — verify cannot prove the deploy came back serving this build.

## [0.30.2] - 2026-10-15

### Fixed

- **`flow init --write` no longer claims `.dev-flow/ created` in a repo that already had it** (#39). The recursive mkdir cannot tell the two apart, so every init path — worst the agent-only `--write` path — printed a creation that never happened, and the agent went off to diff its own playbook for damage that had not been done. Creation is now reported only when the folder was really created; otherwise `--write` prints just `project.md written (operator-owned playbook)`.
- **`flow verify` says which commands it ran** (#38). `commands.dev` can rebuild an image and recreate a live container — minutes of work and a real side effect — while the only output was `verified … — entering pre-release stage.`, which read as if nothing had run. The gate now prints `build ran (<cmd>)` / `dev ran (<cmd>)`, or `dev: none configured`, on success and on the "verification needs the operator" path alike, and names the command in the Verified? prompt. Same precedent as `setup ran in the worktree (<cmd>)`; checks, guardrails and prompts are unchanged.

## [0.30.1] - 2026-10-14

### Fixed

- Documentation consistency: the extension header's stale stage/gate lists (missing `pre-release`, missing the `release` gate, "merged worktree" criterion), the skill playbook's operator-config rule now names `project.md` (legacy `project.json` noted as superseded), `flow help`/command description now show `start --force` and the `release-done` opt-out flags, the README status-bar bullet documents the mode markers (⚡/📄/🎱) and the `flow status` mode tags + `flow=<ver>` stamp; a dead v0.5.0 limitations line was dropped. No behavior change.

## [0.30.0] - 2026-10-14

### Added

- **`flow help`** (aliases `--help`, `-h`) prints the gate usage — answerable in any repo, at any stage, with no `.dev-flow/` (where `flow --help` used to fall into an unknown-subcommand error).
- **Version stamp at `flow start`.** Start prints the dev-flow build that created the feature and persists it (`state.flowVersion`); `flow status` shows `flow=<ver>` per feature — a stuck flow can now be read against the tooling that started it.
- **Unversioned release: `flow release --no-version`.** Default stays versioned (bump + tag). When the operator chooses it at the Release? step, the gate skips the manifest-bump and changelog requirements and `release-done` skips the whole version/tag/artifact machinery for that flow, recording the release with an `unversioned` note; status marks it `[no-version]`.
- **Yolo mode: `flow approve --yolo`.** The operator's word at Approve? pre-confirms every later gate question (Verified?/Release?/Finish?) so the agent drives the flow through without stopping. Tier-1 checks still block gates, and guardrails stay fully enforced — a flow-guard `confirm` rule still asks the operator. Status marks it 🎱; the stage context tells the agent not to re-ask.

### Docs

- README command table and the dev-flow skill playbook cover when "yolo" / "no version" in chat license the flags.

## [0.29.0] - 2026-10-15

### Added

- **`--docs` mode — the most relaxed release lane.** For docs-only work: no plan file (like `--patch`) **and no tier-1 checks** (build/lint/test skipped at verify and the release gate); worktree/branch discipline and the full release (version bump, changelog, tag, gate questions) stay untouched. Status marks it `📄` (patch keeps `⚡`).

### Changed

- **Relaxed modes are operator-granted, mechanically.** `flow start` refuses `--patch` or `--docs` without `--confirmed` — reusing the convention that `--confirmed` may only anchor a literal operator chat answer, self-selection is impossible: the agent proposes a mode, the operator grants it in chat, the gate enforces the grant. `--patch --docs` together is refused (exclusive). The skill playbook's checkpoint rule now names the failure it prevents: gate verbs and mode grants are plain chat only — a structured question-tool dialog is not an operator answer and never licenses `--confirmed`.
- **Clarify before drafting.** The plan stage opens with investigation, a preliminary direction presented to the operator in chat, a mode proposal with reasoning, and clarifying Q&A — only then is the plan drafted. Encoded in the skill playbook and the plan-stage hints; normal mode keeps enforcing the written `plan/*.md` at approve (it always did — this is what `--patch` used to skip, by operator grant only).

## [0.28.0] - 2026-10-14

### Changed

- **`/flow` output is a conversation message, not a popup.** Gate output (the command handler, the panel-mode hint, the no-feature notice) used to arrive as a `ui.notify` toast — easy to miss, gone on scroll, and colored severity nobody saw in time. It now goes through `pi.sendMessage({customType: "flow", display: true})`, rendering as a persistent `[flow]` box in the transcript in both the TUI and the web UI, with no model turn triggered. The gate confirmations, the `flow init` editor and the `ctrl+,` panel stay dialogs — they are operator input, not output.

## [0.27.0] - 2026-10-14

### Added

- **`flow finish` cleans the remote too.** Every release used to leave `origin/feat/<slug>` behind (a squash-merged repo accumulated one stale branch per release, each keeping the pre-squash commit line alive in every contributor's graph and making released work look unmerged). Finish now deletes the feature's remote branch — but **only on proof it was merged**: the branch is an ancestor of `origin/<default>` (merge-commit merges, repo-local), or `gh pr list --state merged` confirms a merged PR (squash merges, same advisory-gh posture as the GitHub release). Unverifiable branches are kept with the reason and the manual command in the output — never a silent delete, never a block on the release. No new config: the verification is the safety.

## [0.26.0] - 2026-10-14

### Changed

- **One release question.** The release stage asked the operator twice — `Release?` (pre-release → release) and `Ship?` (`release-done`) — but by the time `Ship?` came the PR was merged and the tag pushed: the answer ratified a fait accompli and could still only skip the advisory GitHub release. `flow release-done` is now **check-only**: it re-verifies (tag rendered from the manifest version, reachable from the default branch, present on origin, artifact check when configured), records the release and creates the GitHub release without a checkpoint; the surviving `Release?` dialog names its coverage ("Publishing starts: PR, merge, tag — release-done afterwards needs no further answer"). `--confirmed` is still accepted by `release-done` as a silent no-op; `--no-github-release` / `--no-artifact-check` stay operator-instructed-only, anchored on the chat answer. Checkpoints per release drop from five to four: Approve? / Verified? / Release? / Finish?.

## [0.25.0] - 2026-10-14

### Added

- **Session claims — auto-bind no longer silently joins a live session's feature.** A second pi session on the same checkout used to auto-bind onto the one unfinished feature and become its unwitting caretaker — a stray verification run could commit that worktree's work as its own. Every bind (`start`, `use`, auto-bind) now leaves a claim in the feature directory (`claim.json`: session key + pi pid). Auto-bind refuses a feature whose claim is held by a **live** process (pid probe; a claim from a dead process is void and gets replaced), and the unbound-session context names the blocked feature and its `flow use <slug>` takeover. An explicit `flow use` always wins and says so when it takes over from a still-running holder. Liveness is pid-only: pid reuse can at worst force an explicit `flow use` instead of an auto-bind — friction, never a wrong commit.

## [0.24.0] - 2026-10-14

### Added

- **`flow version` — which dev-flow is this session running?** Prints the plugin's own version and the directory it was loaded from, e.g. `dev-flow 0.24.0 (pi-dev-flow at /home/me/.pi/agent/npm/node_modules/pi-dev-flow)`. The number comes from the nearest `package.json` named `pi-dev-flow` above the loaded extension module, so a session dogfooding a checkout and a session on an installed release can be told apart at a glance — previously the only way was digging through pi settings. Read-only like `doctor`: no stage, no `.dev-flow/` required, nothing written. It reports the **plugin's** version, never the project's `versioning.file` version the release gates use.

## [0.23.0] - 2026-10-14

### Added

- **The `pre-release` stage — a checkpoint before anything publishes.** `flow verify` now lands in `pre-release`, where the release preparation happens as worktree work: `/ponytail-review` + fixes, docs, the version bump, the changelog. The new **`flow release`** gate — the one **Release?** question — hands over to `release` only when the tier-1 checks are re-greened after those prep edits, the manifest version parses and is **ahead of the last tag**, and the changelog (when configured) mentions the version. The operator sees the PR summary, the version and the changelog entry *before* the PR, merge and tag start; the `release` stage now only publishes.
- **`flow finish` asks Finish?** — one unconditional operator question before the cleanup, called after every safety check so it is never wasted; commits that look unmerged (squash merges) are called out inside that same question.

### Changed

- The machine is now `plan → implement → pre-release → release → done`. The guards confine `pre-release` to the feature worktree exactly like `implement`; pushing to or merging into the default branch still requires stage `release`.
- project.md gains `## pre-release` (prose, checklist items, and the `versionFile`/`versionTag` keys; existing `## release` keys keep parsing unchanged so old playbooks are untouched), and `flow init --draft` generates the new section.

## [0.22.0] - 2026-10-14

### Removed

- **`flow exempt` — there is no bypass any more.** In a repo with a `.dev-flow/`, every request goes through `flow start`/`flow use`: the command, the `◆ exempt` status marker and the write-guard hole it opened are gone. The `flow-guard` rules in project.md `## global` remain the operator's valve, and they now run **ahead of** dev-flow's own verdicts on edit paths too (they already did on bash) — so a `protect`/`forbid` rule reports the reason you wrote instead of a stage complaint.
- **The `cleanup` and `deploy` commands, and their stages.** The machine is now `plan → implement → release → done`: `flow finish` closes a released feature in one step, so the flow has one closing door instead of three that had to be walked in order. `release-done` records the release and no longer auto-removes the worktree, branch and feature dir.
- **`init --yes`** — documented as the CI fast path, never read by the code: a non-interactive session already is the CI path.
- **`commands.deployNote`** — it lived in the `## deploy` playbook section, which went with the stage. Production deployment stays manual, out of scope and never asked about.

### Added

- **`flow finish [slug]` — the closer.** It refuses until `flow release-done` has recorded a release, then requires the main checkout to be **clean and pushed** to `origin/<default>` (an uncommitted changelog or a local-only release commit is exactly what it protects against), removes the worktree and branch — asking only when commits look unmerged, e.g. after a squash merge — and deletes `.dev-flow/<slug>/`. Abandoning an unreleased feature is still `flow abort`.
- **`flow doctor reflect "<note>"` — the suggestion queue, filed by target.** `reflections.md` is now a document with up to two sections: `## playbook` (what to change in your playbook) and `## plugin` (what to change in dev-flow). The note's wording decides where it lands, a note about both goes to both, legacy flat `- [ ] (plugin) …` lines are bucketed and their inline marker dropped on the next write, and whatever the operator wrote above the first item is kept verbatim.

### Changed

- Advice is parked where it is reported: the top-level `flow reflect … [--to playbook|plugin|doctor]` is gone, `flow doctor reflect "<note>"` is the one form (`flow doctor` on its own still only reports and never writes).

## [0.21.0] - 2026-10-14

### Changed

- **This checkout now loads its own working extension, and always will.** `.pi/extensions/dev-flow.ts` is a committed one-line re-export of `extensions/dev-flow.ts` instead of an untracked hard link that a `git pull` silently left behind. A fresh clone of dev-flow needs no setup to dogfood itself, and after any merge or pull new sessions run main's current code — nothing to re-run. (A symlink cannot be used here: pi resolves a module's relative imports from the link's own directory, so the extension's `../src/core.ts` would not resolve.)

### Added

- **`flow doctor` now flags broken dogfood wiring**: in a `pi-dev-flow` checkout, a missing `.pi/extensions/dev-flow.ts` — or one that no longer re-exports `../../extensions/dev-flow.ts` — is a finding, because sessions in that checkout would silently load nothing (or stale code).

## [0.20.0] - 2026-10-14

### Added

- **`flow doctor` — the doctor as an endpoint, not a side effect of `flow init`.** Findings on demand: playbook drift and dead commands/scripts, ghost feature dirs, orphan worktrees and branches, open reflections — printed as `doctor: N finding(s)` plus one line each, or `doctor: no findings — playbook, flow state and git layout are consistent`. It writes nothing, asks nothing and deletes nothing, so an agent or a CI job can run it at any stage with no flow bound; `flow init` stays the fix path, the one that can write.

### Changed

- `flow init` **without a UI prints the findings it computed** (the `--yes`/CI path said "the doctor ran" and showed nothing).
- `flow status` runs the cheap probes even when no feature is unfinished — it used to return `no features` before reaching them — and points at `flow doctor` for the full list.
- The git consistency probe no longer flags an active feature's own branch as an orphan: `git branch --list` marks worktree-checked-out branches with `+ ` and only `* ` was stripped, so the marked name never matched the owned set.

## [0.19.1] - 2026-10-14

### Added

- **The doctor finds ghost feature dirs and offers to remove them.** A `.dev-flow/<slug>/` holding a `plan/` with no `state.json` — a feature closed by hand before auto-close existed, or an interrupted `flow start` — was invisible: `flow status`, the guards and auto-bind all key off `state.json`, so the clutter was only findable by eye. `flow status` now counts it as a doctor finding and `flow init` offers to delete exactly those directories, one confirm, with the plan files called out as unrecoverable; decline keeps them, and with no UI nothing is deleted (the finding says how to do it by hand). Live features, `cleanup`/`deploy` leftovers and `project.md` are untouched by construction.

### Changed

- The status warning reads `⚠ doctor: N finding(s) — run flow init` instead of `⚠ project.md:`, since findings now cover flow state as well as the playbook.
- Internal: `loadProject(dfDir)` dropped its never-read `root` parameter.

## [0.19.0] - 2026-10-14

### Added

- **`flow-guard` — the playbook carries the project's own safety rules**, so an adopting project can delete its own guard extension. A ` ```flow-guard ` block in `## global` of project.md holds `deny`/`confirm` rules (JS regex over one shell segment of a bash command) and `protect`/`forbid` rules (a repo-relative edit/write path; a directory covers its subtree, files that do not exist yet included). `deny`/`forbid` block outright; `confirm`/`protect` ask the operator and block when no UI is present — a hidden confirmation is not a confirmation. Every rule carries a ` :: <why>` reason that shows up verbatim in the block, and a bad regex is a hard finding so `flow init --write` refuses the file. Enforcement reuses the existing tool-call guards (rules cover `docker`/`gh`/everything, not only git), runs at every stage, and is not lifted by `flow exempt`. Read-only segments are skipped, so `grep "git push --force" docs/` searches instead of pushing.

### Fixed

- **`flow init` no longer destroys a hand-written project.md.** The doctor's refresh regenerated the file from detection + config, which silently reverted hand-set keys (`versionTag = {version}` → `v{version}`) and deleted every tier-3 prose line and extra checklist item — and its confirm could be answered by an agent driving `flow init` through the `flow` tool. The refresh is now refused outright when the current file has lines a regenerated draft cannot reproduce: it prints the findings plus the lines it would drop. `--force` stays the deliberate overwrite.
- **`commands.setup` now runs** — once, inside a freshly created worktree at `approve`, which is where `cp docker/.env` + `bun install` belong; a failing setup fails the gate instead of approving an unusable worktree. `commands.run` was documented as if executed and never is: it is now documented as advisory (the agent starts the app with it for the running-and-healthy walk).
- **Doctor stopped flagging worktree-relative paths forever**: command arguments are only probed as repo-root paths, so `cp -n ../../docker/.env` — correct relative to the worktree the check runs in — is no longer reported as a missing file.

## [0.18.0] - 2026-10-13

### Added

- **Compact-aware**: when context nears pi's auto-compaction threshold, dev-flow now compacts *itself* at a safe point — right after a gate wrote state to disk, or when a run settles — with flow-aware summary instructions (slug/stage-aware; keeps operator answers, uncommitted-change rationale and next action verbatim). It never self-compacts while chat is the state: an open tier-2 dialog or a plan discussion not yet in `plan/` blocks it. If pi force-compacts anyway (threshold/overflow while a feature is bound), a pacing note lands in `reflections.md` for the operator — advisory, never a gate.

## [0.17.0] - 2026-10-14

### Changed

- First `flow init` writes `.dev-flow/project.md` immediately — the pre-write editor/confirm dialogs are gone. The review loop moved onto the file: confirm as-is, or say what to change; the skill tells the agent to ask one short question per knob, apply answers via `flow init --write`, and re-present until confirmed

### Kept

- Doctor mode (existing playbook) still confirms before refreshing — it must never silently overwrite hand edits; `--draft` prints without writing; `--force` remains the deliberate overwrite

## [0.16.1] - 2026-10-14

### Fixed

- `flow init` confirm dialog is now human: one line per phase with real values (commands quoted, checklist items and guidance verbatim, rendered tag pattern, whether a GitHub release is created, which artifact check runs) instead of parser notation (`set: file, pattern · prose`); states plainly what Cancel does and where to read the full file first
- `flow init --draft` — referenced by the docs since v0.9 but never implemented — now prints the draft (or the current file in doctor mode) and writes nothing; tool help lists `--draft` and `--patch`

## [0.16.0] - 2026-10-14

### Added

- `flow start <slug> --patch` — chore releases with reduced paperwork: no plan document (the one-line start description is the plan); approve, worktree discipline, tier-1 checks, verify, tagged release and audit trail unchanged. Status marks patch features with an amber marker. (Folded reflection: release-patch shortcut)

## [0.15.2] - 2026-10-14

### Changed

- `flow abort` at plan stage (nothing approved) removes the feature dir outright — a kept-over plan-stage state dir stayed "unfinished" forever and the one-unfinished-feature auto-bind resurrected the ghost into every unbound session

### Fixed

- Per-segment git guard: each git command in a chain is judged by the branch of the directory it actually runs in (incl. its own `git -C`); previously the last `cd` in a compound command set the verdict for all git calls, blocking legitimate worktree commits (hit two real releases) and weakening mixed-chain checks symmetrically
- `git checkout -b feat/x` in the main checkout is now blocked like a plain checkout of a feature branch
- `flow init` reports when an existing pre-commit hook prevents installing the dev-flow hook (main commits outside Pi are then unguarded)
- `flow` tool description matches its actual subcommands (shared const with the help line)
- Docs: the `dev` command must background and exit — `flow verify` waits for it (15-min cap)

## [0.15.1] - 2026-10-14

### Changed

- One-word checkpoints: gates ask **Approve? / Verified? / Ship?** — the verb doubles as the operator's answer; dialogs carry the same verb with just enough context, cleanup still asks only when unsafe, deploy stays silent

## [0.15.0] - 2026-10-14

### Added

- `release.artifact` playbook key: `release-done` verifies the published artifact (any command — `docker manifest inspect`, registry `curl` — with `{version}`/`{tag}` placeholders) after the tag lands on origin; failure blocks the release; `--no-artifact-check` skips once (operator's call, audited). Set = every tag must show its artifact; unset = none

### Changed

- `release-done` refuses local-only tags: the tag ref must exist on `origin` (`git ls-remote`) when a remote is configured — `git push --follow-tags` silently skipping lightweight tags was producing releases that never existed upstream
- Doctor flags an implement stage whose tier-1 gates nothing (no test, no health, no `flow-check`)
- SKILL: annotated tags with explicit `git push origin v<ver>` (never `--follow-tags`); incremental worktree commits instead of a monolith at review time; plan-stage check for local-only default-branch commits that would fall out of the worktree base

## [0.14.2] - 2026-10-12

### Added

- GitHub release opt-out valves: playbook key `release.github = false` never attempts `gh release create` (self-hosted or Releases-unused repos); `flow release-done --no-github-release` skips it once, recorded in the audit line; the single release question states whether a GitHub release will be created; SKILL restricts skipping to explicit operator decisions

## [0.14.1] - 2026-10-12

### Changed

- SKILL: handling additions mid-implement — same-feature scope grows in place (plan.md amended with an "Added mid-stage:" line, stay at implement; edit invalidation makes verify re-cover it); a different problem becomes a new flow instead of a folded second feature; formal re-review of an amended plan is a chat re-approval — no reopen gate by design

## [0.14.0] - 2026-10-12

### Changed

- `flow release-done` creates the GitHub release for the verified tag (title = tag, notes = tag annotation) — advisory: missing gh, no GitHub remote or an existing release prints a note and never blocks
- A clean release now closes itself: when the worktree has no uncommitted changes and nothing unmerged, `release-done` removes worktree, branch and feature dir in one step — zero operator actions after merge; dirty or unmerged-looking worktrees still stop at `flow cleanup` and ask
- `flow cleanup`/`flow deploy` remain as the not-clean / manual path

## [0.13.0] - 2026-10-12

### Changed

- One crisp question per checkpoint: gate confirms are single-line questions (multi-line markdown blobs rendered unreadably where clients collapse newlines); plan and checklist detail live in files
- Tier-2 checklist items support a `(ui)` marker in project.md — UI-only items vanish entirely (dialog, injection, confirmation hash) for non-UI features; non-UI work is no longer asked about mockups or visual passes
- `--confirmed` operator-presence flag (approve/verify/release-done/cleanup): when the operator answered the stage question in chat, gates proceed without a second dialog and record the audit line — one checkpoint per stage
- New `dev` implement-stage command: `flow verify` deploys to dev first (recorded tier-1 check) so the operator reviews the running app; unconfigured verify says nothing about dev (the dead "no run command configured" text is gone)
- `flow release-done` asks the single release question (changelog, tag and merged PR covered by one answer)
- `flow cleanup` is silent when the worktree is safe and asks only when commits look unmerged; `flow deploy` never asks — production deploy is manual and out of scope

### Fixed

- Approve/verify dialogs no longer present UI checklist items to non-UI features

## [0.12.0] - 2026-10-12

### Added

- `reflect` — the agent's suggestion queue: `flow reflect "<note>" [--to playbook|plugin|doctor]` appends one line to `.dev-flow/reflections.md` (drifted commands, gate friction, plugin bugs), `flow reflect` lists open items. The open count surfaces in `flow status`, stage injections and the init doctor; fold-in goes through the existing validated `playbook --write` path and items are checked off with a normal edit. Advisory by design — reflections never gate anything, and `project.md` keeps its operator-only contract

## [0.11.0] - 2026-10-12

### Changed

- Push guard is now ref-aware: each push's refspec is parsed (deletes judged by source, `HEAD` = current branch, `--mirror` worst-case) and bare names resolved against `refs/tags` — only pushes that write the default branch require stage `release`; tag pushes and feature-branch pushes pass from any stage. The old substring heuristic (which blocked `git push origin v1.0` and anything mentioning `main` in a chained command) and the park-`.dev-flow` tag-push workaround are gone

### Fixed

- Draft playbooks no longer inject a placeholder health check (`curl localhost:3000/healthz`) — in repos without a server it was an always-red tier-1 gate blocking verify forever
- Doctor refresh no longer drops explicit `flow-check` blocks — every tier-1 check is carried through regeneration (previously the refreshed playbook silently lost teeth)
- `.gitignore` entry `node_modules` matches symlinked `node_modules` (trailing-slash pattern didn't)

## [0.10.0] - 2026-10-12

### Added

- **Flow by default**: in a repo with `.dev-flow/`, an unbound session can no longer touch source files — every request goes through `flow start`/`flow use` unless the operator exempts the session with `/flow exempt <reason>` (session-scoped, survives resume, `flow exempt off` clears, `◆ exempt` shown in the status bar; `project.md`/`state.json` stay protected even when exempt). Unbound sessions get the posture injected at turn start, including a flag when the main checkout isn't on the default branch
- Doctor (init) git-consistency findings: orphan worktrees, orphan feature branches, and features whose worktree vanished; `flow abort` now prints the exact commands to remove worktree + branch

### Changed

- `flow start` refuses when the main checkout is on another branch (`--force` to override) — features must base on the default branch
- Worktrees are created from `origin/<default>` explicitly (fallback `<default>`) — never from whatever HEAD the main checkout happened to sit on
- The agent cannot check feature-pattern branches out in the main checkout; feature branches are only usable inside their own worktree
- `flow use` prints the bound feature's worktree path

## [0.9.0] - 2026-10-12

### Added

- `project.md` — the operator playbook in Markdown, three tiers by notation: ` ```flow key = value ` blocks and named ` ```flow-check <name> ` blocks are tier 1 (gates run every check via `flow check`, record pass/fail, worktree edits invalidate); `- [ ]` checklist items are tier 2 (confirmed as a hashed set in gate confirms — edits reset the confirmation); stage prose is tier 3 (injected to the agent at stage entry). Unknown stages/keys warn, never fail; broken syntax rejects with line numbers. `project.json` remains as legacy base (project.md overrides; doctor flags having both)
- `flow init` v2 — advisory dialogue instead of the scripted wizard: fresh repos draft from detection and confirm once; `--draft` / `--write "<content>"` is the validated agent path (line-pointed rejection); on an existing file init becomes the **doctor** (command drift, dead script files, missing/unparseable version manifest, dual configs, missing health check — file probes only, never runs project commands) offering a refresh that keeps configured values
- Init review UX: TUI opens the draft in a multi-line editor (review *and* edit before anything is written); elsewhere a per-stage digest confirms instead of a raw markdown dump; every write prints how to change the playbook afterwards
- `flow check` runs the whole tier-1 set (auto-includes configured test/health commands) and records each result

### Changed

- Gates generalize to named checks: `flow verify` demands every tier-1 check green plus the tier-2 confirmation before asking the operator; `flow status` flags pending doctor findings
- Git ops in bash gates are judged by the branch of the directory git actually runs in (`git -C`, preceding `cd`), so worktree work no longer misjudges against the session root; cleanup unstuck for worktree-hosted releases

### Removed

- The interactive init wizard (`--step` machinery) — replaced by draft/discuss/write; `flow init --yes` and `--force` keep the scripted fast paths

## [0.8.0] - 2026-08-05

### Added

- `flow init --force`: overwrite an existing `project.json` with fresh detection (silent fast path; destructive reset for a misconfigured repo)

### Changed

- `flow init --yes` never overwrites an existing config, even headless; the "already exists" note now advertises `--force`

## [0.7.0] - 2026-08-04

### Added

- Interactive `flow init` wizard: walks the operator through every setting (default branch, commands, version manifest + tag pattern, worktree dir, main-hook) showing `value [configured|detected|default]` — keep/change/remove per item, pick manifest from candidates; nothing writes before a final diff confirm, Esc aborts unchanged
- Re-running `flow init` on an initialized project is a review-and-edit flow (existing config wins over re-detection); `flow init --yes` and headless sessions keep the silent fast path

### Fixed

- Default branch is never proposed from a feature branch (origin/HEAD → current branch only if it looks default-like → "main"), preventing a hooked-up repo from blocking its own feature branches

## [0.6.0] - 2026-08-04

### Added

- Healthy local run as implementation-complete criteria: optional `commands.seedData` (ensure pre-existing data) and `commands.health` (must exit 0 only when the app is up locally with real data); new `flow health` gate records the check; `flow verify` now requires green test AND health (when configured) checks plus build; worktree edits invalidate both checks — "running and healthy" is enforced, not honor-system
- Versioning approach: `flow init` detects the version manifest (`VERSION` → `package.json` → `Cargo.toml` → `pyproject.toml`) into `versioning.file`, with an explicit "clarify with the operator" report line when none exists; `versioning.pattern` (default `v{version}`) derives the release tag from the manifest; `flow release-done` refuses unless that tag exists and is reachable from the default branch — manifest, changelog and tag must agree

### Changed

- Release playbook and status hints now derive the tag from the version manifest (`flow next` shows the exact bump + tag to perform)

## [0.5.0]
### Added
- Session-scoped flows: a pi session binds to one feature (persisted per session branch, restored on resume/fork). `flow start` binds, new `flow use <slug>` switches; a lone unfinished feature binds automatically, ambiguous sessions must bind or pass explicit slugs. One feature per session, many sessions per repo, is now the supported concurrency model.
- Write enforcement is by path attribution: every write is judged by the stage of the feature owning that worktree, whichever session attempts it — parallel sessions cannot clobber each other or write into plan-stage features.
- Release playbook requires the project's version manifest (`package.json`/`pyproject`/`Cargo.toml`/`VERSION`) to be bumped to the exact tagged version in the same release; dev-flow's own manifest (drifting at 0.1.0) is re-synced here.

### Removed
- `.dev-flow/.current` (repo-global pointer) — superseded by session bindings; `flow init` migrates it away.

## [0.4.1]
### Fixed
- Detail panel check timestamps now show local time instead of UTC.

## [0.4.0]
### Added
- Flow status in the pi status bar: `◆ <slug> ▸ <stage>` in the footer, stage-colored, `✗` when a recorded check is failing; cleared when no feature is active. Refreshed at session start, every turn end, and after each gate.
- `ctrl+,` opens a detail panel (slug, stage, branch/worktree, approvals, checks with timestamps, next step); Esc closes. Non-TUI modes degrade to notifications.

## [0.3.0]
### Changed
- UI features now gate on **rendered mockup screenshots**: default `mockupGlobs` is `["*.png"]`, and an `--ui` plan without renders under `plan/` cannot be approved. HTML sources stay encouraged but ungated.

### Added
- The `dev-flow` skill documents the mockup workflow: HTML sources + renders in `plan/mockups/`, headless chromium probe (system chrome → playwright `chrome-headless-shell`), per-width renders embedded in plan.md (`![screen — width](mockups/x.png)`) so approval is one browsable document, and an explicit no-chromium fallback that never fakes a screenshot.

## [0.2.0]
### Added
- `flow init` analyzes the project and writes a starter `.dev-flow/project.json` — default branch from git, package manager from `packageManager`/lockfiles, `test`/`build`/`run` from npm scripts, or cargo/go/python (uv/poetry/pytest) conventions. Existing config is never overwritten; the report shows what was guessed and what was left empty.
- `.dev-flow/` now ignores itself and everything under it via a folder-local `.gitignore` containing `*`.

### Changed
- `flow init` no longer edits the tracked root `.gitignore`.

## [0.1.0]
- Initial release: stage gates (`start`/`approve`/`test`/`verify`/`release-done`/`cleanup`/`deploy`) over a per-feature state machine, tool-call guardrails (main-branch protection, worktree confinement, untouchable state), per-turn stage context, the `dev-flow` agent skill, and the main-branch `pre-commit` hook.
