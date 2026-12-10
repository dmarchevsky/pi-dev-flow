> Part of the **dev-flow** playbook. Ground rules: [../SKILL.md](../SKILL.md).

## Stage: plan

No code edits before approval. Reads are always allowed.

1. **Research** the code the plan needs.
   **The verdict may be "don't do it".** When research shows the idea is not
   feasible, not worth its cost, or already settled (typical for an
   evaluate or spike ticket), say so plainly and propose dropping it. Don't
   invent a deliverable so there is something to approve: a docs change
   whose only content is "we looked, it doesn't apply" is not a reason to
   approve. Still write the plan — it is the verdict's record (with Jira
   linked it is attached to the issue) — and ask Approve? as step 5 says.
2. **Clarify before drafting — when there is something to clarify**: open
   questions, or more than one sound approach → give your direction in chat
   (the problem in one sentence, the fix in a few plain lines, the unknowns)
   and ask. Draft after the direction is confirmed. Nothing open and one
   obvious approach → skip this round: write the plan and go to Approve?,
   which is the operator's chance to redirect. File-by-file detail belongs
   in the plan, not chat.
   **A thin brief is always something to clarify.** A Jira issue or roadmap
   item with a line or two of description (the start gate says so) leaves
   the outcome, the scope edges and "done" to your guess: ask those first,
   in chat, and stop. With Jira linked, the questions go to the issue and
   the reply comes back as the operator's answer. Never fill a thin brief
   with assumptions and present them only at Approve?.
