/** dev-flow runtime — The gate runner and the gates that do not ship anything. Moved out of extensions/dev-flow.ts as is (exports added). */
import { copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type ReflectFinding, parseSpec, specErrors, specFlow, type ReflectOpenCheck, ALLOW_REWRITE, forcePushInvocation, guardBash, guardPath, foldCallError, skipsChecks, perFlowDev, tierOneChecks, approveGate, versionArg, playbookVersionChoice, releaseCallQuestion, describeVersionChoice, applicableItems, appendRoadmapItem, checklistHash, claimBlocks, doneItemCount, detectForge, gateHelpJson, healthProbe, parseMergeStyle, investigationBrief, pluginVersion, reflectProtocol, reflectUnfiledCount, reflectionNudges, reflectionRoutes, listFiles, needsOperator, newState, nextHint, openChecklistItems, releaseGate, roadmapDone, roadmapDrop, roadmapOpenCount, roadmapOpenRows, roadmapBriefFor, roadmapPick, roadmapTidy, statusJson, subst, sq, featureTmpDir, foreignWorktreeLinks, designSystemGaps, validSlug, verifyGate, stageGlyph, stageWord, type ReflectTarget, type Config, type FlowState, parseRowIds, DF_GITIGNORE, thinBrief, thinBriefNote } from "../core.ts";
import { applyAnswers, buildDraft, doctorFindings, emptyFeatureDirs, ghostFeatureDirs, ghostInfo, lineDiff, loadProject, mdDigest, mdToConfig, parseAnswers, parseProjectMd, specsNamed } from "../projectmd.ts";
import { linkedTag } from "../fold.ts";
import { namesReleaseCall } from "./grants.ts";
import { detectProject } from "../detect.ts";
import { AGENT_MARK } from "../present.ts";
import { GATE_HELP, planFormat, SELF_BUILD, refreshDocsCode, type Ui, manifestAt, recordReleaseCall, buildSkew, copyWarning, currentBranch, dfDir, featDir, leftoverNote, mergedOrphanWorktrees, removeFeatureDir, sweepMergedOrphans, featureEnv, flagValue, gateCwd, gitConsistency, initiated, loadedVersion, mergeHistoryEvidence, needState, now, originUrl, publishedVersion, readClaim, readReflections, readReflectionsText, readRoadmap, readState, roadmapFile, sh, stateFile, tail, unfinishedStates, writePlaybookMergePolicy, writeState } from "./base.ts";
import { type RunResult, type Session, ago, behindNote, devLockHolder, releaseDevSlot, pendingChecks, probeHealth, readDevPorts, runChecks, stampChecks, triedNote } from "./checks.ts";
import { planMainFile, readPlan, seedPlan, isOpenspecFlow } from "./plandoc.ts";
import { changeErrors, taskProgress } from "../openspec.ts";
import { baselineDigests, capabilityNotes, ensureOpenspecSetup, validateChange } from "./openspec.ts";
import { GIT_TRACK_NOTE, isSelfRepo, renderQuestions, setupQuestions, tagPatternEvidence } from "./setup.ts";
import { foldRows, foldView, legacyPluginRows, pluginUpstream, reflectDeferNote, reflectDoneNote, reflectList, reflectMoveNote, reflectNote, reflectPlanNote, reflectReopenNote, reflectSameNote, reflectTidy } from "./reflect.ts";
import { gateFinish, gateRelease, gateReleaseDone, gateSpec, gateVerify } from "./ship.ts";
import { type JiraGateHooks, gateJira, linkFlow, linkedStages, slugForIssue, startWithoutKey, syncStageMoves } from "./jira.ts";

/** What a gate may need from the extension closure: finish runs the closing reflection worker itself. */
export interface FlowHooks {
	reflect?: (state: FlowState, note: string) => Promise<{ text: string; recorded: boolean; findings: number; failed: boolean; report?: { findings: ReflectFinding[]; open: ReflectOpenCheck[] } }>;
	/** the Jira sync's delivery of relayed answers and its watch (extensions/dev-flow.ts) */
	jira?: JiraGateHooks;
}

/** Write `.dev-flow/.gitignore` when it is missing; true when it did. Best effort — never fails a gate. */
export function healDfIgnore(root: string): boolean {
	const gi = path.join(dfDir(root), ".gitignore");
	if (existsSync(gi)) return false;
	try {
		writeFileSync(gi, DF_GITIGNORE);
		return true;
	} catch {
		return false;
	}
}
const HEALED_NOTE = `restored .dev-flow/.gitignore — it was missing (a fresh clone does not carry an untracked one), so every feature dir under .dev-flow/ showed as uncommitted work\n${AGENT_MARK}track it so the next clone keeps it — tell the operator, and on their word: git add -f .dev-flow/.gitignore, then (a separate call — the file ignores itself, so it shows as a playbook chore only once staged) DEV_FLOW_ALLOW_MAIN=1 git commit -m "track .dev-flow/.gitignore" -- .dev-flow/.gitignore`;

