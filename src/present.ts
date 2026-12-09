/**
 * Presentation: how a gate's result reaches the two readers it has.
 *
 * Every gate returns one text written for the agent — what happened, what is missing, what to run next.
 * The operator sees the same result in the transcript, and raw agent instructions ("ask the operator
 * Verified? and run flow verify --confirmed") are exactly what made sessions read as "please type this
 * command". So the result is split:
 *
 *  - the **user view**: a header, the stage line, the facts, and the one question waiting on the operator
 *    — never a flow command (the smoke suite asserts this for every gate it drives);
 *  - the **agent part**: every instruction, untouched, still in the tool result the model reads.
 *
 * Gates mark agent-only lines with `↪ `; anything else that names a flow command is split clause by clause,
 * so a refusal like "test has not passed — run flow check" shows the operator "test has not passed".
 *
 * The stage line is written here, from state, so it is the same every time — the model pastes it instead of
 * rebuilding glyphs and provenance marks from memory.
 */
import { AGENT_MARK, jiraRef, applicableItems, checklistPending, describeVersionChoice, NEEDS_OPERATOR, stageGlyph, stageWord, type Config, type FlowState } from "./core.ts";

export { AGENT_MARK };

const FLOW_VERBS = "start|use|approve|verify|check|test|release-done|release|finish|abort|init|doctor|reflect|roadmap|status|version|help";

/** Text that tells someone to run dev-flow machinery: a flow verb, a gate flag, the worker tool, the slash command. */
export const OPERATOR_COMMAND_RE = new RegExp(`(?:^|[\\s\`'"(*_])/?flow (?:${FLOW_VERBS})\\b|(?:^|\\s)--[a-z][a-z-]*\\b|\\bflow_stage\\b|(?:^|\\s)/flow\\b`);

export const commandish = (s: string): boolean => OPERATOR_COMMAND_RE.test(s);

