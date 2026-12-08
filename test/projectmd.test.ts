import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULTS } from "../src/core.ts";
import { buildConfig } from "./util/config.ts";
import { applyAnswers, buildDraft, doctorFindings, lineDiff, parseAnswers, setPlaybookCheck, emptyFeatureDirs, ghostFeatureDirs, loadProject, mdDigest, mdToConfig, parseProjectMd, setPlaybookKey } from "../src/projectmd.ts";

const MD = `# dev-flow

## global
\`\`\`flow
defaultBranch = trunk
mainHook = no
mockupGlobs = *.png, *.jpg
\`\`\`

## plan
- [ ] mockups rendered
Plan must list rollback steps.

## implement
\`\`\`flow
test = npm test
run = npm run dev
\`\`\`
\`\`\`flow-check overflow
node scripts/check-overflow.mjs
\`\`\`
- [ ] visual pass at both widths
Prefer feature flags for risky paths.

## release
version rules here
\`\`\`flow
versionFile = VERSION
versionTag = {version}
\`\`\`
`;

test("parseProjectMd: tiers, key maps, prose per stage", () => {
	const p = parseProjectMd(MD);
	assert.equal(p.hard.length, 0);
	assert.equal(p.warn.length, 0);
	assert.equal(p.flow.global.defaultBranch, "trunk");
	assert.equal(p.flow.implement["commands.test"], "npm test");
	assert.equal(p.flow.release["versioning.file"], "VERSION");
	assert.deepEqual(p.checks, [{ name: "overflow", cmd: "node scripts/check-overflow.mjs" }]);
	assert.deepEqual(p.checklist.plan, [{ text: "mockups rendered", uiOnly: false }]);
	assert.deepEqual(p.checklist.implement, [{ text: "visual pass at both widths", uiOnly: false }]);
	assert.equal(p.prose.implement, "Prefer feature flags for risky paths.");
	assert.equal(p.prose.release, "version rules here");
});

test("mdToConfig: normalization and tier-1 checkList build", () => {
	const cfg = mdToConfig(parseProjectMd(MD));
	assert.equal(cfg.defaultBranch, "trunk");
	assert.equal(cfg.mainHook, false);
	assert.deepEqual(cfg.mockupGlobs, ["*.png", "*.jpg"]);
	assert.deepEqual(cfg.checkList.map((c) => c.name), ["test", "overflow"]);
	assert.equal(cfg.versioning.pattern, "{version}");
	assert.equal(mdToConfig(parseProjectMd("## global\n```flow\nforge = gitlab\n```\n")).forge, "gitlab", "the forge key configures release machinery");
});

test("parseProjectMd: warnings and hard errors", () => {
	const warns = parseProjectMd("## bogus\n\n## implement\n```flow\nnonsense = x\n```\n");
	assert.ok(warns.warn.some((w) => w.includes('unknown stage "bogus"')));
	assert.ok(warns.warn.some((w) => w.includes('unknown key "nonsense"')));
	assert.equal(warns.hard.length, 0);
	const bad = parseProjectMd("## implement\n```flow\nnot a pair\n```\n```flow-check\nx\n```\n");
	assert.equal(bad.hard.length, 2);
	assert.ok(parseProjectMd("## implement\n```flow\nx = y").hard.some((h) => h.includes("unterminated")));
});

test("flow-check outside implement warns; empty body is hard", () => {
	assert.ok(parseProjectMd("## plan\n```flow-check x\ncmd\n```\n").warn.some((w) => w.includes("## implement")));
	// under ## release a flow-check is an after-merge check: kept apart from the tier-1 list, run by flow finish
	const rel = parseProjectMd("## implement\n```flow-check unit\nnpm test\n```\n## release\n```flow-check deployed\nmake deploy-check\n```\n");
	assert.deepEqual(rel.warn, []);
	assert.deepEqual(rel.releaseChecks, [{ name: "deployed", cmd: "make deploy-check" }]);
	assert.deepEqual(rel.checks.map((c) => c.name), ["unit"]);
	assert.ok(parseProjectMd("## implement\n```flow-check x\n\n```\n").hard.some((h) => h.includes("empty")));
});

function fixtureRoot(files: Record<string, string>): string {
	const dir = mkdtempSync(path.join(tmpdir(), "pm-"));
	for (const [name, content] of Object.entries(files)) {
		const p = path.join(dir, name);
		mkdirSync(path.dirname(p), { recursive: true });
		writeFileSync(p, content);
	}
	return dir;
}

test("doctorFindings: drift, missing manifest, no health check", () => {
	const root = fixtureRoot({ "package.json": '{"name":"x","scripts":{"test":"vitest"},"version":"1.0.0"}', VERSION: "9.9.9" });
	const cfg = mdToConfig(parseProjectMd(MD));
	const md = parseProjectMd(MD);
	const f = doctorFindings(root, cfg, md);
	assert.ok(f.some((x) => x.includes('runs "run dev"')), "npm run dev drift detected");
	assert.ok(f.some((x) => x.includes("missing file scripts/check-overflow.mjs")));
	assert.ok(f.some((x) => x.includes("no tier-1 health check")), "run configured, health absent");
	assert.ok(!f.some((x) => x.includes("versioning.file")), "VERSION exists → no finding");
	const broken = doctorFindings(fixtureRoot({ "package.json": "{}" }), { ...cfg }, md);
	assert.ok(broken.some((x) => x.includes("does not exist")), "VERSION missing in second fixture");
});

