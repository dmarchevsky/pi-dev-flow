import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, newState, nextHint, stageGlyph, stageWord, type Config } from "../src/core.ts";
import { agentText, askOf, commandish, nextSteps, operatorCommandAsks, presentGate, renderPlain, reportFacts, reportHead, splitLine, stageLine, stageMove, viewHeader } from "../src/present.ts";

const cfg: Config = { ...DEFAULTS, release: { ...DEFAULTS.release, merge: "merge" } };

test("splitLine keeps the fact and hands the instruction to the agent", () => {
	const s = splitLine("- test has not passed — run flow check");
	assert.equal(s.user, "- test has not passed");
	assert.deepEqual(s.agent, ["run flow check"]);
	assert.deepEqual(splitLine("plain fact, no command"), { user: "plain fact, no command", agent: [] });
	assert.deepEqual(splitLine("↪ ask Verified? and run flow verify --confirmed"), { user: "", agent: ["ask Verified? and run flow verify --confirmed"] });
	assert.equal(splitLine("- run flow check first").user, "", "a bullet that is only an instruction disappears");
});

test("commandish recognises flow verbs, gate flags, the worker tool and the slash command", () => {
	for (const s of ["run flow verify", "`flow approve --confirmed`", "re-run with --confirmed", "flow_stage({ op })", "type /flow status"]) assert.ok(commandish(s), s);
	for (const s of ["the flow is at implement", "dev-flow 0.85.1", "workflow green"]) assert.ok(!commandish(s), s);
});

test("askOf reads the NEEDS-OPERATOR question, else the pending checkpoint", () => {
	assert.equal(askOf("NEEDS-OPERATOR Verified? — deployed for review", null), "Verified?");
	assert.equal(askOf("NEEDS-OPERATOR — no UI", null), "your decision");
	const st = newState("x", false);
	st.pendingAsk = "Approve?";
	assert.equal(askOf("plan ready", st), "Approve?");
});

test("stageLine is built from state with provenance marks", () => {
	const st = newState("dark-mode", true);
	assert.equal(stageLine(st, cfg, { plan: "written", mockups: { rendered: 2, total: 2 } }), "**📝 plan · `dark-mode`** — `normal` ✓playbook · ui `on` ✓ · plan `written` ~ · mockups `2/2` ~");
	st.stage = "pre-release";
	st.branch = "feat/dark-mode";
	st.checks = { test: { ok: true, at: "" } as never };
	const line = stageLine(st, cfg, { ahead: 3, uncommitted: 0, head: "abcdef123", manifest: "1.2.0" });
	assert.match(line, /🔍 pre-release · `dark-mode`/);
	assert.match(line, /commits `3 ahead, 0 uncommitted`/);
	assert.match(line, /checks test ✓/);
	assert.match(line, /version `1\.2\.0` ~/);
	assert.match(line, /merge `merge` ✓playbook/);
	assert.match(line, /`feat\/dark-mode@abcdef1`/);
	st.yolo = true;
	st.noVersion = true;
	assert.match(stageLine(st, cfg), /`dark-mode` 🎱\*\*.*version `no-version` ✓/);
});

test("presentGate: the operator view carries no command; the agent copy keeps every instruction", () => {
	const st = newState("dark-mode", false);
	st.stage = "implement";
	const text = "NEEDS-OPERATOR Verified? — deployed for review on port 5173 — look at it yourself, then ask the operator Verified? in chat and run flow verify --confirmed once they answer\nbuild ran (npm run build)";
	const v = presentGate("verify", text, false, st, cfg);
	assert.equal(v.ask, "Verified?");
	assert.equal(v.title, "Verification");
	for (const l of [...v.lines, renderPlain(v)]) assert.ok(!commandish(l), l);
	assert.ok(v.lines.some((l) => l.includes("deployed for review on port 5173")));
	assert.ok(v.agent.some((l) => l.includes("flow verify --confirmed")));
	const agent = agentText(text, v);
	assert.ok(agent.startsWith(text));
	assert.match(agent, /report head \(paste as is\): \*\*💬 Ready for your check · `dark-mode`\*\* — 🔨 implement \(stays\)/);
	assert.match(agent, /then \*\*Next steps:\*\* — paste these bullets/);
	assert.match(agent, /- \*Verified\* → /);
	const refused = presentGate("verify", "verify gate FAILED:\n- test has not passed — run flow check", true, st, cfg);
	assert.equal(refused.ok, false);
	assert.match(renderPlain(refused), /❌ Verification refused · `dark-mode`/);
	assert.match(agentText("x", refused), /the ways to unblock it/);
});