/** Clause separators that keep a refusal's fact apart from its instruction. */
const CLAUSE_SPLIT = /(\s+—\s+|;\s+|(?<=[.!?])\s+(?=[A-Z`(])|,\s+then\s+|\s+\(or\s+)/;

/** One gate line → the part the operator should read and the clauses only the agent needs. */
export function splitLine(line: string): { user: string; agent: string[] } {
	if (line.startsWith(AGENT_MARK)) return { user: "", agent: [line.slice(AGENT_MARK.length)] };
	if (!commandish(line)) return { user: line, agent: [] };
	const parts = line.split(CLAUSE_SPLIT);
	const agent: string[] = [];
	let user = "";
	for (let i = 0; i < parts.length; i += 2) {
		const clause = parts[i];
		if (!clause.trim()) continue;
		if (commandish(clause)) agent.push(clause.trim());
		else user += (user ? (parts[i - 1] ?? " ") : "") + clause;
	}
	user = user.replace(/[\s:;,—(-]+$/, "");
	// a bullet whose every clause was an instruction leaves only its marker
	if (/^\s*[-*]?\s*$/.test(user)) user = "";
	return { user, agent };
}

/** The operator's checkpoint word a result is waiting on, if any. */
export function askOf(text: string, state: FlowState | null): string | undefined {
	const m = new RegExp(`${NEEDS_OPERATOR}(?: ([A-Z][\\w -]*\\?))?`).exec(text);
	if (m) return m[1] ?? "your decision";
	return state?.pendingAsk;
}

const GATE_TITLES: Record<string, string> = {
	init: "Playbook",
	start: "Start",
	use: "Session bound",
	status: "Status",
	approve: "Plan approval",
	check: "Checks",
	test: "Checks",
	verify: "Verification",
	release: "Release",
	"release-done": "Release record",
	finish: "Finish",
	abort: "Abort",
	doctor: "Doctor",
	reflect: "Reflections",
	roadmap: "Roadmap",
	version: "Version",
	help: "Help",
	"--help": "Help",
	"-h": "Help",
};

export const gateTitle = (sub: string): string => GATE_TITLES[sub] ?? sub.charAt(0).toUpperCase() + sub.slice(1);

/** Cheap facts a gate can add to the stage line beyond what state holds (git counts, the plan file). */
export interface StageFacts {
	plan?: "missing" | "draft" | "written";
	mockups?: { rendered: number; total: number };
	ahead?: number;
	uncommitted?: number;
	head?: string;
	manifest?: string | null;
}

function checksSummary(state: FlowState): string {
	const entries = Object.entries(state.checks);
	if (!entries.length) return "`none run` ?";
	return entries.map(([k, v]) => `${k} ${v.ok ? "✓" : "✗"}`).join(" ");
}

/** The stage line: stage glyph, slug, mode glyphs, then provenance-marked decision fields.
 *  `✓` operator · `✓playbook` rule/default · `~` agent-assumed · `?` waiting on the operator. */
export function stageLine(state: FlowState, cfg: Config, f: StageFacts = {}): string {
	return `**${stageGlyph(state)} ${state.stage} · \`${state.slug}\`${modeMarks(state) ? ` ${modeMarks(state)}` : ""}** — ${stageFields(state, cfg, f).join(" · ")}`;
}

const modeMarks = (state: FlowState): string => [state.patch ? "⚡" : state.docs ? "📚" : "", state.yolo ? "🎱" : ""].filter(Boolean).join("");

/** The stage line's provenance-marked fields, in order — the full decision record `flow status` shows. */
function stageFields(state: FlowState, cfg: Config, f: StageFacts = {}): string[] {
	const fields: string[] = [];
	fields.push(state.patch ? "`patch` ✓" : state.docs ? "`docs` ✓" : "`normal` ✓playbook");
	fields.push(state.ui ? "ui `on` ✓" : "ui `off` ✓playbook");
	// the plan format a flow keeps from its start — said here so "is OpenSpec on?" has a dev-flow answer
	if (state.specs === "openspec" && !state.patch && !state.docs) fields.push(state.baseline ? "specs `openspec baseline` ✓playbook" : "specs `openspec` ✓playbook");
	const stage = state.stage;
	if (stage === "plan") {
		if (!state.patch && !state.docs) fields.push(`plan \`${f.plan ?? "missing"}\` ${f.plan === "written" ? "~" : "?"}`);
		if (state.ui && f.mockups) fields.push(`mockups \`${f.mockups.rendered}/${f.mockups.total}\` ${f.mockups.total && f.mockups.rendered === f.mockups.total ? "~" : "?"}`);
	}
	if (stage === "implement" || stage === "pre-release") {
		if (f.ahead !== undefined) fields.push(`commits \`${f.ahead} ahead, ${f.uncommitted ?? 0} uncommitted\``);
		if (!state.docs) fields.push(`checks ${checksSummary(state)}`);
		const list = applicableItems(cfg, state, stage);
		const pend = checklistPending(cfg, state, stage);
		// gh#241: name them — a bare count made the agent re-read project.md, and implement's and pre-release's
		// lists are different checklists, so the count "moved" with no explanation
		const clip = (t: string) => (t.length > 40 ? `${t.slice(0, 39)}…` : t);
		if (pend) fields.push(`tier-2 \`${pend} open\` ? (## ${stage}: ${list.slice(0, 4).map((i) => `"${clip(i.text)}"`).join(" · ")}${list.length > 4 ? ` +${list.length - 4}` : ""})`);
		else if (list.length) fields.push("tier-2 `confirmed` ✓");
	}
	if (stage === "pre-release" || stage === "release") {
		const version = state.noVersion ? "version `no-version` ✓" : state.releaseVersion ? `version \`${state.releaseVersion}\` ✓` : state.versionChoice && state.versionChoice !== "next" && state.versionChoice !== "unreleased" ? `version \`${state.versionChoice}\` ✓` : f.manifest ? `version \`${f.manifest}\` ~` : "version `pending` ?";
		fields.push(version);
		const merge = cfg.release.merge;
		fields.push(merge ? `merge \`${merge}\` ✓playbook` : "merge `unset` ?");
	}
	if (stage === "release") {
		// recorded = released and owing flow finish (🏁): the worktree, branch and .dev-flow/<slug>/ go only at finish
		fields.push(state.approvals.release ? "release `recorded` ✓ · finish `owed` ?" : "release `publishing` ~");
		// why it stopped is the agent's to read (the next hint names it): the operator's line only says it did
		if (state.approvals.release && state.finishStopped) fields.push("finish `stopped` ?");
		if (state.forgeReleaseSkipped) fields.push("forge release `skipped` ?");
	}
	if (f.head && state.branch) fields.push(`\`${state.branch}@${f.head.slice(0, 7)}\``);
	if (state.pendingAsk) fields.push(`waiting on you \`${state.pendingAsk}\` ?`);
	return fields;
}

/** The report's facts line: the stage line's fields minus what is noise in a report — values a playbook rule
 *  set (`✓playbook`, the defaults), the branch@sha, and the question (the head and Next steps carry it) —
 *  with what waits on the operator (`?`) first. "" when nothing is left. */
export function reportFacts(state: FlowState, cfg: Config, f: StageFacts = {}): string {
	const kept = stageFields(state, cfg, f).filter((x) => !/✓playbook$/.test(x) && !/^`[^`]+@[0-9a-f]{7}`$/.test(x) && !x.startsWith("waiting on you"));
	const needs = (x: string) => /\s\?(\s|$)|✗/.test(x);
	return [...kept.filter(needs), ...kept.filter((x) => !needs(x))].join(" · ");
}

/** What a gate did, by outcome: `ok` passed, `no` refused. A waiting result is named by its question. */
const GATE_EVENTS: Record<string, { ok: string; no: string }> = {
	start: { ok: "Flow started", no: "Start refused" },
	use: { ok: "Session bound", no: "Bind refused" },
	approve: { ok: "Plan approved", no: "Plan approval refused" },
	check: { ok: "Checks passed", no: "Checks failed" },
	test: { ok: "Checks passed", no: "Checks failed" },
	verify: { ok: "Verified", no: "Verification refused" },
	release: { ok: "Released", no: "Release refused" },
	"release-done": { ok: "Release recorded", no: "Release record refused" },
	finish: { ok: "Finished", no: "Finish refused" },
};

/** A waiting result's event: what is ready for the operator's word. */
const ASK_EVENTS: Record<string, string> = {
	"Approve?": "Plan ready for approval",
	"Verified?": "Ready for your check",
	"Release?": "Release prep done",
	"Finish?": "Ready to finish",
	"Fold or drop?": "Reflection findings",
};

/** The result is a step of a longer run, not an end: a publish waiting on CI or a review. */
const IN_PROGRESS = /(?:^|\n)publish waiting —/;

/** The report head's outcome glyph: ✅ passed · 💬 waiting on you · ⏳ in progress · ❌ refused. */
export function outcomeGlyph(v: Pick<GateView, "ok" | "ask">, text = ""): string {
	if (IN_PROGRESS.test(text)) return "⏳";
	if (v.ask) return "💬";
	return v.ok ? "✅" : "❌";
}

const stageTag = (st: FlowState): string => `${stageGlyph(st)} ${stageWord(st)}`;

/** Where the gate left the flow: `📝 plan → 🔨 implement` (moved), `🔨 implement (stays)`, `📝 plan (new)`,
 *  or `🏁 done` (finish removed it). "" when there is no flow to speak of. */
export function stageMove(before: FlowState | null, after: FlowState | null, ok: boolean): string {
	if (!after) return before && ok ? "🏁 done" : before ? `${stageTag(before)} (stays)` : "";
	if (!before || before.slug !== after.slug) return `${stageTag(after)}${before ? "" : " (new)"}`;
	return stageWord(before) === stageWord(after) ? `${stageTag(after)} (stays)` : `${stageTag(before)} → ${stageTag(after)}`;
}

/** The report head: which gate ran and what came of it, on whose flow (and its Jira issue, as a link), and where
 *  that left the stage — `**✅ Plan approved · \`slug\`** · [LET-29](https://…/browse/LET-29) — 📝 plan → 🔨 implement`. */
export function reportHead(sub: string, view: Pick<GateView, "ok" | "ask" | "title">, before: FlowState | null, after: FlowState | null, text = ""): string {
	const glyph = outcomeGlyph(view, text);
	const ev = GATE_EVENTS[sub];
	const event = view.ask ? (ASK_EVENTS[view.ask] ?? `${view.title} — your call`) : glyph === "⏳" ? `${view.title} in progress` : ev ? (view.ok ? ev.ok : ev.no) : `${view.title}${view.ok ? "" : " refused"}`;
	const flow = after ?? before;
	const marks = flow ? modeMarks(flow) : "";
	const move = stageMove(before, after, view.ok);
	const jira = jiraRef(flow);
	return `**${glyph} ${event}${flow ? ` · \`${flow.slug}\`${marks ? ` ${marks}` : ""}` : ""}**${jira ? ` · ${jira}` : ""}${move ? ` — ${move}` : ""}`;
}

const yoloReach = (cfg: Config, from: "approve" | "verify"): string =>
	cfg.release.yolo === "until-release" ? `run the gates up to Release? without stopping (the playbook still asks Release?)` : from === "approve" ? "implement, verify, release and finish without stopping" : "release and finish without stopping";

/** The options a checkpoint question offers, as Next steps bullets (the agent bolds the one it recommends):
 *  the yes, the other answers, yolo last with what it pre-confirms, then the escape line. [] for a question
 *  with no fixed options — the agent words those itself. */
export function nextSteps(ask: string | undefined, state: FlowState | null, cfg: Config): string[] {
	if (!ask) return [];
	const call = state?.noVersion ? "merge only, no bump or tag" : state?.versionChoice ? describeVersionChoice(state.versionChoice, state.versionFrom) : "";
	const escape = "or say what to do differently";
	switch (ask) {
		case "Approve?":
			return ["*Approve* → I set up the worktree and build it", "*Change the plan* → say what to change", `*Yolo* → ${yoloReach(cfg, "approve")}`, escape];
		case "Verified?":
			return ["*Verified* → I prepare the release (review fixes, version, changelog)", "*Something's off* → say what, I fix it and ask again", `*Yolo* → ${yoloReach(cfg, "verify")}`, escape];
		case "Release?":
			return [`*Release* → ${call || "publish with the call on record"}`, ...(state?.noVersion ? ["*Versioned* → patch, minor or major instead"] : ["*Different version* → patch, minor or major", "*No-version* → merge only, the entry stays under Unreleased"]), "*Yolo* → release and finish without stopping", escape];
		case "Finish?":
			return ["*Finish* → remove the worktree, branch and the flow's folder", "*Keep it open* → it stays 🏁 (released, finish owed) for now", escape];
		case "Fold or drop?":
			return ["*As suggested* → file the findings as listed and finish", "*Drop them* → finish without filing anything", "*Per finding* → say which to fold and which to drop", escape];
		default:
			return [];
	}
}

/** What the renderer and the /flow command show, plus the agent's own lines. */
export interface GateView {
	ok: boolean;
	title: string;
	slug?: string;
	/** the full stage line (decision record) — kept for hosts that draw it; reports use head + facts */
	stageLine?: string;
	/** the report head: outcome, event, slug, stage move — the first line of every report */
	head?: string;
	/** the report facts: the stage line's fields that are not defaults, what waits on the operator first */
	facts?: string;
	/** the flow's stage after the gate (`done` once finish removed it) — what a stage bar highlights */
	stage?: string;
	/** a checkpoint's options as Next steps bullets (the agent bolds its pick) */
	steps?: string[];
	lines: string[];
	ask?: string;
	agent: string[];
}

/** Split one gate result into the operator's view and the agent's instructions. `before` is the flow as it
 *  stood before the gate ran (null for start), so the head can say whether the stage moved. */
export function presentGate(sub: string, text: string, isError: boolean, state: FlowState | null, cfg: Config, facts?: StageFacts, before: FlowState | null = state): GateView {
	const base: GateView = { ok: !isError, title: gateTitle(sub), slug: state?.slug, stageLine: state ? stageLine(state, cfg, facts) : undefined, lines: [], agent: [] };
	// machine output and the command reference are for the agent; the operator sees what they are, not their body
	if (/^\s*[[{]/.test(text)) return { ...base, lines: ["machine-readable output (for the agent)"] };
	if (sub === "help" || sub === "--help" || sub === "-h") return { ...base, lines: ["dev-flow command reference (for the agent — you answer in words)"] };
	const lines: string[] = [];
	const agent: string[] = [];
	for (const raw of text.split("\n")) {
		const line = raw.startsWith(NEEDS_OPERATOR) ? raw.replace(new RegExp(`^${NEEDS_OPERATOR}(?: [A-Z][\\w -]*\\?)?\\s*—?\\s*`), "") : raw;
		const s = splitLine(line);
		if (s.user.trim()) lines.push(s.user);
		agent.push(...s.agent);
	}
	const ask = askOf(text, state);
	const ok = !isError || ask !== undefined;
	const view: GateView = { ...base, ok, slug: state?.slug ?? before?.slug, lines: trimBlank(lines), ask, agent };
	if (state || before) {
		view.head = reportHead(sub, view, before, state, text);
		view.facts = state ? reportFacts(state, cfg, facts) : "";
		view.stage = state ? state.stage : ok && before ? "done" : before?.stage;
		view.steps = nextSteps(ask, state, cfg);
	}
	return view;
}

function trimBlank(lines: string[]): string[] {
	const out = [...lines];
	while (out.length && !out[0].trim()) out.shift();
	while (out.length && !out.at(-1)!.trim()) out.pop();
	return out;
}

/** Header glyph: done, refused, or parked on the operator. */
export function viewGlyph(v: GateView): string {
	if (v.ask) return "💬";
	return v.ok ? "✅" : "❌";
}

/** The header line: the report head when the result is about a flow, else `<glyph> <title>`. */
export function viewHeader(v: GateView): string {
	// a header is plain text: the Jira link shows as its key
	if (v.head) return v.head.replace(/\*\*|`/g, "").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
	return `${viewGlyph(v)} ${v.title}${v.ok || v.ask ? "" : " refused"}${v.slug ? ` · ${v.slug}` : ""}`;
}

/** The question line: the checkpoint word, said in chat — never a command. */
export function askLine(ask: string): string {
	const word = /\?$/.test(ask) ? `**${ask}**` : ask;
	return /^(Approve|Verified|Release|Finish)\?$/.test(ask) ? `Your call: ${word} — answer in chat (yes / no with a reason / yolo)` : `Your call: ${word} — answer in chat`;
}

/** Plain markdown of the user view — the /flow command's message and the fallback for hosts with no renderer. */
export function renderPlain(v: GateView): string {
	const out = [v.head ?? `**${viewHeader(v)}**`];
	if (v.head ? v.facts : v.stageLine) out.push((v.head ? v.facts : v.stageLine)!);
	if (v.lines.length) out.push("", ...v.lines);
	if (v.ask) out.push("", askLine(v.ask));
	return out.join("\n");
}

/** The agent's copy: its original text, then the report skeleton the gate built — head and facts to paste,
 *  and Next steps (a checkpoint's options, or what to write when there is no question). One shape for every
 *  report, so the operator always reads which gate ran, where the stage went, and what they can say. */
export function agentText(text: string, v: GateView): string {
	if (!v.head) return text;
	const out = [text, `${AGENT_MARK}report head (paste as is): ${v.head}`];
	// the head carries the issue link; every other message about the flow names it the same way
	const jira = v.head.match(/\[[A-Z][A-Z0-9]*-\d+\]\([^)]+\)/)?.[0];
	if (jira) out.push(`${AGENT_MARK}this flow's Jira issue is ${jira} — name it as that link (never a bare key) in every message to the operator about the flow: reports, questions, progress notes`);
	if (v.facts) out.push(`${AGENT_MARK}report facts (paste as is, under the head): ${v.facts}`);
	out.push(`${AGENT_MARK}then **Done:** — 1-4 bullets, outcomes in plain words`);
	if (v.steps?.length) out.push(`${AGENT_MARK}then **Next steps:** — paste these bullets, your recommended one first in ***bold italic***:`, ...v.steps.map((x) => `${AGENT_MARK}  - ${x}`));
	else if (v.ask) out.push(`${AGENT_MARK}then **Next steps:** — the answers to ${v.ask} as bullets (*verb* → what happens), your pick first in ***bold italic***, then "or say what to do differently"`);
	else if (!v.ok) out.push(`${AGENT_MARK}then **Next steps:** — bullets: the ways to unblock it (*verb* → what happens), your pick first in ***bold italic***`);
	else out.push(`${AGENT_MARK}then **Next steps:** — one bullet: *Continuing* → what you do next (no question; keep going)`);
	return out.join("\n");
}

