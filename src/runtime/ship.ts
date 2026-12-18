/** dev-flow runtime — The gates that ship: verify, release, release-done, finish. Moved out of extensions/dev-flow.ts as is (exports added). */
import { changeContext, changeErrors, openTasksNote } from "../openspec.ts";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isOpenspecFlow, readPlan } from "./plandoc.ts";
import { archiveInto, baselineDigests, baselineTree, capabilityNotes, changeDigest, ensureOpenspecSetup, foldDigest, validateChange } from "./openspec.ts";
import { baselineStray, missingTestName, isPrepFile, OPENSPEC_BASELINE, specFlow, foldCallError, nonBehaviourPath, skipsChecks, applicableItems, changelogVersionsBetween, normalizeReleaseBody, pendingEntryLines, pickReleaseNotes, checklistHash, checklistPending, cmpVersions, freshenChecks, healthProbe, mergeShapeProof, preReleaseGate, reflectionNudges, conflictMarkerLines, isReleaseOnly, looksLikeShellError, needsOperator, NEEDS_OPERATOR, newestTaggedVersion, nextHint, releaseGate, parseVersion, roadmapDoneForSlug, sq, tagNotesCommand, verifyGate, versionTagGate, servedBuildMatches, prepFiles, versionArg, playbookVersionChoice, describeVersionChoice, majorBump, releaseCallQuestion, releaseCallProof, cmpRelease, versionCore, resolvedDevEnv, reviewOwed, localDefaultAhead, failTail, operatorDirt, deployScope, noDeployPath, perFlowDev, tierOneChecks, type DeployScope, describeItem, owedChecks, parseSpec, specDrift, type VerifyItem } from "../core.ts";
import type { Config, FlowState } from "../core.ts";
import { AGENT_MARK } from "../present.ts";
import { manifestAt, recordReleaseCall, refreshDocsCode, buildSkew, copyWarning, currentBranch, featDir, flagValue, leftoverNote, removeFeatureDir, forgeMergeStyle, forgeOf, gateCwd, mergeBase, needState, now, originUrl, readReflectionsText, readRoadmap, readState, releaseTags, roadmapFile, sh, tail, worktreeAbs, writeState } from "./base.ts";
import { type RunResult, acquireDevLock, changedPaths, claimInstance, readPlanVerify, ago, releaseDevLock, releaseDevSlot, updateDevPorts, keepThroughPrep, branchState, catchUp, describeBranchState, devEnv, devPortOf, devSlotCheck, healthRerunsAfterDeploy, pendingChecks, probeHealth, readDevPorts, runChecks, slotKey, triedNote, unreleasedOnMain, worktreeFingerprint } from "./checks.ts";
import { type GateCtx, markPendingAsk } from "./gates.ts";
import { applyReflectFindings, closeLinkedReflections } from "./reflect.ts";
import { gatePublishes, prBodyOwed, publishRelease, recutReleasePrep } from "./publish.ts";

/** The release call, asked with Verified? only for a flow approved before Approve? carried it — null when the
 *  playbook decides, the flow has no manifest to version, or the call is on record (the usual case). */
function versionQuestion(root: string, state: FlowState, cfg: Config): { ask: string; flags: string } | null {
	// gh#299: a call the agent proposed at Approve? is shown here, where the operator answers anyway
	if (state.versionChoice && state.versionProposed)
		return { ask: `the release call is ${describeVersionChoice(state.versionChoice, state.versionFrom)} — the agent's proposal at Approve?, not your word: keep it, or say patch, minor or major (or merge unreleased)`, flags: "--version=patch|minor|major or --no-version to change it" };
	if (!cfg.versioning.file || playbookVersionChoice(cfg) || state.versionChoice) return null;
	return releaseCallQuestion(manifestAt(gateCwd(root, state), cfg.versioning.file), cfg.versioning.file, state.docs);
}

/** The port lock a verify holds while it deploys, and whose registry entry it marked `deploying`. */
interface DevHold {
	key?: string;
	slug?: string;
}

/** Let go of the dev stack a verify reserved: clear its `deploying` mark (a failed deploy stays recorded as
 *  this flow's, replaceable like any deploy nobody is reviewing) and give the port lock back. Idempotent. */
async function settleDevHold(root: string, hold: DevHold): Promise<void> {
	const slug = hold.slug;
	if (!slug) return;
	await updateDevPorts(root, (reg) => {
		for (const v of Object.values(reg)) if (v.slug === slug) delete v.deploying;
	});
	if (hold.key !== undefined) releaseDevLock(root, hold.key, slug);
	delete hold.key;
	delete hold.slug;
}

/** `.dev-flow/<slug>/verify.md`: the gate's own record of what each verify checked, appended per event — never
 *  written by the agent, never part of plan.md. */
export const verifyRecordFile = (root: string, slug: string) => path.join(featDir(root, slug), "verify.md");

async function appendVerifyRecord(root: string, state: FlowState, event: string, lines: string[]): Promise<void> {
	const file = verifyRecordFile(root, state.slug);
	const head = (await sh("git rev-parse --short HEAD", gateCwd(root, state))).out.trim() || "?";
	const top = existsSync(file) ? "" : `# Verification record — ${state.slug}\n\nWritten by flow verify: what each verify checked, and over which commit.\n`;
	try {
		mkdirSync(path.dirname(file), { recursive: true });
		writeFileSync(file, `${existsSync(file) ? readFileSync(file, "utf8").trimEnd() : top.trimEnd()}\n\n## ${now().slice(0, 16).replace("T", " ")} UTC · ${head} · ${event}\n\n${lines.join("\n")}\n`);
	} catch {
		/* the record is evidence for people; a write that fails never fails the gate */
	}
}

/** Why an openspec flow cannot release yet: its change holds deltas `flow spec sync` has not folded into the
 *  worktree's openspec/specs/, or the change moved since the fold. null when nothing is owed. */
export function specSyncOwed(root: string, state: FlowState): string | null {
	if (!isOpenspecFlow(state) || state.docs) return null;
	// a patch or fold flow owes a fold only when it carries a change (a delta-only one, written when it changes
	// behavior the baseline describes)
	const plan = readPlan(root, state);
	if (!plan.exists || plan.skipSpecs || (!plan.reqs.length && !changeContext(plan.files).size)) return null;
	// only what the fold reads counts: a task ticked or a proposal reworded after the fold leaves it standing (a fold
	// recorded before 0.114 holds the whole change's digest, which still matches an unmoved change)
	if (state.specSynced === foldDigest(plan.files) || state.specSynced === changeDigest(plan.files)) return null;
	return state.specSynced
		? "the OpenSpec change moved since flow spec sync folded it into openspec/specs/ — run flow spec sync again (it re-folds from the default branch's baseline and commits)"
		: "the OpenSpec change is not folded into the baseline yet — run flow spec sync: it applies the deltas to openspec/specs/ in the worktree and commits them, so the baseline ships with the feature";
}

/** A patch or fold flow carries no written plan, so no delta: when it changes code in a repo whose baseline
 *  describes capabilities, Verified? says so — the spec may now be wrong, and only the operator can say. Its
 *  answer: nothing the spec says changed, or a delta-only change in plan/ that flow spec sync folds before release. */
async function planlessSpecNote(root: string, state: FlowState, cfg: Config): Promise<string> {
	if (!isOpenspecFlow(state) || specFlow(state) || state.docs || readPlan(root, state).exists) return "";
	const wt = gateCwd(root, state);
	const specsDir = path.join(wt, OPENSPEC_BASELINE);
	const caps = existsSync(specsDir) ? readdirSync(specsDir, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name) : [];
	if (!caps.length) return "";
	const base = await mergeBase(wt, cfg.defaultBranch);
	if (!base) return "";
	const changed = (await sh(`git diff --name-only ${sq(base)}..HEAD`, wt)).out.split("\n").filter(Boolean);
	const code = changed.filter((f) => !nonBehaviourPath(f) && !isPrepFile(prepFiles(cfg), f) && !f.startsWith("openspec/") && !f.startsWith(".dev-flow/"));
	if (!code.length) return "";
	return ` — spec: this ${state.patch ? "patch" : "fold"} flow changes code (${code.slice(0, 4).join(", ")}${code.length > 4 ? ` +${code.length - 4}` : ""}) and carries no OpenSpec delta; if it changes behavior the baseline describes (${caps.slice(0, 8).join(", ")}${caps.length > 8 ? ` +${caps.length - 8}` : ""}), write a delta-only change in .dev-flow/${state.slug}/plan/ (proposal.md, specs/<cap>/spec.md with the MODIFIED block) and run flow spec sync before release — else say the spec still holds`;
}

/** The default branch's baseline moved under the fold (a rebase onto another flow's fold): the fold was made over
 *  the old one, so it is made again. null when it stands, or when nothing was folded. */
/** gh#298: commits of `range` whose patch matches one in `from` — what a rebase replayed under new ids, the same
 *  content. `exclude` paths are left out of the patch (release-prep files, where a rebase conflict usually lands). */
export async function rebaseReplays(cwd: string, from: string, range: string, exclude: string[] = []): Promise<Set<string>> {
	const notThese = exclude.map((f) => sq(`:(exclude)${f}`)).join(" ");
	const pids = async (r: string) => {
		const out = await sh(`git log -p --no-merges --format='commit %H' ${r} -- . ${notThese} | git patch-id --stable`, cwd);
		return out.ok ? out.out.split("\n").map((l) => l.trim().split(/\s+/)).filter((x) => x.length === 2) : [];
	};
	const seen = new Set((await pids(from)).map(([pid]) => pid));
	const out = new Set<string>();
	for (const [pid, sha] of await pids(range)) if (seen.has(pid)) out.add(sha);
	return out;
}

/** The review's head carried across a rebase (Dec 17, two flows): flow verify rebases the branch onto a moved main
 *  itself, which gives the reviewed commits new ids — the review record kept the old head, its diff to HEAD then
 *  counted main's own changes to the branch's files as unreviewed, and a fresh review worker re-read identical
 *  patches. The new head is the last commit of the branch's leading run of replayed commits (the merge base when
 *  the first one is new), so only commits with new content stay unreviewed. Null when nothing was replayed. */
export async function reviewHeadAcrossRebase(cwd: string, reviewed: string, mb: string, defaultBranch: string): Promise<string | null> {
	if (!mb || (await sh(`git merge-base --is-ancestor ${sq(reviewed)} HEAD`, cwd)).ok) return null;
	if (!(await sh(`git cat-file -e ${sq(`${reviewed}^{commit}`)}`, cwd)).ok) return null;
	const upstream = (await sh(`git rev-parse --verify -q ${sq(`refs/remotes/origin/${defaultBranch}`)}`, cwd)).ok ? `origin/${defaultBranch}` : defaultBranch;
	const replayed = await rebaseReplays(cwd, `${sq(reviewed)} --not ${sq(upstream)}`, `${sq(mb)}..HEAD`);
	if (!replayed.size) return null;
	const list = await sh(`git rev-list --reverse --no-merges ${sq(mb)}..HEAD`, cwd);
	if (!list.ok) return null;
	const shas = list.out.split("\n").map((l) => l.trim()).filter(Boolean);
	let i = 0;
	while (i < shas.length && replayed.has(shas[i])) i++;
	return i ? shas[i - 1] : mb;
}

export async function baselineMoved(root: string, state: FlowState, cfg: Config): Promise<string | null> {
	if (!state.specSynced || !state.specSyncedBase) return null;
	const wt = gateCwd(root, state);
	const base = await mergeBase(wt, cfg.defaultBranch);
	if (!base) return null;
	const tree = await baselineTree(wt, base);
	return tree === state.specSyncedBase ? null : `the OpenSpec baseline on ${cfg.defaultBranch} moved since flow spec sync folded this change (another flow's fold landed, and the branch was rebased onto it) — run flow spec sync again: it re-folds over the baseline as it is now and checks no requirement this change rewrites was edited meanwhile`;
}

/** Why a baseline-capture flow cannot verify or release: the change is not folded (the fold is its deliverable and
 *  its commit), or the branch changes code — a capture is proven against the code as it is. null otherwise. */
async function baselineProblem(root: string, state: FlowState, cfg: Config): Promise<string | null> {
	if (!state.baseline) return null;
	const owed = specSyncOwed(root, state);
	if (owed) return `${owed} — a baseline capture's fold is what it ships`;
	const wt = gateCwd(root, state);
	const base = await mergeBase(wt, cfg.defaultBranch);
	const changed = base ? await changedPaths(wt, base) : null;
	const stray = changed ? baselineStray(cfg, changed) : [];
	return stray.length
		? `a baseline capture changes no code, and the branch touches ${stray.slice(0, 6).join(", ")}${stray.length > 6 ? ` +${stray.length - 6}` : ""} — revert it here; a behavior change or a fix the capture found is a flow of its own (flow roadmap add)`
		: null;
}

/** `flow spec check`: what Approve? would say about the change — dev-flow's own checks, the new-capability notes and
 *  `openspec validate --strict` against the main checkout's baseline, staged in a scratch tree — at any stage, asking
 *  nothing and recording nothing. The sanctioned dry run: a hand-staged copy under some openspec/changes/ is refused. */
async function specCheck(o: GateCtx, st: FlowState, plan: ReturnType<typeof readPlan>): Promise<RunResult> {
	if (!plan.exists) return { text: `spec check FAILED:\n- .dev-flow/${st.slug}/plan/proposal.md is missing — there is no change to check`, isError: true };
	const own = specFlow(st) ? changeErrors(plan.files, { baseline: st.baseline }) : { errors: [], warn: [] };
	const caps = capabilityNotes(o.root, plan.files);
	const errors = [...own.errors, ...caps.errors, ...(await validateChange(o.root, st.slug, plan.files))];
	const warn = [...own.warn, ...(st.baseline ? [] : caps.warn)];
	const warnNote = warn.length ? `\n${AGENT_MARK}${warn.join(`\n${AGENT_MARK}`)}` : "";
	if (errors.length) return { text: `spec check FAILED (Approve? would refuse):\n- ${errors.join("\n- ")}${warnNote}`, isError: true };
	return { text: `spec check: the change in .dev-flow/${st.slug}/plan/ passes dev-flow's checks and openspec validate --strict against the baseline — nothing recorded${warnNote}` };
}

/** `flow spec [sync]`: an openspec flow's change against the baseline. Bare: what is folded. `sync` (implement or
 *  pre-release): reset the worktree's openspec/specs/ to the default branch's, fold the change in with
 *  `openspec archive`, commit the result. The change itself stays in .dev-flow/<slug>/plan/, never in git. */
