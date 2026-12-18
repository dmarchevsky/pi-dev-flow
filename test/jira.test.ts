/** Jira sync: the flow-jira block, the sync decisions, the MCP client, and the gates against a fake Atlassian MCP server. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { DEFAULT_WATCH, parseDuration, parseJiraBlock, renderJiraBlock, setJiraBlock, stageOfStatus, suggestMapping } from "../src/jira/config.ts";
import { abortStatusFor } from "../src/runtime/jira.ts";
import { classifyActivity, formatComment, MARKER, nextCheckDelay, shouldMirror, slugFromIssue } from "../src/jira/sync.ts";
import { McpClient, parseSse, type FetchLike } from "../src/jira/mcp.ts";
import { adfText } from "../src/jira/client.ts";
import { bearer, loadCreds, saveCreds } from "../src/jira/creds.ts";
import { parseProjectMd, loadProject } from "../src/projectmd.ts";
import { runFlow } from "../src/runtime/gates.ts";
import { checkReplies, jiraSeams, mirrorClosingMessage, resetJiraClients, syncStageMoves } from "../src/runtime/jira.ts";
import { JiraWatch } from "../src/runtime/jira-watch.ts";
import type { JiraConfig, JiraLink } from "../src/core.ts";
import { MIN_PLAN, change, spec } from "./helpers/spec.ts";

const CFG: JiraConfig = {
	site: "acme.atlassian.net",
	project: "DEV",
	issueTypes: ["Story"],
	status: { Story: { plan: ["To Do"], implement: ["In Progress"], "pre-release": ["In Review"], release: ["Ready for Release"], done: ["Done"] } },
	mirror: "asks",
	watch: [...DEFAULT_WATCH],
	watchCap: 72 * 3600,
};

// ---------------------------------------------------------------- config

test("flow-jira block: parses, renders back, and no block means off", () => {
	const md = ["# dev-flow", "", "## global", "", "```flow-jira", "site = https://acme.atlassian.net/", "project = DEV", "issueTypes = Story, Bug", "status.Story.plan = To Do, Backlog", "status.Story.implement = In Progress", "watch = 30m, 1h", "watchCap = 48h", "```", ""].join("\n");
	const p = parseProjectMd(md);
	assert.deepEqual(p.hard, []);
	assert.equal(p.jira?.site, "acme.atlassian.net");
	assert.deepEqual(p.jira?.issueTypes, ["Story", "Bug"]);
	assert.deepEqual(p.jira?.status.Story.plan, ["To Do", "Backlog"]);
	assert.deepEqual(p.jira?.watch, [1800, 3600]);
	assert.equal(p.jira?.watchCap, 48 * 3600);
	assert.ok(p.warn.some((w) => /Bug.*no status/.test(w)), "a type without a mapping is a warning");
	assert.equal(parseProjectMd("# dev-flow\n\n## global\n").jira, undefined, "no block: sync off");
	const back = parseJiraBlock(renderJiraBlock(p.jira!).map((line, i) => ({ line, where: `l${i}` })));
	assert.deepEqual(back.cfg, p.jira, "render → parse round-trips");
});

test("flow-jira block: missing required keys are hard errors; outside ## global it is ignored", () => {
	const bad = parseProjectMd("## global\n\n```flow-jira\nproject = DEV\n```\n");
	assert.ok(bad.hard.some((h) => /site/.test(h)));
	assert.equal(bad.jira, undefined);
	const misplaced = parseProjectMd("## implement\n\n```flow-jira\nsite = a.atlassian.net\nproject = DEV\nissueTypes = Story\n```\n");
	assert.equal(misplaced.jira, undefined);
	assert.ok(misplaced.warn.some((w) => /belongs to ## global/.test(w)));
});

test("setJiraBlock inserts under ## global, replaces in place, keeps the rest", () => {
	const md = "# dev-flow\n\n## global\n\nprose stays\n\n## release\n\n```flow\nmerge = any\n```\n";
	const once = setJiraBlock(md, CFG);
	assert.match(once, /## global\n\nprose stays\n\n```flow-jira\nsite = acme.atlassian.net[\s\S]*```\n\n## release/);
	const twice = setJiraBlock(once, { ...CFG, project: "OPS" });
	assert.equal(twice.match(/```flow-jira/g)?.length, 1);
	assert.match(twice, /project = OPS/);
	assert.match(twice, /merge = any/);
	assert.equal(parseProjectMd(twice).jira?.project, "OPS");
	assert.match(setJiraBlock("# x\n", CFG), /^## global\n\n```flow-jira/);
});

test("suggestMapping reads categories and names", () => {
	const m = suggestMapping([
		{ name: "Backlog", category: "new" },
		{ name: "To Do", category: "new" },
		{ name: "In Progress", category: "indeterminate" },
		{ name: "Code Review", category: "indeterminate" },
		{ name: "Ready for Release", category: "indeterminate" },
		{ name: "Done", category: "done" },
		{ name: "Won't Do", category: "done" },
		{ name: "Cancelled", category: "done" },
	]);
	assert.deepEqual(m.plan, ["To Do", "Backlog"], "To Do is where dev-flow moves to — first");
	assert.deepEqual(m.implement, ["In Progress"]);
	assert.deepEqual(m["pre-release"], ["Code Review"]);
	assert.deepEqual(m.release, ["Ready for Release"]);
	assert.deepEqual(m.done, ["Done"], "a cancel status is done by category but never suggested for done");
	assert.deepEqual(m.dropped, ["Won't Do", "Cancelled"]);
	// the real LET workflow: Plan is in progress by category but plan by name
	const let_ = suggestMapping(["Verify:indeterminate", "Done:done", "To Do:new", "Release:indeterminate", "Plan:indeterminate", "Implement:indeterminate"].map((x) => ({ name: x.split(":")[0], category: x.split(":")[1] })));
	assert.deepEqual(let_, { plan: ["Plan", "To Do"], implement: ["Implement"], "pre-release": ["Verify"], release: ["Release"], done: ["Done"] });
	assert.equal(stageOfStatus(CFG, "Story", "in progress"), "implement");
	assert.equal(parseDuration("2h"), 7200);
	assert.equal(parseDuration("soon"), undefined);
});

// ---------------------------------------------------------------- sync decisions

const link = (over: Partial<JiraLink> = {}): JiraLink => ({ key: "DEV-1", type: "Story", site: CFG.site, accountId: "me", posted: ["c1"], seenUntil: "2026-12-01T10:00:00.000Z", lastStatus: "To Do", ...over });
const cm = (id: string, authorId: string, body: string, created: string) => ({ id, authorId, authorName: authorId === "me" ? "Me" : "Bob", body, created });

test("classifyActivity: the token owner's comment answers; dev-flow's own and others' do not", () => {
	const r = classifyActivity({
		link: link(),
		cfg: CFG,
		state: { slug: "s", stage: "plan", pendingAsk: "Approve?" },
		status: "To Do",
		comments: [
			cm("c1", "me", "**dev-flow is waiting on: Approve?**", "2026-12-01T10:01:00.000Z"),
			cm("c2", "me", `something\n${MARKER} s`, "2026-12-01T10:02:00.000Z"),
			cm("c3", "bob", "looks fine to me", "2026-12-01T10:03:00.000Z"),
			cm("c4", "me", "Approved", "2026-12-01T10:04:00.000Z"),
			cm("c0", "me", "old", "2026-12-01T09:00:00.000Z"),
		],
	});
	assert.deepEqual(
		r.relays.map((x) => x.kind),
		["info", "answer"],
	);
	assert.match(r.relays[1].text, /^\[Jira DEV-1 · your comment\] Approved$/);
	assert.match(r.relays[0].text, /Bob — information only/);
	assert.equal(r.seenUntil, "2026-12-01T10:04:00.000Z");
});

test("classifyActivity: with a bot token, the answerers' comments answer — the token's account no longer does unless listed", () => {
	const link: JiraLink = { key: "DEV-1", type: "Story", site: "acme.atlassian.net", accountId: "bot", posted: ["1"], seenCommentId: "0", lastStatus: "To Do" };
	const cm = (id: string, authorId: string, body: string) => ({ id, authorId, authorName: authorId, body, created: "2026-12-04T17:03-0800" });
	const r = classifyActivity({ link, cfg: { ...CFG, answerers: ["557058:pat"] }, state: { slug: "s", stage: "plan", pendingAsk: "Approve?" }, comments: [cm("1", "bot", "dev-flow's own"), cm("2", "557058:pat", "Approved"), cm("3", "bot", "typed as the bot"), cm("4", "bob", "lgtm")], status: "To Do" });
	assert.deepEqual(
		r.relays.map((x) => `${x.kind}:${x.text.slice(0, 40)}`),
		["answer:[Jira DEV-1 · your comment] Approved", "info:[Jira DEV-1 · comment from bot — informa", "info:[Jira DEV-1 · comment from bob — informa"],
	);
	const both = classifyActivity({ link, cfg: { ...CFG, answerers: ["token", "557058:pat"] }, state: { slug: "s", stage: "plan", pendingAsk: "Approve?" }, comments: [cm("3", "bot", "typed as the bot")], status: "To Do" });
	assert.equal(both.relays[0].kind, "answer", "token lists the token's own account");
});

test("classifyActivity: a move into the answering stage's status is the answer; other moves are information", () => {
	const ans = classifyActivity({ link: link(), cfg: CFG, state: { slug: "s", stage: "plan", pendingAsk: "Approve?" }, status: "In Progress", comments: [] });
	assert.equal(ans.relays[0].kind, "answer");
	assert.match(ans.relays[0].text, /Approved$/);
	assert.equal(ans.lastStatus, "In Progress");
	const info = classifyActivity({ link: link(), cfg: CFG, state: { slug: "s", stage: "plan", pendingAsk: "Approve?" }, status: "In Review", comments: [] });
	assert.equal(info.relays[0].kind, "info");
	const same = classifyActivity({ link: link(), cfg: CFG, state: { slug: "s", stage: "plan" }, status: "To Do", comments: [] });
	assert.equal(same.relays.length, 0);
	// LET-4: the agent asked in its own words, Approve? was never run — moving the issue on still approves
	const informal = classifyActivity({ link: link(), cfg: CFG, state: { slug: "s", stage: "plan" }, status: "In Progress", comments: [] });
	assert.equal(informal.relays[0].kind, "answer");
	assert.match(informal.relays[0].text, /the operator's answer to Approve\? \(not asked formally yet[^\]]*\] Approved$/);
	const verify = classifyActivity({ link: link(), cfg: CFG, state: { slug: "s", stage: "implement" }, status: "In Review", comments: [] });
	assert.match(verify.relays[0].text, /answer to Verified\?[^\]]*\] Verified$/);
	// a move past the next stage, or one another question is pending on, is still information
	const skip = classifyActivity({ link: link(), cfg: CFG, state: { slug: "s", stage: "plan" }, status: "Done", comments: [] });
	assert.equal(skip.relays[0].kind, "info");
	const other = classifyActivity({ link: link(), cfg: CFG, state: { slug: "s", stage: "plan", pendingAsk: "Jira project?" }, status: "In Progress", comments: [] });
	assert.equal(other.relays[0].kind, "info", "a different pending question is not answered by a move");
});

test("shouldMirror and formatComment", () => {
	assert.equal(shouldMirror("asks", undefined, "Done, tests are green."), false);
	assert.equal(shouldMirror("asks", undefined, "Should I also update the docs?"), true);
	assert.equal(shouldMirror("asks", undefined, "ran `x?`\n```\nwhat?\n```\nok."), false, "a question mark in code is not a question");
	assert.equal(shouldMirror("asks", "Approve?", "Here is the plan."), true);
	assert.equal(shouldMirror("all", undefined, "Done."), true);
	// LET-23: the Approve? ask went out with options after it, so no line ended in "?" and nothing was mirrored
	assert.equal(shouldMirror("asks", undefined, "**Approve?** and the release call: I propose a minor.\n\nNext steps:\n- approve minor"), true);
	assert.equal(shouldMirror("asks", undefined, "Ran `flow approve` — the plan was Approved."), false, "a gate word without its question mark is not an ask");
	const c = formatComment({ slug: "s", ask: "Approve?", text: "Plan below.", attachments: ["plan.md"], answerStatus: "In Progress" });
	assert.match(c, /waiting on: Approve\?/);
	assert.match(c, /move the issue to \*\*In Progress\*\*/);
	assert.ok(c.endsWith(`${MARKER} s`));
});