/** Flags only dev-flow's gates take. A generic CLI flag (`docker compose up -d --no-deps`, `gh pr merge --merge`)
 *  in a report of what the agent ran is not a dev-flow command handed to the operator. */
const GATE_FLAGS = "version=|confirmed|ui|no-ui|patch|docs|yolo|replace|port|no-version|no-fold-check|no-marker-check|no-artifact-check|no-release-create|no-reflect|check-upstream|answers|answers-file|write-file|brief|brief-file|playbook|note";
const ASK_COMMAND_RE = new RegExp(`(?:^|[\\s\`'"(*_])/?flow (?:${FLOW_VERBS})\\b|(?:^|[\\s\`])--(?:${GATE_FLAGS})\\b|\\bflow_stage\\b|(?:^|[\\s\`])/flow\\b`);
/** An imperative addressed to the operator: the verb opens a clause (or follows please/then/just), or a "you can" form. */
const ASK_VERB_RE = /(?:^|[:;,.!?(—–]\s*|\b(?:please|then|just|now|simply|and)\s+)(?:run|type|enter|use|try|send|invoke)\b|\byou (?:can|could|may|should|need to|might)\b|\bplease\b/i;

/** Sentences in an assistant message that hand the operator a dev-flow command to type. */
export function operatorCommandAsks(message: string): string[] {
	const hits: string[] = [];
	// fenced code is command output being shown, not a request
	const prose = message.replace(/```[\s\S]*?```/g, "");
	// a clause is the unit: "`flow verify` holds — you can use the QA agent" names a command and asks something else
	for (const sentence of prose.split(/(?<=[.!?])\s+|\n+|\s[—–]\s|;\s/)) {
		if (!ASK_COMMAND_RE.test(sentence)) continue;
		// a reflection's report row (`F1 | fold | plugin | …`) describes a past session, it asks nothing
		if (/^\s*[FO]\d+\s*\|/.test(sentence)) continue;
		// the verb is read outside inline code (`bun run build` is a command named, not "run" said to the operator),
		// with list bullets and emphasis markers dropped so a bullet's first word still opens its clause
		const words = sentence.replace(/`[^`]*`/g, " ").replace(/^[\s>*_#-]*(?:\d+[.)]\s*)?/, "").replace(/[*_]+/g, "");
		if (ASK_VERB_RE.test(words) && !/\bI('ll| will| am going to| ran|'m running| run)\b/.test(words)) hits.push(sentence.trim());
	}
	return hits;
}

/** The hidden correction the session gets after an answer that asked the operator to type a command. */
export function operatorCommandCorrection(hits: string[]): string {
	return `[dev-flow] Your last message asked the operator to run a dev-flow command (${hits.map((h) => `"${h.slice(0, 120)}"`).join("; ")}). The operator answers in words — you run the flow tool. From now on ask the checkpoint word (Approve? / Verified? / Release? / Finish?) or a plain question, and run the gate yourself once they answer. Do not apologise for this note; just follow it next time.`;
}
