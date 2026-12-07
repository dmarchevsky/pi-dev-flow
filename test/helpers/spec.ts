/** A plan.md the Approve? gate accepts: the spec skeleton every code plan has, with one requirement and one step. */
export function spec(o: { title?: string; body?: string; reqs?: string[]; steps?: string[]; deploy?: string; profiles?: string } = {}): string {
	const reqs = o.reqs ?? ["R1. it works"];
	const steps = o.steps ?? ["look R1: it works"];
	return [
		`# ${o.title ?? "plan"}`,
		"",
		"## Goal",
		"",
		"Do it.",
		"",
		"## Requirements",
		"",
		...reqs,
		"",
		"## Out of scope",
		"",
		"Nothing else.",
		"",
		"## Approach",
		"",
		o.body ?? "The obvious way.",
		"",
		"## Risks",
		"",
		"None.",
		"",
		"## Verify",
		"",
		"```flow-verify",
		...(o.deploy ? [`deploy = ${o.deploy}`] : []),
		...(o.profiles ? [`profiles = ${o.profiles}`] : []),
		...steps.map((s) => `- [ ] ${s}`),
		"```",
		"",
	].join("\n");
}

export const MIN_PLAN = spec();

/** An OpenSpec change (plan/ of a `specs = openspec` flow) the Approve? gate accepts: one capability, its
 *  requirements each with a scenario, and a flow-verify block naming them. Path → content. */
export function change(o: { reqs?: string[]; steps?: string[]; text?: string; cap?: string; deploy?: string; design?: string } = {}): Record<string, string> {
	const cap = o.cap ?? "ui-theme";
	const reqs = o.reqs ?? ["Theme selection"];
	const steps = o.steps ?? reqs.map((r) => `look "${r}": it works`);
	return {
		".openspec.yaml": "schema: spec-driven\n",
		"proposal.md": ["# Dark mode", "", "## Why", "", "Users want dark mode at night.", "", "## What Changes", "", "- A theme toggle", "", "## Capabilities", "", "### New Capabilities", "", `- \`${cap}\`: theme selection`, "", "## Impact", "", "The web app.", "", "## Out of scope", "", "Per-page themes.", ""].join("\n"),
		"design.md": ["# Design", "", "## Context", "", "CSS variables exist.", "", "## Decisions", "", o.design ?? "A theme context.", "", "## Risks / Trade-offs", "", "None.", ""].join("\n"),
		[`specs/${cap}/spec.md`]: [
			"## Purpose",
			"",
			"Lets users pick a light or dark look for the whole app.",
			"",
			"## ADDED Requirements",
			"",
			...reqs.flatMap((r) => [`### Requirement: ${r}`, o.text ?? `The app SHALL support ${r.toLowerCase()}.`, "", `#### Scenario: ${r} works`, "- **WHEN** the user asks for it", "- **THEN** it happens", ""]),
		].join("\n"),
		"tasks.md": ["# Tasks", "", "## 1. Build", "", "- [ ] 1.1 Add the toggle and verify with a test", "", "## Verify", "", "```flow-verify", ...(o.deploy ? [`deploy = ${o.deploy}`] : []), ...steps.map((s) => `- ${s}`), "```", ""].join("\n"),
	};
}
