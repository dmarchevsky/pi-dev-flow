/** dev-flow runtime — the opt-in Jira sync (project.md ` ```flow-jira `): `flow jira …` gates, `flow start --jira=KEY`,
 *  status moves on stage changes, the closing-message mirror and the reply check the watch runs.
 *
 *  Nothing here runs for a project without a flow-jira block, and nothing here fails a gate: a Jira error is a
 *  note in the gate's output. The watch timers and the pi-web liveness lease live in extensions/dev-flow.ts. */
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync, copyFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Config, type FlowState, type JiraConfig, type JiraLink, type JiraStage, needsOperator, sq, parseRowIds, roadmapBriefFor, roadmapItemAt, roadmapItemTitle, roadmapJiraKey, roadmapStampJira } from "../core.ts";
import { parseProjectMd } from "../projectmd.ts";
import { JIRA_STAGES, setJiraBlock, statusForStage, suggestMapping, renderJiraBlock, DEFAULT_WATCH, DEFAULT_WATCH_CAP } from "../jira/config.ts";
import { type JiraCreds, credsPath, loadCreds, normSite } from "../jira/creds.ts";
import { JiraClient } from "../jira/client.ts";
import type { FetchLike } from "../jira/mcp.ts";
import { type Relay, answeringStatus, classifyActivity, formatComment, issueBrief, shouldMirror, slugFromIssue } from "../jira/sync.ts";
import { AGENT_MARK } from "../present.ts";
import { dfDir, featDir, flagValue, now, readRoadmap, readState, roadmapFile, sh, tail, unfinishedStates, worktreeAbs, writeState } from "./base.ts";
import type { RunResult } from "./checks.ts";
import { renderPlanPdf } from "./planpdf.ts";

/** Test seams: a fake Atlassian server (fetch), the credentials file, the clock. */
export const jiraSeams: { fetch?: FetchLike; credsFile?: string; env?: NodeJS.ProcessEnv } = {};

const clients = new Map<string, JiraClient>();

/** A client for the configured site, or why there is none. One per site and token, so the MCP session is reused. */
export function jiraClient(cfg: Pick<JiraConfig, "site" | "cloudId">): { client: JiraClient } | { error: string } {
	const creds = loadCreds(cfg.site, jiraSeams.env ?? process.env, jiraSeams.credsFile ?? credsPath());
	if (!creds) return { error: noCreds(cfg.site) };
	return { client: clientFor(creds, cfg.cloudId) };
}

function clientFor(creds: JiraCreds, cloudId?: string): JiraClient {
	const id = `${creds.site}\0${createHash("sha1").update(creds.token).digest("hex")}\0${cloudId ?? ""}\0${jiraSeams.fetch ? "seam" : ""}`;
	let c = clients.get(id);
	if (!c) {
		c = new JiraClient(creds, { cloudId, fetch: jiraSeams.fetch });
		clients.set(id, c);
	}
	return c;
}

/** Forget cached clients (tests; a new login). */
export const resetJiraClients = () => clients.clear();

const noCreds = (site?: string) =>
	`no Jira credentials${site ? ` for ${site}` : ""} — the operator runs /flow jira login${site ? ` ${site}` : ""} (a scoped Atlassian Cloud API token; stored in ~/.pi/agent/dev-flow/jira.json, mode 0600), or sets JIRA_SITE and JIRA_API_TOKEN. The token never goes through the chat.`;

const sha1 = (b: string | Buffer) => createHash("sha1").update(b).digest("hex");

// ---------------------------------------------------------------- flow jira init

const DEFAULT_SKIP_TYPES = /^(sub-?task|epic)$/i;

/** `flow jira init [--site=] [--project=KEY] [--types=A,B] [--map=Type.stage=Status[|Status]]… [--mirror=asks|all] [--confirmed]`
 *  — one question at a time: login, project, issue types, then the status mapping preview; --confirmed writes it. */