export async function gateSpec(o: GateCtx): Promise<RunResult> {
	const { root, sess, rest } = o;
	const words = rest.filter((a) => !a.startsWith("--"));
	// `spec sync [slug]` or `spec [slug]`: the generic slugArg is the first word, which here may be `sync`
	const slug = words[0] === "sync" || words[0] === "check" ? words[1] : words[0];
	const { state, err } = needState(root, sess, slug);
	if (err) return err;
	const st = state!;
	if (!isOpenspecFlow(st)) return { text: `${st.slug} plans with plan.md, not OpenSpec (its plan was a plan.md at Approve?, and the format is fixed there) — nothing to fold`, isError: true };
	const plan = readPlan(root, st);
	const digest = plan.exists ? foldDigest(plan.files) : "";
	const contexts = plan.exists ? changeContext(plan.files).size : 0;
	const deltas = plan.reqs.length + contexts;
	if (words[0] === "check") return specCheck(o, st, plan);
	if (words[0] !== "sync") {
		const owed = specSyncOwed(root, st);
		return { text: `${st.slug}: OpenSpec change in .dev-flow/${st.slug}/plan/ — ${plan.skipSpecs ? "skip_specs: no behavior change, nothing to fold" : `${plan.reqs.length} requirement delta(s)${contexts ? `, context sections for ${contexts} capabilit${contexts > 1 ? "ies" : "y"}` : ""}`}; ${owed ?? (st.specSynced ? "folded into openspec/specs/ (current)" : "nothing to fold")}` };
	}
	if (st.stage !== "implement" && st.stage !== "pre-release") return { text: `spec sync runs at implement or pre-release — ${st.slug} is at ${st.stage}`, isError: true };
	if (!plan.exists) return { text: `spec sync FAILED:\n- plan/proposal.md is missing — there is no change to fold`, isError: true };
	// openspec archive --yes folds over unticked tasks with only a warning: the fold says the change is done, so it must be
	const openTasks = openTasksNote(plan.files);
	if (openTasks) return { text: `spec sync FAILED:\n- ${openTasks} — tick each task that landed; one that will not land in this flow is removed from tasks.md (or parked with flow roadmap add), then sync again`, isError: true };
	const wt = gateCwd(root, st);
	if (plan.skipSpecs || !deltas) {
		st.specSynced = digest;
		writeState(root, st);
		return { text: `nothing to fold — ${plan.skipSpecs ? "skip_specs is set (no behavior change)" : "the change has no delta"}; the baseline stays as the default branch has it` };
	}
	// a repo's first OpenSpec flow sets the baseline up itself: openspec/config.yaml and the .gitignore line ride the fold commit
	const setupPaths: string[] = [];
	if (!existsSync(path.join(wt, "openspec", "config.yaml"))) {
		const notes = await ensureOpenspecSetup(wt);
		if (!existsSync(path.join(wt, "openspec", "config.yaml"))) return { text: `spec sync FAILED:\n- the repo has no OpenSpec baseline yet and setting it up failed: ${notes.join("; ")}`, isError: true };
		setupPaths.push("openspec/config.yaml", ".gitignore");
	}
	// fold from the default branch's baseline every time: a second sync over an already-folded tree would apply ADDED twice
	const base = await mergeBase(wt, o.cfg.defaultBranch);
	if (!base) return { text: "spec sync FAILED:\n- no merge base with the default branch — fetch it, then retry", isError: true };
	// a MODIFIED/REMOVED/RENAMED delta is a copy of the baseline as Approve? saw it: folded over a baseline another
	// flow has changed since, openspec archive would replace that flow's edit without a word
	const now = await baselineDigests(wt, base, plan.files);
	const was = st.baselineAt ?? {};
	const moved = Object.keys(now).filter((id) => id in was && was[id] !== now[id]);
	if (moved.length && !rest.includes("--rebased"))
		return { text: `spec sync FAILED:\n- ${moved.map((m) => `"${m}"`).join(", ")} changed on ${o.cfg.defaultBranch} since Approve? (another flow folded it) — this change's delta still copies the old text, and folding it would undo that edit. Read the current block (git show ${base.slice(0, 12)}:openspec/specs/<cap>/spec.md), rewrite the delta from it keeping this flow's change, then run flow spec sync --rebased`, isError: true };
	st.baselineAt = { ...was, ...now };
	const had = (await sh(`git cat-file -e ${sq(`${base}:${OPENSPEC_BASELINE}`)}`, wt)).ok;
	rmSync(path.join(wt, OPENSPEC_BASELINE), { recursive: true, force: true });
	const reset = had ? await sh(`git checkout ${sq(base)} -- ${OPENSPEC_BASELINE}`, wt) : { ok: true, out: "" };
	if (!reset.ok) return { text: `spec sync FAILED:\n- could not restore ${OPENSPEC_BASELINE}/ from the default branch: ${tail(reset.out)}`, isError: true };
	mkdirSync(path.join(wt, OPENSPEC_BASELINE), { recursive: true });
	const r = await archiveInto(wt, st.slug, plan.files, false);
	if (!r.ok) {
		await sh(`git checkout HEAD -- ${OPENSPEC_BASELINE} 2>/dev/null; git clean -fdq -- ${OPENSPEC_BASELINE}`, wt);
		return { text: `spec sync FAILED:\n- ${r.error}\n(${OPENSPEC_BASELINE}/ is back as HEAD has it — fix the delta in .dev-flow/${st.slug}/plan/specs/, then sync again)`, isError: true };
	}
	const paths = [OPENSPEC_BASELINE, ...setupPaths].map(sq).join(" ");
	const add = await sh(`git add -A -- ${paths}`, wt);
	const staged = (await sh(`git diff --cached --name-only -- ${paths}`, wt)).out.trim();
	let committed = "the baseline already matched — nothing to commit";
	if (add.ok && staged) {
		const c = await sh(`git commit -q -m ${sq(`spec: fold ${st.slug} into the OpenSpec baseline${setupPaths.length ? " (sets up openspec/)" : ""}`)} -- ${paths}`, wt);
		if (!c.ok) return { text: `spec sync FAILED:\n- the fold is in ${OPENSPEC_BASELINE}/ but the commit failed: ${tail(c.out)}`, isError: true };
		committed = `committed ${staged.split("\n").length} file(s): ${staged.split("\n").slice(0, 6).join(", ")}`;
	}
	st.specSynced = digest;
	st.specSyncedBase = await baselineTree(wt, base);
	writeState(root, st);
	const t = r.totals;
	return { text: `spec sync: ${["added", "modified", "removed", "renamed"].filter((k) => t[k]).map((k) => `${t[k]} ${k}`).concat(t.context ? [`${t.context} context section(s) rewritten`] : []).join(", ") || "no requirement change"} — ${committed}. The change stays in .dev-flow/${st.slug}/plan/ (not in git); flow release refuses if it moves again before the release.\n${AGENT_MARK}next: ${nextHint(st, o.cfg)}` };
}

/** The requirements changed since Approve?, for the Verified? question — "" when none (or none were recorded). */
function driftLine(root: string, state: FlowState): string {
	if (!state.approvedReqs) return "";
	const plan = readPlan(root, state);
	if (!plan.exists) return "";
	const d = specDrift(state.approvedReqs, plan.reqs);
	const parts = [d.added.length ? `added ${d.added.join(", ")}` : "", d.changed.length ? `reworded ${d.changed.join(", ")}` : "", d.removed.length ? `dropped ${d.removed.join(", ")}` : ""].filter(Boolean);
	return parts.length ? ` — requirements changed since Approve? (${parts.join("; ")}): show the operator what changed, so the word covers the spec as it is now` : "";
}

/** A test step's `file › test name` (also `::` or `>`): the test file must exist in the tree and name the test. */
function testStepProblem(cwd: string, text: string): string | null {
	const [file, ...rest] = text.split(/\s+(?:›|::|>)\s+/);
	const abs = path.resolve(cwd, file.replace(/^`|`$/g, "").trim());
	if (!abs.startsWith(cwd + path.sep) || !existsSync(abs)) return `${file.trim()} is not in the tree`;
	const missing = missingTestName(readFileSync(abs, "utf8"), rest);
	return missing ? `${file.trim()} has no test named "${missing}"` : null;
}

/** Run the plan's run steps and look for its test steps, in the worktree with the dev environment. */
async function runPlanSteps(root: string, state: FlowState, cfg: Config, items: VerifyItem[]): Promise<{ failed: string | null; lines: string[]; passed: number }> {
	const cwd = gateCwd(root, state);
	const lines: string[] = [];
	let passed = 0;
	for (const i of items) {
		if (i.kind === "run") {
			const r = await sh(i.text, cwd, cfg.devTimeout !== undefined ? cfg.devTimeout * 1000 : 10 * 60_000, devEnv(root, state, cfg));
			const out = tail(r.out).split("\n").filter(Boolean).slice(-6);
			lines.push(`- [${r.ok ? "x" : " "}] ${describeItem(i)} — ${r.ok ? "pass" : "FAILED"}${out.length ? `\n${out.map((l) => `      > ${l}`).join("\n")}` : ""}`);
			if (!r.ok) return { failed: `plan step failed — ${describeItem(i)}:\n${failTail(r.out)}`, lines, passed };
			passed++;
		} else if (i.kind === "test") {
			const why = testStepProblem(cwd, i.text);
			lines.push(`- [${why ? " " : "x"}] ${describeItem(i)} — ${why ? `FAILED: ${why}` : "found (flow check ran it)"}`);
			if (why) return { failed: `plan step failed — ${describeItem(i)}: ${why}`, lines, passed };
			passed++;
		}
	}
	return { failed: null, lines, passed };
}

export async function gateVerify(o: GateCtx): Promise<RunResult> {
	const hold: DevHold = {};
	try {
		return await verifyRun(o, hold);
	} finally {
		await settleDevHold(o.root, hold);
	}
}

