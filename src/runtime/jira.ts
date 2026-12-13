/** dev-flow runtime — the opt-in Jira sync (project.md ` ```flow-jira `): `flow jira …` gates, `flow start --jira=KEY`,
 *  status moves on stage changes, the closing-message mirror and the reply check the watch runs.
 *
 *  Nothing here runs for a project without a flow-jira block, and nothing here fails a gate: a Jira error is a
 *  note in the gate's output. The watch timers and the pi-web liveness lease live in extensions/dev-flow.ts. */
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { type Config, type FlowState, type JiraConfig, type JiraLink, type JiraStage, describeItem, needsOperator, thinBrief, thinBriefNote, owedChecks, parsePlanVerify, sq, parseRowIds, roadmapBriefFor, roadmapItemAt, roadmapItemTitle, roadmapJiraKey, roadmapStampJira } from "../core.ts";
import { parseProjectMd } from "../projectmd.ts";
import { CANCELLED, JIRA_STAGES, setJiraBlock, statusForStage, suggestMapping, renderJiraBlock, DEFAULT_WATCH, DEFAULT_WATCH_CAP } from "../jira/config.ts";
import { type JiraCreds, credsPath, loadCreds, normSite } from "../jira/creds.ts";
import { JiraClient } from "../jira/client.ts";
import type { FetchLike } from "../jira/mcp.ts";
import { type Relay, answeringStatus, classifyActivity, commentLeadHtml, commentTailHtml, escHtml, formatComment, issueBrief, shouldMirror, slugFromIssue } from "../jira/sync.ts";
import { AGENT_MARK } from "../present.ts";
import { dfDir, featDir, flagValue, now, playbookTarget, readRoadmap, readState, roadmapFile, sh, tail, unfinishedStates, worktreeAbs, writeState } from "./base.ts";
import type { RunResult } from "./checks.ts";
import { bundleChange } from "../openspec.ts";
import { changeDigest } from "./openspec.ts";
import { appendToPlan, isOpenspecFlow, planMainFile, readPlan, seedPlan } from "./plandoc.ts";
import { blockList, type ImgRef, packBlocks } from "../planhtml.ts";

