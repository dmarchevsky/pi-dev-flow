/**
 * Jira operations over the official Atlassian Rovo MCP server (src/jira/mcp.ts), with the same API token
 * used against Jira's REST API only where the MCP server offers no tool for the job (a fallback per call,
 * never a second configuration).
 *
 * Tool names and argument names are resolved against the server's live `tools/list`: v2 renamed most v1
 * tools (getTransitionsForJiraIssue → listJiraIssueTransitions, …) and the argument spellings are only
 * published as schemas, so each operation names its candidates and the first one offered wins.
 *
 * Every operation returns a JiraResult — it never throws into a gate.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { basicAuth, type JiraAuth, type JiraCreds, mcpAuth } from "./creds.ts";
import { type FetchLike, McpClient, type McpTool, resultText, resultValue } from "./mcp.ts";
import type { StatusInfo } from "./config.ts";

export const MCP_URL = process.env.JIRA_MCP_URL ?? "https://mcp.atlassian.com/v2/mcp?tools=all";

export type JiraResult<T> = { ok: true; value: T; via?: "mcp" | "rest" } | { ok: false; error: string };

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
	search: ["searchJiraIssuesUsingJql"],
	create: ["createJiraIssue"],
} as const;
type Op = keyof typeof TOOLS;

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
	// v1-style uploads take content; v2 takes a local filePath and hands back an Atlassian Media request (uploadTwoPhase)
	file: ["fileContent", "base64Content"],
	filePath: ["filePath"],
	fileId: ["fileId"],
	filename: ["filename", "fileName", "name"],
	mime: ["mimeType", "contentType"],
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

/** The request in a phase-1 `uploadCommand` (a curl line) — read, never run: only an https POST to Atlassian
 *  Media with the headers it names. Null for anything else. */
export function parseUploadCommand(cmd: string): { url: string; headers: Record<string, string> } | null {
	const q = (re: RegExp) => [...cmd.matchAll(re)].map((m) => m[1] ?? m[2]);
	const url = q(/--location\s+(?:'([^']+)'|"([^"]+)")/g)[0] ?? q(/curl\s+(?:-\S+\s+)*(?:'(https:[^']+)'|"(https:[^"]+)")/g)[0];
	if (!url) return null;
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return null;
	}
	if (u.protocol !== "https:" || !/(^|\.)media\.atlassian\.com$/.test(u.hostname)) return null;
	const headers: Record<string, string> = {};
	for (const h of q(/(?:--header|-H)\s+(?:'([^']+)'|"([^"]+)")/g)) {
		const i = h.indexOf(":");
		if (i > 0) headers[h.slice(0, i).trim().toLowerCase()] = h.slice(i + 1).trim();
	}
	if (!headers.authorization) return null;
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

/** Markdown-ish text → a minimal ADF document (paragraphs and code blocks) — for REST, which takes no markdown. */
export function toAdf(text: string): unknown {
	const content: unknown[] = [];
	const parts = text.split(/```[^\n]*\n([\s\S]*?)```/);
	parts.forEach((part, i) => {
		if (i % 2 === 1) return void content.push({ type: "codeBlock", content: part ? [{ type: "text", text: part.replace(/\n$/, "") }] : [] });
		for (const para of part.split(/\n{2,}/)) {
			const lines = para.split("\n").filter((l, j, a) => l || j < a.length - 1);
			if (!lines.join("").trim()) continue;
			const inl: unknown[] = [];
			lines.forEach((l, j) => {
				if (j) inl.push({ type: "hardBreak" });
				if (l) inl.push({ type: "text", text: l });
			});
			content.push({ type: "paragraph", content: inl });
		}
	});
	return { type: "doc", version: 1, content };
}

const MIME: Record<string, string> = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp", ".md": "text/markdown", ".txt": "text/plain", ".json": "application/json", ".pdf": "application/pdf" };
export const mimeOf = (file: string) => MIME[path.extname(file).toLowerCase()] ?? "application/octet-stream";

export class JiraClient {
	readonly creds: JiraCreds;
	private readonly mcpUrl: string;
	private mcpP: Promise<McpClient> | undefined;
	/** the MCP auth scheme in use, once picked; `verified` when the site was seen through it */
	private picked: { scheme: JiraAuth; verified: boolean } | undefined;
	private readonly fetchFn: FetchLike;
	private cloudIdP: Promise<string> | undefined;
	private cloudIdFixed: string | undefined;
	/** the REST base a scoped token needs, once the site URL refused it */
	private gateway: string | undefined;