async function verifyRun(o: GateCtx, hold: DevHold): Promise<RunResult> {
	const { root, ui, sess, cfg, flag, slugArg, takeYoloWord } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	// the operator's look failed: record what they saw, keep the instance up for the fix, ask again after it
	const failedWord = flagValue(o.rest, "failed");
	if (failedWord !== null) {
		if (state!.stage !== "implement" && state!.stage !== "pre-release") return { text: `verify gate FAILED:\n- --failed answers Verified?, which is asked in implement or pre-release — this flow is in ${state!.stage}`, isError: true };
		await appendVerifyRecord(root, state!, "the operator's look FAILED", [`- [ ] ${failedWord.trim()} — failed (operator)`]);
		delete state!.pendingAsk;
		delete state!.reverifyAsked;
		writeState(root, state!);
		return { text: `recorded in .dev-flow/${state!.slug}/verify.md: the operator's look failed — ${failedWord.trim()}. Still in ${state!.stage}${perFlowDev(cfg) ? "; this flow's instance stays up" : ""}.\n${AGENT_MARK}next: fix what failed, flow check, then flow verify again (behaviour committed after the review re-arms it)` };
	}
	const items = applicableItems(cfg, state!, "implement");
	// the release call is made at Approve?; a --version/--no-version on the Verified? answer changes it (or makes it, for an older flow)
	const verArg = versionArg(flagValue(o.rest, "version"), flag("no-version"));
	if ("error" in verArg) return { text: `verify gate FAILED:\n- ${verArg.error}`, isError: true };
	const foldErr = foldCallError(state!, verArg.choice);
	if (foldErr) return { text: `verify gate FAILED:\n- ${foldErr}`, isError: true };
	// gh#310: Verified? recorded once does not answer it again over a later tree — a --confirmed at pre-release needs an
	// operator message after the last one was recorded (persisted, so a reload or a skipped bare call changes nothing)
	const vm = state!.verifiedAtMessage;
	if (flag("confirmed") && state!.stage === "pre-release" && vm && vm.key === sess.key && typeof sess.operatorMessages === "number" && sess.operatorMessages <= vm.users)
		return { text: needsOperator(`no operator message since Verified? was recorded over ${state!.verifiedHead?.slice(0, 7) ?? "the reviewed tree"} — that answer covered that tree, not the commits since`, "Verified?", "run flow verify bare: it redeploys and asks Verified? over the fixes; ask it in chat, stop, and run flow verify --confirmed once the operator answers"), isError: true };
	// the operator reviews the tree that ships: catch up with the default branch before anything runs
	const caught = state!.stage === "implement" ? await catchUp(root, state!, cfg, flag("confirmed")) : { note: "" };
	if ("text" in caught) return caught;
	// a baseline capture: the fold is the deliverable (and its only commit), and the code stays as it is
	const capture = await baselineProblem(root, state!, cfg);
	if (capture) return { text: `verify gate FAILED:\n- ${capture}`, isError: true };
	const branch = await branchState(gateCwd(root, state!), cfg.defaultBranch);
	if (branch.commitsAhead === 0 && cfg.versioning.file) branch.unreleased = await unreleasedOnMain(gateCwd(root, state!), cfg.versioning.pattern);
	const branchLine = describeBranchState(branch, cfg.defaultBranch);
	// A green record belongs to the tree it ran against. A worktree change made through bash (sed,
	// a formatter, codegen) fires no edit-tool invalidation — the fingerprint is what notices the
	// tree moved, and the dropped records become pending so the gate itself reruns them (#84 path).
	const fpAtGate = await worktreeFingerprint(gateCwd(root, state!));
	const staleAtGate = freshenChecks(state!, fpAtGate, (n) => n === "health" && healthRerunsAfterDeploy(cfg));
	if (staleAtGate.length) writeState(root, state!);
	await refreshDocsCode(root, state!, cfg); // a docs flow whose diff reaches code owes the checks like any flow
	const pending = pendingChecks(state!, cfg);
	const gateRun = pending.length ? await runChecks(root, state!, cfg, pending) : null;
	if (gateRun?.failed) return { text: `verify gate FAILED — a check run at the gate failed:\n${gateRun.lines.join("\n")}\n${branchLine}`, isError: true };
	// tier-1 gate first (tier-2 confirmation is recorded by this very command, so it is excluded here)
	const preGate = verifyGate({ ...state!, confirmations: { ...state!.confirmations, implement: { hash: checklistHash(items), at: now() } } }, cfg, branch);
	if (preGate.length) return { text: `verify gate FAILED:\n- ${preGate.join("\n- ")}\n${branchLine}`, isError: true };
	// The review runs before the operator is asked Verified?, not after it: reviewed in pre-release, every
	// finding the review turned up changed the tree the operator had already said yes to, and Verified? was
	// asked again — three times in one flow. Reviewed first, the operator's one look covers the tree that ships.
	// A re-verify at pre-release and a release-only cut (nothing on the branch to read) owe none here.
	if (state!.stage === "implement" && !isReleaseOnly(cfg, branch)) {
		const owed = reviewOwed(state!, cfg);
		if (owed) return { text: `verify gate FAILED:\n- the review comes before Verified?, so the operator's word covers the reviewed tree and review fixes never re-ask it — ${owed}\n${branchLine}`, isError: true };
	}
	// A review covers the tree it read: behaviour committed after `flow review done` (a feature added mid-verify,
	// a fix the operator's look asked for) reached the operator unreviewed — lettuce LET-4's timeout field did.
	// Only the branch's own files count: a rebase that brought main's changes in is not new behaviour of this flow.
	const cwd = gateCwd(root, state!);
	const rv = state!.review;
	if (state!.stage === "implement" && cfg.release.review && rv && rv.by !== "skipped" && rv.head && !state!.docs) {
		const mb = await mergeBase(cwd, cfg.defaultBranch);
		const own = mb ? await changedPaths(cwd, mb, false) : null;
		// a rebase (verify's own, onto a moved main) replayed the reviewed commits: carry the review over to them
		const carried = own ? await reviewHeadAcrossRebase(cwd, rv.head, mb, cfg.defaultBranch) : null;
		if (carried) {
			state!.review = { ...rv, head: carried };
			writeState(root, state!);
		}
		const reviewedAt = carried ?? rv.head;
		const since = own ? await changedPaths(cwd, reviewedAt, false) : null;
		const behaviour = own && since ? since.filter((f) => own.includes(f) && !noDeployPath(cfg, f)) : [];
		if (behaviour.length)
			return { text: `verify gate FAILED:\n- commits since the review (${reviewedAt.slice(0, 7)}${carried ? `, where a rebase carried the review from ${rv.head.slice(0, 7)}` : ""}) change ${behaviour.slice(0, 5).join(", ")}${behaviour.length > 5 ? ` +${behaviour.length - 5}` : ""} — the review covers the tree it read: run the review step (${cfg.release.review}) over what changed since, fix what it finds and record it again (flow review done "<verdict>"); to go on without one, ask the operator and on their word: flow review --skip --confirmed\n${branchLine}`, isError: true };
	}
	// How much this verify deploys, from what changed: since the Verified? word on a re-verify, else the branch.
	// A docs or test change is not put up again (lettuce redeployed the whole stack for a host-script change, and a
	// pin bump could not record Verified? without a deploy nobody needed); a change to what the full rebuild
	// builds runs devFull. The plan's flow-verify block may raise the scope, never lower it.
	const planV = readPlanVerify(root, state!);
	let scope: { scope: DeployScope; why: string } | null = null;
	if (cfg.commands.dev && !state!.docs) {
		const base = state!.stage === "pre-release" && state!.verifiedHead ? state!.verifiedHead : await mergeBase(cwd, cfg.defaultBranch);
		const changed = base ? await changedPaths(cwd, base) : null;
		if (changed) scope = deployScope(cfg, changed, planV?.deploy);
	}
	const noDeploy = !!state!.docs || scope?.scope === "none";
	const devCmd = scope?.scope === "full" && cfg.commands.devFull ? cfg.commands.devFull : cfg.commands.dev;
	// a stack another flow is reviewing or releasing on is not this gate's to take — ask before deploying
	// two verifies on one machine must not build and deploy the same stack at once: hold the port's lock from
	// this check until the deploy is proven and recorded (the holder check and the record were minutes apart)
	const locked: string[] = [];
	let slotNote = "";
	if (cfg.commands.dev && !noDeploy && perFlowDev(cfg)) {
		// per-flow: the flow's own instance — reserved here, held through the Verified? answer, brought down on it
		const got = await claimInstance(o, state!);
		if ("text" in got) return got;
		hold.key = got.key;
		hold.slug = state!.slug;
		if (got.note) slotNote = got.note;
	} else if (cfg.commands.dev && !noDeploy) {
		for (;;) {
			const got = await acquireDevLock(o, state!);
			if ("text" in got) return got;
			hold.key = got.key;
			hold.slug = state!.slug;
			if (got.note) locked.push(got.note);
			const slotted = await devSlotCheck(o, state!);
			if ("text" in slotted) return slotted;
			if (slotted.note) slotNote = slotted.note; // a recheck on the port it moved to finds it free: keep why it moved
			// the check moved this flow (--port, or alongside a deploy under review): lock that port instead
			if (slotKey(devPortOf(state!, cfg)) === got.key) break;
			releaseDevLock(root, got.key, state!.slug);
			delete hold.key;
		}
	}
	// commands that take minutes and touch live services must say so (#38): a terse gate let the
	// agent tell the operator the dev deploy had never run, right after it recreated a container.
	const did: string[] = [];
	if (caught.note) did.push(caught.note);
	did.push(...locked);
	if (slotNote) did.push(slotNote);
	if (gateRun) did.push(`checks ran at the gate (${pending.map((c) => c.name).join(", ")})`);
	if (scope) did.push(`deploy scope: ${scope.scope} — ${scope.why}${scope.scope === "full" && !cfg.commands.devFull ? " (the playbook has no devFull: dev runs instead)" : ""}`);
	if (staleAtGate.length) did.push(`stale record(s) rerun after a worktree change: ${staleAtGate.join(", ")}`);
	// The operator's answer arrives over the deploy `flow verify` just put up for them. When the tree is the
	// one that was deployed and this flow still holds the slot, building and deploying it again proves nothing
	// the review deploy did not — it only costs the minutes twice and can fail after the operator said yes.
	// The app must still answer: a probe that fails falls back to the full deploy.
	const rd = state!.reviewDeploy;
	let standing = false;
	// a check that just ran at this gate may have rewritten the tree (a formatter, codegen): compare what is there now
	const fpNow = rd && flag("confirmed") && gateRun ? await worktreeFingerprint(gateCwd(root, state!)) : fpAtGate;
	if (!noDeploy && flag("confirmed") && rd && fpNow && rd.wt === fpNow && rd.slot === slotKey(devPortOf(state!, cfg))) {
		standing = !cfg.commands.dev || readDevPorts(root)[rd.slot]?.slug === state!.slug;
		const liveProbe = standing ? healthProbe(cfg) : undefined;
		if (liveProbe) {
			const probed = await probeHealth(root, state!, cfg, liveProbe);
			if ("seedFail" in probed) return probed.seedFail;
			if (probed.ok) did.push(`health: live re-probe PASS (${liveProbe}${triedNote(probed.attempts)})`);
			else {
				standing = false;
				did.push("the review deploy stopped answering — deployed again");
			}
		}
		if (standing) did.push(`review deploy stands (deployed ${ago(rd.at)}, tree unchanged) — not built or deployed again`);
	}
	if (state!.docs) {
		// docs mode's contract: no tier-1 work happens, so a docs flow neither builds, deploys nor probes (#43 #49)
		did.push("docs mode: project commands skipped (build/dev/health)");
	} else if (noDeploy) {
		did.push("nothing to deploy for this change: build/dev/health skipped — the operator checks it without a running app");
	} else if (!standing) {
		if (cfg.commands.build) {
			const res = await sh(cfg.commands.build, gateCwd(root, state!), undefined, devEnv(root, state!, cfg));
			state!.checks.build = { ok: res.ok, at: now() };
			writeState(root, state!);
			if (!res.ok) return { text: `build FAILED (${cfg.commands.build}):\n${failTail(res.out)}`, isError: true };
			did.push(`build ran (${cfg.commands.build})`);
		}
		// deploy to dev before asking — the operator reviews the running dev app, not a promise
		const probe = healthProbe(cfg);
		if (devCmd) {
			// reserve the stack in the registry now: flow status names who is deploying, not who deployed last
			const headNow = (await sh("git rev-parse HEAD", gateCwd(root, state!))).out.trim();
			await updateDevPorts(root, (reg) => {
				reg[slotKey(devPortOf(state!, cfg))] = { slug: state!.slug, head: headNow, at: now(), deploying: true };
			});
			const env = devEnv(root, state!, cfg);
			if (env.DEV_FLOW_DATA) mkdirSync(env.DEV_FLOW_DATA, { recursive: true });
			const res = await sh(devCmd, gateCwd(root, state!), cfg.devTimeout !== undefined ? cfg.devTimeout * 1000 : undefined, env);
			state!.checks.dev = { ok: res.ok, at: now() };
			writeState(root, state!);
			// gh#204: the command prints as the playbook wrote it — say what its $DEV_FLOW_* and compose project resolved to
			const resolved = resolvedDevEnv(devCmd, env);
			if (!res.ok) return { text: `dev deploy FAILED (${devCmd})${resolved ? ` — ${resolved}` : ""}:\n${tail(res.out)}`, isError: true };
			did.push(`${devCmd === cfg.commands.dev ? "dev" : "devFull"} ran (${devCmd})${devPortOf(state!, cfg) !== undefined ? ` on port ${devPortOf(state!, cfg)}` : ""}${resolved ? ` — ${resolved}` : ""}`);
			// the deploy is what must be proven, not just run: a container that came back unhealthy, or
			// still serves the previous build, must not pass on a health PASS recorded before it was
			// recreated. What "the expected version" means is the project's business — the probe runs in
			// the worktree cwd, so it can compare the served build stamp with `git rev-parse HEAD`.
			if (!probe) did.push("health: none configured");
			else {
				const probed = await probeHealth(root, state!, cfg, probe);
				if ("seedFail" in probed) return probed.seedFail;
				if (!probed.ok) return { text: `post-deploy probe FAILED (${probe}) — the deploy is not healthy / not serving this build (gave up after ${probed.attempts} attempt(s), healthWait ${cfg.healthWait}s):\n${tail(probed.out)}`, isError: true };
				did.push(`health: PASS (${probe}${triedNote(probed.attempts)})`);
			}
		} else if (!probe) did.push("dev: none configured");
		else {
			// no deploy to prove, but the operator still reviews a live app — and a green health record
			// survives a killed server (process death dirties no worktree fingerprint), so the record
			// cannot stand for liveness: re-probe, before anyone is asked.
			const probed = await probeHealth(root, state!, cfg, probe);
			if ("seedFail" in probed) return probed.seedFail;
			if (!probed.ok)
				return { text: `live probe FAILED (${probe}) — nothing is answering and no dev deploy is configured: the app the operator must review has to be running before verify — start it and rerun (gave up after ${probed.attempts} attempt(s), healthWait ${cfg.healthWait}s):\n${tail(probed.out)}`, isError: true };
			did.push(`health: live re-probe PASS (${probe}${triedNote(probed.attempts)})`);
		}
	}
	if (!noDeploy && cfg.commands.servedBuild) {
		// "something answers" is not "this branch answers": the served commit must be the worktree's HEAD
		const head = (await sh("git rev-parse HEAD", gateCwd(root, state!))).out.trim();
		const sb = await sh(cfg.commands.servedBuild, gateCwd(root, state!), 60_000, devEnv(root, state!, cfg));
		if (!sb.ok || !servedBuildMatches(sb.out, head))
			return { text: `served-build check FAILED (${cfg.commands.servedBuild}) — the app is up but does not serve this branch's HEAD ${head.slice(0, 12)}:\n${tail(sb.out)}`, isError: true };
		did.push(`serves ${head.slice(0, 7)} (HEAD)`);
	}
	if (!noDeploy && cfg.commands.dev && !standing) {
		const head = (await sh("git rev-parse HEAD", gateCwd(root, state!))).out.trim();
		await updateDevPorts(root, (reg) => {
			reg[slotKey(devPortOf(state!, cfg))] = { slug: state!.slug, head, at: now() };
		});
	}
	// proven and recorded: the next verify may look at this stack (and ask before replacing it)
	await settleDevHold(root, hold);
	// the plan's own checks, run by the gate before anyone is asked: a command proves a requirement every time, a
	// person's look only once (lettuce LET-9's two `docker exec … --version` steps were left to the operator)
	const planItems = state!.docs ? [] : (planV?.items ?? []);
	const gateSteps = planItems.filter((i) => i.kind === "run" || i.kind === "test");
	let stepLines: string[] = [];
	if (gateSteps.length) {
		const fpSteps = await worktreeFingerprint(cwd);
		if (fpSteps && state!.stepsPassed === fpSteps && (standing || noDeploy)) did.push(`plan steps: ${gateSteps.length} run/test step(s) passed over this tree already — not rerun`);
		else {
			const r = await runPlanSteps(root, state!, cfg, gateSteps);
			stepLines = r.lines;
			if (r.failed) {
				await appendVerifyRecord(root, state!, "plan steps FAILED — Verified? not asked", r.lines);
				return { text: `verify gate FAILED — ${r.failed}\n${[branchLine, ...did].join("; ")}`, isError: true };
			}
			if (fpSteps) state!.stepsPassed = fpSteps;
			did.push(`plan steps: ${r.passed} run/test step(s) pass (record: .dev-flow/${state!.slug}/verify.md)`);
		}
	}
	const looks = planItems.filter((i) => i.kind === "look");
	const defers = planItems.filter((i) => i.kind === "defer");
	const ran = [branchLine, ...did].join("; ");
	// yolo is the operator's word at Verified? — answers this question and pre-confirms the later ones.
	// A re-verify at pre-release (gh#187) exists to put the new tree in front of the operator: a yolo given
	// before those commits existed never answers it.
	const reverify = state!.stage === "pre-release";
	const yoloWord = takeYoloWord(state!);
	if (yoloWord) return { text: yoloWord, isError: true };
	// A spec capture proves itself: Approve? read the exact text `flow spec sync` commits, and every verify step is a
	// run or test the gate just ran green. With nothing to look at, nothing deferred, no checklist item, no requirement
	// changed since Approve? and no release call still open, Verified? would only re-confirm — it answers itself.
	const proved = !!state!.baseline && !reverify && !flag("confirmed") && !state!.yolo && gateSteps.length > 0 && !looks.length && !defers.length && !items.length && !driftLine(root, state!) && !versionQuestion(root, state!, cfg);
	// a yolo given AT this checkpoint answers it without anyone looking: the operator's word, but the looks are owed
	const yoloHere = flag("yolo") && flag("confirmed");
	let audit = yoloHere ? " (yolo at Verified?: answered without a look — the looks are owed)" : flag("confirmed") ? " (confirmed by operator instruction)" : state!.yolo && !reverify ? " (yolo: pre-confirmed)" : proved ? " (auto-answered: a spec capture whose every step is a run or test that passed, over the text approved at Approve?)" : "";
	const askPending = !flag("confirmed") && !proved && (!state!.yolo || reverify);
	if (askPending) {
		// what the operator is about to look at: the tree as the deploy left it (build output included)
		const fpDeployed = noDeploy ? null : await worktreeFingerprint(gateCwd(root, state!));
		if (fpDeployed) state!.reviewDeploy = { wt: fpDeployed, slot: slotKey(devPortOf(state!, cfg)), at: now() };
		else delete state!.reviewDeploy;
		// a re-verify the gate asked for holds the release until it is answered: the operator's "verified" in chat
		// reached the agent once, which went on to release prep and never recorded it, and the release shipped
		// under the older word with a warning nobody acted on
		if (reverify) state!.reverifyAsked = now();
		markPendingAsk(root, state!, "Verified?"); // pending however it is asked — a chat question or a dialog
		if (planItems.length) await appendVerifyRecord(root, state!, "Verified? asked", [...stepLines, ...looks.map((i) => `- [ ] ${describeItem(i)} — asked`), ...defers.map((i) => `- [ ] ${describeItem(i)} — deferred`)]);
		// the agent's call never opens a dialog (#181): this is the review deploy — the app is up for the
		// operator, and the answer comes back in chat as flow verify --confirmed
		if (!ui.hasUI) {
			const port = devPortOf(state!, cfg);
			// gh#229: say what actually ran — with no dev deploy and no health probe nothing was deployed or probed
			const what = state!.docs ? "ready for review" : noDeploy ? "ready for review — nothing was deployed: this change needs no running app (deploy scope none)" : cfg.commands.dev ? `deployed for review${port !== undefined ? ` on port ${port}` : ""}${perFlowDev(cfg) ? " (this flow's own instance)" : ""}` : healthProbe(cfg) ? "live app re-probed for review" : "ready for review — no dev deploy or health probe is configured, so nothing was deployed or probed: the operator checks the change as it runs for them";
			const vq = versionQuestion(root, state!, cfg);
			// what the operator checks was written into the plan, so every flow asks over the same list (the steps were
			// improvised at Verified? time, and differed flow to flow); a re-verify also names what changed since
			// what the operator reads: $DEV_FLOW_PORT and friends as they resolved for this deploy (http://localhost:8091)
			const env = devEnv(root, state!, cfg);
			const shown = (i: VerifyItem) => describeItem({ ...i, text: i.text.replace(/\$\{?(DEV_FLOW_[A-Z_]+)\}?/g, (m, k: string) => env[k] ?? m) });
			const steps = looks.length ? ` — the operator checks (plan's flow-verify): ${looks.map((t, i) => `${i + 1}. ${shown(t)}`).join(" ")}` : "";
			const deferNote = defers.length ? ` — not checked here (carried to Release? as owed): ${defers.map(shown).join("; ")}` : "";
			const openTasks = isOpenspecFlow(state!) ? openTasksNote(readPlan(root, state!).files) : "";
			const drift = `${driftLine(root, state!)}${openTasks ? ` — ${openTasks} (tick what landed; flow spec sync refuses while any is open)` : ""}${await planlessSpecNote(root, state!, cfg)}`;
			let since = "";
			if (reverify && state!.verifiedHead) {
				const log = await sh(`git log --oneline --no-decorate ${sq(state!.verifiedHead)}..HEAD`, cwd);
				const lines = log.ok ? log.out.trim().split("\n").filter(Boolean) : [];
				if (lines.length) since = ` — changed since Verified?: ${lines.slice(0, 8).join("; ")}${lines.length > 8 ? ` +${lines.length - 8}` : ""}`;
			}
			const stays = noDeploy ? "" : perFlowDev(cfg) ? " — the instance stays up until you answer, and is brought down on your answer" : " — the app stays up until you answer";
			return { text: `${needsOperator(`${what}${reverify ? ` — a re-verify over the review fixes since ${state!.verifiedHead?.slice(0, 7) ?? "the last Verified?"} (always asked: a standing yolo does not answer a re-verify)` : ""}${since}${drift}${steps}${deferNote}${stays}${vq ? ` — ${vq.ask}` : ""}`, "Verified?", `${noDeploy ? "check the change yourself first" : "look at the change in the running app yourself first (the playbook's self-check)"}${steps ? ", walking the plan's verify steps," : ""} then ask the operator Verified? in chat — show them the steps and where to look — and run flow verify --confirmed${vq ? ` ${vq.flags}` : ""} once they answer.${noDeploy ? "" : " Keep it running until they answer."}`)}\n${ran}` };
		}
		const ok = await ui.confirm("Operator verification", `Verified? All checks green${cfg.commands.dev && !state!.docs ? `; dev deploy is up for review (${cfg.commands.dev})` : ""} \u2014 does it work?`);
		if (!ok) {
			delete state!.pendingAsk;
			delete state!.reverifyAsked;
			writeState(root, state!);
			return { text: `verification declined — stay in ${reverify ? "pre-release" : "implement"} and fix what failed` };
		}
		audit = " (confirmed in dialog)";
	}
	state!.confirmations = { ...state!.confirmations, implement: { hash: checklistHash(items), at: now() } };
	const final = verifyGate(state!, cfg, branch);
	if (final.length) return { text: `verify gate FAILED:\n- ${final.join("\n- ")}`, isError: true };
	state!.approvals.verify = now();
	// what the word stands on, step by step: a yolo answers the question, it does not look — its looks are owed
	const yoloAnswered = !askPending && (!flag("confirmed") || yoloHere);
	let owedNote = "";
	if (planItems.length) {
		state!.verifyChecks = planItems.map((i) => ({ kind: i.kind, reqs: i.reqs, text: i.text, ...(i.why ? { why: i.why } : {}), result: i.kind === "run" || i.kind === "test" ? "pass" : i.kind === "defer" ? "deferred" : yoloAnswered ? "owed" : "looked" }));
		await appendVerifyRecord(root, state!, `Verified${audit}`, state!.verifyChecks.map((c) => `- [${c.result === "pass" || c.result === "looked" ? "x" : " "}] ${describeItem({ ...c, typed: true })} — ${c.result === "owed" ? "owed: nobody looked (yolo)" : c.result}`));
		const owed = owedChecks(state!);
		if (owed.length) owedNote = `\nowed checks (named at Release?, in the PR and at finish): ${owed.join("; ")}`;
	} else delete state!.verifyChecks;
	if (isReleaseOnly(cfg, branch)) state!.releaseOnly = true;
	else delete state!.releaseOnly;
	// the tree the word was given over (#162) — a git that cannot answer leaves it unset, never a refusal
	const vHead = await sh("git rev-parse HEAD", gateCwd(root, state!));
	if (vHead.ok && vHead.out.trim()) state!.verifiedHead = vHead.out.trim();
	else delete state!.verifiedHead;
	// the call made at Approve? stands; a --version/--no-version on this confirmed call is the operator changing it
	const was = state!.versionChoice;
	const choice = verArg.choice ?? state!.versionChoice ?? playbookVersionChoice(cfg);
	if (choice) recordReleaseCall(root, state!, cfg, choice);
	// the operator answered a Verified? that showed the proposed call (or changed it): it is their word now (gh#299)
	if (askPending || flag("confirmed")) delete state!.versionProposed;
	const choiceNote = choice ? `\nrelease call: ${describeVersionChoice(choice, state!.versionFrom)}${was && was !== choice ? ` (changed from ${describeVersionChoice(was)})` : ""}` : "";
	state!.verifiedBy = yoloHere ? "yolo" : flag("confirmed") ? "operator" : proved ? "proved" : "yolo";
	const before = state!.stage;
	state!.stage = "pre-release";
	// gh#254: what the operator says after this point is said over a tree they verified — the release gate reads it
	if (typeof sess.operatorMessages === "number") state!.verifiedAtMessage = { key: sess.key, users: sess.operatorMessages };
	else delete state!.verifiedAtMessage;
	delete state!.pendingAsk;
	delete state!.reverifyAsked;
	// per-flow: the answer is in — the review instance is nobody's to look at any more; a later re-verify puts it back up
	const downNote = perFlowDev(cfg) ? (await releaseDevSlot(root, state!, cfg)).trim() : "";
	writeState(root, state!);
	const ranAll = downNote ? `${ran}; ${downNote}` : ran;
	if (before === "pre-release")
		return { text: `re-verified${audit} over ${state!.verifiedHead?.slice(0, 7) ?? "the current tree"} — the Verified? word now covers the review fixes; still in pre-release.${choiceNote}${owedNote}\n${ranAll}\n${AGENT_MARK}next: ${nextHint(state!, cfg)}` };
	return { text: `verified${audit} — entering pre-release stage.${choiceNote}${owedNote}\n${ranAll}\n${AGENT_MARK}next: ${nextHint(state!, cfg)}` };
}

