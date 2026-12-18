/**
 * An OpenSpec change as a dev-flow plan (playbook `specs = openspec`): `.dev-flow/<slug>/plan/` holds the change
 * — proposal.md, design.md, tasks.md, specs/<capability>/spec.md (deltas), .openspec.yaml, mockups/ — and the
 * committed baseline lives in `openspec/specs/`. Pure: parsing, the gate's own checks, and the renders Jira gets.
 * Running the openspec CLI (validate, archive) is src/runtime/openspec.ts.
 */
import path from "node:path";
import { parsePlanVerify, type PlanVerify, type SpecReq } from "./core.ts";

/** A change's text files, path relative to plan/ (forward slashes) → content. Images and mockup HTML are not here. */
export type ChangeFiles = Record<string, string>;

/** The files of a change, in the order a person reads them. Delta specs go between design and tasks. */
export const CHANGE_DOCS = ["proposal.md", "design.md", "tasks.md"] as const;

export type DeltaOp = "ADDED" | "MODIFIED" | "REMOVED" | "RENAMED";

/** One requirement a delta spec touches. `name` is the header after `### Requirement:` (for RENAMED, the new name). */
export interface DeltaReq {
	cap: string;
	op: DeltaOp;
	name: string;
	/** the whole block, trimmed: header, description, scenarios */
	block: string;
	scenarios: number;
	/** RENAMED: the old name */
	from?: string;
}

/** A plan file that is a change file: markdown or the change's .openspec.yaml, not a mockup. */
export const isChangeText = (rel: string) => !rel.startsWith("mockups/") && (/\.md$/i.test(rel) || rel === ".openspec.yaml");

/** `specs/<cap>/spec.md` → `<cap>` (a nested `identity/user-auth` stays whole); null for any other path. */
export function deltaCap(rel: string): string | null {
	const m = rel.match(/^specs\/(.+)\/spec\.md$/);
	return m ? m[1] : null;
}

/** The requirement blocks of one delta spec, under `## ADDED|MODIFIED|REMOVED|RENAMED Requirements`. Fenced code
 *  does not count. A RENAMED section lists `- FROM: ### Requirement: a` / `- TO: ### Requirement: b` pairs. */
