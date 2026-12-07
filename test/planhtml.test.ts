/** plan.md → the HTML a Jira comment carries: the shapes the Atlassian MCP server converts, images inline. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { blockList, blocks, inline, packBlocks } from "../src/planhtml.ts";

test("inline: code is literal, html is escaped, links, emphasis, strike", () => {
	assert.equal(inline("`a *b* <c>` and **bold** _it_ *it* ~~gone~~"), "<code>a *b* &lt;c&gt;</code> and <strong>bold</strong> <em>it</em> <em>it</em> <s>gone</s>");
	assert.equal(inline('[DEV-7](https://x.atlassian.net/browse/DEV-7 "t")'), '<a href="https://x.atlassian.net/browse/DEV-7">DEV-7</a>');
	assert.equal(inline("see https://example.com."), 'see <a href="https://example.com">https://example.com</a>.');
	assert.equal(inline("<script>x</script> snake_case_name"), "&lt;script&gt;x&lt;/script&gt; snake_case_name");
});

test("inline: bold italic nests; emphasis that cannot nest stays text instead of breaking the comment", () => {
	assert.equal(inline("***Approve, patch*** — go"), "<strong><em>Approve, patch</em></strong> — go");
	assert.equal(inline("___both___"), "<strong><em>both</em></strong>");
	const odd = inline("**a *b** c* and [x](https://e.com)");
	assert.doesNotMatch(odd, /<\/?(strong|em)>/, odd);
	assert.match(odd, /<a href="https:\/\/e\.com">x<\/a>/, "links survive the fallback");
});

test("images: uploaded → a media node in place; external → img; unresolved → text", () => {
	const img = (src: string) => (src === "mockups/login 390.png" ? { id: "m1", collection: "c1", caption: "changed in v2" } : null);
	const html = blocks("![login — phone](mockups/login%20390.png)\n\nText with ![icon](mockups/login%20390.png) inline.\n\n![ext](https://e.com/a.png)\n\n![gone](mockups/missing.png)", { img });
	assert.match(html, /^<figure data-type="media-single" data-layout="center" data-width="60" data-width-type="percentage"><div data-type="media" data-media-type="file" data-id="m1" data-collection="c1" data-alt="login — phone"><\/div><figcaption>login — phone — changed in v2<\/figcaption><\/figure>/);
	assert.match(html, /<p>Text with <span data-type="media-inline" data-media-type="image" data-media-id="m1" data-media-collection="c1" data-alt="icon"><\/span> inline\.<\/p>/);
	assert.match(html, /<p><img src="https:\/\/e\.com\/a\.png" alt="ext"><\/p>/);
	assert.match(html, /<p>\[image: gone — mockups\/missing\.png\]<\/p>/);
});

test("blocks: headings, lists (nested, ordered), task lists, tables, quotes, fences, rules", () => {
	const html = blocks(
		[
			"# Title",
			"",
			"Para one",
			"continues.",
			"",
			"1. first",
			"   - nested",
			"   - [x] done",
			"2. second",
			"",
			"- [ ] open step",
			"- [x] done step",
			"",
			"| a | b |",
			"|---|--:|",
			"| `x\\|y` | 2 |",
			"",
			"> ### quoted head",
			"> quoted **text**",
			"",
			"```ts",
			"if (a < b) {}",
			"```",
			"",
			"---",
		].join("\n"),
	);
	assert.match(html, /<h1>Title<\/h1>/);
	assert.match(html, /<p>Para one\ncontinues\.<\/p>/);
	assert.match(html, /<ol><li>first\n<ul><li>nested<\/li><li>☑ done<\/li><\/ul><\/li><li>second<\/li><\/ol>/, "a task box in a mixed list stays text");
	assert.match(html, /<ul data-type="task-list"><li data-type="task-item"><input type="checkbox"> open step<\/li><li data-type="task-item"><input type="checkbox" checked> done step<\/li><\/ul>/);
	assert.match(html, /<th>a<\/th><th>b<\/th>[\s\S]*<td><code>x\|y<\/code><\/td>/, "no styles; an escaped pipe stays in its cell");
	assert.match(html, /<blockquote><p><strong>quoted head<\/strong><\/p>\n<p>quoted <strong>text<\/strong><\/p><\/blockquote>/, "no heading inside a quote");
	assert.match(html, /<pre><code class="language-ts">if \(a &lt; b\) \{\}<\/code><\/pre>/);
	assert.match(html, /<hr>/);
});

test("packBlocks: parts stay under the cap, broken before a ## when it can", () => {
	const list = blockList(["## A", "a".repeat(40), "## B", "b".repeat(40), "b".repeat(40), "## C", "c"].join("\n\n"));
	const parts = packBlocks(list, 120);
	assert.ok(parts.every((p) => p.length <= 120), parts.join("|"));
	assert.ok(parts.every((p) => p.startsWith("<h2>")), "each part starts at a section");
	assert.equal(parts.join("\n"), list.join("\n"), "nothing lost");
	assert.deepEqual(packBlocks(list, 10_000), [list.join("\n")], "a short plan is one part");
	const big = packBlocks(["<h2>X</h2>", "x".repeat(300), "y".repeat(10)], 100);
	assert.deepEqual(big, ["<h2>X</h2>", "x".repeat(300), "y".repeat(10)], "an oversize section goes block by block");
});