	constructor(creds: JiraCreds, opts: { cloudId?: string; fetch?: FetchLike; mcpUrl?: string } = {}) {
		this.creds = creds;
		this.fetchFn = opts.fetch ?? (globalThis.fetch as unknown as FetchLike);
		this.cloudIdFixed = opts.cloudId;
		this.mcpUrl = opts.mcpUrl ?? MCP_URL;
	}

	/** The MCP session, with the auth scheme picked on first use. */
	private mcp(): Promise<McpClient> {
		this.mcpP ??= this.pickAuth().catch((e) => {
			this.mcpP = undefined;
			throw e;
		});
		return this.mcpP;
	}

	/** Which Authorization the MCP server honours for this token. A scoped token works only as Bearer; sent as
	 *  Basic the server still lists its tools but sees no site ("Cloud id … isn't explicitly granted"). So each
	 *  scheme is tried until getAccessibleAtlassianResources returns a site; a stored scheme is used as is. */
	private async pickAuth(): Promise<McpClient> {
		const make = (s: JiraAuth) => new McpClient(this.mcpUrl, { authorization: mcpAuth(this.creds, s) }, this.fetchFn);
		if (this.creds.auth) {
			this.picked = { scheme: this.creds.auth, verified: false };
			return make(this.creds.auth);
		}
		let fallback: { c: McpClient; scheme: JiraAuth } | undefined;
		let err: unknown;
		for (const scheme of ["bearer", "basic"] as const) {
			const c = make(scheme);
			try {
				const tools = await c.listTools();
				const t = tools.find((x) => (TOOLS.resources as readonly string[]).includes(x.name));
				if (!t) {
					// nothing to check with: the first scheme the server accepts
					this.picked = { scheme, verified: false };
					return c;
				}
				const r = await c.callTool(t.name, {});
				if (!r.isError && arr(resultValue(r), "resources").length) {
					this.picked = { scheme, verified: true };
					return c;
				}
				fallback ??= { c, scheme };
			} catch (e) {
				err ??= e;
			}
		}
		if (fallback) {
			this.picked = { scheme: fallback.scheme, verified: false };
			return fallback.c;
		}
		throw err;
	}

	/** The MCP auth scheme this client uses, after connecting; `verified` when it proved to reach a site. */
	async authScheme(): Promise<{ scheme: JiraAuth; verified: boolean }> {
		await this.mcp();
		return this.picked!;
	}

	get site() {
		return this.creds.site;
	}
	issueUrl(key: string) {
		return `https://${this.creds.site}/browse/${key}`;
	}

