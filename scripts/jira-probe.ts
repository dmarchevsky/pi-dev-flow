/** Dev-only: print raw responses of the read tools for a project (no writes). node scripts/jira-probe.ts [PROJECT] [ISSUE] */
import { basicAuth, loadCreds } from "../src/jira/creds.ts";
import { McpClient, resultText } from "../src/jira/mcp.ts";
const [project, issue] = process.argv.slice(2);
const creds = loadCreds()!;
const mcp = new McpClient("https://mcp.atlassian.com/v2/mcp?tools=all", { authorization: basicAuth(creds) });
const cloudId = creds.site;
const call = async (name: string, args: Record<string, unknown>, n = 1200) => {
	const r = await mcp.callTool(name, { cloudId, ...args });
	console.log(`\n# ${name}${r.isError ? " (error)" : ""} ${r.structuredContent ? "[structured]" : ""}\n${(r.structuredContent ? JSON.stringify(r.structuredContent) : resultText(r)).slice(0, n)}`);
};
await call("getJiraCurrentUser", {});
await call("listJiraProjects", { maxResults: 20 });
if (project) {
	await call("listJiraProjectIssueTypesMetadata", { projectIdOrKey: project });
	await call("listJiraStatuses", { mode: "project", projectKey: project }, 2500);
	await call("searchJiraIssuesUsingJql", { jql: `project = ${project} ORDER BY created DESC`, maxResults: 3, fields: ["summary", "status", "issuetype"] }, 1500);
}
if (issue) {
	await call("getJiraIssue", { issueIdOrKey: issue }, 3000);
	await call("getJiraIssue", { issueIdOrKey: issue, fields: ["summary", "description", "status", "issuetype"], fieldsByKeys: true }, 3000);
	await call("listJiraIssueComments", { issueIdOrKey: issue, maxResults: 5, orderBy: "-created" }, 1500);
	await call("listJiraIssueTransitions", { issueIdOrKey: issue }, 1500);
}