/** The release stage, run by the gate: publish (push, PR, CI, merge, tag), then the release record's proofs.
 *  `head` is what the gate already has to say (the approval); a refusal keeps it so nothing reads as undone. */
async function publishAndRecord(o: GateCtx, state: FlowState, head: string): Promise<RunResult> {
	const lead = head ? `${head}\n` : "";
	const pub = await publishRelease(o.root, state, o.cfg);
	if (!pub.ok) return { text: `${lead}${pub.text}`, isError: true };
	const rec = await gateReleaseDone({ ...o, rest: o.rest.filter((a) => a !== "--confirmed" && a !== "--yolo") });
	const out = { ...rec, text: `${lead}${pub.log}\n${rec.text}` };
	if (rec.isError) return out;
	const fin = await chainFinish(o);
	return fin ? { ...fin, text: `${out.text.split("\n").filter((l) => !l.startsWith(`${AGENT_MARK}next:`)).join("\n")}\n\n${fin.text}` } : out;
}

/** A recorded release goes straight on to finish when nothing is left for the operator to decide before it:
 *  the playbook lets Finish? answer itself (finish ≠ always), no release-stage item is open (gh#205: those are
 *  post-merge work the worktree must still stand for) and the forge release did not fail. Otherwise — or when
 *  this release call carried the operator's words — null, and the release result says `next: flow finish`.
 *  The finish runs bare: Release?'s --confirmed / --yolo are not a Finish? answer. A finish that stops is
 *  not a failed release: its refusal is reported under the recorded release, and the flow shows 🏁 (⚠️). */
async function chainFinish(o: GateCtx): Promise<RunResult | null> {
	const st = readState(o.root, o.slugArg ?? o.sess.slug ?? "");
	if (!st?.approvals.release || o.cfg.release.finish === "always" || checklistPending(o.cfg, st, "release") || st.forgeReleaseSkipped) return null;
	const rest = o.rest.filter((a) => a !== "--confirmed" && a !== "--yolo");
	const fin = await gateFinishCore({ ...o, rest, flag: (name) => rest.includes(`--${name}`), takeYoloWord: () => null });
	const asked = fin.text.includes(NEEDS_OPERATOR);
	if (!fin.isError || asked) return { ...fin, text: `finish (run straight after the release):\n${fin.text}` };
	const after = readState(o.root, st.slug);
	return { text: `finish (run straight after the release) stopped — the release stands; the flow stays 🏁 until flow finish completes:\n${fin.text}${after ? `\n${AGENT_MARK}next: ${nextHint(after, o.cfg)}` : ""}` };
}

/** Flows whose release gate is re-running over a re-cut prep: the re-cut happens once per call. */
const recutting = new Set<string>();

