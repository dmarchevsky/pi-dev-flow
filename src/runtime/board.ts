/** dev-flow runtime — `/flow board`: what pi-web's right-panel card shows (pi-web ADR 0008, a command's card).
 *
 *  The board is the session's own: it shows the flow this session is bound to, nothing from other sessions.
 *  The card runs in a sandboxed frame with no network, so everything it draws arrives here as JSON: that
 *  flow's stage, its plan rendered by the same `blockList` the Jira comment uses, its images inlined as data:
 *  URLs read at render time (never written to the session file), and the checklist of the question it waits
 *  on. A click comes back as a message; `boardAnswer` turns it into the operator's chat words,
 *  sent as a real user message so the grant check (gh#190) counts it as the operator's. */
import { readFileSync, realpathSync, statSync } from "node:fs";
import path from "node:path";
import type { FlowState } from "../core.ts";
import { blockList, inline } from "../planhtml.ts";
import { askLine, stageLine } from "../present.ts";
import { loadProject } from "../projectmd.ts";
import { boundFeature, dfDir, featDir } from "./base.ts";
import { checklistFor } from "./jira.ts";
import { readPlan } from "./plandoc.ts";

/** Image bytes one render may inline, all images together; past it an image shows as its name. */
export const BOARD_IMAGE_BUDGET = 2 * 1024 * 1024;

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".svg": "image/svg+xml" };

/** The answers a gate question takes in chat (askLine's wording). */
const GATE_ASKS = /^(Approve|Verified|Release|Finish)\?$/;

export interface BoardFlow {
	slug: string;
	stage: FlowState["stage"];
	/** the stage line as HTML (its markdown through `inline`) */
	line: string;
}

export interface BoardProps {
	v: 1;
	/** the flow this session is bound to; none → the card says how to bind one */
	flow?: BoardFlow;
	/** the question that flow waits on, and the answers the card offers for it */
	ask?: string;
	askLine?: string;
	answers: ("yes" | "no" | "yolo")[];
	/** the plan as HTML blocks, images inline */
	plan?: { title: string | null; html: string; draft: boolean; skipped: string[] };
	/** the checklist the question carries, as HTML */
	checklist?: string;
}

/** What the card sends back. */
export type BoardMessage = { type: "answer"; slug: string; ask: string; answer: "yes" | "no" | "yolo"; text?: string };

/** A local image as a data: URL, or null: only image files inside the feature folder or the repo, and only
 *  while the render's budget holds. plan.md is written by the agent, so its paths are not trusted. */
function dataUrl(abs: string, inside: string[], budget: { left: number }): string | null {
	const mime = MIME[path.extname(abs).toLowerCase()];
	if (!mime) return null;
	let real: string;
	try {
		real = realpathSync(abs);
		if (!statSync(real).isFile()) return null;
	} catch {
		return null;
	}
	if (!inside.some((d) => real.startsWith(d + path.sep))) return null;
	const size = statSync(real).size;
	if (size > budget.left) return null;
	budget.left -= size;
	return `data:${mime};base64,${readFileSync(real).toString("base64")}`;
}

function realOr(p: string): string {
	try {
		return realpathSync(p);
	} catch {
		return p;
	}
}

/** The card's props: the session's bound flow, read from disk — nothing is bound, claimed or written. */
export function boardProps(root: string, sessionKey: string): BoardProps {
	const st = boundFeature(root, sessionKey);
	if (!st) return { v: 1, answers: [] };
	const cfg = loadProject(dfDir(root)).cfg;
	let planState: "missing" | "draft" | "written" = "missing";
	try {
		const p = readPlan(root, st);
		planState = !p.exists ? "missing" : p.draft ? "draft" : "written";
	} catch {
		/* an unreadable plan reads as missing */
	}
	const out: BoardProps = { v: 1, flow: { slug: st.slug, stage: st.stage, line: inline(stageLine(st, cfg, { plan: planState })) }, answers: [] };
	if (st.pendingAsk) {
		out.ask = st.pendingAsk;
		out.askLine = inline(askLine(st.pendingAsk));
		out.answers = GATE_ASKS.test(st.pendingAsk) ? ["yes", "no", "yolo"] : ["yes", "no"];
	}
	try {
		const p = readPlan(root, st);
		if (p.exists) {
			const planDir = path.join(featDir(root, st.slug), "plan");
			const inside = [realOr(featDir(root, st.slug)), realOr(root)];
			const budget = { left: BOARD_IMAGE_BUDGET };
			// blockList may ask for one image more than once: each is read, counted and named once
			const seen = new Map<string, string | null>();
			const html = blockList(p.md, {
				img: (src) => {
					if (/^[a-z][\w+.-]*:/i.test(src)) return null; // a remote URL stays as written: the card's CSP blocks it
					const abs = path.resolve(planDir, src);
					if (!seen.has(abs)) seen.set(abs, dataUrl(abs, inside, budget));
					const url = seen.get(abs);
					return url ? { url } : null;
				},
			}).join("\n");
			const skipped = [...seen].filter(([, url]) => !url).map(([abs]) => path.basename(abs));
			out.plan = { title: p.title, html, draft: p.draft, skipped };
		}
	} catch {
		/* no plan to show */
	}
	const list = checklistFor(root, st).trim();
	if (list) out.checklist = blockList(list).join("\n");
	return out;
}

/** The chat words a card's answer stands for, or null when it no longer matches what this session's flow waits
 *  on (the question moved on, or the session was bound to another flow, while the card showed the old one).
 *  "no" carries the operator's reason. */
export function boardAnswer(root: string, sessionKey: string, m: BoardMessage): string | null {
	const st = boundFeature(root, sessionKey);
	if (st?.slug !== m.slug) return null;
	if (!st?.pendingAsk || st.pendingAsk !== m.ask) return null;
	const head = `${m.ask} — ${m.slug}:`;
	if (m.answer === "yes") return `${head} yes`;
	if (m.answer === "yolo") return GATE_ASKS.test(m.ask) ? `${head} yolo` : null;
	if (m.answer === "no") {
		const why = String(m.text ?? "").trim();
		return why ? `${head} no — ${why}` : null;
	}
	return null;
}

/** A message from the card, checked: the frame is sandboxed, but its JSON is still input. */
export function parseBoardMessage(raw: unknown): BoardMessage | null {
	if (!raw || typeof raw !== "object") return null;
	const m = raw as Record<string, unknown>;
	if (m.type === "answer" && typeof m.slug === "string" && typeof m.ask === "string" && (m.answer === "yes" || m.answer === "no" || m.answer === "yolo"))
		return { type: "answer", slug: m.slug, ask: m.ask, answer: m.answer, text: typeof m.text === "string" ? m.text.slice(0, 4000) : undefined };
	return null;
}

/** The board as text lines: the CLI's view, and pi-web's when the card does not start. */
export function boardLines(p: BoardProps): string[] {
	if (!p.flow) return ["dev-flow board — no flow is bound to this session (flow start <slug>, or flow use <slug>)", "", "Esc closes"];
	const plain = (h: string) => h.replace(/<[^>]+>/g, "").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
	const out = ["dev-flow board", "", plain(p.flow.line)];
	if (p.askLine) out.push("", plain(p.askLine));
	out.push("", "Esc closes");
	return out;
}
