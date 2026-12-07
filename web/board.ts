// dev-flow's /flow board in pi-web (pi-web ADR 0008, a command's card), drawn in a right-panel tab. It runs in
// a sandboxed frame with no network, as one self-contained module: no imports, so the props' shape is copied
// here from src/runtime/board.ts. Erasable TypeScript only, and nothing newer than old Safari (16.2) parses.
// The plan and checklist HTML come from dev-flow's own renderer (src/planhtml.ts, which escapes the text), and
// images arrive as data: URLs. A click is sent back; the extension turns an answer into the operator's message.

type Flow = { slug: string; stage: string; line: string; ask?: string; bound: boolean };
type Props = {
	v: 1;
	flows: Flow[];
	slug?: string;
	ask?: string;
	askLine?: string;
	answers: string[];
	plan?: { title: string | null; html: string; draft: boolean; skipped: string[] };
	checklist?: string;
};
type Card = { el: HTMLElement; props: Props | undefined; send(message: unknown): boolean; cancel(): boolean };

const CSS = `
.b { display: flex; flex-direction: column; gap: 12px; padding: 12px; font-size: 13px; line-height: 1.5; color: var(--text); }
.b-top { display: flex; align-items: center; justify-content: space-between; gap: 8px; }
.b-title { margin: 0; font-size: 15px; font-weight: 600; }
.b-flows { display: flex; flex-direction: column; gap: 4px; }
.b-flow { text-align: left; font: inherit; font-size: 12px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--border); background: none; color: var(--text-muted); cursor: pointer; }
.b-flow:hover { background: var(--bg-hover); }
.b-flow.on { border-color: var(--accent); color: var(--text); }
.b-ask { display: flex; flex-direction: column; gap: 8px; padding: 10px; border-radius: 8px; border: 1px solid var(--warning, var(--accent)); background: var(--bg-panel); }
.b-row { display: flex; gap: 8px; flex-wrap: wrap; }
.b-btn { font: inherit; font-size: 12px; padding: 4px 14px; border-radius: 6px; border: 1px solid var(--border); background: none; color: var(--text); cursor: pointer; }
.b-btn:hover:not(:disabled) { background: var(--bg-hover); }
.b-btn.yes { border-color: var(--accent); color: var(--accent); font-weight: 600; }
.b-btn:disabled { opacity: 0.5; cursor: default; }
.b-why { font: inherit; font-size: 12px; width: 100%; box-sizing: border-box; min-height: 56px; padding: 6px 8px; border-radius: 6px; border: 1px solid var(--border); background: var(--bg); color: var(--text); resize: vertical; }
.b-sent { color: var(--text-muted); font-size: 12px; }
.b-sec { margin: 4px 0 0; font-size: 13px; font-weight: 600; }
.b-doc { border-top: 1px solid var(--border); padding-top: 8px; overflow-wrap: anywhere; }
.b-doc h1, .b-doc h2, .b-doc h3 { font-size: 14px; margin: 14px 0 6px; }
.b-doc img { max-width: 100%; height: auto; border-radius: 6px; border: 1px solid var(--border); }
.b-doc figure { margin: 8px 0; }
.b-doc pre { overflow-x: auto; padding: 8px; border-radius: 6px; background: var(--bg-panel); }
.b-doc code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; }
.b-doc table { border-collapse: collapse; } .b-doc td, .b-doc th { border: 1px solid var(--border); padding: 3px 6px; }
.b-muted { color: var(--text-muted); font-size: 12px; }
.b code { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; }
`;

function el(tag: string, cls?: string, text?: string): HTMLElement {
	const e = document.createElement(tag);
	if (cls) e.className = cls;
	if (text !== undefined) e.textContent = text;
	return e;
}

function btn(label: string, cls: string, onClick: () => void): HTMLButtonElement {
	const b = el("button", `b-btn ${cls}`, label) as HTMLButtonElement;
	b.type = "button";
	b.addEventListener("click", onClick);
	return b;
}