/** One subcommand's usage, cut from GATE_HELP: its synopsis, then the notes that name it. */
export function subHelp(sub: string): string {
	const [synopsis, ...notes] = GATE_HELP.split(" — ");
	const usage = synopsis.split(" | ").find((g) => g.split(" ")[0] === sub);
	if (!usage) return `unknown subcommand "${sub}" — flow help prints the usage`;
	const word = new RegExp(`(?:^|[\\s(;,])${sub.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
	const about = notes.filter((n) => word.test(n));
	return [`usage: flow ${usage}`, ...about.map((n) => `- ${n.trim()}`)].join("\n");
}

/** Single runner for both the /flow command and the flow tool. */
export async function runFlow(args: string[], root: string, ui: Ui, sess: Session, hooks: FlowHooks = {}): Promise<RunResult> {
	const [sub = "status", ...rest] = args;
	// help and version are questions about the plugin, not the repo: answerable with no .dev-flow/ at all
	if (sub === "help" || sub === "--help" || sub === "-h") return { text: rest.includes("--json") ? gateHelpJson(GATE_HELP, loadedVersion()) : `usage: flow <sub> — ${GATE_HELP}` };
	// gh#307: `flow release --help` is a question about release, never a release — nothing runs, nothing changes
	if (rest.includes("--help") || rest.includes("-h")) return { text: subHelp(sub) };
	// an uninitiated folder is dormant: every gate verb but init and version needs the operator playbook (project.md)
	if (!initiated(root) && sub !== "init" && sub !== "version") return { text: "dev-flow is not initiated here — no .dev-flow/project.md — run flow init first", isError: true };
	// the folder's ignore file is dev-flow's, and its content never varies: a clone that lost it is healed here,
	// before any gate reads git status (finish's clean-checkout proof, doctor's tracking probe)
	const healed = sub !== "init" && sub !== "version" ? healDfIgnore(root) : false;
	if (healed) {
		const res = await runFlow(args, root, ui, sess, hooks);
		return { ...res, text: `${res.text}\n${HEALED_NOTE}` };
	}
	const cfg = loadProject(dfDir(root)).cfg;
	const flag = (name: string) => rest.includes(`--${name}`);
	// the yolo word at Verified?/Release?/Finish?: the operator said it in chat, then re-run with --confirmed; checks and guardrails stay enforced
	const takeYoloWord = (state: FlowState): string | null => {
		if (!flag("yolo")) return null;
		if (!state.yolo && !flag("confirmed")) return "yolo is the operator's word — the operator must have said it in chat, then re-run with --yolo --confirmed";
		state.yolo = true;
		return null;
	};
	let slugArg = rest.find((a) => !a.startsWith("--"));
	// flow start --jira=KEY: the issue must exist, be in the project and of a synced type — and it names the
	// slug when none was given
	const jiraKey = sub === "start" ? flagValue(rest, "jira")?.toUpperCase() ?? null : null;
	if (jiraKey && !slugArg) {
		const s = await slugForIssue(cfg, jiraKey);
		if ("error" in s) return { text: `start --jira=${jiraKey}: ${s.error}`, isError: true };
		slugArg = s.slug;
		rest.unshift(s.slug);
	} else if (jiraKey && !cfg.jira) return { text: "--jira needs Jira sync configured — run flow jira init first", isError: true };
	const o: GateCtx = { root, ui, sess, cfg, rest, flag, slugArg, takeYoloWord, hooks };
	// the Jira sync follows stage changes: every linked flow's stage before the gate, compared after it
	const before = cfg.jira && sub !== "jira" ? linkedStages(root) : new Map();
	const res = await dispatch(sub, o);
	if (jiraKey && !res.isError && slugArg && readState(root, slugArg)) {
		const r = await linkFlow(root, cfg, slugArg, jiraKey, { seedPlan: true });
		return { ...res, text: `${res.text}\n${"error" in r ? `${AGENT_MARK}jira: the flow started but was not linked to ${jiraKey}: ${r.error} — flow jira link ${jiraKey} retries` : r.lines.join("\n")}` };
	}
	if (sub === "start" && !jiraKey && cfg.jira && !res.isError && slugArg && readState(root, slugArg) && !flag("no-jira")) {
		const lines = await startWithoutKey(root, cfg, slugArg).catch((e) => [`${AGENT_MARK}jira: ${(e as Error).message}`]);
		if (lines.length) return { ...res, text: `${res.text}\n${lines.join("\n")}` };
	}
	const moves = before.size ? await syncStageMoves(root, cfg, before, sub).catch((e) => [`${AGENT_MARK}jira: status sync failed: ${(e as Error).message}`]) : [];
	return moves.length ? { ...res, text: `${res.text}\n${moves.join("\n")}` } : res;
}

async function dispatch(sub: string, o: GateCtx): Promise<RunResult> {
	const { root, cfg, rest, flag, sess, hooks } = o;
	switch (sub) {
		case "jira":
			return gateJira(root, cfg, rest, flag, sess.slug, hooks.jira);

		case "init":
			return gateInit(o);

		case "start":
			return gateStart(o);

		case "status":
			return gateStatus(o);

		case "reflect":
			return gateReflect(o);

		case "roadmap":
			return gateRoadmap(o);

		case "doctor":
			return gateDoctor(o);

		case "guard":
			return gateGuard(o, rest);

		case "version":
			return gateVersion(o);

		case "approve":
			return gateApprove(o);

		case "bump":
			return gateBump(o);

		case "test":
			return gateTest(o);

		case "verify":
			return gateVerify(o);

		case "check":
			return gateCheck(o);

		case "health":
			return gateHealth(o);

		case "review":
			return gateReview(o);

		case "spec":
			return gateSpec(o);

		case "release":
			return gateRelease(o);

		case "release-done":
			return gateReleaseDone(o);

		case "finish":
			return gateFinish(o);

		case "use":
			return gateUse(o);

		case "abort":
			return gateAbort(o);

		default:
			// gh#238: the unknown word first and alone — the full usage buried it
			return { text: `unknown subcommand "${sub.length > 120 ? `${sub.slice(0, 120)}…` : sub}" — known: ${GATE_HELP.split(" — ")[0].split(" | ").map((g) => g.split(" ")[0]).join(", ")}; flow help prints the usage`, isError: true };
	}
}
/** Records the checkpoint word a gate asked for and has not been given: the footer shows 💬 (“operator,
 *  your turn”, the legend in docs/playbook.md) while a session is parked on an answer. Presentation only —
 *  no verdict reads it — and the same gate clears it when the word arrives (or when the answer is no and the
 *  turn returns to the agent). */
export function markPendingAsk(root: string, state: FlowState, word: string): void {
	state.pendingAsk = word;
	writeState(root, state);
}

/** The main-branch guard as a hook body — installed into .git/hooks, or printed for a hook manager to carry. */
export const mainHookBody = (branch: string) =>
	`branch=$(git rev-parse --abbrev-ref HEAD)\nif [ "$branch" = "${branch}" ] && [ -z "$DEV_FLOW_ALLOW_MAIN" ]; then\n  echo "dev-flow: direct commits to ${branch} are forbidden — use a feature worktree and a PR" >&2\n  exit 1\nfi\n`;

/** Value tokens of a multi-value flag: everything after `--name` up to the next `--flag`. */
export function flagValues(rest: string[], name: string): string[] {
	const i = rest.indexOf(`--${name}`);
	if (i === -1) return [];
	const out: string[] = [];
	for (let j = i + 1; j < rest.length && !rest[j].startsWith("--"); j++) out.push(rest[j]);
	return out;
}

export async function gateInit(o: GateCtx): Promise<RunResult> {
	const { root, ui, rest, flag } = o;
	// a recursive mkdir is silent about whether it created anything, and `flow init --write` is the
	// only sanctioned agent path to the playbook: claiming "created" when the folder was already
	// there sends the agent diffing its own config for damage that never happened (#39).
	const dfExisted = existsSync(dfDir(root));
	mkdirSync(dfDir(root), { recursive: true });
	const notes: string[] = dfExisted ? [] : [`.dev-flow/ created in ${root}`];
	// self-ignoring folder with one exception: the playbook is the only file under .dev-flow/ that lives in git
	writeFileSync(path.join(dfDir(root), ".gitignore"), DF_GITIGNORE);
	const mdFile = path.join(dfDir(root), "project.md");
	const head = await sh("git symbolic-ref refs/remotes/origin/HEAD", root);
	const curBr = await currentBranch(root);
	// never propose a feature branch (contains "/") as the default branch
	const branch = (head.ok ? head.out.match(/refs\/remotes\/origin\/(.+)/)?.[1] : undefined) || (curBr.includes("/") ? undefined : curBr) || "main";
	const det = detectProject(root, branch);
	const origin = await originUrl(root);
	det.partial.forge = origin ? detectForge(origin) : undefined; // confirmed or corrected by the operator during setup; absent = no origin to detect from
	const mergeEv = await mergeHistoryEvidence(root, branch); // "what do you actually do when a PR merges", read off the log
	det.partial.merge = mergeEv?.note;
	const tagEv = await tagPatternEvidence(root);
	if (tagEv) {
		det.partial.versionTag = tagEv.pattern;
		det.report.push(`tags: ${tagEv.note} → versionTag = ${tagEv.pattern}`);
	}
	const draftFresh = buildDraft(det);
	const questions = setupQuestions(det, { merge: mergeEv, tag: tagEv });
	if (flag("draft")) return { text: existsSync(mdFile) ? readFileSync(mdFile, "utf8") : draftFresh }; // read path: prints content, writes nothing (and offers no deletions)
	// empty feature dirs hold nothing to lose: removed with a note, no question (gh#282). Ten minutes old at
	// least, so a dir a parallel flow start has only just created is not swept before its state.json lands.
	const empties = emptyFeatureDirs(root, 10 * 60_000);
	if (empties.length) {
		for (const g of empties) rmSync(path.join(root, g), { recursive: true, force: true });
		notes.push(`removed ${empties.length} empty feature dir(s) — no state.json, no plan/, no file: ${empties.map((g) => g.slice(".dev-flow/".length)).join(", ")}`);
	}
	// orphan worktrees made by hand under .dev-flow/ whose branch already merged and whose tree is clean hold
	// nothing to lose either — same rule as the empties: removed with a note, no question
	const swept = await sweepMergedOrphans(root, await mergedOrphanWorktrees(root, branch, origin ? detectForge(origin) : ""));
	if (swept.length) notes.push(`removed ${swept.length} merged orphan worktree(s) — clean, no flow owned them: ${swept.join("; ")}`);
	// ghosts: feature dirs whose state.json is gone — inert, invisible to status and guards, and only findable by eye
	const ghosts = ghostFeatureDirs(root);
	if (ghosts.length) {
		if (!ui.hasUI) notes.push(`${ghosts.length} ghost feature dir(s) — a plan/ with no state.json, no flow owns them (${ghosts.join(", ")}); adopt one with flow start <slug> --confirmed, delete them, or run flow init interactively`);
		else if (await ui.confirm("Remove ghost feature dirs?", `${ghosts.map((g) => `${g} — plan/ with no state.json`).join("\n")}\n\nNo flow owns these; their plan/*.md is not recoverable afterwards. To keep one as a new feature's draft, decline and run flow start <slug> --confirmed.`)) {
			for (const g of ghosts) rmSync(path.join(root, g), { recursive: true, force: true });
			notes.push(`removed ${ghosts.length} ghost feature dir(s): ${ghosts.map((g) => g.slice(".dev-flow/".length)).join(", ")}`);
		} else notes.push(`kept ${ghosts.length} ghost feature dir(s) — inert, remove them whenever you like`);
	}
	const current = existsSync(mdFile) ? readFileSync(mdFile, "utf8") : null;
	/** Validate, back up what was there (the operator's rules are not regenerable), write. */
	const writeMd = (text: string): { rej: RunResult } | { warn: string[] } => {
		const parsed = parseProjectMd(text);
		if (parsed.hard.length) return { rej: { text: `project.md REJECTED:\n- ${parsed.hard.join("\n- ")}`, isError: true } };
		if (existsSync(mdFile)) copyFileSync(mdFile, `${mdFile}.bak`);
		writeFileSync(mdFile, text.endsWith("\n") ? text : `${text}\n`);
		return { warn: parsed.warn };
	};
	/** After a write: the playbook belongs in git — commit it on the operator's word, else say how. */
	const afterWrite = async (w: { warn: string[] }, before: string | null, after: string, offer = false): Promise<void> => {
		notes.push(`changes:\n${lineDiff(before ?? "", after)}`);
		// specs = openspec: the baseline needs openspec/ in the repo and its staging dir out of git
		if (specsNamed(parseProjectMd(after))) notes.push(...(await ensureOpenspecSetup(root)));
		if (w.warn.length) notes.push("warnings:", ...w.warn.map((x) => `  ${x}`));
		// the dialog belongs to the human-driven first init only: an agent write (--write/--answers) follows a chat
		// confirmation and must not open a second question — it commits on --track
		const track = flag("track") || (offer && ui.hasUI && (await ui.confirm("Commit project.md?", "The playbook belongs in git. Commit .dev-flow/project.md now (only that file, as a playbook chore)?")));
		if (!track) {
			notes.push(GIT_TRACK_NOTE, AGENT_MARK + "(or re-run the same call with --track on the operator's word)");
			return;
		}
		// the folder's ignore file rides along: untracked, a fresh clone lost it and every feature dir became "uncommitted"
		// an OpenSpec setup init just made rides along: the baseline belongs in git from the first commit
		const spec = specsNamed(parseProjectMd(after)) ? ["openspec/config.yaml", "openspec/specs", ".gitignore"].filter((f) => existsSync(path.join(root, f))) : [];
		const extra = spec.length ? (await sh(`git status --porcelain -- ${spec.map(sq).join(" ")}`, root)).out.trim() ? spec : [] : [];
		const paths = [".dev-flow/project.md", ".dev-flow/.gitignore", ...extra].map(sq).join(" ");
		const c = await sh(`git add -f .dev-flow/project.md .dev-flow/.gitignore${extra.length ? ` && git add ${extra.map(sq).join(" ")}` : ""} && DEV_FLOW_ALLOW_MAIN=1 git commit -q -m ${sq(before ? "chore: update dev-flow playbook" : "chore: add dev-flow playbook")} -- ${paths}`, root, 60_000);
		notes.push(c.ok ? `project.md and .dev-flow/.gitignore${extra.length ? ` and the OpenSpec setup (${extra.join(", ")})` : ""} committed (git add -f + playbook chore)` : `commit failed — ${c.out.split("\n").find(Boolean) ?? "?"}; ${GIT_TRACK_NOTE}`);
	};
	const answerToks = [...flagValues(rest, "answers"), ...(flag("answers-file") ? (() => { const f = flagValues(rest, "answers-file")[0]; return f && existsSync(path.resolve(root, f)) ? readFileSync(path.resolve(root, f), "utf8").split("\n") : [`<missing answers file ${f ?? ""}>`]; })() : [])];
	if (flag("answers") || flag("answers-file")) {
		// the operator's answers, applied as targeted edits onto the draft (first init) or the current file —
		// hand-written lines survive; the result is previewed until the operator's word anchors the write
		const parsed = parseAnswers(answerToks);
		if (parsed.errors.length) return { text: `answers REJECTED:\n- ${parsed.errors.join("\n- ")}`, isError: true };
		if (!parsed.answers.length) return { text: "usage: flow init --answers key=value [key=value …] | --answers-file <path> (one key=value per line)", isError: true };
		const base = current ?? draftFresh;
		const applied = applyAnswers(base, parsed.answers);
		const lint = parseProjectMd(applied.text);
		if (lint.hard.length) return { text: `project.md REJECTED:\n- ${lint.hard.join("\n- ")}`, isError: true };
		const preview = [`${current ? "playbook" : "draft"} with ${parsed.answers.length} answer(s):`, ...applied.changes.map((c) => `  ${c}`), "", mdDigest(applied.text)];
		const ok = flag("confirmed") || (ui.hasUI && (await ui.confirm("Write project.md?", preview.join("\n"))));
		if (!ok) {
			const open = questions.filter((x) => !parsed.answers.some(([k]) => k === x.key || (x.key === "check.<name>" && (k.startsWith("check.") || ["test", "build", "run"].includes(k)))));
			return { text: [...preview, "", `changes:\n${lineDiff(base, applied.text)}`, "", "not written — present this to the operator; on their confirmation re-run the same call with --confirmed", ...(open.length ? ["still unanswered:", ...renderQuestions(open)] : [])].join("\n") };
		}
		const w = writeMd(applied.text);
		if ("rej" in w) return w.rej;
		notes.push(`project.md written with ${parsed.answers.length} answer(s)`);
		await afterWrite(w, current, applied.text);
	} else if (flag("write") || flag("write-file")) {
		let content: string | undefined;
		if (flag("write-file")) {
			const f = flagValues(rest, "write-file")[0];
			if (!f || !existsSync(path.resolve(root, f))) return { text: `usage: flow init --write-file <path> — ${f ? `${f} does not exist` : "no path given"}`, isError: true };
			content = readFileSync(path.resolve(root, f), "utf8");
		} else {
			content = rest[rest.indexOf("--write") + 1];
			if (!content || content.startsWith("--")) return { text: 'usage: flow init --write "<full project.md content>" (or --write-file <path>)', isError: true };
		}
		const w = writeMd(content);
		if ("rej" in w) return w.rej;
		notes.push("project.md written (operator-owned playbook)");
		await afterWrite(w, current, content);
	} else if (!current) {
		// first init: never write silently. The questions come first — a dialog that offered the bare detection
		// draft before them wrote a playbook with the merge style, forge and versioning still unanswered.
		const brief = [
			"setup — project.md not written yet; nothing is drafted to disk until the operator confirms.",
			"detected:",
			...det.report.map((r) => `  ${r}`),
			"questions for the operator (detected value shown; `accept` is the answer that keeps it):",
			...renderQuestions(questions),
			AGENT_MARK + "ask these in chat — group the ones with an `accept` line as \"keep these?\", explain the rest in a line each. Then apply every answer in one call: flow init --answers key=value … (previews the digest and diff, writes nothing); on the operator's confirmation re-run it with --confirmed (add --track to commit the playbook). Free-text additions — checklist items, prose, flow-guard rules — go in through flow init --write-file <path> with the full file (flow init --draft prints the current draft).",
		];
		let wrote = false;
		if (ui.hasUI) {
			const accepts = questions.filter((x) => x.accept).map((x) => x.accept!);
			const withAccepts = applyAnswers(draftFresh, parseAnswers(accepts).answers).text;
			const ok = await ui.confirm("Accept the detected setup?", `${mdDigest(withAccepts)}\n\nWrite this now, keeping every detected value? ${questions.length - accepts.length} question(s) have no detected answer (${questions.filter((x) => !x.accept).map((x) => x.key).join(", ")}) — decline to answer them in chat first.`);
			if (ok) {
				const w = writeMd(withAccepts);
				if ("rej" in w) return w.rej;
				wrote = true;
				notes.push("wrote .dev-flow/project.md from detection with the detected values accepted — change any of them with flow init --answers key=value", ...det.report.map((r) => `  ${r}`));
				const open = questions.filter((x) => !x.accept);
				if (open.length) notes.push("still open (answer any time):", ...renderQuestions(open));
				await afterWrite(w, null, withAccepts, true);
			}
		}
		if (!wrote) notes.push(...brief);
	} else if (flag("force")) {
		// a destructive reset of the operator's own file needs their word: --confirmed for an agent, one dialog for a human
		const ok = flag("confirmed") || (ui.hasUI && (await ui.confirm("Overwrite project.md?", `flow init --force replaces the operator playbook with a fresh detection draft. Hand-written rules, checklist items and guidance are lost (a copy is kept as project.md.bak).`)));
		if (!ok) return { text: "flow init --force overwrites the operator playbook — that needs the operator's word: re-run with --confirmed (the current file is kept as project.md.bak)", isError: true };
		copyFileSync(mdFile, `${mdFile}.bak`);
		writeFileSync(mdFile, draftFresh);
		notes.push("project.md OVERWRITTEN (--force; previous copy kept as project.md.bak):", ...det.report.map((r) => `  ${r}`), GIT_TRACK_NOTE);
	} else {
		// re-init is the doctor's file-level check: findings are printed, the playbook is never regenerated —
		// a draft cannot reproduce hand-written prose, items and keys. Edit the file, or flow init --write.
		const loaded = loadProject(dfDir(root));
		// specs = openspec set by hand, or a clone that never got openspec/: init is what sets it up (idempotent)
		if (specsNamed(loaded.md)) notes.push(...(await ensureOpenspecSetup(root)));
		const findings = doctorFindings(root, loaded.cfg, loaded.md);
		notes.push("project.md already exists — kept (edit it directly, flow init --answers key=value for one knob, --write-file to replace it, --force to redraft)", findings.length ? `doctor: ${findings.length} finding(s):` : "doctor: no findings", ...findings.map((x) => `  ${x}`));
	}
	const initCfg = loadProject(dfDir(root)).cfg;
	if (initCfg.mainHook) {
		// a hook manager (husky, lefthook…) points core.hooksPath elsewhere: git never runs .git/hooks then,
		// so a hook installed there would guard nothing — print the lines for the manager's own hook instead
		const hp = await sh("git config --get core.hooksPath", root, 10_000);
		const hooksPath = hp.ok ? hp.out.trim() : ""; // unset exits 1, and sh() then carries the error text
		const hookDir = path.join(root, ".git", "hooks");
		const hook = path.join(hookDir, "pre-commit");
		const body = mainHookBody(initCfg.defaultBranch);
		if (hooksPath && path.resolve(root, hooksPath) !== hookDir) {
			const theirs = path.join(hooksPath, "pre-commit");
			const has = existsSync(path.resolve(root, theirs)) && readFileSync(path.resolve(root, theirs), "utf8").includes("DEV_FLOW_ALLOW_MAIN");
			if (!has) notes.push(`core.hooksPath = ${hooksPath} — git runs hooks from there, not .git/hooks, so dev-flow installed none; to block main commits outside Pi, add to ${theirs}:\n${body}`);
		} else if (existsSync(hookDir) && !existsSync(hook)) {
			writeFileSync(hook, `#!/bin/sh\n# installed by dev-flow: direct commits to ${initCfg.defaultBranch} are forbidden (override: DEV_FLOW_ALLOW_MAIN=1)\n${body}`, { mode: 0o755 });
			notes.push("pre-commit hook installed (blocks commits on main)");
		} else if (existsSync(hook) && !readFileSync(hook, "utf8").includes("installed by dev-flow") && !readFileSync(hook, "utf8").includes("DEV_FLOW_ALLOW_MAIN")) {
			notes.push(`existing pre-commit hook found — dev-flow did not replace it; main commits outside Pi stay unguarded until you add to .git/hooks/pre-commit:\n${body}`);
		}
	}
	return { text: notes.join("\n") };
}

/** gh#206: an operator-granted refusal states the rule that makes an immediate --confirmed re-run useless
 *  (gh#190 binds only a message that postdates the ask), so the agent asks once instead of burning a call
 *  to learn it — and says what to do next time the operator's own request carries the grant. */
export const GRANT_AFTER =
	"ask the operator in chat and stop; re-run with --confirmed once they reply. Only an operator message sent after this refusal counts, so a grant given before it (even in the request that started this) must be asked again, and an immediate re-run is refused. When the operator's own request already grants it, pass --confirmed on the first call";

export async function gateStart(o: GateCtx): Promise<RunResult> {
	const { root, sess, cfg, rest, flag, slugArg } = o;
	if (!slugArg || !validSlug(slugArg)) return { text: "usage: flow start <slug> [--ui] [--patch|--docs] [--merge=squash|merge|rebase|any] (slug: lowercase, dashes); --patch/--docs are a proposal the operator grants with their Approve? answer — name the mode when you ask it; --no-ui on an existing plan-stage feature is operator-granted (ask in chat, then add --confirmed); --ui is yours to pass whenever screens change", isError: true };
	// a ghost (plan/ but no state.json — typically a spin-off someone wrote by hand) is adopted, never a dead end:
	// "already exists, flow use it" sent the agent to use, which found no state, and doctor offered to delete it
	// gh#178: any feature dir without state.json is a ghost, not only one with a plan/ — a tmp/ or mockups
	// left behind used to read as "already exists, flow use it", and flow use then found nothing
	const gi = ghostInfo(root, slugArg);
	if (gi?.worktree)
		return { text: `.dev-flow/${slugArg}/ has a worktree/ but no state.json — a flow that lost its state; nothing can resume it, and a new start would collide with that worktree. Remove it first (git worktree remove --force .dev-flow/${slugArg}/worktree, or git worktree prune when git no longer lists it — after checking it holds nothing the operator wants), then flow start ${slugArg} --confirmed adopts the rest (${gi.entries.filter((e) => e !== "worktree/").join(", ") || "nothing else"})`, isError: true };
	const ghost = !!gi;
	if (gi && !flag("confirmed")) {
		const files = gi.plan ? listFiles(path.join(featDir(root, slugArg), "plan")) : [];
		return {
			text: gi.plan
				? `.dev-flow/${slugArg}/ is a ghost — plan/ (${files.join(", ") || "empty"}) but no state.json, so no flow owns it. Adopt it as this feature's draft plan: flow start ${slugArg} --confirmed (the operator agrees in chat), or delete the dir to start clean`
				: `.dev-flow/${slugArg}/ is a ghost — ${gi.entries.join(", ") || "empty"} but no state.json, so no flow owns it. Start ${slugArg} over it, keeping those files: flow start ${slugArg} --confirmed (the operator agrees in chat), or delete the dir to start clean`,
			isError: true,
		};
	}
	if (existsSync(featDir(root, slugArg)) && !ghost) {
		// --ui on the plan-stage feature this session drives: turn the mockup gate on — a UI feature left at
		// ui=false skips the mockup proof at approve and every (ui) checklist item (lettuce rail-ui-fixes
		// shipped 20 ungated mockups). Turning it ON only adds proof, so it is the agent's call; turning it
		// OFF (--no-ui) removes a gate and stays operator-granted.
		const existing = readState(root, slugArg);
		if ((flag("ui") || flag("no-ui")) && existing && sess.slug === slugArg) {
			if (flag("ui") && flag("no-ui")) return { text: "--ui and --no-ui are exclusive", isError: true };
			const on = flag("ui");
			if (!on && !flag("confirmed")) return { text: `--no-ui is operator-granted — it removes the plan gate's mockup requirement; ${GRANT_AFTER}`, isError: true };
			if (existing.ui === on) return { text: `feature ${slugArg} already has the ui flag ${on ? "on" : "off"}` };
			if (existing.stage !== "plan") return { text: `feature ${slugArg} is at ${existing.stage} — the ui flag can be changed only at plan (the mockup gate is approve's)${on ? "; render the screens anyway and say so in the verify report" : ""}`, isError: true };
			writeState(root, { ...existing, ui: on });
			return {
				text: on
					? `ui flag set on existing feature ${slugArg} (plan stage): the approve gate now requires rendered mockups under plan/mockups/ (${cfg.mockupGlobs.join(", ")}), each embedded in ${planFormat(root, existing) === "openspec" ? "design.md" : "plan.md"}, and the (ui) checklist items apply`
					: `ui flag cleared on ${slugArg} (operator's word): approve no longer requires mockups`,
			};
		}
		return { text: `feature ${slugArg} already exists — flow use ${slugArg} to resume it${existing?.stage === "plan" ? `; to add the mockup gate at plan, run flow start ${slugArg} --ui from the session bound to it` : ""}`, isError: true };
	}
	// A relaxed mode is a proposal, granted by the Approve? answer: nothing it loosens (no written plan, no
	// tier-1 checks) can happen before approve — the plan stage cannot edit code — so a grant asked at start was
	// a second question with the same decision in it. The approve gate names the mode in what it asks.
	if (flag("patch") && flag("docs")) return { text: "--patch and --docs are exclusive — propose one", isError: true };
	// --baseline: capture what the code does today into the OpenSpec baseline — a spec-only flow
	if (flag("baseline")) {
		if (cfg.specs !== "openspec") return { text: "--baseline captures the OpenSpec baseline — the playbook says specs = plan, so it does not set specs = openspec (flow init --answers specs=openspec switches it back to the default)", isError: true };
		if (flag("patch") || flag("docs") || flag("ui")) return { text: "--baseline is a flow of its own: it changes no code and draws no screens — drop --patch, --docs and --ui", isError: true };
	}
	const mode = flag("patch") ? "patch" : flag("docs") ? "docs" : null;
	// --ui adds the rendered-mockup gate to plan: stricter, never looser, so the agent turns it on itself
	// whenever screens change — no operator grant (only turning it off is theirs)
	if (flag("no-ui")) return { text: "--no-ui applies to an existing plan-stage feature — a new start is ui-off unless you pass --ui", isError: true };
	// branch discipline: features branch off the default branch — starting from a stale checkout poisons the base
	const curBr = await currentBranch(root);
	if (curBr !== cfg.defaultBranch && !flag("force")) return { text: `main checkout is on ${curBr}, not ${cfg.defaultBranch} — check out ${cfg.defaultBranch} first (git checkout ${cfg.defaultBranch} && git pull) or flow use an unfinished feature; --force to override`, isError: true };
	// --- preflight: is this session running the current build, and is the playbook complete? ---
	const notes: string[] = [];
	const skew = buildSkew(root);
	if (skew.line) notes.push(`warning: ${skew.line}`);
	const dupStart = copyWarning();
	if (dupStart) notes.push(dupStart);
	if (flag("check-upstream")) {
		const newest = await publishedVersion(root);
		notes.push(newest ? `published dev-flow: ${newest} (this build: ${loadedVersion() ?? "?"})${loadedVersion() && newest !== loadedVersion() ? " — an update is available" : ""}` : "could not read the published dev-flow version (offline?)");
	}
	// missing playbook parameters are printed at the moment they start to matter, not promised to a later doctor run
	const gaps = doctorFindings(root, cfg, loadProject(dfDir(root)).md).filter((x) => !x.startsWith("no merge policy"));
	if (gaps.length) notes.push(`playbook gaps (${gaps.length}) — advisory, flow doctor reviews and routes them:\n${gaps.slice(0, 5).map((g) => `  ${g}`).join("\n")}`);
	// the merge policy is the one blocking gap: it decides the shape of the default branch and nobody can
	// reconstruct it afterwards. Ask once in chat (a checkpoint word like any other), write the answer, continue.
	const styleArg = flagValue(rest, "merge");
	const style = styleArg === null ? null : parseMergeStyle(styleArg);
	if (styleArg !== null && !style) return { text: `--merge=${styleArg} is not a policy — use squash, merge, rebase or any`, isError: true };
	if (!cfg.release.merge || (style && style !== cfg.release.merge)) {
		if (!style) {
			const ev = await mergeHistoryEvidence(root, cfg.defaultBranch);
			return {
				text: needsOperator(
					`how should a merged PR land on ${cfg.defaultBranch}: squash, merge (a merge commit), rebase, or any (no policy)?${ev ? ` ${ev.note}${ev.recent ? ` Detected suggestion: ${ev.recent}.` : ""}` : ""} The answer is written into the playbook once.`,
					"Merge policy?",
					`ask the operator — in the same message as any mode grant you propose — then re-run once with everything: flow start ${slugArg} --merge=<style> [--ui] [--patch|--docs] --confirmed`,
				),
				isError: true,
			};
		}
		if (!flag("confirmed")) return { text: `writing merge = ${style} changes the operator playbook — the operator must answer it in chat first, then re-run with --confirmed`, isError: true };
		const written = await writePlaybookMergePolicy(root, style);
		if ("err" in written) return { text: written.err, isError: true };
		// the flow that just wrote the policy must see it: nextHint and the merge guard read this config
		cfg.release.merge = style;
		notes.push(written.note);
	}
	// the reflection rows this flow sets out to fix, proven open before anything is created: a linked row is
	// closed by finish as fixed by this flow — the fix and the ledger can no longer drift apart
	const linkArg = flagValue(rest, "reflections");
	let linked: { id: number; body: string }[] = [];
	if (linkArg !== null) {
		const ids = parseRowIds(linkArg);
		const open = readReflections(root);
		const bad = ids.filter((id) => !open.some((i) => i.n === id));
		if (!ids.length || bad.length) return { text: `start: --reflections names ${bad.length ? `no open row ${bad.map((b) => (Number.isNaN(b) ? "?" : `r${b}`)).join(", ")}` : "nothing"} — open: ${open.map((i) => `r${i.n}`).join(", ") || "none"} (flow reflect list prints them; flow reflect plan groups them)`, isError: true };
		linked = ids.map((id) => ({ id, body: open.find((i) => i.n === id)!.body }));
	}
	// stamp the dev-flow build that started this feature — a stuck flow can later be read against its tooling.
	// the stamp is what ran, not what the disk claims (that mismatch is the warning above).
	const state = newState(slugArg, flag("ui"), flag("patch"), flag("docs"), loadedVersion() ?? undefined);
	// the plan's format follows the playbook until Approve? stamps it (readState settles it on every read)
	if (flag("baseline")) state.baseline = true;
	state.specs = planFormat(root, state);
	if (state.specs === "openspec") {
		// the worktree branches from the default branch: without openspec/ committed there, spec sync has no baseline to fold into
		const base = (await sh(`git rev-parse --verify -q origin/${cfg.defaultBranch}`, root)).ok ? `origin/${cfg.defaultBranch}` : cfg.defaultBranch;
		if (!(await sh(`git cat-file -e ${sq(`${base}:openspec/config.yaml`)}`, root)).ok)
			notes.push(`${AGENT_MARK}plans are OpenSpec changes, and ${base} has no openspec/ yet — nothing to do now: this flow's flow spec sync sets it up on its branch (openspec/config.yaml, the baseline it folds into, the .gitignore line) and ships it with the feature.`);
	}
	if (linked.length) {
		state.reflections = linked;
		// a fold flow fixes rows: on a versioned project it always merges unreleased, so no release call is asked
		if (cfg.versioning.file) {
			state.versionChoice = "unreleased";
			state.noVersion = true;
		}
		const rows = readReflections(root).filter((i) => linked.some((l) => l.id === i.n));
		notes.push(`linked reflections (finish closes each as fixed by this flow; one it does not fix: flow reflect defer <id> "<why>"):\n${rows.map((i) => `  r${i.n}. ${i.line.replace(/^- \[ \] /, "").replace(/^\[r\d+\]\s*/, "")}`).join("\n")}\nfold flow: it merges unreleased (entry under Unreleased, no bump, no tag — no release call is asked) and finishes without a closing reflection`);
	}
	const planDir = path.join(featDir(root, slugArg), "plan");
	if (ghost) notes.push(gi!.plan ? `adopted ghost .dev-flow/${slugArg}/ — its plan/ (${listFiles(planDir).join(", ") || "empty"}) is this feature's draft` : `adopted ghost .dev-flow/${slugArg}/ — kept ${gi!.entries.join(", ") || "nothing (it was empty)"}`);
	mkdirSync(planDir, { recursive: true });
	if (state.baseline && seedPlan(root, state, `Capture the OpenSpec baseline — plan (draft)`, "openspec/specs/ does not yet say what the system does today. This change captures current behavior as ADDED requirements, proven against the existing code; it changes no code.\n"))
		notes.push(`baseline capture: plan/proposal.md seeded as a draft. The change ADDs requirements for what the code already does (no MODIFIED, REMOVED or RENAMED), each proven by run or test steps against the existing code; the branch ships openspec/specs/ (flow spec sync) and release prep, never code. Agree the areas to capture with the operator first — one capability per area, a few at a time is fine`);
	// a roadmap item stamped for this slug carries its brief into the plan: the spin-off's context outlives the session that split it
	const picked = roadmapBriefFor(readRoadmap(root), slugArg);
	if (picked) {
		const carried = `> Carried over from the roadmap: ${picked.item}${picked.brief ? `\n>\n${picked.brief.split("\n").map((l) => `> ${l}`.trimEnd()).join("\n")}` : ""}\n`;
		if (seedPlan(root, state, `${slugArg} — plan (draft)`, carried)) {
			notes.push(`roadmap item "${picked.item}" seeded plan/${path.basename(planMainFile(root, state))}${picked.brief ? " with its brief" : ""} — a draft: plan it out and approve as usual`);
			const thin = !state.patch && !state.docs ? thinBrief(`${picked.item} ${picked.brief ?? ""}`) : null;
			if (thin !== null) notes.push(AGENT_MARK + thinBriefNote(`roadmap item "${picked.item}"${picked.brief ? " and its brief" : ""}`, thin));
		} else notes.push(`roadmap item "${picked.item}"${picked.brief ? ` — brief:\n${picked.brief}` : ""}`);
	}
	writeState(root, state);
	sess.bind(slugArg);
	sess.rename(slugArg);
	if (mode) notes.push(`${mode} mode is proposed, not granted yet — the operator's Approve? answer grants it`);
	return { text: `feature ${slugArg} started at stage plan (ui=${state.ui}${state.patch ? ", patch" : state.docs ? ", docs" : ""}${state.flowVersion ? `, dev-flow ${state.flowVersion}` : ""}); session renamed to ${slugArg}.${notes.length ? `\n${notes.join("\n")}` : ""}\n${AGENT_MARK}next: ${nextHint(state, cfg)}` };
}

export async function gateApprove(o: GateCtx): Promise<RunResult> {
	const { root, ui, sess, cfg, flag, slugArg } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	const planDir = path.join(featDir(root, state!.slug), "plan");
	// the embed proofs read the plan document itself: a render that exists on disk but is not
	// embedded in the plan is one the operator would never be shown
	const planFiles = listFiles(planDir);
	const mockupHtml = planFiles.filter((f) => /^mockups\/.+\.html?$/i.test(f)).map((f) => ({ file: f, html: readFileSync(path.join(planDir, f), "utf8") }));
	const plan = readPlan(root, state!);
	const planDoc = plan.exists ? plan.md : undefined;
	// an openspec flow: dev-flow's own checks (files, sections, verify coverage by requirement name), then openspec validate --strict
	const change = isOpenspecFlow(state!) ? (specFlow(state!) ? changeErrors(plan.files, { baseline: state!.baseline }) : { errors: [], warn: [] }) : undefined;
	if (change && specFlow(state!) && plan.exists) {
		const caps = capabilityNotes(root, plan.files);
		change.errors.push(...caps.errors);
		// a baseline capture creates capabilities by design
		if (!state!.baseline) change.warn.push(...caps.warn);
	}
	const designGaps = state!.ui ? designSystemGaps(root, dfDir(root), state!.slug, mockupHtml, cfg.designSystem ?? []) : [];
	const errs = approveGate(state!, cfg, planFiles, planDoc, foreignWorktreeLinks(dfDir(root), state!.slug, mockupHtml), change, designGaps);
	if (change && specFlow(state!) && plan.exists) errs.push(...(await validateChange(root, state!.slug, plan.files)));
	if (errs.length) return { text: `plan gate FAILED:\n- ${errs.join("\n- ")}`, isError: true };
	const specWarn = change ? change.warn : specFlow(state!) && planDoc !== undefined ? specErrors(planDoc).warn : [];
	const warnNote = specWarn.length ? `\n${AGENT_MARK}${specWarn.join("\n" + AGENT_MARK)}` : "";
	const planItems = applicableItems(cfg, state!, "plan");
	// the release call is made here, with the plan: only the kind of step is recorded, never a number
	const relArg = versionArg(flagValue(o.rest, "version"), flag("no-version"));
	if ("error" in relArg) return { text: `plan gate FAILED:\n- ${relArg.error}`, isError: true };
	const foldErr = foldCallError(state!, relArg.choice);
	if (foldErr) return { text: `plan gate FAILED:\n- ${foldErr}`, isError: true };
	const call = relArg.choice ?? state!.versionChoice ?? playbookVersionChoice(cfg);
	const callQ = cfg.versioning.file && !call ? releaseCallQuestion(manifestAt(root, cfg.versioning.file), cfg.versioning.file, state!.docs) : null;
	if (relArg.choice && relArg.choice !== "unreleased" && !cfg.versioning.file) return { text: "plan gate FAILED:\n- --version needs a version file to bump: the playbook sets none (versionFile under ## release)", isError: true };
	let audit = flag("confirmed") ? " (confirmed by operator instruction)" : "";
	// the /flow dialog is yes/no: a call it cannot carry comes on the command line, before anything is asked
	if (!flag("confirmed") && ui.hasUI && callQ) return { text: `plan gate FAILED:\n- the release call rides on Approve? — run /flow approve ${callQ.flags}`, isError: true };
	// an answer to Approve? without the call answers half the question: ask the call, keep nothing
	if (flag("confirmed") && callQ)
		return { text: needsOperator(`Approve? on this versioned project carries the release call, and none was passed — ${callQ.ask}`, "Approve?", `ask the operator the release call, then re-run flow approve --confirmed ${callQ.flags}`), isError: true };
	const askPending = !flag("confirmed");
	if (askPending) {
		markPendingAsk(root, state!, "Approve?");
		if (!ui.hasUI) {
			// a relaxed mode is granted here: the question says what the operator is agreeing to do without
		const what = state!.patch
			? "this is proposed as a patch flow — no written plan, the one-line description is the plan; your answer grants that"
			: state!.docs
				? "this is proposed as a docs flow — no written plan and no build checks; your answer grants that"
				: "the plan is waiting for your approval";
		return { text: `${needsOperator(`${what}${callQ ? ` — ${callQ.ask}` : ""}`, "Approve?", `${state!.patch || state!.docs ? "say the mode and the one-line change when you ask; " : ""}re-run with --confirmed${callQ ? ` ${callQ.flags}` : ""} once the operator answered in chat`)}${warnNote}`, isError: true };
		}
		const ok = await ui.confirm("Approve plan", `Approve ${state!.slug}${state!.ui ? " (UI)" : ""}${state!.patch ? " (patch)" : state!.docs ? " (docs)" : ""}? Creates the worktree.${flag("yolo") ? " YOLO: all later gate questions (Verified?/Release?/Finish?) are pre-confirmed — checks and guardrails stay in place." : ""}`);
		if (!ok) {
			delete state!.pendingAsk;
			writeState(root, state!);
			return { text: "approval declined — keep iterating on the plan" };
		}
		audit = " (confirmed in dialog)";
	}
	// the operator's word at Approve?, recorded only once given: every later gate question is pre-confirmed; checks and guardrails stay
	if (flag("yolo")) state!.yolo = true;
	if (planItems.length) state!.confirmations = { ...state!.confirmations, plan: { hash: checklistHash(planItems), at: now() } };
	const branch = subst(cfg.branchPattern, state!.slug);
	const wtRel = subst(cfg.worktreeDir, state!.slug);
	const wt = path.resolve(root, wtRel);
	let setupNote = "";
	if (!existsSync(wt)) {
		// branch discipline: features branch off the default branch — never from a stale checkout HEAD
		const base = (await sh(`git rev-parse --verify -q origin/${cfg.defaultBranch}`, root)).ok ? `origin/${cfg.defaultBranch}` : cfg.defaultBranch;
		const res = await sh(`git worktree add ${sq(wt)} -b ${branch} ${base}`, root);
		if (!res.ok) return { text: `worktree creation failed:\n${res.out}`, isError: true };
	}
	// setup is worktree work of a normal feature: a docs flow runs no project command at all (#49),
	// and a worktree left behind by a setup that never succeeded must be retried — "fix it and run
	// approve again" was a silent no-op on the reused directory (#49). setup is expected to be idempotent.
	const setupCmd = state!.docs ? undefined : cfg.commands.setup;
	if (setupCmd && !state!.setupAt) {
		const s = await sh(setupCmd, wt);
		if (!s.ok) return { text: `setup failed in ${wtRel} — fix commands.setup, then run flow approve again (the worktree is kept and setup retried):\n${tail(s.out)}`, isError: true };
		state!.setupAt = now();
		setupNote = `\nsetup ran in the worktree (${setupCmd}).`;
	} else if (state!.docs && cfg.commands.setup) {
		setupNote = "\nsetup skipped (docs mode — no project commands run).";
	}
	state!.branch = branch;
	state!.worktree = wtRel;
	state!.stage = "implement";
	// the plan's format is fixed from here for the flow's life (until now it followed the playbook)
	state!.specs = planFormat(root, state!);
	state!.approvals.plan = now();
	// the requirements as the operator approved them: a change after this point is named at Verified?
	if (specFlow(state!) && planDoc !== undefined) state!.approvedReqs = Object.fromEntries(plan.reqs.map((r) => [r.id, r.text]));
	// what the baseline said for each requirement the change rewrites: another flow folding over it later is caught at spec sync
	if (state!.specs === "openspec" && plan.kind === "openspec" && plan.exists) state!.baselineAt = await baselineDigests(wt, "HEAD", plan.files);
	if (call) recordReleaseCall(root, state!, cfg, call);
	// gh#299: an operator answer that names no kind accepts the plan, not the agent's proposed call — kept, marked
	// the operator's words since the plan last changed: an answer given before a refused approve still names the call,
	// one given before the plan was edited never answers the plan as it is now
	const planAt = Math.max(0, ...planFiles.map((f) => { try { return statSync(path.join(planDir, f)).mtimeMs; } catch { return 0; } }));
	const since = (sess.operatorWords ?? []).filter((w) => w.at > planAt).map((w) => w.text);
	const words = sess.operatorText === null || sess.operatorText === undefined ? (since.length ? since.join("\n") : null) : [...since, sess.operatorText].join("\n");
	const proposed = flag("confirmed") && !!relArg.choice && !namesReleaseCall(words, relArg.choice);
	if (proposed) state!.versionProposed = true;
	else if (relArg.choice) delete state!.versionProposed;
	delete state!.pendingAsk;
	writeState(root, state!);
	const proposedNote = proposed ? ` — recorded as YOUR PROPOSAL: the operator's answer named no kind, so the call is not theirs yet. Verified? shows it to them; their answer, or flow bump <kind> --confirmed, settles it` : "";
	return { text: `plan approved${audit}${state!.yolo ? " — yolo: later gate questions pre-confirmed" : ""}; worktree ${wtRel} on branch ${branch}.${call ? `\nrelease call: ${describeVersionChoice(call, state!.versionFrom)}${proposedNote} — the number is counted from the newest tag at release; the operator can change the call on any gate call (or flow bump <kind>) until the tag` : ""}${setupNote}${warnNote}\n${AGENT_MARK}next: ${nextHint(state!, cfg)}` };
}

/** `flow bump <patch|minor|major|none> [slug]`: the operator changes the release call at any stage before the tag.
 *  Only the kind of step is recorded; the number is counted from the newest tag when the release runs. */
export async function gateBump(o: GateCtx): Promise<RunResult> {
	const { root, cfg, flag, sess } = o;
	const words = o.rest.filter((a) => !a.startsWith("--"));
	const [kind, slug] = words;
	const usage = "usage: flow bump <patch|minor|major|none> [slug] --confirmed — none merges unreleased (no bump, no tag)";
	if (!kind) return { text: usage, isError: true };
	const arg = kind === "none" || kind === "unreleased" ? versionArg(null, true) : versionArg(kind, false);
	if ("error" in arg) return { text: `bump FAILED:\n- ${arg.error}\n${usage}`, isError: true };
	const { state, err } = needState(root, sess, slug);
	if (err) return err;
	const choice = arg.choice!;
	const foldErr = foldCallError(state!, choice);
	if (foldErr) return { text: `bump FAILED:\n- ${foldErr}`, isError: true };
	if (!cfg.versioning.file && choice !== "unreleased") return { text: "bump FAILED:\n- the playbook sets no version file (versionFile under ## release), so there is nothing to bump — set one first", isError: true };
	if (state!.publish?.tag || state!.approvals.release) return { text: `bump FAILED:\n- ${state!.publish?.tag ?? "the release"} is already ${state!.publish?.tag ? "tagged" : "recorded"} — the call cannot change after the tag`, isError: true };
	const was = state!.versionChoice;
	if (was === choice && !(state!.versionProposed && flag("confirmed"))) return { text: `release call unchanged: ${describeVersionChoice(choice, state!.versionFrom)}${state!.versionProposed ? " — still the agent's proposal; flow bump <kind> --confirmed on the operator's word settles it" : ""}` };
	if (!flag("confirmed")) return { text: needsOperator(`change the release call from ${was ? describeVersionChoice(was) : "none"} to ${describeVersionChoice(choice)}`, "Release call?", `this is the operator's word — on it, re-run flow bump ${kind}${slug ? ` ${slug}` : ""} --confirmed`), isError: true };
	recordReleaseCall(root, state!, cfg, choice);
	delete state!.versionProposed; // the operator's own word now (gh#299)
	writeState(root, state!);
	const prep = state!.stage === "pre-release" || state!.stage === "release" ? ` — redo the release prep to match (${choice === "unreleased" ? "revert any bump; the entry goes under Unreleased" : "the version file and its changelog heading"}); flow release names the number` : "";
	return { text: `release call changed (confirmed by operator instruction): ${was ? describeVersionChoice(was) : "none"} → ${describeVersionChoice(choice, state!.versionFrom)}${prep}` };
}

export async function gateStatus(o: GateCtx): Promise<RunResult> {
	const { root, sess, cfg, flag, slugArg } = o;
	const df = dfDir(root);
	const { md } = loadProject(df);
	// cheap fs probes only (no git subprocesses) — status is a glance, `flow doctor` is the full list
	const findings = md ? doctorFindings(root, cfg, md) : [];
	// a session running an older build than the disk ships is the one thing a glance must say: every
	// gate proof printed since the drift began belongs to the older code.
	const skew = buildSkew(root);
	// hints read as something the operator could say; the agent's command for each rides an agent-only line
	const warn = [
		...(findings.length ? [`⚠ ${findings.length} playbook finding(s) — say "check the playbook" to go through them`, `${AGENT_MARK}playbook findings: run flow doctor`] : []),
		...(skew.line ? [`⚠ ${skew.line}`] : []),
		...(copyWarning() ? [copyWarning()!] : []),
	];
	// the backlog nudge belongs to the no-features answer too — that is when a pick is most useful
	const rmap = roadmapOpenCount(readRoadmap(root));
	const rmapLine = rmap ? [`◇ ${rmap} roadmap item(s) open — say "show the roadmap"`, `${AGENT_MARK}roadmap: flow roadmap lists them`] : [];
	// the plan format new flows get, and the bound flow's own when it differs (approved as plan.md, or one written
	// before a playbook switch) — the stage line's tag is the flow's, this line says both so neither misleads
	const boundSt = sess.slug ? readState(root, sess.slug) : null;
	const newFlows = cfg.specs === "openspec" ? "OpenSpec changes (proposal.md, specs/, design.md, tasks.md in plan/)" : `plan.md (playbook specs = plan${existsSync(path.join(root, "openspec", "config.yaml")) ? "; openspec/ is in the repo — flow doctor" : ""})`;
	const boundFmt = boundSt ? (boundSt.specs ?? "plan") : null;
	const plansLine = `${AGENT_MARK}plans: ${boundSt && boundFmt !== cfg.specs ? `${boundSt.slug} plans in ${boundFmt === "openspec" ? "an OpenSpec change" : `plan.md (${boundSt.stage === "plan" ? "written before the switch: delete plan/plan.md to plan it as an OpenSpec change" : "fixed at Approve?"})`}; new flows: ` : ""}${newFlows}`;
	const slugs = slugArg ? [slugArg] : unfinishedStates(root).map((s) => s.slug);
	const cur = sess.slug; // only a bound session has a current feature — the lone-unfinished hint would pose unbound sessions as owning it
	if (flag("json")) {
		const sts = slugs.map((s) => readState(root, s)).filter((s): s is FlowState => s !== null);
		return { text: statusJson(sts, cur, cfg) }; // before the prose "no features" answer — an orchestrator must be able to parse the empty case too
	}
	if (!slugs.length) return { text: ["no features in flight — describe what you want built to start one", `${AGENT_MARK}start one: flow start <slug> [--ui] [--patch|--docs]`, plansLine, ...warn, ...rmapLine].join("\n") };
	// one readable row per feature for the operator; the identifiers an agent needs stay on agent-only lines
	const lines = slugs.flatMap((s) => {
		const st = readState(root, s);
		if (!st) return [];
		const checks = Object.entries(st.checks).map(([k, v]) => `${k} ${v.ok ? "✓" : "✗"}`).join(" ");
		const tags = [st.ui ? "ui" : "", st.patch ? "patch" : st.docs ? "docs" : "", st.specs === "openspec" && !st.patch && !st.docs ? (st.baseline ? "openspec baseline" : "openspec") : "", st.yolo ? "yolo" : "", st.noVersion ? "no-version" : ""].filter(Boolean);
		const row = [
			`${stageGlyph(st)} ${stageWord(st)}`,
			...(st.finishStopped && st.approvals.release ? ["⚠️ finish stopped"] : []),
			...(tags.length ? [tags.join(", ")] : []),
			...(checks ? [`checks ${checks}`] : []),
			...(st.confirmations?.implement ? ["checklist ✓"] : []),
			...(st.pendingAsk ? [`💬 waiting on you: ${st.pendingAsk}`] : []),
		];
		return [
			`${s === cur ? "→" : "-"} **${s}**${s === cur ? " (this session)" : ""} — ${row.join(" · ")}`,
			`${AGENT_MARK}${s}: stage=${st.stage} branch=${st.branch || "-"} worktree=${st.worktree || "-"}${st.flowVersion ? ` flow=${st.flowVersion}` : ""} approvals: ${Object.keys(st.approvals).join(", ") || "none"}`,
			`${AGENT_MARK}${s} next: ${nextHint(st, cfg)}`,
		];
	});
	// who holds the dev stack: the one thing two parallel flows on one machine must not guess
	for (const [k, v] of Object.entries(readDevPorts(root))) {
		const busy = v.deploying && devLockHolder(root, k)?.slug === v.slug;
		lines.push(`dev ${k === "default" ? "stack" : `port ${k}`} → ${v.slug} @ ${v.head.slice(0, 7)}, ${busy ? `deploying now (started ${ago(v.at)})` : `deployed ${ago(v.at)}`}`);
	}
	lines.push(plansLine);
	if (warn.length) lines.push(...warn);
	// which identity this session's state is keyed by: a claim fight is undiagnosable when the key
	// could be a session id or a shared directory and the output does not say which
	lines.push(`${AGENT_MARK}session: ${sess.key}${sess.key.startsWith("cwd:") ? " — no session id from pi, so every pi session in this directory shares one dev-flow binding (pass flow use <slug> in each)" : ""}`);
	const refl = readReflections(root);
	if (refl.length) lines.push(`↻ ${refl.length} reflection(s) open — say "review the reflections" to go through them`, `${AGENT_MARK}reflections: run flow doctor (it reviews and routes them)`);
	lines.push(...rmapLine);
	return { text: lines.join("\n") || "no features" };
}

export async function gateReflect(o: GateCtx): Promise<RunResult> {
	const { root, sess, rest, flag } = o;
	// gate flags belong to the state verbs — pasted into the note they read as part of the operator's
	// own sentence in reflections.md (#43). --plugin/--playbook/--both are reflect's own: they state
	// the filing instead of leaving it to a keyword guess.
	const words = rest.filter((a) => !a.startsWith("--"));
	const forced: ReflectTarget | null = flag("plugin") ? "plugin" : flag("code") ? "code" : flag("playbook") || flag("docs") ? "playbook" : null;
	// single words are verbs (roadmap-style); a note merely starting with one stays a note
	if (words.length === 1 && words[0] === "tidy") return reflectTidy(root);
	if (words.length === 1 && words[0] === "list") return await reflectList(root);
	if (words.length === 1 && words[0] === "plan") return reflectPlanNote(root);
	if (flag("same")) return reflectSameNote(root, sess, words);
	if (words[0] === "move") return reflectMoveNote(root, words.slice(1), forced);
	if (words[0] === "done") return reflectDoneNote(root, sess, words.slice(1));
	if (words[0] === "reopen") return reflectReopenNote(root, sess, words.slice(1));
	if (words[0] === "defer") return reflectDeferNote(root, sess, words.slice(1));
	if (words.length) return await reflectNote(root, sess, words, forced, flagValue(rest, "evidence") ?? "");
	const self = pluginVersion(import.meta.dirname);
	const upstream = await pluginUpstream(root);
	const refl = readReflections(root);
	const fold = await foldView(root, refl);
	const nudges = reflectionNudges(readReflectionsText(root), now().slice(0, 10), { between: !sess.slug });
	return {
		text: reflectProtocol(refl, isSelfRepo(root), {
			version: self.version,
			upstream,
			bound: !!sess.slug,
			fix: nudges.fix,
			tidy: nudges.tidy,
			ghFold: fold.state === "ok" && fold.open ? { repo: fold.slug, open: fold.open, similar: fold.result.similar.length } : undefined,
		}).join("\n"),
	};
}

export async function gateRoadmap(o: GateCtx): Promise<RunResult> {
	const { root, sess, rest } = o;
	// the backlog is advisory — no state, no gating; direct file edits stay allowed like reflections.md
	const words = rest.filter((a) => !a.startsWith("--")); // gate flags are not backlog prose (#43 applies here too)
	const [verb = "list", ...args] = words;
	const text = readRoadmap(root);
	const open = roadmapOpenCount(text);
	const done = doneItemCount(text);
	const save = (next: string) => writeFileSync(roadmapFile(root), next); // .dev-flow/ existence is runFlow's precondition
	// gh#245: numbers are row numbers (open and done items) — a done keeps every other number where list printed it
	const rows = roadmapOpenRows(text);
	const openRows = new Set(rows.map((r) => r.row));
	const idx = Number(args[0]);
	const validIdx = Number.isInteger(idx) && openRows.has(idx);
	const rowRange = rows.length ? `an open row (${rows.map((r) => r.row).join(", ")})` : "an open item (none open)";
	// done/drop take a batch (`done 6,7` or `done 6 7`), resolved against the list as it stands before any edit
	const batch = [...new Set(args.flatMap((a) => a.split(",")).map((a) => a.trim()).filter(Boolean))];
	const batchNums = batch.map(Number);
	const badBatch = batch.filter((_, i) => !Number.isInteger(batchNums[i]) || !openRows.has(batchNums[i]));
	switch (verb) {
		case "list": {
			if (!open) return { text: done ? `roadmap: nothing open (${done} done — flow roadmap tidy drops them)` : "roadmap: empty — flow roadmap add \"<future feature>\"" };
			return { text: [`roadmap — ${open} open (${done} done; numbers are row numbers: done leaves the others as they are, drop and tidy renumber):`, ...rows.map((r) => `  ${r.row}. ${r.item}`)].join("\n") };
		}
		case "add": {
			if (!args.length) return { text: 'usage: flow roadmap add "<future feature>" [--slug=<slug>] [--brief=<notes>|--brief-file=<path>]', isError: true };
			// a spin-off: --slug stamps it like pick (flow start finds it), the brief carries what was worked
			// out in chat into the new feature's plan, and a bound session records where it was split from
			const slug = flagValue(rest, "slug");
			if (slug !== null && !validSlug(slug)) return { text: `--slug=${slug} is not a slug (lowercase, dashes)`, isError: true };
			const briefFile = flagValue(rest, "brief-file");
			if (briefFile !== null && !existsSync(path.resolve(root, briefFile))) return { text: `--brief-file=${briefFile} does not exist`, isError: true };
			const brief = briefFile !== null ? readFileSync(path.resolve(root, briefFile), "utf8") : (flagValue(rest, "brief") ?? "");
			const item = [args.join(" "), sess.slug && sess.slug !== slug ? `— split from ${sess.slug}` : "", slug ? `(${slug})` : ""].filter(Boolean).join(" ");
			save(appendRoadmapItem(text, item, brief));
			return { text: `roadmap: added — ${open + 1} open${slug ? `; stamped for ${slug}${brief.trim() ? " with a brief" : ""} — flow start ${slug} seeds its plan from it${sess.slug ? ` (after ${sess.slug} ships)` : ""}` : ""}` };
		}
		case "pick": {
			const slug = args[1] ?? "";
			if (!validIdx) return { text: `pick: ${rowRange} required — flow roadmap lists them`, isError: true };
			if (!slug || !validSlug(slug)) return { text: `usage: flow roadmap pick <n> <slug> — the slug flow start will use (lowercase, dashes)`, isError: true };
			save(roadmapPick(text, idx, slug)!);
			return { text: `roadmap: item ${idx} picked for ${slug} — now: flow start ${slug} (flow finish checks the item off when it ships)` };
		}
		case "done": {
			if (!batch.length || badBatch.length) return { text: `done: ${badBatch.length ? `${badBatch.join(", ")} ${badBatch.length > 1 ? "are" : "is"} not ` : ""}${rowRange}${badBatch.length ? "" : " required"} — nothing was changed; flow roadmap lists them`, isError: true };
			// stamped with date + bound slug, so history says what shipped it
			const stamp = [new Date().toISOString().slice(0, 10), sess.slug].filter(Boolean).join(" ");
			let next = text;
			for (const n of batchNums) next = roadmapDone(next, n, stamp)!; // rows stay put under done
			save(next);
			const names = batchNums.map((n) => `${n}. ${rows.find((r) => r.row === n)!.item}`);
			return { text: `roadmap: ${batchNums.length > 1 ? `${batchNums.length} items` : `item ${batchNums[0]}`} marked done (${open - batchNums.length} open) — ${names.join(" | ")}` };
		}
		case "drop":
		case "remove":
		case "delete": {
			// not shipped, not wanted: gone from the backlog, so the done list never claims it was built
			if (!batch.length || badBatch.length) return { text: `drop: ${badBatch.length ? `${badBatch.join(", ")} ${badBatch.length > 1 ? "are" : "is"} not ` : ""}${rowRange}${badBatch.length ? "" : " required"} — nothing was changed; flow roadmap lists them`, isError: true };
			let next = text;
			const gone: string[] = [];
			// highest row first: removing a row shifts only the rows below it
			for (const n of [...batchNums].sort((a, b) => b - a)) {
				const r = roadmapDrop(next, n)!;
				next = r.text;
				gone.unshift(`"${r.item}"`);
			}
			save(next);
			return { text: `roadmap: ${gone.length > 1 ? `${gone.length} items` : `item ${batchNums[0]}`} dropped — ${gone.join(", ")} (${open - gone.length} open); the row numbers below changed — run flow roadmap before the next pick, done or drop` };
		}
		case "tidy": {
			if (!done) return { text: `roadmap: nothing to tidy (${open} open, 0 done)` };
			save(roadmapTidy(text));
			return { text: `roadmap: dropped ${done} done item(s) — ${open} open; the row numbers changed — run flow roadmap before the next pick, done or drop` };
		}
		default:
			return { text: "usage: flow roadmap [list|add <text> [--slug=<slug>] [--brief=<notes>|--brief-file=<path>]|pick <n> <slug>|done <n>[,<n>…]|drop <n>[,<n>…]|tidy] — <n> is the row number flow roadmap prints", isError: true };
		}
}

/** `flow guard "<command>"` / `flow guard --path <file>`: which of the playbook's own flow-guard rules a command
 *  or a path trips, through the same matcher the hooks use (gh#287). Reads only; runs nothing. */
export async function gateGuard(o: GateCtx, rest: string[]): Promise<RunResult> {
	const { root, cfg } = o;
	const g = cfg.guard;
	const nRules = g.deny.length + g.confirm.length + g.protect.length + g.forbid.length;
	const usage = 'usage: flow guard "<command>" (which playbook rule a shell command trips) or flow guard --path <file> (which rule an edit of that path trips)';
	if (rest[0] === "--path") {
		const file = rest.slice(1).join(" ").trim();
		if (!file) return { text: usage, isError: true };
		const v = guardPath(path.resolve(root, file), root, g);
		const verdict = v.block ? `blocked — ${v.block}` : v.confirm ? `asks the operator — ${v.confirm}` : "no playbook rule matches this path";
		return { text: `flow guard --path ${file}: ${verdict}\n(${nRules} playbook rule(s); stage guards — worktree, main-checkout and flow-state rules — are judged separately at the call)` };
	}
	const command = rest.join(" ").trim();
	if (!command) return { text: usage, isError: true };
	const v = guardBash(command, g);
	const lines: string[] = [];
	if (v.block) lines.push(`blocked — ${v.block} (the command never runs)`);
	for (const r of v.confirms) lines.push(`asks the operator — \`${r.pattern}\`${r.why ? ` :: ${r.why}` : ""}`);
	if (forcePushInvocation(command)) lines.push(`asks the operator — dev-flow's own force-push rule (the operator's word is the ${ALLOW_REWRITE} prefix)`);
	if (!lines.length) lines.push("no playbook rule matches — runs as far as the playbook is concerned");
	return { text: `flow guard: \`${command.length > 200 ? `${command.slice(0, 200)}…` : command}\`\n${lines.map((l) => `- ${l}`).join("\n")}\n(${nRules} playbook rule(s); read-only segments such as cat or grep are skipped, as at the call; stage guards are judged separately)` };
}

export async function gateDoctor(o: GateCtx): Promise<RunResult> {
	const { root, rest } = o;
	// read-only findings on demand — never writes, never asks, safe for agents and CI at any stage
	const df = dfDir(root);
	const loaded = loadProject(df);
	const findings = doctorFindings(root, loaded.cfg, loaded.md);
	findings.push(...(await gitConsistency(root, loaded.cfg, o.sess.slug)));
	const refl = readReflections(root);
	const fold = await foldView(root, refl);
	if (refl.length) {
		findings.push(`reflection review — ${refl.length} open item(s); doctor never implements: investigate each, present the fix, the operator confirms, then the routed flow implements it:`);
		// labelled from the heading each item sits under — the file is the record, re-guessing from the
		// note text made doctor's table disagree with where the note was actually filed
		reflectionRoutes(refl, isSelfRepo(root)).forEach((r, i) => {
			const link = fold.state === "ok" ? fold.result.linked.find((l) => l.item === i) : undefined;
			findings.push(`  r${refl[i].n} [${r.sections.join("+")}] ${r.text}${link ? linkedTag(link.issue) : ""}\n      → ${r.route}${link ? ` — already upstream (gh#${link.issue}); check off with — filed: gh#${link.issue} once it lands` : ""}`);
		});
	}
	findings.push(...foldRows(fold, isSelfRepo(root), refl));
	const reflText = readReflectionsText(root);
	const unfiled = reflectUnfiledCount(reflText);
	if (unfiled) findings.push(`  reflections: ${unfiled} open item(s) sit outside ## playbook / ## code — flow reflect list shows them, flow reflect move <n> --playbook|--code files them`);
	findings.push(...legacyPluginRows(reflText, isSelfRepo(root)).map((r) => `  ${r}`));
	const nudges = reflectionNudges(reflText, now().slice(0, 10), { between: !o.sess.slug });
	if (nudges.fix) findings.push(nudges.fix);
	if (nudges.tidy) findings.push(nudges.tidy);
	if (!rest.length) return { text: findings.length ? `doctor: ${findings.length} finding(s)\n${findings.map((f) => `  ${f}`).join("\n")}` : "doctor: no findings — playbook, flow state and git layout are consistent" };
	// flow doctor <note>: a fresh observation gets an investigation brief and a fix route
	return { text: investigationBrief(rest.filter((a) => !a.startsWith("--")).join(" "), isSelfRepo(root)).join("\n") };
}

/** What a gate handler needs from the runFlow preamble. */
export interface GateCtx {
	root: string;
	ui: Ui;
	sess: Session;
	cfg: Config;
	rest: string[];
	flag: (name: string) => boolean;
	slugArg?: string;
	takeYoloWord: (state: FlowState) => string | null;
	hooks: FlowHooks;
}

export async function gateVersion(o: GateCtx): Promise<RunResult> {
	const { root, flag } = o;
	// the plugin's own version — separate from the project's versioning.file version the release gates use
	const { disk: self, behind } = buildSkew(root);
	const head = self.version ? `dev-flow ${self.version} (pi-dev-flow at ${self.dir})` : `dev-flow version unknown — no pi-dev-flow package.json above ${self.dir}`;
	// in the dev-flow repo head names the checkout, so name where the stale code actually lives
	const from = SELF_BUILD.dir !== self.dir ? ` (from ${SELF_BUILD.dir})` : "";
	const dupNote = copyWarning();
	// --check-upstream is the one that asks the registry; plain flow version stays offline and instant
	if (flag("check-upstream")) {
		const newest = await publishedVersion(root);
		return { text: newest ? `${head} — published: ${newest}${self.version && newest !== self.version ? " (update available)" : ""}` : `${head} — could not read the published version (offline?)` };
	}
	return { text: `${behind ? `${head} — but this session runs ${behind}${from}; /reload to run ${self.version} \u2014 in a shared-process host (pi-web) reload cannot swap loaded code: only a host restart does` : head}${dupNote ? `\n${dupNote}` : ""}` };
}

export async function gateTest(o: GateCtx): Promise<RunResult> {
	const { root, sess, cfg, slugArg } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	if (!cfg.commands.test) return { text: "no commands.test configured — add `test = <command>` under ## implement in .dev-flow/project.md", isError: true };
	const res = await sh(cfg.commands.test, gateCwd(root, state!), undefined, featureEnv(root, state!));
	state!.checks.test = { ok: res.ok, at: now() };
	await stampChecks(root, state!, ["test"]);
	writeState(root, state!);
	return { text: `test: ${res.ok ? "PASS" : "FAIL"} (${cfg.commands.test})\n${tail(res.out)}` };
}

export async function gateCheck(o: GateCtx): Promise<RunResult> {
	const { root, sess, cfg, slugArg } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	// a docs flow runs no project command anywhere else — pendingChecks, verifyGate and releaseGate all skip
	// it — so running tier-1 here only produced a FAIL that read like a broken deploy in a checkout that
	// never built the binary (#96)
	// --docs is the operator's word for the change's kind, but the diff decides: one that reaches code runs the checks
	await refreshDocsCode(root, state!, cfg);
	if (skipsChecks(state!)) return { text: "docs mode: project commands skipped — a docs flow runs no tier-1 checks (CI on the tag and the artifact proof still do)" };
	const docsNote = state!.docs ? `docs flow, but its diff reaches code (${state!.docsCode!.slice(0, 6).join(", ")}${state!.docsCode!.length > 6 ? ` +${state!.docsCode!.length - 6}` : ""}) — the tier-1 checks run as on any flow\n` : "";
	if (!cfg.checkList.length) return { text: 'no tier-1 checks configured — add ```flow blocks / flow-check blocks to ## implement in project.md', isError: true };
	const ran = await runChecks(root, state!, cfg, tierOneChecks(cfg));
	const behind = await behindNote(root, state!, cfg);
	const perNote = perFlowDev(cfg) && healthProbe(cfg) ? "\nhealth: not run here — each flow's own instance is up only between flow verify and the Verified? answer; verify probes it after its deploy" : "";
	return { text: `${docsNote}tier-1 checks:\n${ran.lines.join("\n")}${perNote}${behind ? `\n${behind}` : ""}${taskLine(root, state!)}`, isError: ran.failed };
}

/** An OpenSpec flow's tasks.md progress for flow check: the boxes are the plan's own record of what landed, and the
 *  flows that ticked none until Verified? had to reconstruct it at the end. "" when every task is ticked. */
function taskLine(root: string, state: FlowState): string {
	if (!isOpenspecFlow(state) || state.stage !== "implement") return "";
	const plan = readPlan(root, state);
	if (!plan.exists) return "";
	const { total, open } = taskProgress(plan.files);
	if (!open.length) return "";
	return `\n${AGENT_MARK}tasks: ${total - open.length} of ${total} ticked in plan/tasks.md — tick each task in the same step as the commit that lands it (flow spec sync refuses an open one); next open: ${open.slice(0, 3).join("; ")}`;
}

export async function gateHealth(o: GateCtx): Promise<RunResult> {
	const { root, sess, cfg, slugArg } = o;
	const { state, err } = needState(root, sess, slugArg);
	if (err) return err;
	// commands.health and a flow-check named health are the same probe (healthProbe reads both)
	const probe = healthProbe(cfg);
	if (!probe) return { text: "no health check configured — add `health = <command>` (or a flow-check health block) under ## implement in .dev-flow/project.md", isError: true };
	const res = await probeHealth(root, state!, cfg, probe);
	if ("seedFail" in res) return res.seedFail;
	return { text: `health: ${res.ok ? "PASS" : "FAIL"} (${probe}${triedNote(res.attempts)})\n${tail(res.out)}` };
}

/** gh#233: records the review flow verify (before Verified?) and flow release require. `done "<verdict>"` — the agent ran the playbook's
 *  review step inline; `--skip` — the operator's word to ship without one (asked first: Skip review?). A
 *  flow_stage review worker records itself. Bare: what is on record. Bound flow only — `done`'s verdict is free text. */
export async function gateReview(o: GateCtx): Promise<RunResult> {
	const { root, ui, sess, cfg, rest, flag } = o;
	const { state, err } = needState(root, sess);
	if (err) return err;
	const st = state!;
	const words = rest.filter((a) => !a.startsWith("--"));
	const onRecord = st.review
		? `review on record: ${st.review.by === "skipped" ? "skipped on the operator's word" : `${st.review.by}${st.review.head ? ` over ${st.review.head.slice(0, 7)}` : ""}${st.review.verdict ? ` — ${st.review.verdict}` : ""}`} (${ago(st.review.at)})`
		: "no review on record";
	if (!words.length && !flag("skip")) return { text: `${onRecord}${cfg.release.review ? ` — flow verify requires one before Verified? (${cfg.release.review})` : " — the playbook sets no review step"}` };
	if (st.stage !== "implement" && st.stage !== "pre-release") return { text: `review is recorded at implement or pre-release — ${st.slug} is at ${st.stage}`, isError: true };
	const head = st.worktree ? (await sh("git rev-parse HEAD", gateCwd(root, st))).out.trim() : "";
	if (flag("skip")) {
		if (!flag("confirmed")) {
			const ok = ui.hasUI && (await ui.confirm("Skip review?", `Release ${st.slug} without the review step (${cfg.release.review || "none set"})?`));
			if (!ok) return { text: needsOperator(`shipping without a review is the operator's word — the playbook's review step is ${cfg.release.review || "unset"}`, "Skip review?", "ask the operator in chat, then re-run flow review --skip --confirmed once they answer"), isError: true };
		}
		st.review = { by: "skipped", at: now(), ...(head ? { head } : {}) };
		writeState(root, st);
		return { text: `review skipped on the operator's word — flow release will not ask for one` };
	}
	if (words[0] !== "done") return { text: `usage: flow review [done "<verdict>"] | --skip [--confirmed]`, isError: true };
	const verdict = words.slice(1).join(" ").trim();
	if (!verdict) return { text: `flow review done needs the verdict in a line — e.g. flow review done "PASS — 2 should-fix items fixed in abc1234"`, isError: true };
	st.review = { by: "inline", at: now(), ...(head ? { head } : {}), verdict: verdict.slice(0, 300) };
	writeState(root, st);
	return { text: `review recorded${head ? ` over ${head.slice(0, 7)}` : ""} — ${st.review.verdict}` };
}

export async function gateUse(o: GateCtx): Promise<RunResult> {
	const { root, sess, slugArg } = o;
	if (!slugArg) return { text: "usage: flow use <slug>", isError: true };
	const st = readState(root, slugArg);
	if (!st) {
		const gi = ghostInfo(root, slugArg);
		return {
			text: gi
				? `.dev-flow/${slugArg}/ exists but has no state.json (a ghost: ${gi.entries.join(", ") || "empty"}) — there is nothing to resume. ${gi.worktree ? `Its worktree/ must go first (flow start ${slugArg} names the cleanup)` : `flow start ${slugArg} --confirmed adopts it as a new feature${gi.plan ? ", its plan/ as the draft" : ", keeping its files"}`}`
				: `no unfinished feature ${slugArg}`,
			isError: true,
		};
	}
	const prior = readClaim(root, slugArg);
	const takeover = claimBlocks(prior, sess.key) ? ` — taken over from live session (pid ${prior!.pid})` : "";
	sess.bind(slugArg);
	sess.rename(slugArg);
	// a checkpoint that was still unanswered belongs to whoever asked; a session taking the feature over
	// must not inherit a 💬 for a question it never posed
	// binding an aborted flow resumes it: the stamp goes (the doctor checks its worktree again), and the Jira sync
	// moves a linked issue back to the stage's status
	const resumed = !!st.aborted;
	if (st.pendingAsk || st.aborted) {
		delete st.pendingAsk;
		delete st.aborted;
		writeState(root, st);
	}
	return { text: `this session is now bound to ${slugArg} (stage ${st.stage})${resumed ? " — resumed: it was marked aborted" : ""}${st.worktree ? ` — work in its worktree: ${st.worktree} (branch ${st.branch})` : ""}; session renamed to ${slugArg}${takeover}` };
}

export async function gateAbort(o: GateCtx): Promise<RunResult> {
	const { root, ui, sess, cfg, flag, slugArg } = o;
	// Unbinds the session only; state and worktree stay for manual recovery — unless the operator purges it.
	const target = slugArg ?? sess.slug;
	if (!target) return { text: "nothing bound — pass a slug", isError: true };
	const st = readState(root, target);
	// a live claim locks the whole feature, not only its gates: aborting it out from under the session
	// that works it erases the plan that session is still writing (same rule needState applies)
	const claim = readClaim(root, target);
	if (claimBlocks(claim, sess.key)) return { text: `${target} is claimed by another live session (pid ${claim!.pid}) — flow use ${target} takes it over explicitly`, isError: true };
	if (st && !st.worktree) {
		// plan-stage abort = drop: no worktree/branch exists, so the state dir would linger
		// as a ghost the doctor flags (a plan/ whose state.json is gone). A written plan is the
		// operator's work too — it is not dropped without their word.
		const written = listFiles(path.join(featDir(root, target), "plan"));
		// a ui feature aborted at plan and restarted plain sheds its mockup gate — turning ui off is the
		// operator's call, so the abort is too
		if (st.ui && !written.length && !flag("confirmed")) {
			const ok = ui.hasUI && (await ui.confirm("Drop ui feature?", `Abort ${target}? It has the ui flag (mockup gate); a restart without --ui drops it.`));
			if (!ok) return { text: needsOperator(`aborting ${target} drops its ui flag (the mockup gate) — turning ui off is the operator's call`, "Drop ui feature?", "ask the operator, then re-run with --confirmed"), isError: true };
		}
		if (written.length && !flag("confirmed")) {
			const ok = ui.hasUI && (await ui.confirm("Drop plan?", `Abort ${target}? Its plan/ (${written.join(", ")}) is deleted for good.`));
			if (!ok) return { text: needsOperator(`aborting ${target} deletes its written plan (${written.join(", ")})`, "Drop plan?", "an operator's \"drop\" answer to Approve? already is their word: re-run with --confirmed; otherwise ask the operator, then re-run with --confirmed"), isError: true };
		}
		const left = removeFeatureDir(root, target);
		if (left.length) return { text: `abort stopped — ${leftoverNote(root, left, `flow abort ${target} --confirmed again`)}`, isError: true };
		if (sess.slug === target) sess.bind(null);
		return { text: `aborted ${target} — feature removed (nothing approved, nothing to recover)` };
	}
	// --purge: an abandoned feature leaves nothing to clean by hand. The agent may not delete a feature folder or
	// force-remove a worktree itself, so the gate does it — on the operator's word, after saying what is lost.
	if (flag("purge") && st?.worktree) {
		if (st.approvals.release) return { text: `${target} is released — flow finish closes it; abort --purge is for a feature that is being dropped`, isError: true };
		const wt = path.resolve(root, st.worktree);
		const ahead = st.branch ? (await sh(`git rev-list --count ${sq(cfg.defaultBranch)}..${sq(st.branch)}`, root)).out.trim() : "";
		const dirtyOut = existsSync(wt) ? (await sh("git status --porcelain", wt)).out : "";
		const dirty = dirtyOut.split("\n").filter((l) => l.trim()).length;
		const onOrigin = !!st.branch && !!(await originUrl(root)) && (await sh(`git ls-remote --heads origin ${sq(st.branch)}`, root, 30_000)).out.includes(`refs/heads/${st.branch}`);
		const lost = [
			/^\d+$/.test(ahead) ? `${ahead} commit(s) on ${st.branch} that are not on ${cfg.defaultBranch}` : `branch ${st.branch || "-"}`,
			dirty ? `${dirty} uncommitted path(s) in the worktree` : "",
			`the plan and state in .dev-flow/${target}/`,
		].filter(Boolean).join(", ");
		const publishedNote = st.stage === "release" ? " Its release was approved: a PR, a merge or a tag may already be on the forge — purge removes none of that." : "";
		const remoteNote = onOrigin ? ` origin/${st.branch} is left alone (remove it with: git push origin --delete ${st.branch}).` : "";
		if (!flag("confirmed")) {
			const ok = ui.hasUI && (await ui.confirm("Purge feature?", `Purge ${target}? This removes for good: ${lost}.${publishedNote}${remoteNote}`));
			if (!ok) return { text: needsOperator(`purging ${target} removes for good: ${lost}.${publishedNote}${remoteNote}`, "Purge?", "ask the operator, then re-run flow abort --purge --confirmed"), isError: true };
		}
		const devNote = await releaseDevSlot(root, st, cfg);
		if (existsSync(wt)) {
			const rm = await sh(`git worktree remove --force ${sq(wt)}`, root);
			if (!rm.ok) return { text: `purge stopped — worktree removal failed, nothing else was removed:\n${tail(rm.out)}\nif files are owned by another user (e.g. root-owned docker build output), remove ${st.worktree} by hand and re-run`, isError: true };
		} else await sh("git worktree prune", root);
		const brNote = st.branch && (await sh(`git rev-parse --verify --quiet ${sq(`refs/heads/${st.branch}`)}`, root)).ok
			? (await sh(`git branch -D ${sq(st.branch)}`, root)).ok ? `, branch ${st.branch} deleted` : `, branch ${st.branch} could not be deleted (git branch -D ${st.branch})`
			: "";
		const left = removeFeatureDir(root, target);
		if (left.length) return { text: `purge stopped — worktree removed${brNote}; ${leftoverNote(root, left, `flow abort ${target} --purge --confirmed again`)}${devNote}${remoteNote}`, isError: true };
		if (sess.slug === target) sess.bind(null);
		return { text: `purged ${target} — worktree removed${brNote}; .dev-flow/${target}/ removed.${devNote}${remoteNote}${publishedNote}` };
	}
	if (sess.slug === target) sess.bind(null);
	// the scratch dir is the bound session's working junk — it does not outlive the binding
	rmSync(featureTmpDir(dfDir(root), target), { recursive: true, force: true });
	if (st?.worktree) { st.aborted = now(); writeState(root, st); } // the doctor skips the removed worktree for stamped states (gh#138)
	return { text: `session unbound from ${target}; state stays at .dev-flow/${target}/` + (st?.aborted ? " (marked aborted — the doctor leaves it alone once you clean the worktree up)" : "") + (st ? `\nto remove ${st.worktree && existsSync(path.resolve(root, st.worktree)) ? "the worktree, branch and feature folder" : "the branch and feature folder (the worktree is already gone)"}: ask the operator, then flow abort ${target} --purge --confirmed on their word` : "") };
}
