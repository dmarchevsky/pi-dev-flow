/** plan.md → the printable page behind the plan PDF; and, where a headless chromium exists, the PDF itself. */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { blocks, inline, planHtml } from "../src/planhtml.ts";
import { chromiumCandidates, pdfSeams, renderPlanPdf } from "../src/runtime/planpdf.ts";

test("inline: code is literal, html is escaped, images, links, emphasis", () => {
	assert.equal(inline("`a *b* <c>` and **bold** _it_ *it*"), "<code>a *b* &lt;c&gt;</code> and <strong>bold</strong> <em>it</em> <em>it</em>");
	assert.equal(inline("![login — phone](mockups/login-390.png)"), '<img src="mockups/login-390.png" alt="login — phone">');
	assert.equal(inline('[DEV-7](https://x.atlassian.net/browse/DEV-7 "t")'), '<a href="https://x.atlassian.net/browse/DEV-7">DEV-7</a>');
	assert.equal(inline("see https://example.com."), 'see <a href="https://example.com">https://example.com</a>.');
	assert.equal(inline("<script>x</script> snake_case_name"), "&lt;script&gt;x&lt;/script&gt; snake_case_name");
});

test("blocks: headings, lists (nested, ordered, tasks), tables, quotes, fences, rules", () => {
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
			"| a | b |",
			"|---|--:|",
			"| `x\\|y` | 2 |",
			"",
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
	assert.match(html, /<ol><li>first\n<ul><li>nested<\/li><li class="task"><span class="box">☑<\/span> done<\/li><\/ul><\/li><li>second<\/li><\/ol>/);
	assert.match(html, /<th>a<\/th><th style="text-align:right">b<\/th>[\s\S]*<td><code>x\|y<\/code><\/td>/, "an escaped pipe stays in its cell");
	assert.match(html, /<blockquote><p>quoted <strong>text<\/strong><\/p><\/blockquote>/);
	assert.match(html, /<pre><code class="language-ts">if \(a &lt; b\) \{\}<\/code><\/pre>/);
	assert.match(html, /<hr>/);
});

test("planHtml: a page with a header line, images resolved against the plan folder", () => {
	const page = planHtml("# P\n\n![m](mockups/m.png)\n", { title: "DEV-1 plan v1", meta: "DEV-1 · plan v1", base: "file:///r/.dev-flow/s/plan/" });
	assert.match(page, /^<!DOCTYPE html>/);
	assert.match(page, /<base href="file:\/\/\/r\/\.dev-flow\/s\/plan\/">/);
	assert.match(page, /<title>DEV-1 plan v1<\/title>/);
	assert.match(page, /<header class="meta">DEV-1 · plan v1<\/header>/);
});

const real = (() => {
	const saved = pdfSeams.chromium;
	delete pdfSeams.chromium;
	const found = chromiumCandidates();
	pdfSeams.chromium = saved;
	return found.length > 0;
})();

test("renderPlanPdf: a real PDF from the chromium found (skipped without one)", { skip: !real && "no headless chromium on this machine", timeout: 120_000 }, async () => {
	const dir = mkdtempSync(path.join(tmpdir(), "planpdf-"));
	try {
		mkdirSync(path.join(dir, "plan", "mockups"), { recursive: true });
		// a 1×1 PNG
		writeFileSync(path.join(dir, "plan", "mockups", "dot.png"), Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==", "base64"));
		writeFileSync(path.join(dir, "plan", "plan.md"), "# Plan\n\n![dot](mockups/dot.png)\n");
		const out = path.join(dir, "plan.pdf");
		const r = await renderPlanPdf(path.join(dir, "plan"), out, { title: "t" });
		assert.ok(r.ok, JSON.stringify(r));
		assert.equal(readFileSync(out).subarray(0, 5).toString("latin1"), "%PDF-");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("renderPlanPdf: no chromium is an error that says so", async () => {
	pdfSeams.chromium = null;
	try {
		const r = await renderPlanPdf("/nowhere", "/nowhere/x.pdf", { title: "t" });
		assert.ok(!r.ok && /no headless chromium found/.test(r.error));
	} finally {
		delete pdfSeams.chromium;
	}
});
