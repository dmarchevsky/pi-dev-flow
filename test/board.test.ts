import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { runFlow } from "../src/runtime/gates.ts";
import { readState, writeClaim, writeState } from "../src/runtime/base.ts";
import { BOARD_IMAGE_BUDGET, boardAnswer, boardLines, boardProps, parseBoardMessage } from "../src/runtime/board.ts";
import { isWeb } from "../extensions/dev-flow.ts";
import { spec } from "./helpers/spec.ts";

function makeRepo(): { repo: string; outside: string; cleanup: () => void } {
	const dir = mkdtempSync(path.join(tmpdir(), "board-"));
	const repo = path.join(dir, "repo");
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	execFileSync("git", ["-C", repo, "config", "user.email", "t@t"]);
	execFileSync("git", ["-C", repo, "config", "user.name", "t"]);
	writeFileSync(path.join(repo, "README.md"), "# r\n");
	mkdirSync(path.join(repo, ".dev-flow"));
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## global\n\n## release\n\n```flow\nmerge = any\n```\n");
	execFileSync("git", ["-C", repo, "add", "-A"]);
	execFileSync("git", ["-C", repo, "commit", "-qm", "init"], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
	const outside = path.join(dir, "secret.png");
	writeFileSync(outside, "not yours");
	return { repo, outside, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const sess = (key = "k1") => {
	const s = { key, slug: null as string | null, bind: (x: string | null) => void (s.slug = x), rename: () => {}, operatorMessages: 5, operatorText: "yes" };
	return s;
};
const ui = { hasUI: false, confirm: async () => false };

async function flowWithPlan(repo: string, outside: string, slug = "demo", key = "k1"): Promise<string> {
	await runFlow(["start", slug], repo, ui, sess(key));
	writeClaim(repo, slug, key); // what the extension records for the session that started it
	const plan = path.join(repo, ".dev-flow", slug, "plan");
	mkdirSync(path.join(plan, "mockups"), { recursive: true });
	writeFileSync(path.join(plan, "mockups", "login.png"), "png bytes");
	writeFileSync(path.join(plan, "plan.md"), spec({ body: `Show it.\n\n![login](mockups/login.png)\n\n![stolen](${path.relative(plan, outside)})\n\n![remote](https://example.com/x.png)` }));
	return slug;
}

test("boardProps: the flows, the plan with its mockups inline, and nothing read from outside the repo", async () => {
	const { repo, outside, cleanup } = makeRepo();
	try {
		const slug = await flowWithPlan(repo, outside);
		const p = boardProps(repo, "k1");
		assert.equal(p.v, 1);
		assert.equal(p.flow?.slug, slug);
		assert.match(p.flow!.line, /plan · <code>demo<\/code>/);
		assert.ok(p.plan, "the plan is on the board");
		assert.match(p.plan!.html, /<img src="data:image\/png;base64,cG5nIGJ5dGVz" alt="login">/);
		assert.doesNotMatch(p.plan!.html, /bm90IHlvdXJz/, "a path out of the repo is never read");
		assert.match(p.plan!.html, /\[image: stolen — /, "it shows as its name instead");
		assert.deepEqual(p.plan!.skipped, ["secret.png"]);
		// a remote image stays an <img>: pi-web's card CSP (img-src data: blob: only) blocks the load, so the frame
		// shows its alt text and nothing leaves the machine
		assert.match(p.plan!.html, /<img src="https:\/\/example\.com\/x\.png" alt="remote">/);
		assert.equal(p.ask, undefined);
		assert.deepEqual(p.answers, []);
		assert.ok(boardLines(p).some((l) => l.includes("demo")), "the CLI list names the flow");
	} finally {
		cleanup();
	}
});

test("boardProps: the image budget, the pending question and its answers — the session's own flow only", async () => {
	const { repo, outside, cleanup } = makeRepo();
	try {
		const slug = await flowWithPlan(repo, outside);
		const big = path.join(repo, ".dev-flow", slug, "plan", "mockups", "big.png");
		writeFileSync(big, Buffer.alloc(BOARD_IMAGE_BUDGET + 1));
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), spec({ body: "![big](mockups/big.png)\n\n![login](mockups/login.png)" }));
		writeState(repo, { ...readState(repo, slug)!, pendingAsk: "Approve?" });
		await runFlow(["start", "other"], repo, ui, sess("k2"));
		writeClaim(repo, "other", "k2");
		const p = boardProps(repo, "k1");
		assert.equal(p.flow?.slug, slug, "the session's own flow");
		assert.deepEqual(p.plan!.skipped, ["big.png"], "past the budget an image is named, not inlined");
		assert.match(p.plan!.html, /data:image\/png;base64,/, "the small one still fits");
		assert.equal(p.ask, "Approve?");
		assert.deepEqual(p.answers, ["yes", "no", "yolo"]);
		assert.match(p.askLine!, /<strong>Approve\?<\/strong>/);
		assert.equal(boardProps(repo, "k2").flow?.slug, "other", "the other session sees its own");
		assert.equal(boardProps(repo, "k2").ask, undefined, "and not this flow's question");
		const none = boardProps(repo, "nobody");
		assert.deepEqual(none, { v: 1, answers: [] }, "an unbound session's board shows no flow");
		assert.match(boardLines(none).join("\n"), /no flow is bound to this session/);
	} finally {
		cleanup();
	}
});

test("boardAnswer: the operator's chat words for the question on show — never for one that moved on, or another session's flow", async () => {
	const { repo, outside, cleanup } = makeRepo();
	try {
		const slug = await flowWithPlan(repo, outside);
		writeState(repo, { ...readState(repo, slug)!, pendingAsk: "Approve?" });
		assert.equal(boardAnswer(repo, "k1", { type: "answer", slug, ask: "Approve?", answer: "yes" }), "Approve? — demo: yes");
		assert.equal(boardAnswer(repo, "k1", { type: "answer", slug, ask: "Approve?", answer: "yolo" }), "Approve? — demo: yolo");
		assert.equal(boardAnswer(repo, "k1", { type: "answer", slug, ask: "Approve?", answer: "no", text: " make it bigger " }), "Approve? — demo: no — make it bigger");
		assert.equal(boardAnswer(repo, "k1", { type: "answer", slug, ask: "Approve?", answer: "no", text: "  " }), null, "a no needs its reason");
		assert.equal(boardAnswer(repo, "k1", { type: "answer", slug, ask: "Verified?", answer: "yes" }), null, "the card showed a question the flow no longer asks");
		assert.equal(boardAnswer(repo, "k1", { type: "answer", slug: "gone", ask: "Approve?", answer: "yes" }), null);
		assert.equal(boardAnswer(repo, "k2", { type: "answer", slug, ask: "Approve?", answer: "yes" }), null, "another session cannot answer this flow");
		writeState(repo, { ...readState(repo, slug)!, pendingAsk: "Dev port?" });
		assert.equal(boardAnswer(repo, "k1", { type: "answer", slug, ask: "Dev port?", answer: "yolo" }), null, "yolo answers only the gate questions");
	} finally {
		cleanup();
	}
});

test("parseBoardMessage takes only the answer the card sends", () => {
	assert.equal(parseBoardMessage({ type: "select", slug: "a" }), null, "there is no flow to pick any more");
	assert.deepEqual(parseBoardMessage({ type: "answer", slug: "a", ask: "Approve?", answer: "no", text: "x".repeat(5000) }), { type: "answer", slug: "a", ask: "Approve?", answer: "no", text: "x".repeat(4000) });
	assert.equal(parseBoardMessage({ type: "answer", slug: "a", ask: "Approve?", answer: "maybe" }), null);
	assert.equal(parseBoardMessage({ type: "select" }), null);
	assert.equal(parseBoardMessage("yes"), null);
	assert.equal(parseBoardMessage(null), null);
});

test("isWeb: pi-web ≥ 0.21 reports mode tui — its server's NEXT_RUNTIME tells it apart; a CLI does not have it", () => {
	assert.equal(isWeb({ mode: "tui" }, { NEXT_RUNTIME: "nodejs" }), true, "pi-web 0.21+");
	assert.equal(isWeb({ mode: "rpc" }, {}), true, "pi-web before 0.21");
	assert.equal(isWeb({ mode: "tui" }, {}), false, "the pi CLI");
});
