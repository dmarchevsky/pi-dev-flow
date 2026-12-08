/**
 * The ` ```flow-jira ` block under `## global` in project.md — the opt-in Jira sync. No block: off.
 *
 *   site = acme.atlassian.net
 *   cloudId = 1234-…               (filled by `flow jira init`)
 *   project = DEV
 *   issueTypes = Story, Bug
 *   status.Story.plan = To Do
 *   status.Story.implement = In Progress
 *   status.Story.pre-release = In Review
 *   status.Story.release = Ready for Release
 *   status.Story.done = Done
 *   mirror = asks                  asks (default) | all — which of the agent's closing messages become comments
 *   watch = 30m, 1h, 2h, 4h        reply-check intervals after a question; the last repeats
 *   watchCap = 72h                 stop watching this long after the question
 *   answerers = 557058:…, token    whose comments answer dev-flow (account ids; token = the token's own account,
 *                                  the default) — set it when dev-flow posts as a bot account and you answer as yourself
 *   probe = 1m                     while a question waits, look this often whether the issue changed (one
 *                                  small call); a change runs the full check. off = the schedule only
 *
 * A status value may name several statuses (`To Do, Backlog`): any of them means that stage; the first is
 * the one dev-flow moves the issue to. Pure module.
 */
import type { JiraConfig, JiraStage } from "../core.ts";

export const JIRA_STAGES: readonly JiraStage[] = ["plan", "implement", "pre-release", "release", "done", "dropped"];

/** A cancel-like status name ("Won't Do", "Cancelled", "Dropped", …): suggested for `dropped`, where an aborted
 *  flow's issue goes — never `done`, which says the work shipped. */
export const CANCELLED = /won.?t|cancel|reject|declin|abandon|obsolete|dropped|not (?:done|doing|needed)/i;
export const DEFAULT_WATCH = [30 * 60, 60 * 60, 2 * 3600, 4 * 3600];
export const DEFAULT_WATCH_CAP = 72 * 3600;
export const DEFAULT_PROBE = 60;
/** The shortest probe interval accepted: a faster one would only spend the token's rate limit. */
export const MIN_PROBE = 15;

/** Seconds between probes for `cfg` (0 = off). */
export const probeSecs = (cfg: Pick<JiraConfig, "probe">) => cfg.probe ?? DEFAULT_PROBE;

/** `30m` / `1h` / `2d` / `90s` / `45` (seconds) → seconds; undefined for junk. */
export function parseDuration(raw: string): number | undefined {
	const m = raw.trim().match(/^(\d+(?:\.\d+)?)\s*(s|m|h|d)?$/i);
	if (!m) return undefined;
	const mult = { s: 1, m: 60, h: 3600, d: 86400 }[(m[2] ?? "s").toLowerCase() as "s" | "m" | "h" | "d"];
	return Math.round(Number(m[1]) * mult);
}

export const fmtDuration = (s: number) => (s % 86400 === 0 ? `${s / 86400}d` : s % 3600 === 0 ? `${s / 3600}h` : s % 60 === 0 ? `${s / 60}m` : `${s}s`);

const list = (v: string) =>
	v
		.split(",")
		.map((x) => x.trim())
		.filter(Boolean);