export async function gateRelease(o: GateCtx): Promise<RunResult> {
	const { root, ui, sess, cfg, flag, slugArg, takeYoloWord } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	// Release? was answered on an earlier call: this one resumes publishing where it stopped (CI still running,
	// a red check fixed, a PR merged by hand) — nothing is asked again
	// --version=<kind> / --no-version change the call made at Approve? (the operator changed their mind) — on any
	// call before the tag, a resumed publish included
	const relArg = versionArg(flagValue(o.rest, "version"), flag("no-version"));
	if ("error" in relArg) return { text: `release gate FAILED:\n- ${relArg.error}`, isError: true };
	const foldErr = foldCallError(state!, relArg.choice);
	if (foldErr) return { text: `release gate FAILED:\n- ${foldErr}`, isError: true };
	if (state!.stage === "release" && state!.approvals["pre-release"]) {
		if (state!.approvals.release) return { text: `release already recorded.\n${AGENT_MARK}next: ${nextHint(state!, cfg)}` };
		let callNote = "";
		if (relArg.choice && relArg.choice !== state!.versionChoice) {
			if (state!.publish?.tag) return { text: `release gate FAILED:\n- ${state!.publish.tag} is already tagged — the release call cannot change after the tag`, isError: true };
			if (!flag("confirmed")) return { text: needsOperator(`change the release call from ${state!.versionChoice ? describeVersionChoice(state!.versionChoice) : "none"} to ${describeVersionChoice(relArg.choice)}`, "Release call?", `this is the operator's word — on it, re-run flow release --confirmed ${relArg.choice === "unreleased" ? "--no-version" : `--version=${relArg.choice}`}`), isError: true };
			if ((relArg.choice === "unreleased") !== !!state!.noVersion && state!.publish?.merged)
				return { text: `release gate FAILED:\n- PR #${state!.publish.pr} already merged ${state!.noVersion ? "unversioned" : "with a version bump"} — switching between versioned and unreleased after the merge is a new flow's work`, isError: true };
			recordReleaseCall(root, state!, cfg, relArg.choice);
			writeState(root, state!);
			callNote = `release call changed (confirmed by operator instruction): ${describeVersionChoice(relArg.choice)}`;
		}
		if (await gatePublishes(cfg, forgeOf(cfg, await originUrl(root)), root)) {
			if (!state!.publish) state!.publish = {};
			return publishAndRecord(o, state!, callNote);
		}
		if (callNote) return { text: `${callNote}\n${AGENT_MARK}next: ${nextHint(state!, cfg)}` };
	}
	const choice = relArg.choice ?? state!.versionChoice ?? playbookVersionChoice(cfg);
	const noVersion = choice === "unreleased" || (!relArg.choice && !!state!.noVersion);
	// (versioned) items stand down on an unversioned flow — the set confirmed here is the one that applies to it
	const items = applicableItems(cfg, { ...state!, noVersion }, "pre-release");
	// yolo is the operator's word at Release? — pre-confirms Finish?; publishing guardrails stay enforced
	const yoloWord = takeYoloWord(state!);
	if (yoloWord) return { text: yoloWord, isError: true };
	// prep evidence is read from the worktree: the bump and changelog entry exist on the branch before the PR merges
	const wtCwd = gateCwd(root, state!);
	// gh#131: a merge ships the branch, not the working tree — an uncommitted fix at this gate is a fix
	// that never ships. verify shows the operator uncommitted paths; release proves them away. A git
	// that cannot answer is a measurement failure, never a refusal — same stance as the merge-base probes.
	const dirtyWt = await sh("git status --porcelain", wtCwd);
	if (dirtyWt.ok && dirtyWt.out.trim()) {
		const n = dirtyWt.out.split("\n").filter((l) => l.trim()).length;
		return { text: `release gate FAILED:\n- ${n} uncommitted path(s) in ${state!.worktree} — a merge ships the branch, not your working tree: commit or discard them, then re-run\n${tail(dirtyWt.out)}`, isError: true };
	}
	// a re-verify flow verify asked for and nobody recorded: the release would ship under the older Verified?
	if (state!.reverifyAsked)
		return { text: `release gate FAILED:\n- flow verify asked the operator Verified? over the review fixes (${ago(state!.reverifyAsked)}) and no answer is recorded — once they answer in chat, run flow verify --confirmed (an unchanged tree is not deployed again); if they said no, fix it and run flow verify again`, isError: true };
	// an openspec flow ships its deltas folded into the baseline: never a change the baseline has not taken
	const noSync = specSyncOwed(root, state!) ?? (await baselineMoved(root, state!, cfg)) ?? (await baselineProblem(root, state!, cfg));
	if (noSync) return { text: `release gate FAILED:\n- ${noSync}`, isError: true };
	// gh#233: the review step ran (or the operator waived it) before anything slow or anything ships
	const noReview = reviewOwed(state!, cfg);
	if (noReview) return { text: `release gate FAILED:\n- ${noReview}`, isError: true };
	// gh#240: the PR body the template asks for exists before Release? is asked — the gate opens and merges the PR
	const noBody = prBodyOwed(root, state!);
	if (noBody && (await gatePublishes(cfg, forgeOf(cfg, await originUrl(root)), root))) return { text: `release gate FAILED:\n- ${noBody}`, isError: true };
	const branchProof = await branchState(wtCwd, cfg.defaultBranch);
	const manifestVer = cfg.versioning.file && existsSync(path.join(wtCwd, cfg.versioning.file))
		? parseVersion(cfg.versioning.file, readFileSync(path.join(wtCwd, cfg.versioning.file), "utf8"))
		: null;
	// tags are only needed on the versioned path; a project without versioning must not be held up by an offline origin
	const remoteTags = cfg.versioning.file && !noVersion ? await releaseTags(root) : [];
	if (remoteTags === null) return { text: "release gate FAILED:\n- cannot list tags on origin (offline?) — retry; local tags do not decide what is already released", isError: true };
	const changelog =
		cfg.release.changelog && existsSync(path.join(wtCwd, cfg.release.changelog))
			? { file: cfg.release.changelog, content: readFileSync(path.join(wtCwd, cfg.release.changelog), "utf8") }
			: null;
	// The changelog's baseline is what was pending before this release. The newest tag wins over the
	// merge base: it is what actually shipped, and a rebase or squash merge can leave the merge base
	// unreachable — a git-topology accident must not refuse a legal release (#97).
	let changelogChanged: boolean | null = null;
	const changelogBase: { pending: string[]; source: "tag" | "merge-base" | "none" } = { pending: [], source: "none" };
	if (changelog) {
		const p = sq(cfg.release.changelog!);
		const mbRef = await mergeBase(wtCwd, cfg.defaultBranch);
		// proof the branch touched the changelog: local refs only, so the check stays offline-safe
		if (mbRef) {
			const changes = await sh(`git diff --name-only ${sq(mbRef)} -- ${p} 2>/dev/null; git ls-files --others --exclude-standard -- ${p}`, wtCwd);
			changelogChanged = changes.out.split("\n").some((l) => l.trim());
		}
		const newest = !noVersion && cfg.versioning.file ? newestTaggedVersion(cfg.versioning.pattern, remoteTags) : null;
		// tag first, merge base as the understudy: `releaseTags` asks origin, so a clone that has not
		// fetched the tag yet must still get a baseline instead of losing the fold proof
		const bases: { ref: string; source: "tag" | "merge-base" }[] = [];
		if (newest) bases.push({ ref: cfg.versioning.pattern.replace("{version}", newest), source: "tag" });
		if (mbRef) bases.push({ ref: mbRef, source: "merge-base" });
		for (const b of bases) {
			const base = await sh(`git show ${sq(b.ref)}:${p} 2>/dev/null || true`, wtCwd);
			if (base.out.trim()) {
				changelogBase.pending = pendingEntryLines(base.out);
				changelogBase.source = b.source;
				break;
			}
		}
	}
	// #164: a hand-resolved merge can commit a leftover marker — content to git, so nothing else catches it
	const markerBase = await mergeBase(wtCwd, cfg.defaultBranch);
	const markerDiff = markerBase ? await sh(`git diff -U0 --no-color --no-ext-diff ${sq(markerBase)} HEAD`, wtCwd) : null;
	const conflictMarkers = markerDiff?.ok ? conflictMarkerLines(markerDiff.out) : undefined;
	const prep = { manifestVersion: manifestVer, remoteTags, changelog, changelogChanged, changelogBase, noFoldCheck: flag("no-fold-check"), conflictMarkers, noMarkerCheck: flag("no-marker-check") };
	// same freshness rule as verify: a green predating a worktree write may not stand for the tree this gate blesses
	// — except across a commit that is nothing but release prep: those greens are carried onto the current tree
	const fpRelease = await worktreeFingerprint(wtCwd);
	const keptThroughPrep = await keepThroughPrep(root, state!, cfg, fpRelease);
	// gh#231: remember why each owed check is owed — the result names it instead of reading like skipped work
	const failedBefore = new Set(Object.entries(state!.checks).filter(([, r]) => !r.ok).map(([n]) => n));
	const staleNow = new Set(freshenChecks(state!, fpRelease));
	if (staleNow.size || keptThroughPrep.length) writeState(root, state!);
	const owedWhy = (n: string) => (staleNow.has(n) ? "the tree changed since it passed" : failedBefore.has(n) ? "its last run failed" : "no run on record");
	// the branch must carry the call the operator made — the kind of step, counted from the newest tag now, so a
	// flow that released first moves this one along. It runs before the generic proofs: when a parallel flow
	// released first, "already tagged" alone would send the agent round a loop.
	const newest = cfg.versioning.file && !noVersion ? newestTaggedVersion(cfg.versioning.pattern, remoteTags) : null;
	if (cfg.versioning.file && choice) {
		let baseVer: string | null = null;
		if (markerBase) {
			const was = await sh(`git show ${sq(`${markerBase}:${cfg.versioning.file}`)} 2>/dev/null`, wtCwd);
			baseVer = was.ok && was.out.trim() ? parseVersion(cfg.versioning.file, was.out) : null;
		}
		const bad = releaseCallProof(choice, manifestVer, newest ? cfg.versioning.pattern.replace("{version}", newest) : null, baseVer, cfg.versioning.file);
		if (bad) {
			// the branch carries a cut a parallel release has since taken: re-cut it (the call is a kind, not a number)
			// and run the gate again over the re-cut tree — once
			let recutWhy = "";
			if (bad.want && !recutting.has(state!.slug)) {
				const r = await recutReleasePrep(root, state!, cfg);
				if ("error" in r) recutWhy = ` (the gate could not re-cut the release prep itself: ${r.error} — merge origin/${cfg.defaultBranch} in and resolve those by hand, then re-run)`;
				if ("line" in r) {
					recutting.add(state!.slug);
					try {
						const again = await gateRelease(o);
						return { ...again, text: `${r.line}\n${again.text}` };
					} finally {
						recutting.delete(state!.slug);
					}
				}
			}
			return { text: `release gate FAILED:\n- ${bad.error}${bad.want && cfg.release.changelog ? `, and head its ${cfg.release.changelog} entry with that version` : ""}${recutWhy}`, isError: true };
		}
	}
	// tier-2 pre-release confirmation is recorded by this very command, so it is excluded here
	// The checks this gate needs green are run by the gate, as verify does (#84) — after the cheap proofs, so a
	// wrong version or a missing changelog entry is refused before minutes are spent on a suite.
	await refreshDocsCode(root, state!, cfg);
	const owed = skipsChecks(state!) ? [] : tierOneChecks(cfg).filter((c) => !state!.checks[c.name]?.ok);
	const assumed = { ...state!.checks, ...Object.fromEntries(owed.map((c) => [c.name, { ok: true, at: now() }])) };
	const gateState = (checks: FlowState["checks"]) => ({ ...state!, checks, noVersion, confirmations: { ...state!.confirmations, "pre-release": { hash: checklistHash(items), at: now() } } });
	const cheap = preReleaseGate(gateState(assumed), cfg, prep);
	if (cheap.length) return { text: `release gate FAILED:\n- ${cheap.join("\n- ")}`, isError: true };
	// read off the records, not this call: an earlier run of this gate (the one that asked Release?) may have carried them
	const carried = Object.entries(state!.checks).filter(([, r]) => r.ok && r.prep).map(([n]) => n);
	let checksNote = carried.length ? ` Checks kept (${carried.join(", ")}): only release prep was committed since they passed.` : "";
	if (owed.length) {
		const ran = await runChecks(root, state!, cfg, owed);
		const why = owed.map((c) => `${c.name}: ${owedWhy(c.name)}`).join("; ");
		if (ran.failed) return { text: `release gate FAILED — a check run at the gate failed (run because ${why}):\n${ran.lines.join("\n")}`, isError: true };
		checksNote += ` Checks ran at the gate (${why}).`;
	}
	const preGate = preReleaseGate(gateState(state!.checks), cfg, prep);
	if (preGate.length) return { text: `release gate FAILED:\n- ${preGate.join("\n- ")}`, isError: true };
	// the build the tag will trigger, proven before anything ships: a broken artifact build found after the
	// tag costs follow-up PRs and a re-cut tag
	if (cfg.release.preflight) {
		const pf = await sh(cfg.release.preflight, wtCwd);
		if (!pf.ok) return { text: `release gate FAILED:\n- release.preflight failed in ${state!.worktree} (${cfg.release.preflight}) — fix it on the branch before anything ships:\n${tail(pf.out)}`, isError: true };
	}
	// a stale session build is the operator's decision, never a block: publishing under an older gate is a
	// legitimate choice (hotfix, offline reload), and refusing would close exactly the emergency the relaxed
	// modes exist for. The gate names both builds, lists what the running code is missing, and folds the
	// update-or-proceed question into the Release? checkpoint — the operator's word, recorded in state.
	const { disk: selfBuild, behind } = buildSkew(root);
	// truly behind, not merely different: a session whose loaded build is NEWER than the checkout's manifest
	// has every proof the checkout would run, and asking about it would be noise.
	const stale = !!behind && !!selfBuild.version && cmpVersions(behind, selfBuild.version) < 0;
	let staleNote = "";
	if (stale) {
		const clPath = path.join(selfBuild.dir, "CHANGELOG.md");
		const missing = existsSync(clPath) && selfBuild.version ? changelogVersionsBetween(readFileSync(clPath, "utf8"), behind, selfBuild.version) : [];
		// advisory, never a question: the operator chose the build when they loaded the session, and /reload is theirs
		staleNote = `released under dev-flow ${behind} (${selfBuild.label} ships ${selfBuild.version ?? "?"}) — proofs newer than ${behind} did not run${missing.length ? ` (shipped since: ${missing.slice(0, 8).join(", ")}${missing.length > 8 ? ` …(${missing.length} total)` : ""})` : ""}; /reload picks up the newer build for the next flow`;
	}
	// #162: Verified? was answered over one tree; commits after it ship under that word unless someone says
	// so. A warning, never a refusal — doc-only moves after verify are normal; the operator decides.
	let postVerify = "";
	let quietAfterVerify = "";
	let unverifiedChange = false;
	if (state!.verifiedHead) {
		// gh#180: upstream work merged in after the verdict was approved on its own branch — only the branch's
		// own commits are news to the operator; the merged-in ones are a count, not a list to wade through
		const d = cfg.defaultBranch;
		const upstream = (await sh(`git rev-parse --verify -q ${sq(`refs/remotes/origin/${d}`)}`, wtCwd)).ok ? `origin/${d}` : (await sh(`git rev-parse --verify -q ${sq(`refs/heads/${d}`)}`, wtCwd)).ok ? d : "";
		const range = `${sq(state!.verifiedHead)}..HEAD${upstream ? ` --not ${sq(upstream)}` : ""}`;
		// one record per commit: "<sha> <subject>" then the files it touched (\x1e starts a record)
		const since = await sh(`git log --no-decorate --name-only --format=%x1e%H%x20%h%x20%s ${upstream ? "--no-merges " : ""}${range}`, wtCwd);
		const listed = since.ok
			? since.out.split("\x1e").map((rec) => rec.split("\n").map((l) => l.trim()).filter(Boolean)).filter((r) => r.length).map(([head, ...files]) => ({ full: head.split(" ")[0], line: head.split(" ").slice(1).join(" "), files }))
			: [];
		const all = upstream ? await sh(`git rev-list --count ${sq(state!.verifiedHead)}..HEAD`, wtCwd) : null;
		const mergedIn = all?.ok ? Math.max(0, Number.parseInt(all.out.trim(), 10) - listed.length) : 0;
		// gh#187: the release-prep commit (the bump, the changelog entry, whatever else the bump rewrites — an
		// image tag in a compose file) lands after Verified? by design and no container verdict could cover
		// it. It is the commit that touches the version file, or one that touches nothing but prep files.
		const prepSet = prepFiles(cfg);
		// gh#298: a rebase replays the verified commits under new ids — same content, so not news. When the verified
		// head is no longer an ancestor, a commit whose patch (prep files left out, where a rebase conflict usually
		// lands) matches one the operator verified rides under the word; changed content still asks.
		const rewritten = upstream && !(await sh(`git merge-base --is-ancestor ${sq(state!.verifiedHead)} HEAD`, wtCwd)).ok;
		const replayed = new Set<string>();
		if (rewritten) for (const sha of await rebaseReplays(wtCwd, `${sq(state!.verifiedHead)} --not ${sq(upstream)}`, range, [...prepSet])) replayed.add(sha);
		const commits = listed.filter((c) => !replayed.has(c.full));
		const replayNote = replayed.size ? `${replayed.size} commit(s) a rebase replayed with the patch the operator verified ride under it` : "";
		const isPrep = (c: { files: string[] }) => (!!cfg.versioning.file && c.files.includes(cfg.versioning.file)) || (c.files.length > 0 && c.files.every((f) => isPrepFile(prepSet, f)));
		const prep = commits.filter(isPrep);
		// docs and tests ship no behaviour the operator's look could have caught: they ride under the verdict, named
		const quiet = commits.filter((c) => !isPrep(c) && c.files.length > 0 && c.files.every(nonBehaviourPath));
		const changed = commits.filter((c) => !isPrep(c) && !quiet.includes(c));
		quietAfterVerify = [quiet.length ? `${quiet.length} docs/test-only commit(s) after Verified? (${quiet.map((c) => c.line.split(" ")[0]).join(", ")}) ride under it` : "", replayNote].filter(Boolean).join("; ");
		// changed code shipping under an earlier word is friction the closing reflection should look at
		unverifiedChange = changed.length > 0;
		if (changed.length)
			postVerify = `${changed.length} commit(s) landed after the operator's Verified? (given over ${state!.verifiedHead.slice(0, 7)}): ${changed.slice(0, 6).map((c) => c.line).join(" | ")}${changed.length > 6 ? ` …(${changed.length - 6} more)` : ""}${prep.length ? ` (release prep ${prep.map((c) => c.line.split(" ")[0]).join(", ")} not counted)` : ""}${mergedIn ? ` (+${mergedIn} merged in from ${upstream}, not listed)` : ""} — the verify verdict does not cover them: if behaviour changed, re-run flow verify (at pre-release it redeploys and re-asks Verified? over the current tree) before Release?, and either way say in the PR body which commit the verdict was given over`;
	}
	// a standing yolo (given at an earlier checkpoint) stops short of Release? when the playbook says so, or
	// when commits landed after Verified? — the word was given before those commits existed (gh#176).
	// --confirmed is the operator's own answer at this checkpoint, yolo-at-Release? included: it always stands.
	// gh#219, gh#217: --confirmed is the operator's answer to a question this gate put to them. Where a question
	// must be put — a standing yolo the playbook or new commits hold back, or a stale build only they can choose
	// to release under — a --confirmed that arrives before the gate asked answers nothing: it is a replayed
	// flag, and the "by operator choice" record would name a choice nobody was offered. The gate asks first; the
	// answer to that ask (an operator message after it — the grant ledger's rule) is what stands.
	// until-release guards a version cut under an earlier word: a flow that merges unversioned (docs, a spec capture)
	// cuts nothing, so a standing yolo carries it through Release? like any other checkpoint
	const untilRelease = cfg.release.yolo === "until-release" && !state!.noVersion;
	const holdWhy = !state!.yolo
		? ""
		: untilRelease
			? "the playbook sets yolo = until-release: a yolo given earlier never answers Release? — ask it"
			: postVerify
				? "a yolo given earlier does not cover commits that landed after Verified? — ask Release? with them named"
				: "";
	// gh#206: a yolo held back only by the playbook's until-release knob carries nothing new for the operator
	// to weigh — it just means "Release? is asked like on any flow". Their chat answer (a plain --confirmed)
	// stands on the first call, as it does on a flow without yolo; asking first made them repeat a word already
	// given. gh#219's shape — `--yolo --confirmed` replayed from the plan-stage word — still gets the question.
	// Commits after Verified? and a stale build carry news, so those holds always ask first.
	// gh#254: the agent carried the standing yolo onto the call as `--yolo --confirmed` after the operator had
	// answered Release? in chat, and the replay guard threw the fresh answer out with the replayed flag. A replay
	// has no operator message behind it since Verified? moved the flow here; an answer does — so a message in
	// this session after that point lets the flag stand, and only a true replay is asked first.
	const vm = state!.verifiedAtMessage;
	const spokeSinceVerify = !!vm && vm.key === sess.key && typeof sess.operatorMessages === "number" && sess.operatorMessages > vm.users;
	const untilReleaseOnly = untilRelease && !postVerify;
	const mustAskFirst = !!holdWhy && !(untilReleaseOnly && (!flag("yolo") || spokeSinceVerify));
	const confirmed = flag("confirmed") && !(mustAskFirst && !ui.hasUI && state!.pendingAsk !== "Release?");
	const yoloHeld = confirmed ? "" : holdWhy;
	// gh#198: release.ask = on-change — Release? answers itself when it would only re-confirm Verified?: the call
	// is on record, nothing but release prep landed since, and no other question (stale build, a major bump) is open
	// a yolo held back only by until-release, over a Verified? the operator gave themselves, is no yolo here: Release?
	// answers itself on-change like on any flow — the word that covers the tree is theirs, not the standing yolo's
	const yoloStands = !!state!.yolo && !(untilRelease && state!.verifiedBy === "operator");
	const onChange = cfg.release.ask !== "always" && !confirmed && !yoloStands;
	const askWhy = !onChange
		? ""
		: !state!.verifiedHead
			? "no Verified? tree on record to compare against"
			: cfg.versioning.file && !choice
				? "no release call on record — ask it with Release?: patch, minor, major, or merge unreleased"
				: relArg.choice && relArg.choice !== state!.versionChoice
					? `the release call changes (${state!.versionChoice ?? "none"} → ${relArg.choice}) — changing it is the operator's word`
				: postVerify
					? "commits beyond release prep landed after Verified?"
					: choice === "next" && newest && manifestVer && majorBump(newest, manifestVer)
								? `${newest} → ${manifestVer} is a major bump — the playbook's versioned call does not choose that`
								: "";
	const auto = onChange && !askWhy;
	let audit = confirmed ? " (confirmed by operator instruction)" : auto ? ` (auto-answered: release.ask = on-change — ${describeVersionChoice(choice ?? "next", state!.versionFrom)} is the call on record, and only release prep${quietAfterVerify ? ", docs or tests" : ""} landed since Verified?)` : yoloStands ? " (yolo: pre-confirmed)" : "";
	const askPending = !auto && !confirmed && (!yoloStands || !!yoloHeld);
	if (askPending) {
		markPendingAsk(root, state!, "Release?");
		if (!ui.hasUI) {
			const callAsk = cfg.versioning.file && !choice ? " — also ask the release call: a patch, minor or major release, or merge unreleased (no bump, no tag)?" : "";
			// gh#288: changed code after Verified? is one question, not two — a re-verify after a Release? answer spent it
			const oneQuestion = unverifiedChange && cfg.release.ask !== "always" && !callAsk
				? "ask ONE question, not both: if these commits change behaviour, run flow verify now and ask Verified? over the new deploy — Release? then answers itself (release.ask = on-change); only if they do not, ask 'Release?' with them named and "
				: "";
			const owedAsk = owedChecks(state!);
			return { text: needsOperator(`ready to publish${yoloHeld ? ` (${yoloHeld})` : ""}${askWhy ? ` (asked: ${askWhy})` : ""}${postVerify ? ` — ${postVerify}` : ""}${owedAsk.length ? ` — owed checks nobody made in this flow (name them; they ship unchecked unless someone checks them first): ${owedAsk.join("; ")}` : ""}${callAsk}`, "Release?", `${oneQuestion}re-run with --confirmed once the operator answered 'Release?' in chat${callAsk ? " (add --version=patch|minor|major or --no-version for their release call)" : ""}`), isError: true };
		}
		const ok = await ui.confirm("Enter release", `Release ${state!.slug}${manifestVer ? ` v${manifestVer}` : ""}${noVersion ? " (unversioned — merge + changelog entry only: no bump, no tag for this flow)" : ""}? Publishing starts: PR, merge${noVersion ? "" : ", tag"} — release-done afterwards needs no further answer.${staleNote ? `\n\n${staleNote}` : ""}${postVerify ? `\n\n${postVerify}` : ""}${yoloHeld ? `\n\n(${yoloHeld})` : ""}`);
		if (!ok) {
			delete state!.pendingAsk;
			writeState(root, state!);
			return { text: "release declined — keep preparing in pre-release" };
		}
		audit = " (confirmed in dialog)";
	}
	if (choice) recordReleaseCall(root, state!, cfg, choice);
	if (noVersion) state!.noVersion = true;
	else delete state!.noVersion;
	if (unverifiedChange) state!.friction = (state!.friction ?? 0) + 1;
	state!.confirmations = { ...state!.confirmations, "pre-release": { hash: checklistHash(items), at: now() } };
	state!.approvals["pre-release"] = now();
	state!.stage = "release";
	// a skipped proof is never silent: the gate says which one and why (#97)
	const foldNote = !changelog
		? ""
		: flag("no-fold-check")
			? " Warning: the changelog fold proofs were skipped (--no-fold-check) — check that the entry carries what was pending."
			: changelogBase.source === "none"
				? " Warning: no tag or merge base to compare against, so the changelog fold was not proven — check the entry by hand."
			: "";
	// no number is pinned here: the version of record is read when the tag is cut, from the tree that merged
	// (a merge of the default branch after this point may re-bump it), and checked against the call again
	delete state!.releaseVersion;
	if (stale) state!.staleBuild = `${behind} (${selfBuild.label} ${selfBuild.version ?? "?"})`;
	delete state!.pendingAsk;
	// on GitHub the gate runs the release stage itself: the Release? answer (or its self-answer) is what authorizes
	// the merge and the tag, exactly as it authorized the agent to run them by hand
	const selfPublish = await gatePublishes(cfg, forgeOf(cfg, await originUrl(root)), root);
	if (selfPublish) state!.publish = {};
	else delete state!.publish;
	writeState(root, state!);
	const owedRel = owedChecks(state!);
	const owedRelNote = owedRel.length ? ` Owed checks, shipping unchecked: ${owedRel.join("; ")}.` : "";
	const approved = `release approved${audit}${owedRelNote}${state!.noVersion ? " — unversioned: no bump or tag; your changelog entry rides under Unreleased until the next versioned release folds it" : ""} — entering release stage.${manifestVer ? ` Version ${manifestVer}.` : ""}${checksNote}${foldNote}${staleNote ? ` ${staleNote}.` : ""}${postVerify ? ` Warning: ${postVerify}.` : ""}${quietAfterVerify ? ` ${quietAfterVerify}.` : ""}\n${describeBranchState(branchProof, cfg.defaultBranch)}`;
	if (selfPublish) return publishAndRecord(o, state!, approved);
	return { text: `${approved}\n${AGENT_MARK}next: ${nextHint(state!, cfg)}` };
}

