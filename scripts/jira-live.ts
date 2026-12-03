/** Dev-only end-to-end against a real Jira test project: init → start → create issue → mirror a question →
 *  read replies → approve (status move). Writes to that project: one issue, a few comments, transitions.
 *    node scripts/jira-live.ts <PROJECT> <Type> [<repo dir>] */
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { loadProject } from "../src/projectmd.ts";
import { runFlow } from "../src/runtime/gates.ts";
import { checkReplies, mirrorClosingMessage } from "../src/runtime/jira.ts";

const [project, type, dirArg] = process.argv.slice(2);
const repo = dirArg ?? path.join(os.homedir(), ".cache", "devflow-jira-live");
const s = { key: "live", slug: null as string | null, bind: (x: string | null) => void (s.slug = x), rename: () => {} };
const ui = { hasUI: false, confirm: async () => false };
const run = async (args: string[]) => {
	const t0 = Date.now();
	const r = await runFlow(args, repo, ui, s);
	console.log(`\n$ flow ${args.join(" ")}   (${Date.now() - t0}ms)${r.isError ? " [refused]" : ""}\n${r.text}`);
	return r;
};
// STEP=reply: the second half — read the operator's answer from Jira, then approve (moves the issue)
if (process.env.STEP === "reply") {
	s.slug = "live-check";
	const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
	const r = await checkReplies(repo, cfg, "live-check");
	console.log("check:", JSON.stringify(r, null, 1));
	if (r.relays.some((x) => x.kind === "answer")) await run(["approve", "--confirmed"]);
	console.log("\nlink:", readFileSync(path.join(repo, ".dev-flow", "live-check", "state.json"), "utf8").match(/"jira": \{[\s\S]*?\n\t\}/)?.[0]);
	process.exit(0);
}
rmSync(repo, { recursive: true, force: true });
mkdirSync(path.join(repo, ".dev-flow"), { recursive: true });
const git = (...a: string[]) => execFileSync("git", ["-C", repo, ...a], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
execFileSync("git", ["init", "-q", "-b", "main", repo]);
git("config", "user.email", "t@t");
git("config", "user.name", "t");
writeFileSync(path.join(repo, "README.md"), "# live\n");
writeFileSync(path.join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## global\n\n## release\n\n```flow\nmerge = any\n```\n");
git("add", "-A");
git("commit", "-qm", "init");
await run(["jira", "init"]);
await run(["jira", "init", `--project=${project}`]);
await run(["jira", "init", `--project=${project}`, `--types=${type}`]);
await run(["jira", "init", `--project=${project}`, `--types=${type}`, "--confirmed"]);
await run(["start", "live-check"]);
const existing = process.env.ISSUE;
if (existing) await run(["jira", "link", existing]);
else {
	await run(["jira", "create", "--summary=dev-flow live check (safe to delete)", "--description=Created by the dev-flow Jira sync end-to-end check."]);
	await run(["jira", "create", "--summary=dev-flow live check (safe to delete)", "--description=Created by the dev-flow Jira sync end-to-end check.", "--confirmed"]);
}
const slug = "live-check";
writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), "# Live check\n\nA plan to approve.\n");
await run(["approve"]);
const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
console.log("\nmirror:", await mirrorClosingMessage(repo, cfg, slug, "The plan is ready — see plan.md. Approve?"));
console.log("\ncheck:", JSON.stringify(await checkReplies(repo, cfg, slug)));
const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
console.log("\nlink:", JSON.stringify(st.jira));