	private async tool(op: Op): Promise<McpTool | undefined> {
		const tools = await (await this.mcp()).listTools();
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
			if (!t) return { ok: false, error: `the Atlassian MCP server offers no ${TOOLS[op].join("/")} tool` };
			const needsCloud = t.inputSchema?.properties && "cloudId" in t.inputSchema.properties;
			const args = this.args(t, { ...(needsCloud ? { cloudId: await this.cloudId() } : {}), ...logical });
			const r = await (await this.mcp()).callTool(t.name, args);
			if (r.isError) return { ok: false, error: `${t.name}: ${resultText(r).slice(0, 400)}` };
			return { ok: true, value: resultValue(r), via: "mcp" };
		} catch (e) {
			return { ok: false, error: (e as Error).message };
		}
	}

	/** The site's cloudId: configured, else looked up among the token's accessible resources, else the site
	 *  host (the Atlassian tools accept a site URL where they take a cloudId). */
	cloudId(): Promise<string> {
		if (this.cloudIdFixed) return Promise.resolve(this.cloudIdFixed);
		this.cloudIdP ??= (async () => {
			try {
				const t = await this.tool("resources");
				if (t) {
					const r = await (await this.mcp()).callTool(t.name, {});
					const hit = arr(resultValue(r), "resources").map(rec).find((x) => str(x.url).replace(/^https?:\/\//, "").replace(/\/$/, "") === this.creds.site);
					if (hit?.cloudId ?? hit?.id) return str(hit.cloudId ?? hit.id);
				}
			} catch {
				/* fall through */
			}
			try {
				const res = await this.fetchFn(`https://${this.creds.site}/_edge/tenant_info`, { method: "GET", headers: {} });
				if (res.ok) {
					const id = str(rec(JSON.parse(await res.text())).cloudId);
					if (id) return id;
				}
			} catch {
				/* fall through */
			}
			return this.creds.site;
		})();
		return this.cloudIdP;
	}

	private async restBase(): Promise<string> {
		return this.gateway ?? `https://${this.creds.site}/rest/api/3`;
	}

	/** Jira REST with the same token (always Basic `email:token`, scoped or not) — only for what the MCP
	 *  server cannot do. */
	private async rest(method: string, p: string, body?: unknown, extra: Record<string, string> = {}): Promise<JiraResult<unknown>> {
		try {
			const headers: Record<string, string> = { authorization: basicAuth(this.creds), accept: "application/json", ...extra };
			let payload: string | undefined;
			if (body !== undefined && typeof body === "string") payload = body;
			else if (body !== undefined) {
				headers["content-type"] = "application/json";
				payload = JSON.stringify(body);
			}
			let res = await this.fetchFn(`${await this.restBase()}${p}`, { method, headers, body: payload });
			if ((res.status === 401 || res.status === 403 || res.status === 404) && !this.gateway) {
				// a scoped API token answers only through api.atlassian.com/ex/jira/<cloudId>
				const id = await this.cloudId();
				if (/^[0-9a-f-]{36}$/.test(id)) {
					this.gateway = `https://api.atlassian.com/ex/jira/${id}/rest/api/3`;
					res = await this.fetchFn(`${this.gateway}${p}`, { method, headers, body: payload });
				}
			}
			const text = await res.text();
			if (!res.ok) return { ok: false, error: `Jira REST ${method} ${p}: HTTP ${res.status} ${text.slice(0, 300)}` };
			return { ok: true, value: text ? JSON.parse(text) : undefined, via: "rest" };
		} catch (e) {
			return { ok: false, error: (e as Error).message };
		}
	}

	async me(): Promise<JiraResult<JiraUser>> {
		const r = await this.call("me", {});
		if (!r.ok) return r;
		const v = rec(r.value);
		const accountId = str(v.accountId ?? v.account_id ?? v.id);
		if (!accountId) return { ok: false, error: `could not read the account id from ${JSON.stringify(r.value).slice(0, 200)}` };
		return { ok: true, value: { accountId, displayName: str(v.displayName ?? v.name ?? v.email) || accountId } };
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

	/** The statuses of each issue type's workflow in a project. MCP `listJiraStatuses` when it answers per issue
	 *  type, else REST `/project/{key}/statuses` (the one call grouped by issue type). */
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
		if (m.ok && grouped(m.value)) return { ok: true, value: grouped(m.value)!, via: "mcp" };
		const r = await this.rest("GET", `/project/${encodeURIComponent(project)}/statuses`);
		if (r.ok && grouped(r.value)) return { ok: true, value: grouped(r.value)!, via: "rest" };
		return { ok: false, error: !m.ok ? m.error : !r.ok ? r.error : "no per-issue-type statuses in the answer" };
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

	async comments(key: string): Promise<JiraResult<JiraComment[]>> {
		const toC = (c: Record<string, unknown>): JiraComment => {
			const a = rec(c.author);
			return { id: str(c.id), authorId: str(a.accountId), authorName: str(a.displayName), body: adfText(c.body ?? c.renderedBody).trim(), created: str(c.created), updated: str(c.updated) || undefined };
		};
		// "full": the default compact view leaves out the author's accountId, which decides who answered (its page caps at 20)
		const m = await this.call("comments", { issue: key, max: 20, order: "-created", view: "full" });
		if (m.ok) return { ok: true, value: arr(m.value).map(rec).map(toC).filter((c) => c.id), via: "mcp" };
		const r = await this.rest("GET", `/issue/${encodeURIComponent(key)}/comment?orderBy=-created&maxResults=100`);
		if (r.ok) return { ok: true, value: arr(r.value).map(rec).map(toC).filter((c) => c.id), via: "rest" };
		return m;
	}

	/** Post a comment (markdown); returns its id. */
	async comment(key: string, markdown: string): Promise<JiraResult<string>> {
		const t = await this.tool("comment").catch(() => undefined);
		const takesFormat = !!t && Object.keys(t.inputSchema?.properties ?? {}).some((p) => ARGS.format.includes(p));
		const m = await this.call("comment", { issue: key, body: markdown, ...(takesFormat ? { format: "markdown" } : {}) });
		if (m.ok) {
			const v = rec(m.value);
			return { ok: true, value: str(v.commentId ?? v.id ?? rec(v.comment).id), via: "mcp" };
		}
		const r = await this.rest("POST", `/issue/${encodeURIComponent(key)}/comment`, { body: toAdf(markdown) });
		if (r.ok) return { ok: true, value: str(rec(r.value).id), via: "rest" };
		return m;
	}

	/** v2's two-phase upload: phase 1 (filePath) mints a short-lived Atlassian Media upload — a curl command we
	 *  read but never run; we send the bytes ourselves; phase 2 (fileId) attaches the file to the issue. */
	private async uploadTwoPhase(key: string, file: string, data: Buffer): Promise<JiraResult<string>> {
		const p1 = await this.call("upload", { issue: key, filePath: path.resolve(file) });
		if (!p1.ok) return p1;
		const v = rec(p1.value);
		const req = parseUploadCommand(str(v.uploadCommand));
		if (!req) return { ok: false, error: "the upload step returned no Atlassian Media request dev-flow can send" };
		try {
			const res = await this.fetchFn(req.url, { method: "POST", headers: { ...req.headers, "content-type": mimeOf(file) }, body: data as unknown as string });
			const text = await res.text();
			if (!res.ok) return { ok: false, error: `Atlassian Media upload: HTTP ${res.status} ${text.slice(0, 200)}` };
			const j = rec(JSON.parse(text)); // rec() already unwraps { data: … }
			const fileId = str(j.id ?? rec(j.data).id);
			if (!fileId) return { ok: false, error: `Atlassian Media upload: no file id in ${text.slice(0, 200)}` };
			const p2 = await this.call("upload", { issue: key, fileId });
			return p2.ok ? { ok: true, value: path.basename(file), via: "mcp" } : p2;
		} catch (e) {
			return { ok: false, error: `Atlassian Media upload: ${(e as Error).message}` };
		}
	}

	/** Attach a local file: MCP (content, or the two-phase media upload), else REST multipart. */
	async upload(key: string, file: string): Promise<JiraResult<string>> {
		const data = readFileSync(file);
		const name = path.basename(file);
		const t = await this.tool("upload").catch(() => undefined);
		const props = Object.keys(t?.inputSchema?.properties ?? {});
		let mcpError: string | undefined;
		if (t && props.includes("filePath") && props.includes("fileId")) {
			const r = await this.uploadTwoPhase(key, file, data);
			if (r.ok) return r;
			mcpError = r.error;
		}
		if (t && props.some((p) => ARGS.file.includes(p))) {
			const m = await this.call("upload", { issue: key, file: data.toString("base64"), filename: name, mime: mimeOf(file) });
			if (m.ok) return { ok: true, value: name, via: "mcp" };
		}
		const boundary = `----devflow${Date.now().toString(16)}`;
		const head = `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${name.replace(/"/g, "")}"\r\nContent-Type: ${mimeOf(file)}\r\n\r\n`;
		const body = Buffer.concat([Buffer.from(head), data, Buffer.from(`\r\n--${boundary}--\r\n`)]);
		try {
			const send = async (base: string) =>
				this.fetchFn(`${base}/issue/${encodeURIComponent(key)}/attachments`, {
					method: "POST",
					headers: { authorization: basicAuth(this.creds), "x-atlassian-token": "no-check", "content-type": `multipart/form-data; boundary=${boundary}`, accept: "application/json" },
					// SAFETY: fetch accepts a Buffer body; FetchLike types it as string for the JSON paths
					body: body as unknown as string,
				});
			let res = await send(await this.restBase());
			if ((res.status === 401 || res.status === 403 || res.status === 404) && !this.gateway) {
				const id = await this.cloudId();
				if (/^[0-9a-f-]{36}$/.test(id)) {
					this.gateway = `https://api.atlassian.com/ex/jira/${id}/rest/api/3`;
					res = await send(this.gateway);
				}
			}
			if (!res.ok) {
				const why = res.status === 401 || res.status === 403 || res.status === 404 ? "Jira's REST API did not accept the token either" : (await res.text()).slice(0, 200);
				return { ok: false, error: `attach ${name}: ${mcpError ? `${mcpError}; REST fallback: ` : ""}HTTP ${res.status} — ${why}` };
			}
			return { ok: true, value: name, via: "rest" };
		} catch (e) {
			return { ok: false, error: `attach ${name}: ${(e as Error).message}` };
		}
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
		const keyOf = (v: unknown) => str(rec(v).key ?? rec(rec(v).issue).key);
		if (m.ok && keyOf(m.value)) return { ok: true, value: keyOf(m.value), via: "mcp" };
		const r = await this.rest("POST", "/issue", { fields: { project: { key: project }, issuetype: { name: type }, summary, ...(description ? { description: toAdf(description) } : {}) } });
		if (r.ok && keyOf(r.value)) return { ok: true, value: keyOf(r.value), via: "rest" };
		return m.ok ? { ok: false, error: `created, but no key in the answer: ${JSON.stringify(m.value).slice(0, 200)}` } : m;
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
