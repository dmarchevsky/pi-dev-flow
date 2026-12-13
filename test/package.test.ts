import assert from "node:assert/strict";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { test } from "node:test";

const root = path.resolve(fileURLToPath(import.meta.url), "..", "..");
const pkg = JSON.parse(readFileSync(path.join(root, "package.json"), "utf8")) as {
	license?: string;
	repository?: string;
	engines?: { node?: string };
	files?: string[];
	keywords?: string[];
	description?: string;
	pi?: { image?: string };
};
const files = pkg.files ?? [];

// Pi discovers extensions/, skills/, prompts/ and themes/ without a `pi` manifest, so a resource dir
// that exists on disk but is missing from `files` ships to npm without its resources — and only the
// person installing the published package finds out.
test("every pi-discoverable resource dir is in the npm files allow-list", () => {
	for (const dir of ["extensions", "skills", "prompts", "themes"]) {
		if (!existsSync(path.join(root, dir))) continue;
		assert.ok(files.includes(`${dir}/`), `package.json files must list "${dir}/" or the published package drops it`);
	}
});

test("the published manifest is self-describing", () => {
	assert.equal(pkg.license, "MIT");
	assert.ok(existsSync(path.join(root, "LICENSE")), "`license: MIT` without a LICENSE file makes npm warn and users guess");
	assert.ok(pkg.engines?.node, "engines.node states the floor pi requires");
	assert.match(pkg.repository ?? "", /^https:\/\/github\.com\/[^/]+\/pi-dev-flow$/, "repository must name the repo CI publishes from");
	assert.ok(!files.includes("test"), "tests stay out of the runtime artifact");
	// the pi.dev gallery lists and searches by these, and renders pi.image as its preview
	assert.ok((pkg.keywords ?? []).includes("pi-package"), "pi.dev discovers packages by the pi-package keyword");
	assert.ok((pkg.description ?? "").length > 40, "the gallery search matches the description — spend words there");
	if (pkg.pi?.image) {
		const img = pkg.pi.image.replace(/^\.\//, "");
		assert.ok(existsSync(path.join(root, img)), `pi.image points at ${img}, which must exist`);
		assert.ok(files.includes(img), `pi.image points at ${img}, which npm would drop from the tarball`);
	}
});

// Pi advertises a skill (name, description, path) and never loads it unasked, so whatever the
// extension injects must stay small, and whatever it does not inject must be findable from the file.
const SKILL_DIR = path.join(root, "skills", "dev-flow");
const SKILL_STAGES = ["start", "plan", "implement", "pre-release", "release", "finish", "reflect"];

test("the dev-flow skill keeps its always-on core inside the budget", () => {
	const md = readFileSync(path.join(SKILL_DIR, "SKILL.md"), "utf8");
	const open = md.indexOf("<!-- dev-flow:core:start -->");
	const close = md.indexOf("<!-- dev-flow:core:end -->");
	assert.ok(open >= 0 && close > open, "the core must sit between its markers — that span is what every session gets injected");
	const core = md.slice(open + "<!-- dev-flow:core:start -->".length, close).trim();
	// the gate writes the stage line now, so the Stage reports rule is a pointer, not a spec: the core went 4500 → ~2700;
	// the ASD-STE100 writing rule (~75 tokens) took it to ~3400
	assert.ok(core.length <= 3500, `the core costs every session ~${Math.round(core.length / 4)} tokens; stage detail belongs in references/ (now ${core.length} chars)`);
	for (const rule of ["flow tool is the only invocation", "Approve?", "flow abort", "Talk outcomes, not internals", "ASD-STE100"])
		assert.ok(core.includes(rule), `the core has to carry "${rule}" — it is what a session gets wrong without it`);
});

test("every stage has a playbook file and the map names it", () => {
	const md = readFileSync(path.join(SKILL_DIR, "SKILL.md"), "utf8");
	const onDisk = readdirSync(path.join(SKILL_DIR, "references")).sort();
	assert.deepEqual(onDisk, [...SKILL_STAGES].sort().map((s) => `${s}.md`), "references/ holds exactly one file per stage — no orphans, nothing missing");
	for (const s of SKILL_STAGES) assert.match(md, new RegExp(`references/${s}\\.md`), `the stage map in SKILL.md never points at ${s}.md`);
	// the state machine has no finish stage, so nothing would ever name finish.md if release.md did not
	assert.match(readFileSync(path.join(SKILL_DIR, "references", "release.md"), "utf8"), /finish\.md/, "release must hand over to finish");
	// gh#134: the release recipe must send the agent to green CI before merging — local gates cannot run CI-only jobs
	assert.match(readFileSync(path.join(SKILL_DIR, "references", "release.md"), "utf8"), /gh pr checks <n> --watch/, "merge only once CI is green — say so where the merge command is printed");
});

// pi-web (ADR 0008) serves a card's module with Node's type stripping and imports it from a blob URL in a
// sandboxed frame: one file, erasable syntax only, no imports, and it ships in the tarball.
test("pi-web card modules are self-contained, type-strippable and published", async () => {
	const { stripTypeScriptTypes } = (await import("node:module")) as unknown as { stripTypeScriptTypes(code: string): string };
	const ext = readFileSync(path.join(root, "extensions", "dev-flow.ts"), "utf8");
	const entries = [...ext.matchAll(/entry: "\.\/(web\/[\w-]+\.ts)"/g)].map((m) => m[1]);
	assert.deepEqual(entries.sort(), ["web/board.ts", "web/flow-card.ts"], "every card the extension names");
	assert.ok(files.includes("web/"), 'package.json files must list "web/" or pi-web finds no card in the installed package');
	for (const f of entries) {
		const src = readFileSync(path.join(root, f), "utf8");
		assert.doesNotMatch(src, /^\s*import\s/m, `${f}: a card's imports do not resolve in pi-web's frame`);
		const js = stripTypeScriptTypes(src);
		assert.match(js, /export default function/, `${f}: the card is the module's default export`);
	}
});
