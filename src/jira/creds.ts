/**
 * Jira credentials — a scoped Atlassian Cloud API token (`read:jira:agent-interface`,
 * `write:jira:agent-interface`) for the Atlassian Rovo MCP server, sent as `Authorization: Bearer <token>`.
 * That is dev-flow's only path to Jira: no REST, no Basic auth, so no email.
 *
 * They live outside the repo: `~/.pi/agent/dev-flow/jira.json` (mode 0600), written by `/flow jira login`;
 * `JIRA_API_TOKEN` (with `JIRA_SITE`) overrides the file. Never printed, never written to project.md or to a
 * comment. Older files carry `email` / `auth` next to the token: they still load, and those fields are ignored.
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

export interface JiraCreds {
	site: string; // acme.atlassian.net
	token: string;
	source: "env" | "file";
}

export const credsPath = (home = os.homedir()) => path.join(process.env.PI_CODING_AGENT_DIR ?? path.join(home, ".pi", "agent"), "dev-flow", "jira.json");

/** `https://acme.atlassian.net/…` or `acme.atlassian.net` → `acme.atlassian.net`. */
export const normSite = (s: string) =>
	s
		.trim()
		.replace(/^https?:\/\//, "")
		.replace(/\/.*$/, "")
		.toLowerCase();

type Store = { sites?: Record<string, { token: string; [legacy: string]: unknown }> };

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
	if (env.JIRA_API_TOKEN && (want || env.JIRA_SITE)) return { site: want ?? normSite(env.JIRA_SITE!), token: env.JIRA_API_TOKEN.trim(), source: "env" };
	const sites = readStore(file).sites ?? {};
	const key = want ?? Object.keys(sites)[0];
	const hit = key ? sites[key] : undefined;
	return hit?.token && key ? { site: key, token: hit.token, source: "file" } : null;
}

export function saveCreds(site: string, token: string, file = credsPath()): void {
	mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
	const store = existsSync(file) ? readStore(file) : {};
	store.sites = { ...(store.sites ?? {}), [normSite(site)]: { token: token.trim() } };
	writeFileSync(file, `${JSON.stringify(store, null, "\t")}\n`, { mode: 0o600 });
	chmodSync(file, 0o600);
}

/** The MCP server's Authorization header. */
export const bearer = (c: Pick<JiraCreds, "token">) => `Bearer ${c.token}`;
