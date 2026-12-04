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
	/** a failure worth retrying: "network" / "timeout" (no answer), or "http" with a 429/5xx status */
	readonly kind: "http" | "network" | "timeout" | "protocol";
	readonly retryAfterMs?: number;
	constructor(message: string, status?: number, kind: McpError["kind"] = status ? "http" : "protocol", retryAfterMs?: number) {
		super(message);
		this.status = status;
		this.kind = kind;
		this.retryAfterMs = retryAfterMs;
	}
}

/** Whether a failed request may be sent again. A read may always be retried on a transient failure. A write
 *  (a comment, an issue, a transition) only when the server said it did not run it — 429 or 503 — so a lost
 *  answer never posts the same comment twice. */
export function retryable(e: unknown, idempotent: boolean): boolean {
	if (!(e instanceof McpError)) return false;
	if (e.kind === "http") return e.status === 429 || e.status === 503 || (idempotent && (e.status === 502 || e.status === 504));
	return idempotent && (e.kind === "network" || e.kind === "timeout");
}

export interface McpOptions {
	timeoutMs?: number;
	/** waits before each retry; its length is the number of retries */
	retryDelaysMs?: number[];
	sleep?: (ms: number) => Promise<void>;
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
	private readonly retryDelaysMs: number[];
	private readonly sleep: (ms: number) => Promise<void>;

	constructor(url: string, headers: Record<string, string>, fetchFn: FetchLike = globalThis.fetch as unknown as FetchLike, opts: McpOptions = {}) {
		this.url = url;
		this.headers = headers;
		this.fetchFn = fetchFn;
		this.timeoutMs = opts.timeoutMs ?? 30_000;
		this.retryDelaysMs = opts.retryDelaysMs ?? [1000, 2000, 4000];
		this.sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
	}

	/** One POST, retried with backoff on a transient failure (see `retryable`). */
	private async post(body: unknown, id: number | undefined, idempotent: boolean): Promise<unknown> {
		for (let attempt = 0; ; attempt++) {
			try {
				return await this.postOnce(body, id);
			} catch (e) {
				if (attempt >= this.retryDelaysMs.length || !retryable(e, idempotent)) throw e;
				const wait = (e as McpError).retryAfterMs ?? this.retryDelaysMs[attempt];
				await this.sleep(Math.min(wait, 30_000));
			}
		}
	}

	private async postOnce(body: unknown, id?: number): Promise<unknown> {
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
			throw ctl.signal.aborted ? new McpError(`timed out after ${this.timeoutMs / 1000}s`, undefined, "timeout") : new McpError(`request failed: ${(e as Error).message}`, undefined, "network");
		} finally {
			clearTimeout(timer);
		}
		const sid = res.headers.get("mcp-session-id");
		if (sid) this.sessionId = sid;
		const text = await res.text();
		if (!res.ok) {
			const hint =
				res.status === 401
					? " — the Atlassian MCP server refused the token (revoked, expired, or not a scoped API token); the operator re-runs /flow jira login"
					: res.status === 403
						? " — the token may not use the Atlassian MCP server (an org admin enables API-token auth in Atlassian Administration → Rovo MCP server)"
						: "";
			const ra = Number(res.headers.get("retry-after"));
			throw new McpError(`HTTP ${res.status}${hint}${text ? `: ${text.slice(0, 300)}` : ""}`, res.status, "http", Number.isFinite(ra) && ra > 0 ? ra * 1000 : undefined);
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

	private async request(method: string, params: unknown, idempotent: boolean): Promise<unknown> {
		const id = this.nextId++;
		return this.post({ jsonrpc: "2.0", id, method, ...(params === undefined ? {} : { params }) }, id, idempotent);
	}

	/** Handshake once; a failed handshake is retried by the next call. */
	init(): Promise<void> {
		this.ready ??= (async () => {
			await this.request("initialize", { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "pi-dev-flow", version: "1" } }, true);
			await this.post({ jsonrpc: "2.0", method: "notifications/initialized" }, undefined, true);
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
			const r = (await this.request("tools/list", cursor ? { cursor } : {}, true)) as { tools?: McpTool[]; nextCursor?: string };
			out.push(...(r.tools ?? []));
			cursor = r.nextCursor;
		} while (cursor);
		this.toolsCache = out;
		return out;
	}

	/** Call a tool. `idempotent` (a read) lets a lost answer be retried; a write is retried only when the
	 *  server said it did not run it. */
	async callTool(name: string, args: Record<string, unknown>, opts: { idempotent?: boolean } = {}): Promise<McpCallResult> {
		const idem = opts.idempotent ?? false;
		await this.init();
		try {
			return (await this.request("tools/call", { name, arguments: args }, idem)) as McpCallResult;
		} catch (e) {
			// an expired server session: start over once (the call never reached a live session, so it did not run)
			if (e instanceof McpError && e.status === 404 && this.sessionId) {
				this.ready = undefined;
				this.sessionId = undefined;
				await this.init();
				return (await this.request("tools/call", { name, arguments: args }, idem)) as McpCallResult;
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
