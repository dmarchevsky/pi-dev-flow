/**
 * Jira operations over the official Atlassian Rovo MCP server (src/jira/mcp.ts) — dev-flow's only path to
 * Jira. A scoped API token works there and nowhere else (Jira's REST API refuses it), so there is no REST
 * fallback: one path, retried on transient failures, with errors that name the fix.
 *
 * Tool names and argument names are resolved against the server's live `tools/list`: the argument spellings
 * are only published as schemas, so each operation names its candidates and the first one offered wins.
 *
 * Every operation returns a JiraResult — it never throws into a gate.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { bearer, type JiraCreds } from "./creds.ts";
import { type FetchLike, McpClient, type McpOptions, type McpTool, resultText, resultValue } from "./mcp.ts";
import type { StatusInfo } from "./config.ts";

export const MCP_URL = process.env.JIRA_MCP_URL ?? "https://mcp.atlassian.com/v2/mcp?tools=all";

export type JiraResult<T> = { ok: true; value: T } | { ok: false; error: string };

export interface JiraUser {
	accountId: string;
	displayName: string;
}
export interface JiraIssue {
	key: string;
	summary: string;
	description: string;
	status: string;
	statusCategory?: string;
	type: string;
	url: string;
}
export interface JiraComment {
	id: string;
	authorId: string;
	authorName: string;
	body: string;
	created: string;
	updated?: string;
}

// logical operation → candidate tool names (v2 first, then v1)
const TOOLS = {
	me: ["getJiraCurrentUser", "atlassianUserInfo"],
	resources: ["getAccessibleAtlassianResources"],
	projects: ["listJiraProjects", "getVisibleJiraProjects"],
	issueTypes: ["listJiraProjectIssueTypesMetadata", "getJiraProjectIssueTypesMetadata"],
	statuses: ["listJiraStatuses"],
	issue: ["getJiraIssue"],
	comments: ["listJiraIssueComments"],
	comment: ["addOrEditJiraIssueComment", "addCommentToJiraIssue"],
	upload: ["uploadAttachmentToJiraIssue"],
	transitions: ["listJiraIssueTransitions", "getTransitionsForJiraIssue"],
	transition: ["transitionJiraIssue"],
	create: ["createJiraIssue"],
	search: ["searchJiraIssuesUsingJql"],
} as const;
type Op = keyof typeof TOOLS;

/** Ops that change nothing: a lost answer may be asked for again. The rest (comment, upload, transition,
 *  create) are retried only when the server said it did not run them. */
const READ_OPS: ReadonlySet<Op> = new Set<Op>(["me", "resources", "projects", "issueTypes", "statuses", "issue", "comments", "transitions", "search"]);
/** Ops sync works without: check() does not require them. */
const OPTIONAL_OPS: ReadonlySet<Op> = new Set<Op>(["search"]);

const COMMENTS_PAGE = 20; // the server's cap per page
const COMMENTS_MAX = 100;

const missingTool = (op: Op) =>
	`the Atlassian MCP server offers this token no ${TOOLS[op].join("/")} tool — the token needs the ${READ_OPS.has(op) ? "read" : "write"}:jira:agent-interface scope`;