test("operatorCommandAsks flags a message that hands the operator a command, not one reporting what the agent ran", () => {
	assert.equal(operatorCommandAsks("Plan is ready. Please run `/flow approve` when happy.").length, 1);
	assert.equal(operatorCommandAsks("You can type flow verify --confirmed to continue.").length, 1);
	assert.equal(operatorCommandAsks("I ran flow check and everything is green. Verified?").length, 0);
	assert.equal(operatorCommandAsks("Output:\n```\nflow verify --confirmed\n```\nVerified?").length, 0);
	assert.equal(operatorCommandAsks("- ***Run `flow verify`*** — it deploys the stack.").length, 1);
});

test("operatorCommandAsks leaves reports alone: generic CLI flags, verbs inside inline code, other clauses, reflection rows", () => {
	// every one of these drew a correction in real sessions
	const reports = [
		"- **From `main`, clean tree:** pulled to `b283c97`, `bun run build`, `bun run build:bff`, `docker compose up -d --no-deps bff`, then `bun run deploy-check` green.",
		"- `flow check`: `bun run verify` PASS; build + dev deploy + health PASS; **the container now serves this branch**.",
		"*yolo* — docs mode granted and both gates run back to back without another word, `flow finish` included.",
		"- `flow verify` state holds: stack healthy on 8090 — you can use the **Lens QA** agent for your own click-through.",
		"**[fold · docs]** Release tail order drifted: deploy-check from `main` should run *before* `flow finish`.",
		"F1 | fold | plugin | flow release-done's artifact gate failed while the publish CI was running; use the run list to wait | dup: gh#179",
		"Merged with `gh pr merge 103 --merge` and pushed the tag.",
	];
	for (const r of reports) assert.deepEqual(operatorCommandAsks(r), [], r);
});

