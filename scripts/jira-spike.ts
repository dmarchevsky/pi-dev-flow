/**
 * Dev-only probe of the Atlassian Rovo MCP server with your stored credentials (`/flow jira login`, or
 * JIRA_SITE + JIRA_EMAIL + JIRA_API_TOKEN). Writes the server's tool list (names + input schemas, no data)
 * to test/fixtures/atlassian-tools.json and prints a short summary. Never prints the token.
 *
 *   node scripts/jira-spike.ts [site] [PROJECTKEY]
 */
import { writeFileSync } from "node:fs";
import { basicAuth, loadCreds } from "../src/jira/creds.ts";
import { McpClient, resultText, resultValue } from "../src/jira/mcp.ts";

const [site, project] = process.argv.slice(2);
const creds = loadCreds(site);
if (!creds) {
	console.error("no Jira credentials: run /flow jira login, or set JIRA_SITE, JIRA_EMAIL and JIRA_API_TOKEN");
	process.exit(2);
}
const url = process.env.JIRA_MCP_URL ?? "https://mcp.atlassian.com/v2/mcp?tools=all";
const mcp = new McpClient(url, { authorization: basicAuth(creds) });
const tools = await mcp.listTools();
writeFileSync(new URL("../test/fixtures/atlassian-tools.json", import.meta.url), `${JSON.stringify(tools, null, "\t")}\n`);
console.log(`${tools.length} tools from ${url} (as ${creds.email} on ${creds.site})`);
for (const t of tools.filter((t) => /jira|atlassian|resource|user/i.test(t.name)))
	console.log(`- ${t.name}(${Object.keys(t.inputSchema?.properties ?? {}).join(", ")})${t.inputSchema?.required?.length ? ` required: ${t.inputSchema.required.join(", ")}` : ""}`);

const call = async (name: string, args: Record<string, unknown>) => {
	if (!tools.some((t) => t.name === name)) return console.log(`\n# ${name}: not offered`);
	try {
		const r = await mcp.callTool(name, args);
		const v = resultValue(r);
		console.log(`\n# ${name}${r.isError ? " (error)" : ""}\n${(typeof v === "string" ? v : JSON.stringify(v, null, 1)).slice(0, 1500) || resultText(r)}`);
		return v;
	} catch (e) {
		console.log(`\n# ${name}: ${(e as Error).message}`);
	}
};
await call("getAccessibleAtlassianResources", {});
const me = await call("getJiraCurrentUser", {});
void me;
if (project) {
	await call("listJiraProjectIssueTypesMetadata", { projectIdOrKey: project });
	await call("listJiraStatuses", { projectIdOrKey: project });
}