/** Add the fix to the known MCP failures. */
function explain(msg: string): string {
	if (/isn't explicitly granted|not explicitly granted/i.test(msg))
		return `${msg} — the token cannot reach this site: it must be a scoped API token (read:jira:agent-interface, write:jira:agent-interface) of an account on it; the operator re-runs /flow jira login`;
	return msg;
}

// logical argument → candidate schema property names
const ARGS: Record<string, string[]> = {
	cloudId: ["cloudId"],
	project: ["projectIdOrKey", "projectKey", "project", "projectId"],
	issue: ["issueIdOrKey", "issueKey", "issueId", "key"],
	issueType: ["issueTypeName", "issueTypeIdOrName", "issueType", "issueTypeId"],
	summary: ["summary", "title"],
	description: ["description", "descriptionText"],
	body: ["commentBody", "body", "comment", "content", "text"],
	format: ["contentFormat", "bodyFormat", "format"],
	transition: ["transition", "transitionId"],
	fields: ["fields"],
	jql: ["jql"],
	max: ["maxResults", "limit"],
	mode: ["mode"],
	view: ["view"],
	order: ["orderBy"],
	startAt: ["startAt"],
	// v2 uploads take a local filePath and hand back an Atlassian Media request, then the media fileId
	filePath: ["filePath"],
	fileId: ["fileId"],
};

const str = (v: unknown) => (typeof v === "string" ? v : v == null ? "" : String(v));
const rec = (v: unknown): Record<string, unknown> => {
	const r = v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
	// the v2 server wraps some answers as { data: … }
	return r.data && typeof r.data === "object" && !Array.isArray(r.data) && Object.keys(r).length === 1 ? (r.data as Record<string, unknown>) : r;
};
/** The array in a list result: the value itself, or its first array-valued property among the usual ones. */
function arr(v: unknown, ...keys: string[]): unknown[] {
	if (Array.isArray(v)) return v;
	const r = rec(v);
	if (r.data !== undefined && Object.keys(r).length <= 2) return arr(r.data, ...keys);
	for (const k of [...keys, "values", "results", "items", "issues", "comments", "transitions", "statuses", "issueTypes", "projects", "data"])
		if (Array.isArray(r[k])) return r[k] as unknown[];
	return [];
}

/** The request in a phase-1 `uploadCommand` (a curl line) — read, never run. Two shapes are taken, nothing else:
 *  an https POST to Atlassian Media (`*.media.atlassian.com`) carrying its Authorization header, and — the server's
 *  shape since 2026-12-15 — a single-use, two-minute link on the MCP host itself (`mcp.atlassian.com/v2/upload/<id>`)
 *  that needs no header: the link is the credential. Null for anything else. */
export function parseUploadCommand(cmd: string): { url: string; headers: Record<string, string> } | null {
	const q = (re: RegExp) => [...cmd.matchAll(re)].map((m) => m[1] ?? m[2]);
	const url = q(/--location\s+(?:'([^']+)'|"([^"]+)")/g)[0] ?? q(/curl\s+(?:-\S+\s+)*(?:'(https:[^']+)'|"(https:[^"]+)")/g)[0] ?? (/^\s*curl\s/.test(cmd) ? q(/(?:^|\s)(?:'(https:[^']+)'|"(https:[^"]+)")/g).at(-1) : undefined);
	if (!url) return null;
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return null;
	}
	if (u.protocol !== "https:") return null;
	const media = /(^|\.)media\.atlassian\.com$/.test(u.hostname);
	const uploadLink = u.hostname === "mcp.atlassian.com" && /^\/v\d+\/upload\/[\w-]+$/.test(u.pathname);
	if (!media && !uploadLink) return null;
	const headers: Record<string, string> = {};
	for (const h of q(/(?:--header|-H)\s+(?:'([^']+)'|"([^"]+)")/g)) {
		const i = h.indexOf(":");
		if (i > 0) headers[h.slice(0, i).trim().toLowerCase()] = h.slice(i + 1).trim();
	}
	if (media && !headers.authorization) return null;
	return { url: u.toString(), headers };
}

/** Plain text of an Atlassian Document Format node (or a string body as-is). */
export function adfText(node: unknown): string {
	if (typeof node === "string") return node;
	const n = rec(node);
	if (n.type === "text") return str(n.text);
	if (n.type === "hardBreak") return "\n";
	if (n.type === "mention") return str(rec(n.attrs).text);
	const kids = Array.isArray(n.content) ? (n.content as unknown[]).map(adfText).join("") : "";
	return /^(paragraph|heading|listItem|codeBlock|blockquote|bulletList|orderedList|rule)$/.test(str(n.type)) ? `${kids}\n` : kids;
}


const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".md": "text/markdown", ".txt": "text/plain", ".json": "application/json", ".pdf": "application/pdf" };
export const mimeOf = (file: string) => MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";

export class JiraClient {
	readonly creds: JiraCreds;
	readonly mcp: McpClient;
	private readonly fetchFn: FetchLike;
	private cloudIdP: Promise<string> | undefined;
	private cloudIdFixed: string | undefined;

	constructor(creds: JiraCreds, opts: { cloudId?: string; fetch?: FetchLike; mcpUrl?: string; mcp?: McpOptions } = {}) {
		this.creds = creds;
		this.fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
		this.cloudIdFixed = opts.cloudId;
		this.mcp = new McpClient(opts.mcpUrl ?? MCP_URL, { authorization: bearer(creds) }, this.fetchFn, opts.mcp);
	}

	get site() {
		return this.creds.site;
	}
	issueUrl(key: string) {
		return `https://${this.creds.site}/browse/${key}`;
	}

