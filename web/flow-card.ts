// dev-flow's card for a `flow` tool call in pi-web (pi-web ADR 0008). It runs in a sandboxed frame with no
// network, as one self-contained module: no imports, so the shapes it reads are copied here. Erasable
// TypeScript only, and nothing newer than old Safari (16.2) parses. Display only: the flow tool never waits on
// a dialog (#181) — the operator answers in chat, or on the /flow board card.

/** The operator's view of a gate result (src/present.ts GateView). */
type GateView = { ok: boolean; title: string; slug?: string; stageLine?: string; head?: string; facts?: string; stage?: string; steps?: string[]; lines: string[]; ask?: string; agent: string[] };
type Card = {
	el: HTMLElement;
	tool: { toolCallId: string; name: string; args?: { args?: unknown }; status: "running" | "done" | "error"; result?: { content?: unknown; details?: unknown } };
};

const STAGES = ["plan", "implement", "pre-release", "release", "done"];
const FOLD = 12;

const CSS = `
.fc { display: flex; flex-direction: column; gap: 8px; padding: 10px 12px; font-size: 13px; line-height: 1.45; color: var(--text); }
.fc-head { display: flex; align-items: center; gap: 8px; font-weight: 600; }
.fc-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; background: var(--text-muted); }
.fc-dot.ok { background: var(--success, #36b37e); } .fc-dot.err { background: var(--error, #ff5630); } .fc-dot.ask { background: var(--warning, #ffab00); }
.fc-steps { display: flex; gap: 4px; flex-wrap: wrap; }
.fc-step { font-size: 11px; padding: 2px 8px; border-radius: 999px; border: 1px solid var(--border); color: var(--text-muted); }
.fc-step.past { color: var(--text); }
.fc-step.now { border-color: var(--accent); color: var(--accent); font-weight: 600; }
.fc-line { color: var(--text-muted); font-size: 12px; }
.fc-lines { margin: 0; padding-left: 18px; }
.fc-lines li { margin: 1px 0; }
.fc-more { font: inherit; font-size: 12px; background: none; border: none; padding: 0; color: var(--accent); cursor: pointer; align-self: flex-start; }
.fc-ask { padding: 6px 10px; border-radius: 6px; border: 1px solid var(--warning, var(--accent)); background: var(--bg-panel); }
.fc code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; padding: 0 3px; border-radius: 3px; background: var(--bg-panel); }
`;

function esc(s: string): string {
	return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** The little markdown gate lines carry: `code` and **bold** — bold may wrap code, so code spans are held out
 *  as placeholders while the bold is matched. */
function md(s: string): string {
	const held: string[] = [];
	const t = esc(s.replace(/`([^`]*)`/g, (_m, c: string) => `\u0000${held.push(c) - 1}\u0000`)).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>");
	return t.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => `<code>${esc(held[Number(i)])}</code>`);
}

function textOf(content: unknown): string {
	if (!Array.isArray(content)) return "";
	return content.map((c) => (c && typeof c === "object" && (c as { type?: string }).type === "text" ? String((c as { text?: string }).text ?? "") : "")).join("\n");
}

function askLine(ask: string): string {
	const word = /\?$/.test(ask) ? `**${ask}**` : ask;
	return /^(Approve|Verified|Release|Finish)\?$/.test(ask) ? `Your call: ${word} — answer in chat (yes / no with a reason / yolo), or on /flow board` : `Your call: ${word} — answer in chat`;
}

export default function flowCard(card: Card) {
	const style = document.createElement("style");
	style.textContent = CSS;
	document.head.appendChild(style);
	const root = document.createElement("div");
	root.className = "fc";
	card.el.appendChild(root);
	let open = false;

	const draw = (c: Card) => {
		const view = (c.tool.result?.details as { view?: GateView } | undefined)?.view;
		const args = Array.isArray(c.tool.args?.args) ? (c.tool.args!.args as unknown[]).map(String).join(" ") : "";
		if (!view) {
			// running, or a result without a view (a refused argument shape): the call, then the raw text
			const text = textOf(c.tool.result?.content);
			root.innerHTML = `<div class="fc-head"><span class="fc-dot${c.tool.status === "error" ? " err" : ""}"></span><span>flow ${esc(args)}</span></div>${text ? `<div class="fc-line">${md(text.split("\n").slice(0, FOLD).join("\n")).replace(/\n/g, "<br>")}</div>` : c.tool.status === "running" ? `<div class="fc-line">running…</div>` : ""}`;
			return;
		}
		// the stage the gate left the flow at, as the view says it (older results: read off the stage line)
		const now = view.stage ?? (view.stageLine ? STAGES.filter((s) => new RegExp(`\\s${s.replace("-", "\\-")}\\s·`).test(view.stageLine!)).pop() : undefined);
		const at = now ? STAGES.indexOf(now) : -1;
		const steps = at < 0 ? "" : `<div class="fc-steps">${STAGES.map((s, i) => `<span class="fc-step${i < at ? " past" : i === at ? " now" : ""}">${s}</span>`).join("")}</div>`;
		const dot = view.ask ? "ask" : view.ok ? "ok" : "err";
		const shown = open ? view.lines : view.lines.slice(0, FOLD);
		root.innerHTML = [
			// the report head (outcome · event · slug — stage move) when the result is about a flow
			`<div class="fc-head"><span class="fc-dot ${dot}"></span><span>${view.head ? md(view.head) : `${esc(view.title)}${view.slug ? ` · <code>${esc(view.slug)}</code>` : ""}`}</span></div>`,
			steps,
			view.head ? (view.facts ? `<div class="fc-line">${md(view.facts)}</div>` : "") : view.stageLine ? `<div class="fc-line">${md(view.stageLine)}</div>` : "",
			shown.length ? `<ul class="fc-lines">${shown.map((l) => `<li>${md(l.replace(/^\s*[-*]\s+/, ""))}</li>`).join("")}</ul>` : "",
			view.lines.length > FOLD ? `<button type="button" class="fc-more">${open ? "Show less" : `${view.lines.length - FOLD} more line(s)`}</button>` : "",
			view.ask ? `<div class="fc-ask">${md(askLine(view.ask))}</div>` : "",
		].join("");
		const more = root.querySelector(".fc-more");
		if (more)
			more.addEventListener("click", () => {
				open = !open;
				draw(c);
			});
	};

	draw(card);
	return {
		update(next: Card) {
			card = next;
			draw(next);
		},
		dispose() {
			root.remove();
			style.remove();
		},
	};
}