3. **Write the plan.** Which format: the stage line's `specs` field.
   `specs openspec` (the default) → an **OpenSpec change** in
   `.dev-flow/<slug>/plan/`, described below this plan.md shape; its rules
   are the same, by requirement name. A playbook `specs = plan`, or a
   plan.md already written before the switch, keeps **plan.md**. The format
   is fixed at Approve?; before that, the plan on disk decides.
   **`.dev-flow/<slug>/plan/plan.md` — a spec, in this shape**
   (patch, docs and fold flows have none). Free prose inside each section;
   the gate checks the headings, the numbering and the step coverage:
   ````
   # <title>
   ## Goal           — the problem and the outcome, a few lines
   ## Requirements   — numbered, each one an outcome someone can check:
   R1. Settings → About shows Codex CLI 0.174.0
   R2. A Codex worker still starts and finishes a turn
   R3. Saving Codex worker settings still works
   ## Out of scope   — what this deliberately leaves alone
   ## Approach       — design, files to touch, evidence gathered at plan
   ## Risks
   ## Verify
   ```flow-verify
   deploy = full          # none | app | full
   profiles = codex       # optional: compose profiles the check needs
   - [ ] run R1: docker exec lettuce$DEV_FLOW_SUFFIX-app-server-1 codex --version | grep -q 0.174.0
   - [ ] test R1: test/version-pin.test.ts › codex pin matches the image
   - [ ] look R1,R3: Settings → About says 0.174.0; Settings → Codex workers saves
   - [ ] defer R2 (needs your endpoint and key): launch a Codex worker; it finishes a turn
   ```
   ````
   - **Requirements** say *what* must hold, not how: one observable outcome
     per line, numbered once (`R1.`). A requirement nobody could check is a
     wish — rewrite it until a command, a test or a look can decide it.
   - **Every verify step has a kind and the requirements it proves**, and
     every requirement has at least one step:
     - `run` — a command the gate runs in the worktree after the deploy,
       with `$DEV_FLOW_PORT`, `$DEV_FLOW_SUFFIX`… set; exit 0 passes. Prefer
       it wherever a command can decide: the gate reruns it every verify.
     - `test` — `<file> › <test name>` (or `<file> › <describe> › <test name>`): an automated test `flow check` runs;
       the gate checks it exists.
     - `look` — what the operator checks at Verified?, in the words they
       will see. Only what needs a person.
     - `defer` — nobody can check it in this flow; the brackets say why. It
       is carried as owed to Release?, the PR and Jira, never dropped.
   - `deploy` is how much the look needs: `none` (docs, a host script, a pin
     checked by a read-only `--version`), `app` (the playbook's `dev`), `full`
     (`devFull`: every image rebuilt). `flow verify` deploys what the diff
     needs and the block can only raise it.
   - Probes you ran at plan time go under `## Approach` as evidence. What
     verify finds is the gate's to record (`.dev-flow/<slug>/verify.md`):
     never append a verification record to plan.md.
   - Create it as soon as the direction is confirmed and keep it current: chat
     is lost at compaction, the gate reads the file.
   - The name is the proof: `plan.md`. A preliminary direction goes inside it
     (marked draft) — never a separate file.
   - **Every revision rewrites, never appends.** On feedback, edit plan.md
     into the current plan: replace what changed, delete dropped options,
     requirements and mockups outright, no round markers ("v2", "updated:",
     "previously…", strikethrough). A settled choice reads as a plain
     decision, no rejected alternatives beside it. Chat holds the history;
     plan.md holds only the result.
   - Part of the scope deferred? `flow roadmap add "<title>" --slug=<slug>
     --brief=<notes>` — never a second `.dev-flow/<slug>/` by hand.
   - Run `git log origin/<default>..<default> --oneline` first: local-only
     default-branch commits fall out of the worktree's base (push or re-plan).
   **OpenSpec flow** (the default — the stage line says `specs openspec`):
   the plan is not plan.md but an OpenSpec change in
   `.dev-flow/<slug>/plan/` (never in git; Jira holds a copy). Read the
   baseline first: `openspec list --specs`, then `openspec show <cap> --type
   spec` for each capability the change touches. Reuse a capability's exact
   path, and put a requirement an existing spec already frames there as an
   `ADDED` block rather than in a new capability beside it (Approve? names
   every new capability and the close ones, for the operator to judge);
   never edit `openspec/specs/` (refused: `flow spec sync` folds the change
   in at pre-release). The change is never under `openspec/changes/`, so
   `openspec show|validate <slug>` cannot see it: `flow spec check` runs what
   Approve? will (dev-flow's checks and `openspec validate --strict` against
   the baseline) and records nothing — never stage a copy by hand. The files:
   ````
   .openspec.yaml        schema: spec-driven   (skip_specs: true = no behavior change, no delta)
   proposal.md           # <title>, ## Why, ## What Changes, ## Capabilities, ## Impact, ## Out of scope
   specs/<cap>/spec.md   ## Purpose (required for a new capability), ## Where it lives,
                         … (context sections: optional for an existing capability,
                         each written over the baseline's section of that name), then
                         ## ADDED|MODIFIED|REMOVED|RENAMED Requirements
                         ### Requirement: <name>   — one behavior, SHALL/MUST, ≤500 chars
                         #### Scenario: <name>     — - **WHEN** … / - **THEN** …  (≥1 each)
   design.md             ## Context, ## Decisions (= approach, evidence), ## Risks / Trade-offs, mockup embeds
   tasks.md              ## 1. <group> / - [ ] 1.1 <task + how it is verified> …
                         (the work only — no changelog, version, spec sync or release
                         task: the gates own those, and Approve? refuses them), then
                         ## Verify
                         ```flow-verify
                         deploy = app
                         - run "Theme selection": <command>
                         - look "Theme selection", "Theme persistence": <what the operator sees>
                         - defer "Theme sync" (needs your account): <what>
                         ```
   ````
   - The same rules as plan.md, by requirement **name** instead of `R<n>`:
     every ADDED and MODIFIED requirement has a step; a name two capabilities
     share is written `"<cap>/<name>"`. Verify steps carry no `[ ]` box
     (OpenSpec would count them as tasks).
   - MODIFIED: copy the whole existing block from the baseline, then edit it.
     REMOVED: `**Reason**` and `**Migration**`. RENAMED: `- FROM: ### Requirement: a`
     / `- TO: ### Requirement: b`.
   - Approve? runs dev-flow's checks and `openspec validate --strict` over the
     change against the main checkout's baseline; fix what either names
     (`flow spec check` shows it first). A requirement's text stays under
     500 characters: the detail goes in its scenarios.
   - The baseline's prose is folded too: when the change makes a capability's
     `## Purpose` or `## Where it lives` wrong (a renamed env var, a moved
     file), write the corrected section into that capability's delta spec —
     the whole section, as it should read. A change that fixes only prose
     carries just those sections and no requirement delta.
   - Every revision rewrites, never appends — as for plan.md.
   - **Baseline capture** (`flow start <slug> --baseline`; the start gate
     seeds the proposal): the baseline starts empty in an existing codebase,
     so this flow writes down what the code does *today*. Agree the areas
     with the operator first, a few capabilities per flow. Only `ADDED`
     requirements, each with scenarios, worded as current behavior; prove
     each with `run` or `test` steps against the existing code (a look only
     for what needs a person). The branch changes no code: at implement,
     `flow spec sync` is its commit, and verify/release refuse code changes.
     It owes no review, and Verified? answers itself when every step is a
     `run` or `test` that passed — so Approve? is the operator's real read.
     A behavior the code turns out not to have is dropped from the capture
     or parked as a fix with `flow roadmap add`, never fixed in this flow.
4. **UI feature?** Mockups in `plan/mockups/`, one `<screen>.html` per
   screen/state, using the project's real stylesheet and class names.
   - No worktree exists yet: link the **main checkout's** stylesheet
     (`../../../../<path>`), never another feature's worktree (refused).
   - **Design system** (playbook `designSystem` / `designCatalog`, shown in
     the plan hint): link its stylesheet(s) and build from its classes and
     tokens (`var(--…)`). A mockup's own CSS may lay things out but sets no
     colour or font: Approve? refuses one that does, or that links none of
     the stylesheets. Compose screens from the controls in the catalog; a
     control the catalog lacks is a requirement of its own
     (`Rn. new control: …`). No `designSystem` and the project has screens →
     say so once in the report; the `flow-design` skill builds one in its own
     flow.
   - Render every mockup with headless chromium (`chromium`,
     `chromium-browser`, `google-chrome`, else playwright's
     `~/.cache/ms-playwright/*/chrome-headless-shell-linux64/chrome-headless-shell`)
     at the project's widths (playbook `mockupWidths`, which Approve? checks:
     every screen at every width; else 390 and 1280):
     `<binary> --no-sandbox --disable-gpu --hide-scrollbars --virtual-time-budget=5000 --window-size=<w>,<h> --screenshot=plan/mockups/<screen>-<w>.png file://<abs path>`
   - Embed every render in plan.md (OpenSpec: design.md) as an image:
     `![<screen> — phone](mockups/<screen>-390.png)`. The gate refuses any
     render not embedded and any `.html` without a shot.
   - Revisions: a dropped screen or variant → delete its `.html`, its
     `<screen>-<w>.png` shots and its embed; a changed screen → edit the same
     `<screen>.html` and re-render over the same filenames (no `-v2` copies).
     At Approve?, `plan/mockups/` holds only what plan.md shows.
   - No chromium anywhere → tell the operator and ask; HTML-only only with
     their OK. Never fake or skip silently.
   - Tips: prefer a static strip (just the component, real stylesheet) over a
     full page; shots never scroll; use a fresh `--user-data-dir` per UI
     state; caption planned behavior as planned; if a shot fights you twice,
     verify the state in the DOM and move on.
5. **Ask Approve? and stop.** Report: the gate's head and Next steps (ground
   rules). A "don't do it" verdict → lead with it and its evidence in a few
   lines, and make ***Drop*** the first, recommended answer in Next steps; a
   docs note or roadmap item comes only as the alternative, and only when the
   next session would really look there. The operator answering **drop**
   (abort, scrap…) is their word: run `flow abort <slug> --confirmed` at once,
   without asking Drop plan? again. A `--patch` / `--docs` flow: name the mode and the
   one-line change in the question — the answer grants the mode. Versioned project with playbook `version = ask`
   (the default): the same question asks the **release call** — a patch, minor or major release (propose one by
   the playbook's versioning rule) or merge unreleased. Only the kind is recorded, never a number: the gate counts
   it from the newest tag when the release runs. Answer → `flow approve --confirmed --version=patch|minor|major` or
   `--no-version` (yolo → add `--yolo`); without the call the gate refuses and keeps nothing.
   The call is not asked again. The operator can change it at any later point until the tag: `flow bump
   <patch|minor|major|none> --confirmed`, or `--version=<kind>` / `--no-version` on a confirmed verify or release call.
   A fold flow — one started with `--reflections`, as `flow reflect plan` prints it — carries no call: on a versioned project it always merges unreleased, and `--version=<kind>` or `flow bump <kind>` is refused.

Approval creates the worktree and branch and runs `commands.setup` there; a
failing setup fails the gate and the next approve retries it. `(ui)` playbook
items apply only to UI features.