	private async tool(op: Op): Promise<McpTool | undefined> {
		const tools = await this.mcp.listTools();
		for (const n of TOOLS[op]) {
			const t = tools.find((x) => x.name === n);
			if (t) return t;
		}
		return undefined;
	}

	/** Build arguments against the tool's schema: each logical name goes to the first matching property. */
	private args(t: McpTool, logical: Record<string, unknown>): Record<string, unknown> {
		const props = Object.keys(t.inputSchema?.properties ?? {});
		const out: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(logical)) {
			if (v === undefined) continue;
			const name = (ARGS[k] ?? [k]).find((c) => props.includes(c));
			if (name) out[name] = v;
			else if (!props.length) out[(ARGS[k] ?? [k])[0]] = v; // no schema: best guess
		}
		return out;
	}

	private async call(op: Op, logical: Record<string, unknown>): Promise<JiraResult<unknown>> {
		try {
			const t = await this.tool(op);
			if (!t) return { ok: false, error: missingTool(op) };
			const needsCloud = t.inputSchema?.properties && "cloudId" in t.inputSchema.properties;
			const args = this.args(t, { ...(needsCloud ? { cloudId: await this.cloudId() } : {}), ...logical });
			const r = await this.mcp.callTool(t.name, args, { idempotent: READ_OPS.has(op) });
			if (r.isError) return { ok: false, error: explain(`${t.name}: ${resultText(r).slice(0, 400)}`) };
			return { ok: true, value: resultValue(r) };
		} catch (e) {
			return { ok: false, error: explain((e as Error).message) };
		}
	}

	/** The site's cloudId: configured, else the token's accessible resource for this site. A site the token
	 *  cannot reach is an error here, not a guess passed on to every call. */
	cloudId(): Promise<string> {
		if (this.cloudIdFixed) return Promise.resolve(this.cloudIdFixed);
		this.cloudIdP ??= (async () => {
			const t = await this.tool("resources");
			if (!t) throw new Error(missingTool("resources"));
			const r = await this.mcp.callTool(t.name, {}, { idempotent: true });
			if (r.isError) throw new Error(`${t.name}: ${resultText(r).slice(0, 300)}`);
			const sites = arr(resultValue(r), "resources").map(rec);
			const hit = sites.find((x) => str(x.url).replace(/^https?:\/\//, "").replace(/\/$/, "") === this.creds.site);
			const id = str(hit?.cloudId ?? hit?.id);
			if (!id)
				throw new Error(
					sites.length
						? `the token reaches ${sites.map((x) => str(x.url).replace(/^https?:\/\//, "")).join(", ")}, not ${this.creds.site}`
						: `the token reaches no Atlassian site — it must be a scoped API token (read:jira:agent-interface, write:jira:agent-interface) of an account on ${this.creds.site}`,
				);
			return id;
		})().catch((e) => {
			this.cloudIdP = undefined;
			throw e;
		});
		return this.cloudIdP;
	}

	/** Everything sync needs, checked once: the token reaches the site, names its user, and the server offers
	 *  every tool dev-flow calls (a missing write tool means a missing write scope). */
	async check(): Promise<JiraResult<JiraUser>> {
		try {
			await this.cloudId();
			const tools = await this.mcp.listTools();
			const missing = (Object.keys(TOOLS) as Op[]).filter((op) => !OPTIONAL_OPS.has(op) && !TOOLS[op].some((n) => tools.some((x) => x.name === n)));
			if (missing.length) return { ok: false, error: missing.map(missingTool).join("; ") };
		} catch (e) {
			return { ok: false, error: explain((e as Error).message) };
		}
		return this.me();
	}

	async me(): Promise<JiraResult<JiraUser>> {
		const r = await this.call("me", {});
		if (!r.ok) return r;
		const v = rec(r.value);
		const accountId = str(v.accountId ?? v.account_id ?? v.id);
		if (!accountId) return { ok: false, error: `could not read the account id from ${JSON.stringify(r.value).slice(0, 200)}` };
		return { ok: true, value: { accountId, displayName: str(v.displayName ?? v.name ?? v.email) || accountId } };
	}

	/** The people on a project's recently updated issues (reporter, assignee, creator) — candidates for who
	 *  answers dev-flow, with the account ids the playbook needs. */
	async people(project: string): Promise<JiraResult<JiraUser[]>> {
		const r = await this.call("search", { jql: `project = "${project.replace(/"/g, "")}" ORDER BY updated DESC`, max: 30, fields: ["reporter", "assignee", "creator"], view: "full" });
		if (!r.ok) return r;
		const seen = new Map<string, JiraUser>();
		for (const i of arr(r.value, "issues").map(rec))
			for (const k of ["reporter", "assignee", "creator"]) {
				const u = rec(rec(i.fields)[k]);
				const id = str(u.accountId);
				if (id && !seen.has(id)) seen.set(id, { accountId: id, displayName: str(u.displayName) || id });
			}
		return { ok: true, value: [...seen.values()] };
	}

	async projects(): Promise<JiraResult<{ key: string; name: string }[]>> {
		const r = await this.call("projects", { max: 100 });
		if (!r.ok) return r;
		return { ok: true, value: arr(r.value).map(rec).map((p) => ({ key: str(p.key), name: str(p.name) })).filter((p) => p.key) };
	}

	async issueTypes(project: string): Promise<JiraResult<{ id: string; name: string; subtask: boolean }[]>> {
		const r = await this.call("issueTypes", { project });
		if (!r.ok) return r;
		return { ok: true, value: arr(r.value).map(rec).map((t) => ({ id: str(t.id), name: str(t.name), subtask: t.subtask === true || t.hierarchyLevel === -1 })).filter((t) => t.name) };
	}

	/** The statuses of each issue type's workflow in a project (`listJiraStatuses`, mode "project"). */
	async statuses(project: string): Promise<JiraResult<Record<string, StatusInfo[]>>> {
		const toInfo = (s: Record<string, unknown>): StatusInfo => ({ name: str(s.name), category: str(rec(s.statusCategory).key ?? s.statusCategory ?? s.category) || undefined });
		const grouped = (v: unknown) => {
			// v2 mode "project": { statuses: [{id, name, category}], workTypes: [{name, statusIds}] }
			const r = rec(v);
			if (Array.isArray(r.workTypes) && Array.isArray(r.statuses)) {
				const byId = new Map((r.statuses as unknown[]).map(rec).map((x) => [str(x.id), x]));
				return Object.fromEntries(
					(r.workTypes as unknown[]).map(rec).map((t) => [str(t.name), (Array.isArray(t.statusIds) ? (t.statusIds as unknown[]) : []).map((id) => byId.get(str(id))).filter((x): x is Record<string, unknown> => !!x).map(toInfo)]),
				);
			}
			const list = arr(v).map(rec);
			if (!list.length || !list.every((t) => Array.isArray(t.statuses))) return undefined;
			return Object.fromEntries(list.map((t) => [str(t.name), (t.statuses as unknown[]).map(rec).map(toInfo)]));
		};
		const m = await this.call("statuses", { mode: "project", project });
		if (!m.ok) return m;
		const g = grouped(m.value);
		return g ? { ok: true, value: g } : { ok: false, error: `listJiraStatuses: no per-issue-type statuses in ${JSON.stringify(m.value).slice(0, 200)}` };
	}

	async issue(key: string): Promise<JiraResult<JiraIssue>> {
		// v2's default "compact" view leaves out the issue type; "evidence" carries it (fields= cannot ask for it)
		const r = await this.call("issue", { issue: key, view: "evidence" });
		if (!r.ok) return r;
		const v = rec(r.value);
		const f = rec(v.fields ?? v);
		const status = rec(f.status);
		return {
			ok: true,
			value: {
				key: str(v.key) || key,
				summary: str(f.summary),
				description: adfText(f.description).trim(),
				status: str(status.name ?? f.status),
				statusCategory: str(rec(status.statusCategory).key) || undefined,
				type: str(rec(f.issuetype).name ?? f.issuetype),
				url: this.issueUrl(str(v.key) || key),
			},
		};
	}

	/** The issue's `updated` time and status — one small read, the watch's probe. A comment, an edit or a move
	 *  all bump `updated`. An empty `updated` (the server left it out) means "unknown": treat it as changed. */
	async stamp(key: string): Promise<JiraResult<{ updated: string; status: string }>> {
		const t = await this.tool("issue").catch(() => undefined);
		const asString = (t?.inputSchema?.properties as Record<string, { type?: string }> | undefined)?.fields?.type === "string";
		const r = await this.call("issue", { issue: key, fields: asString ? "updated,status" : ["updated", "status"] });
		if (!r.ok) return r;
		const v = rec(r.value);
		const f = rec(v.fields ?? v);
		return { ok: true, value: { updated: str(f.updated), status: str(rec(f.status).name ?? f.status) } };
	}

	/** The newest comments, newest first: pages of 20 (the server's cap) up to COMMENTS_MAX. */
	async comments(key: string): Promise<JiraResult<JiraComment[]>> {
		const toC = (c: Record<string, unknown>): JiraComment => {
			const a = rec(c.author);
			return { id: str(c.id), authorId: str(a.accountId), authorName: str(a.displayName), body: adfText(c.body ?? c.renderedBody).trim(), created: str(c.created), updated: str(c.updated) || undefined };
		};
		const out: JiraComment[] = [];
		for (let startAt = 0; out.length < COMMENTS_MAX; ) {
			// "full": the default compact view leaves out the author's accountId, which decides who answered
			const m = await this.call("comments", { issue: key, max: COMMENTS_PAGE, order: "-created", view: "full", ...(startAt ? { startAt } : {}) });
			if (!m.ok) return out.length ? { ok: true, value: out } : m;
			const page = arr(m.value).map(rec);
			out.push(...page.map(toC).filter((c) => c.id));
			const v = rec(m.value);
			const total = typeof v.total === "number" ? v.total : undefined;
			startAt += page.length;
			if (!page.length || v.isLast === true || (total !== undefined && startAt >= total) || (v.isLast === undefined && total === undefined && page.length < COMMENTS_PAGE)) break;
		}
		return { ok: true, value: out.slice(0, COMMENTS_MAX) };
	}

	/** Post a comment, in markdown or (`html`) in the HTML Jira converts to its document format — the shape that
	 *  carries inline images; returns its id. A site that refuses HTML bodies answers `htmlRefused`, so the
	 *  caller can fall back to markdown; a body whose media nodes the server could not resolve this time ("This
	 *  HTML would lose inline media…") answers `mediaLost` — HTML itself is fine there, and a retry may pass. */
	async comment(key: string, body: string, o: { html?: boolean } = {}): Promise<JiraResult<string> & { htmlRefused?: boolean; mediaLost?: boolean }> {
		const t = await this.tool("comment").catch(() => undefined);
		const takesFormat = !!t && Object.keys(t.inputSchema?.properties ?? {}).some((p) => ARGS.format.includes(p));
		if (o.html && !takesFormat) return { ok: false, error: "the comment tool takes no contentFormat — no HTML bodies here", htmlRefused: true };
		const m = await this.call("comment", { issue: key, body, ...(takesFormat ? { format: o.html ? "html" : "markdown" } : {}) });
		if (!m.ok && o.html) {
			if (/lose (?:inline )?media/i.test(m.error)) return { ...m, mediaLost: true };
			if (/content[- ]?format|html[^.]*\b(?:not enabled|disabled|not supported|unsupported)\b/i.test(m.error)) return { ...m, htmlRefused: true };
		}
		if (!m.ok) return m;
		const v = rec(m.value);
		return { ok: true, value: str(v.commentId ?? v.id ?? rec(v.comment).id) };
	}

	/** Upload a local file's bytes to Atlassian Media, not yet attached to anything: v2's upload phase 1 mints a
	 *  short-lived Media request — a curl command we read but never run — and we send the bytes ourselves. The
	 *  file id and collection go into a comment's media node (an inline image), or to phase 2 (an attachment).
	 *  `name`, when given, is the name the file is stored under (phase 1 takes it from the path). */
	async uploadMedia(key: string, file: string): Promise<JiraResult<{ fileId: string; collection: string; name: string }>> {
		const name = path.basename(file);
		const fail = (why: string): { ok: false; error: string } => ({ ok: false, error: `upload ${name}: ${why}` });
		let data: Buffer;
		try {
			data = readFileSync(file);
		} catch (e) {
			return fail((e as Error).message);
		}
		const p1 = await this.call("upload", { issue: key, filePath: path.resolve(file) });
		if (!p1.ok) return fail(p1.error);
		const v1 = rec(p1.value);
		const req = parseUploadCommand(str(v1.uploadCommand));
		// the next shape change must be readable from the message alone: name the reply's fields and the command's
		// host, never its link or token (the link is a credential)
		if (!req) {
			const cmd = str(v1.uploadCommand);
			const host = /https?:\/\/([^/'"\s]+)/.exec(cmd)?.[1];
			return fail(`the upload step returned no Atlassian Media request dev-flow can send (reply fields: ${Object.keys(v1).join(", ") || "none"}${cmd ? `; uploadCommand ${host ? `posts to ${host}` : "names no https URL"}` : "; no uploadCommand"})`);
		}
		try {
			let res: Awaited<ReturnType<FetchLike>> | undefined;
			for (let attempt = 0; attempt < 3; attempt++) {
				// the upload only stores bytes under a fresh id: sending it again cannot attach twice
				res = await this.fetchFn(req.url, { method: "POST", headers: { ...req.headers, "content-type": mimeOf(file) }, body: data as unknown as string });
				if (res.ok || !(res.status === 429 || res.status >= 500)) break;
			}
			const text = await res!.text();
			if (!res!.ok) return fail(`Atlassian Media upload: HTTP ${res!.status} ${text.slice(0, 200)}`);
			const j = rec(JSON.parse(text)); // rec() already unwraps { data: … }
			const fileId = str(j.id ?? rec(j.data).id);
			if (!fileId) return fail(`Atlassian Media upload: no file id in ${text.slice(0, 200)}`);
			const collection = new URL(req.url).searchParams.get("collection") || str(v1.collection) || str(j.collection ?? j.collectionName);
			return { ok: true, value: { fileId, collection, name } };
		} catch (e) {
			return fail(`Atlassian Media upload: ${(e as Error).message}`);
		}
	}

	/** Attach a local file: uploadMedia, then v2's phase 2 (fileId) attaches it to the issue. */
	async upload(key: string, file: string): Promise<JiraResult<string>> {
		const name = path.basename(file);
		const m = await this.uploadMedia(key, file);
		if (!m.ok) return { ok: false, error: m.error.replace(/^upload /, "attach ") };
		const p2 = await this.call("upload", { issue: key, fileId: m.value.fileId });
		return p2.ok ? { ok: true, value: name } : { ok: false, error: `attach ${name}: ${p2.error}` };
	}

	/** Create an issue (markdown description); returns its key. */
	async createIssue(project: string, type: string, summary: string, description: string): Promise<JiraResult<string>> {
		const t = await this.tool("create").catch(() => undefined);
		const props = Object.keys(t?.inputSchema?.properties ?? {});
		const typeProp = props.find((p) => ARGS.issueType.includes(p));
		const types = typeProp === "issueTypeId" ? await this.issueTypes(project) : null;
		const typeVal = types?.ok ? (types.value.find((x) => x.name.toLowerCase() === type.toLowerCase())?.id ?? type) : type;
		const takesFormat = props.some((p) => ARGS.format.includes(p));
		const m = await this.call("create", { project, issueType: typeVal, summary, description: description || undefined, ...(takesFormat && description ? { format: "markdown" } : {}) });
		if (!m.ok) return m;
		const k = str(rec(m.value).key ?? rec(rec(m.value).issue).key);
		return k ? { ok: true, value: k } : { ok: false, error: `created, but no key in the answer: ${JSON.stringify(m.value).slice(0, 200)}` };
	}

	async transitions(key: string): Promise<JiraResult<{ id: string; name: string; to: string }[]>> {
		const r = await this.call("transitions", { issue: key });
		if (!r.ok) return r;
		return { ok: true, value: arr(r.value).map(rec).map((t) => ({ id: str(t.id), name: str(t.name), to: str(rec(t.to).name ?? t.to) })) };
	}

	async transition(key: string, id: string): Promise<JiraResult<void>> {
		const t = await this.tool("transition").catch(() => undefined);
		const prop = Object.keys(t?.inputSchema?.properties ?? {}).find((p) => ARGS.transition.includes(p));
		const r = await this.call("transition", { issue: key, transition: prop === "transitionId" ? id : { id } });
		return r.ok ? { ok: true, value: undefined } : r;
	}

	/** Move an issue to the status named `to` when a transition leads there. */
	async moveTo(key: string, to: string): Promise<JiraResult<string>> {
		const ts = await this.transitions(key);
		if (!ts.ok) return ts;
		const hit = ts.value.find((t) => t.to.toLowerCase() === to.toLowerCase()) ?? ts.value.find((t) => t.name.toLowerCase() === to.toLowerCase());
		if (!hit) return { ok: false, error: `no transition from the current status leads to "${to}" (offered: ${ts.value.map((t) => t.to || t.name).join(", ") || "none"})` };
		const r = await this.transition(key, hit.id);
		return r.ok ? { ok: true, value: hit.to || to } : r;
	}
}
