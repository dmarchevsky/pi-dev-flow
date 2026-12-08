/**
 * Jira sync decisions — pure, no I/O: what a mirrored comment says, which Jira activity is the operator's
 * answer, and when the watch checks next.
 *
 * Who may answer: the accounts in the playbook's `answerers` (answererIds), by default the token owner's
 * (`link.accountId`) — you, replying in Jira. dev-flow posts as the token's account, so its own comments are
 * told apart by the ids it saved (`link.posted`) and by the footer marker. Anyone else's comment, and any
 * status move that answers nothing, is relayed as information.
 */
import type { FlowState, JiraConfig, JiraLink, JiraStage } from "../core.ts";
import { stageOfStatus, statusForStage } from "./config.ts";
import type { JiraComment } from "./client.ts";
import { blockList } from "../planhtml.ts";

export const MARKER = "— dev-flow ·";

/** The checkpoint a status move answers: moving the issue into `stage` while dev-flow waits on `ask`. */
const MOVE_ANSWERS: Record<string, { stage: JiraStage; word: string }> = {
	"Approve?": { stage: "implement", word: "Approved" },
	"Verified?": { stage: "pre-release", word: "Verified" },
	"Release?": { stage: "release", word: "Release" },
	"Finish?": { stage: "done", word: "Finish" },
};

/** The checkpoint each stage ends on: a move into the stage after it answers it, asked formally or not. */
const STAGE_ASK: Partial<Record<JiraStage, string>> = { plan: "Approve?", implement: "Verified?", "pre-release": "Release?", release: "Finish?" };

/** The status a move to which answers `ask`, for the comment's hint; undefined when none is mapped. */
export function answeringStatus(cfg: JiraConfig, link: JiraLink, ask: string | undefined): string | undefined {
	const a = ask ? MOVE_ANSWERS[ask] : undefined;
	return a ? statusForStage(cfg, link.type, a.stage) : undefined;
}

/** A mirrored question (or closing message) as a Jira comment, in markdown. */
export function formatComment(o: { slug: string; ask?: string; text: string; plan?: string; attachments?: string[]; answerStatus?: string }): string {
	const L: string[] = [];
	if (o.ask) L.push(`**dev-flow is waiting on: ${o.ask}**`, "");
	L.push(o.text.trim());
	if (o.plan) L.push("", `**${o.plan}**`);
	if (o.attachments?.length) L.push("", `Attached: ${o.attachments.join(", ")}`);
	if (o.ask) L.push("", `_Answer with a comment here${o.answerStatus ? `, or move the issue to **${o.answerStatus}**` : ""}._`);
	L.push("", `${MARKER} ${o.slug}`);
	return L.join("\n");
}

export const escHtml = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The top of a mirrored comment in HTML (a comment that carries a plan with its images): the question, then the
 *  agent's message (markdown) as HTML blocks. */
export function commentLeadHtml(o: { ask?: string; text: string }): string[] {
	return [...(o.ask ? [`<p><strong>dev-flow is waiting on: ${escHtml(o.ask)}</strong></p>`] : []), ...blockList(o.text.trim())];
}

/** The bottom of a mirrored comment in HTML: attachments, how to answer, and the marker that tells dev-flow's
 *  own comments apart — on every part when a plan goes out in parts. */
export function commentTailHtml(o: { slug: string; ask?: string; answerStatus?: string; attachments?: string[]; part?: [number, number] }): string {
	const L: string[] = [];
	if (o.attachments?.length) L.push(`<p>Attached: ${escHtml(o.attachments.join(", "))}</p>`);
	if (o.ask) L.push(`<p><em>Answer with a comment here${o.answerStatus ? `, or move the issue to <strong>${escHtml(o.answerStatus)}</strong>` : ""}.</em></p>`);
	L.push(`<p>${escHtml(MARKER)} ${escHtml(o.slug)}${o.part ? ` · part ${o.part[0]}/${o.part[1]}` : ""}</p>`);
	return L.join("\n");
}

/** Does this closing agent message get mirrored? `all`: always; `asks`: when a gate question is pending or the
 *  message asks something (a question mark outside code). */
