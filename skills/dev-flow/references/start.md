> Part of the **dev-flow** playbook. Ground rules: [../SKILL.md](../SKILL.md).

## Start

### No playbook yet: `flow init`

1. `flow init` prints a setup brief: what was detected, then numbered
   questions, each with `detected:`, `accept:` and `why:`.
2. Relay it: group the questions that have an `accept` line as one "keep
   these?", explain the rest in a line each.
3. Apply every answer in one call: `flow init --answers key=value …`. It
   previews the summary and diff and writes nothing — show that.
4. After the operator confirms, re-run the same call with `--confirmed
   --track`.

- Free text (checklist items, prose, `flow-guard` rules): `flow init
  --write-file <path>` with the full file (`flow init --draft` prints it).
- Never hand-edit `project.md`, and never write it before the confirmation.
- CLAUDE.md / AGENTS.md / CONTRIBUTING.md found → propose their stage rules
  as prose; never copy them unasked.
- With a playbook already there, `flow init` is a **doctor**: discuss its
  findings and fix through the same write path. Ghost feature dirs come with
  a delete offer — only on the operator's word. `flow doctor` is the
  read-only version.

### OpenSpec: the default plan format

Plans are OpenSpec changes unless the playbook says `specs = plan`, and
dev-flow does the setup:

- A repo with no `openspec/` yet needs nothing up front: a flow's
  `flow spec sync` creates `openspec/config.yaml`, the baseline it folds
  into and the `openspec/changes/` line in `.gitignore`, on its branch.
- Asked to set OpenSpec up now (a baseline before the first feature): ask
  the operator, then `flow init --answers specs=openspec` (a preview), then
  `--confirmed --track` on their word. It writes the key, runs
  `openspec init --tools none` and commits `openspec/` with `.gitignore`.
- Fill the baseline with `flow start <slug> --baseline`, a few capabilities
  per flow, never in a `--docs` flow by hand.
- A flow's format follows the playbook (or the plan already on disk) until
  Approve?, and is fixed from there. The stage line's `specs` field is the
  flow's own.

Never run `openspec init` or `update` yourself, and never install OpenSpec's
own workflow skills (`--tools` other than `none`). They plan, apply and
archive outside the gates.

### Starting a feature: `flow start <slug>`

Report (no gate has run yet, so you write the head): **💬 New work · proposed**,
then Done: mode proposal + why · detected knobs · merge-policy state, then Next
steps as for any question.

- Check `flow status` for an active feature first. Slug: lowercase words,
  dashes.
- **`--ui` is your call, not a grant**: pass it whenever the feature changes
  screens (or the project's skills require mockups for the change). It only
  adds the mockup gate, so don't ask. Turning it **off** is the operator's:
  `flow start <slug> --no-ui --confirmed` at plan, after they say so, and
  aborting a ui feature at plan asks the same.
- **Never ask before `flow start`**: starting only creates the plan stage;
  the operator's first word is Approve?.
- **A mode is a proposal, not a grant**: pass `--patch` or `--docs` on the
  start call when the work fits (no `--confirmed`, no question). The
  operator grants it with their **Approve?** answer — say the mode and why
  when you ask it. They say no → `flow abort`, start again as a normal
  feature.
- **The merge policy is the one grant start asks for**, and only when the
  playbook has none: `flow start <slug> [--ui] [--patch|--docs]
  --merge=<style> --confirmed` on their answer. After a refusal, only a
  message sent later counts, so a `--confirmed` re-run right away is refused
  too. Ask once.
- No merge policy → the gate refuses with `NEEDS-OPERATOR Merge policy?` and a
  suggestion read off the repo's history. Ask: squash, merge, rebase or any.
  The answer is written into `## release` once.
- `--ui` after a plain start, still at plan: `flow start <slug> --ui` from
  the feature's own session — no abort, no question.
- Start warns when this session runs an older dev-flow build than the
  checkout (`/reload` before trusting gate output) and lists playbook gaps.

### Jira (opt-in: a `flow-jira` block in project.md)

- **Turning it on: `flow jira init`.** It asks one thing at a time, and each
  answer is a flag on the next call:
  1. `Jira login?` — the operator runs `/flow jira login` themselves. Never
     ask for the token in chat.
  2. `Jira project?` → `--project=KEY`.
  3. `Issue types?` → `--types=A,B`.
  4. `Who answers?` → `--answerers=<account id>[,…]`, or `--answerers=token`
     when the token is the operator's own. Only these accounts' comments
     answer questions and grant gates.
  5. `Mapping OK?` — show the proposed status mapping. The operator can
     change it with `--map=<Type>.<stage>=<Status>`. On their word,
     re-run with `--confirmed`.
- **Starting from an issue.** When the operator names an issue key, run
  `flow start --jira=KEY`. The slug comes from the issue unless you give
  one. The issue's description seeds the plan: `plan/proposal.md` under
  `## Why` (plan.md under a `specs = plan` playbook). To link a flow that
  is already running: `flow jira link KEY`.
- **No issue named at start?** The start output asks you to offer three
  choices: create a new issue, link an existing one, or go without. To
  create one: `flow jira create --summary="…" [--description="…"]
  [--type=…]`. It previews and asks `Create Jira issue?`. On a yes, re-run
  it with `--confirmed`, and the new issue is linked. Never create an issue
  unasked; `--no-jira` on start skips the offer.
- **Roadmap items:** `flow jira create --roadmap=<n>[,<n>…]` makes one issue
  per item and stamps the item with `[KEY]`. Picking that item and starting
  it links its issue automatically.
- **Your closing message is posted to the issue** when it asks something,
  with the plan and mockups attached at Approve?. Images you name by path
  are attached too, so name screenshot files explicitly.
- **Answers that come back from Jira:**
  - `[Jira KEY · your comment] …` and `[Jira KEY moved to … ] Approved` are
    the operator's own answers. Treat them exactly like a chat reply.
  - `… information only` lines are not answers.
- `flow jira check` reads the issue now. `flow jira status` shows the links.

### Modes

- `normal` — a written plan is required before Approve?: the OpenSpec
  change in `plan/` (`plan/plan.md` under `specs = plan`).
- `--patch` — a small change to release now (one-file fix, version chore):
  no plan file, one chat line is the plan, every other gate identical.
  Approve? reads "approve this as a patch: <one line>". In an OpenSpec
  repo, Verified? names the baseline's capabilities when the patch changes
  code: if a requirement no longer holds, write a delta-only change in
  `plan/` (proposal.md, specs/<cap>/spec.md with the MODIFIED block) and
  `flow spec sync` it before release.
- `--docs` — docs only: no plan file and no tier-1 checks; worktree and the
  full release stay.
- A change that grows past one line or touches behavior is a normal feature.
