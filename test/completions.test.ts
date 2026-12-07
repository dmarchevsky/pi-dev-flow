import assert from "node:assert/strict";
import { test } from "node:test";
import { flowCompletions } from "../src/completions.ts";
import { GATE_HELP } from "../src/runtime/base.ts";

test("/flow completes its subcommands, board first, with a description each", () => {
	const all = flowCompletions("")!;
	assert.equal(all[0].value, "board");
	assert.ok(all.every((i) => i.description), "every item says what it does");
	assert.deepEqual(flowCompletions("bo")!.map((i) => i.value), ["board"]);
	assert.deepEqual(flowCompletions("re")!.map((i) => i.label), ["review", "release", "reflect", "roadmap"].filter((w) => w.startsWith("re")));
	assert.deepEqual(flowCompletions("RE")!.map((i) => i.label), flowCompletions("re")!.map((i) => i.label), "case does not matter");
});

test("a subcommand with words of its own ends with a space, and completes its second word as the whole argument", () => {
	assert.deepEqual(flowCompletions("ji"), [{ value: "jira ", label: "jira", description: flowCompletions("ji")![0].description }]);
	assert.deepEqual(flowCompletions("jira ")!.map((i) => i.value), ["jira login", "jira init", "jira status", "jira link", "jira unlink", "jira create", "jira check"]);
	assert.deepEqual(flowCompletions("jira in")!.map((i) => i.value), ["jira init"]);
	assert.deepEqual(flowCompletions("bump m")!.map((i) => i.value), ["bump minor", "bump major"]);
});

test("nothing to offer: no list", () => {
	assert.equal(flowCompletions("zzz"), null);
	assert.equal(flowCompletions("status "), null, "no second word to suggest");
	assert.equal(flowCompletions("jira init --project=X"), null, "past the second word");
	assert.equal(flowCompletions("board"), null, "typed in full: Enter runs it");
	assert.equal(flowCompletions("jira init"), null);
});

test("every completed word is a real gate or subcommand (the reference names it)", () => {
	for (const top of flowCompletions("")!) {
		if (top.label === "board") continue; // the extension's own: never a gate the agent runs
		assert.match(GATE_HELP, new RegExp(`(^|\\| )${top.label.replace(/[-]/g, "\\-")}\\b`), `${top.label} is a gate`);
		for (const sub of flowCompletions(top.value.endsWith(" ") ? top.value : `${top.value} `) ?? []) {
			const word = sub.label;
			if (top.label === "jira" && word === "login") continue; // handled by the command before the gates
			assert.ok(GATE_HELP.includes(word), `${top.label} ${word} is named in the reference`);
		}
	}
});
