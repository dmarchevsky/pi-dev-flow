import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { approveGate, designSystemGaps, newState, nextHint } from "../src/core.ts";
import { detectProject } from "../src/detect.ts";
import { doctorFindings, mdToConfig, parseProjectMd } from "../src/projectmd.ts";
import { setupQuestions } from "../src/runtime/setup.ts";
import { MIN_PLAN } from "./helpers/spec.ts";
import { buildConfig } from "./util/config.ts";

const ROOT = "/r";
const DF = "/r/.dev-flow";
const page = (head: string, body = "<div class=card>x</div>") => `<!doctype html><html><head>${head}</head><body>${body}</body></html>`;
// plan/mockups/x.html → the main checkout is four levels up
const LINK = `<link rel="stylesheet" href="../../../../src/styles/tokens.css">`;

test("designSystemGaps: a mockup must link the system from the main checkout and pick no colours or fonts", () => {
	const ds = ["src/styles/tokens.css", "src/styles/app.css"];
	const gaps = designSystemGaps(ROOT, DF, "feat", [
		{ file: "mockups/ok.html", html: page(`${LINK}<style>.strip{display:flex;gap:var(--space-2);padding:8px}#hero{margin:0}</style>`) },
		{ file: "mockups/import.html", html: page(`<style>@import url("file:///r/src/styles/app.css");</style>`) },
		{ file: "mockups/own-worktree.html", html: page(`<link rel="stylesheet" href="../../worktree/src/styles/tokens.css">`) },
		{ file: "mockups/unlinked.html", html: page(`<link rel="stylesheet" href="https://cdn.example/x.css">`) },
		{ file: "mockups/raw.html", html: page(`${LINK}<style>.a{color:#333;background:rgb(1,2,3)}</style>`, `<p style="font-family: Arial">x</p>`) },
		{ file: "mockups/font-token.html", html: page(`${LINK}<style>.a{font-family:var(--font-sans);color:var(--fg)}</style>`) },
	], ds);
	assert.equal(gaps.length, 2, gaps.join("\n"));
	assert.match(gaps[0], /^mockups\/unlinked\.html: links none of the design system's stylesheets \(src\/styles\/tokens\.css, src\/styles\/app\.css\)/);
	assert.match(gaps[0], /href="\.\.\/\.\.\/\.\.\/\.\.\/src\/styles\/tokens\.css"/, "the refusal shows the link to write");
	assert.match(gaps[1], /^mockups\/raw\.html: sets its own values \(color: #333; background: rgb\(1,2,3\); font-family: Arial\)/);
	assert.deepEqual(designSystemGaps(ROOT, DF, "feat", [{ file: "mockups/x.html", html: page("") }], []), [], "no designSystem key → nothing checked");
});

test("approveGate: design-system gaps and playbook widths refuse a --ui plan; nothing changes without the keys", () => {
	const su = newState("f", true);
	const files = ["plan.md", "mockups/screen.html", "mockups/screen-390.png"];
	const doc = `${MIN_PLAN}\n![screen — phone](mockups/screen-390.png)\n`;
	const plain = buildConfig({});
	assert.deepEqual(approveGate(su, plain, files, doc), [], "today's gate: one render per screen is enough");
	const wide = buildConfig({ mockupWidths: [390, 1280] });
	assert.ok(approveGate(su, wide, files, doc).some((e) => /not rendered at every playbook width \(390, 1280\) — mockups\/screen\.html lacks -1280\.png/.test(e)));
	const both = [...files, "mockups/screen-1280.png"];
	assert.deepEqual(approveGate(su, wide, both, `${doc}![screen — desktop](mockups/screen-1280.png)\n`), []);
	assert.ok(approveGate(su, plain, files, doc, [], undefined, ["mockups/screen.html: links none"]).some((e) => /^mockups must use the design system \(playbook designSystem\) — mockups\/screen\.html: links none/.test(e)));
	assert.deepEqual(approveGate(newState("f", false), wide, ["plan.md"], MIN_PLAN, [], undefined, []), [], "a non-ui flow owes no mockups at any width");
});

test("playbook: designSystem / designCatalog / mockupWidths parse into the config", () => {
	const md = "## global\n```flow\ndesignSystem = src/styles/tokens.css, src/styles/app.css\ndesignCatalog = design-system/catalog.html\nmockupWidths = 390, 1280px\n```\n";
	const p = parseProjectMd(md);
	assert.deepEqual(p.warn, [], "the keys are known");
	const cfg = mdToConfig(p);
	assert.deepEqual(cfg.designSystem, ["src/styles/tokens.css", "src/styles/app.css"]);
	assert.equal(cfg.designCatalog, "design-system/catalog.html");
	assert.deepEqual(cfg.mockupWidths, [390, 1280]);
	const none = mdToConfig(parseProjectMd("## global\n```flow\ndefaultBranch = main\n```\n"));
	assert.equal(none.designSystem, undefined);
	assert.equal(none.mockupWidths, undefined);
});

test("plan hint: a --ui flow is told the widths, the stylesheets and the catalog", () => {
	const cfg = buildConfig({ designSystem: ["src/styles/tokens.css"], designCatalog: ".storybook", mockupWidths: [390, 1280] });
	const hint = nextHint(newState("f", true), cfg);
	assert.match(hint, /at 390 and 1280px/);
	assert.match(hint, /linking the design system \(src\/styles\/tokens\.css\) from the main checkout/);
	assert.match(hint, /composed from the controls in \.storybook/);
	assert.doesNotMatch(nextHint(newState("f", false), cfg), /design system/, "no mockups, no design brief");
});

function fixture(files: Record<string, string>): string {
	const dir = mkdtempSync(path.join(tmpdir(), "design-"));
	for (const [name, content] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, name)), { recursive: true });
		writeFileSync(path.join(dir, name), content);
	}
	return dir;
}