export async function gateJiraInit(root: string, cfg: Config, rest: string[], flag: (n: string) => boolean): Promise<RunResult> {
	const siteArg = flagValue(rest, "site");
	const creds = loadCreds(siteArg ?? cfg.jira?.site, jiraSeams.env ?? process.env, jiraSeams.credsFile ?? credsPath());
	if (!creds) return { text: needsOperator(noCreds(siteArg ?? cfg.jira?.site), "Jira login?", "ask the operator to run /flow jira login (never ask them to paste the token into the chat); once they say it is done, re-run flow jira init"), isError: true };
	const client = clientFor(creds, cfg.jira?.site === creds.site ? cfg.jira.cloudId : undefined);
	const me = await client.check();
	if (!me.ok) return { text: `Jira check failed on ${creds.site} (${creds.source === "env" ? "JIRA_API_TOKEN" : "stored login"}): ${me.error}`, isError: true };
	const head = `Jira: authenticated as ${me.value.displayName} on ${creds.site} (Atlassian MCP server)`;

	const project = flagValue(rest, "project") ?? cfg.jira?.project;
	if (!project) {
		const ps = await client.projects();
		if (!ps.ok) return { text: `${head}\ncould not list projects: ${ps.error}`, isError: true };
		return { text: needsOperator(`${head}\nWhich Jira project does this repo sync with?\n${ps.value.map((p) => `  ${p.key} — ${p.name}`).join("\n") || "  (no projects visible to this account)"}`, "Jira project?", "ask the operator which project, then re-run flow jira init --project=<KEY>"), isError: true };
	}
	const types = await client.issueTypes(project);
	if (!types.ok) return { text: `${head}\ncould not read the issue types of ${project}: ${types.error}`, isError: true };
	const typeArg = flagValue(rest, "types");
	const chosen = typeArg !== null ? typeArg.split(",").map((t) => t.trim()).filter(Boolean) : (cfg.jira?.project === project ? cfg.jira.issueTypes : []);
	const offered = types.value.filter((t) => !t.subtask);
	if (!chosen.length)
		return {
			text: needsOperator(`${head}, project ${project}\nWhich issue types may a flow start from?\n${offered.map((t) => `  ${t.name}${DEFAULT_SKIP_TYPES.test(t.name) ? "" : "  (suggested)"}`).join("\n")}`, "Issue types?", `ask the operator, then re-run flow jira init --project=${project} --types=<Type,Type>`),
			isError: true,
		};
	const unknown = chosen.filter((t) => !types.value.some((x) => x.name.toLowerCase() === t.toLowerCase()));
	if (unknown.length) return { text: `${project} has no issue type ${unknown.join(", ")} — it has ${offered.map((t) => t.name).join(", ")}`, isError: true };
	const canon = chosen.map((t) => types.value.find((x) => x.name.toLowerCase() === t.toLowerCase())!.name);

	// who answers: dev-flow posts as the token's account, which may be a bot's — then the operator's own
	// comments would read as a teammate's and never answer anything
	const ansArg = flagValue(rest, "answerers");
	const answerers = ansArg !== null ? ansArg.split(",").map((a) => a.trim()).filter(Boolean) : cfg.jira?.project === project ? cfg.jira.answerers : undefined;
	if (answerers?.some((a) => a !== "token" && !/^[\w:-]{6,}$/.test(a))) return { text: `--answerers takes Jira account ids or token, comma-separated — got ${ansArg}`, isError: true };
	if (!answerers?.length) {
		const people = await client.people(project);
		const others = people.ok ? people.value.filter((p) => p.accountId !== me.value.accountId) : [];
		const lines = [`  token — ${me.value.displayName}, the account this token belongs to (pick it when the token is your own)`, ...others.map((p) => `  ${p.accountId} — ${p.displayName}`)];
		return {
			text: needsOperator(
				`${head}, project ${project}\nWhose Jira comments answer dev-flow's questions (and may approve its gates)? dev-flow posts as ${me.value.displayName}; when that is not the account you comment as, name yours.\n${lines.join("\n")}${others.length ? "" : `\n  (no one else found on ${project}'s recent issues${people.ok ? "" : ` — ${people.error}`}; an account id is the last part of your Jira profile URL, …/jira/people/<id>)`}`,
				"Who answers?",
				`ask the operator, then re-run flow jira init --project=${project} --types=${canon.join(",")} --answerers=<id>[,<id>] (or --answerers=token)`,
			),
			isError: true,
		};
	}

	const st = await client.statuses(project);
	if (!st.ok) return { text: `${head}\ncould not read the workflow statuses of ${project}: ${st.error}`, isError: true };
	// mapping: what is configured for this project, else the suggestion; --map overrides one stage of one type
	const status: JiraConfig["status"] = {};
	const notes: string[] = [];
	for (const t of canon) {
		const wf = st.value[t] ?? [];
		const prev = cfg.jira?.project === project ? cfg.jira.status[t] : undefined;
		status[t] = prev ? structuredClone(prev) : suggestMapping(wf);
		const unmapped = wf.filter((s) => !JIRA_STAGES.some((g) => status[t][g]?.includes(s.name))).map((s) => s.name);
		notes.push(`${t} workflow: ${wf.map((s) => s.name).join(" · ") || "(no statuses read)"}${unmapped.length ? `\n  not mapped (moves into them are shown, never read as answers): ${unmapped.join(", ")}` : ""}`);
	}
	for (const a of rest.filter((x) => x.startsWith("--map="))) {
		const m = a.slice(6).match(/^(.+)\.([a-z-]+)=(.*)$/);
		if (!m || !JIRA_STAGES.includes(m[2] as JiraStage)) return { text: `--map=${a.slice(6)}: expected --map=<Type>.<stage>=<Status>[|<Status>] with stage one of ${JIRA_STAGES.join(", ")}`, isError: true };
		const type = canon.find((t) => t.toLowerCase() === m[1].toLowerCase());
		if (!type) return { text: `--map names issue type "${m[1]}", not one of ${canon.join(", ")}`, isError: true };
		const names = m[3].split("|").map((x) => x.trim()).filter(Boolean);
		const known = st.value[type]?.map((s) => s.name) ?? [];
		const bad = names.filter((n) => known.length && !known.some((k) => k.toLowerCase() === n.toLowerCase()));
		if (bad.length) return { text: `--map: ${type}'s workflow has no status ${bad.join(", ")} — it has ${known.join(", ")}`, isError: true };
		if (names.length) status[type][m[2] as JiraStage] = names.map((n) => known.find((k) => k.toLowerCase() === n.toLowerCase()) ?? n);
		else delete status[type][m[2] as JiraStage];
	}
	const mirrorArg = flagValue(rest, "mirror");
	if (mirrorArg !== null && !/^(asks|all)$/.test(mirrorArg)) return { text: "--mirror is asks or all", isError: true };
	const next: JiraConfig = {
		site: creds.site,
		cloudId: await client.cloudId().then((id) => (id && id !== creds.site ? id : undefined)),
		project,
		issueTypes: canon,
		status,
		mirror: (mirrorArg as "asks" | "all" | null) ?? cfg.jira?.mirror ?? "asks",
		watch: cfg.jira?.watch ?? [...DEFAULT_WATCH],
		watchCap: cfg.jira?.watchCap ?? DEFAULT_WATCH_CAP,
		...(cfg.jira?.probe !== undefined ? { probe: cfg.jira.probe } : {}),
		answerers,
	};
	const block = ["```flow-jira", ...renderJiraBlock(next), "```"].join("\n");
	const table = canon.map((t) => `  ${t}: ${JIRA_STAGES.map((g) => `${g} ← ${status[t][g]?.join(" | ") || "—"}`).join("; ")}`).join("\n");
	if (!flag("confirmed"))
		return {
			text: needsOperator(
				`${head}, project ${project}\n${notes.join("\n")}\nProposed mapping (a move into a stage's status answers that stage's question: implement answers Approve?, pre-release Verified?, release Release?, done Finish?; dev-flow moves the issue to the first status listed):\n${table}\n\nproject.md ## global gets:\n${block}`,
				"Mapping OK?",
				`show the operator the mapping; on their word re-run flow jira init --project=${project} --types=${canon.join(",")} --answerers=${answerers.join(",")} [--map=<Type>.<stage>=<Status>…] --confirmed`,
			),
			isError: true,
		};
	const mdFile = path.join(dfDir(root), "project.md");
	const text = setJiraBlock(readFileSync(mdFile, "utf8"), next);
	const parsed = parseProjectMd(text);
	if (parsed.hard.length) return { text: `refusing to write project.md — the result would not parse:\n- ${parsed.hard.join("\n- ")}`, isError: true };
	copyFileSync(mdFile, `${mdFile}.bak`);
	writeFileSync(mdFile, text);
	const dirty = await sh("git status --porcelain", root);
	const onlyPlaybook = dirty.ok && dirty.out.trim().split("\n").every((l) => l.trim().endsWith(" .dev-flow/project.md"));
	const tracked = (await sh("git ls-files --error-unmatch .dev-flow/project.md", root)).ok;
	let note = "flow-jira block written to .dev-flow/project.md ## global (previous copy kept as project.md.bak)";
	if (tracked && onlyPlaybook) {
		const commit = await sh(`git add .dev-flow/project.md && DEV_FLOW_ALLOW_MAIN=1 git commit -q -m ${sq(`playbook: jira sync with ${project}`)}`, root);
		note += commit.ok ? " — committed as a playbook chore" : ` — commit failed (${tail(commit.out)}); commit it yourself`;
	}
	return { text: `${head}, project ${project}\n${table}\n${note}\nJira sync is on: flow start --jira=<KEY> starts a flow from an issue; flow jira link <KEY> links the bound flow.` };
}

// ---------------------------------------------------------------- linking a flow to an issue

/** Validate and fetch an issue for a link. */
async function fetchForLink(cfg: JiraConfig, key: string) {
	const c = jiraClient(cfg);
	if ("error" in c) return { error: c.error };
	const issue = await c.client.issue(key);
	if (!issue.ok) return { error: `could not read ${key}: ${issue.error}` };
	if (!issue.value.key.toUpperCase().startsWith(`${cfg.project.toUpperCase()}-`)) return { error: `${issue.value.key} is not in the configured project ${cfg.project}` };
	if (!cfg.issueTypes.some((t) => t.toLowerCase() === issue.value.type.toLowerCase()))
		return { error: `${issue.value.key} is a ${issue.value.type} — the playbook syncs ${cfg.issueTypes.join(", ")} (flow jira init --types=… adds a type)` };
	const me = await c.client.me();
	return { client: c.client, issue: issue.value, accountId: me.ok ? me.value.accountId : undefined };
}

/** `flow start --jira=KEY` without a slug: the slug the issue gives, or the error. */
export async function slugForIssue(cfg: Config, key: string): Promise<{ slug: string } | { error: string }> {
	if (!cfg.jira) return { error: "--jira needs Jira sync configured — run flow jira init first" };
	const r = await fetchForLink(cfg.jira, key);
	if ("error" in r) return { error: r.error! };
	return { slug: slugFromIssue(r.issue.key, r.issue.summary) };
}

/** Link `slug`'s flow to an issue (start --jira, flow jira link): store the link, seed the plan brief at plan,
 *  post the start comment, move the issue to the stage's status. Returns the lines for the gate output. */
export async function linkFlow(root: string, cfg: Config, slug: string, key: string, opts: { seedPlan: boolean }): Promise<{ lines: string[] } | { error: string }> {
	if (!cfg.jira) return { error: "Jira sync is not configured — run flow jira init first" };
	const r = await fetchForLink(cfg.jira, key);
	if ("error" in r) return { error: r.error! };
	const state = readState(root, slug);
	if (!state) return { error: `no flow ${slug}` };
	const { client, issue } = r;
	const link: JiraLink = { key: issue.key, type: cfg.jira.issueTypes.find((t) => t.toLowerCase() === issue.type.toLowerCase())!, site: cfg.jira.site, accountId: r.accountId, posted: [], seenUntil: now(), lastStatus: issue.status };
	const lines = [`linked to Jira ${issue.key} — ${issue.summary} (${issue.type}, ${issue.status}) ${issue.url}`];
	let seeded = false;
	if (opts.seedPlan && state.stage === "plan") {
		const planMd = path.join(featDir(root, slug), "plan", "plan.md");
		const brief = issueBrief(issue);
		if (!existsSync(planMd)) {
			writeFileSync(planMd, brief);
			seeded = true;
			lines.push("the issue's summary and description seeded plan/plan.md — a draft: plan it out and approve as usual");
		} else if (!readFileSync(planMd, "utf8").includes(issue.url)) {
			writeFileSync(planMd, `${readFileSync(planMd, "utf8").trimEnd()}\n\n${brief.replace(/^# .*\n/, "## Jira issue\n")}`);
			lines.push("the issue's description was appended to plan/plan.md");
		}
	}
	const posted = await client.comment(issue.key, formatComment({ slug, text: `Started dev-flow feature \`${slug}\` for this issue (stage ${state.stage}). Questions for you will be posted here; answer with a comment, or move the issue to the status the question names.` }));
	if (posted.ok && posted.value) link.posted.push(posted.value);
	else if (!posted.ok) lines.push(`${AGENT_MARK}jira: could not post the start comment: ${posted.error}`);
	// read from here on, by Jira's clock: the newest comment's time (ours included), so neither the comments
	// before the link nor a skew between this machine and Jira's servers can mislead the watch
	const existing = await client.comments(issue.key);
	if (existing.ok && existing.value.length) {
		link.seenUntil = existing.value.map((c) => c.created).sort((a, b) => Date.parse(a) - Date.parse(b)).at(-1);
		const ids = existing.value.map((c) => c.id).filter((id) => /^\d+$/.test(id));
		if (ids.length) link.seenCommentId = ids.reduce((a, b) => (Number(b) > Number(a) ? b : a));
	}
	if (seeded) link.seeded = planDigest(path.join(featDir(root, slug), "plan")) ?? undefined;
	writeState(root, { ...state, jira: link });
	const moved = await moveToStage(root, cfg, slug, state.stage);
	if (moved) lines.push(moved);
	// linked after the plan was approved: the issue gets the plan it would have seen at Approve?
	if (state.stage !== "plan") {
		const posted = await postApprovedPlan(root, cfg, slug);
		if (posted) lines.push(posted);
	}
	return { lines };
}

// ---------------------------------------------------------------- outbound: status moves on stage changes

/** Move a linked flow's issue to the status mapped to `stage`; the line for the gate output, or null when there
 *  is nothing to do. Records the new status so the watch does not read dev-flow's own move as the operator's. */
export async function moveToStage(root: string, cfg: Config, slug: string, stage: JiraStage, link?: JiraLink): Promise<string | null> {
	const st = readState(root, slug);
	const l = link ?? st?.jira;
	if (!cfg.jira || !l) return null;
	const target = statusForStage(cfg.jira, l.type, stage);
	if (!target) return null;
	if (l.lastStatus && l.lastStatus.toLowerCase() === target.toLowerCase()) return null;
	const c = jiraClient(cfg.jira);
	if ("error" in c) return `${AGENT_MARK}jira: ${l.key} not moved to "${target}" — ${c.error}`;
	const cur = await c.client.issue(l.key);
	if (cur.ok && cur.value.status.toLowerCase() === target.toLowerCase()) {
		if (st?.jira) writeState(root, { ...st, jira: { ...st.jira, lastStatus: cur.value.status } });
		return null;
	}
	const r = await c.client.moveTo(l.key, target);
	if (!r.ok) return `${AGENT_MARK}jira: ${l.key} not moved to "${target}" (stage ${stage}): ${r.error} — move it by hand if it matters; the flow is unaffected`;
	const fresh = readState(root, slug);
	if (fresh?.jira) writeState(root, { ...fresh, jira: { ...fresh.jira, lastStatus: r.value } });
	return `Jira ${l.key} → ${r.value}`;
}

/** Stage of each linked flow, before a gate runs. */
export function linkedStages(root: string): Map<string, { stage: string; link: JiraLink }> {
	const m = new Map<string, { stage: string; link: JiraLink }>();
	for (const s of unfinishedStates(root)) if (s.jira) m.set(s.slug, { stage: s.stage, link: s.jira });
	return m;
}

/** After a gate: move the issue of every linked flow whose stage changed (finish removes the state: done). */
export async function syncStageMoves(root: string, cfg: Config, before: Map<string, { stage: string; link: JiraLink }>): Promise<string[]> {
	if (!cfg.jira || !before.size) return [];
	const out: string[] = [];
	for (const [slug, b] of before) {
		const st = readState(root, slug);
		const stage: JiraStage | null = !st ? "done" : st.stage !== b.stage ? st.stage : null;
		if (!stage) continue;
		const line = await moveToStage(root, cfg, slug, stage, st?.jira ?? b.link);
		if (line) out.push(line);
		if (st && b.stage === "plan" && stage === "implement") {
			const posted = await postApprovedPlan(root, cfg, slug);
			if (posted) out.push(posted);
		}
		if (!st) {
			const c = jiraClient(cfg.jira);
			if (!("error" in c)) await c.client.comment(b.link.key, formatComment({ slug, text: `dev-flow feature \`${slug}\` finished.` }));
		}
	}
	return out;
}

/** The images plan.md embeds that live under the plan folder — the mockups its PDF prints. */
function embeddedImages(planDir: string, md: string): string[] {
	const out = new Set<string>();
	for (const m of md.matchAll(/!\[[^\]]*\]\(\s*<?([^\s)>]+)>?/g)) {
		if (/^[a-z][\w+.-]*:/i.test(m[1])) continue; // a URL, not a file
		let ref = m[1];
		try {
			ref = decodeURI(ref);
		} catch {
			/* a stray % — take it literally */
		}
		const f = path.resolve(planDir, ref);
		if (f.startsWith(planDir + path.sep) && existsSync(f) && statSync(f).isFile()) out.add(f);
	}
	return [...out].sort();
}

