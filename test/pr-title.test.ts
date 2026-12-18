import assert from "node:assert/strict";
import { test } from "node:test";
import { bodyTitle, changelogLead } from "../src/runtime/publish.ts";

test("bodyTitle: a # heading on the first line titles the PR, and the body drops it", () => {
	assert.deepEqual(bodyTitle("# Slot-lease scheduler (OLM-41)\n\n## What this delivers\nleases"), { title: "Slot-lease scheduler (OLM-41)", rest: "## What this delivers\nleases" });
	assert.deepEqual(bodyTitle("\n  # Closed heading #\n"), { title: "Closed heading", rest: "" });
	assert.equal(bodyTitle("## What changed\nx"), null, "a template's ## section is not a title");
	assert.equal(bodyTitle("intro\n# Later heading"), null, "only the first line counts");
	assert.equal(bodyTitle("#hashtag"), null);
});

test("changelogLead: the bold lead of the entry's first bullet, without its period", () => {
	const entry = "### Added\n- **Slot-lease scheduling for engines that report slots.** Lease across tool calls.\n- **Waste becomes a measured number.** More.";
	assert.equal(changelogLead(entry), "Slot-lease scheduling for engines that report slots");
	assert.equal(changelogLead("### Fixed\n- plain line\n"), null, "no bold lead, no title");
	assert.equal(changelogLead(""), null);
});
