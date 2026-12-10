# The playbook: `.dev-flow/project.md`

Your playbook says how *your* project is tested, run, versioned and guarded. `flow init` writes it,
and after that it's yours to edit. The agent can't change the main copy. It can only edit the
playbook inside a docs or patch flow, so every change is reviewed like any other.

## Quickstart

1. Run `/flow init`. dev-flow reads the repo, prints what it found, then asks one numbered question
   per setting. Each question shows what was `detected:`, the answer that keeps it (`accept:`), and
   `why:` it matters. Nothing is written yet.
2. Answer in chat. "Keep these" answers every question that has an `accept` line.
3. The agent applies your answers in one call (`flow init --answers merge=squash test="npm test" …`)
   and shows you a summary and a diff.
4. You confirm. The agent writes the playbook and commits it (`--confirmed --track`).
5. Add anything detection can't know later: checklist items, guidance, guard rules. Edit the file
   yourself or ask the agent.

In a TUI, a single dialog offers to accept everything detected. Decline it to go through the
questions in chat.

**What detection reads** (files and git only; it never runs your commands):
- language manifests, the package manager and its scripts;
- lint, typecheck and format scripts, Makefile / justfile / Taskfile targets;
- CI workflows and publish steps (npm, crates, container images);
- Dockerfile and compose files;
- `.env` files and `secrets/` folders, which become suggested guard rules;
- the version file, existing tags, the changelog, the merge style in your history;
- CLAUDE.md, AGENTS.md and CONTRIBUTING.md, named so their rules can be proposed but never copied
  silently.

Anything detection can't find is asked about, never guessed.

**Typical playbooks**, to start small and grow:

| Project | `## implement` | `## pre-release` / `## release` |
|---|---|---|
| npm library | `test`, `build`, lint/typecheck checks | `versionFile = package.json`, `artifact = npm view --prefer-online <name>@{version} version`, `merge = …` |
| Go / Rust CLI | `test`, `build`, vet/clippy checks | `versionFile = VERSION`, `merge = …` |
| web service | `setup` (install + copy `.env`), `test`, `run`, a `health` check, `(ui)` checklist items | `versionFile`, `merge = …` |
| Docker app | `dev = docker compose up -d --build`, a `health` check | `preflight = docker build .`, `artifact = docker buildx imagetools inspect <image>:{version}` |

## How the file is organized

Sections follow the stages (`## global`, `## plan`, `## implement`, `## pre-release`, `## release`).
Inside each one, content has three tiers:

| Tier | Written as | What happens |
|---|---|---|
| 1. checks | a ` ```flow ` block of `key = value` lines, and ` ```flow-check <name> ` command blocks | gates run them and record pass/fail. **Hard.** |
| 1. guard rules | a ` ```flow-guard ` block in `## global` | checked on every command and edit. **Hard.** |
| 1. worker setup | a ` ```flow-worker ` block in `## global` | runs first in every `flow_stage` worker (for example, exporting a test password) |
| 2. checklist | `- [ ] item` lines | you confirm them as a set at the gate |
| 3. prose | any other text | shown to the agent when the stage starts. Advisory. |

**Checklist tags:**
- `- [ ] (ui) …` applies only to `--ui` features.
- `- [ ] (versioned) …` applies only when the flow ships a version.
- `- [ ] (docs) …` is kept on a `--docs` flow. Other `## implement` items are skipped there, since a
  docs flow builds nothing.

**After-merge checks.** A ` ```flow-check <name> ` block under `## release` runs from the main
checkout when `flow finish` closes the feature, after the release is recorded and before anything is
removed. Use it for steps that only make sense after the merge, like a build from main or a deploy
check. If one fails, finish stops and removes nothing. A `- [ ]` item under `## release` stays a
question for you instead: it closes with your Finish? answer.

If you change the items, you're asked again.

**Prose:** your `## implement` prose replaces dev-flow's built-in "senior discipline" guidance.

Example:

````markdown
## implement
```flow
test = npm test
run = npm run dev
health = curl -fs localhost:3000/healthz
healthWait = 30
```
```flow-check overflow
node scripts/check-overflow.mjs
```
- [ ] visual pass at 390px and 1280px: no overflows, no stray scrollbars
Prefer feature flags for risky paths.
````