/** How long release-done waits on the publish CI a tag push started; a seam so tests run in milliseconds. */
export const artifactWait = {
	budgetMs: 15 * 60_000,
	pollMs: 20_000,
	/** a tag pushed seconds ago may not have a run yet: look this long before deciding there is none */
	appearMs: 60_000,
	sleep: (ms: number) => new Promise<void>((r) => setTimeout(r, ms)),
	clock: () => Date.now(),
	runs: (tag: string, root: string): Promise<TagRun[] | null> => tagRuns(tag, root),
};

export interface TagRun { status: string; conclusion: string; url: string; workflowName: string }

/** The workflow runs a tag push started (GitHub names the tag as the run's branch); null when gh cannot say. */
async function tagRuns(tag: string, root: string): Promise<TagRun[] | null> {
	const r = await sh(`gh run list --branch ${sq(tag)} --event push --limit 20 --json status,conclusion,url,workflowName`, root, 30_000);
	if (!r.ok) return null;
	try {
		const rows = JSON.parse(r.out) as TagRun[];
		return Array.isArray(rows) ? rows : null;
	} catch {
		return null;
	}
}

/** Probe the release artifact; when it is missing and the tag's CI is still running, wait for that CI
 *  (bounded) and probe again. `waited` says what the wait saw, for the gate's note or its refusal. */
export async function awaitArtifact(cmd: string, tag: string, root: string): Promise<{ ok: boolean; out: string; waited: string }> {
	const start = artifactWait.clock();
	const mins = () => `${Math.max(1, Math.round((artifactWait.clock() - start) / 60_000))} min`;
	let greenAt: number | null = null; // a registry can answer "not found" for a minute after the run that pushed to it went green
	for (let round = 0; ; round++) {
		const art = await sh(cmd, root);
		if (art.ok) return { ...art, waited: round ? `after waiting ${mins()} for the publish CI ${tag} started` : "" };
		const runs = await artifactWait.runs(tag, root);
		if (runs === null) return { ...art, waited: "" }; // gh cannot say: the plain probe result stands
		const elapsed = artifactWait.clock() - start;
		const pending = runs.filter((r) => r.status !== "completed");
		if (!runs.length && elapsed >= artifactWait.appearMs)
			return { ...art, waited: `no CI run was started by ${tag} — publish by hand, or check that the publish workflow triggers on tags` };
		if (runs.length && !pending.length) {
			const failed = runs.filter((r) => r.conclusion !== "success" && r.conclusion !== "skipped" && r.conclusion !== "neutral");
			if (!failed.length && greenAt === null) greenAt = artifactWait.clock();
			if (!failed.length && artifactWait.clock() - (greenAt ?? 0) < artifactWait.appearMs) {
				await artifactWait.sleep(artifactWait.pollMs);
				continue;
			}
			return {
				...art,
				waited: failed.length
					? `the CI ${tag} started did not pass — ${failed.map((r) => `${r.workflowName}: ${r.conclusion || "?"} (${r.url})`).join(", ")}; fix and re-publish, then re-run flow finish`
					: `every CI run ${tag} started finished green, yet the artifact is missing — check where the publish workflow pushes`,
			};
		}
		if (elapsed >= artifactWait.budgetMs)
			return { ...art, waited: `the publish CI is still running after ${mins()} (${pending.map((r) => `${r.workflowName}: ${r.url}`).join(", ")}) — re-run flow finish once it finishes` };
		await artifactWait.sleep(artifactWait.pollMs);
	}
}