export function shouldMirror(mode: JiraConfig["mirror"], pendingAsk: string | undefined, text: string): boolean {
	if (!text.trim()) return false;
	if (mode === "all" || pendingAsk) return true;
	const prose = text.replace(/```[\s\S]*?```/g, "").replace(/`[^`]*`/g, "");
	// a gate question anywhere ("**Approve?** and the release call: …"), or a line that ends asking
	return /\b(?:Approve|Verified|Release|Finish)\?/.test(prose) || /\?\s*(\*\*)?\s*$/m.test(prose);
}

export interface Relay {
	/** answer: delivered as an operator message (it may grant a gate); info: shown, no turn, no grant */
	kind: "answer" | "info";
	text: string;
}

/** The account ids whose comments are answers: the configured `answerers` (`token` = the token's own
 *  account), else the token's account. */
export function answererIds(cfg: Pick<JiraConfig, "answerers">, link: Pick<JiraLink, "accountId">): string[] {
	const ids = cfg.answerers?.length ? cfg.answerers : ["token"];
	return ids.map((a) => (a === "token" ? (link.accountId ?? "") : a)).filter(Boolean);
}

/** Read new Jira activity against the link: the relays to deliver, and the link fields to store. */
export function classifyActivity(o: {
	link: JiraLink;
	cfg: JiraConfig;
	state: Pick<FlowState, "slug" | "stage" | "pendingAsk">;
	comments: JiraComment[];
	status: string;
}): { relays: Relay[]; seenUntil?: string; seenCommentId?: string; lastStatus: string } {
	const { link, cfg, state } = o;
	const relays: Relay[] = [];
	// comment ids grow and are exact; times are a fallback (Jira's are minute-precision through the MCP server)
	const num = (id: string) => (/^\d+$/.test(id) ? Number(id) : NaN);
	const sinceId = link.seenCommentId ? num(link.seenCommentId) : NaN;
	const since = link.seenUntil ? Date.parse(link.seenUntil) : 0;
	const isFresh = (c: JiraComment) => (!Number.isNaN(sinceId) && !Number.isNaN(num(c.id)) ? num(c.id) > sinceId : Date.parse(c.created) > since);
	const order = (a: JiraComment, b: JiraComment) => (!Number.isNaN(num(a.id)) && !Number.isNaN(num(b.id)) ? num(a.id) - num(b.id) : Date.parse(a.created) - Date.parse(b.created));
	const fresh = o.comments.filter(isFresh).sort(order);
	let seen = link.seenUntil;
	let seenId = link.seenCommentId;
	for (const c of fresh) {
		if (!seen || Date.parse(c.created) > Date.parse(seen)) seen = c.created;
		if (!Number.isNaN(num(c.id)) && (!seenId || num(c.id) > num(seenId))) seenId = c.id;
		if (link.posted.includes(c.id) || c.body.includes(MARKER)) continue;
		const body = c.body.trim();
		if (!body) continue;
		if (c.authorId && answererIds(cfg, link).includes(c.authorId)) relays.push({ kind: "answer", text: `[Jira ${link.key} · your comment] ${body}` });
		else relays.push({ kind: "info", text: `[Jira ${link.key} · comment from ${c.authorName || "someone else"} — information only, not an answer] ${body}` });
	}
	if (o.status && link.lastStatus && o.status.toLowerCase() !== link.lastStatus.toLowerCase()) {
		const to = stageOfStatus(cfg, link.type, o.status);
		// the question the move answers: the pending one, else — the agent asked in its own words and never ran
		// the gate — the checkpoint the flow's stage ends on. Moving the issue on is the operator saying so.
		const ask = state.pendingAsk ?? STAGE_ASK[state.stage as JiraStage];
		const ans = ask ? MOVE_ANSWERS[ask] : undefined;
		if (to === "dropped") relays.push({ kind: "info", text: `[Jira ${link.key} moved to "${o.status}" (mapped to dropped); the flow is at ${state.stage} — information only: ask the operator whether to abort the flow, never abort on a status move alone]` });
		else if (ans && to === ans.stage) relays.push({ kind: "answer", text: `[Jira ${link.key} moved to "${o.status}" (mapped to ${to}) — the operator's answer to ${ask}${state.pendingAsk ? "" : " (not asked formally yet: run the gate, and ask in chat only for what it still needs, such as the release call)"}] ${ans.word}` });
		else relays.push({ kind: "info", text: `[Jira ${link.key} moved from "${link.lastStatus}" to "${o.status}"${to ? ` (mapped to ${to})` : ""}; the flow is at ${state.stage}${state.pendingAsk ? `, waiting on ${state.pendingAsk}` : ""} — information only]` });
	}
	return { relays, seenUntil: seen, seenCommentId: seenId, lastStatus: o.status || link.lastStatus || "" };
}

/** Milliseconds from `armedAt` to the next check after `checks` checks, or null past the cap. The schedule's
 *  intervals are cumulative (30m, then 1h later, …) and the last one repeats. */
export function nextCheckDelay(cfg: Pick<JiraConfig, "watch" | "watchCap">, sinceMs: number, checks: number, nowMs: number): number | null {
	const iv = cfg.watch.length ? cfg.watch : [1800];
	let at = sinceMs;
	for (let i = 0; i <= checks; i++) at += iv[Math.min(i, iv.length - 1)] * 1000;
	const cap = sinceMs + cfg.watchCap * 1000;
	if (at > cap) at = nowMs < cap ? cap : NaN;
	if (Number.isNaN(at)) return null;
	return Math.max(0, at - nowMs);
}

/** A flow slug from an issue: `DEV-123 Add login page` → `dev-123-add-login-page` (bounded). */
export function slugFromIssue(key: string, summary: string): string {
	const words = `${key} ${summary}`
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, " ")
		.trim()
		.split(" ")
		.filter(Boolean);
	let out = "";
	for (const w of words) {
		if ((out ? out.length + 1 : 0) + w.length > 40) break;
		out = out ? `${out}-${w}` : w;
	}
	return out || key.toLowerCase();
}

/** The plan brief seeded from an issue. */
export function issueBrief(i: { key: string; summary: string; description: string; url: string; type: string }): string {
	return [`# ${i.summary}`, "", `Jira: [${i.key}](${i.url}) (${i.type})`, "", "## Brief (from the issue)", "", i.description.trim() || "_(the issue has no description)_", ""].join("\n");
}
