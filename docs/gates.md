# Gate reference

Every gate: what it advances and what makes it refuse.

You normally type none of this. The agent runs the gates, and you answer in chat. `/flow <sub>` is
your **manual override**: use it to read state when the agent is confused, or to advance a gate
yourself when the agent is stuck.

**How checkpoints work.** The agent's `flow` call never opens a dialog. A checkpoint gate refuses
with `NEEDS-OPERATOR <Question?>`, the agent asks you in chat, and it re-runs the gate with
`--confirmed` once you answer. A `/flow` command you type yourself asks you in a dialog instead.
`--confirmed` means "the operator literally answered this question". The agent must never add it on
its own.

## Overview

| Gate | Advances | Refuses unless |
|---|---|---|
| `start <slug>` | → plan | the slug is new and the playbook has a `merge` policy |
| `use <slug>` | binds this session | the feature is unfinished |
| `approve` | plan → implement | the plan exists (the OpenSpec change in `plan/`, or `plan/plan.md` under `specs = plan`; plus embedded mockups for `--ui`) and you said yes |
| `verify` | implement → pre-release | the branch has commits, checks are green, the deploy is healthy, and you said yes |
| `release` | pre-release → release, then publishes | the version and changelog are right, nothing is uncommitted, and you said yes (or it answered itself) |
| `finish` | release → done | the release is published and recorded, main is clean and pushed, and you said yes (or it answered itself) |

Tools that never gate: `test`, `check`, `health`, `status`, `abort`, `doctor`, `reflect`, `roadmap`,
`help`, `version`.

## start

`flow start <slug> [--ui | --patch | --docs] [--merge=<style>] [--check-upstream]`

Creates the feature, binds this session to it, and renames the session after the slug.

- `--ui` means the plan gate requires rendered mockups. The agent turns it on by itself when screens
  change (it only adds a check); turning it off (`--no-ui` at plan, or aborting a ui feature) needs
  your OK. `--patch` (a small fix, no written plan) and `--docs` (docs only, no build checks) are
  lighter modes the agent proposes at start. Your Approve? answer grants the mode: the question
  names it, and nothing the mode relaxes can happen before you approve.
- **The playbook needs a `merge` policy.** If it has none, start asks which style to use (squash,
  merge, rebase or any), suggests one from your git history, and writes your answer into
  `## release`.
- It prints the dev-flow version, warns if this session runs an older build than the checkout
  (`--check-upstream` also asks npm), and lists playbook gaps.
- A leftover `.dev-flow/<slug>/` without `state.json` (a "ghost") is shown to you and adopted on
  `--confirmed`, unless it still holds a `worktree/`.
- If the roadmap has an item picked for this slug, the plan starts from it.

## use

`flow use <slug>` binds this session to an unfinished feature, records a claim on disk, and renames
the session. It also takes over a feature another session holds. Nothing binds automatically.

## approve: Approve?

`flow approve [--yolo] [--version=patch|minor|major | --no-version]`

- The plan's format is fixed here. Until now it followed the plan on disk (`plan/proposal.md` means
  an OpenSpec change, a `plan/plan.md` written before a switch stays plan.md), else the playbook,
  where OpenSpec is the default. The rules for plan.md follow; an OpenSpec change's are further down.
- `plan/plan.md` must exist with exactly that name.
- **A code plan is a spec** (patch, docs and fold flows are exempt). It needs these sections:
  `## Goal`, `## Requirements`, `## Out of scope`, `## Approach`, `## Risks` and `## Verify`.
  - **Requirements** are numbered lines, each a checkable outcome: `R1. Settings → About shows Codex CLI 0.174.0`.
  - **Verify** holds a `flow-verify` block. Each step says what kind it is and which requirements it proves:
    - `run R1: <command>` — the gate runs it;
    - `test R1: <file> › <test name>` — an automated test (a `<describe> › <test name>` path works: each part must be in the file);
    - `look R2: <what you see>` — you check it at Verified?;
    - `defer R3 (<why>): <what>` — nobody can check it in this flow.
  - Approve? refuses when a requirement has no step, a step names an unknown requirement, or a step
    has no kind. A plan whose steps are all looks gets advice to add a `run` or `test` step, not a
    refusal.
  - On yes, the requirements are recorded as approved.
- For a `--ui` feature, every screenshot under `plan/` must be embedded in plan.md, every
  `mockups/<screen>.html` needs a `<screen>-<width>.png` render, and no mockup may link into another
  feature's worktree.