export async function gateReleaseDone(o: GateCtx): Promise<RunResult> {
	const { root, sess, cfg, flag, slugArg } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	const errs = releaseGate(state!);
	// the version of record is what shipped (#52) — never a re-read of a main checkout that may be behind: what the
	// gate tagged, else the merge commit's own version file, else the feature branch's head (a hand-run publish)
	const shippedAt = state!.publish?.merged || (state!.branch && (await sh(`git rev-parse -q --verify ${sq(`refs/heads/${state!.branch}`)}`, root)).ok ? state!.branch : "");
	const shipped = !state!.releaseVersion && cfg.versioning.file && !state!.noVersion && shippedAt ? await sh(`git show ${sq(`${shippedAt}:${cfg.versioning.file}`)} 2>/dev/null`, root) : null;
	const manifestVer: string | null = state!.releaseVersion ?? (shipped?.ok && shipped.out.trim() ? parseVersion(cfg.versioning.file!, shipped.out) : null);
	if (manifestVer && !state!.noVersion) state!.releaseVersion = manifestVer;
	if (cfg.versioning.file && !state!.noVersion && !manifestVer) errs.push(`no version to record: ${cfg.versioning.file} has none at ${shippedAt || "the feature branch"} — fix the playbook, or ship this flow unversioned`);
	const expectedTag = manifestVer ? cfg.versioning.pattern.replace("{version}", manifestVer) : null;
	const origin = await originUrl(root);
	const hasOrigin = origin !== null;
	const forgeName = forgeOf(cfg, origin);
	// one round-trip answers both questions about the tag: is it there, and did it leave this laptop (#52)
	const tags = expectedTag ? await releaseTags(root) : [];
	if (tags === null) errs.push("cannot list tags on origin (offline?) — retry: local tags must not decide what is already released");
	else if (expectedTag && manifestVer) {
		const verrs = versionTagGate(manifestVer, cfg.versioning.pattern, tags);
		if (verrs.length) {
			// the actionable version of "not on the forge": the tag exists but never got pushed
			const local = hasOrigin ? (await sh(`git tag --list ${sq(expectedTag)}`, root)).out.trim() : "";
			if (local) errs.push(`tag ${expectedTag} is local-only — git push origin ${expectedTag} (git push --follow-tags silently skips lightweight tags; tag with git tag -a and push the ref explicitly)`);
			else errs.push(...verrs);
		}
		// never publish behind what the forge already has — that is how a stale manifest republished
		// the previous version and its artifact probe passed (#52)
		const newest = newestTaggedVersion(cfg.versioning.pattern, tags);
		if (newest && cmpRelease(newest, manifestVer) > 0) errs.push(`${cfg.versioning.pattern.replace("{version}", newest)} is already tagged — refusing to release ${expectedTag} behind it`);
		if (!verrs.length) {
			const reach = await sh(`git merge-base --is-ancestor ${sq(expectedTag)} origin/${cfg.defaultBranch} 2>/dev/null || git merge-base --is-ancestor ${sq(expectedTag)} ${cfg.defaultBranch}`, root);
			if (!reach.ok) errs.push(`tag ${expectedTag} is not reachable from ${cfg.defaultBranch} — tag what actually shipped on ${cfg.defaultBranch}`);
		}
	}
	let artNote = "";
	if (expectedTag && cfg.release.artifact) {
		if (flag("no-artifact-check")) artNote = "Artifact check skipped (--no-artifact-check).";
		else {
			const cmd = cfg.release.artifact.replaceAll("{version}", manifestVer!).replaceAll("{tag}", expectedTag);
			// the tag push is what starts the publish CI: a miss right after it is usually "not yet" — only a
			// tag that is really on the forge has a run worth waiting for (gh#179)
			const art = forgeName === "github" && !errs.length ? await awaitArtifact(cmd, expectedTag, root) : { ...(await sh(cmd, root)), waited: "" };
			if (art.ok) artNote = `Artifact verified for ${manifestVer}${art.waited ? ` ${art.waited}` : ""}.`;
			else errs.push(`artifact not published — release.artifact check failed (${cmd}):\n${tail(art.out)}${art.waited ? `\n${art.waited}` : ""}`);
		}
	}
	// merge policy: did what actually landed agree with what the playbook says? A measured contradiction
	// refuses the release record; what dev-flow cannot see stays an advisory — the split the changelog
	// proofs learned (#97): an invisible topology never blocks a legal release.
	let mergeNote = "";
	if (cfg.release.merge && cfg.release.merge !== "any" && state!.branch) {
		const br = state!.branch;
		await sh(`git fetch -q origin ${sq(br)} 2>/dev/null; git fetch -q origin ${sq(cfg.defaultBranch)} 2>/dev/null`, root);
		const refsOk = hasOrigin && (await sh(`git show-ref --quiet --verify ${sq(`refs/remotes/origin/${br}`)} ${sq(`refs/remotes/origin/${cfg.defaultBranch}`)}`, root)).ok;
		// ancestry proves "not squashed, not rebased"; a squash and a rebase look identical here, so when it
		// fails the forge itself is asked which one it was (gh/glab; self-hosted stays an advisory)
		const ancestor = refsOk ? (await sh(`git merge-base --is-ancestor origin/${sq(br)} origin/${sq(cfg.defaultBranch)}`, root)).ok : null;
		const proof = mergeShapeProof(cfg.release.merge, { ancestor, forgeStyle: ancestor === false ? await forgeMergeStyle(gateCwd(root, state!), forgeName, br) : null, forgeAsked: forgeName === "github" || forgeName === "gitlab", branch: br, defaultBranch: cfg.defaultBranch });
		if (proof.errors.length) errs.push(...proof.errors);
		else mergeNote = proof.note;
	}
	if (errs.length) return { text: `release gate FAILED:\n- ${errs.join("\n- ")}`, isError: true };
	// no checkpoint here — the operator's Release? answer covered the whole publication; everything left is objective checks
	const releasesWanted = !!manifestVer && !flag("no-release-create") && cfg.release.releases !== false;
	let ghNote = "";
	let bodyOfRecord: string | null = null; // the changelog entry the forge body must match (#97)
	let bodyNote = "";
	if (manifestVer && flag("no-release-create")) ghNote = "Forge release skipped (--no-release-create).";
	else if (manifestVer && !releasesWanted) ghNote = "no forge release created (release.releases = false — the playbook says publication is manual; a stale key is how a repo ends up with tags and an empty Releases page #85).";
	else if (manifestVer && releasesWanted) {
		// forge release for the verified tag — gh for GitHub, glab for GitLab. A failed create is no
		// longer the end of the story: the proof below asks the forge whether anything is there (#63, #85)
		const tag = expectedTag!;
		if (forgeName === "self") ghNote = "Forge release skipped (forge=self — publication stays manual).";
		else {
			// the body is the changelog entry for this version (#97); the tag annotation only stands in
			// when the changelog has no entry for it — and never the output of a failed command, which
			// is how a shell error became a release body (#51)
			const notesRes = await sh(tagNotesCommand(tag), root);
			const annotation = notesRes.ok ? notesRes.out.trim() : "";
			let changelogText: string | null = null;
			if (cfg.release.changelog) {
				const cl = path.join(gateCwd(root, state!), cfg.release.changelog);
				if (existsSync(cl)) changelogText = readFileSync(cl, "utf8");
			}
			const picked = pickReleaseNotes({ changelog: changelogText, version: manifestVer, annotation });
			const notes = picked.notes;
			if (picked.source === "changelog") bodyOfRecord = notes;
			let notesNote = "";
			if (picked.source === "changelog") notesNote = `notes from ${cfg.release.changelog}. `;
			else if (picked.source === "annotation") notesNote = `notes from the ${tag} tag annotation — ${cfg.release.changelog ?? "no changelog"} has no ${manifestVer} entry, so the release page does not read like the changelog. `;
			else if (!notesRes.ok) notesNote = `no release notes (the tag command failed: ${tail(notesRes.out)}). `;
			else if (annotation && looksLikeShellError(annotation)) notesNote = "no release notes (the tag command returned a shell error, not a body). ";
			else notesNote = `no release notes (tag ${tag} carries no annotation${cfg.release.changelog ? ` and ${cfg.release.changelog} has no ${manifestVer} entry` : ""} — tag with git tag -a). `;
			const cmd = forgeName === "gitlab"
				? `glab release create ${sq(tag)} --name ${sq(tag)}${notes ? ` --notes ${sq(notes)}` : ""}`
				: `gh release create ${sq(tag)} --title ${sq(tag)}${notes ? ` --notes ${sq(notes)}` : ""}`;
			const gr = await sh(cmd, root);
			// a failed create is the operator's call to decline, never a choice we make for them — stamp it so finish names it (#63)
			if (gr.ok) delete state!.forgeReleaseSkipped; // a successful retry lifts the stamp
			else state!.forgeReleaseSkipped = tail(gr.out);
			ghNote = gr.ok ? `${forgeName} release ${tag} created. ${notesNote}`.trim() : `${forgeName} release skipped: ${tail(gr.out)}`;
		}
	}
	const skew = buildSkew(root);
	const openRelease = checklistPending(cfg, state!, "release");
	// release-stage items have no gate of their own: the operator's Finish? answer is what closes them, so
	// name them at the last objective gate — on the way out too, or the refusal hides half the story
	const openNote = openRelease ? `release-stage checklist still open (${openRelease}): ${applicableItems(cfg, state!, "release").map((i) => i.text).join(" | ")} — do these from the main checkout now, then flow finish --note="<what each showed>" (no question to ask).` : "";
	// #85: ask the forge whether the release exists instead of trusting the attempt. #51, #60 and #63
	// were three ways of recording a release nothing published, and the artifact probe saw none of them
	if (releasesWanted && expectedTag && forgeName !== "self") {
		const view = forgeName === "gitlab" ? `glab release view ${sq(expectedTag)}` : `gh release view ${sq(expectedTag)}`;
		if (!(await sh(view, root)).ok) {
			return { text: `release gate FAILED:\n- no ${forgeName} release exists for ${expectedTag} — create it (${view.split(" ")[0]} release create ${expectedTag}) or, if publication is deliberately manual, say so with release.releases = false in project.md${ghNote ? `. ${ghNote}` : ""}${openNote ? ` ${openNote}` : ""}`, isError: true };
		}
		delete state!.forgeReleaseSkipped; // the forge has it, whatever the create call reported
		ghNote += `${ghNote ? " " : ""}Release ${expectedTag} verified on ${forgeName}.`;
		// #97: the changelog entry is the release body — prove the forge kept it. gh normalizes the
		// markdown it stored, so the comparison normalizes too; on another forge say it was skipped
		// rather than guess at a JSON shape nobody pinned.
		if (bodyOfRecord !== null) {
			if (forgeName !== "github") bodyNote = `Release body proof skipped (forge=${forgeName}).`;
			else {
				const got = await sh(`gh release view ${sq(expectedTag)} --json body --jq .body`, root);
				if (!got.ok) bodyNote = `warning: could not read back the ${expectedTag} release body — compare it with ${cfg.release.changelog} by hand.`;
				else if (normalizeReleaseBody(got.out) !== normalizeReleaseBody(bodyOfRecord))
					return {
						text: `release gate FAILED:\n- the ${expectedTag} release body is not the ${cfg.release.changelog} entry for ${manifestVer} — publish the entry as the body: gh release edit ${expectedTag} --title ${expectedTag} --notes-file <(the entry)\n  forge body starts: ${tail(normalizeReleaseBody(got.out), 4)}\n  changelog entry starts: ${tail(normalizeReleaseBody(bodyOfRecord), 4)}`,
						isError: true,
					};
				else bodyNote = `Release ${expectedTag} body matches ${cfg.release.changelog}.`;
			}
		}
	}
	state!.approvals.release = now();
	const tailNote = [
		// a session that shipped from behind: the code it runs is not the code the checkout just released
		state!.staleBuild
			? `stale build noted at the release gate: this session ran dev-flow ${state!.staleBuild} — proofs newer than it did not run.`
			: skew.behind
				// #117: the pair (session vs what the disk ships) makes the warning actionable where it prints;
				// a second registered copy is what made the skew confusing on the report — name it too
				? `warning: ${skew.line}.${copyWarning() ? ` ${copyWarning()}` : ""}`
			: "",
		mergeNote,
		openNote,
		ghNote,
		bodyNote,
		artNote,
	].filter(Boolean).join(" ");
	writeState(root, state!);
	return { text: `release recorded as complete${state!.noVersion ? " (unversioned — the changelog entry ships under Unreleased; the next versioned release folds it)" : ""}.${tailNote ? ` ${tailNote}` : ""}\n${AGENT_MARK}next: ${nextHint(state!, cfg)}` };
}

/** finish, with the release record folded in: published but not yet recorded, finish runs release-done's
 *  proofs itself — that gate asks nothing, so a separate call was a round trip with no decision in it.
 *  Its refusal is finish's refusal; its report heads finish's. */
export async function gateFinish(o: GateCtx): Promise<RunResult> {
	const { state, err } = needState(o.root, o.sess, o.slugArg);
	if (err || !state || state.approvals.release || state.stage !== "release" || !state.approvals["pre-release"]) return gateFinishCore(o);
	const rec = await gateReleaseDone({ ...o, rest: o.rest.filter((a) => a !== "--confirmed" && a !== "--yolo") });
	if (rec.isError) return rec;
	const recorded = rec.text.split("\n").filter((l) => !l.startsWith(AGENT_MARK)).join("\n");
	// gh#205: release-stage items (a post-merge build, a deploy check from the default branch) are work done after
	// the merge. A separate release-done names them while the worktree still stands; folded into finish, one
	// call recorded the release and removed everything, so an unversioned flow never saw them. Stop once here.
	const fin = await gateFinishCore(o);
	return { ...fin, text: `${recorded}\n\n${fin.text}` };
}

/** The first line of a finish refusal, short enough for a footer-adjacent status row. */
export function finishStopReason(text: string): string {
	const line = text.replace(new RegExp(`^${NEEDS_OPERATOR}:?\\s*`), "").split("\n").find((l) => l.trim()) ?? "finish refused";
	const t = line.replace(/^finish( blocked)?:?\s*(—\s*)?/, "").replace(/:$/, "").trim();
	return t.length > 120 ? `${t.slice(0, 119)}…` : t;
}

/** flow finish, recording why it stopped: a released flow whose finish refuses (a dirty checkout, a failed
 *  after-merge check, a reflection that did not report, a worktree that would not go, Finish? declined) gets
 *  `finishStopped` on its state, so the footer (🏁⚠️), flow status, the next hint and the doctor name it after
 *  this session is gone — a released flow left hanging is otherwise silent. A question to the operator is
 *  not a stop (💬 says it), and the reason clears there; a finish that completes removes the state with it. */
export async function gateFinishCore(o: GateCtx): Promise<RunResult> {
	const res = await finishCoreRun(o);
	const slug = o.slugArg ?? o.sess.slug;
	const st = slug ? readState(o.root, slug) : null;
	if (!st?.approvals.release) return res; // gone (finished) or never released: nothing hangs
	const declined = !res.isError && res.text.startsWith("finish declined");
	const asked = !!res.isError && res.text.includes(NEEDS_OPERATOR);
	if (asked) {
		if (st.finishStopped) {
			delete st.finishStopped;
			writeState(o.root, st);
		}
	} else if (declined || res.isError) {
		st.finishStopped = { at: now(), reason: declined ? "Finish? declined" : finishStopReason(res.text) };
		writeState(o.root, st);
	}
	return res;
}