test("stageLine names the open tier-2 items of the current stage, clipped (gh#241)", () => {
	const items = ["changelog entry reads as a user-facing change", "docs updated", "operator saw the screenshot", "migration notes", "fifth item"].map((text) => ({ text, uiOnly: false }));
	const c: Config = { ...cfg, checklist: { "pre-release": items } };
	const st = newState("tier", false);
	st.stage = "pre-release";
	const line = stageLine(st, c);
	assert.match(line, /tier-2 `5 open` \? \(## pre-release: "changelog entry reads as a user-facing …" · "docs updated" · "operator saw the screenshot" · "migration notes" \+1\)/, line);
	assert.ok(!commandish(line), "the stage line is operator-facing: no commands");
});

test("reportHead: which gate ran, its outcome, and where it left the stage", () => {
	const plan = newState("dm", false);
	const impl = { ...plan, stage: "implement" as const };
	const ok = { ok: true, title: "Plan approval" };
	assert.equal(reportHead("approve", ok, plan, impl), "**✅ Plan approved · `dm`** — 📝 plan → 🔨 implement");
	assert.equal(reportHead("approve", { ...ok, ask: "Approve?" }, plan, plan), "**💬 Plan ready for approval · `dm`** — 📝 plan (stays)");
	assert.equal(reportHead("check", { ok: false, title: "Checks" }, impl, impl), "**❌ Checks failed · `dm`** — 🔨 implement (stays)");
	assert.equal(reportHead("start", { ok: true, title: "Start" }, null, plan), "**✅ Flow started · `dm`** — 📝 plan (new)");
	const rel = { ...plan, stage: "release" as const, approvals: { release: "2026-12-01" } };
	assert.equal(reportHead("finish", { ok: true, title: "Finish" }, rel, null), "**✅ Finished · `dm`** — 🏁 done", "finish removed the state: the head still names the flow");
	const pre = { ...plan, stage: "pre-release" as const, yolo: true };
	assert.equal(reportHead("release", { ok: true, title: "Release" }, pre, { ...rel, yolo: true }), "**✅ Released · `dm` 🎱** — 🔍 pre-release → 🏁 finish owed");
	assert.equal(reportHead("release", { ok: false, title: "Release" }, { ...pre, stage: "release" }, { ...pre, stage: "release" }, "publish waiting — PR #7 checks running"), "**⏳ Release in progress · `dm` 🎱** — 🚀 release (stays)");
	assert.equal(stageMove(null, null, true), "");
});

test("reportHead links the flow's Jira issue, finish included; the plain header shows its key", () => {
	const jira = { key: "LET-29", type: "Story", site: "https://acme.atlassian.net/", posted: [] };
	const plan = { ...newState("dm", false), jira };
	const impl = { ...plan, stage: "implement" as const };
	const head = reportHead("approve", { ok: true, title: "Plan approval" }, plan, impl);
	assert.equal(head, "**✅ Plan approved · `dm`** · [LET-29](https://acme.atlassian.net/browse/LET-29) — 📝 plan → 🔨 implement");
	assert.match(reportHead("finish", { ok: true, title: "Finish" }, { ...plan, stage: "release" as const }, null), /\[LET-29\]\(https:\/\/acme\.atlassian\.net\/browse\/LET-29\) — 🏁 done/);
	assert.equal(viewHeader({ ok: true, title: "Plan approval", head, lines: [], agent: [] }), "✅ Plan approved · dm · LET-29 — 📝 plan → 🔨 implement");
	assert.match(agentText("x", { ok: true, title: "Plan approval", head, lines: [], agent: [] }), /Jira issue is \[LET-29\]\(https:\/\/acme\.atlassian\.net\/browse\/LET-29\) — name it as that link/);
	assert.doesNotMatch(agentText("x", { ok: true, title: "Plan approval", head: reportHead("approve", { ok: true, title: "Plan approval" }, newState("dm", false), null), lines: [], agent: [] }), /Jira issue/);
});

test("reportFacts: no defaults, no branch@sha, what waits on the operator first", () => {
	const st = newState("dm", true);
	st.stage = "pre-release";
	st.branch = "feat/dm";
	st.checks = { test: { ok: true, at: "" } as never, build: { ok: false, at: "" } as never };
	const f = reportFacts(st, cfg, { ahead: 2, uncommitted: 0, head: "abcdef123" });
	assert.doesNotMatch(f, /✓playbook|`normal`|@abcdef1/, f);
	assert.match(f, /^checks test ✓ build ✗ · version `pending` \? · ui `on` ✓ · commits `2 ahead, 0 uncommitted`$/, f);
	assert.ok(!commandish(f));
});

test("nextSteps: a checkpoint's options as bullets — yes first, yolo last, then the escape line", () => {
	const st = { ...newState("dm", false), versionChoice: "minor", versionFrom: "1.2.0" };
	for (const ask of ["Approve?", "Verified?", "Release?", "Finish?", "Fold or drop?"]) {
		const s = nextSteps(ask, st, cfg);
		assert.ok(s.length >= 3, ask);
		assert.equal(s.at(-1), "or say what to do differently", ask);
		const yolo = s.findIndex((x) => x.startsWith("*Yolo*"));
		if (yolo >= 0) assert.equal(yolo, s.length - 2, `${ask}: yolo is the last option`);
		for (const x of s) assert.ok(!commandish(x), x);
	}
	assert.match(nextSteps("Release?", st, cfg)[0], /^\*Release\* → a minor release \(1\.3\.0/);
	const until = { ...cfg, release: { ...cfg.release, yolo: "until-release" as const } };
	assert.match(nextSteps("Approve?", st, until).at(-2)!, /up to Release\?/);
	assert.deepEqual(nextSteps(undefined, st, cfg), []);
	assert.deepEqual(nextSteps("Dev port?", st, cfg), [], "no fixed options: the agent words them");
});

test("an aborted flow reads as aborted, and its next hint is the operator's call, not its stage's work (gh#308)", () => {
	const st = { ...newState("ab", false), stage: "implement" as const, aborted: "2026-12-09T00:00:00Z" };
	assert.equal(stageGlyph(st), "⏸️");
	assert.equal(stageWord(st), "aborted (at implement)");
	assert.match(nextHint(st, DEFAULTS), /^aborted — nothing to do unless the operator resumes it \(flow use ab\)/);
});
