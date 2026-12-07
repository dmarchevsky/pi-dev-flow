/** plan.md (or any agent message) as a Jira comment body in HTML — the shapes the Atlassian MCP server converts
 *  to Jira's document format (`contentFormat: "html"`), so the plan reads on the issue itself with its mockups
 *  shown in place. Pure, no I/O.
 *
 *  A small CommonMark subset, enough for a plan: headings, paragraphs, fenced code, lists (nested, task boxes),
 *  pipe tables, block quotes, rules, and inline code, emphasis, links and images. Raw HTML is shown as text.
 *  Local images go through `img`: the caller uploads them and answers with a media id, so they render inline. */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** What an image in the markdown becomes: an uploaded file (media id + collection), or an external URL. */
export type ImgRef = { id: string; collection: string; caption?: string } | { url: string };
/** Resolve an image reference (`src` as written, `alt`); null → it is shown as text. */
export type ImgResolver = (src: string, alt: string) => ImgRef | null;

export interface RenderOpts {
	img?: ImgResolver;
}

const FENCE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;
const IMAGE = /!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?(?:\s+"[^)]*")?\s*\)/g;
/** a paragraph that is nothing but images: each becomes a block image */
const ONLY_IMAGES = /^(?:\s*!\[[^\]]*\]\(\s*<?[^\s)>]+>?(?:\s+"[^)]*")?\s*\)\s*)+$/;

const unref = (src: string) => {
	try {
		return decodeURI(src);
	} catch {
		return src;
	}
};

/** An image as a block (`figure`), or null when it does not resolve. */
function figure(src: string, alt: string, o: RenderOpts): string | null {
	const r = o.img?.(unref(src), alt) ?? (/^https?:\/\//i.test(src) ? { url: src } : null);
	if (!r) return null;
	if ("url" in r) return `<p><img src="${esc(r.url)}" alt="${esc(alt)}"></p>`;
	const cap = [alt, r.caption].filter(Boolean).join(" — ");
	return `<figure data-type="media-single" data-layout="center" data-width="60" data-width-type="percentage"><div data-type="media" data-media-type="file" data-id="${esc(r.id)}" data-collection="${esc(r.collection)}" data-alt="${esc(alt || src)}"></div>${cap ? `<figcaption>${esc(cap)}</figcaption>` : ""}</figure>`;
}

function emphasis(s: string): string {
	s = s.replace(/(\*\*\*|___)(?=\S)([\s\S]*?\S)\1/g, "<strong><em>$2</em></strong>");
	s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>");
	s = s.replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\*)/g, "$1<em>$2</em>");
	s = s.replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>");
	return s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<s>$1</s>");
}

/** Do the inline tags open and close in order? (code spans and images are held out as placeholders here) */
function nests(html: string): boolean {
	const open: string[] = [];
	for (const m of html.matchAll(/<(\/?)(strong|em|s|a)\b[^>]*>/g)) {
		if (!m[1]) open.push(m[2]);
		else if (open.pop() !== m[2]) return false;
	}
	return open.length === 0;
}

/** Inline markdown → HTML: code spans first (their text is literal), then images, links, emphasis. */
export function inline(text: string, o: RenderOpts = {}): string {
	const held: string[] = [];
	const hold = (html: string) => {
		held.push(html);
		return `\u0000${held.length - 1}\u0000`;
	};
	let s = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _t, c: string) => hold(`<code>${esc(c.trim() === "" ? c : c.replace(/^ (.*) $/, "$1"))}</code>`));
	s = s.replace(IMAGE, (_m, alt: string, src: string) => {
		const r = o.img?.(unref(src), alt) ?? (/^https?:\/\//i.test(src) ? { url: src } : null);
		if (!r) return hold(esc(`[image: ${alt ? `${alt} — ` : ""}${src}]`));
		if ("url" in r) return hold(`<img src="${esc(r.url)}" alt="${esc(alt)}">`);
		return hold(`<span data-type="media-inline" data-media-type="image" data-media-id="${esc(r.id)}" data-media-collection="${esc(r.collection)}" data-alt="${esc(alt || src)}"></span>`);
	});
	s = esc(s);
	s = s.replace(/\[([^\]]+)\]\(\s*(?:&lt;)?([^\s)]+?)(?:&gt;)?(?:\s+&quot;[^)]*&quot;)?\s*\)/g, (_m, t: string, href: string) => `<a href="${href}">${t}</a>`);
	s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, (_m, pre: string, url: string) => `${pre}<a href="${url}">${url}</a>`);
	const plain = s;
	s = emphasis(s);
	// Jira's HTML import loses everything after a mis-nested tag (LET-13's plan kept only its lists): emphasis
	// that does not nest cleanly is left as the text it was
	if (!nests(s)) s = plain;
	s = s.replace(/ {2,}\n|\\\n/g, "<br>\n");
	return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => held[Number(i)]);
}