## Implement settings

| Key | What it does |
|---|---|
| `setup` | runs once in a fresh worktree at `approve`, for example `cp .env.example .env && npm ci`. A failure fails the gate. |
| `test` | your test command |
| `build` | runs at `verify` |
| `run` | how the agent starts the app to try it. dev-flow never runs it itself. |
| `dev` | the dev deploy `verify` runs before asking you. It must start in the background and exit, like `docker compose up -d`. |
| `seedData` | runs before the health probe |
| `health` | the health probe. After a deploy, `verify` re-runs it and refuses if it fails. |
| `healthWait` | seconds the probe keeps retrying, every 2s (default 30; `0` = try once) |
| `devLockWait` | seconds `verify` waits for another flow's deploy on the same port to finish (default 900) |
| `servedBuild` | prints the commit the running app serves. `verify` checks it's this branch's HEAD. |

The health probe runs in the worktree, so it can compare the app's build stamp with
`git rev-parse HEAD`. Without a probe, `verify` says `health: none configured` and `flow doctor`
flags it.

### Dev port and parallel flows

By default, two flows on one machine share one dev stack. To let them run side by side:

```flow
port = 8090                 # default dev port, exported as $DEV_FLOW_PORT
parallelDev = yes           # can two instances run side by side? (no = replace or wait only)
instanceMem = 2G            # what one instance needs, checked against free RAM
instanceDisk = 5G           # ...and against free disk
dev = BFF_PORT=$DEV_FLOW_PORT COMPOSE_PROJECT_NAME=app$DEV_FLOW_SUFFIX docker compose up -d
devDown = COMPOSE_PROJECT_NAME=app$DEV_FLOW_SUFFIX docker compose down
servedBuild = curl -fsS http://127.0.0.1:$DEV_FLOW_PORT/version
```