test("doctorFindings: a dev deploy with no health probe cannot be proven by verify", () => {
	const root = fixtureRoot({});
	const bare = doctorFindings(root, buildConfig({ commands: { test: "npm test", dev: "docker compose up -d ." } }), null);
	assert.ok(bare.some((f) => f.includes("dev deploy configured but no health check")), "nothing re-probes the recreated container");
	const probed = doctorFindings(root, buildConfig({ commands: { test: "npm test", dev: "docker compose up -d .", health: "curl -fs localhost:3000/healthz" } }), null);
	assert.equal(probed.some((f) => f.includes("dev deploy configured but no health check")), false, "a configured probe satisfies it");
});

test("doctorFindings: an openspec/ folder the playbook never switched on is a finding, both ways round", () => {
	// lettuce: openspec/ was written by hand in a --docs flow and the key never set — every later flow planned
	// plan.md, no delta folded, and nothing guarded the baseline, with no word from dev-flow
	const half = fixtureRoot({ "openspec/config.yaml": "schema: spec-driven\n" });
	const off = doctorFindings(half, { ...buildConfig({ commands: { test: "npm test" } }), specs: "plan" as const }, null);
	assert.ok(off.some((f) => f.includes("does not say specs = openspec") && f.includes("flow init --answers specs=openspec")), "names the switch and how to flip it");
	const on = doctorFindings(half, { ...buildConfig({ commands: { test: "npm test" } }), specs: "openspec" as const }, null);
	assert.ok(!on.some((f) => f.includes("does not say specs = openspec")), "switched on: no mismatch");
	assert.ok(on.some((f) => f.includes(".gitignore does not list openspec/changes/")), "the existing on-side check still runs");
	const none = doctorFindings(fixtureRoot({}), buildConfig({ commands: { test: "npm test" } }), null);
	assert.ok(!none.some((f) => f.includes("specs = openspec")), "a repo without openspec/ hears nothing");
});

test("loadProject: project.md is the only config source", () => {
	const root = fixtureRoot({ ".dev-flow/project.md": MD });
	assert.equal(loadProject(path.join(root, ".dev-flow")).cfg.defaultBranch, "trunk", "md drives config");
	const plain = fixtureRoot({ ".dev-flow/other.txt": "x" });
	assert.equal(loadProject(path.join(plain, ".dev-flow")).cfg.defaultBranch, "main", "without project.md the defaults stand");
});