const cells = (line: string) =>
	line
		.trim()
		.replace(/^\|/, "")
		.replace(/(?<!\\)\|$/, "")
		.split(/(?<!\\)\|/)
		.map((c) => c.trim().replace(/\\\|/g, "|"));

const indentOf = (line: string) => line.replace(/\t/g, "    ").match(/^ */)![0].length;

/** Strip `n` columns of leading indentation (tabs count as four). */
const dedent = (line: string, n: number) => {
	const l = line.replace(/^\t+/, (t) => "    ".repeat(t.length));
	return l.slice(Math.min(n, indentOf(l)));
};

const startsBlock = (line: string, next: string | undefined) =>
	FENCE.test(line) || HEADING.test(line) || RULE.test(line) || QUOTE.test(line) || ITEM.test(line) || (line.includes("|") && next !== undefined && TABLE_SEP.test(next) && next.includes("-"));

/** Block markdown → the list of top-level HTML blocks. */
export function blockList(md: string, o: RenderOpts = {}): string[] {
	const lines = md.replace(/\r\n?/g, "\n").split("\n");
	const out: string[] = [];
	let i = 0;
	while (i < lines.length) {
		const line = lines[i];
		if (!line.trim()) {
			i++;
			continue;
		}
		const fence = line.match(FENCE);
		if (fence) {
			const close = new RegExp(`^\\s{0,3}${fence[1][0] === "`" ? "`" : "~"}{${fence[1].length},}\\s*$`);
			const body: string[] = [];
			i++;
			while (i < lines.length && !close.test(lines[i])) body.push(lines[i++]);
			i++;
			const lang = fence[2].trim().split(/\s+/)[0];
			out.push(`<pre><code${lang ? ` class="language-${esc(lang)}"` : ""}>${esc(body.join("\n"))}</code></pre>`);
			continue;
		}
		const h = line.match(HEADING);
		if (h) {
			out.push(`<h${h[1].length}>${inline(h[2], o)}</h${h[1].length}>`);
			i++;
			continue;
		}
		if (RULE.test(line)) {
			out.push("<hr>");
			i++;
			continue;
		}
		if (QUOTE.test(line)) {
			const body: string[] = [];
			while (i < lines.length && lines[i].trim() && (QUOTE.test(lines[i]) || !startsBlock(lines[i], lines[i + 1]))) body.push(lines[i++].replace(QUOTE, ""));
			// a quote holds paragraphs, lists, code and images only: a heading inside becomes bold text
			const inner = blocks(body.join("\n"), o).replace(/<h\d>([\s\S]*?)<\/h\d>/g, "<p><strong>$1</strong></p>");
			out.push(`<blockquote>${inner}</blockquote>`);
			continue;
		}
		if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
			const head = cells(line);
			i += 2;
			const rows: string[][] = [];
			while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(cells(lines[i++]));
			out.push(
				`<table><thead><tr>${head.map((c) => `<th>${inline(c, o)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${head.map((_c, k) => `<td>${inline(r[k] ?? "", o)}</td>`).join("")}</tr>`).join("")}</tbody></table>`,
			);
			continue;
		}
		const item = line.match(ITEM);
		if (item) {
			const base = indentOf(line);
			const ordered = /\d/.test(item[2]);
			const items: { lines: string[]; contentIndent: number }[] = [];
			let loose = false;
			while (i < lines.length) {
				const l = lines[i];
				const m = l.match(ITEM);
				if (m && indentOf(l) === base && /\d/.test(m[2]) === ordered) {
					const gap = l.slice(l.search(/\S/) + m[2].length).match(/^ */)![0].length;
					items.push({ lines: [m[3]], contentIndent: indentOf(l) + m[2].length + Math.min(Math.max(gap, 1), 4) });
					i++;
					continue;
				}
				if (!l.trim()) {
					// a blank line continues the list only when more of it follows, indented or as a sibling
					let j = i + 1;
					while (j < lines.length && !lines[j].trim()) j++;
					const nx = lines[j];
					if (nx !== undefined && (indentOf(nx) > base || (ITEM.test(nx) && indentOf(nx) === base && /\d/.test(nx.match(ITEM)![2]) === ordered))) {
						if (indentOf(nx) === base) loose = true;
						items.at(-1)!.lines.push("");
						i++;
						continue;
					}
					break;
				}
				if (indentOf(l) > base) {
					items.at(-1)!.lines.push(dedent(l, items.at(-1)!.contentIndent));
					i++;
					continue;
				}
				// a lazy continuation of the item's paragraph
				if (!startsBlock(l, lines[i + 1]) && items.at(-1)!.lines.at(-1)?.trim()) {
					items.at(-1)!.lines.push(l.trim());
					i++;
					continue;
				}
				break;
			}
			const start = ordered ? Number(item[2].replace(/\D/g, "")) : 1;
			const task = (it: { lines: string[] }) => it.lines[0].match(/^\[([ xX])\]\s+(.*)$/);
			// a list of plain one-paragraph task boxes is a Jira task list; anything richer keeps ☐/☑ as text
			if (!ordered && items.every((it) => task(it) && it.lines.slice(1).every((x) => x.trim() && !startsBlock(x, undefined)))) {
				const lis = items.map((it) => {
					const t = task(it)!;
					return `<li data-type="task-item"><input type="checkbox"${t[1] === " " ? "" : " checked"}> ${inline([t[2], ...it.lines.slice(1)].join("\n"), o)}</li>`;
				});
				out.push(`<ul data-type="task-list">${lis.join("")}</ul>`);
				continue;
			}
			const tag = ordered ? "ol" : "ul";
			const lis = items.map((it) => {
				let first = it.lines[0];
				const t = first.match(/^\[([ xX])\]\s+(.*)$/);
				if (t) first = `${t[1] === " " ? "☐" : "☑"} ${t[2]}`;
				let html = blocks([first, ...it.lines.slice(1)].join("\n"), o);
				if (!loose) html = html.replace(/^<p>([\s\S]*?)<\/p>/, "$1");
				return `<li>${html}</li>`;
			});
			out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${lis.join("")}</${tag}>`);
			continue;
		}
		const para: string[] = [line.trim()];
		i++;
		while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) para.push(lines[i++].replace(/^\s+/, ""));
		const text = para.join("\n");
		if (ONLY_IMAGES.test(text)) {
			const figs = [...text.matchAll(IMAGE)].map((m) => figure(m[2], m[1], o) ?? `<p>${inline(m[0], o)}</p>`);
			out.push(...figs);
			continue;
		}
		out.push(`<p>${inline(text, o)}</p>`);
	}
	return out;
}

/** Block markdown → HTML. */
export function blocks(md: string, o: RenderOpts = {}): string {
	return blockList(md, o).join("\n");
}

/** Pack HTML blocks into parts of at most `max` characters each, breaking before an `<h2>` when it can: a long
 *  plan goes out as consecutive comments, each a whole number of sections. A single block over `max` is a part
 *  of its own. */
export function packBlocks(list: string[], max: number): string[] {
	const sections: string[][] = [];
	for (const b of list) {
		if (!sections.length || b.startsWith("<h2")) sections.push([]);
		sections.at(-1)!.push(b);
	}
	const parts: string[] = [];
	let cur = "";
	const push = (piece: string) => {
		if (cur && cur.length + 1 + piece.length > max) {
			parts.push(cur);
			cur = "";
		}
		cur = cur ? `${cur}\n${piece}` : piece;
	};
	for (const sec of sections) {
		const whole = sec.join("\n");
		if (whole.length <= max) push(whole);
		else for (const b of sec) push(b);
	}
	if (cur) parts.push(cur);
	return parts;
}
