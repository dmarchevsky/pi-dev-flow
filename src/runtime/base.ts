/** dev-flow runtime — Shared runtime: shell, paths, flow state, sessions and claims, skill core, compaction pacing. Moved out of extensions/dev-flow.ts as is (exports added). */
import { exec } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { promisify } from "node:util";
import { compact, SettingsManager, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { isDocPath, parseVersion, checklistPending, claimBlocks, classifyMergeHistory, cmpVersions, detectForge, extractSkillCore, featureBranchPrefix, healthRetry, parseMergeStyle, parseLsRemoteTags, pluginVersion, reflectItems, sessionRunsOlderBuild, listFiles, shouldSelfCompact, sq, featureTmpDir, featureTmpEnv, staleScratch, mainCheckoutRoot, type ReflectItem, type Config, type FeatureRef, type FlowState, type SessionClaim, ensureReflectIds, hangingFlowFindings } from "../core.ts";
import { loadProject, parseProjectMd, setPlaybookKey } from "../projectmd.ts";
import { bashTimeout } from "../timeouts.ts";
import { type RunResult, type Session } from "./checks.ts";
import { GIT_TRACK_NOTE, isSelfRepo } from "./setup.ts";

export const execAsync = promisify(exec);

/** This build's own identity, read once at load: it is what this session's code IS — an update that
 * rewrites the package on disk later does not change the code already running. */
export const SELF_BUILD = pluginVersion(import.meta.dirname);

/** The dev-flow build this session actually loaded — see sessionRunsOlderBuild. The load-time
 * manifest, never a fresh read: re-reading the package after an in-place update reported the NEW
 * version as loaded and the stale one as shipped (lettuce rail-ui-fixes, 0.79.0 → 0.80.0).
 * DEV_FLOW_LOADED_VERSION (read at call time) can stand in for it (the smoke suite runs gates
 * in-process and needs to pretend it is an old session): the override can only ever make a gate more
 * cautious — it never lifts a proof, it turns a release into a warn-and-ask. */
export function loadedVersion(): string | null {
	return process.env.DEV_FLOW_LOADED_VERSION?.trim() || SELF_BUILD.version;
}

/** The dev-flow build this session *should* be running, as the disk describes it, and how to call it.
 * In the dev-flow repo that is the checkout's own manifest: main moves ahead of the installed copy at
 * every release, while `loadedVersion()` and the plugin's own package.json are the same file — so a
 * session running 0.54.0 in a checkout already at 0.58.1 compared equal and nothing anywhere said so.
 * In a normal project the only manifest is the installed package's, which a mid-session update moves. */
export function checkoutBuild(root: string): { version: string | null; dir: string; repo: string; label: string } {
	return isSelfRepo(root)
		? { ...pluginVersion(root), label: "this checkout" }
		: { ...pluginVersion(import.meta.dirname), label: "the dev-flow install" }; // fresh: what the disk ships NOW
}

/** The build this session runs vs the one the disk ships: `behind` is the loaded version when they differ
 *  ("" when current or unknown), `line` the one warning every surface prints for it. */
export function buildSkew(root: string): { disk: ReturnType<typeof checkoutBuild>; behind: string; line: string } {
	const disk = checkoutBuild(root);
	const behind = sessionRunsOlderBuild(loadedVersion(), disk.version);
	return { disk, behind, line: behind ? `this session runs dev-flow ${behind}, ${disk.label} ships ${disk.version ?? "?"} — /reload rebinds session state; only restarting the host swaps the code it runs` : "" };
}

/** Cross-copy registry: one process can register dev-flow more than once (the documented
 * two-sources-at-once hazard: a project dogfood pointer plus an installed copy), and EVERY copy
 * evaluates every guard hook. The flow-tool binding belongs to whichever copy served the call,
 * so the other copy judges from a missing binding — claims on disk (see boundFeature) keep its
 * verdict honest, and these entries let `flow version`, `status` and `start` name the duplicate
 * instead of leaving a misattribution a mystery. Same-process only: it is a globalThis list. */
export interface CopyEntry {
	dir: string;
	version: string | null;
	pid: number;
	at: string;
}
export const COPIES: CopyEntry[] = ((globalThis as { __piDevFlowCopies?: CopyEntry[] }).__piDevFlowCopies ??= []);
export function registerCopy(): void {
	const mine = COPIES.find((r) => r.dir === SELF_BUILD.dir && r.pid === process.pid);
	if (mine) Object.assign(mine, { version: loadedVersion(), at: new Date().toISOString() });
	else COPIES.push({ dir: SELF_BUILD.dir, version: loadedVersion(), pid: process.pid, at: new Date().toISOString() });
}
export function otherCopies(): CopyEntry[] {
	return COPIES.filter((r) => r.pid === process.pid && r.dir !== SELF_BUILD.dir);
}
/** Election: when one process runs several dev-flow copies (the documented two-sources hazard, or a
 *  copy whose loaded code predates an update), only the highest-version copy may judge — stale code
 *  must not veto tool calls with a build nobody reviewed. Node cannot unload a loaded module and pi
 *  cannot unregister its hooks, so silence is the most removal can be from inside the package; only
 *  a host restart truly drops stale code. Equal versions both judge (same code, same verdicts); a
 *  copy whose version cannot be read is never outranked. Gate tool/command handlers stay live on
 *  every copy: the host dispatches a session's flow calls to whichever copy loaded that session,
 *  and staleness there is what the /reload warnings address. */
export function guardsAreMine(): boolean {
	const mine = SELF_BUILD.version;
	if (!mine) return true; // an unreadable version is never outranked
	return !otherCopies().some((r) => r.version && cmpVersions(r.version, mine) > 0);
}
export function copyWarning(): string | null {
	const dup = otherCopies();
	if (!dup.length) return null;
	const verdict = guardsAreMine() ? "this copy is the newest and judges the guards" : "this copy is older and stays silent \u2014 the newest copy judges";
	return `warning: ${dup.length} other dev-flow cop${dup.length === 1 ? "y" : "ies"} registered in this process: ${dup.map((d) => `${d.dir} (${d.version ?? "?"})`).join(", ")} \u2014 this call served by ${SELF_BUILD.dir} (${SELF_BUILD.version ?? "?"}); ${verdict}. Keep only one source you intend; a host restart drops stale code (README: two sources at once)`;
}
/** Test seams the runtime reads; the entry file adds the worker ones and exports the whole set. */
export const baseSeams = { copies: COPIES, skillCore: { value: undefined as string | null | undefined }, bashTimeout: { cap: undefined as number | undefined } };

export interface Ui {
	hasUI: boolean;
	confirm: (title: string, message: string) => Promise<boolean>;
}

export const now = () => new Date().toISOString();

export const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function sh(command: string, cwd: string, timeoutMs = 15 * 60_000, env?: Record<string, string>): Promise<{ ok: boolean; out: string }> {
	try {
		const { stdout, stderr } = await execAsync(command, { cwd, timeout: timeoutMs, maxBuffer: 16 * 1024 * 1024, ...(env ? { env: { ...process.env, ...env } } : {}) });
		return { ok: true, out: `${stdout}\n${stderr}`.trim() };
	} catch (e) {
		const err = e as { stdout?: string; stderr?: string; message?: string };
		return { ok: false, out: `${err.stdout ?? ""}\n${err.stderr ?? ""}`.trim() || String(err.message) };
	}
}

/** origin's URL, or null when the repo has no origin. */
export async function originUrl(root: string): Promise<string | null> {
	const r = await sh("git remote get-url origin", root, 10_000);
	return r.ok && r.out.trim() ? r.out.trim() : null;
}

/** The forge the release machinery targets: the playbook's `forge`, else detected from origin ("self" without one). */
export const forgeOf = (cfg: Config, origin: string | null): string => cfg.forge || detectForge(origin ?? "");

/** The branch's merge base with the default branch (origin's when fetched), or "" when git cannot say. */
export async function mergeBase(cwd: string, defaultBranch: string): Promise<string> {
	const mb = await sh(`git merge-base origin/${sq(defaultBranch)} HEAD 2>/dev/null || git merge-base ${sq(defaultBranch)} HEAD 2>/dev/null || true`, cwd);
	return mb.ok ? mb.out.trim() : "";
}

/** The published pi-dev-flow version (`--check-upstream`), or "" when the registry cannot be asked. */
export async function publishedVersion(root: string): Promise<string> {
	const pub = await sh("npm view pi-dev-flow version", root);
	return pub.ok ? (pub.out.trim().split("\n").pop() ?? "") : "";
}

export const dfDir = (root: string) => path.join(root, ".dev-flow");
/** dev-flow is initiated once the operator playbook exists: before flow init writes project.md the
 *  extension is silent in that folder — no injections, no guards (not even the no-playbook bash-timeout
 *  default), no footer. The flow tool itself stays registered so flow init remains callable. */
export const initiated = (root: string): boolean => existsSync(path.join(dfDir(root), "project.md"));

/** A `--merge=squash` style flag, or null when absent. Returned as the raw string: the caller validates it
 *  with parseMergeStyle so a typo is reported instead of ignored. */
export function flagValue(rest: string[], name: string): string | null {
	for (const a of rest) {
		const m = a.match(new RegExp(`^--${name}=([\\s\\S]+)$`)); // a --brief= value spans lines
		if (m) return m[1];
	}
	return null;
}

/** One cheap first-parent log tells the operator what their repo actually does when a PR merges: merge
 *  commits or one squashed commit per PR. `flow init` and `flow start` ask with this evidence instead of
 *  asking blind; null when there is no default-branch log to read. */
export async function mergeHistoryEvidence(root: string, defaultBranch: string): Promise<{ note: string; recent: "squash" | "merge" | "rebase" | null } | null> {
	const log = await sh(`git log --first-parent -n 40 --format=%p|%s ${sq(`origin/${defaultBranch}`)} 2>/dev/null || git log --first-parent -n 40 --format=%p|%s ${sq(defaultBranch)} 2>/dev/null`, root);
	if (!log.ok || !log.out.trim()) return null;
	const c = classifyMergeHistory(log.out.split("\n"));
	return { note: c.note, recent: c.recent };
}

/** How the forge says the PR landed, when it can be asked — the only way to tell a squash from a rebase,
 *  because both erase the branch's ancestry. null = unaskable (self-hosted, no CLI, no merged PR found). */
export async function forgeMergeStyle(root: string, forge: string, branch: string): Promise<"squash" | "merge" | "rebase" | null> {
	if (!branch) return null;
	// sh() folds stderr into stdout, so a CLI error can arrive where the JSON was expected: parse defensively
	const json = (out: string): unknown | null => {
		try {
			return JSON.parse(out);
		} catch {
			return null;
		}
	};
	if (forge === "github") {
		const pr = await sh(`gh pr list --state merged --head ${sq(branch)} --json number,squashCommit,rebaseCommit,mergeCommit --jq '.[0]'`, root);
		if (!pr.ok || !pr.out.trim() || pr.out.trim() === "null") return null;
		const parsed = json(pr.out.trim()) as { squashCommit?: string | null; rebaseCommit?: string | null; mergeCommit?: string | null } | null;
		return parsed?.squashCommit ? "squash" : parsed?.rebaseCommit ? "rebase" : parsed?.mergeCommit ? "merge" : null;
	}
	if (forge === "gitlab") {
		const mr = await sh(`glab api ${sq(`projects/:id/merge_requests?source_branch=${branch}&state=merged&per_page=1`)}`, root);
		if (!mr.ok || !mr.out.trim() || mr.out.trim() === "[]") return null;
		const list = json(mr.out.trim()) as { squash_commit_sha?: string | null; merge_commit_sha?: string | null }[] | null;
		const parsed = Array.isArray(list) ? list[0] : null;
		return parsed?.squash_commit_sha ? "squash" : parsed?.merge_commit_sha ? "merge" : null;
	}
	return null;
}

/**
 * Write the merge policy into the playbook with a single-line insert — never a draft regeneration, which
 * cannot reproduce hand-written prose and checklist items and would drop them. Validated before it is
 * written and kept as `.bak`, exactly like `flow init --write`. The commit is the playbook chore the guard
 * already blesses, and only when the playbook is the only dirty path: a gate never sweeps someone else's
 * work into a chore commit.
 */
export async function writePlaybookMergePolicy(root: string, style: string): Promise<{ note: string } | { err: string }> {
	const mdFile = path.join(dfDir(root), "project.md");
	if (!existsSync(mdFile)) return { err: "no .dev-flow/project.md to write the policy into — run flow init first" };
	const ins = setPlaybookKey(readFileSync(mdFile, "utf8"), "release", "merge", style);
	if ("error" in ins) return { err: ins.error };
	const parsed = parseProjectMd(ins.text);
	if (parsed.hard.length) return { err: `refusing to write project.md — the result would not parse:\n- ${parsed.hard.join("\n- ")}` };
	copyFileSync(mdFile, `${mdFile}.bak`);
	writeFileSync(mdFile, ins.text);
	const dirty = await sh("git status --porcelain", root);
	const onlyPlaybook = dirty.ok && dirty.out.trim().split("\n").every((l) => l.trim().endsWith(" .dev-flow/project.md"));
	const tracked = (await sh("git ls-files --error-unmatch .dev-flow/project.md", root)).ok;
	let note = `merge = ${style} written to .dev-flow/project.md (${ins.where}; previous copy kept as project.md.bak)`;
	if (tracked && onlyPlaybook) {
		const commit = await sh(`git add -f .dev-flow/project.md && DEV_FLOW_ALLOW_MAIN=1 git commit -q -m ${sq(`playbook: merge policy = ${style}`)}`, root);
		note += commit.ok ? " — committed as a playbook chore" : ` — commit failed (${tail(commit.out)}); commit it yourself`;
	} else note += `. ${GIT_TRACK_NOTE}`;
	return { note };
}

/**
 * Run the health probe with the playbook's wait budget (#42). A service whose readiness lags its
 * container start can never pass a single shot, and hand-writing a poll loop into every playbook was
 * the workaround; the gate waits and says how long it tried. Attempts/schedule: core.healthRetry.
 */
export async function runHealthProbe(cmd: string, cwd: string, waitSec: number, env?: Record<string, string>): Promise<{ ok: boolean; out: string; attempts: number }> {
	const { attempts, delayMs } = healthRetry(waitSec);
	const deadline = Date.now() + waitSec * 1000; // the budget is wall time: a slow probe must not multiply it by its own duration
	let res = { ok: false, out: "" };
	for (let i = 1; ; i++) {
		res = await sh(cmd, cwd, undefined, env);
		if (res.ok || i >= attempts || Date.now() >= deadline) return { ...res, attempts: i };
		await sleep(delayMs);
	}
}

/** Tags to judge a release against: what origin holds — a clone that has not fetched must not get to
 *  decide what is already tagged (#52). Local tags only when there is no remote to ask; null when an
 *  origin exists but could not be asked (offline, no ssh agent) — then local tags must not stand in. */
export async function releaseTags(root: string): Promise<string[] | null> {
	if (!(await originUrl(root))) return (await sh("git tag --sort=-creatordate", root)).out.split("\n").filter(Boolean);
	const remote = await sh("git ls-remote --tags origin", root);
	if (!remote.ok) return null;
	return parseLsRemoteTags(remote.out);
}

export const GATE_HELP =
	"help [--json] | init [--force|--draft|--write <text>|--write-file <path>|--answers key=value…|--answers-file <path>] [--confirmed] [--track] | reflect [<note> [--evidence=<file:line>]|list|plan|tidy|move <id> --playbook|--code|done <id>[,<id>…] [<what>]|reopen <id> [<why>]|defer <id> <why>|--same <id> [<evidence>]] | roadmap [add <text> [--slug=<slug>] [--brief=<notes>|--brief-file=<path>]|pick <n> <slug>|done <n>[,<n>…]|drop <n>[,<n>…]|tidy] | doctor [<issue note>] | guard <command>|--path <file> | status [slug] [--json] | start <slug> [--jira=<KEY>|--no-jira] [--ui|--patch|--docs|--baseline] [--reflections=r<id>,…] [--no-ui --confirmed] [--force] [--merge=squash|merge|rebase|any] [--check-upstream] | use <slug> | jira [status|init [--project=<KEY>] [--types=<A,B>] [--map=<Type>.<stage>=<Status>]… [--mirror=asks|all] [--confirmed]|create [--summary=<text>] [--description=<text>|--description-file=<path>] [--type=<Type>] [--roadmap=<n>[,<n>…]] [--confirmed]|link <KEY>|unlink|check] | test | check | health | review [done <verdict>|--skip] | spec [check|sync] [slug] | approve [--yolo] [--version=patch|minor|major|--no-version] | bump <patch|minor|major|none> [slug] | verify [--yolo] [--port=<n>|--replace] [--version=<kind>|--no-version] | release [--yolo|--version=<kind>|--no-version|--no-fold-check|--no-marker-check] | finish [--yolo] [--no-reflect] [--note=<text>] [--no-artifact-check|--no-release-create] [slug] | abort [slug] [--purge] | version [--check-upstream] — state gates take [slug] and --confirmed (the operator already answered in chat); without it the agent's call returns NEEDS-OPERATOR with the question to ask in chat (it never opens a dialog), and the /flow slash command asks in a dialog — verify without --confirmed rebases a branch that is behind the default branch and deploys for review; --port=<n> / --replace answer its Dev port? question when another flow holds the stack — --ui on start is the agent's call whenever screens change (it only adds the mockup gate); --patch/--docs are proposed at start and granted by the Approve? answer; --no-ui (clearing ui on a plan-stage feature) and --merge=<style> are operator-granted (--confirmed); start refuses until the playbook has a merge policy and writes the answer into project.md — --yolo (with --confirmed) answers that checkpoint and pre-confirms every later one; checks and guardrails stay — approve --confirmed carries the operator's release call on a versioned project: --version=patch|minor|major (the kind of step — the number is counted from the newest tag when the release runs) or --no-version (merge unreleased), asked with Approve?; it is never asked again, and the operator changes it on any later gate call (verify/release take the same flags) or with bump <kind> --confirmed, until the tag is cut — on GitHub release then publishes itself (push, PR, CI wait, merge in the playbook style, annotated tag) and records the release; a 'publish stopped' or 'publish waiting' result is resumed by re-running flow release; publish = manual in the playbook (or another forge) leaves those steps to the agent, and finish records the release (--no-artifact-check / --no-release-create skip a proof on the operator's word) — release --no-version ships merge + changelog only (no bump, tag or forge release); --no-fold-check skips the changelog fold line proofs on the operator's word; --no-marker-check lets a branch add conflict-marker-shaped lines on purpose — finish runs the closing reflection worker first (before removing anything) and stops for the operator's fold/drop; the re-run with --confirmed cleans up; --no-reflect --confirmed skips it on the operator's explicit word (yolo never does), --note= hands the worker the operator's friction notes — release names a session running an older dev-flow build than the disk ships and asks update (/reload) or proceed — recorded, never a block — reflect <note> queues a project suggestion in reflections.md (--playbook = docs-flow fix, --code = patch-flow fix); --plugin never writes — dev-flow feedback goes upstream and it prints the GitHub issue recipe; bare reflect prints the session-reflection protocol (bound: run flow_stage op reflect); list prints open items by id (r<n>: never renumbered), plan groups them into flows with the start command, move <id> re-files one, done <id> checks a fixed one off, reopen <id> brings back one closed by mistake (from the archive too), --same <id> counts a recurrence on its row, defer <id> <why> leaves a row linked to the bound flow open, tidy moves closed ones to reflections-archive.md — start --reflections=<ids> links rows to the flow and finish closes them as fixed by it — roadmap manages .dev-flow/roadmap.md: pick <n> <slug> (or add --slug=) stamps an item for flow start, which seeds the new plan from its brief; finish checks it off; drop <n> removes an item nobody wants any more (done would record it as shipped); <n> is the row number list prints — done leaves the others in place, drop and tidy renumber — a new feature asked for mid-flow is parked there, never as a hand-made .dev-flow/<slug>/; start <slug> --confirmed adopts such a ghost dir — review records the review flow verify requires before it asks Verified? (and flow release before it ships): done <verdict> after the playbook's review step ran inline (a flow_stage review worker records itself); --skip (--confirmed, the operator's Skip review? answer) ships without one; bare review shows what is on record — start --baseline (OpenSpec, the default) is a spec-only flow that captures what the code does today: its change only ADDs requirements, proven by run/test steps against the existing code, and the branch ships openspec/specs/ (spec sync) and release prep, never code — spec (an OpenSpec flow) shows whether the plan's OpenSpec change is folded into openspec/specs/; spec check runs what Approve? would (dev-flow's checks and openspec validate --strict against the baseline) at any stage and records nothing — the dry run, never a hand-staged copy under openspec/changes/; spec sync (implement or pre-release) folds its deltas (and any ## Purpose / ## Where it lives context section a delta spec carries) into the worktree's baseline from the default branch's and commits it — flow release refuses a change whose delta specs moved since — doctor reviews structure, git consistency and open reflections (never writes); doctor <note> prints an investigation brief — abort unbinds and keeps the worktree; abort --purge (--confirmed, the operator's Purge? answer) removes the worktree, branch and feature folder of a dropped feature, never anything on origin — version prints the build the disk ships and any other dev-flow copies in this process (--check-upstream asks the registry)";
export const featDir = (root: string, slug: string) => path.join(dfDir(root), slug);
export const stateFile = (root: string, slug: string) => path.join(featDir(root, slug), "state.json");
export const claimFile = (root: string, slug: string) => path.join(featDir(root, slug), "claim.json");

/** Remove a feature folder, state.json last. A plain recursive rm can delete state.json, then fail on files a
 *  container left behind (owned by root), and leave a ghost no command owns: `flow finish` again says "no state".
 *  Here a child that will not go keeps state.json, so the flow stays visible and a re-run completes.
 *  Returns the paths that stayed (relative to root); empty when the folder is gone. */
export function removeFeatureDir(root: string, slug: string): string[] {
	const dir = featDir(root, slug);
	if (!existsSync(dir)) return [];
	const rel = (p: string) => path.relative(root, p);
	let names: string[];
	try {
		names = readdirSync(dir);
	} catch {
		return [rel(dir)];
	}
	const left: string[] = [];
	for (const name of names) {
		if (name === "state.json") continue;
		try {
			rmSync(path.join(dir, name), { recursive: true, force: true });
		} catch {
			left.push(rel(path.join(dir, name)));
		}
	}
	if (left.length) return left;
	try {
		rmSync(dir, { recursive: true, force: true });
	} catch {
		return [rel(dir)];
	}
	return [];
}

/** What to tell the operator about a feature folder that did not go away, and how to finish the job. */
export function leftoverNote(root: string, left: string[], rerun: string): string {
	return `could not remove ${left.join(", ")} — another user owns files in it (often root, from a container). Remove it by hand: sudo rm -rf ${left.map((p) => sq(path.join(root, p))).join(" ")} — then ${rerun}. state.json stays until then, so the flow stays visible.`;
}

export function readState(root: string, slug: string): FlowState | null {
	let st: FlowState;
	try {
		st = JSON.parse(readFileSync(stateFile(root, slug), "utf8")) as FlowState;
	} catch {
		return null;
	}
	if (st.stage === "plan") st.specs = planFormat(root, st);
	return st;
}

/** The playbook's plan format, re-read only when project.md changes. */
let playbookSpecs: { root: string; mtime: number; specs: "openspec" | "plan" } | null = null;
function playbookFormat(root: string): "openspec" | "plan" {
	let mtime = -1;
	try {
		mtime = statSync(path.join(dfDir(root), "project.md")).mtimeMs;
	} catch {
		/* no playbook: the defaults */
	}
	if (playbookSpecs?.root === root && playbookSpecs.mtime === mtime) return playbookSpecs.specs;
	const specs = loadProject(dfDir(root)).cfg.specs === "plan" ? "plan" : "openspec";
	playbookSpecs = { root, mtime, specs };
	return specs;
}

/** A plan-stage flow's format, settled on every read until `flow approve` stamps it: the plan already on disk
 *  decides (an OpenSpec change's proposal.md, or a plan.md written before a playbook switch — never stranded),
 *  else the playbook (OpenSpec by default). A spec capture is OpenSpec by definition. */
export function planFormat(root: string, st: Pick<FlowState, "slug" | "baseline">): "openspec" | "plan" {
	const dir = path.join(featDir(root, st.slug), "plan");
	if (st.baseline || existsSync(path.join(dir, "proposal.md"))) return "openspec";
	if (existsSync(path.join(dir, "plan.md"))) return "plan";
	return playbookFormat(root);
}

export function writeState(root: string, state: FlowState): void {
	atomicWrite(stateFile(root, state.slug), `${JSON.stringify(state, null, "\t")}\n`);
}

/** Refusals a session hit before any feature was bound to it — a `flow start --patch` refused as operator-granted,
 *  then retried — belong to the feature that start creates next. */
const unboundFriction = new Map<string, number>();

/** Count one refusal or guard block against the session's bound feature (best effort, never throws).
 *  With nothing bound yet, the count waits for the feature the session starts next. */
export function noteFriction(root: string, key: string, by = 1): void {
	try {
		const st = boundFeature(root, key);
		if (!st) {
			if (by) unboundFriction.set(key, (unboundFriction.get(key) ?? 0) + by);
			return;
		}
		const total = by + (unboundFriction.get(key) ?? 0);
		unboundFriction.delete(key);
		if (!total) return;
		st.friction = (st.friction ?? 0) + total;
		writeState(root, st);
	} catch {
		/* a counter must never fail the call it watches */
	}
}

/** Replace a file in one move. Gates write state after every check, and a kill in the middle left a
 *  truncated state.json — which reads as "no such feature", silently orphaning the worktree, the plan
 *  and every recorded check, with the folder gitignored so nothing else could restore it. */
export function atomicWrite(file: string, text: string): void {
	const tmp = `${file}.tmp`;
	writeFileSync(tmp, text);
	renameSync(tmp, file);
}

/** Session bindings: one flow per pi session; persisted per session branch via appendEntry.
 *  Module-level means shared by every session in the process — pi runs many sessions inside one Node
 *  process (pi-web's agent lives in the server) — so every key here is a session identity and every
 *  entry is released when that session ends (see releaseSession). */
export const bindings = new Map<string, string | null>();
// Two identities are possible: pi's session id, or — when the host hands out none — the working
// directory. Both are prefixed, because a claim written under the directory identity is not a session:
// two pi sessions sharing one directory share that key, and `cwd:` in a claim file says so out loud
// instead of reading like a session that went missing.
export const sessionKey = (ctx: { cwd: string; sessionManager?: { getSessionId(): string } }): string =>
	ctx.sessionManager?.getSessionId() ? `sid:${ctx.sessionManager.getSessionId()}` : `cwd:${ctx.cwd}`;
/** Sessions with a dev-flow-initiated compaction in flight (prevents stacked compactions). */
export const compacting = new Set<string>();
/** Sessions whose compaction summary dev-flow is writing right now (session_before_compact) — its own guard:
 *  `compacting` is set by dev-flow's idle compaction, which the takeover must still write. */
export const takingOver = new Set<string>();
/** Sessions that already received the skill's always-on core this session. The `dev-flow-skill`
 *  entry records the injection in the session branch, so /reload, resume and fork restore the fact
 *  instead of paying ~1k tokens a second time. */
export const coreInjected = new Set<string>();
/** Sessions whose last compaction dropped the core out of context — the next run pays it once more. */
export const coreStale = new Set<string>();
/** The last stage context each session was handed. The context rides a hidden message on every run, and
 *  a long session at one stage used to carry the same ~200-word note dozens of times: an unchanged one
 *  is now one line. Cleared by a compaction (the summary may have dropped it) and by a reload. */
export const lastContext = new Map<string, string>();
/** The skill dir of THIS loaded copy: the copy a session runs and a development checkout can be
 *  different installs, so playbook paths resolve from the code actually loaded — never from cwd. */
export const SKILL_DIR = path.join(import.meta.dirname, "..", "..", "skills", "dev-flow");
export let skillCoreCache: string | null | undefined;
/** The core block between SKILL.md's markers, read once per process (/reload reloads the module
 *  and picks up edits). Null — no file, no markers, empty core — leaves every message exactly as it
 *  was: a copy shipped without its skill must not take the guards, or the run, down. */
export function skillCore(): string | null {
	// Seam first: a test cannot ship a copy of the package with its skills/ directory deleted.
	if (baseSeams.skillCore.value !== undefined) return baseSeams.skillCore.value;
	if (skillCoreCache === undefined) {
		try {
			skillCoreCache = extractSkillCore(readFileSync(path.join(SKILL_DIR, "SKILL.md"), "utf8"));
		} catch {
			skillCoreCache = null;
		}
	}
	return skillCoreCache;
}

/** Seam for the takeover's summarize call (pi's own compact()); tests replace `.run` — mutable object stands in for ESM mocking. */
export const compactionTakeover: { run: typeof compact } = { run: compact };

/** Marks the before_agent_start pass that already wrote this run's [dev-flow] line — see the claim in that handler. */
export const CONTEXT_EMITTED = Symbol.for("pi-dev-flow.context-emitted");

/** Every feature with a state file — finish deletes the state, so whatever is on disk is unfinished. */
export function unfinishedStates(root: string): FlowState[] {
	if (!existsSync(dfDir(root))) return [];
	return readdirSync(dfDir(root), { withFileTypes: true })
		.filter((d) => d.isDirectory())
		.map((d) => readState(root, d.name))
		.filter((s): s is FlowState => !!s);
}

/** Open items of the agent's suggestion queue (.dev-flow/reflections.md), each with its section. */
export const readReflections = (root: string): ReflectItem[] => reflectItems(readReflectionsText(root));

/** Where `flow reflect tidy` moves closed rows — kept, so a mistaken close can be reopened and ids are never reused. */
export const reflectArchiveFile = (root: string) => path.join(dfDir(root), "reflections-archive.md");
export const readReflectArchive = (root: string): string => {
	const f = reflectArchiveFile(root);
	return existsSync(f) ? readFileSync(f, "utf8") : "";
};

/** Raw reflections.md content — the closed-item count needs the checked lines the open-only reader drops. Every
 *  read gives rows without an id their stable one (gh#263) and saves it: the ledger is dev-flow's, and a number
 *  printed from it has to name the same row on the next call. */
export const readReflectionsText = (root: string): string => {
	const f = path.join(dfDir(root), "reflections.md");
	if (!existsSync(f)) return "";
	const text = readFileSync(f, "utf8");
	const withIds = ensureReflectIds(text, readReflectArchive(root));
	if (withIds !== text) {
		try { writeFileSync(f, withIds); } catch { /* read-only checkout: the ids still number this read */ }
	}
	return withIds;
};

export const roadmapFile = (root: string) => path.join(dfDir(root), "roadmap.md");
export const readRoadmap = (root: string): string => {
	const f = roadmapFile(root);
	return existsSync(f) ? readFileSync(f, "utf8") : "";
};

/** The session's feature — explicit bindings only: flow start/flow use bind, resume restores from session
 *  history. Never binds on its own: an unbound session stays unbound however few features are unfinished,
 *  and reading it must never claim anything. The claim on disk IS the persisted binding — bind() stamps the
 *  session key into claim.json — so trust the disk after the in-memory map: a second registered dev-flow
 *  copy (both copies evaluate the guard hooks) or a re-instantiated module then attributes the session's
 *  own feature from disk instead of misjudging with stage null. */
export function boundFeature(root: string, key: string): FlowState | null {
	const bound = bindings.get(key);
	if (bound) {
		const s = readState(root, bound);
		if (s) return s;
	}
	return unfinishedStates(root).find((s) => readClaim(root, s.slug)?.key === key) ?? null;
}

export function readClaim(root: string, slug: string): SessionClaim | null {
	try {
		return JSON.parse(readFileSync(claimFile(root, slug), "utf8")) as SessionClaim;
	} catch {
		return null;
	}
}

export const writeClaim = (root: string, slug: string, key: string) =>
	atomicWrite(claimFile(root, slug), `${JSON.stringify({ key, pid: process.pid, at: now() })}\n`);

/** Let go of everything one session held. In a shared-process host the pid on a claim is the server's and
 *  never dies, so a claim left behind by a finished session keeps refusing every later session with
 *  "claimed by another live session" — the lock has to end with the session that wrote it. Idempotent:
 *  shutdown, reload and process exit can converge on this path. */
export function releaseSession(root: string, key: string): void {
	bindings.delete(key);
	compacting.delete(key);
	takingOver.delete(key);
	coreInjected.delete(key);
	coreStale.delete(key);
	if (!existsSync(dfDir(root))) return;
	for (const d of readdirSync(dfDir(root), { withFileTypes: true })) {
		if (!d.isDirectory()) continue;
		if (readClaim(root, d.name)?.key === key) rmSync(claimFile(root, d.name), { force: true });
	}
}

/** A lone unfinished feature another live session holds — lets the unbound-context message name it and offer the explicit takeover. */
export function claimBlocker(root: string, key: string): { state: FlowState; claim: SessionClaim } | null {
	const un = unfinishedStates(root);
	if (un.length !== 1) return null;
	const claim = readClaim(root, un[0].slug);
	return claim && claimBlocks(claim, key) ? { state: un[0], claim } : null;
}

/** Flow-aware focus for any compaction dev-flow initiates — state lives on disk, the summary must not invent it. */
export const flowCompactInstructions = (st: FlowState) =>
	`dev-flow feature "${st.slug}", stage "${st.stage}" — flow state is persisted on disk (state.json, plan/). Preserve verbatim: operator answers not yet recorded by a gate, reasons for uncommitted changes, and the exact next action from the last exchange.`;

/**
 * Flow-aware self-compaction while the session is idle: when a run settles, and after the operator's own
 * /flow command. Only fires within COMPACT_MARGIN of pi's own threshold (computed with the *effective*
 * reserveTokens — settings + model overrides, like pi does) and never while chat-only state is pending
 * (open dialog, undigested plan) — see shouldSelfCompact. Doing it now saves the operator's next message
 * the wait for pi's pre-prompt compaction.
 *
 * Never while the agent runs: pi's compact() opens with abort(), which stopped the run and left a yolo flow
 * idle until the operator spoke (lettuce, four times). Mid-run, pi compacts between turns by itself without
 * stopping anything, and the session_before_compact takeover makes that summary flow-aware.
 */
export function maybeCompactNow(ctx: ExtensionContext, root: string): void {
	if (!initiated(root)) return;
	if (!(ctx.isIdle?.() ?? true)) return;
	const u = ctx.getContextUsage?.(); // minimal/fake contexts may lack usage info — treat as unknown
	if (!u || u.tokens === null) return;
	const key = sessionKey(ctx);
	const st = boundFeature(root, key);
	if (!st) return;
	let reserve: number;
	try {
		const settings = SettingsManager.create(ctx.cwd); // throws on a malformed compaction setting — pi surfaces that itself; we just stay out
		if (!settings.getCompactionEnabled()) return; // operator turned auto-compaction off — don't do it behind their back
		reserve = settings.getCompactionReserveTokens(ctx.model);
	} catch {
		return;
	}
	const cfg = loadProject(dfDir(root)).cfg;
	const decision = {
		tokens: u.tokens,
		contextWindow: u.contextWindow,
		stage: st.stage,
		planFiles: listFiles(path.join(featDir(root, st.slug), "plan")).length,
		checklistPending: checklistPending(cfg, st, st.stage),
		compacting: compacting.has(key),
	};
	if (!shouldSelfCompact(decision, reserve)) return;
	compacting.add(key);
	const done = () => compacting.delete(key);
	try {
		ctx.compact({ customInstructions: flowCompactInstructions(st), onComplete: done, onError: done });
	} catch {
		done(); // a throw before the run started must not leave the flag set: that switched off self-compaction and the takeover for the rest of the session
	}
}

export function featureRefs(root: string): FeatureRef[] {
	return unfinishedStates(root).map((s) => ({ state: s, worktreeAbs: s.worktree ? path.resolve(root, s.worktree) : null }));
}

export function worktreeAbs(root: string, state: FlowState): string | null {
	return state.worktree ? path.resolve(root, state.worktree) : null;
}

/** Where a gate that rewrites the playbook writes it (gh#352): the bound docs or patch flow's own worktree copy, so
 *  the change rides that flow's PR; the main checkout's copy when no flow is bound. Bound to any other flow, a
 *  playbook change is refused here — it belongs in a docs flow, and the main checkout stays clean mid-flow. */
export function playbookTarget(root: string, bound: string | null): { file: string; cwd: string; inWorktree: boolean } | { error: string } {
	const main = { file: path.join(dfDir(root), "project.md"), cwd: root, inWorktree: false };
	const st = bound ? readState(root, bound) : null;
	if (!st) return main;
	const wt = worktreeAbs(root, st);
	if ((st.docs || st.patch) && wt && existsSync(path.join(wt, ".dev-flow", "project.md"))) return { file: path.join(wt, ".dev-flow", "project.md"), cwd: wt, inWorktree: true };
	return { error: `this session is bound to ${st.slug}, ${st.docs || st.patch ? "whose worktree has no .dev-flow/project.md yet (approve it first)" : "a feature flow"} — a playbook change rides a docs flow's PR: flow start <slug> --docs, approve it, then run this there (or flow use another flow)` };
}

/** Git-level consistency probes for the doctor: orphan worktrees/branches, features missing their worktree. */
/** Orphan worktrees under .dev-flow/ (no flow owns them, typically made by hand with git worktree add) that hold
 *  nothing to lose: a clean tree on a branch already merged into origin/<default>, proved by ancestry or, for a
 *  squash merge, by the forge. Everything else stays a doctor finding. */
export async function mergedOrphanWorktrees(root: string, defaultBranch: string, forge: string): Promise<{ wt: string; branch: string }[]> {
	const raw = await sh("git worktree list --porcelain", root);
	if (!raw.ok) return [];
	const owned = new Set(unfinishedStates(root).map((f) => (f.worktree ? path.resolve(root, f.worktree) : "")));
	const df = path.resolve(dfDir(root)) + path.sep;
	const out: { wt: string; branch: string }[] = [];
	for (const block of raw.out.split(/\n\s*\n/)) {
		const wt = block.match(/^worktree (.+)$/m)?.[1]?.trim();
		const branch = block.match(/^branch refs\/heads\/(.+)$/m)?.[1]?.trim();
		if (!wt || !branch || !path.resolve(wt).startsWith(df) || owned.has(path.resolve(wt)) || !existsSync(wt)) continue;
		const status = await sh("git status --porcelain", wt);
		if (!status.ok || status.out.trim()) continue;
		let merged = (await sh(`git merge-base --is-ancestor ${sq(`refs/heads/${branch}`)} ${sq(`refs/remotes/origin/${defaultBranch}`)}`, root)).ok;
		if (!merged && forge) merged = (await forgeMergeStyle(root, forge, branch)) !== null;
		if (merged) out.push({ wt: path.resolve(wt), branch });
	}
	return out;
}

/** Remove what mergedOrphanWorktrees found: the worktree, its local branch, and its .dev-flow/<name>/ folder once
 *  that holds nothing else. Returns one note per worktree. */
export async function sweepMergedOrphans(root: string, found: { wt: string; branch: string }[]): Promise<string[]> {
	const notes: string[] = [];
	for (const { wt, branch } of found) {
		const rel = path.relative(root, wt);
		const rm = await sh(`git worktree remove ${sq(wt)}`, root);
		if (!rm.ok) {
			notes.push(`${rel} kept — git worktree remove failed: ${tail(rm.out)}`);
			continue;
		}
		// merged is proved; a squash merge is not an ancestor, so -d would refuse
		const br = await sh(`git branch -D ${sq(branch)}`, root);
		const parent = path.dirname(wt);
		if (path.dirname(parent) === path.resolve(dfDir(root)) && existsSync(parent) && !readdirSync(parent).length) rmSync(parent, { recursive: true, force: true });
		notes.push(`${rel} (branch ${branch}${br.ok ? ", deleted" : ", could not be deleted"})`);
	}
	return notes;
}

export async function gitConsistency(root: string, cfg: Config, boundSlug?: string | null): Promise<string[]> {
	const feats = unfinishedStates(root);
	const out: string[] = [];
	const wtRoot = path.resolve(root, cfg.worktreeDir.split("{")[0]);
	const owned = new Set(feats.map((f) => (f.worktree ? path.resolve(root, f.worktree) : "")));
	const wtRaw = await sh("git worktree list --porcelain", root);
	if (wtRaw.ok)
		for (const line of wtRaw.out.split("\n")) {
			if (!line.startsWith("worktree ")) continue;
			const abs = path.resolve(line.slice(9).trim());
			if (abs !== path.resolve(root) && abs.startsWith(wtRoot) && !owned.has(abs)) out.push(`orphan worktree ${path.relative(root, abs)} — no feature owns it: git worktree remove --force ${sq(path.relative(root, abs))} (--force: git refuses a worktree with changes or untracked files; then git worktree prune)`);
		}
	const ownedBr = new Set(feats.map((f) => f.branch));
	const brRaw = await sh(`git branch --list ${sq(`${featureBranchPrefix(cfg)}*`)}`, root);
	if (brRaw.ok)
		// git marks the current branch with "* " and a worktree-checked-out one with "+ " — strip both, or an active feature's own branch never matches ownedBr
		for (const b of brRaw.out.split("\n").map((x) => x.replace(/^[*+]?\s+/, "").trim()).filter(Boolean)) {
			if (!ownedBr.has(b)) out.push(`orphan branch ${b} — no unfinished feature owns it (git branch -D ${b})`);
		}
	// an aborted feature is a designed state, not drift: the abort echo tells the operator to remove
	// the worktree by hand, and the stamp keeps that cleanup from being re-reported forever (gh#138)
	for (const f of feats) if (f.worktree && !f.aborted && !existsSync(path.resolve(root, f.worktree))) out.push(`feature ${f.slug} (${f.stage}) has no worktree at ${f.worktree}`);
	// flows left hanging: released but never finished (🏁), or idle for weeks — nothing else says so once the session that
	// ran them is gone. The session's own flow is not one: its release checklist runs flow doctor before its finish.
	out.push(...hangingFlowFindings(feats.filter((f) => f.slug !== boundSlug).map((state) => ({ state, changedMs: existsSync(stateFile(root, state.slug)) ? statSync(stateFile(root, state.slug)).mtimeMs : Date.now() })), Date.now()));
	// the playbook belongs in git — an untracked project.md is invisible to teammates and lost on machine changes
	if (existsSync(path.join(root, ".dev-flow", "project.md")) && !(await sh("git ls-files --error-unmatch -- .dev-flow/project.md", root)).ok)
		out.push('.dev-flow/project.md is not tracked in git — track it: git add -f .dev-flow/project.md && DEV_FLOW_ALLOW_MAIN=1 git commit -m "track project.md" (force: a root .gitignore may exclude .dev-flow/ wholesale; the env prefix is for the installed hook — dev-flow allows a main commit whose only change is the playbook)');
	// its ignore file too: untracked, it ignores itself, and a fresh clone comes back without it — every feature
	// dir then reads as uncommitted work (a gate restores the file, but only tracking keeps it across clones)
	else if (existsSync(path.join(root, ".dev-flow", "project.md")) && !(await sh("git ls-files --error-unmatch -- .dev-flow/.gitignore", root)).ok)
		out.push('.dev-flow/.gitignore is not tracked in git — a fresh clone loses it and every feature dir shows as uncommitted work; track it: git add -f .dev-flow/.gitignore, then (a separate call — the file ignores itself, so it shows as a playbook chore only once staged) DEV_FLOW_ALLOW_MAIN=1 git commit -m "track .dev-flow/.gitignore" -- .dev-flow/.gitignore');
	return out;
}

/** A docs flow's changed paths that are not documentation, recorded on its state (FlowState.docsCode): the branch
 *  against the default branch plus the uncommitted tree. Best effort — a git that cannot answer leaves it as is. */
export async function refreshDocsCode(root: string, state: FlowState, cfg: Config): Promise<void> {
	if (!state.docs || !state.worktree) return;
	const cwd = gateCwd(root, state);
	const base = await sh(`git merge-base HEAD ${sq(cfg.defaultBranch)}`, cwd);
	if (!base.ok) return;
	const committed = await sh(`git diff --name-only ${sq(base.out.trim())} HEAD`, cwd);
	const dirty = await sh("git status --porcelain", cwd);
	if (!committed.ok) return;
	const paths = [...committed.out.split("\n"), ...(dirty.ok ? dirty.out.split("\n").map((l) => l.slice(3)) : [])].map((p) => p.trim()).filter(Boolean);
	const code = [...new Set(paths.filter((p) => !isDocPath(p)))];
	const before = JSON.stringify(state.docsCode ?? []);
	if (code.length) state.docsCode = code;
	else delete state.docsCode;
	if (JSON.stringify(state.docsCode ?? []) !== before) writeState(root, state);
}

/** Where feature commands run: the feature worktree once it exists (that is where the
 *  code under test lives), else the main checkout. Keeps gates off the main branch. */
/** The version `file` under `dir` says, or null when it is missing or unparsable. */
export function manifestAt(dir: string, file: string): string | null {
	const f = path.join(dir, file);
	return existsSync(f) ? parseVersion(file, readFileSync(f, "utf8")) : null;
}

/** Records the operator's release call — a kind of step, never a number. `versionFrom` (the manifest it was made
 *  over) only feeds the hint's "as things stand" number; the gates count from the newest tag. The caller writes state. */
export function recordReleaseCall(root: string, state: FlowState, cfg: Config, choice: string): void {
	if (choice !== state.versionChoice || !state.versionFrom) {
		const from = cfg.versioning.file ? manifestAt(gateCwd(root, state), cfg.versioning.file) : null;
		if (from) state.versionFrom = from;
	}
	state.versionChoice = choice;
	if (choice === "unreleased") state.noVersion = true;
	else delete state.noVersion;
}

export function gateCwd(root: string, state: FlowState): string {
	const wt = worktreeAbs(root, state);
	return wt && existsSync(wt) ? wt : root;
}

/** TMPDIR for the project commands a gate runs: the feature's own scratch dir, removed at finish —
 *  a test suite's mkdtemp fixtures no longer pile up in the OS temp dir. */
export function featureEnv(root: string, state: FlowState): Record<string, string> {
	const dir = featureTmpDir(dfDir(root), state.slug);
	mkdirSync(dir, { recursive: true });
	return featureTmpEnv(dir);
}

/** gh#243: drop stale mktemp leftovers from the feature's scratch dir (staleScratch decides which). Run where a
 *  gate runs the project's commands; best effort — a sweep that cannot read or remove something skips it. */
export function sweepScratch(root: string, state: FlowState, now = Date.now()): number {
	const dir = featureTmpDir(dfDir(root), state.slug);
	let entries: { name: string; mtimeMs: number }[] = [];
	try {
		entries = readdirSync(dir).map((name) => { try { return { name, mtimeMs: statSync(path.join(dir, name)).mtimeMs }; } catch { return { name, mtimeMs: now }; } });
	} catch { return 0; }
	let n = 0;
	for (const name of staleScratch(entries, now)) {
		try { rmSync(path.join(dir, name), { recursive: true, force: true }); n++; } catch { /* in use or not ours: leave it */ }
	}
	return n;
}

/** Per-cwd cache of the main checkout a linked worktree belongs to (null = not a linked worktree) —
 *  every hook resolves its root through flowRoot, so git is asked once per directory. */
export const mainCheckoutCache = new Map<string, string | null>();

/** The root whose .dev-flow/ is the flow truth for a session cwd. A feature worktree is a linked git
 *  worktree whose tracked .dev-flow/ holds only project.md — state, claims and plans live in the main
 *  checkout. Judging a session by its own cwd found no features and every guard answered "no active
 *  flow". So a linked worktree resolves to its main checkout when that checkout is initiated. */
export async function flowRoot(cwd: string): Promise<string> {
	if (!mainCheckoutCache.has(cwd)) {
		const r = await sh("git rev-parse --path-format=absolute --git-dir --git-common-dir", cwd);
		const [gitDir, common] = r.ok ? r.out.split("\n").map((l) => l.trim()) : [];
		const linked = !!gitDir && !!common && path.resolve(gitDir) !== path.resolve(common);
		mainCheckoutCache.set(cwd, linked ? mainCheckoutRoot(cwd, common) : null);
	}
	const main = mainCheckoutCache.get(cwd);
	return main && initiated(main) ? main : cwd;
}

export async function currentBranch(root: string): Promise<string> {
	const r = await sh("git branch --show-current", root);
	return r.ok ? r.out.split("\n")[0] : "";
}

export function needState(root: string, sess: Session, slugArg?: string): { state: FlowState | null; err?: RunResult } {
	// no implicit feature: gates run on this session's binding or an explicit slug — never on "the one
	// feature left", which is how an unbound session would end up steering a flow it never took
	const slug = slugArg ?? sess.slug;
	if (!slug) {
		const un = unfinishedStates(root);
		if (!un.length) return { state: null, err: { text: "no unfinished features — flow start <slug> [--ui]", isError: true } };
		return { state: null, err: { text: `nothing bound — flow use <slug> or pass an explicit slug (unfinished: ${un.map((s) => s.slug).join(", ")})`, isError: true } };
	}
	const state = readState(root, slug);
	if (!state) return { state: null, err: { text: `no state for feature ${slug}`, isError: true } };
	// passing a slug is not a takeover: a live session that holds the claim drives its gates, or the two
	// sessions overwrite one state file (last write wins) while both believe they own the stage.
	const claim = readClaim(root, slug);
	if (sess.slug !== slug && claimBlocks(claim, sess.key))
		return { state: null, err: { text: `${slug} is claimed by another live session (pid ${claim!.pid}) — flow use ${slug} takes it over explicitly`, isError: true } };
	return { state };
}

export function tail(out: string, n = 15): string {
	const lines = out.split("\n").filter(Boolean);
	return lines.length > n ? `…(${lines.length - n} lines)…\n${lines.slice(-n).join("\n")}` : out;
}

// ------------------------------------------------------------------ extension

/** The pi-web chip keys a session has painted, oldest first, the current one last: the chip's label IS the
 *  widget key, so it changes with the footer text and the old ones must be cleared. Every repaint re-sends
 *  the clear for each old key, not just once: pi-web delivers a clear to the browser only over a live
 *  event stream and does not re-sync widgets on reconnect, so a phone that was backgrounded across a stage
 *  change kept the old chip beside the new one (one per missed stage). Clearing a key the browser no
 *  longer has is a no-op, and the next repaint after reconnect retracts what was missed. Bounded to
 *  CHIP_KEY_HISTORY keys. Per session, not per process — one pi-web server repaints many sessions, and a
 *  shared slot let session B's repaint overwrite A's key. On globalThis so a /reload or a duplicate copy
 *  still knows what was painted (a new name: older copies kept a single string per session there). */
export const WEB_CHIP_KEYS: Map<string, string[]> = ((globalThis as { __piDevFlowChipKeyHistory?: Map<string, string[]> }).__piDevFlowChipKeyHistory ??= new Map());
export const CHIP_KEY_HISTORY = 8;
/** The previous copy's single-key slot, read once per session so the first repaint after an upgrade still
 *  retracts the chip that copy painted. */
export const LEGACY_CHIP_KEYS: Map<string, string> | undefined = (globalThis as { __piDevFlowChipKeys?: Map<string, string> }).__piDevFlowChipKeys;

/** Next chip-key history for a repaint: every key except the current one is to be cleared (again), and
 *  the current key moves to the end. `key` undefined (uninitiated folder) clears them all. Pure. */
export function nextChipKeys(prev: readonly string[], key: string | undefined): { clear: string[]; keys: string[] } {
	const clear = prev.filter((k) => k !== key);
	return { clear, keys: key === undefined ? clear.slice(-CHIP_KEY_HISTORY) : [...clear, key].slice(-CHIP_KEY_HISTORY) };
}