/** Test seams: a fake Atlassian server (fetch), the credentials file, the clock. */
export const jiraSeams: { fetch?: FetchLike; credsFile?: string; env?: NodeJS.ProcessEnv; mediaRetryMs?: number } = {};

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
export async function gateJiraInit(root: string, cfg: Config, rest: string[], flag: (n: string) => boolean, bound: string | null = null): Promise<RunResult> {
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
		// a playbook from before `dropped`: suggest it from the workflow, taking a cancel status out of done
		if (prev && !status[t].dropped?.length) {
			const drop = suggestMapping(wf).dropped;
			if (drop?.length) {
				status[t].dropped = drop;
				const done = status[t].done?.filter((n) => !drop.includes(n));
				if (done?.length) status[t].done = done;
				else delete status[t].done;
			}
		}
		if (!status[t].dropped?.length) notes.push(`${t}: no cancel-like status (Won't Do, Cancelled, Dropped…) in its workflow — an aborted flow's issue will stay where it is. Add one in Jira and re-run, or map one with --map=${t}.dropped=<Status>`);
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
				`${head}, project ${project}\n${notes.join("\n")}\nProposed mapping (a move into a stage's status answers that stage's question: implement answers Approve?, pre-release Verified?, release Release?, done Finish?; dropped is where an aborted flow's issue goes; dev-flow moves the issue to the first status listed):\n${table}\n\nproject.md ## global gets:\n${block}`,
				"Mapping OK?",
				`show the operator the mapping; on their word re-run flow jira init --project=${project} --types=${canon.join(",")} --answerers=${answerers.join(",")} [--map=<Type>.<stage>=<Status>…] --confirmed`,
			),
			isError: true,
		};
	// gh#352: inside a docs or patch flow the block goes into that flow's worktree copy and rides its PR
	const target = playbookTarget(root, bound);
	if ("error" in target) return { text: `jira init FAILED:\n- ${target.error}`, isError: true };
	const mdFile = target.file;
	const text = setJiraBlock(readFileSync(mdFile, "utf8"), next);
	const parsed = parseProjectMd(text);
	if (parsed.hard.length) return { text: `refusing to write project.md — the result would not parse:\n- ${parsed.hard.join("\n- ")}`, isError: true };
	if (!target.inWorktree) copyFileSync(mdFile, `${mdFile}.bak`);
	writeFileSync(mdFile, text);
	let note = `flow-jira block written to ${mdFile} ## global${target.inWorktree ? ` — ${bound}'s worktree copy, so it ships with that flow's PR` : " (previous copy kept as project.md.bak)"}`;
	if (target.inWorktree) {
		const commit = await sh(`git add -f .dev-flow/project.md && git commit -q -m ${sq(`playbook: jira sync with ${project}`)} -- .dev-flow/project.md`, target.cwd);
		note += commit.ok ? ` — committed on ${bound}'s branch` : ` — commit failed (${tail(commit.out)}); commit it on the branch yourself`;
	} else {
		const dirty = await sh("git status --porcelain", root);
		const onlyPlaybook = dirty.ok && dirty.out.trim().split("\n").every((l) => l.trim().endsWith(" .dev-flow/project.md"));
		const tracked = (await sh("git ls-files --error-unmatch .dev-flow/project.md", root)).ok;
		if (tracked && onlyPlaybook) {
			const commit = await sh(`git add -f .dev-flow/project.md && DEV_FLOW_ALLOW_MAIN=1 git commit -q -m ${sq(`playbook: jira sync with ${project}`)}`, root);
			note += commit.ok ? " — committed as a playbook chore" : ` — commit failed (${tail(commit.out)}); commit it yourself`;
		}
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
		const main = planMainFile(root, state);
		const name = `plan/${path.basename(main)}`;
		const brief = issueBrief(issue);
		const title = brief.match(/^# (.+)$/m)?.[1]?.trim() ?? issue.summary;
		const body = brief.replace(/^# .*\n/, "");
		if (seedPlan(root, state, title, body)) {
			seeded = true;
			lines.push(`the issue's summary and description seeded ${name} — a draft: plan it out and approve as usual`);
			const thin = thinBrief(issue.description);
			if (thin !== null) lines.push(AGENT_MARK + thinBriefNote(`${issue.key}'s description`, thin, issue.key));
		} else if (!readFileSync(main, "utf8").includes(issue.url)) {
			appendToPlan(root, state, "Jira issue", body);
			lines.push(`the issue's description was appended to ${name}`);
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
	if (seeded) link.seeded = planDigest(root, state) ?? undefined;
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
	const l = link ?? readState(root, slug)?.jira;
	if (!cfg.jira || !l) return null;
	const target = statusForStage(cfg.jira, l.type, stage);
	if (!target) return null;
	return moveToStatus(root, cfg, slug, target, `stage ${stage}`, l);
}

/** Where an aborted flow's issue goes: the type's `dropped` status, else a cancel-like one a playbook from before
 *  `dropped` listed under done. Never plain Done — that says the work shipped; with neither, the issue stays put. */
export function abortStatusFor(cfg: JiraConfig, type: string): string | undefined {
	const m = cfg.status[type];
	return m?.dropped?.[0] ?? m?.done?.find((n) => CANCELLED.test(n));
}

/** Move a linked flow's issue to `target`; `why` names the reason in a failure line. */
async function moveToStatus(root: string, cfg: Config, slug: string, target: string, why: string, l: JiraLink): Promise<string | null> {
	if (!cfg.jira) return null;
	const st = readState(root, slug);
	if (l.lastStatus && l.lastStatus.toLowerCase() === target.toLowerCase()) return null;
	const c = jiraClient(cfg.jira);
	if ("error" in c) return `${AGENT_MARK}jira: ${l.key} not moved to "${target}" — ${c.error}`;
	const cur = await c.client.issue(l.key);
	if (cur.ok && cur.value.status.toLowerCase() === target.toLowerCase()) {
		if (st?.jira) writeState(root, { ...st, jira: { ...st.jira, lastStatus: cur.value.status } });
		return null;
	}
	const r = await c.client.moveTo(l.key, target);
	if (!r.ok) return `${AGENT_MARK}jira: ${l.key} not moved to "${target}" (${why}): ${r.error} — move it by hand if it matters; the flow is unaffected`;
	const fresh = readState(root, slug);
	if (fresh?.jira) writeState(root, { ...fresh, jira: { ...fresh.jira, lastStatus: r.value } });
	return `Jira ${l.key} → ${r.value}`;
}

/** At release, an openspec flow's change as it shipped — with what changed after Approve? — attached to the issue
 *  (when it differs from the copy attached last): the feature folder is removed at finish, and the change is in no
 *  commit, only its effect on openspec/specs/. */
async function postFinalChange(root: string, cfg: Config, st: FlowState): Promise<string | null> {
	if (!cfg.jira || !st.jira || !isOpenspecFlow(st)) return null;
	const c = jiraClient(cfg.jira);
	if ("error" in c) return `${AGENT_MARK}jira: the final OpenSpec change was not attached to ${st.jira.key} — ${c.error}`;
	const b = await attachChangeBundle(c.client, root, st, st.jira, "final");
	if (b.error) return `${AGENT_MARK}jira: ${b.error}`;
	if (!b.name) return null;
	const r = await c.client.comment(st.jira.key, formatComment({ slug: st.slug, text: `The OpenSpec change as released is attached: ${b.name}. Its deltas are folded into openspec/specs/ on the branch.`, attachments: [b.name] }));
	const fresh = readState(root, st.slug) ?? st;
	if (fresh.jira) writeState(root, { ...fresh, jira: { ...fresh.jira, bundled: b.digest, posted: [...fresh.jira.posted, ...(r.ok && r.value ? [r.value] : [])] } });
	return `Jira ${st.jira.key}: final OpenSpec change attached (${b.name})`;
}

/** A linked flow as it stood before a gate ran. */
export interface LinkedBefore {
	stage: string;
	link: JiraLink;
	aborted?: boolean;
}

/** Stage of each linked flow, before a gate runs. */
export function linkedStages(root: string): Map<string, LinkedBefore> {
	const m = new Map<string, LinkedBefore>();
	for (const s of unfinishedStates(root)) if (s.jira) m.set(s.slug, { stage: s.stage, link: s.jira, aborted: !!s.aborted });
	return m;
}

/** What an abort did to a flow, for the issue's comment. */
function abortNote(slug: string, b: LinkedBefore, st: FlowState | null): string {
	if (!st && b.stage === "plan") return `dev-flow feature \`${slug}\` was aborted at the plan stage and dropped — nothing was built.`;
	if (!st) return `dev-flow feature \`${slug}\` was aborted and purged at the ${b.stage} stage — its worktree, branch and plan were removed, and nothing from it was released.`;
	return `dev-flow feature \`${slug}\` was aborted at the ${st.stage} stage — work stopped and nothing from it was released. Its branch and worktree are kept: \`flow use ${slug}\` resumes it, and moves this issue back.`;
}

/** After a gate: move the issue of every linked flow whose stage changed (finish removes the state: done). An abort
 *  — the feature dropped, purged, or stopped and marked aborted — moves the issue to its `dropped` status (never
 *  Done) with a comment saying it was aborted, not finished; `use` on an aborted flow
 *  resumes it and moves the issue back to its stage's status. */
export async function syncStageMoves(root: string, cfg: Config, before: Map<string, LinkedBefore>, sub = ""): Promise<string[]> {
	if (!cfg.jira || !before.size) return [];
	const out: string[] = [];
	for (const [slug, b] of before) {
		const st = readState(root, slug);
		if (sub === "abort" && (!st || (st.aborted && !b.aborted))) {
			out.push(...(await syncAbort(root, cfg, slug, b, st)));
			continue;
		}
		if (st && b.aborted && !st.aborted) {
			const line = await moveToStage(root, cfg, slug, st.stage, st.jira ?? b.link);
			if (line) out.push(line);
			const c = jiraClient(cfg.jira);
			if (!("error" in c)) await c.client.comment(b.link.key, formatComment({ slug, text: `dev-flow feature \`${slug}\` was resumed at the ${st.stage} stage.` }));
			continue;
		}
		const stage: JiraStage | null = !st ? "done" : st.stage !== b.stage ? st.stage : null;
		if (!stage) continue;
		const line = await moveToStage(root, cfg, slug, stage, st?.jira ?? b.link);
		if (line) out.push(line);
		if (st && b.stage === "plan" && stage === "implement") {
			const posted = await postApprovedPlan(root, cfg, slug);
			if (posted) out.push(posted);
		}
		if (st && stage === "release") {
			const final = await postFinalChange(root, cfg, st);
			if (final) out.push(final);
		}
		if (!st) {
			const c = jiraClient(cfg.jira);
			if (!("error" in c)) await c.client.comment(b.link.key, formatComment({ slug, text: `dev-flow feature \`${slug}\` finished.` }));
		}
	}
	return out;
}

/** An aborted flow's issue: to its `dropped` status, with a comment that says it was aborted; its watch disarmed. */
async function syncAbort(root: string, cfg: Config, slug: string, b: LinkedBefore, st: FlowState | null): Promise<string[]> {
	if (!cfg.jira) return [];
	const link = st?.jira ?? b.link;
	if (st?.jira?.watch) disarmWatch(root, slug); // nobody answers an abandoned flow's question
	const out: string[] = [];
	const target = abortStatusFor(cfg.jira, link.type);
	const moved = target ? await moveToStatus(root, cfg, slug, target, "aborted", link) : null;
	if (moved) out.push(moved);
	const c = jiraClient(cfg.jira);
	if ("error" in c) return [...out, `${AGENT_MARK}jira: the abort was not noted on ${link.key} — ${c.error}`];
	const r = await c.client.comment(link.key, formatComment({ slug, text: abortNote(slug, b, st) }));
	if (!r.ok) out.push(`${AGENT_MARK}jira: the abort was not noted on ${link.key}: ${r.error}`);
	else {
		const fresh = readState(root, slug);
		if (fresh?.jira && r.value) writeState(root, { ...fresh, jira: { ...fresh.jira, posted: [...fresh.jira.posted, r.value] } });
		out.push(`Jira ${link.key}: abort noted${target ? "" : ` (no dropped status is mapped for ${link.type}, so it was not moved — flow jira init maps one)`}`);
	}
	return out;
}

/** The images plan.md embeds that live under the plan folder — shown in place in the plan comment. */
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

const IMAGE_FILE = /\.(png|jpe?g|gif|webp)$/i;

/** The mockups plan.md does not embed: shown after the plan, under "Mockups", so every mockup reaches the issue. */
function extraMockups(planDir: string, embedded: string[]): string[] {
	const mock = path.join(planDir, "mockups");
	if (!existsSync(mock)) return [];
	return readdirSync(mock)
		.filter((f) => IMAGE_FILE.test(f))
		.map((f) => path.join(mock, f))
		.filter((f) => !embedded.includes(f) && statSync(f).isFile())
		.sort();
}

/** A plan iteration's identity: the plan (plan.md, or every file of the OpenSpec change) and every image it
 *  shows — a re-rendered mockup is a new iteration. */
function planDigest(root: string, st: Pick<FlowState, "slug" | "specs">): string | null {
	const plan = readPlan(root, st);
	if (!plan.exists) return null;
	const planDir = path.join(featDir(root, st.slug), "plan");
	const md = plan.md;
	const h = createHash("sha1").update(md);
	if (plan.files[".openspec.yaml"]) h.update(`\0.openspec.yaml\0${plan.files[".openspec.yaml"]}`);
	const embedded = embeddedImages(planDir, md);
	for (const f of [...embedded, ...extraMockups(planDir, embedded)]) h.update(`\0${path.relative(planDir, f)}\0`).update(readFileSync(f));
	return h.digest("hex");
}

/** What a posted plan version was, kept to say what the next one changed: `.dev-flow/<slug>/jira/plan-v<n>.json`. */
interface PlanSnapshot {
	md: string;
	/** image path (relative to the plan folder) → sha1 of its bytes */
	images: Record<string, string>;
}
const snapshotFile = (root: string, slug: string, v: number) => path.join(featDir(root, slug), "jira", `plan-v${v}.json`);

function readSnapshot(root: string, slug: string, v: number): PlanSnapshot | null {
	try {
		return JSON.parse(readFileSync(snapshotFile(root, slug, v), "utf8")) as PlanSnapshot;
	} catch {
		return null;
	}
}

/** plan.md's `##` sections, heading → text; what comes before the first is "intro". */
function sectionsOf(md: string): Map<string, string> {
	const m = new Map<string, string>();
	let key = "intro";
	let buf: string[] = [];
	const flush = () => {
		const t = buf.join("\n").trim();
		if (t || key !== "intro") m.set(key, t);
	};
	for (const line of md.split("\n")) {
		const h = line.match(/^##\s+(.*?)\s*#*\s*$/);
		if (h) {
			flush();
			key = h[1];
			buf = [];
		} else if (!/^#\s/.test(line)) buf.push(line);
	}
	flush();
	return m;
}

/** One line: what changed between two posted versions of the plan — sections and images. */
export function planChanges(prev: PlanSnapshot, cur: PlanSnapshot): string {
	const a = sectionsOf(prev.md);
	const b = sectionsOf(cur.md);
	const changed = [...b.keys()].filter((k) => a.has(k) && a.get(k) !== b.get(k));
	const added = [...b.keys()].filter((k) => !a.has(k));
	const removed = [...a.keys()].filter((k) => !b.has(k));
	const img = (rel: string) => path.basename(rel);
	const imgs = [
		...Object.keys(cur.images)
			.filter((k) => prev.images[k] && prev.images[k] !== cur.images[k])
			.map((k) => `${img(k)} changed`),
		...Object.keys(cur.images)
			.filter((k) => !prev.images[k])
			.map((k) => `${img(k)} new`),
		...Object.keys(prev.images)
			.filter((k) => !cur.images[k])
			.map((k) => `${img(k)} removed`),
	];
	const out: string[] = [];
	if (changed.length) out.push(`changed: ${changed.join(", ")}`);
	if (added.length) out.push(`added: ${added.join(", ")}`);
	if (removed.length) out.push(`removed: ${removed.join(", ")}`);
	if (imgs.length) out.push(`images: ${imgs.join(", ")}`);
	if (!out.length && prev.md.split("\n").find((l) => /^#\s/.test(l)) !== cur.md.split("\n").find((l) => /^#\s/.test(l))) out.push("title changed");
	return out.length ? out.join("; ") : "no change in substance";
}

/** A link to a posted comment. */
const commentUrl = (client: JiraClient, key: string, id: string | undefined) => (id ? `${client.issueUrl(key)}?focusedCommentId=${id}` : client.issueUrl(key));

/** The plan as it stands, ready to post: which version it is, or which earlier version it is unchanged from. */
interface PlanDraft {
	digest: string;
	v: number;
	name: string;
	title: string;
	/** plan.md without its title line, plus a "Mockups" section for the mockups it does not embed */
	body: string;
	images: string[];
	snapshot: PlanSnapshot;
	/** one line: first version, or what changed since the last one */
	summary: string;
	/** the version before, as posted (null: none, or posted before snapshots were kept) */
	prev: PlanSnapshot | null;
	/** the version this one repeats exactly: nothing new to post */
	unchanged?: { name: string; url: string };
}

function draftPlan(client: JiraClient, root: string, st: FlowState, link: JiraLink): PlanDraft | null {
	const planDir = path.join(featDir(root, st.slug), "plan");
	const digest = planDigest(root, st);
	if (!digest) return null;
	const md = readPlan(root, st).md;
	const plans = link.plans ?? [];
	const prior = plans.find((p) => p.hash === digest);
	const v = plans.length + 1;
	const title = md.match(/^# (.+)$/m)?.[1]?.trim() ?? st.slug;
	const embedded = embeddedImages(planDir, md);
	const extra = extraMockups(planDir, embedded);
	const images = [...embedded, ...extra];
	const snapshot: PlanSnapshot = { md, images: Object.fromEntries(images.map((f) => [path.relative(planDir, f), sha1(readFileSync(f))])) };
	let body = md.replace(/^\s*# .+\n?/, "");
	if (extra.length) body += `\n\n## Mockups\n\n${extra.map((f) => `![${path.basename(f)}](${path.relative(planDir, f).split(path.sep).map(encodeURIComponent).join("/")})`).join("\n\n")}\n`;
	const last = plans.at(-1);
	const prev = last ? readSnapshot(root, st.slug, plans.length) : null;
	const summary = !last ? "First version." : prev ? `Supersedes v${plans.length} — ${planChanges(prev, snapshot)}.` : `Supersedes ${last.name}.`;
	const d: PlanDraft = { digest, v, name: `plan v${v}`, title, body, images, snapshot, summary, prev };
	if (prior) d.unchanged = { name: prior.name, url: commentUrl(client, link.key, prior.comments?.[0]) };
	return d;
}

/** The pointer to an unchanged plan already on the issue. */
const unchangedLine = (u: { name: string; url: string }) => (/\.pdf$/.test(u.name) ? `Plan: ${u.name} (unchanged, attached earlier)` : `Plan ${u.name.replace(/^plan /, "")} — unchanged, posted earlier: ${u.url}`);

const PART_MAX = 30_000; // the comment tool's cap is 32,767 characters; room for the footer
const MD_PLAN_MAX = 24_000;

/** Upload the images a plan version shows, each distinct content once per issue: an image unchanged since an
 *  earlier version is shown from that upload; a changed one goes up under a versioned name. */
async function planMedia(client: JiraClient, link: JiraLink, d: PlanDraft, planDir: string): Promise<{ refs: Map<string, ImgRef>; media: NonNullable<JiraLink["media"]>; uploaded: string[]; failed: string[] }> {
	const media = [...(link.media ?? [])];
	const refs = new Map<string, ImgRef>();
	const uploaded: string[] = [];
	const failed: string[] = [];
	const tmp = mkdtempSync(path.join(os.tmpdir(), "dev-flow-plan-"));
	try {
		for (const f of d.images) {
			const rel = path.relative(planDir, f);
			const hash = d.snapshot.images[rel];
			const before = d.prev?.images[rel];
			// against the version before: unchanged, changed (perhaps back to an earlier copy), or new
			const caption = (first: number) => (d.v === 1 ? undefined : before === hash ? `unchanged since v${first}` : before ? `changed in v${d.v}${first < d.v ? ` — as in v${first}` : ""}` : `new in v${d.v}`);
			const known = media.find((m) => m.hash === hash);
			if (known) {
				refs.set(f, { id: known.id, collection: known.collection, caption: caption(known.v) });
				continue;
			}
			const base = path.basename(f);
			const earlier = media.some((m) => m.name === base || m.name.replace(/\.v\d+(\.[^.]+)$/, "$1") === base);
			const ext = path.extname(base);
			const name = earlier ? `${base.slice(0, base.length - ext.length)}.v${d.v}${ext}` : base;
			const copy = path.join(tmp, name);
			copyFileSync(f, copy);
			const r = await client.uploadMedia(link.key, copy);
			if (!r.ok) {
				failed.push(`${base} (${r.error})`);
				continue;
			}
			media.push({ hash, id: r.value.fileId, collection: r.value.collection, name, v: d.v });
			uploaded.push(name);
			refs.set(f, { id: r.value.fileId, collection: r.value.collection, caption: caption(d.v) });
		}
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
	return { refs, media, uploaded, failed };
}

/** A comment that carries a new plan version, and what posting it did. */
interface PlanPost {
	ok: boolean;
	ids: string[];
	error?: string;
	/** for the gate's line: how the plan went */
	how: string;
	attached: string[];
	failed: string[];
	link: Partial<JiraLink>;
}

/** An openspec flow's change, every file verbatim, attached as `openspec-<slug>-<label>.md` — the copy of record
 *  once the feature folder is gone (the change never enters git). Nothing when it equals the copy last attached. */
async function attachChangeBundle(client: JiraClient, root: string, st: FlowState, link: JiraLink, label: string): Promise<{ name?: string; error?: string; digest?: string }> {
	if (!isOpenspecFlow(st)) return {};
	const plan = readPlan(root, st);
	if (!plan.exists) return {};
	const digest = changeDigest(plan.files);
	if (link.bundled === digest) return {};
	const tmp = mkdtempSync(path.join(os.tmpdir(), "dev-flow-change-"));
	try {
		const name = `openspec-${st.slug}-${label}.md`;
		writeFileSync(path.join(tmp, name), bundleChange(st.slug, plan.files));
		const r = await client.upload(link.key, path.join(tmp, name));
		return r.ok ? { name, digest } : { error: `${name} not attached: ${r.error}` };
	} finally {
		rmSync(tmp, { recursive: true, force: true });
	}
}

/** Post a new plan version (postPlanBody), and for an openspec flow attach the change's files with it. */
async function postPlan(client: JiraClient, root: string, st: FlowState, link: JiraLink, d: PlanDraft, lead: { ask?: string; text: string; answerStatus?: string; attachments: string[]; tag?: string }, hashes: Set<string>): Promise<PlanPost> {
	const p = await postPlanBody(client, root, st, link, d, lead, hashes);
	if (!p.ok) return p;
	const b = await attachChangeBundle(client, root, st, { ...link, ...p.link }, `v${d.v}`);
	if (b.name) return { ...p, attached: [...p.attached, b.name], link: { ...p.link, bundled: b.digest } };
	if (b.error) return { ...p, failed: [...p.failed, b.error] };
	return p;
}

/** Post a new plan version: one comment (or consecutive parts) with the lead — the question and message — then the
 *  plan itself, its images inline. A site that refuses HTML bodies gets markdown, the images attached once each. */
async function postPlanBody(client: JiraClient, root: string, st: FlowState, link: JiraLink, d: PlanDraft, lead: { ask?: string; text: string; answerStatus?: string; attachments: string[]; tag?: string }, hashes: Set<string>): Promise<PlanPost> {
	const planDir = path.join(featDir(root, st.slug), "plan");
	const heading = `Plan v${d.v}${lead.tag ? ` (${lead.tag})` : ""} — ${d.title}`;
	const record = (ids: string[], extra: Partial<JiraLink>): Partial<JiraLink> => {
		try {
			mkdirSync(path.dirname(snapshotFile(root, st.slug, d.v)), { recursive: true });
			writeFileSync(snapshotFile(root, st.slug, d.v), JSON.stringify(d.snapshot));
		} catch {
			/* a missing snapshot only shortens the next summary */
		}
		return { plans: [...(link.plans ?? []), { hash: d.digest, name: d.name, comments: ids }], ...extra };
	};
	let htmlError = "";
	let mediaLost = false;
	if (!link.noHtml) {
		const m = await planMedia(client, link, d, planDir);
		const img = (src: string) => (/^[a-z][\w+.-]*:/i.test(src) ? null : (m.refs.get(path.resolve(planDir, src)) ?? null));
		const list = [...commentLeadHtml({ ask: lead.ask, text: lead.text }), `<h2>${escHtml(heading)}</h2>`, `<p><em>${escHtml(d.summary)}</em></p>`, ...blockList(d.body, { img })];
		const parts = packBlocks(list, PART_MAX);
		const ids: string[] = [];
		for (let i = 0; i < parts.length; i++) {
			const tail = commentTailHtml({ slug: st.slug, ask: i === 0 ? lead.ask : undefined, answerStatus: lead.answerStatus, attachments: i === 0 ? lead.attachments : [], part: parts.length > 1 ? [i + 1, parts.length] : undefined });
			let r = await client.comment(link.key, `${parts[i]}\n${tail}`, { html: true });
			if (!r.ok && r.mediaLost) {
				// the server could not resolve fresh uploads this time (LET-16): HTML is fine, so wait and try once more
				await new Promise((ok) => setTimeout(ok, jiraSeams.mediaRetryMs ?? 3000));
				r = await client.comment(link.key, `${parts[i]}\n${tail}`, { html: true });
			}
			if (!r.ok) {
				if (ids.length) return { ok: true, ids, error: `part ${i + 1}/${parts.length} of the plan was not posted: ${r.error}`, how: `${d.name} (incomplete)`, attached: m.uploaded, failed: m.failed, link: record(ids, { media: m.media }) };
				htmlError = r.error;
				mediaLost = !!r.mediaLost;
				if (r.htmlRefused) link = { ...link, noHtml: true };
				break;
			}
			ids.push(r.value);
		}
		if (ids.length) {
			const shown = d.images.length - m.failed.length;
			return { ok: true, ids, how: `${d.name}${parts.length > 1 ? ` in ${parts.length} parts` : ""}${shown ? ` (${shown} image${shown > 1 ? "s" : ""} inline${m.uploaded.length < shown ? `, ${shown - m.uploaded.length} reused` : ""})` : ""}`, attached: [], failed: m.failed, link: record(ids, { media: m.media }) };
		}
		link = { ...link, media: m.media };
	}
	// markdown: the plan text in the comment, its images attached as files, each once
	const attached: string[] = [];
	const failed: string[] = [];
	for (const f of d.images) {
		const h = sha1(readFileSync(f));
		if (hashes.has(h)) continue;
		const r = await client.upload(link.key, f);
		if (r.ok) {
			attached.push(path.basename(f));
			hashes.add(h);
		} else failed.push(`${path.basename(f)} (${r.error})`);
	}
	const body = d.body.replace(/!\[([^\]]*)\]\(\s*<?([^\s)>]+)>?[^)]*\)/g, (all, alt: string, src: string) => (/^[a-z][\w+.-]*:/i.test(src) ? all : `[image: ${alt || src} — ${path.basename(src)}, attached]`)).trim();
	const planMd = `**${heading}**\n\n_${d.summary}_\n\n${body.length > MD_PLAN_MAX ? `${body.slice(0, MD_PLAN_MAX)}\n\n_(cut here — the plan is longer than a comment holds)_` : body}`;
	const r = await client.comment(link.key, formatComment({ slug: st.slug, ask: lead.ask, text: `${lead.text.trim()}\n\n${planMd}`, attachments: [...lead.attachments, ...attached], answerStatus: lead.answerStatus }));
	const why = mediaLost
		? `; the plan went as markdown, its images attached — Jira could not show them inline this time, twice (${htmlError.slice(0, 300)}); the next version tries inline again`
		: htmlError
			? `; the plan went as markdown — the HTML comment was refused (${htmlError.slice(0, 300)})`
			: link.noHtml ? "; the plan went as markdown (this site takes no HTML comments)" : "";
	const off: Partial<JiraLink> = { ...(link.noHtml ? { noHtml: true } : {}), ...(link.media ? { media: link.media } : {}) };
	if (!r.ok) return { ok: false, ids: [], error: r.error, how: d.name, attached, failed, link: off };
	return { ok: true, ids: r.value ? [r.value] : [], how: `${d.name}${why}`, attached, failed, link: record(r.value ? [r.value] : [], off) };
}

/** The approved plan on the issue, however the approval came: the Approve? question is mirrored only when the
 *  agent closes its turn on it in a linked flow, and an approval given in chat — or a link made at approval
 *  time — never reaches that point. Posts the plan as a new version unless that exact version is already on
 *  the issue, then the approval names it. Returns a gate-output line. */
export async function postApprovedPlan(root: string, cfg: Config, slug: string): Promise<string | null> {
	const st = readState(root, slug);
	if (!cfg.jira || !st?.jira) return null;
	const plan = readPlan(root, st);
	if (!plan.exists) return null; // patch/docs: no plan document
	const c = jiraClient(cfg.jira);
	if ("error" in c) return `${AGENT_MARK}jira: the approved plan was not posted to ${st.jira.key} — ${c.error}`;
	const link = st.jira;
	const hashes = new Set(link.attached ?? []);
	const legacy = plan.kind === "plan" && hashes.has(sha1(plan.md)); // plan.md itself went up with the question (an old fallback)
	const d = draftPlan(c.client, root, st, link);
	const call = st.versionChoice ? ` Release call: ${st.versionChoice}.` : "";
	const mode = st.patch ? " (patch)" : st.docs ? " (docs)" : "";
	const save = (patch: Partial<JiraLink>, ids: string[]) => {
		const fresh = readState(root, slug) ?? st;
		const next: JiraLink = { ...(fresh.jira ?? link), attached: [...hashes], ...patch };
		next.posted = [...next.posted, ...ids];
		writeState(root, { ...fresh, jira: next });
	};
	if (!d || d.unchanged || legacy) {
		const which = d?.unchanged ? (/\.pdf$/.test(d.unchanged.name) ? ` (${d.unchanged.name})` : ` (${d.unchanged.name}: ${d.unchanged.url})`) : "";
		const r = await c.client.comment(link.key, formatComment({ slug, text: `Plan approved${mode} — the copy posted with the question${which} is the one approved.${call}` }));
		save({}, r.ok && r.value ? [r.value] : []);
		if (!r.ok) return `${AGENT_MARK}jira: the approval was not posted to ${link.key}: ${r.error}`;
		return `Jira ${link.key}: approved plan posted${d?.unchanged ? ` — ${d.unchanged.name}, as posted with the question` : ""}`;
	}
	const p = await postPlan(c.client, root, st, link, d, { text: `**Plan approved${mode}** — implementation starts.${call}`, attachments: [], tag: "approved" }, hashes);
	save(p.link, p.ids);
	if (!p.ok) return `${AGENT_MARK}jira: the approved plan was not posted to ${link.key}: ${p.error}`;
	return `Jira ${link.key}: approved plan posted as ${p.how}${p.attached.length ? `, with ${p.attached.join(", ")}` : ""}${p.failed.length ? ` (not shown: ${p.failed.join("; ")})` : ""}${p.error ? ` — ${p.error}` : ""}`;
}

// ---------------------------------------------------------------- outbound: the closing-message mirror

const IMG = /(?:^|[\s(`'"[])((?:\.{0,2}\/|\/)?[\w@.\-/]+\.(?:png|jpe?g|gif|webp))(?=$|[\s)`'",\]:;])/gi;

/** Images a mirrored message attaches: every image the message names that exists under the feature folder, its
 *  worktree or the repo — never anything outside the repo. (The plan's own images go inline: postPlan.) */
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

/** The plan is still exactly the issue's own brief the link seeded — any edit, a first draft included, is posted. */
function isSeed(root: string, st: FlowState, link: JiraLink): boolean {
	if (!readPlan(root, st).exists) return true;
	return !!link.seeded && planDigest(root, st) === link.seeded;
}

/** The verification checklist a Verified? or Release? comment carries: at Verified?, what the operator checks
 *  and what nobody can check here (from the plan's flow-verify block); at Release?, the checks still owed. */
export function checklistFor(root: string, st: FlowState): string {
	if (st.pendingAsk === "Verified?") {
		const v = readPlanVerifyOf(root, st);
		const looks = v?.items.filter((i) => i.kind === "look") ?? [];
		const gate = v?.items.filter((i) => i.kind === "run" || i.kind === "test") ?? [];
		const defers = v?.items.filter((i) => i.kind === "defer") ?? [];
		if (!looks.length && !defers.length && !gate.length) return "";
		return `\n\n**Verify checklist**\n${[...gate.map((i) => `- [x] ${describeItem(i)} — checked by flow verify`), ...looks.map((i) => `- [ ] ${describeItem(i)}`), ...defers.map((i) => `- [ ] ${describeItem(i)} — not checked here`)].join("\n")}`;
	}
	if (st.pendingAsk === "Release?") {
		const owed = owedChecks(st);
		return owed.length ? `\n\n**Owed checks — nobody made these in this flow**\n${owed.map((o) => `- [ ] ${o}`).join("\n")}` : "";
	}
	return "";
}

function readPlanVerifyOf(root: string, st: FlowState) {
	try {
		return readPlan(root, st).verify;
	} catch {
		return null;
	}
}

/** Mirror the agent's closing message to the linked issue when the playbook's `mirror` says so. Arms the watch
 *  when it asks something. At the plan stage a new version of the plan goes with it, in the same comment.
 *  Returns what happened (for a display note), or null when nothing was posted. */
export async function mirrorClosingMessage(root: string, cfg: Config, slug: string, text: string): Promise<{ posted: boolean; watch: boolean; note: string } | null> {
	const st = readState(root, slug);
	if (!cfg.jira || !st?.jira) return null;
	const link = st.jira;
	// a plan version the issue has not seen goes up with whatever message closes the turn, as the Approve? ask:
	// the agent often asks Approve? in chat before running the gate, in words that end without a "?"
	const digest0 = st.stage === "plan" && text.trim() && !isSeed(root, st, link) ? planDigest(root, st) : null;
	const newPlan = !!digest0 && !(link.plans ?? []).some((p) => p.hash === digest0);
	const asks = newPlan || shouldMirror("asks", st.pendingAsk, text);
	if (!newPlan && !shouldMirror(cfg.jira.mirror, st.pendingAsk, text)) return null;
	const digest = sha1(`${st.pendingAsk ?? ""}\0${text}`);
	if (link.mirrored === digest) return null;
	const c = jiraClient(cfg.jira);
	if ("error" in c) return { posted: false, watch: false, note: `Jira ${link.key}: not mirrored — ${c.error}` };
	const attached: string[] = [];
	const failed: string[] = [];
	const hashes = new Set(link.attached ?? []);
	// images the message names (screenshots), attached once each; the plan's own go inline
	for (const f of attachmentsFor(root, st, text)) {
		const h = sha1(readFileSync(f));
		if (hashes.has(h)) continue;
		const r = await c.client.upload(link.key, f);
		if (r.ok) {
			attached.push(path.basename(f));
			hashes.add(h);
		} else failed.push(`${path.basename(f)} (${r.error})`);
	}
	const ask = asks ? (st.pendingAsk ?? (newPlan ? "Approve?" : "your answer")) : undefined;
	const answerStatus = answeringStatus(cfg.jira, link, st.pendingAsk);
	// at plan, a message carries the plan as it stands: a new version in the comment itself, else a pointer to
	// the version already on the issue when the message is about the plan — never the seed the issue itself gave
	const d = st.stage === "plan" && !isSeed(root, st, link) ? draftPlan(c.client, root, st, link) : null;
	let ids: string[] = [];
	let patch: Partial<JiraLink> = {};
	let how = "";
	let error: string | undefined;
	if (d && !d.unchanged) {
		const p = await postPlan(c.client, root, st, link, d, { ask, text, answerStatus, attachments: attached }, hashes);
		ids = p.ids;
		patch = p.link;
		attached.push(...p.attached);
		failed.push(...p.failed);
		how = ` and ${p.how}`;
		if (!p.ok) error = p.error;
		else if (p.error) failed.push(p.error);
	} else {
		const planLine = d?.unchanged && (st.pendingAsk === "Approve?" || /\bplan\b/i.test(text)) ? unchangedLine(d.unchanged) : "";
		const r = await c.client.comment(link.key, formatComment({ slug, ask, text: `${text.trim()}${checklistFor(root, st)}`, plan: planLine, attachments: attached, answerStatus }));
		if (r.ok) ids = r.value ? [r.value] : [];
		else error = r.error;
	}
	const fresh = readState(root, slug) ?? st;
	const nextLink: JiraLink = { ...(fresh.jira ?? link), attached: [...hashes], mirrored: digest, ...patch };
	nextLink.posted = [...nextLink.posted, ...ids];
	if (!error && ask) nextLink.watch = { ask, since: now(), checks: 0 };
	if (error) delete nextLink.mirrored;
	writeState(root, { ...fresh, jira: nextLink });
	if (error) return { posted: false, watch: false, note: `Jira ${link.key}: could not post the comment — ${error}` };
	return { posted: true, watch: !!ask, note: `posted to Jira ${link.key}${how}${attached.length ? ` with ${attached.join(", ")}` : ""}${failed.length ? ` (not attached: ${failed.join("; ")})` : ""}${ask ? " — answer there or here" : ""}` };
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
	const st = readState(root, slug);
	if (!st) return null;
	const h = readPlan(root, st).title;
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
			text: needsOperator(`create a ${jc.project} ${ty.type} for ${bound} and link it:\n  summary: ${summary}\n  description: ${description ? excerpt(description).replace(/\n/g, "\n    ") : "(none)"}`, "Create Jira issue?", "when the operator's last message already asked for this issue (\"create a bug\"), that is their word: re-run the same call with --confirmed now, without asking again; otherwise ask them (they may change the summary or type) and re-run with --confirmed on their yes"),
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
		`${AGENT_MARK}jira: offer the operator, in your next message: create a new ${cfg.jira.project} issue for it (run flow jira create --summary="<one line>" [--description="…"] [--type=${cfg.jira.issueTypes.join("|")}] — it previews and asks Create Jira issue?), link an existing one (flow jira link <KEY>), or go without. Do not create one unasked. When the operator's message asks for one ("create a bug"), that request is their word: run the create with --confirmed, no second question.`,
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
			return gateJiraInit(root, cfg, more, flag, bound);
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