test("detection offers the tokens stylesheet and the catalog; init asks about them", () => {
	const vars = Array.from({ length: 10 }, (_, i) => `  --c${i}: #${i}${i}${i};`).join("\n");
	const dir = fixture({ "src/styles/tokens.css": `:root {\n${vars}\n}\n`, "src/index.css": "body{margin:0}\n", ".storybook/main.ts": "export default {}\n" });
	try {
		const det = detectProject(dir, "main");
		assert.deepEqual(det.suggestions.filter((s) => s.key.startsWith("design")).map((s) => `${s.key}=${s.value}`), ["designSystem=src/styles/tokens.css", "designCatalog=.storybook"]);
		assert.ok(det.report.some((l) => /design system: src\/styles\/tokens\.css \(10 custom properties\)/.test(l)));
		const q = setupQuestions(det, {}).find((x) => x.key === "designSystem");
		assert.ok(q, "a UI repo is asked about its design system");
		assert.equal(q!.accept, `designSystem="src/styles/tokens.css" designCatalog=.storybook`);
		const lib = detectProject(fixture({ "package.json": "{}" }), "main");
		assert.equal(setupQuestions(lib, {}).find((x) => x.key === "designSystem"), undefined, "a library is not asked");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("doctor: a design-system path that is not in the repo is a finding", () => {
	const dir = fixture({ "src/styles/tokens.css": ":root{}\n" });
	try {
		const md = parseProjectMd("## global\n```flow\ndesignSystem = src/styles/tokens.css, src/gone.css\ndesignCatalog = docs/nope.md\nmockupWidths = wide\n```\n");
		const f = doctorFindings(dir, mdToConfig(md), md).join("\n");
		assert.match(f, /designSystem names src\/gone\.css, which is not in the repo/);
		assert.doesNotMatch(f, /names src\/styles\/tokens\.css/);
		assert.match(f, /designCatalog names docs\/nope\.md/);
		assert.match(f, /mockupWidths holds no positive pixel width/);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
