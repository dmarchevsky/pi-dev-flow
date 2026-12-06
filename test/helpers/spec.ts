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
