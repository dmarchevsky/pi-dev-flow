import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { rebaseReplays, reviewHeadAcrossRebase } from "../src/runtime/ship.ts";
import { changedPaths } from "../src/runtime/checks.ts";

const git = (cwd: string, ...a: string[]) => execFileSync("git", a, { cwd, encoding: "utf8", env: { ...process.env, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" } }).trim();
const commit = (cwd: string, file: string, body: string, msg: string) => {
	writeFileSync(path.join(cwd, file), body);
	git(cwd, "add", file);
	git(cwd, "commit", "-q", "-m", msg);
	return git(cwd, "rev-parse", "HEAD");
};

/** main: app.js with two regions; the feature edits the bottom one, then main edits the top one (another flow's
 *  merge touching the same file) — the Dec 17 shape: verify rebased, and the review was asked for again. */
function repo() {
	const dir = mkdtempSync(path.join(tmpdir(), "review-rebase-"));
	git(dir, "init", "-q", "-b", "main");
	commit(dir, "app.js", "top\n\n\n\n\n\nbottom\n", "base");
	git(dir, "checkout", "-q", "-b", "feat/x");
	const reviewed = commit(dir, "app.js", "top\n\n\n\n\n\nbottom feature\n", "feat");
	git(dir, "checkout", "-q", "main");
	commit(dir, "app.js", "top other flow\n\n\n\n\n\nbottom\n", "other flow");
	git(dir, "checkout", "-q", "feat/x");
	git(dir, "rebase", "-q", "main");
	return { dir, reviewed };
}

test("a rebase that replays the reviewed commits carries the review to their new ids", async () => {
	const { dir, reviewed } = repo();
	try {
		const mb = git(dir, "merge-base", "main", "HEAD");
		const naive = await changedPaths(dir, reviewed, false);
		assert.deepEqual(naive, ["app.js"], "the old head's diff counts main's change to the branch's file — the false refusal");
		const head = git(dir, "rev-parse", "HEAD");
		assert.equal(await reviewHeadAcrossRebase(dir, reviewed, mb, "main"), head);
		assert.deepEqual(await changedPaths(dir, head, false), []);
		assert.equal((await rebaseReplays(dir, `${reviewed} --not main`, `${mb}..HEAD`)).size, 1);
		assert.equal(await reviewHeadAcrossRebase(dir, head, mb, "main"), null, "an ancestor head needs no carrying");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("a commit with new content after the replayed ones stays unreviewed", async () => {
	const { dir, reviewed } = repo();
	try {
		const replayedHead = git(dir, "rev-parse", "HEAD");
		commit(dir, "new.js", "x\n", "new work after the review");
		const mb = git(dir, "merge-base", "main", "HEAD");
		const carried = await reviewHeadAcrossRebase(dir, reviewed, mb, "main");
		assert.equal(carried, replayedHead);
		assert.deepEqual(await changedPaths(dir, carried!, false), ["new.js"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});