export function parseDelta(cap: string, md: string): DeltaReq[] {
	const out: DeltaReq[] = [];
	let op: DeltaOp | null = null;
	let cur: DeltaReq | null = null;
	let lines: string[] = [];
	let fence: string | null = null;
	let renameFrom: string | null = null;
	const close = () => {
		if (cur) {
			cur.block = lines.join("\n").trim();
			out.push(cur);
		}
		cur = null;
		lines = [];
	};
	for (const line of md.split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
		if (!fence && !f) {
			const sec = line.match(/^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\b/i);
			if (sec) {
				close();
				op = sec[1].toUpperCase() as DeltaOp;
				continue;
			}
			if (/^##\s/.test(line)) {
				close();
				op = null;
				continue;
			}
			if (op === "RENAMED") {
				const from = line.match(/^\s*-?\s*FROM:\s*`?(?:###\s*)?Requirement:\s*(.+?)`?\s*$/i);
				const to = line.match(/^\s*-?\s*TO:\s*`?(?:###\s*)?Requirement:\s*(.+?)`?\s*$/i);
				if (from) renameFrom = from[1].trim();
				else if (to && renameFrom) {
					out.push({ cap, op, name: to[1].trim(), from: renameFrom, block: `RENAMED: ${renameFrom} → ${to[1].trim()}`, scenarios: 0 });
					renameFrom = null;
				}
				continue;
			}
			const req = op && line.match(/^###\s+Requirement:\s*(.+?)\s*$/);
			if (req) {
				close();
				cur = { cap, op: op!, name: req[1], block: "", scenarios: 0 };
			} else if (cur && /^####\s+Scenario:/.test(line)) (cur as DeltaReq).scenarios++;
		}
		if (cur) lines.push(line);
	}
	close();
	return out;
}

/** Every requirement the change's delta specs touch, in file order. */
export function changeReqs(files: ChangeFiles): DeltaReq[] {
	return Object.keys(files)
		.filter((f) => deltaCap(f))
		.sort()
		.flatMap((f) => parseDelta(deltaCap(f)!, files[f]));
}

/** `skip_specs: true` in the change's .openspec.yaml: no behavior changes, so no delta spec is owed. */
export const skipsSpecs = (files: ChangeFiles) => /^\s*skip_specs\s*:\s*true\s*$/im.test(files[".openspec.yaml"] ?? "");

/** A requirement's id for drift and Verified?: `<cap>/<name>`. */
export const reqId = (r: Pick<DeltaReq, "cap" | "name">) => `${r.cap}/${r.name}`;

/** The change's requirements as SpecReqs (id `cap/name`, text the whole block) — what Approve? records and drift
 *  compares. A REMOVED requirement is one too: dropping it after Approve? is a change the operator never saw. */
export function changeSpecReqs(files: ChangeFiles): SpecReq[] {
	return changeReqs(files).map((r) => ({ id: reqId(r), text: `${r.op}: ${r.block.replace(/\s+/g, " ").trim()}`, midStage: /\(added mid-stage\)/i.test(r.block) }));
}

/** The requirements a verify step's quoted reference names: `"Theme selection"` (case-insensitive) or
 *  `"ui-theme/Theme selection"`. More than one match means the name is ambiguous across capabilities. */
export function resolveReqRef(ref: string, reqs: DeltaReq[]): DeltaReq[] {
	const r = ref.trim().toLowerCase();
	const full = reqs.filter((q) => reqId(q).toLowerCase() === r);
	return full.length ? full : reqs.filter((q) => q.name.toLowerCase() === r);
}

/** The change's flow-verify block: tasks.md's, else design.md's. */
export function changeVerify(files: ChangeFiles): PlanVerify | null {
	return parsePlanVerify(files["tasks.md"] ?? "") ?? parsePlanVerify(files["design.md"] ?? "");
}

/** tasks.md's checkbox tasks outside fenced code (the flow-verify steps carry no box), and the ones still open. */
export function taskProgress(files: ChangeFiles): { total: number; open: string[] } {
	const open: string[] = [];
	let total = 0;
	let fence: string | null = null;
	for (const line of (files["tasks.md"] ?? "").split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) {
			fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
			continue;
		}
		if (fence) continue;
		const t = line.match(/^\s*[-*+]\s+\[([ xX])\]\s+(.*)$/);
		if (!t) continue;
		total++;
		if (t[1] === " ") open.push(t[2].trim());
	}
	return { total, open };
}

/** "N of M tasks open in tasks.md: …", or "" when every task is ticked. */
export function openTasksNote(files: ChangeFiles): string {
	const { total, open } = taskProgress(files);
	if (!open.length) return "";
	return `${open.length} of ${total} task${total > 1 ? "s" : ""} open in plan/tasks.md: ${open.slice(0, 5).join("; ")}${open.length > 5 ? ` +${open.length - 5}` : ""}`;
}

/** The change's title: proposal.md's `# ` heading, else null. */
export const changeTitle = (files: ChangeFiles): string | null => (files["proposal.md"] ?? "").match(/^# (.+)$/m)?.[1]?.trim() ?? null;

/** `##` headings outside fenced code. */
function headings(md: string): string[] {
	const out: string[] = [];
	let fence: string | null = null;
	for (const line of md.split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) {
			fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
			continue;
		}
		const h = !fence && line.match(/^##\s+(.+?)\s*#*\s*$/);
		if (h) out.push(h[1]);
	}
	return out;
}

/** The sections a code plan's change holds — the gate checks they are there, not what they say. */
export const CHANGE_SECTIONS: Record<string, string[]> = {
	"proposal.md": ["Why", "What Changes", "Out of scope"],
	"design.md": ["Decisions", "Risks"],
};

/** What a code plan's change lacks to be approved, beyond what `openspec validate` checks: the files and sections
 *  dev-flow reads, and a flow-verify block whose every step has a kind and covers every ADDED and MODIFIED
 *  requirement by name. `warn` advises without refusing. */
export function changeErrors(files: ChangeFiles, opts: { baseline?: boolean } = {}): { errors: string[]; warn: string[] } {
	const errors: string[] = [];
	const warn: string[] = [];
	if (opts.baseline) {
		// a capture describes the code as it is: it adds what the baseline lacks and changes nothing it holds
		const other = changeReqs(files).filter((r) => r.op !== "ADDED");
		if (other.length) errors.push(`a baseline capture only ADDs requirements — ${other.map((r) => `${r.op} "${reqId(r)}"`).join(", ")}: a change to existing behavior is a feature flow of its own`);
		if (skipsSpecs(files)) errors.push("a baseline capture with skip_specs captures nothing — remove skip_specs from plan/.openspec.yaml and add the requirements");
	}
	for (const [file, want] of Object.entries(CHANGE_SECTIONS)) {
		if (files[file] === undefined) {
			errors.push(`plan/${file} is missing — a code plan's change has proposal.md (${CHANGE_SECTIONS["proposal.md"].map((s) => `## ${s}`).join(", ")}), design.md (${CHANGE_SECTIONS["design.md"].map((s) => `## ${s}`).join(", ")}), tasks.md with the flow-verify block, and a delta spec per capability (the plan stage guide has the skeletons)`);
			continue;
		}
		const hs = headings(files[file]).map((h) => h.toLowerCase());
		const missing = want.filter((w) => !hs.some((h) => h.startsWith(w.toLowerCase())));
		if (missing.length) errors.push(`plan/${file} lacks ${missing.map((m) => `## ${m}`).join(", ")}`);
	}
	if (!changeTitle(files)) errors.push("plan/proposal.md has no `# <title>` line — the title names the change on Jira and in the PR");
	if (files["tasks.md"] === undefined) errors.push("plan/tasks.md is missing — numbered tasks (`- [ ] 1.1 …`), then `## Verify` with the flow-verify block");
	const reqs = changeReqs(files);
	// a change that only rewrites a capability's context sections (## Purpose, ## Where it lives) changes no
	// requirement: like skip_specs, its verify steps name none
	const skip = skipsSpecs(files) || (!reqs.length && changeContext(files).size > 0);
	const prep = prepTasks(files);
	if (prep.length)
		errors.push(`plan/tasks.md holds release prep — ${prep.slice(0, 3).map((t) => `"${t.slice(0, 70)}"`).join(", ")}${prep.length > 3 ? ` +${prep.length - 3}` : ""}: the changelog, the version, the fold and the release are the gates' (Release? and flow release check them), and a task for them cannot be ticked before pre-release while flow spec sync refuses an open one — drop them from tasks.md`);
	if (!reqs.length && !skip)
		errors.push("the change has no delta spec — write specs/<capability>/spec.md with ## ADDED|MODIFIED|REMOVED Requirements (reuse an existing capability's exact path from openspec/specs/), or, when no behavior changes, set skip_specs: true in plan/.openspec.yaml");
	const named = new Map<string, number>();
	for (const r of reqs) named.set(reqId(r).toLowerCase(), (named.get(reqId(r).toLowerCase()) ?? 0) + 1);
	for (const [id, n] of named)
		if (n > 1) {
			const same = reqs.filter((r) => reqId(r).toLowerCase() === id);
			errors.push(`${reqId(same[0])} appears ${n} times across the delta specs (${same.map((r) => r.op).join(", ")} in specs/${same[0].cap}/spec.md) — one block per requirement: keep one, and after a RENAMED write no MODIFIED or REMOVED block of the old name`);
		}
	const v = changeVerify(files);
	if (!v) {
		errors.push("the change has no flow-verify block — tasks.md ends with ## Verify holding a fenced ```flow-verify block: deploy = none|app|full and one `- <kind> \"<requirement>\": …` step per check (no `[ ]` box: OpenSpec would count it as a task)");
		return { errors, warn };
	}
	if (v.errors.length) errors.push(`the change's flow-verify block: ${v.errors.join("; ")}`);
	if (!v.items.length) {
		errors.push("the change's flow-verify block lists no steps — one `- <kind> \"<requirement>\": …` line per check");
		return { errors, warn };
	}
	const untyped = v.items.filter((i) => !i.typed);
	if (untyped.length) errors.push(`${untyped.length} verify step(s) have no kind — start each with run, test, look or defer and the requirements it proves (- look "Theme selection": …): ${untyped.slice(0, 3).map((i) => `"${i.text.slice(0, 60)}"`).join(", ")}`);
	const typed = v.items.filter((i) => i.typed);
	if (!skip) {
		const noReq = typed.filter((i) => !i.reqs.length);
		if (noReq.length) errors.push(`verify step(s) name no requirement — ${noReq.slice(0, 3).map((i) => `"${i.text.slice(0, 60)}"`).join(", ")}: write the quoted requirement names after the kind (look "Theme selection", "Theme persistence": …)`);
	}
	const covered = new Set<string>();
	for (const i of typed)
		for (const ref of i.reqs) {
			const hit = resolveReqRef(ref, reqs);
			if (!hit.length) errors.push(`verify step names "${ref}", which no delta spec has as a requirement (### Requirement: ${ref})`);
			// a duplicate block inside one capability is reported once above; "<capability>/…" would not tell it apart
			else if (hit.length > 1 && new Set(hit.map((h) => reqId(h).toLowerCase())).size === 1) covered.add(reqId(hit[0]));
			else if (hit.length > 1) errors.push(`verify step names "${ref}", which ${hit.map(reqId).join(" and ")} share — write "<capability>/${ref}"`);
			else covered.add(reqId(hit[0]));
		}
	const owed = reqs.filter((r) => (r.op === "ADDED" || r.op === "MODIFIED") && !covered.has(reqId(r))).map((r) => `"${reqId(r)}"`);
	if (owed.length) errors.push(`${owed.join(", ")} ha${owed.length > 1 ? "ve" : "s"} no verify step — every ADDED or MODIFIED requirement is proven by a run, test or look step, or named in a defer step that says why it cannot be checked here`);
	for (const i of typed.filter((x) => x.kind === "defer" && !x.why)) errors.push(`defer step "${i.text.slice(0, 60)}" says not why — write it in brackets: defer "Theme sync" (needs your account): …`);
	for (const i of typed.filter((x) => (x.kind === "run" || x.kind === "test") && !x.text)) errors.push(`${i.kind} step has no ${i.kind === "run" ? "command" : "test"}`);
	if (opts.baseline && typed.some((i) => i.kind === "look"))
		warn.push("a baseline capture proves what the code already does — prefer run and test steps (the gate reruns them); keep looks for what only a person can see");
	if (typed.length && typed.every((i) => i.kind === "look" || i.kind === "defer"))
		warn.push("every verify step is a look or a defer — where a command or a test can prove a requirement, make it a run or test step: the gate checks those itself, every time");
	// one mistake, one line: a step that names a missing requirement twice printed it twice (six identical lines once)
	return { errors: [...new Set(errors)], warn };
}

/** The change as one markdown document, the way a person reads it: the proposal (its title kept as the
 *  document's), then design, each delta spec, tasks, and anything else the change holds. */
export function renderChange(files: ChangeFiles): string {
	const parts: string[] = [];
	const proposal = files["proposal.md"];
	if (proposal !== undefined) parts.push(proposal.trim());
	if (files["design.md"] !== undefined) parts.push(`## Design\n\n${demote(files["design.md"])}`);
	for (const f of Object.keys(files).filter((x) => deltaCap(x)).sort()) parts.push(`## Spec delta: ${deltaCap(f)}\n\n${demote(rebaseImages(f, files[f]))}`);
	if (files["tasks.md"] !== undefined) parts.push(`## Tasks\n\n${demote(files["tasks.md"])}`);
	for (const f of Object.keys(files).filter((x) => x.endsWith(".md") && !(CHANGE_DOCS as readonly string[]).includes(x) && !deltaCap(x)).sort()) parts.push(`## ${f}\n\n${demote(rebaseImages(f, files[f]))}`);
	return `${parts.join("\n\n")}\n`;
}

/** A nested file's relative image refs, rewritten relative to plan/: the rendered change is one document read from
 *  plan/, so `![x](../../mockups/a.png)` in specs/ui/spec.md becomes `mockups/a.png`. URLs and absolute paths stay. */
function rebaseImages(file: string, md: string): string {
	const dir = path.posix.dirname(file);
	if (dir === ".") return md;
	return md.replace(/(!\[[^\]]*\]\(\s*<?)([^\s)>]+)/g, (m, pre: string, ref: string) => {
		if (/^[a-z][\w+.-]*:/i.test(ref) || ref.startsWith("/") || ref.startsWith("#")) return m;
		const rel = path.posix.normalize(path.posix.join(dir, ref));
		return rel.startsWith("../") ? m : `${pre}${rel}`;
	});
}

/** A document's headings one level down, its own `# title` dropped — it becomes a section of renderChange's
 *  document. Fenced code is left alone. */
function demote(md: string): string {
	let fence: string | null = null;
	const out: string[] = [];
	for (const line of md.trim().split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
		if (!fence && !f) {
			if (/^#\s/.test(line)) continue;
			if (/^#{2,5}\s/.test(line)) {
				out.push(`#${line}`);
				continue;
			}
		}
		out.push(line);
	}
	return out.join("\n").trim();
}

/** Every change file in one markdown file, exact: a `### <path>` heading and the content in a fence longer than
 *  any it holds. Attached to the Jira issue, it is the change's copy of record once the feature folder is gone. */
export function bundleChange(slug: string, files: ChangeFiles): string {
	const out = [`# OpenSpec change: ${slug}`, "", "Every file of the change, verbatim. Restore one by writing its block to `<path>` under `openspec/changes/" + slug + "/`.", ""];
	for (const f of Object.keys(files).sort()) {
		const longest = Math.max(2, ...[...files[f].matchAll(/`{3,}/g)].map((m) => m[0].length));
		const fence = "`".repeat(longest + 1);
		out.push(`### ${f}`, "", `${fence}${f.endsWith(".md") ? "markdown" : "yaml"}`, files[f].replace(/\n$/, ""), fence, "");
	}
	return out.join("\n");
}

/** A baseline spec's requirement blocks by name (`### Requirement: <name>` to the next heading of that level or
 *  higher). Fenced code does not count. */
export function baselineBlocks(md: string): Map<string, string> {
	const out = new Map<string, string>();
	let name: string | null = null;
	let lines: string[] = [];
	let fence: string | null = null;
	const close = () => {
		if (name !== null) out.set(name, lines.join("\n").trim());
		name = null;
		lines = [];
	};
	for (const line of md.split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
		if (!fence && !f) {
			const req = line.match(/^###\s+Requirement:\s*(.+?)\s*$/);
			if (req) {
				close();
				name = req[1];
			} else if (/^#{1,3}\s/.test(line)) close();
		}
		if (name !== null) lines.push(line);
	}
	close();
	return out;
}

/** The baseline requirements a change rewrites or drops (MODIFIED, REMOVED, a RENAMED's old name), as
 *  `<cap>/<name>` — the ones another flow's fold can change under it. */
export function touchedBaselineIds(files: ChangeFiles): { cap: string; name: string; id: string }[] {
	return changeReqs(files)
		.filter((r) => r.op !== "ADDED")
		.map((r) => {
			const name = r.op === "RENAMED" ? (r.from ?? r.name) : r.name;
			return { cap: r.cap, name, id: `${r.cap}/${name}` };
		});
}

/** The sections of a delta spec that are not requirement deltas: `## Purpose`, `## Where it lives` and any other
 *  `## <heading>` outside `## ADDED|MODIFIED|REMOVED|RENAMED Requirements` (and outside fenced code). The CLI
 *  carries none of them into an existing spec (and `--strict` refuses all but Purpose), so dev-flow does: spec sync
 *  writes each over the baseline section of the same name. `body` is the text under the heading, trimmed. */
export interface ContextSection {
	heading: string;
	body: string;
}

const DELTA_HEADING = /^##\s+(ADDED|MODIFIED|REMOVED|RENAMED)\s+Requirements\b/i;

/** Split a delta spec into its context sections and the rest (what the CLI is given). A leading `# title` and the
 *  text before the first `##` stay with the rest. */
export function splitContext(md: string): { context: ContextSection[]; rest: string } {
	const context: ContextSection[] = [];
	const rest: string[] = [];
	let cur: { heading: string; lines: string[] } | null = null;
	let fence: string | null = null;
	const close = () => {
		if (cur) context.push({ heading: cur.heading, body: cur.lines.join("\n").trim() });
		cur = null;
	};
	for (const line of md.split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
		if (!fence && !f && /^##\s/.test(line)) {
			close();
			const h = line.replace(/^##\s+/, "").replace(/\s*#*\s*$/, "").trim();
			if (!DELTA_HEADING.test(line) && !/^requirements$/i.test(h)) {
				cur = { heading: h, lines: [] };
				continue;
			}
		}
		if (cur) cur.lines.push(line);
		else rest.push(line);
	}
	close();
	return { context: context.filter((c) => c.body), rest: rest.join("\n").replace(/\n{3,}/g, "\n\n") };
}

/** Every delta spec's context sections, by capability (only capabilities that carry one). */
export function changeContext(files: ChangeFiles): Map<string, ContextSection[]> {
	const out = new Map<string, ContextSection[]>();
	for (const f of Object.keys(files).sort()) {
		const cap = deltaCap(f);
		if (!cap) continue;
		const { context } = splitContext(files[f]);
		if (context.length) out.set(cap, context);
	}
	return out;
}

/** The change as the CLI sees it: delta specs without their context sections. */
export function cliChange(files: ChangeFiles): ChangeFiles {
	const out: ChangeFiles = {};
	for (const [f, text] of Object.entries(files)) out[f] = deltaCap(f) ? splitContext(text).rest : text;
	return out;
}

/** A baseline spec with each context section written over the section of the same name (case-insensitive), or,
 *  when it has none, inserted before `## Requirements` (else appended). The spec's other text is untouched. */
export function applyContext(spec: string, sections: ContextSection[]): string {
	let lines = spec.replace(/\s+$/, "").split("\n");
	for (const s of sections) {
		const want = s.heading.toLowerCase();
		let start = -1;
		let end = lines.length;
		let req = -1;
		let fence: string | null = null;
		for (let i = 0; i < lines.length; i++) {
			const f = lines[i].match(/^\s{0,3}(`{3,}|~{3,})/);
			if (f) fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
			if (fence || f || !/^#{1,2}\s/.test(lines[i])) continue;
			const h = lines[i].replace(/^#{1,2}\s+/, "").replace(/\s*#*\s*$/, "").trim().toLowerCase();
			if (start >= 0) {
				end = i;
				break;
			}
			if (/^##\s/.test(lines[i]) && h === want) start = i;
			else if (/^##\s/.test(lines[i]) && h === "requirements" && req < 0) req = i;
		}
		const block = [`## ${s.heading}`, "", ...s.body.split("\n"), ""];
		if (start >= 0) lines = [...lines.slice(0, start), ...block, ...lines.slice(end)];
		else if (req >= 0) lines = [...lines.slice(0, req), ...block, ...lines.slice(req)];
		else lines = [...lines, "", ...block];
	}
	return `${lines.join("\n").replace(/\n{3,}/g, "\n\n").replace(/\s+$/, "")}\n`;
}

/** What a fold reads: the delta specs and .openspec.yaml. A ticked task or a reworded proposal leaves it alone, so
 *  the fold `flow spec sync` made still stands; a changed delta is a new digest. */
export function foldFiles(files: ChangeFiles): ChangeFiles {
	const out: ChangeFiles = {};
	for (const f of Object.keys(files)) if (deltaCap(f) || f === ".openspec.yaml") out[f] = files[f];
	return out;
}

/** A task that is release prep: the changelog, the version, the fold, the release itself. The gates own those
 *  (Release? checks the changelog and version, release refuses an unfolded change), and they cannot be ticked
 *  before pre-release — yet spec sync refuses while any task is open and Verified? lists them as owed. */
const PREP_TASK = /\bCHANGELOG\b|\[Unreleased\]|\bflow\s+(?:spec\s+sync|release|finish)\b|\b(?:bump|cut)\s+(?:the\s+)?(?:version|release)\b|\bversion\s+bump\b|\brelease\s+notes\b/i;

/** tasks.md's tasks (ticked or not) that are release prep — Approve? refuses them. */
export function prepTasks(files: ChangeFiles): string[] {
	const out: string[] = [];
	let fence: string | null = null;
	for (const line of (files["tasks.md"] ?? "").split("\n")) {
		const f = line.match(/^\s{0,3}(`{3,}|~{3,})/);
		if (f) {
			fence = fence ? (f[1][0] === fence ? null : fence) : f[1][0];
			continue;
		}
		if (fence) continue;
		const t = line.match(/^\s*[-*+]\s+\[[ xX]\]\s+(.*)$/);
		if (t && PREP_TASK.test(t[1])) out.push(t[1].trim());
	}
	return out;
}

/** The capabilities the change creates (a delta spec whose capability the baseline lacks), each with the baseline
 *  capabilities whose name shares a word with it — a new capability next to a close one is usually a requirement
 *  that belongs in the existing spec. */
export function newCapabilities(files: ChangeFiles, baselineCaps: string[]): { cap: string; near: string[] }[] {
	const have = new Set(baselineCaps);
	const words = (c: string) => new Set(c.toLowerCase().split(/[^a-z0-9]+/).filter((w) => w.length > 2).map((w) => w.replace(/(?:ing|ion|s)$/, "")));
	const out: { cap: string; near: string[] }[] = [];
	for (const f of Object.keys(files).sort()) {
		const cap = deltaCap(f);
		if (!cap || have.has(cap)) continue;
		const mine = words(cap);
		out.push({ cap, near: baselineCaps.filter((b) => [...words(b)].some((w) => mine.has(w))) });
	}
	return out;
}