/** Parse the block's lines (`where` gives each line's location for messages). */
export function parseJiraBlock(entries: { line: string; where: string }[]): { cfg?: JiraConfig; hard: string[]; warn: string[] } {
	const hard: string[] = [];
	const warn: string[] = [];
	const cfg: JiraConfig = { site: "", project: "", issueTypes: [], status: {}, mirror: "asks", watch: [...DEFAULT_WATCH], watchCap: DEFAULT_WATCH_CAP };
	for (const { line, where } of entries) {
		const t = line.trim();
		if (!t || t.startsWith("#")) continue;
		const m = t.match(/^([A-Za-z][\w.\- ]*?)\s*=\s*(.*)$/);
		if (!m) {
			hard.push(`${where}: expected \`key = value\` inside flow-jira block`);
			continue;
		}
		const [, key, value] = m;
		const st = key.match(/^status\.(.+)\.([a-z-]+)$/);
		if (st) {
			const [, type, stage] = st;
			if (!JIRA_STAGES.includes(stage as JiraStage)) {
				warn.push(`${where}: flow-jira ${key} — unknown stage "${stage}" (expected ${JIRA_STAGES.join(", ")}) — ignored`);
				continue;
			}
			const names = list(value);
			if (names.length) (cfg.status[type] ??= {})[stage as JiraStage] = names;
			continue;
		}
		switch (key) {
			case "site":
				cfg.site = value.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "");
				break;
			case "cloudId":
				if (value.trim()) cfg.cloudId = value.trim();
				break;
			case "project":
				cfg.project = value.trim();
				break;
			case "issueTypes":
				cfg.issueTypes = list(value);
				break;
			case "mirror":
				if (/^(asks|all)$/.test(value.trim())) cfg.mirror = value.trim() as "asks" | "all";
				else warn.push(`${where}: flow-jira mirror = "${value}" — expected asks or all, keeping asks`);
				break;
			case "watch": {
				const secs = list(value).map(parseDuration);
				if (!secs.length || secs.some((s) => !s)) warn.push(`${where}: flow-jira watch = "${value}" — expected durations like 30m, 1h — keeping ${DEFAULT_WATCH.map(fmtDuration).join(", ")}`);
				else cfg.watch = secs as number[];
				break;
			}
			case "watchCap": {
				const s = parseDuration(value);
				if (s === undefined) warn.push(`${where}: flow-jira watchCap = "${value}" — expected a duration like 72h — keeping 72h`);
				else cfg.watchCap = s;
				break;
			}
			case "answerers": {
				const ids = list(value);
				const bad = ids.filter((x) => x !== "token" && !/^[\w:-]{6,}$/.test(x));
				if (!ids.length || bad.length) warn.push(`${where}: flow-jira answerers = "${value}" — expected Jira account ids or token — keeping the token's account`);
				else cfg.answerers = ids;
				break;
			}
			case "probe": {
				const v = value.trim().toLowerCase();
				const s = /^(off|no|none|0)$/.test(v) ? 0 : parseDuration(v);
				if (s === undefined) warn.push(`${where}: flow-jira probe = "${value}" — expected a duration like 1m, or off — keeping 1m`);
				else if (s && s < MIN_PROBE) {
					warn.push(`${where}: flow-jira probe = "${value}" is below ${MIN_PROBE}s — using ${MIN_PROBE}s`);
					cfg.probe = MIN_PROBE;
				} else cfg.probe = s;
				break;
			}
			default:
				warn.push(`${where}: unknown flow-jira key "${key}" — ignored`);
		}
	}
	if (!entries.some((e) => e.line.trim() && !e.line.trim().startsWith("#"))) return { hard, warn };
	if (!cfg.site) hard.push("flow-jira: `site` is required (e.g. site = acme.atlassian.net)");
	if (!cfg.project) hard.push("flow-jira: `project` is required (the Jira project key)");
	if (!cfg.issueTypes.length) hard.push("flow-jira: `issueTypes` is required (the issue types a flow may start from)");
	for (const t of cfg.issueTypes) if (!cfg.status[t]) warn.push(`flow-jira: issue type "${t}" has no status.${t}.<stage> lines — its issues can be linked but no status moves sync`);
	for (const t of Object.keys(cfg.status)) if (!cfg.issueTypes.includes(t)) warn.push(`flow-jira: status.${t}.* names an issue type not in issueTypes — ignored`);
	return { cfg, hard, warn };
}

/** The block body for `cfg` (no fences). */
export function renderJiraBlock(cfg: JiraConfig): string[] {
	const L = [`site = ${cfg.site}`];
	if (cfg.cloudId) L.push(`cloudId = ${cfg.cloudId}`);
	L.push(`project = ${cfg.project}`, `issueTypes = ${cfg.issueTypes.join(", ")}`);
	for (const t of cfg.issueTypes) for (const s of JIRA_STAGES) if (cfg.status[t]?.[s]?.length) L.push(`status.${t}.${s} = ${cfg.status[t][s]!.join(", ")}`);
	if (cfg.mirror !== "asks") L.push(`mirror = ${cfg.mirror}`);
	if (cfg.watch.join() !== DEFAULT_WATCH.join()) L.push(`watch = ${cfg.watch.map(fmtDuration).join(", ")}`);
	if (cfg.watchCap !== DEFAULT_WATCH_CAP) L.push(`watchCap = ${fmtDuration(cfg.watchCap)}`);
	if (cfg.answerers?.length) L.push(`answerers = ${cfg.answerers.join(", ")}`);
	if (cfg.probe !== undefined && cfg.probe !== DEFAULT_PROBE) L.push(`probe = ${cfg.probe ? fmtDuration(cfg.probe) : "off"}`);
	return L;
}