export default function boardCard(card: Card) {
	const style = document.createElement("style");
	style.textContent = CSS;
	document.head.appendChild(style);
	const root = el("div", "b");
	card.el.appendChild(root);
	/** the question an answer was just sent for: the buttons stay off until the props show it moved on */
	let sent: string | null = null;
	let why = "";

	const draw = (p: Props | undefined) => {
		root.textContent = "";
		const top = el("div", "b-top");
		top.append(el("h1", "b-title", "dev-flow"), btn("Close", "", () => card.cancel()));
		root.appendChild(top);
		if (!p || !p.flows.length) {
			root.appendChild(el("div", "b-muted", "No open flows."));
			return;
		}
		const key = p.slug && p.ask ? `${p.slug}\u0000${p.ask}` : null;
		if (sent && sent !== key) sent = null;

		const flows = el("div", "b-flows");
		for (const f of p.flows) {
			const b = el("button", `b-flow${f.slug === p.slug ? " on" : ""}`) as HTMLButtonElement;
			b.type = "button";
			if (f.slug === p.slug) b.innerHTML = f.line; // dev-flow's inline renderer: escaped text, code and bold
			else {
				b.append(`${f.stage} · `, el("code", "", f.slug));
				if (f.ask) b.append(" · ", el("strong", "", `waiting on you: ${f.ask}`));
			}
			b.addEventListener("click", () => card.send({ type: "select", slug: f.slug }));
			flows.appendChild(b);
		}
		root.appendChild(flows);

		if (p.ask && p.slug) {
			const box = el("div", "b-ask");
			const line = el("div");
			line.innerHTML = p.askLine ?? p.ask;
			box.appendChild(line);
			if (sent === key) box.appendChild(el("div", "b-sent", "Sent — the agent picks it up from the chat."));
			else {
				const slug = p.slug;
				const ask = p.ask;
				const answer = (a: string, text?: string) => {
					if (card.send({ type: "answer", slug, ask, answer: a, text })) {
						sent = key;
						why = "";
						draw(p);
					}
				};
				const reason = el("textarea", "b-why") as HTMLTextAreaElement;
				reason.placeholder = "No — what should change?";
				reason.value = why;
				const row = el("div", "b-row");
				if (p.answers.indexOf("yes") >= 0) row.appendChild(btn("Yes", "yes", () => answer("yes")));
				const no = btn("No, with this reason", "", () => answer("no", reason.value));
				no.disabled = !why.trim();
				reason.addEventListener("input", () => {
					why = reason.value;
					no.disabled = !why.trim();
				});
				if (p.answers.indexOf("no") >= 0) row.appendChild(no);
				if (p.answers.indexOf("yolo") >= 0) row.appendChild(btn("Yolo", "", () => answer("yolo")));
				if (p.answers.indexOf("no") >= 0) box.appendChild(reason);
				box.appendChild(row);
			}
			root.appendChild(box);
		}

		if (p.checklist) {
			root.appendChild(el("h2", "b-sec", "Checklist"));
			const c = el("div", "b-doc");
			c.innerHTML = p.checklist;
			root.appendChild(c);
		}
		if (p.plan) {
			root.appendChild(el("h2", "b-sec", p.plan.draft ? "Plan (draft)" : "Plan"));
			if (p.plan.skipped.length) root.appendChild(el("div", "b-muted", `Not shown here: ${p.plan.skipped.join(", ")}`));
			const doc = el("div", "b-doc");
			doc.innerHTML = p.plan.html;
			root.appendChild(doc);
		}
	};

	draw(card.props);
	return {
		update(next: Card) {
			// keep the reason being typed: a redraw from a turn ending must not wipe it
			const scroll = document.scrollingElement ? document.scrollingElement.scrollTop : 0;
			const typing = document.activeElement instanceof HTMLTextAreaElement;
			card = next;
			draw(next.props);
			if (document.scrollingElement) document.scrollingElement.scrollTop = scroll;
			const box = typing ? root.querySelector("textarea") : null;
			if (box) {
				box.focus();
				box.setSelectionRange(box.value.length, box.value.length);
			}
		},
		dispose() {
			root.remove();
			style.remove();
		},
	};
}
