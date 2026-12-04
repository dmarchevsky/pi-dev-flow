import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { promisify } from "node:util";
import { DEV_LOCK_MAX_MS, devLockFile, devLockHolder, devPortsFile, lockLive, releaseDevLock, tryDevLock, updateDevPorts } from "../src/runtime/checks.ts";

const run = promisify(execFile);

function makeRoot(): string {
	const root = mkdtempSync(path.join(tmpdir(), "devlock-"));
	mkdirSync(path.join(root, ".dev-flow"), { recursive: true });
	return root;
}

/** A registry entry only counts while its flow's state.json exists and is not aborted. */
function makeFlow(root: string, slug: string): void {
	mkdirSync(path.join(root, ".dev-flow", slug), { recursive: true });
	writeFileSync(path.join(root, ".dev-flow", slug, "state.json"), JSON.stringify({ slug, stage: "implement", approvals: {}, checks: {}, confirmations: {} }));
}

test("a port's deploy lock is held by one flow at a time and given back only by its holder", () => {
	const root = makeRoot();
	try {
		assert.deepEqual(tryDevLock(root, "8090", "a"), { ok: true });
		const b = tryDevLock(root, "8090", "b");
		assert.ok(!b.ok && b.heldBy.slug === "a", "a second flow is refused while the first holds it");
		assert.ok(tryDevLock(root, "8091", "b").ok, "another port is its own lock");
		assert.equal(devLockHolder(root, "8090")?.slug, "a");
		releaseDevLock(root, "8090", "b");
		assert.ok(existsSync(devLockFile(root, "8090")), "a flow cannot release a lock it does not hold");
		releaseDevLock(root, "8090", "a");
		assert.ok(!existsSync(devLockFile(root, "8090")));
		assert.ok(tryDevLock(root, "8090", "b").ok, "free again once released");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("a lock left by a dead process, an impossibly old one or this flow's own crashed run is taken over", () => {
	const root = makeRoot();
	try {
		const file = devLockFile(root, "default");
		writeFileSync(file, JSON.stringify({ slug: "gone", pid: 2 ** 31 - 2, at: new Date().toISOString() }));
		assert.ok(tryDevLock(root, "default", "a").ok, "dead pid");
		writeFileSync(file, JSON.stringify({ slug: "old", pid: process.pid, at: new Date(Date.now() - DEV_LOCK_MAX_MS - 1000).toISOString() }));
		assert.ok(tryDevLock(root, "default", "a").ok, "older than the ceiling");
		writeFileSync(file, JSON.stringify({ slug: "a", pid: process.pid, at: new Date().toISOString() }));
		assert.ok(tryDevLock(root, "default", "a").ok, "the same flow's leftover");
		assert.equal(lockLive(null), false);
		assert.equal(lockLive({ slug: "x", pid: 123, at: new Date().toISOString() }, () => false), false);
		assert.equal(lockLive({ slug: "x", pid: 123, at: new Date().toISOString() }, () => true), true);
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});

test("registry updates from many processes at once lose no entry", async () => {
	const root = makeRoot();
	try {
		const slugs = Array.from({ length: 8 }, (_, i) => `f${i}`);
		for (const s of slugs) makeFlow(root, s);
		const mod = path.resolve("src/runtime/checks.ts");
		const script = (slug: string, port: number) =>
			`import { updateDevPorts } from ${JSON.stringify(mod)};\nawait updateDevPorts(${JSON.stringify(root)}, (reg) => { reg[${JSON.stringify(String(port))}] = { slug: ${JSON.stringify(slug)}, head: "abc", at: new Date().toISOString() }; });`;
		await Promise.all(slugs.map((s, i) => run(process.execPath, ["--input-type=module", "-e", script(s, 9000 + i)])));
		await updateDevPorts(root, (reg) => {
			reg["8999"] = { slug: "f0", head: "abc", at: new Date().toISOString(), deploying: true };
		});
		const reg = JSON.parse(readFileSync(devPortsFile(root), "utf8")) as Record<string, { slug: string }>;
		assert.equal(Object.keys(reg).length, slugs.length + 1, JSON.stringify(reg));
		assert.ok(!existsSync(`${devPortsFile(root)}.lock`), "the registry lock is given back");
	} finally {
		rmSync(root, { recursive: true, force: true });
	}
});