test("buildDraft: detection-driven", () => {
	const det = { report: [], partial: { defaultBranch: "master", commands: { test: "detected-test" }, versioning: { file: "Cargo.toml" } } };
	const fresh = buildDraft(det);
	assert.match(fresh, /defaultBranch = master/);
	assert.match(fresh, /test = detected-test/);
	assert.match(fresh, /versionFile = Cargo.toml/);
	assert.ok(!fresh.includes("```flow-check"), "no phantom health placeholder in fresh drafts");
	assert.match(fresh, /optional tier-1/, "hint where a health check would go");
	const withHealth = buildDraft({ ...det, partial: { ...det.partial, commands: { health: "curl -sf :4000/health" } } });
	assert.match(withHealth, /```flow-check health\ncurl -sf :4000\/health/, "a detected health probe becomes the health block");
});

test("parseProjectMd: (ui) marker splits tier-2 items", () => {
	const p = parseProjectMd("## plan\n- [ ] (ui) mockups only\n- [ ] both\n");
	assert.deepEqual(p.checklist.plan, [{ text: "mockups only", uiOnly: true }, { text: "both", uiOnly: false }]);
});

test("parseProjectMd: (versioned) marks an item that stands down on a --no-version flow, in any order with (ui) (#166)", () => {
	const p = parseProjectMd("## release\n- [ ] (versioned) image tag matches\n- [ ] (ui) (versioned) served bundle\n- [ ] always\n");
	assert.deepEqual(p.checklist.release, [
		{ text: "image tag matches", uiOnly: false, versionedOnly: true },
		{ text: "served bundle", uiOnly: true, versionedOnly: true },
		{ text: "always", uiOnly: false },
	]);
});

test("## pre-release parses like release: keys, checklist, prose", () => {
	const p = parseProjectMd("# dev-flow\n\n## pre-release\nreview policy prose\n```flow\nversionFile = pyproject.toml\nchangelog = CHANGES.md\n```\n- [ ] version chosen with operator\n");
	assert.equal(p.hard.length, 0);
	assert.equal(p.warn.length, 0, "pre-release must be a known stage");
	assert.equal(p.flow["pre-release"]["versioning.file"], "pyproject.toml");
	assert.equal(p.flow["pre-release"]["release.changelog"], "CHANGES.md");
	assert.deepEqual(p.checklist["pre-release"], [{ text: "version chosen with operator", uiOnly: false }]);
	assert.equal(p.prose["pre-release"], "review policy prose");
	assert.equal(mdToConfig(p).versioning.file, "pyproject.toml");
	assert.match(buildDraft({ report: [], partial: { defaultBranch: "main", commands: {} } }), /## pre-release/, "draft template has the new stage");
	assert.match(buildDraft({ report: [], partial: { defaultBranch: "main", commands: {}, forge: "gitlab" } }), /forge = gitlab/, "the detected forge rides into the draft");
});

test("healthWait: the playbook knob parses to a number (#42)", () => {
	const md = "## implement\n```flow\ntest = npm test\nhealthWait = 45\n```\n";
	assert.equal(mdToConfig(parseProjectMd(md)).healthWait, 45);
	assert.equal(mdToConfig(parseProjectMd("## implement\n```flow\nhealthWait = soon\n```\n")).healthWait, 30, "junk falls back to the default");
});

test("mdToConfig: release.releases toggles forge release creation", () => {
	assert.equal(mdToConfig(parseProjectMd("## release\n```flow\nversionFile = package.json\nreleases = false\n```\n")).release.releases, false);
	assert.equal(mdToConfig(parseProjectMd("## release\n```flow\nreleases = no\n```\n")).release.releases, false);
	assert.equal(mdToConfig(parseProjectMd("## release\n```flow\nreleases = yes\n```\n")).release.releases, true);
	assert.equal(mdToConfig(parseProjectMd("# dev-flow\n")).release.releases, true);
	assert.ok(parseProjectMd("## release\n```flow\ngithub = false\n```\n").warn.some((w) => w.includes('unknown key "github"')), "the retired alias is an unknown key");
	const bogus = mdToConfig(parseProjectMd("## global\n```flow\nforge = bitbucket\n```\n"));
	assert.ok(doctorFindings(mkdtempSync(path.join(tmpdir(), "forge-")), bogus, null).some((x) => x.includes('forge "bitbucket" is invalid')), "an unknown forge is a doctor finding");
});

test("mdToConfig: release.artifact key; doctor flags an empty tier-1", () => {
	assert.equal(mdToConfig(parseProjectMd("## release\n```flow\nartifact = docker manifest inspect app:{tag}\n```\n")).release.artifact, "docker manifest inspect app:{tag}");
	const emptyDir = mkdtempSync(path.join(tmpdir(), "pdf-doctor-"));
	assert.ok(doctorFindings(emptyDir, buildConfig({}), null).some((f) => f.includes("gates nothing")));
	const withTest = mdToConfig(parseProjectMd("## implement\n```flow\ntest = x\n```\n"));
	assert.equal(doctorFindings(emptyDir, withTest, null).some((f) => f.includes("gates nothing")), false);
});

test("mdDigest: human phase-grouped summary with real values, nothing truncated", () => {
	const d = mdDigest("# dev-flow\n\n## global\n```flow\ndefaultBranch = main\n```\n\n## implement\n```flow\ntest = npm test\ndev = docker compose up -d\n```\n\n- [ ] visual pass at both widths\n\nreal data required before shipping\n\n## release\n```flow\nversionFile = package.json\nversionTag = v{version}\n```\n");
	assert.match(d, /^General — default branch: main$/m);
	assert.match(d, /Implement — test: "npm test" · dev deploy: "docker compose up -d" · manual check: "visual pass at both widths" · guidance: "real data required before shipping"/);
	assert.match(d, /Release — version in package\.json → tag v\{version\} · forge release: created automatically \(gh\/glab\) · artifact check: none set/);
	assert.ok(!d.includes("set:") && !/\bprose\b/.test(d), "no internal notation left");
	assert.match(d, /nothing is executed or uploaded now/);
});

test("mdDigest shows ## pre-release — the draft writes the version rules there", () => {
	const d = mdDigest("# dev-flow\n\n## pre-release\n\n```flow\nversionFile = package.json\nversionTag = v{version}\n```\n\n- [ ] changelog entry reviewed\n");
	assert.match(d, /Pre-release — version in package\.json → tag v\{version\}/, "the version rules are the point of the dialog");
	assert.match(d, /manual check: "changelog entry reviewed"/, "and its checklist item is not silently dropped");
});

test("project.md HTML comments are operator notes, not injected stage guidance", () => {
	const p = parseProjectMd("## implement\n\n```flow\ntest = npm test\n```\n\n<!-- tier-3: standing guidance for this stage -->\n\nalways run the migration before verify\n");
	assert.equal(p.prose.implement, "always run the migration before verify", "real prose still gets injected");
});

// ---------------------------------------------------------------- flow-guard block

const GUARD_LINES = [
	"```flow-guard",
	"deny    \\bgit\\b[^]*--force(?!\\w)              :: history stays linear",
	"confirm \\bgit\\b[^]*\\bworktree remove\\b       :: a script checks PR state first",
	"protect docker/.env                             :: gitignored live secrets",
	"forbid  docker/secrets                          :: gitignored secret storage",
	"```",
];
const GUARD_MD = ["# dev-flow", "", "## global", "", ...GUARD_LINES, ""].join("\n");

test("flow-guard block: each verb maps to its rule list", () => {
	const p = parseProjectMd(GUARD_MD);
	assert.deepEqual(p.hard, []);
	assert.deepEqual(p.warn, []);
	assert.deepEqual(p.guard.deny, [{ pattern: "\\bgit\\b[^]*--force(?!\\w)", why: "history stays linear" }]);
	assert.equal(p.guard.confirm.length, 1);
	assert.equal(p.guard.protect[0].pattern, "docker/.env");
	assert.equal(p.guard.forbid[0].pattern, "docker/secrets");
	assert.equal(p.guard.forbid[0].why, "gitignored secret storage", "reason is free text");
	const cfg = mdToConfig(p);
	assert.equal(cfg.guard.deny[0].why, "history stays linear");
	assert.equal(mdToConfig(parseProjectMd("## global\n")).guard.forbid.length, 0, "no flow-guard block, no rules");
});

test("flow-guard block: hard findings and warnings", () => {
	assert.ok(parseProjectMd("## global\n```flow-guard\nprotect docker/.env* :: secrets and backups\n```\n").warn.length === 0, "a basename glob is the supported shape (#87)");
	assert.ok(parseProjectMd("## global\n```flow-guard\nforbid docker/*/keys :: x\n```\n").warn.some((w) => w.includes("guards nothing")), "a glob outside the last segment names one literal path — say so");
	assert.ok(parseProjectMd("## global\n```flow-guard\ndeny git push :: \n```\n").hard.length === 0, "empty reason is allowed (free text)");
	assert.ok(parseProjectMd("## global\n```flow-guard\ndeny git push\n```\n").hard.some((h) => h.includes("::")), "missing separator is hard");
	assert.ok(parseProjectMd("## global\n```flow-guard\ndeny    :: why\n```\n").hard.some((h) => h.includes("no pattern")), "empty pattern is hard");
	assert.ok(parseProjectMd("## global\n```flow-guard\ndeny (unclosed[ :: why\n```\n").hard.some((h) => h.includes("regular expression")), "bad regex is hard so init --write refuses");
	assert.ok(parseProjectMd("## global\n```flow-guard\nblock docker/.env :: why\n```\n").warn.some((w) => w.includes('unknown flow-guard verb "block"')), "unknown verb warns");
	assert.ok(!parseProjectMd("## global\n```flow-guard\nblock docker/.env :: why\n```\n").hard.length, "unknown verb is not a hard finding");
});

test("flow-guard rules belong to ## global — a stage-scoped block warns and applies nothing", () => {
	const p = parseProjectMd(["## implement", ...GUARD_LINES, ""].join("\n"));
	assert.ok(p.warn.some((w) => w.includes("flow-guard rules belong to ## global")), p.warn.join("; "));
	assert.deepEqual(p.guard.deny, []);
	assert.equal(mdToConfig(p).guard.forbid.length, 0);
});

test("flow-guard acceptance: the adopting project's real rule set parses clean", () => {
	const md = [
		"# dev-flow",
		"",
		"## global",
		"",
		"```flow-guard",
		"deny    \\bgit\\b[^\\n]*--force(?!\\w)                        :: history stays linear — PRs squash-merge, update a branch by merging main into it",
		"deny    \\bgit\\b[^\\n]*\\bpush\\b(?!\\w)[^\\n]*\\s-f(?!\\w)        :: the short spelling of the force push above",
		"deny    \\bgit\\b[^\\n]*\\bworktree\\s+prune\\b                 :: prunes other sessions' worktrees",
		"confirm \\bgit\\b[^\\n]*\\bworktree remove\\b                  :: a script checks PR state and live sessions first",
		"confirm \\bgit\\b[^\\n]*\\bbranch\\s+(?:-d\\b|--delete\\b)        :: report the branch instead; a checked script does the checking",
		"confirm \\bgit\\b[^\\n]*\\bbranch\\s+(?:-D\\b|--delete\\s+--force|--force\\s+--delete) :: deletes a squash-merged branch that git cannot see as merged",
		"confirm \\bgh\\b[^\\n]*\\bpr\\s+merge\\b                        :: the operator merges, or names this specific PR",
		"confirm \\bgh\\b[^\\n]*\\bpr\\s+review\\b[^\\n]*(?:--approve|\\bapprove\\b) :: an approval is a human statement that they ran it",
		"confirm \\bgh\\b[^\\n]*\\bapi\\b[^\\n]*\\/merges?\\b              :: the same merge through the raw API",
		"confirm \\bdocker\\b[^\\n]*\\bcompose\\b[^\\n]*\\b(?:rm|down|stop|kill)\\b :: stops running containers",
		"confirm \\bdocker\\b[^\\n]*\\bcompose\\b[^\\n]*\\brestart\\b      :: drops a permanent upstream connection and any turn in flight",
		"confirm \\bdocker\\b[^\\n]*\\bcompose\\b[^\\n]*\\bup\\b[^\\n]*(?:^|\\s)app-server(?=\\s|$) :: service shares a network namespace with two others",
		"protect docker/.env                                       :: gitignored live secrets — never echo the values",
		"forbid  docker/secrets                                    :: gitignored secret storage",
		"```",
		"",
	].join("\n");
	const p = parseProjectMd(md);
	assert.deepEqual(p.hard, []);
	assert.deepEqual(p.warn, []);
	assert.deepEqual([p.guard.deny.length, p.guard.confirm.length, p.guard.protect.length, p.guard.forbid.length], [3, 9, 1, 1]);
	for (const r of [...p.guard.deny, ...p.guard.confirm]) new RegExp(r.pattern); // every rule compiles
});

test("doctorFindings probes only root-relative paths — worktree-relative ones are not its business", () => {
	const root = fixtureRoot({ "package.json": '{"name":"x","version":"1.0.0"}' });
	const wtRelative = mdToConfig(parseProjectMd("## implement\n```flow\ntest = cp -n ../../docker/.env .\n```\n"));
	assert.ok(!doctorFindings(root, wtRelative, null).some((f) => f.includes("missing file")), "a path above the repo root is resolved by the shell in the gate cwd");
	const rootRelative = mdToConfig(parseProjectMd("## implement\n```flow\ntest = node scripts/nope.mjs\n```\n"));
	assert.ok(doctorFindings(root, rootRelative, null).some((f) => f.includes("missing file scripts/nope.mjs")), "root-relative probes still work");
});

const GHOST_STATE = '{"slug":"live","stage":"implement","ui":false,"branch":"","worktree":"","createdAt":"","approvals":{},"checks":{}}';

test("ghostFeatureDirs: a plan/ with no flow state is a ghost, everything else is not", () => {
	const root = fixtureRoot({
		".dev-flow/project.md": "# dev-flow\n",
		".dev-flow/closed/plan/plan.md": "# plan\n",
		".dev-flow/live/plan/plan.md": "# plan\n",
		".dev-flow/live/state.json": GHOST_STATE,
		".dev-flow/bare/readme.txt": "x",
	});
	assert.deepEqual(ghostFeatureDirs(root), [".dev-flow/closed"]);
	const f = doctorFindings(root, mdToConfig(parseProjectMd("# dev-flow\n")), null);
	assert.ok(f.some((x) => x.includes(".dev-flow/closed has a plan/ but no state.json")), f.join("; "));
	assert.ok(!f.some((x) => x.includes("live")), "a live feature is never a ghost");
	assert.deepEqual(ghostFeatureDirs(mkdtempSync(path.join(tmpdir(), "nodf-"))), [], "no .dev-flow at all, no ghosts");
});

test("emptyFeatureDirs: a dir with no file anywhere inside is named and swept; anything holding a file is not (gh#282)", () => {
	const root = fixtureRoot({
		".dev-flow/project.md": "# dev-flow\n",
		".dev-flow/closed/plan/plan.md": "# plan\n",
		".dev-flow/live/state.json": GHOST_STATE,
		".dev-flow/bare/readme.txt": "x",
	});
	mkdirSync(path.join(root, ".dev-flow", "shell"));
	mkdirSync(path.join(root, ".dev-flow", "nested", "tmp", "x"), { recursive: true });
	assert.deepEqual(emptyFeatureDirs(root).sort(), [".dev-flow/nested", ".dev-flow/shell"]);
	assert.deepEqual(emptyFeatureDirs(root, 60_000), [], "a dir created just now is too young to sweep");
	assert.deepEqual(emptyFeatureDirs(root, 60_000, Date.now() + 120_000).sort(), [".dev-flow/nested", ".dev-flow/shell"]);
	const f = doctorFindings(root, mdToConfig(parseProjectMd("# dev-flow\n")), null);
	assert.ok(f.some((x) => x.includes(".dev-flow/shell is an empty feature dir")), f.join("; "));
	assert.ok(!f.some((x) => x.includes("bare")), "a dir holding a file is neither empty nor a ghost");
});

test("bashTimeout knob: require opts into the refusal, junk keeps the silent default", () => {
	assert.equal(mdToConfig(parseProjectMd("## global\n```flow\nbashTimeout = require\n```\n")).bashTimeout, "require");
	assert.equal(mdToConfig(parseProjectMd("## global\n```flow\ndefaultBranch = main\n```\n")).bashTimeout, "inject", "no key means the default timeout is armed silently — no refusal");
	const junk = parseProjectMd("## global\n```flow\nbashTimeout = maybe\n```\n");
	assert.ok(junk.warn.some((w) => w.includes('bashTimeout = "maybe"')), "a junk mode is reported, not silently obeyed");
	assert.equal(mdToConfig(junk).bashTimeout, "inject", "and the default stands");
	assert.match(mdDigest("## global\n```flow\nbashTimeout = inject\n```\n"), /shell-call timeout mode/, "the init digest names the knob");
});

/* ------------------------------------------------------------- merge policy */

test("merge policy parses under release and pre-release; ## global does not take release keys", () => {
	assert.equal(mdToConfig(parseProjectMd("# d\n\n## release\n\n```flow\nmerge = squash\n```\n")).release.merge, "squash");
	assert.equal(mdToConfig(parseProjectMd("# d\n\n## pre-release\n\n```flow\nmerge = rebase\n```\n")).release.merge, "rebase", "the release keys are accepted under both sections");
	const global = parseProjectMd("# d\n\n## global\n\n```flow\nrelease.merge = any\n```\n");
	assert.equal(mdToConfig(global).release.merge, undefined);
	assert.ok(global.warn.some((w) => w.includes('unknown key "release.merge"')), "the retired alias warns");
});

test("a junk merge value warns instead of silently meaning no policy", () => {
	const p = parseProjectMd("# d\n\n## release\n\n```flow\nmerge = fast-forward\n```\n");
	assert.equal(p.hard.length, 0);
	assert.match(p.warn.join(" "), /merge = "fast-forward" — expected squash, merge, rebase or any/);
	assert.equal(mdToConfig(p).release.merge, undefined, "nothing is stored, so the doctor and flow start keep asking");
});

test("release yolo = until-release parses; a junk value warns and keeps the default (gh#176)", () => {
	assert.equal(mdToConfig(parseProjectMd("# d\n\n## release\n\n```flow\nyolo = until-release\n```\n")).release.yolo, "until-release");
	const junk = parseProjectMd("# d\n\n## release\n\n```flow\nyolo = never\n```\n");
	assert.match(junk.warn.join(" "), /yolo = "never" — expected all or until-release, keeping all/);
	assert.equal(mdToConfig(junk).release.yolo, undefined);
});

test("mdDigest renders the merge policy; buildDraft asks instead of inventing one", () => {
	assert.match(mdDigest("# d\n\n## release\n\n```flow\nmerge = squash\n```\n"), /merge policy: squash/);
	const det = { report: [], missing: [], partial: { defaultBranch: "main", commands: {}, versioning: { file: "package.json" } } };
	const fresh = buildDraft(det as never);
	assert.match(fresh, /<!-- merge = squash \| merge \| rebase/);
	assert.doesNotMatch(fresh, /```flow\nmerge = /, "detection never invents a policy");
});

test("doctor flags a missing merge policy and one that cannot be proven", () => {
	const md = parseProjectMd("# d\n\n## release\n\n```flow\nmerge = squash\n```\n");
	assert.ok(doctorFindings(process.cwd(), { ...structuredClone(DEFAULTS) }, null).some((f) => f.startsWith("no merge policy")), "a repo that never answered is a finding");
	const self = { ...structuredClone(DEFAULTS), forge: "self", release: { ...DEFAULTS.release, merge: "squash" as const } };
	assert.match(doctorFindings(process.cwd(), self, md).join("\n"), /merge = squash is not provable on forge = self/);
	const gh = { ...structuredClone(DEFAULTS), forge: "github", release: { ...DEFAULTS.release, merge: "squash" as const } };
	assert.ok(!doctorFindings(process.cwd(), gh, md).some((f) => /provable/.test(f)), "with a forge to ask, the policy is provable");
});

test("setPlaybookKey inserts, replaces and opens a block — and never touches anything else", () => {
	const withBlock = "# d\n\n## release\n\n```flow\nversionFile = package.json\n```\n\n- [ ] some item\n";
	const ins = setPlaybookKey(withBlock, "release", "merge", "squash");
	assert.equal("error" in ins, false);
	assert.match((ins as { text: string }).text, /```flow\nmerge = squash\nversionFile = package.json/);
	assert.match((ins as { text: string }).text, /- \[ \] some item/, "hand-written checklist items survive the write");
	// idempotent: an update replaces, it never stacks a second key
	const again = setPlaybookKey((ins as { text: string }).text, "release", "merge", "merge");
	assert.match((again as { text: string }).text, /merge = merge\nversionFile/);
	assert.equal((again as { text: string }).text.split("merge = ").length - 1, 1, "exactly one merge line");
	assert.match((again as { where: string }).where, /replaced the value/);
	// no flow block yet: one is opened under the heading
	const noBlock = "# d\n\n## release\n\nProse only.\n";
	assert.match((setPlaybookKey(noBlock, "release", "merge", "any") as { text: string }).text, /## release\n\n```flow\nmerge = any\n```\n\nProse only\./);
	// no ## release section at all: one is appended, and everything above it stays untouched
	const created = setPlaybookKey("# d\n\n## implement\n\nprose\n", "release", "merge", "squash") as { text: string; where: string };
	assert.match(created.text, /prose\n\n## release\n\n```flow\nmerge = squash\n```\n$/);
	assert.match(created.where, /section was created/);
});

test("mdToConfig: one check per name — an explicit flow-check block wins over the shorthand key", () => {
	const cfg = mdToConfig(parseProjectMd("# dev-flow\n\n## implement\n\n```flow\ntest = npm test\nhealth = curl -sf :1/a\n```\n\n```flow-check health\ncurl -sf :2/b\n```\n"));
	assert.deepEqual(cfg.checkList.map((c) => `${c.name}=${c.cmd}`), ["test=npm test", "health=curl -sf :2/b"]);
});

test("buildDraft: the mockup item applies to --ui features only", () => {
	const draft = buildDraft({ report: [], partial: { defaultBranch: "main", commands: {} } });
	assert.match(draft, /- \[ \] \(ui\) rendered mockups attached/);
	assert.equal(mdToConfig(parseProjectMd(draft)).checklist.plan?.[0]?.uiOnly, true);
});

test("buildDraft never invents a version file, and the run-locally item is UI-only", () => {
	const draft = buildDraft({ report: [], partial: { defaultBranch: "main", commands: {} } });
	assert.doesNotMatch(draft, /^versionFile = /m, "no manifest detected → no versionFile key pointing at a missing file");
	assert.match(draft, /<!-- versionFile = /);
	assert.match(draft, /- \[ \] \(ui\) app runs locally/);
	assert.equal(doctorFindings(process.cwd(), mdToConfig(parseProjectMd(draft)), parseProjectMd(draft)).filter((f) => f.includes("versioning.file")).length, 0);
});

test("buildDraft carries detected checks, guards, tag pattern and changelog", () => {
	const draft = buildDraft({ report: [], partial: { defaultBranch: "main", commands: { test: "npm test" }, versioning: { file: "package.json" }, versionTag: "{version}", changelog: "CHANGES.md", checks: { lint: "npm run lint" }, guards: ["protect .env* :: secrets"] } });
	const p = parseProjectMd(draft);
	assert.equal(p.hard.length, 0, p.hard.join("; "));
	assert.ok(p.checks.some((c) => c.name === "lint" && c.cmd === "npm run lint"));
	assert.equal(p.guard.protect[0]?.pattern, ".env*");
	assert.equal(mdToConfig(p).versioning.pattern, "{version}");
	assert.equal(mdToConfig(p).release.changelog, "CHANGES.md");
	assert.match(mdDigest(draft), /safety rules: protect \.env\*/);
});

test("parseAnswers + applyAnswers: targeted edits, unknown keys refused, draft hints dropped", () => {
	assert.match(parseAnswers(["bogus=1"]).errors[0], /unknown answer key "bogus"/);
	assert.match(parseAnswers(["no-equals"]).errors[0], /not key=value/);
	const draft = buildDraft({ report: [], partial: { defaultBranch: "main", commands: { test: "npm test" } } });
	const { answers } = parseAnswers(["merge=squash", "forge=github", "versionFile=VERSION", "check.lint=npm run lint", "# a comment", "test=npm run test:unit"]);
	const r = applyAnswers(draft, answers);
	const cfg = mdToConfig(parseProjectMd(r.text));
	assert.equal(cfg.release.merge, "squash");
	assert.equal(cfg.forge, "github");
	assert.equal(cfg.versioning.file, "VERSION");
	assert.equal(cfg.commands.test, "npm run test:unit");
	assert.ok(cfg.checkList.some((c) => c.name === "lint"));
	assert.doesNotMatch(r.text, /<!-- merge = /, "the 'flow start asks' hint is gone once answered");
	assert.doesNotMatch(r.text, /<!-- versionFile = /);
	assert.match(r.text, /- \[ \] \(ui\) rendered mockups/, "hand-written lines survive");
	assert.equal(r.changes.length, 5);
	// a version key already under ## release stays there instead of being duplicated under ## pre-release
	const legacy = "# d\n\n## release\n\n```flow\nversionFile = package.json\n```\n";
	const moved = applyAnswers(legacy, [["versionFile", "VERSION"]]).text;
	assert.equal(moved.split("versionFile").length - 1, 1);
	assert.equal(mdToConfig(parseProjectMd(moved)).versioning.file, "VERSION");
});

test("setPlaybookCheck replaces, appends and removes a named block", () => {
	const md = "# d\n\n## implement\n\n```flow\ntest = t\n```\n\n- [ ] item\n\n## release\n";
	const add = setPlaybookCheck(md, "lint", "eslint .").text;
	assert.match(add, /```flow\ntest = t\n```\n\n```flow-check lint\neslint \.\n```/);
	const rep = setPlaybookCheck(add, "lint", "biome check").text;
	assert.equal(rep.split("flow-check lint").length - 1, 1);
	assert.match(rep, /flow-check lint\nbiome check\n/);
	const del = setPlaybookCheck(rep, "lint", "").text;
	assert.doesNotMatch(del, /flow-check lint/);
	assert.match(del, /- \[ \] item/);
});

test("lineDiff shows only what changed", () => {
	assert.equal(lineDiff("a\nb", "a\nb"), "(no changes)");
	const d = lineDiff("a\nb\nc\nd\ne", "a\nb\nX\nd\ne", 0);
	assert.match(d, /- c\n\+ X/);
	assert.doesNotMatch(d, /  a/);
});

test("release version and ask parse; junk values warn and keep the defaults (gh#198)", () => {
	const c = mdToConfig(parseProjectMd("# d\n\n## release\n\n```flow\nversion = unversioned\nask = on-change\n```\n"));
	assert.deepEqual([c.release.version, c.release.ask], ["unversioned", "on-change"]);
	const junk = parseProjectMd("# d\n\n## release\n\n```flow\nversion = sometimes\nask = never\n```\n");
	assert.match(junk.warn.join(" "), /version = "sometimes" — expected ask, versioned or unversioned, keeping ask/);
	assert.match(junk.warn.join(" "), /ask = "never" — expected on-change or always, keeping on-change/);
	assert.deepEqual([mdToConfig(junk).release.version, mdToConfig(junk).release.ask], [undefined, undefined]);
});

test("parseProjectMd: (docs) keeps an implement item on a --docs flow, alongside the other qualifiers (gh#207)", () => {
	const p = parseProjectMd("## implement\n- [ ] (docs) (ui) screenshots in the docs match\n- [ ] plain\n");
	assert.deepEqual(p.checklist.implement, [{ text: "screenshots in the docs match", uiOnly: true, docs: true }, { text: "plain", uiOnly: false }]);
});

test("release.publish: gate or manual; anything else warns and keeps the default", () => {
	assert.equal(mdToConfig(parseProjectMd("## release\n```flow\npublish = manual\n```\n")).release.publish, "manual");
	assert.equal(mdToConfig(parseProjectMd("## release\n```flow\npublish = gate\n```\n")).release.publish, "gate");
	const bad = parseProjectMd("## release\n```flow\npublish = agent\n```\n");
	assert.match(bad.warn.join("\n"), /publish = "agent" — expected gate or manual, keeping gate/);
	assert.equal(mdToConfig(bad).release.publish, undefined);
});

test("an empty value is the opt-out: `key =`, `key = \"\"` and `key = ''` all mean unset (gh#226, gh#229)", () => {
	for (const empty of ["", '""', "''"]) {
		const md = `# dev-flow\n\n## implement\n\n\`\`\`flow\ntest = node --version\nhealth = ${empty}\n\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = any\nchangelog = ${empty}\nreview = ${empty}\n\`\`\`\n`;
		const p = parseProjectMd(md);
		assert.deepEqual(p.hard, [], `${JSON.stringify(empty)}: no parse error`);
		const c = mdToConfig(p);
		assert.equal(c.release.changelog, "", `${JSON.stringify(empty)}: changelog opted out`);
		assert.equal(c.release.review, "", `${JSON.stringify(empty)}: review opted out`);
		assert.equal(c.commands.health, "");
		assert.deepEqual(c.checkList.map((x) => x.name), ["test"], `${JSON.stringify(empty)}: an empty health is no check — never "health: PASS ( )"`);
	}
	// a quoted non-empty value keeps its quotes: only the empty pair is the opt-out
	assert.equal(mdToConfig(parseProjectMd("# d\n\n## release\n\n```flow\nchangelog = \"CHANGES.md\"\n```\n")).release.changelog, '"CHANGES.md"');
});

test("doctor resolves a script against the package.json the command runs in (gh#227)", () => {
	const root = mkdtempSync(path.join(tmpdir(), "df-cd-"));
	mkdirSync(path.join(root, "storefront"), { recursive: true });
	mkdirSync(path.join(root, "backend", "app"), { recursive: true });
	writeFileSync(path.join(root, "package.json"), JSON.stringify({ scripts: { lint: "x" } }));
	writeFileSync(path.join(root, "storefront", "package.json"), JSON.stringify({ scripts: { build: "x" } }));
	writeFileSync(path.join(root, "backend", "app", "package.json"), JSON.stringify({ scripts: { "test:unit": "x" } }));
	const cfg = buildConfig({ commands: { build: "cd storefront && npm run build", test: "cd backend/app && npm run test:unit", run: "npm --prefix storefront run start", setup: "cd $APP && npm run whatever" } });
	const f = doctorFindings(root, cfg, null).filter((x) => /no such script/.test(x));
	assert.deepEqual(f, ['commands.run runs "run start" but storefront/package.json has no such script'], f.join("\n"));
	const root2 = buildConfig({ commands: { build: "npm run build" } });
	assert.match(doctorFindings(root, root2, null).join("\n"), /commands\.build runs "run build" but package\.json has no such script/, "the root is still judged");
});

test("per-flow dev keys parse: devInstance, maxInstances, devTimeout, devFull, the path lists, verifySteps; doctor names a per-flow setup that cannot work", () => {
	const md = "## plan\n```flow\nverifySteps = required\n```\n## implement\n```flow\ntest = t\ndev = up $DEV_FLOW_SUFFIX\ndevFull = full\nport = 8091\ndevInstance = per-flow\nmaxInstances = 3\ndevTimeout = 2700\nnoDeployPaths = docs/** *.md !docker/skills/**\nfullDeployPaths = docker/codex/**, VERSION\n```\n";
	const c = mdToConfig(parseProjectMd(md));
	assert.equal(c.devInstance, "per-flow");
	assert.equal(c.maxInstances, 3);
	assert.equal(c.devTimeout, 2700);
	assert.equal(c.commands.devFull, "full");
	assert.deepEqual(c.noDeployPaths, ["docs/**", "*.md", "!docker/skills/**"]);
	assert.deepEqual(c.fullDeployPaths, ["docker/codex/**", "VERSION"]);
	assert.equal(c.verifySteps, "required");
	assert.ok(doctorFindings(mkdtempSync(path.join(tmpdir(), "pm-")), c, null).some((f) => /per-flow but no devDown/.test(f)));
	assert.equal(mdToConfig(parseProjectMd("## implement\n```flow\ndevInstance = sometimes\n```\n")).devInstance, undefined, "junk is not a mode");
});
