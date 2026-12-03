/** Dev-only: is the stored token valid for Jira REST (site URL, and the api.atlassian.com gateway a scoped token needs)? */
import { basicAuth, loadCreds } from "../src/jira/creds.ts";
const c = loadCreds()!;
const cloudId = process.argv[2];
for (const base of [`https://${c.site}/rest/api/3`, ...(cloudId ? [`https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3`] : [])]) {
	const r = await fetch(`${base}/myself`, { headers: { authorization: basicAuth(c), accept: "application/json" } });
	const b = (await r.json().catch(() => null)) as { displayName?: string } | null;
	console.log(base.replace(/\/rest.*/, ""), "→", r.status, b?.displayName ?? JSON.stringify(b).slice(0, 160));
}
