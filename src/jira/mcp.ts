/**
 * Minimal MCP client over Streamable HTTP — just enough to call the official Atlassian Rovo MCP server
 * (https://mcp.atlassian.com/v2/mcp) from extension code, outside any model turn. pi's extension API can
 * register an MCP server for the agent but offers no way for an extension to call one of its tools, and the
 * Jira watch must poll without spending model turns — hence this ~150-line client instead of a dependency.
 *
 * Speaks JSON-RPC 2.0: `initialize` → `notifications/initialized` → `tools/list` / `tools/call`. A response
 * may come back as `application/json` or as a `text/event-stream` carrying the JSON-RPC message(s); both are
 * read. The server's `Mcp-Session-Id` is echoed on every later request.
 *
 * Pure of pi imports; `fetch` is injectable for tests.
 */

export type FetchLike = (url: string, init: { method: string; headers: Record<string, string>; body?: string; signal?: AbortSignal }) => Promise<{
	ok: boolean;
	status: number;
	headers: { get(name: string): string | null };
	text(): Promise<string>;
}>;

export interface McpTool {
	name: string;
	description?: string;
	inputSchema?: { properties?: Record<string, unknown>; required?: string[] };
}

export interface McpCallResult {
	content?: { type: string; text?: string; [k: string]: unknown }[];
	structuredContent?: unknown;
	isError?: boolean;
}

export class McpError extends Error {
	readonly status?: number;
	constructor(message: string, status?: number) {
		super(message);
		this.status = status;
	}
}

const PROTOCOL = "2025-06-18";

/** The JSON-RPC message answering `id` in an SSE body (`data:` lines, events split by a blank line). */
export function parseSse(body: string, id: number): unknown {
	for (const event of body.split(/\r?\n\r?\n/)) {
		const data = event
			.split(/\r?\n/)
			.filter((l) => l.startsWith("data:"))
			.map((l) => l.slice(5).replace(/^ /, ""))
			.join("\n");
		if (!data) continue;
		try {
			const msg = JSON.parse(data) as { id?: number };
			if (msg && msg.id === id) return msg;
		} catch {
			/* not JSON — keep looking */
		}
	}
	return undefined;
}

export class McpClient {
	private sessionId: string | undefined;
	private nextId = 1;
	private ready: Promise<void> | undefined;
	private toolsCache: McpTool[] | undefined;

	readonly url: string;
	private readonly headers: Record<string, string>;
	private readonly fetchFn: FetchLike;
	private readonly timeoutMs: number;

	constructor(url: string, headers: Record<string, string>, fetchFn: FetchLike = globalThis.fetch as unknown as FetchLike, timeoutMs = 30_000) {
		this.url = url;
		this.headers = headers;
		this.fetchFn = fetchFn;
		this.timeoutMs = timeoutMs;
	}

	private async post(body: unknown, id?: number): Promise<unknown> {
		const headers: Record<string, string> = {
			...this.headers,
			"content-type": "application/json",
			accept: "application/json, text/event-stream",
			"mcp-protocol-version": PROTOCOL,
		};
		if (this.sessionId) headers["mcp-session-id"] = this.sessionId;
		const ctl = new AbortController();
		const timer = setTimeout(() => ctl.abort(), this.timeoutMs);
		let res: Awaited<ReturnType<FetchLike>>;
		try {
			res = await this.fetchFn(this.url, { method: "POST", headers, body: JSON.stringify(body), signal: ctl.signal });
		} catch (e) {
			throw new McpError(ctl.signal.aborted ? `timed out after ${this.timeoutMs / 1000}s` : `request failed: ${(e as Error).message}`);
		} finally {
			clearTimeout(timer);
		}
		const sid = res.headers.get("mcp-session-id");
		if (sid) this.sessionId = sid;
		const text = await res.text();
		if (!res.ok) {
			const hint = res.status === 401 || res.status === 403 ? " — check the email and API token, and that an org admin enabled API-token auth for the Atlassian MCP server" : "";
			throw new McpError(`HTTP ${res.status}${hint}${text ? `: ${text.slice(0, 300)}` : ""}`, res.status);
		}
		if (id === undefined) return undefined; // a notification: 202, no body
		const type = res.headers.get("content-type") ?? "";
		const msg = (type.includes("text/event-stream") ? parseSse(text, id) : text ? JSON.parse(text) : undefined) as
			| { result?: unknown; error?: { code: number; message: string } }
			| undefined;
		if (!msg) throw new McpError("empty response");
		if (msg.error) throw new McpError(`MCP error ${msg.error.code}: ${msg.error.message}`);
		return msg.result;
	}

	private async request(method: string, params?: unknown): Promise<unknown> {
		const id = this.nextId++;
		return this.post({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }, id);
	}

	/** Handshake once; a failed handshake is retried by the next call. */
	init(): Promise<void> {
		this.ready ??= (async () => {
			await this.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "pi-dev-flow", version: "1" } });
			await this.post({ jsonrpc: "2.0", method: "notifications/initialized" });
		})().catch((e) => {
			this.ready = undefined;
			this.sessionId = undefined;
			throw e;
		});
		return this.ready;
	}

	async listTools(): Promise<McpTool[]> {
		if (this.toolsCache) return this.toolsCache;
		await this.init();
		const out: McpTool[] = [];
		let cursor: string | undefined;
		do {
			const r = (await this.request("tools/list", cursor ? { cursor } : {})) as { tools?: McpTool[]; nextCursor?: string };
			out.push(...(r.tools ?? []));
			cursor = r.nextCursor;
		} while (cursor);
		this.toolsCache = out;
		return out;
	}

	async callTool(name: string, args: Record<string, unknown>): Promise<McpCallResult> {
		await this.init();
		try {
			return (await this.request("tools/call", { name, arguments: args })) as McpCallResult;
		} catch (e) {
			// an expired server session: start over once
			if (e instanceof McpError && e.status === 404 && this.sessionId) {
				this.ready = undefined;
				this.sessionId = undefined;
				await this.init();
				return (await this.request("tools/call", { name, arguments: args })) as McpCallResult;
			}
			throw e;
		}
	}
}

/** A tool result's payload: structuredContent, else the text blocks parsed as JSON, else the joined text. */
export function resultValue(r: McpCallResult): unknown {
	if (r.structuredContent !== undefined) return r.structuredContent;
	const text = (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** The text of a tool result (error messages included). */
export const resultText = (r: McpCallResult) => (r.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n");