/** A plan iteration's identity: plan.md and every image it embeds — a re-rendered mockup is a new iteration. */
function planDigest(planDir: string): string | null {
	const planMd = path.join(planDir, "plan.md");
	if (!existsSync(planMd)) return null;
	const md = readFileSync(planMd, "utf8");
	const h = createHash("sha1").update(md);
	for (const f of embeddedImages(planDir, md)) h.update(`\0${path.relative(planDir, f)}\0`).update(readFileSync(f));
	return h.digest("hex");
}

/** The plan as it stands, for a comment: a PDF of plan.md with its mockups printed in, one per iteration and
 *  named for it (`DEV-7-plan-v2.pdf`), so every round of the plan discussion on the issue has its own. An
 *  unchanged plan is not attached again: `unchanged` names the PDF that carries it. No chromium (or a failed
 *  print): plan.md and its mockups are attached as files instead, and `pdfError` says why. */
async function attachPlan(client: JiraClient, root: string, st: FlowState, link: JiraLink, hashes: Set<string>): Promise<{ attached: string[]; failed: string[]; plans: { hash: string; name: string }[]; name?: string; unchanged?: boolean; pdfError?: string } | null> {
	const planDir = path.join(featDir(root, st.slug), "plan");
	const digest = planDigest(planDir);
	if (!digest) return null;
	const plans = [...(link.plans ?? [])];
	const prior = plans.find((p) => p.hash === digest);
	if (prior) return { attached: [], failed: [], plans, name: prior.name, unchanged: true };
	const n = plans.length + 1;
	const name = `${link.key}-plan-v${n}.pdf`;
	const title = readFileSync(path.join(planDir, "plan.md"), "utf8").match(/^# (.+)$/m)?.[1]?.trim() ?? st.slug;
	const tmp = mkdtempSync(path.join(os.tmpdir(), "dev-flow-plan-"));
	try {
		const out = path.join(tmp, name);
		const pdf = await renderPlanPdf(planDir, out, { title: `${link.key} plan v${n} — ${title}`, meta: `${link.key} · dev-flow ${st.slug} · plan v${n} · ${now().slice(0, 16).replace("T", " ")} UTC` });
		if (pdf.ok) {
			const r = await client.upload(link.key, out);
			if (!r.ok) return { attached: [], failed: [`${name} (${r.error})`], plans };
			plans.push({ hash: digest, name });
			return { attached: [name], failed: [], plans, name };
		}
		// no PDF: the files themselves, each once
		const attached: string[] = [];
		const failed: string[] = [];
		const mock = path.join(planDir, "mockups");
		const files = [path.join(planDir, "plan.md"), ...(existsSync(mock) ? readdirSync(mock).filter((f) => /\.(png|jpe?g|gif|webp)$/i.test(f)).map((f) => path.join(mock, f)) : [])];
		for (const f of files) {
			const h = sha1(readFileSync(f));
			if (hashes.has(h)) continue;
			const r = await client.upload(link.key, f);
			if (r.ok) {
				attached.push(path.basename(f));
				hashes.add(h);
			} else failed.push(`${path.basename(f)} (${r.error})`);
		}
		return { attached, failed, plans, pdfError: pdf.error };
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

const planNote = (pa: { pdfError?: string } | null) => (pa?.pdfError ? `; no plan PDF — ${pa.pdfError}, so plan.md was attached as is` : "");

/** The approved plan on the issue, however the approval came: the Approve? question is mirrored only when the
 *  agent closes its turn on it in a linked flow, and an approval given in chat — or a link made at approval
 *  time — never reaches that point. Attaches the plan PDF unless this iteration's is already on the issue; the
 *  comment carries the plan itself unless an unchanged copy is already there. Returns a gate-output line. */
export async function postApprovedPlan(root: string, cfg: Config, slug: string): Promise<string | null> {
	const st = readState(root, slug);
	if (!cfg.jira || !st?.jira) return null;
	const planMd = path.join(featDir(root, slug), "plan", "plan.md");
	if (!existsSync(planMd)) return null; // patch/docs: no plan document
	const c = jiraClient(cfg.jira);
	if ("error" in c) return `${AGENT_MARK}jira: the approved plan was not posted to ${st.jira.key} — ${c.error}`;
	const link = st.jira;
	const plan = readFileSync(planMd, "utf8");
	const hashes = new Set(link.attached ?? []);
	const legacy = hashes.has(sha1(plan)); // plan.md itself went up with the question (no chromium then)
	const pa = await attachPlan(c.client, root, st, link, hashes);
	const already = !!pa?.unchanged || legacy;
	const call = st.versionChoice ? ` Release call: ${st.versionChoice}.` : "";
	const mode = st.patch ? " (patch)" : st.docs ? " (docs)" : "";
	const body = already
		? `Plan approved${mode} — the copy posted with the question${pa?.unchanged ? ` (${pa.name})` : ""} is the one approved.${call}`
		: `**Plan approved${mode}** — implementation starts.${call}\n\n${plan.length > 24_000 ? `_(the plan is long — see the attached ${pa?.name ?? "plan.md"})_` : plan.trim()}`;
	const attached = pa?.attached ?? [];
	const failed = pa?.failed ?? [];
	const r = await c.client.comment(link.key, formatComment({ slug, text: body, attachments: attached }));
	const fresh = readState(root, slug) ?? st;
	const next: JiraLink = { ...(fresh.jira ?? link), attached: [...hashes], ...(pa ? { plans: pa.plans } : {}) };
	if (r.ok && r.value) next.posted = [...next.posted, r.value];
	writeState(root, { ...fresh, jira: next });
	if (!r.ok) return `${AGENT_MARK}jira: the approved plan was not posted to ${link.key}: ${r.error}`;
	return `Jira ${link.key}: approved plan posted${attached.length ? ` with ${attached.join(", ")}` : ""}${failed.length ? ` (not attached: ${failed.join("; ")})` : ""}${planNote(pa)}`;
}

// ---------------------------------------------------------------- outbound: the closing-message mirror

const IMG = /(?:^|[\s(`'"[])((?:\.{0,2}\/|\/)?[\w@.\-/]+\.(?:png|jpe?g|gif|webp))(?=$|[\s)`'",\]:;])/gi;

/** Images a mirrored message attaches: every image the message names that exists under the feature folder, its
 *  worktree or the repo — never anything outside the repo. (The plan goes as a PDF: attachPlan.) */
export function attachmentsFor(root: string, state: FlowState, text: string): string[] {
	const fd = featDir(root, state.slug);
	const out = new Set<string>();
	const bases = [fd, state.worktree ? worktreeAbs(root, state) : null, root].filter((b): b is string => !!b && existsSync(b));
	let realRoot = root;
	try {
		realRoot = realpathSync(root);
	} catch {
		/* keep as is */
	}
	for (const m of text.matchAll(IMG)) {
		const ref = m[1];
		for (const b of path.isAbsolute(ref) ? [""] : bases) {
			const abs = path.resolve(b, ref);
			try {
				if (!statSync(abs).isFile()) continue;
				const real = realpathSync(abs);
				if (!real.startsWith(realRoot + path.sep)) continue;
				out.add(abs);
				break;
			} catch {
				/* not here */
			}
		}
	}
	return [...out].slice(0, 10);
}

/** plan.md is still exactly the issue's own brief the link seeded — any edit, a first draft included, gets a PDF. */
function isSeed(root: string, st: FlowState, link: JiraLink): boolean {
	const planDir = path.join(featDir(root, st.slug), "plan");
	if (!existsSync(path.join(planDir, "plan.md"))) return true;
	return !!link.seeded && planDigest(planDir) === link.seeded;
}

/** Mirror the agent's closing message to the linked issue when the playbook's `mirror` says so. Arms the watch
 *  when it asks something. Returns what happened (for a display note), or null when nothing was posted. */
export async function mirrorClosingMessage(root: string, cfg: Config, slug: string, text: string): Promise<{ posted: boolean; watch: boolean; note: string } | null> {
	const st = readState(root, slug);
	if (!cfg.jira || !st?.jira) return null;
	const link = st.jira;
	const asks = shouldMirror("asks", st.pendingAsk, text);
	if (!shouldMirror(cfg.jira.mirror, st.pendingAsk, text)) return null;
	const digest = sha1(`${st.pendingAsk ?? ""}\0${text}`);
	if (link.mirrored === digest) return null;
	const c = jiraClient(cfg.jira);
	if ("error" in c) return { posted: false, watch: false, note: `Jira ${link.key}: not mirrored — ${c.error}` };
	const attached: string[] = [];
	const failed: string[] = [];
	const hashes = new Set(link.attached ?? []);
	// at plan, a message carries the plan as it stands: a new PDF for each new iteration, else a pointer to the
	// one already on the issue when the message is about the plan — never the seed the issue itself gave
	let planLine = "";
	let pa: Awaited<ReturnType<typeof attachPlan>> = null;
	if (st.stage === "plan" && !isSeed(root, st, link)) {
		pa = await attachPlan(c.client, root, st, link, hashes);
		if (pa) {
			attached.push(...pa.attached);
			failed.push(...pa.failed);
			if (pa.name && !pa.unchanged) planLine = `Plan: ${pa.name} (attached; plan.md with its mockups)`;
			else if (pa.name && (st.pendingAsk === "Approve?" || /\bplan\b/i.test(text))) planLine = `Plan: ${pa.name} (unchanged, attached earlier)`;
		}
	}
	for (const f of attachmentsFor(root, st, text)) {
		const h = sha1(readFileSync(f));
		if (hashes.has(h)) continue;
		const r = await c.client.upload(link.key, f);
		if (r.ok) {
			attached.push(path.basename(f));
			hashes.add(h);
		} else failed.push(`${path.basename(f)} (${r.error})`);
	}
	const ask = asks ? (st.pendingAsk ?? "your answer") : undefined;
	const body = formatComment({ slug, ask, text, plan: planLine, attachments: attached.filter((a) => a !== pa?.name), answerStatus: answeringStatus(cfg.jira, link, st.pendingAsk) });
	const r = await c.client.comment(link.key, body);
	const fresh = readState(root, slug) ?? st;
	const nextLink: JiraLink = { ...(fresh.jira ?? link), attached: [...hashes], mirrored: digest, ...(pa ? { plans: pa.plans } : {}) };
	if (r.ok && r.value) nextLink.posted = [...nextLink.posted, r.value];
	if (r.ok && ask) nextLink.watch = { ask, since: now(), checks: 0 };
	writeState(root, { ...fresh, jira: nextLink });
	if (!r.ok) return { posted: false, watch: false, note: `Jira ${link.key}: could not post the comment — ${r.error}` };
	return { posted: true, watch: !!ask, note: `posted to Jira ${link.key}${attached.length ? ` with ${attached.join(", ")}` : ""}${failed.length ? ` (not attached: ${failed.join("; ")})` : ""}${planNote(pa)}${ask ? " — answer there or here" : ""}` };
}

// ---------------------------------------------------------------- inbound: one reply check

/** The watch's probe: one small read of the issue. `changed` when its `updated` time (or status) moved since the
 *  last full check the probe triggered, or when either is unknown; `stamp` is what to record once the full
 *  check has read past it (recordStamp). */
export async function probeIssue(root: string, cfg: Config, slug: string): Promise<{ changed: boolean; stamp: string } | { error: string }> {
	const st = readState(root, slug);
	if (!cfg.jira || !st?.jira) return { changed: false, stamp: "" };
	const c = jiraClient(cfg.jira);
	if ("error" in c) return { error: c.error };
	const r = await c.client.stamp(st.jira.key);
	if (!r.ok) return { error: r.error };
	const { updated, status } = r.value;
	const moved = !!status && !!st.jira.lastStatus && status.toLowerCase() !== st.jira.lastStatus.toLowerCase();
	return { changed: !updated || !st.jira.updatedSeen || updated !== st.jira.updatedSeen || moved, stamp: updated };
}

/** The full check the probe ran has read everything up to `stamp`. */
export function recordStamp(root: string, slug: string, stamp: string): void {
	const st = readState(root, slug);
	if (st?.jira && stamp) writeState(root, { ...st, jira: { ...st.jira, updatedSeen: stamp } });
}

/** Read the linked issue's new comments and its status; advance the link; return what to relay. A check the
 *  probe triggered (`scheduled: false`) does not advance the watch schedule. */
export async function checkReplies(root: string, cfg: Config, slug: string, opts: { scheduled?: boolean } = {}): Promise<{ relays: Relay[]; error?: string }> {
	const st = readState(root, slug);
	if (!cfg.jira || !st?.jira) return { relays: [] };
	const c = jiraClient(cfg.jira);
	if ("error" in c) return { relays: [], error: c.error };
	const link = st.jira;
	const [comments, issue] = await Promise.all([c.client.comments(link.key), c.client.issue(link.key)]);
	if (!comments.ok) return { relays: [], error: `comments of ${link.key}: ${comments.error}` };
	if (!issue.ok) return { relays: [], error: `${link.key}: ${issue.error}` };
	if (!link.accountId) {
		const me = await c.client.me();
		if (me.ok) link.accountId = me.value.accountId;
	}
	const r = classifyActivity({ link, cfg: cfg.jira, state: st, comments: comments.value, status: issue.value.status });
	const fresh = readState(root, slug) ?? st;
	const next: JiraLink = { ...(fresh.jira ?? link), accountId: link.accountId, seenUntil: r.seenUntil ?? link.seenUntil, seenCommentId: r.seenCommentId ?? link.seenCommentId, lastStatus: r.lastStatus };
	if (r.relays.some((x) => x.kind === "answer")) delete next.watch;
	else if (next.watch && opts.scheduled !== false) next.watch = { ...next.watch, checks: next.watch.checks + 1 };
	writeState(root, { ...fresh, jira: next });
	return { relays: r.relays };
}

/** Stop watching a flow's issue (the operator answered in chat, or the cap passed). */
export function disarmWatch(root: string, slug: string): void {
	const st = readState(root, slug);
	if (st?.jira?.watch) {
		const { watch: _w, ...rest } = st.jira;
		writeState(root, { ...st, jira: rest });
	}
}

// ---------------------------------------------------------------- creating issues

/** The issue type a new issue gets: `--type=`, else the first synced type. */
function typeFor(cfg: JiraConfig, arg: string | null): { type: string } | { error: string } {
	if (!arg) return { type: cfg.issueTypes[0] };
	const t = cfg.issueTypes.find((x) => x.toLowerCase() === arg.toLowerCase());
	return t ? { type: t } : { error: `--type=${arg} is not a synced issue type (${cfg.issueTypes.join(", ")})` };
}

/** The plan's title (its first `# ` heading), unless it is still the start draft's placeholder. */
function planTitle(root: string, slug: string): string | null {
	const f = path.join(featDir(root, slug), "plan", "plan.md");
	if (!existsSync(f)) return null;
	const h = readFileSync(f, "utf8").match(/^# (.+)$/m)?.[1]?.trim();
	return h && !/— plan \(draft\)$/.test(h) ? h : null;
}

const excerpt = (t: string, n = 600) => (t.length > n ? `${t.slice(0, n)}…` : t);

/** `flow jira create` — a new issue for the bound flow (linked at once), or `--roadmap=<n>[,<n>…]` one per
 *  roadmap item (stamped `[KEY]` on the item; flow start of a picked item links it). Creating issues is the
 *  operator's call: without --confirmed it previews and asks `Create Jira issue?`. */
export async function gateJiraCreate(root: string, cfg: Config, rest: string[], flag: (n: string) => boolean, bound: string | null): Promise<RunResult> {
	if (!cfg.jira) return { text: "Jira sync is not configured — run flow jira init first", isError: true };
	const jc = cfg.jira;
	const ty = typeFor(jc, flagValue(rest, "type"));
	if ("error" in ty) return { text: ty.error, isError: true };
	const descFile = flagValue(rest, "description-file");
	let description = flagValue(rest, "description") ?? "";
	if (descFile) {
		try {
			description = readFileSync(path.resolve(root, descFile), "utf8");
		} catch (e) {
			return { text: `--description-file: ${(e as Error).message}`, isError: true };
		}
	}
	const rows = flagValue(rest, "roadmap");

	if (rows !== null) {
		const ids = parseRowIds(rows);
		const text = readRoadmap(root);
		const items = ids.map((n) => ({ n, it: Number.isNaN(n) ? null : roadmapItemAt(text, n) }));
		const bad = items.filter((x) => !x.it).map((x) => (Number.isNaN(x.n) ? "?" : String(x.n)));
		if (!ids.length || bad.length) return { text: `--roadmap names ${bad.length ? `no open item ${bad.join(", ")}` : "nothing"} — flow roadmap lists them`, isError: true };
		const todo = items.filter((x) => !roadmapJiraKey(x.it!.item));
		const already = items.filter((x) => roadmapJiraKey(x.it!.item)).map((x) => `  ${x.n}. already ${roadmapJiraKey(x.it!.item)}`);
		if (!todo.length) return { text: `nothing to create — every item named has an issue:\n${already.join("\n")}` };
		const preview = todo.map((x) => `  ${x.n}. ${ty.type}: ${roadmapItemTitle(x.it!.item)}${x.it!.brief ? `\n     ${excerpt(x.it!.brief, 200).replace(/\n/g, "\n     ")}` : ""}`).join("\n");
		if (!flag("confirmed"))
			return {
				text: needsOperator(`create ${todo.length} ${jc.project} issue(s) from the roadmap (summary = the item, description = its brief):\n${preview}${already.length ? `\n${already.join("\n")}` : ""}`, "Create Jira issue?", `ask the operator; on their yes re-run flow jira create --roadmap=${rows}${flagValue(rest, "type") ? ` --type=${ty.type}` : ""} --confirmed`),
				isError: true,
			};
		const c = jiraClient(jc);
		if ("error" in c) return { text: c.error, isError: true };
		const out: string[] = [];
		let next = text;
		for (const x of todo) {
			const r = await c.client.createIssue(jc.project, ty.type, roadmapItemTitle(x.it!.item), x.it!.brief);
			if (!r.ok) {
				out.push(`  ${x.n}. not created: ${r.error}`);
				continue;
			}
			next = roadmapStampJira(next, x.n, r.value) ?? next;
			out.push(`  ${x.n}. ${r.value} ${c.client.issueUrl(r.value)}`);
		}
		if (next !== text) writeFileSync(roadmapFile(root), next);
		return { text: `Jira issues from the roadmap:\n${out.join("\n")}${already.length ? `\n${already.join("\n")}` : ""}\nflow roadmap pick <n> <slug> then flow start <slug> links the item's issue to its flow` };
	}

	if (!bound) return { text: "flow jira create needs a bound flow (or --roadmap=<n>) — flow use <slug> first", isError: true };
	const st = readState(root, bound);
	if (!st) return { text: `no flow ${bound}`, isError: true };
	if (st.jira) return { text: `${bound} is already linked to ${st.jira.key}`, isError: true };
	const summary = flagValue(rest, "summary") ?? planTitle(root, bound);
	if (!summary) return { text: `flow jira create needs --summary="<one line>" (the plan has no title yet) [--description="…"|--description-file=<path>] [--type=${jc.issueTypes.join("|")}]`, isError: true };
	if (!flag("confirmed"))
		return {
			text: needsOperator(`create a ${jc.project} ${ty.type} for ${bound} and link it:\n  summary: ${summary}\n  description: ${description ? excerpt(description).replace(/\n/g, "\n    ") : "(none)"}`, "Create Jira issue?", "ask the operator (they may change the summary or type); on their yes re-run the same call with --confirmed"),
			isError: true,
		};
	const c = jiraClient(jc);
	if ("error" in c) return { text: c.error, isError: true };
	const r = await c.client.createIssue(jc.project, ty.type, summary, description);
	if (!r.ok) return { text: `could not create the issue: ${r.error}`, isError: true };
	const l = await linkFlow(root, cfg, bound, r.value, { seedPlan: false });
	return { text: `created ${r.value} ${c.client.issueUrl(r.value)}\n${"error" in l ? `${AGENT_MARK}jira: created but not linked: ${l.error} — flow jira link ${r.value} retries` : l.lines.join("\n")}` };
}

/** After a plain `flow start` in a Jira-synced project: link the picked roadmap item's issue, or suggest one. */
export async function startWithoutKey(root: string, cfg: Config, slug: string): Promise<string[]> {
	if (!cfg.jira || readState(root, slug)?.jira) return [];
	const picked = roadmapBriefFor(readRoadmap(root), slug);
	const key = picked ? roadmapJiraKey(picked.item) : null;
	if (key) {
		// start already carried the item's brief into the plan — the issue holds the same text
		const r = await linkFlow(root, cfg, slug, key, { seedPlan: false });
		return "error" in r ? [`${AGENT_MARK}jira: the roadmap item's issue ${key} was not linked: ${r.error}`] : r.lines;
	}
	return [
		`Jira sync is on, and this flow has no ${cfg.jira.project} issue.`,
		`${AGENT_MARK}jira: offer the operator, in your next message: create a new ${cfg.jira.project} issue for it (run flow jira create --summary="<one line>" [--description="…"] [--type=${cfg.jira.issueTypes.join("|")}] — it previews and asks Create Jira issue?), link an existing one (flow jira link <KEY>), or go without. Do not create one unasked.`,
	];
}

// ---------------------------------------------------------------- flow jira <sub>

export interface JiraGateHooks {
	/** deliver relays from a check (answers as operator messages, the rest as display-only notes) */
	relay?: (relays: Relay[]) => void;
	/** the watch for this session changed (armed or disarmed) */
	rearm?: () => void;
}

export async function gateJira(root: string, cfg: Config, rest: string[], flag: (n: string) => boolean, bound: string | null, hooks: JiraGateHooks = {}): Promise<RunResult> {
	const [verb = "status", ...more] = rest;
	switch (verb) {
		case "init":
			return gateJiraInit(root, cfg, more, flag);
		case "login":
			return { text: "flow jira login is the operator's: they type /flow jira login [site] — it asks for the email and API token in a dialog, so the token never passes through the chat", isError: true };
		case "status": {
			if (!cfg.jira) return { text: "Jira sync is off for this project (no flow-jira block in .dev-flow/project.md) — flow jira init turns it on" };
			const c = jiraClient(cfg.jira);
			const me = "error" in c ? null : await c.client.me();
			const lines = [`Jira sync: ${cfg.jira.site}, project ${cfg.jira.project}, types ${cfg.jira.issueTypes.join(", ")}, mirror ${cfg.jira.mirror}`, "error" in c ? c.error : me?.ok ? `authenticated as ${me.value.displayName}` : `authentication failed: ${me && !me.ok ? me.error : "?"}`];
			for (const s of unfinishedStates(root).filter((x) => x.jira))
				lines.push(`  ${s.slug} ↔ ${s.jira!.key} (${s.jira!.lastStatus ?? "?"})${s.jira!.watch ? ` — watching for an answer to ${s.jira!.watch.ask} since ${s.jira!.watch.since}` : ""}`);
			return { text: lines.join("\n") };
		}
		case "create":
			return gateJiraCreate(root, cfg, more, flag, bound);
		case "link": {
			const key = more.find((a) => !a.startsWith("--"));
			if (!bound) return { text: "flow jira link needs a bound flow — flow use <slug> first", isError: true };
			if (!key) return { text: "usage: flow jira link <ISSUE-KEY>", isError: true };
			const r = await linkFlow(root, cfg, bound, key.toUpperCase(), { seedPlan: true });
			if ("error" in r) return { text: r.error, isError: true };
			return { text: r.lines.join("\n") };
		}
		case "unlink": {
			const st = bound ? readState(root, bound) : null;
			if (!st?.jira) return { text: "the bound flow has no Jira link", isError: true };
			const { jira, ...restState } = st;
			writeState(root, restState as FlowState);
			hooks.rearm?.();
			return { text: `${st.slug} unlinked from ${jira.key} — nothing more is posted or watched` };
		}
		case "check": {
			const st = bound ? readState(root, bound) : null;
			if (!st?.jira) return { text: "the bound flow has no Jira link", isError: true };
			const r = await checkReplies(root, cfg, st.slug);
			if (r.error) return { text: `Jira check failed: ${r.error}`, isError: true };
			hooks.relay?.(r.relays);
			hooks.rearm?.();
			const answers = r.relays.filter((x) => x.kind === "answer").length;
			return { text: r.relays.length ? `Jira ${st.jira.key}: ${r.relays.length} new item(s)${answers ? ` — ${answers} answer(s) relayed as the operator's message; they arrive after this turn` : ""}` : `Jira ${st.jira.key}: nothing new` };
		}
		default:
			return { text: `unknown flow jira verb "${verb}" — init | status | create | link <KEY> | unlink | check (the operator's /flow jira login stores the token)`, isError: true };
	}
}
