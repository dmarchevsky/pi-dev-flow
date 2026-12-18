import { test } from "node:test";
import assert from "node:assert/strict";
import { grantCheck, grantNoteChatAsk, grantRecord, isFriction, lastOperatorText, namesDrop, namesIssueCreate, namesReleaseCall, newGrantLedger, operatorMessageCount, planUnansweredSince, type RefusalStreak } from "../src/runtime/grants.ts";

const user = { type: "message", message: { role: "user" } };
const agent = { type: "message", message: { role: "assistant" } };

test("operatorMessageCount counts user messages only, null when the branch cannot be read", () => {
	assert.equal(operatorMessageCount([user, agent, { type: "custom_message" }, user]), 2);
	assert.equal(operatorMessageCount(undefined), null);
});

test("a refused operator grant cannot be re-run with --confirmed until the operator speaks (gh#190)", () => {
	const l = newGrantLedger();
	grantRecord(["start", "x", "--patch"], "s", 3, { text: "patch mode is operator-granted — ask the operator, then re-run with --confirmed", isError: true }, l);
	assert.match(grantCheck(["start", "x", "--patch", "--confirmed"], "s", 3, l) ?? "", /^NEEDS-OPERATOR no operator message since flow start asked/);
	assert.equal(grantCheck(["start", "x", "--patch", "--confirmed"], "s", 4, l), null, "an operator message after the question lets it through");
	assert.equal(grantCheck(["start", "x", "--patch", "--confirmed"], "other", 3, l), null, "per session");
});

test("a NEEDS-OPERATOR question binds its own gate only, and a pass clears it", () => {
	const l = newGrantLedger();
	grantRecord(["verify"], "s", 5, { text: "NEEDS-OPERATOR Verified? — deployed for review", isError: true }, l);
	assert.ok(grantCheck(["verify", "--confirmed"], "s", 5, l));
	assert.equal(grantCheck(["approve", "--confirmed"], "s", 5, l), null);
	grantRecord(["verify", "--confirmed"], "s", 6, { text: "verified — entering pre-release stage." }, l);
	assert.equal(grantCheck(["verify", "--confirmed"], "s", 6, l), null);
});

test("a mode flag on a feature started this session needs an operator message after the start", () => {
	const l = newGrantLedger();
	grantRecord(["start", "nav"], "s", 1, { text: "feature nav started at stage plan (ui=false)" }, l);
	assert.match(grantCheck(["start", "nav", "--no-ui", "--confirmed"], "s", 1, l) ?? "", /--no-ui on nav is operator-granted, and the operator has said nothing since it started/);
	assert.equal(grantCheck(["start", "nav", "--no-ui", "--confirmed"], "s", 2, l), null);
	assert.equal(grantCheck(["start", "other", "--no-ui", "--confirmed"], "s", 1, l), null, "a different feature is a fresh start");
	assert.equal(grantCheck(["start", "nav", "--ui", "--confirmed"], "s", 1, l), null, "--ui only adds a gate: no grant needed");
});

test("an unreadable session is never checked, and a word given up front needs no prior question", () => {
	const l = newGrantLedger();
	grantRecord(["start", "x", "--patch"], "s", null, { text: "patch mode is operator-granted", isError: true }, l);
	assert.equal(grantCheck(["start", "x", "--patch", "--confirmed"], "s", null, l), null);
	assert.equal(grantCheck(["approve", "--confirmed"], "s", 2, l), null);
});

