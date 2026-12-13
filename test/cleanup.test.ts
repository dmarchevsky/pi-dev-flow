/** Feature-folder cleanup that must not leave ghosts or crash on files another user owns, and the sweep of
 *  hand-made worktrees under .dev-flow/ whose branch already merged. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { emptyFeatureDirs } from "../src/projectmd.ts";
import { mergedOrphanWorktrees, removeFeatureDir, sweepMergedOrphans } from "../src/runtime/base.ts";

const asRoot = process.getuid?.() === 0;
const git = (cwd: string, ...a: string[]) => execFileSync("git", ["-C", cwd, "-c", "user.email=t@t", "-c", "user.name=t", ...a], { encoding: "utf8" });

test("emptyFeatureDirs does not crash on a folder it cannot read, and never sweeps it", { skip: asRoot && "root reads everything" }, () => {
	const root = mkdtempSync(path.join(tmpdir(), "devflow-cleanup-"));
	const locked = path.join(root, ".dev-flow", "live", "dev-data", "letta-home");
	mkdirSync(locked, { recursive: true });
	chmodSync(locked, 0o000);
	try {
		assert.deepEqual(emptyFeatureDirs(root), [], "unreadable means it may hold anything");
	} finally {
		chmodSync(locked, 0o700);
	}
});

test("removeFeatureDir keeps state.json while anything else stays, then removes the folder", { skip: asRoot && "root can delete anything" }, () => {
	const root = mkdtempSync(path.join(tmpdir(), "devflow-cleanup-"));
	const dir = path.join(root, ".dev-flow", "ck");
	mkdirSync(path.join(dir, "plan"), { recursive: true });
	mkdirSync(path.join(dir, "dev-data", "x"), { recursive: true });
	writeFileSync(path.join(dir, "state.json"), "{}");
	writeFileSync(path.join(dir, "plan", "plan.md"), "# p\n");
	chmodSync(path.join(dir, "dev-data"), 0o500);
	try {
		assert.deepEqual(removeFeatureDir(root, "ck"), [".dev-flow/ck/dev-data"]);
		assert.ok(existsSync(path.join(dir, "state.json")), "state.json is the last thing to go");
		assert.ok(!existsSync(path.join(dir, "plan")));
	} finally {
		chmodSync(path.join(dir, "dev-data"), 0o700);
	}
	assert.deepEqual(removeFeatureDir(root, "ck"), []);
	assert.ok(!existsSync(dir));
	assert.deepEqual(removeFeatureDir(root, "ck"), [], "an absent folder is already done");
});

test("merged orphan worktrees under .dev-flow/ are swept; dirty, unmerged and flow-owned ones stay", async () => {
	const base = mkdtempSync(path.join(tmpdir(), "devflow-cleanup-"));
	const origin = path.join(base, "origin.git");
	const repo = path.join(base, "repo");
	execFileSync("git", ["init", "-q", "--bare", "-b", "main", origin]);
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	writeFileSync(path.join(repo, "README.md"), "x\n");
	git(repo, "add", "-A");
	git(repo, "commit", "-qm", "init");
	git(repo, "remote", "add", "origin", origin);
	const add = (name: string) => {
		git(repo, "worktree", "add", "-q", "-b", `feat/${name}`, `.dev-flow/${name}/worktree`);
		const wt = path.join(repo, ".dev-flow", name, "worktree");
		writeFileSync(path.join(wt, `${name}.txt`), "x\n");
		git(wt, "add", "-A");
		git(wt, "commit", "-qm", name);
		return wt;
	};
	add("merged");
	const dirty = add("dirty");
	add("unmerged");
	add("owned");
	git(repo, "merge", "-q", "--no-ff", "-m", "m1", "feat/merged");
	git(repo, "merge", "-q", "--no-ff", "-m", "m2", "feat/dirty");
	git(repo, "merge", "-q", "--no-ff", "-m", "m3", "feat/owned");
	git(repo, "push", "-q", "origin", "main");
	git(repo, "fetch", "-q", "origin");
	writeFileSync(path.join(dirty, "late.txt"), "x\n");
	writeFileSync(path.join(repo, ".dev-flow", "owned", "state.json"), JSON.stringify({ slug: "owned", stage: "release", branch: "feat/owned", worktree: ".dev-flow/owned/worktree", approvals: {}, checks: {} }));

	const found = await mergedOrphanWorktrees(repo, "main", "");
	assert.deepEqual(found.map((f) => f.branch), ["feat/merged"]);
	const notes = await sweepMergedOrphans(repo, found);
	assert.deepEqual(notes, [".dev-flow/merged/worktree (branch feat/merged, deleted)"]);
	assert.ok(!existsSync(path.join(repo, ".dev-flow", "merged")), "the emptied feature folder goes too");
	assert.ok(!git(repo, "branch", "--list", "feat/merged").trim());
	for (const keep of ["dirty", "unmerged", "owned"]) assert.ok(existsSync(path.join(repo, ".dev-flow", keep, "worktree")), `${keep} stays`);
});