`$DEV_FLOW_SUFFIX` is empty on the default port and `-<slug>` on any other, so a second instance gets
its own compose project. The deploy output shows what the variables resolved to.
`flow finish` runs `devDown` for an instance on a non-default port. Two verifies never deploy on one
port at once: the second waits up to `devLockWait` seconds, or goes alongside when `parallelDev = yes`. See
[concurrency](concurrency.md#sharing-one-dev-stack).

### One instance per flow

When the machine's own app must stay out of reviews (it holds your real data), give every flow its own
instance instead:

```flow
devInstance = per-flow      # every verify on the flow's own instance; down on the Verified? answer
port = 8091                 # the first review instance's port
maxInstances = 3            # ports 8091 … 8093; a fourth verify waits for one to free
dev = BFF_PORT=$DEV_FLOW_PORT DATA_DIR=$DEV_FLOW_DATA docker compose -p app$DEV_FLOW_SUFFIX up -d --build app
devFull = BFF_PORT=$DEV_FLOW_PORT DATA_DIR=$DEV_FLOW_DATA docker compose -p app$DEV_FLOW_SUFFIX up -d --build
devDown = docker compose -p app$DEV_FLOW_SUFFIX down -v
seedData = ./scripts/seed-test-user.sh "$DEV_FLOW_DATA"
```

- `$DEV_FLOW_SUFFIX` is always `-<slug>`, the first port included, and `$DEV_FLOW_DATA` is a throwaway
  folder (`.dev-flow/<slug>/dev-data`) made before the deploy and removed with the instance.
- `flow verify` reserves a free instance (the flow's own if it holds one), deploys and asks Verified?;
  `flow verify --confirmed` records the answer, runs `devDown` and frees the reservation. A re-verify at
  pre-release brings one back up and down again. All taken: verify waits up to `devLockWait`, then names
  the holders. It never replaces another flow's instance.
- `flow check` and `flow release` don't run `health`: only verify's deploy has something of this flow to
  probe.

### What a change deploys

`flow verify` deploys what the change needs, from the paths the branch changes (since the last
Verified? on a re-verify):

| Key | Meaning |
|---|---|
| `noDeployPaths` | globs that need no deploy (default: `docs/`, README/CHANGELOG/CONTRIBUTING, tests). All paths match → nothing is built or deployed, and Verified? is asked and recorded without a deploy |
| `fullDeployPaths` | globs that need the full rebuild — any match runs `devFull` instead of `dev` |
| `devFull` | the full rebuild and redeploy (every image) |
| `devTimeout` | seconds `dev` / `devFull` may run before it is killed (default 900) |

Globs: `**` crosses folders, `*` doesn't, a glob with no `/` matches the file name anywhere, and `!glob`
takes paths back out (`*.md !docker/agent-skills/**`: markdown an image ships is not docs). The
plan's `flow-verify` block (`deploy = none|app|full`) can raise the scope, never lower it. Every
code plan carries that block (see [gates → approve](gates.md#approve-approve)); the old
`verifySteps` key no longer changes anything.

## OpenSpec

Plans are [OpenSpec](https://github.com/Fission-AI/OpenSpec) changes by default. The CLI ships
with dev-flow. `specs = plan` under `## plan` opts a project out: its plans are plan.md.

````markdown
## plan

```flow
specs = plan
```
````

- **The baseline is in git.** `openspec/specs/<capability>/spec.md` says what the system does today.
  A repo without `openspec/` needs no setup: the first flow's `flow spec sync` runs
  `openspec init --tools none` on its branch, adds `openspec/changes/` to `.gitignore` and commits
  both with the fold, so the baseline ships with that feature. To set it up first (to capture a
  baseline before any feature), `flow init --answers specs=openspec --confirmed --track` does it on
  the default branch.
- **Each plan is an OpenSpec change** in `.dev-flow/<slug>/plan/`: proposal, delta specs, design
  and tasks, with the `flow-verify` block at the end of `tasks.md`. It is never committed. When the
  flow is linked to Jira, every plan version and the final change are attached to the issue as
  `openspec-<slug>-<version>.md`.
- **The deltas reach the baseline with the feature.** At pre-release, `flow spec sync` folds them
  into `openspec/specs/` on the branch and commits them. The PR merges code and spec together.
- **Only dev-flow writes the baseline.** The agent can't edit the repo's `openspec/specs/` or
  `openspec/changes/`, or run `openspec archive`, `init` or `update` (their `--help` is fine).
  Reading (`openspec list`, `show`, `validate`) is fine, and `flow spec check` validates a change the
  way Approve? will. A capability's prose (`## Purpose`, `## Where it lives`) changes the same way
  as its requirements: the delta spec carries the new section and the fold writes it.
- **A flow's format is fixed at Approve?.** Before that, the plan on disk decides (a `proposal.md`
  means OpenSpec, a plan.md written before a switch stays plan.md), else the playbook. An approved
  flow keeps its format to the end, so switching the key never strands a plan.
- **Capturing what the code already does.** In an existing codebase the baseline starts empty.
  `flow start <slug> --baseline` is a spec-only flow for filling it: its change only adds
  requirements describing current behavior, each proven by `run` or `test` steps against the
  existing code. `flow spec sync` is its only commit, and verify and release refuse a branch that
  changes code. Capture a few areas per flow; behavior the code turns out to lack is parked as a
  fix, not fixed there.
- `flow status` says which format new flows use, and the bound flow's own when it differs. A flow's
  stage line shows `specs openspec`.
- **Set up through dev-flow, not by hand.** The agent can't run `openspec init` or `update`.
  Running them by hand gives a half-set-up repo, and `--tools` installs OpenSpec's own workflow
  skills, which plan, apply and archive outside the gates.
- `flow doctor` flags an `.gitignore` without `openspec/changes/` once `openspec/` exists, a
  playbook that names `specs = openspec` with no `openspec/config.yaml`, and `openspec/` in a repo
  whose playbook says `specs = plan`. `flow start` lists them under playbook gaps.

## Guard rules

Your project's own safety rules go in a `flow-guard` block in `## global`:

````markdown
## global
```flow-guard
deny    \bgit\b[^\n]*\bworktree\s+prune\b :: it prunes other sessions' worktrees
confirm \bgit\b[^\n]*\bbranch\s+(?:-D\b|--delete\b) :: deletes a branch git can't see as merged
confirm \bdocker\b[^\n]*\bcompose\b[^\n]*\brestart\b :: drops a permanent upstream connection
protect docker/.env*                 :: live secrets, and any backup copied beside them
forbid  docker/secrets               :: secret storage
```
````

| Verb | Applies to | What happens |
|---|---|---|
| `deny` | a bash command (regex) | blocked |
| `confirm` | a bash command (regex) | refused with your reason; the agent asks you in chat, and on your yes re-runs it prefixed with `DEV_FLOW_CONFIRMED=1` |
| `protect` | an edit/write path | refused with your reason; the agent asks you in chat, and on your yes repeats the edit |
| `forbid` | an edit/write path | blocked |

Tips:
- Text after ` :: ` is the reason, shown when the rule fires. Name the safe form in it (`scope it with
  --no-deps`): the agent reads it on every refusal, so it can use that form instead of asking you.
- A `confirm` or `protect` never opens a dialog. The yes counts only after you reply in chat, and it
  covers that exact command or path. When a safe form always exists, prefer `deny` with the safe form
  in the reason: the agent fixes the command itself and you are never asked.
- `flow guard "<command>"` or `flow guard --path <file>` shows which rule fires, without running anything.
- `flow_stage` workers get these rules in their brief. A worker has no one to ask, so `confirm` and
  `protect` are refusals for it, and the reason you write is what it reads.
- An invalid regex makes the playbook invalid, and `flow init` refuses it.
- Match the **verb** you mean, not a flag. `\bgit\b[^\n]*--force` also blocks
  `git filter-branch --force`.
- You don't need a rule for force pushes. dev-flow already asks you about every one.
- A path rule on a directory covers everything under it, including files that don't exist yet.
- A glob only works in the **last** path segment: `docker/.env*` covers `.env` and
  `.env.bak-2026`. A glob anywhere else matches nothing, and `flow init` warns about it.
- Rules are matched per shell segment (`;`, `|`, `&&`). Read-only commands like `grep`, `cat` and
  `git log` are skipped, so `grep "git push --force" docs/` is just a search. Read-only commands that
  can write (`find -delete`, `sort -o`) are still checked.
- Guard rules belong in `## global` only. A block under a stage is ignored with a warning.

## Design systems

The design system lives in your repo as code: a tokens stylesheet, base controls built on it, a
catalog that shows them. The playbook doesn't hold a copy. It points at them, and the `--ui` approve
gate holds every mockup to them.

````markdown
## global
```flow
designSystem = src/styles/tokens.css, src/styles/app.css
designCatalog = design-system/catalog.html
mockupWidths = 390, 1280
```
````

- **`designSystem`**: every mockup must link at least one of these stylesheets, from the main
  checkout (`../../../../src/styles/tokens.css` from `plan/mockups/`). A mockup's own `<style>` or
  `style=""` may lay things out but may not set a colour (`#hex`, `rgb()`, `hsl()`, `oklch()`…) or a
  `font-family`. It uses tokens (`var(--…)`) and classes for those. The picture you approve is then
  the one the shipped CSS draws.
- **`designCatalog`**: the plan hint tells the agent to compose screens from the controls there, and to
  name any control it lacks as a requirement of its own, so a new control shows up at Approve?.
- **`mockupWidths`**: every screen is rendered and embedded at each width.
- **Without these keys** the mockup gate is what it was: one render per screen, embedded.

What the code does is enforced with the tools you already have:

````markdown
## implement
```flow-check tokens
node scripts/check-tokens.mjs
```
- [ ] (ui) new controls added to the catalog
````

plus, if tokens should change only with design sign-off, a guard in `## global`:
`protect src/styles/tokens.css :: design tokens change with design sign-off`.

`flow init` offers `designSystem` when it finds a stylesheet with many custom properties or the
Tailwind entry, and `designCatalog` for `.storybook/` or `design-system/catalog.html`. `flow doctor`
flags a path that isn't in the repo.

**No design system yet?** The `flow-design` skill builds one in its own flow
(`flow start design-system --ui`). It extracts the tokens and controls the app already has, or makes
a small set from your brand colours and font. It also writes the catalog page and a token check, and
sets the keys above. Moving existing screens onto the tokens is left to later flows, one per screen.

## Release settings

These go under `## pre-release` or `## release`. Either section works.

| Key | Default | What it does |
|---|---|---|
| `versionFile` | — | the version manifest (`package.json`, `VERSION`, …). Without it, releases are unversioned. |
| `versionTag` | `v{version}` | tag format |
| `versionSites` | — | other files that carry the release literal and move with every bump (a compose image-tag default, an install snippet). They count as release prep, and when a parallel release takes the number the gate rewrites them along with `versionFile` and the changelog. |
| `changelog` | `CHANGELOG.md` | set it empty (`changelog =` or `changelog = ""`) to opt out |
| `merge` | *(asked)* | how a PR lands: `squash`, `merge`, `rebase` or `any`. See below. |
| `version` | `ask` | who makes the release call: `ask` (you, at Approve? — the kind of bump, changeable until the tag), or `versioned` / `unversioned` for every flow |
| `ask` | `on-change` | `on-change`: Release? answers itself when only release prep changed. `always`: ask every time. |
| `finish` | `on-change` | `on-change`: Finish? answers itself when nothing is open (see [gates](gates.md#finish-finish)). `always`: ask every time. |
| `publish` | `gate` | `gate`: on GitHub, `flow release` pushes, opens the PR, waits for CI, merges and tags itself. `manual`: the agent runs those steps. Other forges are always manual. |
| `tagWait` | `ci` | `ci`: the gate cuts the tag only once the merge commit's CI is green. The tag publishes from that commit, so a red build is never released. `none`: tag right after the merge. |
| `recheck` | `prep-skip` | `prep-skip`: checks stay green across a commit that holds only the version bump and changelog. `always`: re-run them. |
| `yolo` | `all` | `until-release`: a yolo given earlier never answers Release? for a flow that cuts a version. The gate asks, and only your answer to that question releases. A flow that merges unreleased goes through. |
| `reflect` | `on-friction` | `always`: run the closing reflection on every finish |
| `review` | `/flow-review` | the review step, run in implement before Verified?. `flow verify` requires one on record (see [gates](gates.md#verify-verified)), and so does `flow release`; set it empty to turn that off. |
| `preflight` | — | runs in the worktree at `flow release` before anything ships, for example `docker build .` |
| `artifact` | — | proves the release was published, for example `npm view <pkg>@{version} version` |
| `releases` | `true` | `false` skips creating a forge release |

`## pre-release` prose is a good place for your versioning rules, such as "minor for user-facing
features, patch otherwise". The gates check the mechanics: the version is bumped past the last tag,
and the changelog has the entry. See [gates](gates.md#release-release).

A changelog entry describes the branch's **net change**, not its commit history. A feature that took
several commits is one entry.

### The merge policy

A squash and a merge commit look the same until someone needs to know which one a release contains.
So dev-flow asks.

| Policy | Main gains | Provable with git alone? |
|---|---|---|
| `merge` | a merge commit plus the branch's commits | yes |
| `squash` | one new commit | no, it asks the forge |
| `rebase` | the branch's commits with new SHAs | no, it asks the forge |
| `any` | no policy, and no asking | — |

- **`flow init` and `flow start` ask** if it isn't set, with evidence from your history.
- **The guard enforces it.** `gh pr merge <n> --squash` under `merge = merge` is blocked, and a merge
  with no style flag asks you. Put the PR number *before* the flag.
- **Merge only once CI is green.** On GitHub the release gate waits for the PR's checks and merges
  in this style itself. Local checks can't run CI-only jobs.
- **The release record proves** that what landed matches the policy. When it can't tell, it prints a note
  instead of refusing.

dev-flow can't stop someone clicking the merge button in the web UI. Use your forge's
merge-strategy setting for that.

## Global settings

| Key | Default | What it does |
|---|---|---|
| `defaultBranch` | `main` | |
| `forge` | detected from `origin` | `github` (uses `gh`), `gitlab` (uses `glab`) or `self` (no automatic releases; merges proven by git ancestry) |
| `branchPattern` | `feat/{slug}` | |
| `worktreeDir` | `.dev-flow/{slug}/worktree` | |
| `mainHook` | `true` | install the `pre-commit` hook that blocks main commits |
| `mockupGlobs` | `*.png` | what counts as a mockup render for `--ui` |
| `designSystem` | — | stylesheets every `--ui` mockup must link (comma list). See [design systems](#design-systems). |
| `designCatalog` | — | where the controls and tokens are shown: a catalog page, a doc, `.storybook` or a URL |
| `mockupWidths` | — | widths every `--ui` mockup is rendered at, e.g. `390, 1280` |
| `bashTimeout` | `inject` | `require`: refuse shell calls with no timeout, instead of adding one |

A ` ```flow-jira ` block under `## global` turns on the Jira sync. `flow jira init` writes it; see [jira.md](jira.md).

## flow init in detail

- **Fresh repo:** prints the detection report and the questions. Writes nothing.
- **`--answers key=value …`** (or `--answers-file <path>`) applies answers as targeted edits. Your
  hand-written lines survive. It shows a diff, and writes only with `--confirmed`. Keys include
  `forge`, `defaultBranch`, `setup` / `test` / `build` / `run` / `dev` / `health`,
  `versionFile` / `versionTag` / `changelog`, `releases` / `artifact` / `preflight` / `merge`, and
  `check.<name>` for a check block (an empty value removes it).
- **`--write-file <path>`** (or `--write "<content>"`) replaces the whole file, after validating it.
- **`--track`** commits the playbook. **`--draft`** prints the draft without writing.
- **Existing playbook:** init becomes a doctor. It reports drift, dead commands, an unparseable
  manifest and leftover feature folders, and never rewrites your file. `--force` regenerates it from
  fresh detection, with your OK and a `.bak`. `flow doctor` runs the same checks without offering
  changes.
- **Hook managers** (husky, lefthook): init prints the hook lines for you to add instead of installing
  a hook git would ignore.

`.dev-flow/` ignores itself except for `project.md`. To track the playbook in a repo that ignores
the folder: `git add -f .dev-flow/project.md && DEV_FLOW_ALLOW_MAIN=1 git commit -m "track project.md"`.

## How the agent reports

The gates enforce state. How the agent *talks* about it is a convention built into the skill, so
every repo gets it without writing any prose.

**Two copies of each result.** The agent's copy has every instruction. Your copy shows the report head,
the facts and the one question for you. It never shows a command for you to type.

**Every report has the same four parts.** The gate builds the head, the facts and (at a question) the
options; the agent writes only Done and picks the option it recommends:

> **💬 Release prep done · `dark-mode`** — 🔍 pre-release (stays)
> version `0.56.0` ~ · ui `on` ✓ · checks test ✓ build ✓ · commits `4 ahead, 0 uncommitted`
>
> **Done:**
> - Review: 0 must, 0 should
> - CHANGELOG `## [0.56.0]` folded from `Unreleased`; manifest bumped
>
> **Next steps:**
> - ***Release*** → a minor release (0.56.0 if nothing else releases first)
> - *Different version* → patch, minor or major
> - *No-version* → merge only, the entry stays under Unreleased
> - *Yolo* → release and finish without stopping
> - or say what to do differently

**The head** says which gate ran, what came of it, and where it left the stage:

| Outcome | Means |
|---|---|
| ✅ | the gate passed (`Plan approved`, `Checks passed`, `Verified`, `Released`, `Finished`) |
| 💬 | it waits on your answer (`Plan ready for approval`, `Ready for your check`, `Release prep done`, `Ready to finish`) |
| ⏳ | a step of a longer run (a publish waiting on CI) |
| ❌ | it refused (`Release refused`, …) — Next steps lists the ways to unblock it |

After the dash: `📝 plan → 🔨 implement` when the stage moved, `🔨 implement (stays)` when it did not,
`🏁 done` once finish removed the flow.

**The facts** are the stage line's values that need a look: defaults and the playbook's own rules
are left out, and what waits on you comes first. `flow status` shows the full stage line, where every
value carries a mark:

| Mark | Means |
|---|---|
| `✓` | you decided |
| `✓playbook` | a rule or default decided |
| `~` | the agent assumed it, and you can veto it |
| `?` | waiting on you |

**Next steps** is always a list: your options at a question (recommended first, yolo last), the ways
to unblock a refusal, or one *Continuing* line when the agent simply carries on.
