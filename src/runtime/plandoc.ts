/** A feature's plan as the gates, verify and Jira read it — `plan/plan.md`, or, for a flow started under playbook
 *  `specs = openspec`, the OpenSpec change in `plan/` (src/openspec.ts). One reader, so no caller hardcodes a file. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type FlowState, type PlanVerify, type SpecReq, parsePlanVerify, parseSpec } from "../core.ts";
import { type ChangeFiles, changeSpecReqs, changeTitle, changeVerify, renderChange, skipsSpecs } from "../openspec.ts";
import { planDirOf, readChange } from "./openspec.ts";

export interface PlanDoc {
	kind: "plan" | "openspec";
	/** the file the plan starts from: plan.md, or the change's proposal.md */
	main: "plan.md" | "proposal.md";
	/** the main file exists */
	exists: boolean;
	title: string | null;
	/** the plan reads as a draft (the word near its top) */
	draft: boolean;
	reqs: SpecReq[];
	verify: PlanVerify | null;
	/** the whole plan as one markdown document: plan.md, or the change rendered in reading order */
	md: string;
	/** openspec: the change's text files */
	files: ChangeFiles;
	/** openspec: skip_specs is set — no delta owed */
	skipSpecs: boolean;
}

/** An openspec flow: its plan is an OpenSpec change. Fixed at start, so a playbook switch never strands a flow. */
export const isOpenspecFlow = (st: Pick<FlowState, "specs">) => st.specs === "openspec";

export function readPlan(root: string, st: Pick<FlowState, "slug" | "specs">): PlanDoc {
	const dir = planDirOf(root, st.slug);
	if (isOpenspecFlow(st)) {
		const files = readChange(dir);
		const md = files["proposal.md"] !== undefined ? renderChange(files) : "";
		return { kind: "openspec", main: "proposal.md", exists: files["proposal.md"] !== undefined, title: changeTitle(files), draft: /\bdraft\b/i.test((files["proposal.md"] ?? "").slice(0, 400)), reqs: changeSpecReqs(files), verify: changeVerify(files), md, files, skipSpecs: skipsSpecs(files) };
	}
	const f = path.join(dir, "plan.md");
	const md = existsSync(f) ? readFileSync(f, "utf8") : "";
	return { kind: "plan", main: "plan.md", exists: existsSync(f), title: md.match(/^# (.+)$/m)?.[1]?.trim() ?? null, draft: /\bdraft\b/i.test(md.slice(0, 400)), reqs: md ? parseSpec(md).reqs : [], verify: md ? parsePlanVerify(md) : null, md, files: {}, skipSpecs: false };
}

/** The plan's main file, absolute. */
export const planMainFile = (root: string, st: Pick<FlowState, "slug" | "specs">) => path.join(planDirOf(root, st.slug), isOpenspecFlow(st) ? "proposal.md" : "plan.md");

/** Seed a new plan with a brief (a roadmap item, a Jira issue): plan.md as `# title` + brief, or the change's
 *  proposal.md with the brief under `## Why` and a .openspec.yaml. Returns false when the main file exists. */
export function seedPlan(root: string, st: Pick<FlowState, "slug" | "specs">, title: string, brief: string): boolean {
	const main = planMainFile(root, st);
	if (existsSync(main)) return false;
	if (isOpenspecFlow(st)) {
		writeFileSync(main, `# ${title}\n\n## Why\n\n${brief.trim()}\n`);
		const y = path.join(path.dirname(main), ".openspec.yaml");
		if (!existsSync(y)) writeFileSync(y, "schema: spec-driven\n");
	} else writeFileSync(main, `# ${title}\n\n${brief.trim()}\n`);
	return true;
}

/** Append a brief to a plan that already exists (a Jira issue linked after the draft began). */
export function appendToPlan(root: string, st: Pick<FlowState, "slug" | "specs">, heading: string, text: string): void {
	const main = planMainFile(root, st);
	writeFileSync(main, `${readFileSync(main, "utf8").trimEnd()}\n\n## ${heading}\n\n${text.trim()}\n`);
}