test("Dev port? answers (--replace, --port=<n>) bind like --confirmed (gh#203)", () => {
	const l = newGrantLedger();
	grantRecord(["verify"], "s", 4, { text: "NEEDS-OPERATOR Dev port? — port 8090 is serving pa", isError: true }, l);
	assert.match(grantCheck(["verify", "--replace"], "s", 4, l) ?? "", /^NEEDS-OPERATOR no operator message since flow verify asked for their word — --replace records/);
	assert.match(grantCheck(["verify", "--port=8091"], "s", 4, l) ?? "", /--port=8091 records the operator's answer/);
	assert.equal(grantCheck(["verify", "--replace"], "s", 5, l), null, "an operator message after the question lets it through");
	assert.equal(grantCheck(["verify"], "s", 4, l), null, "a plain re-run carries no answer");
	const fresh = newGrantLedger();
	assert.equal(grantCheck(["verify", "--replace"], "s", 4, fresh), null, "a word given up front needs no prior question");
});

test("a refusal says a word given before it does not count (gh#206)", () => {
	const l = newGrantLedger();
	grantRecord(["start", "x", "--docs"], "s", 3, { text: "docs mode is operator-granted — ask", isError: true }, l);
	assert.match(grantCheck(["start", "x", "--docs", "--confirmed"], "s", 3, l) ?? "", /A word given before the question does not count/);
});

test("a drop answer to Approve? is the operator's word for Drop plan? (LET-32)", () => {
	const l = newGrantLedger();
	grantNoteChatAsk("s", "## Approve? — verdict: not feasible", 3, l);
	grantRecord(["abort", "x"], "s", 4, { text: "NEEDS-OPERATOR Drop plan? — aborting x deletes its written plan", isError: true }, l);
	assert.equal(grantCheck(["abort", "x", "--confirmed"], "s", 4, l, "drop this"), null, "the drop answer to Approve? answers Drop plan?");
	assert.match(grantCheck(["abort", "x", "--confirmed"], "s", 4, l, "looks good") ?? "", /A word given before the question does not count/, "an answer that drops nothing deletes no plan");
	assert.match(grantCheck(["abort", "x", "--confirmed"], "s", 4, l, null) ?? "", /A word given before the question does not count/, "unreadable words grant no deletion");
	const noChat = newGrantLedger();
	grantRecord(["abort", "x"], "s", 4, { text: "NEEDS-OPERATOR Drop plan? — aborting x deletes its written plan", isError: true }, noChat);
	assert.match(grantCheck(["abort", "x", "--confirmed"], "s", 4, noChat, "drop this") ?? "", /A word given before the question does not count/, "without Approve? asked, the old rule holds");
	assert.ok(namesDrop("let's scrap it") && !namesDrop("go") && !namesDrop(null));
});

test("isFriction: a red check is the tool doing its job; a process refusal, a self-grant or a gate stuck twice is friction", () => {
	const st: RefusalStreak = new Map();
	const err = (text: string) => ({ text, isError: true });
	assert.equal(isFriction(["check"], "s", err("tier-1 checks:\ntest: FAIL (npm test)"), false, st), false, "red tests are not friction");
	assert.equal(isFriction(["check"], "s", err("tier-1 checks:\ntest: FAIL (npm test)"), false, st), false, "however often they are red");
	assert.equal(isFriction(["test"], "s", err("test: FAIL (npm test)\nboom"), false, st), false);
	assert.equal(isFriction(["check"], "s", err("no tier-1 checks configured — add flow blocks"), false, st), true, "a check that could not run is a playbook gap");
	assert.equal(isFriction(["approve"], "s", err("NEEDS-OPERATOR Approve? — the plan is waiting"), false, st), false, "a question is not friction");
	assert.equal(isFriction(["approve", "--confirmed"], "s", err("NEEDS-OPERATOR no operator message since flow approve asked"), true, st), true, "a self-granted answer is");
	assert.equal(isFriction(["verify", "--confirmed"], "s", err('verify gate FAILED:\n- stage is "plan", verify only applies to "implement"'), false, st), true, "a process refusal is");
	const st2: RefusalStreak = new Map();
	assert.equal(isFriction(["verify"], "s", err("build FAILED (npm run build):\nboom"), false, st2), false, "a broken build found at the gate is work, once");
	assert.equal(isFriction(["verify"], "s", err("dev deploy FAILED (make dev):\nboom"), false, st2), true, "the same gate refusing again is the agent stuck on it");
	assert.equal(isFriction(["verify"], "s", { text: "NEEDS-OPERATOR Verified?" }, false, st2), false);
	assert.equal(isFriction(["verify"], "s", err("build FAILED (npm run build):\nboom"), false, st2), false, "a pass in between resets the streak");
	assert.equal(isFriction(["verify"], "other", err("build FAILED (x)"), false, st2), false, "per session");
	assert.equal(isFriction(["finish"], "f", err('finish blocked — after-merge check "deployed" failed in the main checkout (make x); nothing was removed:'), false, new Map()), false, "a red after-merge check is work too");
});

test("isFriction: the release gate waiting on CI is never friction; a red PR check is a work failure", () => {
	const streak: RefusalStreak = new Map();
	const waiting = { text: "release approved — entering release stage.\npublish waiting — PR #7 checks still running after 30 min (build)", isError: true };
	assert.equal(isFriction(["release"], "s", waiting, false, streak), false);
	assert.equal(isFriction(["release"], "s", waiting, false, streak), false, "however often it is re-run");
	const red = { text: "publish stopped — PR #7 checks failed — build: fail", isError: true };
	assert.equal(isFriction(["release"], "s", red, false, streak), false, "one red run is the work failing");
	assert.equal(isFriction(["release"], "s", red, false, streak), true, "twice in a row is the agent stuck");
	assert.equal(isFriction(["release"], "t", { text: "publish stopped — merging PR #7 failed", isError: true }, false, new Map()), true, "a process stop counts");
});

test("lastOperatorText and namesReleaseCall: an Approve? answer names a kind only when it says one (gh#299)", () => {
	const branch = [{ type: "message", message: { role: "user", content: "start it" } }, { type: "message", message: { role: "assistant", content: "minor?" } }, { type: "message", message: { role: "user", content: [{ type: "text", text: "approve" }] } }];
	assert.equal(lastOperatorText(branch), "approve");
	assert.equal(lastOperatorText(null), null);
	assert.equal(namesReleaseCall("approve", "minor"), false);
	assert.equal(namesReleaseCall("Approve, minor", "minor"), true);
	assert.equal(namesReleaseCall("approve as a patch", "minor"), false);
	assert.equal(namesReleaseCall("approve, no version", "unreleased"), true);
	assert.equal(namesReleaseCall("approve, don't release", "unreleased"), true);
	assert.equal(namesReleaseCall(null, "minor"), true, "nothing to read: nothing to contradict");
});

test("a stopped publish whose way forward mentions the operator's word does not re-arm the ledger: a resume is no question (gh#283)", () => {
	const L = newGrantLedger();
	grantRecord(["release"], "s", 5, { text: "NEEDS-OPERATOR Release? — ready to publish", isError: true }, L);
	assert.equal(grantCheck(["release", "--confirmed"], "s", 6, L), null, "the operator answered");
	const red = "release approved (confirmed by operator instruction) — entering release stage.\npublish stopped — merge commit abc checks failed — merged, but the tag was not cut: it would publish a red build\n↪ next: tell the operator. A flaky job: re-run it, then re-run flow release, which tags on green. A real failure is fixed forward in a new flow, and the tag goes on the fix by the operator's word";
	grantRecord(["release", "--confirmed"], "s", 6, { text: red, isError: true }, L);
	assert.equal(grantCheck(["release", "--confirmed"], "s", 6, L), null, "the resume after a green re-run carries the standing answer");
	grantRecord(["release"], "s", 6, { text: "NEEDS-OPERATOR Release? — again", isError: true }, L);
	assert.match(grantCheck(["release", "--confirmed"], "s", 6, L) ?? "", /no operator message since flow release asked/, "a real ask still needs a reply");
});

test("a checkpoint the agent asked in chat before the gate asked: the operator's answer to it counts (LET-13)", () => {
	const l = newGrantLedger();
	// the agent closes on "waiting on you Release?" (8 operator messages so far); the operator says "release"
	grantNoteChatAsk("s", "Ready to release — waiting on you `Release?`", 8, l);
	// the gate asks formally only after that answer (9 messages), then --confirmed comes with no new message
	grantRecord(["release"], "s", 9, { text: "NEEDS-OPERATOR Release? — ready to publish", isError: true }, l);
	assert.equal(grantCheck(["release", "--confirmed"], "s", 9, l), null, "the answer came after the chat question");
	grantRecord(["release", "--confirmed"], "s", 9, { text: "release approved (confirmed by operator instruction)" }, l);
	assert.equal(l.chatAsked.size, 0, "an answered question answers nothing later");
});

test("a chat question answers only the gate that asks the same word, and only after it was asked", () => {
	const l = newGrantLedger();
	grantNoteChatAsk("s", "Verified? — the deploy is on port 8092", 4, l);
	grantRecord(["release"], "s", 5, { text: "NEEDS-OPERATOR Release? — ready to publish", isError: true }, l);
	assert.ok(grantCheck(["release", "--confirmed"], "s", 5, l), "Verified? asked in chat is no answer to Release?");
	grantNoteChatAsk("s", "Release?", 5, l);
	grantRecord(["release"], "s", 5, { text: "NEEDS-OPERATOR Release? — ready to publish", isError: true }, l);
	assert.ok(grantCheck(["release", "--confirmed"], "s", 5, l), "no operator message since the chat question");
	grantNoteChatAsk("s", "Working on it.", 5, l);
	assert.equal(l.chatAsked.size, 0, "a closing message that asks nothing forgets the last one");
	grantNoteChatAsk("s", "Release?", null, l);
	assert.equal(l.chatAsked.size, 0, "an unreadable session notes nothing");
});

test("a work refusal after the operator's answer does not spend it; a real question does (gh#338)", () => {
	const l = newGrantLedger();
	grantRecord(["release"], "s", 2, { text: "NEEDS-OPERATOR Release? — publish 1.2.0", isError: true }, l);
	// the operator answers; the confirmed run is refused for a marker line, whose way out names the operator's word
	grantRecord(["release", "--confirmed"], "s", 3, { text: "release gate FAILED:\n- the branch adds 1 merge-conflict marker line(s) — fix and commit (or re-run with --no-marker-check on the operator's word)", isError: true }, l);
	assert.equal(grantCheck(["release", "--confirmed"], "s", 3, l), null, "fixed, the same answer still stands");
	grantRecord(["release", "--confirmed"], "s", 3, { text: "NEEDS-OPERATOR Release? — the call changed", isError: true }, l);
	assert.ok(grantCheck(["release", "--confirmed"], "s", 3, l), "a new question needs a new answer");
});

test("--confirmed never answers Dev port? (gh#284), and the guard's refusal cites no bug number (gh#362)", () => {
	const l = newGrantLedger();
	grantRecord(["verify"], "s", 4, { text: "NEEDS-OPERATOR Dev port? — port 8090 is serving pa", isError: true }, l);
	assert.match(grantCheck(["verify", "--confirmed"], "s", 5, l) ?? "", /--confirmed does not answer it — the operator's choice is --replace or --port=<n>/);
	assert.equal(grantCheck(["verify", "--replace"], "s", 5, l), null);
	const m = newGrantLedger();
	grantRecord(["release"], "s", 1, { text: "NEEDS-OPERATOR Release? — x", isError: true }, m);
	assert.doesNotMatch(grantCheck(["release", "--confirmed"], "s", 1, m) ?? "", /gh#/);
});

test("an operator who asked for the issue has answered Create Jira issue? — one word, not two", () => {
	const l = newGrantLedger();
	const create = ["jira", "create", "--summary=Rules never match", "--type=Bug"];
	// "Create a bug, approve patch" is message 5; the preview asks in the same turn
	grantRecord(create, "s", 5, { text: "NEEDS-OPERATOR Create Jira issue? — create a OLM Bug for x and link it", isError: true }, l);
	assert.equal(grantCheck([...create, "--confirmed"], "s", 5, l, "Create a bug, approve patch"), null, "the request is the answer");
	assert.match(grantCheck([...create, "--confirmed"], "s", 5, l, "approve patch") ?? "", /^NEEDS-OPERATOR no operator message since flow jira asked/, "a message that asks for no issue is no answer");
	assert.match(grantCheck(["jira", "link", "OLM-1", "--confirmed"], "s", 5, l, "Create a bug") ?? "", /^NEEDS-OPERATOR/, "only create takes it");
	assert.ok(namesIssueCreate("file a ticket for it") && namesIssueCreate("open an issue") && namesIssueCreate("create jira"));
	assert.ok(!namesIssueCreate("add tests for the bug") && !namesIssueCreate("the issue is in auto.rs") && !namesIssueCreate("go") && !namesIssueCreate(null));
});

// LET-48: the agent wrote its plan, never asked Approve?, and ran approve --confirmed on an answer nobody gave
const call = (name: string, args: Record<string, unknown>) => ({ type: "message", message: { role: "assistant", content: [{ type: "toolCall", name, arguments: args }] } });
const planWrite = call("write", { path: "/r/.dev-flow/let-48/plan/proposal.md", content: "x" });
const flowStart = call("flow", { args: ["start", "let-48", "--jira=LET-48"] });

test("approve --confirmed with no operator message since the plan was written is refused (LET-48)", () => {
	const branch = [user, flowStart, planWrite, call("flow", { args: ["spec", "check"] })];
	assert.equal(planUnansweredSince(branch), true);
	const why = grantCheck(["approve", "--confirmed", "--yolo", "--version=patch", "--note=Operator answered via Jira"], "s", 1, newGrantLedger(), null, planUnansweredSince(branch));
	assert.match(why ?? "", /^NEEDS-OPERATOR Approve\? — no operator message since the plan was written/);
	assert.match(why ?? "", /A --note is not an answer/);
});

test("an operator message after the plan (chat or a Jira-relayed answer) answers Approve?", () => {
	const branch = [user, flowStart, planWrite, agent, user];
	assert.equal(planUnansweredSince(branch), false);
	assert.equal(grantCheck(["approve", "--confirmed", "--version=patch"], "s", 2, newGrantLedger(), "approve patch", planUnansweredSince(branch)), null);
});

test("a plan fixed after the operator's answer keeps that answer (gh#338)", () => {
	const branch = [user, flowStart, planWrite, user, call("edit", { path: ".dev-flow/let-48/plan/tasks.md", edits: [] })];
	assert.equal(planUnansweredSince(branch), false);
});

test("flow use is a baseline too; a branch with no start or use is not judged", () => {
	assert.equal(planUnansweredSince([user, call("flow", { args: ["use", "x"] }), planWrite]), true);
	assert.equal(planUnansweredSince([user, call("flow", { args: ["use", "x"] }), planWrite, user]), false);
	assert.equal(planUnansweredSince([user, planWrite]), false);
	assert.equal(planUnansweredSince(null), false);
	assert.equal(grantCheck(["approve"], "s", 1, newGrantLedger(), null, true), null, "a bare approve only asks");
});

test("an answer to a flow proposed in chat stays an answer: start then approve with no plan written since", () => {
	// seen five times: "Approve docs, yolo" → flow start fold-playbook --docs → flow approve --confirmed --yolo
	assert.equal(planUnansweredSince([user, agent, user, flowStart, call("flow", { args: ["status"] })]), false);
	// "yolo" → a re-start that only switches mode (--ui) → mockups → approve: the first start is the baseline
	assert.equal(planUnansweredSince([user, flowStart, planWrite, user, call("flow", { args: ["start", "let-48", "--ui"] }), planWrite]), false);
});