async function finishCoreRun(o: GateCtx): Promise<RunResult> {
	const { root, ui, sess, cfg, flag, slugArg, takeYoloWord } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	if (!state!.approvals.release)
		return { text: `finish closes a released feature — stage is "${state!.stage}" and no release is recorded; publish it first — flow release (to abandon an unfinished feature, run flow abort)`, isError: true };
	// an earlier finish did everything but delete the feature folder: only that delete is left to retry
	if (state!.cleanupLeft?.length) {
		const left = removeFeatureDir(root, state!.slug);
		if (left.length) {
			state!.cleanupLeft = left;
			writeState(root, state!);
			return { text: `finish stopped — ${leftoverNote(root, left, "flow finish again")}`, isError: true };
		}
		if (sess.slug === state!.slug) sess.bind(null);
		return { text: `feature ${state!.slug} done — .dev-flow/${state!.slug}/ removed (the rest was closed by the earlier finish).` };
	}
	// after this the flow state is gone: nothing may sit uncommitted or unpushed
	const dirty = await sh("git status --porcelain", root);
	// dev-flow's own folder is never the operator's uncommitted work — another flow's state least of all
	const work = dirty.ok ? operatorDirt(dirty.out) : "";
	if (work.trim()) return { text: `main checkout has uncommitted changes — commit them first (finish deletes .dev-flow/${state!.slug}/):\n${tail(work)}`, isError: true };
	const origin = await originUrl(root);
	const hasOriginF = origin !== null;
	// gh#234/gh#228: judge the local default branch, not whatever HEAD the main checkout happens to be on, and
	// name what is local-only — playbook tracking is a note, anything else must reach origin first
	const checkoutBranch = await currentBranch(root);
	const localDef = `refs/heads/${cfg.defaultBranch}`;
	let aheadNote = "";
	if (hasOriginF && (await sh(`git rev-parse --verify -q ${sq(localDef)}`, root)).ok) {
		const log = await sh(`git log --no-decorate --name-only --format=%x1e%h%x20%s ${sq(`origin/${cfg.defaultBranch}`)}..${sq(localDef)}`, root);
		if (log.ok) {
			const commits = log.out.split("\x1e").map((r) => r.split("\n").map((l) => l.trim()).filter(Boolean)).filter((r) => r.length).map(([line, ...files]) => ({ line, files }));
			const ahead = localDefaultAhead({ defaultBranch: cfg.defaultBranch, checkoutBranch, commits });
			if (ahead?.block) return { text: ahead.block, isError: true };
			aheadNote = ahead?.note ?? "";
		}
	}
	// close-out also syncs the main checkout: a released flow must never leave local
	// <default> trailing origin — the push check above proved nothing local-only remains, so a
	// differing sha means local trails and the fast-forward is safe. never a merge: a diverged
	// or not-checked-out main prints the operator's exact command instead of touching anything
	let syncNote = aheadNote;
	if (hasOriginF && !aheadNote) {
		const localSha = await sh(`git rev-parse --verify -q ${sq(localDef)}`, root);
		const originSha = await sh(`git rev-parse ${sq(`origin/${cfg.defaultBranch}`)}`, root);
		if (localSha.ok && originSha.ok && localSha.out.trim() !== originSha.out.trim()) {
			const onDefault = checkoutBranch === cfg.defaultBranch;
			// off the default branch, the local ref moves without touching the checkout: fetch into it fast-forward-only
			const ff = onDefault
				? await sh(`git merge --ff-only ${sq(`origin/${cfg.defaultBranch}`)}`, root)
				: await sh(`git fetch -q . ${sq(`refs/remotes/origin/${cfg.defaultBranch}:${localDef}`)}`, root);
			syncNote = ff.ok
				? ` local ${cfg.defaultBranch} fast-forwarded to origin/${cfg.defaultBranch}${onDefault ? "" : ` (the main checkout stays on ${checkoutBranch})`}.`
				: ` local ${cfg.defaultBranch} trails origin/${cfg.defaultBranch} and did not fast-forward cleanly — sync by hand: git -C ${sq(root)} ${onDefault ? "pull --ff-only" : `fetch . origin/${cfg.defaultBranch}:${cfg.defaultBranch}`}`;
		}
	}
	// After-merge checks (flow-check blocks under ## release): run from the main checkout, which now holds the
	// merged release, before anything is removed. They are the scripted form of a release-stage checklist item —
	// the gate sees them pass instead of the operator waving through a command the agent says it ran (gh#210).
	let releaseChecksNote = "";
	if (!state!.docs && cfg.releaseChecks.length) {
		const owed = cfg.releaseChecks.filter((c) => !state!.checks[`release:${c.name}`]?.ok);
		for (const c of owed) {
			const res = await sh(c.cmd, root, undefined, devEnv(root, state!, cfg));
			state!.checks[`release:${c.name}`] = { ok: res.ok, at: now() };
			writeState(root, state!);
			if (!res.ok) return { text: `finish blocked — after-merge check "${c.name}" failed in the main checkout (${c.cmd}); nothing was removed:\n${tail(res.out)}`, isError: true };
		}
		releaseChecksNote = ` after-merge checks green (${cfg.releaseChecks.map((c) => c.name).join(", ")}).`;
	}
	// the cleanup part of closing out: drop the worktree and branch the release consumed
	const wt = worktreeAbs(root, state!);
	let closeNote: string;
	let unmergedNote = "";
	if (wt && existsSync(wt)) {
		const status = await sh(`git -C ${sq(wt)} status --porcelain`, root);
		const unmerged = await sh(`git -C ${sq(wt)} log origin/${cfg.defaultBranch}..HEAD --oneline 2>/dev/null || git -C ${sq(wt)} log ${cfg.defaultBranch}..HEAD --oneline`, root);
		const unmergedLines = unmerged.out.split("\n").filter(Boolean);
		// the refusal names the paths, not just the count — same proof verify and release print (gh#131)
		if (status.out.trim()) return { text: `finish blocked:\n- worktree has uncommitted changes — commit or discard them first:\n${tail(status.out)}`, isError: true };
		if (unmergedLines.length) {
			const policy = cfg.release.merge;
			// "not on the default branch" is only a violation when the ancestry is measurable: with no origin,
			// or a branch that was never pushed, the same count describes a local-only repo, not a squash
			const measurable = hasOriginF && !!state!.branch && (await sh(`git show-ref --quiet --verify ${sq(`refs/remotes/origin/${state!.branch}`)} ${sq(`refs/remotes/origin/${cfg.defaultBranch}`)}`, root)).ok;
			unmergedNote =
				policy && policy !== "merge" && policy !== "any"
					? ` ${unmergedLines.length} commit(s) in ${state!.worktree} are not on ${cfg.defaultBranch} — expected, the playbook merges with ${policy}.`
					: policy === "merge" && measurable
						? ` ${unmergedLines.length} commit(s) in ${state!.worktree} are not on ${cfg.defaultBranch} although the playbook says merge = merge — that PR did not land as a merge commit`
						: ` ${unmergedLines.length} commit(s) in ${state!.worktree} are not on ${cfg.defaultBranch} (squash merge?)`;
			// under a merge-commit policy this is a violation, not a routine cleanup note: yolo does not
			// answer it, only the operator does
			if (policy === "merge" && measurable && !flag("confirmed")) {
				markPendingAsk(root, state!, "Merge policy violation?");
				return { text: needsOperator(`the playbook says merge = merge, but ${unmergedLines.length} commit(s) of ${state!.slug} are not on ${cfg.defaultBranch} — the PR landed as a squash or a rebase`, "Merge policy violation?", "ask the operator how to proceed, then re-run with --confirmed"), isError: true };
			}
		}
	}
	// a forge release that failed at release-done is still the operator's call — but they must see it before the state vanishes (#63)
	const forgeSkipNote = state!.forgeReleaseSkipped ? ` WARNING: the forge release was not created (${state!.forgeReleaseSkipped}) — recreate it manually or have the operator run /flow release-done before finishing.` : "";
	// the one finish question — asked after the safety checks so it can never be a wasted question
	// yolo works uniformly at every gate: at Finish? nothing later remains to pre-confirm, the flag just answers this one
	const yoloWord = takeYoloWord(state!);
	if (yoloWord) return { text: yoloWord, isError: true };
	// gh#205: release-stage items are work done after the merge, from the main checkout — stop once so it is done
	// while the worktree still stands. It is work, not a question: the next finish goes on (finish = always asks).
	const relItems = applicableItems(cfg, state!, "release");
	// a --note is the report of that work (the release result and the next hint ask for it): the items were named
	// before this call, so stopping once more only spends a call and says nothing new
	const relReport = (flagValue(o.rest, "note") ?? "").trim();
	if (checklistPending(cfg, state!, "release") && cfg.release.finish !== "always" && relReport) {
		state!.confirmations = { ...state!.confirmations, release: { hash: checklistHash(relItems), at: now(), note: relReport.slice(0, 500) } };
		writeState(root, state!);
	}
	if (checklistPending(cfg, state!, "release") && cfg.release.finish !== "always") {
		state!.confirmations = { ...state!.confirmations, release: { hash: checklistHash(relItems), at: now() } };
		writeState(root, state!);
		return {
			text: `release-stage work — the release is recorded and nothing was removed yet: the release-stage checklist (## release in .dev-flow/project.md) is work to do now, from ${cfg.defaultBranch} (the main checkout, not the worktree): ${relItems.map((i) => `"${i.text}"`).join(" | ")}\n${AGENT_MARK}next: do each item, then run flow finish again — no question to ask; say in your report what each showed`,
			isError: true,
		};
	}
	// The closing reflection runs here, before anything is removed: the worker reads this session's
	// transcripts and .dev-flow/<slug>/tmp, and finish is about to drop that folder and the binding — a
	// reflection asked for after finish has nothing bound to run against. Only the operator's explicit
	// --no-reflect skips it; yolo never does (it answers checkpoints, it does not waive the review).
	// a fold flow fixes reflections; it does not review for new ones — it never runs the closing reflection
	const fold = !!state!.reflections?.length;
	const skipReflect = flag("no-reflect") && !fold;
	if (skipReflect && !flag("confirmed")) return { text: "--no-reflect is the operator's word — ask them whether to skip the closing reflection, then re-run with --no-reflect --confirmed", isError: true };
	// a flow that never hit a refusal, a guard block or a change shipped after Verified?, with no friction note
	// from the operator, has nothing
	// for the reflection worker to find — skip the worker run unless the playbook says reflect = always
	const note = flagValue(o.rest, "note") ?? "";
	const quiet = !state!.reflectedAt && !skipReflect && (fold || (cfg.release.reflect !== "always" && !(state!.friction ?? 0) && !note.trim()));
	if (quiet) {
		state!.reflectedAt = now();
		state!.reflectQuiet = true;
		writeState(root, state!);
	}
	const quietNote = quiet && fold ? " closing reflection skipped: a fold flow (it fixes reflections, it does not review for new ones)." : quiet ? " closing reflection skipped: no refusals, guard blocks or unverified changes this flow (playbook reflect = always runs it anyway)." : "";
	let appliedLines: string[] = [];
	if (!state!.reflectedAt && !skipReflect) {
		const skipHint = "or — only on the operator's explicit word — flow finish --no-reflect --confirmed";
		if (!o.hooks.reflect) return { text: `finish: no reflection recorded for ${state!.slug} and no reflect worker available here — run flow_stage(op: "reflect") first, ${skipHint}`, isError: true };
		// gh#216: a worker that dies must come back as a refusal the driver can read — never as nothing at all,
		// which spends the operator's word and leaves a shipped feature open with no sign anything failed
		let r: Awaited<ReturnType<NonNullable<typeof o.hooks.reflect>>>;
		try {
			r = await o.hooks.reflect(state!, flagValue(o.rest, "note") ?? "");
		} catch (e) {
			r = { text: `the reflection worker failed: ${e instanceof Error ? e.message : String(e)}`, recorded: false, findings: 0, failed: true };
		}
		if (!r.recorded && !r.text.trim()) r = { ...r, text: "the reflection worker returned nothing — no report, no error" };
		const cur = readState(root, state!.slug) ?? state!; // the worker stamped reflectedAt on disk
		if (!r.recorded)
			return { text: `finish: the closing reflection did not report — nothing was removed.\n\n${r.text}\n\nNext: re-run flow finish to retry, or review inline (bare flow reflect prints the protocol) and then flow_stage(op: "reflect"), ${skipHint}.`, isError: true };
		// the reviewer's own fold/drop recommendation is applied, and reported with how to undo it: the operator
		// answered "fold as suggested" to nearly every list. finish = always, or rows that did not parse, still ask.
		if (r.report && cfg.release.finish !== "always") {
			appliedLines = await applyReflectFindings(root, sess, r.report);
			Object.assign(state!, readState(root, state!.slug) ?? cur);
			state!.reflectApplied = true;
			writeState(root, state!);
		} else if (!r.findings) {
			markPendingAsk(root, cur, "Finish?");
			return { text: needsOperator(`the closing reflection found nothing new to fold — nothing was removed yet; on your word the worktree, branch and .dev-flow/${state!.slug}/ go.\n\n${r.text}`, "Finish?", "ask the operator Finish? and run flow finish --confirmed when they answer"), isError: true };
		} else {
			markPendingAsk(root, cur, "Fold or drop?");
			return { text: needsOperator(`the closing reflection has findings — nothing was removed yet; your fold/drop answer also finishes the feature.\n\n${r.text}`, "Fold or drop?", `the fold/drop answer is the Finish? answer: apply it, then run flow finish --confirmed without asking again — the worktree, branch and .dev-flow/${state!.slug}/ go on that run`), isError: true };
		}
	}
	const reflectSkipNote = skipReflect && !state!.reflectedAt ? ` Reflection skipped on the operator's word — nothing re-checked this session or the open reflections.` : "";
	// Finish? answers itself on a clean flow (release.finish = on-change, the default): the release is recorded,
	// main is clean and pushed, the worktree holds nothing uncommitted, nothing was skipped and nothing is open —
	// the question had no decision left in it. Anything open (a reflection that ran, release-stage items, a
	// forge release that failed, a skipped reflection) still asks.
	const openReleaseItems = checklistPending(cfg, state!, "release");
	const autoFinish = cfg.release.finish !== "always" && !flag("confirmed") && !state!.yolo && (!!state!.reflectQuiet || !!state!.reflectApplied) && !openReleaseItems && !forgeSkipNote && !skipReflect;
	const autoNote = autoFinish ? " Finish? answered itself (finish = on-change): the release is recorded, nothing was skipped and nothing is open." : "";
	const askPending = !flag("confirmed") && !state!.yolo && !autoFinish;
	if (askPending) {
		markPendingAsk(root, state!, "Finish?");
		if (!ui.hasUI) {
			// the Finish? answer is what closes the release-stage items: name them in the question it asks
			const openRelease = checklistPending(cfg, state!, "release") ? ` Release-stage checklist to close with this answer: ${applicableItems(cfg, state!, "release").map((i) => `"${i.text}"`).join(" | ")}.` : "";
			return { text: needsOperator(`cleanup removes the worktree, branch and feature folder.${openRelease}${quietNote}${forgeSkipNote}`, "Finish?", "ask the operator Finish? in chat, then re-run with --confirmed"), isError: true };
		}
		const ok = await ui.confirm("Finish feature", `Finish ${state!.slug}?${unmergedNote}${forgeSkipNote} Removes worktree, branch ${state!.branch || "-"} and .dev-flow/${state!.slug}/.`);
		if (!ok) {
			delete state!.pendingAsk;
			writeState(root, state!);
			return { text: "finish declined — the flow stays released but unfinished (🏁); flow finish closes it when the operator says" };
		}
	}
	const devDownNote = await releaseDevSlot(root, state!, cfg);
	if (wt && existsSync(wt)) {
		const rm = await sh(`git worktree remove ${sq(wt)} && git branch -D ${sq(state!.branch)}`, root);
		if (!rm.ok) return { text: `worktree removal failed:\n${rm.out}\nif files are owned by another user (e.g. root-owned docker build output), remove ${state!.worktree} manually and rerun flow finish`, isError: true };
		closeNote = `worktree and branch ${state!.branch} removed`;
	} else {
		await sh("git worktree prune", root);
		closeNote = "worktree already gone";
		if (state!.branch && (await sh(`git rev-parse --verify --quiet refs/heads/${state!.branch}`, root)).ok) {
			const del = await sh(`git branch -d ${sq(state!.branch)}`, root);
			closeNote = del.ok ? `branch ${state!.branch} deleted` : `branch ${state!.branch} kept (not fully merged — git branch -D if sure)`;
		}
	}
	// remote cleanup: origin/<branch> is deleted only on proof it was released — being an ancestor of
	// origin/<default> (merge-commit merges) or a merged PR via gh (squash merges); else it stays.
	let remoteNote = "";
	if (state!.branch && hasOriginF) {
		const br = state!.branch;
		const onRemote = await sh("git ls-remote --heads origin", root);
		if (onRemote.out.split("\n").some((l) => l.endsWith(`\trefs/heads/${br}`))) {
			await sh(`git fetch -q origin ${sq(br)}`, root);
			let merged = (await sh(`git merge-base --is-ancestor origin/${sq(br)} origin/${sq(cfg.defaultBranch)}`, root)).ok;
			// squash merges leave no ancestry — ask the forge (gh/glab); self-hosted stays on ancestry proof
			if (!merged) merged = (await forgeMergeStyle(root, forgeOf(cfg, origin), br)) !== null;
			if (merged) remoteNote = (await sh(`git push origin --delete ${sq(`refs/heads/${br}`)}`, root)).ok
				? ` origin/${br} deleted (verified merged)`
				: ` origin/${br} delete failed — git push origin --delete ${br}`;
			else remoteNote = ` origin/${br} kept — merged state not verifiable from here (git push origin --delete ${br} when sure)`;
		}
	}
	const left = removeFeatureDir(root, state!.slug);
	if (left.length) {
		state!.cleanupLeft = left;
		writeState(root, state!);
	} else if (sess.slug === state!.slug) sess.bind(null);
	// a feature picked from the backlog closes its own item: check off what `roadmap pick` stamped (slug)
	let roadmapNote = "";
	if (existsSync(roadmapFile(root))) {
		const r = roadmapDoneForSlug(readRoadmap(root), state!.slug, new Date().toISOString().slice(0, 10));
		if (r.count) {
			writeFileSync(roadmapFile(root), r.text);
			roadmapNote = ` roadmap: ${r.count} item(s) marked done.`;
		}
	}
	// the reflection rows this flow was linked to close with it — the fix and the ledger agree the moment it ships
	const closedRefl = closeLinkedReflections(root, state!, state!.publish?.pr ? ` (PR #${state!.publish.pr})` : "");
	const deferred = (state!.reflections ?? []).filter((r) => r.deferred);
	const reflNote = closedRefl.length || deferred.length ? ` reflections: ${closedRefl.length ? `closed ${closedRefl.map((n) => `r${n}`).join(", ")} as fixed by this flow` : ""}${closedRefl.length && deferred.length ? "; " : ""}${deferred.length ? `left open ${deferred.map((r) => `r${r.id} (${r.deferred})`).join(", ")}` : ""}.` : "";
	// finish is the moment between flows: name the fix / tidy suggestion when a rule fires, nothing otherwise
	const nudge = reflectionNudges(readReflectionsText(root), now().slice(0, 10), { between: true });
	const nudgeNote = [nudge.fix, nudge.tidy].filter(Boolean).map((n) => ` ${n} — offer it to the operator.`).join("");
	const owedFin = owedChecks(state!);
	const owedFinNote = owedFin.length ? ` Still owed — checks nobody made before it shipped: ${owedFin.join("; ")}.` : "";
	// a folder that stayed is the first line, so the stop reason names it (gateFinishCore records it as finishStopped)
	const head = left.length ? `finish stopped — ${leftoverNote(root, left, "flow finish again")}\nThe rest is done: ` : "";
	return { ...(left.length ? { isError: true } : {}), text: `${head}feature ${state!.slug} done — ${closeNote}${owedFinNote}${remoteNote}; ${left.length ? "feature folder not fully removed (above)" : `.dev-flow/${state!.slug}/ removed`}.${devDownNote}${roadmapNote}${reflNote}${forgeSkipNote}${reflectSkipNote}${quietNote}${releaseChecksNote}${autoNote}${syncNote}${nudgeNote}${appliedLines.length ? `\n${appliedLines.join("\n")}\n` : ""} Re-read flow status before reporting open flows — a sibling feature may have finished while this session ran.` };
}
