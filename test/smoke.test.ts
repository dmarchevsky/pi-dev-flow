/**
 * Smoke test: wires the real extension against a stub ExtensionAPI and a
 * scratch git repo, proving command routing, gate refusal and tool guards.
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { SessionManager } from "@earendil-works/pi-coding-agent";
import devFlow, { compactionTakeover, reflectSeams, stageWorkerSpawn, testSeams, workerTiming } from "../extensions/dev-flow.ts";
import { CHIP_KEY_HISTORY, nextChipKeys } from "../src/runtime/base.ts";
import { CORE_IN_SUMMARY, STATE_BLOCK_MARK, tagNotesCommand } from "../src/core.ts";
import { publishWait } from "../src/runtime/publish.ts";
import { bindings } from "../src/runtime/base.ts";
import { commandish, viewHeader, type GateView } from "../src/present.ts";
import { MIN_PLAN, change, spec } from "./helpers/spec.ts";
import { baselineMoved, specSyncOwed } from "../src/runtime/ship.ts";
import { catchUp } from "../src/runtime/checks.ts";
import { readState } from "../src/runtime/base.ts";
import { loadProject } from "../src/projectmd.ts";
import { verificationSection } from "../src/runtime/publish.ts";

// a finish in these tests never files a public issue from the operator's own ~/.pi/agent/dev-flow/settings.json
process.env.DEV_FLOW_PLUGIN_FEEDBACK = "ask";

type Handler = (event: { toolName?: string; input?: Record<string, unknown> }, ctx: unknown) => Promise<{ block?: boolean; reason?: string } | undefined>;

interface Stub {
	cmds: Record<string, { handler: (args: string, ctx: unknown) => Promise<void>; complete?: (prefix: string) => unknown }>;
	tools: Record<string, { execute: (...a: unknown[]) => Promise<{ content: [{ text: string }] }> }>;
	handlers: Record<string, Handler[]>;
	/** What the extension recorded with appendEntry — a restored session replays it as its branch. */
	entries: { type: string; customType?: string; data?: unknown }[];
	/** The session display name as last set through pi.setSessionName (undefined = still unnamed). */
	sessionName?: string;
	/** What the extension emitted on pi's event bus (pi-web's channels among them). */
	events: { channel: string; data: unknown }[];
	/** User messages the extension sent on the operator's behalf (a /flow board answer). */
	userMessages: { content: unknown; options?: unknown }[];
}

/** How many operator views the wrapped flow tool checked — the closing test proves the check ran at all. */
let viewsChecked = 0;

// Suite-wide safety net: the real spawn starts a live pi session against the developer's model account. A
// test that reaches it by accident (a flow that picked up friction, say) must fail here instead — tests that
// exercise a worker install their own fake over this.
stageWorkerSpawn.run = async () => { throw new Error("test reached the real stage-worker spawn — stub stageWorkerSpawn.run"); };

/** gh#233: flow release requires a review on record. A test that walks a flow to release is not about the review
 *  step, so the harness stamps one on every pre-release feature right before each release call (the same
 *  shortcut markReflected takes) — makePi({ review: false }) leaves it off for the tests of the requirement. */
function markReviewed(cwd: string) {
	let dir = cwd;
	while (!existsSync(path.join(dir, ".dev-flow", "project.md")) && path.dirname(dir) !== dir) dir = path.dirname(dir);
	const df = path.join(dir, ".dev-flow");
	if (!existsSync(df)) return;
	for (const slug of readdirSync(df)) {
		const f = path.join(df, slug, "state.json");
		if (!existsSync(f)) continue;
		const st = JSON.parse(readFileSync(f, "utf8"));
		if ((st.stage === "implement" || st.stage === "pre-release") && !st.review) writeFileSync(f, JSON.stringify({ ...st, review: { by: "inline", at: "2026-01-01T00:00:00.000Z", verdict: "smoke fixture" } }, null, 2));
	}
}

function makePi(opts: { review?: boolean } = {}): Stub & ((...a: never[]) => void) {
	const autoReview = opts.review !== false;
	const stub = { cmds: {}, tools: {}, handlers: {}, entries: [], events: [], userMessages: [] } as Stub;
	let cmdCtx: { notices?: string[]; sent?: { triggerTurn?: boolean }[] } | undefined; // last command's ctx — sendMessage output lands in its notices
	const api = {
		registerCommand: (n: string, o: unknown) => {
			const cmd = o as { handler: (a: string, c: unknown) => Promise<void>; getArgumentCompletions?: (p: string) => unknown };
			stub.cmds[n] = {
				complete: cmd.getArgumentCompletions,
				handler: async (a: string, c: unknown) => {
					cmdCtx = c as { notices?: string[]; sent?: { triggerTurn?: boolean }[] };
					if (autoReview && n === "flow" && /^(release|verify)(\s|$)/.test(a.trim())) markReviewed((c as { cwd: string }).cwd);
					await cmd.handler(a, c);
				},
			} as never;
		},
		registerTool: (t: { name: string; execute: (...a: unknown[]) => Promise<{ details?: { view?: GateView } }> }) => {
			// every gate this suite drives also proves the operator's view: facts and a question, never a command to type
			const execute = t.execute;
			stub.tools[t.name] = {
				...t,
				execute: async (...a: unknown[]) => {
					const args = (a[1] as { args?: unknown } | undefined)?.args;
					if (autoReview && t.name === "flow" && Array.isArray(args) && (args[0] === "release" || args[0] === "verify")) markReviewed((a[4] as { cwd: string }).cwd);
					const r = await execute(...a);
					const view = r?.details?.view;
					if (view) {
						viewsChecked++;
						const shown = [viewHeader(view), view.stageLine ?? "", ...view.lines, view.ask ?? ""];
						for (const line of shown) assert.ok(!commandish(line), `operator view names a flow command: ${JSON.stringify(line)}`);
					}
					return r;
				},
			} as never;
		},
		on: (e: string, h: Handler) => {
			(stub.handlers[e] ??= []).push(h);
			return () => {};
		},
		registerShortcut: () => {},
		events: {
			emit: (channel: string, data: unknown) => void stub.events.push({ channel, data }),
			on: () => () => {},
		},
		appendEntry: (customType: string, data?: unknown) => {
			stub.entries.push({ type: "custom", customType, data });
		},
		getSessionName: () => stub.sessionName,
		setSessionName: (name: string) => {
			stub.sessionName = name;
		},
		sendUserMessage: (content: unknown, options?: unknown) => void stub.userMessages.push({ content, options }),
		sendMessage: (m: { content: string }, opts?: { triggerTurn?: boolean }) => {
			if (cmdCtx) {
				(cmdCtx.notices ??= []).push(m.content);
				(cmdCtx.sent ??= []).push(opts ?? {});
			}
		},
	};
	devFlow(api as never);
	return stub as never;
}

function makeRepo(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "devflow-"));
	execFileSync("git", ["init", "-b", "main", dir]);
	// a local identity: dev-flow commits the playbook chore itself at flow start, and a scratch repo has no global config
	execFileSync("git", ["-C", dir, "config", "user.email", "t@t"]);
	execFileSync("git", ["-C", dir, "config", "user.name", "t"]);
	writeFileSync(path.join(dir, "README.md"), "# scratch\n");
	// release.changelog is on by default — every test repo has one, entries added per test as needed
	writeFileSync(path.join(dir, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
	const id = ["-c", "user.email=t@t", "-c", "user.name=t"];
	execFileSync("git", ["-C", dir, ...id, "add", "-A"]);
	execFileSync("git", ["-C", dir, ...id, "commit", "-qm", "init"]);
	return dir;
}

/** A minimal initiated playbook: injections, guards and the footer only run where .dev-flow/project.md exists.
 *  merge = any keeps flow start free of the merge-policy question for fixture repos. */
function initPlaybook(repo: string): void {
	mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## release\n\n```flow\nmerge = any\n```\n");
}

function makeCtx(cwd: string, hasUI = false) {
	const notices: string[] = [];
	return { cwd, hasUI, notices, sent: [] as { triggerTurn?: boolean }[], ui: { notify: (m: string) => notices.push(m), confirm: async () => true } };
}

test("bare reflect from the command bar wakes the model; other commands stay display-only", async () => {
	const pi = makePi();
	const repo = makeRepo();
	initPlaybook(repo); // bare reflect needs an initiated repo to print the protocol
	const ctx = makeCtx(repo);
	await pi.cmds.flow.handler("reflect", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /work instruction/, "the reflect protocol rendered");
	assert.equal(ctx.sent.at(-1)?.triggerTurn, true, "bare reflect triggers a model turn — its output is instructions the agent must execute");
	await pi.cmds.flow.handler("reflect some note", ctx);
	assert.notEqual(ctx.sent.at(-1)?.triggerTurn, true, "reflect <note> only queues — no model turn");
	await pi.cmds.flow.handler("status", ctx);
	assert.notEqual(ctx.sent.at(-1)?.triggerTurn, true, "gate output stays display-only");
});

test("pi-web cards: the flow tool's card is registered; /flow board claims a panel card whose answers are the operator's messages", async () => {
	const pi = makePi() as unknown as Stub;
	assert.deepEqual(
		pi.events.filter((e) => e.channel === "pi-web/v1/tool-card").map((e) => e.data),
		[{ tool: "flow", entry: "./web/flow-card.ts" }],
	);
	assert.deepEqual((pi.cmds.flow.complete?.("bo") as { value: string }[]).map((i) => i.value), ["board"], "typing /flow bo offers board");
	const repo = makeRepo();
	initPlaybook(repo);
	await pi.cmds.flow.handler("start demo", makeCtx(repo));
	writeFileSync(path.join(repo, ".dev-flow", "demo", "state.json"), JSON.stringify({ ...JSON.parse(readFileSync(path.join(repo, ".dev-flow", "demo", "state.json"), "utf8")), pendingAsk: "Approve?" }, null, 2));
	let renders = 0;
	let close: () => void = () => {};
	let tuiLines: string[] = [];
	const ctx = {
		...makeCtx(repo, true),
		isIdle: () => true,
		ui: {
			notify: () => {},
			confirm: async () => true,
			setStatus: () => {},
			setWidget: () => {},
			// pi calls the factory and waits for done, as ctx.ui.custom does
			custom: (factory: (tui: unknown, theme: unknown, kb: unknown, done: () => void) => { render(w: number): string[]; handleInput?(d: string): void }) =>
				new Promise<void>((resolve) => {
					close = resolve;
					const c = factory({ requestRender: () => void renders++ }, { bold: (t: string) => t }, {}, resolve);
					tuiLines = c.render(80);
				}),
		},
	};
	const open = pi.cmds.flow.handler("board", ctx);
	await new Promise((r) => setImmediate(r));
	const claim = pi.events.find((e) => e.channel === "pi-web/v1/claim-ui")?.data as { entry: string; placement: string; props: () => { flow?: { slug: string }; ask?: string }; onMessage: (m: unknown) => void };
	assert.ok(claim, "the board claims its custom() for pi-web, before the factory returns");
	assert.equal(claim.entry, "./web/board.ts");
	assert.equal(claim.placement, "panel", "a tab beside the chat: the session stays idle while it is open");
	assert.ok(tuiLines.some((l) => l.includes("demo")), "the CLI (and pi-web's fallback) gets the flow list");
	assert.deepEqual([claim.props().flow?.slug, claim.props().ask], ["demo", "Approve?"], "the session's own flow");
	const before = renders;
	claim.onMessage({ type: "answer", slug: "demo", ask: "Verified?", answer: "yes" });
	assert.equal(pi.userMessages.length, 0, "an answer to a question the flow no longer asks is dropped");
	assert.ok(renders > before, "and the card redraws with the question it asks now");
	claim.onMessage({ type: "answer", slug: "demo", ask: "Approve?", answer: "yes" });
	assert.deepEqual(pi.userMessages, [{ content: "Approve? — demo: yes", options: undefined }], "a real user message: the grant check counts it (gh#190)");
	await pi.cmds.flow.handler("board", ctx); // a second board in the same session is refused, not stacked
	assert.equal(pi.events.filter((e) => e.channel === "pi-web/v1/claim-ui").length, 1, "one board per session");
	close();
	await open;
});

/** project.md is un-ignored now/** project.md is un-ignored now — the finish dirty-check demands the playbook committed like everything else.
 *  The DEV_FLOW_ALLOW_MAIN env is the sanctioned override of the pre-commit hook the tests' own init installed. */
function trackPlaybook(repo: string) {
	execFileSync("git", ["-C", repo, "add", ".dev-flow/project.md"]);
	// as flow init --track does: the folder's ignore file rides along, so a clone keeps flow state out of git status
	execFileSync("git", ["-C", repo, "add", "-f", ".dev-flow/.gitignore"]);
	execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "track playbook"], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
}

/** A reflect worker already reported for this flow: finish goes straight to its cleanup (the tests
 *  that cover the reflection itself stub the worker instead). */
function markReflected(repo: string, slug: string) {
	const f = path.join(repo, ".dev-flow", slug, "state.json");
	writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), reflectedAt: "2026-01-01T00:00:00.000Z" }, null, 2));
}

/** verify proves a committed branch, so every test that walks a feature to Verified? needs a
 *  commit in the worktree — what a real flow does as it goes. Empty is fine: these tests carry
 *  no feature content, only the commit proof. */
function commitWt(repo: string, slug: string, msg = "work") {
	const wt = path.join(repo, ".dev-flow", slug, "worktree");
	execFileSync("git", ["-C", wt, "add", "-A"]);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "--allow-empty", "-qm", msg]);
}

test("init → start → guards → gate ordering, end to end", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);

	await pi.cmds.flow.handler("init", ctx);
	assert.ok(existsSync(path.join(repo, ".dev-flow")), "init created .dev-flow/");
	assert.ok(existsSync(path.join(repo, ".git", "hooks", "pre-commit")), "pre-commit hook installed");
	assert.equal(readFileSync(path.join(repo, ".dev-flow", ".gitignore"), "utf8").trim(), "*\n!project.md", "self-ignoring .dev-flow/ except the playbook");
	execFileSync("git", ["-C", repo, "check-ignore", "-q", ".dev-flow/whatever/file.txt"]); // throws when not ignored
	assert.throws(() => execFileSync("git", ["-C", repo, "check-ignore", "-q", ".dev-flow/project.md"]), "the playbook must be trackable");
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "project.md")), "first init never writes — the operator confirms first");
	assert.match(ctx.notices.at(-1) ?? "", /questions for the operator/, "first init prints the setup brief");
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n<!-- kept -->\n\n## release\n\n```flow\nmerge = merge\n```\n");
	await pi.cmds.flow.handler("init", ctx);
	assert.ok(readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8").includes("kept"), "re-init must not overwrite operator config");

	await pi.cmds.flow.handler("start demo-feature", ctx);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "demo-feature", "state.json")));

	// plan stage: code edits blocked, plan edits allowed
	const guard = pi.handlers.tool_call[0];
	const blocked = await guard({ toolName: "write", input: { path: path.join(repo, "src", "x.ts") } }, ctx);
	assert.ok(blocked?.block, "out-of-stage write must be blocked at plan stage");
	const ok = await guard({ toolName: "write", input: { path: path.join(repo, ".dev-flow", "demo-feature", "plan", "plan.md") } }, ctx);
	assert.equal(ok, undefined);

	// main protection: a commit on main is always blocked
	const bash = await guard({ toolName: "bash", input: { command: "git commit -m x", timeout: 60 } }, ctx);
	assert.ok(bash?.block, "commit on main must be blocked");
	const stateTamperBlock = await guard({ toolName: "bash", input: { command: "echo x > .dev-flow/demo-feature/state.json", timeout: 60 } }, ctx);
	assert.ok(stateTamperBlock?.block, "state tampering must be blocked");

	// approve gate: missing plan file fails before the UI ask (no UI in this test)
	const before = await guard({ toolName: "read", input: {} }, ctx);
	assert.equal(before, undefined, "unrelated tools pass");
	await pi.cmds.flow.handler("approve", ctx);
	assert.ok(ctx.notices.at(-1)?.includes("plan gate FAILED"), "approve refuses without a plan file");

	mkdirSync(path.join(repo, ".dev-flow", "demo-feature", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "demo-feature", "plan", "plan.md"), MIN_PLAN);
	await pi.cmds.flow.handler("approve", ctx);
	assert.ok(ctx.notices.at(-1)?.includes("waiting for your approval"), "approve without an operator answer refuses");
	assert.match(ctx.notices.at(-1) ?? "", /NEEDS-OPERATOR Approve\? — the plan is waiting for your approval/, "no-UI refusal carries the machine marker before the prose");

	// stage context injection
	const inj = (await pi.handlers.before_agent_start[0]({}, ctx)) as { message?: { content: string } };
	assert.match(inj.message?.content ?? "", /demo-feature — stage: plan/);

	// the model-facing tool routes through the same runner
	const res = await pi.tools.flow.execute("id", { args: ["status"] }, undefined, undefined, ctx);
	assert.match(res.content[0].text, /demo-feature/);
	// machine surfaces for headless orchestrators
	const sj = JSON.parse((await pi.tools.flow.execute("id", { args: ["status", "--json"] }, undefined, undefined, ctx)).content[0].text);
	assert.equal(sj.bound, "demo-feature");
	assert.deepEqual(sj.features.map((f: { slug: string; stage: string }) => [f.slug, f.stage]), [["demo-feature", "plan"]]);
	const hj = JSON.parse((await pi.tools.flow.execute("id", { args: ["help", "--json"] }, undefined, undefined, ctx)).content[0].text);
	assert.ok(hj.gates.includes("approve [--yolo] [--version=patch|minor|major|--no-version]"), "gate contract is structured data");
	assert.equal(hj.protocol.refusalMarker, "NEEDS-OPERATOR");
	await pi.cmds.flow.handler("abort demo-feature --confirmed", ctx); // the empty case must stay parseable too
	const empty = JSON.parse((await pi.tools.flow.execute("id", { args: ["status", "--json"] }, undefined, undefined, ctx)).content[0].text);
	assert.deepEqual(empty, { bound: null, features: [] }, "no features still answers JSON, not prose");
});

test("worktree isolation: commit guards follow the command's directory", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: (m: string) => ctx.notices.push(m), confirm: async () => true, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	await pi.cmds.flow.handler("init", ctx);
	await pi.cmds.flow.handler("start wt-feature", ctx);
	mkdirSync(path.join(repo, ".dev-flow", "wt-feature", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "wt-feature", "plan", "plan.md"), MIN_PLAN);
	await pi.cmds.flow.handler("approve", ctx); // creates the worktree (branch feat/wt-feature)
	const guard = pi.handlers.tool_call[0];
	// commit at the session root (main checkout on main) stays blocked
	assert.ok(await guard({ toolName: "bash", input: { command: "git commit -m x", timeout: 60 } }, ctx), "commit on main must be blocked");
	// commit inside the feature worktree passes however the command gets there
	const wt = path.join(repo, ".dev-flow", "wt-feature", "worktree");
	assert.equal(await guard({ toolName: "bash", input: { command: `cd ${JSON.stringify(wt)} && git commit -m x`, timeout: 60 } }, ctx), undefined, "worktree commit via cd must pass");
	assert.equal(await guard({ toolName: "bash", input: { command: `git -C ${JSON.stringify(wt)} commit -m x`, timeout: 60 } }, ctx), undefined, "worktree commit via -C must pass");
	// reads are never misguarded
	assert.equal(await guard({ toolName: "bash", input: { command: "cat .git/hooks/pre-commit", timeout: 60 } }, ctx), undefined, "reading the hook is not a commit");
	assert.equal(await guard({ toolName: "bash", input: { command: "git log --oneline", timeout: 60 } }, ctx), undefined, "git log is not a commit");
	// per-segment attribution: a chain spanning directories must not inherit one verdict (the release-blocker bug)
	assert.equal(await guard({ toolName: "bash", input: { command: `cd ${JSON.stringify(wt)} && git commit -m x && cd ${JSON.stringify(repo)} && git pull`, timeout: 60 } }, ctx), undefined, "commit judged in the worktree even when the chain later cds to main");
	assert.ok(await guard({ toolName: "bash", input: { command: `cd ${JSON.stringify(repo)} && git log && cd ${JSON.stringify(repo)} && git commit -m x`, timeout: 60 } }, ctx), "commit after cd back to main checkout is blocked");
	assert.ok(await guard({ toolName: "bash", input: { command: `git -C ${JSON.stringify(repo)} checkout -b feat/sneaky`, timeout: 60 } }, ctx), "checkout -b of a feature branch in the main checkout is blocked");
	// the reported failure: ~ is the shell's to expand, path.resolve does not, so `~/wt` resolved under the
	// session cwd and the failed probe fell back to main — a worktree commit got the default branch's rule
	const home = process.env.HOME;
	process.env.HOME = path.dirname(repo);
	try {
		assert.equal(await guard({ toolName: "bash", input: { command: `cd ~/${path.relative(process.env.HOME, wt)} && git commit -m x`, timeout: 60 } }, ctx), undefined, "worktree commit via a ~ cd must pass");
	} finally {
		process.env.HOME = home;
	}
	assert.equal(await guard({ toolName: "bash", input: { command: "cd /nonexistent-dir-xyz && git commit -m x", timeout: 60 } }, ctx), undefined, "a directory git cannot answer for invents no main verdict — git itself fails there");
});

test("a forced push is confirmed with the operator; the prefix the refusal prints answers for it", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let guarding = false; // a typed /flow init may ask in a dialog; a guard verdict never does (gh#289)
	const ctx = { cwd: repo, hasUI: true, ui: { notify: () => {}, confirm: async () => { if (guarding) throw new Error("a guard opened a dialog (gh#289)"); return true; }, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	await pi.cmds.flow.handler("init", ctx);
	initPlaybook(repo);
	guarding = true;
	const guard = pi.handlers.tool_call[0];
	assert.equal(await guard({ toolName: "bash", input: { command: "git push origin feat/x", timeout: 60 } }, ctx), undefined, "an ordinary push asks nobody");
	assert.ok(await guard({ toolName: "bash", input: { command: "git push --force origin feat/x", timeout: 60 } }, ctx), "a forced push needs the operator (#83)");
	assert.equal(await guard({ toolName: "bash", input: { command: "DEV_FLOW_ALLOW_REWRITE=1 git push -f origin feat/x", timeout: 60 } }, ctx), undefined, "the sanctioned prefix is the operator's word spelled out — no dialog, so it works headless");
	assert.match((await guard({ toolName: "bash", input: { command: "git push -f origin feat/x && git status", timeout: 60 } }, ctx))?.reason ?? "", /^NEEDS-OPERATOR Force-push\?[\s\S]*prefix the push with DEV_FLOW_ALLOW_REWRITE=1/, "no dialog: the refusal asks in chat and names the prefix");
	assert.equal(await guard({ toolName: "bash", input: { command: "git filter-branch --force --index-filter 'git rm --cached --ignore-unmatch k' main..HEAD", timeout: 60 } }, ctx), undefined, "the local rewrite tool stays free — no blunt flag deny needed");
});

test("flow guard names the playbook rule a command or path trips, through the hooks' own matcher (gh#287)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
	writeFileSync(
		path.join(repo, ".dev-flow", "project.md"),
		"# dev-flow\n\n## global\n\n```flow-guard\ndeny    \\bdocker\\b[^\\n]*\\bcompose\\b[^\\n]*\\bup\\b(?!.*--no-deps) :: scope it with --no-deps\nconfirm \\bdocker\\b[^\\n]*\\bcompose\\b[^\\n]*\\brestart\\b :: drops the upstream\nprotect docker/.env* :: secrets\n```\n\n## release\n\n```flow\nmerge = any\n```\n",
	);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const up = (await flow(["guard", "docker", "compose", "up", "-d", "bff"])).content[0].text;
	assert.match(up, /blocked — project rule: scope it with --no-deps \(the command never runs\)/);
	assert.match((await flow(["guard", "docker compose up -d --no-deps bff"])).content[0].text, /no playbook rule matches/, "one string or split words read the same; the scoped form is free");
	assert.match((await flow(["guard", "docker compose restart bff"])).content[0].text, /asks the operator — `[^`]*restart[^`]*` :: drops the upstream/);
	assert.match((await flow(["guard", "git push --force origin x"])).content[0].text, /dev-flow's own force-push rule/);
	assert.match((await flow(["guard", "--path", "docker/.env"])).content[0].text, /flow guard --path docker\/\.env: asks the operator — secrets/);
	assert.match((await flow(["guard", "--path", "src/a.ts"])).content[0].text, /no playbook rule matches this path/);
	const none = await flow(["guard"]);
	assert.ok(none.isError && /usage: flow guard/.test(none.content[0].text));
});

test("init keeps an existing project.md; --force rewrites from fresh detection", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const mdFile = path.join(repo, ".dev-flow", "project.md");
	await pi.cmds.flow.handler("init", ctx);
	writeFileSync(mdFile, "# dev-flow\n\n## implement\n\n```flow\ntest = custom-cmd\n```\n\n## release\n\n```flow\nmerge = merge\n```\n");
	await pi.cmds.flow.handler("init", ctx);
	assert.match(readFileSync(mdFile, "utf8"), /custom-cmd/, "a second init must keep operator config");
	await pi.cmds.flow.handler("init", ctx);
	const refused = (await pi.tools.flow.execute("id", { args: ["init", "--force"] }, undefined, undefined, ctx)) as { content: [{ text: string }]; isError?: boolean };
	assert.ok(refused.isError && /operator's word/.test(refused.content[0].text), "overwriting the operator's playbook needs their word");
	assert.match(readFileSync(mdFile, "utf8"), /custom-cmd/, "a refused --force touches nothing");
	await pi.cmds.flow.handler("init --force --confirmed", ctx);
	assert.match(readFileSync(mdFile, "utf8"), /## implement/, "--force writes a full draft");
	assert.ok(!/custom-cmd/.test(readFileSync(mdFile, "utf8")), "the draft replaces the hand-set value");
	assert.match(readFileSync(`${mdFile}.bak`, "utf8"), /custom-cmd/, "the operator's previous playbook is kept");
});

test("init --write stores validated project.md (tool path)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const mdFile = path.join(repo, ".dev-flow", "project.md");
	await pi.cmds.flow.handler("init", ctx);
	const ok = await pi.tools.flow.execute("id", { args: ["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = x\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"] }, undefined, undefined, ctx);
	assert.match(ok.content[0].text, /project.md written/);
	assert.match(readFileSync(mdFile, "utf8"), /test = x/);
	const bad = (await pi.tools.flow.execute("id", { args: ["init", "--write", "## implement\n```flow\nbroken line\n```"] }, undefined, undefined, ctx)) as { content: { text: string }[]; isError?: boolean };
	assert.ok(bad.isError);
	assert.match(bad.content[0].text, /REJECTED/);
	assert.match(readFileSync(mdFile, "utf8"), /test = x/, "rejected write must not touch the file");
});

test("init reports .dev-flow/ created only when it created it (#39)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	assert.match((await flow(["init"])).content[0].text, /\.dev-flow\/ created in /, "a real creation is still reported");
	const again = await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = x\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	assert.match(again.content[0].text, /project\.md written/);
	assert.ok(!/created/.test(again.content[0].text), `nothing was created, nothing may be claimed: ${again.content[0].text}`);
});

test("verify names the commands it ran, and says when dev is not configured (#38)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	const toImplement = async (slug: string, body: string) => {
		await flow(["init", "--write", md(body)]);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		await flow(["check"]);
		commitWt(repo, slug);
	};
	await flow(["init"]);
	await toImplement("ran", "test = node --version\ndev = touch dev-up\n");
	// the commands run before the operator is asked, so even the walk-out path must report them
	const early = await flow(["verify"]);
	assert.ok(!early.isError, "the agent's bare verify is the review deploy, not a failure (#181)");
	assert.match(early.content[0].text, /^NEEDS-OPERATOR Verified\? — deployed for review — [\s\S]*flow verify --confirmed/, "it hands the chat question back to the agent");
	assert.match(early.content[0].text, /dev ran \(touch dev-up\)/);
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "ran", "state.json"), "utf8")).stage, "implement", "nothing was recorded on the operator's behalf");
	const confirmedRun = (await flow(["verify", "--confirmed"])).content[0].text;
	assert.match(confirmedRun, /entering pre-release stage\.\ncommits: 1 ahead of main, 1 uncommitted path\(s\); .*review deploy stands \(deployed .*tree unchanged\) — not built or deployed again/, "the answer covers the deploy the operator just reviewed — it is not deployed a second time");
	assert.doesNotMatch(confirmedRun, /dev ran/, "no second deploy");
	await toImplement("nodev", "test = node --version\n");
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /dev: none configured/);
});

test("verify runs the checks it gates on instead of asking for them (#84)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	// deliberately no `flow check`: entering the stage leaves the records empty, which used to be a refusal
	const toImplement = async (slug: string, body: string) => {
		await flow(["init", "--write", md(body)]);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		commitWt(repo, slug);
	};
	await flow(["init"]);
	await toImplement("selfrun", "test = node --version\n");
	const ok = await flow(["verify", "--confirmed"]);
	assert.match(ok.content[0].text, /entering pre-release stage/, "the gate ran its own checks");
	assert.match(ok.content[0].text, /checks ran at the gate \(test\)/, "and says which ones it ran");
	assert.ok(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "selfrun", "state.json"), "utf8")).checks.test.ok, "the PASS is recorded, not only printed");
	await toImplement("selffail", "test = exit 3\n");
	const bad = await flow(["verify", "--confirmed"]);
	assert.ok(bad.isError && /a check run at the gate failed/.test(bad.content[0].text), "a failing check still refuses the gate");
	assert.match(bad.content[0].text, /test: FAIL \(exit 3\)/, "with the run output instead of a pointer");
	assert.ok(!/has not passed/.test(bad.content[0].text), "no run-flow-check-and-come-back round trip left");
});

test("a worktree change after flow check makes the green stale — the gate reruns instead of trusting it", async () => {
	// the audit finding: only the edit/write tools cleared checks, so a change made through bash
	// (sed -i, a formatter, a codegen script — all outside the edit-tool hook) let a green that
	// never saw the new code carry verify. The fingerprint makes the tree move itself the proof.
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = grep -q ok flag.txt\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "moved"]);
	mkdirSync(path.join(repo, ".dev-flow", "moved", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "moved", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "moved", "worktree");
	writeFileSync(path.join(wt, "flag.txt"), "ok\n");
	commitWt(repo, "moved");
	assert.ok(!(await flow(["check"])).isError, "test green: flag.txt says ok");
	// a bash-shaped write — the harness writes directly, exactly as sed -i would: no edit-tool hook fires
	writeFileSync(path.join(wt, "flag.txt"), "gone\n");
	const v = await flow(["verify", "--confirmed"]);
	assert.ok(v.isError && /a check run at the gate failed/.test(v.content[0].text), "a stale green cannot carry the gate: the check reruns and catches the change");
	writeFileSync(path.join(wt, "flag.txt"), "ok\n");
	const v2 = await flow(["verify", "--confirmed"]);
	assert.match(v2.content[0].text, /entering pre-release stage/, "back in agreement the gate passes");
	assert.match(v2.content[0].text, /stale record\(s\) rerun after a worktree change: test/, "and says what it reran and why");
});

test("verify refuses a branch with nothing committed, and names what a passing verify asks you to approve", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "uncommitted"]);
	mkdirSync(path.join(repo, ".dev-flow", "uncommitted", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "uncommitted", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	writeFileSync(path.join(repo, ".dev-flow", "uncommitted", "worktree", "f.txt"), "the whole change, uncommitted\n");
	await flow(["check"]);
	const refused = await flow(["verify"]);
	assert.ok(refused.isError && /nothing committed on the feature branch/.test(refused.content[0].text), "an uncommitted branch cannot be verified");
	assert.match(refused.content[0].text, /commits: 0 ahead of main, 1 uncommitted path\(s\)/, "the refusal says what the branch holds");
	assert.ok(!/build ran|dev ran/.test(refused.content[0].text), "the commit proof is judged before the gate spends minutes deploying");
	commitWt(repo, "uncommitted");
	const ok = await flow(["verify", "--confirmed"]);
	assert.match(ok.content[0].text, /entering pre-release stage\.\ncommits: 1 ahead of main, 0 uncommitted path\(s\)/, "the operator sees the committed state they are approving");
});

test("verify re-probes health after the dev deploy — a stale pre-deploy PASS cannot carry the gate", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	const toImplement = async (slug: string, body: string) => {
		await flow(["init", "--write", md(body)]);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		await flow(["check"]);
		commitWt(repo, slug);
	};
	const stage = (slug: string) => JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8")).stage;
	await flow(["init"]);
	// the probe passes before the deploy and fails after it: precisely the hole the post-deploy probe closes
	// healthWait = 0: this case is about the stale PASS, not the wait — keep it a single shot
	await toImplement("stale", "test = node --version\ndev = touch deploy-up\nhealth = test ! -e deploy-up\nhealthWait = 0\n");
	const failed = await flow(["verify", "--confirmed"]);
	assert.ok(failed.isError, "a deploy the probe rejects cannot be verified");
	assert.match(failed.content[0].text, /post-deploy probe FAILED \(test ! -e deploy-up\)/);
	assert.equal(stage("stale"), "implement", "a failed probe leaves the flow in implement");
	await toImplement("probed", "test = node --version\ndev = touch dev-up\nhealth = node --version\n");
	const ok = await flow(["verify", "--confirmed"]);
	assert.match(ok.content[0].text, /dev ran \(touch dev-up\); health: PASS \(node --version\)/);
	assert.ok(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "probed", "state.json"), "utf8")).checks.health.ok, "the post-deploy PASS is what lands in state");
});

test("without a dev deploy, verify live-probes the app — a killed server cannot carry the gate", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	const stage = (slug: string) => JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8")).stage;
	const dead = path.join(repo, "server-down"); // the marker lives outside the worktree: process death must dirty no worktree fingerprint
	await flow(["init"]);
	await flow(["init", "--write", md(`test = node --version\nhealth = test ! -e ${dead}\nhealthWait = 0\n`)]);
	await flow(["start", "deadapp"]); // the operator's "test server" case: health set, dev unset
	mkdirSync(path.join(repo, ".dev-flow", "deadapp", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "deadapp", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	commitWt(repo, "deadapp"); // commit before the check so the gate's fingerprint stays stable: the live probe, not a stale-rerun, is the proof
	await flow(["check"]); // the app is up: health goes green
	writeFileSync(dead, ""); // the agent kills the test server before Verified? — the green record survives it
	const refused = await flow(["verify", "--confirmed"]);
	assert.ok(refused.isError && /live probe FAILED/.test(refused.content[0].text), `the live app must answer, not the record: ${refused.content[0].text}`);
	assert.match(refused.content[0].text, /has to be running before verify/, "the refusal says what to do");
	assert.equal(stage("deadapp"), "implement", "a dead app leaves the flow in implement");
	rmSync(dead); // server started again — start it and rerun, exactly as the refusal says
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /health: live re-probe PASS/);
});

test("the health probe waits for a service that lags its deploy; healthWait 0 keeps the single shot (#42)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	// the service lags its deploy by two probes — counted, not timed. A wall-clock threshold here made the
	// attempt count depend on how fast the box spawns a shell: a late first probe went green on attempt 2
	// (or 1, which prints no count at all) while the gate had behaved correctly — the #42 shape, load-proof now
	const bootLag = (wait: string) => `test = node --version\ndev = echo 0 > boot-count\nhealth = n=$(( $(cat boot-count) + 1 )); echo $n > boot-count; test $n -ge 3\nhealthWait = ${wait}\n`;
	const toImplement = async (slug: string, body: string) => {
		await flow(["init", "--write", md(body)]);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		writeFileSync(path.join(repo, ".dev-flow", slug, "worktree", "boot-count"), "5"); // the app is up before the redeploy, so the pre-verify check passes
		await flow(["check"]);
		commitWt(repo, slug);
	};
	await flow(["init"]);
	await toImplement("bootlag", bootLag("20")); // a wide budget: this case proves the wait is used, not that it expires
	const ok = await flow(["verify", "--confirmed"]);
	assert.match(ok.content[0].text, /health: PASS \(.*, 3 attempts\)/, `the gate waited and says how it tried: ${ok.content[0].text}`);
	await toImplement("single", bootLag("0"));
	const fast = await flow(["verify", "--confirmed", "--replace"]); // bootlag still holds the dev stack: the operator said replace it
	assert.ok(fast.isError, "an opt-out of the wait fails as fast as it used to");
	assert.match(fast.content[0].text, /gave up after 1 attempt\(s\)/);
});

test("docs mode runs no project command: approve skips setup, verify skips build/dev/health (#43 #49)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	await flow(["init", "--write", md("setup = touch setup-ran\ntest = node --version\ndev = touch dev-up\n")]);
	await flow(["start", "docflow", "--docs", "--confirmed"]);
	const ap = await flow(["approve", "--confirmed"]);
	assert.match(ap.content[0].text, /setup skipped \(docs mode/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "docflow", "worktree", "setup-ran")), "a docs flow must not run the project's setup");
	commitWt(repo, "docflow");
	const v = await flow(["verify", "--confirmed"]);
	assert.match(v.content[0].text, /docs mode: project commands skipped/);
	assert.match(v.content[0].text, /entering pre-release/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "docflow", "worktree", "dev-up")), "and no dev deploy either");
});

test("flow check runs no tier-1 for a docs flow: an unbuilt checkout is not a failed deploy (#96)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	// every tier-1 command fails here on purpose: a fresh checkout has nothing built, which is what made
	// a CHANGELOG-only flow report `health: FAIL` and read like a broken deploy
	await flow(["init", "--write", md("test = exit 1\nhealth = exit 1\n")]);
	await flow(["start", "readmeonly", "--docs", "--confirmed"]);
	await flow(["approve", "--confirmed"]);
	const c = await flow(["check"]);
	assert.match(c.content[0].text, /docs mode: project commands skipped/, "docs mode runs no tier-1 check");
	assert.ok(!c.isError, "and says so without failing the flow");
	commitWt(repo, "readmeonly");
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/, "verify needs no check record from a docs flow");
	// that the same commands still run for a normal flow is covered by the check/verify tests above
});

test("a docs flow whose diff reaches code runs the checks; a pure docs diff still skips them", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	await flow(["init", "--write", md("test = exit 1\n")]);
	await flow(["start", "foldrules", "--docs", "--confirmed"]);
	await flow(["approve", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "foldrules", "worktree");
	writeFileSync(path.join(wt, "GUIDE.md"), "# rules\n");
	commitWt(repo, "foldrules");
	assert.match((await flow(["check"])).content[0].text, /docs mode: project commands skipped/, "a markdown-only diff keeps the docs contract");
	// the fold also edits a gate script — the lettuce fold-playbook-rules shape
	mkdirSync(path.join(wt, "scripts"), { recursive: true });
	writeFileSync(path.join(wt, "scripts", "verify.ts"), "export {};\n");
	commitWt(repo, "foldrules");
	const c = await flow(["check"]);
	assert.match(c.content[0].text, /docs flow, but its diff reaches code \(scripts\/verify\.ts\) — the tier-1 checks run as on any flow\ntier-1 checks:\ntest: FAIL/, c.content[0].text);
	assert.equal(c.isError, true);
	const v = await flow(["verify", "--confirmed"]);
	assert.ok(v.isError, v.content[0].text);
	assert.match(v.content[0].text, /test/, "verify will not pass a docs flow over code with a red check");
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "foldrules", "state.json"), "utf8")).stage, "implement");
});

test("a binding lost from memory resolves from the session's claim, as the context does — not 'nothing bound'", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { ...makeCtx(repo), sessionManager: { getBranch: () => [], getSessionId: () => "sess-lost", getSessionFile: () => undefined, getSessionDir: () => repo } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	await flow(["start", "keepme"]);
	const key = [...bindings.keys()].find((k) => bindings.get(k) === "keepme")!;
	assert.ok(key, "fixture: the start bound the session");
	bindings.delete(key); // what the fold-playbook-rules session hit: the claim still names the session, memory does not
	const inj = (await pi.handlers.before_agent_start[0]({}, ctx)) as { message?: { content: string } };
	assert.match(inj.message?.content ?? "", /bound to: keepme/, "fixture: the context still reports the binding");
	const st = await flow(["approve"]);
	assert.doesNotMatch(st.content[0].text, /nothing bound/, st.content[0].text);
	assert.match(st.content[0].text, /keepme|plan/);
});

test("a failed setup runs again on the next approve — re-approve is not a no-op (#49)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (body: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\n${body}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	const state = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "retry", "state.json"), "utf8"));
	await flow(["init", "--write", md("setup = exit 1\ntest = node --version\n")]);
	await flow(["start", "retry"]);
	mkdirSync(path.join(repo, ".dev-flow", "retry", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "retry", "plan", "plan.md"), MIN_PLAN);
	const first = await flow(["approve", "--confirmed"]);
	assert.ok(first.isError && /setup failed in /.test(first.content[0].text), "setup still fails the gate");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "retry", "worktree")), "the worktree is kept for the retry");
	assert.ok(!state().setupAt, "no setup stamp before it succeeds");
	await flow(["init", "--write", md("setup = touch setup-ran\ntest = node --version\n")]);
	const second = await flow(["approve", "--confirmed"]);
	assert.match(second.content[0].text, /setup ran in the worktree \(touch setup-ran\)/, `re-approve must actually set up: ${second.content[0].text}`);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "retry", "worktree", "setup-ran")), "setup ran in the reused worktree");
	assert.ok(state().setupAt, "the stamp lands with the success");
	assert.equal(state().stage, "implement");
});

test("reflect <note> --confirmed queues the note without the flag (#43)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const r = await flow(["reflect", "the", "seed", "data", "lies", "--confirmed"]);
	assert.match(r.content[0].text, /- \[ \] the seed data lies — /, "the flag is not part of the operator's sentence");
	assert.ok(!/--confirmed/.test(readFileSync(path.join(repo, ".dev-flow", "reflections.md"), "utf8")), "and nothing lands in the file");
	const bare = await flow(["reflect", "--confirmed"]);
	assert.match(bare.content[0].text, /flow reflect — session reflection/, "a flags-only reflect is a bare reflect");
});

test("first init in a TUI reviews the draft with the operator and writes only on confirm", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let dialogs = 0;
	const ctx = { cwd: repo, hasUI: true, mode: "tui", notices: [] as string[], ui: { notify: (_m: string) => {}, setStatus: (_k: string, _t?: string) => {}, confirm: async () => { dialogs++; return true; }, editor: async () => { dialogs++; return undefined; } } };
	await pi.cmds.flow.handler("init", ctx);
	assert.equal(dialogs, 2, "the detection draft is reviewed in one confirm, never written silently — then the commit is offered");
	assert.match(readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8"), /## implement/, "the confirmed draft lands on disk");
	assert.match(execFileSync("git", ["-C", repo, "log", "-1", "--format=%s", "--", ".dev-flow/project.md"], { encoding: "utf8" }), /chore: add dev-flow playbook/, "the accepted commit offer tracks the playbook");
});

test("flow-by-default: unbound writes blocked; start needs default branch; feature checkouts stay in worktrees", async () => {
	const pi = makePi();
	const repo = makeRepo(); // on main, no features
	initPlaybook(repo);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const edit = () => pi.handlers.tool_call[0]({ toolName: "edit", input: { path: "src/app.ts" } }, ctx);
	assert.match((await edit())?.reason ?? "", /no active flow/, "clean repo still requires a flow");
	// gh#175: a git-ignored per-machine path is writable without a flow; an unignored one names the route
	writeFileSync(path.join(repo, ".git", "info", "exclude"), ".pi/local-secrets/\n");
	assert.equal(await pi.handlers.tool_call[0]({ toolName: "write", input: { path: ".pi/local-secrets/pw.md", content: "x" } }, ctx), undefined, "an ignored path passes");
	assert.match((await pi.handlers.tool_call[0]({ toolName: "write", input: { path: "notes/pw.md", content: "x" } }, ctx))?.reason ?? "", /\.git\/info\/exclude/);
	const r1 = await flow(["start", "x"]);
	assert.ok(!r1.isError, "start on main works");
	execFileSync("git", ["-C", repo, "checkout", "-qb", "work/two"]);
	assert.match((await flow(["start", "y"])).content[0].text, /not main/, "start refuses off the default branch");
	execFileSync("git", ["-C", repo, "checkout", "-q", "main"]);
	const chk = await pi.handlers.tool_call[0]({ toolName: "bash", input: { command: "git checkout feat/z", timeout: 60 } }, ctx);
	assert.match(chk?.reason ?? "", /worktree/, "feature branches stay out of the main checkout");
});

test("feature-branch checkout allowed inside its own worktree", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const wt = path.join(repo, ".wt", "z");
	execFileSync("git", ["-C", repo, "worktree", "add", "-b", "feat/z", wt]);
	const st = { slug: "z", stage: "implement", ui: false, branch: "feat/z", worktree: ".wt/z", approvals: {}, checks: {} };
	mkdirSync(path.join(repo, ".dev-flow", "z"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "z", "state.json"), JSON.stringify(st));
	const ctx = { cwd: wt, hasUI: false, notices: [] as string[], ui: { notify: () => {} } };
	const res = await pi.handlers.tool_call[0]({ toolName: "bash", input: { command: "git checkout feat/z", timeout: 60 } }, ctx);
	assert.equal(res, undefined, "checkout inside the owning worktree passes");
});

test("session binding: use/abort/ambiguity", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	await pi.cmds.flow.handler("init", ctx);
	initPlaybook(repo);
	await pi.cmds.flow.handler("start a-one", ctx);
	await pi.cmds.flow.handler("start b-two", ctx); // start binds b-two
	await pi.cmds.flow.handler("use nope", ctx);
	assert.ok(ctx.notices.at(-1)?.includes("no unfinished feature"), "use validates slug");
	await pi.cmds.flow.handler("use nope", ctx);
	assert.ok(ctx.notices.at(-1)?.includes("no unfinished feature"), "use validates slug");
	await pi.cmds.flow.handler("approve", ctx);
	assert.ok(ctx.notices.at(-1)?.includes("plan gate FAILED"), "bound gate runs on the bound feature (b-two)");
	await pi.cmds.flow.handler("abort b-two", ctx);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "b-two")), "plan-stage abort drops the feature entirely");
	await pi.cmds.flow.handler("approve", ctx);
	assert.ok(ctx.notices.at(-1)?.includes("nothing bound"), "the lone remaining feature does not bind itself");
	await pi.cmds.flow.handler("use a-one", ctx);
	await pi.cmds.flow.handler("approve", ctx);
	assert.ok(ctx.notices.at(-1)?.includes("plan gate FAILED"), "after the explicit take-over the gate runs on a-one");
});

test("session name follows the flow: start names the session, use re-names, unbind keeps it", async () => {
	const pi = makePi();
	const repo = makeRepo();
	initPlaybook(repo);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	// a hand-picked name is overwritten: under one session = one feature the slug is the session's identity
	pi.sessionName = "operator's pick";
	const r0 = await flow(["start", "name-one"]);
	assert.match(r0.content[0].text, /session renamed to name-one/, "start says what it did");
	assert.equal(pi.sessionName, "name-one", "the slug overwrites whatever name the session had");
	await flow(["start", "name-two"]);
	assert.equal(pi.sessionName, "name-two", "a second start binds and re-names");
	assert.equal((await flow(["use", "name-one"])).content[0].text.match(/session renamed to name-one/g)?.length, 1, "use re-names and says so exactly once");
	assert.equal(pi.sessionName, "name-one");
	await flow(["use", "name-one"]);
	assert.equal(pi.sessionName, "name-one", "re-binding the same slug keeps the name — no duplicate session_info churn");
	await flow(["abort", "name-one"]);
	assert.equal(pi.sessionName, "name-one", "unbind keeps the name as the trace of what the session held");
	// a host whose API lacks the naming methods (older pi): the gate must still pass, rename a silent no-op
	const legacyTools: Record<string, { execute: (...a: unknown[]) => Promise<{ content: [{ text: string }]; isError?: boolean }> }> = {};
	const legacy = { registerCommand: () => {}, registerTool: (t: { name: string }) => void (legacyTools[t.name] = t as never), on: () => () => {}, appendEntry: () => {}, events: { emit: () => {}, on: () => () => {} } };
	devFlow(legacy as never);
	const legacyRes = await legacyTools.flow.execute("id", { args: ["use", "name-two"] }, undefined, undefined, ctx);
	assert.ok(!legacyRes.isError && /bound to name-two/.test(legacyRes.content[0].text), `a host without setSessionName still binds: ${legacyRes.content[0].text}`);
});

test("status bar: compact refresh follows the gates", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const statuses: (string | undefined)[] = [];
	// pi-web: the footer IS the widget chip — its key is the footer text, its lines the flow list
	const chips = new Map<string, string[]>();
	const chip = (m: Map<string, string[]>) => [...m.entries()].at(-1);
	const setWidget = (m: Map<string, string[]>) => (k: string, l?: string[]) => { m.delete(k); if (l) m.set(k, l); };
	const ctx = { cwd: repo, hasUI: true, mode: "rpc", notices: [] as string[], ui: { notify: (_m: string) => {}, confirm: async () => true, select: async (_t: string, opts: string[]) => opts.find((o) => o === "keep") ?? opts.find((o) => o === "leave unset") ?? opts.find((o) => o === "(none)") ?? opts[0], input: async () => "", setStatus: (_k: string, t?: string) => statuses.push(t), setWidget: setWidget(chips), theme: { fg: (_c: string, s: string) => s } } };
	await pi.cmds.flow.handler("init", ctx);
	// the interactive init draft has no merge policy yet, so the first start answers it (--merge writes it into the playbook)
	await pi.cmds.flow.handler("start demo-feature --merge=merge --confirmed", ctx);
	assert.equal(statuses.at(-1), undefined, "pi-web carries no separate status line — the chip is the footer");
	assert.equal(chips.size, 1, "exactly one dev-flow chip: the stale footer key was cleared on repaint");
	// the chip reads the footer text; its panel lists the OTHER open flows — none yet
	assert.deepEqual(chip(chips), ["📝demo-feature", ["no other flows open"]], "the bound flow is the chip label, not repeated in its panel");
	// a second session that never bound sees only the open-flow count — never the slug
	const chipsB = new Map<string, string[]>();
	const b = { ...ctx, sessionManager: { getSessionId: () => "sess-foot-B", getBranch: () => [] as never[] }, ui: { ...ctx.ui, setWidget: setWidget(chipsB) } };
	await pi.cmds.flow.handler("status", b);
	assert.deepEqual(chip(chipsB), ["💬 1 open", ["📝 demo-feature · plan"]], "unbound chip reads the count, not the slug, and lists every open flow");
	// A's label changes after B repainted: A must clear ITS old chip, not B's — one shared "last key" slot left
	// A with a stale 📝 chip beside the new one (the two-stage-chips bug)
	const stFile = path.join(repo, ".dev-flow", "demo-feature", "state.json");
	writeFileSync(stFile, JSON.stringify({ ...JSON.parse(readFileSync(stFile, "utf8")), stage: "implement" }));
	await pi.cmds.flow.handler("status", ctx);
	assert.equal(chips.size, 1, "A's previous-stage chip was cleared after another session repainted in between");
	assert.ok(!chips.has("📝demo-feature"), "the plan-stage chip is gone");
	assert.deepEqual([...chipsB.keys()], ["💬 1 open"], "A's repaint never touches B's chips");
	// The phone's event stream is down across a stage change: the browser misses the clear of the 🔨 chip
	// but later receives a repaint of the new one (pi-web never re-syncs widgets on reconnect). The next
	// repaint must re-send the old key's clear, or the stale chip sits beside the new one for good.
	const browser = new Map<string, string[]>([...chips]);
	let online = false;
	const flaky = { ...ctx, ui: { ...ctx.ui, setWidget: (k: string, l?: string[]) => { setWidget(chips)(k, l); if (online) setWidget(browser)(k, l); } } };
	writeFileSync(stFile, JSON.stringify({ ...JSON.parse(readFileSync(stFile, "utf8")), stage: "pre-release" }));
	await pi.cmds.flow.handler("status", flaky);
	assert.ok(browser.has("🔨demo-feature"), "precondition: the browser missed the clear while offline");
	online = true;
	await pi.cmds.flow.handler("status", flaky);
	assert.deepEqual([...browser.keys()], ["🔍demo-feature"], "the repaint after reconnect retracts the chip whose clear was missed");
	assert.deepEqual([...chips.keys()], ["🔍demo-feature"], "the host still holds exactly one chip");
});

test("nextChipKeys: every old key is cleared on each repaint, the history is bounded", () => {
	assert.deepEqual(nextChipKeys([], "a"), { clear: [], keys: ["a"] });
	assert.deepEqual(nextChipKeys(["a"], "a"), { clear: [], keys: ["a"] }, "an unchanged label clears nothing");
	assert.deepEqual(nextChipKeys(["a", "b"], "c"), { clear: ["a", "b"], keys: ["a", "b", "c"] }, "old keys stay to be cleared again");
	assert.deepEqual(nextChipKeys(["a", "b", "c"], "a"), { clear: ["b", "c"], keys: ["b", "c", "a"] }, "a label that comes back moves to the end");
	assert.deepEqual(nextChipKeys(["a", "b"], undefined), { clear: ["a", "b"], keys: ["a", "b"] }, "an uninitiated folder clears every chip");
	const many = Array.from({ length: 20 }, (_, i) => `k${i}`);
	assert.equal(nextChipKeys(many, "now").keys.length, CHIP_KEY_HISTORY, "bounded");
	assert.equal(nextChipKeys(many, "now").keys.at(-1), "now");
});

test("initiated repos always carry the footer, repainted at run start; uninitiated folders are silent", async () => {
	const pi = makePi();
	const statusCtx = (repo: string, seen: (string | undefined)[], widgets?: [string, string[] | undefined][]) => ({
		cwd: repo,
		hasUI: true,
		mode: widgets ? "rpc" : "tui",
		notices: [] as string[],
		ui: { notify: () => {}, confirm: async () => true, select: async (_t: string, o: string[]) => o[0], input: async () => "", setStatus: (_k: string, t?: string) => seen.push(t), setWidget: (k: string, l?: string[]) => widgets?.push([k, l]), theme: { fg: (_c: string, s: string) => s } },
	});
	// uninitiated: no injection at all, and any stale footer push is cleared
	const bare = makeRepo();
	const bareSeen: (string | undefined)[] = [];
	const bareWidgets: [string, string[] | undefined][] = [];
	assert.equal(await pi.handlers.before_agent_start[0]({}, statusCtx(bare, bareSeen, bareWidgets)), undefined, "an uninitiated folder gets no dev-flow message");
	assert.deepEqual(bareSeen, [undefined], "the footer stays cleared");
	assert.ok(bareWidgets.every(([, l]) => l === undefined), "and no web chip is shown — a stale one is only ever cleared");
	// initiated, nothing in flight: the idle line is always there, repainted when a run starts
	const repo = makeRepo();
	initPlaybook(repo);
	const seen: (string | undefined)[] = [];
	await pi.cmds.flow.handler("status", statusCtx(repo, seen));
	assert.equal(seen.at(-1), "💬 no flows", "an initiated repo always carries the footer");
	const idleWidgets: [string, string[] | undefined][] = [];
	await pi.cmds.flow.handler("status", statusCtx(repo, [], idleWidgets));
	assert.deepEqual(idleWidgets.at(-1), ["💬 no flows", []], "pi-web: the footer chip is always there — with nothing open it has nothing to expand");
	const inj = await pi.handlers.before_agent_start[0]({}, statusCtx(repo, seen));
	assert.ok(inj, "the injection runs in an initiated repo");
	assert.equal(seen.at(-1), "💬 no flows", "run start repaints the footer — the earliest point a web client is certainly listening");
});

test("flow version: the plugin's own version, and no .dev-flow/ needed", async () => {
	const pi = makePi();
	const ctx = makeCtx(mkdtempSync(path.join(tmpdir(), "noflow-")));
	const own = (JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version;
	const r = await pi.tools.flow.execute("id", { args: ["version"] }, undefined, undefined, ctx) as { content: [{ text: string }]; isError?: boolean };
	assert.ok(!r.isError, "version answers in a repo with no flow");
	assert.match(r.content[0].text, new RegExp(`^dev-flow ${own.split(".").join("\\.")} \\(pi-dev-flow at `));
	await pi.cmds.flow.handler("version", ctx); // same answer through /flow
	assert.match(ctx.notices.at(-1) ?? "", new RegExp(`dev-flow ${own.split(".").join("\\.")}`));
});

test("extension is pass-through without .dev-flow", async () => {
	const pi = makePi();
	const ctx = makeCtx(mkdtempSync(path.join(tmpdir(), "noflow-")));
	const r = await pi.handlers.tool_call[0]({ toolName: "write", input: { path: "anything.ts" } }, ctx);
	assert.equal(r, undefined);
});

test("ref-aware push guard end-to-end: tags pass from main, default branch refused", async () => {
	const pi = makePi();
	const repo = makeRepo();
	initPlaybook(repo);
	const ctx = makeCtx(repo);
	execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "tag", "v9.9.9"]);
	const bash = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx);
	assert.equal(await bash("git push origin v9.9.9"), undefined, "tag name resolves to refs/tags — stage-free");
	assert.match((await bash("git push origin main"))?.reason ?? "", /requires stage "release"/);
	assert.equal(await bash("git push origin main:refs/heads/main-backup"), undefined, "explicit non-default dest passes");
});

test("guard reads commands, not prose: a quoted body is data, a shell wrapper's payload is not", async () => {
	const pi = makePi();
	const repo = makeRepo();
	initPlaybook(repo);
	const ctx = makeCtx(repo);
	const bash = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx);
	// the v0.37.0 incident: a PR body whose text discussed a commit and the playbook path
	const body = 'gh pr create --title "t" --body "the tracking chore: git add -f .dev-flow/project.md && git commit -m x\\nthe safety copy: cp .dev-flow/project.md /tmp/bak"';
	assert.equal(await bash(body), undefined, "prose in a quoted argument is not a main-branch commit or a playbook write");
	assert.match((await bash('sh -c "git push origin main"'))?.reason ?? "", /stage "release"|forbidden/, "a wrapper cannot carry a push past the guard");
	assert.match((await bash("cp /tmp/bak .dev-flow/project.md"))?.reason ?? "", /operator playbook/, "the real write is still refused");
});

test("reflect <note>: section by wording, protocol lists open items, check-off semantics, status surfacing", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init"]);
	initPlaybook(repo);
	await flow(["start", "rfeat"]);
	await flow(["reflect", "test", "cmd", "is", "stale"]);
	await flow(["reflect", "--code", "the", "seed", "script", "skips", "admins"]);
	const reflFile = path.join(repo, ".dev-flow", "reflections.md");
	const r2 = await flow(["reflect", "ui", "panels", "are", "ugly", "in", "the", "plugin"]);
	assert.match(r2.content[0].text, /plugin note — not written to reflections\.md/, "a plugin-shaped note goes upstream, never into the project's file");
	assert.match(r2.content[0].text, /filed as plugin: plugin wording/, "the echo says why it was read as plugin");
	assert.ok(!readFileSync(reflFile, "utf8").includes("ui panels"), "nothing written");
	assert.match(readFileSync(reflFile, "utf8"), /## playbook\n\n- \[ \] \[r1\] test cmd is stale — rfeat \d{4}-\d{2}-\d{2}\n\n## code\n\n- \[ \] \[r2\] the seed script skips admins — rfeat /);
	const proto = await flow(["reflect"]);
	assert.match(proto.content[0].text, /flow reflect — session reflection \(dev-flow \d+\.\d+\.\d+, upstream: dmarchevsky\/pi-dev-flow\)/);
	assert.match(proto.content[0].text, /1\. delegate the review: call flow_stage\(op: "reflect"/, "a bound session delegates the review");
	assert.match(proto.content[0].text, /open items \(2\)/);
	assert.match(proto.content[0].text, /\[playbook\] test cmd is stale — rfeat \d{4}-\d{2}-\d{2}/);
	assert.match(proto.content[0].text, /\[code\] the seed script skips admins[\s\S]*patch flow/);
	writeFileSync(reflFile, readFileSync(reflFile, "utf8") + "- [x] already handled\n");
	const proto2 = await flow(["reflect"]);
	assert.match(proto2.content[0].text, /open items \(2\)/, "checked-off items stay out of the open list");
	assert.ok(!/open items[\s\S]*already handled/.test(proto2.content[0].text), "a checked-off item is not listed");
	const st = await flow(["status"]);
	assert.match(st.content[0].text, /↻ 2 reflection\(s\) open/);
});

test("reflect --playbook/--code file by decision, --plugin prints the upstream recipe, list numbers them, move re-files one, doctor reads the heading", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const reflFile = path.join(repo, ".dev-flow", "reflections.md");
	const a = await flow(["reflect", "--playbook", "the", "seed", "data", "note", "is", "stale"]);
	assert.match(a.content[0].text, /reflected as r1 \(playbook — as told\)/, "the echo names the row's id");
	const b = await flow(["reflect", "--code", "the", "deploy", "gate", "in", "CI", "is", "flaky"]);
	assert.match(b.content[0].text, /reflected as r2 \(code — as told\)/, "an explicit flag beats the keyword guess");
	assert.match(readFileSync(reflFile, "utf8"), /## code\n\n- \[ \] \[r2\] the deploy gate in CI is flaky — /);
	const before = readFileSync(reflFile, "utf8");
	const p = await flow(["reflect", "--plugin", "flow", "doctor", "prints", "twice"]);
	assert.match(p.content[0].text, /gh issue list --repo dmarchevsky\/pi-dev-flow --state all --search/);
	assert.match(p.content[0].text, /gh issue create --repo dmarchevsky\/pi-dev-flow --title "flow doctor prints twice"/);
	assert.match(p.content[0].text, /— reflection from \d{4}-\d{2}-\d{2}/);
	assert.ok(!/filed as plugin/.test(p.content[0].text), "an explicit --plugin needs no guess explanation");
	assert.equal(readFileSync(reflFile, "utf8"), before, "--plugin never writes the project's queue");
	const list = await flow(["reflect", "list"]);
	assert.match(list.content[0].text, /r1\. \[playbook\] the seed data note is stale/);
	assert.match(list.content[0].text, /r2\. \[code\] the deploy gate in CI is flaky/);
	const moved = await flow(["reflect", "move", "2", "--playbook"]);
	assert.match(moved.content[0].text, /r2 re-filed under ## playbook/);
	const filed = readFileSync(reflFile, "utf8");
	assert.ok(!/^## code$/m.test(filed), "the emptied section goes with its item");
	assert.equal(filed.split("- [ ] ").length - 1, 2, "the move moves one item, it does not copy it");
	assert.match((await flow(["reflect", "move", "1", "--playbook"])).content[0].text, /already under ## playbook/);
	assert.match((await flow(["reflect", "move", "9", "--code"])).content[0].text, /no open row r9 — open: r1, r2/);
	assert.match((await flow(["reflect", "move", "1", "--plugin"])).content[0].text, /plugin notes are not kept in reflections\.md/);
	assert.match((await flow(["reflect", "move", "1"])).content[0].text, /usage: flow reflect move <n> --playbook \| --code/);
	const doctor = await flow(["doctor"]);
	assert.match(doctor.content[0].text, /\[playbook\] the seed data note is stale/, "doctor labels from the heading the item lives under");
	assert.match(doctor.content[0].text, /docs flow/, "and routes it to the flow that can change the playbook");
	writeFileSync(reflFile, "# dev-flow reflections\n\n- [ ] orphan note — x 2026-01-01\n");
	assert.match((await flow(["doctor"])).content[0].text, /1 open item\(s\) sit outside ## playbook \/ ## code/);
	// a legacy ## plugin row is flagged: it belongs on GitHub
	writeFileSync(reflFile, "# dev-flow reflections\n\n## plugin\n\n- [ ] old plugin gripe — x 2026-01-01\n");
	assert.match((await flow(["doctor"])).content[0].text, /1 open item\(s\) under the legacy ## plugin heading belong on GitHub/);
	assert.match((await flow(["reflect", "list"])).content[0].text, /legacy ## plugin heading belong on GitHub/);
});

test("reflect done <n>: checks a fixed item off with date, slug and what fixed it — doctor stops re-reporting it (#165)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const file = path.join(repo, ".dev-flow", "reflections.md");
	writeFileSync(file, "# dev-flow reflections\n\n## playbook\n\n- [ ] seed cmd drifted — s 2026-10-01\n\n## code\n\n- [ ] seed skips admins — s 2026-10-02\n");
	assert.match((await flow(["reflect", "done", "3"])).content[0].text, /no open row r3 — open: r1, r2/);
	const r = await flow(["reflect", "done", "2", "PR", "#93"]);
	assert.ok(!r.isError, r.content[0].text);
	assert.match(r.content[0].text, /r2 checked off — seed skips admins — fixed: PR #93/);
	assert.match(readFileSync(file, "utf8"), /- \[x\] \[r2\] seed skips admins — s 2026-10-02 — fixed: \d{4}-\d\d-\d\d — PR #93/);
	assert.match((await flow(["reflect", "list"])).content[0].text, /1 open/);
	// gh#220: a fold closes several rows at once, and the list names the command that does it
	writeFileSync(file, "# dev-flow reflections\n\n## playbook\n\n- [ ] a drifted — s 2026-10-01\n- [ ] b drifted — s 2026-10-01\n- [ ] c drifted — s 2026-10-01\n");
	assert.match((await flow(["reflect", "list"])).content[0].text, /close fixed rows with flow reflect done <id>\[,<id>…\] "<what fixed it>" — never by editing reflections\.md/);
	const bad = await flow(["reflect", "done", "1,9", "nope"]);
	assert.ok(bad.isError && /no open row r9[\s\S]*nothing was checked off/.test(bad.content[0].text), bad.content[0].text);
	assert.ok(!readFileSync(file, "utf8").includes("[x]"), "one bad number closes none");
	const batch = await flow(["reflect", "done", "1,3", "playbook", "fold"]);
	assert.match(batch.content[0].text, /2 items checked off — fixed: playbook fold\n  r1\. a drifted[^\n]*\n  r3\. c drifted/, batch.content[0].text);
	assert.match(readFileSync(file, "utf8"), /- \[x\] \[r1\] a drifted[^\n]*fixed: \d{4}-\d\d-\d\d — playbook fold\n- \[ \] \[r2\] b drifted[^\n]*\n- \[x\] \[r3\] c drifted[^\n]*playbook fold/);
});

test("reflections are linked to the flow that fixes them: start --reflections, defer, finish closes the rest; ids survive tidy; reopen, --same, --evidence, plan", async (t) => {
	const origSpawn = stageWorkerSpawn.run;
	stageWorkerSpawn.run = async () => { throw new Error("this test must not spawn a worker"); };
	t.after(() => { stageWorkerSpawn.run = origSpawn; });
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	const file = path.join(repo, ".dev-flow", "reflections.md");
	// a ledger from before ids: the first read gives every row its id, closed rows included
	writeFileSync(file, "# dev-flow reflections\n\n## code\n\n- [x] old fix — s 2026-01-01 — fixed: v0\n- [ ] `scripts/harness.ts` lacks captureSurface — s 2026-01-02\n- [ ] scripts/harness.ts has no seed rows — s 2026-01-02\n- [ ] the flaky pi.test.ts — s 2026-01-03\n");
	const list = await flow(["reflect", "list"]);
	assert.match(list.content[0].text, /r2\. \[code\] `scripts\/harness\.ts` lacks captureSurface[\s\S]*r3\. \[code\] scripts\/harness\.ts has no seed rows[\s\S]*r4\. \[code\] the flaky pi\.test\.ts/, list.content[0].text);
	assert.match(readFileSync(file, "utf8"), /- \[x\] \[r1\] old fix/, "ids are written to the file, closed rows included");
	// a recurrence counts on its row; evidence rides on a new one
	assert.match((await flow(["reflect", "--same", "r4", "w.jsonl:12"])).content[0].text, /r4 seen again — now hit 2×/);
	assert.match((await flow(["reflect", "--code", "the", "seed", "skips", "admins", "--evidence=driver.jsonl:88"])).content[0].text, /reflected as r5 \(code — as told\): - \[ \] the seed skips admins — \d{4}-\d\d-\d\d · evidence: driver\.jsonl:88/);
	const plan = await flow(["reflect", "plan"]);
	assert.match(plan.content[0].text, /code · harness \(2 row\(s\), hit 2×\): r2,r3/, plan.content[0].text);
	assert.match(plan.content[0].text, /flow start fix-harness --patch --reflections=r2,r3/);
	// tidy archives; a mistaken close is reopened — from the archive too
	assert.match((await flow(["reflect", "tidy"])).content[0].text, /moved 1 closed item\(s\) to \.dev-flow\/reflections-archive\.md/);
	assert.match((await flow(["reflect", "reopen", "r1", "it", "came", "back"])).content[0].text, /r1 reopened \(taken back from the archive\) — old fix/);
	assert.match(readFileSync(file, "utf8"), /- \[ \] \[r1\] old fix — s 2026-01-01 · reopened \d{4}-\d\d-\d\d: it came back \(was fixed: v0\)/);
	assert.match((await flow(["reflect", "done", "r1", "really fixed"])).content[0].text, /r1 checked off/);
	// the link: a bad id refuses before anything is created
	const bad = await flow(["start", "fixh", "--patch", "--reflections=r2,r99"]);
	assert.ok(bad.isError && /--reflections names no open row r99/.test(bad.content[0].text), bad.content[0].text);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "fixh")), "nothing was created");
	const started = await flow(["start", "fixh", "--patch", "--reflections=r2,r3,r4"]);
	assert.match(started.content[0].text, /linked reflections[\s\S]*r2\. `scripts\/harness\.ts` lacks captureSurface/, started.content[0].text);
	assert.match(started.content[0].text, /linked reflections r2, r3, r4: fix each on this branch/, "the hint carries them");
	await flow(["approve", "--confirmed"]);
	assert.match((await flow(["reflect", "defer", "r4", "flaky", "test", "is", "its", "own", "flow"])).content[0].text, /r4 deferred by fixh — it stays open/);
	assert.match((await flow(["reflect", "defer", "r5", "x"])).content[0].text, /r5 is not linked to fixh — linked: r2, r3, r4/);
	commitWt(repo, "fixh");
	await flow(["verify", "--confirmed"]);
	await flow(["release", "--confirmed"]);
	const done = await flow(["finish", "--confirmed"]); // a fold flow: no closing reflection (the spawn would throw)
	assert.match(done.content[0].text, /reflections: closed r2, r3 as fixed by this flow; left open r4 \(flaky test is its own flow\)/, done.content[0].text);
	const after = readFileSync(file, "utf8");
	assert.match(after, /- \[x\] \[r2\][^\n]*fixed: \d{4}-\d\d-\d\d fixh — fixed by this flow/);
	assert.match(after, /- \[ \] \[r4\][^\n]*deferred by fixh \d{4}-\d\d-\d\d: flaky test is its own flow/);
});

test("a fold flow (--reflections) merges unreleased with no release call, refuses a versioned one, and finishes without the closing reflection", async (t) => {
	const origSpawn = stageWorkerSpawn.run;
	stageWorkerSpawn.run = async () => { throw new Error("a fold flow must not spawn the reflect worker"); };
	t.after(() => { stageWorkerSpawn.run = origSpawn; });
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\nreflect = always\n```\n"]);
	trackPlaybook(repo);
	const file = path.join(repo, ".dev-flow", "reflections.md");
	writeFileSync(file, "# dev-flow reflections\n\n## code\n\n- [ ] `src/a.ts` lacks a guard — s 2026-01-02\n");
	await flow(["reflect", "list"]);
	const started = await flow(["start", "fixa", "--patch", "--reflections=r1"]);
	assert.match(started.content[0].text, /fold flow: it merges unreleased[\s\S]*finishes without a closing reflection/, started.content[0].text);
	assert.ok(!/release call/.test(started.content[0].text.split("next:")[1] ?? ""), "the Approve? hint asks no release call");
	const st = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "fixa", "state.json"), "utf8"));
	assert.equal(st().versionChoice, "unreleased");
	const minor = await flow(["approve", "--confirmed", "--version=minor"]);
	assert.ok(minor.isError && /a fold flow \(linked reflections r1\) always merges unreleased/.test(minor.content[0].text), minor.content[0].text);
	const ok = await flow(["approve", "--confirmed"]);
	assert.ok(!ok.isError, ok.content[0].text);
	const bump = await flow(["bump", "minor", "--confirmed"]);
	assert.ok(bump.isError && /bump FAILED[\s\S]*always merges unreleased/.test(bump.content[0].text), bump.content[0].text);
	commitWt(repo, "fixa");
	const vmajor = await flow(["verify", "--confirmed", "--version=major"]);
	assert.ok(vmajor.isError && /verify gate FAILED[\s\S]*always merges unreleased/.test(vmajor.content[0].text), vmajor.content[0].text);
	assert.ok(!(await flow(["verify", "--confirmed"])).isError);
	const wt = path.join(repo, ".dev-flow", "fixa", "worktree");
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- the guard\n");
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"]);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "changelog"]);
	const rel = await flow(["release", "--confirmed"]);
	assert.ok(!rel.isError, rel.content[0].text);
	// friction and reflect = always would run the worker on any other flow
	writeFileSync(path.join(repo, ".dev-flow", "fixa", "state.json"), JSON.stringify({ ...st(), friction: 3 }, null, 2));
	const done = await flow(["finish", "--confirmed"]);
	assert.ok(!done.isError, done.content[0].text);
	assert.match(done.content[0].text, /closing reflection skipped: a fold flow/, done.content[0].text);
	assert.match(readFileSync(file, "utf8"), /- \[x\] \[r1\][^\n]*fixed by this flow/);
});

test("reflect tidy: drops closed items; the nudge fires once the pile is worth a tidy", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const reflFile = path.join(repo, ".dev-flow", "reflections.md");
	const none = await flow(["reflect", "tidy"]);
	assert.match(none.content[0].text, /nothing to tidy/, "no queue, nothing to do");
	await flow(["reflect", "the seed data is stale"]);
	writeFileSync(reflFile, readFileSync(reflFile, "utf8") + "- [x] handled one — fixed: v0.1\n");
	const quiet = await flow(["reflect", "the", "readme", "is", "out", "of", "date"]);
	assert.ok(!/closed reflection\(s\)/.test(quiet.content[0].text), "one closed item among open ones is not worth a tidy yet");
	const old = Array.from({ length: 5 }, (_, i) => `- [x] handled ${i} — s 2026-01-0${i + 1} — fixed: v0.1`).join("\n");
	writeFileSync(reflFile, readFileSync(reflFile, "utf8") + old + "\n");
	const queued = await flow(["reflect", "the", "docs", "page", "lies"]);
	assert.match(queued.content[0].text, /↻ 6 closed reflection\(s\) — flow reflect tidy moves them to the archive/, "queueing a note points at the tidy once the pile is real");
	assert.match((await flow(["reflect"])).content[0].text, /↻ 6 closed reflection\(s\)/, "the protocol carries the hint too");
	assert.match((await flow(["doctor"])).content[0].text, /↻ 6 closed reflection\(s\)/, "doctor carries it too");
	assert.match((await flow(["reflect", "tidy", "up", "the", "readme"])).content[0].text, /reflected as r\d+ \(playbook — playbook wording\): - \[ \] tidy up the readme/);
	const t = await flow(["reflect", "tidy"]);
	assert.match(t.content[0].text, /moved 6 closed item\(s\) to \.dev-flow\/reflections-archive\.md — 4 open; ids are unchanged/);
	assert.ok(!readFileSync(reflFile, "utf8").includes("- [x]"), "closed lines are gone from the file");
	assert.match(readFileSync(path.join(repo, ".dev-flow", "reflections-archive.md"), "utf8"), /- \[x\] \[r\d+\] handled one — fixed: v0\.1/, "and kept in the archive, ids and fixed-notes intact");
	const again = await flow(["reflect", "tidy"]);
	assert.match(again.content[0].text, /nothing to tidy \(4 open, 0 closed\)/);
});

test("bare reflect prints the protocol in a foreign repo: plugin findings become upstream issues", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const proto = await flow(["reflect"]);
	assert.match(proto.content[0].text, /1\. review the current session log in full/, "unbound: inline review");
	assert.match(proto.content[0].text, /fold plugin → flow reflect --plugin "<note>" prints the upstream recipe/);
	assert.match(proto.content[0].text, /dev-flow plugin feedback is never written there/);
});

test("flow doctor no longer queues: reflect is the only queue command", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const d = await flow(["doctor", "reflect", "some", "note"]);
	assert.match(d.content[0].text, /investigate: "reflect some note"/, "the old form falls through to the fresh-note brief");
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "reflections.md")), "doctor writes nothing — the queue lives at flow reflect");
});

test("checkpoint contract: --confirmed walks every gate with zero dialogs", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let dialogs = 0;
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => { dialogs++; return false; }, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\ndev = touch dev-up\n```\n\n- [ ] operator item\n- [ ] (ui) mockup item\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "ck"]);
	mkdirSync(path.join(repo, ".dev-flow", "ck", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ck", "plan", "plan.md"), MIN_PLAN);
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /plan approved \(confirmed by operator instruction\)/);
	await flow(["check"]);
	commitWt(repo, "ck");
	const v = await flow(["verify", "--confirmed"]);
	assert.match(v.content[0].text, /verified \(confirmed by operator instruction\) — entering pre-release/);
	assert.equal(dialogs, 0, "operator answered in chat — gates must not ask again");
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "ck", "state.json"), "utf8"));
	assert.ok(st.checks.dev?.ok, "dev deploy ran and recorded before verification");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "ck", "worktree", "dev-up")), "dev deploy ran in the worktree");
	// ui-only item stayed out of the non-UI feature's hash: implement confirm hashed exactly 1 item
	assert.equal(st.confirmations.implement.hash.length, 12);
	const cwt = path.join(repo, ".dev-flow", "ck", "worktree");
	execFileSync("git", ["-C", cwt, "add", "-A"]);
	execFileSync("git", ["-C", cwt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "dev artifact"]);
	execFileSync("git", ["-C", repo, "merge", "-q", "--ff", "feat/ck"]); // simulate the merge landing on main
	// the artifact commit moved the tree state the earlier green was taken against — the honest pre-release order is: commit, then check, then the gate
	assert.ok(!(await flow(["check"])).isError);
	assert.match((await flow(["release", "--confirmed"])).content[0].text, /release approved/);
	const rd = await flow(["release-done", "--confirmed"]); // flag still accepted, as a no-op — release-done asks nothing
	assert.match(rd.content[0].text, /release recorded as complete/);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "ck", "state.json")), "release-done records the release; closing out is finish's job");
	markReflected(repo, "ck"); // the closing reflection already ran — this test is about the cleanup
	const fin = await flow(["finish", "--confirmed"]);
	assert.match(fin.content[0].text, /feature ck done — worktree and branch feat\/ck removed.*Re-read flow status before reporting open flows/, "finish sends the agent to a fresh status — siblings may have finished mid-session");
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "ck")), "feature dir gone after finish");
	assert.equal(dialogs, 0, "still zero dialogs at the end");
});

test("finish keeps state.json when part of the feature folder will not go, and a second finish completes", { skip: process.getuid?.() === 0 && "root can delete anything" }, async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "ck"]);
	mkdirSync(path.join(repo, ".dev-flow", "ck", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ck", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "ck");
	await flow(["verify", "--confirmed"]);
	execFileSync("git", ["-C", repo, "merge", "-q", "--ff", "feat/ck"]);
	await flow(["check"]);
	await flow(["release", "--confirmed"]);
	await flow(["release-done"]);
	markReflected(repo, "ck");
	// a container's data dir: files the operator's user cannot read or delete
	const stuck = path.join(repo, ".dev-flow", "ck", "dev-data");
	mkdirSync(path.join(stuck, "letta-home"), { recursive: true });
	writeFileSync(path.join(stuck, "letta-home", "db"), "x");
	chmodSync(stuck, 0o500);
	try {
		const fin = await flow(["finish", "--confirmed"]);
		assert.ok(fin.isError, fin.content[0].text);
		assert.match(fin.content[0].text, /^finish stopped — could not remove \.dev-flow\/ck\/dev-data.*sudo rm -rf/s);
		assert.match(fin.content[0].text, /The rest is done: feature ck done — worktree and branch feat\/ck removed/);
		const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "ck", "state.json"), "utf8"));
		assert.deepEqual(st.cleanupLeft, [".dev-flow/ck/dev-data"], "state.json stays and names what is left — no ghost");
		assert.match(st.finishStopped?.reason ?? "", /could not remove/);
		assert.ok(!existsSync(path.join(repo, ".dev-flow", "ck", "plan")), "everything else went");
		const again = await flow(["finish"]);
		assert.ok(again.isError && /could not remove/.test(again.content[0].text), "still stuck: the re-run asks again, with no Finish? question");
	} finally {
		chmodSync(stuck, 0o700);
	}
	const done = await flow(["finish"]);
	assert.ok(!done.isError, done.content[0].text);
	assert.match(done.content[0].text, /feature ck done — \.dev-flow\/ck\/ removed \(the rest was closed by the earlier finish\)/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "ck")));
});

test("release with a stale session build: a note, never a question or a block; stamped for release-done", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	await flow(["start", "stale"]);
	mkdirSync(path.join(repo, ".dev-flow", "stale", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "stale", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "stale");
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/);
	try {
		process.env.DEV_FLOW_LOADED_VERSION = "0.0.1";
		assert.match((await flow(["version"])).content[0].text, /this session runs 0\.0\.1/, "flow version names the stale build");
		// the session build was the operator's choice when they loaded it: Release? still answers itself
		const ok = await flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /release approved \(auto-answered/, "a stale build asks nothing");
		assert.match(ok.content[0].text, /released under dev-flow 0\.0\.1 \(the dev-flow install ships \d[^)]*\) — proofs newer than 0\.0\.1 did not run/, "the note names both builds and what did not run");
		assert.match(ok.content[0].text, /\/reload picks up the newer build/);
		const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "stale", "state.json"), "utf8"));
		assert.match(st.staleBuild, /^0\.0\.1 \(the dev-flow install /, "stamped for release-done's backstop");
		const rd = await flow(["release-done"]);
		assert.match(rd.content[0].text, /release recorded as complete/, "the release records normally");
		assert.match(rd.content[0].text, /stale build noted at the release gate/, "release-done repeats the note");
	} finally {
		delete process.env.DEV_FLOW_LOADED_VERSION;
	}
});

test("release-done skew warning is self-contained: version pair and second registered copy (#117)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	await flow(["start", "skew"]);
	mkdirSync(path.join(repo, ".dev-flow", "skew", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "skew", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "skew");
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/);
	// the release gate runs on a build nobody doubts (no stale stamp); the skew surfaces only at release-done
	try {
		process.env.DEV_FLOW_LOADED_VERSION = "99.0.0";
		assert.match((await flow(["release", "--confirmed"])).content[0].text, /release approved/);
		// between the gate and release-done the session turns out to run an older build, and a second copy sits registered
		process.env.DEV_FLOW_LOADED_VERSION = "0.0.1";
		testSeams.copies.push({ dir: "/other/source/pi-dev-flow", version: "0.57.0", pid: process.pid, at: new Date().toISOString() });
		const rd = await flow(["release-done"]);
		assert.match(rd.content[0].text, /release recorded as complete/);
		assert.match(rd.content[0].text, /this session runs dev-flow 0\.0\.1, the dev-flow install ships \d/, "the warning prints the session vs install pair — self-contained, not 'not the build the disk ships'");
		assert.match(rd.content[0].text, /other dev-flow copy registered.*0\.57\.0/, "names the second registered copy — the confusion the report blamed the skew on");
	} finally {
		delete process.env.DEV_FLOW_LOADED_VERSION;
		for (let i = testSeams.copies.length - 1; i >= 0; i--) if (testSeams.copies[i].dir === "/other/source/pi-dev-flow") testSeams.copies.splice(i, 1);
	}
});

test("a dev-flow checkout ahead of the running build names itself at start, version and status", async () => {
	// the reflection: an old loaded build started a release in its own checkout, and nothing said the checkout had moved on
	const pi = makePi();
	const repo = makeRepo();
	writeFileSync(path.join(repo, "package.json"), JSON.stringify({ name: "pi-dev-flow", version: "99.0.0" }));
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	try {
		process.env.DEV_FLOW_LOADED_VERSION = "0.0.1";
		const started = await flow(["start", "ahead"]);
		assert.match(started.content[0].text, /this session runs dev-flow 0\.0\.1, this checkout ships 99\.0\.0/, "start names the checkout's build, not only its own");
		assert.match(started.content[0].text, /started at stage plan \(ui=false, dev-flow 0\.0\.1\)/, "the stamp records what ran, not what the disk claims");
		const v = await flow(["version"]);
		assert.match(v.content[0].text, /^dev-flow 99\.0\.0/, "in the dev-flow repo the checkout's manifest is the yardstick");
		assert.match(v.content[0].text, /but this session runs 0\.0\.1/, "and the session says so plainly");
		const st = await flow(["status"]);
		assert.match(st.content[0].text, /⚠ this session runs dev-flow 0\.0\.1, this checkout ships 99\.0\.0/, "the glance surface carries it too");
	} finally {
		delete process.env.DEV_FLOW_LOADED_VERSION;
	}
});

test("guard: a scratch file outside the checkout is stage-free while the worktree rule holds", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const write = (p: string) => pi.handlers.tool_call[0]({ toolName: "write", input: { path: p } }, ctx);
	await flow(["init", "--write", TEST_MD]);
	await flow(["start", "scratch"]);
	mkdirSync(path.join(repo, ".dev-flow", "scratch", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "scratch", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	assert.match((await write(path.join(repo, "junk.ts")))?.reason ?? "", /edit its worktree/, "the checkout stays confined to the worktree");
	// gh#258's shape: an edit of a tracked file by its main-checkout path, relative to the session's cwd
	const edit = (p: string) => pi.handlers.tool_call[0]({ toolName: "edit", input: { path: p, edits: [{ oldText: "# scratch", newText: "# changed" }] } }, ctx);
	assert.match((await edit("README.md"))?.reason ?? "", /edit its worktree \(\.dev-flow\/scratch\/worktree\)/, "an edit of a tracked main-checkout file is refused and names the worktree");
	assert.equal(await edit(".dev-flow/scratch/worktree/README.md"), undefined, "the same file in the worktree is the working area");
	assert.equal(await write(path.join(tmpdir(), "split_skill.py")), undefined, "a throwaway in the OS temp dir is not a repo write");
	assert.equal(await write(path.join(tmpdir(), "nested", "x.py")), undefined, "including a scratch directory the agent makes for itself");
});

test("release tail: a dirty worktree fails the release gate; finish refuses and names paths too (gh#131)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => true, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo); // keep the main checkout clean — finish's first wall is the main-checkout dirty check
	await flow(["start", "dirt"]);
	mkdirSync(path.join(repo, ".dev-flow", "dirt", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "dirt", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "dirt");
	await flow(["verify", "--confirmed"]);
	writeFileSync(path.join(repo, ".dev-flow", "dirt", "worktree", "loose.txt"), "uncommitted\n");
	const rel = await flow(["release", "--confirmed"]);
	assert.ok(rel.isError && rel.content[0].text.includes("loose.txt"), `release refuses while the worktree holds uncommitted paths — a merge ships the branch, not the working tree: ${rel.content[0].text}`);
	commitWt(repo, "dirt", "keep loose");
	const ok = await flow(["release", "--confirmed"]);
	assert.match(ok.content[0].text, /release approved/);
	assert.match(ok.content[0].text, /0 uncommitted path\(s\)/, "the approved line says what the merge carries, like verify's does");
	const rd = await flow(["release-done", "--confirmed"]);
	assert.match(rd.content[0].text, /release recorded as complete/);
	writeFileSync(path.join(repo, ".dev-flow", "dirt", "worktree", "late.txt"), "forgot this\n");
	const fin = await flow(["finish", "--confirmed"]);
	assert.ok(fin.isError && fin.content[0].text.includes("late.txt"), `finish reports the paths it refuses on, not just the count: ${fin.content[0].text}`);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "dirt", "state.json")), "feature stays until the operator sorts it out");
});

test("guard attribution: the claim on disk binds a session the in-memory map never saw; refusals say so", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo); // key: cwd:<repo> — what the gates bind under
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "ga"]);
	mkdirSync(path.join(repo, ".dev-flow", "ga", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ga", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "ga");
	await flow(["verify", "--confirmed"]);
	await flow(["release", "--confirmed"]); // ga is at stage release, bound in memory under key cwd:<repo>
	// a second unfinished feature so the repo stays ambiguous for anyone unbound…
	await flow(["start", "gb"]);
	// the ghost ctx is what a second registered dev-flow copy looks like: same repo,
	// different module state, so its bindings map never saw the flow use
	const ghost = { ...makeCtx(repo), sessionManager: { getSessionId: () => "ghost-copy" } };
	const guard = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ghost) as Promise<{ block?: boolean; reason?: string } | undefined>;
	execFileSync("git", ["-C", repo, "branch", "up", "main"]);
	const blocked = await guard("git merge --ff-only up");
	assert.ok(blocked?.block, "unattributed and two features — the merge is refused");
	assert.match(blocked!.reason ?? "", /not attributed to a bound feature/, "the refusal admits it never found the feature instead of lying about the stage");
	assert.match(blocked!.reason ?? "", /session sid:ghost-copy/, "the refusal names the key it tried");
	// the claim is the persisted binding: stamp ga's claim with the ghost key (what flow use writes
	// to disk for its session) and the same guard call attributes ga at stage release
	writeFileSync(path.join(repo, ".dev-flow", "ga", "claim.json"), JSON.stringify({ key: "sid:ghost-copy", pid: process.pid, at: new Date().toISOString() }));
	assert.equal(await guard("git merge --ff-only up"), undefined, "the claim on disk attributes the call — stage release, merge allowed");
});

test("flow version names a second dev-flow copy registered in this process", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const copies = testSeams.copies;
	// the smoke suite cannot import a second copy of the module, so it plants what a real
	// duplicate registration would have left in the shared process registry
	copies.push({ dir: "/other/source/pi-dev-flow", version: "0.9.9", pid: process.pid, at: new Date().toISOString() });
	try {
		const v = await flow(["version"]);
		assert.match(v.content[0].text, /other dev-flow cop\w registered in this process: \/other\/source\/pi-dev-flow \(0\.9\.9\)/, "version prints the duplicate copy");
	} finally {
		for (let i = copies.length - 1; i >= 0; i--) if (copies[i].dir === "/other/source/pi-dev-flow") copies.splice(i, 1);
	}
});

test("the newest dev-flow copy judges the guards alone — a stale duplicate goes silent", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "election"]);
	mkdirSync(path.join(repo, ".dev-flow", "election", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "election", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const guard = () => pi.handlers.tool_call[0]({ toolName: "bash", input: { command: "git commit -m x", timeout: 60 } }, ctx) as Promise<{ block?: boolean } | undefined>;
	assert.ok(await guard(), "as the newest copy, this one blocks a main-checkout commit");
	testSeams.copies.push({ dir: "/newer/source/pi-dev-flow", version: "999.0.0", pid: process.pid, at: new Date().toISOString() });
	try {
		assert.equal(await guard(), undefined, "a newer copy registered in this process silences this one — stale code judges nothing");
		const v = await flow(["version"]);
		assert.match(v.content[0].text, /this call served by \S+ \(.+\); this copy is older and stays silent/, "version names the speaker and its silence");
	} finally {
		for (let i = testSeams.copies.length - 1; i >= 0; i--) if (testSeams.copies[i].dir === "/newer/source/pi-dev-flow") testSeams.copies.splice(i, 1);
	}
	assert.ok(await guard(), "remove the newer copy and this one judges again");
	const s = await flow(["version"]);
	assert.ok(!/this call served by/.test(s.content[0].text), "no duplicate — no speaker stamp");
});

test("flow finish judges the local default branch: playbook tracking is a note, other local-only work is named with the checkout's branch (gh#228, gh#234)", async () => {
	const pi = makePi();
	const parent = mkdtempSync(path.join(tmpdir(), "df-ahead-"));
	const origin = path.join(parent, "origin.git");
	execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q", "--bare", origin]);
	const repo = path.join(parent, "work");
	execFileSync("git", ["clone", "-q", origin, repo]);
	execFileSync("git", ["-C", repo, "config", "user.email", "t@t"]);
	execFileSync("git", ["-C", repo, "config", "user.name", "t"]);
	writeFileSync(path.join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
	execFileSync("git", ["-C", repo, "add", "-A"]);
	execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
	execFileSync("git", ["-C", repo, "push", "-q", "origin", "main"]);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo); // what flow init --track does: a playbook commit on local main, never pushed
	await walkToImplement(flow, repo, "ah");
	await flow(["verify", "--confirmed"]);
	assert.match((await flow(["release", "--confirmed"])).content[0].text, /release approved/);
	await flow(["release-done"]);
	markReflected(repo, "ah");
	// release chores that never reached origin, seen from a main checkout parked on another branch
	const allow = { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } };
	writeFileSync(path.join(repo, "chore.txt"), "x\n");
	execFileSync("git", ["-C", repo, "add", "chore.txt"]);
	execFileSync("git", ["-C", repo, "commit", "-qm", "release chore"], allow);
	execFileSync("git", ["-C", repo, "switch", "-q", "-c", "side"]);
	const blocked = await flow(["finish", "--confirmed"]);
	assert.ok(blocked.isError);
	assert.match(blocked.content[0].text, /local main has 2 commit\(s\) origin\/main does not have \(the main checkout is on side, not main — this is the local main branch\): \w+ release chore \| \w+ track playbook/, blocked.content[0].text);
	assert.doesNotMatch(blocked.content[0].text, /HEAD is not on origin/);
	// drop the chore: only the playbook commit is local-only now — a note, not a block, and no push to main is asked for
	execFileSync("git", ["-C", repo, "branch", "-f", "main", "main~1"]);
	const fin = await flow(["finish", "--confirmed"]);
	assert.ok(!fin.isError, fin.content[0].text);
	assert.match(fin.content[0].text, /local main carries 1 playbook commit\(s\) origin\/main does not have[\s\S]*never a direct push to main/, fin.content[0].text);
});

test("flow finish fast-forwards a main checkout that trails origin", async () => {
	const pi = makePi();
	const parent = mkdtempSync(path.join(tmpdir(), "df-ff-"));
	const origin = path.join(parent, "origin.git");
	execFileSync("git", ["-c", "init.defaultBranch=main", "init", "-q", "--bare", origin]);
	const repo = path.join(parent, "work");
	execFileSync("git", ["clone", "-q", origin, repo]);
	execFileSync("git", ["-C", repo, "config", "user.email", "t@t"]);
	execFileSync("git", ["-C", repo, "config", "user.name", "t"]);
	writeFileSync(path.join(repo, "f"), "a\n");
	writeFileSync(path.join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
	execFileSync("git", ["-C", repo, "add", "-A"]);
	execFileSync("git", ["-C", repo, "commit", "-qm", "seed"]);
	execFileSync("git", ["-C", repo, "push", "-q", "origin", "main"]);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	execFileSync("git", ["-C", repo, "push", "-q", "origin", "main"]); // HEAD must stay on origin for finish
	await flow(["start", "ff"]);
	mkdirSync(path.join(repo, ".dev-flow", "ff", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ff", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "ff");
	await flow(["verify", "--confirmed"]);
	const rel = await flow(["release", "--confirmed"]);
	assert.match(rel.content[0].text, /release approved/, rel.content[0].text);
	const rd = await flow(["release-done"]);
	assert.match(rd.content[0].text, /release recorded/, rd.content[0].text);
	// someone else lands a commit on origin/main while the flow closes out — the shipped history
	// moves past the local main checkout, and finish must bring the checkout along
	const other = path.join(parent, "other");
	execFileSync("git", ["clone", "-q", origin, other]);
	execFileSync("git", ["-C", other, "config", "user.email", "o@o"]);
	execFileSync("git", ["-C", other, "config", "user.name", "o"]);
	writeFileSync(path.join(other, "g"), "b\n");
	execFileSync("git", ["-C", other, "add", "-A"]);
	execFileSync("git", ["-C", other, "commit", "-qm", "landed after the release"]);
	execFileSync("git", ["-C", other, "push", "-q", "origin", "main"]);
	execFileSync("git", ["-C", repo, "fetch", "-q", "origin"]);
	markReflected(repo, "ff"); // the closing reflection already ran — this test is about the cleanup
	const fin = await flow(["finish", "--confirmed"]);
	assert.match(fin.content[0].text, /local main fast-forwarded to origin\/main/, "close-out syncs the checkout it just released into");
	const sha = (dir: string, ref: string) => execFileSync("git", ["-C", dir, "rev-parse", ref]).toString().trim();
	assert.equal(sha(repo, "main"), sha(repo, "origin/main"), "local main caught up");
	assert.equal(sha(repo, "main"), sha(other, "main"), "and it holds the commit that landed late");
});

test("roadmap: add → list → pick → done → tidy route through the backlog file", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	const rf = path.join(repo, ".dev-flow", "roadmap.md");
	assert.match((await flow(["roadmap"])).content[0].text, /empty/, "empty roadmap is a listing, not an error");
	assert.ok((await flow(["roadmap", "pick", "1", "nope"])).isError, "nothing to pick yet");
	assert.match((await flow(["roadmap", "add", "dark", "mode"])).content[0].text, /added — 1 open/);
	await flow(["roadmap", "add", "roadmap tidy"]);
	assert.match((await flow(["roadmap"])).content[0].text, /1\. dark mode[\s\S]*2\. roadmap tidy/, "numbered open items");
	assert.match((await flow(["roadmap", "pick", "1", "dark-mode"])).content[0].text, /now: flow start dark-mode/, "pick stamps and points at flow start (one verb)");
	assert.match(readFileSync(rf, "utf8"), /- \[ \] dark mode \(dark-mode\)/);
	assert.match((await flow(["roadmap", "done", "2"])).content[0].text, /item 2 marked done \(1 open\)/);
	assert.match((await flow(["roadmap", "done", "5"])).content[0].text, /5 is not an open row \(1\) — nothing was changed/);
	// gh#245: row numbers survive a done — "close 1 and 3" in two calls closes the two items named
	await flow(["roadmap", "add", "third"]);
	await flow(["roadmap", "add", "fourth"]);
	assert.match((await flow(["roadmap"])).content[0].text, /1\. dark mode[\s\S]*3\. third[\s\S]*4\. fourth/, "a done row keeps its number");
	assert.match((await flow(["roadmap", "done", "1,3"])).content[0].text, /2 items marked done \(1 open\) — 1\. dark mode \(dark-mode\) \| 3\. third/);
	assert.ok((await flow(["roadmap", "done", "4,9"])).isError, "one bad number closes none");
	assert.match(readFileSync(rf, "utf8"), /- \[ \] fourth/);
	assert.match((await flow(["roadmap", "tidy"])).content[0].text, /dropped 3 done item\(s\) — 1 open; the row numbers changed/);
	assert.ok(!readFileSync(rf, "utf8").includes("[x]"), "tidy drops the history line");
	assert.match((await flow(["status"])).content[0].text, /1 roadmap item\(s\) open/, "status nudges the backlog");
});

test("spin-off: roadmap add --slug --brief seeds the new plan; a hand-made ghost dir is adopted, not a dead end", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	assert.ok((await flow(["roadmap", "add", "x", "--slug=Bad Slug"])).isError, "the slug is validated");
	const add = await flow(["roadmap", "add", "message", "channel", "visibility", "--slug=mcv", "--brief=hide muted channels\nper-user toggle"]);
	assert.match(add.content[0].text, /stamped for mcv with a brief — flow start mcv seeds its plan/);
	const start = await flow(["start", "mcv"]);
	assert.ok(!start.isError, start.content[0].text);
	// OpenSpec by default: the brief seeds the change's proposal.md, under ## Why
	assert.match(start.content[0].text, /seeded plan\/proposal\.md with its brief/);
	const plan = readFileSync(path.join(repo, ".dev-flow", "mcv", "plan", "proposal.md"), "utf8");
	assert.match(plan, /## Why/);
	assert.match(plan, /> Carried over from the roadmap: message channel visibility \(mcv\)\n>\n> hide muted channels\n> per-user toggle/);

	// a ghost: plan/ written by hand, no state.json
	const ghostPlan = path.join(repo, ".dev-flow", "ghosty", "plan");
	mkdirSync(ghostPlan, { recursive: true });
	writeFileSync(path.join(ghostPlan, "plan.md"), "# hand-made draft\n");
	const use = await flow(["use", "ghosty"]);
	assert.ok(use.isError && /ghost[\s\S]*flow start ghosty --confirmed adopts/.test(use.content[0].text), "use points at adoption");
	execFileSync("git", ["-C", repo, "checkout", "-q", "main"]);
	const refused = await flow(["start", "ghosty"]);
	assert.ok(refused.isError && /is a ghost — plan\/ \(plan\.md\)/.test(refused.content[0].text), "start names the ghost and asks for the operator's word");
	const adopted = await flow(["start", "ghosty", "--confirmed"]);
	assert.ok(!adopted.isError, adopted.content[0].text);
	assert.match(adopted.content[0].text, /adopted ghost \.dev-flow\/ghosty\//);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "ghosty", "state.json")), "state created");
	assert.equal(readFileSync(path.join(ghostPlan, "plan.md"), "utf8"), "# hand-made draft\n", "the hand-made draft is kept");
});

test("a feature dir with no state.json and no plan/ is a ghost too: named, adoptable, a stray worktree named first (gh#178)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	// what a crashed flow leaves: scratch files and rescued mockups, the state gone
	const dir = path.join(repo, ".dev-flow", "left");
	mkdirSync(path.join(dir, "tmp"), { recursive: true });
	writeFileSync(path.join(dir, "tmp", "shot.png"), "png");
	const use = await flow(["use", "left"]);
	assert.match(use.content[0].text, /\.dev-flow\/left\/ exists but has no state\.json \(a ghost: tmp\/\)[\s\S]*flow start left --confirmed adopts it as a new feature, keeping its files/, use.content[0].text);
	const asked = await flow(["start", "left"]);
	assert.ok(asked.isError);
	assert.match(asked.content[0].text, /is a ghost — tmp\/ but no state\.json[\s\S]*flow start left --confirmed/, asked.content[0].text);
	assert.doesNotMatch(asked.content[0].text, /already exists — flow use/);
	const adopted = await flow(["start", "left", "--confirmed"]);
	assert.match(adopted.content[0].text, /adopted ghost \.dev-flow\/left\/ — kept tmp\//, adopted.content[0].text);
	assert.equal(readFileSync(path.join(dir, "tmp", "shot.png"), "utf8"), "png", "the leftover files survive");
	await flow(["abort", "left", "--confirmed"]);
	// a leftover worktree/ is not adoptable: a new start would collide with it
	const wdir = path.join(repo, ".dev-flow", "wt-left");
	mkdirSync(path.join(wdir, "worktree"), { recursive: true });
	writeFileSync(path.join(wdir, "notes.md"), "x");
	const wt = await flow(["start", "wt-left", "--confirmed"]);
	assert.ok(wt.isError);
	assert.match(wt.content[0].text, /has a worktree\/ but no state\.json[\s\S]*git worktree remove --force \.dev-flow\/wt-left\/worktree[\s\S]*adopts the rest \(notes\.md\)/, wt.content[0].text);
	assert.ok(!existsSync(path.join(wdir, "state.json")));
	assert.match((await flow(["use", "wt-left"])).content[0].text, /Its worktree\/ must go first/);
});

test("finish closes a released feature only: refuses early, then removes worktree, branch and state", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## plan\n\n```flow\nspecs = plan\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["roadmap", "add", "the finishing move"]);
	await flow(["roadmap", "pick", "1", "fin"]);
	await flow(["start", "fin"]);
	mkdirSync(path.join(repo, ".dev-flow", "fin", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "fin", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "fin");
	await flow(["verify", "--confirmed"]);
	const early = await flow(["finish"]);
	assert.ok(early.isError && early.content[0].text.includes("no release is recorded; publish it first — flow release"), "finish refuses until the release is recorded");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "fin", "state.json")), "a refused finish removes nothing");
	await flow(["release", "--confirmed"]);
	await flow(["release-done", "--confirmed"]);
	// three open playbook items: finish (the moment between flows) suggests one docs flow for them
	writeFileSync(path.join(repo, ".dev-flow", "reflections.md"), "# dev-flow reflections\n\n## playbook\n\n- [ ] a — s 2099-01-01\n- [ ] b — s 2099-01-01\n- [ ] c — s 2099-01-01\n");
	// finish runs the closing reflection before it touches anything, files the reviewer's own fold/drop and closes out
	const worker = fakeWorker([() => "REPORT\nF1 | fold | docs | the release chore push surprised the operator | dup: none | why: real friction | evidence: driver.jsonl:9\nF2 | drop | code | a one-off typo | dup: none | why: one-off | evidence: driver.jsonl:12"]);
	const orig = stageWorkerSpawn.run;
	let spawned: { work: string } | undefined;
	stageWorkerSpawn.run = async (o) => { spawned = o; return worker as never; };
	let done: { content: [{ text: string }]; isError?: boolean };
	try {
		done = await flow(["finish", "--note=the operator disliked the double prompt"]);
	} finally {
		stageWorkerSpawn.run = orig;
	}
	assert.equal(spawned?.work, repo, "finish ran the reflect worker in the main checkout");
	assert.match(worker.prompts[0], /Operator context: the operator disliked the double prompt/, "--note reaches the worker");
	assert.ok(!done.isError && !/NEEDS-OPERATOR/.test(done.content[0].text), `no fold/drop question: ${done.content[0].text}`);
	assert.match(done.content[0].text, /closing reflection — the reviewer's recommendations were applied[\s\S]*1\. folded as r4 \(playbook\): the release chore push surprised the operator[\s\S]*2\. dropped: a one-off typo/, done.content[0].text);
	assert.match(readFileSync(path.join(repo, ".dev-flow", "reflections.md"), "utf8"), /- \[ \] \[r4\] the release chore push surprised the operator[^\n]*evidence: driver\.jsonl:9/, "the fold is recorded");
	assert.ok(!/one-off typo/.test(readFileSync(path.join(repo, ".dev-flow", "reflections.md"), "utf8")), "a drop records nothing");
	assert.match(done.content[0].text, /feature fin done — worktree and branch feat\/fin removed.*roadmap: 1 item\(s\) marked done/, "finish checks off the picked backlog item");
	assert.match(done.content[0].text, /Finish\? answered itself/, "nothing was left open");
	assert.match(done.content[0].text, /⚑ fix the open reflections now\? \(4 playbook items batch into one docs flow\)/, "finish suggests the fix when a rule fires");
	assert.ok(!/Reflection skipped/.test(done.content[0].text), "a reflected flow names no skip");
	assert.match(readFileSync(path.join(repo, ".dev-flow", "roadmap.md"), "utf8"), /- \[x\] the finishing move \(fin\) — done: \d{4}-\d{2}-\d{2}/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "fin")), "the flow state folder is gone");
	assert.throws(() => execFileSync("git", ["-C", repo, "rev-parse", "--verify", "feat/fin"]));
});

test("finish files the reviewer's recommendations: a dup row counts a recurrence, gh# is already filed, plugin is named for the operator, fixed rows are proposed", async () => {
	const { applyReflectFindings } = await import("../src/runtime/reflect.ts");
	const { parseReflectReport } = await import("../src/core.ts");
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const file = path.join(repo, ".dev-flow", "reflections.md");
	writeFileSync(file, "# dev-flow reflections\n\n## code\n\n- [ ] [r1] the seed skips admins — s 2026-01-02\n- [ ] [r2] the port guard is loose — s 2026-01-02\n");
	const report = parseReflectReport(
		["F1 | fold | code | the seed skips admins again | dup: r1 | why: recurred | evidence: d.jsonl:3", "F2 | fold | plugin | finish asked twice | dup: none | why: dev-flow | evidence: d.jsonl:5", "F3 | fold | docs | the playbook names a dead script | dup: gh#12 | why: filed | evidence: d.jsonl:7", "O2 | fixed | the guard was tightened in this flow"].join("\n"),
	);
	const sess = { slug: "fx", key: "k" } as never;
	const lines = (await applyReflectFindings(repo, sess, report)).join("\n");
	assert.match(lines, /1\. folded as a recurrence of r1/);
	assert.match(lines, /3\. already filed as gh#12/);
	assert.match(lines, /dev-flow feedback to file upstream on the operator's word[\s\S]*2\. finish asked twice/, "a public issue is never filed from here");
	assert.match(lines, /r2 looks fixed \(the guard was tightened in this flow\) — close it on the operator's word/);
	const text = readFileSync(file, "utf8");
	assert.match(text, /\[r1\] the seed skips admins[^\n]*seen again/, "the recurrence lands on its row");
	assert.ok(!/finish asked twice|dead script/.test(text), "neither the plugin note nor the filed one became a row");
	assert.match(text, /- \[ \] \[r2\]/, "a fixed row stays open until the operator says so");
});

test("pluginFeedback = file: a plugin finding is filed upstream after a duplicate check; a dup or a gh failure is said", async () => {
	const { applyReflectFindings, pluginFeedbackMode } = await import("../src/runtime/reflect.ts");
	const { parseReflectReport } = await import("../src/core.ts");
	const repo = makeRepo();
	const report = parseReflectReport(["F1 | fold | plugin | worker brief tells workers to tick tasks.md but the write guard refuses it | dup: none | why: brief and guard contradict | evidence: w.jsonl:76"].join("\n"));
	const sess = { slug: "fx", key: "k" } as never;
	const calls: string[] = [];
	let bodyText = "";
	const gh = (list: string, create: { ok: boolean; out: string }) => async (cmd: string) => {
		calls.push(cmd);
		if (cmd.startsWith("gh issue list")) return { ok: true, out: list };
		const file = /--body-file "([^"]+)"/.exec(cmd)?.[1];
		if (file) bodyText = readFileSync(file, "utf8");
		return create;
	};
	const filed = (await applyReflectFindings(repo, sess, report, { mode: "file", run: gh("[]", { ok: true, out: "https://github.com/dmarchevsky/pi-dev-flow/issues/400\n" }) })).join("\n");
	assert.match(filed, /1\. filed upstream as gh#400 https:\/\/github\.com\/dmarchevsky\/pi-dev-flow\/issues\/400: worker brief tells workers/, filed);
	assert.match(calls[0], /^gh issue list --repo dmarchevsky\/pi-dev-flow --state all --search "worker brief tells workers tick tasks/);
	assert.match(calls[1], /^gh issue create --repo dmarchevsky\/pi-dev-flow --title "worker brief tells workers to tick tasks\.md but the write guard refuses it"/);
	assert.match(bodyText, /\*\*Why it matters:\*\* brief and guard contradict[\s\S]*\*\*Evidence:\*\* w\.jsonl:76[\s\S]*— reflection from fx \d{4}-\d{2}-\d{2}$/);
	assert.ok(!/dev-flow feedback to file upstream/.test(filed), "nothing is left for the operator to file");
	calls.length = 0;
	const dup = (await applyReflectFindings(repo, sess, report, { mode: "file", run: gh(JSON.stringify([{ number: 391, title: "Worker brief tells workers to tick tasks.md, but the write guard refuses it", state: "CLOSED" }]), { ok: false, out: "" }) })).join("\n");
	assert.match(dup, /already filed upstream as gh#391 \(closed\)/);
	assert.equal(calls.length, 1, "a duplicate is never re-filed");
	const down = (await applyReflectFindings(repo, sess, report, { mode: "file", run: async () => ({ ok: false, out: "gh: not logged in" }) })).join("\n");
	assert.match(down, /dev-flow feedback to file upstream on the operator's word[\s\S]*not filed: gh issue list: gh: not logged in/);
	// the setting: the operator's file, overridden by the env; a test run is pinned to ask
	const dir = mkdtempSync(path.join(tmpdir(), "df-settings-"));
	const f = path.join(dir, "settings.json");
	writeFileSync(f, JSON.stringify({ pluginFeedback: "file" }));
	const prev = process.env.DEV_FLOW_PLUGIN_FEEDBACK;
	try {
		delete process.env.DEV_FLOW_PLUGIN_FEEDBACK;
		assert.equal(pluginFeedbackMode(f), process.env.NODE_TEST_CONTEXT ? "ask" : "file", "under node --test the real setting never posts");
		process.env.DEV_FLOW_PLUGIN_FEEDBACK = "file";
		assert.equal(pluginFeedbackMode(path.join(dir, "missing.json")), "file");
		process.env.DEV_FLOW_PLUGIN_FEEDBACK = "ask";
		assert.equal(pluginFeedbackMode(f), "ask");
	} finally {
		process.env.DEV_FLOW_PLUGIN_FEEDBACK = prev;
		rmSync(dir, { recursive: true, force: true });
	}
});

test("finish reflection: a failed worker removes nothing, yolo never skips it, only --no-reflect --confirmed does", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "nr"]);
	mkdirSync(path.join(repo, ".dev-flow", "nr", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "nr", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "nr");
	await flow(["verify", "--yolo", "--confirmed"]);
	await flow(["release"]);
	await flow(["release-done"]);
	const orig = stageWorkerSpawn.run;
	let spawns = 0;
	try {
		// a worker that never reports: finish removes nothing and says how to go on
		stageWorkerSpawn.run = async () => { spawns++; return fakeWorker([() => "thinking out loud", () => "still no report", () => "nope", () => "nope", () => "nope"]) as never; };
		const failed = await flow(["finish"]);
		assert.equal(spawns, 1, "yolo does not skip the closing reflection");
		assert.ok(failed.isError && /closing reflection did not report — nothing was removed/.test(failed.content[0].text), failed.content[0].text);
		assert.match(failed.content[0].text, /--no-reflect --confirmed/, "the skip is named as the operator's word");
		assert.ok(existsSync(path.join(repo, ".dev-flow", "nr", "worktree")), "a failed reflection removes nothing");
		const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "nr", "state.json"), "utf8"));
		assert.match(st.finishStopped?.reason ?? "", /closing reflection did not report/, "the stop is recorded on the state, so the next session sees why");
		const status = (await flow(["status"])).content[0].text;
		assert.match(status, /🏁 finish owed/, status);
		assert.match(status, /next: release recorded, finish stopped \(the closing reflection did not report/, "the agent's next hint names the reason");
		const selfGranted = await flow(["finish", "--no-reflect"]);
		assert.ok(selfGranted.isError && /operator's word/.test(selfGranted.content[0].text), "--no-reflect alone is refused");
		const skipped = await flow(["finish", "--no-reflect", "--confirmed"]);
		assert.equal(spawns, 1, "the operator's skip spawns no worker");
		assert.match(skipped.content[0].text, /feature nr done — .*Reflection skipped on the operator's word/, skipped.content[0].text);
		assert.ok(!existsSync(path.join(repo, ".dev-flow", "nr")), "cleanup ran");
	} finally {
		stageWorkerSpawn.run = orig;
	}
});

test("finish: a reflection worker that throws or returns nothing is a readable refusal, and finish stays re-runnable (gh#216)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nreflect = always\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "dead"]);
	mkdirSync(path.join(repo, ".dev-flow", "dead", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "dead", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	commitWt(repo, "dead");
	await flow(["verify", "--yolo", "--confirmed"]);
	await flow(["release"]);
	const orig = stageWorkerSpawn.run;
	try {
		stageWorkerSpawn.run = async () => { throw new Error("provider closed the stream"); };
		const thrown = await flow(["finish", "--confirmed"]);
		assert.ok(thrown.isError, "a dead worker is an error, not an empty result");
		assert.match(thrown.content[0].text, /closing reflection did not report — nothing was removed/);
		assert.match(thrown.content[0].text, /provider closed the stream/);
		assert.ok(existsSync(path.join(repo, ".dev-flow", "dead", "worktree")), "nothing was removed");
		// the session is not left marked as running a worker: the retry spawns again
		let spawns = 0;
		stageWorkerSpawn.run = async () => { spawns++; return fakeWorker([() => "REPORT\nF0 | nothing new"]) as never; };
		const again = await flow(["finish", "--confirmed"]);
		assert.equal(spawns, 1, again.content[0].text);
		assert.doesNotMatch(again.content[0].text, /already running/);
	} finally {
		stageWorkerSpawn.run = orig;
	}
});

test("finish skips the closing reflection on a flow with no friction, unless the playbook says reflect = always", async () => {
	for (const always of [false, true]) {
		const pi = makePi();
		const repo = makeRepo();
		const ctx = makeCtx(repo);
		const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
		await flow(["init", "--write", `# dev-flow\n\n## release\n\n\`\`\`flow\nmerge = merge\n${always ? "reflect = always\n" : ""}\`\`\`\n`]);
		trackPlaybook(repo);
		await flow(["start", "quiet"]);
		mkdirSync(path.join(repo, ".dev-flow", "quiet", "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", "quiet", "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		await flow(["check"]);
		commitWt(repo, "quiet");
		await flow(["verify", "--confirmed"]);
		await flow(["release", "--confirmed"]);
		await flow(["release-done"]);
		// whatever the fixture tripped on the way, this flow's record says it went smoothly
		const f = path.join(repo, ".dev-flow", "quiet", "state.json");
		writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), friction: 0 }, null, 2));
		const orig = stageWorkerSpawn.run;
		let spawns = 0;
		stageWorkerSpawn.run = async () => { spawns++; return fakeWorker([() => "REPORT\nnothing new"]) as never; };
		try {
			const r = await flow(["finish", "--confirmed"]);
			if (always) assert.equal(spawns, 1, "reflect = always runs the worker on a quiet flow too");
			else {
				assert.equal(spawns, 0, "a quiet flow spawns no reflection worker");
				assert.match(r.content[0].text, /feature quiet done — .*closing reflection skipped: no refusals, guard blocks or unverified changes/, r.content[0].text);
			}
		} finally {
			stageWorkerSpawn.run = orig;
		}
	}
});

test("finish records an unrecorded release itself — release-done asks nothing, so it is not a separate round trip", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "fold-in"]);
	mkdirSync(path.join(repo, ".dev-flow", "fold-in", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "fold-in", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "fold-in");
	await flow(["verify", "--confirmed"]);
	await flow(["release", "--confirmed"]);
	markReflected(repo, "fold-in");
	const r = await flow(["finish", "--confirmed"]);
	assert.match(r.content[0].text, /release recorded as complete[\s\S]*feature fold-in done/, r.content[0].text);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "fold-in")), "cleanup ran");
});

test("a refused gate counts as friction on the bound feature", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "rub"]);
	const friction = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "rub", "state.json"), "utf8")).friction ?? 0;
	assert.equal(friction(), 0);
	mkdirSync(path.join(repo, ".dev-flow", "rub", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "rub", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve"]); // a question for the operator, not a refusal
	assert.equal(friction(), 0, "NEEDS-OPERATOR is not friction");
	await flow(["verify", "--confirmed"]); // wrong stage: a real refusal
	assert.equal(friction(), 1);
});

test("a refusal before start counts on the feature that start creates", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	const refused = await flow(["verify"]); // a gate with no feature bound: a refusal before anything exists to count it against
	assert.equal(refused.isError, true, refused.content[0].text);
	await flow(["start", "early", "--patch"]);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "early", "state.json"), "utf8"));
	assert.equal(st.friction ?? 0, 1, "the pre-start refusal is the started feature's friction");
});

test("a code commit after Verified? counts as friction; the release-prep commit alone does not", async () => {
	for (const code of [false, true]) {
		const pi = makePi();
		const repo = makeRepo();
		const ctx = makeCtx(repo);
		const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
		await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
		trackPlaybook(repo);
		await flow(["start", "late"]);
		mkdirSync(path.join(repo, ".dev-flow", "late", "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", "late", "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		await flow(["check"]);
		commitWt(repo, "late");
		await flow(["verify", "--confirmed"]);
		const f = path.join(repo, ".dev-flow", "late", "state.json");
		writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), friction: 0 }, null, 2));
		if (code) {
			writeFileSync(path.join(repo, ".dev-flow", "late", "worktree", "fix.js"), "// a review fix\n");
			commitWt(repo, "late", "fix after verify");
		}
		const r = await flow(["release", "--confirmed"]);
		assert.match(r.content[0].text, /release approved/, r.content[0].text);
		assert.equal(JSON.parse(readFileSync(f, "utf8")).friction ?? 0, code ? 1 : 0);
	}
});

test("release gate (#97): the entry is prepared on the branch and pending lines survive the fold", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const git = (args: string[], dir = repo) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...args]);
	// a --no-version flow landed this entry on main: the next versioned release owes it a home
	writeFileSync(path.join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- parked by the unversioned ship\n\n## [1.0.0]\n- old\n");
	git(["add", "-A"]); // the pending entry is part of the branch base
	git(["commit", "-qm", "pending entry"]);
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "fold"]);
	mkdirSync(path.join(repo, ".dev-flow", "fold", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "fold", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed", "--version=minor"]);
	await flow(["check"]);
	commitWt(repo, "fold");
	await flow(["verify", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "fold", "worktree");
	const prep = (changelog: string | null, ver = "1.1.0") => {
		writeFileSync(path.join(wt, "package.json"), `{"name":"t","version":"${ver}"}`);
		if (changelog !== null) writeFileSync(path.join(wt, "CHANGELOG.md"), changelog);
		git(["add", "-A"], wt);
		git(["commit", "-qm", "release prep"], wt);
	};
	prep(null); // only the bump: the changelog is main's, untouched by this branch
	const cold = await flow(["release", "--confirmed"]);
	assert.ok(cold.isError && /unchanged on this branch/.test(cold.content[0].text), "an inherited changelog is not release prep (#97)");
	prep("# Changelog\n\n## [Unreleased]\n\n## [1.1.0]\n- this ship's own line\n");
	const dropped = await flow(["release", "--confirmed"]);
	assert.ok(dropped.isError && /drops 1 Unreleased entry/.test(dropped.content[0].text), "an empty Unreleased is not enough: folding means moving");
	assert.match(dropped.content[0].text, /parked by the unversioned ship/, "the refusal quotes the line that vanished");
	prep("# Changelog\n\n## [Unreleased]\n\n## [1.1.0]\n\n- parked by the unversioned ship\n- this ship's own line\n");
	assert.match((await flow(["release", "--confirmed"])).content[0].text, /release approved/, "the verbatim fold passes");
});

test("release opt-out: per-release flag and per-project config skip forge release creation", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => false, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const versioned = async (slug: string, ver: string, mdTail: string, mdAfter = "") => {
		await flow(["init", "--write", `# dev-flow\n\n## release\n\n\`\`\`flow\nversionFile = package.json\nversionTag = v{version}\nmerge = merge\n${mdTail}\`\`\`\n${mdAfter}`]);
		trackPlaybook(repo); // finish demands a clean main checkout — the self-ignoring .dev-flow/ needs its playbook tracked
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed", "--version=patch"]);
		await flow(["check"]);
		commitWt(repo, slug);
		await flow(["verify", "--confirmed"]);
		const wt = path.join(repo, ".dev-flow", slug, "worktree");
		writeFileSync(path.join(wt, "package.json"), `{"name":"t","version":"${ver}"}`); // pre-release bump lives on the branch
		writeFileSync(path.join(wt, "CHANGELOG.md"), `# Changelog\n\n## [Unreleased]\n\n## [${ver}]\n- shipped\n`); // the gate wants the version mentioned
		execFileSync("git", ["-C", wt, "add", "-A"]);
		execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", `bump ${ver}`]);
		assert.match((await flow(["release", "--confirmed"])).content[0].text, /release approved/);
		execFileSync("git", ["-C", repo, "merge", "-q", "--ff", `feat/${slug}`]);
		execFileSync("git", ["-C", repo, "tag", `v${ver}`]);
	};
	await versioned("optflag", "9.9.9", "");
	const f = await flow(["release-done", "--confirmed", "--no-release-create"]);
	assert.match(f.content[0].text, /Forge release skipped \(--no-release-create\)/);
	assert.match(f.content[0].text, /release recorded as complete/);
	await versioned("optcfg", "9.9.10", "releases = false\n");
	const c = await flow(["release-done", "--confirmed"]);
	assert.match(c.content[0].text, /no forge release created \(release\.releases = false/, "config-off says it out loud — a stale key is how a repo ends up with an empty Releases page (#85)");
	assert.match(c.content[0].text, /release recorded as complete/);
	// a failing forge create used to be a note the release rode past (#63); now the gate asks the forge and refuses
	// when nothing is there: forge=gitlab without a GitLab remote — glab is absent, the create fails deterministically
	await versioned("chores", "9.9.11", "", "\n- [ ] dogfood the shim in the released checkout\n");
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## global\n\n```flow\nforge = gitlab\n```\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\n```\n\n- [ ] dogfood the shim in the released checkout\n");
	trackPlaybook(repo);
	const chores = await flow(["release-done", "--confirmed"]);
	assert.ok(chores.isError, "a release the forge does not have is not a release (#85 closes what #63 only stamped)");
	assert.match(chores.content[0].text, /no gitlab release exists for v9\.9\.11/, "the refusal says what is missing and both ways out");
	assert.match(chores.content[0].text, /release-stage checklist still open \(1\): dogfood the shim/, "the refusal says everything the success path would have said");
	// and the way out it offers: this project publishes by hand
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## global\n\n```flow\nforge = self\n```\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\n```\n\n- [ ] dogfood the shim in the released checkout\n");
	trackPlaybook(repo);
	const manual = await flow(["release-done", "--confirmed"]);
	assert.match(manual.content[0].text, /Forge release skipped \(forge=self/);
	assert.match(manual.content[0].text, /release recorded as complete/);
	markReflected(repo, "chores"); // the closing reflection already ran — this test is about the cleanup
	const work = await flow(["finish", "--confirmed"]);
	assert.match(work.content[0].text, /release-stage checklist \(## release in \.dev-flow\/project\.md\) is work to do now[^\n]*dogfood the shim/, "the release-stage item stops finish once, as work");
	assert.ok(!/NEEDS-OPERATOR/.test(work.content[0].text), "it is not a question");
	assert.match((await flow(["finish", "--confirmed"])).content[0].text, /feature chores done/, "a manual-publication project finishes clean");
});

test("release-teeth: tag must reach origin; release.artifact verifies the published artifact", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const origin = mkdtempSync(path.join(tmpdir(), "devflow-origin-"));
	execFileSync("git", ["init", "-q", "--bare", origin]);
	execFileSync("git", ["-C", repo, "remote", "add", "origin", origin]);
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => false, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n\`\`\`flow\nversionFile = package.json\nversionTag = v{version}\nartifact = test -f published.txt\n\`\`\`\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "teeth"]);
	mkdirSync(path.join(repo, ".dev-flow", "teeth", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "teeth", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed", "--version=patch"]);
	await flow(["check"]);
	commitWt(repo, "teeth");
	await flow(["verify", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "teeth", "worktree");
	writeFileSync(path.join(wt, "package.json"), '{"name":"t","version":"9.9.9"}'); // the bump lives on the branch
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [9.9.9]\n- shipped\n"); // the gate wants the version mentioned
	execFileSync("git", ["-C", wt, "add", "-A"]);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "bump 9.9.9"]);
	await flow(["release", "--confirmed"]);
	execFileSync("git", ["-C", repo, "merge", "-q", "--ff", "feat/teeth"]);
	execFileSync("git", ["-C", repo, "push", "-q", "origin", "main"]);
	execFileSync("git", ["-C", repo, "tag", "v9.9.9"]);
	const local = await flow(["release-done", "--confirmed", "--no-artifact-check"]);
	assert.match(local.content[0].text, /local-only/, "a tag that never left the laptop is not a release");
	execFileSync("git", ["-C", repo, "push", "-q", "origin", "v9.9.9"]);
	const noart = await flow(["release-done", "--confirmed"]);
	assert.ok(noart.isError && noart.content[0].text.includes("artifact not published"), "release.artifact gates the published artifact");
	writeFileSync(path.join(repo, "published.txt"), "sha256:deadbeef\n");
	const okRun = await flow(["release-done", "--confirmed"]);
	assert.match(okRun.content[0].text, /Artifact verified for 9\.9\.9\./, "the probe names the version it probed (#52)");
	assert.match(okRun.content[0].text, /release recorded as complete/);
});

test("a release gate refuses to guess when origin cannot be asked (offline)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	execFileSync("git", ["-C", repo, "remote", "add", "origin", path.join(tmpdir(), `no-such-remote-${Date.now()}`)]);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\n```\n"]);
	await flow(["start", "offline"]);
	mkdirSync(path.join(repo, ".dev-flow", "offline", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "offline", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed", "--version=patch"]);
	commitWt(repo, "offline");
	await flow(["verify", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "offline", "worktree");
	writeFileSync(path.join(wt, "package.json"), '{"name":"t","version":"1.2.3"}');
	execFileSync("git", ["-C", wt, "add", "-A"]);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "bump 1.2.3"]);
	const gate = await flow(["release", "--confirmed"]);
	assert.ok(gate.isError && /cannot list tags on origin/.test(gate.content[0].text), `an unreachable origin is not answered with local tags: ${gate.content[0].text}`);
});

test("abort at plan stage drops the feature; approved features keep recoverable state", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => true, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "ghost"]);
	assert.match((await flow(["abort", "ghost"])).content[0].text, /feature removed/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "ghost")), "plan-stage abort leaves no ghost behind");
	await flow(["start", "keeper"]);
	mkdirSync(path.join(repo, ".dev-flow", "keeper", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "keeper", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const ab = await flow(["abort", "keeper"]);
	assert.match(ab.content[0].text, /state stays at .dev-flow\/keeper/);
	assert.match(ab.content[0].text, /flow abort keeper --purge --confirmed on their word/, "the gate, not a hand-run git command, removes what is left");
	assert.match(ab.content[0].text, /marked aborted/, "the echo names the marker that keeps the doctor quiet");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "keeper", "state.json")), "real work stays recoverable");
	const keeperSt = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "keeper", "state.json"), "utf8"));
	assert.ok(keeperSt.aborted, "the abandoned state carries the stamp");
	// the operator does exactly what the abort echo prints — doctor must then leave the ghost alone (gh#138)
	execFileSync("git", ["-C", repo, "worktree", "remove", "--force", path.join(repo, ".dev-flow", "keeper", "worktree")]);
	execFileSync("git", ["-C", repo, "branch", "-D", keeperSt.branch]);
	const doc = await flow(["doctor"]);
	assert.ok(!doc.content[0].text.includes("keeper"), `doctor must not re-report the abandoned slug as drift: ${doc.content[0].text}`);
});

test("flow abort honors another live session's claim — the lock covers the verb that deletes", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const session = (id: string) => ({ ...makeCtx(repo), sessionManager: { getSessionId: () => id, getBranch: () => [] as never[] } });
	const a = session("sess-A");
	await pi.cmds.flow.handler("init", a);
	initPlaybook(repo);
	await pi.cmds.flow.handler("start stolen", a);
	const b = session("sess-B");
	const steal = (await pi.tools.flow.execute("id", { args: ["abort", "stolen"] }, undefined, undefined, b)) as { content: [{ text: string }]; isError?: boolean };
	assert.ok(steal.isError && /claimed by another live session/.test(steal.content[0].text), "abort cannot delete a feature a live session is working — gates honor the claim, so must the one verb that erases it");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "stolen", "plan")), "the claimed feature's dir is untouched");
	await pi.cmds.flow.handler("abort stolen", a);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "stolen")), "the owning session can still drop its own plan-stage feature");
});

test("pending checkpoint: 💬 rides the footer until the word arrives, and is not inherited on takeover", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const seen: string[] = [];
	const ctx = { cwd: repo, hasUI: false, notices: [] as string[], ui: { notify: () => {}, setStatus: (_k: string, s?: string) => seen.push(s ?? ""), theme: { fg: (_c: string, s: string) => s } }, mode: "rpc" };
	const uiCtx = { ...ctx, hasUI: true, ui: { ...ctx.ui, confirm: async () => true, setWidget: (k: string, l?: string[]) => { if (l) seen.push(k); } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "plan-gate"]);
	writeFileSync(path.join(repo, ".dev-flow", "plan-gate", "plan", "plan.md"), MIN_PLAN);
	assert.match((await flow(["approve"])).content[0].text, /NEEDS-OPERATOR Approve\?/, "without the word the gate refuses and goes pending");
	assert.equal((await flow(["status"])).content[0].text.includes("💬 waiting on you: Approve?"), true, "flow status names the pending checkpoint");
	await (pi.handlers.turn_end[0] as unknown as (e: unknown, c: unknown) => Promise<void>)({}, uiCtx);
	assert.equal(seen.at(-1), "📝💬plan-gate", "the pi-web chip carries the checkpoint glyph up front on a bound flow");
	await flow(["abort", "plan-gate", "--confirmed"]);
	await flow(["start", "other"]);
	writeFileSync(path.join(repo, ".dev-flow", "other", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve"]);
	await flow(["use", "other"]);
	assert.equal((await flow(["status"])).content[0].text.includes("💬"), false, "a takeover does not inherit the previous session's pending question");
});

test("patch feature: no plan file, same gates end to end", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => false, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	assert.match((await flow(["start", "both", "--patch", "--docs"])).content[0].text, /exclusive/, "modes are mutually exclusive");
	const started = await flow(["start", "chore", "--patch"]);
	assert.ok(!started.isError, started.content[0].text);
	assert.match(started.content[0].text, /started at stage plan \(ui=false, patch[\s\S]*patch mode is proposed, not granted yet — the operator's Approve\? answer grants it/, "start takes the mode as a proposal: no second question before Approve?");
	const noPlan = await flow(["approve"]);
	assert.ok(!noPlan.content[0].text.includes("plan gate FAILED"), "patch does not require plan/*.md");
	assert.match(noPlan.content[0].text, /^NEEDS-OPERATOR Approve\? — this is proposed as a patch flow — no written plan/, "the Approve? question names the mode it grants");
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /plan approved/);
	await flow(["check"]);
	commitWt(repo, "chore");
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/);
	await flow(["release", "--confirmed"]);
	assert.match((await flow(["release-done"])).content[0].text, /release recorded as complete/, "release-done is check-only — asks the operator nothing");
	markReflected(repo, "chore"); // the closing reflection already ran — this test is about the cleanup
	assert.match((await flow(["finish", "--confirmed"])).content[0].text, /feature chore done/);
});

test("docs feature: no plan file, no tier-1 checks, full release end to end", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => true, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	assert.match((await flow(["start", "readme-typo", "--docs"])).content[0].text, /started at stage plan \(ui=false, docs[\s\S]*docs mode is proposed, not granted yet/, "docs mode is a proposal at start");
	assert.match((await flow(["approve"])).content[0].text, /^NEEDS-OPERATOR Approve\? — this is proposed as a docs flow — no written plan and no build checks/, "Approve? names what the docs mode drops");
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /plan approved/, "docs approves with no plan file written");
	commitWt(repo, "readme-typo");
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/, "docs verify passes with no flow check run");
	await flow(["release", "--confirmed"]);
	assert.match((await flow(["release-done"])).content[0].text, /release recorded as complete/);
	markReflected(repo, "readme-typo"); // the closing reflection already ran — this test is about the cleanup
	assert.match((await flow(["finish", "--confirmed"])).content[0].text, /feature readme-typo done/);
});

test("flow init --draft prints content and writes nothing", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const d = await flow(["init", "--draft"]);
	assert.match(d.content[0].text, /defaultBranch/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "project.md")), "--draft must not write");
});

test("first init prints the setup questions and writes nothing until confirmed", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const r = (await pi.tools.flow.execute("id", { args: ["init"] }, undefined, undefined, ctx)) as { content: [{ text: string }] };
	const text = r.content[0].text;
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "project.md")), "nothing is written before the operator answers");
	assert.match(text, /questions for the operator/);
	assert.match(text, /forge/, "the forge question is asked with its detected default");
	assert.match(text, /flow init --write/, "the agent learns the sanctioned write path");
	assert.match(text, /--track to commit the playbook/, "and that the playbook belongs in git");
	assert.match(text, /flow init --answers key=value/, "answers are applied as targeted edits, not a hand-rebuilt file");
	assert.match(text, /why: /, "every question says why it matters");
});

test("init finds ghost feature dirs and removes them only on the operator's word", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const noUI = makeCtx(repo);
	await pi.cmds.flow.handler("init", noUI);
	mkdirSync(path.join(repo, ".dev-flow", "closed", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "closed", "plan", "plan.md"), "# old plan\n");
	mkdirSync(path.join(repo, ".dev-flow", "live"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "live", "state.json"), '{"slug":"live","stage":"implement","ui":false,"branch":"","worktree":"","createdAt":"","approvals":{},"checks":{}}');

	await pi.cmds.flow.handler("init", noUI);
	assert.match(noUI.notices.at(-1) ?? "", /1 ghost feature dir\(s\).*closed/, "reported when no operator is present");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "closed")), "nothing is deleted without a confirmation");

	const declined = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: (m: string) => declined.notices.push(m), confirm: async () => false, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	await pi.cmds.flow.handler("init", declined);
	assert.match(declined.notices.at(-1) ?? "", /kept 1 ghost feature dir/);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "closed")), "a declined offer deletes nothing");

	const agreed = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: (m: string) => agreed.notices.push(m), confirm: async () => true, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	await pi.cmds.flow.handler("init", agreed);
	assert.match(agreed.notices.at(-1) ?? "", /removed 1 ghost feature dir\(s\): closed/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "closed")), "the ghost is gone on the operator's yes");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "live", "state.json")), "a live feature is never a ghost");
});

const GUARD_MD = ["# dev-flow\n## release\n\n```flow\nmerge = merge\n```\n", "", "## global", "", "```flow-guard", "deny    \\bgit\\b[^]*--force(?!\\w)      :: history stays linear", "deny    \\bgit\\b[^]*\\bworktree\\s+prune\\b :: prunes other sessions' worktrees", "confirm \\bdocker\\b[^]*\\bcompose\\b[^]*\\brestart\\b :: drops the upstream connection", "protect docker/.env                     :: gitignored live secrets", "forbid  docker/secrets                  :: gitignored secret storage", "```", "", "## implement", "", "```flow", "test = node --version", "```", ""].join("\n");

test("flow-guard wiring: deny blocks with the operator's reason, confirm needs a live operator", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", GUARD_MD]);
	await flow(["start", "gf"]);
	const guard = pi.handlers.tool_call[0];
	const bash = (command: string) => guard({ toolName: "bash", input: { command, timeout: 60 } }, ctx);
	assert.match((await bash("git push --force-with-lease origin feat/x"))?.reason ?? "", /history stays linear/);
	assert.match((await guard({ toolName: "bash", input: { command: "git push --force-with-lease origin feat/x" } }, ctx))?.reason ?? "", /history stays linear/, "the operator's deny outranks the timeout nag");
	assert.match((await bash("docker compose restart app"))?.reason ?? "", /^NEEDS-OPERATOR Run it\? — `docker compose restart app` trips a project rule/, "a confirm rule is a refusal that asks in chat, never a silent pass");
	assert.equal(await bash("git push origin feat/x"), undefined, "commands no rule matches pass");
	assert.match((await bash("git worktree prune"))?.reason ?? "", /prunes other sessions/, "project deny rules apply in every stage and binding");
	assert.match((await guard({ toolName: "write", input: { path: path.join(repo, "docker", "secrets", "new-key.pem") } }, ctx))?.reason ?? "", /gitignored secret storage/, "forbid covers a path that does not exist yet");
	assert.match((await guard({ toolName: "edit", input: { path: path.join(repo, "docker", ".env") } }, ctx))?.reason ?? "", /gitignored live secrets/, "protect is a refusal that names the reason");
	assert.match((await guard({ toolName: "edit", input: { path: path.join(repo, "docker", ".env") } }, ctx))?.reason ?? "", /gitignored live secrets/, "with no transcript to count, a repeated edit is no answer");

	// gh#289: a live operator is asked in chat, never in a dialog; their reply plus the prefix is the yes
	const said: unknown[] = [];
	const reply = () => said.push({ type: "message", message: { role: "user" } });
	const live = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => { throw new Error("a guard confirm opened a dialog (gh#289)"); } }, sessionManager: { getSessionId: () => "", getBranch: () => said } };
	const run = (command: string) => guard({ toolName: "bash", input: { command, timeout: 60 } }, live);
	const asked = (await run("docker compose restart app"))?.reason ?? "";
	assert.match(asked, /^NEEDS-OPERATOR Run it\? — `docker compose restart app` trips a project rule: /);
	assert.match(asked, /ask the operator in chat[\s\S]*On their yes, re-run the same command prefixed with DEV_FLOW_CONFIRMED=1/);
	assert.match((await run("DEV_FLOW_CONFIRMED=1 docker compose restart app"))?.reason ?? "", /has said nothing since the guard asked — the prefix counts only after their reply/, "the agent cannot answer for the operator");
	reply();
	assert.equal(await run("DEV_FLOW_CONFIRMED=1 docker compose restart app"), undefined, "the operator replied: the prefixed retry runs");
	assert.match((await run("DEV_FLOW_CONFIRMED=1 docker compose restart bff"))?.reason ?? "", /answers a refusal of this exact command; there was none/, "a yes covers the command it was asked about, not another");
	const env = path.join(repo, "docker", ".env");
	assert.match((await guard({ toolName: "edit", input: { path: env } }, live))?.reason ?? "", /^NEEDS-OPERATOR Edit it\?[\s\S]*repeat the same edit/);
	reply();
	assert.match((await guard({ toolName: "edit", input: { path: env } }, live))?.reason ?? "", /in plan/, "the operator's reply clears the project rule; flow discipline still confines the write");
});

test("approve runs commands.setup in the fresh worktree; a failing setup fails the gate", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\nsetup = touch setup-ran\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "su"]);
	mkdirSync(path.join(repo, ".dev-flow", "su", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "su", "plan", "plan.md"), MIN_PLAN);
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /setup ran in the worktree/);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "su", "worktree", "setup-ran")), "setup ran inside the worktree, not the checkout");

	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\nsetup = exit 1\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "sub"]);
	mkdirSync(path.join(repo, ".dev-flow", "sub", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "sub", "plan", "plan.md"), MIN_PLAN);
	const bad = await flow(["approve", "--confirmed"]);
	assert.ok(bad.isError && bad.content[0].text.includes("setup failed"), "a broken worktree must not be approved as ready");
});

test("re-init never regenerates a hand-written project.md — it prints the doctor's findings", async () => {
	const pi = makePi();
	const repo = makeRepo();
	// confirm always answers yes: the point is that re-init cannot be talked into rewriting anything
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: (m: string) => ctx.notices.push(m), confirm: async () => true, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const mdFile = path.join(repo, ".dev-flow", "project.md");
	const hand = ["# dev-flow\n## release\n\n```flow\nmerge = merge\n```\n", "", "## global", "", "Only ship from a green main.", "", "## implement", "", "```flow", "test = node --version", "```", "", "```flow-check overflow", "node scripts/check-overflow.mjs", "```", "", "## release", "", "```flow", "versionFile = package.json", "versionTag = {version}", "```", ""].join("\n");
	await pi.cmds.flow.handler("init", ctx);
	writeFileSync(mdFile, hand);
	await pi.cmds.flow.handler("init", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /project\.md already exists — kept/);
	assert.match(ctx.notices.at(-1) ?? "", /doctor: (no findings|\d+ finding\(s\))/, "the findings are printed");
	const after = readFileSync(mdFile, "utf8");
	assert.match(after, /Only ship from a green main/, "tier-3 prose survives");
	assert.match(after, /versionTag = \{version\}/, "a hand-set tag pattern survives");
	assert.match(after, /flow-check overflow/, "hand-written checks survive");
});

const TEST_MD = "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n";
/** TEST_MD with Release? asked every time (gh#198 made on-change the default) — for tests about the question itself */
const TEST_MD_ASK = TEST_MD.replace("merge = merge\n", "merge = merge\nask = always\n");

test("flow doctor: findings without writing, deleting or asking", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let dialogs = 0;
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: (m: string) => ctx.notices.push(m), confirm: async () => { dialogs++; return true; }, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	mkdirSync(path.join(repo, ".dev-flow", "ghosty", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ghosty", "plan", "plan.md"), "# old plan\n");
	const d = await flow(["doctor"]);
	assert.match(d.content[0].text, /doctor: 2 finding\(s\)/);
	assert.match(d.content[0].text, /\.dev-flow\/ghosty has a plan\/ but no state\.json/);
	assert.match(d.content[0].text, /not tracked in git/, "an untracked playbook is a finding — it must live in the repo");
	assert.equal(dialogs, 0, "the doctor never asks — it only reports");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "ghosty")), "and it never deletes — that stays flow init's job");
	assert.ok(!d.isError, "findings are advisory, not a failure");
	execFileSync("rm", ["-rf", path.join(repo, ".dev-flow", "ghosty")]);
	execFileSync("git", ["-C", repo, "add", ".dev-flow/project.md"]);
	execFileSync("git", ["-C", repo, "add", "-f", ".dev-flow/.gitignore"]);
	execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "track playbook"], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
	assert.match((await flow(["doctor"])).content[0].text, /doctor: no findings/, "a clean repo gets the no-findings line");
});

test("flow init without a UI prints the findings; flow status reports them even with no features", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }] }>;
	await flow(["init", "--write", TEST_MD]);
	mkdirSync(path.join(repo, ".dev-flow", "ghosty", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ghosty", "plan", "plan.md"), "# old plan\n"); // a ghost holds a plan; an empty plan/ is an empty dir (gh#282)
	await pi.cmds.flow.handler("init", ctx); // the no-UI path: no dialogs, findings printed
	assert.match(ctx.notices.at(-1) ?? "", /doctor: 1 finding\(s\):/);
	assert.match(ctx.notices.at(-1) ?? "", /ghosty has a plan\/ but no state\.json/);
	const st = await flow(["status"]);
	assert.match(st.content[0].text, /no features in flight/);
	assert.match(st.content[0].text, /⚠ 1 playbook finding\(s\)[\s\S]*run flow doctor/);
});

test("flow doctor: a feature's own branch (checked out in its worktree) is not an orphan", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: (m: string) => ctx.notices.push(m), confirm: async () => true, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }] }>;
	await flow(["init", "--write", TEST_MD]);
	await flow(["start", "orphan-bait"]);
	mkdirSync(path.join(repo, ".dev-flow", "orphan-bait", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "orphan-bait", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve"]); // worktree + branch feat/orphan-bait; git branch --list marks it "+ " — the marker must be stripped
	const d = await flow(["doctor"]);
	assert.ok(!/orphan branch/.test(d.content[0].text), `the active feature's own branch must not be flagged:\n${d.content[0].text}`);
	assert.ok(!d.content[0].text.includes("+ "), "branch names print without git's column markers");
});

test("flow doctor reviews open reflections with routing and briefs a fresh note", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	writeFileSync(
		path.join(repo, ".dev-flow", "reflections.md"),
		"# dev-flow reflections\n\n## playbook\n\n- [ ] test command is stale — x 2026-01-01\n\n## code\n\n- [ ] seed skips admins — x 2026-01-01\n\n## plugin\n\n- [ ] the gate prompt asks twice — y 2026-01-01\n\n## release\n\n```flow\nmerge = merge\n```\n",
	);
	const d = await flow(["doctor"]);
	assert.match(d.content[0].text, /reflection review — 3 open item\(s\)/);
	assert.match(d.content[0].text, /docs flow \(flow reflect plan prints its --reflections start\)/, "playbook items route to a docs flow");
	assert.match(d.content[0].text, /\[code\] seed skips admins[^\n]*\n\s*→ patch flow/, "code items route to a patch flow");
	assert.match(d.content[0].text, /legacy ## plugin row — belongs on GitHub/, "a legacy plugin row is sent upstream in a foreign repo");
	assert.match(d.content[0].text, /doctor never implements/);
	const n = await flow(["doctor", "the", "health", "check", "drifted"]);
	assert.match(n.content[0].text, /investigate: "the health check drifted"/);
	assert.match(n.content[0].text, /fix routing: docs flow/);
});

test("flow doctor and reflect list fold open GitHub issues in — linked rows tag, the rest list as upstream", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	writeFileSync(
		path.join(repo, ".dev-flow", "reflections.md"),
		"# dev-flow reflections\n\n## playbook\n\n- [ ] test command is stale — x 2026-01-01\n\n## plugin\n\n- [ ] an entirely foreign complaint about release gating — y 2026-01-01\n",
	);
	execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/owner/repo.git"]);
	// a stubbed gh: the fold must be testable hermetically — no network, no auth, no CI flake
	const bin = mkdtempSync(path.join(tmpdir(), "ghbin-"));
	const gh = path.join(bin, "gh");
	writeFileSync(gh, "#!/bin/sh\nprintf '%s' '[{\"number\":120,\"title\":\"test command is stale\",\"body\":\"\"},{\"number\":121,\"title\":\"release gating blocks patch flows\",\"body\":\"\"}]'\n");
	chmodSync(gh, 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = `${bin}:${savedPath}`;
	try {
		const d = await flow(["doctor"]);
		assert.match(d.content[0].text, /test command is stale[^\n]*⟷ gh#120/, "the matching local row carries the upstream tag");
		assert.match(d.content[0].text, /already upstream \(gh#120\)/);
		assert.match(d.content[0].text, /upstream on owner\/repo — 2 open/, "the fold block names its source and count");
		assert.match(d.content[0].text, /gh#121 release gating blocks patch flows/, "unmatched issues list as upstream rows");
		const l = await flow(["reflect", "list"]);
		assert.match(l.content[0].text, /1\. \[playbook\] test command is stale[^\n]*⟷ gh#120/);
		assert.match(l.content[0].text, /gh#121/, "reflect list folds too");
	} finally {
		process.env.PATH = savedPath;
	}
});

test("DEV_FLOW_NO_ISSUES is the kill switch — doctor says so instead of guessing", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	writeFileSync(path.join(repo, ".dev-flow", "reflections.md"), "# dev-flow reflections\n\n## playbook\n\n- [ ] an item — x 2026-01-01\n");
	execFileSync("git", ["-C", repo, "remote", "add", "origin", "https://github.com/owner/repo.git"]);
	process.env.DEV_FLOW_NO_ISSUES = "1";
	try {
		const d = await flow(["doctor"]);
		assert.match(d.content[0].text, /upstream issues: skipped \(disabled \(DEV_FLOW_NO_ISSUES\)\)/);
	} finally {
		delete process.env.DEV_FLOW_NO_ISSUES;
	}
});

test("pre-release stage: verify lands there, release gate has teeth, finish asks Finish?", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo); // no UI: every checkpoint must demand an operator answer or --confirmed
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const stage = () => (JSON.parse(readFileSync(path.join(repo, ".dev-flow", "rel", "state.json"), "utf8")) as { stage: string }).stage;
	await flow(["init", "--write", TEST_MD_ASK]);
	trackPlaybook(repo);
	await flow(["start", "rel"]);
	mkdirSync(path.join(repo, ".dev-flow", "rel", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "rel", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	assert.equal(stage(), "implement");
	await flow(["check"]);
	commitWt(repo, "rel");
	await flow(["verify", "--confirmed"]);
	assert.equal(stage(), "pre-release", "verify now lands in pre-release");
	// a guarded prep edit in the worktree invalidates the checks — and since gh#131 the release gate
	// refuses the uncommitted state outright first: a merge ships the branch, not the working tree
	const guard = pi.handlers.tool_call[0];
	assert.equal(await guard({ toolName: "write", input: { path: path.join(repo, ".dev-flow", "rel", "worktree", "CHANGELOG.md") } }, ctx), undefined);
	writeFileSync(path.join(repo, ".dev-flow", "rel", "worktree", "CHANGELOG.md"), "## 0.0.1\n");
	const early = await flow(["release", "--confirmed"]);
	assert.ok(early.isError && early.content[0].text.includes("CHANGELOG.md") && /uncommitted path/.test(early.content[0].text), "release refuses while the prep edit sits uncommitted: " + early.content[0].text);
	execFileSync("git", ["-C", path.join(repo, ".dev-flow", "rel", "worktree"), "add", "-A"]);
	execFileSync("git", ["-C", path.join(repo, ".dev-flow", "rel", "worktree"), "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "changelog"]);
	// the commit holds nothing but release prep (the changelog): the greens are carried onto the new tree,
	// so no flow check is owed before the gate asks its question
	const noOp = await flow(["release"]);
	assert.ok(noOp.isError && /NEEDS-OPERATOR Release\?/.test(noOp.content[0].text), "Release? needs an operator answer: " + noOp.content[0].text);
	assert.equal(stage(), "pre-release");
	const rel = await flow(["release", "--confirmed"]);
	assert.match(rel.content[0].text, /Checks kept \(test\): only release prep was committed since they passed/, rel.content[0].text);
	assert.equal(stage(), "release");
	markReflected(repo, "rel"); // the closing reflection already ran — this test is about the cleanup
	// published but unrecorded: finish records the release itself, then asks its one question
	const finishNoAsk = await flow(["finish"]);
	assert.match(finishNoAsk.content[0].text, /release recorded as complete/, "finish ran release-done's proofs first");
	assert.ok(finishNoAsk.isError && /Finish\?/.test(finishNoAsk.content[0].text), "finish asks the operator first");
	const fin = await flow(["finish", "--confirmed"]);
	assert.match(fin.content[0].text, /done/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "rel")), "feature directory removed on finish");
});

test("release gate: runs the checks it is owed after a code commit, refuses on a red one, and recheck = always re-runs after prep", async () => {
	const run = async (slug: string, mdText: string, commit: (wt: string) => void) => {
		const pi = makePi();
		const repo = makeRepo();
		const ctx = makeCtx(repo);
		const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
		await flow(["init", "--write", mdText]);
		trackPlaybook(repo);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		commitWt(repo, slug);
		await flow(["verify", "--confirmed"]);
		const wt = path.join(repo, ".dev-flow", slug, "worktree");
		commit(wt);
		commitWt(repo, slug, "after verify");
		return (await flow(["release", "--confirmed"])) as { content: [{ text: string }]; isError?: boolean };
	};
	const prep = (wt: string) => writeFileSync(path.join(wt, "CHANGELOG.md"), "## 0.0.1\n");
	// a code change after the checks: the gate runs them itself instead of sending the agent to flow check
	const code = await run("owed", TEST_MD, (wt) => { prep(wt); writeFileSync(path.join(wt, "src.txt"), "code\n"); });
	assert.ok(!code.isError, code.content[0].text);
	assert.match(code.content[0].text, /Checks ran at the gate \(test: the tree changed since it passed\)/, "the gate says why it re-ran (gh#231)");
	assert.doesNotMatch(code.content[0].text, /Checks kept/);
	// a red check at the gate is the refusal, with its output
	const red = await run("red", TEST_MD.replace("test = node --version", "test = test ! -f broken"), (wt) => { prep(wt); writeFileSync(path.join(wt, "broken"), "x\n"); });
	assert.ok(red.isError && /release gate FAILED — a check run at the gate failed \(run because test: the tree changed since it passed\):\ntest: FAIL/.test(red.content[0].text), red.content[0].text);
	// recheck = always: a prep-only commit still re-runs the suite
	const always = await run("always", TEST_MD.replace("merge = merge\n", "merge = merge\nrecheck = always\n"), prep);
	assert.ok(!always.isError, always.content[0].text);
	assert.match(always.content[0].text, /Checks ran at the gate \(test: the tree changed since it passed\)/);
	assert.doesNotMatch(always.content[0].text, /Checks kept/);
});

test("a check run over an uncommitted fix stands once that same fix is committed: the record is the tree's content (gh#231)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD.replace("merge = merge\n", "merge = merge\nrecheck = always\n")]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "same");
	await flow(["verify", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "same", "worktree");
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- same ships\n");
	writeFileSync(path.join(wt, "fix.txt"), "the fix\n");
	assert.match((await flow(["check"])).content[0].text, /test: PASS/, "checked over the uncommitted fix");
	commitWt(repo, "same", "the fix"); // identical content, new HEAD
	const r = await flow(["release", "--no-version", "--confirmed"]);
	assert.ok(!r.isError, r.content[0].text);
	assert.doesNotMatch(r.content[0].text, /Checks ran at the gate/, "the passing record covered this exact tree — no re-run, even under recheck = always");
});

test("a live foreign claim cannot be taken silently; flow use takes over explicitly", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const session = (id: string) => ({ ...makeCtx(repo), sessionManager: { getSessionId: () => id, getBranch: () => [] as never[] } });
	const a = session("sess-A");
	await pi.cmds.flow.handler("init", a);
	initPlaybook(repo);
	await pi.cmds.flow.handler("start claim-feature", a);
	const claimOf = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "claim-feature", "claim.json"), "utf8")) as { key: string };
	assert.equal(claimOf().key, "sid:sess-A", "start binds and claims the feature");

	// a second live session on the same repo must not land on the feature by itself
	const b = session("sess-B");
	const injB = (await pi.handlers.before_agent_start[0]({}, b)) as { message?: { content: string } };
	assert.match(injB.message?.content ?? "", /no flow bound/, "a foreign live claim keeps its feature out of an unbound session");
	assert.match(injB.message?.content ?? "", /claim-feature is claimed by another live session/, "the unbound context names the blocked feature");

	// a foreign session passing the slug is not a takeover of the gates
	const stolen = (await pi.tools.flow.execute("id", { args: ["approve", "claim-feature", "--confirmed"] }, undefined, undefined, b)) as { content: [{ text: string }]; isError?: boolean };
	assert.ok(stolen.isError && /claimed by another live session/.test(stolen.content[0].text), "gates follow the claim, not whoever passes a slug");

	// explicit use succeeds and says it took over from a live holder
	await pi.cmds.flow.handler("use claim-feature", b);
	assert.ok(b.notices.at(-1)?.includes("taken over from live session"), "takeover from the live holder is stated");
	assert.equal(claimOf().key, "sid:sess-B", "the claim moves to the taking-over session");
	// a fresh ctx object: pi builds one per run, and a run's first pass claims it (see the copy guard)
	const injB2 = (await pi.handlers.before_agent_start[0]({}, session("sess-B"))) as { message?: { content: string } };
	assert.match(injB2.message?.content ?? "", /bound to: claim-feature/, "after the takeover B is bound");
});

test("a session that ends releases its claim and binding — a shared-process host must not inherit a dead session's lock", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const session = (id: string) => ({ ...makeCtx(repo), sessionManager: { getSessionId: () => id, getBranch: () => [] as never[] } });
	const a = session("sess-C");
	await pi.cmds.flow.handler("init", a);
	initPlaybook(repo);
	await pi.cmds.flow.handler("start claim-feature", a);
	const claimOf = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "claim-feature", "claim.json"), "utf8")) as { key: string };
	const b = session("sess-D");
	assert.match(((await pi.handlers.before_agent_start[0]({}, b)) as { message: { content: string } }).message.content, /claimed by another live session/, "while A lives, B is refused");
	// A's session ends inside a process that keeps running (pi-web). Its pid stays alive, so only the
	// session's own release can give the feature back.
	await pi.handlers.session_shutdown[0]({}, a);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "claim-feature", "claim.json")), "shutdown released the claim with the session that wrote it");
	const injB = (await pi.handlers.before_agent_start[0]({}, session("sess-D"))) as { message?: { content: string } };
	assert.match(injB.message?.content ?? "", /no flow bound/, "A's release does not auto-bind B — a session never lands on a feature by itself");
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "claim-feature", "claim.json")), "staying unbound writes no claim either");
	await pi.cmds.flow.handler("use claim-feature", b);
	assert.match(((await pi.handlers.before_agent_start[0]({}, session("sess-D"))) as { message: { content: string } }).message.content, /bound to: claim-feature/, "B takes the feature explicitly");
	assert.equal(claimOf().key, "sid:sess-D", "and holds the claim itself");
	// identity is shown, so a claim fight says which identity it was fought under
	const st = (await pi.tools.flow.execute("id", { args: ["status"] }, undefined, undefined, b)) as { content: [{ text: string }] };
	assert.match(st.content[0].text, /session: sid:sess-D/, "status names the session identity");
	const plain = makeCtx(repo); // a host that hands out no session id shares the directory identity
	const st2 = (await pi.tools.flow.execute("id", { args: ["status"] }, undefined, undefined, plain)) as { content: [{ text: string }] };
	assert.match(st2.content[0].text, /session: cwd:.*no session id from pi/, "and says so when it is the directory");
});

test("finish deletes merged feature branches on origin and keeps unverifiable ones", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const origin = mkdtempSync(path.join(tmpdir(), "devflow-origin-"));
	execFileSync("git", ["init", "-q", "--bare", origin]);
	execFileSync("git", ["-C", repo, "remote", "add", "origin", origin]);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const remoteHas = (br: string) => execFileSync("git", ["ls-remote", "--heads", origin, `refs/heads/${br}`], { encoding: "utf8" }).trim() !== "";
	const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a]);
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	git("push", "-q", "origin", "main");
	const cycle = async (slug: string) => {
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		await flow(["check"]);
		commitWt(repo, slug);
		await flow(["verify", "--confirmed"]);
		await flow(["release", "--confirmed"]);
		await flow(["release-done", "--confirmed"]);
	};
	// (a) the origin branch is contained in origin/main (merge-commit shape) -> finish deletes it
	await cycle("gone");
	git("push", "-q", "origin", "feat/gone");
	git("merge", "-q", "--no-edit", "feat/gone"); // the case is a merged branch: now it really is contained in origin/main
	git("push", "-q", "origin", "main");
	markReflected(repo, "gone"); // the closing reflection already ran — this test is about the cleanup
	const gone = await flow(["finish", "--confirmed"]);
	assert.match(gone.content[0].text, /origin\/feat\/gone deleted \(verified merged\)/);
	assert.ok(!remoteHas("feat/gone"), "the released branch is gone from origin too");
	// (b) origin branch is ahead of origin/main (squash shape) and origin is not GitHub -> unverifiable, keep
	await cycle("kept");
	const wt = path.join(repo, ".dev-flow", "kept", "worktree");
	writeFileSync(path.join(wt, "x.txt"), "feature work\n");
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "add", "-A"]);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "work"]);
	git("push", "-q", "origin", "feat/kept");
	markReflected(repo, "kept"); // the closing reflection already ran — this test is about the cleanup
	const kept = await flow(["finish", "--confirmed"]);
	assert.match(kept.content[0].text, /origin\/feat\/kept kept — merged state not verifiable/, "an unverifiable branch is never deleted");
	assert.ok(remoteHas("feat/kept"), "the branch survives for the operator to judge");
});

test("flow help: usage answers everywhere, even with no .dev-flow/", async () => {
	const pi = makePi();
	const ctx = makeCtx(mkdtempSync(path.join(tmpdir(), "noflow-")));
	for (const args of [["help"], ["--help"], ["-h"]]) {
		const r = (await pi.tools.flow.execute("id", { args }, undefined, undefined, ctx)) as { content: [{ text: string }]; isError?: boolean };
		assert.ok(!r.isError, `flow ${args[0]} answers in a repo without .dev-flow/`);
		assert.match(r.content[0].text, /^usage: flow <sub> — help \[--json\] \| init/);
		assert.match(r.content[0].text, /approve \[--yolo\]/);
		assert.match(r.content[0].text, /verify \[--yolo\]/);
		assert.match(r.content[0].text, /release \[--yolo\|--version=<kind>\|--no-version\|--no-fold-check\|--no-marker-check\]/);
		assert.match(r.content[0].text, /bump <patch\|minor\|major\|none> \[slug\]/);
	}
});

test("flow start prints the plugin version and stamps it into the feature state", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const own = (JSON.parse(readFileSync(path.join(import.meta.dirname, "..", "package.json"), "utf8")) as { version: string }).version;
	await pi.cmds.flow.handler("init", ctx);
	initPlaybook(repo);
	await pi.cmds.flow.handler("start stamped", ctx);
	assert.match(ctx.notices.at(-1) ?? "", new RegExp(`dev-flow ${own.split(".").join("\\.")}`), "start names the dev-flow build");
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "stamped", "state.json"), "utf8"));
	assert.equal(st.flowVersion, own, "state.json carries the stamp");
	const s = await pi.tools.flow.execute("id", { args: ["status"] }, undefined, undefined, ctx) as { content: [{ text: string }] };
	assert.match(s.content[0].text, new RegExp(`flow=${own.split(".").join("\\.")}`), "status shows it per feature");
});

test("yolo: approve --yolo pre-confirms every later gate question, checks still enforced", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let dialogs = 0;
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => { dialogs++; return false; }, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = exit 1\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "yo"]);
	mkdirSync(path.join(repo, ".dev-flow", "yo", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "yo", "plan", "plan.md"), MIN_PLAN);
	assert.match((await flow(["approve", "--yolo", "--confirmed"])).content[0].text, /yolo: later gate questions pre-confirmed/);
	// a failing check still blocks verify — yolo pre-confirms questions, not checks
	await flow(["check"]);
	commitWt(repo, "yo");
	const v = await flow(["verify"]);
	assert.ok(v.isError && /a check run at the gate failed/.test(v.content[0].text), "yolo never bypasses tier-1 checks — the gate reruns what is not green and refuses on it (#84)");
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["check"]);
	assert.match((await flow(["verify"])).content[0].text, /verified \(yolo: pre-confirmed\) — entering pre-release/);
	await flow(["release"]);
	await flow(["release-done"]);
	markReflected(repo, "yo"); // the closing reflection already ran — this test is about the cleanup
	assert.match((await flow(["finish"])).content[0].text, /feature yo done — worktree and branch feat\/yo removed/);
	assert.equal(dialogs, 0, "yolo answered every checkpoint up front — gates must not ask");
});

test("yolo stops short of Release? when commits landed after Verified?, or when the playbook says until-release (gh#176)", async () => {
	const run = async (md: string, slug: string) => {
		const pi = makePi();
		const repo = makeRepo();
		const ctx = makeCtx(repo);
		const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
		await flow(["init", "--write", md]);
		trackPlaybook(repo);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--yolo", "--confirmed"]); // the word given at plan, before any commit existed
		await flow(["check"]);
		commitWt(repo, slug);
		assert.match((await flow(["verify"])).content[0].text, /yolo: pre-confirmed/);
		return { flow, repo };
	};
	const base = "# dev-flow\n\n## implement\n\n```flow\ntest = exit 0\n```\n\n## release\n\n```flow\nmerge = merge\n";
	// (a) a commit after Verified?: the plan-stage yolo does not answer Release? for it
	const a = await run(`${base}\`\`\`\n`, "late2");
	commitWt(a.repo, "late2", "fix after the review");
	await a.flow(["check"]);
	const held = await a.flow(["release"]);
	assert.ok(held.isError && /NEEDS-OPERATOR Release\?/.test(held.content[0].text), held.content[0].text);
	assert.match(held.content[0].text, /does not cover commits that landed after Verified\?/);
	assert.match(held.content[0].text, /fix after the review/, "the late commit is named");
	assert.match((await a.flow(["release", "--confirmed"])).content[0].text, /release approved \(confirmed by operator instruction\)/, "the operator's own Release? answer stands");
	// (b) until-release: no late commits, still asked; a yolo given AT Release? answers it
	const b = await run(`${base}yolo = until-release\n\`\`\`\n`, "strict");
	const asked = await b.flow(["release"]);
	assert.ok(asked.isError && /yolo = until-release/.test(asked.content[0].text), asked.content[0].text);
	assert.match((await b.flow(["release", "--yolo", "--confirmed"])).content[0].text, /release approved/);
	// (c) gh#219: the same flags replayed before the gate ever asked answer nothing — the question is put first
	const c = await run(`${base}yolo = until-release\n\`\`\`\n`, "replay");
	const replayed = await c.flow(["release", "--yolo", "--confirmed"]);
	assert.ok(replayed.isError && /NEEDS-OPERATOR Release\?[\s\S]*yolo = until-release/.test(replayed.content[0].text), replayed.content[0].text);
	assert.equal(JSON.parse(readFileSync(path.join(c.repo, ".dev-flow", "replay", "state.json"), "utf8")).stage, "pre-release", "nothing shipped on a replayed flag");
	assert.match((await c.flow(["release", "--confirmed"])).content[0].text, /release approved \(confirmed by operator instruction\)/, "the answer to the gate's own question stands");
	// (d) gh#206: the operator's Release? answered in chat (a plain --confirmed) stands on the first call — the
	// until-release knob only means Release? is asked like on any flow, and asking again made them repeat it
	const d = await run(`${base}yolo = until-release\n\`\`\`\n`, "chatword");
	assert.match((await d.flow(["release", "--confirmed"])).content[0].text, /release approved \(confirmed by operator instruction\)/, "the chat word stands without a gate round trip");
});

test("until-release: the operator's word after Verified? stands even as --yolo --confirmed; a replay is still asked first (gh#254)", async () => {
	const run = async (slug: string) => {
		const pi = makePi();
		const repo = makeRepo();
		const branch: unknown[] = [{ type: "message", message: { role: "user" } }];
		const ctx = { ...makeCtx(repo), sessionManager: { getBranch: () => branch, getSessionId: () => `sess-${slug}`, getSessionFile: () => undefined, getSessionDir: () => repo } };
		const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
		await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = exit 0\n```\n\n## release\n\n```flow\nmerge = merge\nyolo = until-release\n```\n"]);
		trackPlaybook(repo);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		branch.push({ type: "message", message: { role: "user" } }); // "yolo"
		await flow(["approve", "--yolo", "--confirmed"]);
		await flow(["check"]);
		commitWt(repo, slug);
		assert.match((await flow(["verify"])).content[0].text, /yolo: pre-confirmed/);
		const inj = (await pi.handlers.before_agent_start[0]({}, ctx)) as { message?: { content: string } };
		return { flow, repo, branch, inj: inj.message?.content ?? "" };
	};
	// the injected context no longer tells the agent a standing yolo answers Release?
	const a = await run("answered");
	assert.match(a.inj, /YOLO mode \(until-release\)[\s\S]*Release\? is NOT pre-confirmed[\s\S]*never with --yolo/, a.inj);
	assert.doesNotMatch(a.inj, /pre-confirmed every gate question/);
	// the agent asked Release? in chat, the operator answered, and the agent carried the yolo onto the call:
	// the answer stands on the first call — the operator is not asked twice
	a.branch.push({ type: "message", message: { role: "user" } }); // "release unversioned"
	const first = await a.flow(["release", "--yolo", "--confirmed"]);
	assert.match(first.content[0].text, /release approved \(confirmed by operator instruction\)/, first.content[0].text);
	// no operator message since Verified?: a replayed plan-stage yolo is asked first, as before (gh#219)
	const b = await run("replayed");
	const replayed = await b.flow(["release", "--yolo", "--confirmed"]);
	assert.ok(replayed.isError && /NEEDS-OPERATOR Release\?[\s\S]*yolo = until-release/.test(replayed.content[0].text), replayed.content[0].text);
	assert.equal(JSON.parse(readFileSync(path.join(b.repo, ".dev-flow", "replayed", "state.json"), "utf8")).stage, "pre-release", "nothing shipped on a replayed flag");
});

test("a clone that lost .dev-flow/.gitignore: the next gate restores it, finish is not blocked by flow state, and --track commits it (ollamaMQ 2026-11-20)", async (t) => {
	const origSpawn = stageWorkerSpawn.run;
	stageWorkerSpawn.run = async () => { throw new Error("this test must not spawn a worker"); };
	t.after(() => { stageWorkerSpawn.run = origSpawn; });
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const gi = path.join(repo, ".dev-flow", ".gitignore");
	const tracked = (p: string) => execFileSync("git", ["-C", repo, "ls-files", p], { encoding: "utf8" }).trim();
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n", "--track"]);
	assert.equal(tracked(".dev-flow/.gitignore"), ".dev-flow/.gitignore", "--track commits the ignore file with the playbook");
	assert.equal(tracked(".dev-flow/project.md"), ".dev-flow/project.md");
	// an older repo: the playbook tracked, the ignore file not — doctor names it
	execFileSync("git", ["-C", repo, "rm", "-q", "--cached", ".dev-flow/.gitignore"]);
	execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "untrack"], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
	assert.match((await flow(["doctor"])).content[0].text, /\.dev-flow\/\.gitignore is not tracked in git — a fresh clone loses it/);
	await flow(["start", "lost"]);
	mkdirSync(path.join(repo, ".dev-flow", "lost", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "lost", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	commitWt(repo, "lost");
	await flow(["verify", "--confirmed"]);
	await flow(["release", "--confirmed"]);
	markReflected(repo, "lost");
	// the fresh clone: the ignore file is gone, and another flow's state sits beside this one
	rmSync(gi);
	mkdirSync(path.join(repo, ".dev-flow", "other-flow"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "other-flow", "state.json"), "{}");
	assert.match(execFileSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }), /\?\? \.dev-flow\/other-flow\//, "fixture: flow state reads as untracked work");
	const done = await flow(["finish", "--confirmed"]);
	assert.ok(!done.isError, done.content[0].text);
	assert.match(done.content[0].text, /feature lost done/);
	assert.match(done.content[0].text, /restored \.dev-flow\/\.gitignore — it was missing/);
	assert.equal(readFileSync(gi, "utf8"), "*\n!project.md\n");
	assert.equal(execFileSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }).trim(), "", "flow state is ignored again");
});

test("Finish? answers itself on a clean flow; finish = always asks, an open release item stops once as work, a red after-merge check blocks", async (t) => {
	// no path in this test may reach a real reflection worker
	const origSpawn = stageWorkerSpawn.run;
	stageWorkerSpawn.run = async () => { throw new Error("this test must not spawn a worker"); };
	t.after(() => { stageWorkerSpawn.run = origSpawn; });
	const run = async (slug: string, release: string, tail = "") => {
		const pi = makePi();
		const repo = makeRepo();
		const ctx = makeCtx(repo);
		const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
		await flow(["init", "--write", `# dev-flow\n\n## release\n\n\`\`\`flow\nmerge = merge\n${release}\`\`\`\n${tail}`]);
		trackPlaybook(repo);
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed"]);
		commitWt(repo, slug);
		await flow(["verify", "--confirmed"]);
		await flow(["release", "--confirmed"]);
		// whatever the fixture tripped on the way, this flow's record says it went smoothly
		const f = path.join(repo, ".dev-flow", slug, "state.json");
		writeFileSync(f, JSON.stringify({ ...JSON.parse(readFileSync(f, "utf8")), friction: 0 }, null, 2));
		return { flow, repo, gone: () => !existsSync(path.join(repo, ".dev-flow", slug)) };
	};
	// clean: one call records the release and closes the feature — no question left to ask
	const clean = await run("clean", "");
	const done = await clean.flow(["finish"]);
	assert.ok(!done.isError, done.content[0].text);
	assert.match(done.content[0].text, /release recorded as complete[\s\S]*feature clean done[\s\S]*Finish\? answered itself \(finish = on-change\)/);
	assert.ok(clean.gone(), "the feature folder is removed");
	// finish = always: asked as before
	const always = await run("always", "finish = always\n");
	const asked = await always.flow(["finish"]);
	assert.ok(asked.isError && /NEEDS-OPERATOR Finish\?/.test(asked.content[0].text), asked.content[0].text);
	assert.ok(!always.gone());
	assert.match((await always.flow(["finish", "--confirmed"])).content[0].text, /feature always done/);
	// an open release-stage item is work: finish stops once (no question) so it is done, then closes out
	const item = await run("item", "", "\n- [ ] smoke the deployed build\n");
	const open = await item.flow(["finish"]);
	assert.ok(open.isError && /is work to do now[\s\S]*smoke the deployed build/.test(open.content[0].text), open.content[0].text);
	assert.ok(!/NEEDS-OPERATOR/.test(open.content[0].text), "not a question");
	assert.ok(!item.gone());
	const after = await item.flow(["finish"]);
	assert.match(after.content[0].text, /feature item done[\s\S]*Finish\? answered itself/, after.content[0].text);
	assert.ok(item.gone());
	// a scripted after-merge check: run from the main checkout before anything is removed
	const chk = await run("chk", "", "\n\`\`\`flow-check deployed\ntest -f .dev-flow/deployed-ok\n\`\`\`\n");
	const red = await chk.flow(["finish"]);
	assert.ok(red.isError && /finish blocked — after-merge check "deployed" failed in the main checkout[\s\S]*nothing was removed/.test(red.content[0].text), red.content[0].text);
	assert.ok(!chk.gone(), "a red after-merge check removes nothing");
	assert.equal(JSON.parse(readFileSync(path.join(chk.repo, ".dev-flow", "chk", "state.json"), "utf8")).friction ?? 0, 0, "a red check is the check doing its job, not friction");
	writeFileSync(path.join(chk.repo, ".dev-flow", "deployed-ok"), "");
	const green = await chk.flow(["finish"]);
	assert.match(green.content[0].text, /feature chk done[\s\S]*after-merge checks green \(deployed\)/, green.content[0].text);
	assert.ok(chk.gone());
});

test("flow check says when the branch fell behind the default branch, and where a rebase would conflict (gh#209)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "lag", "shared.txt", "the branch's version\n");
	assert.doesNotMatch((await flow(["check"])).content[0].text, /behind/, "an up-to-date branch gets no note");
	commitMain(repo, "other.txt", "x\n", "unrelated work on main");
	const clear = await flow(["check"]);
	assert.match(clear.content[0].text, /branch is 1 commit\(s\) behind main — flow verify rebases it before the review deploy$/m, clear.content[0].text);
	commitMain(repo, "shared.txt", "main's version\n", "main edits the same file");
	const clash = await flow(["check"]);
	assert.match(clash.content[0].text, /branch is 2 commit\(s\) behind main[\s\S]*would conflict in: shared\.txt/, clash.content[0].text);
	assert.ok(!clash.isError, "the note never fails the check");
});

test("a session on an older build hears it on every gate, not only start and status (gh#218)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "skew");
	assert.doesNotMatch((await flow(["check"])).content[0].text, /this session runs dev-flow/);
	try {
		process.env.DEV_FLOW_LOADED_VERSION = "0.0.1";
		const res = await flow(["check"]);
		assert.match(res.content[0].text, /warning: this session runs dev-flow 0\.0\.1, .* ships \d[\s\S]*tell the operator at the next safe point/, res.content[0].text);
		const st = (await flow(["status"])).content[0].text;
		assert.equal(st.split("this session runs dev-flow 0.0.1").length, 2, "status says it once, in its own words");
	} finally {
		delete process.env.DEV_FLOW_LOADED_VERSION;
	}
});

test("yolo at any gate: verify --yolo answers that question and pre-confirms the rest to finish", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let dialogs = 0;
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => { dialogs++; return false; }, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = exit 0\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "late"]);
	mkdirSync(path.join(repo, ".dev-flow", "late", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "late", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "late");
	// yolo is the operator's word — never self-granted: --confirmed is the anchor
	const bare = await flow(["verify", "--yolo"]);
	assert.ok(bare.isError && /operator's word/.test(bare.content[0].text), "--yolo without --confirmed is refused");
	assert.match((await flow(["verify", "--yolo", "--confirmed"])).content[0].text, /entering pre-release/);
	// every later gate now runs with no flags and no dialogs — the flow completes on its own
	await flow(["release"]);
	await flow(["release-done"]);
	markReflected(repo, "late"); // the closing reflection already ran — this test is about the cleanup
	assert.match((await flow(["finish"])).content[0].text, /feature late done — worktree and branch feat\/late removed/);
	assert.equal(dialogs, 0, "yolo said at Verify? — later gates must not ask");
});

test("unversioned release: --no-version ships merge + changelog and skips the bump/tag machinery", async () => {
	const pi = makePi();
	const repo = makeRepo(); // already carries a committed CHANGELOG with an empty Unreleased
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\n```\n"]);
	await flow(["start", "nv"]);
	mkdirSync(path.join(repo, ".dev-flow", "nv", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "nv", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed", "--version=patch"]);
	await flow(["check"]);
	commitWt(repo, "nv");
	await flow(["verify", "--confirmed"]);
	// default stays versioned: no manifest in the worktree → the gate refuses
	const versioned = await flow(["release", "--confirmed"]);
	assert.ok(versioned.isError && /no parsable version/.test(versioned.content[0].text), "default release still demands the version bump");
	// unversioned still owes a changelog line: an untouched one is a refusal
	const cold = await flow(["release", "--no-version", "--confirmed"]);
	assert.ok(cold.isError && /unchanged on this branch/.test(cold.content[0].text), "an unversioned release must change the changelog");
	const wt = path.join(repo, ".dev-flow", "nv", "worktree");
	// #164: a hand-resolved merge that kept a marker is refused, naming file:line
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- nv ships\n>>>>>>> origin/main\n");
	commitWt(repo, "nv", "changelog: nv ships (bad merge)");
	const marked = await flow(["release", "--no-version", "--confirmed"]);
	assert.ok(marked.isError && /adds 1 merge-conflict marker line\(s\)[\s\S]*CHANGELOG\.md:6: >>>>>>> origin\/main/.test(marked.content[0].text), marked.content[0].text);
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- nv ships\n");
	commitWt(repo, "nv", "changelog: nv ships"); // the line must be on the branch — release refuses an uncommitted worktree (gh#131)
	const r = await flow(["release", "--no-version", "--confirmed"]);
	assert.match(r.content[0].text, /unversioned: no bump or tag; your changelog entry rides under Unreleased/);
	// gh#187: changelog-only commits after Verified? are release prep — no verdict could cover them, so no warning
	assert.doesNotMatch(r.content[0].text, /landed after the operator's Verified\?/, r.content[0].text);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "nv", "state.json"), "utf8"));
	assert.match(st.verifiedHead, /^[0-9a-f]{40}$/, "verify stamped the tree it was given over");
	assert.equal(st.noVersion, true, "the mode is persisted for release-done");
	const rd = await flow(["release-done", "--confirmed"]);
	assert.match(rd.content[0].text, /release recorded as complete \(unversioned — the changelog entry ships under Unreleased; the next versioned release folds it\)/);
});

test("the review comes before Verified?: verify requires one on record, done records it, --skip is the operator's word, docs flows owe none (gh#233)", async () => {
	const pi = makePi({ review: false });
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const stFile = (slug: string) => path.join(repo, ".dev-flow", slug, "state.json");
	const state = (slug: string) => JSON.parse(readFileSync(stFile(slug), "utf8"));
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "rv");
	assert.match((await flow(["review"])).content[0].text, /no review on record — flow verify requires one before Verified\? \(\/flow-review\)/);
	assert.match((await flow(["status", "--json"])).content[0].text, /flow check; then the review — \/flow-review[^"]*flow review done/, "the implement hint puts the review before verify");
	// asked before the review ran, verify refuses — before anything is deployed or asked
	const early = await flow(["verify"]);
	assert.ok(early.isError && !/NEEDS-OPERATOR/.test(early.content[0].text), early.content[0].text);
	assert.match(early.content[0].text, /the review comes before Verified\?[\s\S]*no review is recorded for this flow — run the playbook's review step \(\/flow-review, or flow_stage op "review"\)[\s\S]*flow review done/);
	assert.ok((await flow(["verify", "--confirmed"])).isError, "the operator's word does not stand in for the review either");
	assert.equal(state("rv").stage, "implement");
	assert.match((await flow(["review", "done"])).content[0].text, /needs the verdict in a line/);
	const done = await flow(["review", "done", "PASS — one should-fix fixed"]);
	assert.ok(!done.isError, done.content[0].text);
	assert.equal(state("rv").review.by, "inline");
	assert.equal(state("rv").review.verdict, "PASS — one should-fix fixed");
	assert.match(state("rv").review.head, /^[0-9a-f]{40}$/);
	const v = await flow(["verify", "--confirmed"]);
	assert.ok(!v.isError, v.content[0].text);
	assert.doesNotMatch((await flow(["release", "--no-version", "--confirmed"])).content[0].text, /no review is recorded/, "a recorded review answers the requirement");
	// a flow that reached pre-release without one (an older dev-flow) still owes it at release
	await walkToImplement(flow, repo, "old");
	await flow(["review", "done", "PASS"]);
	await flow(["verify", "--confirmed"]);
	writeFileSync(stFile("old"), JSON.stringify({ ...state("old"), review: undefined }, null, 2));
	assert.match((await flow(["status", "--json"])).content[0].text, /flow review done/, "the pre-release hint names how the review gets on record");
	const refused = await flow(["release", "--no-version", "--confirmed"]);
	assert.ok(refused.isError);
	assert.match(refused.content[0].text, /no review is recorded for this flow/);
	// skipping is the operator's word: asked first, then recorded
	await walkToImplement(flow, repo, "sk");
	const ask = await flow(["review", "--skip"]);
	assert.ok(ask.isError && /^NEEDS-OPERATOR Skip review\?/.test(ask.content[0].text), ask.content[0].text);
	assert.equal(state("sk").review, undefined);
	assert.ok(!(await flow(["review", "--skip", "--confirmed"])).isError);
	assert.equal(state("sk").review.by, "skipped");
	assert.ok(!(await flow(["verify", "--confirmed"])).isError, "a skipped review lets verify ask");
	assert.doesNotMatch((await flow(["release", "--no-version", "--confirmed"])).content[0].text, /no review is recorded/);
	// a docs flow owes none
	await flow(["start", "dx", "--docs"]);
	await flow(["approve", "--confirmed"]);
	commitWt(repo, "dx");
	assert.ok(!(await flow(["verify", "--confirmed"])).isError, "a docs flow owes no code review before Verified?");
	assert.doesNotMatch((await flow(["release", "--no-version", "--confirmed"])).content[0].text, /no review is recorded/, "a docs flow owes no code review");
});

test("a re-verify flow verify asked for holds the release until the operator's answer is recorded", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const state = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "rh", "state.json"), "utf8"));
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "rh");
	assert.ok(!(await flow(["verify", "--confirmed"])).isError);
	commitWt(repo, "rh", "late fix");
	await flow(["check"]);
	const ask = await flow(["verify"]);
	assert.match(ask.content[0].text, /NEEDS-OPERATOR Verified\?[\s\S]*re-verify over the review fixes/);
	assert.ok(state().reverifyAsked, "the unanswered re-verify is on record");
	const held = await flow(["release", "--no-version", "--confirmed"]);
	assert.ok(held.isError, held.content[0].text);
	assert.match(held.content[0].text, /flow verify asked the operator Verified\? over the review fixes[\s\S]*run flow verify --confirmed/);
	assert.equal(state().stage, "pre-release", "nothing shipped under the older word");
	const answered = await flow(["verify", "--confirmed"]);
	assert.match(answered.content[0].text, /re-verified \(confirmed by operator instruction\)/);
	assert.equal(state().reverifyAsked, undefined);
	assert.doesNotMatch((await flow(["release", "--no-version", "--confirmed"])).content[0].text, /flow verify asked the operator/);
});

test("release-only flow: verify accepts an empty branch over unreleased main, the bump lands at pre-release (#161)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\n```\n"]);
	await flow(["start", "rel", "--patch", "--confirmed"]);
	await flow(["approve", "--confirmed", "--version=major"]);
	await flow(["check"]);
	const v = await flow(["verify", "--confirmed"]);
	assert.ok(!v.isError, v.content[0].text);
	assert.match(v.content[0].text, /commits: 0 ahead of main, 0 uncommitted path\(s\) — release-only flow: \d+ unreleased commit\(s\) on main \(nothing tagged yet\)/);
	const stFile = path.join(repo, ".dev-flow", "rel", "state.json");
	assert.equal(JSON.parse(readFileSync(stFile, "utf8")).releaseOnly, true);
	const wt = path.join(repo, ".dev-flow", "rel", "worktree");
	writeFileSync(path.join(wt, "package.json"), '{"name":"t","version":"1.0.0"}');
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.0]\n- first\n");
	commitWt(repo, "rel", "release 1.0.0");
	const r = await flow(["release", "--confirmed"]);
	assert.match(r.content[0].text, /release approved/, r.content[0].text);
	assert.ok(!/landed after the operator's Verified\?/.test(r.content[0].text), "the bump commit after verify is the release-only flow's design, not a warning");
});

test("a release-only verify refuses when main has nothing since the last tag (#161)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	execFileSync("git", ["-C", repo, "tag", "v0.9.0"]);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\n```\n"]);
	execFileSync("git", ["-C", repo, "tag", "-f", "v0.9.0"]); // init may have committed the playbook: the tag sits on main's tip
	await flow(["start", "rel", "--patch", "--confirmed"]);
	await flow(["approve", "--confirmed", "--version=major"]);
	await flow(["check"]);
	const v = await flow(["verify", "--confirmed"]);
	assert.ok(v.isError);
	assert.match(v.content[0].text, /nothing landed on the default branch since v0\.9\.0 — there is nothing to verify or release/);
});

test("release-done publishes the version that shipped, and nothing goes behind origin (#52)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const origin = mkdtempSync(path.join(tmpdir(), "devflow-origin-"));
	execFileSync("git", ["init", "-q", "--bare", origin]);
	execFileSync("git", ["-C", repo, "remote", "add", "origin", origin]);
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => false, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const git = (args: string[], dir = repo) => execFileSync("git", ["-C", dir, ...args]);
	const ship = async (slug: string, ver: string) => {
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed", "--version=patch"]);
		commitWt(repo, slug);
		await flow(["verify", "--confirmed"]);
		const wt = path.join(repo, ".dev-flow", slug, "worktree");
		writeFileSync(path.join(wt, "package.json"), `{"name":"t","version":"${ver}"}`); // the bump lives on the branch
		writeFileSync(path.join(wt, "CHANGELOG.md"), `# Changelog\n\n## [Unreleased]\n\n## [${ver}]\n- shipped\n`); // the gate wants the version mentioned
		git(["add", "-A"], wt);
		git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", `bump ${ver}`], wt);
		const gate = await flow(["release", "--confirmed"]);
		if (!/release approved/.test(gate.content[0].text)) return gate;
		git(["merge", "-q", "--ff", `feat/${slug}`]);
		git(["push", "-q", "origin", "main"]);
		git(["-c", "user.email=t@t", "-c", "user.name=t", "tag", "-a", `v${ver}`, "-m", `v${ver} notes (with parens)`]);
		git(["push", "-q", "origin", `refs/tags/v${ver}`]);
		return gate;
	};
	// the artifact probe only passes for 9.9.9: it proves which version release-done actually published
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = package.json\nversionTag = v{version}\nreleases = false\nartifact = test \"{version}\" = 9.9.9\n```\n"]);
	await ship("ahead", "9.9.9");
	writeFileSync(path.join(repo, "package.json"), '{"name":"t","version":"0.1.0"}'); // the #52 shape: the main checkout is still behind
	const done = await flow(["release-done", "--confirmed"]);
	assert.match(done.content[0].text, /Artifact verified for 9\.9\.9\./, `a stale checkout must not change what is published: ${done.content[0].text}`);
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "ahead", "state.json"), "utf8")).releaseVersion, "9.9.9", "what shipped is the version of record");

	git(["checkout", "-q", "--", "package.json"]);
	git(["tag", "-d", "v9.9.9"]); // only origin knows about it now: the clone must not get to decide
	// a flow prepped behind what origin already has never ships that number: the call is counted from the newest
	// tag, so the gate re-cuts the prep one patch past it before Release? is recorded
	const behind = await ship("behind", "9.9.8");
	assert.match(behind.content[0].text, /^release prep re-cut: 9\.9\.8 → 9\.9\.10 \(patch past the newest tag, 9\.9\.9\)[\s\S]*release approved/, behind.content[0].text);
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "behind", "worktree", "package.json"), "utf8")).version, "9.9.10");
});

test("tagNotesCommand prints an annotated tag's body through /bin/sh (#51)", () => {
	const repo = makeRepo();
	const body = "notes with (parens), $HOME, `touch pwned`, $(touch pwned2) and ; semicolons"; // the payloads that executed or killed releases when the notes were quoted on the way in but not the way out
	execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "tag", "-a", "v1.0.0", "-m", body]);
	const out = execFileSync("/bin/sh", ["-c", tagNotesCommand("v1.0.0")], { cwd: repo, encoding: "utf8" }).trim();
	assert.equal(out, body, "the format must be quoted — an unquoted %(contents) is a /bin/sh syntax error");
	assert.ok(!existsSync(path.join(repo, "pwned")) && !existsSync(path.join(repo, "pwned2")), "code spans and substitutions stay literal argument text");
});

test("release-done proves the forge release exists instead of trusting the attempt (#85)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const origin = mkdtempSync(path.join(tmpdir(), "devflow-origin-"));
	execFileSync("git", ["init", "-q", "--bare", origin]);
	execFileSync("git", ["-C", repo, "remote", "add", "origin", origin]);
	const bin = mkdtempSync(path.join(tmpdir(), "devflow-bin-"));
	const ghState = mkdtempSync(path.join(tmpdir(), "devflow-gh-"));
	// a gh stand-in: it only has what it created, and either step can be told to misbehave — a create that
	// "succeeded" while publishing nothing is exactly how #51, #60 and #63 ended with an empty Releases page
	writeFileSync(path.join(bin, "gh"), '#!/bin/sh\ncase "$1 $2" in\n  "release create") if [ -f "$GH_FAIL" ]; then echo "gh: mock create failed" >&2; exit 1; fi; touch "$GH_STATE/$3"; if [ "$6" = "--notes" ]; then printf "%s\\n" "$7" > "$GH_STATE/$3.body"; fi; exit 0 ;;\n  "release view") if [ -f "$GH_VIEWFAIL" ]; then exit 1; fi; test -f "$GH_STATE/$3" || exit 1; if [ "$4" = "--json" ]; then cat "$GH_STATE/$3.body" 2>/dev/null; fi; exit 0 ;;\nesac\nexit 0\n');
	chmodSync(path.join(bin, "gh"), 0o755);
	const savedPath = process.env.PATH;
	process.env.PATH = `${bin}:${process.env.PATH}`;
	process.env.GH_STATE = ghState;
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const git = (args: string[], dir = repo) => execFileSync("git", ["-C", dir, ...args]);
	const ship = async (slug: string, ver: string) => {
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve", "--confirmed", "--version=patch"]);
		commitWt(repo, slug);
		await flow(["verify", "--confirmed"]);
		const wt = path.join(repo, ".dev-flow", slug, "worktree");
		writeFileSync(path.join(wt, "package.json"), `{"name":"t","version":"${ver}"}`);
		writeFileSync(path.join(wt, "CHANGELOG.md"), `# Changelog\n\n## [Unreleased]\n\n## [${ver}]\n- shipped\n`);
		git(["add", "-A"], wt);
		git(["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", `bump ${ver}`], wt);
		assert.match((await flow(["release", "--confirmed"])).content[0].text, /release approved/);
		git(["merge", "-q", "--ff", `feat/${slug}`]);
		git(["push", "-q", "origin", "main"]);
		git(["-c", "user.email=t@t", "-c", "user.name=t", "tag", "-a", `v${ver}`, "-m", `v${ver}`]);
		git(["push", "-q", "origin", `refs/tags/v${ver}`]);
	};
	await flow(["init", "--write", "# dev-flow\n\n## global\n\n```flow\nforge = github\n```\n\n## release\n\n```flow\nmerge = merge\npublish = manual\nversionFile = package.json\nversionTag = v{version}\n```\n"]);
	await ship("shown", "9.9.7");
	assert.match((await flow(["release-done", "--confirmed"])).content[0].text, /Release v9\.9\.7 verified on github/, "the proof asks the forge, not the create exit code");
	assert.match((await flow(["release-done", "--confirmed"])).content[0].text, /Release v9\.9\.7 body matches CHANGELOG\.md/, "the release page carries the changelog entry, not the tag annotation (#97)");
	writeFileSync(path.join(ghState, "viewfail"), "");
	process.env.GH_VIEWFAIL = path.join(ghState, "viewfail");
	await ship("ghost", "9.9.8");
	const refuse = await flow(["release-done", "--confirmed"]);
	assert.ok(refuse.isError && /no github release exists for v9\.9\.8/.test(refuse.content[0].text), "recorded is not the same as published");
	assert.match(refuse.content[0].text, /release\.releases = false/, "the refusal names both ways out: create it, or say publication is manual");
	assert.ok(!JSON.parse(readFileSync(path.join(repo, ".dev-flow", "ghost", "state.json"), "utf8")).approvals.release, "a refused release-done records nothing");
	delete process.env.GH_VIEWFAIL;
	assert.match((await flow(["release-done", "--confirmed"])).content[0].text, /release recorded as complete/, "and the retry once the release really exists passes");
	process.env.PATH = savedPath;
	delete process.env.GH_STATE;
});

test("the playbook tracking chore is legal on the default branch (#53)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n");
	const ctx = makeCtx(repo);
	const guard = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx);
	const git = (...args: string[]) => execFileSync("git", ["-C", repo, ...args]);
	git("add", "-f", ".dev-flow/project.md");
	assert.equal(await guard('DEV_FLOW_ALLOW_MAIN=1 git commit -m "track project.md"'), undefined, "its only content is the operator's playbook — setup, not feature work");
	writeFileSync(path.join(repo, "notes.txt"), "something else is dirty\n");
	assert.match((await guard('DEV_FLOW_ALLOW_MAIN=1 git commit -m "track project.md"'))?.reason ?? "", /direct commits to main/, "any other dirty path closes the lane");
});

test("threshold compaction takeover: flow-aware compact() returned as custom compaction; pi's own on failure", async () => {
	const pi = makePi();
	const repo = makeRepo();
	mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n");
	const ctx = makeCtx(repo);
	await pi.cmds.flow.handler("start demo-feature", ctx);
	const takeover = pi.handlers.session_before_compact[0] as unknown as (
		e: { reason: string; preparation?: unknown; signal?: AbortSignal },
		c: unknown,
	) => Promise<{ cancel?: boolean; compaction?: { summary: string } } | undefined>;
	// never ctx.compact here — awaiting it inside this hook deadlocks the run (compact() starts with abort + waitForIdle)
	const mk = () => ({
		event: { reason: "threshold", preparation: { firstKeptEntryId: "keep-me", tokensBefore: 123 }, signal: new AbortController().signal },
		c: { ...ctx, model: { id: "m" }, modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "k", headers: { h: "1" }, env: { E: "x" } }) } },
	});
	const orig = compactionTakeover.run;
	try {
		const calls: Record<string, unknown>[] = [];
		compactionTakeover.run = (async (preparation: { firstKeptEntryId: string; tokensBefore: number }, _m: unknown, apiKey: string, headers: unknown, instructions: string, signal: unknown) => {
			calls.push({ preparation, apiKey, headers, instructions, signal });
			return { summary: "flow-aware summary", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore };
		}) as typeof compactionTakeover.run;
		const t = mk();
		const res = await takeover(t.event, t.c);
		assert.match(res?.compaction?.summary ?? "", /^flow-aware summary\n/, "our summary lands via the custom-compaction channel — no cancel dance, no re-entry");
		assert.match(res?.compaction?.summary ?? "", /\[dev-flow state on disk — authoritative[^\n]*\]\n- feature demo-feature — stage: plan\n- approvals recorded: none\n- checks: none recorded\n- next: clarify the direction/, "the disk's flow state is appended, not left to the summarizer");
		assert.equal(res?.cancel, undefined, "pi appends the returned compaction itself — nothing to cancel");
		assert.match(String(calls[0].instructions), /demo-feature/, "the summary carries the flow-aware instructions");
		assert.equal(calls[0].apiKey, "k", "request-time auth is resolved and forwarded");
		assert.equal(calls[0].signal, t.event.signal, "the event's abort signal is forwarded — Stop really cancels the summarize call");
		compactionTakeover.run = (async () => {
			throw new Error("boom");
		}) as typeof compactionTakeover.run;
		assert.equal(await takeover(mk().event, mk().c), undefined, "a failed takeover must NOT cancel pi's own compaction");
		compactionTakeover.run = (async (preparation: { firstKeptEntryId: string; tokensBefore: number }) => ({ summary: "retry", firstKeptEntryId: preparation.firstKeptEntryId, tokensBefore: preparation.tokensBefore })) as typeof compactionTakeover.run;
		assert.match((await takeover(mk().event, mk().c))?.compaction?.summary ?? "", /^retry\n/, "the failed takeover released the in-flight mark — the next one is not skipped");
	} finally {
		compactionTakeover.run = orig;
	}
});

test("every compaction of a bound flow is flow-aware: the operator's words lead, the old tail is stripped, the core rides in the summary", async () => {
	const pi = makePi();
	const repo = makeRepo();
	mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n");
	const ctx = makeCtx(repo);
	await pi.cmds.flow.handler("start demo-feature", ctx);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "demo-feature", "state.json"), "utf8"));
	writeFileSync(path.join(repo, ".dev-flow", "demo-feature", "state.json"), JSON.stringify({ ...st, yolo: true, pendingAsk: "Approve?", versionChoice: "patch" }));
	const takeover = pi.handlers.session_before_compact[0] as unknown as (e: unknown, c: unknown) => Promise<{ compaction?: { summary: string } } | undefined>;
	const c = { ...ctx, model: { id: "m" }, modelRegistry: { getApiKeyAndHeaders: async () => ({ ok: true, apiKey: "k" }) } };
	const old = `old prose\n---\n${STATE_BLOCK_MARK}\n- feature demo-feature — stage: plan\n\n${CORE_IN_SUMMARY}\nold core`;
	const orig = compactionTakeover.run;
	const seen: { instructions: string; previous?: string }[] = [];
	try {
		compactionTakeover.run = (async (p: { firstKeptEntryId: string; tokensBefore: number; previousSummary?: string }, _m: unknown, _k: unknown, _h: unknown, instructions: string) => {
			seen.push({ instructions, previous: p.previousSummary });
			return { summary: "new prose", firstKeptEntryId: p.firstKeptEntryId, tokensBefore: p.tokensBefore };
		}) as typeof compactionTakeover.run;
		const ev = (reason: string, customInstructions?: string) => ({ reason, customInstructions, preparation: { firstKeptEntryId: "k", tokensBefore: 1, previousSummary: old }, signal: new AbortController().signal });
		for (const reason of ["threshold", "overflow", "manual"]) {
			const s = (await takeover(ev(reason), c))?.compaction?.summary ?? "";
			assert.match(s, /^new prose\n---\n/, `${reason}: dev-flow writes it`);
			assert.match(s, /- yolo: the operator's yolo stands/, "the yolo survives the compaction");
			assert.match(s, /- waiting on the operator: Approve\?/);
			assert.match(s, /- release call: patch/);
			assert.ok(s.includes(CORE_IN_SUMMARY), "the core rides in the summary");
		}
		assert.equal(seen[0].previous, "old prose", "the older tail never reaches the summarizer");
		await takeover(ev("manual", "focus on the CSS bug"), c);
		assert.match(seen.at(-1)!.instructions, /^focus on the CSS bug\n\ndev-flow feature "demo-feature"/, "the operator's /compact words lead");
		await takeover(ev("manual", seen[0].instructions), c);
		assert.equal(seen.at(-1)!.instructions, seen[0].instructions, "dev-flow's own idle compaction: its instructions once");
	} finally {
		compactionTakeover.run = orig;
	}
	// a summary that carries the core keeps it paid; one that does not marks it stale
	const compacted = pi.handlers.session_compact[0] as unknown as (e: unknown, c: unknown) => Promise<void>;
	await compacted({ compactionEntry: { summary: `x\n${CORE_IN_SUMMARY}\ncore` } }, ctx);
	assert.deepEqual(pi.entries.filter((e) => e.customType === "dev-flow-skill").at(-1)?.data, { core: true });
	await compacted({ compactionEntry: { summary: "pi's own" } }, ctx);
	assert.deepEqual(pi.entries.filter((e) => e.customType === "dev-flow-skill").at(-1)?.data, { core: true, stale: true });
});

test("dev-flow never compacts a running agent — pi's compact() would abort the run; idle, it does", async () => {
	const pi = makePi();
	const repo = makeRepo();
	mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n");
	const ctx = makeCtx(repo);
	await pi.cmds.flow.handler("start demo-feature", ctx);
	writeFileSync(path.join(repo, ".dev-flow", "demo-feature", "plan", "plan.md"), "# Plan\n\nDo it.\n");
	let fired = 0;
	const near = (idle: boolean) => ({ ...ctx, isIdle: () => idle, getContextUsage: () => ({ tokens: 199_000, contextWindow: 200_000, percent: 99 }), compact: (o: { onComplete: () => void }) => { fired++; o.onComplete(); } });
	await (pi.handlers.turn_end[0] as unknown as (e: unknown, c: unknown) => Promise<void>)({}, near(false));
	await pi.tools.flow.execute("id", { args: ["status"] }, undefined, undefined, near(false));
	await (pi.handlers.agent_settled[0] as unknown as (e: unknown, c: unknown) => Promise<void>)({}, near(false));
	assert.equal(fired, 0, "mid-run: pi compacts between turns by itself, without stopping the run");
	await (pi.handlers.agent_settled[0] as unknown as (e: unknown, c: unknown) => Promise<void>)({}, near(true));
	assert.equal(fired, 1, "settled and idle: compacted now, so the operator's next message does not wait");
});

test("turn_end compaction check survives a broken compaction setting", async () => {
	const pi = makePi();
	const repo = makeRepo();
	mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n");
	mkdirSync(path.join(repo, ".pi"));
	writeFileSync(path.join(repo, ".pi", "settings.json"), JSON.stringify({ compaction: { reserveTokens: "bogus" } }));
	const ctx = makeCtx(repo);
	await pi.cmds.flow.handler("start demo-feature", ctx);
	const c = { ...ctx, getContextUsage: () => ({ tokens: 190_000, contextWindow: 200_000, percent: 95 }), compact: () => { throw new Error("must not fire"); } };
	await (pi.handlers.turn_end[0] as unknown as (e: unknown, c: unknown) => Promise<void>)({}, c); // must not reject
});

test("bare shell calls run with the class default armed silently; bashTimeout = require opts into the refusal", async () => {
	// one bash tool_call against a repo: the verdict plus the input the handler may have armed
	const run = async (cwd: string, command: string, timeout?: number) => {
		const pi = makePi();
		const input: { command: string; timeout?: number } = { command };
		if (timeout !== undefined) input.timeout = timeout;
		return { verdict: await pi.handlers.tool_call[0]({ toolName: "bash", input }, makeCtx(cwd)), input };
	};
	const init = (repo: string, md: string) => {
		const pi = makePi();
		const ctx = makeCtx(repo);
		return { pi, ctx, seed: pi.tools.flow.execute("id", { args: ["init", "--write", md] }, undefined, undefined, ctx) };
	};
	// 1. uninitiated: dev-flow is silent there — no verdict, not even the bash-timeout default (flow init is the opt-in)
	const bare = makeRepo();
	const untouched = await run(bare, "git status");
	assert.equal(untouched.verdict, undefined, "a folder dev-flow was never initiated in gets no verdicts at all");
	assert.equal(untouched.input.timeout, undefined, "and not even the silent timeout arming touches it");
	const noMd = makeRepo();
	mkdirSync(path.join(noMd, ".dev-flow"), { recursive: true });
	assert.equal((await run(noMd, "git status")).verdict, undefined, "a stray .dev-flow/ without project.md keeps the folder dormant");
	// 2. a playbook with no bashTimeout key: inject is the default — the bare call runs, the default is armed silently
	const inj = init(makeRepo(), TEST_MD);
	await inj.seed;
	assert.equal(await inj.pi.handlers.tool_call[0]({ toolName: "bash", input: { command: "git status" } }, inj.ctx), undefined, "no key: the bare call runs, no refusal turn wasted");
	const armed = { command: "git status" } as { command: string; timeout?: number };
	await inj.pi.handlers.tool_call[0]({ toolName: "bash", input: armed }, inj.ctx);
	assert.equal(armed.timeout, 30, "and the class default lands on the call input — that is what arms pi\u0027s kill timer");
	// 3. a playbook opting into require: the bare call is refused with its class value
	const req = init(makeRepo(), TEST_MD.replace("## implement", "## global\n```flow\nbashTimeout = require\n```\n\n## implement"));
	await req.seed;
	assert.match(((await run(req.ctx.cwd, "git status")).verdict as { reason: string }).reason, /class default here is 30s/, "require: the model must state it");
});

test("a second copy of the package adds no second [dev-flow] line", async () => {
	// pi dedupes extensions by file path, so one package installed twice (a project pin beside the npm
	// install, or this checkout's .pi/extensions pointer beside it) registers this handler twice — and
	// both messages landed in the prompt. pi gives every handler of a run the same ctx: the first pass
	// claims the run, the rival answers nothing, and the next run gets its line again.
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	await pi.cmds.flow.handler("init", ctx);
	initPlaybook(repo);
	const handler = pi.handlers.before_agent_start[0];
	assert.match(((await handler({}, ctx)) as { message: { content: string } }).message.content, /no flow bound/);
	assert.equal(await handler({}, ctx), undefined, "the second copy's pass over the same run adds nothing");
	const next = makeCtx(repo); // pi builds a fresh ctx per run
	assert.match(((await handler({}, next)) as { message: { content: string } }).message.content, /no flow bound/, "the next run is served again");
});

/* ------------------------------------------------------------ merge policy */

test("flow start asks for the merge policy once and writes the answer into the playbook", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n"]);
	trackPlaybook(repo);
	// unanswered: a refusal that names the question, the re-run, and (from history) a suggestion
	const refused = await flow(["start", "needspolicy"]);
	assert.ok(refused.isError && /NEEDS-OPERATOR Merge policy\?/.test(refused.content[0].text), `start refuses until the policy is answered: ${refused.content[0].text}`);
	assert.match(refused.content[0].text, /--merge=<style> \[--ui\] \[--patch\|--docs\] --confirmed/, "the refusal spells the re-run");
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "needspolicy", "state.json")), "a refused start creates no feature");
	// an invalid answer is refused before anything is written
	assert.match((await flow(["start", "needspolicy", "--merge=fast-forward", "--confirmed"])).content[0].text, /not a policy/);
	// answering without the operator's word is refused: the playbook is theirs
	assert.match((await flow(["start", "needspolicy", "--merge=squash"])).content[0].text, /operator must answer/);
	// answered: written into ## release, committed as the playbook chore, and the feature starts
	const ok = await flow(["start", "needspolicy", "--merge=squash", "--confirmed"]);
	assert.match(ok.content[0].text, /merge = squash written to \.dev-flow\/project\.md/);
	assert.match(ok.content[0].text, /committed as a playbook chore/);
	assert.match(readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8"), /test = node --version/, "the playbook keeps what was already there");
	assert.match(readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8"), /merge = squash/);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "needspolicy", "state.json")), "the feature starts on the same call that answered");
	// answered once: never asked again, and an unrequested change of policy still needs the word
	assert.match((await flow(["start", "second"])).content[0].text, /feature second started/);
	assert.match((await flow(["start", "third", "--merge=merge"])).content[0].text, /operator must answer it in chat/, "changing an answered policy is also the operator's call");
	// a dirty main checkout: the playbook is written but never committed over someone else's work
	writeFileSync(path.join(repo, "dirty.txt"), "someone else's work\n");
	const dirty = await flow(["start", "fourth", "--merge=merge", "--confirmed"]);
	assert.match(dirty.content[0].text, /merge = merge written/, "the answer is still written");
	assert.match(dirty.content[0].text, /belongs in git/, "and the operator is told to track it — no chore commit sweeps in unrelated changes");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "fourth", "state.json")));
});

test("the playbook write keeps hand-written prose and items — it is an insert, not a regeneration", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const hand = "# dev-flow\n\n## release\n\nSemver: minor for features.\n\n- [ ] the operator reads this first\n";
	await flow(["init", "--write", hand]);
	trackPlaybook(repo);
	assert.match((await flow(["start", "keep", "--merge=rebase", "--confirmed"])).content[0].text, /merge = rebase written/);
	const md = readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8");
	assert.match(md, /Semver: minor for features\./, "tier-3 prose survives");
	assert.match(md, /- \[ \] the operator reads this first/, "tier-2 items survive");
	assert.match(md, /```flow\nmerge = rebase\n```/, "the key lands in a block opened for it");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "project.md.bak")), "the previous playbook is kept, as everywhere the playbook is written");
});

test("the merge guard enforces the playbook style where the merge is issued", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const guard = () => pi.handlers.tool_call[0]({ toolName: "bash", input: { command: "", timeout: 60 } } as never, ctx) as Promise<{ block?: boolean; reason?: string } | undefined>;
	const bash = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx) as Promise<{ block?: boolean; reason?: string } | undefined>;
	void guard;
	await flow(["init", "--write", "# dev-flow\n"]);
	await flow(["start", "g1"]);
	assert.equal(await bash("gh pr merge --squash"), undefined, "no policy in the playbook means no new verdicts");
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	assert.match((await bash("gh pr merge --squash"))?.reason ?? "", /playbook says merge = merge.*forces a squash/s, "a contradicting style is a hard block");
	assert.equal(await bash("gh pr merge --merge"), undefined, "the playbook's own style passes");
	assert.equal(await bash('grep "gh pr merge --squash" README.md'), undefined, "prose about a merge is not a merge");
	const declined = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => false } };
	const noStyle = await pi.handlers.tool_call[0]({ toolName: "bash", input: { command: "gh pr merge 5", timeout: 60 } }, declined) as { block?: boolean; reason?: string } | undefined;
	assert.match(noStyle?.reason ?? "", /no style flag/, "a merge that lets the forge default decide needs the operator");
});

test("release-done refuses to record a release whose merge shape contradicts the playbook", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const origin = mkdtempSync(path.join(tmpdir(), "devflow-origin-"));
	execFileSync("git", ["init", "-q", "--bare", origin]);
	execFileSync("git", ["-C", repo, "remote", "add", "origin", origin]);
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const git = (...a: string[]) => execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", ...a]);
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = squash\n```\n"]);
	trackPlaybook(repo);
	git("push", "-q", "origin", "main");
	await flow(["start", "sq"]);
	mkdirSync(path.join(repo, ".dev-flow", "sq", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "sq", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "sq");
	await flow(["verify", "--confirmed"]);
	await flow(["release", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "sq", "worktree");
	git("push", "-q", "origin", "feat/sq");
	// the squash shape: the branch is on origin but its commits are not on main (no ancestry, no forge here)
	const done = await flow(["release-done", "--confirmed"]);
	assert.ok(!done.isError || !/merge = squash/.test(done.content[0].text), `a squash under a squash policy is not a failure: ${done.content[0].text}`);
	// now the contradiction: main contains the work as its own commits, so the branch is an ancestor
	git("merge", "-q", "--no-ff", "--no-edit", "feat/sq");
	git("push", "-q", "origin", "main");
	const bad = await flow(["release-done", "--confirmed"]);
	assert.match(bad.content[0].text, /playbook says merge = squash.*merge commit or fast-forward/s, "a merge-commit release under a squash policy is refused");
	void wt;
});

const CORE_MARK = /flow tool is the only invocation/;

test("the skill core lands once per session, and a compaction re-arms it", async () => {
	const pi = makePi();
	const repo = makeRepo();
	initPlaybook(repo);
	// pi builds a fresh ctx per run (the first pass of a run claims it), so each run gets its own object
	const session = (id: string, branch: () => never[] = () => [] as never[]) => ({ ...makeCtx(repo), sessionManager: { getSessionId: () => id, getBranch: branch } });
	const content = async (id: string, branch?: () => never[]) => ((await pi.handlers.before_agent_start[0]({}, session(id, branch))) as { message: { content: string } }).message.content;

	await pi.handlers.session_start[0]({}, session("core-A"));
	assert.match(await content("core-A"), CORE_MARK, "pi only advertises a skill — the rules it never loads are injected on the first run");
	assert.equal(pi.entries.filter((e) => e.customType === "dev-flow-skill").length, 1, "the injection is recorded so a reload does not pay it again");
	assert.doesNotMatch(await content("core-A"), CORE_MARK, "later runs do not repeat it — the transcript already holds it");
	assert.match(await content("core-A"), /playbook map is .*SKILL\.md/, "an unbound session is still pointed at the stage map");

	// a compaction summarizes the transcript away: the core it dropped comes back exactly once
	await pi.handlers.session_compact[0]({ reason: "threshold" } as never, session("core-A"));
	assert.match(await content("core-A"), CORE_MARK, "the first run after a compaction pays the core again");
	assert.doesNotMatch(await content("core-A"), CORE_MARK, "and only once more");

	// a reload replays the branch, whose newest skill entry says the core is already in the transcript
	await pi.handlers.session_start[0]({}, session("core-A-reloaded", () => pi.entries as never[]));
	assert.doesNotMatch(await content("core-A-reloaded"), CORE_MARK, "a restored session does not pay the core twice");

	// a compaction the session then survived as a reload: the stale entry is on the branch, so the
	// restored run gets the playbook back instead of quietly running without it
	const compactThenReload = [...pi.entries, { type: "custom", customType: "dev-flow-skill", data: { core: true, stale: true } }];
	await pi.handlers.session_start[0]({}, session("core-A-compacted", () => compactThenReload as never[]));
	assert.match(await content("core-A-compacted"), CORE_MARK, "staleness survives a reload — it is recorded, not just remembered");

	// a branch rewound or forked past the injection carries no marker: the core returns
	await pi.handlers.session_start[0]({}, session("core-A", () => [] as never[]));
	assert.match(await content("core-A"), CORE_MARK, "a branch without the marker gets the playbook back");

	// a copy shipped without its skills/ directory leaves every message exactly as it was
	testSeams.skillCore.value = null;
	try {
		const bare = await content("core-bare");
		assert.ok(bare.startsWith("[dev-flow] no flow bound"), "no core to inject: the state line is untouched, nothing thrown");
	} finally {
		testSeams.skillCore.value = undefined;
	}
});

test("the stage injection names the one playbook file the stage needs", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const session = (id: string) => ({ ...makeCtx(repo), sessionManager: { getSessionId: () => id, getBranch: () => [] as never[] } });
	const ctx = session("sess-ref");
	await pi.cmds.flow.handler("init", ctx);
	initPlaybook(repo);
	await pi.cmds.flow.handler("start ref-feature", ctx);
	const inj = (await pi.handlers.before_agent_start[0]({}, session("sess-ref"))) as { message: { content: string } };
	assert.match(inj.message.content, /Stage playbook: read .*references\/plan\.md before gate work/, "the plan stage names plan.md outright, absolute");
	assert.ok(existsSync(inj.message.content.match(/Stage playbook: read (\S+) before gate work/)![1]), "the named file is a real path, not a wish");
});

test("the flow tool row renders the operator view: report head, facts, lines, the question — no command", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const tool = pi.tools.flow as unknown as { execute: (...a: unknown[]) => Promise<unknown>; renderResult: (r: unknown, o: { expanded: boolean; isPartial: boolean }, t: unknown) => { render: (w: number) => string[] } };
	const flow = (args: string[]) => tool.execute("id", { args }, undefined, undefined, ctx);
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "rendered"]);
	mkdirSync(path.join(repo, ".dev-flow", "rendered", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "rendered", "plan", "plan.md"), MIN_PLAN);
	const r = await flow(["approve"]);
	const theme = { fg: (_c: string, t: string) => t, bold: (t: string) => t };
	const collapsed = tool.renderResult(r, { expanded: false, isPartial: false }, theme).render(200).map((l) => l.trimEnd()).join("\n");
	assert.match(collapsed, /^💬 Plan ready for approval · rendered — 📝 plan \(stays\)$/m, "the report head, without markdown marks: what happened and where the stage is");
	assert.match(collapsed, /^plan written ~$/m, "the facts: no defaults (normal, ui off) repeated");
	assert.match(collapsed, /Your call: Approve\? — answer in chat/);
	assert.doesNotMatch(collapsed, /--confirmed|flow approve/, "the collapsed row names no command");
	const expanded = tool.renderResult(r, { expanded: true, isPartial: false }, theme).render(200).join("\n");
	assert.match(expanded, /agent: re-run with --confirmed/, "expanded, the agent's instructions show, marked as such");
});

test("an unchanged stage context is one line; a stage change or a compaction hands over the full note again", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const session = (id: string) => ({ ...makeCtx(repo), sessionManager: { getSessionId: () => id, getBranch: () => [] as never[] } });
	const ctx = session("sess-dedupe");
	await pi.cmds.flow.handler("init", ctx);
	initPlaybook(repo);
	await pi.cmds.flow.handler("start dedupe", ctx);
	const inject = async () => ((await pi.handlers.before_agent_start[0]({}, session("sess-dedupe"))) as { message: { content: string } }).message.content;
	assert.match(await inject(), /Next: clarify the direction/, "the first run carries the full note");
	const again = await inject();
	assert.match(again, /still bound to dedupe at plan — unchanged/);
	assert.doesNotMatch(again, /Next:/, "the unchanged note is not repeated");
	await pi.handlers.session_compact[0]({}, session("sess-dedupe"));
	assert.match(await inject(), /Next: clarify the direction/, "a compaction may have dropped the note — it comes back whole");
});

test("an answer that hands the operator a flow command gets a hidden correction for the next run", async () => {
	const pi = makePi();
	const repo = makeRepo();
	initPlaybook(repo);
	const ctx = { ...makeCtx(repo), sessionManager: { getSessionId: () => "sess-ask", getBranch: () => [] as never[] } };
	const turnEnd = (text: string, toolResults: unknown[] = []) =>
		pi.handlers.turn_end[0]({ outcome: "completed", toolResults, entries: [], message: { role: "assistant", content: [{ type: "text", text }] } } as never, ctx) as Promise<{ entries?: { customType?: string; content?: string }[] } | undefined>;
	const fixed = await turnEnd("The plan is ready. Please run `/flow approve --confirmed` when you are happy.");
	assert.equal(fixed?.entries?.[0]?.customType, "dev-flow-correction");
	assert.match(fixed?.entries?.[0]?.content ?? "", /operator answers in words/);
	assert.equal(await turnEnd("I ran the checks — all green. **Verified?**"), undefined, "a plain checkpoint question passes");
	assert.equal(await turnEnd("Please run flow approve", [{}]), undefined, "a turn still calling tools is not the final answer");
});

test("a reply that stops inside its reasoning with no answer is resumed once while a flow is bound", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const session = (id: string) => ({ ...makeCtx(repo), sessionManager: { getSessionId: () => id, getBranch: () => [] as never[] } });
	const ctx = session("sess-hollow");
	type R = { entries?: { customType?: string; content?: string; display?: boolean }[]; continue?: boolean } | undefined;
	const turnEnd = (content: unknown[], c = ctx, outcome = "completed") => pi.handlers.turn_end[0]({ outcome, toolResults: [], entries: [], message: { role: "assistant", stopReason: "stop", content } } as never, c) as Promise<R>;
	const hollow = [{ type: "thinking", thinking: "Let me check if the working tree exists, though it might already be there" }];
	await pi.cmds.flow.handler("init", ctx);
	initPlaybook(repo);
	assert.equal(await turnEnd(hollow), undefined, "no flow bound: an unbound chat is left alone");
	await pi.cmds.flow.handler("start hollow", ctx);
	const first = await turnEnd(hollow);
	assert.equal(first?.continue, true, "the first hollow stop asks pi for one more request");
	assert.equal(first?.entries?.[0]?.customType, "dev-flow-resume");
	assert.equal(first?.entries?.[0]?.display, true, "the operator sees why the run went on");
	assert.match(first?.entries?.[0]?.content ?? "", /ended inside your reasoning/);
	const second = await turnEnd(hollow);
	assert.notEqual(second?.continue, true, "a second hollow stop in a row is not resumed: no loop");
	assert.match(second?.entries?.[0]?.content ?? "", /stopped resuming/);
	assert.equal(await turnEnd([{ type: "text", text: "Approve?" }]), undefined, "a real answer passes and clears the streak");
	assert.equal((await turnEnd(hollow))?.continue, true, "after a real answer, the next hollow stop is resumed again");
	await turnEnd(hollow);
	await pi.handlers.before_agent_start[0]({}, session("sess-hollow"));
	assert.equal((await turnEnd(hollow))?.continue, true, "a new prompt earns a fresh resume");
	assert.equal(await turnEnd(hollow, ctx, "aborted"), undefined, "an aborted run is the operator's stop");
});

test("a session inside a feature worktree is judged by the main checkout's flow truth", async () => {
	// A linked worktree's own .dev-flow/ holds only the tracked playbook; read from there, every guard
	// answered "no active flow" and sessions working in the worktree (stage workers) could not edit.
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "wtguard"]);
	mkdirSync(path.join(repo, ".dev-flow", "wtguard", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "wtguard", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "wtguard", "worktree");
	const session = (id: string) => ({ ...makeCtx(wt), sessionManager: { getSessionId: () => id, getBranch: () => [] } });
	const editInWt = (id: string) => pi.handlers.tool_call[0]({ toolName: "write", input: { path: path.join(wt, "src", "app.ts") } }, session(id)) as Promise<{ block?: boolean; reason?: string } | undefined>;
	assert.equal(await editInWt("wt-worker"), undefined, "a session in the worktree writes it at implement — owner attribution, not 'no active flow'");
	assert.ok(!existsSync(path.join(wt, ".dev-flow", "wtguard", "state.json")), "nothing was written into the worktree's own .dev-flow/");
	const checkout = await pi.handlers.tool_call[0]({ toolName: "bash", input: { command: "git checkout feat/wtguard", timeout: 60 } }, session("wt-worker")) as { block?: boolean; reason?: string } | undefined;
	assert.equal(checkout, undefined, "checking the feature branch out inside its own worktree is allowed");
});

test("a feature worktree stays on its own branch, and a bound feature ships only at release", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "shipord"]);
	mkdirSync(path.join(repo, ".dev-flow", "shipord", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "shipord", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "shipord", "worktree");
	const bash = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx) as Promise<{ block?: boolean; reason?: string } | undefined>;
	assert.match((await bash(`cd ${wt} && git checkout -q -b fix/side`))?.reason ?? "", /stays on its own branch/, "no side branch inside the feature worktree");
	assert.equal(await bash(`cd ${wt} && git checkout feat/shipord`), undefined, "its own branch is fine");
	assert.match((await bash("gh pr merge 3 --merge"))?.reason ?? "", /release work/, "the bound feature at implement cannot merge its PR");
	assert.match((await bash(`cd ${wt} && git tag v9.9.9`))?.reason ?? "", /tagging is release work/, "nor tag");
});

test("a feature worktree takes its own feature's commits only, and none once the release is recorded (gh#232)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "after");
	const wt = path.join(repo, ".dev-flow", "after", "worktree");
	const bash = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx) as Promise<{ block?: boolean; reason?: string } | undefined>;
	assert.equal(await bash(`cd ${wt} && git branch backup/pre-rebase`), undefined, "a ref only (a backup before a risky merge): the worktree stays on its branch");
	assert.match((await bash(`cd ${wt} && git switch -c redesign`))?.reason ?? "", /stays on its own branch/, "switching to a new side branch is still refused");
	assert.equal(await bash(`cd ${wt} && git branch --list`), undefined, "listing branches reads");
	assert.equal(await bash(`cd ${wt} && git commit -qm more`), undefined, "the feature's own commits pass");
	// the agent got off the branch somehow (a cut the guard could not see): what lands there is refused
	execFileSync("git", ["-C", wt, "switch", "-q", "-c", "redesign"]);
	assert.match((await bash(`cd ${wt} && git commit -qm redesign`))?.reason ?? "", /is after's worktree \(branch feat\/after\), but it is on redesign[\s\S]*git switch feat\/after/);
	assert.match((await bash(`cd ${wt} && git merge main`))?.reason ?? "", /but it is on redesign/, "a merge onto the side branch too");
	execFileSync("git", ["-C", wt, "switch", "-q", "feat/after"]);
	// release recorded: the worktree is closed to new work; the main checkout's release chores are not
	const f = path.join(repo, ".dev-flow", "after", "state.json");
	const st = JSON.parse(readFileSync(f, "utf8"));
	writeFileSync(f, JSON.stringify({ ...st, stage: "release", approvals: { ...st.approvals, verify: "x", "pre-release": "x", release: "x" } }, null, 2));
	assert.match((await bash(`cd ${wt} && git commit -qm follow-up`))?.reason ?? "", /after's release is recorded — its worktree takes no new commits[\s\S]*flow start <new-slug>/);
	assert.equal(await bash(`git commit -qm "release chore"`), undefined, "a release chore in the main checkout still passes at stage release");
});

test("a branch switch earlier in the chain is the branch a later merge lands on (gh#235)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	execFileSync("git", ["-C", repo, "branch", "team-test"]);
	await walkToImplement(flow, repo, "tt");
	const bash = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx) as Promise<{ block?: boolean; reason?: string } | undefined>;
	assert.equal(await bash("git checkout team-test && git merge --no-edit feat/tt"), undefined, "a merge into the test branch is not a merge into main");
	assert.equal(await bash("git switch team-test; git merge origin/main"), undefined);
	assert.match((await bash("git checkout team-test && git checkout main && git merge feat/tt"))?.reason ?? "", /merging into main requires stage "release"/, "the last switch decides");
	assert.match((await bash("git checkout main -- README.md && git merge feat/tt"))?.reason ?? "", /merging into main/, "a path restore moves no branch");
	assert.match((await bash("git checkout README.md && git merge feat/tt"))?.reason ?? "", /merging into main/, "nor does a bare path");
});

test("after finish, an unbound session levels a remote-only team-test with main (gh#332)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	// team-test exists only on origin, as after a fresh clone or a finish that removed the local branches
	execFileSync("git", ["-C", repo, "update-ref", "refs/remotes/origin/team-test", "HEAD"]);
	const bash = (command: string) => pi.handlers.tool_call[0]({ toolName: "bash", input: { command, timeout: 60 } }, ctx) as Promise<{ block?: boolean; reason?: string } | undefined>;
	assert.equal(await bash("git checkout team-test && git merge --no-edit main"), undefined, "git creates team-test from origin: the merge lands there");
	assert.equal(await bash("git checkout --track origin/team-test && git merge --no-edit main"), undefined);
	assert.match((await bash("git merge --no-edit team-test"))?.reason ?? "", /merging into main requires stage "release"[\s\S]*git push origin main:<branch>/, "on main it is still refused, with the way that is allowed");
});

test("the flow tool refuses a marshalled args array by its shape, and an unknown subcommand leads with the word (gh#238)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: unknown) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const blob = await flow(['["roadmap", "add", "x"]']);
	assert.ok(blob.isError);
	assert.match(blob.content[0].text, /^args must be an array of strings; this arrived as one string holding an array/);
	const junk = await flow(["frobnicate"]);
	assert.match(junk.content[0].text, /^unknown subcommand "frobnicate" — known: help, init, reflect, roadmap, doctor, guard, status, start/);
	assert.ok(junk.content[0].text.length < 600, "no full usage dump");
});

test("--ui is the agent's call: start takes it without --confirmed (it only adds the mockup gate)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const bare = await flow(["start", "uifeat", "--ui"]);
	assert.ok(!bare.isError, bare.content[0].text);
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "uifeat", "state.json"), "utf8")).ui, true);
	assert.match((await flow(["start", "fresh", "--no-ui"])).content[0].text, /--no-ui applies to an existing plan-stage feature/);
});

test("--ui can be switched on for the plan-stage feature this session drives, and only there", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const st = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "late", "state.json"), "utf8"));
	await flow(["init", "--write", TEST_MD]);
	assert.ok(!(await flow(["start", "late"])).isError);
	assert.equal(st().ui, false);
	const plain = await flow(["start", "late"]);
	assert.ok(plain.isError);
	assert.match(plain.content[0].text, /already exists — flow use late.*--ui from the session/, "a plain re-start names the way to add the mockup gate");
	const on = await flow(["start", "late", "--ui"]);
	assert.ok(!on.isError, on.content[0].text);
	assert.match(on.content[0].text, /ui flag set on existing feature late/);
	assert.equal(st().ui, true);
	assert.match((await flow(["start", "late", "--ui"])).content[0].text, /already has the ui flag on/);
	// turning it off is the operator's call
	const off = await flow(["start", "late", "--no-ui"]);
	assert.ok(off.isError && /--no-ui is operator-granted/.test(off.content[0].text), off.content[0].text);
	assert.equal(st().ui, true);
	// nor can an abort-and-restart shed it without the operator
	const ab = await flow(["abort", "late"]);
	assert.ok(ab.isError && /drops its ui flag/.test(ab.content[0].text), ab.content[0].text);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "late", "state.json")));
	assert.match((await flow(["start", "late", "--no-ui", "--confirmed"])).content[0].text, /ui flag cleared on late/);
	assert.equal(st().ui, false);
	assert.ok(!(await flow(["start", "late", "--ui"])).isError);
	// past plan the flag stays as it is
	writeFileSync(path.join(repo, ".dev-flow", "late", "state.json"), JSON.stringify({ ...st(), ui: false, stage: "implement" }));
	const late = await flow(["start", "late", "--ui"]);
	assert.ok(late.isError);
	assert.match(late.content[0].text, /at implement — the ui flag can be changed only at plan/);
	assert.equal(st().ui, false);
});

/** A scripted stand-in for the worker's pi session: each prompt runs the next scripted turn. */
function fakeWorker(turns: ((prompt: string) => string)[]) {
	const prompts: string[] = [];
	let last = "";
	const session = {
		prompts,
		names: [] as string[],
		// what the pi-web stamping writes (pi-web:subagent / -status / -result) — see the Agents-menu test
		entries: [] as { type: string; data: Record<string, unknown> }[],
		prompt: async (text: string) => { prompts.push(text); const t = turns.shift(); last = t ? t(text) : "(idle)"; },
		getLastAssistantText: () => last,
		subscribe: () => () => {},
		abort: async () => {},
		setSessionName(n: string) { this.names.push(n); },
		sessionManager: {
			getSessionFile: () => "/tmp/worker.jsonl",
			getSessionId: () => "fake-worker",
			appendCustomEntry(type: string, data: unknown) { session.entries.push({ type, data: data as Record<string, unknown> }); return "entry"; },
		},
	};
	return session;
}

test("flow_stage implement: the brief carries the facts, a prose-ending worker is nudged, the result reruns check", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "wrk"]);
	const stage = (params: Record<string, unknown>) => pi.tools.flow_stage.execute("id", params, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean; details?: { verdict?: string | null; commits?: number } }>;
	assert.match((await stage({ op: "implement", note: "x" })).content[0].text, /runs at implement — the feature is at plan/, "no worker while the plan is open");
	mkdirSync(path.join(repo, ".dev-flow", "wrk", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "wrk", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "wrk", "worktree");
	const worker = fakeWorker([
		() => "Now let me write the module.", // the audit-hardening failure: a turn that ends in prose
		() => {
			writeFileSync(path.join(wt, "mod.txt"), "x\n");
			execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "add", "mod.txt"]);
			execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "add the module"]);
			return "All done.\n\nREPORT\n- done: module\n- risks: none";
		},
	]);
	const orig = stageWorkerSpawn.run;
	let spawned: { work: string; tools: string[] } | undefined;
	stageWorkerSpawn.run = async (o) => { spawned = o; return worker as never; };
	try {
		const r = await stage({ op: "implement", note: "build the module", label: "module" });
		assert.ok(!r.isError, r.content[0].text);
		assert.equal(spawned?.work, wt, "the worker runs in the feature worktree");
		assert.deepEqual(spawned?.tools, ["read", "bash", "edit", "write"]);
		const brief = worker.prompts[0];
		assert.ok(brief.includes(path.join(repo, ".dev-flow", "wrk", "plan", "plan.md")), "the absolute plan path in the main checkout is in the brief");
		assert.match(brief, /build the module/, "the note is the task");
		assert.match(brief, /node --version/, "the project checks are in the brief");
		assert.equal(worker.prompts.length, 2, "one nudge after the prose-ending turn");
		const text = r.content[0].text;
		assert.match(text, /worker reported/);
		assert.match(text, /add the module/, "the new commits are listed");
		assert.match(text, /flow check after the worker: .*PASS/, "check reran");
		assert.match(worker.names.at(-1) ?? "", /^✓ 🔨 wrk module/);
	} finally {
		stageWorkerSpawn.run = orig;
	}
});

test("flow_stage review: advisory verdict, read-only toolset; the only state it writes is the review record (gh#233)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "rev"]);
	mkdirSync(path.join(repo, ".dev-flow", "rev", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "rev", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const stateFile = path.join(repo, ".dev-flow", "rev", "state.json");
	const before = readFileSync(stateFile, "utf8");
	const worker = fakeWorker([() => "Checked.\n\n**REPORT**\nverdict: FAIL\n- src/a.ts:3 off by one (proved with a probe)"]);
	const orig = stageWorkerSpawn.run;
	let tools: string[] = [];
	stageWorkerSpawn.run = async (o) => { tools = o.tools; return worker as never; };
	try {
		const r = await pi.tools.flow_stage.execute("id", { op: "review", note: "check it" }, undefined, undefined, ctx) as { content: [{ text: string }]; details?: { verdict?: string } };
		assert.equal(r.details?.verdict, "FAIL");
		assert.match(r.content[0].text, /off by one/);
		assert.match(r.content[0].text, /Review recorded for flow release; the verdict itself is advisory/);
		assert.deepEqual(tools, ["read", "bash"], "a reviewer gets no edit tools");
		assert.match(worker.prompts[0], /Check, don't fix/);
		const { review, ...after } = JSON.parse(readFileSync(stateFile, "utf8"));
		assert.deepEqual(after, JSON.parse(before), "the review record is the only state a review writes");
		assert.equal(review.by, "worker");
		assert.equal(review.verdict, "FAIL", "a FAIL verdict is still a review that ran — the verdict stays advisory");
		assert.match(review.head, /^[0-9a-f]{40}$/);
	} finally {
		stageWorkerSpawn.run = orig;
	}
});

test("flow_stage: a worker whose model errors is reported as a dead model, not nudged as a stall (gh#173)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "dead"]);
	mkdirSync(path.join(repo, ".dev-flow", "dead", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "dead", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const base = fakeWorker([]);
	// what pi leaves behind after its own auto-retry gave up: error turns, no text, no tool calls
	const messages: unknown[] = [{ role: "assistant", stopReason: "toolUse" }];
	const worker = { ...base, messages, prompt: async (t: string) => { base.prompts.push(t); messages.push({ role: "user" }, { role: "assistant", stopReason: "error", errorMessage: "terminated" }, { role: "assistant", stopReason: "error", errorMessage: "Request timed out." }); }, getLastAssistantText: () => "" };
	const orig = stageWorkerSpawn.run;
	stageWorkerSpawn.run = async () => worker as never;
	try {
		const r = (await pi.tools.flow_stage.execute("id", { op: "review", note: "check it" }, undefined, undefined, ctx)) as { content: [{ text: string }]; details?: { outcome?: string } };
		const out = r.content[0].text;
		assert.equal(base.prompts.length, 1, "no nudge is spent on a dead model");
		assert.match(out, /model failed: stopReason=error "Request timed out\." \(2 consecutive error turn\(s\)\) — not a stall, nudges skipped/);
		assert.match(out, /not stalled: no review happened\. Take it inline/);
		assert.ok(!/ended without REPORT/.test(out), "a dead model never reads as a prose stall");
		const result = base.entries.find((e) => e.type === "pi-web:subagent-result");
		if (result) assert.equal(result.data.status, "failed");
	} finally {
		stageWorkerSpawn.run = orig;
	}
});

test("flow_stage reflect: reads the driver and worker transcripts, renders fold/drop rows, records the run", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const sdir = mkdtempSync(path.join(tmpdir(), "sessions-"));
	const driver = path.join(sdir, "driver.jsonl");
	writeFileSync(driver, '{"type":"session","version":3,"id":"d","cwd":"/x"}\n{"type":"message"}\n');
	writeFileSync(path.join(sdir, "w1.jsonl"), `{"type":"session","version":3,"id":"w1","parentSession":${JSON.stringify(driver)}}\n`);
	writeFileSync(path.join(sdir, "stranger.jsonl"), '{"type":"session","version":3,"id":"s","parentSession":"/elsewhere.jsonl"}\n');
	writeFileSync(path.join(sdir, "junk.jsonl"), "not json\n");
	const ctx = { ...makeCtx(repo), sessionManager: { getSessionId: () => "driver-sid", getSessionFile: () => driver, getSessionDir: () => sdir } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "rfl"]);
	await flow(["reflect", "--playbook", "the", "seed", "note", "is", "stale"]);
	const stateFile = path.join(repo, ".dev-flow", "rfl", "state.json");
	assert.equal(JSON.parse(readFileSync(stateFile, "utf8")).reflectedAt, undefined);
	const worker = fakeWorker([
		() => "Read both.\n\nREPORT\nF1 | fold | docs | test command drifted | dup: none | why: hit twice | evidence: driver.jsonl:2\nF2 | fold | plugin | guard refused a scratch write | dup: none | why: real friction\nO1 | recurred | the seed note bit again",
	]);
	const orig = stageWorkerSpawn.run;
	const origIssues = reflectSeams.upstreamIssues;
	reflectSeams.upstreamIssues = async () => [{ number: 142, title: "worker cap cuts mid-stage", state: "CLOSED" }];
	let spawned: { work: string; tools: string[]; subagent?: { profile: string } } | undefined;
	stageWorkerSpawn.run = async (o) => { spawned = o; return worker as never; };
	try {
		const r = (await pi.tools.flow_stage.execute("id", { op: "reflect", note: "the operator disliked the double prompt" }, undefined, undefined, ctx)) as { content: [{ text: string }]; isError?: boolean; details?: { findings?: number } };
		assert.ok(!r.isError, r.content[0].text);
		assert.equal(spawned?.work, repo, "the reflection runs in the main checkout, not a worktree");
		assert.deepEqual(spawned?.tools, ["read", "bash"], "read-only");
		assert.equal(spawned?.subagent?.profile, "flow-reflect");
		const brief = worker.prompts[0];
		assert.match(brief, new RegExp(`Driver session transcript \\(read it in full\\): ${driver.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`));
		assert.match(brief, /w1\.jsonl/, "a worker transcript (parentSession = driver) is handed over");
		assert.ok(!brief.includes("stranger.jsonl"), "another session's worker is not");
		assert.match(brief, /1\. \[playbook\] the seed note is stale/);
		assert.match(brief, /Operator context: the operator disliked the double prompt/);
		const digest = path.join(repo, ".dev-flow", "rfl", "tmp", "reflect", "driver.digest.txt");
		assert.ok(existsSync(digest), "the driver's digest is built in the feature scratch dir");
		assert.ok(existsSync(path.join(repo, ".dev-flow", "rfl", "tmp", "reflect", "w1.digest.txt")), "and each worker's");
		assert.ok(brief.includes(digest), "the brief points at the digest");
		assert.match(brief, /gh#142 \[closed\] worker cap cuts mid-stage/, "upstream issues are prefetched into the brief");
		assert.match(brief, /Budget: 20 min/);
		const out = r.content[0].text;
		assert.match(out, /fold — playbook \(a docs flow\):\n  1\. test command drifted/, "the operator's short list names each finding");
		assert.match(out, /1\. \[fold\] docs: test command drifted\n↪\s+→ docs flow/);
		assert.match(out, /2\. \[fold\] plugin: guard refused a scratch write\n↪\s+→ upstream GitHub issue/);
		assert.match(out, /r1 recurred — the seed note bit again → recommend fixing it now/);
		assert.match(out, /show the operator the fold\/drop list above as it stands/);
		assert.match(out, /⚑ fix the open reflections now\? \(1 recurred this session\)/);
		assert.equal(r.details?.findings, 2);
		assert.ok(JSON.parse(readFileSync(stateFile, "utf8")).reflectedAt, "the run is recorded for finish");
		assert.ok(!readFileSync(path.join(repo, ".dev-flow", "reflections.md"), "utf8").includes("test command drifted"), "the worker's findings are not written — the operator decides");
	} finally {
		stageWorkerSpawn.run = orig;
		reflectSeams.upstreamIssues = origIssues;
	}
});

test("flow_stage: steered before the budget, and a worker cut at it is asked once for its REPORT — findings survive the cut", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "cut"]);
	const prompts: string[] = [];
	const steers: string[] = [];
	let last = "";
	let release: (() => void) | undefined;
	const worker = {
		...fakeWorker([]),
		prompts,
		// the first turn runs until it is aborted — the 20-minute reflection that was composing its REPORT
		prompt: async (t: string) => {
			prompts.push(t);
			if (prompts.length === 1) { await new Promise<void>((r) => { release = r; }); last = "Now composing the findings…"; }
			else last = "REPORT\nF1 | fold | docs | the seed command drifted | dup: none | why: hit twice";
		},
		getLastAssistantText: () => last,
		steer: async (t: string) => { steers.push(t); },
		abort: async () => { release?.(); },
	};
	const orig = stageWorkerSpawn.run;
	const origIssues = reflectSeams.upstreamIssues;
	reflectSeams.upstreamIssues = async () => null;
	stageWorkerSpawn.run = async () => worker as never;
	Object.assign(workerTiming, { softMs: 20, hardMs: 80, graceMs: 2000 });
	try {
		const r = (await pi.tools.flow_stage.execute("id", { op: "reflect", note: "" }, undefined, undefined, ctx)) as { content: [{ text: string }]; isError?: boolean };
		const out = r.content[0].text;
		assert.equal(steers.length, 1, "steered once before the cut");
		assert.match(steers[0], /Time check: about 8 min of your 20-min budget are left/, "a read-only worker is steered at 60%");
		assert.equal(prompts.length, 2, "no nudges after the cut — one salvage prompt");
		assert.match(prompts[1], /Do not call any more tools/);
		assert.match(out, /interrupted at the 20-min budget \(steered to wrap up at 60%\) — REPORT salvaged after the cut, treat it as partial/);
		assert.match(out, /1\. \[fold\] docs: the seed command drifted/, "the salvaged rows are rendered");
		assert.ok(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "cut", "state.json"), "utf8")).reflectedAt, "a salvaged reflection still counts for finish");
	} finally {
		stageWorkerSpawn.run = orig;
		reflectSeams.upstreamIssues = origIssues;
		delete workerTiming.softMs; delete workerTiming.hardMs; delete workerTiming.graceMs;
	}
});

test("flow_stage salvage: the queued steer is dropped and thinking lowered; when the salvage says nothing, rows already written survive (gh#252)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "lost"]);
	const calls: string[] = [];
	let release: (() => void) | undefined;
	let prompts = 0;
	const messages: unknown[] = [];
	const worker = {
		...fakeWorker([]),
		// the first turn drafts two rows, then thinks until the cut; the salvage turn is cut while thinking too
		prompt: async (t: string) => {
			prompts++;
			if (prompts === 1) {
				messages.push({ role: "assistant", content: [{ type: "text", text: "Draft so far:\nF1 | fold | code | the seed script skips admins | dup: none | why: real bug\nF2 | drop | docs | a typo | why: no cost" }] });
				messages.push({ role: "assistant", content: [{ type: "thinking", thinking: "F3 | fold | docs | mused, never written" }] });
				await new Promise<void>((r) => { release = r; });
			} else calls.push(`prompt:${/Do not call any more tools/.test(t) ? "salvage" : t}`);
		},
		messages,
		getLastAssistantText: () => "",
		steer: async () => { calls.push("steer"); },
		clearQueue: () => { calls.push("clearQueue"); return { steering: [], followUp: [] }; },
		setThinkingLevel: (l: string) => { calls.push(`thinking:${l}`); },
		abort: async () => { release?.(); },
	};
	const orig = stageWorkerSpawn.run;
	const origIssues = reflectSeams.upstreamIssues;
	reflectSeams.upstreamIssues = async () => null;
	stageWorkerSpawn.run = async () => worker as never;
	Object.assign(workerTiming, { softMs: 20, hardMs: 80, graceMs: 2000 });
	try {
		const r = (await pi.tools.flow_stage.execute("id", { op: "reflect", note: "" }, undefined, undefined, ctx)) as { content: [{ text: string }]; isError?: boolean };
		const out = r.content[0].text;
		assert.deepEqual(calls, ["steer", "clearQueue", "thinking:minimal", "prompt:salvage"], "the stale steer is dropped and thinking lowered before the salvage prompt");
		assert.match(out, /the salvage prompt got no REPORT; the finding rows it had already written are shown, treat them as partial/);
		assert.match(out, /fold — code \(a patch flow\):\n  1\. the seed script skips admins/, "the drafted rows reach the fold\/drop list");
		assert.ok(!/mused, never written/.test(out), "thinking is not a finding");
		assert.ok(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "lost", "state.json"), "utf8")).reflectedAt, "a recovered reflection counts for finish");
	} finally {
		stageWorkerSpawn.run = orig;
		reflectSeams.upstreamIssues = origIssues;
		delete workerTiming.softMs; delete workerTiming.hardMs; delete workerTiming.graceMs;
	}
});

test("reflection nudges: no mid-flow nag in bound context; between flows the fix suggestion names the route", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	writeFileSync(path.join(repo, ".dev-flow", "reflections.md"), "# dev-flow reflections\n\n## code\n\n- [ ] seed skips admins — s 2099-01-01\n");
	// a fresh ctx per run: the context line is emitted once per run object
	const unbound = ((await pi.handlers.before_agent_start[0]({}, { ...ctx })) as { message: { content: string } }).message.content;
	assert.match(unbound, /1 reflection\(s\) open — ⚑ fix the open reflections now\? \(between flows\) — 1 code item\(s\) → patch flow/);
	await flow(["start", "mid"]);
	const bound = ((await pi.handlers.before_agent_start[0]({}, { ...ctx })) as { message: { content: string } }).message.content;
	assert.match(bound, /bound to: mid/, "fixture: the bound context was emitted");
	assert.ok(!/reflection\(s\) open/.test(bound), "a feature in progress is not diverted into old reflections");
});

test("flow_stage workers stamp pi-web subagent entries — visible in the Agents menu", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { ...makeCtx(repo), sessionManager: { getSessionId: () => "driver-sid", getSessionFile: () => "/tmp/driver.jsonl", getSessionDir: () => repo } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "ags"]);
	mkdirSync(path.join(repo, ".dev-flow", "ags", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ags", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const stage = (params: Record<string, unknown>, signal?: AbortSignal) => pi.tools.flow_stage.execute("id", params, signal, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const orig = stageWorkerSpawn.run;
	try {
		// completed: the meta rides to the seam (it must land as the file's first data entry),
		// the run stamps running before the prompt and the result entry after the REPORT
		const impl = fakeWorker([() => "All done.\n\nREPORT\n- done: menu\n- risks: none"]);
		let sub: Record<string, unknown> | undefined;
		stageWorkerSpawn.run = async (o) => { sub = o.subagent as unknown as Record<string, unknown>; return impl as never; };
		assert.ok(!(await stage({ op: "implement", note: "stamp me", label: "menu" })).isError);
		assert.equal(sub?.parentId, "driver-sid", "the Agents menu links the worker to the driver session");
		assert.equal(sub?.parentFile, "/tmp/driver.jsonl");
		assert.equal(sub?.toolCallId, "id");
		assert.equal(sub?.profile, "flow-implement");
		assert.match(String(sub?.description), /^🔨 ags menu$/);
		assert.match(String(sub?.task), /stamp me/, "the brief is the task the menu row carries");
		assert.deepEqual(impl.entries.map((e) => e.type), ["pi-web:subagent-status", "pi-web:subagent-result"]);
		assert.equal(impl.entries[0].data.status, "running");
		const done = impl.entries[1].data;
		assert.equal(done.status, "completed");
		assert.match(String(done.result), /done: menu/);
		assert.equal(typeof done.completedAt, "string");
		// failed: a crash stamps failed with the error, under the review profile — and a worker
		// whose session cannot take custom entries must still finish cleanly (guard, not crash)
		const bad = fakeWorker([() => { throw new Error("worker exploded"); }]);
		(bad.sessionManager as Record<string, unknown>).appendCustomEntry = undefined;
		stageWorkerSpawn.run = async () => bad as never;
		assert.ok(!(await stage({ op: "review", note: "break" })).isError, "a crashed worker is a result, not a tool crash");
		assert.equal(bad.entries.length, 0, "a stamp target without appendCustomEntry is skipped, not thrown through");
		const crash = fakeWorker([() => { throw new Error("worker exploded"); }]);
		stageWorkerSpawn.run = async (o) => { sub = o.subagent as unknown as Record<string, unknown>; return crash as never; };
		await stage({ op: "review", note: "break" });
		assert.equal(sub?.profile, "flow-review");
		assert.deepEqual(crash.entries.map((e) => e.type), ["pi-web:subagent-status", "pi-web:subagent-result"]);
		assert.equal(crash.entries.at(-1)?.data.status, "failed");
		assert.equal(crash.entries.at(-1)?.data.error, "worker exploded");
		// a run that never delivers a REPORT is a failure too — the menu row must not read ✓
		const prose = fakeWorker([() => "Now let me write the module.", () => "Still writing."]);
		stageWorkerSpawn.run = async () => prose as never;
		await stage({ op: "review", note: "prose only" });
		assert.equal(prose.entries.at(-1)?.data.status, "failed");
		assert.match(String(prose.entries.at(-1)?.data.error), /without REPORT/);
		// aborted: the operator stopping the tool call ends the run aborted, not completed
		const ac = new AbortController();
		const stop = fakeWorker([(p) => { ac.abort(); return "Stopped.\n\nREPORT\n- done: half"; }]);
		stageWorkerSpawn.run = async () => stop as never;
		await stage({ op: "review", note: "stop me" }, ac.signal);
		assert.equal(stop.entries.at(-1)?.data.status, "aborted");
		// an unbacked driver (ctx without a sessionManager) stamps nothing and still runs — the
		// other flow_stage tests walk exactly that ctx and only now notice the recorder stays empty
		const plain = fakeWorker([() => "Done.\n\nREPORT\n- done: plain"]);
		stageWorkerSpawn.run = async () => plain as never;
		const plainCtx = { ...makeCtx(repo), sessionManager: { getSessionId: () => "driver-sid", getSessionFile: () => { throw new Error("unbacked"); }, getSessionDir: () => { throw new Error("unbacked"); } } };
		const pr = await pi.tools.flow_stage.execute("id", { op: "review", note: "no lineage" }, undefined, undefined, plainCtx) as { isError?: boolean };
		assert.ok(!pr.isError);
		assert.equal(plain.entries.length, 0, "without driver lineage nothing is stamped");
	} finally {
		stageWorkerSpawn.run = orig;
	}
});

test("worker names read <glyph> <slug> <what> — a label repeating the slug is cut, no label names the op", () => {
	const n = testSeams.piweb.workerName;
	assert.equal(n("🔍", "flow-list-widget", "review", "flow-list-widget review"), "🔍 flow-list-widget review", "the live duplicate");
	assert.equal(n("🔍", "flow-list-widget", "review", "flow-list-widget · flow-list-widget review"), "🔍 flow-list-widget review");
	assert.equal(n("🔨", "wrk", "implement", "D4 parser"), "🔨 wrk D4 parser");
	assert.equal(n("🔨", "wrk", "implement", undefined), "🔨 wrk implement");
	assert.equal(n("🔨", "wrk", "implement", " WRK \n"), "🔨 wrk implement", "only the slug: the op names it");
	assert.equal(n("🔨", "a.b", "implement", "axb fix"), "🔨 a.b axb fix", "the slug is matched literally, not as a regex");
});

test("a pi-web worker holds a live run-map slot while it runs — the Agents row reads running, not interrupted", async () => {
	const g = globalThis as { __piSubagentRuns?: Map<string, { run: { status: string; parentSessionId: string; description: string } }> };
	const pi = makePi();
	const repo = makeRepo();
	const ctx = { ...makeCtx(repo), sessionManager: { getSessionId: () => "driver-sid", getSessionFile: () => "/tmp/driver.jsonl", getSessionDir: () => repo } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "live"]);
	mkdirSync(path.join(repo, ".dev-flow", "live", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "live", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const stage = (params: Record<string, unknown>) => pi.tools.flow_stage.execute("id", params, undefined, undefined, ctx) as Promise<{ isError?: boolean }>;
	const orig = stageWorkerSpawn.run;
	try {
		// no pi-web: nothing is created
		delete g.__piSubagentRuns;
		stageWorkerSpawn.run = async () => fakeWorker([() => "Done.\n\nREPORT\n- done: x"]) as never;
		await stage({ op: "review", note: "plain pi" });
		assert.equal(g.__piSubagentRuns, undefined, "plain pi never gets pi-web's global");
		// pi-web: running during the run, gone after, for every outcome
		g.__piSubagentRuns = new Map();
		const seen: string[] = [];
		const peek = () => { const s = g.__piSubagentRuns!.get("fake-worker"); seen.push(s ? `${s.run.status}:${s.run.parentSessionId}:${s.run.description}` : "absent"); };
		for (const turn of [
			() => { peek(); return "Done.\n\nREPORT\n- done: x"; },
			() => { peek(); throw new Error("boom"); },
		]) {
			stageWorkerSpawn.run = async () => fakeWorker([turn]) as never;
			assert.ok(!(await stage({ op: "review", note: "live", label: "live check" })).isError);
			assert.equal(g.__piSubagentRuns!.has("fake-worker"), false, "the slot is dropped once the result is stamped");
		}
		assert.deepEqual(seen, ["running:driver-sid:🔍 live check", "running:driver-sid:🔍 live check"]);
		// a newer run that took the slot is not dropped by the older run's release
		const claim = { getSessionId: () => "s1", getSessionFile: () => "/tmp/s1.jsonl" };
		const meta = { parentId: "p", parentFile: "/tmp/p.jsonl", toolCallId: "tc", profile: "flow-review", description: "d", task: "t" };
		const release = testSeams.piweb.liveClaim(claim, meta);
		const newer = { run: { status: "running", parentSessionId: "p", description: "newer" } };
		g.__piSubagentRuns.set("s1", newer);
		release("completed");
		release("completed");
		assert.equal(g.__piSubagentRuns.get("s1"), newer);
	} finally {
		stageWorkerSpawn.run = orig;
		delete g.__piSubagentRuns;
	}
});

test("the pi-web meta is the session file's first data entry — placement is the classification contract", () => {
	// pi-web's scanner (lib/session-reader.ts) reads header + ONE line looking for pi-web:subagent;
	// anything else in slot one and it classifies the child as a fork. The real spawn stamps the meta
	// between SessionManager.create and createAgentSession; this reproduces that append order against
	// the real file — the deferred first flush must not reorder anything.
	const dir = mkdtempSync(path.join(tmpdir(), "piweb-stamp-"));
	try {
		const sm = SessionManager.create(dir, dir);
		testSeams.piweb.stamp(sm, "pi-web:subagent", testSeams.piweb.meta({ parentId: "p", parentFile: "/tmp/p.jsonl", toolCallId: "tc", profile: "flow-implement", description: "🔨 x", task: "t" }));
		// everything a real spawn appends after the stamp — model_change, naming, the first prompt
		sm.appendModelChange("test", "test-model");
		sm.appendSessionInfo("🔨 x");
		sm.appendMessage({ role: "user", content: [{ type: "text", text: "go" }], timestamp: Date.now() } as never);
		const lines = readFileSync(sm.getSessionFile()!, "utf8").trimEnd().split("\n");
		const first = JSON.parse(lines[1]!) as { type?: string; customType?: string; data?: Record<string, unknown> };
		assert.equal(first?.type, "custom");
		assert.equal(first?.customType, "pi-web:subagent", "slot one of the FILE — the scanner never reads past it for classification");
		assert.equal(first?.data?.version, 1);
		assert.equal(first?.data?.parentSessionId, "p", "hard-validated by pi-web's reader: a string id");
		assert.equal(first?.data?.parentSessionPath, "/tmp/p.jsonl", "hard-validated by pi-web's reader: a string path");
		assert.ok(!("resourceSnapshot" in (first?.data ?? {})), "no resourceSnapshot: it pins the tool set on reopen, which flow never asks for");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("release.preflight runs at flow release and a failure refuses the gate before anything ships", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\npreflight = test -f ship-ok || (echo stub build failed; exit 3)\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "pf"]);
	mkdirSync(path.join(repo, ".dev-flow", "pf", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "pf", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	commitWt(repo, "pf");
	await flow(["check"]);
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/);
	const wt = path.join(repo, ".dev-flow", "pf", "worktree");
	const refused = await flow(["release", "--confirmed"]);
	assert.ok(refused.isError);
	assert.match(refused.content[0].text, /release\.preflight failed[\s\S]*stub build failed/, "the failing build output is shown");
	writeFileSync(path.join(wt, "ship-ok"), "");
	execFileSync("git", ["-C", wt, "add", "-A"]);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "fix the build"]);
	execFileSync("git", ["-C", repo, "merge", "-q", "--ff", "feat/pf"]);
	assert.ok(!(await flow(["check"])).isError);
	assert.match((await flow(["release", "--confirmed"])).content[0].text, /release approved/, "a passing preflight lets the gate through");
});

test("a refused checkpoint persists nothing the operator did not answer: approve --yolo, release --no-version", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo); // headless: every unanswered checkpoint is a NEEDS-OPERATOR refusal
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "ask"]);
	mkdirSync(path.join(repo, ".dev-flow", "ask", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "ask", "plan", "plan.md"), MIN_PLAN);
	const st = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "ask", "state.json"), "utf8")) as { yolo?: boolean; noVersion?: boolean; pendingAsk?: string };
	const yo = await flow(["approve", "--yolo"]);
	assert.ok(yo.isError && /NEEDS-OPERATOR Approve\?/.test(yo.content[0].text));
	assert.equal(st().yolo, undefined, "an unanswered --yolo must not pre-confirm later gates");
	assert.equal(st().pendingAsk, "Approve?");
	await flow(["approve", "--confirmed"]);
	commitWt(repo, "ask");
	await flow(["check"]);
	await flow(["verify", "--confirmed"]);
	const nv = await flow(["release", "--no-version"]);
	assert.ok(nv.isError, nv.content[0].text);
	assert.equal(st().noVersion, undefined, "an unanswered --no-version must not change how release-done publishes");
});

test("a session opened inside a feature worktree drives the main checkout's flow", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (c: unknown, args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, c) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(ctx, ["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(ctx, ["start", "inwt"]);
	mkdirSync(path.join(repo, ".dev-flow", "inwt", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "inwt", "plan", "plan.md"), MIN_PLAN);
	await flow(ctx, ["approve", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "inwt", "worktree");
	const inWt = { ...makeCtx(wt), sessionManager: { getSessionId: () => "wt-session", getBranch: () => [] } };
	assert.match((await flow(inWt, ["status"])).content[0].text, /inwt: stage=implement/, "the worktree session sees the main checkout's features");
	assert.match((await flow(inWt, ["use", "inwt"])).content[0].text, /now bound to inwt/);
	const claim = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "inwt", "claim.json"), "utf8")) as { key: string };
	assert.equal(claim.key, "sid:wt-session", "the claim lands in the main checkout");
	assert.ok(!existsSync(path.join(wt, ".dev-flow", "inwt")), "nothing is written into the worktree's own .dev-flow/");
});

test("flow health runs a flow-check health block, retried within healthWait", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	// passes on the second attempt: the first call leaves a marker behind
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\nhealthWait = 10\n```\n\n```flow-check health\ntest -f probed || (touch probed; exit 1)\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "hp"]);
	mkdirSync(path.join(repo, ".dev-flow", "hp", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "hp", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	const h = await flow(["health"]);
	assert.match(h.content[0].text, /health: PASS \(.*, 2 attempts\)/, h.content[0].text);
	rmSync(path.join(repo, ".dev-flow", "hp", "worktree", "probed"));
	const c = await flow(["check"]);
	assert.match(c.content[0].text, /health: PASS \(.*, 2 attempts\)/, "flow check retries health the same way");
});

test("aborting a plan-stage feature with a written plan needs the operator's word", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	await flow(["start", "drafted"]);
	writeFileSync(path.join(repo, ".dev-flow", "drafted", "plan", "plan.md"), MIN_PLAN);
	const refused = await flow(["abort", "drafted"]);
	assert.ok(refused.isError && /NEEDS-OPERATOR Drop plan\?/.test(refused.content[0].text), refused.content[0].text);
	assert.ok(existsSync(path.join(repo, ".dev-flow", "drafted", "plan", "plan.md")), "the plan survives a refused abort");
	assert.match((await flow(["status"])).content[0].text, /→ \*\*drafted\*\* \(this session\)/, "the session stays bound");
	assert.match((await flow(["abort", "drafted", "--confirmed"])).content[0].text, /feature removed/);
});

test("a bound feature's processes get TMPDIR in .dev-flow/<slug>/tmp/ — finish-scoped scratch, not the OS temp dir", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const bash = async (command: string) => {
		const input = { command, timeout: 60 };
		const res = await pi.handlers.tool_call[0]({ toolName: "bash", input }, ctx);
		return { res, command: input.command };
	};
	const probe = `node -e "require('fs').writeFileSync(require('path').join(require('os').tmpdir(),'probe'),'')"`;
	await flow(["init", "--write", `# dev-flow\n\n## implement\n\n\`\`\`flow\ntest = ${probe}\n\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = any\n\`\`\`\n`]);
	assert.equal((await bash("ls")).command, "ls", "an unbound session keeps the OS temp dir");
	await flow(["start", "scratch"]);
	const tmp = path.join(repo, ".dev-flow", "scratch", "tmp");
	const ok = await bash("ls");
	assert.equal(ok.res, undefined);
	assert.equal(ok.command, `export TMPDIR='${tmp}' GIT_CEILING_DIRECTORIES='${tmp}'\${GIT_CEILING_DIRECTORIES:+:\$GIT_CEILING_DIRECTORIES}\nls`, "an allowed call runs with the feature's scratch dir");
	assert.ok(existsSync(tmp), "and the dir exists before the command runs");
	const blocked = await bash("echo x > .dev-flow/scratch/state.json");
	assert.ok(blocked.res?.block, "a refused call is still refused");
	assert.equal(blocked.command, "echo x > .dev-flow/scratch/state.json", "and never prefixed");
	mkdirSync(path.join(repo, ".dev-flow", "scratch", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "scratch", "plan", "plan.md"), MIN_PLAN);
	await flow(["approve", "--confirmed"]);
	rmSync(tmp, { recursive: true, force: true });
	const t = await flow(["test"]);
	assert.match(t.content[0].text, /test: PASS/);
	assert.ok(existsSync(path.join(tmp, "probe")), "flow test runs the suite with the same TMPDIR — its fixtures land in the feature dir");
	await flow(["abort"]);
	assert.ok(!existsSync(tmp), "abort unbinds and drops the scratch with the binding");
});

/** A main-checkout commit, past the pre-commit hook the tests' own init installed. */
function commitMain(repo: string, file: string, text: string, msg: string) {
	writeFileSync(path.join(repo, file), text);
	execFileSync("git", ["-C", repo, "add", file]);
	execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", msg], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
}

/** One flow walked to implement with a committed change in its worktree. */
async function walkToImplement(flow: (a: string[]) => Promise<{ content: [{ text: string }]; isError?: boolean }>, repo: string, slug: string, file = "work.txt", text = `${slug}\n`, call: string[] = []) {
	await flow(["start", slug]);
	mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
	const approved = await flow(["approve", "--confirmed", ...call]);
	assert.ok(!approved.isError, approved.content[0].text);
	await flow(["check"]);
	mkdirSync(path.dirname(path.join(repo, ".dev-flow", slug, "worktree", file)), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", slug, "worktree", file), text);
	commitWt(repo, slug);
}

test("Verified? is the release word: docs/test-only commits after it ride under it, a code change asks Release?, until-release holds back only a yolo", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	// yolo = until-release is in the playbook: it holds back a standing yolo, never a Verified? the operator gave
	await flow(["init", "--write", TEST_MD.replace("merge = merge\n", "merge = merge\nyolo = until-release\n")]);
	trackPlaybook(repo);
	const after = async (slug: string, files: Record<string, string>) => {
		await walkToImplement(flow, repo, slug);
		assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/);
		const wt = path.join(repo, ".dev-flow", slug, "worktree");
		for (const [f, body] of Object.entries(files)) {
			mkdirSync(path.dirname(path.join(wt, f)), { recursive: true });
			writeFileSync(path.join(wt, f), body);
		}
		commitWt(repo, slug, "after verify");
		return flow(["release"]);
	};
	const docs = await after("quiet", { "docs/guide.md": "# guide\n", "test/a.test.ts": "// t\n", "README.md": "# r\n" });
	assert.ok(!docs.isError, docs.content[0].text);
	assert.match(docs.content[0].text, /release approved \(auto-answered[\s\S]*?only release prep, docs or tests landed since Verified\?\)/, docs.content[0].text);
	assert.match(docs.content[0].text, /1 docs\/test-only commit\(s\) after Verified\? \([0-9a-f]{7}\) ride under it/);
	await flow(["release-done"]);
	await flow(["finish", "--confirmed"]);
	const code = await after("loud", { "src/app.ts": "export {};\n" });
	assert.ok(code.isError && /NEEDS-OPERATOR Release\? — ready to publish \(asked: commits beyond release prep landed after Verified\?\)/.test(code.content[0].text), code.content[0].text);
	assert.match(code.content[0].text, /ask ONE question, not both: if these commits change behaviour, run flow verify now and ask Verified\?[\s\S]*Release\? then answers itself/, "gh#288: a re-verify after a Release? answer spent it");
});

test("a hand rebase after Verified? replays the verified commits under new ids: same patch rides under the word, changed content asks (gh#298)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	const id = ["-c", "user.email=t@t", "-c", "user.name=t"];
	const rebased = async (slug: string, amend: boolean) => {
		await walkToImplement(flow, repo, slug, `${slug}.ts`, "export const a = 1;\n");
		assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/);
		commitMain(repo, `${slug}-base.md`, "# base\n", `base moves under ${slug}`);
		const wt = path.join(repo, ".dev-flow", slug, "worktree");
		execFileSync("git", ["-C", wt, ...id, "rebase", "-q", "main"]);
		if (amend) {
			writeFileSync(path.join(wt, `${slug}.ts`), "export const a = 2;\n");
			execFileSync("git", ["-C", wt, ...id, "commit", "-qa", "--amend", "--no-edit"]);
		}
		await flow(["check"]);
		return flow(["release"]);
	};
	const same = await rebased("rsame", false);
	assert.ok(!same.isError, same.content[0].text);
	assert.match(same.content[0].text, /release approved \(auto-answered/);
	assert.match(same.content[0].text, /1 commit\(s\) a rebase replayed with the patch the operator verified ride under it/);
	await flow(["release-done"]);
	await flow(["finish", "--confirmed"]);
	const moved = await rebased("rmoved", true);
	assert.ok(moved.isError && /NEEDS-OPERATOR Release\? — ready to publish \(asked: commits beyond release prep landed after Verified\?\)/.test(moved.content[0].text), moved.content[0].text);
});

test("the agent's flow call never opens a dialog; the /flow command does and says who answered (#181)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let dialogs = 0;
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: () => {}, confirm: async () => { dialogs++; return true; }, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\ndev = touch dev-up\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "nd"]);
	mkdirSync(path.join(repo, ".dev-flow", "nd", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "nd", "plan", "plan.md"), MIN_PLAN);
	const ask = await flow(["approve"]);
	assert.ok(ask.isError && /^NEEDS-OPERATOR Approve\?/.test(ask.content[0].text), "a UI host's tool call gets the chat question, not a dialog");
	assert.equal(dialogs, 0);
	await pi.cmds.flow.handler("approve", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /plan approved \(confirmed in dialog\)/, "a dialog answer is attributed");
	assert.equal(dialogs, 1, "the slash command — a human at the keyboard — still asks in a dialog");
	await flow(["check"]);
	commitWt(repo, "nd");
	const review = await flow(["verify"]);
	assert.ok(!review.isError && /deployed for review/.test(review.content[0].text), review.content[0].text);
	assert.equal(dialogs, 1, "the review deploy returned to the agent instead of waiting in a dialog");
	await pi.cmds.flow.handler("verify", ctx);
	assert.match(ctx.notices.at(-1) ?? "", /verified \(confirmed in dialog\) — entering pre-release/);
});

test("verify rebases a branch that fell behind main before the review deploy; --confirmed never rewrites it", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "rb");
	const wt = path.join(repo, ".dev-flow", "rb", "worktree");
	commitMain(repo, "shipped.txt", "another flow's release\n", "release: someone else's feature");
	const stale = await flow(["verify", "--confirmed"]);
	assert.ok(stale.isError && /main moved 1 commit\(s\) past this branch/.test(stale.content[0].text), "an answer over a stale tree is refused, not rebased under it");
	const review = await flow(["verify"]);
	assert.ok(!review.isError, review.content[0].text);
	assert.match(review.content[0].text, /rebased onto main \(was 1 commit\(s\) behind\)/);
	assert.ok(existsSync(path.join(wt, "shipped.txt")), "the review build carries what main shipped");
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /entering pre-release/, "up to date: the answer records");
	// a conflict leaves the branch exactly as it was
	await walkToImplement(flow, repo, "cf", "README.md", "# the branch's readme\n");
	const cwt = path.join(repo, ".dev-flow", "cf", "worktree");
	const before = execFileSync("git", ["-C", cwt, "rev-parse", "HEAD"], { encoding: "utf8" });
	commitMain(repo, "README.md", "# main's readme\n", "docs: main rewrites the readme");
	const clash = await flow(["verify"]);
	assert.ok(clash.isError && /rebase stopped on conflicts \(README\.md\) — aborted/.test(clash.content[0].text), clash.content[0].text);
	assert.equal(execFileSync("git", ["-C", cwt, "rev-parse", "HEAD"], { encoding: "utf8" }), before, "the aborted rebase left HEAD where it was");
	assert.equal(execFileSync("git", ["-C", cwt, "status", "--porcelain"], { encoding: "utf8" }), "", "and no half-applied state");
});

test("a dev port held by another flow under review: alongside when it fits, else asked with the resources; finish stops the side instance", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const port = 39000 + Math.floor(Math.random() * 2000);
	const down = path.join(repo, "..", `${path.basename(repo)}-down`);
	const md = (extra: string) =>
		`# dev-flow\n\n## implement\n\n\`\`\`flow\ntest = node --version\nport = ${port}\ninstanceMem = 1K\ndev = echo $DEV_FLOW_PORT$DEV_FLOW_SUFFIX > dev-port\ndevDown = echo $DEV_FLOW_PORT > ${down}\n${extra}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	await flow(["init", "--write", md("parallelDev = yes\n")]);
	trackPlaybook(repo);
	writeFileSync(path.join(repo, ".git", "info", "exclude"), "dev-port\n"); // the deploy's artifact, ignored like real build output
	await walkToImplement(flow, repo, "pa");
	const a = await flow(["verify"]);
	assert.match(a.content[0].text, new RegExp(`deployed for review on port ${port}`));
	await walkToImplement(flow, repo, "pb");
	// pa is under review and a second instance fits (parallelDev = yes): pb runs alongside, no question
	const b = await flow(["verify"]);
	assert.ok(!b.isError, b.content[0].text);
	const alongside = b.content[0].text.match(new RegExp(`port ${port} is serving pa under review — deployed alongside on port (\\d+) \\(parallelDev = yes\\)`));
	assert.ok(alongside, b.content[0].text);
	const side = Number(alongside![1]);
	assert.match(b.content[0].text, new RegExp(`deployed for review on port ${side}`));
	assert.equal(readFileSync(path.join(repo, ".dev-flow", "pb", "worktree", "dev-port"), "utf8").trim(), `${side}-pb`, "dev got the side port and a suffix that keeps the instance names apart");
	assert.equal(readFileSync(path.join(repo, ".dev-flow", "pa", "worktree", "dev-port"), "utf8").trim(), `${port}`, "pa's stack was left alone");
	const st = (await flow(["status"])).content[0].text;
	assert.match(st, new RegExp(`dev port ${port} → pa @ [0-9a-f]{7}`));
	assert.match(st, new RegExp(`dev port ${side} → pb @ [0-9a-f]{7}`));
	// parallelDev = no: only replace or wait are offered
	await flow(["init", "--write", md("parallelDev = no\n")]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "pc");
	const no = await flow(["verify"]);
	assert.ok(no.isError && !/run alongside/.test(no.content[0].text) && /parallelDev = no/.test(no.content[0].text), no.content[0].text);
	assert.match(no.content[0].text, new RegExp(`^NEEDS-OPERATOR Dev port\\? — port ${port} is serving pa \\(stage implement, waiting on Verified\\?`), "a deploy under review is never taken silently");
	assert.match(no.content[0].text, /RAM available \S+ \(one instance needs 1K\)/, "the question carries the measured resources");
	assert.match(no.content[0].text, /nothing was built or deployed yet/);
	assert.match(no.content[0].text, /replace pa's deploy: flow verify --replace/);
	// a holder past its Verified? is not asked about: nobody reviews that deploy any more
	writeFileSync(path.join(repo, ".dev-flow", "pa", "state.json"), JSON.stringify({ ...JSON.parse(readFileSync(path.join(repo, ".dev-flow", "pa", "state.json"), "utf8")), stage: "release", pendingAsk: undefined }));
	const took = await flow(["verify"]);
	assert.match(took.content[0].text, new RegExp(`replaced pa's deploy on port ${port} — it is at release, not waiting on its Verified\\?`), took.content[0].text);
	assert.match(took.content[0].text, new RegExp(`deployed for review on port ${port}`), took.content[0].text);
	// finish of the side-by-side flow stops its instance and frees its slot
	await flow(["use", "pb"]);
	assert.match((await flow(["verify"])).content[0].text, /rebased onto main/, "the playbook commit moved main: the review deploy catches up first");
	await flow(["verify", "--yolo", "--confirmed"]);
	await flow(["release"]);
	await flow(["release-done"]);
	markReflected(repo, "pb");
	const fin = await flow(["finish"]);
	assert.match(fin.content[0].text, new RegExp(`dev instance on port ${side} stopped`), fin.content[0].text);
	assert.equal(readFileSync(down, "utf8").trim(), `${side}`, "devDown ran with the flow's own port");
	assert.ok(!new RegExp(`port ${side} →`).test((await flow(["status"])).content[0].text), "the slot is freed");
	rmSync(down, { force: true });
});

test("a verify never deploys over another flow's deploy in progress: it waits for the port's lock, goes alongside, or gives up", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const port = 41000 + Math.floor(Math.random() * 2000);
	const md = (extra: string) =>
		`# dev-flow\n\n## implement\n\n\`\`\`flow\ntest = node --version\nport = ${port}\ninstanceMem = 1K\ndev = echo $DEV_FLOW_PORT$DEV_FLOW_SUFFIX > dev-port\n${extra}\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	const lockFile = path.join(repo, ".dev-flow", `dev-lock-${port}.json`);
	// another flow's verify, mid-deploy on the port: a live process holds the lock
	const plant = () => writeFileSync(lockFile, JSON.stringify({ slug: "other", pid: process.pid, at: new Date().toISOString() }));
	await flow(["init", "--write", md("parallelDev = no\ndevLockWait = 1\n")]);
	trackPlaybook(repo);
	writeFileSync(path.join(repo, ".git", "info", "exclude"), "dev-port\n");
	await walkToImplement(flow, repo, "la");
	plant();
	const gaveUp = await flow(["verify"]);
	assert.ok(gaveUp.isError && new RegExp(`other has been deploying on port ${port} .*devLockWait.*nothing of this flow was built or deployed`).test(gaveUp.content[0].text), gaveUp.content[0].text);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "la", "worktree", "dev-port")), "nothing deployed while the other flow held the stack");
	assert.equal(JSON.parse(readFileSync(lockFile, "utf8")).slug, "other", "the other flow's lock is left alone");
	// the other deploy finishes while this verify waits: it deploys right after, and says it waited
	await flow(["init", "--write", md("parallelDev = no\ndevLockWait = 30\n")]);
	trackPlaybook(repo);
	plant();
	setTimeout(() => rmSync(lockFile, { force: true }), 500);
	const waited = await flow(["verify"]);
	assert.ok(!waited.isError, waited.content[0].text);
	assert.match(waited.content[0].text, new RegExp(`waited \\d+s for other's deploy on port ${port} to finish`));
	assert.match(waited.content[0].text, new RegExp(`deployed for review on port ${port}`));
	assert.ok(!existsSync(lockFile), "the lock is given back once the deploy is proven and recorded");
	const reg = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dev-ports.json"), "utf8"));
	assert.equal(reg[String(port)].slug, "la");
	assert.equal(reg[String(port)].deploying, undefined, "a finished deploy is no longer marked deploying");
	// parallelDev = yes and room for a second instance: go alongside instead of waiting
	await flow(["init", "--write", md("parallelDev = yes\ndevLockWait = 1\n")]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "lb");
	plant();
	const side = await flow(["verify"]);
	assert.ok(!side.isError, side.content[0].text);
	const m = side.content[0].text.match(new RegExp(`other is deploying on port ${port} — deployed alongside on port (\\d+)`));
	assert.ok(m, side.content[0].text);
	assert.equal(readFileSync(path.join(repo, ".dev-flow", "lb", "worktree", "dev-port"), "utf8").trim(), `${m![1]}-lb`);
	assert.equal(JSON.parse(readFileSync(lockFile, "utf8")).slug, "other");
	rmSync(lockFile, { force: true });
});

test("servedBuild proves the deployed app serves this branch's HEAD", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const md = (served: string) => `# dev-flow\n\n## implement\n\n\`\`\`flow\ntest = node --version\ndev = true\nservedBuild = ${served}\n\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`;
	await flow(["init", "--write", md("echo GIT_SHA=0000000")]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "sb");
	const wrong = await flow(["verify"]);
	assert.ok(wrong.isError && /served-build check FAILED .* does not serve this branch's HEAD/.test(wrong.content[0].text), wrong.content[0].text);
	await flow(["init", "--write", md("git rev-parse HEAD")]);
	trackPlaybook(repo);
	assert.match((await flow(["verify"])).content[0].text, /serves [0-9a-f]{7} \(HEAD\)/);
});

test("the post-Verified? warning lists the branch's own commits, not what came in from main (gh#180)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "pv");
	await flow(["verify", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "pv", "worktree");
	for (const n of [1, 2, 3]) commitMain(repo, `up${n}.txt`, `${n}\n`, `upstream ${n}`);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "merge", "-q", "--no-edit", "main"]);
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- pv ships\n");
	writeFileSync(path.join(wt, "pv.js"), "// the fix\n");
	commitWt(repo, "pv", "changelog: pv ships");
	const r = await flow(["release", "--no-version", "--confirmed"]);
	assert.match(r.content[0].text, /Warning: 1 commit\(s\) landed after the operator's Verified\? \(given over [0-9a-f]{7}\): [0-9a-f]+ changelog: pv ships \(\+4 merged in from main, not listed\)/, r.content[0].text);
});

test("a re-verify at pre-release re-asks Verified? over the review fixes and moves the verdict to them (gh#187)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "rv");
	await flow(["verify", "--confirmed"]);
	const stf = path.join(repo, ".dev-flow", "rv", "state.json");
	const state = () => JSON.parse(readFileSync(stf, "utf8"));
	const first = state().verifiedHead;
	const wt = path.join(repo, ".dev-flow", "rv", "worktree");
	writeFileSync(path.join(wt, "fix.js"), "// review fix\n");
	commitWt(repo, "rv", "fix the review findings");
	await flow(["check"]);
	// a yolo given before the fix existed does not answer the re-verify
	writeFileSync(stf, JSON.stringify({ ...state(), yolo: true }, null, 2));
	const asked = await flow(["verify"]);
	assert.match(asked.content[0].text, /NEEDS-OPERATOR Verified\?[\s\S]*re-verify over the review fixes since [0-9a-f]{7}/, asked.content[0].text);
	assert.equal(state().stage, "pre-release");
	const r = await flow(["verify", "--confirmed"]);
	assert.match(r.content[0].text, /re-verified \(confirmed by operator instruction\) over [0-9a-f]{7} — the Verified\? word now covers the review fixes; still in pre-release/, r.content[0].text);
	assert.equal(state().stage, "pre-release");
	assert.notEqual(state().verifiedHead, first, "the verdict moved to the tree that ships");
	// the release prep that follows — a bump touching the version file and whatever else it rewrites — is not counted
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- rv ships\n");
	commitWt(repo, "rv", "changelog: rv ships");
	const rel = await flow(["release", "--no-version", "--confirmed"]);
	assert.match(rel.content[0].text, /release approved/, rel.content[0].text);
	assert.doesNotMatch(rel.content[0].text, /landed after the operator's Verified\?/, rel.content[0].text);
});

test("the post-Verified? warning leaves out the release-prep commit, even one that rewrites more than the bump (gh#187)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = VERSION\n```\n"]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "bp", undefined, undefined, ["--no-version"]);
	await flow(["verify", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "bp", "worktree");
	writeFileSync(path.join(wt, "fix.js"), "// review fix\n");
	commitWt(repo, "bp", "fix after verify");
	writeFileSync(path.join(wt, "VERSION"), "1.0.0\n");
	writeFileSync(path.join(wt, "compose.yml"), "image: app:1.0.0\n");
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- bp ships\n");
	commitWt(repo, "bp", "chore(release): 1.0.0");
	const r = await flow(["release", "--no-version"]);
	assert.match(r.content[0].text, /1 commit\(s\) landed after the operator's Verified\? \(given over [0-9a-f]{7}\): [0-9a-f]+ fix after verify \(release prep [0-9a-f]+ not counted\)/, r.content[0].text);
	assert.match(r.content[0].text, /re-run flow verify/);
});

test("Verified? recorded once is not re-answered over later commits with no operator message, reload or not (gh#310)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const branch: unknown[] = [{ type: "message", message: { role: "user" } }];
	const ctx = { ...makeCtx(repo), sessionManager: { getBranch: () => branch, getSessionId: () => "sess-310", getSessionFile: () => undefined, getSessionDir: () => repo } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "rv");
	assert.match((await flow(["verify"])).content[0].text, /NEEDS-OPERATOR Verified\?/);
	branch.push({ type: "message", message: { role: "user" } }); // the operator answers once
	assert.match((await flow(["verify", "--confirmed"])).content[0].text, /verified/);
	const wt = path.join(repo, ".dev-flow", "rv", "worktree");
	writeFileSync(path.join(wt, "fix.js"), "// review fix\n");
	commitWt(repo, "rv", "fix the review findings");
	await flow(["check"]);
	// a fresh extension (a reload) has no ledger: the persisted record alone refuses the self-grant
	const pi2 = makePi();
	const flow2 = (args: string[]) => pi2.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const self = await flow2(["verify", "--confirmed"]);
	assert.equal(self.isError, true);
	assert.match(self.content[0].text, /NEEDS-OPERATOR Verified\? — no operator message since Verified\? was recorded over [0-9a-f]{7}/, self.content[0].text);
	const asked = await flow2(["verify"]);
	assert.match(asked.content[0].text, /re-verify over the review fixes[\s\S]*a standing yolo does not answer a re-verify/, asked.content[0].text);
	branch.push({ type: "message", message: { role: "user" } });
	assert.match((await flow2(["verify", "--confirmed"])).content[0].text, /re-verified \(confirmed by operator instruction\)/);
});

test("a playbook with no version file releases bare with its entry under Unreleased: nothing to fold it under (gh#304)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "nv");
	await flow(["verify", "--confirmed"]);
	const wt = path.join(repo, ".dev-flow", "nv", "worktree");
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- nv ships\n");
	commitWt(repo, "nv", "changelog: nv ships");
	const rel = await flow(["release", "--confirmed"]);
	assert.doesNotMatch(rel.content[0].text, /fold them under|vnew|new heading/, rel.content[0].text);
	assert.match(rel.content[0].text, /release approved/, rel.content[0].text);
});

test("flow <gate> --help prints that gate's usage and runs nothing (gh#307)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await flow(["start", "hh"]);
	const stf = path.join(repo, ".dev-flow", "hh", "state.json");
	const before = readFileSync(stf, "utf8");
	for (const h of ["--help", "-h"]) {
		const r = await flow(["release", h]);
		assert.ok(!r.isError, r.content[0].text);
		assert.match(r.content[0].text, /^usage: flow release \[--yolo/);
		assert.doesNotMatch(r.content[0].text, /NEEDS-OPERATOR|release gate|Released/);
	}
	assert.equal(readFileSync(stf, "utf8"), before, "no state changed");
});

test("the flow tool refuses a --confirmed no operator message stands behind (gh#190)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const branch: unknown[] = [{ type: "message", message: { role: "user" } }];
	const ctx = { ...makeCtx(repo), sessionManager: { getBranch: () => branch, getSessionId: () => "sess-190", getSessionFile: () => undefined, getSessionDir: () => repo } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	// avatar-sheet's shape, where the grant now lives: a docs mode is proposed at start and granted by the
	// Approve? answer — so the self-grant to refuse is an Approve? answered with nobody asked
	assert.match((await flow(["start", "ava", "--docs"])).content[0].text, /started at stage plan/);
	const asked = await flow(["approve"]);
	assert.match(asked.content[0].text, /^NEEDS-OPERATOR Approve\? — this is proposed as a docs flow/);
	const self = await flow(["approve", "--confirmed"]);
	assert.equal(self.isError, true);
	assert.match(self.content[0].text, /no operator message since flow approve asked/, self.content[0].text);
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "ava", "state.json"), "utf8")).stage, "plan", "nothing was granted on the agent's own word");
	branch.push({ type: "message", message: { role: "user" } }); // the operator answers in chat
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /plan approved/);
	// nav-menu-tweaks' shape: a ui start, then the gate dropped with nobody asked
	await flow(["abort", "ava", "--confirmed"]);
	branch.push({ type: "message", message: { role: "user" } });
	await flow(["start", "nav", "--ui"]);
	const drop = await flow(["start", "nav", "--no-ui", "--confirmed"]);
	assert.match(drop.content[0].text, /--no-ui on nav is operator-granted, and the operator has said nothing since it started/, drop.content[0].text);
	branch.push({ type: "message", message: { role: "user" } });
	assert.match((await flow(["start", "nav", "--no-ui", "--confirmed"])).content[0].text, /ui flag cleared on nav/);
});

test("the operator-view check above ran over the gates this suite drives", () => {
	assert.ok(viewsChecked > 50, `only ${viewsChecked} operator views were checked`);
});

/** gh#198 fixture: main carries VERSION 1.0.0 tagged v1.0.0, and a flow is walked to implement under `extra`
 *  playbook keys, its release call (`call`, the Approve? flags) made at approval. */
async function versionedFlow(slug: string, extra = "", call: string[] = ["--version=minor"]) {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	commitMain(repo, "VERSION", "1.0.0\n", "1.0.0");
	execFileSync("git", ["-C", repo, "tag", "v1.0.0"]);
	await flow(["init", "--write", `# dev-flow\n\n## release\n\n\`\`\`flow\nmerge = merge\nversionFile = VERSION\n${extra}\`\`\`\n`]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, slug, undefined, undefined, call);
	const wt = path.join(repo, ".dev-flow", slug, "worktree");
	const state = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
	/** the release prep: bump VERSION to `v` with its changelog entry (or, for null, only a line under Unreleased) */
	const prep = async (v: string | null, bump = v) => {
		if (bump) writeFileSync(path.join(wt, "VERSION"), `${bump}\n`);
		writeFileSync(path.join(wt, "CHANGELOG.md"), v ? `# Changelog\n\n## [Unreleased]\n\n## [${v}]\n\n- ${slug} ships\n` : `# Changelog\n\n## [Unreleased]\n\n- ${slug} ships\n`);
		commitWt(repo, slug, `chore(release): ${v ?? "unreleased"}`);
		await flow(["check"]);
	};
	return { flow, repo, wt, state, prep };
}

test("an Approve? answer that names no kind records the agent's call as a proposal, shown with Verified? (gh#299)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const said: { type: string; message: { role: string; content: string } }[] = [];
	const ctx = { ...makeCtx(repo), sessionManager: { getSessionId: () => "", getBranch: () => said } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	commitMain(repo, "VERSION", "1.0.0\n", "1.0.0");
	execFileSync("git", ["-C", repo, "tag", "v1.0.0"]);
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = VERSION\n```\n"]);
	trackPlaybook(repo);
	for (const [slug, word, proposed] of [["pa", "approve", true], ["pb", "approve, minor", false]] as const) {
		await flow(["start", slug]);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		assert.match((await flow(["approve", slug])).content[0].text, /NEEDS-OPERATOR Approve\?/);
		said.push({ type: "message", message: { role: "user", content: word } });
		const ok = await flow(["approve", slug, "--confirmed", "--version=minor"]);
		assert.ok(!ok.isError, ok.content[0].text);
		const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
		assert.equal(!!st.versionProposed, proposed, `"${word}"`);
		assert.equal(/YOUR PROPOSAL: the operator's answer named no kind/.test(ok.content[0].text), proposed, ok.content[0].text);
	}
	// LET-23: "approve minor" was refused for a gate reason, and the operator's next word was "go" — the kind they
	// named after the plan was written still names the call
	const said2 = (word: string) => said.push({ type: "message", timestamp: new Date(Date.now() + 1000).toISOString(), message: { role: "user", content: word } } as never);
	await flow(["start", "pc"]);
	mkdirSync(path.join(repo, ".dev-flow", "pc", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "pc", "plan", "plan.md"), MIN_PLAN);
	said2("approve minor");
	said2("go");
	const pc = await flow(["approve", "pc", "--confirmed", "--version=minor"]);
	assert.ok(!pc.isError, pc.content[0].text);
	assert.doesNotMatch(pc.content[0].text, /YOUR PROPOSAL/, "the kind named before the refusal is the operator's");
	// a kind named before the plan last changed never answers the plan as it is now
	said.length = 0;
	await flow(["start", "pd"]);
	mkdirSync(path.join(repo, ".dev-flow", "pd", "plan"), { recursive: true });
	said.push({ type: "message", timestamp: new Date(Date.now() - 60_000).toISOString(), message: { role: "user", content: "approve minor" } } as never);
	writeFileSync(path.join(repo, ".dev-flow", "pd", "plan", "plan.md"), MIN_PLAN);
	said2("go");
	const pd = await flow(["approve", "pd", "--confirmed", "--version=minor"]);
	assert.match(pd.content[0].text, /YOUR PROPOSAL/, "a word older than the plan is not an answer to it");
	const kept = await flow(["bump", "minor", "pa", "--confirmed"]);
	assert.match(kept.content[0].text, /release call changed \(confirmed by operator instruction\)/, "the operator's own minor settles the proposal");
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "pa", "state.json"), "utf8")).versionProposed, undefined);
});

test("Approve? carries the release call — a kind of step, never a number — and nothing later asks it again", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	commitMain(repo, "VERSION", "1.0.0\n", "1.0.0");
	execFileSync("git", ["-C", repo, "tag", "v1.0.0"]);
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = VERSION\nask = on-change\n```\n"]);
	trackPlaybook(repo);
	await flow(["start", "vc"]);
	mkdirSync(path.join(repo, ".dev-flow", "vc", "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", "vc", "plan", "plan.md"), MIN_PLAN);
	const state = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "vc", "state.json"), "utf8"));
	assert.match((await flow(["status", "--json"])).content[0].text, /ask Approve\? together with the release call/, "the plan hint says the call rides on Approve?");
	const asked = await flow(["approve"]);
	assert.match(asked.content[0].text, /^NEEDS-OPERATOR Approve\? — the plan is waiting for your approval — also ask the release call: a patch \(→ 1\.0\.1 as things stand\), minor \(→ 1\.1\.0 as things stand\), major \(→ 2\.0\.0 as things stand\) release[\s\S]*Only the kind of step is recorded/, asked.content[0].text);
	assert.match(asked.content[0].text, /re-run with --confirmed --version=patch\|minor\|major or --no-version/);
	const half = await flow(["approve", "--confirmed"]);
	assert.ok(half.isError && /Approve\? on this versioned project carries the release call, and none was passed/.test(half.content[0].text), half.content[0].text);
	assert.equal(state().stage, "plan", "half an answer keeps nothing");
	assert.match((await flow(["approve", "--confirmed", "--version=1.1.0"])).content[0].text, /--version=1\.1\.0 is not a release call[\s\S]*counted from the newest tag/);
	const ok = await flow(["approve", "--confirmed", "--version=minor"]);
	assert.match(ok.content[0].text, /plan approved[\s\S]*release call: a minor release \(1\.1\.0 if nothing else releases first\) — the number is counted from the newest tag at release/, ok.content[0].text);
	assert.equal(state().versionChoice, "minor");
	assert.equal(state().releaseVersion, undefined, "no number is pinned");
	await flow(["check"]);
	writeFileSync(path.join(repo, ".dev-flow", "vc", "worktree", "work.txt"), "vc\n");
	commitWt(repo, "vc");
	const v = await flow(["verify"]);
	assert.doesNotMatch(v.content[0].text, /release call/, "Verified? does not ask the call again");
	const vok = await flow(["verify", "--confirmed"]);
	assert.match(vok.content[0].text, /entering pre-release stage\.\nrelease call: a minor release/, vok.content[0].text);
	assert.match(vok.content[0].text, /bump version in VERSION one minor step past the newest tag \(1\.1\.0 as of approval/);
	const wt = path.join(repo, ".dev-flow", "vc", "worktree");
	writeFileSync(path.join(wt, "VERSION"), "1.1.0\n");
	writeFileSync(path.join(wt, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.1.0]\n\n- vc ships\n");
	commitWt(repo, "vc", "chore(release): 1.1.0");
	await flow(["check"]);
	const r = await flow(["release"]);
	assert.match(r.content[0].text, /release approved \(auto-answered: release\.ask = on-change — a minor release \(1\.1\.0 if nothing else releases first\) is the call on record, and only release prep landed since Verified\?\)/, r.content[0].text);
	assert.equal(state().stage, "release");
	assert.equal(state().releaseVersion, undefined, "still nothing pinned: the tag reads what merged");
});

test("a docs flow is asked the call too, and the /flow dialog takes it on the command line", async () => {
	const pi = makePi();
	const repo = makeRepo();
	let dialogs = 0;
	const ctx = { cwd: repo, hasUI: true, notices: [] as string[], ui: { notify: (m: string) => ctx.notices.push(m), confirm: async () => { dialogs++; return true; }, setStatus: () => {}, setWidget: () => {}, theme: { fg: (_c: string, s: string) => s } } };
	commitMain(repo, "VERSION", "1.0.0\n", "1.0.0");
	await pi.tools.flow.execute("id", { args: ["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\nversionFile = VERSION\n```\n"] }, undefined, undefined, ctx);
	trackPlaybook(repo);
	const tool = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await tool(["start", "dd", "--docs"]);
	assert.match((await tool(["approve"])).content[0].text, /proposed as a docs flow[\s\S]*also ask the release call[\s\S]*a docs flow usually merges unreleased/);
	await pi.cmds.flow.handler("approve", ctx);
	assert.equal(dialogs, 0, "no yes/no dialog for a question it cannot carry");
	assert.match(ctx.notices.join("\n"), /the release call rides on Approve\? — run \/flow approve --version=patch\|minor\|major or --no-version/);
	assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dd", "state.json"), "utf8")).stage, "plan");
	await pi.cmds.flow.handler("approve --no-version", ctx);
	assert.equal(dialogs, 1);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dd", "state.json"), "utf8"));
	assert.equal(st.stage, "implement");
	assert.equal(st.versionChoice, "unreleased");
	assert.equal(st.noVersion, true);
});

test("on-change still asks Release? when something beyond the prep changed or an older flow has no call on record", async () => {
	// a code commit after Verified?
	const a = await versionedFlow("late", "ask = on-change\n");
	await a.flow(["verify", "--confirmed"]);
	writeFileSync(path.join(a.wt, "fix.js"), "// review fix\n");
	commitWt(a.repo, "late", "fix after verify");
	await a.prep("1.1.0");
	const held = await a.flow(["release"]);
	assert.ok(held.isError && /NEEDS-OPERATOR Release\? — ready to publish \(asked: commits beyond release prep landed after Verified\?\)/.test(held.content[0].text), held.content[0].text);
	// a flow approved by an older dev-flow carries no call: Verified? and Release? still ask it
	const b = await versionedFlow("nocall", "ask = on-change\n");
	const stFile = path.join(b.repo, ".dev-flow", "nocall", "state.json");
	const { versionChoice: _vc, versionFrom: _vf, ...older } = b.state();
	writeFileSync(stFile, JSON.stringify(older, null, 2));
	assert.match((await b.flow(["verify"])).content[0].text, /NEEDS-OPERATOR Verified\?[\s\S]*also ask the release call/, "the older flow's call is asked where it can be");
	await b.flow(["verify", "--confirmed"]);
	await b.prep("1.1.0");
	const nc = await b.flow(["release"]);
	assert.match(nc.content[0].text, /asked: no release call on record[\s\S]*also ask the release call: a patch, minor or major release, or merge unreleased/, nc.content[0].text);
	assert.match((await b.flow(["release", "--confirmed", "--version=minor"])).content[0].text, /release approved \(confirmed by operator instruction\)/);
	assert.equal(b.state().versionChoice, "minor");
	// ask = always asks even with the call on record
	const c = await versionedFlow("always", "ask = always\n");
	await c.flow(["verify", "--confirmed"]);
	await c.prep("1.1.0");
	const al = await c.flow(["release"]);
	assert.ok(al.isError && /NEEDS-OPERATOR Release\?/.test(al.content[0].text), al.content[0].text);
	assert.doesNotMatch(al.content[0].text, /asked:/);
});

test("the release gate refuses prep that contradicts the call; the operator changes the call at any stage until the tag", async () => {
	const a = await versionedFlow("other", "ask = on-change\n");
	// changed at implement, before any gate asks: flow bump, on the operator's word
	const ask = await a.flow(["bump", "major"]);
	assert.ok(ask.isError && /^NEEDS-OPERATOR Release call\? — change the release call from a minor release to a major release/.test(ask.content[0].text), ask.content[0].text);
	assert.equal(a.state().versionChoice, "minor", "asked, not changed");
	assert.match((await a.flow(["bump", "major", "--confirmed"])).content[0].text, /release call changed \(confirmed by operator instruction\): a minor release → a major release/);
	assert.match((await a.flow(["bump", "1.2.0", "--confirmed"])).content[0].text, /not a release call/);
	// and changed back on the Verified? answer
	const v = await a.flow(["verify", "--confirmed", "--version=minor"]);
	assert.match(v.content[0].text, /release call: a minor release \(1\.1\.0 if nothing else releases first\) \(changed from a major release\)/, v.content[0].text);
	await a.prep("1.2.0");
	const r = await a.flow(["release"]);
	assert.match(r.content[0].text, /the release call is a minor release: VERSION must be 1\.1\.0 — minor past the newest tag, v1\.0\.0 — it says 1\.2\.0, and head its CHANGELOG\.md entry with that version/, r.content[0].text);
	// a call changed on the release call itself is the operator's word too
	await a.prep("1.0.1");
	const self = await a.flow(["release", "--version=patch"]);
	assert.ok(self.isError && /asked: the release call changes \(minor → patch\) — changing it is the operator's word/.test(self.content[0].text), self.content[0].text);
	assert.match((await a.flow(["release", "--version=patch", "--confirmed"])).content[0].text, /release approved \(confirmed by operator instruction\)/);
	assert.equal(a.state().versionChoice, "patch");
	// merge unreleased, but the branch bumps
	const b = await versionedFlow("unrel", "ask = on-change\n", ["--no-version"]);
	assert.equal(b.state().noVersion, true);
	const vb = await b.flow(["verify", "--confirmed"]);
	assert.match(vb.content[0].text, /release call: merge unreleased \(no bump, no tag\)/);
	assert.match(vb.content[0].text, /add this flow's line under Unreleased in CHANGELOG\.md \(the call is merge unreleased: no bump\)/);
	await b.prep(null, "1.1.0");
	assert.match((await b.flow(["release"])).content[0].text, /the release call is to merge unreleased, but the branch bumps VERSION 1\.0\.0 → 1\.1\.0 — revert the bump/);
	writeFileSync(path.join(b.wt, "VERSION"), "1.0.0\n");
	commitWt(b.repo, "unrel", "revert the bump");
	await b.flow(["check"]);
	assert.match((await b.flow(["release"])).content[0].text, /release approved \(auto-answered[\s\S]*unversioned/);
});

test("version = versioned makes the call for every flow, and a major bump is still asked (gh#198)", async () => {
	const f = await versionedFlow("maj", "version = versioned\nask = on-change\n", []);
	const asked = await f.flow(["verify"]);
	assert.doesNotMatch(asked.content[0].text, /also ask the release call/, "the playbook made the call");
	assert.match((await f.flow(["verify", "--confirmed"])).content[0].text, /release call: a versioned release \(playbook: version = versioned\)/);
	await f.prep("2.0.0");
	const r = await f.flow(["release"]);
	assert.match(r.content[0].text, /asked: 1\.0\.0 → 2\.0\.0 is a major bump/, r.content[0].text);
});

test("a patch/minor/major call is counted from the newest tag, so a flow that released first moves the number (gh#198)", async () => {
	const f = await versionedFlow("par", "ask = on-change\n");
	const v = await f.flow(["verify", "--confirmed"]);
	assert.match(v.content[0].text, /release call: a minor release \(1\.1\.0 if nothing else releases first\)/, v.content[0].text);
	// another flow ships 1.1.0 while this one is in pre-release
	commitMain(f.repo, "VERSION", "1.1.0\n", "1.1.0");
	execFileSync("git", ["-C", f.repo, "tag", "v1.1.0"]);
	await f.prep("1.1.0");
	const r = await f.flow(["release"]);
	assert.match(r.content[0].text, /the release call is a minor release: VERSION must be 1\.2\.0 — minor past the newest tag, v1\.1\.0 — it says 1\.1\.0/, r.content[0].text);
	await f.prep("1.2.0");
	assert.match((await f.flow(["release"])).content[0].text, /release approved \(auto-answered: release\.ask = on-change — a minor release/, "no operator question: the call still holds");
});

test("finish that records the release stops once on open release-stage items before removing anything (gh#205)", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n\n- [ ] post-merge: bun run build && bun run deploy-check from main\n"]);
	trackPlaybook(repo);
	await flow(["start", "tailx", "--patch", "--confirmed"]);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "tailx");
	await flow(["verify", "--confirmed"]);
	await flow(["release", "--confirmed"]);
	markReflected(repo, "tailx");
	// the unversioned shape: no release-done call, finish records the release itself — even with --confirmed
	const stop = await flow(["finish", "--confirmed"]);
	assert.equal(stop.isError, true);
	assert.match(stop.content[0].text, /release recorded as complete/);
	assert.match(stop.content[0].text, /release-stage work — the release is recorded and nothing was removed yet: the release-stage checklist .* is work to do now, from main [^\n]*"post-merge: bun run build && bun run deploy-check from main"/, stop.content[0].text);
	assert.ok(!/NEEDS-OPERATOR/.test(stop.content[0].text), "the items are work, not a question");
	assert.ok(existsSync(path.join(repo, ".dev-flow", "tailx", "worktree")), "the worktree still stands");
	assert.match((await flow(["finish", "--confirmed"])).content[0].text, /feature tailx done/, "the second call closes out");
});

test("the next hint after a release names the open release-stage items, and finish --note reporting them goes straight on", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## release\n\n```flow\nmerge = merge\n```\n\n- [ ] post-merge: bun run build && bun run deploy-check from main\n"]);
	trackPlaybook(repo);
	await flow(["start", "tailn", "--patch", "--confirmed"]);
	await flow(["approve", "--confirmed"]);
	await flow(["check"]);
	commitWt(repo, "tailn");
	await flow(["verify", "--confirmed"]);
	const rel = await flow(["release", "--confirmed"]);
	assert.ok(!/close these with the operator/.test(rel.content[0].text), "the items are work, not a question to the operator");
	markReflected(repo, "tailn");
	const { nextHint } = await import("../src/core.ts");
	const { loadProject } = await import("../src/projectmd.ts");
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "tailn", "state.json"), "utf8"));
	st.approvals = { ...st.approvals, release: st.approvals?.release ?? new Date().toISOString() };
	const hint = nextHint(st, loadProject(path.join(repo, ".dev-flow")).cfg);
	assert.match(hint, /release-stage checklist is work to do now, from main .*"post-merge: bun run build && bun run deploy-check from main".* flow finish --note=/, hint);
	assert.ok(!/run flow finish right away/.test(hint), hint);
	const done = await flow(["finish", "--confirmed", "--note=post-merge: bun run build ok, deploy-check green from main"]);
	assert.match(done.content[0].text, /feature tailn done/, done.content[0].text);
});

test("a bash call that pattern-killed its own shell (exit 143) says so in its result", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	await pi.tools.flow.execute("id", { args: ["init", "--write", "# dev-flow\n"] }, undefined, undefined, ctx);
	const guard = pi.handlers.tool_call[0] as unknown as (e: unknown, c: unknown) => Promise<unknown>;
	const result = pi.handlers.tool_result[0] as unknown as (e: unknown) => Promise<unknown>;
	const died = { content: [{ type: "text", text: "(no output)\n\nCommand exited with code 143" }], isError: true };
	await guard({ toolName: "bash", toolCallId: "k1", input: { command: `pkill -f "port 8081"; sleep 1; ./serve --port 8081 &`, timeout: 60 } }, ctx);
	const r = (await result({ ...died, toolCallId: "k1" })) as { content: { text: string }[] } | undefined;
	assert.match(r?.content.at(-1)?.text ?? "", /exit 143: this shell killed itself — pkill -f/);
	// any other bash call that exits 143 is left alone
	await guard({ toolName: "bash", toolCallId: "k2", input: { command: "kill 4242; ./serve", timeout: 60 } }, ctx);
	assert.equal(await result({ ...died, toolCallId: "k2" }), undefined);
});

/** A gh stand-in for the publish path, backed by files under GH_STATE: PRs it "opened", a script of check
 *  results (one row set per poll, the last repeats), and a real merge into the bare origin. Anything it was
 *  not written for exits 97 — no test reaches the real gh. */
const FAKE_GH = `#!/usr/bin/env node
const fs = require("fs"), path = require("path"), { execFileSync } = require("child_process");
const S = process.env.GH_STATE, a = process.argv.slice(2);
const f = (n) => path.join(S, n);
const rd = (n, d) => (fs.existsSync(f(n)) ? JSON.parse(fs.readFileSync(f(n), "utf8")) : d);
const wr = (n, v) => fs.writeFileSync(f(n), JSON.stringify(v));
const git = (args, cwd) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
const arg = (n) => (a.includes(n) ? a[a.indexOf(n) + 1] : undefined);
fs.appendFileSync(f("calls.log"), a.join(" ") + "\\n");
const k = a.slice(0, 2).join(" ");
if (a[0] === "--version") { console.log("gh fake"); process.exit(0); }
if (k === "pr list") {
	const prs = rd("prs.json", []).filter((p) => p.head === arg("--head"));
	if (a.includes("--jq")) { const m = prs.find((p) => p.state === "MERGED"); console.log(m ? JSON.stringify({ number: m.number, squashCommit: m.style === "squash" ? m.mergeCommit.oid : null, rebaseCommit: null, mergeCommit: m.style === "merge" ? m.mergeCommit.oid : null }) : "null"); }
	else console.log(JSON.stringify(prs));
	process.exit(0);
}
if (k === "pr create") {
	const prs = rd("prs.json", []);
	const n = prs.length + 7;
	prs.push({ number: n, state: "OPEN", url: "https://gh/pr/" + n, head: arg("--head"), headRefOid: git(["rev-parse", "HEAD"], process.cwd()), mergeCommit: null, title: arg("--title"), body: arg("--body") });
	wr("prs.json", prs);
	console.log("https://gh/pr/" + n);
	process.exit(0);
}
if (k === "pr view" && arg("--json") === "mergeable") { console.log(JSON.stringify({ mergeable: fs.existsSync(f("conflicting")) ? "CONFLICTING" : "MERGEABLE" })); process.exit(0); }
if (k === "pr view") {
	const script = rd("checks.json", null);
	if (!script) { console.log(JSON.stringify({ statusCheckRollup: [] })); process.exit(0); }
	const i = rd("checks.i", 0);
	wr("checks.i", i + 1);
	const conc = { pass: "SUCCESS", fail: "FAILURE", skipping: "SKIPPED", cancel: "CANCELLED" };
	const rows = script[Math.min(i, script.length - 1)].map((r) => ({ __typename: "CheckRun", name: r.name, status: r.bucket === "pending" ? "IN_PROGRESS" : "COMPLETED", conclusion: conc[r.bucket] || "", detailsUrl: r.link }));
	console.log(JSON.stringify({ statusCheckRollup: rows }));
	process.exit(0);
}
if (k === "pr merge") {
	if (fs.existsSync(f("mergefail"))) { console.error("GraphQL: At least 1 approving review is required"); process.exit(1); }
	const prs = rd("prs.json", []);
	const pr = prs.find((p) => p.number === Number(a[2]));
	const style = a[3].slice(2);
	const clone = fs.mkdtempSync(path.join(S, "clone-"));
	git(["clone", "-q", "-b", "main", process.env.GH_ORIGIN, clone]);
	const id = ["-c", "user.email=gh@gh", "-c", "user.name=gh"];
	if (style === "squash") { git(["merge", "--squash", "-q", "origin/" + pr.head], clone); git([...id, "commit", "-qm", "squash " + pr.head], clone); }
	else git([...id, "merge", "--no-ff", "-q", "-m", "Merge " + pr.head, "origin/" + pr.head], clone);
	git(["push", "-q", "origin", "main"], clone);
	Object.assign(pr, { state: "MERGED", style, headRefOid: git(["rev-parse", "origin/" + pr.head], clone), mergeCommit: { oid: git(["rev-parse", "HEAD"], clone) } });
	wr("prs.json", prs);
	process.exit(0);
}
if (k === "release create") { const r = rd("releases.json", {}); r[a[2]] = arg("--notes") || ""; wr("releases.json", r); process.exit(0); }
if (k === "release view") { const r = rd("releases.json", {}); if (!(a[2] in r)) process.exit(1); if (a.includes("--json")) console.log(r[a[2]]); process.exit(0); }
if (k === "run list" && arg("--commit")) {
	// the merge commit's CI, scripted per poll like checks.json (the last row set repeats); none started when absent
	const script = rd("commitruns.json", null);
	if (!script) { console.log("[]"); process.exit(0); }
	const i = rd("commitruns.i", 0);
	wr("commitruns.i", i + 1);
	const conc = { pass: "success", fail: "failure" };
	console.log(JSON.stringify(script[Math.min(i, script.length - 1)].map((r) => ({ name: r.name, status: r.bucket === "pending" ? "in_progress" : "completed", conclusion: conc[r.bucket] || "", url: r.link }))));
	process.exit(0);
}
if (k === "run list") { console.log("[]"); process.exit(0); }
console.error("unscripted gh call: " + a.join(" "));
process.exit(97);
`;

/** A versioned flow at implement whose origin is a bare repo the forge detection reads as GitHub, with the fake
 *  gh first on PATH and the CI wait on a fake clock. `done()` restores the process. */
async function publishFlow(slug: string, extra = "", call: string[] = ["--version=patch"]) {
	const f = await versionedFlow(slug, extra, call);
	const origin = mkdtempSync(path.join(tmpdir(), "devflow-github-origin-"));
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	const git = (args: string[], dir = f.repo) => execFileSync("git", ["-C", dir, "-c", "user.email=t@t", "-c", "user.name=t", ...args], { encoding: "utf8" }).trim();
	git(["remote", "add", "origin", origin]);
	git(["push", "-q", "origin", "main", "--tags"]);
	const bin = mkdtempSync(path.join(tmpdir(), "devflow-bin-"));
	const ghState = mkdtempSync(path.join(tmpdir(), "devflow-gh-"));
	writeFileSync(path.join(bin, "gh"), FAKE_GH);
	chmodSync(path.join(bin, "gh"), 0o755);
	const saved = { path: process.env.PATH, wait: { ...publishWait } };
	process.env.PATH = `${bin}:${process.env.PATH}`;
	process.env.GH_STATE = ghState;
	process.env.GH_ORIGIN = origin;
	let t = 0;
	publishWait.clock = () => t;
	publishWait.sleep = async (ms) => { t += ms; };
	const gh = (args: string[]) => execFileSync(path.join(bin, "gh"), args, { cwd: f.wt, encoding: "utf8" });
	const calls = () => (existsSync(path.join(ghState, "calls.log")) ? readFileSync(path.join(ghState, "calls.log"), "utf8") : "");
	const checks = (script: { name: string; bucket: string; link: string }[][] | null) => {
		rmSync(path.join(ghState, "checks.i"), { force: true });
		if (script) writeFileSync(path.join(ghState, "checks.json"), JSON.stringify(script));
		else rmSync(path.join(ghState, "checks.json"), { force: true });
	};
	const done = () => {
		process.env.PATH = saved.path;
		delete process.env.GH_STATE;
		delete process.env.GH_ORIGIN;
		Object.assign(publishWait, saved.wait);
	};
	/** walk to pre-release with the release call made, and the prep committed */
	const toRelease = async (call: string, ver: string | null) => {
		await f.flow(["verify"]);
		assert.match((await f.flow(["verify", "--confirmed", call])).content[0].text, /verified/i);
		await f.prep(ver);
	};
	return { ...f, origin, ghState, git, gh, calls, checks, done, toRelease };
}
const ck = (name: string, bucket: string) => ({ name, bucket, link: `https://ci/${name}` });

test("flow release publishes on GitHub: push, PR, CI, merge, tag and the release record in one call", async () => {
	const p = await publishFlow("pubone");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		p.checks([[ck("build", "pending")], [ck("build", "pass"), ck("lint", "skipping")]]);
		const r = await p.flow(["release"]);
		const text = r.content[0].text;
		assert.ok(!r.isError, text);
		assert.match(text, /release approved/);
		assert.match(text, /published: branch pushed · PR #7 opened \(body: the changelog entry\) · CI green \(2 checks\) · merged \(merge\) · no CI ran on the merge commit · tag v1\.0\.1 pushed/, text);
		assert.match(text, /release recorded as complete/);
		assert.match(text, /Release v1\.0\.1 body matches CHANGELOG\.md/, "the forge release carries the changelog entry");
		// a recorded release goes straight on to finish: here it stops at the reflection (no worker in the
		// fixture) — reported under the release, never as a failed release
		assert.match(text, /finish \(run straight after the release\) stopped — the release stands[\s\S]*closing reflection did not report/, text);
		assert.ok(p.state().finishStopped, "the stop is recorded on the state");
		assert.match(text, /report head \(paste as is\): \*\*✅ Released · `pubone`\*\* — 🔍 pre-release → 🏁 finish owed/, "the head says which gate ran and where it left the stage");
		const pr = JSON.parse(readFileSync(path.join(p.ghState, "prs.json"), "utf8"))[0];
		assert.equal(pr.title, "work", "the PR is titled after the newest commit that is more than release prep");
		assert.match(pr.body, /pubone ships/, "and carries the changelog entry");
		assert.equal(p.git(["rev-parse", "v1.0.1^{commit}"], p.origin), pr.mergeCommit.oid, "the tag is on the PR's merge commit");
		assert.equal(p.git(["cat-file", "-t", "v1.0.1"], p.origin), "tag", "an annotated tag");
		assert.ok(p.state().approvals.release, "the release is recorded");
		assert.match(p.calls(), /pr merge 7 --merge\n/, "merged in the playbook's style, number before the flag");
		assert.match((await p.flow(["release"])).content[0].text, /release already recorded/);
		markReflected(p.repo, "pubone"); // the fixture's bare flow check counted as friction; the reflection is not under test
		const fin = await p.flow(["finish", "--confirmed"]);
		assert.match(fin.content[0].text, /feature pubone done/, fin.content[0].text);
		assert.match(fin.content[0].text, /report head \(paste as is\): \*\*✅ Finished · `pubone`\*\* — 🏁 done/, "finish removed the state, and the head still names the flow");
	} finally {
		p.done();
	}
});

test("flow release finds a merge conflict before the push and the CI wait: a prep-only one is re-cut, a code one stops (gh#259)", async () => {
	const p = await publishFlow("pubconf");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		// a parallel flow merged first: its unreleased changelog line sits where this branch's entry goes
		const other = mkdtempSync(path.join(tmpdir(), "devflow-other-"));
		execFileSync("git", ["clone", "-q", p.origin, other]);
		writeFileSync(path.join(other, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n- another flow ships\n");
		p.git(["add", "-A"], other);
		p.git(["commit", "-qm", "another flow"], other);
		p.git(["push", "-q", "origin", "main"], other);
		// the forge's view: GitHub reporting the PR conflicting stops before the wait as well
		writeFileSync(path.join(p.ghState, "conflicting"), "");
		p.checks([[ck("build", "pass")]]);
		const r = await p.flow(["release"]);
		assert.match(r.content[0].text, /release prep re-cut: 1\.0\.1 → 1\.0\.1 \(patch past the newest tag, 1\.0\.0\); merged origin\/main — the release call stands, no question to ask/, r.content[0].text);
		const cl = readFileSync(path.join(p.wt, "CHANGELOG.md"), "utf8");
		assert.match(cl, /## \[Unreleased\]\n\n## \[1\.0\.1\][^\n]*\n\n- pubconf ships\n\n- another flow ships\n/, `main's pending line folds into the release entry:\n${cl}`);
		assert.match(r.content[0].text, /publish stopped — PR #7 has merge conflicts with main — the merge would be refused after the CI wait/, r.content[0].text);
		assert.match(p.calls(), /pr create/, "the branch merged clean locally, so the PR was opened");
		assert.doesNotMatch(p.calls(), /statusCheckRollup/, "the CI wait never started");
		rmSync(path.join(p.ghState, "conflicting"));
		const ok = await p.flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /PR #7 already open · CI green \(1 check\) · merged \(merge\) · no CI ran on the merge commit · tag v1\.0\.1 pushed/, ok.content[0].text);
	} finally {
		p.done();
	}
});

test("a conflict beyond the release literal is not re-cut: the merge is aborted and the gate refuses as before, naming why", async () => {
	const p = await publishFlow("pubcode");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		const other = mkdtempSync(path.join(tmpdir(), "devflow-other-"));
		execFileSync("git", ["clone", "-q", p.origin, other]);
		writeFileSync(path.join(other, "work.txt"), "another flow's text\n");
		writeFileSync(path.join(other, "VERSION"), "1.0.1\n");
		writeFileSync(path.join(other, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.1]\n\n- another\n");
		p.git(["add", "-A"], other);
		p.git(["commit", "-qm", "release 1.0.1"], other);
		p.git(["tag", "-a", "v1.0.1", "-m", "v1.0.1"], other);
		p.git(["push", "-q", "origin", "main", "refs/tags/v1.0.1"], other);
		p.checks([[ck("build", "pass")]]);
		const head = p.git(["rev-parse", "HEAD"], p.wt);
		const r = await p.flow(["release"]);
		assert.match(r.content[0].text, /release gate FAILED:\n- the release call is a patch release: VERSION must be 1\.0\.2[^\n]*\(the gate could not re-cut the release prep itself: conflicts beyond the release literal in work\.txt — merge origin\/main in and resolve those by hand, then re-run\)/, r.content[0].text);
		assert.equal(p.git(["rev-parse", "HEAD"], p.wt), head, "the aborted merge left the branch as it was");
		assert.equal(p.git(["status", "--porcelain"], p.wt), "", "and the worktree clean");
		assert.equal(execFileSync("git", ["ls-remote", p.origin, "refs/heads/feat/pubcode"], { encoding: "utf8" }).trim(), "", "nothing was pushed");
	} finally {
		p.done();
	}
});

test("a release another flow cut while this one waited moves the number: the gate re-cuts the prep, no question, and the tag reads the merged tree (bff-retry-after-close)", async () => {
	const p = await publishFlow("pubmove");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		const { budgetMs } = publishWait;
		publishWait.budgetMs = 30_000;
		p.checks([[ck("build", "pending")]]);
		const w = await p.flow(["release"]);
		assert.match(w.content[0].text, /release approved[\s\S]*publish waiting/, w.content[0].text);
		publishWait.budgetMs = budgetMs;
		assert.equal(p.state().releaseVersion, undefined, "Release? pinned no number");
		// a sync flow releases 1.0.1 first — the same number, a different tree
		const other = mkdtempSync(path.join(tmpdir(), "devflow-other-"));
		execFileSync("git", ["clone", "-q", "-b", "main", p.origin, other]);
		writeFileSync(path.join(other, "VERSION"), "1.0.1\n");
		writeFileSync(path.join(other, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.1]\n\n- a sync ships\n");
		p.git(["add", "-A"], other);
		p.git(["commit", "-qm", "release 1.0.1 (sync)"], other);
		p.git(["tag", "-a", "v1.0.1", "-m", "v1.0.1"], other);
		p.git(["push", "-q", "origin", "main", "refs/tags/v1.0.1"], other);
		p.checks([[ck("build", "pass")]]);
		// no question and no hand merge: the gate merges main in and cuts the prep one patch past the new tag
		const ok = await p.flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /release prep re-cut: 1\.0\.1 → 1\.0\.2 \(patch past the newest tag, 1\.0\.1\); merged origin\/main — the release call stands/, ok.content[0].text);
		assert.match(ok.content[0].text, /merged \(merge\) · no CI ran on the merge commit · tag v1\.0\.2 pushed/, ok.content[0].text);
		assert.equal(readFileSync(path.join(p.wt, "VERSION"), "utf8"), "1.0.2\n");
		assert.match(readFileSync(path.join(p.wt, "CHANGELOG.md"), "utf8"), /## \[Unreleased\]\n\n## \[1\.0\.2\][^\n]*\n\n- pubmove ships\n\n## \[1\.0\.1\]\n\n- a sync ships/, "both entries, ours above the release that took our number");
		const pr = JSON.parse(readFileSync(path.join(p.ghState, "prs.json"), "utf8"))[0];
		assert.equal(p.git(["rev-parse", "v1.0.2^{commit}"], p.origin), pr.mergeCommit.oid);
		assert.notEqual(p.git(["rev-parse", "v1.0.1^{commit}"], p.origin), pr.mergeCommit.oid, "the other flow's tag is untouched");
		assert.equal(p.state().releaseVersion, "1.0.2", "the version of record is the merged tree's");
		assert.match(ok.content[0].text, /release recorded as complete/);
		// after the tag, the call is closed
		const late = await p.flow(["bump", "minor", "--confirmed"]);
		assert.ok(late.isError && /cannot change after the tag/.test(late.content[0].text), late.content[0].text);
	} finally {
		p.done();
	}
});

test("a resumed publish takes the operator's changed call until the tag, and the merge-commit CI ignores a tag's own run", async () => {
	const p = await publishFlow("pubswap");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		const { budgetMs } = publishWait;
		publishWait.budgetMs = 30_000;
		p.checks([[ck("build", "pending")]]);
		await p.flow(["release"]);
		publishWait.budgetMs = budgetMs;
		const ask = await p.flow(["release", "--version=minor"]);
		assert.ok(ask.isError && /^NEEDS-OPERATOR Release call\? — change the release call from a patch release to a minor release/.test(ask.content[0].text), ask.content[0].text);
		assert.equal(p.state().versionChoice, "patch");
		p.checks([[ck("build", "pass")]]);
		const wrong = await p.flow(["release", "--version=minor", "--confirmed"]);
		// the prep follows the changed call: re-cut 1.0.1 → 1.1.0 by the gate, then published
		assert.ok(!wrong.isError, wrong.content[0].text);
		assert.match(wrong.content[0].text, /release call changed \(confirmed by operator instruction\): a minor release\npublished: release prep re-cut: 1\.0\.1 → 1\.1\.0[\s\S]*tag v1\.1\.0 pushed/, wrong.content[0].text);
	} finally {
		p.done();
	}
});

test("flow release tags only on a green merge-commit CI: red stops before the tag, running waits, green tags (gh#271)", async () => {
	const p = await publishFlow("pubtagci");
	const runs = (script: { name: string; bucket: string; link: string }[][]) => {
		rmSync(path.join(p.ghState, "commitruns.i"), { force: true });
		writeFileSync(path.join(p.ghState, "commitruns.json"), JSON.stringify(script));
	};
	const tagged = () => execFileSync("git", ["ls-remote", "--tags", p.origin, "v1.0.1"], { encoding: "utf8" }).trim() !== "";
	try {
		await p.toRelease("--version=patch", "1.0.1");
		p.checks([[ck("build", "pass")]]);
		runs([[ck("test", "pending")], [ck("test", "fail")]]);
		const red = await p.flow(["release"]);
		assert.match(red.content[0].text, /publish stopped — merge commit [0-9a-f]{9} checks failed — test: fail \(https:\/\/ci\/test\) — merged, but the tag was not cut: it would publish a red build/, red.content[0].text);
		assert.match(red.content[0].text, /done so far: [^\n]*merged \(merge\)/);
		assert.match(red.content[0].text, /re-run it \(gh run rerun --failed <run>\), then re-run flow release, which tags on green/);
		assert.ok(!tagged(), "no tag on a red merge commit");
		// the job re-ran: still going, then green — a re-run resumes at the tag step and waits
		const { budgetMs } = publishWait;
		publishWait.budgetMs = 30_000;
		runs([[ck("test", "pending")]]);
		const waiting = await p.flow(["release"]);
		assert.match(waiting.content[0].text, /publish waiting — merge commit [0-9a-f]{9} checks still running[^\n]*; the tag waits for it/, waiting.content[0].text);
		assert.ok(!tagged());
		publishWait.budgetMs = budgetMs;
		runs([[ck("test", "pass")]]);
		const ok = await p.flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /PR #7 already merged · merge-commit CI green \(1 check\) · tag v1\.0\.1 pushed/, ok.content[0].text);
		assert.ok(tagged());
	} finally {
		p.done();
	}
});

test("tagWait = none tags right after the merge, as before", async () => {
	const p = await publishFlow("pubnowait", "tagWait = none\n");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		p.checks([[ck("build", "pass")]]);
		writeFileSync(path.join(p.ghState, "commitruns.json"), JSON.stringify([[ck("test", "fail")]]));
		const ok = await p.flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /merged \(merge\) · tag v1\.0\.1 pushed/, "no merge-commit wait at all");
	} finally {
		p.done();
	}
});

test("a repo with a PR template gets an authored PR body: release refuses without one, then opens the PR with it (gh#240)", async () => {
	const p = await publishFlow("pubtpl");
	try {
		mkdirSync(path.join(p.wt, ".github"), { recursive: true });
		writeFileSync(path.join(p.wt, ".github", "pull_request_template.md"), "## What changed\n\n## Verified over\n");
		commitWt(p.repo, "pubtpl", "pr template");
		await p.toRelease("--version=patch", "1.0.1");
		p.checks([[ck("build", "pass")]]);
		const refused = await p.flow(["release"]);
		assert.ok(refused.isError);
		assert.match(refused.content[0].text, /pull-request template \(\.github\/pull_request_template\.md\) and no PR body is written[\s\S]*Write \.dev-flow\/pubtpl\/pr-body\.md/, refused.content[0].text);
		assert.doesNotMatch(p.calls(), /pr create/, "nothing reached the forge");
		writeFileSync(path.join(p.repo, ".dev-flow", "pubtpl", "pr-body.md"), "# Pubtpl ships the whole feature\n\n## What changed\npubtpl ships\n\n## Verified over\nabc1234\n");
		const r = await p.flow(["release"]);
		assert.ok(!r.isError, r.content[0].text);
		assert.match(r.content[0].text, /PR #7 opened \(body: your pr-body\.md\)/);
		const pr = JSON.parse(readFileSync(path.join(p.ghState, "prs.json"), "utf8"))[0];
		assert.match(pr.body, /## Verified over\nabc1234/, "the authored body is the PR body");
		assert.equal(pr.title, "Pubtpl ships the whole feature", "the authored body's # heading titles the PR, not the newest commit");
		assert.doesNotMatch(pr.body, /# Pubtpl ships/, "and the body does not repeat it");
	} finally {
		p.done();
	}
});

test("flow release resumes: CI still running, then a re-run finishes without repeating a step", async () => {
	const p = await publishFlow("pubwait");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		p.checks([[ck("build", "pending")]]);
		const w = await p.flow(["release"]);
		assert.equal(w.isError, true);
		assert.match(w.content[0].text, /release approved[\s\S]*publish waiting — PR #7 checks still running after 30 min \(build\)/, w.content[0].text);
		assert.match(w.content[0].text, /re-run flow release to keep waiting/);
		assert.equal(p.state().stage, "release", "Release? is not asked again");
		assert.match((await p.flow(["status"])).content[0].text, /flow release publishes/, "the hint names the gate, not hand-run steps");
		p.checks([[ck("build", "fail")]]);
		const red = await p.flow(["release"]);
		assert.match(red.content[0].text, /publish stopped — PR #7 checks failed — build: fail \(https:\/\/ci\/build\)/, red.content[0].text);
		assert.match(red.content[0].text, /done so far: branch already on origin · PR #7 already open/);
		p.checks([[ck("build", "pass")]]);
		const ok = await p.flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /published: branch already on origin · PR #7 already open · CI green \(1 check\) · merged \(merge\) · no CI ran on the merge commit · tag v1\.0\.1 pushed/, ok.content[0].text);
		assert.equal((p.calls().match(/^pr create /gm) ?? []).length, 1, "one PR, however many runs");
	} finally {
		p.done();
	}
});

test("flow release: a merge the forge refuses stops it; a PR merged by hand is accepted and tagged at its merge commit", async () => {
	const p = await publishFlow("pubhand");
	try {
		await p.toRelease("--version=patch", "1.0.1");
		p.checks(null); // a repo with no CI: the gate looks for a minute, then merges
		writeFileSync(path.join(p.ghState, "mergefail"), "");
		const refused = await p.flow(["release"]);
		assert.equal(refused.isError, true);
		assert.match(refused.content[0].text, /publish stopped — merging PR #7 failed \(--merge\):[\s\S]*approving review is required/, refused.content[0].text);
		assert.match(refused.content[0].text, /no CI checks on the PR/);
		rmSync(path.join(p.ghState, "mergefail"));
		p.gh(["pr", "merge", "7", "--merge"]); // the operator merges it on the forge
		// and another flow lands on main before the tag is cut
		const other = mkdtempSync(path.join(tmpdir(), "devflow-other-"));
		execFileSync("git", ["clone", "-q", "-b", "main", p.origin, other]);
		writeFileSync(path.join(other, "later.txt"), "later\n");
		p.git(["add", "-A"], other);
		p.git(["commit", "-qm", "a parallel flow"], other);
		p.git(["push", "-q", "origin", "main"], other);
		const ok = await p.flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /published: PR #7 already merged · no CI ran on the merge commit · tag v1\.0\.1 pushed/, ok.content[0].text);
		const pr = JSON.parse(readFileSync(path.join(p.ghState, "prs.json"), "utf8"))[0];
		assert.equal(p.git(["rev-parse", "v1.0.1^{commit}"], p.origin), pr.mergeCommit.oid, "the tag is the PR's merge commit");
		assert.notEqual(p.git(["rev-parse", "main"], p.origin), pr.mergeCommit.oid, "not the tip a parallel flow moved");
	} finally {
		p.done();
	}
});

test("flow release: merge unreleased publishes without a tag, and publish = manual leaves the steps to the agent", async () => {
	const p = await publishFlow("pubnov");
	try {
		await p.toRelease("--no-version", null);
		p.checks([[ck("build", "pass")]]);
		const r = await p.flow(["release"]);
		assert.ok(!r.isError, r.content[0].text);
		assert.match(r.content[0].text, /published: branch pushed · PR #7 opened \(body: the changelog entry\) · CI green \(1 check\) · merged \(merge\)\n/, r.content[0].text);
		assert.equal(p.git(["tag", "-l"], p.origin), "v1.0.0", "no tag was cut");
		assert.doesNotMatch(p.calls(), /release create/, "and no forge release");
	} finally {
		p.done();
	}
	const m = await publishFlow("pubman", "publish = manual\n");
	try {
		await m.toRelease("--version=patch", "1.0.1");
		const r = await m.flow(["release"]);
		assert.match(r.content[0].text, /release approved[\s\S]*next: publish: push the branch, open the PR/, r.content[0].text);
		assert.equal(m.calls(), "", "the gate never called gh");
		assert.equal(m.state().publish, undefined);
	} finally {
		m.done();
	}
});

test("flow abort --purge removes a dropped feature on the operator's word and leaves origin alone", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const branch: unknown[] = [{ type: "message", message: { role: "user" } }];
	const ctx = { ...makeCtx(repo), sessionManager: { getBranch: () => branch, getSessionId: () => "sess-purge", getSessionFile: () => undefined, getSessionDir: () => repo } };
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	const origin = mkdtempSync(path.join(tmpdir(), "devflow-origin-"));
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	execFileSync("git", ["-C", repo, "remote", "add", "origin", origin]);
	execFileSync("git", ["-C", repo, "push", "-q", "origin", "main"]);
	await walkToImplement(flow, repo, "drop");
	const wt = path.join(repo, ".dev-flow", "drop", "worktree");
	execFileSync("git", ["-C", wt, "push", "-q", "origin", "feat/drop"]);
	writeFileSync(path.join(wt, "scratch.txt"), "not committed\n");
	const plain = await flow(["abort", "drop"]);
	assert.match(plain.content[0].text, /flow abort drop --purge --confirmed on their word/, "a plain abort keeps everything and names the purge");
	assert.ok(existsSync(wt));
	const ask = await flow(["abort", "drop", "--purge"]);
	assert.match(ask.content[0].text, /^NEEDS-OPERATOR Purge\? — purging drop removes for good: 1 commit\(s\) on feat\/drop that are not on main, 1 uncommitted path\(s\) in the worktree, the plan and state in \.dev-flow\/drop\//, ask.content[0].text);
	assert.match(ask.content[0].text, /origin\/feat\/drop is left alone/);
	const self = await flow(["abort", "drop", "--purge", "--confirmed"]);
	assert.match(self.content[0].text, /no operator message since flow abort asked/, "the agent cannot answer Purge? itself");
	assert.ok(existsSync(wt), "nothing was removed");
	branch.push({ type: "message", message: { role: "user" } });
	const gone = await flow(["abort", "drop", "--purge", "--confirmed"]);
	assert.match(gone.content[0].text, /purged drop — worktree removed, branch feat\/drop deleted; \.dev-flow\/drop\/ removed/, gone.content[0].text);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "drop")), "the feature folder is gone");
	assert.equal(execFileSync("git", ["-C", repo, "branch", "--list", "feat/drop"], { encoding: "utf8" }).trim(), "", "the local branch is gone");
	assert.match(execFileSync("git", ["-C", origin, "branch", "--list", "feat/drop"], { encoding: "utf8" }), /feat\/drop/, "origin keeps its branch");
});

test("devInstance = per-flow: each verify reserves its own instance, waits when all are taken, brings it down on the Verified? answer; a re-verify brings it back", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const port = 43000 + Math.floor(Math.random() * 2000);
	const down = path.join(repo, "..", `${path.basename(repo)}-down`);
	await flow([
		"init",
		"--write",
		`# dev-flow\n\n## implement\n\n\`\`\`flow\ntest = node --version\nhealth = node --version\nport = ${port}\ndevInstance = per-flow\nmaxInstances = 2\ninstanceMem = 1K\ndevLockWait = 1\ndev = echo "$DEV_FLOW_PORT$DEV_FLOW_SUFFIX $DEV_FLOW_DATA" > dev-port && touch "$DEV_FLOW_DATA/seeded"\ndevDown = echo $DEV_FLOW_PORT >> ${down}\n\`\`\`\n\n## release\n\n\`\`\`flow\nmerge = merge\n\`\`\`\n`,
	]);
	trackPlaybook(repo);
	writeFileSync(path.join(repo, ".git", "info", "exclude"), "dev-port\n");
	const dp = (slug: string) => readFileSync(path.join(repo, ".dev-flow", slug, "worktree", "dev-port"), "utf8").trim().split(" ");
	const data = (slug: string) => path.join(repo, ".dev-flow", slug, "dev-data");
	const reg = () => JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dev-ports.json"), "utf8"));
	await walkToImplement(flow, repo, "pa");
	// flow check does not probe health: nothing of this flow is up outside verify
	assert.match((await flow(["check"])).content[0].text, /health: not run here/);
	const a = await flow(["verify"]);
	assert.ok(!a.isError, a.content[0].text);
	assert.match(a.content[0].text, new RegExp(`reserved port ${port} for this flow's own instance`));
	assert.match(a.content[0].text, /brought down on your answer/);
	assert.deepEqual(dp("pa"), [`${port}-pa`, data("pa")], "the first port is the flow's own too: a suffix and its own data");
	assert.ok(existsSync(path.join(data("pa"), "seeded")));
	await walkToImplement(flow, repo, "pb");
	const b = await flow(["verify"]);
	assert.ok(!b.isError, b.content[0].text);
	assert.equal(dp("pb")[0], `${port + 1}-pb`, "the next instance of the range, nothing of pa's touched");
	assert.equal(dp("pa")[0], `${port}-pa`);
	// both instances taken: the third waits (devLockWait 1s) and never replaces anyone's review
	await walkToImplement(flow, repo, "pc");
	const c = await flow(["verify"]);
	assert.ok(c.isError, c.content[0].text);
	assert.match(c.content[0].text, /no review instance is free after 1s[\s\S]*pa on port[\s\S]*pb on port/);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "pc", "worktree", "dev-port")));
	// pa's answer: verified, the instance goes down, its data goes, the slot frees
	await flow(["use", "pa"]);
	const va = await flow(["verify", "--confirmed"]);
	assert.match(va.content[0].text, /entering pre-release/, va.content[0].text);
	assert.match(va.content[0].text, new RegExp(`dev instance on port ${port} stopped`));
	assert.deepEqual(readFileSync(down, "utf8").trim().split("\n"), [`${port}`]);
	assert.ok(!existsSync(data("pa")), "the throwaway data is removed");
	assert.equal(reg()[String(port)], undefined, "the reservation is released");
	// pc now gets the freed instance
	await flow(["use", "pc"]);
	const c2 = await flow(["verify"]);
	assert.ok(!c2.isError, c2.content[0].text);
	assert.equal(dp("pc")[0], `${port}-pc`);
	// pb answers; then pa's review fixes need another look: a re-verify brings an instance back up and down again
	await flow(["use", "pb"]);
	await flow(["verify", "--confirmed"]);
	await flow(["use", "pa"]);
	writeFileSync(path.join(repo, ".dev-flow", "pa", "worktree", "fix.txt"), "fix\n");
	commitWt(repo, "pa", "fix: what the review found");
	const re = await flow(["verify"]);
	assert.ok(!re.isError, re.content[0].text);
	assert.match(re.content[0].text, /a re-verify over the review fixes[\s\S]*changed since Verified\?: [0-9a-f]{7} fix: what the review found/);
	assert.equal(dp("pa")[0], `${port + 1}-pa`, "a free instance again");
	const reOk = await flow(["verify", "--confirmed"]);
	assert.match(reOk.content[0].text, /re-verified[\s\S]*stopped/, reOk.content[0].text);
	assert.equal(reg()[String(port + 1)], undefined);
	rmSync(down, { force: true });
});

test("verify deploys what the change needs: nothing for docs, devFull for fullDeployPaths, the plan's flow-verify raises it and its steps are in Verified?", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\ndev = touch dev-up\ndevFull = touch full-up\nfullDeployPaths = infra/**\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	trackPlaybook(repo);
	writeFileSync(path.join(repo, ".git", "info", "exclude"), "dev-up\nfull-up\n");
	const up = (slug: string, f: string) => existsSync(path.join(repo, ".dev-flow", slug, "worktree", f));
	// docs only: nothing deployed, and the answer records without a deploy
	await walkToImplement(flow, repo, "dd", "docs/guide.md", "# guide\n");
	const d = await flow(["verify"]);
	assert.ok(!d.isError, d.content[0].text);
	assert.match(d.content[0].text, /nothing was deployed: this change needs no running app[\s\S]*deploy scope: none — every changed path needs no deploy \(docs\/guide\.md\)/);
	assert.ok(!up("dd", "dev-up"));
	const dc = await flow(["verify", "--confirmed"]);
	assert.match(dc.content[0].text, /entering pre-release/, dc.content[0].text);
	assert.ok(!up("dd", "dev-up"), "the answer is recorded without a deploy nobody needs");
	// a change to what the full rebuild builds runs devFull
	await walkToImplement(flow, repo, "ff", "infra/pin.txt", "2.0\n");
	const f = await flow(["verify"]);
	assert.match(f.content[0].text, /devFull ran \(touch full-up\)/, f.content[0].text);
	assert.ok(up("ff", "full-up") && !up("ff", "dev-up"));
	// the plan raises the scope, and its steps are what the operator is asked over
	await walkToImplement(flow, repo, "pp");
	writeFileSync(path.join(repo, ".dev-flow", "pp", "plan", "plan.md"), "# plan\n\n## Verify\n\n```flow-verify\ndeploy = full\nprofiles = google\n- [ ] open Settings and see the new field\n- [ ] save; issue #12 stays fixed\n```\n");
	const p = await flow(["verify", "--replace"]); // one shared stack here, held by ff's review: the operator's word
	assert.match(p.content[0].text, /devFull ran/, p.content[0].text);
	assert.match(p.content[0].text, /the operator checks \(plan's flow-verify\): 1\. open Settings and see the new field 2\. save; issue #12 stays fixed/);
	assert.match(p.content[0].text, /deploy scope: full — the plan's flow-verify says deploy = full/);
});

test("every code plan is a spec: Approve? refuses a plan without its sections, requirements or typed verify steps", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", "# dev-flow\n\n## implement\n\n```flow\ntest = node --version\n```\n\n## release\n\n```flow\nmerge = merge\n```\n"]);
	await flow(["start", "vs"]);
	const planMd = path.join(repo, ".dev-flow", "vs", "plan", "plan.md");
	mkdirSync(path.dirname(planMd), { recursive: true });
	writeFileSync(planMd, "# plan\n\nDo it.\n");
	const bare = await flow(["approve", "--confirmed"]);
	assert.ok(bare.isError && /plan\.md lacks ## Goal, ## Requirements/.test(bare.content[0].text), bare.content[0].text);
	writeFileSync(planMd, MIN_PLAN.replace(/```flow-verify[\s\S]*```\n/, ""));
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /plan\.md has no flow-verify block/);
	writeFileSync(planMd, spec({ deploy: "sometimes" }));
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /deploy = sometimes is not none, app or full/);
	writeFileSync(planMd, spec({ reqs: ["R1. the new button shows on Settings", "R2. old chats still open"], steps: ["look R1: the new button shows on Settings"] }));
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /R2 has no verify step/);
	writeFileSync(planMd, spec({ reqs: ["R1. the new button shows on Settings", "R2. old chats still open"], steps: ["look R1: the new button shows on Settings", "look R2: an old chat opens"] }));
	const ok = await flow(["approve", "--confirmed"]);
	assert.ok(!ok.isError, ok.content[0].text);
	assert.match(ok.content[0].text, /every verify step is a look or a defer/, "advice, not a refusal");
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "vs", "state.json"), "utf8"));
	assert.deepEqual(st.approvedReqs, { R1: "the new button shows on Settings", R2: "old chats still open" });
});

/** start → a spec plan with these steps → approved → one commit → reviewed: a flow ready for flow verify. */
async function walkSpec(flow: (a: string[]) => Promise<{ content: [{ text: string }]; isError?: boolean }>, repo: string, slug: string, plan: string, call: string[] = []) {
	await flow(["start", slug]);
	mkdirSync(path.join(repo, ".dev-flow", slug, "plan"), { recursive: true });
	writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), plan);
	const ap = await flow(["approve", "--confirmed", ...call]);
	assert.ok(!ap.isError, ap.content[0].text);
	await flow(["check"]);
	writeFileSync(path.join(repo, ".dev-flow", slug, "worktree", "work.txt"), `${slug}\n`);
	commitWt(repo, slug);
	await flow(["review", "done", "PASS"]);
}

test("verify runs the plan's run and test steps itself, records them in verify.md, and asks Verified? only over the looks", async () => {
	const pi = makePi({ review: false });
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	const plan = spec({ reqs: ["R1. work.txt names the flow", "R2. it shows in the app", "R3. it works on the operator's stack"], steps: ["run R1: grep -q sv work.txt && echo found it", "test R1: work.txt › sv", "look R2: the app shows it", "defer R3 (needs the operator's stack): it shows there too"] });
	await walkSpec(flow, repo, "sv", plan);
	const ask = await flow(["verify"]);
	const t = ask.content[0].text;
	assert.match(t, /NEEDS-OPERATOR Verified\?/, t);
	assert.match(t, /the operator checks \(plan's flow-verify\): 1\. look R2: the app shows it —/);
	assert.doesNotMatch(t, /1\. run R1/, "a step the gate ran is not the operator's");
	assert.match(t, /not checked here \(carried to Release\? as owed\): defer R3 \(needs the operator's stack\): it shows there too/);
	assert.match(t, /plan steps: 2 run\/test step\(s\) pass/);
	const rec = readFileSync(path.join(repo, ".dev-flow", "sv", "verify.md"), "utf8");
	assert.match(rec, /Verified\? asked\n\n- \[x\] run R1: grep -q sv work\.txt && echo found it — pass\n {6}> found it\n- \[x\] test R1: work\.txt › sv — found \(flow check ran it\)\n- \[ \] look R2: the app shows it — asked\n- \[ \] defer R3 \(needs the operator's stack\): it shows there too — deferred/);
	const ok = await flow(["verify", "--confirmed"]);
	assert.ok(!ok.isError, ok.content[0].text);
	assert.match(ok.content[0].text, /owed checks \(named at Release\?, in the PR and at finish\): deferred — needs the operator's stack: R3 it shows there too/);
	assert.match(ok.content[0].text, /plan steps: 2 run\/test step\(s\) passed over this tree already — not rerun/);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "sv", "state.json"), "utf8"));
	assert.deepEqual(st.verifyChecks.map((c: { result: string }) => c.result), ["pass", "pass", "looked", "deferred"]);
	assert.match(readFileSync(path.join(repo, ".dev-flow", "sv", "verify.md"), "utf8"), /Verified \(confirmed by operator instruction\)\n\n[\s\S]*- \[x\] look R2: the app shows it — looked/);
	const rel = await flow(["release"]);
	assert.match(rel.content[0].text, /owed checks nobody made in this flow[^:]*: deferred — needs the operator's stack: R3 it shows there too|Owed checks, shipping unchecked: deferred — needs the operator's stack: R3 it shows there too/, rel.content[0].text);
});

test("a failing run step or a missing test refuses before Verified? is asked; --failed records the operator's no and keeps the flow in implement", async () => {
	const pi = makePi({ review: false });
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkSpec(flow, repo, "sf", spec({ reqs: ["R1. a", "R2. b"], steps: ["run R1: echo nope; exit 3", "test R2: test/missing.test.ts › b", "look R1,R2: see it"] }));
	const bad = await flow(["verify"]);
	assert.ok(bad.isError);
	assert.match(bad.content[0].text, /verify gate FAILED — plan step failed — run R1: echo nope; exit 3:[\s\S]*nope/);
	assert.doesNotMatch(bad.content[0].text, /NEEDS-OPERATOR/);
	assert.match(readFileSync(path.join(repo, ".dev-flow", "sf", "verify.md"), "utf8"), /plan steps FAILED — Verified\? not asked\n\n- \[ \] run R1: echo nope; exit 3 — FAILED/);
	const planMd = path.join(repo, ".dev-flow", "sf", "plan", "plan.md");
	writeFileSync(planMd, readFileSync(planMd, "utf8").replace("echo nope; exit 3", "true"));
	assert.match((await flow(["verify"])).content[0].text, /plan step failed — test R2: test\/missing\.test\.ts › b: test\/missing\.test\.ts is not in the tree/);
	writeFileSync(planMd, readFileSync(planMd, "utf8").replace("test R2: test/missing.test.ts › b", "test R2: work.txt › nope"));
	assert.match((await flow(["verify"])).content[0].text, /plan step failed — test R2: work\.txt › nope: work\.txt has no test named "nope"/);
	// a describe › test path, as a runner prints it, passes when each part is in the file
	writeFileSync(planMd, readFileSync(planMd, "utf8").replace("test R2: work.txt › nope", "test R2: work.txt › sf › sf"));
	assert.match((await flow(["verify"])).content[0].text, /NEEDS-OPERATOR Verified\?/);
	const no = await flow(["verify", "--failed=R2: nothing shows"]);
	assert.ok(!no.isError, no.content[0].text);
	assert.match(no.content[0].text, /the operator's look failed — R2: nothing shows\. Still in implement/);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "sf", "state.json"), "utf8"));
	assert.equal(st.stage, "implement");
	assert.equal(st.pendingAsk, undefined);
	assert.match(readFileSync(path.join(repo, ".dev-flow", "sf", "verify.md"), "utf8"), /the operator's look FAILED\n\n- \[ \] R2: nothing shows — failed \(operator\)/);
});

test("a yolo answers Verified? without looking: the looks are owed, and Release? and the PR body name them", async () => {
	const pi = makePi({ review: false });
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkSpec(flow, repo, "sy", spec({ steps: ["look R1: Settings shows it"] }), ["--yolo"]);
	const v = await flow(["verify"]);
	assert.ok(!v.isError, v.content[0].text);
	assert.match(v.content[0].text, /verified \(yolo: pre-confirmed\)[\s\S]*owed checks \(named at Release\?, in the PR and at finish\): not looked at \(yolo\): R1 Settings shows it/);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "sy", "state.json"), "utf8"));
	assert.deepEqual(st.verifyChecks, [{ kind: "look", reqs: ["R1"], text: "Settings shows it", result: "owed" }]);
	assert.match(verificationSection(st), /## Verification\n\n- \[ \] look R1: Settings shows it — \*\*owed\*\* — nobody looked \(yolo\)/);
	assert.match(readFileSync(path.join(repo, ".dev-flow", "sy", "verify.md"), "utf8"), /- \[ \] look R1: Settings shows it — owed: nobody looked \(yolo\)/);
});

test("a yolo given AT Verified? answers it without a look: the looks are owed and the word is the yolo's", async () => {
	const pi = makePi({ review: false });
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkSpec(flow, repo, "yh", spec({ steps: ["look R1: Settings shows it"] }));
	assert.match((await flow(["verify"])).content[0].text, /NEEDS-OPERATOR Verified\?/);
	const v = await flow(["verify", "--yolo", "--confirmed"]);
	assert.ok(!v.isError, v.content[0].text);
	assert.match(v.content[0].text, /verified \(yolo at Verified\?: answered without a look — the looks are owed\)[\s\S]*owed checks \(named at Release\?, in the PR and at finish\): not looked at \(yolo\): R1 Settings shows it/);
	const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "yh", "state.json"), "utf8"));
	assert.deepEqual(st.verifyChecks, [{ kind: "look", reqs: ["R1"], text: "Settings shows it", result: "owed" }]);
	assert.equal(st.verifiedBy, "yolo");
});

test("requirements changed after Approve? are named at Verified?; a flow approved before kinds existed still verifies", async () => {
	const pi = makePi({ review: false });
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkSpec(flow, repo, "sd", spec({ reqs: ["R1. one", "R2. two"], steps: ["look R1,R2: see both"] }));
	const planMd = path.join(repo, ".dev-flow", "sd", "plan", "plan.md");
	writeFileSync(planMd, spec({ reqs: ["R1. one, and more", "R3. three (added mid-stage)"], steps: ["look R1,R3: see them in $DEV_FLOW_INSTANCE", "open the old screen"] }));
	const t = (await flow(["verify"])).content[0].text;
	assert.match(t, /requirements changed since Approve\? \(added R3; reworded R1; dropped R2\)/, t);
	assert.match(t, /1\. look R1,R3: see them in sd 2\. open the old screen/, "an untyped step from an older plan is asked as a look; $DEV_FLOW_* reads as it resolved");
});

test("behaviour committed after the review re-arms it before Verified?; docs after it do not", async () => {
	const pi = makePi({ review: false });
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	trackPlaybook(repo);
	await walkToImplement(flow, repo, "rr");
	await flow(["review", "done", "PASS"]);
	const wt = path.join(repo, ".dev-flow", "rr", "worktree");
	mkdirSync(path.join(wt, "docs"), { recursive: true });
	writeFileSync(path.join(wt, "docs", "note.md"), "a note\n");
	commitWt(repo, "rr", "docs: note");
	const docsOnly = await flow(["verify"]);
	assert.ok(!docsOnly.isError, docsOnly.content[0].text);
	writeFileSync(path.join(wt, "feature.ts"), "export const x = 1;\n");
	commitWt(repo, "rr", "feat: added mid-verify");
	const re = await flow(["verify"]);
	assert.ok(re.isError, re.content[0].text);
	assert.match(re.content[0].text, /commits since the review \([0-9a-f]{7}\) change feature\.ts — the review covers the tree it read/);
	await flow(["review", "done", "PASS — feature.ts reviewed"]);
	assert.ok(!(await flow(["verify"])).isError);
});

/** Write an OpenSpec change into a feature's plan/ (replacing what is there). */
function writeChange(repo: string, slug: string, files: Record<string, string>) {
	const dir = path.join(repo, ".dev-flow", slug, "plan");
	rmSync(dir, { recursive: true, force: true });
	for (const [f, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		writeFileSync(path.join(dir, f), text);
	}
}

test("specs = openspec: init sets OpenSpec up, Approve? validates the change, spec sync folds it into the committed baseline", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const init = await flow(["init", "--write", TEST_MD.replace("## implement", "## plan\n\n```flow\nspecs = openspec\n```\n\n## implement"), "--track"]);
	assert.ok(!init.isError, init.content[0].text);
	assert.ok(existsSync(path.join(repo, "openspec", "config.yaml")), `openspec init ran: ${init.content[0].text}`);
	assert.match(readFileSync(path.join(repo, ".gitignore"), "utf8"), /^openspec\/changes\/$/m);
	const tracked = execFileSync("git", ["-C", repo, "ls-files"], { encoding: "utf8" });
	assert.match(tracked, /^openspec\/config\.yaml$/m, "the setup was committed with the playbook");
	assert.doesNotMatch(tracked, /^openspec\/changes\//m);

	await flow(["start", "dark"]);
	const st0 = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dark", "state.json"), "utf8"));
	assert.equal(st0.specs, "openspec", "the flow plans as OpenSpec for its whole life");
	// dev-flow's own check: a requirement the verify block never names
	writeChange(repo, "dark", change({ reqs: ["Theme selection", "Theme persistence"], steps: ['look "Theme selection": it toggles'] }));
	const cov = await flow(["approve", "--confirmed"]);
	assert.ok(cov.isError && /"ui-theme\/Theme persistence" has no verify step/.test(cov.content[0].text), cov.content[0].text);
	// openspec validate --strict: a requirement with no scenario
	const files = change({ reqs: ["Theme selection", "Theme persistence"] });
	files["specs/ui-theme/spec.md"] = files["specs/ui-theme/spec.md"].replace(/#### Scenario: Theme persistence works\n- \*\*WHEN\*\* the user asks for it\n- \*\*THEN\*\* it happens\n/, "");
	writeChange(repo, "dark", files);
	const noScen = await flow(["approve", "--confirmed"]);
	assert.ok(noScen.isError && /openspec validate: .*Theme persistence.*scenario/.test(noScen.content[0].text), noScen.content[0].text);
	assert.ok(!existsSync(path.join(repo, "openspec", "changes", "dark")), "validation never stages into the repo's own openspec/changes/");
	writeChange(repo, "dark", change({ reqs: ["Theme selection", "Theme persistence"] }));
	const ok = await flow(["approve", "--confirmed"]);
	assert.ok(!ok.isError, ok.content[0].text);
	const st1 = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dark", "state.json"), "utf8"));
	assert.deepEqual(Object.keys(st1.approvedReqs), ["ui-theme/Theme selection", "ui-theme/Theme persistence"]);

	// the guard: the baseline is written by flow spec sync alone
	const guard = pi.handlers.tool_call[0];
	const wt = path.join(repo, ".dev-flow", "dark", "worktree");
	const g = await guard({ toolName: "write", input: { path: path.join(wt, "openspec", "specs", "ui-theme", "spec.md"), content: "x" } }, ctx);
	assert.ok(g?.block && /flow spec sync/.test(g.reason ?? ""), JSON.stringify(g));
	const gb = await guard({ toolName: "bash", input: { command: `cd ${wt} && openspec archive dark --yes`, timeout: 60 } }, ctx);
	assert.ok(gb?.block, JSON.stringify(gb));

	assert.match(specSyncOwed(repo, st1) ?? "", /not folded into the baseline yet/);
	writeFileSync(path.join(wt, "work.txt"), "dark\n");
	commitWt(repo, "dark");
	await flow(["check"]);
	await flow(["review", "done", "PASS"]);
	const ver = await flow(["verify"]);
	assert.match(ver.content[0].text, /Verified\?[\s\S]*1 of 1 task open in plan\/tasks\.md: 1\.1 Add the toggle[^—]*\(tick what landed; flow spec sync refuses while any is open\)/, ver.content[0].text);
	const open = await flow(["spec", "sync"]);
	assert.ok(open.isError);
	assert.match(open.content[0].text, /1 of 1 task open in plan\/tasks\.md: 1\.1 Add the toggle/, "archive --yes would fold over it: the gate refuses");
	const tf = path.join(repo, ".dev-flow", "dark", "plan", "tasks.md");
	writeFileSync(tf, readFileSync(tf, "utf8").replace("- [ ] 1.1", "- [x] 1.1"));
	const sync = await flow(["spec", "sync"]);
	assert.ok(!sync.isError, sync.content[0].text);
	assert.match(sync.content[0].text, /spec sync: 2 added — committed/);
	const baseline = readFileSync(path.join(wt, "openspec", "specs", "ui-theme", "spec.md"), "utf8");
	assert.match(baseline, /### Requirement: Theme persistence/);
	assert.equal(execFileSync("git", ["-C", wt, "status", "--porcelain"], { encoding: "utf8" }).trim(), "", "the fold is committed, the staged change gone");
	assert.match(execFileSync("git", ["-C", wt, "log", "-1", "--format=%s"], { encoding: "utf8" }), /spec: fold dark into the OpenSpec baseline/);
	assert.doesNotMatch(execFileSync("git", ["-C", wt, "ls-files"], { encoding: "utf8" }), /openspec\/changes\//);
	const st2 = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dark", "state.json"), "utf8"));
	assert.equal(specSyncOwed(repo, st2), null);
	// a second sync folds from the default branch's baseline again — never ADDED twice
	const again = await flow(["spec", "sync"]);
	assert.ok(!again.isError, again.content[0].text);
	assert.match(again.content[0].text, /nothing to commit/);
	// a note added to tasks.md or a reworded proposal after the fold leaves it standing: only the deltas are folded
	writeFileSync(tf, `${readFileSync(tf, "utf8")}\nNote: the toggle landed in work.txt.\n`);
	const pf = path.join(repo, ".dev-flow", "dark", "plan", "proposal.md");
	writeFileSync(pf, readFileSync(pf, "utf8").replace("Users want dark mode at night.", "Users want dark mode after sunset."));
	assert.equal(specSyncOwed(repo, st2), null, "tasks.md and proposal.md are not what the fold reads");
	// the change moves after the fold: release would refuse until it is folded again
	writeChange(repo, "dark", change({ reqs: ["Theme selection", "Theme persistence"], text: "The app SHALL follow the system theme." }));
	assert.match(specSyncOwed(repo, st2) ?? "", /moved since flow spec sync/);
	assert.match((await flow(["spec"])).content[0].text, /moved since flow spec sync/);

	// context sections: the CLI drops them (and --strict refuses Where it lives), so dev-flow folds them itself
	const ctxFiles = change({ reqs: ["Theme selection", "Theme persistence"] });
	ctxFiles["specs/ui-theme/spec.md"] = ctxFiles["specs/ui-theme/spec.md"]
		.replace("Lets users pick a light or dark look for the whole app.", "Lets users pick a light, dark or system look for the whole app.")
		.replace("## ADDED Requirements", "## Where it lives\n\n- `web/src/theme.ts` — the theme context\n\n## ADDED Requirements");
	ctxFiles["tasks.md"] = ctxFiles["tasks.md"].replace("- [ ] 1.1", "- [x] 1.1");
	writeChange(repo, "dark", ctxFiles);
	const chk = await flow(["spec", "check"]);
	assert.ok(!chk.isError, chk.content[0].text);
	assert.match(chk.content[0].text, /passes dev-flow's checks and openspec validate --strict[\s\S]*nothing recorded/);
	const ctxSync = await flow(["spec", "sync"]);
	assert.ok(!ctxSync.isError, ctxSync.content[0].text);
	assert.match(ctxSync.content[0].text, /2 added — committed/, "a capability the fold creates takes its sections as a new spec does");
	const folded = readFileSync(path.join(wt, "openspec", "specs", "ui-theme", "spec.md"), "utf8");
	assert.match(folded, /## Purpose\n\nLets users pick a light, dark or system look/);
	assert.doesNotMatch(folded, /TBD/);
	assert.match(folded, /## Where it lives\n\n- `web\/src\/theme\.ts` — the theme context\n\n## Requirements/, folded);
	assert.match(folded, /### Requirement: Theme persistence/);
	// a dry run is never a hand-staged copy: one under the repo's openspec/changes/ is refused, a scratch tree's is not
	const staged = await guard({ toolName: "bash", input: { command: `cp -r plan ${path.join(wt, "openspec", "changes", "dark")}`, timeout: 60 } }, ctx);
	assert.ok(staged?.block && /flow spec check/.test(staged.reason ?? ""), JSON.stringify(staged));
	const scratch = await guard({ toolName: "bash", input: { command: "mkdir -p /var/tmp/osv/openspec/changes/dark && cp -r plan/. /var/tmp/osv/openspec/changes/dark/", timeout: 60 } }, ctx);
	assert.ok(!scratch?.block, JSON.stringify(scratch));
});

test("OpenSpec by default: a flow follows the playbook until Approve? (LET-23), plan.md is never stranded, and the first spec sync sets openspec/ up", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const stateOf = (slug: string) => JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
	const PLAN_MD = TEST_MD.replace("## implement", "## plan\n\n```flow\nspecs = plan\n```\n\n## implement");
	await flow(["init", "--write", PLAN_MD, "--track"]);
	assert.ok(!existsSync(path.join(repo, "openspec")), "a plan.md playbook sets nothing up");
	// LET-23: started while the playbook said plan.md, and an older build wrote no specs at all
	await flow(["start", "early"]);
	const sf = path.join(repo, ".dev-flow", "early", "state.json");
	const raw = stateOf("early");
	delete raw.specs;
	writeFileSync(sf, JSON.stringify(raw));
	// the playbook drops the key: OpenSpec is the default, and init no longer writes openspec/ into main
	await flow(["init", "--write", TEST_MD, "--track"]);
	assert.ok(!existsSync(path.join(repo, "openspec")), "OpenSpec by default needs no setup in the main checkout");
	writeChange(repo, "early", change({ reqs: ["Theme selection"] }));
	assert.match((await flow(["status", "early"])).content[0].text, /specs `openspec`|openspec/);
	const ok = await flow(["approve", "early", "--confirmed"]);
	assert.ok(!ok.isError, ok.content[0].text);
	assert.equal(stateOf("early").specs, "openspec", "Approve? stamps the format the plan was written in");

	// a plan.md written at the plan stage is never stranded by the default
	await flow(["start", "legacy"]);
	mkdirSync(path.join(repo, ".dev-flow", "legacy", "plan"), { recursive: true });
	rmSync(path.join(repo, ".dev-flow", "legacy", "plan", "proposal.md"), { force: true });
	writeFileSync(path.join(repo, ".dev-flow", "legacy", "plan", "plan.md"), MIN_PLAN);
	const legacy = await flow(["approve", "legacy", "--confirmed"]);
	assert.ok(!legacy.isError, legacy.content[0].text);
	assert.equal(stateOf("legacy").specs, "plan");
	// an approved flow from before 0.111 (no field) stays plan.md whatever the playbook says
	const lr = stateOf("legacy");
	delete lr.specs;
	writeFileSync(path.join(repo, ".dev-flow", "legacy", "state.json"), JSON.stringify(lr));
	const sp = await flow(["spec", "legacy"]);
	assert.ok(sp.isError && /plans with plan\.md, not OpenSpec \(its plan was a plan\.md at Approve\?/.test(sp.content[0].text), sp.content[0].text);

	// the repo has no openspec/: early's first fold sets it up on its branch and ships it in the fold commit
	await flow(["use", "early"]);
	const wt = path.join(repo, ".dev-flow", "early", "worktree");
	assert.ok(!existsSync(path.join(wt, "openspec", "config.yaml")));
	writeFileSync(path.join(wt, "work.txt"), "dark\n");
	commitWt(repo, "early");
	const tf = path.join(repo, ".dev-flow", "early", "plan", "tasks.md");
	writeFileSync(tf, readFileSync(tf, "utf8").replace("- [ ] 1.1", "- [x] 1.1"));
	const sync = await flow(["spec", "sync", "early"]);
	assert.ok(!sync.isError, sync.content[0].text);
	assert.match(execFileSync("git", ["-C", wt, "log", "-1", "--format=%s"], { encoding: "utf8" }), /spec: fold early into the OpenSpec baseline \(sets up openspec\/\)/);
	const files = execFileSync("git", ["-C", wt, "show", "--name-only", "--format=", "HEAD"], { encoding: "utf8" });
	assert.match(files, /^openspec\/config\.yaml$/m);
	assert.match(files, /^openspec\/specs\/ui-theme\/spec\.md$/m);
	assert.match(files, /^\.gitignore$/m);
	assert.match(readFileSync(path.join(wt, ".gitignore"), "utf8"), /^openspec\/changes\/$/m);
	assert.equal(execFileSync("git", ["-C", wt, "status", "--porcelain"], { encoding: "utf8" }).trim(), "", "nothing of the setup is left uncommitted");
});

test("OpenSpec: two flows rewriting one requirement — a moved baseline asks for the fold again, a conflicting fold is dropped on rebase, and a stale delta is never folded over the other flow's edit", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8", env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
	await flow(["init", "--write", TEST_MD.replace("## implement", "## plan\n\n```flow\nspecs = openspec\n```\n\n## implement"), "--track"]);
	// the baseline on main: one requirement both flows will rewrite
	mkdirSync(path.join(repo, "openspec", "specs", "ui-theme"), { recursive: true });
	writeFileSync(path.join(repo, "openspec", "specs", "ui-theme", "spec.md"), "# ui-theme\n\n## Purpose\n\nThe app's look.\n\n## Requirements\n\n### Requirement: Theme selection\nThe app SHALL support theme selection.\n\n#### Scenario: Theme selection works\n- **WHEN** the user asks for it\n- **THEN** it happens\n");
	git(repo, "add", "openspec");
	git(repo, "commit", "-qm", "baseline");
	const modified = (where: string) => {
		const files = change({ reqs: ["Theme selection"] });
		files["specs/ui-theme/spec.md"] = `## MODIFIED Requirements\n\n### Requirement: Theme selection\nThe app SHALL support theme selection ${where}.\n\n#### Scenario: Theme selection works\n- **WHEN** the user asks for it\n- **THEN** it happens\n`;
		files["tasks.md"] = files["tasks.md"].replace("- [ ] 1.1", "- [x] 1.1");
		return files;
	};
	// cc folds another capability: its rebase over aa is clean, but its fold stood on the old baseline
	await flow(["start", "cc"]);
	const fonts = change({ reqs: ["Font size"], cap: "ui-font" });
	fonts["tasks.md"] = fonts["tasks.md"].replace("- [ ] 1.1", "- [x] 1.1");
	writeChange(repo, "cc", fonts);
	assert.ok(!(await flow(["approve", "cc", "--confirmed"])).isError);
	writeFileSync(path.join(repo, ".dev-flow", "cc", "worktree", "cc.txt"), "cc\n");
	commitWt(repo, "cc");
	assert.ok(!(await flow(["spec", "sync", "cc"])).isError);
	for (const [slug, where] of [["aa", "in the header"], ["bb", "in settings"]] as const) {
		await flow(["start", slug]);
		writeChange(repo, slug, modified(where));
		const ok = await flow(["approve", slug, "--confirmed"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.deepEqual(Object.keys(JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8")).baselineAt), ["ui-theme/Theme selection"]);
		writeFileSync(path.join(repo, ".dev-flow", slug, "worktree", `${slug}.txt`), `${slug}\n`);
		commitWt(repo, slug);
		const sync = await flow(["spec", "sync", slug]);
		assert.ok(!sync.isError, sync.content[0].text);
	}
	// aa ships first: its fold reaches main
	git(repo, "merge", "-q", "--no-ff", "-m", "merge aa", "feat/aa");
	const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
	// a clean rebase moves cc onto aa's baseline: the fold it made over the old one is asked for again
	assert.equal(await baselineMoved(repo, readState(repo, "cc")!, cfg), null, "not rebased yet: the fold stands on its own base");
	const ccNote = await catchUp(repo, readState(repo, "cc")!, cfg, false);
	assert.match((ccNote as { note: string }).note, /^rebased onto main/);
	assert.match((await baselineMoved(repo, readState(repo, "cc")!, cfg)) ?? "", /baseline on main moved since flow spec sync folded this change/);
	assert.ok(!(await flow(["spec", "sync", "cc"])).isError);
	assert.equal(await baselineMoved(repo, readState(repo, "cc")!, cfg), null);
	// verify's rebase: both folds rewrote the same block — bb's fold commit is dropped, its code commit kept
	const st = readState(repo, "bb")!;
	const caught = await catchUp(repo, st, cfg, false);
	assert.ok(!("text" in caught && caught.isError), JSON.stringify(caught));
	assert.match((caught as { note: string }).note, /fold conflicted with another flow's fold on the baseline, so its commit was dropped: run flow spec sync/);
	const wtB = path.join(repo, ".dev-flow", "bb", "worktree");
	assert.ok(existsSync(path.join(wtB, "bb.txt")), "the code commit survived the rebase");
	assert.match(readFileSync(path.join(wtB, "openspec", "specs", "ui-theme", "spec.md"), "utf8"), /in the header/, "the branch carries aa's edit now");
	assert.equal(readState(repo, "bb")!.specSynced, undefined, "the fold is owed again");
	// bb's delta still copies the text from before aa: folding it would undo aa's edit
	const stale = await flow(["spec", "sync", "bb"]);
	assert.ok(stale.isError, stale.content[0].text);
	assert.match(stale.content[0].text, /"ui-theme\/Theme selection" changed on main since Approve\? \(another flow folded it\)[\s\S]*flow spec sync --rebased/);
	// rewritten from the current block, keeping bb's change
	writeChange(repo, "bb", modified("in the header and in settings"));
	const again = await flow(["spec", "sync", "bb", "--rebased"]);
	assert.ok(!again.isError, again.content[0].text);
	assert.match(readFileSync(path.join(wtB, "openspec", "specs", "ui-theme", "spec.md"), "utf8"), /in the header and in settings/);
	assert.equal(await baselineMoved(repo, readState(repo, "bb")!, cfg), null);
});

test("OpenSpec: a patch flow that changes code is asked about the spec at Verified?, and a delta it carries is folded before release", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8", env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
	await flow(["init", "--write", TEST_MD.replace("## implement", "## plan\n\n```flow\nspecs = openspec\n```\n\n## implement"), "--track"]);
	mkdirSync(path.join(repo, "openspec", "specs", "ui-theme"), { recursive: true });
	writeFileSync(path.join(repo, "openspec", "specs", "ui-theme", "spec.md"), "# ui-theme\n\n## Purpose\n\nThe look.\n\n## Requirements\n\n### Requirement: Theme selection\nThe app SHALL support theme selection.\n\n#### Scenario: Theme selection works\n- **WHEN** the user asks for it\n- **THEN** it happens\n");
	git(repo, "add", "openspec");
	git(repo, "commit", "-qm", "baseline");
	await flow(["start", "fix", "--patch"]);
	assert.ok(!(await flow(["approve", "--confirmed"])).isError);
	const wt = path.join(repo, ".dev-flow", "fix", "worktree");
	writeFileSync(path.join(wt, "app.sh"), "echo fixed\n");
	commitWt(repo, "fix");
	await flow(["check"]);
	await flow(["review", "done", "PASS"]);
	const ver = await flow(["verify"]);
	assert.match(ver.content[0].text, /spec: this patch flow changes code \(app\.sh\) and carries no OpenSpec delta; if it changes behavior the baseline describes \(ui-theme\)/, ver.content[0].text);
	// the operator says the spec changed: a delta-only change in plan/, folded before release
	const files = change({ reqs: ["Theme selection"] });
	files["specs/ui-theme/spec.md"] = "## MODIFIED Requirements\n\n### Requirement: Theme selection\nThe app SHALL support theme selection, fixed.\n\n#### Scenario: Theme selection works\n- **WHEN** the user asks for it\n- **THEN** it happens\n";
	files["tasks.md"] = files["tasks.md"].replace("- [ ] 1.1", "- [x] 1.1");
	writeChange(repo, "fix", files);
	assert.match(specSyncOwed(repo, readState(repo, "fix")!) ?? "", /not folded into the baseline yet/);
	const sync = await flow(["spec", "sync"]);
	assert.ok(!sync.isError, sync.content[0].text);
	assert.equal(specSyncOwed(repo, readState(repo, "fix")!), null);
	assert.match(readFileSync(path.join(wt, "openspec", "specs", "ui-theme", "spec.md"), "utf8"), /theme selection, fixed/);
});

test("specs = openspec set by hand: start says the baseline is missing on main, a plain flow init sets it up", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD]);
	const md = path.join(repo, ".dev-flow", "project.md");
	writeFileSync(md, readFileSync(md, "utf8").replace("## implement", "## plan\n\n```flow\nspecs = openspec\n```\n\n## implement"));
	trackPlaybook(repo);
	assert.ok(!existsSync(path.join(repo, "openspec")));
	const st = await flow(["start", "early"]);
	assert.match(st.content[0].text, /main has no openspec\/ yet — nothing to do now: this flow's flow spec sync sets it up/, st.content[0].text);
	const re = await flow(["init"]);
	assert.match(re.content[0].text, /openspec init: openspec\/config\.yaml and openspec\/specs\/ created/, re.content[0].text);
	assert.ok(existsSync(path.join(repo, "openspec", "config.yaml")));
	assert.match(readFileSync(path.join(repo, ".gitignore"), "utf8"), /^openspec\/changes\/$/m);
	assert.doesNotMatch((await flow(["init"])).content[0].text, /openspec init:|\.gitignore: added/, "a second init changes nothing");
});

test("flow start --baseline: a spec-only flow captures current behavior, folds it as its only commit, and refuses code changes", async () => {
	const pi = makePi();
	const repo = makeRepo();
	const ctx = makeCtx(repo);
	const flow = (args: string[]) => pi.tools.flow.execute("id", { args }, undefined, undefined, ctx) as Promise<{ content: [{ text: string }]; isError?: boolean }>;
	await flow(["init", "--write", TEST_MD.replace("## implement", "## plan\n\n```flow\nspecs = plan\n```\n\n## implement")]);
	assert.match((await flow(["start", "cap", "--baseline"])).content[0].text, /does not set specs = openspec/);
	const init = await flow(["init", "--write", TEST_MD.replace("## implement", "## plan\n\n```flow\nspecs = openspec\n```\n\n## implement"), "--track"]);
	assert.match(init.content[0].text, /flow start <slug> --baseline captures what the code does today/);
	writeFileSync(path.join(repo, "app.sh"), "echo dark\n");
	execFileSync("git", ["-C", repo, "add", "app.sh"]);
	execFileSync("git", ["-C", repo, "-c", "user.email=t@t", "-c", "user.name=t", "commit", "-qm", "app"], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
	assert.match((await flow(["start", "cap", "--baseline", "--ui"])).content[0].text, /drop --patch, --docs and --ui/);
	const st = await flow(["start", "cap", "--baseline"]);
	assert.ok(!st.isError, st.content[0].text);
	assert.match(st.content[0].text, /baseline capture: plan\/proposal\.md seeded/);
	assert.match(readFileSync(path.join(repo, ".dev-flow", "cap", "plan", "proposal.md"), "utf8"), /^# Capture the OpenSpec baseline — plan \(draft\)/);
	const files = change({ steps: ['run "Theme selection": sh app.sh | grep -q dark'] });
	files["specs/auth/spec.md"] = "## MODIFIED Requirements\n\n### Requirement: Login\nUsers SHALL log in.\n\n#### Scenario: s\n- **WHEN** a\n- **THEN** b\n";
	writeChange(repo, "cap", files);
	assert.match((await flow(["approve", "--confirmed"])).content[0].text, /a baseline capture only ADDs requirements/);
	delete files["specs/auth/spec.md"];
	writeChange(repo, "cap", files);
	const ap = await flow(["approve", "--confirmed"]);
	assert.ok(!ap.isError, ap.content[0].text);
	assert.match(ap.content[0].text, /baseline capture: change no code — run flow spec sync/);
	await flow(["check"]);
	// no review: a spec capture changes no code, and its run/test steps prove each requirement
	assert.match((await flow(["verify"])).content[0].text, /not folded into the baseline yet[\s\S]*a baseline capture's fold is what it ships/);
	const tf = path.join(repo, ".dev-flow", "cap", "plan", "tasks.md");
	writeFileSync(tf, readFileSync(tf, "utf8").replace("- [ ] 1.1", "- [x] 1.1"));
	assert.ok(!(await flow(["spec", "sync"])).isError);
	const wt = path.join(repo, ".dev-flow", "cap", "worktree");
	writeFileSync(path.join(wt, "app.sh"), "echo light\n");
	commitWt(repo, "cap", "a fix slipped in");
	assert.match((await flow(["verify"])).content[0].text, /a baseline capture changes no code, and the branch touches app\.sh/);
	execFileSync("git", ["-C", wt, "-c", "user.email=t@t", "-c", "user.name=t", "revert", "--no-edit", "HEAD"], { stdio: "ignore" });
	const v = await flow(["verify"]);
	assert.doesNotMatch(v.content[0].text, /baseline capture changes no code|not folded|no review is recorded/, v.content[0].text);
	assert.match(v.content[0].text, /1 run\/test step\(s\) pass/, v.content[0].text);
	// every step a run or test that passed, over the text approved at Approve?: Verified? answers itself
	assert.ok(!v.isError, v.content[0].text);
	assert.match(v.content[0].text, /^verified \(auto-answered: a spec capture/);
	assert.doesNotMatch(v.content[0].text, /review on record|fix must\/should/, "the hint asks for no review and no fixes");
	assert.match(v.content[0].text, /auto-answered: a spec capture whose every step is a run or test that passed/);
	const vs = JSON.parse(readFileSync(path.join(repo, ".dev-flow", "cap", "state.json"), "utf8"));
	assert.equal(vs.stage, "pre-release");
	assert.equal(vs.verifiedBy, "proved");
});

test("until-release holds back only a yolo-answered Verified?: after the operator's own Verified?, Release? answers itself on-change", async () => {
	const own = await versionedFlow("yown", "yolo = until-release\n", ["--yolo", "--version=patch"]);
	assert.match((await own.flow(["verify", "--confirmed"])).content[0].text, /verified \(confirmed by operator instruction\)/);
	assert.equal(own.state().verifiedBy, "operator");
	await own.prep("1.0.1");
	const auto = await own.flow(["release"]);
	assert.match(auto.content[0].text, /release approved \(auto-answered: release\.ask = on-change — a patch release/, auto.content[0].text);
	const yolo = await versionedFlow("ystand", "yolo = until-release\n", ["--yolo", "--version=patch"]);
	assert.match((await yolo.flow(["verify"])).content[0].text, /yolo: pre-confirmed/);
	assert.equal(yolo.state().verifiedBy, "yolo");
	await yolo.prep("1.0.1");
	const asked = await yolo.flow(["release"]);
	assert.ok(asked.isError && /^NEEDS-OPERATOR Release\? — ready to publish \(the playbook sets yolo = until-release/.test(asked.content[0].text), asked.content[0].text);
});

test("until-release holds only a flow that cuts a version: a yolo carries a merge-unreleased flow through Release?", async () => {
	const nv = await versionedFlow("ynov", "yolo = until-release\n", ["--yolo", "--no-version"]);
	assert.match((await nv.flow(["verify"])).content[0].text, /yolo: pre-confirmed/);
	await nv.prep(null, null);
	const r = await nv.flow(["release"]);
	assert.doesNotMatch(r.content[0].text, /NEEDS-OPERATOR|until-release/, r.content[0].text);
	assert.match(r.content[0].text, /release approved \(yolo: pre-confirmed\)/, r.content[0].text);
});

test("versionSites: two releases took the numbers while this flow waited — the gate re-cuts VERSION, the changelog and the site literal past the newest tag", async () => {
	const p = await publishFlow("pubsite", "versionSites = compose.yml\n");
	try {
		commitMain(p.repo, "compose.yml", "image: app:${TAG:-1.0.0}\nport: 80\n", "compose");
		p.git(["push", "-q", "origin", "main"]);
		p.git(["merge", "-q", "main"], p.wt);
		writeFileSync(path.join(p.wt, "compose.yml"), "image: app:${TAG:-1.0.1}\nport: 80\n");
		await p.toRelease("--version=patch", "1.0.1");
		// 1.0.1 and 1.0.2 shipped from other flows; main's compose literal says 1.0.2
		const other = mkdtempSync(path.join(tmpdir(), "devflow-other-"));
		execFileSync("git", ["clone", "-q", "-b", "main", p.origin, other]);
		writeFileSync(path.join(other, "VERSION"), "1.0.2\n");
		writeFileSync(path.join(other, "compose.yml"), "image: app:${TAG:-1.0.2}\nport: 80\n");
		writeFileSync(path.join(other, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n\n## [1.0.2]\n\n- b ships\n\n## [1.0.1]\n\n- a ships\n");
		p.git(["add", "-A"], other);
		p.git(["commit", "-qm", "releases 1.0.1 and 1.0.2"], other);
		p.git(["tag", "-a", "v1.0.2", "-m", "v1.0.2"], other);
		p.git(["push", "-q", "origin", "main", "refs/tags/v1.0.2"], other);
		p.checks([[ck("build", "pass")]]);
		const ok = await p.flow(["release"]);
		assert.ok(!ok.isError, ok.content[0].text);
		assert.match(ok.content[0].text, /release prep re-cut: 1\.0\.1 → 1\.0\.3 \(patch past the newest tag, 1\.0\.2\); merged origin\/main/, ok.content[0].text);
		assert.match(ok.content[0].text, /tag v1\.0\.3 pushed/, ok.content[0].text);
		assert.equal(readFileSync(path.join(p.wt, "compose.yml"), "utf8"), "image: app:${TAG:-1.0.3}\nport: 80\n");
		assert.equal(readFileSync(path.join(p.wt, "VERSION"), "utf8"), "1.0.3\n");
		assert.match(readFileSync(path.join(p.wt, "CHANGELOG.md"), "utf8"), /## \[Unreleased\]\n\n## \[1\.0\.3\][^\n]*\n\n- pubsite ships\n\n## \[1\.0\.2\]\n\n- b ships\n\n## \[1\.0\.1\]/);
		assert.match(p.git(["log", "-1", "--format=%s"], p.wt), /^chore\(release\): v1\.0\.3$/);
	} finally {
		p.done();
	}
});
