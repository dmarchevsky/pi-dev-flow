/** plan.md as a printable HTML page — the source of the plan PDF attached to a linked Jira issue. Pure, no I/O.
 *
 *  A small CommonMark subset, enough for a plan: headings, paragraphs, fenced code, lists (nested, task boxes),
 *  pipe tables, block quotes, rules, and inline code, emphasis, links and images. Raw HTML is shown as text.
 *  Images resolve against `base` (the plan folder), so the mockups plan.md embeds print inside the PDF. */

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

const FENCE = /^\s{0,3}(`{3,}|~{3,})(.*)$/;
const HEADING = /^\s{0,3}(#{1,6})\s+(.*?)\s*#*\s*$/;
const RULE = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const QUOTE = /^\s{0,3}>\s?/;
const ITEM = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

/** Inline markdown → HTML: code spans first (their text is literal), then images, links, emphasis. */
export function inline(text: string): string {
	const codes: string[] = [];
	let s = text.replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_m, _t, c: string) => {
		codes.push(`<code>${esc(c.trim() === "" ? c : c.replace(/^ (.*) $/, "$1"))}</code>`);
		return `\u0000${codes.length - 1}\u0000`;
	});
	s = esc(s);
	s = s.replace(/!\[([^\]]*)\]\(\s*(?:&lt;)?([^\s)]+?)(?:&gt;)?(?:\s+&quot;([^)]*)&quot;)?\s*\)/g, (_m, alt: string, src: string, title?: string) => `<img src="${src}" alt="${alt}"${title ? ` title="${title}"` : ""}>`);
	s = s.replace(/\[([^\]]+)\]\(\s*(?:&lt;)?([^\s)]+?)(?:&gt;)?(?:\s+&quot;[^)]*&quot;)?\s*\)/g, (_m, t: string, href: string) => `<a href="${href}">${t}</a>`);
	s = s.replace(/(^|[\s(])(https?:\/\/[^\s<)]+[^\s<).,;:!?])/g, (_m, pre: string, url: string) => `${pre}<a href="${url}">${url}</a>`);
	s = s.replace(/(\*\*|__)(?=\S)([\s\S]*?\S)\1/g, "<strong>$2</strong>");
	s = s.replace(/(^|[^\w*])\*(?=\S)([^*]*?\S)\*(?!\*)/g, "$1<em>$2</em>");
	s = s.replace(/(^|[^\w_])_(?=\S)([^_]*?\S)_(?!\w)/g, "$1<em>$2</em>");
	s = s.replace(/~~(?=\S)([\s\S]*?\S)~~/g, "<del>$1</del>");
	s = s.replace(/ {2,}\n|\\\n/g, "<br>\n");
	return s.replace(/\u0000(\d+)\u0000/g, (_m, i: string) => codes[Number(i)]);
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

/** Block markdown → HTML. */
export function blocks(md: string): string {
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
			out.push(`<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`);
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
			out.push(`<blockquote>${blocks(body.join("\n"))}</blockquote>`);
			continue;
		}
		if (line.includes("|") && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes("-")) {
			const head = cells(line);
			const align = cells(lines[i + 1]).map((c) => (c.startsWith(":") && c.endsWith(":") ? "center" : c.endsWith(":") ? "right" : c.startsWith(":") ? "left" : ""));
			const a = (k: number) => (align[k] ? ` style="text-align:${align[k]}"` : "");
			i += 2;
			const rows: string[][] = [];
			while (i < lines.length && lines[i].trim() && lines[i].includes("|")) rows.push(cells(lines[i++]));
			out.push(
				`<table><thead><tr>${head.map((c, k) => `<th${a(k)}>${inline(c)}</th>`).join("")}</tr></thead><tbody>${rows
					.map((r) => `<tr>${head.map((_c, k) => `<td${a(k)}>${inline(r[k] ?? "")}</td>`).join("")}</tr>`)
					.join("")}</tbody></table>`,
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
			const tag = ordered ? "ol" : "ul";
			const lis = items.map((it) => {
				let first = it.lines[0];
				let box = "";
				const t = first.match(/^\[([ xX])\]\s+(.*)$/);
				if (t) {
					box = `<span class="box">${t[1] === " " ? "☐" : "☑"}</span> `;
					first = t[2];
				}
				const body = [first, ...it.lines.slice(1)];
				let html = blocks(body.join("\n"));
				if (!loose) html = html.replace(/^<p>([\s\S]*?)<\/p>/, "$1");
				return `<li${box ? ' class="task"' : ""}>${box}${html}</li>`;
			});
			out.push(`<${tag}${ordered && start !== 1 ? ` start="${start}"` : ""}>${lis.join("")}</${tag}>`);
			continue;
		}
		const para: string[] = [line.trim()];
		i++;
		while (i < lines.length && lines[i].trim() && !startsBlock(lines[i], lines[i + 1])) para.push(lines[i++].replace(/^\s+/, ""));
		out.push(`<p>${inline(para.join("\n"))}</p>`);
	}
	return out.join("\n");
}

const CSS = `
@page { size: A4; margin: 16mm 14mm; }
* { box-sizing: border-box; }
body { font: 10.5pt/1.5 -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, "Noto Sans", sans-serif; color: #1f2328; margin: 0; }
header.meta { color: #59636e; font-size: 9pt; border-bottom: 1px solid #d1d9e0; padding-bottom: 6px; margin-bottom: 14px; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.2em 0 0.5em; break-after: avoid; }
h1 { font-size: 20pt; margin-top: 0; } h2 { font-size: 15pt; border-bottom: 1px solid #d1d9e0; padding-bottom: 3px; } h3 { font-size: 12.5pt; } h4, h5, h6 { font-size: 11pt; }
p, ul, ol, table, pre, blockquote { margin: 0 0 0.8em; }
ul, ol { padding-left: 1.6em; } li > ul, li > ol { margin: 0.2em 0; } li.task { list-style: none; margin-left: -1.3em; }
code { font: 9pt/1.4 ui-monospace, "SFMono-Regular", Menlo, Consolas, "Liberation Mono", monospace; background: #f6f8fa; padding: 0.1em 0.3em; border-radius: 4px; }
pre { background: #f6f8fa; padding: 10px 12px; border-radius: 6px; white-space: pre-wrap; word-break: break-word; }
pre code { background: none; padding: 0; }
blockquote { color: #59636e; border-left: 3px solid #d1d9e0; padding: 0 0 0 12px; margin-left: 0; }
table { border-collapse: collapse; width: 100%; font-size: 9.5pt; }
th, td { border: 1px solid #d1d9e0; padding: 4px 8px; text-align: left; vertical-align: top; }
th { background: #f6f8fa; } tr { break-inside: avoid; }
img { max-width: 100%; max-height: 235mm; break-inside: avoid; border: 1px solid #d1d9e0; border-radius: 4px; vertical-align: top; }
a { color: #0969da; text-decoration: none; }
hr { border: 0; border-top: 1px solid #d1d9e0; margin: 1.2em 0; }
`;

/** The whole page: plan.md rendered under a one-line header (`meta`), images resolved against `base`. */
export function planHtml(md: string, o: { title: string; meta?: string; base?: string }): string {
	return [
		"<!DOCTYPE html>",
		'<html><head><meta charset="utf-8">',
		o.base ? `<base href="${esc(o.base)}">` : "",
		`<title>${esc(o.title)}</title>`,
		`<style>${CSS}</style>`,
		"</head><body>",
		o.meta ? `<header class="meta">${esc(o.meta)}</header>` : "",
		blocks(md),
		"</body></html>",
		"",
	].join("\n");
}
