/**
 * Jira credentials — a Cloud API token for the Atlassian Rovo MCP server. A scoped token (the kind the MCP
 * server needs) is sent as `Authorization: Bearer <token>`; Basic `email:token` is the fallback for a plain
 * token. The scheme that worked is stored as `auth` next to the token, so later sessions skip the probe.
 * Jira's REST API always takes Basic `email:token`. They live outside the repo: `~/.pi/agent/dev-flow/jira.json` (mode 0600), written by
 * `/flow jira login`; `JIRA_EMAIL` / `JIRA_API_TOKEN` (and optionally `JIRA_SITE`) override the file.
 * Never printed, never written to project.md or to a comment.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

/** How the token goes to the MCP server: `Bearer <token>` or Basic `email:token`. */
export type JiraAuth = "bearer" | "basic";
export const isJiraAuth = (v: unknown): v is JiraAuth => v === "bearer" || v === "basic";

export interface JiraCreds {
	site: string; // acme.atlassian.net
	email: string;
	token: string;
	source: "env" | "file";
	/** the MCP auth scheme known to work; unset → probed (Bearer first) */
	auth?: JiraAuth;
}

export const credsPath = (home = os.homedir()) => path.join(process.env.PI_CODING_AGENT_DIR ?? path.join(home, ".pi", "agent"), "dev-flow", "jira.json");

/** `https://acme.atlassian.net/…` or `acme.atlassian.net` → `acme.atlassian.net`. */
export const normSite = (s: string) =>
	s
		.trim()
		.replace(/^https?:\/\//, "")
		.replace(/\/.*$/, "")
		.toLowerCase();

type Store = { sites?: Record<string, { email: string; token: string; auth?: JiraAuth }> };

function readStore(file: string): Store {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as Store;
	} catch {
		return {};
	}
}

/** Credentials for `site` (or for the only/first stored site when none is named), or null. */
export function loadCreds(site?: string, env: NodeJS.ProcessEnv = process.env, file = credsPath()): JiraCreds | null {
	const want = site ? normSite(site) : env.JIRA_SITE ? normSite(env.JIRA_SITE) : undefined;
	if (env.JIRA_EMAIL && env.JIRA_API_TOKEN && (want || env.JIRA_SITE))
		return { site: want ?? normSite(env.JIRA_SITE!), email: env.JIRA_EMAIL, token: env.JIRA_API_TOKEN, source: "env", ...(isJiraAuth(env.JIRA_AUTH) ? { auth: env.JIRA_AUTH } : {}) };
	const sites = readStore(file).sites ?? {};
	const key = want ?? Object.keys(sites)[0];
	const hit = key ? sites[key] : undefined;
	return hit && key ? { site: key, email: hit.email, token: hit.token, source: "file", ...(isJiraAuth(hit.auth) ? { auth: hit.auth } : {}) } : null;
}

export function saveCreds(site: string, email: string, token: string, file = credsPath(), auth?: JiraAuth): void {
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const store = existsSync(file) ? readStore(file) : {};
	store.sites = { ...(store.sites ?? {}), [normSite(site)]: { email: email.trim(), token: token.trim(), ...(auth ? { auth } : {}) } };
	writeFileSync(file, `${JSON.stringify(store, null, "\t")}\n`, { mode: 0o600 });
	chmodSync(file, 0o600);
}

/** Remember the MCP auth scheme that worked for a stored login (no-op when the site or token changed). */
export function saveAuth(creds: Pick<JiraCreds, "site" | "token">, auth: JiraAuth, file = credsPath()): void {
	if (!existsSync(file)) return;
	const store = readStore(file);
	const hit = store.sites?.[creds.site];
	if (!hit || hit.token !== creds.token || hit.auth === auth) return;
	hit.auth = auth;
	writeFileSync(file, `${JSON.stringify(store, null, "\t")}\n`, { mode: 0o600 });
	chmodSync(file, 0o600);
}

export const basicAuth = (c: Pick<JiraCreds, "email" | "token">) => `Basic ${Buffer.from(`${c.email}:${c.token}`).toString("base64")}`;

/** The MCP server's Authorization header for `scheme` (default: the stored one, else Bearer). */
export const mcpAuth = (c: Pick<JiraCreds, "email" | "token" | "auth">, scheme: JiraAuth = c.auth ?? "bearer") => (scheme === "bearer" ? `Bearer ${c.token}` : basicAuth(c));