/** Insert or replace the ` ```flow-jira ` block under ## global (creating the section when missing). */
export function setJiraBlock(text: string, cfg: JiraConfig): string {
	const body = ["```flow-jira", ...renderJiraBlock(cfg), "```"];
	const lines = text.split("\n");
	const open = lines.findIndex((l) => l.trim() === "```flow-jira");
	if (open !== -1) {
		let close = lines.length - 1;
		for (let j = open + 1; j < lines.length; j++)
			if (lines[j].trim() === "```") {
				close = j;
				break;
			}
		lines.splice(open, close - open + 1, ...body);
		return lines.join("\n");
	}
	const head = lines.findIndex((l) => /^##\s+global\s*$/i.test(l));
	if (head === -1) return `## global\n\n${body.join("\n")}\n\n${text}`;
	let end = lines.length;
	for (let i = head + 1; i < lines.length; i++)
		if (/^##\s/.test(lines[i])) {
			end = i;
			break;
		}
	while (end > head + 1 && lines[end - 1].trim() === "") end--;
	lines.splice(end, 0, "", ...body);
	return lines.join("\n");
}

/** The stage a status name maps to for an issue type, or undefined. */
export function stageOfStatus(cfg: JiraConfig, type: string, status: string): JiraStage | undefined {
	const m = cfg.status[type];
	if (!m) return undefined;
	const s = status.trim().toLowerCase();
	return JIRA_STAGES.find((st) => m[st]?.some((n) => n.toLowerCase() === s));
}

/** The status dev-flow moves an issue to when its flow enters `stage` (the first listed), or undefined. */
export const statusForStage = (cfg: JiraConfig, type: string, stage: JiraStage) => cfg.status[type]?.[stage]?.[0];

export interface StatusInfo {
	name: string;
	category?: string; // Jira status category key: new | indeterminate | done (or the display name)
}

/** Suggest a stage for each workflow status, from its category and name. Unmatched statuses are left out. */
export function suggestMapping(statuses: StatusInfo[]): Partial<Record<JiraStage, string[]>> {
	const out: Partial<Record<JiraStage, string[]>> = {};
	const put = (st: JiraStage, n: string) => (out[st] ??= []).push(n);
	for (const { name, category } of statuses) {
		const n = name.toLowerCase();
		const cat = (category ?? "").toLowerCase();
		// names first — a workflow's own words beat its categories ("Plan" is in progress by category); a cancel
		// status is done by category, so it is read before anything done-like
		if (CANCELLED.test(n)) put("dropped", name);
		else if (/review|qa|test|verif|accept/.test(n)) put("pre-release", name);
		else if (/ready.*(release|deploy|ship)|releas|deploy|staging/.test(n)) put("release", name);
		else if (/done|closed|resolved|complete/.test(n)) put("done", name);
		else if (/^plan|planning|design|spec|refine|to ?do|backlog|selected|^open$|^new$/.test(n)) put("plan", name);
		else if (/progress|develop|doing|implement|build|coding/.test(n)) put("implement", name);
		else if (cat === "done") put("done", name);
		else if (cat === "indeterminate" || cat === "in progress") put("implement", name);
		else if (cat === "new" || cat === "to do") put("plan", name);
	}
	// put the most likely "move here" status first: in-progress over in-dev variants, to do over backlog
	const rank = (st: JiraStage, n: string) => {
		const l = n.toLowerCase();
		if (st === "plan") return /^plan/.test(l) ? 0 : /to ?do|selected/.test(l) ? 1 : /backlog/.test(l) ? 3 : 2;
		if (st === "implement") return /in progress/.test(l) ? 0 : 1;
		if (st === "done") return /^done$/.test(l) ? 0 : 1;
		return 0;
	};
	for (const st of JIRA_STAGES) out[st]?.sort((a, b) => rank(st, a) - rank(st, b));
	return out;
}
