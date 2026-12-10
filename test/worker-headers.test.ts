/**
 * A stage worker sends its own session headers (x-session-id / -name / -priority), through the real
 * spawn seam and a real pi session. It is built from a loader that holds only what is on disk, so no
 * host extension (pi-web's built-in pi-session copy) ever reached it, and ollamaMQ listed every
 * worker without a name. An installed pi-session package stays the one source when present.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import type { AgentSession } from "@earendil-works/pi-coding-agent";
import { branchPriority, headerSlug, stageWorkerSpawn, WORKER_HEADERS_EXTENSION } from "../src/runtime/workers.ts";

function sandbox(t: { after(fn: () => void): void }) {
	const base = mkdtempSync(path.join(tmpdir(), "devflow-headers-"));
	const agentDir = path.join(base, "agent");
	const work = path.join(base, "work");
	mkdirSync(agentDir);
	mkdirSync(work);
	const prev = process.env.PI_CODING_AGENT_DIR;
	process.env.PI_CODING_AGENT_DIR = agentDir;
	t.after(() => {
		if (prev === undefined) delete process.env.PI_CODING_AGENT_DIR;
		else process.env.PI_CODING_AGENT_DIR = prev;
		rmSync(base, { recursive: true, force: true });
	});
	return { agentDir, work };
}

const headersOf = (s: AgentSession) => s.extensionRunner.emitBeforeProviderHeaders({}) as Promise<Record<string, string | null>>;

test("a worker sends its own id, its name's slug and the driver's priority", async (t) => {
	const { work } = sandbox(t);
	const normal = await stageWorkerSpawn.run({ work, model: undefined, name: "⏳ let-34-file-attachments review", tools: ["read", "bash"] });
	t.after(() => normal.dispose());
	let h = await headersOf(normal);
	assert.equal(h["x-session-id"], normal.sessionManager.getSessionId());
	assert.equal(h["x-session-name"], "let-34-file-attachments-review");
	assert.ok(!h["x-session-priority"], "normal sends no priority");

	// the final ✓ rename keeps the same slug
	normal.setSessionName("✓ let-34-file-attachments review · approve");
	h = await headersOf(normal);
	assert.equal(h["x-session-name"], "let-34-file-attachments-review-approve");

	const high = await stageWorkerSpawn.run({ work, model: undefined, name: "⏳ x reflect", tools: ["read", "bash"], priority: "high" });
	t.after(() => high.dispose());
	h = await headersOf(high);
	assert.equal(h["x-session-priority"], "high");
	assert.notEqual(h["x-session-id"], normal.sessionManager.getSessionId());
});

test("an installed pi-session package stays the one source of the headers", async (t) => {
	const { agentDir, work } = sandbox(t);
	mkdirSync(path.join(agentDir, "extensions"));
	writeFileSync(path.join(agentDir, "extensions", "pi-session.ts"), `export default function (pi) {
	pi.registerCommand("prio", { description: "prio", handler: async () => {} });
	pi.on("before_provider_headers", (event) => { event.headers["x-session-name"] = "from-package"; });
}
`);
	const worker = await stageWorkerSpawn.run({ work, model: undefined, name: "⏳ y review", tools: ["read", "bash"], priority: "top" });
	t.after(() => worker.dispose());
	const paths = worker.extensionRunner.getExtensionPaths();
	assert.ok(!paths.includes(`<inline:${WORKER_HEADERS_EXTENSION}>`), "the worker's own copy steps aside");
	const h = await headersOf(worker);
	assert.equal(h["x-session-name"], "from-package");
	assert.ok(!h["x-session-priority"], "no second writer adds the worker's level");
});

test("branchPriority reads the last /prio claim; headerSlug matches pi-session's", () => {
	const claim = (prio: unknown) => ({ type: "custom", customType: "pi-session", data: { prio } });
	assert.equal(branchPriority([]), "normal");
	assert.equal(branchPriority([claim("high"), { type: "message" }, claim("low")]), "low");
	assert.equal(branchPriority([claim("top"), claim("bogus")]), "top");
	assert.equal(headerSlug("⏳ Héllo  World — review"), "hello-world-review");
	assert.equal(headerSlug("a".repeat(80)).length, 64);
});
