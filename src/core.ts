/**
 * dev-flow core: config, flow state, stage gates and guard decisions.
 *
 * Pure(ish) logic only — no pi imports here so it is unit-testable with
 * `node --test`. The extension in extensions/dev-flow.ts is thin wiring.
 */
import { existsSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import { createHash } from "node:crypto";
import os from "node:os";
import path from "node:path";

/** A feature's stage. There is no "done": flow finish deletes the feature's state outright. */
export type Stage = "plan" | "implement" | "pre-release" | "release";

export interface Check {
	ok: boolean;
	at: string;
	/** The worktree state this check actually ran against (see checkFingerprint). A record whose
	 *  fingerprint differs from the current tree at gate time was measured against code that no
	 *  longer exists — green is not enough when the tree moved under it. Absent = recorded by an
	 *  older build, or git could not be asked: never proven stale, never dropped. */
	wt?: string;
	/** HEAD when the check passed, recorded only when the tree was clean then: lets the release gate tell
	 *  "nothing but release prep was committed since" from a real change (see prepOnlyChange). */
	head?: string;
	/** Carried over a release-prep-only commit instead of being re-run (keepThroughPrep) — the release gate says so. */
	prep?: boolean;
}

export interface StageCheck {
	name: string;
	cmd: string;
}

export interface FlowState {
	slug: string;
	stage: Stage;
	ui: boolean;
	branch: string;
	worktree: string; // relative to repo root, filled at approve
	createdAt: string;
	approvals: Record<string, string>;
	checks: Record<string, Check>;
	confirmations?: Record<string, { hash: string; at: string; note?: string }>;
	patch?: boolean; // chore release: no plan document, all gates intact
	docs?: boolean; // docs-only release: no plan document, no tier-1 checks; worktree discipline and the full release stay
	flowVersion?: string; // dev-flow build that started the feature (stamped at start, shown by status)
	noVersion?: boolean; // operator chose: this flow ships merge + changelog only — no bump, no tag, no forge release; the entry rides under Unreleased until the next versioned release folds it
	yolo?: boolean; // operator said "yolo" at any gate question: that one answered, every later one pre-confirmed; checks and guardrails stay
	setupAt?: string; // commands.setup exited 0 in this worktree — a reused worktree reruns it only when unset (#49)
	publish?: { pr?: number; merged?: string; tag?: string }; // set when the release gate publishes itself (GitHub): what it has done so far — every step re-probes the forge, this only feeds the hint and the result
	releaseVersion?: string; // the version that was tagged — read from the merge commit (or the branch head) when the tag is cut, never pinned earlier; release-done publishes this, not whatever a checkout says later (#52)
	forgeReleaseSkipped?: string; // a gh/glab release create that failed: release-done says so, finish names it so the missing forge release cannot slip past (#63)
	staleBuild?: string; // release ran under an older dev-flow than the checkout by operator choice ("<loaded> (checkout <disk>)"); release-done repeats the acknowledgement
	pendingAsk?: string; // the checkpoint word a gate asked for and has not been given ("Approve?", "Verified?", …) — presentation only (💬 in the footer), it never gates
	/** when flow verify at pre-release asked Verified? over review fixes; cleared by the answer — flow release refuses while it is set */
	reverifyAsked?: string;
	releaseOnly?: boolean; // verify found nothing on the branch but unreleased work on main: this flow only cuts the version (#161)
	/** gh#299: the release call came from the agent's --version on a confirmed Approve? whose operator answer named
	 *  no kind — a proposal, not the operator's word. Shown with Verified?, cleared by their answer or flow bump. */
	versionProposed?: boolean;
	versionChoice?: string; // the operator's release call, recorded with Approve?: patch | minor | major (a decision, never a number: counted from the newest tag at release, so a parallel flow taking the number moves it), "next" (playbook version = versioned: any bump past the last tag) or "unreleased"; any gate call before the tag can change it
	versionFrom?: string; // the manifest version when the call was recorded — only for the hint's "as things stand" number; the gate counts from the newest tag
	/** the session and its operator-message count when Verified? moved this flow to pre-release (gh#254): under
	 *  yolo = until-release, a message after it is the operator's own Release? word, not a replayed plan-stage yolo */
	verifiedAtMessage?: { key: string; users: number };
	/** who answered the last Verified?: the operator's own word, or a standing yolo that pre-confirmed it */
	verifiedBy?: "operator" | "yolo" | "proved";
	/** a docs flow's changed paths that are not documentation (its branch vs the default branch, plus uncommitted):
	 *  any at all and the tier-1 checks apply to it as to any flow — docs mode skips them for docs, not for code */
	docsCode?: string[];
	/** reflection rows this flow set out to fix (`flow start --reflections=r3,r7`): finish closes each as fixed by
	 *  this flow, unless `flow reflect defer <id> "<why>"` left it open with a reason */
	reflections?: { id: number; body: string; deferred?: string }[];
	/** the Jira issue this flow syncs with (`flow start --jira=KEY`, project.md flow-jira) */
	jira?: JiraLink;
	/** the plan's requirements as the operator approved them, id → text: a requirement added, reworded or dropped
	 *  after Approve? is named at Verified?, so nobody verifies against a spec they never saw */
	approvedReqs?: Record<string, string>;
	/** the plan's format: `openspec` (an OpenSpec change in plan/) or `plan` (plan/plan.md). Until Approve? it follows
	 *  the playbook (or the plan already on disk) on every read; `flow approve` stamps it for the flow's life. An approved
	 *  flow from before 0.111 without the field is a plan.md flow. */
	specs?: "openspec" | "plan";
	/** a baseline-capture flow (`flow start <slug> --baseline`): its change only ADDs requirements for what the code
	 *  already does, proven against the existing code; the branch ships openspec/specs/ and release prep, no code */
	baseline?: boolean;
	/** the change digest `flow spec sync` folded into the worktree's openspec/specs/ — Release? refuses when the
	 *  change moved since (or was never folded) */
	specSynced?: string;
	/** the default branch's baseline tree (`openspec/specs`) that fold was made over — a rebase onto a baseline
	 *  that moved since asks for the fold again */
	specSyncedBase?: string;
	/** at Approve?, what the baseline said for each requirement the change MODIFIES, REMOVES or RENAMES
	 *  (`<cap>/<name>` → digest): spec sync refuses to fold a delta whose baseline another flow changed since */
	baselineAt?: Record<string, string>;
	/** what the last Verified? stands on, step by step: `pass` — the gate ran or found it; `looked` — the operator's
	 *  word; `owed` — a look a yolo answered without anyone looking; `deferred` — a defer step, checked nowhere yet.
	 *  Owed and deferred steps are named at Release?, in the PR body, on Jira and at finish. */
	verifyChecks?: { kind: StepKind; reqs: string[]; text: string; why?: string; result: "pass" | "looked" | "owed" | "deferred" }[];
	/** the worktree fingerprint the plan's run and test steps last passed over — a confirm over the same tree does not rerun them */
	stepsPassed?: string;
	verifiedHead?: string; // HEAD the operator's Verified? was given over — release names commits after it, so the word is not recorded as the verdict for a tree nobody looked at (#162)
	reflectedAt?: string; // a reflect worker reported for this flow — finish runs one first while this is unset (only --no-reflect --confirmed skips it)
	devPort?: number; // the port the operator chose for this flow's dev deploy when the default was held by another flow — finish stops it (devDown)
	friction?: number; // process refusals, a gate refusing twice in a row, guard blocks and post-Verified? code changes this feature hit (isFriction; a red check alone is not one) — finish skips the closing reflection at 0 (playbook reflect = on-friction)
	reflectApplied?: boolean; // finish filed the closing reflection's own fold/drop recommendations (no question) — like reflectQuiet, nothing is left open for Finish?
	reflectQuiet?: boolean; // finish skipped the closing reflection because the flow had no friction — with nothing else open, Finish? answers itself (release.finish = on-change)
	reviewDeploy?: { wt: string; slot: string; at: string }; // the tree (checkFingerprint) and dev slot `flow verify` deployed for the operator's review — a --confirmed over the same tree does not build and deploy it a second time
	review?: FlowReview; // the review step ran (worker or inline) or the operator skipped it — flow verify (before Verified?) and flow release refuse without one (gh#233)
	aborted?: string; // flow abort on a feature whose worktree exists: the state is a deliberate abandoned-feature record (gh#138) — the doctor's git-consistency sweep must never flag its hand-removed worktree as drift
	/** finish stopped partway on a released flow (a reflection that failed, Finish? declined, a worktree that would not
	 *  go): why, so the next session fixes that instead of guessing — the footer shows 🏁⚠️ while it is set */
	finishStopped?: { at: string; reason: string };
	/** finish did all its work but could not delete these paths of the feature folder (files another user owns):
	 *  the next flow finish only retries that delete */
	cleanupLeft?: string[];
}

/** A recorded review (run in implement, before Verified?): `worker` (a flow_stage review worker reported), `inline` (the agent ran the
 *  playbook's review step and recorded it with `flow review done`), or `skipped` (the operator's word). */
export interface FlowReview {
	by: "worker" | "inline" | "skipped";
	at: string;
	head?: string; // the worktree HEAD the review read — release names commits after it
	verdict?: string;
}

/** Tier-2 item: operator prose; uiOnly items ("(ui)" in project.md) apply only to --ui features;
 *  versionedOnly items ("(versioned)") presuppose a bump/tag and stand down on a --no-version flow (#166);
 *  docs items ("(docs)") keep an implement item on a --docs flow, where implement items otherwise stand down (gh#207). */
export interface ChecklistItem {
	text: string;
	uiOnly: boolean;
	versionedOnly?: boolean;
	docs?: boolean;
}

export interface Commands {
	setup?: string;
	test?: string;
	build?: string;
	seedData?: string;
	/** Must exit 0 only when the app is up locally AND its data looks real. */
	health?: string;
	run?: string;
	/** Deploy to a dev/staging environment before verification — operator reviews the running dev app. */
	dev?: string;
	/** Stop a dev instance this flow started on a non-default port (run by flow finish) — with `devInstance = per-flow`,
	 *  every flow's own instance, right after the operator's Verified? answer. */
	devDown?: string;
	/** The full rebuild and redeploy (every image, not the app alone) — verify runs it instead of `dev` when the
	 *  change reaches `fullDeployPaths` or the plan's flow-verify block says `deploy = full`. */
	devFull?: string;
	/** Print the commit the deployed app serves — verify refuses when it is not the worktree's HEAD. */
	servedBuild?: string;
}

/** How a merged feature branch lands on the default branch (playbook key `merge`).
 *  `any` is an explicit opt-out: "no policy, stop asking" — absent means unset and nagged about. */
export type MergeStyle = "squash" | "merge" | "rebase";
export const MERGE_STYLES = ["squash", "merge", "rebase", "any"] as const;

/** A playbook `merge` value, or null when it is not a policy at all (a typo must not silently mean "no policy"). */
export function parseMergeStyle(raw: unknown): MergeStyle | "any" | null {
	const v = typeof raw === "string" ? raw.trim().toLowerCase() : "";
	return (MERGE_STYLES as readonly string[]).includes(v) ? (v as MergeStyle | "any") : null;
}

export interface Versioning {
	/** Repo-relative manifest holding the version: VERSION | package.json | Cargo.toml | pyproject.toml. */
	file?: string;
	/** Tag template; {version} substituted from the manifest. */
	pattern: string;
	/** Files besides the manifest that carry the release literal (a compose image-tag default): release prep, moved
	 *  with the version — the gate rewrites them when it re-cuts the prep after a parallel release took the number. */
	sites?: string[];
}

/** A dev-flow stage, plus `done` (the flow finished) and `dropped` (the flow was aborted — never a flow stage, only
 *  where an aborted flow's issue goes), as a Jira status mapping target. */
export type JiraStage = Stage | "done" | "dropped";

/** project.md ` ```flow-jira ` block (src/jira/config.ts) — the opt-in Jira sync; absent = off. */
export interface JiraConfig {
	site: string; // acme.atlassian.net
	cloudId?: string;
	project: string; // project key
	issueTypes: string[];
	/** issue type → stage → status names (the first is where dev-flow moves the issue) */
	status: Record<string, Partial<Record<JiraStage, string[]>>>;
	/** which of the agent's closing messages become comments: asks (a question is pending) | all */
	mirror: "asks" | "all";
	/** seconds between reply checks after a question; the last repeats */
	watch: number[];
	/** seconds after the question when the watch gives up */
	watchCap: number;
	/** the Jira accounts whose comments answer dev-flow's questions (and so may grant a gate): account ids, or
	 *  `token` for the token's own account. Unset = the token's account — wrong when the token is a bot's */
	answerers?: string[];
	/** seconds between cheap "did the issue change?" probes while a question waits; 0 = off; unset = 60 */
	probe?: number;
}

/** A flow's link to its Jira issue, in state.json. */
/** The flow's Jira issue as a markdown link (`[LET-29](https://site/browse/LET-29)`), or "" when none is linked. */
export function jiraRef(flow: Pick<FlowState, "jira"> | null | undefined): string {
	const j = flow?.jira;
	if (!j?.key) return "";
	const site = (j.site ?? "").replace(/^https?:\/\//, "").replace(/\/+$/, "");
	return site ? `[${j.key}](https://${site}/browse/${j.key})` : j.key;
}

export interface JiraLink {
	key: string;
	type: string; // issue type name
	site: string;
	/** the token owner's account id — only their comments are answers */
	accountId?: string;
	/** ids of comments dev-flow posted (never read back as answers) */
	posted: string[];
	/** ISO time up to which comments have been read */
	seenUntil?: string;
	/** the newest comment id read (Jira ids grow; its comment times are minute-precision) */
	seenCommentId?: string;
	/** the issue's status as last seen (or last set by dev-flow) */
	lastStatus?: string;
	/** sha1 of files already attached, so a re-ask does not attach them again */
	attached?: string[];
	/** the plan versions posted, oldest first: one per plan iteration (plan.md and the images it shows). `name`
	 *  is "plan v2" (or, from before plans went as comments, the PDF attached: "DEV-7-plan-v2.pdf"); `comments`
	 *  the ids of the comment(s) that carry it */
	plans?: { hash: string; name: string; comments?: string[] }[];
	/** the images uploaded for plan comments, one per distinct content: an unchanged image is shown again from
	 *  its upload; a changed one is uploaded under a versioned name (`login-390.v3.png`) */
	media?: { hash: string; id: string; collection: string; name: string; v: number }[];
	/** the site refused an HTML comment body: plans go as markdown, their images attached as files. (Named anew:
	 *  the `htmlOff` before it was also set by a one-off media refusal, so a stale one is left behind and HTML
	 *  is tried again.) */
	noHtml?: boolean;
	/** openspec flows: digest of the change last attached as openspec-<slug>-*.md — the same change is never attached twice */
	bundled?: string;
	/** the plan iteration the link seeded from the issue (or the roadmap draft): not a plan worth posting yet */
	seeded?: string;
	/** sha1 of the last closing message mirrored — the same message is never posted twice */
	mirrored?: string;
	/** the issue's `updated` time as the probe last saw it, once a full check had read up to it */
	updatedSeen?: string;
	/** the open question a watch is waiting on: armed when it was posted, `checks` made since */
	watch?: { ask: string; since: string; checks: number };
}

export interface Config {
	defaultBranch: string;
	branchPattern: string; // {slug} substituted
	worktreeDir: string; // {slug} substituted, relative to repo root
	mockupGlobs: string[]; // suffix globs required in plan/ when ui (default: rendered screenshots)
	/** Root-relative stylesheets every `--ui` mockup must link (playbook `designSystem`): the design system's
	 *  tokens and base styles. The system itself lives in the repo; the playbook only points at it. */
	designSystem?: string[];
	/** Where the project's controls and tokens are shown (playbook `designCatalog`): a catalog page, a doc or a
	 *  Storybook. The plan brief names it so mockups are composed from what exists. */
	designCatalog?: string;
	/** Widths every `--ui` mockup is rendered at (playbook `mockupWidths`); unset = one render per screen. */
	mockupWidths?: number[];
	/** Forge the release machinery targets: github (gh), gitlab (glab), self (forge-neutral).
	 *  "" = unset → detected from the origin URL at the moment of use. */
	forge: string;
	commands: Commands;
	checkList: StageCheck[]; // tier-1 executable checks (project.md flow blocks)
	/** `flow-check` blocks under ## release: after-merge checks `flow finish` runs from the main checkout once the
	 *  release is recorded, before anything is removed (a post-merge build, a deploy check). */
	releaseChecks: StageCheck[];
	checklist: Record<string, ChecklistItem[]>; // tier-2 operator items per stage
	prose: Record<string, string>; // tier-3 guidance per stage
	versioning: Versioning;
	/** Seconds the post-deploy health probe may keep retrying before the gate gives up (0 = single shot). */
	healthWait: number;
	/** Seconds a verify waits for another flow's deploy on the same port to finish before it gives up (playbook `devLockWait`). */
	devLockWait: number;
	/** Seconds the `dev` / `devFull` deploy may run before it is killed (playbook `devTimeout`; default 900 — a full image rebuild can need more). */
	devTimeout?: number;
	/** The dev deploy's default port (playbook `port`). Unset: dev-flow cannot run a second instance, only name who holds the stack. */
	devPort?: number;
	/** Can two dev instances run side by side (playbook `parallelDev`)? undefined = the playbook does not say. */
	parallelDev?: boolean;
	/** Bytes one dev instance needs (playbook `instanceMem` / `instanceDisk`, e.g. 2G) — the side-by-side feasibility check. */
	instanceMem?: number;
	instanceDisk?: number;
	/** `per-flow`: every verify deploys the flow's own instance (its own port, $DEV_FLOW_SUFFIX always set, $DEV_FLOW_DATA),
	 *  held as a reservation until the Verified? answer and brought down with devDown then. `shared` (default): one stack. */
	devInstance?: "shared" | "per-flow";
	/** per-flow: review instances that may run at once — ports `port` … `port + maxInstances - 1` (default 2). */
	maxInstances?: number;
	/** Globs a change may touch and need no deploy at verify (default: docs and tests — nonDeployPath). */
	noDeployPaths?: string[];
	/** Globs whose change needs the full redeploy (`devFull`). */
	fullDeployPaths?: string[];
	/** `openspec`: a code plan is an OpenSpec change in plan/ and its deltas fold into the committed openspec/specs/
	 *  baseline at pre-release (src/openspec.ts) — the default; `plan`: plan/plan.md. */
	specs?: "openspec" | "plan";
	/** `required`: Approve? refuses a code plan with no flow-verify block (what the operator checks, deploy scope). */
	verifySteps?: "required" | "optional";
	release: { review: string; changelog?: string; releases?: boolean; artifact?: string; preflight?: string; merge?: MergeStyle | "any"; /** `until-release`: a standing yolo never answers Release? (gh#176) */ yolo?: "all" | "until-release"; /** `always`: finish runs the closing reflection even on a flow with no friction */ reflect?: "always" | "on-friction"; /** who decides versioned vs unreleased: asked with Verified? (`ask`, default) or fixed by the playbook (gh#198) */ version?: "ask" | "versioned" | "unversioned"; /** `on-change` (default): Release? answers itself when nothing but release prep changed since Verified? and the version choice is on record; `always` asks it every time (gh#198) */ ask?: "always" | "on-change"; /** `prep-skip` (default): green checks survive a commit that touches only release-prep files; `always` re-runs them */ recheck?: "always" | "prep-skip"; /** `on-change` (default): Finish? answers itself on a clean flow (quiet reflection, no open release items, nothing skipped); `always` asks it every time */ finish?: "always" | "on-change"; /** `gate` (default): on GitHub `flow release` pushes, opens the PR, waits for CI, merges and tags itself; `manual`: the agent runs those steps */ publish?: "gate" | "manual"; /** `ci` (default): the gate tags only once the merge commit's CI is green — a tag publishes from it (gh#271); `none`: tag right after the merge */ tagWait?: "ci" | "none" };
	mainHook: boolean; // flow init installs a pre-commit hook blocking main commits
	/** `inject` (default): the class default timeout is armed silently on every shell call.
	 *  `require`: a shell call without its own visible timeout is refused (costs a turn per miss). */
	bashTimeout: "require" | "inject";
	/** Operator safety rules from the project.md flow-guard block — stage-independent. */
	guard: GuardRules;
	/** Lines from the ## global `flow-worker` block: every flow_stage brief carries them, so a worker can run the
	 *  project's checks (e.g. an export of a test password read from a gitignored file) — gh#201. */
	workerPreamble?: string[];
	/** project.md flow-jira block — the opt-in Jira sync; unset = off */
	jira?: JiraConfig;
}

export const DEFAULTS: Config = {
	specs: "openspec",
	defaultBranch: "main",
	branchPattern: "feat/{slug}",
	worktreeDir: ".dev-flow/{slug}/worktree",
	mockupGlobs: ["*.png"],
	forge: "",
	commands: {},
	checkList: [],
	releaseChecks: [],
	checklist: {},
	prose: {},
	versioning: { pattern: "v{version}" },
	healthWait: 30,
	devLockWait: 900,
	release: { review: "/flow-review", changelog: "CHANGELOG.md", releases: true },
	mainHook: true,
	bashTimeout: "inject",
	guard: { deny: [], confirm: [], protect: [], forbid: [] },
};

/**
 * Built-in tier-3 guidance for stages with no `prose.<stage>` in project.md.
 * Operator prose replaces it (never appends) — a project that wants its own
 * implement guidance just sets prose.implement. Implement-only: this is the
 * writing discipline for where flows write code; it stays out of plan/release
 * turns. Senior-engineer discipline adapted from ponytail (MIT, DietrichGebert).
 */
export const DEFAULT_STAGE_GUIDANCE: Partial<Record<Stage, string>> = {
	implement:
		"Smallest complete change wins: skip what nobody asked for (name it in one line); reuse this repo's helpers before writing new ones; stdlib and installed deps before new code; one readable line over fifty. No speculative abstraction, wrapper, option or config — deletion beats addition, keep the structure the codebase has. Finish everything your change touches: the callers, tests and fixtures it breaks. A bug fix goes to the root cause in the shared code, after grepping every caller. New non-trivial logic (a branch, a loop, a parser, money, security) leaves one small failing-first test. A deliberate shortcut gets a `shortcut: <limit>, <upgrade>` comment. Never cut: validation at trust boundaries, error handling that prevents data loss, security, anything the operator asked for.",
};

/** Tier-3 stage guidance with provenance: operator prose (project.md) wins,
 *  else the built-in default (dev-flow). Undefined when neither exists. */
export function stageGuidance(cfg: Config, stage: Stage): { text: string; source: "project.md" | "dev-flow default" } | undefined {
	if (cfg.prose[stage]) return { text: cfg.prose[stage], source: "project.md" };
	const text = DEFAULT_STAGE_GUIDANCE[stage];
	return text ? { text, source: "dev-flow default" } : undefined;
}

/** Markers around the always-on core of `skills/dev-flow/SKILL.md`. Pi advertises a skill
 *  (name, description, path) and loads the body only when the model chooses to read it, so
 *  nothing in the file is guaranteed in front of the model. The extension injects what sits
 *  between these markers once per session; everything outside them (the stage map, and
 *  `references/` per stage) is read on demand. */
export const SKILL_CORE_START = "<!-- dev-flow:core:start -->";
export const SKILL_CORE_END = "<!-- dev-flow:core:end -->";

/** The always-on core of the dev-flow skill: the text between the markers, or null when the
 *  markers are missing, reversed or hold nothing. Null is a fallback, not an error — a checkout
 *  without `skills/`, or a botched edit, must leave the injection exactly as it was and must
 *  never throw inside a guard hook. */
export function extractSkillCore(md: string): string | null {
	const a = md.indexOf(SKILL_CORE_START);
	const b = md.indexOf(SKILL_CORE_END);
	if (a < 0 || b < 0 || b < a) return null;
	const core = md.slice(a + SKILL_CORE_START.length, b).trim();
	return core || null;
}

/** The playbook file carrying one stage's detail, relative to the skill directory. The state machine
 *  has no finish stage — closing out happens inside `release`, and release.md hands over to finish.md
 *  there. The pre-flow brief is `start`. */
export function stageReference(stage: Stage): string {
	return `references/${stage}.md`;
}

/** The project's own "running and healthy" probe — `commands.health` or a flow-check block named
 *  health. The plugin runs it, the project says what healthy means (readiness, served build stamp). */
export function healthProbe(c: Config): string | undefined {
	return c.checkList.find((x) => x.name === "health")?.cmd;
}

/** Each flow verifies on its own instance, up only between flow verify and the Verified? answer. */
export const perFlowDev = (c: Config): boolean => c.devInstance === "per-flow" && !!c.commands.dev;

/** The checks that gate implement and release. A per-flow instance is up only while verify holds it, so its
 *  health probe belongs to verify's deploy alone: run anywhere else it reads whatever else answers on that port
 *  (lettuce's flow check reported health PASS against another flow's build, four flows in a row). */
export const tierOneChecks = (c: Config): StageCheck[] => (perFlowDev(c) ? c.checkList.filter((x) => x.name !== "health") : c.checkList);

/** A playbook number of seconds, or undefined when it is not a usable non-negative number. */
export function toSeconds(raw: unknown): number | undefined {
	const n = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
	return Number.isFinite(n) && n >= 0 ? Math.floor(n) : undefined;
}

/** A playbook size (`2G`, `512M`, `1.5GB`, plain bytes) in bytes; undefined for junk. */
export function parseSize(raw: unknown): number | undefined {
	const m = typeof raw === "string" ? raw.trim().match(/^(\d+(?:\.\d+)?)\s*([kmgt]?)i?b?$/i) : null;
	if (typeof raw === "number" && Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
	if (!m) return undefined;
	const mult = { "": 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3, t: 1024 ** 4 }[m[2].toLowerCase() as "" | "k" | "m" | "g" | "t"];
	return Math.floor(Number(m[1]) * mult);
}

/** Bytes as the operator reads them: 9.1G, 512M. */
export function formatSize(n: number): string {
	for (const [u, d] of [["T", 1024 ** 4], ["G", 1024 ** 3], ["M", 1024 ** 2], ["K", 1024]] as const) if (n >= d) return `${(n / d).toFixed(1).replace(/\.0$/, "")}${u}`;
	return `${n}B`;
}

/** Does a `servedBuild` printout name this HEAD? Any hex token of 7+ characters that is a prefix of the full sha counts. */
export function servedBuildMatches(out: string, head: string): boolean {
	const full = head.trim().toLowerCase();
	if (full.length < 7) return false;
	return (out.toLowerCase().match(/[0-9a-f]{7,40}/g) ?? []).some((t) => full.startsWith(t));
}

/** Who last deployed dev on a port (`.dev-flow/dev-ports.json`, key = port or "default"). */
export interface DevSlot {
	slug: string;
	head: string;
	at: string;
	/** Set while the flow's verify builds and deploys it, under the port's lock (`.dev-flow/dev-lock-<key>.json`). */
	deploying?: boolean;
}

/** What the clash question offers, from measured resources and the playbook's declared costs. */
export function sideBySide(o: { cfg: Config; nextPort: number | null; memAvail: number | null; diskFree: number | null }): { ok: boolean; why: string[] } {
	const { cfg } = o;
	const why: string[] = [];
	if (cfg.devPort === undefined) why.push("the playbook names no `port`, so dev-flow cannot place a second instance");
	if (cfg.parallelDev === false) why.push("the playbook says `parallelDev = no` (instances would share state)");
	const dev = `${cfg.commands.dev ?? ""}\n${cfg.commands.health ?? ""}`;
	if (cfg.devPort !== undefined && !/DEV_FLOW_PORT/.test(dev)) why.push("the playbook's `dev`/`health` commands do not read $DEV_FLOW_PORT, so a second instance would land on the same port");
	if (o.nextPort === null && cfg.devPort !== undefined) why.push("no free port found above the default");
	if (cfg.instanceMem !== undefined && o.memAvail !== null && o.memAvail < cfg.instanceMem) why.push(`RAM available ${formatSize(o.memAvail)} < ${formatSize(cfg.instanceMem)} one instance needs`);
	if (cfg.instanceDisk !== undefined && o.diskFree !== null && o.diskFree < cfg.instanceDisk) why.push(`disk free ${formatSize(o.diskFree)} < ${formatSize(cfg.instanceDisk)} one instance needs`);
	return { ok: why.length === 0, why };
}

/**
 * Retry schedule for the health probe (#42): a service whose readiness lags its container start can
 * never pass a single shot, so the gate waits instead of failing the deploy. One immediate attempt
 * plus one retry per interval, spanning `waitSeconds`; 0 keeps the old single-shot behaviour.
 */
export function healthRetry(waitSeconds: number, intervalSeconds = 2): { attempts: number; delayMs: number } {
	const wait = toSeconds(waitSeconds) ?? 0;
	const interval = toSeconds(intervalSeconds) ?? 2;
	return { attempts: 1 + Math.ceil(wait / interval), delayMs: interval * 1000 };
}

export function subst(pattern: string, slug: string): string {
	return pattern.replaceAll("{slug}", slug);
}

export function validSlug(slug: string): boolean {
	return /^[a-z0-9][a-z0-9-]*$/.test(slug);
}

export function newState(slug: string, ui: boolean, patch = false, docs = false, flowVersion?: string): FlowState {
	return { slug, stage: "plan", ui, branch: "", worktree: "", createdAt: new Date().toISOString(), approvals: {}, checks: {}, ...(patch ? { patch: true } : {}), ...(docs ? { docs: true } : {}), ...(flowVersion ? { flowVersion } : {}) };
}

/** Recursive relative file listing of a directory (empty when missing). */
export function listFiles(dir: string): string[] {
	if (!existsSync(dir)) return [];
	const out: string[] = [];
	for (const e of readdirSync(dir, { withFileTypes: true })) {
		if (e.isDirectory()) out.push(...listFiles(path.join(dir, e.name)).map((f) => `${e.name}/${f}`));
		else out.push(e.name);
	}
	return out;
}

function matchesGlob(file: string, globs: string[]): boolean {
	const f = file.toLowerCase();
	return globs.some((g) => {
		const glob = g.toLowerCase();
		return glob.startsWith("*.") ? f.endsWith(glob.slice(1)) : f.includes(glob);
	});
}

/** Image extensions the embed proof keys on — independent of mockupGlobs: whatever the operator
 *  configured as the render proof, a render nobody embedded is one the operator never saw. */
const IMG_EXT = /\.(?:png|jpe?g|webp|gif)$/i;

/** Gate: plan → implement. Returns reasons it cannot advance (empty = pass).
 *  planDoc is the text of plan/plan.md (undefined = absent) — the embed proofs read the plan
 *  document itself. Before it, the gate checked only that *a* *.md and *a* *.png existed, which
 *  let a pre-plan/direction file with unembedded screenshots walk through Approve. */
/** Links in a feature's mockup HTML that resolve into ANOTHER feature's worktree, as `file: href`.
 *  At plan this feature has no worktree yet, and a sibling's is a tempting stand-in for "the branch's
 *  stylesheet" — but it is a different branch that drifts or vanishes when that feature finishes, so
 *  every later re-render silently describes someone else's styles (lettuce rail-ui-fixes linked
 *  status-and-loading's). `mockups` are paths relative to plan/ with their HTML; dfDir is absolute. */
export function foreignWorktreeLinks(dfDir: string, slug: string, mockups: { file: string; html: string }[]): string[] {
	const out: string[] = [];
	const base = path.join(dfDir, slug, "plan");
	for (const m of mockups) {
		for (const ref of mockupRefs(m.html)) {
			if (/^(?:https?:|data:|#|mailto:)/i.test(ref)) continue;
			const p = ref.replace(/^file:\/\//i, "").split(/[?#]/)[0];
			const abs = path.isAbsolute(p) ? path.normalize(p) : path.resolve(path.dirname(path.join(base, m.file)), p);
			const rel = path.relative(dfDir, abs);
			const owner = /^([^/\\]+)[/\\]worktree(?:[/\\]|$)/.exec(rel)?.[1];
			if (owner && owner !== slug && !rel.startsWith("..")) out.push(`${m.file}: ${ref}`);
		}
	}
	return out;
}

/** The href/src/@import targets of a mockup's HTML, as written. */
function mockupRefs(html: string): string[] {
	return [...html.matchAll(/\b(?:href|src)\s*=\s*["']([^"']+)["']/gi), ...html.matchAll(/@import\s+(?:url\(\s*)?["']?([^"')\s;]+)/gi)].map((x) => x[1]);
}

/** A raw colour or font in a mockup's own CSS: what the design system's tokens are for. */
const RAW_COLOR = /#[0-9a-f]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab|lab|lch)\(/i;

/** Mockups that sidestep the design system (playbook `designSystem`), as `file: why` lines. A mockup must link at
 *  least one of the system's stylesheets — from the main checkout, the way plan.md tells the agent to (this
 *  feature's worktree does not exist at plan) — and its own <style> / style="" may lay things out but not set a
 *  colour or a font: a hand-picked #333 is the drift a design system exists to stop, and the operator approves a
 *  picture that the shipped CSS will not reproduce. `root` is the main checkout, dfDir its .dev-flow. */
export function designSystemGaps(root: string, dfDir: string, slug: string, mockups: { file: string; html: string }[], designSystem: string[]): string[] {
	if (!designSystem.length) return [];
	const base = path.join(dfDir, slug, "plan");
	const targets = new Set(designSystem.flatMap((d) => [path.join(root, d), path.join(dfDir, slug, "worktree", d)].map((p) => path.normalize(p))));
	const out: string[] = [];
	for (const m of mockups) {
		const linked = mockupRefs(m.html).some((ref) => {
			if (/^(?:https?:|data:|#|mailto:)/i.test(ref)) return false;
			const p = ref.replace(/^file:\/\//i, "").split(/[?#]/)[0];
			return targets.has(path.isAbsolute(p) ? path.normalize(p) : path.resolve(path.dirname(path.join(base, m.file)), p));
		});
		if (!linked) out.push(`${m.file}: links none of the design system's stylesheets (${designSystem.join(", ")}) — link one from the main checkout, e.g. <link rel="stylesheet" href="${path.relative(path.dirname(path.join(base, m.file)), path.join(root, designSystem[0])).split(path.sep).join("/")}">`);
		const css = [...m.html.matchAll(/<style\b[^>]*>([\s\S]*?)<\/style>/gi), ...m.html.matchAll(/\bstyle\s*=\s*"([^"]*)"/gi), ...m.html.matchAll(/\bstyle\s*=\s*'([^']*)'/gi)].map((x) => x[1]).join(";");
		const raw = [...css.matchAll(/([\w-]+)\s*:\s*([^;{}]+)/g)]
			.filter(([, prop, val]) => RAW_COLOR.test(val) || (prop.toLowerCase() === "font-family" && !/^\s*(?:var\(|inherit\b)/i.test(val)))
			.map(([, prop, val]) => `${prop}: ${val.trim()}`);
		if (raw.length) out.push(`${m.file}: sets its own ${raw.length === 1 ? "value" : "values"} (${raw.slice(0, 3).join("; ")}${raw.length > 3 ? "; …" : ""}) — use the design system's tokens (var(--…)) or its classes; a mockup's own CSS may lay out, not colour or set fonts`);
	}
	return out;
}

export function approveGate(state: FlowState, cfg: Config, planFiles: string[], planDoc?: string, foreignLinks: string[] = [], change?: { errors: string[] }, designGaps: string[] = []): string[] {
	const errs: string[] = [];
	if (state.stage !== "plan") errs.push(`stage is "${state.stage}", approval only applies to "plan"`);
	const main = change ? "proposal.md" : "plan.md";
	if (!state.patch && !state.docs && !planFiles.includes(main))
		errs.push(
			change
				? "plan/proposal.md is missing — the plan IS the OpenSpec change in plan/: proposal.md, design.md, tasks.md and specs/<capability>/spec.md (a preliminary direction belongs in proposal.md, marked draft)"
				: "plan/plan.md is missing — the plan IS plan.md (a preliminary direction belongs inside it, marked draft; a separate pre-plan/direction file does not open the gate)",
		);
	if (state.ui && !planFiles.some((f) => matchesGlob(f, cfg.mockupGlobs)))
		errs.push(`UI feature: plan/mockups/ must contain rendered screenshots matching ${cfg.mockupGlobs.join(", ")} (headless chromium, embedded in ${change ? "design.md" : "plan.md"})`);
	if (state.ui && planDoc !== undefined) {
		// ![alt](mockups/screen-390.png) with an optional "title" tolerated; matching is case-insensitive
		const embeds = [...planDoc.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?(?:\s+"[^"]*")?\s*\)/g)].map((m) => m[1].toLowerCase());
		const unembedded = planFiles.filter((f) => IMG_EXT.test(f) && !embeds.some((e) => e === f.toLowerCase() || e.endsWith("/" + f.toLowerCase())));
		if (unembedded.length) errs.push(`${change ? "the change must embed every render (in design.md by convention; an embed in any of its files is shown)" : "plan.md must embed every render"} — missing embed: ${unembedded.join(", ")} (write ![<screen> — width](mockups/<file>) under the screen's section, or delete the file if that screen/variant was dropped)`);
		// the naming plan.md prescribes (screen.html → screen-<width>.png): a mockups/*.html with no
		// embedded shot of its own was never rendered
		const unrendered = planFiles
			.filter((f) => /^mockups\/[^/]+\.html$/i.test(f))
			.filter((f) => {
				const stem = f.toLowerCase().replace(/\.html$/, "").split("/").pop()!;
				return !embeds.some((e) => (e.split("/").pop() ?? "").startsWith(stem) && IMG_EXT.test(e));
			});
		if (unrendered.length) errs.push(`mockups without an embedded render — ${unrendered.join(", ")} (render each screen and name the shot after it: <screen>-<width>.png, or delete the html if that screen was dropped)`);
	}
	// playbook mockupWidths: every screen at every width the project designs for — one phone shot hides a desktop overflow
	if (state.ui && cfg.mockupWidths?.length) {
		const shots = new Set(planFiles.filter((f) => IMG_EXT.test(f)).map((f) => f.toLowerCase().replace(IMG_EXT, "")));
		const short = planFiles
			.filter((f) => /^mockups\/[^/]+\.html?$/i.test(f))
			.map((f) => ({ f, miss: cfg.mockupWidths!.filter((w) => !shots.has(`${f.toLowerCase().replace(/\.html?$/, "")}-${w}`)) }))
			.filter((x) => x.miss.length);
		if (short.length) errs.push(`mockups not rendered at every playbook width (${cfg.mockupWidths.join(", ")}) — ${short.map((x) => `${x.f} lacks ${x.miss.map((w) => `-${w}.png`).join(", ")}`).join("; ")} (render <screen>-<width>.png at each width and embed it)`);
	}
	if (state.ui && designGaps.length) errs.push(`mockups must use the design system (playbook designSystem) — ${designGaps.join("; ")}`);
	if (change) {
		if (specFlow(state) && planDoc !== undefined) errs.push(...change.errors);
	} else if (specFlow(state) && planDoc !== undefined) errs.push(...specErrors(planDoc).errors);
	if (foreignLinks.length)
		errs.push(`mockups link another feature's worktree — ${foreignLinks.join(", ")}: that branch drifts and is removed at its finish; at plan link the main checkout's stylesheet (this feature's worktree does not exist until approve) and re-render`);
	return errs;
}

/** What the feature branch has proved when verify is asked: commits it holds over its merge
 *  base with the default branch, and paths sitting uncommitted. commitsAhead is null when git
 *  could not answer (no merge base — shallow clone, unfetched origin): a gate must not refuse
 *  on its own measurement failure. */
export interface BranchState {
	commitsAhead: number | null;
	uncommitted: number;
	/** Only measured when nothing is committed on a versioned project: commits on the default branch since
	 *  the newest version tag (every commit when none is tagged yet), and that tag. > 0 = a release-only
	 *  flow — main carries the code, the flow only cuts the version (#161). null = git could not answer. */
	unreleased?: { count: number | null; since: string | null };
}

/** A release-only flow: nothing on the branch, but the default branch holds unreleased work to version (#161). */
export const isReleaseOnly = (cfg: Config, branch?: BranchState | null): boolean =>
	!!cfg.versioning.file && branch?.commitsAhead === 0 && (branch.unreleased?.count ?? 0) > 0;

/** Gate: implement → release. Tier 1: every parsed check green; tier 2: checklist confirmed;
 *  the branch must hold at least one commit — checks describe the working tree, so with nothing
 *  committed the operator is asked to approve state no gate has ever seen. */
export function verifyGate(state: FlowState, cfg: Config, branch?: BranchState | null): string[] {
	const errs: string[] = [];
	// pre-release: a re-verify after review fixes (gh#187) — the same proofs, over the tree that will ship
	if (state.stage !== "implement" && state.stage !== "pre-release") errs.push(`stage is "${state.stage}", verify only applies to "implement" (or "pre-release", to re-ask Verified? after review fixes)`);
	// a release-only flow (#161) proves main's committed tree here; its version bump is the pre-release commit
	if (branch && branch.commitsAhead === 0 && !isReleaseOnly(cfg, branch))
		errs.push(
			cfg.versioning.file && branch.unreleased?.count === 0
				? `nothing committed on the feature branch, and ${branch.unreleased.since ? `nothing landed on the default branch since ${branch.unreleased.since}` : "the default branch has nothing to release"} — there is nothing to verify or release`
				: "nothing committed on the feature branch yet — commit as you go, verify proves a committed state",
		);
	if (!skipsChecks(state)) for (const c of tierOneChecks(cfg)) if (!state.checks[c.name]?.ok) errs.push(`check "${c.name}" has not passed — run flow check${state.docs ? ` (a docs flow whose diff reaches code: ${state.docsCode!.slice(0, 4).join(", ")}${state.docsCode!.length > 4 ? ` +${state.docsCode!.length - 4}` : ""})` : ""}`);
	const pend = openItemsNote(cfg, state, "implement");
	if (pend) errs.push(`tier-2 checklist not confirmed — ${pend}; confirm them with the operator, then run flow verify`);
	return errs;
}

export interface ReleasePrep {
	/** Version parsed from the manifest (versioning.file), null when unset/unparsable. */
	manifestVersion: string | null;
	/** Tag names as the forge sees them (origin when the repo has one) — not what one clone happens to have fetched (#52). */
	remoteTags: string[];
	/** Changelog file + content when release.changelog names a file that exists, else null. */
	changelog: { file: string; content: string } | null;
	/** True when the branch changed the changelog vs its base — the proof a release prepared its own
	 *  entry. null when no base resolves at all (a rebased or squash-merged branch): the proof is
	 *  skipped with an advisory instead of refusing a legal release for a git-topology reason (#97). */
	changelogChanged: boolean | null;
	/** What the changelog held under Unreleased **before** this release, and where that came from: the
	 *  newest tag (what actually shipped) or the branch's merge base; "none" = unprovable. */
	changelogBase?: { pending: string[]; source: "tag" | "merge-base" | "none" };
	/** Operator-granted escape from the line-level fold proofs (`flow release --no-fold-check`). */
	noFoldCheck?: boolean;
	/** Conflict-marker lines the branch adds vs its merge base (`file:line: text`) — a hand-resolved merge
	 *  that kept one ships it otherwise (#164). Undefined = not measured (no merge base). */
	conflictMarkers?: string[];
	/** Operator-granted escape for a branch that adds marker-shaped lines on purpose (`--no-marker-check`). */
	noMarkerCheck?: boolean;
}

/** Added lines in a unified diff (`git diff -U0 <base>`) that are merge-conflict markers, as
 *  `file:line: text`. Only the unambiguous markers count — `<<<<<<<`, `|||||||`, `>>>>>>>` at the line start
 *  followed by a space or the end of the line; a bare `=======` is also a markdown heading underline. */
export function conflictMarkerLines(diff: string): string[] {
	const out: string[] = [];
	let file = "";
	let line = 0;
	for (const l of (diff ?? "").split("\n")) {
		if (l.startsWith("+++ ")) { file = l.slice(4).replace(/^b\//, ""); continue; }
		const h = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(l);
		if (h) { line = Number(h[1]); continue; }
		if (l.startsWith("+")) {
			if (/^(<{7}|\|{7}|>{7})( |$)/.test(l.slice(1))) out.push(`${file}:${line}: ${l.slice(1).slice(0, 80)}`);
			line++;
		}
	}
	return out;
}

/** One changelog line as the fold proofs compare it: indentation, bullet style and whitespace runs are
 *  markdown jitter and do not count; a reworded or deleted line does (#97). */
export function normalizeEntryLine(line: string): string {
	return line.trim().replace(/^[-*+]\s+/, "").replace(/\s+/g, " ");
}

/** The lines under the changelog's Unreleased heading (verbatim). Matches `## Unreleased` and
 *  `## [Unreleased]`; deeper `###` sub-headings stay inside the section; the next h1/h2 ends it. */
export function unreleasedBody(content: string): string[] {
	const out: string[] = [];
	let inside = false;
	for (const line of content.split("\n")) {
		if (/^#{1,2}\s/.test(line)) {
			if (inside) break; // section ended
			inside = /^#{2,3}\s*\[?Unreleased\]?\s*$/.test(line);
			continue;
		}
		if (inside) out.push(line);
	}
	return out;
}

function entryLines(text: string): string[] {
	// a section's sub-headings (`### Fixed`) are structure, not entries
	return text
		.split("\n")
		.filter((l) => l.trim() && !/^#{1,6}\s/.test(l))
		.map(normalizeEntryLine)
		.filter(Boolean);
}

/** The pending Unreleased entries, normalized: what a versioned release must carry into its own entry,
 *  and what an unversioned one must have added (#97). */
export function pendingEntryLines(content: string): string[] {
	return entryLines(unreleasedBody(content).join("\n"));
}

/** Pending lines the new version's entry does not carry — folded means moved, not deleted (#97). */
export function missingFoldedLines(basePending: string[], entryBody: string): string[] {
	const have = new Set(entryLines(entryBody));
	return basePending.filter((l) => !have.has(l));
}

/** A release body as the forge stores it: trailing whitespace and outer blank lines are markdown
 *  normalization, not a different body (#97). */
export function normalizeReleaseBody(text: string): string {
	return text
		.replace(/\r\n/g, "\n")
		.split("\n")
		.map((l) => l.replace(/\s+$/, ""))
		.join("\n")
		.trim();
}

/**
 * The body of a versioned forge release: the changelog entry for that version is the source of truth,
 * so the release page and the changelog cannot drift apart (#97). The tag annotation is only a
 * stand-in when the changelog has no entry for the version — and a shell complaint never becomes a
 * release body (#51).
 */
export function pickReleaseNotes(src: { changelog: string | null; version: string | null; annotation: string }): { notes: string; source: "changelog" | "annotation" | "none" } {
	const entry = src.changelog !== null && src.version ? changelogEntry(src.changelog, src.version) : "";
	if (entry) return { notes: entry, source: "changelog" };
	const ann = src.annotation.trim();
	if (ann && !looksLikeShellError(ann)) return { notes: ann, source: "annotation" };
	return { notes: "", source: "none" };
}

/** The operator's release call — a decision about the bump, never a number: a bump kind (`patch|minor|major`),
 *  `next` (the playbook says versioned: any bump past the last tag) or `unreleased` (merge + changelog only).
 *  Made at Approve? and changeable on any later gate call until the tag is cut. The number it means is counted
 *  from the newest tag whenever the gate needs it, so a flow that released first moves this one along instead
 *  of colliding with it (a pinned number was tagged onto a tree whose manifest said otherwise). */
export type BumpKind = "patch" | "minor" | "major";
export const isBumpKind = (c: string | null | undefined): c is BumpKind => c === "patch" || c === "minor" || c === "major";

/** The x.y.z a version carries, wherever it sits: `v0.49.1-letta_0.34.68` → [0, 49, 1]. Null when there is none. */
export function versionCore(v: string | null | undefined): [number, number, number] | null {
	const m = v?.match(/(\d+)\.(\d+)\.(\d+)/);
	return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
}

/** Release order: the x.y.z core first (a `v` prefix or a project suffix such as `-letta_0.34.68` must not reorder
 *  releases), what follows the core only to break a tie. */
export function cmpRelease(a: string, b: string): number {
	const ca = versionCore(a);
	const cb = versionCore(b);
	if (!ca || !cb) return cmpVersions(a, b);
	for (let i = 0; i < 3; i++) if (ca[i] !== cb[i]) return ca[i] - cb[i];
	// same core: what follows it decides (lettuce's -letta_0.34.68 over -letta_0.34.67); a prefix never does
	const rest = (v: string) => v.slice(v.search(/\d+\.\d+\.\d+/)).replace(/^\d+\.\d+\.\d+/, "");
	return cmpVersions(rest(a), rest(b));
}

/** `from`'s x.y.z bumped by one `kind` step — the bare core, any prefix or suffix dropped — or null when `from` has none. */
export function bumpVersion(from: string | null | undefined, kind: BumpKind): string | null {
	const c = versionCore(from);
	if (!c) return null;
	const [maj, min, pat] = c;
	return kind === "major" ? `${maj + 1}.0.0` : kind === "minor" ? `${maj}.${min + 1}.0` : `${maj}.${min}.${pat + 1}`;
}

/** The call a playbook makes for every flow (`release.version`), or undefined when the operator is asked. */
export const playbookVersionChoice = (cfg: Config): string | undefined =>
	cfg.release.version === "versioned" ? "next" : cfg.release.version === "unversioned" ? "unreleased" : undefined;

/** `to` raises the major version over `from` (1.x → 2.0, and 0.x → 1.0). */
export function majorBump(from: string, to: string): boolean {
	const a = versionCore(from);
	const b = versionCore(to);
	return !!a && !!b && b[0] > a[0];
}

/** A recorded call in the operator's words. */
export const describeVersionChoice = (c: string, from?: string | null): string =>
	c === "unreleased"
		? "merge unreleased (no bump, no tag)"
		: c === "next"
			? "a versioned release (playbook: version = versioned)"
			: isBumpKind(c)
				? `a ${c} release${bumpVersion(from, c) ? ` (${bumpVersion(from, c)} if nothing else releases first)` : ""}`
				: `release ${c}`;

/** Does the version flag pair on a gate call parse? Returns the call it makes, null for none, or an error. */
export function versionArg(value: string | null, noVersion: boolean): { choice: string | null } | { error: string } {
	if (value !== null && noVersion) return { error: "--version=<kind> and --no-version contradict each other — pass the one the operator chose" };
	const v = value?.trim() ?? null;
	if (v !== null && !isBumpKind(v)) {
		const exact = versionCore(v) ? ` — the number is not chosen up front: it is counted from the newest tag when the release runs, so pass the kind of step ${v} would be` : "";
		return { error: `--version=${value} is not a release call — pass what the operator chose: patch, minor or major (or --no-version to merge unreleased)${exact}` };
	}
	return { choice: v !== null ? v : noVersion ? "unreleased" : null };
}

/** The question that collects the release call (asked with Approve?); `now` is the manifest's current version. */
export function releaseCallQuestion(now: string | null, file: string, docs?: boolean): { ask: string; flags: string } {
	const kinds = (["patch", "minor", "major"] as const).map((k) => `${k}${bumpVersion(now, k) ? ` (→ ${bumpVersion(now, k)} as things stand)` : ""}`).join(", ");
	return {
		ask: `also ask the release call: a ${kinds} release — propose one by the playbook's versioning rule${now ? ` (${file} is at ${now})` : ""} — or merge unreleased (no bump, no tag)${docs ? "; a docs flow usually merges unreleased" : ""}. Only the kind of step is recorded: the number is counted from the newest tag at release, and the operator can change the call on any gate call before the tag`,
		flags: "--version=patch|minor|major or --no-version (merge unreleased)",
	};
}

/** A fold flow — one started with `--reflections`, fixing reflection rows — always merges unreleased: the fix rides
 *  under Unreleased until the next versioned release. Null when `choice` is allowed. */
export function foldCallError(state: FlowState, choice: string | null | undefined): string | null {
	if (!state.reflections?.length || !choice || choice === "unreleased") return null;
	return `a fold flow (linked reflections ${state.reflections.map((r) => `r${r.id}`).join(", ")}) always merges unreleased — the fix rides under Unreleased until the next versioned release`;
}

/** Does `manifest` carry the operator's release call? `newest` is the newest tagged release, `base` the manifest the
 *  branch started from. Null when it does; otherwise what to fix, with the number the call means today. */
export function releaseCallProof(choice: string, manifest: string | null, newest: string | null, base: string | null, file: string): { error: string; want?: string } | null {
	if (choice === "unreleased") {
		if (manifest && base && base !== manifest) return { error: `the release call is to merge unreleased, but the branch bumps ${file} ${base} → ${manifest} — revert the bump (the entry goes under Unreleased), or change the call (--version=<kind>) on the operator's word` };
		return null;
	}
	if (isBumpKind(choice)) {
		const from = newest ?? base;
		const want = bumpVersion(from, choice);
		if (!want) return null; // nothing to count from: the generic proofs (a version past the last tag) still run
		const have = versionCore(manifest);
		if (!have || have.join(".") !== want) {
			const extra = manifest && manifest.replace(/\d+\.\d+\.\d+/, "") ? " (its x.y.z part — keep the project's own prefix and suffix)" : "";
			return { error: `the release call is a ${choice} release: ${file} must be ${want}${extra} — ${choice} past ${newest ? `the newest tag, ${newest}` : from} — it says ${manifest ?? "no version"}`, want };
		}
		return null;
	}
	if (choice === "next" && manifest && newest && cmpRelease(manifest, newest) <= 0)
		return { error: `${file} says ${manifest}, which is not past the newest tag ${newest} — bump it past ${newest}` };
	return null;
}

/**
 * Gate: pre-release → release ("Release?"). Machine-proves the parts of release prep that can be
 * proven — checks re-greened after the prep edits, manifest bumped past the last tag, and the
 * changelog: a heading for the version being tagged, an entry this branch actually prepared, the
 * entries that were pending before the release folded into it (not dropped), and nothing left under
 * Unreleased. An unversioned (--no-version) flow skips the version rules but still owes a new entry
 * under Unreleased. The git-dependent proofs (touched, folded) skip with an advisory when no base
 * resolves; the content proofs always run (#97). Review/docs quality stays tier-2.
 */
/** gh#233: the playbook's review step is a release prerequisite, not a hint — a 566-line change shipped with
 *  no review because nothing recorded whether one ran. A docs flow and a release-only cut (nothing on the
 *  branch to read) owe none; `release.review = ""` opts the project out. Null when nothing is owed. */
export function reviewOwed(state: FlowState, cfg: Config): string | null {
	// a spec capture changes no code: its run/test steps prove each requirement, and Approve? read the exact text
	if (!cfg.release.review || state.docs || state.baseline || state.releaseOnly || state.review) return null;
	return `no review is recorded for this flow — run the playbook's review step (${cfg.release.review}, or flow_stage op "review"), fix what it finds, then record it: flow review done "<verdict in a line>" (a review worker records itself). To ship without a review, ask the operator; on their word: flow review --skip --confirmed`;
}

export function preReleaseGate(state: FlowState, cfg: Config, prep: ReleasePrep): string[] {
	const errs: string[] = [];
	if (state.stage !== "pre-release") errs.push(`stage is "${state.stage}", the release gate only applies to "pre-release"`);
	if (!skipsChecks(state)) for (const c of tierOneChecks(cfg)) if (!state.checks[c.name]?.ok) errs.push(`check "${c.name}" has not passed — run flow check${state.docs ? ` (a docs flow whose diff reaches code: ${state.docsCode!.slice(0, 4).join(", ")}${state.docsCode!.length > 4 ? ` +${state.docsCode!.length - 4}` : ""})` : ""}`);
	const pend = openItemsNote(cfg, state, "pre-release");
	if (pend) errs.push(`tier-2 checklist not confirmed — ${pend}; confirm them with the operator, then run flow release`);
	if (prep.conflictMarkers?.length && !prep.noMarkerCheck)
		errs.push(`the branch adds ${prep.conflictMarkers.length} merge-conflict marker line(s) — a hand-resolved merge kept them; fix and commit (or, when the lines are meant, re-run with --no-marker-check on the operator's word):\n  ${prep.conflictMarkers.slice(0, 5).join("\n  ")}${prep.conflictMarkers.length > 5 ? `\n  …(${prep.conflictMarkers.length - 5} more)` : ""}`);
	if (state.noVersion) {
		// unversioned flow (operator granted --no-version): no bump, no tag, no forge release —
		// but the merge still owes a changelog line under Unreleased, folded by the next versioned release.
		// A --docs flow does not (#163): it changes the playbook/docs, which many projects keep out of a
		// user-facing changelog — an entry it writes is still welcome, just not proven.
		if (cfg.release.changelog && !state.docs) {
			if (!prep.changelog) errs.push(`release.changelog "${cfg.release.changelog}" does not exist — an unversioned release must record its entry there (under Unreleased), or set changelog = "" under ## release if this project keeps none`);
			else {
				if (prep.changelogChanged === false) errs.push(`${prep.changelog.file} is unchanged on this branch — an unversioned release must add its entry (under Unreleased)`);
				// an unversioned release must leave a trail someone can find later: the section is where it lives,
				// and a project with no changelog convention at all opts out with release.changelog = ""
				if (!/^#{2,3}\s*\[?Unreleased\]?\s*$/m.test(prep.changelog.content)) {
					errs.push(`${prep.changelog.file} has no Unreleased heading — an unversioned release records its entry there (add the heading, or set release.changelog = "" if this project keeps no changelog)`);
				} else {
					const pending = pendingEntryLines(prep.changelog.content);
					if (!pending.length) errs.push(`${prep.changelog.file} has no entry under its Unreleased heading — an unversioned release rides there until the next versioned release folds it`);
					else if (prep.changelogBase && prep.changelogBase.source !== "none" && !prep.noFoldCheck) {
						const base = prep.changelogBase;
						if (pending.every((l) => base.pending.includes(l)))
							errs.push(`${prep.changelog.file}'s Unreleased section gained nothing on this branch (vs the ${base.source}) — add this release's own entry under the Unreleased heading, or skip the fold proofs with --no-fold-check`);
					}
				}
			}
		}
	} else {
		if (cfg.versioning.file) {
			if (!prep.manifestVersion) errs.push(`versioning.file "${cfg.versioning.file}" has no parsable version — bump it to the version you will release`);
			else if (prep.remoteTags.includes(cfg.versioning.pattern.replace("{version}", prep.manifestVersion)))
				errs.push(`version ${prep.manifestVersion} is already tagged — bump the manifest to the next version${unversionedAlt(state)}`);
		}
		if (cfg.release.changelog) {
			if (!prep.changelog) errs.push(`release.changelog "${cfg.release.changelog}" does not exist — prepare the changelog (a project that keeps none: set changelog = "" under ## release)`);
			else {
				const entry = prep.manifestVersion ? changelogEntry(prep.changelog.content, prep.manifestVersion) : "";
				if (prep.manifestVersion && !entry)
					errs.push(`${prep.changelog.file} has no entry heading for version ${prep.manifestVersion} — add the heading (a mention in prose or a link is not an entry)`);
				// the touched and fold proofs are about the release's own entry: a project with no version to
				// tag has no entry to prepare — and no heading to fold Unreleased under, so its entries stay there (gh#304)
				if (prep.manifestVersion && prep.changelogChanged === false)
					errs.push(`${prep.changelog.file} is unchanged on this branch — a release must prepare its entry in this branch, not inherit one`);
				const base = prep.changelogBase;
				if (entry && base && base.source !== "none" && !prep.noFoldCheck) {
					const dropped = missingFoldedLines(base.pending, entry);
					if (dropped.length)
						errs.push(`${prep.changelog.file} drops ${dropped.length} Unreleased entr${dropped.length === 1 ? "y" : "ies"} from the ${base.source} under ${prep.manifestVersion ? `the ${prep.manifestVersion} heading` : "this release's version heading"} — folding means moving them in as they are (reword afterwards, or skip with --no-fold-check):\n  ${dropped.slice(0, 5).join("\n  ")}${dropped.length > 5 ? `\n  …(${dropped.length - 5} more)` : ""}`);
				}
				if (cfg.versioning.file && unreleasedPending(prep.changelog.content))
					errs.push(`${prep.changelog.file} still has entries under Unreleased — fold them under ${prep.manifestVersion ? `the ${prep.manifestVersion} heading` : "this release's version heading"} before releasing (they were left by --no-version flows)${unversionedAlt(state)}`);
			}
		}
	}
	return errs;
}

/** A path a docs flow may change without the project's checks: prose, the playbook, skills' markdown. A script
 *  under `.agents/` or `scripts/` is code, whatever the flow is called. */
export function isDocPath(p: string): boolean {
	const f = p.replace(/^"|"$/g, "");
	return /\.(md|mdx|markdown|txt|rst|adoc)$/i.test(f) || /^(?:LICENSE|NOTICE|AUTHORS|CODEOWNERS)(?:\.\w+)?$/i.test(path.basename(f)) || /\.(png|jpe?g|gif|svg|webp)$/i.test(f);
}

/** Does this flow skip the project's tier-1 checks? A docs flow does — unless its diff reaches code (a docs flow
 *  that also edited scripts/harness.ts and scripts/verify.ts shipped with no gate at all). */
export const skipsChecks = (state: FlowState): boolean => !!state.docs && !state.docsCode?.length;

/** The other way out of a versioned-release refusal, for a flow whose release call is not on record or is a docs
 *  flow: those usually ship unversioned, and a refusal naming only the versioned repair sent the agent to cut a
 *  tag a parallel flow already held. */
const unversionedAlt = (state: FlowState): string =>
	state.docs || !state.versionChoice ? ` — or, if it ships unversioned${state.docs ? " (a docs flow usually does)" : ""}: ask the operator, and on their word run flow release --no-version` : "";

/** True when the changelog's Unreleased section still holds entries — --no-version flows park
 *  their lines there and a versioned release must fold them under its own heading. Matches
 *  `## Unreleased` / `## [Unreleased]`; deeper `###` sub-headings stay inside the section, the
 *  next h1/h2 ends it; no section = nothing pending (the convention is opt-in). */
export function unreleasedPending(content: string): boolean {
	return unreleasedBody(content).some((l) => l.trim());
}

export function checklistHash(items: ChecklistItem[]): string {
	return createHash("sha1")
		.update(items.map((i) => `${i.uiOnly ? "(ui) " : ""}${i.versionedOnly ? "(versioned) " : ""}${i.docs ? "(docs) " : ""}${i.text}`).join("\n"))
		.digest("hex")
		.slice(0, 12);
}

/** The files a release-prep commit is made of: the version manifest, the changelog, and npm's lock beside a package.json. */
export function prepFiles(cfg: Config): Set<string> {
	return new Set([cfg.versioning.file, ...(cfg.versioning.sites ?? []), cfg.release.changelog, cfg.versioning.file === "package.json" ? "package-lock.json" : "", cfg.specs === "openspec" ? OPENSPEC_BASELINE : ""].filter(Boolean) as string[]);
}

/** The committed OpenSpec baseline (playbook `specs = openspec`): `flow spec sync` folds a change into it at pre-release. */
export const OPENSPEC_BASELINE = "openspec/specs";

/** A path of the release-prep commit: a prep file, or one under a prep directory (the OpenSpec baseline). */
export const isPrepFile = (prep: Set<string>, f: string): boolean => prep.has(f) || [...prep].some((p) => f.startsWith(`${p}/`));

/** A path that ships no behaviour an operator's look at the running app could have judged: docs and tests. A
 *  commit touching only these after Verified? rides under that word (named in the release output) instead of
 *  asking Release? again. Markdown outside docs/ is not here: a skill or prompt file is product in some repos. */
export function nonBehaviourPath(f: string): boolean {
	return /^docs\//.test(f) || /^(README|CONTRIBUTING|CHANGELOG)(\.[a-z]+)?$/i.test(f) || /(^|\/)(test|tests|__tests__|spec)\//.test(f) || /\.(test|spec)\.[a-z0-9]+$/i.test(f);
}

export type DeployScope = "none" | "app" | "full";
const SCOPE_RANK: Record<DeployScope, number> = { none: 0, app: 1, full: 2 };

/** What a verify step is: `run` — a command the gate runs itself (exit 0 passes); `test` — an automated test the
 *  gate finds in the tree (`flow check` runs it); `look` — the operator looks, at Verified?; `defer` — nobody in
 *  this flow can check it (it needs the operator's own stack, a real key…): carried as owed to Release?, the PR
 *  and Jira. */
export type StepKind = "run" | "test" | "look" | "defer";
export const STEP_KINDS: StepKind[] = ["run", "test", "look", "defer"];

/** One `- [ ] <kind> R1,R2 (why): text` line of the flow-verify block. A step without a kind (a plan written before
 *  kinds existed) reads as a look, `typed: false`. */
export interface VerifyItem {
	kind: StepKind;
	typed: boolean;
	reqs: string[];
	why?: string;
	text: string;
}

/** A requirement a step names: `R3` (a plan.md requirement) or `"Theme selection"` (an OpenSpec requirement, by name). */
const STEP_REF = String.raw`(?:R\d+|"[^"\n]+")`;
const STEP_RE = new RegExp(String.raw`^(run|test|look|defer)\b\s*((?:${STEP_REF}\s*,\s*)*${STEP_REF})?\s*(?:\(([^)]*)\))?\s*:\s*([\s\S]*)$`, "i");

export function parseVerifyItem(step: string): VerifyItem {
	const m = step.match(STEP_RE);
	if (!m) return { kind: "look", typed: false, reqs: [], text: step };
	const reqs = m[2] ? [...m[2].matchAll(new RegExp(STEP_REF, "gi"))].map((x) => (x[0].startsWith('"') ? x[0].slice(1, -1).trim() : x[0].toUpperCase())) : [];
	return { kind: m[1].toLowerCase() as StepKind, typed: true, reqs, why: m[3]?.trim() || undefined, text: m[4].trim() };
}

/** The requirements a step names, as written: `R1,R3`, or `"Theme selection","Theme sync"`. */
export const reqList = (reqs: string[]) => reqs.map((r) => (/^R\d+$/.test(r) ? r : `"${r}"`)).join(",");

/** How a step reads to a person: `look R1,R3: Settings → About shows 0.174.0`. */
export const describeItem = (i: VerifyItem) => (i.typed ? `${i.kind}${i.reqs.length ? ` ${reqList(i.reqs)}` : ""}${i.why ? ` (${i.why})` : ""}: ${i.text}` : i.text);

/** The plan's ```flow-verify block: how much the change needs deployed for the operator's look, the compose
 *  profiles it needs, and its steps — `steps` as written, `items` parsed. null when the plan has none. */
export interface PlanVerify {
	deploy?: DeployScope;
	profiles: string[];
	steps: string[];
	items: VerifyItem[];
	errors: string[];
}

export function parsePlanVerify(md: string): PlanVerify | null {
	const m = md.match(/^```flow-verify[^\n]*\n([\s\S]*?)^```/m);
	if (!m) return null;
	const v: PlanVerify = { profiles: [], steps: [], items: [], errors: [] };
	for (const raw of m[1].split("\n")) {
		const step = raw.trim().match(/^-\s*(?:\[[ xX]\]\s*)?(.+)$/);
		if (step) {
			v.steps.push(step[1].trim());
			v.items.push(parseVerifyItem(step[1].trim()));
			continue;
		}
		const line = raw.replace(/(^|\s)#.*$/, "").trim(); // a key line may carry a # comment; a step keeps its #12
		if (!line) continue;
		const kv = line.match(/^(\w+)\s*=\s*(.*)$/);
		if (kv?.[1] === "deploy") {
			const d = kv[2].trim().toLowerCase();
			if (d === "none" || d === "app" || d === "full") v.deploy = d;
			else v.errors.push(`deploy = ${kv[2].trim()} is not none, app or full`);
		} else if (kv?.[1] === "profiles") v.profiles = kv[2].split(/[\s,]+/).filter(Boolean);
		else v.errors.push(`"${line}" is neither key = value (deploy, profiles) nor a - [ ] step`);
	}
	return v;
}

/** The sections every code plan has, in this order — the gate checks they are there, not what they say. */
export const SPEC_SECTIONS = ["Goal", "Requirements", "Out of scope", "Approach", "Risks", "Verify"] as const;

/** One requirement of the plan: `R3. Saving Codex worker settings still works` under `## Requirements`. */
export interface SpecReq {
	id: string;
	text: string;
	/** written after Approve?, marked `(added mid-stage)` */
	midStage: boolean;
}

/** plan.md as a spec: its `##` headings, its numbered requirements, and what is wrong with them. Headings and
 *  lines inside fenced code do not count (a plan may quote the skeleton). */
export function parseSpec(md: string): { sections: string[]; reqs: SpecReq[]; errors: string[] } {
	const sections: string[] = [];
	const reqs: SpecReq[] = [];
	const errors: string[] = [];
	let fence: string | null = null;
	let inReqs = false;
	for (const line of md.split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) {
			if (!fence) fence = f[1][0];
			else if (f[1][0] === fence) fence = null;
			continue;
		}
		if (fence) continue;
		const h = line.match(/^##\s+(.+?)\s*#*\s*$/);
		if (h) {
			sections.push(h[1]);
			inReqs = /^requirements\b/i.test(h[1]);
			continue;
		}
		if (/^#\s/.test(line)) {
			inReqs = false;
			continue;
		}
		if (!inReqs) continue;
		const r = line.match(/^\s*(?:[-*]\s+)?(?:\*\*)?(R\d+)[.:)](?:\*\*)?\s+(.+?)\s*$/);
		if (r) reqs.push({ id: r[1], text: r[2], midStage: /\(added mid-stage\)/i.test(r[2]) });
	}
	const seen = new Set<string>();
	for (const r of reqs) {
		if (seen.has(r.id)) errors.push(`${r.id} is numbered twice — every requirement has its own number`);
		seen.add(r.id);
	}
	return { sections, reqs, errors };
}

/** What a code plan lacks to be approved as a spec: the skeleton's sections, numbered requirements, and a
 *  flow-verify block whose every step has a kind and names requirements that exist, so every requirement has a
 *  step that proves it. `warn` is advice that does not refuse. */
export function specErrors(md: string): { errors: string[]; warn: string[] } {
	const errors: string[] = [];
	const warn: string[] = [];
	const spec = parseSpec(md);
	const has = (name: string) => spec.sections.some((s) => s.toLowerCase().startsWith(name.toLowerCase()));
	const missing = SPEC_SECTIONS.filter((n) => !has(n));
	if (missing.length) errors.push(`plan.md lacks ${missing.map((n) => `## ${n}`).join(", ")} — every code plan has ${SPEC_SECTIONS.map((n) => `## ${n}`).join(", ")} (the plan stage guide has the skeleton)`);
	if (has("Requirements") && !spec.reqs.length) errors.push("## Requirements lists none — one numbered line per outcome that must hold when this is done, written so it can be checked: R1. Settings → About shows Codex CLI 0.174.0");
	errors.push(...spec.errors);
	const v = parsePlanVerify(md);
	if (!v) {
		errors.push("plan.md has no flow-verify block — ## Verify holds a fenced ```flow-verify block: deploy = none|app|full and one - [ ] <kind> R<n>: … step per check");
		return { errors, warn };
	}
	if (v.errors.length) errors.push(`the plan's flow-verify block: ${v.errors.join("; ")}`);
	if (!v.items.length) {
		errors.push("the plan's flow-verify block lists no steps — one - [ ] <kind> R<n>: … line per check");
		return { errors, warn };
	}
	const untyped = v.items.filter((i) => !i.typed);
	if (untyped.length)
		errors.push(`${untyped.length} verify step(s) have no kind — start each with run, test, look or defer and the requirements it proves (- [ ] run R1: <command>, - [ ] look R2: <what the operator sees>): ${untyped.slice(0, 3).map((i) => `"${i.text.slice(0, 60)}"`).join(", ")}`);
	const typed = v.items.filter((i) => i.typed);
	const noReq = typed.filter((i) => !i.reqs.length);
	if (noReq.length) errors.push(`verify step(s) name no requirement — ${noReq.slice(0, 3).map((i) => `"${describeItem(i).slice(0, 60)}"`).join(", ")}: write the ids after the kind (look R2,R3: …)`);
	const ids = new Set(spec.reqs.map((r) => r.id));
	const unknown = [...new Set(typed.flatMap((i) => i.reqs).filter((r) => !ids.has(r)))];
	if (unknown.length && spec.reqs.length) errors.push(`verify steps name ${unknown.join(", ")}, which ## Requirements does not list`);
	const covered = new Set(typed.flatMap((i) => i.reqs));
	const uncovered = spec.reqs.filter((r) => !covered.has(r.id)).map((r) => r.id);
	if (uncovered.length) errors.push(`${uncovered.join(", ")} ha${uncovered.length > 1 ? "ve" : "s"} no verify step — every requirement is proven by a run, test or look step, or named in a defer step that says why it cannot be checked here`);
	for (const i of typed.filter((x) => x.kind === "defer" && !x.why)) errors.push(`defer step "${i.text.slice(0, 60)}" says not why — write it in brackets: defer R2 (needs your endpoint and key): …`);
	for (const i of typed.filter((x) => (x.kind === "run" || x.kind === "test") && !x.text)) errors.push(`${i.kind} step for ${i.reqs.join(",")} has no ${i.kind === "run" ? "command" : "test"}`);
	if (typed.length && typed.every((i) => i.kind === "look" || i.kind === "defer"))
		warn.push("every verify step is a look or a defer — where a command or a test can prove a requirement, make it a run or test step: the gate checks those itself, every time");
	return { errors, warn };
}

/** Requirements changed since the operator approved them: added, reworded, or dropped. */
export function specDrift(approved: Record<string, string> | undefined, reqs: SpecReq[]): { added: string[]; changed: string[]; removed: string[] } {
	if (!approved) return { added: [], changed: [], removed: [] };
	const now = new Map(reqs.map((r) => [r.id, r.text]));
	return {
		added: reqs.filter((r) => !(r.id in approved)).map((r) => r.id),
		changed: reqs.filter((r) => r.id in approved && approved[r.id] !== r.text).map((r) => r.id),
		removed: Object.keys(approved).filter((id) => !now.has(id)),
	};
}

/** The checks the operator's Verified? did not cover: looks a yolo answered unseen, and defer steps. */
export function owedChecks(state: Pick<FlowState, "verifyChecks">): string[] {
	return (state.verifyChecks ?? []).filter((c) => c.result === "owed" || c.result === "deferred").map((c) => `${c.result === "owed" ? "not looked at (yolo)" : `deferred${c.why ? ` — ${c.why}` : ""}`}: ${c.reqs.length ? `${reqList(c.reqs)} ` : ""}${c.text}`);
}

/** A brief too thin to plan from (a Jira description, a roadmap brief): under 30 words. The plan stage then
 *  clarifies before drafting — a one-liner leaves the scope, the edge cases and "done" to the agent's guess. */
export const THIN_BRIEF_WORDS = 30;
export function thinBrief(text: string): number | null {
	const words = text.replace(/_\(the issue has no description\)_/, "").replace(/\[[^\]]*\]\([^)]*\)/g, " ").split(/\s+/).filter((w) => /[\p{L}\p{N}]/u.test(w)).length;
	return words < THIN_BRIEF_WORDS ? words : null;
}

/** The gate line that hands a thin brief back to the operator before any plan is drafted. */
export const thinBriefNote = (what: string, words: number, jiraKey?: string) =>
	`${what} is thin (${words ? `${words} word${words > 1 ? "s" : ""}` : "empty"}) — before drafting, ask the operator what you would otherwise guess: the outcome they want, the scope edges, how they will check it is done, constraints. Ask in chat and stop${jiraKey ? `; a closing message with questions is posted on ${jiraKey} and their reply there comes back as their answer` : ""}. Draft the plan from their answers.`;

/** A plan held to the spec shape: a code flow — not a patch, docs or fold flow, which carry no written plan of
 *  their own. */
export const specFlow = (state: Pick<FlowState, "patch" | "docs" | "reflections">) => !state.patch && !state.docs && !state.reflections?.length;

/** A playbook path glob: `**` crosses directories, `*` and `?` do not; a glob with no slash matches the basename. */
export function pathGlob(glob: string, file: string): boolean {
	const g = glob.replace(/^\.\//, "");
	const re = g
		.split("**")
		.map((part) => part.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, "[^/]*").replace(/\?/g, "[^/]"))
		.join(".*");
	return new RegExp(`^${re}$`).test(g.includes("/") ? file : path.basename(file));
}

/** A path whose change needs nothing deployed for the operator's look: the playbook's noDeployPaths, else docs and tests (nonBehaviourPath — markdown elsewhere can be product: a skill an image ships). */
export const noDeployPath = (cfg: Config, f: string): boolean => f.startsWith(`${OPENSPEC_BASELINE}/`) || (cfg.noDeployPaths ? inPathList(cfg.noDeployPaths, f) : nonBehaviourPath(f));

/** A baseline-capture flow's branch paths that are neither the OpenSpec baseline nor release prep: code it must
 *  not change — the requirements it captures are proven against the code as it is. */
export function baselineStray(cfg: Config, changed: string[]): string[] {
	const prep = prepFiles({ ...cfg, specs: "openspec" });
	return changed.filter((f) => !isPrepFile(prep, f));
}

/** A playbook glob list: the path matches one glob and no `!glob` (`*.md !docker/agent-skills/**` — markdown the
 *  image ships is not docs). */
export function inPathList(globs: string[], f: string): boolean {
	const neg = globs.filter((g) => g.startsWith("!")).map((g) => g.slice(1));
	return globs.some((g) => !g.startsWith("!") && pathGlob(g, f)) && !neg.some((g) => pathGlob(g, f));
}

/** How much verify deploys, from what changed: nothing when every path needs no deploy, the full redeploy when one
 *  reaches fullDeployPaths, else the app (`dev`). The plan's flow-verify `deploy` can raise it (a profile to test,
 *  a pin only the full rebuild picks up), never lower it below what the diff shows. */
export function deployScope(cfg: Config, changed: string[], planDeploy?: DeployScope): { scope: DeployScope; why: string } {
	const full = changed.filter((f) => cfg.fullDeployPaths && inPathList(cfg.fullDeployPaths, f));
	const app = changed.filter((f) => !noDeployPath(cfg, f));
	// no changed path at all (an empty commit, a re-verify asked over the same tree): no evidence it needs nothing — deploy as before
	const diff: DeployScope = full.length ? "full" : app.length || !changed.length ? "app" : "none";
	const list = (fs: string[]) => `${fs.slice(0, 4).join(", ")}${fs.length > 4 ? ` +${fs.length - 4}` : ""}`;
	const diffWhy = full.length ? `the change reaches ${list(full)} (fullDeployPaths)` : app.length ? `the change reaches ${list(app)}` : changed.length ? `every changed path needs no deploy (${list(changed)})` : "no changed path to judge by";
	if (planDeploy && SCOPE_RANK[planDeploy] > SCOPE_RANK[diff]) return { scope: planDeploy, why: `the plan's flow-verify says deploy = ${planDeploy} (${diffWhy})` };
	if (planDeploy && SCOPE_RANK[planDeploy] < SCOPE_RANK[diff]) return { scope: diff, why: `${diffWhy} — more than the plan's deploy = ${planDeploy}` };
	return { scope: diff, why: diffWhy };
}

/** True when every changed path is a release-prep file (and something changed): the bump and the changelog
 *  entry land after the checks by design, and re-running the whole suite over them proves nothing new. */
export function prepOnlyChange(cfg: Config, changed: string[]): boolean {
	const prep = prepFiles(cfg);
	return changed.length > 0 && changed.every((f) => isPrepFile(prep, f));
}

/** Fingerprint of the worktree state a tier-1 check ran against: the caller composes the working
 *  tree's `git status --porcelain`, the hash of its uncommitted `git diff HEAD` (path presence and
 *  tracked content move it), and `git rev-parse HEAD`. Deterministic and cheap; the sha is only
 *  ever compared against itself, never decoded.
 *  shortcut: a content-only change to an UNTRACKED file stays invisible — git does not look at
 *  those contents, and untracked worktree content is normally build output, not code under test. */
export function checkFingerprint(treeState: string, head: string): string {
	return createHash("sha1").update(`${treeState}\n${head}`).digest("hex").slice(0, 12);
}

/**
 * Drop every check record that carries a fingerprint differing from the tree as it is now — those
 * greens describe code that no longer exists, and a gate must not advance on them. The caller
 * re-runs what is missing (verify and release both re-run at the gate).
 * `fp === null` means git could not be asked: a gate must not refuse on its own measurement
 * failure — same rule as BranchState.commitsAhead. Records without a fingerprint (older builds)
 * are never proven stale.
 */
export function freshenChecks(state: FlowState, fp: string | null, keep: (name: string) => boolean = () => false): string[] {
	if (!fp) return [];
	const stale: string[] = [];
	for (const [name, rec] of Object.entries(state.checks)) {
		if (rec.wt && rec.wt !== fp && !keep(name)) {
			delete state.checks[name];
			stale.push(name);
		}
	}
	return stale;
}

/** gh#204: what a dev command resolved to. The playbook command prints verbatim (`COMPOSE_PROJECT_NAME=app$DEV_FLOW_SUFFIX`),
 *  and on the default port `DEV_FLOW_SUFFIX` is "" — the difference between a private stack and the machine's shared
 *  one. Names the DEV_FLOW_* values the command reads and the compose project it lands on; "" when it reads none. */
export function resolvedDevEnv(cmd: string, env: Record<string, string>): string {
	const esc = (k: string) => k.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
	const names = Object.keys(env).filter((k) => k.startsWith("DEV_FLOW_") && new RegExp(`\\$\\{?${esc(k)}(?![A-Za-z0-9_])`).test(cmd));
	let expanded = cmd;
	for (const k of names) {
		const v = env[k];
		expanded = expanded.replace(new RegExp(`\\$\\{${esc(k)}(?::?-[^}]*)?\\}`, "g"), () => v).replace(new RegExp(`\\$${esc(k)}(?![A-Za-z0-9_])`, "g"), () => v);
	}
	const compose = /\bdocker[ -]compose\b/.test(cmd);
	const proj = expanded.match(/\bCOMPOSE_PROJECT_NAME=("[^"]*"|'[^']*'|[^\s;&|]*)/)?.[1] ?? expanded.match(/\bdocker[ -]compose\b[^;&|]*?\s(?:-p|--project-name)[ =]("[^"]*"|'[^']*'|[^\s;&|]+)/)?.[1];
	const parts = names.map((k) => `${k}=${env[k] === "" ? '""' : env[k]}`);
	if (proj !== undefined) parts.push(`compose project ${proj.replace(/^(["'])(.*)\1$/, "$2") || '""'}`);
	else if (compose) parts.push("compose project not set by the command (compose names it after the directory)");
	return parts.length ? `resolved: ${parts.join(", ")}` : "";
}

/** Items that apply to this feature — "(ui)" items only when the UI flag is set. A --docs flow skips build,
 *  deploy and health at implement, so the implement items that check the running app stand down there too:
 *  only the ones tagged "(docs)" apply (gh#207). */
export function applicableItems(cfg: Config, state: FlowState, stage: string): ChecklistItem[] {
	return (cfg.checklist[stage] ?? []).filter((i) => (!i.uiOnly || state.ui) && (!i.versionedOnly || !state.noVersion) && (!(state.docs || state.baseline) || stage !== "implement" || !!i.docs));
}

/** gh#207: an open tier-2 count names its items and where they live — "tier-2 3 open" alone could not be found
 *  in project.md (the word "tier-2" is not in it). "" when nothing is open. */
export function openItemsNote(cfg: Config, state: FlowState, stage: string): string {
	if (!checklistPending(cfg, state, stage)) return "";
	const items = applicableItems(cfg, state, stage);
	return `${items.length} item(s) under ## ${stage} in .dev-flow/project.md: ${items.map((i) => `"${i.text}"`).join(" | ")}`;
}

/** Items exist for the stage and current confirmation does not match their hash; returns pending count or 0. */
export function checklistPending(cfg: Config, state: FlowState, stage: string): number {
	const items = applicableItems(cfg, state, stage);
	if (!items.length) return 0;
	return state.confirmations?.[stage]?.hash === checklistHash(items) ? 0 : items.length;
}

/** Read the version out of a manifest file's content; null when unparseable. */
export function parseVersion(file: string, content: string): string | null {
	if (file.endsWith("VERSION")) return content.trim() || null;
	if (file.endsWith("package.json")) {
		try {
			const v = (JSON.parse(content) as { version?: string }).version;
			return typeof v === "string" && v ? v : null;
		} catch {
			return null;
		}
	}
	// Cargo.toml / pyproject.toml style: version = "x.y.z"
	return content.match(/^version\s*=\s*"([^"]+)"/m)?.[1] ?? null;
}

/**
 * dev-flow's own version, for `flow version`: the nearest package.json above `fromDir` (the
 * extension's module directory) whose name is `pkgName`. Walking up instead of a fixed `../`
 * keeps it right for this checkout, an installed pi package and a copy loaded from elsewhere.
 * `dir` is the manifest's directory when found, else `fromDir` — the place to name in the error.
 */
export function pluginVersion(fromDir: string, pkgName = "pi-dev-flow"): { version: string | null; dir: string; repo: string } {
	for (let dir = path.resolve(fromDir); ; ) {
		try {
			const pkg = JSON.parse(readFileSync(path.join(dir, "package.json"), "utf8")) as { name?: unknown; version?: unknown; repository?: unknown };
			if (pkg.name === pkgName) {
				const repository = typeof pkg.repository === "string" ? pkg.repository : typeof (pkg.repository as { url?: unknown })?.url === "string" ? (pkg.repository as { url: string }).url : "";
				return { version: typeof pkg.version === "string" && pkg.version ? pkg.version : null, dir, repo: githubSlug(repository) };
			}
		} catch {
			/* missing, unreadable or not JSON: keep walking up */
		}
		const parent = path.dirname(dir);
		if (parent === dir) return { version: null, dir: fromDir, repo: "" };
		dir = parent;
	}
}

/** A session keeps the code it loaded at start, while the manifest on disk moves past it after a release.
 * `flow version` read the manifest, so a stale session reported the new number while running the old gate code —
 * and shipped the previous session's broken release-notes path twice. Returns the loaded version when the session
 * runs behind the checkout, "" when it is current or either side is unknown. */
export function sessionRunsOlderBuild(loaded: string | null, disk: string | null): string {
	return loaded && disk && loaded !== disk ? loaded : "";
}

/** The changelog's version headings strictly between `from` (exclusive) and `to` (inclusive), newest
 * first — what a session running `from` is missing against a checkout on `to`, i.e. the gate proofs
 * that will not run. Only `## [0.54.0]` / `## 0.54.0` headings with a parseable numeric-dot version
 * count; everything else (Unreleased, prose, `v` prefixes) is skipped, and so are unparseable bounds. */
export function changelogVersionsBetween(changelog: string, from: string, to: string): string[] {
	const versioned = (v: string) => /^\d+\.\d+\.\d+/.test(v);
	if (!versioned(from) || !versioned(to)) return [];
	const found: string[] = [];
	for (const m of changelog.matchAll(/^##\s+\[?([^\]\s]+)\]?/gm)) {
		const v = m[1];
		if (!versioned(v) || found.includes(v)) continue;
		if (cmpVersions(v, from) > 0 && cmpVersions(v, to) <= 0) found.push(v);
	}
	return found.sort((a, b) => cmpVersions(b, a));
}

/** Owner/slug from any GitHub repo reference — "owner/repo", "github.com/owner/repo", git+https or scp-style git@github.com:owner/repo.git; "" when it is not GitHub. */
export function githubSlug(ref: string): string {
	const m = ref.match(/github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?(?:\/|$)/) ?? /^[\w.-]+\/[\w.-]+$/.exec(ref);
	return m ? m[1].replace(/\.git$/, "") : "";
}

/** Gate: the tag derived from the manifest version must exist among the given tags. */
export function versionTagGate(manifestVersion: string, tagPattern: string, tags: string[]): string[] {
	const expected = tagPattern.replace("{version}", manifestVersion);
	if (tags.includes(expected)) return [];
	return [`expected release tag "${expected}" (from manifest version ${manifestVersion}) not found; recent tags: ${tags.slice(0, 5).join(", ") || "none"}`];
}

/** Gate: release-done records the release; `flow finish` then closes the feature. */
export function releaseGate(state: FlowState): string[] {
	const errs: string[] = [];
	if (state.stage !== "release") errs.push(`stage is "${state.stage}", release-done only applies to "release"`);
	if (!state.approvals.verify) errs.push("operator verify approval is missing");
	return errs;
}

/**
 * Version comparison for release guards: dot-separated numeric segments, a missing or non-numeric
 * segment counts as 0 (`1.2` == `1.2.0`, `1.2.3-rc1` compares as `1.2.0`). Negative when `a` is older.
 */
export function cmpVersions(a: string, b: string): number {
	const seg = (v: string, i: number) => Number(v.split(".")[i]) || 0;
	const parts = Math.max(a.split(".").length, b.split(".").length);
	for (let i = 0; i < parts; i++) {
		if (seg(a, i) !== seg(b, i)) return seg(a, i) - seg(b, i);
	}
	return 0;
}

/** Tag names from `git ls-remote --tags` output: refs peeled with `^{}` collapse into their tag. */
export function parseLsRemoteTags(out: string): string[] {
	return [...new Set(out.split("\n").map((l) => (l.split("\t")[1] ?? "").trim().replace(/^refs\/tags\//, "").replace(/\^\{\}$/, "")).filter(Boolean))];
}

/** Newest version among tags matching the release pattern; null when none does (#52). */
export function newestTaggedVersion(pattern: string, tags: string[]): string | null {
	const parts = pattern.split("{version}");
	if (parts.length !== 2) return null;
	const re = new RegExp("^" + parts.map((p) => p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("(.+)") + "$");
	let best: string | null = null;
	for (const t of tags) {
		const m = t.match(re);
		if (m && (best === null || cmpRelease(m[1], best) > 0)) best = m[1];
	}
	return best;
}

/** The command that prints a tag's annotation. The format must be quoted for /bin/sh: an unquoted
 *  `%(contents)` is a syntax error, and `sh()` folds stderr into its output, so the error text
 *  landed in release bodies as if it were the notes (#51). */
/** POSIX shell literal: embeds arbitrary text as one argument — the JSON-style quoting a template string suggests is not shell quoting (backticks and $() inside it still execute, #51 fallout). */
export function sq(s: string): string {
	return `'${s.replace(/'/g, `'\\''`)}'`;
}

export function tagNotesCommand(tag: string): string {
	return `git tag -l --format='%(contents)' ${sq(tag)}`;
}

/** Is this "release body" actually a shell complaint? The #51 shape is
 *  `/bin/sh: 1: Syntax error: "(" unexpected`. Deliberately narrow: a changelog line that merely
 *  mentions a syntax error is a real body and must not be dropped. */
export function looksLikeShellError(text: string): boolean {
	return /Syntax error:|\bsh: ?\d+:/.test(text);
}

/** A changelog entry by version: the section whose heading names the version, up to the next heading
 *  of the same or a higher level. "" when no heading mentions it — used as a deterministic release
 *  body when the tag carries no annotation (#51). */
export function changelogEntry(content: string, version: string): string {
	const lines = content.split("\n");
	const level = (l: string) => (l.match(/^#+/)?.[0].length ?? 99);
	// the version must be what the heading names, not merely something it contains: `## [1.2.0]`,
	// `## 1.2.0 - 2026-01-01` and `## [v1.2.0]` count, `## [1.2.0-beta]` and a sentence naming the
	// version do not — the forge release body is taken from this section, so it must be the right one (#97)
	const heading = new RegExp(`^#{1,3}\\s*\\[?v?${version.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\w.\\-])`);
	const i = lines.findIndex((l) => level(l) <= 3 && heading.test(l));
	if (i === -1) return "";
	const base = level(lines[i]);
	const out: string[] = [];
	for (const l of lines.slice(i + 1)) {
		if (level(l) <= base) break;
		out.push(l);
	}
	return out.join("\n").trim();
}

/* -------------------------------------------------------------- merge policy */

/** Past tense of a style, for the wording of a refusal. */
const MERGE_PAST: Record<MergeStyle, string> = { squash: "squash-merged", merge: "merge-committed", rebase: "rebase-merged" };

/**
 * What the repo's own history says about its merge style, for `flow init` and `flow start` to suggest
 * instead of asking blind. Input is one line per first-parent commit as `%p|%s`: two parents is a merge
 * commit, a single commit whose subject ends in `(#123)` is what a squash leaves behind. Direct pushes and
 * release chores are neither — the answer must come from PR merges only. `recent` is the style of the newest
 * classified merge, which is what the repo actually does now (dev-flow: merge commits; ollamaMQ switched to
 * squash at PR #21 and nothing wrote it down).
 */
export function classifyMergeHistory(lines: string[]): { merges: number; squashes: number; recent: MergeStyle | null; note: string } {
	let merges = 0;
	let squashes = 0;
	let recent: MergeStyle | null = null;
	for (const line of lines) {
		const sep = line.indexOf("|");
		if (sep === -1) continue;
		const parents = line.slice(0, sep).trim().split(/\s+/).filter(Boolean).length;
		const subject = line.slice(sep + 1).trim();
		const isMerge = parents > 1;
		const isSquash = !isMerge && /\(#[0-9]+\)$/.test(subject);
		if (!isMerge && !isSquash) continue;
		if (isMerge) merges++;
		else squashes++;
		if (!recent) recent = isMerge ? "merge" : "squash";
	}
	const note = recent
		? `merge history: ${merges} merge commit(s), ${squashes} squash(es) — the most recent PR landed as ${recent}`
		: "merge history: no PR merges on the first parent to read a style from";
	return { merges, squashes, recent, note };
}

export interface MergeShapeFacts {
	/** Is the merged branch an ancestor of the default branch? null = not measurable (no origin, unfetched branch). */
	ancestor: boolean | null;
	/** What the forge says landed the PR, when `gh`/`glab` could answer — the only way to tell a squash from a rebase. */
	forgeStyle?: MergeStyle | null;
	/** Was a forge CLI (gh/glab) there to ask? false on a self-hosted forge: a null forgeStyle then means "unknown", not "no merged PR". */
	forgeAsked?: boolean;
	/** Wording only. */
	branch?: string;
	defaultBranch?: string;
}

/**
 * Did what actually landed agree with the playbook's `merge` policy? A measured contradiction is an error;
 * what cannot be measured is a note — the split the changelog proofs learned (#97): a topology dev-flow
 * cannot see must never refuse a legal release. Note that ancestry alone proves *not squashed/rebased*:
 * a fast-forward looks exactly like a merge commit here.
 */
export function mergeShapeProof(policy: MergeStyle | "any" | undefined, facts: MergeShapeFacts): { errors: string[]; note: string } {
	const errors: string[] = [];
	if (!policy || policy === "any") return { errors, note: "" };
	const br = facts.branch ? `origin/${facts.branch}` : "the branch";
	const def = facts.defaultBranch ?? "the default branch";
	if (facts.ancestor === null) return { errors, note: `merge = ${policy} could not be checked from here (no origin or ${br} is not fetched) — confirm the merge style by hand` };
	const landed = facts.forgeStyle ?? null;
	if (policy === "merge") {
		// gh#237: "not an ancestor" is also what an unmerged PR and a stale origin/<default> look like — blame a
		// squash only when the forge says one landed
		if (!facts.ancestor && landed === "merge")
			errors.push(`the forge reports ${br} merged as a merge commit, but it is not an ancestor of ${def} here — this clone's ${def} is behind the forge: git fetch origin, then re-run`);
		else if (!facts.ancestor && !landed)
			errors.push(`${br} is not an ancestor of ${def}, and the forge reports no merged PR for it — not merged yet, or merged moments ago and not fetched: let the merge finish, git fetch origin, then re-run${facts.forgeAsked === false ? " (no forge CLI answered here — a squash or rebase merge looks the same, and the playbook says merge = merge)" : ""}`);
		else if (!facts.ancestor) errors.push(`the playbook says merge = merge, but ${br} is not an ancestor of ${def} — the PR was ${MERGE_PAST[landed!]}, which rewrites the branch's commits out of the release's ancestry`);
		else if (landed && landed !== "merge") errors.push(`the forge reports a ${landed} merge, but the playbook says merge = merge`);
		else return { errors, note: `merge shape matches the playbook: ${br} is an ancestor of ${def} (merge = merge)` };
	} else {
		if (facts.ancestor) errors.push(`the playbook says merge = ${policy}, but ${br} is an ancestor of ${def} — the branch was merged as a merge commit or fast-forward, not ${MERGE_PAST[policy]}`);
		else if (landed && landed !== policy) errors.push(`the forge reports a ${landed} merge, but the playbook says merge = ${policy}`);
		else return { errors, note: `merge shape matches the playbook: ${br} is not on ${def} as its own commits (${policy === "squash" ? "one squashed commit" : "replayed commits"})` };
	}
	return { errors, note: "" };
}

export interface MergeStyleVerdict {
	block: string | null;
	confirm: string | null;
}

/**
 * Does this command pick a merge style the playbook forbids? The forge CLI is the one place the shape of the
 * default branch is decided, so an explicit contradiction is a hard block; a merge with no style flag lets the
 * forge default decide, which deserves a confirmation, not a refusal. A local `git merge --squash` is only ever
 * a confirmation: merging main into a feature branch is normal work and `--no-ff` there is not a merge policy at all.
 * Quoted text is prose (`grep "gh pr merge --squash" docs/` searches), except inside a head that execs its argument.
 */
export function mergeStyleInvocation(command: string, policy: MergeStyle | "any" | undefined): MergeStyleVerdict {
	const none: MergeStyleVerdict = { block: null, confirm: null };
	if (!policy || policy === "any") return none;
	for (const seg of bashSegments(command)) {
		if (READ_ONLY_HEADS.has(segHead(seg))) continue; // `grep "gh pr merge --squash" docs/` searches, it does not merge
		const head = segHead(seg);
		const hay = REEXEC_HEADS.has(head) ? `${seg} ${maskQuoted(seg)}` : maskQuoted(seg);
		const forge: "gh" | "glab" | null = /\bgh\s+pr\s+merge\b/.test(hay) ? "gh" : /\bglab\s+mr\s+merge\b/.test(hay) ? "glab" : null;
		if (forge) {
			const style: MergeStyle | null = /--no-squash\b/.test(hay) ? "merge" : /--squash\b/.test(hay) ? "squash" : /--rebase\b/.test(hay) ? "rebase" : /--merge\b/.test(hay) ? "merge" : null;
			const wanted = forge === "glab" ? (policy === "squash" ? "--squash" : "--no-squash") : `--${policy}`;
			if (!style) return { block: null, confirm: `this merge carries no style flag, so the forge default decides the shape of the default branch — the playbook says merge = ${policy}; pass ${wanted} explicitly` };
			if (style !== policy) return { block: `the playbook says merge = ${policy} (.dev-flow/project.md) — this command forces a ${style} merge; drop the flag or pass ${wanted}`, confirm: null };
			return none;
		}
		if (/\bgit\b[^\n]*\bmerge\b[^\n]*--squash\b/.test(hay) && policy !== "squash")
			return { block: null, confirm: `git merge --squash folds a branch into a single commit, but the playbook says merge = ${policy} — if this is the PR merge itself, merge it on the forge instead` };
	}
	return none;
}

export interface GuardCtx {
	command: string;
	branch: string; // branch of the directory the git commands run in (feature worktree or main checkout)
	stage: Stage | null; // active feature stage, null when no active feature
	defaultBranch: string;
	pushRefs?: PushRef[]; // caller-resolved push targets (bare names disambiguated tag vs branch); omit = guard parses raw command
	playbookChore?: boolean; // the only change in this checkout is the playbook — tracking it is setup, not feature work (#53)
	dir?: string; // absolute directory this segment runs in; named in the refusal so a wrong verdict is diagnosable
	attribution?: string; // why the call could not be attributed to a bound feature; appended to the stage refusals when stage is null, so a misattribution names itself instead of lying about the stage
}

const unquote = (s: string): string => s.replace(/^(['"])(.*)\1$/, "$2");

/** The shell expands a leading `~` or `$HOME` before git sees the path and path.resolve does not: an
 *  unexpanded `~/wt` resolved against the session cwd, so a worktree commit was judged from the main
 *  checkout. shortcut: any other $var stays literal — resolving it needs a shell, and a wrong guess is
 *  what produced the bogus verdict in the first place. */
export function expandHome(p: string): string {
	const home = process.env.HOME;
	if (!home) return p;
	return p.replace(/^\$(?:HOME|\{HOME\})(?=$|\/)/, home).replace(/^~(?=$|\/)/, home);
}

/** git usage in a bash command, parsed per shell segment (split on ; | & newline):
 *  the git subcommands invoked — empty when git is not a command, so paths like
 *  .git/hooks or words like pre-commit never trigger the guard — and the per-segment
 *  entries the guard judges, each carrying the directory that segment runs in
 *  (last preceding `cd` target or `git -C` target; null = session cwd).
 *  shortcut: naive segment split, subshells/backticks not tracked; the pre-commit
 *  hook still covers what slips past this advisory guard. */
export function gitInvocation(command: string): { subs: string[]; pushes: string[][]; gitSegs: { seg: string; dir: string | null }[] } {
	const subs: string[] = [];
	const pushes: string[][] = [];
	const gitSegs: { seg: string; dir: string | null }[] = [];
	let dir: string | null = null;
	// global git options that consume a following value
	const OPT_VAL = new Set(["-c", "-C", "--git-dir", "--work-tree", "--exec-path", "--namespace", "--super-prefix"]);
	for (const seg of bashSegments(command)) {
		const tok = seg.trim().split(/\s+/).filter(Boolean);
		let i = 0;
		while (i < tok.length && /^[\w.]+=/.test(tok[i])) i++; // leading ENV=val prefixes
		if (tok[i] === "sudo") i++;
		if (tok[i] === "cd" && tok[i + 1]) {
			dir = expandHome(unquote(tok[i + 1]));
			continue;
		}
		if (REEXEC_HEADS.has(tok[i] ?? "")) {
			// a wrapper that execs its argument: every git verb in the payload is still that verb (sh -c "git add . && git commit -m x")
			let wrapped = false;
			for (const m of seg.matchAll(/\bgit\s+([\w-]+)/g)) {
				subs.push(m[1]);
				if (m[1] === "push") pushes.push(seg.slice((m.index ?? 0) + m[0].length).replace(/["']/g, "").split(/[\s&]+/).filter((x) => x && !x.startsWith("-")));
				wrapped = true;
			}
			if (wrapped) gitSegs.push({ seg: seg.trim(), dir });
			continue;
		}
		if (!/(^|\/)git$/.test(tok[i] ?? "")) continue; // git must be the command (git, /usr/bin/git)
		for (i++; i < tok.length; i++) {
			const t = tok[i];
			if (!t.startsWith("-")) {
				subs.push(t);
				if (t === "push") pushes.push(tok.slice(i + 1).filter((x) => x !== "&&"));
				break;
			}
			const eq = t.indexOf("=");
			const name = eq === -1 ? t : t.slice(0, eq);
			if (name === "-C") {
				dir = expandHome(eq === -1 ? unquote(tok[++i] ?? "") : unquote(t.slice(eq + 1)));
				continue;
			}
			if (OPT_VAL.has(name) && eq === -1) i++;
		}
		gitSegs.push({ seg: seg.trim(), dir }); // after -C parsing so the entry carries its own effective dir
	}
	return { subs, pushes, gitSegs };
}

export type PushRef = { kind: "tag" | "branch" | "current"; name: string };

/** Refspecs of each `git push` (from gitInvocation.pushes): what ref does each push actually write?
 *  bare names come back "branch" (conservative) — the caller resolves tags via git. */
export function parsePushRefs(pushes: string[][]): PushRef[] {
	const out: PushRef[] = [];
	for (const toks of pushes) {
		if (toks.includes("--mirror")) {
			out.push({ kind: "branch", name: "*" }); // mirror rewrites every branch, assume the worst
			continue;
		}
		if (toks.includes("--tags")) {
			out.push({ kind: "tag", name: "*" });
			continue;
		}
		const bare = toks.filter((t) => !t.startsWith("-")).map(unquote);
		const specs = bare.slice(1); // first bare token is the remote
		if (!specs.length) {
			out.push({ kind: "current", name: "" });
			continue;
		}
		for (const s of specs) {
			const [src, dest] = s.split(":");
			// 'src:' deletes remote src → judge src; ':dest' pushes local dest; otherwise dest is what lands remotely
			const target = dest === undefined ? src : dest || src;
			if (target === "HEAD") {
				out.push({ kind: "current", name: "" });
				continue;
			}
			const kind = target.startsWith("refs/tags/") ? "tag" : "branch";
			out.push({ kind, name: target.replace(/^refs\/(heads|tags)\//, "") });
		}
	}
	return out;
}

/** Flow control files by full path — state.json and claim.json — or a bare name when the command
 *  also touches `.dev-flow` (that is how `cd .dev-flow/<slug> && mv state.json …` reaches it).
 *  The claim is the live-session lock: deleting it is as much theft as forging a stage. */
const STATE_PATH = /(^|[\s'"\/])(?:state|claim)\.json$/;
const STATE_PATH_ABS = /\.dev-flow\/[\w./-]*(?:state|claim)\.json$/;
const PLAYBOOK_PATH = /\.dev-flow\/[\w./-]*project\.md/;
/** A file the playbook chore may carry: the playbook, or the folder's own ignore file tracked beside it. */
const isPlaybookFile = (p: string): boolean => PLAYBOOK_PATH.test(p) || p === ".dev-flow/.gitignore";
const DF_ANYWHERE = /\.dev-flow\b/;
/** The `.dev-flow/` folder itself or one feature directory under it — deleting either destroys the flow
 *  state and its plan for good. The advisory files the agent owns, and anything deeper (a worktree, a
 *  plan/mockups path), are not "the folder". The leading boundary takes `/` too: an absolute path names
 *  the same folder, and absolute paths are the shape the harness hands the agent. */
const DF_FOLDER = /(?:^|[\s'"/])\.dev-flow(?:\/(?!project\.md$|roadmap\.md$|reflections\.md$|\.gitignore$)[\w.-]+)?(?=$|[\s'"])/;
/** The advisory files under `.dev-flow/` the agent owns (the reflection queue and the roadmap backlog):
 *  writable with no flow bound — they are suggestions, not state — unlike everything else in the folder. */
export const DF_ADVISORY_FILES = new Set(["reflections.md", "roadmap.md"]);
// write tools that can overwrite a file. A bare `>` is deliberately absent: the redirect target is
// checked on its own, and testing for any `>` here refused every segment that merely mentioned an
// owned path while redirecting elsewhere (`gh pr create … 2>&1`).
const WRITE_TOOLS = /\btee\b|\brm\b|\bmv\b|\bcp\b|\bsed\b|\btruncate\b|\bdd\b|python|node\s/;
/** copy/replace verbs: only the destination (last positional) is written to. */
const COPY_HEADS = new Set(["cp", "install", "tee", "dd"]);
/** verbs that destroy the file they name — copying a file somewhere safe is not one of them. */
const DESTROY_HEADS = new Set(["rm", "mv", "truncate"]);
const DESTROY_ANY = /\b(rm|mv|truncate)\b/;

/** The file a `>`/`>>` writes (`2>` allowed), or null. */
function redirectTarget(seg: string): string | null {
	const m = seg.match(/(?:^|\s)\d?>+ ?(\S+)/);
	return m ? unquote(m[1]) : null;
}

/** One shell segment: does it write, move or delete a path dev-flow owns? Decided per segment and by
 *  target, never by "owned path anywhere + write verb anywhere": reading flow state or backing the
 *  playbook up is safety, prose about `cp` is not a write (#53), and the loose match both refused
 *  `jq -e .stage .dev-flow/x/state.json` and waved through `rm -rf .dev-flow/x`. Each caller asks about
 *  its own subject so the block message names what was actually touched. */
function ownedWrite(seg: string, what: "state" | "playbook" | "openspec", flowState: boolean, roots: string[] = []): boolean {
	const stateNamed = (q: string): boolean => (flowState ? STATE_PATH.test(q) : STATE_PATH_ABS.test(q));
	const owned = (p: string): boolean => {
		const q = unquote(p);
		return what === "playbook" ? PLAYBOOK_PATH.test(q) : what === "openspec" ? openspecOwned(q, roots) : stateNamed(q) || DF_FOLDER.test(q);
	};
	const tok = seg.split(/\s+/).filter(Boolean);
	if (!tok.some((t) => owned(t))) return false;
	const redir = redirectTarget(seg);
	if (redir && owned(redir)) return true; // a redirect into an owned path is a write even behind `echo`
	const head = segHead(seg);
	if (READ_ONLY_HEADS.has(head)) return false; // cat/grep/ls/jq read it
	if (head === "sed" && !/\s-i\b/.test(seg)) return false; // sed as a printer is a read
	if (DESTROY_HEADS.has(head)) return tok.slice(1).some((t) => !t.startsWith("-") && owned(t));
	if (COPY_HEADS.has(head)) return owned(tok[tok.length - 1] ?? "");
	// what is left is the loose fallback — a write tool named in the clear. A wrapper's payload counts; everyone
	// else's quoted text is prose, and prose about `cp`/`sed` is not a write (it refused a PR body describing #53).
	const payload = REEXEC_HEADS.has(head) ? seg : maskQuoted(seg);
	if (!WRITE_TOOLS.test(payload)) return false;
	// a generic writer (interpreter, wrapper): state and playbook always count; the folder only when the
	// payload really destroys it — `python tools/x.py --dir .dev-flow/<slug>` points at a directory, it does not delete it.
	if (what === "playbook" || what === "openspec") return true;
	return tok.some((t) => stateNamed(unquote(t))) || (tok.some((t) => DF_FOLDER.test(unquote(t))) && DESTROY_ANY.test(payload));
}

/** True when a bash command writes, moves or deletes flow state — or the `.dev-flow` folder/feature
 *  directory that holds it. */
export function stateTamper(command: string): boolean {
	const flowState = DF_ANYWHERE.test(command); // a bare state.json counts only next to .dev-flow
	return bashSegments(command).some((seg) => ownedWrite(seg, "state", flowState));
}

/** An openspec project's baseline and the CLI's staging dir: `flow spec sync` writes them, never the agent. A path
 *  is the repo's when it is relative (`openspec/…`, `./openspec/…`, `$PWD/openspec/…`) or absolute inside one of
 *  `roots` (the main checkout, the feature worktrees); a scratch tree's own `openspec/` (`/tmp/x/openspec/changes`,
 *  `$S/openspec/changes`) is not — guarding it refused every hand-staged dry run while protecting nothing. */
const OPENSPEC_REL = /^openspec\/(?:specs|changes)(?:\/|$)/;
function openspecOwned(token: string, roots: string[]): boolean {
	let q = token.includes("=") && !token.startsWith("=") ? token.slice(token.lastIndexOf("=") + 1) : token;
	q = q.replace(/^["']|["']$/g, "").replace(/^(?:\$PWD|\$\{PWD\}|\$\(pwd\))\//, "").replace(/^(?:\.\/)+/, "");
	if (OPENSPEC_REL.test(q)) return true;
	if (!q.startsWith("/")) return false;
	return roots.some((r) => {
		const rel = path.relative(r, q).split(path.sep).join("/");
		return !rel.startsWith("..") && !path.isAbsolute(rel) && OPENSPEC_REL.test(rel);
	});
}
const OPENSPEC_REFUSAL =
	"openspec/specs/ is the committed baseline and openspec/changes/ the CLI's staging dir — dev-flow writes both: the change lives in .dev-flow/<slug>/plan/ (edit it there at plan, or as a mid-stage change), flow spec check validates it the way Approve? will (no hand-staged copy needed), and flow spec sync folds it into openspec/specs/ — a stale ## Purpose or ## Where it lives is fixed by writing that section into the change's delta spec for the capability, which the fold writes over the baseline's";

/** Why an edit or write to `abs` is refused in an openspec project: it lands in `openspec/specs/` or
 *  `openspec/changes/` of the main checkout or a feature worktree (`roots`). null when it does not. */
export function openspecWriteGuard(abs: string, roots: string[]): string | null {
	for (const r of roots) {
		const rel = path.relative(r, path.resolve(abs)).split(path.sep).join("/");
		if (!rel.startsWith("..") && !path.isAbsolute(rel) && /^openspec\/(?:specs|changes)(?:\/|$)/.test(rel)) return OPENSPEC_REFUSAL;
	}
	return null;
}

/** Why a bash call is refused in an openspec project: it writes under the repo's openspec/specs/ or openspec/changes/
 *  (`roots`: the main checkout and the feature worktrees), or runs an openspec command that does (archive, init,
 *  update — flow spec sync and flow init run those). Reads pass, and so does a writer's `--help`. */
export function openspecBashGuard(command: string, roots: string[] = []): string | null {
	for (const seg of bashSegments(command)) {
		const masked = maskQuoted(seg);
		const m = masked.match(/(?:^|[\s/;|&(])openspec\s+(archive|init|update|new|instructions\s+apply)\b/);
		if (m && !/(?:^|\s)(?:--help|-h)(?:\s|$)/.test(masked)) return `openspec ${m[1]} is dev-flow's to run in an openspec project — ${m[1] === "archive" ? "flow spec sync folds the change into openspec/specs/" : m[1] === "init" || m[1] === "update" ? "flow init sets OpenSpec up" : "the change is .dev-flow/<slug>/plan/: write its files there"}; read commands (list, show, validate) are fine`;
		if (ownedWrite(seg, "openspec", false, roots)) return OPENSPEC_REFUSAL;
	}
	return null;
}

/** Why a bash call is refused in a dev-flow repo whose playbook does not say `specs = openspec`: setting OpenSpec
 *  up by hand (`openspec init` / `update`) leaves the repo half-enabled — openspec/ committed, plans still plan.md,
 *  no guard and no fold — and `--tools` installs OpenSpec's own workflow skills, which bypass the gates. */
export function openspecSetupGuard(command: string): string | null {
	for (const seg of bashSegments(command)) {
		const m = maskQuoted(seg).match(/(?:^|[\s/;|&(])openspec\s+(init|update)\b/);
		if (m) return `openspec ${m[1]} by hand does not turn OpenSpec on for dev-flow — the playbook's specs = openspec does. Ask the operator, then flow init --answers specs=openspec (previews; --confirmed --track on their word): it writes the key, runs openspec init --tools none and ignores openspec/changes/. Fill the baseline with flow start <slug> --baseline. Read commands (list, show, validate) are fine`;
	}
	return null;
}

/** A test step names its test as a path — `describe › … › test` — the way runners print it, but the file holds each
 *  part as its own string literal, never the joined path (LET-17's verify failed on exactly that). Each part must
 *  appear in the source; the first one missing is returned, null when all are there or no name was given. */
export function missingTestName(source: string, parts: string[]): string | null {
	for (const raw of parts) {
		const part = raw.replace(/^["'`]|["'`]$/g, "").trim();
		if (part && !source.includes(part)) return part;
	}
	return null;
}

/** True when a bash segment runs a command named `flow`. There is no flow CLI — gates live inside the
 *  session as the flow tool — and a bare 127 taught agents nothing, so the habit repeated.
 *  Head token of a masked segment only: `grep flow status`, `skills/dev-flow/SKILL.md` and a commit
 *  message quoting a gate are prose/arguments, not invocations. */
export function flowShellInvocation(command: string): boolean {
	return bashSegments(command).some((seg) => segHead(maskQuoted(seg).replace(/^(?:\w+=\S*\s+)+/, "")) === "flow");
}

/** Refusal for a bash call named `flow` — it names the call that works, like bashTimeout's hint does. */
export const FLOW_SHELL_HINT = 'there is no "flow" shell command — gates live in the session: call the flow tool with an args array, e.g. flow {args:["status"]}';

/** True when a bash command writes the playbook (project.md) — the sanctioned channels are
 *  `flow init --write` (runs in-plugin, never matches) and edits inside a docs/patch flow's worktree.
 *  Decided per segment and by target, not by any verb anywhere: reading the playbook or copying it to
 *  a backup is safety, and blocking it cost the operator their only backup before a write (#53). */
export function playbookTamper(command: string): boolean {
	return bashSegments(command).some((seg) => ownedWrite(seg, "playbook", false));
}

/** The playbook-tracking chore (#53): the playbook is the only change in the checkout, so whatever
 *  the commit says it can only contain that file — setup, not feature work, legal on the default
 *  branch with no flow bound. Any other dirty path refuses the lane, so there is nothing to widen
 *  and no command parsing to fool. shortcut: a guard rail against accidents, not a sandbox. */
export function playbookOnlyChange(porcelain: string): boolean {
	const paths = porcelain.split("\n").map((l) => l.slice(3).trim()).filter(Boolean);
	// the playbook, and the folder's own ignore file (tracked so a clone carries it — see DF_GITIGNORE); it ignores
	// itself, so it shows here only once staged: `git add -f` it in one call, commit in the next
	return paths.length > 0 && paths.every(isPlaybookFile);
}

/** `.dev-flow/.gitignore`: the folder ignores everything but the playbook. Untracked, it ignores itself too — a
 *  fresh clone brought project.md back without it, every feature dir then showed as untracked work, and flow
 *  finish refused on "uncommitted changes" that were two flows' own state (ollamaMQ, 2026-11-20). */
export const DF_GITIGNORE = "*\n!project.md\n";

/** `git status --porcelain` lines that are the operator's work: dev-flow's own folder is never that — the
 *  playbook excepted, which is tracked and edited by hand. */
export function operatorDirt(porcelain: string): string {
	return porcelain
		.split("\n")
		.filter((l) => {
			const p = l.slice(3).trim().replace(/^"|"$/g, "");
			if (!p) return false;
			return !(p === ".dev-flow/" || (p.startsWith(".dev-flow/") && p !== ".dev-flow/project.md"));
		})
		.join("\n");
}

/** gh#234, gh#228: what `flow finish` says about commits on the local default branch that origin does not have.
 *  `flow init --track` commits the playbook to local main and nothing ever pushes it, so "push the release"
 *  sent the agent to merge origin into local main and push the default branch directly. Playbook-only commits
 *  are setup, not an unpushed release: a note, never a block. Anything else is named, with the branch the
 *  main checkout is actually on — "git push origin main" from a checkout on another branch pushes nothing
 *  you meant. Null when nothing is local-only. */
export function localDefaultAhead(o: { defaultBranch: string; checkoutBranch: string; commits: { line: string; files: string[] }[] }): { block: string | null; note: string } | null {
	const { defaultBranch: d, checkoutBranch: cur, commits } = o;
	if (!commits.length) return null;
	const list = `${commits.slice(0, 5).map((c) => c.line).join(" | ")}${commits.length > 5 ? ` …(${commits.length - 5} more)` : ""}`;
	const where = cur && cur !== d ? ` (the main checkout is on ${cur}, not ${d} — this is the local ${d} branch)` : "";
	if (commits.every((c) => c.files.length > 0 && c.files.every(isPlaybookFile)))
		return { block: null, note: ` local ${d} carries ${commits.length} playbook commit(s) origin/${d} does not have (${list})${where} — playbook tracking from flow init --track; they reach origin through a docs flow, never a direct push to ${d}. To line local ${d} up with origin meanwhile: git -C <main checkout> rebase origin/${d} ${d}.` };
	return { block: `local ${d} has ${commits.length} commit(s) origin/${d} does not have${where}: ${list} — finish removes the flow state, so nothing may stay local-only. If these are release chores, push them (git push origin ${d}); if they are work that belongs in a flow, move them onto a branch and ship them through one; then re-run flow finish`, note: "" };
}

/** The operator's authorisation for rewriting a branch that is already pushed — same contract as
 *  DEV_FLOW_ALLOW_MAIN: the guard prints it, the operator grants it, the agent types it. (#83) */
export const ALLOW_REWRITE = "DEV_FLOW_ALLOW_REWRITE=1";

/** The operator's yes to a playbook `confirm` rule, spelled on the retried command (gh#289). A guard confirm
 *  never opens a dialog inside the agent's tool call — that held calls silently for hours, past their own
 *  timeout — and a dialog's yes never reached the agent, so it repeated the same command. The guard refuses at
 *  once with the reason; the agent asks in chat; the prefix counts only once an operator message followed. */
export const OPERATOR_CONFIRMED = "DEV_FLOW_CONFIRMED=1";

/** A command carrying the prefix as its leading assignment, and the command it judges (prefix removed). */
export function confirmedPrefix(command: string): { prefixed: boolean; target: string } {
	const t = command.trim();
	const m = t.match(/^DEV_FLOW_CONFIRMED=1\s+/);
	return m ? { prefixed: true, target: t.slice(m[0].length).trim() } : { prefixed: false, target: t };
}

/** The last confirm a session was refused: what it was for, and the operator-message count then. */
export interface GuardAsk {
	target: string;
	users: number | null;
}

/** The verdict on a call that trips confirm rule(s): run (the operator answered this exact call), or a refusal
 *  telling the agent to ask in chat, with the ask to record. `edit`: an edit has no command to prefix — a repeat
 *  of the same edit after an operator message is the answer. A worker has no operator: never granted. */
export function guardConfirmVerdict(o: { target: string; what: string; whys: string[]; prefixed: boolean; edit: boolean; users: number | null; prev: GuardAsk | undefined; worker: boolean }): { allow: true } | { allow: false; reason: string; record: GuardAsk | null } {
	const why = o.whys.join("; ");
	if (o.worker) return { allow: false, reason: `project rule: ${why} — it needs the operator's yes, and a worker has no operator: do not run it or work around it; name it under \`checks not run:\` in the REPORT`, record: null };
	const claims = o.edit || o.prefixed;
	const same = !!o.prev && o.prev.target === o.target;
	// no transcript to count (users null): a typed prefix is the agent's explicit claim and is taken, as --confirmed is
	// (grantCheck); a repeated edit claims nothing out loud, so it needs a counted operator reply
	const counted = o.users !== null && o.prev?.users !== null && o.prev !== undefined && o.users > o.prev.users;
	const answered = same && (counted || (!o.edit && (o.users === null || o.prev!.users === null)));
	if (claims && answered) return { allow: true };
	const retry = o.edit ? "repeat the same edit" : `re-run the same command prefixed with ${OPERATOR_CONFIRMED}`;
	const early = claims && same ? ` The operator has said nothing since the guard asked — ${o.edit ? "the repeat" : "the prefix"} counts only after their reply.` : o.prefixed ? ` ${OPERATOR_CONFIRMED} answers a refusal of this exact command; there was none, so this is the ask.` : "";
	return {
		allow: false,
		record: { target: o.target, users: o.users },
		reason: needsOperator(
			`${o.what} trips a project rule: ${why}.${early}`,
			o.edit ? "Edit it?" : "Run it?",
			`ask the operator in chat: name the ${o.edit ? "file" : "command"} and the rule's reason, and offer a form that avoids the rule if there is one. On their yes, ${retry}. A form that avoids the rule runs without asking.`,
		),
	};
}

/** True when a segment force-pushes: `git push` carrying a force flag (`--force`, `--force-with-lease…`,
 *  `-f`, `-uf`). Decided on the verb per segment, not on a flag anywhere after `git` — `filter-branch
 *  --force` rewrites a local copy and `git show -f` lists files, and a blunt flag-only deny blocks both,
 *  which agents learn to route around. (#82, #83) */
export function forcePushInvocation(command: string): boolean {
	return bashSegments(command).some((seg) => {
		const tok = maskQuoted(seg).trim().split(/\s+/);
		let i = 0;
		while (i < tok.length && /^[\w.]+=/.test(tok[i])) {
			if (tok[i] === ALLOW_REWRITE) return false; // the operator's word, spelled on the command itself
			i++;
		}
		if (tok[i] === "sudo") i++; // a wrapper is not an authorisation and not an escape either
		if (!/(^|\/)git$/.test(tok[i] ?? "") || !tok.includes("push")) return false;
		return tok.some((t) => /^--force\S*$/.test(t) || /^-[a-z]*f[a-z]*$/.test(t));
	});
}

/** Forge from an origin URL: github.com / github enterprise hosts → github, any gitlab host → gitlab. */
export function detectForge(remoteUrl: string): string {
	return /github/i.test(remoteUrl) ? "github" : /gitlab/i.test(remoteUrl) ? "gitlab" : "self";
}

/** Guard: decide whether a git bash command violates the flow. Returns a reason or null.
 *  Call per git segment (gitInvocation().gitSegs) with that segment's own branch — a chain may span directories. */
export function bashFlowGuard(o: GuardCtx): string | null {
	const c = o.command;
	const { subs } = gitInvocation(c);
	if (!subs.length) return null;
	const onMain = o.branch === o.defaultBranch;
	const git = (word: string) => subs.includes(word);

	// release chores commit in the main checkout — same stage exception as push/merge below; the playbook
	// tracking chore is the other legal main commit: its only content is the operator's own playbook (#53).
	// --amend is not a chore: it rewrites the default branch's history.
	const playbookCommit = o.playbookChore && !c.includes("--amend");
	// a cd earlier in the command picks the directory this verdict is about — name it, or a misjudged segment
	// reads as "the rule is broken" instead of "the guard looked in the wrong place".
	const judgedIn = o.dir ? ` — judged in ${o.dir}; a cd or git -C earlier in the command picks the directory` : "";
	// an unattributed refusal must admit it is guessing: "requires stage release" reads as a verdict on
	// the feature when the real finding is "I never found your feature" (a second registered dev-flow
	// copy judging with no bindings of its own — see boundFeature's claim path)
	const attr = o.stage === null && o.attribution ? ` — ${o.attribution}` : "";
	if (git("commit") && onMain && o.stage !== "release" && !playbookCommit) return `direct commits to ${o.defaultBranch} are forbidden — work in the feature worktree (tracking the playbook is legal: git add -f .dev-flow/project.md && DEV_FLOW_ALLOW_MAIN=1 git commit)${judgedIn}${attr}`;
	if (git("push")) {
		// ref-aware: only pushes that WRITE the default branch need stage release — tags and other branches pass.
		// unresolved bare names arrive pre-resolved by the caller (tag vs branch); no parse info → conservative onMain.
		const refs = o.pushRefs ?? parsePushRefs(gitInvocation(c).pushes);
		const writesDefault = refs.some((r) => (r.kind === "branch" && (r.name === o.defaultBranch || r.name === "*")) || (r.kind === "current" && onMain));
		if (writesDefault && o.stage !== "release") return `pushing to ${o.defaultBranch} requires stage "release" (verified feature)${attr}`;
	}
	if (git("merge") && onMain && o.stage !== "release") return `merging into ${o.defaultBranch} requires stage "release"${attr} — to bring another branch level with ${o.defaultBranch} (a team-test branch after a release), push it there instead: git push origin ${o.defaultBranch}:<branch>`;
	// Shipping belongs to the release stage: a tag cut (or pushed) while the feature is still before release
	// leaves the gates unable to record it — flow release then refuses "already tagged" and the flow cannot close.
	if (o.stage && BEFORE_RELEASE.has(o.stage)) {
		if (git("tag") && tagCreates(c)) return `tagging is release work — the feature is at ${o.stage}; run flow release first (it gates the version, then tags). This call creates a tag (a tag name, or -a/-s/-m/-f); reading tags (git tag -l, --sort, --contains) is allowed at any stage${judgedIn}`;
		if (git("push")) {
			const refs = o.pushRefs ?? parsePushRefs(gitInvocation(c).pushes);
			if (/\s--(?:tags|follow-tags)\b/.test(c) || /refs\/tags\//.test(c) || refs.some((r) => r.kind === "tag")) return `pushing tags is release work — the feature is at ${o.stage}; run flow release first${judgedIn}`;
		}
	}
	return null;
}

const BEFORE_RELEASE = new Set<Stage>(["plan", "implement", "pre-release"]);

/** Does this `git tag` invocation create (or move) a tag? Bare `git tag` and the listing/verify forms only read. */
export function tagCreates(command: string): boolean {
	const m = command.match(/\bgit\s+(?:-C\s+\S+\s+)?tag\b([^;|&\n]*)/);
	if (!m) return false;
	const tok = m[1].trim().split(/\s+/).filter(Boolean);
	if (!tok.length) return false;
	// gh#221: a write is named by what writes — an annotate/sign/message/force flag, or a tag name. The
	// old test allow-listed read flags, so `git tag --sort=-creatordate` read as a tag cut and the agent
	// ran the query in a clone the guard could not see.
	if (tok.some((t) => /^(-l|--list|-n\d*|--contains|--no-contains|--points-at|--merged|--no-merged|-v|--verify|-d|--delete)$/.test(t))) return false;
	if (tok.some((t) => /^(-a|--annotate|-s|--sign|-u|--local-user(=.*)?|-m|--message(=.*)?|-F|--file(=.*)?|-f|--force)$/.test(t) || /^-[asf]*m./.test(t))) return true;
	return tok.some((t) => !t.startsWith("-"));
}

/** Forge-side shipping (`gh pr merge`, `glab mr merge`, `gh|glab release create`) before the release stage, or null.
 *  Quoted text is prose except inside a head that execs its argument — the same reading as mergeStyleInvocation. */
export function releaseOrderInvocation(command: string, stage: Stage | null): string | null {
	if (!stage || !BEFORE_RELEASE.has(stage)) return null;
	for (const seg of bashSegments(command)) {
		if (READ_ONLY_HEADS.has(segHead(seg))) continue;
		const hay = REEXEC_HEADS.has(segHead(seg)) ? `${seg} ${maskQuoted(seg)}` : maskQuoted(seg);
		if (/\bgh\s+pr\s+merge\b/.test(hay) || /\bglab\s+mr\s+merge\b/.test(hay))
			return `merging the PR is release work — the feature is at ${stage}; ask the operator Release? and run flow release first (yolo pre-answers the question, it does not skip the gate)`;
		if (/\b(?:gh|glab)\s+release\s+create\b/.test(hay))
			return `publishing a forge release is release work — the feature is at ${stage}; run flow release — the release record creates it`;
	}
	return null;
}

/** The branch a `git checkout` / `git switch` targets, and whether it creates it (`-b/-B/-c/-C/--create/
 *  --force-create/--orphan`), or null. Leading flags are skipped; `--` ends the branch part (paths follow). */
export function checkoutInvocation(command: string): { target: string; creates: boolean } | null {
	const m = command.match(/\bgit\s+(?:-C\s+\S+\s+)?(?:checkout|switch)\b([^;|&\n]*)/);
	if (!m) return null;
	const all = m[1].trim().split(/\s+/).filter(Boolean);
	const tok = all.includes("--") ? all.slice(0, all.indexOf("--")) : all;
	const i = tok.findIndex((t) => /^(-[bBcC]|--create|--force-create|--orphan)$/.test(t));
	if (i >= 0) return tok[i + 1] ? { target: unquote(tok[i + 1]), creates: true } : null;
	// gh#332: `--track origin/team-test` creates local team-test from the remote one
	const t = tok.findIndex((x) => x === "-t" || x === "--track");
	if (t >= 0 && tok[t + 1] && !tok[t + 1].startsWith("-")) {
		const from = unquote(tok[t + 1]);
		return { target: from.includes("/") ? from.slice(from.indexOf("/") + 1) : from, creates: true };
	}
	const target = tok.find((t) => !t.startsWith("-"));
	return target ? { target: unquote(target), creates: false } : null;
}

/** The branch a `git branch <name>` creates, or null (listing, deleting, renaming, copying and the query flags only read
 *  or move what exists — a rename is still not new work). */
export function branchCreateInvocation(command: string): string | null {
	const m = command.match(/\bgit\s+(?:-C\s+\S+\s+)?branch\b([^;|&\n]*)/);
	if (!m) return null;
	const tok = m[1].trim().split(/\s+/).filter(Boolean);
	if (tok.some((t) => /^(-d|-D|--delete|-m|-M|--move|-c|-C|--copy|-l|--list|-a|--all|-r|--remotes|-v|-vv|--verbose|--contains|--no-contains|--merged|--no-merged|--points-at|--show-current|--edit-description|-u|--set-upstream-to(=.*)?|--unset-upstream|--format(=.*)?|--sort(=.*)?)$/.test(t))) return null;
	const name = tok.find((t) => !t.startsWith("-"));
	return name ? unquote(name) : null;
}

/** gh#232: a feature worktree holds its feature and nothing else. After `flow release` recorded the release, an
 *  agent cut a side branch in the same worktree, committed a redesign on it and merged it to production with no
 *  plan, check, review or Verified? — every gate is keyed to the feature branch, so none of them saw it. Judged
 *  per git segment that runs inside a feature worktree: new branches, commits or merges on any branch but the
 *  feature's own, and commits once its release is recorded, are refused. Null when the segment may run. */
export function worktreeWorkGuard(o: { subs: string[]; command: string; branch: string; home: { slug: string; branch: string; released: boolean; wt: string } }): string | null {
	const { subs, home } = o;
	const newFlow = `follow-up work is its own flow: flow start <new-slug> (--patch for a small fix) — it gets a worktree, plan, checks, review and Verified? of its own`;
	// `git branch <name>` only makes a ref: the worktree stays on its feature branch, and a commit or merge on any
	// other branch is refused below. A safety ref before a risky merge (`git branch backup/pre-rebase`) was refused
	// as a side branch, and the merge then ran with no backup. A branch the worktree switches to is still refused
	// where the checkout is judged (`checkout -b` / `switch -c`).
	const writes = subs.includes("commit") || subs.includes("merge") || subs.includes("cherry-pick") || subs.includes("revert");
	if (!writes) return null;
	if (o.branch && home.branch && o.branch !== home.branch)
		return `${home.wt} is ${home.slug}'s worktree (branch ${home.branch}), but it is on ${o.branch} — work committed here skips every gate of ${home.slug}; switch back (git switch ${home.branch}) — ${newFlow}`;
	if (home.released)
		return `${home.slug}'s release is recorded — its worktree takes no new commits (they would never ship through a gate); ${newFlow}. Release chores belong in the main checkout; flow finish closes ${home.slug}`;
	return null;
}

// ------------------------------------------------------- project safety rules

/** One flow-guard rule: `pattern` is a JS regex source (deny/confirm) or a repo-relative path (protect/forbid). */
export interface GuardRule {
	pattern: string;
	why: string;
}

export interface GuardRules {
	deny: GuardRule[];
	confirm: GuardRule[];
	protect: GuardRule[];
	forbid: GuardRule[];
}

/** Heads that execute their argument: inside these, quoted text is code, not prose. */
export const REEXEC_HEADS = new Set(["sh", "bash", "zsh", "dash", "ksh", "node", "nodejs", "python", "python2", "python3", "perl", "ruby", "php", "env", "xargs", "sudo", "time", "nice", "nohup", "watch"]);

/** The first command word of a segment (a leading ./ ignored). */
export const segHead = (seg: string): string => (seg.trim().split(/\s+/)[0] ?? "").replace(/^\.\//, "");

/** Quoted argument contents are what a command says, not what it does — collapse them to empty. */
export function maskQuoted(seg: string): string {
	return seg.replace(/"(?:[^"\\]|\\.)*"|'[^']*'/g, '""');
}

function quotesBalanced(command: string): boolean {
	let q: string | null = null;
	for (let i = 0; i < command.length; i++) {
		const c = command[i];
		if (c === "\\" && q !== "'") { i++; continue; }
		if (q === null) { if (c === '"' || c === "'") q = c; }
		else if (c === q) q = null;
	}
	return q === null;
}

/** A heredoc redirector at the end of a word: `<<EOF`, `<<'EOF'`, `<<-MSG`, `<<- 'SQL'`. `2>file` and `<<<`
 *  are not heredocs; neither is the shift in `$((1<<2))` — the lookbehind refuses a word character or `(` in
 *  front of the second `<`, and a word character or quote in front of the first. */
const HEREDOC_OP = /(?<![\w(<])<<(-)?(['"]?)([A-Za-z_][\w]*)\2\s*$/;

/** Blank the body of every heredoc, keeping the line count. A heredoc body is an argument's prose exactly
 *  like a quoted string — `git commit -F - <<'MSG' … flow approve … MSG` carries no invocation — but the
 *  body lines are unquoted, so the newline split read each of them as its own command and a commit message
 *  that started a line with `flow …` was refused as an invocation. A head that execs its argument is not
 *  masked: a heredoc fed to `sh`/`node`/`python` really executes, and prose-is-argument is a rule about
 *  data, not a licence to unsee code. Unterminated bodies are left alone (fail toward judging more).
 *  shortcut: a heredoc whose redirector sits on a continuation line takes the head of that line, so a
 *  re-exec head written on the line above keeps its body judged — again the safe direction. */
export function stripHeredocBodies(command: string): string[] {
	const lines = command.split("\n");
	const out = lines.slice();
	const skip = new Set<number>(); // redirector lines, so a nested opener inside a body is never parsed
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		if (skip.has(i) || line.trim() === "") {
			i++;
			continue;
		}
		const m = line.match(HEREDOC_OP);
		if (!m || REEXEC_HEADS.has(heredocHead(line))) {
			i++;
			continue;
		}
		const term = m[3];
		const tab = !!m[1];
		const stops: number[] = [];
		let j = i + 1;
		let terminated = false;
		while (j < lines.length) {
			const t = tab ? lines[j].trimStart() : lines[j];
			if (t === term) {
				terminated = true;
				break;
			}
			const inner = skip.has(j) ? null : lines[j].match(HEREDOC_OP);
			if (inner && !REEXEC_HEADS.has(heredocHead(lines[j]))) {
				// a nested heredoc: its body is data for the data — skip past its terminator unparsed
				const it = inner[3];
				let k = j + 1;
				for (; k < lines.length && lines[k] !== it; k++) skip.add(k);
				if (k < lines.length) {
					skip.add(k);
					j = k + 1;
					continue;
				}
			}
			stops.push(j);
			j++;
		}
		if (!terminated) {
			i++;
			continue; // an unterminated body is left for the guard to judge — masking less is the safe direction
		}
		for (const l of stops) out[l] = "";
		out[i] = line.replace(HEREDOC_OP, " ");
		skip.add(i);
		i = j + 1;
	}
	return out;
}

/** The head a heredoc redirector belongs to: the first word of its line, env-prefixes and a `dir/` path
 *  ignored (`/usr/bin/git commit -F - <<'MSG'`), so REEXEC_HEADS reads the verb and not the path. */
function heredocHead(line: string): string {
	return segHead(line.replace(/^(?:\w+=\S*\s+)+/, "")).replace(/\S*\/$/, "");
}

/** Split on shell separators — but only outside quotes. Text inside quotes is an argument's prose, not a
 * command: a gh --body that discusses a commit is one segment, not five. Unbalanced quoting keeps the plain
 * split, so a stray quote cannot be used to hide a real command. The same split the git guard uses, so
 * `cd … &&`, `;`, pipes and `&` each judge on their own. Heredoc bodies are stripped first (see
 * stripHeredocBodies) — a `git commit -F - <<'MSG'` message is an argument, not five commands. */
export function bashSegments(command: string): string[] {
	const src = stripHeredocBodies(command).join("\n");
	if (!quotesBalanced(src)) return src.split(/[\n;|&]+/).map((s) => s.trim()).filter(Boolean);
	const out: string[] = [];
	let cur = "";
	let q: string | null = null;
	for (let i = 0; i < src.length; i++) {
		const c = src[i];
		const esc = i > 0 && src[i - 1] === "\\" && q !== "'";
		if (!esc && (c === '"' || c === "'")) q = q === null ? c : q === c ? null : q;
		if (q === null && /[\n;|&]/.test(c)) {
			if (cur.trim()) out.push(cur.trim());
			cur = "";
			continue;
		}
		cur += c;
	}
	if (cur.trim()) out.push(cur.trim());
	return out;
}

/** Heads whose arguments are data, not commands: a `grep "git push origin main"` in a docs search must not trip a deny rule. */
const READ_ONLY_HEADS = new Set(["grep", "rg", "cat", "bat", "head", "tail", "less", "awk", "jq", "find", "fd", "ls", "tree", "wc", "sort", "uniq", "column", "cut", "diff", "cmp", "stat", "file", "du", "echo", "printf", "which", "man"]);
/** `sed` is deliberately absent — `sed -i` writes. */
/** Write-capable flags that make a READ_ONLY head a writer after all: `find -delete`, `find -exec`,
 *  `sort -o FILE`, `awk 'BEGIN{system(...)}'`. Over-flagging only means a rule gets evaluated. */
const WRITE_FLAG = /(?:^|\s)(?:-delete|-exec(dir)?\b|-o\s)|\bsystem\(/;
const READ_ONLY_GIT = new Set(["log", "show", "diff", "status", "blame", "cat-file", "ls-files", "rev-parse"]);
const GIT_INVOKED = /(^|[\s/;|&(])git\s+(\S+)/;

// project.md is re-parsed on every tool call; compiled rules are cached by source.
// Process-global on purpose, and safe only because compile() builds flag-less regexes: no /g and no /y
// means no lastIndex, so a shared RegExp carries nothing mutable between sessions. Add a stateful flag
// here and this cache becomes cross-session state — the one thing this package must never keep.
const regexCache = new Map<string, RegExp | null>();
function compile(source: string): RegExp | null {
	if (!regexCache.has(source)) {
		try {
			regexCache.set(source, new RegExp(source));
		} catch {
			regexCache.set(source, null); // unreachable through project.md (parse validates) — kept so a bad rule never throws in a hook
		}
	}
	return regexCache.get(source)!;
}

/** Why this bash segment must never run (deny), or needs an explicit operator OK (confirm).
 *  Segments are judged one at a time — rule regexes are written with a no-newline character class,
 *  so an `&&` chain cannot let one segment's text drag a rule across from the next. */
export function guardBash(command: string, g: GuardRules): { block: string | null; confirms: GuardRule[] } {
	const segs = bashSegments(command);
	const confirms: GuardRule[] = [];
	const skip = (seg: string): boolean => {
		if (/[<>]/.test(seg)) return false; // a redirect makes even a read-only head a write
		if (WRITE_FLAG.test(seg)) return false; // `find -delete`/`-exec`, `sort -o`, awk system() write behind a read-only head
		const head = seg.split(/\s+/)[0].replace(/^\.\//, "");
		if (READ_ONLY_HEADS.has(head)) return true;
		const gm = seg.match(GIT_INVOKED);
		return !!gm && READ_ONLY_GIT.has(gm[2]);
	};
	for (const seg of segs) {
		if (skip(seg)) continue;
		for (const r of g.deny) if (compile(r.pattern)?.test(seg)) return { block: `project rule: ${r.why || `denied pattern ${r.pattern}`}`, confirms };
		for (const r of g.confirm) if (compile(r.pattern)?.test(seg) && !confirms.includes(r)) confirms.push(r);
	}
	return { block: null, confirms };
}

/** realpath the deepest existing ancestor and walk back down, so a rule on a directory covers
 *  `docker/secrets/new-key` on a host where that directory does not exist yet. */
function realAbs(abs: string): string {
	const missing: string[] = [];
	let cur = abs;
	while (!existsSync(cur)) {
		missing.unshift(path.basename(cur));
		const parent = path.dirname(cur);
		if (parent === cur) break;
		cur = parent;
	}
	let real = realpathSync(cur);
	for (const seg of missing) real = path.join(real, seg);
	return real;
}

/** A protect/forbid pattern whose last segment globs (`docker/.env*`) is a sibling set: the files in that
 *  directory whose basename matches. A secret's backup beside it is the same secret, and a prefix rule
 *  cannot say that — `docker/.env*` as a path names one file literally called `.env*` and guards nothing.
 *  Anywhere else in the pattern a glob is not supported (see the parse warning in projectmd.ts). */
function globSegment(pattern: string): { dir: string; re: RegExp } | null {
	const base = path.basename(pattern);
	if (!/[*?]/.test(base)) return null;
	const re = base
		.replace(/[.+^${}()|[\]\\]/g, "\\$&")
		.replace(/\*/g, ".*")
		.replace(/\?/g, ".");
	return { dir: path.dirname(pattern), re: new RegExp(`^${re}$`) };
}

/** Protect/forbid verdict for an edit/write target: a rule on a directory covers its subtree, and
 *  comparing realpaths means `../` cannot reach out of the root. */
export function guardPath(abs: string, root: string, g: GuardRules): { block: string | null; confirm: string | null } {
	const real = realAbs(path.resolve(abs)); // resolve collapses lexical `..` so an escape cannot dodge the rule
	const hit = (rule: GuardRule): boolean => {
		const glob = globSegment(rule.pattern);
		if (glob) {
			// the directory is realpath'd the same way, so a symlinked or `..`-reached dir cannot dodge the rule
			return path.dirname(real) === realAbs(path.resolve(root, glob.dir)) && glob.re.test(path.basename(real));
		}
		const target = realAbs(path.resolve(root, rule.pattern));
		return real === target || real.startsWith(target + path.sep);
	};
	const forbid = g.forbid.find(hit);
	if (forbid) return { block: `project rule: ${forbid.why || `forbidden path ${forbid.pattern}`}`, confirm: null };
	const protect = g.protect.find(hit);
	return { block: null, confirm: protect ? protect.why || `protected path ${protect.pattern}` : null };
}

export interface FeatureRef {
	state: FlowState;
	worktreeAbs: string | null;
}

const within = (abs: string, dir: string | null) => !!dir && (abs === dir || abs.startsWith(dir + path.sep));

/**
 * A throwaway outside the repository, which is not a repo write at all: a mechanical multi-file rewrite
 * needs somewhere to keep a scratch script, and refusing `/tmp/split_skill.py` only taught agents to park
 * junk inside the checkout. Both sides are realpath'd, so a symlink in the temp dir cannot reach back into
 * the guarded checkout, and `repoRoot` keeps a repository that merely lives under the temp dir (every
 * smoke-test repo) under the normal stage rules.
 */
/** The main checkout a linked worktree shares its history with, from git's answer for the common dir
 *  (`<main>/.git`), or null when there is nothing to remap: git did not answer, or cwd already is that
 *  checkout (a plain clone answers its own dir). */
export function mainCheckoutRoot(cwd: string, commonDir: string | null): string | null {
	if (!commonDir) return null;
	const main = path.resolve(path.dirname(path.resolve(cwd, commonDir)));
	return main === path.resolve(cwd) ? null : main;
}

/** A bound feature's scratch dir: every process the flow runs for it gets this as TMPDIR, so throwaways
 *  and test fixtures land inside `.dev-flow/<slug>/` and `flow finish` removes them with the feature. */
export function featureTmpDir(dfDir: string, slug: string): string {
	return path.join(dfDir, slug, "tmp");
}

/** gh#243: the per-flow scratch dir is a TMPDIR every tool writes into, and tooling that never removes its
 *  `mktemp` dirs left ~1,000 of them after one flow. Which entries a gate may sweep: names shaped like mktemp
 *  output (`tmp.XXXXXX`, `<prefix>.XXXXXX`, `<prefix>-XXXXXX` — a 6+ char random tail with a digit or mixed
 *  case) untouched for `maxAgeMs`. A name the project chose (a dev server's cache dir) never matches, and
 *  anything recent may still be in use. */
export function staleScratch(entries: { name: string; mtimeMs: number }[], now: number, maxAgeMs = 3_600_000): string[] {
	const tail = /^(?:tmp|[\w-]+?)[.-]([A-Za-z0-9]{6,})$/;
	const randomish = (t: string) => /\d/.test(t) || (/[a-z]/.test(t) && /[A-Z]/.test(t));
	return entries.filter((e) => { const m = tail.exec(e.name); return !!m && randomish(m[1]) && now - e.mtimeMs > maxAgeMs; }).map((e) => e.name);
}

/** The env every process of a bound feature gets: TMPDIR in the feature's scratch dir, and that dir as a
 *  git ceiling. The scratch dir sits inside the repo, so without the ceiling git walks up out of a
 *  test's mkdtemp fixture and answers with the enclosing checkout — a suite asserting "no repo here"
 *  goes red only under dev-flow (lettuce rail-ui-fixes: a build-info test failed every gate run).
 *  Commands run from the worktree or the main checkout never climb through the scratch dir, so they
 *  are untouched. An inherited ceiling list is kept. */
export function featureTmpEnv(dir: string, inherited = process.env.GIT_CEILING_DIRECTORIES): Record<string, string> {
	return { TMPDIR: dir, GIT_CEILING_DIRECTORIES: inherited ? `${dir}${path.delimiter}${inherited}` : dir };
}

/** The agent's shell command with the feature env (featureTmpEnv) exported (newline-prefixed, the
 *  shape pi's own commandPrefix uses — the command itself stays byte-for-byte what the guards judged). */
export function withTmpDir(command: string, dir: string): string {
	return `export TMPDIR=${sq(dir)} GIT_CEILING_DIRECTORIES=${sq(dir)}\${GIT_CEILING_DIRECTORIES:+:\$GIT_CEILING_DIRECTORIES}\n${command}`;
}

export function inScratchDir(abs: string, repoRoot?: string | null): boolean {
	const real = realAbs(abs);
	if (repoRoot) {
		const root = realAbs(path.resolve(repoRoot));
		if (real === root || real.startsWith(root + path.sep)) return false;
	}
	const tmp = realAbs(path.resolve(os.tmpdir()));
	return real === tmp || real.startsWith(tmp + path.sep);
}

/** A shell command that kills processes by a pattern matched against whole command lines (`pkill -f`, `pgrep -f …
 *  | xargs kill`, `kill $(pgrep -f …)`). The pattern sits in this very `bash -c` command line too, so the shell
 *  matches it and kills itself: exit 143, the rest of the command never ran (17 times Dec 15–18, mostly while
 *  restarting a review instance, which then stayed down). */
export function selfKillPattern(command: string): boolean {
	if (/\bpkill\b[^;|&\n]*\s-[a-zA-Z]*f\b/.test(command)) return true;
	if (/\bpgrep\b[^;|&\n]*\s-[a-zA-Z]*f\b/.test(command) && /\bkill\b/.test(command.replace(/\bpkill\b/g, ""))) return true;
	return /\bkillall\b[^;|&\n]*\s-[a-zA-Z]*r\b/.test(command);
}

/** Appended to a bash result that died with 143 after a pattern kill (selfKillPattern). */
export const SELF_KILL_NOTE = "[dev-flow] exit 143: this shell killed itself — pkill -f / pgrep -f matched its own bash -c command line (the pattern is in it), so nothing after the kill ran. Stop a process by its port (fuser -k <port>/tcp) or by a pid you saved when you started it (echo $! > <pidfile>; kill \"$(cat <pidfile>)\"), then run the rest again.";

/** The feature a flow_stage worker works for: the one whose worktree holds the worker's cwd (a worker is spawned
 *  there, and never binds). Its writes are then judged as that feature's: the brief names `.dev-flow/<slug>/tmp/`
 *  as scratch and the skill says to tick `plan/tasks.md`, and twelve worker writes (Dec 15–18) were refused there
 *  as an unbound session's. Null when the cwd is in no feature's worktree. */
export function workerHomeSlug(cwd: string, features: FeatureRef[]): string | null {
	const at = realAbs(cwd);
	return features.find((f) => within(at, f.worktreeAbs ? realAbs(f.worktreeAbs) : null))?.state.slug ?? null;
}

/**
 * Write guard with per-path attribution: writes inside a worktree are judged by that
 * worktree's own feature; main-checkout writes are judged by the session's bound feature
 * (release+ may touch it; plan/implement may not); with no binding and unfinished features
 * the session must bind first (`flow use`). Flow-by-default: a session with no flow may not
 * touch the checkout at all — a bound feature is the only way in.
 * Returns a reason or null (allowed).
 */
export function writeGuard(o: { abs: string; dfDir: string; features: FeatureRef[]; boundSlug: string | null; repoRoot?: string | null; ignored?: boolean }): string | null {
	// Judge where the bytes land, not where the path pretends: a symlink inside the worktree pointing
	// out of it is the same write as the target path (realAbs walks the deepest existing ancestor, so
	// a brand-new file under a real directory resolves right, and a never-existing one is stable).
	const abs = realAbs(o.abs);
	const dfDir = realAbs(o.dfDir);
	if (abs === path.join(dfDir, "project.md")) return "project.md is the operator playbook — change it with flow init --write (setup) or inside a docs/patch flow's worktree";
	if (abs.endsWith("state.json") && abs.includes(dfDir + path.sep)) return "state.json is dev-flow-owned — advance stages with the flow tool only";
	if (abs.endsWith("claim.json") && abs.includes(dfDir + path.sep)) return "claim.json is dev-flow-owned — the live-session lock is not an edit target; take a feature over with flow use <slug>";
	// Owner attribution BEFORE the .dev-flow allow: with the default worktreeDir inside .dev-flow,
	// a worktree must still be judged by its owning feature's stage, not treated as free plan space.
	const owner = o.features.find((f) => within(abs, f.worktreeAbs ? realAbs(f.worktreeAbs) : null));
	if (owner) {
		if (owner.state.stage === "plan") return `feature ${owner.state.slug} is in plan — code is read-only until its plan is approved`;
		// the playbook copy inside a worktree: only operator-granted lightweight modes may change it
		if (path.basename(abs) === "project.md" && abs.includes(path.join(".dev-flow", "project.md")) && !owner.state.docs && !owner.state.patch)
			return `project.md changes belong to a docs or patch flow — ${owner.state.slug} is a normal feature (flow start <slug> --docs)`;
		return null; // implement/pre-release/release: own worktree is the working area
	}
	// Scratch outside the checkout is not a repo write: every stage (and an unbound session) may use it. It
	// sits after the dev-flow-owned refusals and after owner attribution, so no path shape — a symlink, or a
	// worktreeDir an operator parked in the temp dir — reaches those rules through the temp dir.
	if (inScratchDir(abs, o.repoRoot)) return null;
	const bound = o.boundSlug ? o.features.find((f) => f.state.slug === o.boundSlug) : undefined;
	// A plan-stage session may only write its own feature directory: otherwise one session edits another
	// feature's plan and that feature's approval gate then rubber-stamps text it never wrote.
	if (bound?.state.stage === "plan" && !within(abs, path.join(dfDir, bound.state.slug)))
		return `bound feature ${bound.state.slug} is in plan — write only inside its own .dev-flow/${bound.state.slug}/`;
	if (within(abs, dfDir)) {
		// `.dev-flow/` is not a free write area: it gitignores everything, so the blanket allow let an unbound
		// session drop arbitrary files there (.dev-flow/COMMUNICATION-PLAN.md was one) — a folder whose whole
		// point is flow state must not double as an untracked scratch dir. Only the two advisory files the
		// agent owns stay writable with no binding; project.md is refused above, state/claim.json too.
		if (DF_ADVISORY_FILES.has(path.relative(dfDir, abs))) return null;
		if (!bound) return `.dev-flow/ holds flow state — an unbound session may write only its advisory files there (.dev-flow/reflections.md, .dev-flow/roadmap.md); bind with flow start <slug> or flow use <slug>, and a throwaway script goes outside the repo (under $TMPDIR)`;
		// another feature's directory, or a hand-made one shaped like a feature (`<x>/plan/…`): a plan dir
		// with no state.json is a ghost no gate can pick up — `flow start` refuses the existing dir, `flow use`
		// finds no state, doctor offers to delete it. A spin-off feature is parked in the roadmap instead.
		const [top, second] = path.relative(dfDir, abs).split(path.sep);
		if (top !== bound.state.slug && (second === "plan" || o.features.some((f) => f.state.slug === top)))
			return `.dev-flow/${top}/ is not this session's feature (${bound.state.slug}) — never create a feature dir by hand: park a new feature with flow roadmap add "<title>" --slug=${top} --brief=<notes> (the brief seeds its plan), and flow start ${top} once ${bound.state.slug} ships`;
		return null;
	}
	if (bound) {
		if (bound.state.stage === "implement" || bound.state.stage === "pre-release")
			return `bound feature ${o.boundSlug} is at ${bound.state.stage} — edit its worktree (${bound.state.worktree}), not the main checkout; a throwaway script goes in $TMPDIR (.dev-flow/${o.boundSlug}/tmp/, removed at finish)`;
		return null; // release: release chores may touch the main checkout
	}
	// a path git ignores can never reach a commit nor dirty the checkout finish proves clean: a per-machine
	// file (local secrets, editor state) is not source, and refusing it only sent agents around the guard
	// through bash (gh#175). The caller asks git; tracked and untracked-unignored paths stay refused.
	if (o.ignored) return null;
	const ignoreHint = " — a per-machine file that must never be committed: add its path to .git/info/exclude first (a git-ignored path is writable without a flow)";
	if (!o.features.length) return `no active flow — every request goes through flow: flow start <slug> for new work, flow use <slug> for an unfinished feature${ignoreHint}`;
	return `unfinished features: ${o.features.map((f) => f.state.slug).join(", ")} — bind this session with flow use <slug> (or pass an explicit slug to gates)${ignoreHint}`;
}

/** Prefix feature branches match: branchPattern up to `{slug}` — used to keep feature branches out of the main checkout. */
export function featureBranchPrefix(cfg: Config): string {
	return cfg.branchPattern.split("{")[0];
}

/** Content of .dev-flow/<slug>/claim.json: which session is working the feature. */
export interface SessionClaim {
	key: string;
	pid: number;
	at: string;
}

/** Whether a process is running (kill 0 only probes existence; EPERM means it exists, foreign-owned). */
export function pidAlive(pid: number): boolean {
	// a corrupt value is dead, never probed: process.kill coerces "123" to pid 123, which may be a live process
	if (!Number.isInteger(pid) || pid <= 0) return false;
	try {
		process.kill(pid, 0);
		return true;
	} catch (e) {
		return (e as NodeJS.ErrnoException).code === "EPERM";
	}
}

/** True only when another live session holds the claim — its feature can only be taken by an explicit `flow use`, never quietly. */
export function claimBlocks(claim: SessionClaim | null, myKey: string, alive: (pid: number) => boolean = pidAlive): boolean {
	return !!claim && claim.key !== myKey && alive(claim.pid);
}

/** Footer glyph per stage: the footer has no room for stage words and no legend of its own (README:Status bar is the legend). */
export const STAGE_EMOJI: Record<Stage, string> = { plan: "📝", implement: "🔨", "pre-release": "🔍", release: "🚀" };

/** The glyph of a released flow that still owes `flow finish`: the release is out, the worktree, branch and
 *  .dev-flow/<slug>/ are not gone yet — never to be read as 🚀 (still publishing) nor as done (no row at all). */
export const FINISH_OWED_EMOJI = "🏁";

/** Released (approvals.release recorded) and not finished: the flow is waiting on `flow finish` and nothing else.
 *  An aborted record is not one — it is parked on the operator, not on a finish. */
export const finishOwed = (state: FlowState): boolean => state.stage === "release" && !!state.approvals?.release && !state.aborted;

/** The footer/panel/status glyph of a flow: its stage's, except a released flow owing finish shows 🏁. */
export const stageGlyph = (state: FlowState): string => (state.aborted ? "⏸️" : finishOwed(state) ? FINISH_OWED_EMOJI : STAGE_EMOJI[state.stage]);

/** The stage word for people: `finish owed` for a released flow owing finish, the stage itself otherwise. */
export const stageWord = (state: FlowState): string => (state.aborted ? `aborted (at ${state.stage})` : finishOwed(state) ? "finish owed" : state.stage);

/** Days without a state change before the doctor calls an unreleased flow idle. */
export const IDLE_FLOW_DAYS = 14;

/** The doctor's word on flows left hanging: every released flow that never finished (its age from the recorded
 *  release), and every other unfinished, non-aborted flow whose state has not changed in IDLE_FLOW_DAYS days
 *  (`changedMs`: state.json's mtime). Pure — the caller stats the files. */
export function hangingFlowFindings(flows: { state: FlowState; changedMs: number }[], nowMs: number): string[] {
	const days = (ms: number) => Math.max(0, Math.floor((nowMs - ms) / 86_400_000));
	const out: string[] = [];
	for (const { state, changedMs } of flows) {
		if (finishOwed(state)) {
			const at = Date.parse(state.approvals.release);
			const age = Number.isNaN(at) ? "" : ` ${days(at)}d ago`;
			out.push(`${FINISH_OWED_EMOJI} ${state.slug} released${age} but never finished${state.finishStopped ? ` (finish stopped: ${state.finishStopped.reason})` : ""} — its worktree, branch and .dev-flow/${state.slug}/ remain: flow use ${state.slug}; flow finish`);
		} else if (!state.aborted && days(changedMs) >= IDLE_FLOW_DAYS)
			out.push(`${state.slug} (${state.stage}) idle ${days(changedMs)}d — no state change since; resume it (flow use ${state.slug}) or drop it (flow abort)`);
	}
	return out;
}

/** Mode markers in footer order: ⚡ patch / 📚 docs, 🎱 yolo, 💬 unanswered checkpoint. */
function modeMarkers(state: FlowState): string[] {
	// 💬 is the legend's "operator, your turn" (docs/playbook.md stage lines): a bound flow whose checkpoint
	// is unanswered is parked on the operator, and the footer is the only thing they see.
	return [state.patch ? "⚡" : state.docs ? "📚" : "", state.yolo ? "🎱" : "", state.pendingAsk ? "💬" : ""].filter(Boolean);
}

/** A flow's own trouble flag: a failing check, or a finish that stopped partway (finishStopped). */
const flowFailed = (state: FlowState): boolean => Object.values(state.checks).some((c) => !c.ok) || (finishOwed(state) && !!state.finishStopped);

export function statusCompact(state: FlowState): { text: string; failed: boolean } {
	return { text: [stageGlyph(state), state.slug, ...modeMarkers(state)].join(" "), failed: flowFailed(state) };
}

/** How many of the unbound count only owe a finish — the footer adds ` · 🏁 N`, so "N flows open" never
 *  hides released work that is one `flow finish` from gone. */
const owedCount = (states: FlowState[] | undefined): number => (states ?? []).filter(finishOwed).length;

/** Footer decision for any session in an initiated repo: a bound feature renders as statusCompact, its ⚠️
 *  from its own failing checks (or a stopped finish) only; an unbound session shows the count of unfinished
 *  features — never a slug, so a fresh session is never shown (or made to feel bound to) a feature it did not
 *  take with flow use — plus ` · 🏁 N` for the ones that only owe a finish, and `💬 no flows` when nothing is
 *  in flight: dev-flow initiated means a footer always present. 💬 is the legend's "operator, your turn": an
 *  unbound session is parked on the operator by definition (an answer to start, or nothing to do until they
 *  say), so the pre-flow glyph is the honest one there too. */
export function statusFor(bound: FlowState | null, openCount: number, states?: FlowState[]): { text: string } {
	if (bound) {
		const { text, failed } = statusCompact(bound);
		return { text: failed ? `${text} ⚠️` : text };
	}
	if (openCount < 1) return { text: "💬 no flows" };
	return { text: `💬 ${openCount} flow${openCount === 1 ? "" : "s"} open${owedCount(states) ? ` · ${FINISH_OWED_EMOJI} ${owedCount(states)}` : ""}` };
}

/** The pi-web footer chip's label: pi-web chips are a fixed ~108px and ellipsize anything longer, so the
 *  unbound count drops the word "flows" (`💬 2 open`, `💬 2 open 🏁1`; the panel spells the flows out), and a
 *  bound flow packs every glyph up front with no spaces — stage, markers, ⚠️ — then the slug (`🔨⚡⚠️my-feature`):
 *  the state survives the ellipsis, only the slug's tail clips (the hover tooltip shows it whole). */
export function chipLabel(bound: FlowState | null, openCount: number, states?: FlowState[]): string {
	if (bound) return `${stageGlyph(bound)}${modeMarkers(bound).join("")}${flowFailed(bound) ? "⚠️" : ""}${bound.slug}`;
	if (openCount < 1) return statusFor(bound, openCount).text;
	return `💬 ${openCount} open${owedCount(states) ? ` ${FINISH_OWED_EMOJI}${owedCount(states)}` : ""}`;
}

/** The pi-web footer chip's panel lines: the chip's label already is this session's footer (the bound
 *  flow, or the open count), so the panel lists only the OTHER unfinished flows, one lean line each —
 *  glyph + markers ride on statusCompact so panel and footer never drift in vocabulary — plus the
 *  spelled-out stage word and the `⚠️` on failing checks. A bound session alone in the repo gets one
 *  "no other flows open" line (the chip still expands, never looks dead); unbound with nothing open
 *  gets no lines (a plain `💬 no flows` chip). `flow status` stays the detailed surface. */
export function widgetLines(bound: FlowState | null, states: FlowState[]): string[] {
	const others = states.filter((st) => st.slug !== bound?.slug);
	if (bound && !others.length) return ["no other flows open"];
	return others.map((st) => {
		const { text, failed } = statusCompact(st);
		return `${text} · ${stageWord(st)}${failed ? " ⚠️" : ""}`;
	});
}

/** `- [ ]` checklist items of a markdown document (reflections.md and roadmap.md share the format). */
export function openChecklistItems(text: string): string[] {
	return text.split("\n").map((l) => l.trim()).filter((l) => l.startsWith("- [ ] "));
}

/** Checked-off (`- [x]`) items — what `flow reflect tidy` and `flow roadmap tidy` drop. */
export const doneItemCount = (text: string) => text.split("\n").filter(isDoneItem).length;

/** Drop the closed (`- [x]`) reflection items: the preamble and the open lines stay verbatim
 *  (a line filter — no re-bucketing like appendReflection's rewrite), and a `## section` heading
 *  left with no open items under it goes with its items. */
export function reflectionsTidy(text: string): string {
	const bucket = (l: string) => (REFLECT_HEADING.test(l) ? REFLECT_HEADING.exec(l)![1].toLowerCase() : "unfiled");
	const lines = text.split("\n");
	// pass 1: open items per heading decides which sections survive; items above every heading are legacy flat lines with no heading to drop
	let section: string | null = null;
	const openUnder = new Map<string, number>();
	for (const raw of lines) {
		const l = raw.trim();
		if (ANY_HEADING.test(l)) section = bucket(l);
		else if (section && isOpenItem(l)) openUnder.set(section, (openUnder.get(section) ?? 0) + 1);
	}
	// pass 2: closed items never survive; an emptied heading never survives
	const out: string[] = [];
	section = null;
	for (const raw of lines) {
		const l = raw.trim();
		if (ANY_HEADING.test(l)) {
			section = bucket(l);
			if ((openUnder.get(section) ?? 0) > 0) out.push(raw);
			continue;
		}
		if (isDoneItem(raw)) continue;
		out.push(raw);
	}
	return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** Shared wording for every surface that notices closed items piling up, so all hints read alike. */
export const reflectionsTidyHint = (closed: number) => `↻ ${closed} closed reflection(s) — flow reflect tidy moves them to the archive`;

/** The note text of an item, without the checkbox and without the trailing ` — <attribution>`: what
 *  two reflects are compared on, so the same note at another date is still the same note.
 *  shortcut: split on the last em dash — matches what the tool writes; a hand-written item ending in
 *  an em-dash clause compares wider than intended. */
const reflectionBody = (l: string) => l.trim().replace(/^-\s*\[[ xX]\]\s*/, "").replace(REFLECT_ID, "").replace(/\s*—.*$/, "").trim();

/** One reflections.md item line — with no flow bound the slug is left out; `— - <date>` read as a broken slug.
 *  The evidence the reflect worker named (a transcript file:line) rides on the row, so whoever fixes it can
 *  re-check the claim instead of writing a rule from a paraphrase (a fold flow's review failed on exactly that). */
export function reflectionLine(note: string, slug: string | null, date: string, evidence = ""): string {
	return `- [ ] ${note.trim()} — ${slug ? `${slug} ` : ""}${date}${evidence.trim() ? ` · evidence: ${evidence.trim()}` : ""}`;
}

/** A row's stable id (`[r42]` after the checkbox): assigned once, never reused — `tidy` archives closed rows with
 *  theirs — so a number read off one list names the same row after any tidy, move or parallel session (gh#263,
 *  where positional numbers shifted under a batch and closed seven wrong rows). */
const REFLECT_ID = /^\[r(\d+)\]\s*/;
const ROW_HEAD = /^(\s*-\s*\[[ xX]\]\s*)/;
export function rowId(line: string): number | null {
	const m = REFLECT_ID.exec(line.trim().replace(ROW_HEAD, ""));
	return m ? Number(m[1]) : null;
}
const maxRowId = (text: string): number => Math.max(0, ...text.split("\n").map((l) => (isOpenItem(l) || isDoneItem(l) ? (rowId(l) ?? 0) : 0)));

/** Give every checklist row without an id the next free one (counted over the archive too, so an id is never
 *  reused). Idempotent; unchanged text comes back as is. */
export function ensureReflectIds(text: string, archive = ""): string {
	let next = Math.max(maxRowId(text), maxRowId(archive));
	let changed = false;
	const out = text.split("\n").map((l) => {
		if ((!isOpenItem(l) && !isDoneItem(l)) || rowId(l) !== null) return l;
		changed = true;
		return l.replace(ROW_HEAD, `$1[r${++next}] `);
	});
	return changed ? out.join("\n") : text;
}

/** Parse `r42`, `42`, `r3,r7` into ids; NaN marks a token that is not one. */
export const parseRowIds = (arg: string): number[] => [...new Set(String(arg ?? "").split(",").map((p) => p.trim()).filter(Boolean).map((p) => (/^r?\d+$/i.test(p) ? Number(p.replace(/^r/i, "")) : Number.NaN)))];

/** Older recurrences folded into a count: ` · seen <n>× earlier (first <stamp>)`. */
const SEEN_FOLDED = / · seen (\d+)× earlier \(first ([^)]*)\)/;
/** The newest recurrences a row keeps word for word; older ones fold into the count. */
const SEEN_KEEP = 2;
/** A recurrence's evidence is clipped to this: the row is a pointer to the transcript, not a copy of it. */
const SEEN_NOTE_MAX = 300;

/** How many times a row was reported: the filing, the folded count, plus each `· seen again` still written out. */
export const rowOccurrences = (line: string): number => 1 + Number(SEEN_FOLDED.exec(line)?.[1] ?? 0) + (line.match(/ · seen again /g)?.length ?? 0);

/** A recurrence: append ` · seen again <stamp>[: evidence]` to open row `id` — the count, not a new row, ranks it.
 *  Only the newest SEEN_KEEP notes stay written out, each clipped; older ones fold into ` · seen <n>× earlier
 *  (first <stamp>)`. Appending forever made single rows 8 KB (lettuce's queue reached 142 KB), and every
 *  reflect worker reads the whole queue. null when no open row has that id. */
export function reflectSame(text: string, id: number, stamp: string, evidence = ""): string | null {
	const row = reflectRow(text, id);
	if (!row?.open) return null;
	const lines = text.split("\n");
	const [headRaw, ...notes] = lines[row.index].trimEnd().split(" · seen again ");
	const ev = evidence.trim();
	notes.push(`${stamp}${ev ? `: ${ev.length > SEEN_NOTE_MAX ? `${ev.slice(0, SEEN_NOTE_MAX).trimEnd()}…` : ev}` : ""}`);
	const folded = SEEN_FOLDED.exec(headRaw);
	let head = headRaw.replace(SEEN_FOLDED, "");
	let n = Number(folded?.[1] ?? 0);
	let first = folded?.[2];
	if (notes.length > SEEN_KEEP) {
		const old = notes.splice(0, notes.length - SEEN_KEEP);
		first ??= old[0].split(":")[0].trim();
		n += old.length;
	}
	if (n) head += ` · seen ${n}× earlier (first ${first})`;
	lines[row.index] = [head, ...notes].join(" · seen again ");
	return lines.join("\n");
}

/** Reopen closed row `id` in place: ` — fixed: X` becomes ` · reopened <stamp>: <why> (was fixed: X)`, so the
 *  history stays on the row. null when no closed row has that id here. */
export function reflectReopen(text: string, id: number, stamp: string, why: string): string | null {
	const row = reflectRow(text, id);
	if (!row || row.open) return null;
	const lines = text.split("\n");
	const l = lines[row.index].replace(/^(\s*)-\s*\[[xX]\]\s*/, "$1- [ ] ");
	const at = l.lastIndexOf(" — fixed: ");
	const was = at >= 0 ? l.slice(at + " — fixed: ".length) : "";
	lines[row.index] = `${at >= 0 ? l.slice(0, at) : l.trimEnd()} · reopened ${stamp}${why.trim() ? `: ${why.trim()}` : ""}${was ? ` (was fixed: ${was})` : ""}`;
	return lines.join("\n");
}

/** What ties rows together for a fix plan: the files and code names a note mentions. */
function rowTokens(body: string): Set<string> {
	const out = new Set<string>();
	for (const m of body.matchAll(/`([^`]{3,60})`/g)) out.add(m[1].toLowerCase().replace(/[()]+$/, ""));
	for (const m of body.matchAll(/\b[\w.-]*[\w-]\/[\w./-]*\w|\b[\w-][\w.-]*\.(?:ts|tsx|js|mjs|cjs|md|sh|yml|yaml|json|toml|rs|py)\b/g)) out.add(m[0].toLowerCase());
	return out;
}

export interface FixGroup { section: string; ids: number[]; hits: number; topic: string; bodies: string[] }

/** "33 code items → a patch flow" left the grouping to the agent. Rows of a section that share a
 *  file or code name (one no more than half the section shares) form a group — one flow each, ranked by how often
 *  their rows were hit. Playbook rows are one group: a single docs flow takes them all. */
export function reflectFixPlan(items: readonly ReflectItem[]): { groups: FixGroup[]; singles: FixGroup[] } {
	const groups: FixGroup[] = [];
	const singles: FixGroup[] = [];
	const slugPart = (t: string) => (t.split("/").filter(Boolean).pop() ?? t).replace(/\.[a-z]+$/i, "").replace(/[^a-z0-9]+/gi, "-").replace(/^-|-$/g, "").toLowerCase().slice(0, 24) || "misc";
	const docs = items.filter((i) => i.section === "playbook" || i.section === "unfiled");
	if (docs.length) groups.push({ section: "playbook", ids: docs.map((i) => i.n), hits: docs.reduce((n, i) => n + (i.hits ?? 1), 0), topic: "playbook", bodies: docs.map((i) => i.body) });
	const code = items.filter((i) => i.section === "code");
	const toks = code.map((i) => rowTokens(i.body));
	const df = new Map<string, number>();
	for (const t of toks) for (const k of t) df.set(k, (df.get(k) ?? 0) + 1);
	const parent = code.map((_, i) => i);
	const find = (i: number): number => (parent[i] === i ? i : (parent[i] = find(parent[i])));
	const owner = new Map<string, number>();
	toks.forEach((t, i) => {
		for (const k of t) {
			const n = df.get(k) ?? 0;
			if (n < 2 || n > Math.max(2, code.length / 2)) continue;
			const o = owner.get(k);
			if (o === undefined) owner.set(k, i);
			else parent[find(i)] = find(o);
		}
	});
	const byRoot = new Map<number, number[]>();
	code.forEach((_, i) => byRoot.set(find(i), [...(byRoot.get(find(i)) ?? []), i]));
	for (const members of byRoot.values()) {
		const shared = new Map<string, number>();
		for (const i of members) for (const k of toks[i]) if ((df.get(k) ?? 0) >= 2) shared.set(k, (shared.get(k) ?? 0) + 1);
		const topic = [...shared].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0]?.[0] ?? "";
		const g: FixGroup = { section: "code", ids: members.map((i) => code[i].n), hits: members.reduce((n, i) => n + (code[i].hits ?? 1), 0), topic: slugPart(topic || code[members[0]].body.split(/\s+/).slice(0, 3).join("-")), bodies: members.map((i) => code[i].body) };
		(members.length > 1 ? groups : singles).push(g);
	}
	groups.sort((a, b) => (a.section === "playbook" ? -1 : b.section === "playbook" ? 1 : b.hits - a.hits || b.ids.length - a.ids.length));
	singles.sort((a, b) => b.hits - a.hits);
	return { groups, singles };
}

/** The closed rows of a ledger with the section each sits under — what `tidy` moves to the archive. */
export function closedRowsBySection(text: string): { section: string; line: string }[] {
	const out: { section: string; line: string }[] = [];
	let section = "unfiled";
	for (const raw of text.split("\n")) {
		const l = raw.trim();
		if (ANY_HEADING.test(l)) { section = REFLECT_HEADING.exec(l)?.[1].toLowerCase() ?? "unfiled"; continue; }
		if (isDoneItem(l)) out.push({ section, line: l });
	}
	return out;
}

/** Archive text with closed rows appended under their headings (`## section` blocks, appended per tidy). */
export function archiveAppend(archive: string, rows: { section: string; line: string }[], stamp: string): string {
	if (!rows.length) return archive;
	const head = archive.trim() ? archive.trimEnd() : "# dev-flow reflections archive\n\n<!-- Closed reflections, moved here by flow reflect tidy. Ids are never reused; flow reflect reopen <id> brings one back. -->";
	const bySection = new Map<string, string[]>();
	for (const r of rows) bySection.set(r.section, [...(bySection.get(r.section) ?? []), r.line]);
	return `${head}\n\n<!-- tidy ${stamp} -->\n${[...bySection].map(([s, ls]) => `## ${s}\n\n${ls.join("\n")}`).join("\n\n")}\n`;
}

/** Remove closed row `id` from archive text — the row comes back through reopen. */
export function archiveTake(archive: string, id: number): { archive: string; row: { section: string; line: string } } | null {
	const lines = archive.split("\n");
	let section = "unfiled";
	for (let i = 0; i < lines.length; i++) {
		const l = lines[i].trim();
		if (ANY_HEADING.test(l)) { section = REFLECT_HEADING.exec(l)?.[1].toLowerCase() ?? "unfiled"; continue; }
		if (isDoneItem(l) && rowId(l) === id) {
			lines.splice(i, 1);
			return { archive: lines.join("\n"), row: { section, line: l } };
		}
	}
	return null;
}

export const REFLECT_HEADER =
	"# dev-flow reflections\n\n<!-- This project's queue, filed by the agent; the operator decides. ## playbook = fix in project.md (docs flow), ## code = fix in code (patch flow). dev-flow plugin feedback never lands here — it is filed as a GitHub issue upstream. Check off when handled. -->\n";

/** The sections a note can be written to, in document order: `playbook` — the fix lives only in
 *  project.md (docs flow); `code` — the fix touches project code, maybe the playbook too (patch flow).
 *  Plugin feedback has no section: it is filed as an upstream GitHub issue, never kept locally. */
export const REFLECT_SECTIONS = ["playbook", "code"] as const;
export type ReflectSection = (typeof REFLECT_SECTIONS)[number];
/** `## plugin` from before plugin notes went upstream: still read (and flagged), never written to. */
const LEGACY_SECTIONS = ["plugin"] as const;
type KnownSection = ReflectSection | (typeof LEGACY_SECTIONS)[number];
const KNOWN_SECTIONS: readonly KnownSection[] = [...REFLECT_SECTIONS, ...LEGACY_SECTIONS];

/** One matcher for the section headings: the writer, the tidy and the reader share it, so a heading
 *  one of them accepts cannot be invisible to another. */
const REFLECT_HEADING = new RegExp(`^##\\s*(${KNOWN_SECTIONS.join("|")})\\s*$`, "i");
/** Any `## …` line claims the items under it — one that names no section leaves them unfiled, so the
 *  reader (and doctor) can say so instead of inheriting whichever heading came before. */
const ANY_HEADING = /^##/;

/** An open reflections.md item together with the section that owns it. The heading is the record of
 *  where a note was filed; the keyword guess is made once, when the note is queued. */
export interface ReflectItem {
	/** the `## section` the line sits under; "plugin" = legacy heading (belongs on GitHub); "unfiled" = above every heading or under an unknown one */
	section: KnownSection | "unfiled";
	/** the verbatim `- [ ] …` line, trimmed */
	line: string;
	/** the note without checkbox and without the ` — attribution` tail */
	body: string;
	/** gh#197: the row's stable number — its position among every checklist row of the file, open or closed. Checking
	 *  an item off leaves every other number where it was, so a batch of `done <n>` read off one list stays paired;
	 *  only `tidy` (drops closed rows) and `move` (relocates one) renumber. gh#263: once rows carry ids (`[r42]`)
	 *  this is the id, which nothing renumbers. */
	n: number;
	/** how many times it was reported (the filing plus each `· seen again`) */
	hits?: number;
}

/** Open items of reflections.md, each carrying the heading that owns it. Items above every known
 *  heading (a legacy flat file) or under an unknown `## …` heading come back "unfiled" instead of
 *  silently inheriting whichever bucket came before them. */
export function reflectItems(text: string): ReflectItem[] {
	const out: ReflectItem[] = [];
	let section: KnownSection | "unfiled" = "unfiled";
	let row = 0;
	for (const raw of text.split("\n")) {
		const l = raw.trim();
		if (ANY_HEADING.test(l)) {
			const h = REFLECT_HEADING.exec(l);
			section = h ? (h[1].toLowerCase() as KnownSection) : "unfiled";
			continue;
		}
		if (isDoneItem(l)) row++;
		if (!isOpenItem(l)) continue;
		// the row's id once it has one; a ledger not yet given ids keeps the old position numbering
		row++;
		out.push({ section, line: l, body: reflectionBody(l), n: rowId(l) ?? row, hits: rowOccurrences(l) });
	}
	return out;
}

/** Row `n` of reflections.md (the stable numbering, gh#197): its line index and whether it is still open; null when no such row. */
export function reflectRow(text: string, n: number): { index: number; open: boolean; line: string } | null {
	const lines = text.split("\n");
	// gh#263: a ledger with ids is addressed by id only — a position never stands in for one
	const byId = lines.some((l) => (isOpenItem(l) || isDoneItem(l)) && rowId(l) !== null);
	let row = 0;
	for (let i = 0; i < lines.length; i++) {
		const open = isOpenItem(lines[i]);
		if (!open && !isDoneItem(lines[i])) continue;
		row++;
		if (byId ? rowId(lines[i]) === n : row === n) return { index: i, open, line: lines[i].trim() };
	}
	return null;
}

/** Open items the file does not place in a known section — doctor names the count so a note that
 *  would once have quietly migrated to `## playbook` on the next write gets moved on purpose. */
export const reflectUnfiledCount = (text: string) => reflectItems(text).filter((i) => i.section === "unfiled").length;
/** Open items still under the legacy `## plugin` heading — doctor and list ask for each to be filed upstream. */
export const reflectLegacyPluginCount = (text: string) => reflectItems(text).filter((i) => i.section === "plugin").length;

// The classifier decides where a note being queued LANDS — nothing re-derives it afterwards.
// Signals are ranked. A note that names dev-flow's own surface is a plugin issue, and its commands
// and files are a closed set, so that read is high-precision. Vague words (tool, hook, session) are
// weak on purpose: every project has git hooks and CI gates of its own, and matching those as
// "plugin" is how project feedback ended up in the plugin queue.
const PLUGIN_STRONG_SRC =
	"\\bflow (?:help|init|reflect|roadmap|doctor|status|start|use|test|check|health|approve|verify|release(?:-done)?|finish|abort|version)\\b|\\/flow\\b|\\.dev-flow\\b|state\\.json|flow-guard|flow-check|\\bdoctor\\b|\\bgates?\\b|\\bguards?\\b|checkpoint|worktree";
const PLUGIN_STRONG_ALL = new RegExp(PLUGIN_STRONG_SRC, "gi");
/** …but "CI gate", "deploy gate", "review gate" is the project's own gate, not a flow gate. */
const PROJECT_QUALIFIED = /\b(?:ci|cd|deploy|staging|stage|prod(?:uction)?|build|lint|review|preview|merge|security)\s+(?:gates?|checks?|hooks?|tools?|tooling)\b/i;
const PLAYBOOK_STRONG = /project\.md|playbook|checklist|defaultBranch|merge policy|versionFile|versionTag|release rules|(?:npm|pnpm|yarn|bun|make|cargo)\s+\S+|\b(?:our|this) (?:repo|project)\b|health (?:command|endpoint)/i;
const PLUGIN_WEAK = /\b(plugin|extension|dev-flow|tool|session|compact\w*|hook|status bar)\b/i;
const PLAYBOOK_WEAK = /\b(playbook|checklist|versioning|prose|setup|docs?|readme)\b/i;

/** Where a note belongs: one of this project's sections, or `plugin` — dev-flow itself, filed upstream. */
export type ReflectTarget = ReflectSection | "plugin";

export interface ReflectGuess {
	target: ReflectTarget;
	/** why the note landed there — printed, so a wrong guess is visible at the moment it is filed */
	why: string;
}

/** Where a fresh note lands: ONE home. A strong plugin signal wins (it goes upstream, not into the
 *  file); otherwise the playbook, where the operator reads it and can move it. `code` is never a
 *  guess — the agent states it with --code. */
export function guessReflectSections(note: string): ReflectGuess {
	// never classify the ` — <slug> <date>` tail: slugs are made of "guard", "release", "versioning"
	const body = reflectionBody(note);
	// every signal counts, not just the first one found: "the CI gate is wrong, flow doctor reports it
	// twice" is a plugin note even though its earliest match is a demoted one
	const qualified = PROJECT_QUALIFIED.test(body);
	const hits = [...body.matchAll(PLUGIN_STRONG_ALL)]
		.map((m) => m[0].trim())
		.filter((h) => !(qualified && /gates?|guards?/i.test(h)));
	if (hits.length) return { target: "plugin", why: `"${hits[0]}" names dev-flow itself` };
	const plug = PLUGIN_WEAK.test(body);
	const playStrong = PLAYBOOK_STRONG.test(body);
	const play = playStrong || PLAYBOOK_WEAK.test(body);
	if (plug && !play) return { target: "plugin", why: "plugin wording" };
	if (play) return { target: "playbook", why: playStrong ? "playbook or project wording" : "playbook wording" };
	return { target: "playbook", why: "nothing plugin-shaped in the note — a code fix: flow reflect move <n> --code; a dev-flow bug: file it upstream (flow reflect --plugin)" };
}

/** How a plugin note is filed: never into reflections.md — search the upstream tracker, then open an
 *  issue whose body ends in the `— reflection from` tail the fold matches on. dev-flow runs nothing
 *  itself; the agent runs these on the operator's fold answer. */
/** A plugin note's upstream issue title: the note's body, one line. */
export const pluginIssueTitle = (note: string): string => reflectionBody(note).replace(/"/g, "'").replace(/\s+/g, " ").slice(0, 200);
/** The line an upstream issue body ends with: where the note came from. */
export const pluginIssueTail = (slug: string | null, date: string): string => `— reflection from ${slug ? `${slug} ` : ""}${date}`;

export function pluginIssueRecipe(note: string, upstream: string, slug: string | null, date: string): string[] {
	const title = pluginIssueTitle(note);
	const tail = pluginIssueTail(slug, date);
	if (!upstream)
		return [
			`plugin note — not written to reflections.md (dev-flow feedback is filed upstream, never kept in a project): "${title}"`,
			"upstream repo unknown — ask the operator for the dev-flow repo, then file a GitHub issue with a detailed description, session evidence and a suggested fix,",
			`ending the body with '${tail}'.`,
		];
	return [
		`plugin note — not written to reflections.md (dev-flow feedback is filed upstream, never kept in a project): "${title}"`,
		`1. dedupe: gh issue list --repo ${upstream} --state all --search "<keywords>" — an issue the author already answered (fixed in v… / won't-fix) is reported back, never re-filed.`,
		`2. no match: gh issue create --repo ${upstream} --title "${title}" --body "<what happened, session evidence, suggested fix>\n\n${tail}"`,
		"3. report the issue URL to the operator. No gh / offline: hand the operator the title and body to file by hand.",
	];
}

/** Where a fix must be implemented: every fix runs through a flow whose gates confirm it —
 *  playbook-only change → docs flow; code change → patch flow (normal flow when bigger); a legacy
 *  `## plugin` row → upstream issue (or the code route in the dev-flow repo itself). */
export interface ReflectionRoute {
	text: string;
	sections: (KnownSection | "unfiled")[];
	mode: "docs" | "code" | "upstream";
	route: string;
}

const DOCS_ROUTE = "docs flow (flow reflect plan prints its --reflections start) — project.md edits only pass its worktree";
const CODE_ROUTE = "patch flow (flow reflect plan prints its --reflections start), normal flow when bigger";

export function reflectionRoutes(items: ReflectItem[], selfRepo: boolean): ReflectionRoute[] {
	return items.map((it) => {
		const text = it.line.replace(/^-\s*\[[ xX]\]\s*/, "").replace(/^\[r\d+\]\s*/, "").trim();
		const sections = [it.section];
		if (it.section === "code") return { text, sections, mode: "code" as const, route: CODE_ROUTE };
		if (it.section === "plugin")
			return selfRepo
				? { text, sections, mode: "code" as const, route: `${CODE_ROUTE} — legacy ## plugin row: flow reflect move <n> --code files it where it belongs` }
				: { text, sections, mode: "upstream" as const, route: "legacy ## plugin row — belongs on GitHub, not here: file it upstream (flow reflect --plugin \"<note>\" prints the recipe), then check it off '— filed: gh#NNN'" };
		return { text, sections, mode: "docs" as const, route: DOCS_ROUTE };
	});
}

/** Move open row n (the stable numbering `flow reflect list` prints, gh#197) under `## section`. null = no open
 *  row n; an item already in that section comes back unchanged, so the caller can say so instead of pretending
 *  to relocate it. */
export function reflectMove(text: string, n: number, section: ReflectSection): string | null {
	const row = reflectRow(text, n);
	if (!row?.open) return null;
	const lines = text.split("\n");
	const [line] = lines.splice(row.index, 1);
	return appendReflection(lines.join("\n"), [section], line.trim());
}

/** Check open row `n` (the stable `flow reflect list` numbering, gh#197) off: `- [x] … — fixed: <note>` — the
 *  convention doctor reads as closed, so a folded item stops re-nagging (#165). null when there is no open row `n`. */
export function reflectDone(text: string, n: number, note: string): string | null {
	const row = reflectRow(text, n);
	if (!row?.open) return null;
	const lines = text.split("\n");
	lines[row.index] = `${lines[row.index].replace(/^(\s*)- \[ \] /, "$1- [x] ").trimEnd()} — fixed: ${note.trim()}`;
	return lines.join("\n");
}

/** What `flow doctor <note>` prints: the note is an investigation order, not an answer —
 *  the plugin has no LLM; the agent investigates, the gates confirm, the flow implements. */
export function investigationBrief(note: string, selfRepo: boolean): string[] {
	const guess = guessReflectSections(note);
	const target = guess.target === "plugin" ? (selfRepo ? "code" : "plugin") : guess.target;
	const route =
		target === "plugin"
			? "file a GitHub issue upstream (flow reflect --plugin \"<note>\" prints the recipe) — plugin notes never go into reflections.md"
			: target === "code"
				? CODE_ROUTE
				: DOCS_ROUTE;
	return [
		`investigate: "${note.trim()}"`,
		"read first: .dev-flow/project.md, flow doctor findings, and whatever files the note names.",
		target === "plugin" ? `if it is real it is dev-flow feedback (${guess.why}) — an upstream issue, not a local row` : `if it is real it belongs in ## ${target} (${guess.why})`,
		`fix routing: ${route}`,
		"the note is not implemented by doctor — propose the fix to the operator first; only after they confirm, open the routed flow; its gates carry the confirmation.",
	];
}

/** Bare `flow reflect`: the session-reflection protocol for the agent (the plugin has no LLM). Bound to
 *  a flow, the review itself is delegated to a fresh reflect worker (flow_stage op "reflect") that reads
 *  the driver's and every worker's transcript; unbound, the agent runs the review inline. Either way the
 *  operator decides fold or drop per finding. Writes nothing, runs no network calls. */
export function reflectProtocol(
	items: ReflectItem[],
	selfRepo: boolean,
	facts: { version: string | null; upstream: string; tidy?: string | null; fix?: string | null; bound?: boolean; ghFold?: { repo: string; open: number; similar: number } },
): string[] {
	const ver = facts.version ? `dev-flow ${facts.version}` : "dev-flow version unknown";
	const up = facts.upstream || "<upstream — ask the operator for the dev-flow repo>";
	const url = facts.upstream ? `https://github.com/${facts.upstream}` : "<upstream-url>";
	const review = facts.bound
		? '1. delegate the review: call flow_stage(op: "reflect", note: "<anything the operator said about friction this session>") — a fresh read-only reviewer reads this session\'s transcript and every flow_stage worker transcript, re-checks the open items below and returns a classified list (docs / code / plugin) with a fold-or-drop recommendation per finding. Only if the worker fails, do the review inline: read the full session log — every message, tool call and result.'
		: "1. review the current session log in full — every message, tool call and result: friction, wrong turns, repeated failures, guards or gates that misfired, playbook drift, optimization candidates. Classify each finding: docs (fix only in project.md), code (fix in this project's code, maybe the playbook too) or plugin (dev-flow itself).";
	const lines = [
		`flow reflect — session reflection (${ver}, upstream: ${up})`,
		"this output is your work instruction: execute these steps now — do not echo the protocol and do not ask to begin.",
		"queue: .dev-flow/reflections.md — this project's queue only (## playbook → docs flow, ## code → patch flow); dev-flow plugin feedback is never written there, it becomes a GitHub issue upstream. Gitignored and yours to edit; check items off as `- [x] … — fixed: <what or where>`.",
		review,
		`2. re-check every open item below: handled by the current playbook (.dev-flow/project.md) or code, or obsolete → propose checking it off with a fixed: note. dev-flow behaviour possibly fixed in a newer release: npm view pi-dev-flow version — newer → recommend the operator update (pi install npm:pi-dev-flow, then /reload; a git-installed copy: git ls-remote --tags --sort=-v:refname ${url} | head -1), never update it yourself.`,
		"3. show the operator the findings as one numbered list — per item: the note, its kind (docs / code / plugin), its route (docs flow / patch flow / upstream issue), a duplicate it matches, and your recommendation (fold or drop, with a one-clause reason). Ask fold or drop per item (one answer like 'fold 1,3 drop 2' is fine) and STOP until the operator answers.",
		"4. apply the answer: fold docs → flow reflect --playbook \"<note>\"; fold code → flow reflect --code \"<note>\"; fold plugin → flow reflect --plugin \"<note>\" prints the upstream recipe (dedupe search, then gh issue create — the fold answer is the operator's confirmation), report the issue URL; drop → nothing is recorded anywhere.",
	];
	if (facts.ghFold)
		lines.push(
			`upstream fold: ${facts.ghFold.open} open issue(s) on ${facts.ghFold.repo} ride along in flow doctor and flow reflect list — treat them as already filed: never file a finding an open issue covers, resolve them on GitHub (close there, never in reflections.md)${facts.ghFold.similar ? `; ${facts.ghFold.similar} flagged near-duplicate(s) of local items need your verdict before anything is fixed twice` : ""}.`,
		);
	if (facts.fix) lines.push(`${facts.fix} — offer it to the operator after the fold/drop answer.`);
	if (facts.tidy) lines.push(`${facts.tidy} — offer it to the operator after the fold/drop answer; check an item off only when it is handled.`);
	if (!items.length) lines.push("open items: none — steps 1, 3 and 4 still apply.");
	else {
		lines.push(`open items (${items.length}):`);
		for (const r of reflectionRoutes(items, selfRepo)) lines.push(`  [${r.sections.join("+")}] ${r.text}`, `      → ${r.route}`);
	}
	return lines;
}

/**
 * Rewrite reflections.md as a preamble + one section per non-empty bucket, with `line` appended to
 * the end of each named section. Everything above the first item (title, comment, operator notes) is
 * kept verbatim. Below the first item a `## section` heading owns the lines under it, so an existing
 * line never changes section; an item under no known heading files under `## playbook` (where the
 * operator reads it — `flow reflect move` re-files it). Legacy `## plugin` rows are kept verbatim
 * (last, so they read as the leftover they are) but nothing new is ever written there. A note already
 * in a section is not written there again — an all-duplicate call returns the content untouched so the
 * caller can say so.
 */
export function appendReflection(text: string, sections: ReflectSection[], line: string): string {
	const lines = text.split("\n");
	const sectionHeader = REFLECT_HEADING;
	// shortcut: only the preamble above the first header or item survives verbatim; hand-written prose below the items is dropped.
	// a header is part of the body, not of the preamble: it owns the items under it, and one with no items left simply disappears from the rewrite.
	const firstBody = lines.findIndex((l) => l.trim().startsWith("- [") || sectionHeader.test(l.trim()));
	const preamble = (firstBody < 0 ? lines : lines.slice(0, firstBody))
		.join("\n")
		.replace(/\n{3,}/g, "\n\n")
		.trim();
	const buckets = Object.fromEntries(KNOWN_SECTIONS.map((s) => [s, [] as string[]])) as Record<KnownSection, string[]>;
	let section: KnownSection | null = null;
	for (const raw of firstBody < 0 ? [] : lines.slice(firstBody)) {
		const l = raw.trim();
		if (ANY_HEADING.test(l)) {
			const header = sectionHeader.exec(l);
			// a heading is authoritative for the items under it: deriving the bucket from the inline
			// marker instead moved every marker-less `## plugin` line into `## playbook` on the next write.
			// an unknown `## …` heading places nothing (it used to inherit the previous section by accident).
			section = header ? (header[1].toLowerCase() as KnownSection) : null;
			continue;
		}
		if (!l.startsWith("- [")) continue;
		buckets[section ?? "playbook"].push(l);
	}
	const note = line.trim();
	const body = reflectionBody(note);
	// only open items block a duplicate: a checked-off note may be reported again when it comes back.
	for (const s of sections) if (!buckets[s].some((l) => l.trim().startsWith("- [ ]") && reflectionBody(l) === body)) buckets[s].push(note);
	return `${preamble || REFLECT_HEADER.trimEnd()}\n\n` + KNOWN_SECTIONS.filter((s) => buckets[s].length).map((s) => `## ${s}\n\n${buckets[s].join("\n")}\n`).join("\n");
}

/** The `YYYY-MM-DD` an item was filed — the first date in its ` — <slug> <date>` tail (a later
 *  ` — fixed: …` clause may carry another date; the note itself is never read). */
const itemDate = (line: string): string | null => {
	const at = line.indexOf(" — ");
	return at < 0 ? null : (/\b(\d{4}-\d{2}-\d{2})\b/.exec(line.slice(at))?.[1] ?? null);
};
const daysBetween = (from: string, to: string): number => Math.floor((Date.parse(to) - Date.parse(from)) / 86_400_000);

/** Thresholds for the two timing nudges. Mid-feature is the wrong moment for either — they surface
 *  at finish, between flows, and in doctor. */
export const REFLECT_NUDGE = { staleDays: 14, docsBatch: 3, tidyClosed: 5, tidyMinClosed: 3, tidyAgeDays: 30 } as const;

/**
 * When to suggest fixing the open project reflections, and when to suggest the tidy. Pure: the
 * reflections.md text, today's date, and what the caller knows (`recurred` — open items the reflect
 * worker saw hit again this session; `between` — no flow bound, the natural moment to start one).
 * fix fires on: a recurrence (strongest), an item ≥ staleDays old, ≥ docsBatch playbook items (one
 * docs flow takes them all), or any code item while between flows. tidy fires on: ≥ tidyClosed
 * closed, closed ≥ open with ≥ tidyMinClosed closed, or a closed item filed ≥ tidyAgeDays ago.
 */
export function reflectionNudges(text: string, today: string, opts: { recurred?: number; between?: boolean } = {}): { fix: string | null; tidy: string | null } {
	const open = reflectItems(text).filter((i) => i.section !== "plugin");
	const docs = open.filter((i) => i.section === "playbook" || i.section === "unfiled").length;
	const code = open.filter((i) => i.section === "code").length;
	const stale = open.filter((i) => {
		const d = itemDate(i.line);
		return d !== null && daysBetween(d, today) >= REFLECT_NUDGE.staleDays;
	}).length;
	const why: string[] = [];
	if (opts.recurred) why.push(`${opts.recurred} recurred this session`);
	if (stale) why.push(`${stale} open ≥ ${REFLECT_NUDGE.staleDays} days`);
	if (docs >= REFLECT_NUDGE.docsBatch) why.push(`${docs} playbook items batch into one docs flow`);
	if (code && opts.between) why.push("between flows");
	let fix: string | null = null;
	if (open.length && why.length) {
		const split = [docs ? `${docs} playbook item(s) → one docs flow` : "", code ? `${code} code item(s) → patch flow(s)` : ""].filter(Boolean).join("; ");
		fix = `⚑ fix the open reflections now? (${why.join(", ")}) — ${split}; flow reflect plan groups them into flows and prints each start command`;
	}
	const closedLines = text.split("\n").filter(isDoneItem);
	const closed = closedLines.length;
	const oldClosed = closedLines.some((l) => {
		const d = itemDate(l);
		return d !== null && daysBetween(d, today) >= REFLECT_NUDGE.tidyAgeDays;
	});
	const tidy =
		closed >= REFLECT_NUDGE.tidyClosed || (closed >= REFLECT_NUDGE.tidyMinClosed && closed >= open.length) || (closed > 0 && oldClosed)
			? reflectionsTidyHint(closed)
			: null;
	return { fix, tidy };
}

/** Header of roadmap.md — the backlog of future features (gitignored, agent-editable like reflections.md). */
export const ROADMAP_HEADER =
	"# dev-flow roadmap\n\n<!-- Backlog of features to build later. flow roadmap add/pick/done/tidy; a pick stamps its item (slug) and flow finish checks it off when that feature ships. -->\n";

// one strict format rules them all: the tool writes "- [ ] "/"- [x] " and counts exactly that —
// a looser matcher made `list` numbering disagree with what pick/done edit.
const isOpenItem = (line: string) => line.trim().startsWith("- [ ] ");
const isDoneItem = (line: string) => /^\s*-\s*\[[xX]\]\s/.test(line);
const stampItem = (line: string, stamp: string) => `- [x] ${line.trim().slice(6)} — done: ${stamp}`;

/** A brief line under a roadmap item: indented blockquote (`  > …`). The quote keeps a brief's own
 *  `- [ ]` lines from counting as backlog items (item matching trims, then wants a leading dash). */
const isBriefLine = (line: string) => /^\s+>/.test(line);

/** Append an open item to roadmap.md content; a header is minted from empty content. An optional
 *  brief (the notes a spin-off feature carries into its plan) lands as indented `  > ` lines under it. */
export function appendRoadmapItem(text: string, item: string, brief?: string): string {
	const body = (brief ?? "").replace(/\r/g, "").trim();
	const quoted = body ? `${body.split("\n").map((l) => `  > ${l}`.trimEnd()).join("\n")}\n` : "";
	return `${text.trimEnd() || ROADMAP_HEADER.trimEnd()}\n- [ ] ${item.trim()}\n${quoted}`;
}

/** The open item stamped `(slug)` and its brief (quote markers stripped) — what flow start seeds a
 *  picked feature's plan with. Null when no open item carries the stamp. */
export function roadmapBriefFor(text: string, slug: string): { item: string; brief: string } | null {
	const lines = text.split("\n");
	const i = lines.findIndex((l) => isOpenItem(l) && l.includes(`(${slug})`));
	if (i === -1) return null;
	const brief: string[] = [];
	for (let j = i + 1; j < lines.length && isBriefLine(lines[j]); j++) brief.push(lines[j].replace(/^\s+> ?/, ""));
	return { item: lines[i].trim().slice(6), brief: brief.join("\n").trim() };
}

/** Number of open roadmap items. */
export const roadmapOpenCount = (text: string) => openChecklistItems(text).length;

/** gh#245: roadmap numbers are row numbers over every item, open and done, the way reflections number
 *  theirs (gh#197). Numbered over open items only, `done 6` shifted the old 7 into 6, so "close 6 and 7"
 *  closed one item twice over and the wrong one went with it. A done item keeps its row, so closing one
 *  leaves every other number where `list` printed it; drop and tidy remove rows and renumber. */
const isRoadmapRow = (l: string) => isOpenItem(l) || isDoneItem(l);

/** The open items with their row numbers — what `flow roadmap` lists and pick/done/drop take. */
export function roadmapOpenRows(text: string): { row: number; item: string }[] {
	let row = 0;
	const out: { row: number; item: string }[] = [];
	for (const l of text.split("\n")) {
		if (!isRoadmapRow(l)) continue;
		row++;
		if (isOpenItem(l)) out.push({ row, item: l.trim().slice(6) });
	}
	return out;
}

/** Rewrite the open item at row n (rows count open and done items, 1-based); null when row n is no open item. */
function editOpenRow(text: string, n: number, edit: (line: string) => string): string | null {
	let row = 0;
	let hit = false;
	const out = text.split("\n").map((l) => {
		if (!isRoadmapRow(l) || ++row !== n || !isOpenItem(l)) return l;
		hit = true;
		return edit(l);
	});
	return hit ? out.join("\n") : null;
}

/** Stamp the open item at row n with `(slug)` — the pick→finish handshake. Null when row n is no open item.
 *  Re-picking the same slug is a no-op stamp. */
export function roadmapPick(text: string, n: number, slug: string): string | null {
	return editOpenRow(text, n, (l) => (l.trim().includes(`(${slug})`) ? l.trim() : `${l.trim()} (${slug})`));
}

/** The open item at row n with its brief, or null. */
export function roadmapItemAt(text: string, n: number): { item: string; brief: string } | null {
	const lines = text.split("\n");
	let row = 0;
	for (let i = 0; i < lines.length; i++) {
		if (!isRoadmapRow(lines[i]) || ++row !== n) continue;
		if (!isOpenItem(lines[i])) return null;
		const brief: string[] = [];
		for (let j = i + 1; j < lines.length && isBriefLine(lines[j]); j++) brief.push(lines[j].replace(/^\s+> ?/, ""));
		return { item: lines[i].trim().slice(6), brief: brief.join("\n").trim() };
	}
	return null;
}

/** The Jira key an item was stamped with (`[DEV-12]`), or null. */
export const roadmapJiraKey = (item: string): string | null => item.match(/\[([A-Z][A-Z0-9_]*-\d+)\]/)?.[1] ?? null;

/** An item's text without its stamps — `(slug)` and `[KEY]` — e.g. for an issue summary. */
export const roadmapItemTitle = (item: string): string =>
	item
		.replace(/\s*\[[A-Z][A-Z0-9_]*-\d+\]/g, "")
		.replace(/\s*\([a-z0-9-]+\)\s*$/, "")
		.trim();

/** Stamp the open item at row n with a Jira key `[KEY]`. Null when row n is no open item. */
export function roadmapStampJira(text: string, n: number, key: string): string | null {
	return editOpenRow(text, n, (l) => (roadmapJiraKey(l) ? l.trim() : l.trim().replace(/^(- \[ \] )(.*?)(\s*\([a-z0-9-]+\))?$/, (_m, h, body, slug) => `${h}${body} [${key}]${slug ?? ""}`)));
}

/** Check the open item at row n with a done stamp. Null when row n is no open item. */
export function roadmapDone(text: string, n: number, stamp: string): string | null {
	return editOpenRow(text, n, (l) => stampItem(l, stamp));
}

/** Remove the open item at row n and its brief — an idea the operator no longer wants, which `done` would
 *  record as shipped. Null when row n is no open item. */
export function roadmapDrop(text: string, n: number): { text: string; item: string } | null {
	let row = 0;
	let item: string | null = null;
	let dropping = false;
	const out = text.split("\n").filter((l) => {
		if (isBriefLine(l)) return !dropping;
		dropping = false;
		if (!isRoadmapRow(l) || ++row !== n || !isOpenItem(l)) return true;
		item = l.trim().slice(6);
		dropping = true;
		return false;
	});
	return item === null ? null : { text: out.join("\n"), item };
}

/** Check every open item stamped `(slug)` by a pick — flow finish closes the backlog item a picked feature ships.
 *  shortcut: "(slug)" matches as substring — item prose literally containing "(fin)" closes when fin ships; only pick-minted stamps are meant to match. */
export function roadmapDoneForSlug(text: string, slug: string, stamp: string): { text: string; count: number } {
	let count = 0;
	const out = text.split("\n").map((l) => {
		if (!isOpenItem(l) || !l.includes(`(${slug})`)) return l;
		count++;
		return stampItem(l, stamp);
	});
	return { text: out.join("\n"), count };
}

/** Drop the done (`- [x]`) items; preamble and open items stay verbatim. */
export function roadmapTidy(text: string): string {
	// a done item's brief goes with it — left behind it would read as the brief of the item above
	let dropping = false;
	const out = text.split("\n").filter((l) => {
		if (isBriefLine(l)) return !dropping;
		dropping = isDoneItem(l);
		return !dropping;
	});
	return out.join("\n").replace(/\n{3,}/g, "\n\n");
}

/** How far before pi's own compaction threshold dev-flow compacts (one fat tool turn). */
export const COMPACT_MARGIN = 16384;
/** pi's default compaction reserveTokens; pass the real value if known. */
export const PI_RESERVE_DEFAULT = 16384;

/**
 * Safe-point decision for flow-aware self-compaction: only when the context is
 * within COMPACT_MARGIN of pi's threshold AND nothing important lives only in chat —
 * an open operator dialog (pending checklist) or an undigested plan discussion both mean the transcript IS the state.
 */
export function shouldSelfCompact(
	d: { tokens: number | null; contextWindow: number; stage: Stage | null; planFiles: number; checklistPending: number; compacting: boolean },
	reserve = PI_RESERVE_DEFAULT,
): boolean {
	if (d.compacting || d.tokens === null) return false;
	if (!d.stage) return false;
	if (d.checklistPending > 0) return false;
	if (d.stage === "plan" && d.planFiles === 0) return false;
	return d.tokens > d.contextWindow - reserve - COMPACT_MARGIN;
}

/**
 * A compaction of a bound flow that dev-flow writes itself: flow-aware instructions, then the state block
 * and the skill core. Every reason — pi's threshold (mid-run, between turns), overflow recovery (returning a
 * summary keeps pi's retry; only `cancel` would drop it), and manual: the operator's /compact (their words
 * lead the instructions) and dev-flow's own idle compaction, which was the one compaction left without the
 * state block. Not while a takeover of the same session is already writing one.
 */
export function shouldTakeOverCompaction(d: { reason: "manual" | "threshold" | "overflow"; bound: boolean; inFlight: boolean }): boolean {
	return d.bound && !d.inFlight;
}

/** Where dev-flow's tail of a compaction summary starts: the state block, then the skill core. */
export const STATE_BLOCK_MARK = "[dev-flow state on disk — authoritative; where the summary above disagrees, this wins]";

/** Heads the skill core a takeover appends after the state block: session_compact reads it to know the core survived. */
export const CORE_IN_SUMMARY = "[dev-flow playbook core — your ground rules, carried through the compaction]";

/** A summary without dev-flow's tail: the summarizer updating a previous summary must not read an older
 *  "authoritative" state as input — the new tail is written from the disk afterwards. */
export function stripFlowTail(summary: string | undefined): string | undefined {
	if (summary === undefined) return undefined;
	const i = summary.indexOf(`\n---\n${STATE_BLOCK_MARK}`);
	return i < 0 ? summary : summary.slice(0, i);
}

/** The playbook's merge style spelled for a hint: "" when the project has no policy. */
function mergeHintFor(cfg: Config): string {
	const m = cfg.release.merge;
	return m && m !== "any" ? ` (merge = ${m} — gh pr merge <n> --${m === "merge" ? "merge" : m}, number before the flag)` : "";
}

/** The block a flow-aware compaction appends to its summary: the flow's state as the disk holds it.
 *  A summarizer merging an older summary can carry a stale stage forward (lettuce rail-ui-fixes: a
 *  pre-release compaction still said "implement, next: flow verify"); this block is written from
 *  state.json, never by the model, and says it outranks the prose above it. */
export function compactionStateBlock(state: FlowState, cfg: Config): string {
	const approvals = Object.keys(state.approvals ?? {});
	const checks = Object.entries(state.checks ?? {}).map(([k, v]) => `${k}:${v?.ok ? "ok" : "FAILED"}`);
	return [
		"",
		"---",
		STATE_BLOCK_MARK,
		`- feature ${state.slug}${state.patch ? " (patch)" : state.docs ? " (docs)" : ""}${state.ui ? " (UI)" : ""} — stage: ${state.stage}${state.branch ? `, branch ${state.branch}` : ""}`,
		...(state.aborted ? [`- ABORTED ${state.aborted}: work stopped — nothing to do until the operator resumes it (flow use ${state.slug})`] : []),
		`- approvals recorded: ${approvals.length ? approvals.join(", ") : "none"}`,
		...(state.yolo ? ["- yolo: the operator's yolo stands — it pre-confirms later checkpoints (the playbook may stop it at one); checks and guardrails still apply"] : []),
		...(state.pendingAsk ? [`- waiting on the operator: ${state.pendingAsk} — asked and not answered yet`] : []),
		...(state.versionChoice ? [`- release call: ${state.versionChoice}`] : []),
		...(state.jira ? [`- Jira: ${jiraRef(state)} is linked — stage moves sync its status; name it as that link in every message to the operator about this flow`] : []),
		`- checks: ${checks.length ? checks.join(", ") : "none recorded"}`,
		`- next: ${nextHint(state, cfg)}`,
	].join("\n");
}

/** The next action for the agent, per stage — one line. The stage file (skills/dev-flow/references/)
 *  holds the how; this carries only what the gate knows and the file cannot: paths, the playbook's
 *  merge command, which versioning steps apply. */
export function nextHint(state: FlowState, cfg: Config): string {
	// gh#308: an aborted flow is parked on the operator — its stage's hint would send the agent back to work on it
	if (state.aborted) return `aborted — nothing to do unless the operator resumes it (flow use ${state.slug}) or drops it for good (flow abort ${state.slug} --purge --confirmed, on their word)`;
	const base = stageHint(state, cfg);
	// the linked reflection rows ride every hint until finish closes them: fixed by this branch, or deferred with a reason
	const open = (state.reflections ?? []).filter((r) => !r.deferred);
	if (!open.length || state.stage === "release") return base;
	return `${base} — linked reflections ${open.map((r) => `r${r.id}`).join(", ")}: fix each on this branch (finish closes them as fixed), or flow reflect defer <id> "<why>" for one it will not fix`;
}

/** The release call still to be asked with Approve? — "" when the playbook makes it or it is on record. */
const callAsk = (state: FlowState, cfg: Config): string =>
	cfg.versioning.file && !playbookVersionChoice(cfg) && !state.versionChoice ? " together with the release call (patch, minor or major — the kind of step, not a number — or merge unreleased)" : "";

/** The design-system part of a --ui plan hint: what the mockups are built from and the widths they are shot at. */
const designHint = (cfg: Config): string =>
	[
		cfg.mockupWidths?.length ? ` at ${cfg.mockupWidths.join(" and ")}px` : "",
		cfg.designSystem?.length ? `, linking the design system (${cfg.designSystem.join(", ")}) from the main checkout and no colours or fonts of their own` : "",
		cfg.designCatalog ? `, composed from the controls in ${cfg.designCatalog} (a control it lacks is a requirement of its own: Rn. new control …)` : "",
	].join("");

function stageHint(state: FlowState, cfg: Config): string {
	switch (state.stage) {
		case "plan":
			if (state.patch || state.docs) return `${state.patch ? "patch" : "docs"} (proposed — the Approve? answer grants the mode): describe the change in one line, ask Approve? in chat naming the mode${callAsk(state, cfg)}, then flow approve --confirmed${callAsk(state, cfg) ? " --version=<kind>|--no-version" : ""} — no plan file${state.docs ? ", no tier-1 checks" : ""}`;
			if (state.baseline)
				return `baseline capture: survey what the code does today (openspec list --specs shows what is already captured), write the change in .dev-flow/${state.slug}/plan/ — proposal.md, one specs/<capability>/spec.md per area with ADDED requirements only (current behavior, each with scenarios), design.md (what is covered, what is left out), tasks.md whose flow-verify proves each requirement with run or test steps against the existing code — then ask Approve?${callAsk(state, cfg)} and run flow approve --confirmed${callAsk(state, cfg) ? " --version=<kind>|--no-version" : ""} on the answer`;
			if (state.specs === "openspec")
				return `clarify the direction in chat, write the OpenSpec change in .dev-flow/${state.slug}/plan/ (proposal.md, specs/<capability>/spec.md, design.md, tasks.md with the flow-verify block)${state.ui ? ` and render mockups to plan/mockups/ (${cfg.mockupGlobs.join(", ")}) with headless chromium${designHint(cfg)}, embedded in design.md` : ""}, then ask Approve?${callAsk(state, cfg)} and run flow approve --confirmed${callAsk(state, cfg) ? " --version=<kind>|--no-version" : ""} on the answer`;
			return `clarify the direction in chat, write .dev-flow/${state.slug}/plan/plan.md${state.ui ? ` and render mockups to plan/mockups/ (${cfg.mockupGlobs.join(", ")}) with headless chromium${designHint(cfg)}, embedded in plan.md` : ""}, then ask Approve?${callAsk(state, cfg)} and run flow approve --confirmed${callAsk(state, cfg) ? " --version=<kind>|--no-version" : ""} on the answer`;
		case "implement":
			if (state.baseline)
				return `baseline capture: change no code — run flow spec sync (folds the captured requirements into openspec/specs/ and commits them: the branch's deliverable), flow check, record the review, then flow verify (it runs the run/test steps against the existing code) and ask Verified? over what was captured; a requirement the code does not meet is dropped from the capture or parked as a fix (flow roadmap add), never fixed here`;
			if (state.docs) {
				const open = openItemsNote(cfg, state, "implement");
				return `edit in ${state.worktree} (docs mode: no project commands)${open ? `, go through the checklist with the operator (${open})` : ""}, ask Verified?, then flow verify --confirmed`;
			}
			// the review comes before Verified? (flow verify refuses until it is on record), so the operator's one look covers the reviewed tree
			const rv = reviewOwed(state, cfg) ? `; then the review — ${cfg.release.review}, fix what it finds and record it (flow review done "<verdict>"; a flow_stage review worker records itself)` : "";
			return `build and test in ${state.worktree}, commit as you go, flow check${rv}; then flow verify (deploys for review), look yourself, keep the app running, ask Verified? and run flow verify --confirmed on the answer`;
		case "pre-release": {
			// the release call (made with Approve?, changeable until the tag) decides which prep this is
			const vc = state.versionChoice;
			// gh#233: flow release refuses until the review is on record — the hint says how it gets there
			const rv = reviewOwed(state, cfg) ? `${cfg.release.review} (then record it: flow review done "<verdict>")` : cfg.release.review && state.review ? "review on record" : "";
			const review = rv ? `${rv}, ` : "";
			// an openspec flow ships its deltas folded into the committed baseline (flow release refuses otherwise)
			const spec = state.specs === "openspec" && specFlow(state) ? "flow spec sync (folds the OpenSpec change into openspec/specs/ and commits it; again after any change edit), " : "";
			const auto = cfg.release.ask !== "always" ? " (release.ask = on-change: it asks Release? only when something beyond the prep changed)" : "";
			// gh#254: the gate is the one that asks Release? — asked in chat first, the gate never saw the question and
			// put it again (a yolo or until-release hold), so the operator answered twice
			const gateAsks = `${auto} — the gate asks Release? when it needs the operator's word (NEEDS-OPERATOR Release?): ask it then, never before the call`;
			// a spec capture has no review and no fixes to make: its fold is what it ships
			if (state.baseline) return `${spec}${vc && vc !== "unreleased" ? `prepare the release the call names (${vc}: changelog and version), ` : ""}then run flow release${gateAsks}`;
			if (vc === "unreleased")
				return `${review}${spec}fix must/should${state.docs ? "" : " (a fix that changes behaviour: flow verify redeploys and re-asks Verified? over it)"}, update docs${cfg.release.changelog && !state.docs ? `, add this flow's line under Unreleased in ${cfg.release.changelog} (the call is merge unreleased: no bump)` : ""}; show the PR summary, then run flow release${gateAsks}`;
			const prep = [cfg.release.changelog ? `prepare ${cfg.release.changelog} (fold Unreleased lines verbatim)` : "", cfg.versioning.file ? `bump version in ${cfg.versioning.file}${isBumpKind(vc) ? ` one ${vc} step past the newest tag (${bumpVersion(state.versionFrom, vc) ?? `the next ${vc}`} as of approval — a flow that released since moves it; flow release names the number)` : ""}` : ""].filter(Boolean).join(" and ");
			// gh#299: a proposal the operator never saw (a yolo skipped Verified?) is confirmed before the prep is cut
			if (vc && prep && state.versionProposed) return `${review}${spec}fix must/should, update docs; the release call ${vc} is the agent's proposal, not the operator's word — ask them the kind (patch, minor or major; flow bump <kind> --confirmed on a change) before you ${prep}; show the PR summary, version and changelog, then run flow release${gateAsks}`;
			if (vc && prep) return `${review}${spec}fix must/should${state.docs ? "" : " (a fix that changes behaviour: flow verify redeploys and re-asks Verified? over it)"}, update docs, ${prep}; show the PR summary, version and changelog, then run flow release${gateAsks}`;
			if (state.docs && prep) return `${review}${spec}fix must/should; a docs flow usually ships unversioned — ask the operator (flow release --no-version on their word); versioned instead: ${prep}; then run flow release${gateAsks}`;
			return `${review}${spec}fix must/should${state.docs ? "" : " (a fix that changes behaviour: flow verify redeploys and re-asks Verified? over it)"}, update docs${prep ? `, ${prep}` : ""}; show the PR summary, version and changelog, then run flow release${gateAsks}`;
		}
		case "release":
			if (state.approvals.release && state.finishStopped) return `release recorded, finish stopped (${state.finishStopped.reason}) — fix that, then run flow finish again; it picks up where it stopped`;
			// twelve of twelve releases (Dec 15–18) ran finish "right away" over open release-stage items and were stopped
			// once for them: name the items here, and the --note that reports them lets finish go straight on
			if (state.approvals.release && checklistPending(cfg, state, "release") && cfg.release.finish !== "always")
				return `release recorded — the release-stage checklist is work to do now, from ${cfg.defaultBranch} (the main checkout, not the worktree): ${applicableItems(cfg, state, "release").map((i) => `"${i.text}"`).join(" | ")}. Do each item (commit and push any release chores with DEV_FLOW_ALLOW_MAIN=1 for the pre-commit hook), then run flow finish --note="<what each item showed>" — no question to ask: it runs the closing reflection, files its suggestions and closes out`;
			if (state.approvals.release) return `release recorded — commit and push any release chores in the main checkout (DEV_FLOW_ALLOW_MAIN=1 for the pre-commit hook), then run flow finish right away — do not ask Finish? first: it runs the closing reflection, files its suggestions and closes out, and asks only when something is left open`;
			if (state.publish) return `flow release publishes (push, PR, CI wait, merge${state.noVersion ? "" : ", tag"}) and records the release — re-run it after a "publish stopped" or "publish waiting" result; then flow finish`;
			return `publish: push the branch, open the PR, merge once CI is green (gh pr checks <n> --watch)${mergeHintFor(cfg)}${state.noVersion ? " — unversioned: no bump, no tag" : ", push the annotated tag"}; then flow finish records the release and closes out`;
	}
}

/** gh#242: a failing check's output, trimmed for the gate result. The last lines alone pointed away from the
 *  failure — a lint step's tail was its pre-existing warnings and "script exited with code 1", and the two files
 *  it refused were 200 lines up. When the output is longer than the tail, the error-level lines that the tail
 *  cuts off are lifted above it, each with the line before it (formatters name the file there), capped. */
export function failTail(out: string, n = 15, maxErr = 12): string {
	const lines = out.split("\n").filter((l) => l.trim());
	if (lines.length <= n) return out;
	const cut = lines.length - n;
	const isErr = (l: string) => !/\bwarn(?:ing)?s?\b/i.test(l) && /(^|[\s[(:])(?:error|errors|ERR!|FAIL(?:ED|URE)?|fail(?:ed|ure)?|panic(?:ked)?|exception|Traceback)\b|[×✖✗]|^\s*E\s{2,}|AssertionError/i.test(l);
	const pick = new Set<number>();
	for (let i = 0; i < cut && pick.size < maxErr * 2; i++)
		if (isErr(lines[i])) {
			if (i > 0 && !isErr(lines[i - 1])) pick.add(i - 1);
			pick.add(i);
		}
	const clip = (l: string) => (l.length > 240 ? `${l.slice(0, 240)}…` : l);
	const head = [...pick].sort((a, b) => a - b).slice(0, maxErr * 2).map((i) => clip(lines[i]));
	return `${head.length ? `error lines from the ${cut} cut off:\n${head.join("\n")}\n…\n` : `…(${cut} lines)…\n`}${lines.slice(-n).join("\n")}`;
}

/** gh#238: the flow tool's `args` must be an array of strings. A call whose array arrived marshalled as one JSON
 *  string was dispatched with the whole blob as the subcommand, and the refusal ("unknown subcommand …" plus the
 *  full usage) never said the shape was wrong. Null when the shape is fine. */
export function flowArgsShapeError(args: unknown): string | null {
	if (!Array.isArray(args)) return `args must be an array of strings, e.g. ["status"] or ["start", "my-slug"] — this arrived as ${args === null ? "null" : typeof args}`;
	if (args.some((a) => typeof a !== "string")) return `args must be an array of strings — element(s) ${args.map((a, i) => (typeof a === "string" ? -1 : i)).filter((i) => i >= 0).join(", ")} are not strings`;
	if (args.length === 1 && /^\s*\[/.test(args[0] as string)) {
		let inner: unknown = null;
		try { inner = JSON.parse(args[0] as string); } catch { /* not JSON: still looks like a marshalled array */ }
		const shown = Array.isArray(inner) ? JSON.stringify(inner) : (args[0] as string).slice(0, 120);
		return `args must be an array of strings; this arrived as one string holding an array (${shown}) — pass the elements themselves: args: ${shown}`;
	}
	return null;
}

/** Stable token prefixing every no-UI operator refusal, so a headless orchestrator can route refusals without grepping prose. */
export const NEEDS_OPERATOR = "NEEDS-OPERATOR";

/** Prefix of a gate-output line meant for the agent only: the operator's view (src/present.ts) leaves it out. */
export const AGENT_MARK = "↪ ";

/** Refusal for "the gate needs the operator's word and no UI is present": `<TOKEN> [Question?] — <what the
 *  operator should know>`, then the agent's own instructions on an agent-only line (`todo`). */
export function needsOperator(detail: string, question?: string, todo?: string): string {
	return `${NEEDS_OPERATOR}${question ? ` ${question}` : ""} — ${detail}${todo ? `\n${AGENT_MARK}${todo}` : ""}`;
}

/** Machine-readable `flow status --json`: the prose view's facts as stable JSON (no git probes, same as prose). */
export function statusJson(states: FlowState[], bound: string | null, cfg: Config): string {
	return JSON.stringify(
		{
			bound,
			features: states.map((st) => ({
				slug: st.slug,
				stage: st.stage,
				finishOwed: finishOwed(st),
				finishStopped: st.finishStopped?.reason ?? null,
				current: st.slug === bound,
				ui: st.ui,
				patch: !!st.patch,
				docs: !!st.docs,
				yolo: !!st.yolo,
				noVersion: !!st.noVersion,
				branch: st.branch || null,
				worktree: st.worktree || null,
				flowVersion: st.flowVersion ?? null,
				releaseVersion: st.releaseVersion ?? null,
				approvals: Object.keys(st.approvals),
				checks: Object.fromEntries(Object.entries(st.checks).map(([k, v]) => [k, v.ok])),
				checklistConfirmed: !!st.confirmations?.implement,
				next: nextHint(st, cfg),
			})),
		},
		null,
		"\t",
	);
}

/** Machine-readable `flow help --json` from the one GATE_HELP source: the command list splits on " | " (bracketed alternations carry no spaces around the pipe), the shared note starts at the first " — ". No parallel help text to drift. */
export function gateHelpJson(gateHelp: string, version: string | null): string {
	const i = gateHelp.indexOf(" — ");
	return JSON.stringify(
		{
			version,
			gates: (i < 0 ? gateHelp : gateHelp.slice(0, i)).split(" | "),
			notes: i < 0 ? "" : gateHelp.slice(i + 3),
			protocol: {
				checkpointQuestions: ["Approve?", "Verified?", "Release?", "Finish?"],
				refusalMarker: NEEDS_OPERATOR,
				confirmFlag: "--confirmed",
				yoloFlag: "--yolo",
			},
		},
		null,
		"\t",
	);
}

/** Write (or delete, on null) a dot-path value in a nested config object. */
export function applyAnswer(partial: Record<string, unknown>, key: string, value: string | boolean | null): void {
	const segs = key.split(".");
	const leaf = segs.pop()!;
	const chain: Record<string, unknown>[] = [partial];
	for (const s of segs) {
		const next = chain[chain.length - 1][s];
		if (typeof next !== "object" || next === null) {
			const created: Record<string, unknown> = {};
			chain[chain.length - 1][s] = created;
			chain.push(created);
		} else chain.push(next as Record<string, unknown>);
	}
	const holder = chain[chain.length - 1];
	if (value === null || value === "" || value === "(none)") delete holder[leaf];
	else holder[leaf] = value;
	for (let i = chain.length - 2; i >= 0; i--) {
		const child = chain[i][segs[i]] as Record<string, unknown>;
		if (child && Object.keys(child).length === 0) delete chain[i][segs[i]];
	}
}


// ------------------------------------------------------------- stage worker (flow_stage)

export type WorkerOp = "implement" | "review" | "reflect";

/** Stages where each worker op is legal: implement edits only while the flow is at implement; a review
 *  (read-only, advisory) is useful before verify and again before release; a reflection (read-only,
 *  reviews the session transcripts) runs whenever the operator asks — finish is its standard moment. */
export const WORKER_OP_STAGES: Record<WorkerOp, Stage[]> = { implement: ["implement"], review: ["implement", "pre-release"], reflect: ["plan", "implement", "pre-release", "release"] };

/** Default wall-clock budget per op, in minutes. */
export const WORKER_BUDGET_MIN: Record<WorkerOp, number> = { implement: 60, review: 30, reflect: 20 };

/** Times a worker that stopped without its REPORT is told to keep going before the run gives up. */
export const WORKER_NUDGES = 2;

export const clampBudgetMin = (n: unknown, op: WorkerOp, size?: WorkerSize): number => {
	const v = typeof n === "number" && Number.isFinite(n) ? n : defaultBudgetMin(op, size);
	return Math.min(180, Math.max(5, Math.round(v)));
};

/** How much a worker has to read: the transcripts a reflection reviews, the diff a review reads. */
export interface WorkerSize { transcriptBytes?: number; diffLines?: number }

/** The default budget, grown with the work (gh#252). One default for every flow cut a long flow's reflection off
 *  at 20 min three times in a day — it returned nothing and finish removed nothing — and a 1,600-line review ran
 *  its whole 30. A reflection gets 5 min per 250 KB of transcript past the first 250 KB (up to 60); a review
 *  10 min per 500 changed lines past the first 500 (up to 90). An explicit budgetMin always wins. */
export function defaultBudgetMin(op: WorkerOp, size: WorkerSize = {}): number {
	const base = WORKER_BUDGET_MIN[op];
	const steps = (amount: number | undefined, free: number, per: number) => Math.max(0, Math.ceil(((amount ?? 0) - free) / per));
	if (op === "reflect") return Math.min(60, base + 5 * steps(size.transcriptBytes, 250_000, 250_000));
	if (op === "review") return Math.min(90, base + 10 * steps(size.diffLines, 500, 500));
	return base;
}

/** Why an op is not legal for a feature at this stage, or null. */
export function workerOpError(op: string, stage: Stage): string | null {
	if (!op) return `op is missing — pass it as its own field beside note: flow_stage({ op: "implement" | "review" | "reflect", note: "…" }). implement: a worker edits and commits a slice; review: a fresh read-only reviewer; reflect: a fresh reviewer of this session's transcripts`;
	if (op !== "implement" && op !== "review" && op !== "reflect") return `unknown op "${op}" — flow_stage ops: implement (a worker edits and commits a slice), review (a fresh read-only reviewer), reflect (a fresh reviewer of this session's transcripts)`;
	const ok = WORKER_OP_STAGES[op];
	return ok.includes(stage) ? null : `op "${op}" runs at ${ok.join(" or ")} — the feature is at ${stage}`;
}

export interface WorkerBriefInput {
	op: Exclude<WorkerOp, "reflect">;
	slug: string;
	workDir: string;
	/** null = no plan file on disk (a --docs / --patch flow needs none) — the brief says so instead of sending the worker after an ENOENT */
	planFile: string | null;
	defaultBranch: string;
	commits: string; // `git log --oneline <base>..HEAD`
	status: string; // `git status --short`
	/** `green`: the driver's own flow check passed against this exact tree (fingerprint match) — a reviewer reads
	 *  that record instead of re-running the suite (gh#285) */
	checks: { name: string; command: string; green?: boolean }[];
	/** the feature's tmp dir as a literal path: a worker shell has no TMPDIR of its own (gh#281) */
	scratchDir?: string;
	/** the playbook's `flow-worker` lines (gh#201): setup a worker needs before any project check can run */
	preamble?: string[];
	/** a --docs flow: the gates skip every project command, and no setup ran in the worktree — the brief hands out none (gh#211) */
	docs?: boolean;
	/** the playbook's guard rules (gh#214): a worker has no operator, so a `confirm` refusal has no answer — it must know not to try */
	guard?: GuardRules;
	/** the tools the worker session holds (gh#309): other extensions' prompts reach it and may name tools it lacks */
	tools?: string[];
	/** the wall-clock budget in minutes (gh#306): the brief says when to stop probing and write */
	budgetMin?: number;
	note: string;
}

/** The playbook's guard rules as a brief section (gh#214). A worker has no operator: a command a `confirm` rule
 *  matches can never be granted, and the refusal takes the whole bash call down — chained read-only parts too. */
function workerGuardLines(guard: GuardRules | undefined): string[] {
	if (!guard) return [];
	const rows = (rules: GuardRule[]) => rules.map((r) => `  - \`${r.pattern}\`${r.why ? ` — ${r.why}` : ""}`);
	const blocked = [...guard.deny, ...guard.confirm];
	const paths = [...guard.protect, ...guard.forbid];
	if (!blocked.length && !paths.length) return [];
	return [
		"## Guard rules (from the project's playbook)",
		"A guard checks every command and path. You have no operator to ask, so a rule that needs their OK is a refusal for you: do not try the command, and do not work around it (a copy of a file, another directory, a different spelling).",
		...(blocked.length ? ["- Commands matching these patterns (regular expressions) are refused:", ...rows(blocked)] : []),
		...(paths.length ? ["- Paths matching these are not yours to write:", ...rows(paths)] : []),
		"- A refusal stops the whole bash call, so the read-only parts chained with the refused command do not run either: run each probe as its own call.",
		"- A check you could not run because of a rule: name it and the rule under `checks not run:` in the REPORT — never report it as passed.",
		"",
	];
}

/** The facts every worker needs, so the driver's note can be just the slice. The plan path is absolute:
 *  it lives in the MAIN checkout's gitignored .dev-flow/, never inside the worktree. */
export function buildWorkerBrief(o: WorkerBriefInput): string {
	// a read-only reviewer does not own the stack: the health probe answers a question it was told not to touch (gh#285)
	const listed = o.op === "review" ? o.checks.filter((c) => c.name !== "health") : o.checks;
	const checks = listed.length
		? listed.map((c) => `- ${c.name}: \`${c.command}\`${o.op === "review" && c.green ? " — green at this tree per the driver's flow check: do not re-run it" : ""}`).join("\n")
		: "- (the playbook defines no tier-1 commands)";
	const allGreen = o.op === "review" && listed.length > 0 && listed.every((c) => c.green);
	const checksHead =
		o.op === "review"
			? allGreen
				? "- Project checks (all green at this tree per the driver's flow check — do not re-run the suite; reproduce a specific claim with a targeted test instead):"
				: `- Project checks (run only the ones not marked green${o.preamble?.length ? ", in a shell that ran the setup below first" : ""}; a green one ran against this exact tree):`
			: `- Project checks (run them before you report${o.preamble?.length ? ", in a shell that ran the setup below first" : ""}):`;
	const head = [
		`You are a ${o.op === "implement" ? "stage worker implementing a slice" : "fresh, independent reviewer"} for dev-flow feature \`${o.slug}\`.`,
		"",
		"## Facts",
		`- Worktree (your cwd; work only here): ${o.workDir}`,
		o.planFile
			? `- Approved plan (read it first; it is outside the worktree): ${o.planFile}${path.basename(o.planFile) === "proposal.md" ? ` — an OpenSpec change: read design.md, tasks.md and specs/**/spec.md beside it too` : ""}`
			: "- Plan: none — this flow (--docs / --patch) has no plan file by design; judge the work against the task below and the commits",
		`- Branch base: ${o.defaultBranch}`,
		`- Commits on the branch so far:\n${o.commits.trim() ? o.commits.trim().split("\n").map((l) => `  ${l}`).join("\n") : "  (none)"}`,
		`- Uncommitted now: ${o.status.trim() ? `\n${o.status.trim().split("\n").map((l) => `  ${l}`).join("\n")}` : "clean"}`,
		o.docs
			? "- Project checks: none — this is a docs flow. The gates skip the project's commands and no setup ran in this worktree (no installed dependencies): do not install, build or run the test suite; check the docs against the code by reading."
			: `${checksHead}\n${checks}`,
		"- You hold no flow tool: gates, checkpoints and the operator stay with the driving session.",
		...(o.tools?.length ? [`- Your tools are exactly: ${o.tools.join(", ")}. Guidance from elsewhere that names any other tool (compress, a todo list, a subagent) does not apply here — do not call it.`] : []),
		...(o.budgetMin ? [`- Budget: ${o.budgetMin} min, wall clock. Stop investigating by about minute ${Math.max(1, Math.round(o.budgetMin * workerSteerAt(o.op)))} and write the REPORT — a run cut at the budget loses every finding.`] : []),
		// gh#281: TMPDIR is not set in a worker's shell, so "$TMPDIR/x" became "/x"; and a playbook may require
		// scratch elsewhere (inside the worktree, so the toolchain resolves from it) — its rule wins
		`- Scratch: ${o.scratchDir ? `\`${o.scratchDir}\` (the feature's tmp dir — use this path; $TMPDIR is not set in your shell)` : "a `mktemp -d` dir"}; remove what you create. When the project's playbook names another scratch location, the playbook wins.`,
		"",
		...workerGuardLines(o.guard),
		...(o.preamble?.length && !o.docs
			? ["## Setup (from the project's playbook)", "Run these lines in every shell that runs a project check: each bash call is a fresh shell, so prefix the check with them or chain them with `&&`.", "```sh", ...o.preamble, "```", ""]
			: []),
		"## Your task",
		o.note.trim() || "(no note — do what the plan's next unfinished step asks)",
		"",
	];
	const contract =
		o.op === "implement"
			? [
					"## Contract",
					"- Use the edit/write tools for source changes. Commit as you go on the feature branch (small, meaningful commits).",
					...(o.status.trim()
						? [
								"- The uncommitted paths above are the driving session's work in progress, not yours: never stage or commit them. Commit only your own paths by name (`git add <paths>` then `git commit -m … -- <paths>`); never `git add -A`, `git add .` or `git commit -a`. Check `git diff --cached --name-only` before every commit.",
							]
						: []),
					"- Do not stop to narrate — keep working until the slice is done or you are blocked.",
					"- Finish with a final message whose last section starts with a line `REPORT` followed by: done, commits, open items, risks.",
				]
			: [
					"## Contract",
					`- Check, don't fix: read ${o.planFile ? "the plan" : "the task"}, the diff (\`git diff ${o.defaultBranch}...HEAD\`) and the code; run the checks not already green and any probe that proves a claim. Change no files, make no commits.`,
					"- Look for correctness bugs, claims in docs/changelog the code does not back, missing tests for risky paths, and plan items not delivered.",
					...(o.planFile
						? [path.basename(o.planFile) === "proposal.md" ? "- Requirement by requirement: for each ADDED or MODIFIED `### Requirement:` in the change's specs/*/spec.md (by its name, against its scenarios), say where the diff delivers it and which flow-verify step proves it — one line each in a `requirements:` block of the REPORT. A requirement not delivered, or delivered with no step that would catch it breaking, is a finding." : "- Requirement by requirement: for each `R<n>` under the plan's `## Requirements`, say where the diff delivers it and which flow-verify step proves it — one line each in a `requirements:` block of the REPORT. A requirement not delivered, or delivered with no step that would catch it breaking, is a finding."]
						: []),
					"- A project check you could not run (a missing variable, file or service) is not a pass: name it and why under `checks not run:` in the REPORT, and say in the verdict line that the review is read-only for it.",
					"- Finish with a final message whose last section starts with a line `REPORT` followed by: `verdict: PASS` or `verdict: FAIL`, then findings (most severe first, each with file:line and how you proved it).",
				];
	return [...head, ...contract].join("\n");
}

/** A worker turn that ended in a model error (gh#173): the newest assistant message has stopReason
 *  "error". pi has already auto-retried inside the prompt by then, so this is a dead model, not a stall —
 *  nudging it only buys another retry storm. `streak` counts the consecutive trailing error turns. */
export function workerTurnError(messages: readonly unknown[]): { reason: string; message: string; streak: number } | null {
	const turns = messages.filter((m): m is { role: string; stopReason?: string; errorMessage?: string } => !!m && typeof m === "object" && (m as { role?: unknown }).role === "assistant");
	const last = turns.at(-1);
	if (!last || last.stopReason !== "error") return null;
	let streak = 0;
	for (let i = turns.length - 1; i >= 0 && turns[i].stopReason === "error"; i--) streak++;
	return { reason: last.stopReason, message: String(last.errorMessage ?? "").trim() || "(no error message)", streak };
}

/** A reply that ended as a normal stop yet said nothing: no visible text and no tool call (typically a
 *  provider that closed the stream inside the reasoning block). pi reads it as a finished turn and goes idle,
 *  so a flow stops mid-stage with nothing for the operator to answer. Error and aborted ends are not hollow:
 *  pi has its own handling for those. Returns whether the reply carried reasoning, for the note. */
export function hollowStop(message: unknown): { thinking: boolean } | null {
	if (!message || typeof message !== "object") return null;
	const m = message as { role?: unknown; stopReason?: unknown; content?: unknown };
	if (m.role !== "assistant" || m.stopReason !== "stop") return null;
	const parts = Array.isArray(m.content) ? (m.content as { type?: unknown; text?: unknown; thinking?: unknown }[]) : [];
	if (parts.some((p) => p?.type === "toolCall" || (p?.type === "text" && typeof p.text === "string" && p.text.trim()))) return null;
	return { thinking: parts.some((p) => p?.type === "thinking" && typeof p.thinking === "string" && p.thinking.trim() !== "") };
}

/** The note that resumes a hollow stop. The operator sees it too; the model reads it as the next user turn. */
export function hollowStopNote(h: { thinking: boolean }): string {
	return h.thinking
		? "[dev-flow] Your last reply ended inside your reasoning: no answer and no tool call reached the operator. Continue from where your reasoning stopped."
		: "[dev-flow] Your last reply was empty: no answer and no tool call reached the operator. Continue the task.";
}

/** The REPORT section of a worker's final message: everything after the last `REPORT` heading line. */
export function parseWorkerReport(text: string): { found: boolean; body: string; verdict: "PASS" | "FAIL" | null } {
	const lines = (text ?? "").split("\n");
	let at = -1;
	for (let i = lines.length - 1; i >= 0; i--) {
		if (/^\s*[#*_>\s]*REPORT[*_:\s]*$/i.test(lines[i])) { at = i; break; }
	}
	if (at < 0) return { found: false, body: lines.slice(-12).join("\n").slice(-800), verdict: null };
	const body = lines.slice(at + 1).join("\n").trim();
	const v = /verdict\s*[:=]\s*\**\s*(PASS|FAIL)/i.exec(body);
	return { found: true, body, verdict: v ? (v[1].toUpperCase() as "PASS" | "FAIL") : null };
}

/** The nudge a worker gets when its turn ended without the REPORT block. */
export const WORKER_NUDGE = "You stopped before finishing and without the REPORT section. Continue the task now (keep using tools; commit as you go). When it is done — or you are truly blocked — end with the `REPORT` section the contract asks for.";

/** The nudge a read-only worker (review, reflect) gets — it has nothing to commit. */
export const WORKER_NUDGE_READONLY = "You stopped before finishing and without the REPORT section. Continue the task now (keep using tools; change no files). When it is done — or you are truly blocked — end with the `REPORT` section the contract asks for.";

/** Share of the budget at which a worker is steered to wrap up (gh#142's grace, restored for every op). A steer
 *  is delivered between turns, and a read-only worker on a thinking model spends minutes in one turn — the 75%
 *  steer reached the 20-min reflection after the cut (gh#252) — so review and reflect are steered at 60%. */
export const WORKER_STEER_AT = 0.75;
export const workerSteerAt = (op: WorkerOp): number => (op === "implement" ? WORKER_STEER_AT : 0.6);

/** Grace after the hard cut: one REPORT-only prompt, so an interrupted worker hands back what it found. */
export const WORKER_SALVAGE_MS = 3 * 60_000;

/** The steer a worker gets at WORKER_STEER_AT of its budget — wrap up while there is time to. */
export function workerSteer(op: WorkerOp, budgetMin: number): string {
	const left = Math.max(1, Math.round(budgetMin * (1 - workerSteerAt(op))));
	return op === "implement"
		? `Time check: about ${left} min of your ${budgetMin}-min budget are left. Finish the edit in hand, commit what works, and end with the REPORT section now (done, commits, open items, risks) — an honest partial report beats being cut off.`
		: `Time check: about ${left} min of your ${budgetMin}-min budget are left. Stop probing and write the REPORT section now with what you have — rows you could not fully prove say so in their evidence. Being cut off loses every finding.`;
}

/** The visible text of every assistant message, in order (thinking excluded: rows are written, not mused). */
export function assistantTexts(messages: readonly unknown[]): string[] {
	const out: string[] = [];
	for (const m of messages) {
		const msg = m as { role?: string; content?: unknown };
		if (msg?.role !== "assistant") continue;
		if (typeof msg.content === "string") out.push(msg.content);
		else if (Array.isArray(msg.content)) for (const c of msg.content as { type?: string; text?: string }[]) if (c?.type === "text" && c.text) out.push(c.text);
	}
	return out;
}

/** The finding rows a reflection already wrote in any of its messages, as a REPORT body — the last fallback when
 *  the salvage turn returned nothing (gh#252): rows written before the cut are findings, not lost work. A later
 *  row for the same F<n>/O<n> replaces an earlier one. Null when there are none. */
export function recoverReflectRows(texts: readonly string[]): string | null {
	const rows = new Map<string, string>();
	for (const t of texts)
		for (const raw of (t ?? "").split("\n")) {
			const m = /^[\s>*`-]*([FO]\d+)\s*\|/i.exec(raw);
			if (m) rows.set(m[1].toUpperCase(), raw.trim());
		}
	if (!rows.size) return null;
	const body = [...rows.values()].join("\n");
	const parsed = parseReflectReport(body);
	return parsed.findings.length || parsed.open.length ? body : null;
}

/** The prompt an interrupted worker gets once after the hard cut — report only, no more tools. */
export const WORKER_SALVAGE = "Your time budget is spent and your last turn was interrupted. Do not call any more tools. Reply now with only the REPORT section the contract asks for, from what you already found (mark anything unfinished or unproven as such).";

// ------------------------------------------------------------- reflect worker (flow_stage op "reflect")

/** Compact, line-referenced digest of a pi session JSONL for the reflect worker. A driver transcript
 *  runs to megabytes; the worker used to spend half its budget dumping and paging it. The digest keeps
 *  what a reflection looks for — operator messages, flow gate calls and their answers, tool errors,
 *  refusals, repeated commands — each tagged `L<n>` (the JSONL line) so the worker can open the raw
 *  entry when one needs context. Pure: text in, text out. */
export function digestTranscript(jsonl: string, opts: { maxChars?: number } = {}): string {
	const max = opts.maxChars ?? 80_000;
	const clip = (t: string, n: number) => {
		const one = t.replace(/\s+/g, " ").trim();
		return one.length > n ? `${one.slice(0, n)}…` : one;
	};
	const textOf = (c: unknown): string =>
		typeof c === "string" ? c : Array.isArray(c) ? c.filter((b) => b && (b as { type?: string }).type === "text").map((b) => String((b as { text?: unknown }).text ?? "")).join("\n") : "";
	const out: string[] = [];
	const calls = new Map<string, { line: number; name: string; args: string }>();
	const cmdCount = new Map<string, { n: number; first: number }>();
	let entries = 0, toolCalls = 0, errors = 0, first = "", last = "";
	const lines = (jsonl ?? "").split("\n");
	for (let i = 0; i < lines.length; i++) {
		const raw = lines[i].trim();
		if (!raw) continue;
		let e: Record<string, unknown>;
		try { e = JSON.parse(raw); } catch { continue; }
		entries++;
		const L = `L${i + 1}`;
		const ts = typeof e.timestamp === "string" ? e.timestamp : "";
		if (ts) { first ||= ts; last = ts; }
		if (e.type === "compaction") { out.push(`${L} ── compaction (earlier context summarized)`); continue; }
		if (e.type === "custom_message" && e.customType === "flow") { out.push(`${L} /flow → ${clip(textOf(e.content), 400)}`); continue; }
		if (e.type !== "message") continue;
		const m = (e.message ?? {}) as { role?: string; content?: unknown; toolCallId?: string; toolName?: string; isError?: boolean };
		if (m.role === "user") {
			const t = textOf(m.content);
			if (t.trim()) out.push(`${L} OPERATOR: ${clip(t, 900)}`);
		} else if (m.role === "assistant") {
			const blocks = Array.isArray(m.content) ? (m.content as Record<string, unknown>[]) : [];
			const said = blocks.filter((b) => b.type === "text").map((b) => String(b.text ?? "")).join(" ");
			if (said.trim()) out.push(`${L} agent: ${clip(said, 300)}`);
			for (const b of blocks) {
				if (b.type !== "toolCall") continue;
				toolCalls++;
				const name = String(b.name ?? "?");
				const a = (b.arguments ?? {}) as Record<string, unknown>;
				const args = name === "bash" ? String(a.command ?? "") : name === "flow" ? (Array.isArray(a.args) ? (a.args as unknown[]).join(" ") : JSON.stringify(a)) : JSON.stringify(a);
				calls.set(String(b.id ?? ""), { line: i + 1, name, args });
				if (name === "bash") {
					const k = clip(args, 200);
					const c = cmdCount.get(k);
					if (c) c.n++; else cmdCount.set(k, { n: 1, first: i + 1 });
				}
				if (name === "flow" || name === "flow_stage") out.push(`${L} ${name} ${clip(name === "flow" ? args : `${String(a.op ?? "")} ${String(a.note ?? "")}`, 300)}`);
			}
		} else if (m.role === "toolResult") {
			const call = calls.get(String(m.toolCallId ?? ""));
			const name = call?.name ?? m.toolName ?? "?";
			const res = textOf(m.content);
			if (m.isError) {
				errors++;
				// gh#239: a guard block reaches the transcript as an error result whose text is the guard's reason;
				// the operator-ask ones lead with the marker. A successful result is never a guard event, whatever
				// words its output quotes — matching NEEDS-OPERATOR anywhere in a success tagged a grep as a block.
				const guardAsk = name !== "flow" && name !== "flow_stage" && res.trimStart().startsWith(NEEDS_OPERATOR);
				out.push(`${L} ${guardAsk ? "GUARD" : "ERROR"} ${name}${call ? ` (call L${call.line}: ${clip(call.args, 160)})` : ""} → ${clip(res, 400)}`);
			} else if (name === "flow" || name === "flow_stage") {
				out.push(`${L}   ↳ ${clip(res, name === "flow_stage" ? 600 : 400)}`);
			}
		}
	}
	const repeats = [...cmdCount.entries()].filter(([, c]) => c.n >= 3).sort((a, b) => b[1].n - a[1].n).slice(0, 15);
	const head = [
		`digest: ${entries} entries, ${toolCalls} tool calls, ${errors} tool errors${first ? `, ${first} → ${last}` : ""}`,
		"(L<n> = line in the raw JSONL — open it with: sed -n '<n>p' <file> | jq . — only when a row needs context)",
		...(repeats.length ? ["repeated shell commands (≥3×):", ...repeats.map(([k, c]) => `  ×${c.n} from L${c.first}: ${k}`)] : []),
		"",
	];
	let body = out.join("\n");
	if (body.length > max) {
		// keep both ends: the start frames the task, the end holds the release and the operator's last words
		const half = Math.floor(max / 2);
		body = `${body.slice(0, half)}\n… (digest clipped — ${body.length - max} chars dropped from the middle; grep the raw JSONL for that span) …\n${body.slice(-half)}`;
	}
	return [...head, body].join("\n");
}

/** A pi session file and the `parentSession` its header names (line 1 of the JSONL). */
export interface SessionHeaderInfo {
	file: string;
	parentSession?: string;
	name?: string;
}

/** The sub-agent transcripts of a driver session: every session file whose header names the driver
 *  (flow_stage workers are created with parentSession = the driver's file), and their children in
 *  turn. Ordered as found; cycles and the driver itself are never returned. */
export function childSessionFiles(driverFile: string, headers: SessionHeaderInfo[]): SessionHeaderInfo[] {
	const out: SessionHeaderInfo[] = [];
	const seen = new Set<string>([path.resolve(driverFile)]);
	const queue = [path.resolve(driverFile)];
	while (queue.length) {
		const parent = queue.shift()!;
		for (const h of headers) {
			const f = path.resolve(h.file);
			if (seen.has(f) || !h.parentSession || path.resolve(h.parentSession) !== parent) continue;
			seen.add(f);
			out.push(h);
			queue.push(f);
		}
	}
	return out;
}

export interface ReflectBriefInput {
	slug: string;
	root: string;
	today: string;
	driverFile: string | null;
	children: SessionHeaderInfo[];
	reflectionsFile: string;
	items: ReflectItem[];
	projectMd: string;
	version: string | null;
	upstream: string;
	selfRepo: boolean;
	/** open issues on this project's own GitHub repo (the read-time fold), when gh could list them */
	projectIssues?: { repo: string; issues: { number: number; title: string }[] };
	/** the upstream dev-flow repo's issues (all states), prefetched so dedupe is a read, not a gh loop */
	upstreamIssues?: { number: number; title: string; state: string }[];
	/** pre-built transcript digests (driver first), one per transcript, in the feature's scratch dir */
	digests?: { transcript: string; digest: string }[];
	/** the wall-clock budget the worker runs under, in minutes */
	budgetMin?: number;
	note: string;
}

/** The brief for the reflect worker: a fresh, read-only reviewer of the session transcripts. It
 *  classifies, dedupes and recommends; it never writes reflections.md and never files an issue —
 *  the operator decides fold or drop per finding in the driving session. */
export function buildReflectBrief(o: ReflectBriefInput): string {
	const up = o.upstream || "(unknown — say so in the REPORT)";
	const open = o.items.length ? o.items.map((it) => `  r${it.n}. [${it.section}] ${it.line.replace(/^- \[ \] /, "").replace(/^\[r\d+\]\s*/, "")}`).join("\n") : "  (none)";
	const kids = o.children.length ? o.children.map((c) => `  - ${c.file}${c.name ? ` (${c.name})` : ""}`).join("\n") : "  (none — no flow_stage worker ran in this session)";
	const digests = o.digests?.length ? o.digests.map((d) => `  - ${d.digest}  (of ${path.basename(d.transcript)})`).join("\n") : "";
	const upIssues = o.upstreamIssues ? (o.upstreamIssues.length ? o.upstreamIssues.map((i) => `  gh#${i.number} [${i.state.toLowerCase()}] ${i.title}`).join("\n") : "  (none)") : "";
	const budget = o.budgetMin ? `${o.budgetMin} min` : "a fixed wall-clock budget";
	const issues = o.projectIssues ? (o.projectIssues.issues.length ? o.projectIssues.issues.map((i) => `  gh#${i.number} ${i.title}`).join("\n") : "  (none open)") : "";
	return [
		`You are a fresh, independent reviewer of the dev-flow session for feature \`${o.slug}\`: find what went wrong or was slow, and say where each fix belongs.`,
		"",
		"## Facts",
		`- Repo (your cwd): ${o.root} — today is ${o.today}`,
		`- Driver session transcript (read it in full): ${o.driverFile ?? "(unknown — the session is not file-backed; say so and review what you can)"}`,
		`- Sub-agent (flow_stage worker) transcripts:\n${kids}`,
		...(digests
			? [`- **Start here — digests already built for you** (operator messages, flow calls and answers, tool errors, guard refusals, repeated commands; each row tagged L<n> = its line in the raw JSONL). Read these in full; open a raw entry only when a row needs context (sed -n '<n>p' <file> | jq .). Do not re-dump the raw transcripts:\n${digests}`]
			: ["- Transcripts are pi JSONL, one entry per line (type session / message / custom …; messages carry role, content, tool calls and tool results). Skim with jq or grep — e.g. jq -c 'select(.type==\"message\")' <file> — for tool errors, guard or gate refusals, NEEDS-OPERATOR, retries, repeated commands, operator corrections; then read the surrounding entries."]),
		// six closing reviews (Dec 15–18) filed "released but never finished" over the very finish call running them
		"- The driver's last flow call (flow finish, or flow_stage) is the one running you: its result is not in the transcript yet, by design. Never report that call as unanswered, unprocessed or the flow as \"released but never finished\" — the call finishes after your REPORT.",
		`- This project's playbook: ${o.projectMd}`,
		`- This project's reflection queue: ${o.reflectionsFile} — open items:\n${open}`,
		`- dev-flow ${o.version ?? "(version unknown)"}; upstream repo: ${up}${o.selfRepo ? " — this checkout IS dev-flow, so plugin findings are this project's code findings" : ""}`,
		...(o.upstreamIssues && o.upstream
			? [`- Issues on ${o.upstream} (all states) — dedupe plugin findings against this list; cite gh#N when one covers it. Run gh issue view <N> --repo ${o.upstream} only for a likely match:\n${upIssues}`]
			: o.upstream && !o.selfRepo
				? [`- Dedupe plugin findings upstream (read-only): gh issue list --repo ${o.upstream} --state all --search "<keywords>" — cite gh#N when one covers it (fixed / won't-fix / open).`]
				: []),
		...(o.projectIssues ? [`- Open issues on this project's repo ${o.projectIssues.repo}:\n${issues}`] : []),
		"- You hold no flow tool and write nothing: no file edits, no commits, no gh issue create, no scratch dumps outside $TMPDIR. The driving session and the operator decide.",
		"- Your tools are exactly: read, bash. Guidance from elsewhere that names any other tool (compress, a todo list, a subagent) does not apply here — do not call it.",
		`- Budget: ${budget}, wall clock. Aim to write the REPORT by about 60% of it; an interrupted run loses every finding.`,
		"",
		"## Your task",
		o.note.trim() ? `Operator context: ${o.note.trim()}` : "(no extra context from the driver)",
		"1. Review the transcripts for real friction only: wrong turns, repeated failures, misfiring guards or gates, playbook drift, slow paths with an obvious fix. One-off typos, environment hiccups and things already fixed later in the session are not findings. You review the session, not the product: evidence is a transcript line — do not re-audit the project's source to second-guess what the session shipped.",
		`2. Classify each finding: docs — the fix lives only in this project's playbook (project.md) → docs flow; code — the fix touches this project's code (maybe the playbook too) → patch flow; plugin — dev-flow's own behaviour or wording → upstream GitHub issue${o.selfRepo ? " (here: report it as code)" : ""}.`,
		"3. Dedupe each finding against the open items above and the issues; a finding an open item already covers is not new — mark that item recurred instead.",
		"4. Recommend fold (worth recording / filing) or drop (one-off, environmental, operator choice, already covered) with a one-clause reason.",
		"5. Re-check every open item: still-open, fixed (cite where — playbook line, commit, newer dev-flow) or recurred (hit again in this session).",
		"",
		"## Contract",
		"- Check, don't fix: read and run read-only probes only. Change no files, make no commits, file nothing.",
		"- Finish with a final message whose last section starts with a line `REPORT`, then one row per line, pipe-separated, nothing else in the section:",
		"  F<n> | fold|drop | docs|code|plugin | <one-line note, written as the reflection itself> | dup: none|r<open item id>|gh#<N> | why: <reason> | evidence: <transcript file:line or a short quote>",
		"  O<id> | still-open|fixed|recurred | <reason, with evidence>   (<id> is the open item's r<n> above, digits only)",
		"  (no findings → a single line `F0 | none`; no open items → no O rows)",
	].join("\n");
}

export type ReflectKind = "docs" | "code" | "plugin";
export interface ReflectFinding {
	n: number;
	rec: "fold" | "drop";
	kind: ReflectKind;
	note: string;
	dup: string;
	why: string;
	evidence: string;
}
export interface ReflectOpenCheck {
	n: number;
	status: "still-open" | "fixed" | "recurred";
	reason: string;
}

/** Parse the reflect worker's REPORT rows. Malformed rows are skipped — the caller shows the raw
 *  REPORT when nothing parsed, so a sloppy report is never silently lost. */
export function parseReflectReport(body: string): { findings: ReflectFinding[]; open: ReflectOpenCheck[] } {
	const findings: ReflectFinding[] = [];
	const open: ReflectOpenCheck[] = [];
	for (const raw of (body ?? "").split("\n")) {
		const cells = raw.replace(/^[\s>*`-]+/, "").replace(/`+\s*$/, "").split("|").map((c) => c.trim());
		const f = /^F(\d+)$/i.exec(cells[0] ?? "");
		if (f && cells.length >= 4) {
			const rec = cells[1].toLowerCase();
			const kind = cells[2].toLowerCase();
			if ((rec !== "fold" && rec !== "drop") || !["docs", "code", "plugin"].includes(kind) || !cells[3]) continue;
			const field = (k: string) => cells.slice(4).find((c) => c.toLowerCase().startsWith(`${k}:`))?.slice(k.length + 1).trim() ?? "";
			findings.push({ n: Number(f[1]), rec, kind: kind as ReflectKind, note: cells[3], dup: field("dup") || "none", why: field("why"), evidence: field("evidence") });
			continue;
		}
		const o = /^O(\d+)$/i.exec(cells[0] ?? "");
		if (o && cells.length >= 2) {
			const status = cells[1].toLowerCase();
			if (status !== "still-open" && status !== "fixed" && status !== "recurred") continue;
			open.push({ n: Number(o[1]), status, reason: cells.slice(2).join(" | ") });
		}
	}
	return { findings, open };
}

/** A finding as one short operator-facing line: clipped at a word boundary, with any dev-flow command text
 *  spelled as plain words. The view drops a line that names a flow command, so a finding that merely quoted
 *  one (`flow finish` removed nothing) vanished from the list the operator was answering about. */
export function shortFindingNote(note: string, max = 110): string {
	const plain = note
		.replace(/`([^`]*)`/g, "$1")
		.replace(/(^|[\s'"(*_])\/?flow (?=[a-z])/g, "$1")
		.replace(/(^|\s)--(?=[a-z])/g, "$1")
		.replace(/\bflow_stage\b/g, "worker")
		.replace(/\s+/g, " ")
		.trim();
	if (plain.length <= max) return plain;
	const cut = plain.slice(0, max);
	const at = cut.lastIndexOf(" ");
	return `${(at > max * 0.6 ? cut.slice(0, at) : cut).replace(/[\s,;:—-]+$/, "")}…`;
}

/** The fold/drop list the operator answers (gh#260): a short line per finding, the suggested folds first —
 *  grouped by where the fix lives (plugin, playbook, code) — then the suggested drops, so "fold 2" names
 *  something they can read. The full rows (route, dup, why) follow for the agent only. Routes follow where
 *  the fix lives — plugin is always an upstream issue (code in the dev-flow repo itself), never a local row. */
export function renderReflectFindings(r: { findings: ReflectFinding[]; open: ReflectOpenCheck[] }, selfRepo: boolean): string[] {
	const kindOf = (f: ReflectFinding): ReflectKind => (f.kind === "plugin" && selfRepo ? "code" : f.kind);
	const route = (k: ReflectKind) =>
		k === "docs" ? "docs flow · record: flow reflect --playbook" : k === "code" ? "patch flow · record: flow reflect --code" : "upstream GitHub issue · flow reflect --plugin prints the recipe (never a local row)";
	const KIND_LABEL: Record<ReflectKind, string> = { plugin: "plugin (an upstream dev-flow issue)", docs: "playbook (a docs flow)", code: "code (a patch flow)" };
	const out: string[] = [];
	if (r.findings.length) {
		const folds = r.findings.filter((f) => f.rec === "fold");
		const drops = r.findings.filter((f) => f.rec === "drop");
		const nums = (fs: ReflectFinding[]) => fs.map((f) => f.n).join(",");
		out.push(`findings (${r.findings.length}) — suggested: ${[folds.length ? `fold ${nums(folds)}` : "", drops.length ? `drop ${nums(drops)}` : ""].filter(Boolean).join(" · ")}`);
		for (const k of ["plugin", "docs", "code"] as const) {
			const group = folds.filter((f) => kindOf(f) === k);
			if (!group.length) continue;
			out.push(`fold — ${KIND_LABEL[k]}:`);
			for (const f of group) out.push(`  ${f.n}. ${shortFindingNote(f.note)}`);
		}
		if (drops.length) {
			out.push("drop:");
			for (const f of drops) out.push(`  ${f.n}. ${shortFindingNote(f.note)} (${kindOf(f) === "docs" ? "playbook" : kindOf(f)})`);
		}
		out.push(`${AGENT_MARK}finding detail — recommendation · kind → route:`);
		for (const f of r.findings) {
			out.push(`${AGENT_MARK}${f.n}. [${f.rec}] ${f.kind}: ${f.note}`);
			out.push(`${AGENT_MARK}   → ${route(kindOf(f))}${f.dup && f.dup !== "none" ? ` · dup: ${f.dup}` : ""}${f.why ? ` · ${f.why}` : ""}`);
		}
	} else out.push("findings: none");
	if (r.open.length) {
		out.push("open items re-checked:");
		for (const o of r.open) out.push(`  r${o.n} ${o.status}${o.reason ? ` — ${o.reason}` : ""}${o.status === "fixed" ? " → propose the check-off" : o.status === "recurred" ? " → recommend fixing it now" : ""}`);
	}
	return out;
}