test("nextCheckDelay: 30m, 1h, 2h, 4h, then every 4h, until the cap", () => {
	const t0 = Date.parse("2026-12-01T00:00:00Z");
	const cfg = { watch: DEFAULT_WATCH, watchCap: 72 * 3600 };
	const H = 3600_000;
	assert.equal(nextCheckDelay(cfg, t0, 0, t0), 0.5 * H);
	assert.equal(nextCheckDelay(cfg, t0, 1, t0 + 0.5 * H), 1 * H);
	assert.equal(nextCheckDelay(cfg, t0, 2, t0 + 1.5 * H), 2 * H);
	assert.equal(nextCheckDelay(cfg, t0, 3, t0 + 3.5 * H), 4 * H);
	assert.equal(nextCheckDelay(cfg, t0, 4, t0 + 7.5 * H), 4 * H);
	// the last check lands on the cap, then the watch ends
	assert.equal(nextCheckDelay(cfg, t0, 20, t0 + 70 * H), 2 * H);
	assert.equal(nextCheckDelay(cfg, t0, 21, t0 + 72 * H), null);
	assert.equal(slugFromIssue("DEV-12", "Add the Login page!"), "dev-12-add-the-login-page");
});

test("adf → text", () => {
	assert.equal(adfText({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Appro" }, { type: "text", text: "ved" }] }] }).trim(), "Approved");
});

// ---------------------------------------------------------------- credentials

test("credentials: a token per site, env overrides the file; the file is 0600; older files with an email still load", () => {
	const dir = mkdtempSync(path.join(tmpdir(), "jira-creds-"));
	try {
		const file = path.join(dir, "dev-flow", "jira.json");
		saveCreds("https://Acme.atlassian.net/", "tok", file);
		assert.equal(statSync(file).mode & 0o777, 0o600);
		assert.deepEqual(JSON.parse(readFileSync(file, "utf8")), { sites: { "acme.atlassian.net": { token: "tok" } } });
		assert.deepEqual(loadCreds(undefined, {}, file), { site: "acme.atlassian.net", token: "tok", source: "file" });
		assert.deepEqual(loadCreds("acme.atlassian.net", { JIRA_API_TOKEN: "t" }, file), { site: "acme.atlassian.net", token: "t", source: "env" }, "no JIRA_EMAIL needed");
		assert.equal(loadCreds("other.atlassian.net", {}, file), null);
		writeFileSync(file, JSON.stringify({ sites: { "old.atlassian.net": { email: "a@b", token: "old", auth: "basic" } } }));
		assert.deepEqual(loadCreds("old.atlassian.net", {}, file), { site: "old.atlassian.net", token: "old", source: "file" });
		assert.equal(bearer({ token: "tok" }), "Bearer tok");
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

// ---------------------------------------------------------------- fake Atlassian MCP server

interface Fake {
	fetch: FetchLike;
	comments: { id: string; author: { accountId: string; displayName: string }; body: string; created: string; format?: string }[];
	/** the site refuses HTML comment bodies */
	htmlOff?: boolean;
	/** refuse this many HTML comments that carry media, the way the live server did on LET-16 */
	loseMedia?: number;
	attachments: string[];
	status: string;
	calls: string[];
	created: { key: string; type: string; summary: string; description: string }[];
	/** Atlassian Media: uploaded file id → name; mediaDown makes phase 1 fail */
	media: Map<string, string>;
	mediaDown?: boolean;
	/** the phase-1 reply: the old Media request (default), the single-use link (2026-12-15 on), or a shape nobody knows */
	uploadShape?: "media" | "link" | "garbled";
	/** single-use upload links handed out and not yet used: id → file name */
	links: Map<string, string>;
	authOk: boolean;
	/** HTTP failures for the next tools/call requests: `ran` = the server ran the tool, then the answer was lost */
	failCalls: { status: number; ran?: boolean }[];
	/** tools the token is not offered (a missing scope) */
	hidden: string[];
	/** the sites the token reaches */
	sites: string[];
	/** getJiraIssue fails (the probe's call) */
	probeDown?: boolean;
	/** a fixed `updated`: changes within one minute, which Jira's minute-precision stamp does not show */
	sameMinute?: string;
}

function fakeAtlassian(): Fake {
	const T = (name: string, props: string[]) => ({ name, inputSchema: { type: "object", properties: Object.fromEntries(props.map((p) => [p, {}])) } });
	const tools = [
		T("getJiraCurrentUser", ["cloudId"]),
		T("getAccessibleAtlassianResources", []),
		T("listJiraProjects", ["cloudId", "maxResults"]),
		T("listJiraProjectIssueTypesMetadata", ["cloudId", "projectIdOrKey"]),
		T("listJiraStatuses", ["cloudId", "mode", "projectKey", "issueType"]),
		T("getJiraIssue", ["cloudId", "issueIdOrKey", "fields"]),
		T("listJiraIssueComments", ["cloudId", "issueIdOrKey", "startAt", "maxResults", "orderBy", "view"]),
		T("addOrEditJiraIssueComment", ["cloudId", "issueIdOrKey", "commentBody", "contentFormat"]),
		T("uploadAttachmentToJiraIssue", ["cloudId", "issueIdOrKey", "filePath", "fileId"]),
		T("listJiraIssueTransitions", ["cloudId", "issueIdOrKey"]),
		T("transitionJiraIssue", ["cloudId", "issueIdOrKey", "transition"]),
		T("createJiraIssue", ["cloudId", "projectKey", "issueTypeName", "summary", "description", "contentFormat"]),
		T("searchJiraIssuesUsingJql", ["cloudId", "jql", "maxResults", "fields", "view"]),
	];
	const WF = ["To Do", "In Progress", "In Review", "Ready for Release", "Done", "Won't Do"];
	const f: Fake = { comments: [], attachments: [], status: "To Do", calls: [], created: [], media: new Map(), links: new Map(), authOk: true, failCalls: [], hidden: [], sites: ["acme.atlassian.net"], fetch: undefined as unknown as FetchLike };
	let n = 0;
	let tick = Date.now() - 3600_000;
	const handle = (name: string, a: Record<string, unknown>): unknown => {
		switch (name) {
			case "getJiraCurrentUser":
				return { accountId: "me", displayName: "Dima" };
			case "getAccessibleAtlassianResources":
				return { data: { resources: f.sites.map((h, i) => ({ cloudId: i ? `cloud-${i + 1}` : "cloud-1", url: `https://${h}`, products: [{ id: "jira", access: "read-write" }] })) } }; // the live server's shape
			case "listJiraProjects":
				return { values: [{ key: "DEV", name: "Development" }] };
			case "listJiraProjectIssueTypesMetadata":
				return { issueTypes: [{ id: "1", name: "Story" }, { id: "2", name: "Bug" }, { id: "3", name: "Sub-task", subtask: true }] };
			case "listJiraStatuses":
				if (a.mode !== "project" || a.projectKey !== "DEV") throw new Error("mode project + projectKey required");
				return [{ name: "Story", statuses: WF.map((s) => ({ name: s, statusCategory: { key: s === "To Do" ? "new" : s === "Done" || s === "Won't Do" ? "done" : "indeterminate" } })) }, { name: "Bug", statuses: [] }];
			case "createJiraIssue": {
				const key = `${a.projectKey}-${100 + f.created.length}`;
				f.created.push({ key, type: String(a.issueTypeName), summary: String(a.summary), description: String(a.description ?? "") });
				return { id: "9", key };
			}
			case "getJiraIssue": {
				// `updated` moves with every comment and status move, as Jira's does
				let updated = `2026-12-04T10:${String(f.comments.length).padStart(2, "0")}:00.000+0000~${f.status}`;
				if (f.probeDown) throw new Error("rate limited");
				if (f.sameMinute) updated = f.sameMinute;
				if (a.fields && /updated/.test(String(a.fields))) return { key: a.issueIdOrKey, fields: { updated, status: { name: f.status } } };
				const made = f.created.find((c) => c.key === a.issueIdOrKey);
				if (made) return { key: made.key, fields: { summary: made.summary, description: made.description, status: { name: f.status }, issuetype: { name: made.type } } };
				return { key: a.issueIdOrKey, fields: { summary: "Add login page", description: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Users need to log in." }] }] }, status: { name: f.status }, issuetype: { name: "Story" } } };
			}
			case "listJiraIssueComments": {
				// newest first, paged like the live server (startAt, maxResults capped at 20, isLast)
				const all = [...f.comments].reverse();
				const at = Number(a.startAt ?? 0);
				const page = all.slice(at, at + Math.min(Number(a.maxResults ?? 20), 20));
				return { data: { startAt: at, maxResults: page.length, total: all.length, isLast: at + page.length >= all.length, comments: page } };
			}
			case "addOrEditJiraIssueComment": {
				if (a.contentFormat === "html" && f.htmlOff) throw new Error("contentFormat html is not enabled for this site");
				if (a.contentFormat === "html" && f.loseMedia && /data-type="media"/.test(String(a.commentBody))) {
					f.loseMedia--;
					throw new Error("This HTML would lose inline media for 1 file(s) on conversion (data-id x,)");
				}
				const id = String(10000 + ++n);
				f.comments.push({ id, author: { accountId: "me", displayName: "Dima" }, body: String(a.commentBody), created: new Date((tick += 1000)).toISOString(), format: String(a.contentFormat ?? "markdown") });
				return { data: { message: `Comment added to ${a.issueIdOrKey} successfully`, commentId: id } };
			}
			case "uploadAttachmentToJiraIssue": {
				if (f.mediaDown) throw new Error("Failed to prepare attachment upload");
				if (a.fileId) {
					const name = f.media.get(String(a.fileId));
					if (!name) throw new Error("unknown fileId");
					f.attachments.push(name);
					return { data: { message: "attached" } };
				}
				const name = path.basename(String(a.filePath));
				if (f.uploadShape === "garbled") return { data: { message: "Run it", uploadCommand: "curl 'https://elsewhere.example.com/u/1'", collection: "c1" } };
				// the live server's shape since 2026-12-15: a single-use link on the MCP host, no header, collection beside it
				if (f.uploadShape === "link") {
					const link = `l${f.links.size + 1}`;
					f.links.set(link, name);
					return { data: { message: "Run uploadCommand", uploadCommand: `curl --data-binary '@${a.filePath}' -L -X POST 'https://mcp.atlassian.com/v2/upload/r13-${link}'`, collection: "upload-user-collection--1", fileName: name } };
				}
				return { data: { message: "Run uploadCommand", uploadCommand: `curl --location 'https://api.media.atlassian.com/file/binary?collection=c1&name=${name}' --header 'Accept: application/json' --header 'Authorization: Bearer media-tok' --header 'X-Client-Id: cid' --data-binary '@${a.filePath}'` } };
			}
			case "searchJiraIssuesUsingJql": {
				// the compact view leaves reporter out, as the live server does
				const pat = { accountId: "557058:pat", displayName: "Pat" };
				return { data: { issues: [{ key: "DEV-1", fields: a.view === "full" ? { reporter: pat, assignee: null, creator: { accountId: "me", displayName: "Dima" } } : { assignee: null } }], isLast: true } };
			}
			case "listJiraIssueTransitions":
				return { transitions: WF.filter((s) => s !== f.status).map((s, i) => ({ id: String(i + 10), name: `to ${s}`, to: { name: s } })) };
			case "transitionJiraIssue": {
				const id = (a.transition as { id: string }).id;
				f.status = WF.filter((s) => s !== f.status)[Number(id) - 10];
				return {};
			}
		}
		throw new Error(`no tool ${name}`);
	};
	f.fetch = async (url, init) => {
		const link = /^https:\/\/mcp\.atlassian\.com\/v2\/upload\/r13-(\w+)$/.exec(url);
		if (link) {
			const name = f.links.get(link[1]);
			f.links.delete(link[1]); // works once
			if (!name) return { ok: false, status: 410, headers: { get: () => "text/plain" }, text: async () => "This upload link has expired" };
			const id = `m${f.media.size + 1}`;
			f.media.set(id, name);
			return { ok: true, status: 201, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ data: { id, name, processingStatus: "pending" } }) };
		}
		if (url.startsWith("https://api.media.atlassian.com/file/binary")) {
			assert.equal(init.headers.authorization, "Bearer media-tok", "the media request carries the minted token");
			const id = `m${f.media.size + 1}`;
			f.media.set(id, new URL(url).searchParams.get("name") ?? "?");
			return { ok: true, status: 201, headers: { get: () => "application/json" }, text: async () => JSON.stringify({ data: { id, processingStatus: "pending" } }) };
		}
		// one path: nothing but the MCP server (and the Media upload it mints) is ever called
		assert.ok(!/\/rest\/api\/|api\.atlassian\.com\/ex\/jira|_edge\/tenant_info/.test(url), `dev-flow went around the MCP server: ${url}`);
		const msg = JSON.parse(init.body ?? "{}") as { id?: number; method: string; params?: { name?: string; arguments?: Record<string, unknown> } };
		const headers = new Map([["content-type", "text/event-stream"], ["mcp-session-id", "sess-1"]]);
		const res = (status: number, body: string) => ({ ok: status < 300, status, headers: { get: (k: string) => headers.get(k.toLowerCase()) ?? null }, text: async () => body });
		if (!f.authOk) return res(401, "Unauthorized");
		// a scoped token as Basic: the handshake works, the server sees no site (what the live server does)
		const granted = /^Bearer /.test(init.headers.authorization ?? "");
		if (msg.id === undefined) return res(202, "");
		let result: unknown;
		if (msg.method === "initialize") result = { protocolVersion: "2025-06-18", capabilities: { tools: {} } };
		else if (msg.method === "tools/list") result = { tools: tools.filter((t) => !f.hidden.includes(t.name)) };
		else if (msg.method === "tools/call") {
			f.calls.push(msg.params!.name!);
			const fail = f.failCalls.shift();
			if (fail && !fail.ran) return res(fail.status, "busy");
			if (!granted) {
				const empty = msg.params!.name === "getAccessibleAtlassianResources";
				const body = JSON.stringify(empty ? { data: { resources: [] } } : { error: "Cloud id: cloud-1 isn't explicitly granted by the user." });
				result = empty ? { content: [{ type: "text", text: body }] } : { isError: true, content: [{ type: "text", text: body }] };
				return res(200, `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
			}
			try {
				result = { content: [{ type: "text", text: JSON.stringify(handle(msg.params!.name!, msg.params!.arguments ?? {})) }] };
			} catch (e) {
				result = { isError: true, content: [{ type: "text", text: (e as Error).message }] };
			}
			if (fail) return res(fail.status, "gateway timeout"); // ran, answer lost
		}
		return res(200, `event: message\ndata: ${JSON.stringify({ jsonrpc: "2.0", id: msg.id, result })}\n\n`);
	};
	return f;
}

test("McpClient: handshake, SSE answers, session id, errors", async () => {
	const fake = fakeAtlassian();
	const seen: Record<string, string>[] = [];
	const c = new McpClient("https://x/mcp", { authorization: "Bearer x" }, async (u, i) => {
		seen.push(i.headers);
		return fake.fetch(u, i);
	});
	const tools = await c.listTools();
	assert.ok(tools.some((t) => t.name === "getJiraIssue"));
	assert.equal(seen[0]["mcp-session-id"], undefined);
	assert.equal(seen.at(-1)!["mcp-session-id"], "sess-1", "the session id is echoed after initialize");
	assert.equal(parseSse("data: {\"id\":2}\n\ndata: {\"id\":3,\"result\":1}\n\n", 3) && 3, 3);
	fake.authOk = false;
	const d = new McpClient("https://x/mcp", {}, fake.fetch);
	await assert.rejects(d.listTools(), /HTTP 401.*refused the token/);
});

// ---------------------------------------------------------------- the gates against the fake

function makeRepo(): { repo: string; creds: string; cleanup: () => void } {
	const dir = mkdtempSync(path.join(tmpdir(), "jira-flow-"));
	const repo = path.join(dir, "repo");
	execFileSync("git", ["init", "-q", "-b", "main", repo]);
	execFileSync("git", ["-C", repo, "config", "user.email", "t@t"]);
	execFileSync("git", ["-C", repo, "config", "user.name", "t"]);
	writeFileSync(path.join(repo, "README.md"), "# r\n");
	writeFileSync(path.join(repo, "CHANGELOG.md"), "# Changelog\n\n## [Unreleased]\n");
	mkdirSync(path.join(repo, ".dev-flow"));
	writeFileSync(path.join(repo, ".dev-flow", "project.md"), "# dev-flow\n\n## global\n\n## plan\n\n```flow\nspecs = plan\n```\n\n## release\n\n```flow\nmerge = any\n```\n");
	execFileSync("git", ["-C", repo, "add", "-A"]);
	execFileSync("git", ["-C", repo, "commit", "-qm", "init"], { env: { ...process.env, DEV_FLOW_ALLOW_MAIN: "1" } });
	const creds = path.join(dir, "jira.json");
	saveCreds("acme.atlassian.net", "secret-token", creds);
	return { repo, creds, cleanup: () => rmSync(dir, { recursive: true, force: true }) };
}

const sess = () => {
	const s = { key: "k1", slug: null as string | null, bind: (x: string | null) => void (s.slug = x), rename: () => {}, operatorMessages: 5, operatorText: "yes" };
	return s;
};
const ui = { hasUI: false, confirm: async () => false };

test("flow jira init asks project, types, mapping — then writes the block; start --jira links, seeds, comments, moves", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const s = sess();
		const run = (args: string[], hooks = {}) => runFlow(args, repo, ui, s, hooks);
		const p1 = await run(["jira", "init"]);
		assert.match(p1.text, /NEEDS-OPERATOR Jira project\?[\s\S]*authenticated as Dima[\s\S]*DEV — Development/);
		const p2 = await run(["jira", "init", "--project=DEV"]);
		assert.match(p2.text, /Issue types\?[\s\S]*Story {2}\(suggested\)/);
		assert.doesNotMatch(p2.text, /Sub-task/);
		const who = await run(["jira", "init", "--project=DEV", "--types=story"]);
		assert.match(who.text, /NEEDS-OPERATOR Who answers\?[\s\S]*token — Dima, the account this token belongs to[\s\S]*557058:pat — Pat/);
		assert.doesNotMatch(who.text, /me — Dima/, "the token's own account is offered once, as token");
		const p3 = await run(["jira", "init", "--project=DEV", "--types=story", "--answerers=token,557058:pat"]);
		assert.match(p3.text, /Mapping OK\?[\s\S]*implement ← In Progress[\s\S]*done ← Done; dropped ← Won't Do[\s\S]*```flow-jira[\s\S]*answerers = token, 557058:pat[\s\S]*--answerers=token,557058:pat/);
		assert.match(p3.text, /dropped is where an aborted flow's issue goes/);
		const bad = await run(["jira", "init", "--project=DEV", "--types=Story", "--answerers=token,557058:pat", "--map=Story.implement=Doing"]);
		assert.match(bad.text, /has no status Doing/);
		const done = await run(["jira", "init", "--project=DEV", "--types=Story", "--answerers=token,557058:pat", "--map=Story.pre-release=In Review", "--confirmed"]);
		assert.ok(!done.isError, done.text);
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		assert.equal(cfg.jira?.project, "DEV");
		assert.equal(cfg.jira?.cloudId, "cloud-1");
		assert.deepEqual(cfg.jira?.answerers, ["token", "557058:pat"]);
		assert.deepEqual(cfg.jira?.status.Story.implement, ["In Progress"]);
		assert.deepEqual(cfg.jira?.status.Story.dropped, ["Won't Do"], "init maps the cancel status to dropped, not done");
		assert.deepEqual(cfg.jira?.status.Story.done, ["Done"]);
		assert.doesNotMatch(readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8"), /secret-token|me@acme/, "no credential in the playbook");

		const st = await run(["start", "--jira=dev-7"]);
		assert.ok(!st.isError, st.text);
		assert.match(st.text, /feature dev-7-add-login-page started[\s\S]*linked to Jira DEV-7/);
		const slug = "dev-7-add-login-page";
		const state = JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
		assert.equal(state.jira.key, "DEV-7");
		assert.equal(state.jira.accountId, "me");
		assert.match(readFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), "utf8"), /Users need to log in\./);
		assert.match(fake.comments[0].body, /Started dev-flow feature/);
		assert.equal(fake.status, "To Do", "already at the plan status: no move");

		// the agent closes on Approve?: the plan is attached and the question posted; the watch is armed
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		mkdirSync(path.join(repo, ".dev-flow", slug, "plan", "mockups"));
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "mockups", "login.png"), "png");
		const ask = await run(["approve"]);
		assert.match(ask.text, /NEEDS-OPERATOR Approve\?/);
		const m = await mirrorClosingMessage(repo, cfg, slug, "Plan is ready — see plan.md. Approve?");
		assert.ok(m?.posted && m.watch, JSON.stringify(m));
		assert.deepEqual(fake.attachments, [], "the plan is in the comment, not attached");
		const c1 = fake.comments.at(-1)!;
		assert.equal(c1.format, "html");
		assert.match(c1.body, /waiting on: Approve\?[\s\S]*<h2>Plan v1 — plan<\/h2>[\s\S]*<p>Do it\.<\/p>[\s\S]*<pre><code class="language-flow-verify">[\s\S]*<h2>Mockups<\/h2>\n<figure data-type="media-single"[^>]*><div data-type="media" data-media-type="file" data-id="m1" data-collection="c1" data-alt="login\.png">[\s\S]*move the issue to <strong>In Progress<\/strong>/, "a mockup plan.md does not embed is shown after it");
		assert.equal(await mirrorClosingMessage(repo, cfg, slug, "Plan is ready — see plan.md. Approve?"), null, "the same message is not posted twice");

		// a teammate comments, then the operator approves in Jira
		fake.comments.push({ id: "20001", author: { accountId: "bob", displayName: "Bob" }, body: "nice", created: "2020-01-01T00:00-0000" }); // the times say nothing new; the ids do
		fake.comments.push({ id: "20002", author: { accountId: "me", displayName: "Dima" }, body: "Approved", created: "2020-01-01T00:00-0000" });
		const r = await checkReplies(repo, cfg, slug);
		assert.deepEqual(
			r.relays.map((x) => x.kind),
			["info", "answer"],
		);
		const after = JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
		assert.equal(after.jira.watch, undefined, "an answer ends the watch");
		assert.equal((await checkReplies(repo, cfg, slug)).relays.length, 0, "nothing is relayed twice");

		// approve moves the issue to In Progress
		const ap = await run(["approve", "--confirmed"]);
		assert.ok(!ap.isError, ap.text);
		assert.match(ap.text, /Jira DEV-7 → In Progress/);
		assert.equal(fake.status, "In Progress");
		assert.match(ap.text, /approved plan posted/);
		assert.match(fake.comments.at(-1)!.body, /Plan approved — the copy posted with the question \(plan v1: https:\/\/acme\.atlassian\.net\/browse\/DEV-7\?focusedCommentId=\d+\) is the one approved/, "an unchanged plan is not posted twice");
		assert.equal(fake.media.size, 1, "nor its image uploaded twice");
		assert.equal((await checkReplies(repo, cfg, slug)).relays.length, 0, "dev-flow's own move is not read as the operator's");
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("a new plan version is posted as the Approve? ask even when the message asks nothing and the gate was not run", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		await runFlow(["start", "feat", "--jira=DEV-9"], repo, ui, sess());
		const slug = "feat";
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		assert.equal(await mirrorClosingMessage(repo, cfg, slug, "Reading the code."), null, "no plan yet: a message that asks nothing stays here");
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		const m = await mirrorClosingMessage(repo, cfg, slug, "Ready to approve.\n\n- Approve, patch\n- Change the plan\n\nor say what to do differently");
		assert.ok(m?.posted && m.watch, JSON.stringify(m));
		assert.match(fake.comments.at(-1)!.body, /waiting on: Approve\?[\s\S]*<h2>Plan v1/);
		const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
		assert.equal(st.jira.watch.ask, "Approve?", "the watch waits for the approval");
		const n = fake.comments.length;
		assert.equal(await mirrorClosingMessage(repo, cfg, slug, "Still working on the probes."), null, "the same plan again: nothing new to post");
		assert.equal(fake.comments.length, n);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("a status move answers the pending question; the watch re-arms on schedule and relays it", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const s = sess();
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), { ...CFG, probe: 0 })); // the schedule alone
		await runFlow(["start", "feat", "--jira=DEV-9"], repo, ui, s);
		const slug = "feat";
		assert.ok(existsSync(path.join(repo, ".dev-flow", slug, "state.json")));
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		await runFlow(["approve"], repo, ui, s); // sets Approve?
		await mirrorClosingMessage(repo, cfg, slug, "Approve?");
		let t = Date.now();
		const timers: { fn: () => void; ms: number }[] = [];
		const got: string[] = [];
		const w = new JiraWatch({ relay: (_k, rs) => got.push(...rs.map((r) => `${r.kind}:${r.text}`)), note: (_k, x) => got.push(`note:${x}`), setTimer: (fn, ms) => timers.push({ fn, ms }), clearTimer: () => {}, nowMs: () => t });
		w.arm("k1", repo, slug);
		assert.equal(timers.length, 1);
		assert.ok(Math.abs(timers[0].ms - 30 * 60_000) < 5000, `first check in ~30m (got ${timers[0].ms})`);
		fake.status = "In Progress"; // the operator moves the issue in Jira
		t += timers[0].ms;
		timers[0].fn();
		await new Promise((r) => setTimeout(r, 50));
		assert.ok(got.some((g) => /^answer:.*moved to "In Progress".*Approved$/.test(g)), got.join("\n"));
		assert.equal(w.isArmed("k1"), false, "answered: no further checks");
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("the probe: one small read a minute; a change runs the full check at once; quiet minutes read no comments; failures back off", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG)); // probe unset: the 1m default
		const s = sess();
		await runFlow(["start", "feat", "--jira=DEV-9"], repo, ui, s);
		const slug = "feat";
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		await runFlow(["approve"], repo, ui, s);
		await mirrorClosingMessage(repo, cfg, slug, "Approve?");
		let t = Date.now();
		const timers: { fn: () => void; ms: number }[] = [];
		const got: string[] = [];
		const w = new JiraWatch({ relay: (_k, rs) => got.push(...rs.map((r) => `${r.kind}:${r.text}`)), note: (_k, x) => got.push(`note:${x}`), setTimer: (fn, ms) => timers.push({ fn, ms }), clearTimer: () => {}, nowMs: () => t });
		const fire = async () => {
			const tm = timers.at(-1)!;
			t += tm.ms;
			tm.fn();
			await new Promise((r) => setTimeout(r, 50));
		};
		const count = (name: string) => fake.calls.filter((c) => c === name).length;
		w.arm("k1", repo, slug);
		assert.equal(timers.at(-1)!.ms, 60_000, "first look in a minute, not 30");

		// the first probe has no stamp yet: a full check; Jira's `updated` is minute-precision, so the stamp counts
		// as read only after a second full check a minute later (a comment later in that minute leaves it as is)
		await fire();
		const comments1 = count("listJiraIssueComments");
		assert.ok(comments1 >= 1);
		await fire();
		const comments0 = count("listJiraIssueComments");
		assert.equal(comments0, comments1 + 1, "the settling check");
		assert.ok(JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8")).jira.updatedSeen, "settled: recorded");
		// quiet minutes: one getJiraIssue each, no comments read
		const issues0 = count("getJiraIssue");
		await fire();
		await fire();
		assert.equal(count("listJiraIssueComments"), comments0, "nothing changed: no comments read");
		assert.equal(count("getJiraIssue"), issues0 + 2, "one small read per probe");
		const st0 = JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
		assert.equal(st0.jira.watch.checks, 0, "probe-triggered checks do not advance the backstop schedule");

		// the operator answers in Jira: the next probe sees the issue move and relays it
		fake.comments.push({ id: "20009", author: { accountId: "me", displayName: "Dima" }, body: "Approved", created: new Date(t).toISOString() });
		await fire();
		assert.ok(got.includes("answer:[Jira DEV-9 · your comment] Approved"), got.join("\n"));
		assert.equal(w.isArmed("k1"), false, "answered: the watch ends");

		// a new question; the probe fails: it backs off (2m, 4m …), quietly — the scheduled check reports
		await mirrorClosingMessage(repo, cfg, slug, "One more thing — Approve?");
		w.arm("k1", repo, slug);
		fake.probeDown = true;
		await fire();
		assert.equal(timers.at(-1)!.ms, 120_000);
		await fire();
		assert.equal(timers.at(-1)!.ms, 240_000);
		assert.ok(!got.some((g) => g.startsWith("note:")), got.join("\n"));
		fake.probeDown = false;
		await fire();
		assert.equal(timers.at(-1)!.ms, 60_000, "a good probe resets the interval");

		// a status move is seen by the probe too
		fake.status = "In Progress";
		await fire();
		assert.ok(got.some((g) => /^answer:.*moved to "In Progress"/.test(g)), got.join("\n"));

		// an answer later in the same minute as the change the probe saw: the stamp does not move, and the
		// settling check a minute on still reads it
		await mirrorClosingMessage(repo, cfg, slug, "Last one — ready to verify?");
		fake.sameMinute = "2026-12-04T17:03-0800";
		w.arm("k1", repo, slug);
		await fire(); // sees 17:03 for the first time: full check, nothing yet
		const before = got.length;
		fake.comments.push({ id: "20010", author: { accountId: "me", displayName: "Dima" }, body: "Yes, go", created: new Date(t).toISOString() });
		await fire(); // still 17:03 — but not settled: the full check runs and relays it
		assert.ok(got.slice(before).includes("answer:[Jira DEV-9 · your comment] Yes, go"), got.join("\n"));
		w.release("k1");
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("flow-jira probe key: default 1m, off, a floor of 15s, round-trips", () => {
	const block = (v: string) => parseProjectMd(["## global", "", "```flow-jira", "site = a.atlassian.net", "project = DEV", "issueTypes = Story", `probe = ${v}`, "```", ""].join("\n")).jira!;
	assert.equal(block("5m").probe, 300);
	assert.equal(block("off").probe, 0);
	assert.equal(block("5s").probe, 15);
	assert.equal(parseProjectMd("## global\n\n```flow-jira\nsite = a.atlassian.net\nproject = DEV\nissueTypes = Story\n```\n").jira!.probe, undefined, "unset: the 1m default");
	for (const p of [0, 300]) assert.equal(parseJiraBlock(renderJiraBlock({ ...CFG, probe: p }).map((line, i) => ({ line, where: `l${i}` }))).cfg?.probe, p);
	assert.ok(!renderJiraBlock({ ...CFG, probe: 60 }).some((l) => l.startsWith("probe")), "the default is not written");
});

test("without a flow-jira block nothing touches the network", async () => {
	const { repo, cleanup } = makeRepo();
	let calls = 0;
	jiraSeams.fetch = async () => {
		calls++;
		throw new Error("no network");
	};
	try {
		const s = sess();
		await runFlow(["start", "plain"], repo, ui, s);
		await runFlow(["approve"], repo, ui, s);
		assert.equal(calls, 0);
		const r = await runFlow(["start", "other", "--jira=DEV-1"], repo, ui, s);
		assert.match(r.text, /run flow jira init first/);
		assert.equal((await runFlow(["jira"], repo, ui, s)).text.match(/sync is off/)?.length, 1);
	} finally {
		delete jiraSeams.fetch;
		cleanup();
	}
});

// ---------------------------------------------------------------- through the extension

test("extension: a settled question is mirrored with the plan, the pi-web lease is held, a Jira answer arrives as the operator's message", async () => {
	const { default: devFlow } = await import("../extensions/dev-flow.ts");
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	const LIVE = Symbol.for("@agegr/pi-web/session-liveness/v1");
	const leases: { sessionId: string; isActive: () => boolean; released: boolean }[] = [];
	(globalThis as Record<symbol, unknown>)[LIVE] = {
		version: 1,
		register: (o: { sessionId: string; isActive: () => boolean }) => {
			const l = { ...o, released: false };
			leases.push(l);
			return () => void (l.released = true);
		},
	};
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const handlers: Record<string, ((e: unknown, c: unknown) => Promise<unknown>)[]> = {};
		const tools: Record<string, { execute: (...a: unknown[]) => Promise<{ content: { text: string }[]; isError?: boolean }> }> = {};
		const shown: string[] = [];
		const userMsgs: string[] = [];
		const mcp: string[] = [];
		devFlow({
			registerCommand: () => {},
			registerTool: (t: never) => void (tools[(t as { name: string }).name] = t),
			registerShortcut: () => {},
			events: { emit: () => {}, on: () => () => {} },
			on: (e: string, h: never) => void (handlers[e] ??= []).push(h),
			appendEntry: () => {},
			getSessionName: () => undefined,
			setSessionName: () => {},
			sendMessage: (m: { content: string }) => void shown.push(m.content),
			sendUserMessage: (t: string) => void userMsgs.push(t),
			registerMcpServer: (name: string, cfg: { headers: Record<string, string> }) => void mcp.push(`${name} ${cfg.headers.Authorization}`),
		} as never);
		let branch: unknown[] = [];
		const ctx = { cwd: repo, hasUI: false, mode: "rpc", ui: { notify: () => {}, confirm: async () => false }, sessionManager: { getSessionId: () => "sid-1", getSessionFile: () => "/s/sid-1.jsonl", getBranch: () => branch } };
		const fire = async (e: string, ev: unknown = {}) => {
			for (const h of handlers[e] ?? []) await h(ev, ctx);
		};
		const flow = (args: string[]) => tools.flow.execute("id", { args }, undefined, undefined, ctx);
		await fire("session_start");
		assert.deepEqual(mcp, ["atlassian Bearer secret-token"], "the agent gets the Atlassian MCP tools in a synced project, with the token as Bearer");
		const st = await flow(["start", "--jira=DEV-3"]);
		assert.ok(!st.isError, st.content[0].text);
		const slug = "dev-3-add-login-page";
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), MIN_PLAN);
		await flow(["approve"]);
		branch = [{ type: "message", message: { role: "user", content: "go" } }, { type: "message", message: { role: "assistant", content: [{ type: "text", text: "The plan is ready. Approve?" }] } }];
		await fire("agent_settled");
		assert.ok(shown.some((s) => /posted to Jira DEV-3 and plan v1/.test(s)), shown.join("\n"));
		assert.equal(fake.comments.at(-1)!.format, "html");
		assert.equal(leases.length, 1);
		assert.equal(leases[0].isActive(), true, "the lease keeps the session alive while the question waits");
		fake.comments.push({ id: "20003", author: { accountId: "me", displayName: "Dima" }, body: "Approved", created: new Date(Date.now() + 60_000).toISOString() });
		const chk = await flow(["jira", "check"]);
		assert.match(chk.content[0].text, /1 answer\(s\) relayed/);
		assert.deepEqual(userMsgs, ["[Jira DEV-3 · your comment] Approved"]);
		assert.equal(leases[0].isActive(), false, "answered: the lease no longer holds the session");
		await fire("session_shutdown");
		assert.equal(leases[0].released, true);
	} finally {
		delete (globalThis as Record<symbol, unknown>)[LIVE];
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("roadmap Jira stamps", async () => {
	const { roadmapItemAt, roadmapJiraKey, roadmapItemTitle, roadmapStampJira } = await import("../src/core.ts");
	const rm = "# Roadmap\n\n- [ ] Dark mode (dark-mode)\n  > all screens\n- [x] Old 2026-01-01\n- [ ] Export CSV\n";
	assert.deepEqual(roadmapItemAt(rm, 1), { item: "Dark mode (dark-mode)", brief: "all screens" });
	assert.equal(roadmapItemAt(rm, 2), null, "done items are not open");
	const st = roadmapStampJira(roadmapStampJira(rm, 1, "DEV-5")!, 3, "DEV-6")!;
	assert.match(st, /- \[ \] Dark mode \[DEV-5\] \(dark-mode\)\n  > all screens/);
	assert.match(st, /- \[ \] Export CSV \[DEV-6\]/);
	assert.equal(roadmapStampJira(st, 1, "DEV-9"), st, "an item keeps its first key");
	assert.equal(roadmapJiraKey("Dark mode [DEV-5] (dark-mode)"), "DEV-5");
	assert.equal(roadmapItemTitle("Dark mode [DEV-5] (dark-mode)"), "Dark mode");
});

test("flow jira create: for the bound flow (asks first, then links) and from roadmap items; a plain start suggests one, a picked item links its issue", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const s = sess();
		const run = (args: string[]) => runFlow(args, repo, ui, s);
		const st = await run(["start", "plain-thing"]);
		assert.match(st.text, /Jira sync is on, and this flow has no DEV issue[\s\S]*flow jira create --summary=/);
		assert.equal(fake.created.length, 0, "never created unasked");
		const q = await run(["jira", "create", "--summary=Make the thing", "--description=Because."]);
		assert.match(q.text, /NEEDS-OPERATOR Create Jira issue\?[\s\S]*summary: Make the thing/);
		assert.equal(fake.created.length, 0);
		const made = await run(["jira", "create", "--summary=Make the thing", "--description=Because.", "--confirmed"]);
		assert.ok(!made.isError, made.text);
		assert.match(made.text, /created DEV-100[\s\S]*linked to Jira DEV-100/);
		assert.deepEqual(fake.created[0], { key: "DEV-100", type: "Story", summary: "Make the thing", description: "Because." });
		assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "plain-thing", "state.json"), "utf8")).jira.key, "DEV-100");
		assert.match((await run(["jira", "create", "--summary=x", "--confirmed"])).text, /already linked to DEV-100/);

		// roadmap items
		writeFileSync(path.join(repo, ".dev-flow", "roadmap.md"), "# Roadmap\n\n- [ ] Dark mode\n  > every screen\n- [ ] Export CSV\n");
		const rq = await run(["jira", "create", "--roadmap=1,2"]);
		assert.match(rq.text, /Create Jira issue\?[\s\S]*1\. Story: Dark mode\n {5}every screen[\s\S]*2\. Story: Export CSV/);
		const rc = await run(["jira", "create", "--roadmap=1,2", "--confirmed"]);
		assert.match(rc.text, /1\. DEV-101[\s\S]*2\. DEV-102/);
		const rm = readFileSync(path.join(repo, ".dev-flow", "roadmap.md"), "utf8");
		assert.match(rm, /Dark mode \[DEV-101\]/);
		assert.equal(fake.created[1].description, "every screen");
		assert.match((await run(["jira", "create", "--roadmap=1", "--confirmed"])).text, /already DEV-101/);
		// picking the item and starting it links the issue
		await run(["use", "plain-thing"]);
		s.slug = null;
		await run(["roadmap", "pick", "1", "dark-mode"]);
		const ds = await run(["start", "dark-mode"]);
		assert.match(ds.text, /linked to Jira DEV-101/, ds.text);
		assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", "dark-mode", "state.json"), "utf8")).jira.key, "DEV-101");
		const none = await run(["start", "quiet", "--no-jira"]);
		assert.doesNotMatch(none.text, /Jira sync is on/);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("parseUploadCommand reads only an Atlassian Media POST with its token — nothing is ever run", async () => {
	const { parseUploadCommand } = await import("../src/jira/client.ts");
	const ok = parseUploadCommand("curl --location 'https://api.media.atlassian.com/file/binary?collection=c&name=a.png' --header 'Accept: application/json' --header 'Authorization: Bearer t' --header 'X-Client-Id: x' --data-binary '@/tmp/a.png'");
	assert.deepEqual(ok, { url: "https://api.media.atlassian.com/file/binary?collection=c&name=a.png", headers: { accept: "application/json", authorization: "Bearer t", "x-client-id": "x" } });
	assert.equal(parseUploadCommand("curl --location 'https://evil.example.com/x' --header 'Authorization: Bearer t'"), null, "another host");
	assert.equal(parseUploadCommand("curl --location 'http://api.media.atlassian.com/x' --header 'Authorization: Bearer t'"), null, "not https");
	assert.equal(parseUploadCommand("curl --location 'https://api.media.atlassian.com.evil.io/x' --header 'Authorization: Bearer t'"), null, "lookalike host");
	assert.equal(parseUploadCommand("curl --location 'https://api.media.atlassian.com/x'"), null, "no token");
	assert.equal(parseUploadCommand("rm -rf ~"), null);
	// the server's shape since 2026-12-15: a single-use link on the MCP host, the link itself the credential
	assert.deepEqual(parseUploadCommand("curl --data-binary '@/tmp/a.png' -L -X POST 'https://mcp.atlassian.com/v2/upload/r13-7ab616b8-e1d0-4453-990a-1c89b1a9add0'"), { url: "https://mcp.atlassian.com/v2/upload/r13-7ab616b8-e1d0-4453-990a-1c89b1a9add0", headers: {} });
	assert.equal(parseUploadCommand("curl -X POST 'https://mcp.atlassian.com/v2/mcp'"), null, "the MCP host, but not an upload link");
	assert.equal(parseUploadCommand("curl -X POST 'https://mcp.atlassian.com.evil.io/v2/upload/r1'"), null, "lookalike MCP host");
});

test("attachments: the single-use upload link (live shape since 2026-12-15) uploads and attaches; an unknown shape names its fields", async () => {
	const { JiraClient } = await import("../src/jira/client.ts");
	const fake = fakeAtlassian();
	fake.uploadShape = "link";
	const dir = mkdtempSync(path.join(tmpdir(), "jira-att-"));
	try {
		const file = path.join(dir, "mock-1280.png");
		writeFileSync(file, "png");
		const c = new JiraClient({ site: "acme.atlassian.net", token: "t", source: "file" }, { fetch: fake.fetch, cloudId: "cloud-1" });
		const m = await c.uploadMedia("DEV-1", file);
		assert.deepEqual(m, { ok: true, value: { fileId: "m1", collection: "upload-user-collection--1", name: "mock-1280.png" } }, "the collection comes from the reply");
		assert.deepEqual(await c.upload("DEV-1", file), { ok: true, value: "mock-1280.png" });
		assert.deepEqual(fake.attachments, ["mock-1280.png"]);
		fake.uploadShape = "garbled";
		const g = await c.uploadMedia("DEV-1", file);
		assert.ok(!g.ok && /no Atlassian Media request dev-flow can send \(reply fields: message, uploadCommand, collection; uploadCommand posts to elsewhere\.example\.com\)/.test(g.error), JSON.stringify(g));
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("attachments: the MCP two-phase upload; a failed upload is an error, never a REST retry", async () => {
	const { JiraClient } = await import("../src/jira/client.ts");
	const fake = fakeAtlassian();
	const dir = mkdtempSync(path.join(tmpdir(), "jira-att-"));
	try {
		const file = path.join(dir, "shot.png");
		writeFileSync(file, "png");
		const c = new JiraClient({ site: "acme.atlassian.net", token: "t", source: "file" }, { fetch: fake.fetch, cloudId: "cloud-1" });
		assert.deepEqual(await c.upload("DEV-1", file), { ok: true, value: "shot.png" });
		assert.deepEqual(fake.attachments, ["shot.png"]);
		fake.mediaDown = true;
		const r = await c.upload("DEV-1", file);
		assert.ok(!r.ok && /attach shot\.png: .*Failed to prepare attachment upload/.test(r.error), JSON.stringify(r));
		assert.deepEqual(fake.attachments, ["shot.png"]);
	} finally {
		rmSync(dir, { recursive: true, force: true });
	}
});

test("one path: the token goes as Bearer; check() names an unreachable site, a missing scope, a non-scoped token", async () => {
	const { JiraClient } = await import("../src/jira/client.ts");
	const creds = { site: "acme.atlassian.net", token: "ATATT-t", source: "file" as const };
	const fast = { retryDelaysMs: [0, 0, 0] };
	const fake = fakeAtlassian();
	const sent: string[] = [];
	const spy: FetchLike = async (u, i) => (sent.push(i.headers.authorization ?? ""), fake.fetch(u, i));
	const c = new JiraClient(creds, { fetch: spy, mcp: fast });
	assert.deepEqual(await c.check(), { ok: true, value: { accountId: "me", displayName: "Dima" } });
	assert.ok(sent.length && sent.every((h) => h === "Bearer ATATT-t"), "Bearer on every request");
	assert.equal(await c.cloudId(), "cloud-1", "the cloudId comes from the token's resources");

	const elsewhere = fakeAtlassian();
	elsewhere.sites = ["other.atlassian.net"];
	const e = await new JiraClient(creds, { fetch: elsewhere.fetch, mcp: fast }).check();
	assert.ok(!e.ok && /reaches other\.atlassian\.net, not acme\.atlassian\.net/.test(e.error), JSON.stringify(e));

	const readOnly = fakeAtlassian();
	readOnly.hidden = ["addOrEditJiraIssueComment", "createJiraIssue"];
	const r = await new JiraClient(creds, { fetch: readOnly.fetch, mcp: fast }).check();
	assert.ok(!r.ok && /addOrEditJiraIssueComment.*write:jira:agent-interface/.test(r.error) && /createJiraIssue/.test(r.error), JSON.stringify(r));

	// a token the server does not grant this site (a plain token, or the 0.100.0 Basic header): told how to fix it
	const none = fakeAtlassian();
	none.sites = [];
	const n = await new JiraClient(creds, { fetch: none.fetch, mcp: fast }).check();
	assert.ok(!n.ok && /reaches no Atlassian site — it must be a scoped API token/.test(n.error), JSON.stringify(n));
	const g = await new JiraClient(creds, { fetch: async (u, i) => fake.fetch(u, { ...i, headers: { ...i.headers, authorization: "Basic x" } }), cloudId: "cloud-1", mcp: fast }).me();
	assert.ok(!g.ok && /isn't explicitly granted.*scoped API token/.test(g.error), JSON.stringify(g));
});

test("stability: reads retry on any transient failure; writes only when the server did not run them", async () => {
	const { JiraClient } = await import("../src/jira/client.ts");
	const fake = fakeAtlassian();
	const c = new JiraClient({ site: "acme.atlassian.net", token: "t", source: "file" }, { fetch: fake.fetch, cloudId: "cloud-1", mcp: { retryDelaysMs: [0, 0, 0] } });
	fake.failCalls.push({ status: 504, ran: true }, { status: 502 });
	assert.ok((await c.issue("DEV-1")).ok, "a read survives a lost answer and a bad gateway");
	fake.failCalls.push({ status: 503 }, { status: 429 });
	assert.ok((await c.comment("DEV-1", "hello")).ok, "a write the server refused is sent again");
	assert.equal(fake.comments.length, 1);
	fake.failCalls.push({ status: 504, ran: true });
	const lost = await c.comment("DEV-1", "again");
	assert.ok(!lost.ok && /HTTP 504/.test(lost.error), "a write whose answer was lost is not sent twice");
	assert.equal(fake.comments.length, 2, "it ran once");
	fake.failCalls.push(...[503, 503, 503, 503].map((status) => ({ status })));
	assert.ok(!(await c.issue("DEV-1")).ok, "retries are bounded");
	fake.failCalls.length = 0;
});

test("comments: newest first, paged past the server's 20 per page, up to 100", async () => {
	const { JiraClient } = await import("../src/jira/client.ts");
	const fake = fakeAtlassian();
	for (let i = 1; i <= 130; i++) fake.comments.push({ id: String(i), author: { accountId: "u", displayName: "U" }, body: `c${i}`, created: new Date(1e12 + i * 1000).toISOString() });
	const c = new JiraClient({ site: "acme.atlassian.net", token: "t", source: "file" }, { fetch: fake.fetch, cloudId: "cloud-1" });
	const r = await c.comments("DEV-1");
	assert.ok(r.ok);
	assert.equal(r.value.length, 100);
	assert.deepEqual([r.value[0].id, r.value[99].id], ["130", "31"]);
	fake.comments.length = 3;
	const few = await c.comments("DEV-1");
	assert.deepEqual(few.ok && few.value.map((x) => x.id), ["3", "2", "1"]);
});

test("the approved plan reaches the issue when the approval came in chat with the link (the setup-wizard session), or when linked later", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const s = sess();
		const run = (args: string[]) => runFlow(args, repo, ui, s);
		// start, write the plan, ask Approve? and "create an issue?" in one message (no link yet, so nothing mirrored)
		await run(["start", "wizard"]);
		writeFileSync(path.join(repo, ".dev-flow", "wizard", "plan", "plan.md"), spec({ title: "Setup wizard", body: "Ask five questions, write docker/.env." }));
		// the operator: "approve minor, yes to Jira" — create + link, then approve, back to back
		await run(["jira", "create", "--summary=Setup wizard", "--confirmed"]);
		const ap = await run(["approve", "--confirmed"]);
		assert.ok(!ap.isError, ap.text);
		assert.match(ap.text, /Jira DEV-100 → In Progress[\s\S]*approved plan posted as plan v1/);
		const last = fake.comments.at(-1)!.body;
		assert.match(last, /<strong>Plan approved<\/strong> — implementation starts\.[\s\S]*<h2>Plan v1 \(approved\) — Setup wizard<\/h2>\n<p><em>First version\.<\/em><\/p>\n<h2>Goal<\/h2>[\s\S]*<p>Ask five questions/);

		// a flow linked only after approval gets the plan too
		const s2 = sess();
		await runFlow(["start", "later"], repo, ui, s2);
		writeFileSync(path.join(repo, ".dev-flow", "later", "plan", "plan.md"), spec({ title: "Later", body: "Do it later." }));
		await runFlow(["approve", "--confirmed"], repo, ui, s2);
		const linked = await runFlow(["jira", "link", "DEV-9"], repo, ui, s2);
		assert.match(linked.text, /linked to Jira DEV-9[\s\S]*approved plan posted as plan v1/, linked.text);
		assert.match(fake.comments.at(-1)!.body, /Plan v1 \(approved\) — Later/);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("plan iterations: each round is its own comment with the mockups inline; an unchanged image is reused, a changed one versioned; an unchanged plan is pointed to; the seeded brief gets none", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		const s = sess();
		const run = (args: string[]) => runFlow(args, repo, ui, s);
		await run(["start", "--jira=DEV-7"]);
		const slug = "dev-7-add-login-page";
		const plan = path.join(repo, ".dev-flow", slug, "plan");
		const last = () => fake.comments.at(-1)!;
		const ids = (body: string) => [...body.matchAll(/data-id="([^"]+)"/g)].map((m) => m[1]);
		const login = (approach: string) => spec({ title: "Login page", body: `${approach}\n\n![login — phone](mockups/login-390.png)`, steps: ["look R1: sign in"] });

		// a clarifying question while plan.md is still the issue's brief: no plan to show yet
		assert.ok((await mirrorClosingMessage(repo, cfg, slug, "Email or username for login?"))?.posted);
		assert.equal(fake.media.size, 0);
		assert.doesNotMatch(last().body, /Plan/);

		// round 1: a plan with a mockup, at Approve?
		mkdirSync(path.join(plan, "mockups"));
		writeFileSync(path.join(plan, "mockups", "login-390.png"), "png-1");
		writeFileSync(path.join(plan, "plan.md"), login("Email + password."));
		await run(["approve"]);
		const m1 = await mirrorClosingMessage(repo, cfg, slug, "The plan is ready — see plan.md. Approve?");
		assert.match(m1!.note, /posted to Jira DEV-7 and plan v1 \(1 image inline\)/);
		assert.equal(last().format, "html");
		assert.match(last().body, /<h2>Plan v1 — Login page<\/h2>\n<p><em>First version\.<\/em><\/p>\n<h2>Goal<\/h2>[\s\S]*<h2>Approach<\/h2>[\s\S]*<figure[^>]*><div[^>]*data-id="m1"[^>]*data-alt="login — phone"><\/div><figcaption>login — phone<\/figcaption><\/figure>[\s\S]*<pre><code class="language-flow-verify">/);
		assert.doesNotMatch(last().body, /<h1>/, "the title is in the heading, not repeated");
		assert.deepEqual([...fake.media.values()], ["login-390.png"]);
		assert.deepEqual(fake.attachments, [], "inline images are uploaded, not attached (no phase 2)");
		const v1 = last();

		// round 2: the text changes, the image does not — shown again from its upload
		writeFileSync(path.join(plan, "plan.md"), login("Email + password, plus a magic link."));
		const m2 = await mirrorClosingMessage(repo, cfg, slug, "Added the magic link to the plan. Approve?");
		assert.match(m2!.note, /plan v2 \(1 image inline, 1 reused\)/);
		assert.match(last().body, /<h2>Plan v2 — Login page<\/h2>\n<p><em>Supersedes v1 — changed: Approach\.<\/em><\/p>/);
		assert.deepEqual(ids(last().body), ["m1"]);
		assert.match(last().body, /<figcaption>login — phone — unchanged since v1<\/figcaption>/);
		assert.equal(fake.media.size, 1, "not uploaded again");

		// asked again with nothing changed: a pointer to v2, nothing posted or uploaded
		await mirrorClosingMessage(repo, cfg, slug, "Still waiting on the plan — Approve?");
		assert.equal(last().format, "markdown");
		assert.match(last().body, /\*\*Plan v2 — unchanged, posted earlier: https:\/\/acme\.atlassian\.net\/browse\/DEV-7\?focusedCommentId=\d+\*\*/);
		assert.equal(fake.media.size, 1);

		// round 3: only the mockup re-rendered — a new round; the new copy goes up under a versioned name
		writeFileSync(path.join(plan, "mockups", "login-390.png"), "png-2");
		await mirrorClosingMessage(repo, cfg, slug, "Re-rendered the login mockup. Approve?");
		assert.deepEqual([...fake.media.values()], ["login-390.png", "login-390.v3.png"]);
		assert.deepEqual(ids(last().body), ["m2"]);
		assert.match(last().body, /Supersedes v2 — images: login-390\.png changed\./);
		assert.match(last().body, /<figcaption>login — phone — changed in v3<\/figcaption>/);
		assert.deepEqual(ids(v1.body), ["m1"], "v1's comment keeps showing its own copy");

		// round 4: back to the first image — its upload is reused, and the caption says so
		writeFileSync(path.join(plan, "mockups", "login-390.png"), "png-1");
		await mirrorClosingMessage(repo, cfg, slug, "Back to the first layout. Approve?");
		assert.match(last().body, /Plan v2 — unchanged/, "the same text and image as v2: that version again");
		writeFileSync(path.join(plan, "plan.md"), login("Email + password, plus a magic link (15 min)."));
		await mirrorClosingMessage(repo, cfg, slug, "Back to the first layout, link lifetime set. Approve?");
		assert.deepEqual(ids(last().body), ["m1"]);
		assert.match(last().body, /<figcaption>login — phone — changed in v4 — as in v1<\/figcaption>/);
		assert.equal(fake.media.size, 2);

		// approval: the last round is the approved one, not posted again
		const ap = await run(["approve", "--confirmed"]);
		assert.ok(!ap.isError, ap.text);
		assert.match(last().body, /the copy posted with the question \(plan v4: https:\/\/acme\.atlassian\.net\/browse\/DEV-7\?focusedCommentId=\d+\) is the one approved/);
		const st = JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8"));
		assert.deepEqual(
			st.jira.plans.map((p: { name: string }) => p.name),
			["plan v1", "plan v2", "plan v3", "plan v4"],
		);
		for (const p of st.jira.plans) assert.ok(st.jira.posted.includes(p.comments[0]), "a plan comment is never read as an answer");
		assert.ok(existsSync(path.join(repo, ".dev-flow", slug, "jira", "plan-v4.json")));
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("plans from before (PDFs) keep their numbering; a long plan goes in parts, each marked as dev-flow's", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		const s = sess();
		await runFlow(["start", "--jira=DEV-7"], repo, ui, s);
		const slug = "dev-7-add-login-page";
		const stFile = path.join(repo, ".dev-flow", slug, "state.json");
		const st = JSON.parse(readFileSync(stFile, "utf8"));
		st.jira.plans = [{ hash: "old", name: "DEV-7-plan-v1.pdf" }];
		writeFileSync(stFile, JSON.stringify(st));
		const section = (n: number) => `## Part ${n}\n\n${`Words of part ${n}. `.repeat(1200)}\n`;
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), `# Big\n\n${section(1)}\n${section(2)}`);
		await runFlow(["approve"], repo, ui, s);
		const before = fake.comments.length;
		const m = await mirrorClosingMessage(repo, cfg, slug, "Approve?");
		assert.match(m!.note, /plan v2 in 2 parts/);
		const parts = fake.comments.slice(before);
		assert.equal(parts.length, 2);
		assert.match(parts[0].body, /<h2>Plan v2 — Big<\/h2>\n<p><em>Supersedes DEV-7-plan-v1\.pdf\.<\/em><\/p>[\s\S]*Part 1[\s\S]*— dev-flow · dev-7-add-login-page · part 1\/2/);
		assert.match(parts[1].body, /^<h2>Part 2<\/h2>[\s\S]*part 2\/2/);
		assert.ok(parts.every((p) => p.body.length < 32_767 && p.body.includes(MARKER)));
		const after = JSON.parse(readFileSync(stFile, "utf8"));
		assert.deepEqual(after.jira.plans[1].comments, parts.map((p) => p.id));
		assert.ok(parts.every((p) => after.jira.posted.includes(p.id)));
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("a site that refuses HTML comments: the plan goes as markdown, its images attached once, and HTML is not tried again", async () => {
	const fake = fakeAtlassian();
	fake.htmlOff = true;
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		const s = sess();
		await runFlow(["start", "--jira=DEV-7"], repo, ui, s);
		const slug = "dev-7-add-login-page";
		const plan = path.join(repo, ".dev-flow", slug, "plan");
		mkdirSync(path.join(plan, "mockups"));
		writeFileSync(path.join(plan, "mockups", "login.png"), "png");
		writeFileSync(path.join(plan, "plan.md"), spec({ body: "Show it.\n\n![login](mockups/login.png)" }));
		await runFlow(["approve"], repo, ui, s);
		const m = await mirrorClosingMessage(repo, cfg, slug, "Approve?");
		assert.match(m!.note, /plan v1; the plan went as markdown — the HTML comment was refused[\s\S]*with login\.png/);
		assert.equal(fake.comments.at(-1)!.format, "markdown");
		assert.match(fake.comments.at(-1)!.body, /\*\*Plan v1 — plan\*\*\n\n_First version\._\n\n## Goal[\s\S]*Show it\.\n\n\[image: login — login\.png, attached\]/);
		assert.deepEqual(fake.attachments, ["login.png"]);
		writeFileSync(path.join(plan, "plan.md"), spec({ body: "Show it, larger.\n\n![login](mockups/login.png)" }));
		const calls = fake.calls.length;
		const m2 = await mirrorClosingMessage(repo, cfg, slug, "Changed. Approve?");
		assert.match(m2!.note, /plan v2; the plan went as markdown \(this site takes no HTML comments\)/);
		assert.equal(fake.calls.slice(calls).filter((c) => c === "addOrEditJiraIssueComment").length, 1, "no HTML attempt first");
		assert.deepEqual(fake.attachments, ["login.png"], "nothing attached twice");
		const ap = await runFlow(["approve", "--confirmed"], repo, ui, s);
		assert.match(fake.comments.at(-1)!.body, /the copy posted with the question \(plan v2: [^)]+\) is the one approved/, ap.text);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});


test("a one-off media refusal is retried, and a lasting one costs only that version its inline images — HTML stays on", async () => {
	const fake = fakeAtlassian();
	fake.loseMedia = 1;
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	jiraSeams.mediaRetryMs = 0;
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		const s = sess();
		await runFlow(["start", "--jira=DEV-7"], repo, ui, s);
		const slug = "dev-7-add-login-page";
		const plan = path.join(repo, ".dev-flow", slug, "plan");
		mkdirSync(path.join(plan, "mockups"));
		writeFileSync(path.join(plan, "mockups", "login.png"), "png");
		writeFileSync(path.join(plan, "plan.md"), spec({ body: "Show it.\n\n![login](mockups/login.png)" }));
		await runFlow(["approve"], repo, ui, s);
		const m1 = await mirrorClosingMessage(repo, cfg, slug, "Approve?");
		assert.match(m1!.note, /plan v1 \(1 image inline\)/);
		assert.equal(fake.comments.at(-1)!.format, "html");
		// refused twice: this version goes as markdown, its image attached — and HTML is not switched off
		fake.loseMedia = 2;
		writeFileSync(path.join(plan, "mockups", "login.png"), "png, larger");
		writeFileSync(path.join(plan, "plan.md"), spec({ body: "Show it, larger.\n\n![login](mockups/login.png)" }));
		const m2 = await mirrorClosingMessage(repo, cfg, slug, "Changed. Approve?");
		assert.match(m2!.note, /plan v2; the plan went as markdown, its images attached — Jira could not show them inline this time, twice \(.*would lose inline media.*\); the next version tries inline again/);
		assert.equal(fake.comments.at(-1)!.format, "markdown");
		assert.equal(JSON.parse(readFileSync(path.join(repo, ".dev-flow", slug, "state.json"), "utf8")).jira.noHtml, undefined);
		writeFileSync(path.join(plan, "plan.md"), spec({ body: "Show it, larger still.\n\n![login](mockups/login.png)" }));
		const m3 = await mirrorClosingMessage(repo, cfg, slug, "Again. Approve?");
		assert.match(m3!.note, /plan v3 \(1 image inline/);
		assert.equal(fake.comments.at(-1)!.format, "html");
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		delete jiraSeams.mediaRetryMs;
		resetJiraClients();
		cleanup();
	}
});

const CFG_DROP: JiraConfig = { ...CFG, status: { Story: { ...CFG.status.Story, dropped: ["Won't Do"] } } };

test("aborting a linked flow moves its issue to its dropped status with a comment that says aborted, not finished", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG_DROP));
		const s = sess();
		await runFlow(["start", "drop-me", "--jira=DEV-7"], repo, ui, s);
		assert.equal(fake.status, "To Do");
		const r = await runFlow(["abort", "drop-me", "--confirmed"], repo, ui, s);
		assert.ok(!r.isError, r.text);
		assert.match(r.text, /Jira DEV-7 → Won't Do/);
		assert.match(r.text, /Jira DEV-7: abort noted/);
		assert.equal(fake.status, "Won't Do", "dropped, never Done");
		const last = fake.comments.at(-1)!.body;
		assert.match(last, /dev-flow feature `drop-me` was aborted at the plan stage and dropped — nothing was built\./);
		assert.ok(!fake.comments.some((c) => /finished\./.test(c.body)), "never reported as finished");
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("an abort past the plan stage moves the issue to its dropped status and disarms its watch; flow use resumes it and moves it back", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG_DROP));
		const s = sess();
		await runFlow(["start", "feat", "--jira=DEV-7"], repo, ui, s);
		writeFileSync(path.join(repo, ".dev-flow", "feat", "plan", "plan.md"), MIN_PLAN);
		const ap = await runFlow(["approve", "--confirmed"], repo, ui, s);
		assert.ok(!ap.isError, ap.text);
		assert.equal(fake.status, "In Progress");
		const stFile = path.join(repo, ".dev-flow", "feat", "state.json");
		const armed = JSON.parse(readFileSync(stFile, "utf8"));
		writeFileSync(stFile, JSON.stringify({ ...armed, jira: { ...armed.jira, watch: { ask: "Verified?", since: new Date().toISOString(), checks: 0 } } }));

		const r = await runFlow(["abort", "feat"], repo, ui, s);
		assert.ok(!r.isError, r.text);
		assert.equal(fake.status, "Won't Do", "dropped, never Done");
		assert.match(fake.comments.at(-1)!.body, /was aborted at the implement stage — work stopped and nothing from it was released\. Its branch and worktree are kept: `flow use feat` resumes it, and moves this issue back\./);
		const after = JSON.parse(readFileSync(stFile, "utf8"));
		assert.ok(after.aborted, "the state stays, marked aborted");
		assert.equal(after.jira.watch, undefined, "nobody answers an abandoned flow's question");
		const n = fake.comments.length;
		assert.ok(!(await runFlow(["abort", "feat"], repo, ui, s)).isError);
		assert.equal(fake.comments.length, n, "aborting it again posts nothing new");

		const u = await runFlow(["use", "feat"], repo, ui, s);
		assert.match(u.text, /resumed: it was marked aborted/);
		assert.equal(JSON.parse(readFileSync(stFile, "utf8")).aborted, undefined);
		assert.equal(fake.status, "In Progress", "back to the stage's status");
		assert.match(fake.comments.at(-1)!.body, /dev-flow feature `feat` was resumed at the implement stage\./);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("abort --purge of a linked flow moves its issue to its dropped status and says what was removed", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG_DROP));
		const s = sess();
		await runFlow(["start", "feat", "--jira=DEV-7"], repo, ui, s);
		writeFileSync(path.join(repo, ".dev-flow", "feat", "plan", "plan.md"), MIN_PLAN);
		assert.ok(!(await runFlow(["approve", "--confirmed"], repo, ui, s)).isError);
		const r = await runFlow(["abort", "feat", "--purge", "--confirmed"], repo, ui, s);
		assert.ok(!r.isError, r.text);
		assert.match(r.text, /purged feat/);
		assert.equal(fake.status, "Won't Do", "dropped, never Done");
		assert.match(fake.comments.at(-1)!.body, /was aborted and purged at the implement stage — its worktree, branch and plan were removed, and nothing from it was released\./);
		assert.ok(!fake.comments.some((c) => /finished\./.test(c.body)));
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("an abort with no dropped status mapped leaves the issue where it is and says so", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const s = sess();
		await runFlow(["start", "drop-me", "--jira=DEV-7"], repo, ui, s);
		const r = await runFlow(["abort", "drop-me", "--confirmed"], repo, ui, s);
		assert.ok(!r.isError, r.text);
		assert.equal(fake.status, "To Do", "never moved to Done: that would say the work shipped");
		assert.match(r.text, /Jira DEV-7: abort noted \(no dropped status is mapped for Story, so it was not moved — flow jira init maps one\)/);
		assert.match(fake.comments.at(-1)!.body, /was aborted at the plan stage and dropped/);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("re-running jira init on a playbook from before dropped moves its cancel status out of done", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		const legacy: JiraConfig = { ...CFG, answerers: ["token"], status: { Story: { ...CFG.status.Story, done: ["Done", "Won't Do"] } } };
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), legacy));
		const s = sess();
		const p = await runFlow(["jira", "init", "--project=DEV", "--types=Story", "--answerers=token"], repo, ui, s);
		assert.match(p.text, /done ← Done; dropped ← Won't Do/);
		assert.doesNotMatch(p.text, /no cancel-like status/);
		const ok = await runFlow(["jira", "init", "--project=DEV", "--types=Story", "--answerers=token", "--confirmed"], repo, ui, s);
		assert.ok(!ok.isError, ok.text);
		const st = loadProject(path.join(repo, ".dev-flow")).cfg.jira?.status.Story;
		assert.deepEqual(st?.done, ["Done"]);
		assert.deepEqual(st?.dropped, ["Won't Do"]);
		assert.match(readFileSync(md, "utf8"), /status\.Story\.dropped = Won't Do/);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("classifyActivity: a move into the dropped status is information that asks about aborting, never an answer", () => {
	const r = classifyActivity({ link: link({ lastStatus: "In Progress" }), cfg: CFG_DROP, state: { slug: "s", stage: "implement", pendingAsk: "Verified?" }, status: "Won't Do", comments: [] });
	assert.equal(r.relays.length, 1);
	assert.equal(r.relays[0].kind, "info");
	assert.match(r.relays[0].text, /moved to "Won't Do" \(mapped to dropped\)[\s\S]*ask the operator whether to abort the flow, never abort on a status move alone/);
});

test("an aborted flow's issue goes to its dropped status, never plain Done", () => {
	const cfg = (done: string[], dropped?: string[]): JiraConfig => ({ ...CFG, status: { Story: { ...CFG.status.Story, done, ...(dropped ? { dropped } : {}) } } });
	assert.equal(abortStatusFor(cfg(["Done"], ["Dropped", "Won't Do"]), "Story"), "Dropped", "the first dropped status");
	assert.equal(abortStatusFor(cfg(["Done", "Won't Do"]), "Story"), "Won't Do", "a playbook from before dropped: its cancel-like done status");
	assert.equal(abortStatusFor(cfg(["Closed", "Cancelled"]), "Story"), "Cancelled");
	assert.equal(abortStatusFor(cfg(["Done"]), "Story"), undefined, "no dropped and no cancel-like status: the issue stays put, never Done");
	assert.equal(abortStatusFor(cfg([]), "Story"), undefined);
	assert.equal(abortStatusFor(CFG, "Bug"), undefined, "a type with no mapping");
});

test("a mirrored Verified? carries the plan's checklist; a mirrored Release? names the checks still owed", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8"), CFG));
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		await runFlow(["start", "--jira=DEV-7"], repo, ui, sess());
		const slug = "dev-7-add-login-page";
		writeFileSync(path.join(repo, ".dev-flow", slug, "plan", "plan.md"), spec({ reqs: ["R1. a", "R2. b", "R3. c"], steps: ["run R1: true", "look R2: see b", "defer R3 (needs your key): c"] }));
		const stFile = path.join(repo, ".dev-flow", slug, "state.json");
		const st = JSON.parse(readFileSync(stFile, "utf8"));
		writeFileSync(stFile, JSON.stringify({ ...st, stage: "implement", pendingAsk: "Verified?" }));
		await mirrorClosingMessage(repo, cfg, slug, "Deployed on 8091. Verified?");
		assert.match(fake.comments.at(-1)!.body, /Verified\?\n\n\*\*Verify checklist\*\*\n- \[x\] run R1: true — checked by flow verify\n- \[ \] look R2: see b\n- \[ \] defer R3 \(needs your key\): c — not checked here/);
		writeFileSync(stFile, JSON.stringify({ ...JSON.parse(readFileSync(stFile, "utf8")), stage: "pre-release", pendingAsk: "Release?", verifyChecks: [{ kind: "look", reqs: ["R2"], text: "see b", result: "owed" }] }));
		await mirrorClosingMessage(repo, cfg, slug, "Ready to publish. Release?");
		assert.match(fake.comments.at(-1)!.body, /\*\*Owed checks — nobody made these in this flow\*\*\n- \[ \] not looked at \(yolo\): R2 see b/);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("specs = openspec: the issue seeds proposal.md; each plan version renders the change and attaches its files verbatim, once per change", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const md = path.join(repo, ".dev-flow", "project.md");
		writeFileSync(md, setJiraBlock(readFileSync(md, "utf8").replace("specs = plan", "specs = openspec"), CFG));
		const started = await runFlow(["start", "dark", "--jira=DEV-9"], repo, ui, sess());
		assert.match(started.text, /DEV-9's description is thin \(5 words\) — before drafting, ask the operator[\s\S]*posted on DEV-9/, started.text);
		assert.match(started.text, /has no openspec\/ yet — nothing to do now/, "the baseline is missing on main");
		const plan = path.join(repo, ".dev-flow", "dark", "plan");
		assert.match(readFileSync(path.join(plan, "proposal.md"), "utf8"), /^# .+\n\n## Why\n/, "the issue seeded the proposal");
		assert.ok(!existsSync(path.join(plan, "plan.md")));
		const cfg = loadProject(path.join(repo, ".dev-flow")).cfg;
		for (const [f, text] of Object.entries(change())) {
			mkdirSync(path.dirname(path.join(plan, f)), { recursive: true });
			writeFileSync(path.join(plan, f), text);
		}
		const m = await mirrorClosingMessage(repo, cfg, "dark", "Ready to approve?");
		assert.ok(m?.posted, JSON.stringify(m));
		const body = fake.comments.at(-1)!.body;
		assert.match(body, /<h2>Plan v1 — Dark mode<\/h2>[\s\S]*Users want dark mode[\s\S]*<h2>Design<\/h2>[\s\S]*<h2>Spec delta: ui-theme<\/h2>[\s\S]*Requirement: Theme selection[\s\S]*<h2>Tasks<\/h2>/, body);
		assert.deepEqual(fake.attachments, ["openspec-dark-v1.md"], "the change's files, verbatim, as one attachment");
		const n = fake.attachments.length;
		assert.equal(await mirrorClosingMessage(repo, cfg, "dark", "Still reading."), null, "the same change: nothing new");
		assert.equal(fake.attachments.length, n);
		writeFileSync(path.join(plan, "design.md"), change({ design: "A theme context, persisted in localStorage." })["design.md"]);
		await mirrorClosingMessage(repo, cfg, "dark", "Revised — approve?");
		assert.match(fake.comments.at(-1)!.body, /Plan v2 — Dark mode[\s\S]*Supersedes v1 — changed: Design/);
		assert.deepEqual(fake.attachments, ["openspec-dark-v1.md", "openspec-dark-v2.md"]);
		// at release: the change as it shipped (a mid-stage edit included) is attached once more
		writeFileSync(path.join(plan, "tasks.md"), change()["tasks.md"].replace("1.1 Add", "1.1 Add (added mid-stage: a reset button)"));
		const stFile = path.join(repo, ".dev-flow", "dark", "state.json");
		const st = JSON.parse(readFileSync(stFile, "utf8"));
		writeFileSync(stFile, JSON.stringify({ ...st, stage: "release" }));
		const lines = await syncStageMoves(repo, cfg, new Map([["dark", { stage: "pre-release", link: st.jira }]]));
		assert.ok(lines.some((l) => /final OpenSpec change attached \(openspec-dark-final\.md\)/.test(l)), lines.join("\n"));
		assert.equal(fake.attachments.at(-1), "openspec-dark-final.md");
		assert.match(fake.comments.at(-1)!.body, /OpenSpec change as released is attached/);
	} finally {
		delete jiraSeams.fetch;
		delete jiraSeams.credsFile;
		delete jiraSeams.env;
		resetJiraClients();
		cleanup();
	}
});

test("flow jira init inside a docs flow writes and commits that flow's worktree playbook, never the main checkout's (gh#352)", async () => {
	const fake = fakeAtlassian();
	const { repo, creds, cleanup } = makeRepo();
	jiraSeams.fetch = fake.fetch;
	jiraSeams.credsFile = creds;
	jiraSeams.env = {};
	resetJiraClients();
	try {
		const s = sess();
		const run = (args: string[]) => runFlow(args, repo, ui, s);
		const init = ["jira", "init", "--project=DEV", "--types=Story", "--answerers=token", "--confirmed"];
		assert.ok(!(await run(["start", "feat"])).isError);
		const refused = await run(init);
		assert.ok(refused.isError);
		assert.match(refused.text, /bound to feat, a feature flow — a playbook change rides a docs flow's PR/);
		await run(["abort", "feat", "--confirmed"]);
		assert.ok(!(await run(["start", "pb", "--docs"])).isError);
		const ap = await run(["approve", "--confirmed"]);
		assert.ok(!ap.isError, ap.text);
		const mainBefore = readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8");
		const done = await run(init);
		assert.ok(!done.isError, done.text);
		const wt = path.join(repo, ".dev-flow", "pb", "worktree");
		assert.match(done.text, /worktree copy, so it ships with that flow's PR — committed on pb's branch/);
		assert.equal(readFileSync(path.join(repo, ".dev-flow", "project.md"), "utf8"), mainBefore, "the main checkout is untouched");
		assert.equal(execFileSync("git", ["-C", repo, "status", "--porcelain"], { encoding: "utf8" }).trim(), "", "and clean");
		assert.match(readFileSync(path.join(wt, ".dev-flow", "project.md"), "utf8"), /```flow-jira[\s\S]*project = DEV/);
		assert.match(execFileSync("git", ["-C", wt, "log", "-1", "--format=%s"], { encoding: "utf8" }), /playbook: jira sync with DEV/);
		assert.ok(!existsSync(path.join(wt, ".dev-flow", "project.md.bak")), "git holds the previous copy");
	} finally {
		cleanup();
	}
});