- With `mockupWidths` in the playbook, every `mockups/<screen>.html` needs a render at each of those
  widths. With `designSystem`, every mockup must link one of its stylesheets (from the main
  checkout), and its own CSS may not set a colour or a font family. See
  [playbook → design systems](playbook.md#design-systems).
- On yes, it creates the worktree and the `feat/<slug>` branch, then runs `setup` there. If setup
  fails, the next `approve` retries it.

**OpenSpec flows** (the default, see [playbook](playbook.md#openspec)): the plan
is an OpenSpec change in `plan/` instead of plan.md, and Approve? checks it instead:

- `proposal.md` (`# <title>`, `## Why`, `## What Changes`, `## Out of scope`), `design.md`
  (`## Decisions`, `## Risks`), `tasks.md` with the `flow-verify` block, and at least one delta spec
  `specs/<capability>/spec.md`, unless `.openspec.yaml` sets `skip_specs: true`.
- Verify steps name requirements by their `### Requirement:` name in quotes: `look "Theme
  selection": …`. Every ADDED and MODIFIED requirement needs a step. Steps carry no `[ ]` box.
- `openspec validate --strict` runs over the change against the main checkout's baseline, in a
  scratch copy. Its findings refuse the gate. A CLI that cannot run refuses too. `flow spec check`
  runs the same checks at any stage without asking or recording anything.
- A delta spec may carry **context sections** (`## Purpose`, `## Where it lives` or any other
  `## <heading>` that is not a requirement delta). They never reach the CLI, which drops them;
  `flow spec sync` writes each over the baseline section of the same name. A new capability needs a
  `## Purpose`. A change can carry only context sections, to fix stale prose.
- Each new capability is named in the Approve? output, along with the existing capabilities whose
  names share a word with it, so the operator can say whether it belongs in one of those.
- `tasks.md` holds the work only: a task naming the changelog, the version, `flow spec sync` or the
  release is refused, since the gates own those and the task could not be ticked before pre-release.
- Mockups are embedded in `design.md`.
- Requirements are recorded as approved under `<capability>/<name>`, and a reworded block counts as
  changed at Verified?.
- A baseline-capture flow (`flow start <slug> --baseline`) is refused any requirement that isn't
  ADDED, and `skip_specs`. Its verify and release refuse until `flow spec sync` ran, and refuse any
  branch path outside `openspec/specs/` and release prep.

**The release call rides on Approve?** On a versioned project with `version = ask` (the default),
the question also asks: *patch, minor or major release, or merge unreleased?* Your answer is recorded
with `--version=<kind>` or `--no-version`; an Approve? answer without it is refused and nothing is
kept. Only the kind of step is recorded, never a number: the number is counted from the newest tag
when the release runs, so a flow that released first moves yours along instead of colliding with it.
No later gate asks the call again. When your Approve? answer names no kind (a bare "approve") and the
agent passed one anyway, the gate records it as the agent's proposal: the output says so, Verified?
shows it to you to keep or change, and your answer there settles it. You can change it at any point until the tag is cut: say so,
and the agent runs `flow bump <patch|minor|major|none> --confirmed`, or passes
`--version=<kind>` / `--no-version` on a confirmed `verify` or `release` call. A fold flow — one started with `--reflections`, as `flow reflect plan` prints it — is never asked the call: on a versioned project it always merges unreleased, and `--version=<kind>` or `flow bump <kind>` is refused. A flow approved by an
older dev-flow, with no call on record, is asked at Verified? instead.

## test, check, health

- `flow test` runs the `test` command and records the result.
- `flow check` runs every tier-1 check from `## implement`. If the branch fell behind main, it says
  by how many commits and which files a rebase would conflict in.
- `flow health` runs `seedData` and then the health probe, retrying for up to `healthWait` seconds.

Each record carries a fingerprint of the worktree. When the tree changes, the record goes stale and
the next gate re-runs it. A `--docs` flow runs none of these.

## verify: Verified?

`flow verify [--yolo] [--version=patch|minor|major|<v> | --no-version] [--port=<n> | --replace]`

Run without `--confirmed`, it deploys for your review:

1. Fetches, and rebases the branch if main moved ahead. Conflicts or uncommitted tracked edits
   refuse, and the branch is left untouched.
2. Checks the dev port. If the flow holding it isn't waiting on its Verified?, nobody is reviewing
   that deploy, so verify takes it over and says so. If it is under review, verify runs alongside on
   the next free port when `parallelDev = yes` and a second instance fits; otherwise it asks
   **Dev port?**: replace that deploy, or wait. See [concurrency](concurrency.md). Its answer is
   `--replace` or `--port=<n>`, never `--confirmed`: it picks a stack and records no Verified?, which is
   asked over the running app once the deploy is up.
3. Runs the checks (re-running any that are stale or missing), the build, the `dev` deploy, and then
   the health probe against what it just deployed. How much it deploys follows the change: nothing
   when every changed path is in `noDeployPaths` (docs and tests by default), `devFull` when one is in
   `fullDeployPaths` or the plan's `flow-verify` block says `deploy = full`. See
   [playbook → What a change deploys](playbook.md#what-a-change-deploys).
4. Runs the plan's `run` steps, in the worktree with the dev environment, and finds its `test`
   steps in the tree. A failure refuses before anything is asked, naming the step and its output.
   A confirm over the same tree doesn't run them again.
5. Asks **Verified?**. The question lists:
   - the plan's `look` steps;
   - its `defer` steps, marked as not checked here;
   - any requirement added, reworded or dropped since Approve?;
   - on a re-verify, the commits since the last Verified?.

Every step's result goes into `.dev-flow/<slug>/verify.md`, written by the gate and never part of
plan.md. Your answer:
- `--confirmed` records your looks as done.
- `--failed="R2: nothing shows"` records what failed and keeps the flow in implement, with the
  instance up for the fix.
- A yolo answers Verified? without anyone looking, so its looks are recorded as **owed**: a standing
  one from an earlier checkpoint, and one you give at Verified? itself. Only a plain yes marks them
  checked.
- A spec capture (`--baseline`) answers Verified? itself when every verify step is a `run` or `test`
  that passed, nothing is deferred, no checklist item applies, no requirement changed since Approve?
  and no release call is still open. You read the exact text at Approve?, and the steps prove it, so
  the question would only re-confirm. Anything else still asks.

Owed looks and `defer` steps are named in the Release? question, the release output, the PR body's
`## Verification` section, the Jira comment and the finish output.

With `devInstance = per-flow`, step 2 reserves the flow's own instance instead, and `--confirmed`
brings it down and frees it once the answer is recorded.

It refuses if:
- no review is on record (see below);
- the branch has no commits (except a release-only flow on a versioned project with unreleased
  commits on main);
- a check, the build or the post-deploy health probe fails;
- `servedBuild` is set and the running app isn't serving this commit.

With `--confirmed`, it never rewrites history. If main moved since the review deploy, re-run
`flow verify`. It also doesn't build or deploy a second time: when the tree is the one it deployed for
your review, it only checks that the app still answers. If the tree changed, or the app stopped
answering, it deploys again.

**The review comes before Verified?** The playbook's review step (`release.review`, `/flow-review`
by default) runs in implement, once `flow check` is green, and the first `flow verify` refuses until
it is on record: a `flow_stage` review worker records itself, and an inline review is recorded with
`flow review done "<verdict>"`. Run after Verified?, every review finding changed the tree you had
already approved and you were asked again. Reviewed first, your one look covers the tree that ships.
Docs flows, spec captures (`--baseline`: no code, every requirement proved by its steps) and
release-only cuts owe none, `review = ""` under `## release` turns it off, and
skipping it is your call (`flow review --skip`, asked as **Skip review?**). Behaviour committed after
`flow review done` re-arms it: verify names the files and refuses until the review is recorded again
(docs and tests committed after it do not).

**At pre-release, `verify` is the re-verify:** after a late fix, it re-runs the build, deploy and
probes on the current tree and asks Verified? again. A standing yolo never answers this, and
`flow release` refuses until the answer is recorded with `flow verify --confirmed`. A Verified?
recorded once does not cover later commits: a `--confirmed` at pre-release with no operator message
since the last one is refused, even after a reload, and a bare `flow verify` re-asks.

## spec: the OpenSpec baseline

`flow spec [slug]` · `flow spec check [slug]` · `flow spec sync [slug]` — OpenSpec flows only.

- `flow spec` says whether the change is folded into the baseline, and whether it moved since.
- `flow spec check` runs what Approve? would over the change and records nothing: the dry run.
- `flow spec sync` (implement or pre-release) restores the worktree's `openspec/specs/` from the
  default branch, folds the change's deltas in with `openspec archive`, and commits the result as
  `spec: fold <slug> into the OpenSpec baseline`. The change itself is never committed: the staged
  and archived copies under `openspec/changes/` are removed. The delta specs' context sections are
  written over the baseline's own sections of the same name in the same commit.
- The fold stands until a delta spec or `.openspec.yaml` changes. Ticking a task or rewording the
  proposal or design afterwards doesn't ask for another sync.
- It refuses while `tasks.md` has an unticked task (`openspec archive --yes` would fold over it
  with only a warning). Tick what landed; remove or park what won't. `flow verify` lists the open
  tasks in the Verified? question.
- **Two flows rewriting one requirement.** A MODIFIED, REMOVED or RENAMED delta is a copy of the
  baseline as Approve? saw it, and Approve? records what that baseline said. When another flow's
  fold has changed the requirement since, `spec sync` refuses and names it: folding the old copy
  would undo that flow's edit. Rewrite the delta from the current block, then run
  `flow spec sync --rebased`.
- **A rebase onto a moved baseline.** The fold records the baseline it was made over. When verify
  rebases the branch onto a default branch where another fold landed, `flow release` asks for
  `flow spec sync` again. If the two folds conflict, verify drops this flow's fold commit, rebases
  the rest and says so; the next `spec sync` folds again.
- **Patch and fold flows** carry no written plan, so no delta. When one changes code in a repo whose
  baseline describes capabilities, the Verified? question names them: the spec may now be wrong. If
  it is, the flow writes a delta-only change in `plan/` (proposal.md and the MODIFIED block) and
  `flow release` refuses until `spec sync` folds it.
- Running it again is safe: it always folds from the default branch's baseline.
- A commit touching only `openspec/specs/` counts as release prep, so it doesn't re-ask Release?.

## release: Release?

`flow release [--yolo] [--version=<kind> | --no-version] [--no-fold-check] [--no-marker-check]`

Proves the branch is ready to ship:

- **The version** matches your release call. Patch, minor or major is counted from the newest tag
  at release time, so if a parallel flow shipped first, yours moves to the next number. Versions
  that carry more than x.y.z (a `v` prefix, a suffix such as `-letta_0.34.68`) are ordered and
  bumped by their x.y.z part.
- **The version is new**: the manifest's version isn't tagged yet.
- **The spec is folded** (OpenSpec flows with deltas): `flow spec sync` ran over the change as it
  stands now.
- **The changelog** has a heading for this version, this branch edited it, every entry that was
  pending under `Unreleased` is kept in the new section, and `Unreleased` is now empty.
- **Merge unreleased** (`--no-version`): no bump, but the branch adds its own line under
  `Unreleased`. Docs flows are exempt.
- **No version file** (`versionFile` unset): there is no version heading to fold into, so entries
  under `Unreleased` stay there and a bare `flow release` doesn't ask for a fold.
- The checks are green. The gate runs any that are stale or missing itself. Checks that passed
  before a commit holding only release prep (version file, changelog) stay green without a re-run;
  set `recheck = always` in `## release` to re-run them anyway. `release.preflight` passes if set.
- There are no leftover conflict markers (`<<<<<<<`) and no uncommitted files in the worktree.
- **A review is on record.** It normally ran before Verified? (see [verify](#verify-verified)); a
  flow that reached pre-release without one owes it here. The verdict stays advisory; only that a
  review ran is checked.
- **No re-verify is waiting.** When `flow verify` at pre-release asked Verified? again, the answer
  has to be recorded (`flow verify --confirmed`) before the release ships under it.

**Release? usually answers itself** (`ask = on-change`, the default): your Verified? is the release
word. That happens when your call is on record and only release prep (bump, changelog), docs
(`docs/`, README, CHANGELOG) or tests changed since Verified?; the output names any docs/test commit
that rode under it. A hand rebase replays the verified commits under new ids: a commit whose diff
(changelog and version file left out) matches one you verified rides under your Verified? too, while
a commit whose content changed still asks. A `--confirmed` given before the gate asked doesn't count where a question carries news you haven't
seen (commits after Verified? on a yolo flow, or a stale build): the gate asks first. A yolo held back
only by `yolo = until-release` is asked like any flow, so your chat answer stands on the first call.

It still asks when:
- code changed after Verified? (a CI fix, a late review fix: news you haven't seen);
- a standing yolo reaches it and the playbook sets `yolo = until-release`, and that yolo also answered
  Verified?. A flow that merges unreleased (`--no-version`) cuts no version, so the hold doesn't apply. If you answered Verified? yourself, Release? answers itself as on any flow;
- it's a major bump the playbook made rather than you.

A session running an older dev-flow build than the install is a note on the release output, not a
question: it names both builds and what didn't run, and `/reload` picks up the newer one.

Set `ask = always` in `## release` to be asked every time.

Escape hatches, used only on your word: `--no-fold-check` skips the line-level changelog check, and
`--no-marker-check` allows intentional conflict-marker lines.

### Publishing

On GitHub, the same `flow release` call then publishes. Your Release? answer is what authorizes it:

1. Pushes the branch and opens the PR. The body is `.dev-flow/<slug>/pr-body.md` when the agent
   wrote one, else the changelog entry. If the repo has a pull-request template
   (`.github/pull_request_template.md`), the gate refuses until `pr-body.md` exists, before
   Release? is asked, so the template's sections are filled before the merge. The PR title is the
   `# heading` on the first line of `pr-body.md` (left out of the body), else the bold lead of the
   changelog entry's first bullet, else the newest commit subject that is more than release prep.
2. Checks the branch merges cleanly into the default branch, and checks the version again against the
   newest tag. If another release landed since the prep was cut, the gate **re-cuts the prep itself**. It
   merges the default branch in, then sets the version file (and `package-lock.json`), every `versionSites`
   literal and the changelog heading to one step of your call past the newest tag. Any lines the default
   branch holds under Unreleased are folded into the entry. It commits that as `chore(release): <tag>` and
   carries on. This isn't a new question: your call is the kind of step, and the gate names the new number.
   A conflict in anything beyond the release literal aborts the merge: it names the files, pushes nothing,
   and leaves the merge to the agent. The release gate re-cuts the same way before Release?, and so does a PR
   that turns conflicting during the CI wait (it pushes the re-cut and waits for CI again).
3. Waits for the PR's CI, up to 30 minutes. A repo with no CI is given a minute for checks to show up.
   When a workflow runs on every pull request (`pull_request` with no `paths` filter), the first check
   gets 10 minutes, and none by then stops the publish: nothing is merged, and a re-run resumes once
   GitHub Actions runs again. A check pending for 5 minutes has its Actions job asked directly: GitHub can leave a check run `in_progress` after its job finished, and the job's result is used then.
4. Merges in the playbook's `merge` style.
5. Waits for the merge commit's own CI to go green, because the tag publishes from that commit. If it's red, the
   gate stops without tagging. If no CI runs on that commit, it tags after a minute. `tagWait = none` under
   `## release` skips this wait.
6. Creates an annotated tag on the PR's merge commit and pushes it (versioned flows). The tag is the version
   file **at that merge commit**, checked against your call one last time. No number is fixed earlier, so a
   re-bump after a merge of the default branch is what gets tagged. A tag of the same name on another commit
   stops it. A failed run that a tag push started does not count as the merge commit's CI.
7. Records the release (below).

Each step first asks GitHub whether it's already done, so a re-run picks up where it stopped, and a
step you did by hand (merging a PR that needed your review, for example) is accepted. The gate stops
with `publish waiting` when CI is still running, and with `publish stopped` when a check is red, the
forge refuses the merge, or `gh` can't answer. In both cases, `flow release` again resumes.

Set `publish = manual` in `## release` to have the agent run these steps instead. That is also what
happens on GitLab, on a self-hosted forge, and without `gh`.

### The release record

Asks no question, because your Release? answer covered it. On the manual path, `finish` runs it.

- The tag exists, is reachable from main, and is **on origin**. If origin can't be reached, it
  refuses rather than trust local tags.
- `release.artifact` (for example `npm view <pkg>@{version} version`) passes. On GitHub, it waits
  for the CI runs the tag started.
- It creates the forge release (`gh` / `glab`), using the changelog entry as the body, then reads it
  back to confirm it exists and matches.
- It checks that the merge matched the `merge` policy. If that can't be seen (self-hosted forge, no
  CLI), it prints a note instead of refusing.

Skip flags (on your word): `--no-artifact-check`, `--no-release-create`. You can also set
`release.releases = false` or `forge = self` to skip creating the forge release.

`/flow release-done` runs the record by itself. It's a manual override; the agent has no reason to
call it.

## finish: Finish?

`flow finish [--yolo] [--no-reflect] [--note=<text>] [slug]`

1. Records the release if `flow release` didn't already (manual publishing). If the `## release` checklist still has open
   items, it stops and lists them.
2. Runs the after-merge checks (`flow-check` blocks under `## release`) from the main checkout. A red
   one stops finish and removes nothing.
3. Runs the **closing reflection** (see [reflections](reflections.md)) and files the reviewer's own
   fold/drop recommendations: a fold becomes a note (or a recurrence on the note it duplicates), a
   drop records nothing. The output lists each with how to undo it. dev-flow feedback for upstream is
   named for you, never filed by the gate. `finish = always` asks fold/drop as before.
4. Cleans up, on `--confirmed` or when Finish? answers itself: removes the worktree, the branch and `.dev-flow/<slug>/`. It deletes
   the remote branch only once it's proven merged. If local main is just behind origin, it
   fast-forwards it.

It refuses until the release is recorded, the main checkout is clean, the local default branch has
nothing origin lacks, and the worktree has no uncommitted changes. It reads the local default branch
even when the main checkout is on another branch, and names the commits that are local-only.
Playbook commits from `flow init --track` are only noted: they reach origin through a docs flow,
never a direct push. Under `merge = merge`, commits missing from main are a policy violation that
yolo can't answer.

**Finish? answers itself** (`finish = on-change`, the default) once the release is recorded, the
closing reflection was skipped or filed, and no forge release was skipped. `## release` checklist
items are work, not a question: the first `finish` stops once and lists them (run from the main
checkout), and the next `finish` closes out. It still asks when a forge release was skipped or the
reflection's report didn't parse, and always with `finish = always` in `## release`.

To drop an unreleased feature, use `flow abort` instead.

## reflect, roadmap, doctor

- `flow reflect …` manages the notes queue. See [reflections](reflections.md).
- `flow roadmap [add "<feature>" [--slug=] [--brief=] | pick <n> <slug> | done <n>[,<n>…] | drop <n>[,<n>…] | tidy]` — `<n>` is the row number the list prints; `done` leaves the others in place, `drop` and `tidy` renumber
  manages `.dev-flow/roadmap.md`. `pick` stamps an item for `flow start <slug>`, and `finish` checks
  it off when the feature ships.
- `flow doctor ["<note>"]` is a read-only health report: playbook drift, dead commands, an
  `openspec/` folder the playbook never switched on (or a switch with no `openspec/`), ghost
  folders, empty feature folders, orphan worktrees and branches, and a review of every open
  reflection. It writes nothing, so it's safe at any stage and in CI. `flow init` removes an empty
  feature folder (no file anywhere inside) without asking, once it is ten minutes old.
- `flow guard "<command>"` / `flow guard --path <file>` names the playbook `flow-guard` rule a
  command or an edit would trip, or says none does. It reads only.

## status, abort, help, version

- `flow status [slug]` shows where every feature stands. `--json` gives machine output.
- `flow abort [slug]` drops a feature. Before approval, that removes it. After approval, it unbinds
  the session and keeps the worktree, branch and state so nothing is lost. A written plan is not
  dropped without your word (**Drop plan?**); answering Approve? with "drop" already is that word.
- `flow abort [slug] --purge` removes what an aborted feature left: the worktree (uncommitted files
  included), the local branch and `.dev-flow/<slug>/`. It asks **Purge?** first and lists what would
  be lost. It never touches origin; a remote branch or open PR is named for you to remove.
- An aborted feature shows as ⏸️ `aborted (at <stage>)` in `flow status`, and its next step is yours:
  resume it with `flow use <slug>`, or drop it with `--purge`.
- `flow help` (`--json`) prints the gate contract. `flow <gate> --help` (or `-h`) prints that gate's
  usage and runs nothing.
- `flow version [--check-upstream]` prints which dev-flow copy this session runs and whether the
  checkout is newer.

These work in any repo, even without `.dev-flow/`.

## yolo

Answering **yolo** at any checkpoint runs that gate with `--yolo --confirmed`. That answers the
question and pre-confirms the rest, so the agent runs the remaining gates back to back, following
any wishes you added ("yolo, patch bump"). Every check and guard still applies. Yolo never answers:
- the re-verify at pre-release;
- Release? when code changed after Verified?, or when the playbook sets `yolo = until-release` and the
  flow cuts a version;
- a `merge = merge` policy violation at finish;
- skipping the closing reflection.
