/** Re-cutting the release prep after a parallel release took the number (src/recut.ts) and the versionSites key. */
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULTS, prepFiles } from "../src/core.ts";
import { mdToConfig, parseProjectMd } from "../src/projectmd.ts";
import { recutChangelog, resolveVersionHunks, setLockVersion, setManifestVersion, stepKind, withVersionCore } from "../src/recut.ts";

test("withVersionCore keeps the project's prefix and suffix; setManifestVersion writes each manifest shape", () => {
	assert.equal(withVersionCore("v0.54.3-letta_0.34.90", "0.54.4"), "v0.54.4-letta_0.34.90");
	assert.equal(withVersionCore("1.2.3", "1.2.4"), "1.2.4");
	assert.equal(setManifestVersion("VERSION", "v0.54.3-letta_0.34.90\n", "v0.54.4-letta_0.34.90"), "v0.54.4-letta_0.34.90\n");
	assert.equal(setManifestVersion("package.json", '{\n\t"name": "x",\n\t"version": "1.0.0"\n}\n', "1.0.1"), '{\n\t"name": "x",\n\t"version": "1.0.1"\n}\n');
	assert.equal(setManifestVersion("Cargo.toml", '[package]\nname = "x"\nversion = "0.3.0"\n\n[dependencies]\ny = { version = "1" }\n', "0.3.1"), '[package]\nname = "x"\nversion = "0.3.1"\n\n[dependencies]\ny = { version = "1" }\n');
	const lock = JSON.parse(setLockVersion('{\n  "name": "x",\n  "version": "1.0.0",\n  "packages": {\n    "": { "version": "1.0.0" },\n    "node_modules/a": { "version": "1.0.0" }\n  }\n}\n', "1.0.1"));
	assert.deepEqual([lock.version, lock.packages[""].version, lock.packages["node_modules/a"].version], ["1.0.1", "1.0.1", "1.0.0"]);
	assert.equal(stepKind("1.2.3", "1.3.0"), "minor");
	assert.equal(stepKind("v1.2.3-x", "v1.2.4-x"), "patch");
});

test("resolveVersionHunks takes main's side where the two sides differ only in the release literal", () => {
	const literal = "a\n<<<<<<< HEAD\n  image: app:${TAG:-v0.54.3-l}\n||||||| base\n  image: app:${TAG:-v0.54.2-l}\n=======\n  image: app:${TAG:-v0.54.4-l}\n>>>>>>> origin/main\nb";
	assert.equal(resolveVersionHunks(literal, "v0.54.3-l", "v0.54.4-l"), "a\n  image: app:${TAG:-v0.54.4-l}\nb");
	const code = "<<<<<<< HEAD\n  image: app:${TAG:-v0.54.3-l}\n  port: 1\n=======\n  image: app:${TAG:-v0.54.4-l}\n  port: 2\n>>>>>>> origin/main\n";
	assert.equal(resolveVersionHunks(code, "v0.54.3-l", "v0.54.4-l"), null, "a hunk that differs in anything else is a real conflict");
	assert.equal(resolveVersionHunks("<<<<<<< HEAD\nx\n=======\n", "a", "b"), null, "an unterminated hunk");
});

test("recutChangelog renames our section to the new number above the release that took ours, folding main's pending lines", () => {
	const ours = "# Changelog\n\n## [Unreleased]\n\n## [v0.54.3-l] - 2026-12-05\n\n### Fixed\n- ours\n\n## [v0.54.2-l] - 2026-12-04\n\n- old\n";
	const main = "# Changelog\n\n## [Unreleased]\n\n- an unversioned flow\n\n## [v0.54.3-l] - 2026-12-05\n\n- theirs\n\n## [v0.54.2-l] - 2026-12-04\n\n- old\n";
	assert.equal(
		recutChangelog(ours, main, "v0.54.3-l", "v0.54.4-l", "2026-12-06"),
		"# Changelog\n\n## [Unreleased]\n\n## [v0.54.4-l] - 2026-12-06\n\n### Fixed\n- ours\n\n- an unversioned flow\n\n## [v0.54.3-l] - 2026-12-05\n\n- theirs\n\n## [v0.54.2-l] - 2026-12-04\n\n- old\n",
	);
	assert.equal(recutChangelog("# C\n\n## [1.0.1]\n\n- ours\n", "# C\n\n## [1.0.1]\n\n- theirs\n", "1.0.1", "1.0.2", "2026-12-06"), "# C\n\n## [1.0.2]\n\n- ours\n\n## [1.0.1]\n\n- theirs\n", "no Unreleased: above the newest release");
	assert.equal(recutChangelog("# C\n", "# C\n", "1.0.1", "1.0.2", "2026-12-06"), null, "no section of ours to move");
});

test("versionSites parses as a list and its files are release prep", () => {
	const cfg = mdToConfig(parseProjectMd("## pre-release\n```flow\nversionFile = VERSION\nversionSites = docker/compose.yml, README.md\n```\n"));
	assert.deepEqual(cfg.versioning.sites, ["docker/compose.yml", "README.md"]);
	assert.ok(prepFiles({ ...DEFAULTS, ...cfg }).has("docker/compose.yml"));
	assert.ok(!prepFiles(DEFAULTS).has("docker/compose.yml"));
});
