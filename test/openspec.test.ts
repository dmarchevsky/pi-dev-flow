/** OpenSpec changes as dev-flow plans (playbook `specs = openspec`): parsing, the gate's own checks, renders. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, baselineStray, noDeployPath, thinBrief, describeItem, openspecBashGuard, openspecSetupGuard, openspecWriteGuard, parseVerifyItem, prepOnlyChange, specDrift } from "../src/core.ts";
import { bundleChange, changeErrors, openTasksNote, taskProgress, changeSpecReqs, parseDelta, renderChange, resolveReqRef, changeReqs } from "../src/openspec.ts";
import { change } from "./helpers/spec.ts";

test("parseDelta reads ADDED, MODIFIED, REMOVED and RENAMED blocks and counts scenarios; fenced code does not count", () => {
	const md = [
		"## ADDED Requirements",
		"",
		"### Requirement: Theme selection",
		"The app SHALL switch themes.",
		"",
		"#### Scenario: Toggle",
		"- **WHEN** clicked",
		"- **THEN** dark",
		"",
		"```",
		"### Requirement: Not real",
		"```",
		"## MODIFIED Requirements",
		"### Requirement: Login",
		"Users SHALL log in with SSO.",
		"#### Scenario: SSO",
		"- **WHEN** x",
		"- **THEN** y",
		"#### Scenario: Fallback",
		"- **WHEN** x",
		"- **THEN** y",
		"## REMOVED Requirements",
		"### Requirement: Legacy export",
		"**Reason**: replaced",
		"## RENAMED Requirements",
		"- FROM: `### Requirement: Old name`",
		"- TO: `### Requirement: New name`",
	].join("\n");
	const r = parseDelta("ui", md);
	assert.deepEqual(r.map((x) => [x.op, x.name, x.scenarios]), [["ADDED", "Theme selection", 1], ["MODIFIED", "Login", 2], ["REMOVED", "Legacy export", 0], ["RENAMED", "New name", 0]]);
	assert.equal(r[3].from, "Old name");
	assert.doesNotMatch(r[0].block, /^## MODIFIED/m);
});

test("verify steps name OpenSpec requirements by quoted name; R-ids still parse", () => {
	const i = parseVerifyItem('look "Theme selection", "ui/Theme sync" (needs a key): it works');
	assert.deepEqual([i.kind, i.reqs, i.why, i.text], ["look", ["Theme selection", "ui/Theme sync"], "needs a key", "it works"]);
	assert.equal(describeItem(i), 'look "Theme selection","ui/Theme sync" (needs a key): it works');
	assert.deepEqual(parseVerifyItem("run R1,r2: true").reqs, ["R1", "R2"]);
	assert.deepEqual(parseVerifyItem('run "a: b": true').reqs, ["a: b"], "a colon inside the quotes is part of the name");
});

test("changeErrors: the files and sections dev-flow reads, a delta or skip_specs, and verify coverage by name", () => {
	assert.deepEqual(changeErrors(change()).errors, []);
	const bare = changeErrors({ "proposal.md": "# t\n\n## Why\nx\n" }).errors.join("\n");
	assert.match(bare, /plan\/proposal\.md lacks ## What Changes, ## Out of scope/);
	assert.match(bare, /plan\/design\.md is missing/);
	assert.match(bare, /plan\/tasks\.md is missing/);
	assert.match(bare, /the change has no delta spec/);
	const two = change({ reqs: ["Theme selection", "Theme persistence"], steps: ['look "Theme selection": it toggles'] });
	assert.match(changeErrors(two).errors.join("\n"), /"ui-theme\/Theme persistence" has no verify step/);
	const unknown = change({ steps: ['look "Nope": x'] });
	assert.match(changeErrors(unknown).errors.join("\n"), /verify step names "Nope", which no delta spec has/);
	const amb = { ...change(), "specs/other/spec.md": "## ADDED Requirements\n\n### Requirement: Theme selection\nThe x SHALL y.\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n" };
	assert.match(changeErrors(amb).errors.join("\n"), /"Theme selection", which other\/Theme selection and ui-theme\/Theme selection share/);
	const skip = { ...change({ steps: ["run: npm test"] }), ".openspec.yaml": "schema: spec-driven\nskip_specs: true\n" };
	delete (skip as Record<string, string>)["specs/ui-theme/spec.md"];
	assert.deepEqual(changeErrors(skip).errors, [], "skip_specs: no delta owed, steps may name none");
	assert.match(changeErrors(change({ steps: ['look "Theme selection": x'] })).warn.join(""), /every verify step is a look or a defer/);
});

test("requirement ids are cap/name; drift sees a reworded block; a name resolves with or without its capability", () => {
	const a = changeSpecReqs(change());
	assert.deepEqual(a.map((r) => r.id), ["ui-theme/Theme selection"]);
	const b = changeSpecReqs(change({ text: "The app SHALL switch themes on a schedule." }));
	assert.deepEqual(specDrift(Object.fromEntries(a.map((r) => [r.id, r.text])), b), { added: [], changed: ["ui-theme/Theme selection"], removed: [] });
	const reqs = changeReqs(change());
	assert.equal(resolveReqRef("theme selection", reqs).length, 1);
	assert.equal(resolveReqRef("ui-theme/Theme selection", reqs).length, 1);
});

test("renderChange reads proposal, design, each delta and tasks in order; bundleChange keeps every file verbatim", () => {
	const md = renderChange(change());
	const at = (s: string) => md.indexOf(s);
	assert.ok(at("# Dark mode") === 0, md);
	assert.ok(at("## Design") < at("## Spec delta: ui-theme") && at("## Spec delta: ui-theme") < at("## Tasks"), md);
	assert.match(md, /^### Decisions$/m, "a section's headings go one level down");
	const files = change();
	const b = bundleChange("dark", files);
	for (const [f, text] of Object.entries(files)) {
		assert.ok(b.includes(`### ${f}`), f);
		assert.ok(b.includes(text.replace(/\n$/, "")), f);
	}
	assert.match(b, /````markdown\n# Tasks/, "a fence longer than the ``` the file holds");
});

test("the OpenSpec baseline and staging dir are dev-flow's to write; reads and the change folder pass", () => {
	const root = "/r";
	const wt = "/r/.dev-flow/x/worktree";
	assert.ok(openspecWriteGuard("/r/openspec/specs/a/spec.md", [root, wt]));
	assert.ok(openspecWriteGuard(`${wt}/openspec/changes/x/proposal.md`, [root, wt]));
	assert.equal(openspecWriteGuard("/r/.dev-flow/x/plan/specs/a/spec.md", [root, wt]), null);
	assert.equal(openspecWriteGuard("/r/openspec/config.yaml", [root, wt]), null);
	assert.match(openspecBashGuard("openspec archive dark --yes") ?? "", /flow spec sync/);
	assert.match(openspecBashGuard("npx openspec init") ?? "", /flow init/);
	assert.ok(openspecBashGuard("echo x > openspec/specs/a/spec.md"));
	assert.ok(openspecBashGuard("rm -rf openspec/changes/dark"));
	assert.equal(openspecBashGuard("openspec show ui-theme --type spec"), null);
	assert.equal(openspecBashGuard("cat openspec/specs/a/spec.md"), null);
	assert.equal(openspecBashGuard("git commit -m 'touch openspec/specs later'"), null);
});

test("outside an openspec project, setting OpenSpec up by hand is refused and pointed at flow init", () => {
	// the half-enabled repo: openspec init --tools pi by hand wrote openspec/ and OpenSpec's own skills, never the key
	assert.match(openspecSetupGuard("cd /r && openspec init --tools pi --scope global --no-animation") ?? "", /flow init --answers specs=openspec/);
	assert.match(openspecSetupGuard("npx openspec update") ?? "", /specs = openspec/);
	assert.equal(openspecSetupGuard("openspec list --specs"), null);
	assert.equal(openspecSetupGuard("openspec validate --specs --strict"), null);
	assert.equal(openspecSetupGuard("openspec show ui --type spec"), null);
	assert.equal(openspecSetupGuard("echo x > openspec/specs/a/spec.md"), null, "writing the baseline stays free until the switch is on — the doctor names the mismatch");
	assert.equal(openspecSetupGuard("git commit -m 'run openspec init later'"), null, "quoted prose is no invocation");
});

test("a commit that only folds the baseline is release prep in an openspec project", () => {
	const cfg = { ...DEFAULTS, specs: "openspec" as const, versioning: { ...DEFAULTS.versioning, file: "package.json" } };
	assert.ok(prepOnlyChange(cfg, ["openspec/specs/ui-theme/spec.md", "package.json"]));
	assert.ok(!prepOnlyChange({ ...cfg, specs: undefined }, ["openspec/specs/ui-theme/spec.md"]));
	assert.ok(!prepOnlyChange(cfg, ["openspec/specsx/a.md"]));
});

test("a brief under 30 words is thin: the plan stage clarifies before drafting", () => {
	assert.equal(thinBrief("Users need to log in."), 5);
	assert.equal(thinBrief("_(the issue has no description)_"), 0);
	assert.equal(thinBrief("Jira: [DEV-1](https://x.atlassian.net/browse/DEV-1) fix it"), 3, "links are not words of the brief");
	assert.equal(thinBrief(Array.from({ length: 30 }, (_, i) => `word${i}`).join(" ")), null);
});

test("a baseline capture only ADDs requirements, and its branch may carry the baseline and release prep alone", () => {
	const files = change();
	assert.deepEqual(changeErrors(files, { baseline: true }).errors, []);
	const mod = { ...files, "specs/auth/spec.md": "## MODIFIED Requirements\n\n### Requirement: Login\nUsers SHALL log in.\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n" };
	assert.match(changeErrors(mod, { baseline: true }).errors.join("\n"), /a baseline capture only ADDs requirements — MODIFIED "auth\/Login"/);
	assert.match(changeErrors(files, { baseline: true }).warn.join(""), /prefer run and test steps/);
	const cfg = { ...DEFAULTS, versioning: { ...DEFAULTS.versioning, file: "package.json" } };
	assert.deepEqual(baselineStray(cfg, ["openspec/specs/ui/spec.md", "CHANGELOG.md", "package.json", "package-lock.json", "src/app.ts"]), ["src/app.ts"]);
	assert.ok(noDeployPath(cfg, "openspec/specs/ui/spec.md"), "spec text needs no deploy");
});

test("task progress counts tasks.md boxes outside fences; nested image refs render relative to plan/", () => {
	const files = change();
	assert.deepEqual(taskProgress(files), { total: 1, open: ["1.1 Add the toggle and verify with a test"] });
	assert.equal(openTasksNote(files), "1 of 1 task open in plan/tasks.md: 1.1 Add the toggle and verify with a test");
	const done = { ...files, "tasks.md": files["tasks.md"].replace("- [ ] 1.1", "- [x] 1.1").replace("```flow-verify", "```flow-verify\n- [ ] not a task") };
	assert.deepEqual(taskProgress(done), { total: 1, open: [] });
	assert.equal(openTasksNote(done), "");
	const img = { ...files, "specs/ui-theme/spec.md": `${files["specs/ui-theme/spec.md"]}\n![dark](../../mockups/dark.png) ![x](https://e.com/a.png) ![up](../../../out.png)\n` };
	const md = renderChange(img);
	assert.match(md, /!\[dark\]\(mockups\/dark\.png\)/);
	assert.match(md, /!\[x\]\(https:\/\/e\.com\/a\.png\)/);
	assert.match(md, /!\[up\]\(\.\.\/\.\.\/\.\.\/out\.png\)/, "a ref leaving plan/ is left as written");
});
