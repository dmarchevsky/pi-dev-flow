/**
 * Re-cutting a release prep after a parallel release took its number — pure text work the release gate runs on
 * the merged worktree (src/runtime/publish.ts `recutReleasePrep`). The operator's release call is a kind of step,
 * never a number: when another flow tags first, the number moves and the prep follows it without a question.
 */

/** `full` with its x.y.z core replaced, the project's own prefix and suffix kept: `v0.54.3-letta_0.34.90` +
 *  `0.54.4` → `v0.54.4-letta_0.34.90`. A version with no core is returned as the bare `core`. */
export function withVersionCore(full: string, core: string): string {
	return /\d+\.\d+\.\d+/.test(full) ? full.replace(/\d+\.\d+\.\d+/, core) : core;
}

/** The JSON indent a file was written with: a tab, or the run of spaces before its first key. */
function jsonIndent(content: string): string | number {
	const m = content.match(/^([ \t]+)"/m);
	return m ? (m[1].includes("\t") ? "\t" : m[1].length) : 2;
}

/** `content` of the version manifest `file` with its version set to `next` — the inverse of parseVersion:
 *  VERSION (the whole file), package.json (the `version` field), and TOML's first `version = "…"`. */
export function setManifestVersion(file: string, content: string, next: string): string {
	if (file.endsWith("VERSION")) return `${next}\n`;
	if (file.endsWith("package.json")) {
		const j = JSON.parse(content) as { version?: string };
		j.version = next;
		return `${JSON.stringify(j, null, jsonIndent(content))}\n`;
	}
	return content.replace(/^(version\s*=\s*")[^"]*(")/m, `$1${next}$2`);
}

/** package-lock.json with the root package's version set to `next` (top level and `packages[""]`). */
export function setLockVersion(content: string, next: string): string {
	const j = JSON.parse(content) as { version?: string; packages?: Record<string, { version?: string }> };
	j.version = next;
	if (j.packages?.[""]) j.packages[""].version = next;
	return `${JSON.stringify(j, null, jsonIndent(content))}\n`;
}

/** A file with git conflict hunks, resolved where the two sides differ only in the release literal: our side, with
 *  `ours` (our cut) read as `theirs` (the default branch's), equals their side — take theirs. Null when any hunk
 *  differs in anything else: that is a real conflict, not a moved number. */
export function resolveVersionHunks(text: string, ours: string, theirs: string): string | null {
	const lines = text.split("\n");
	const out: string[] = [];
	for (let i = 0; i < lines.length; i++) {
		if (!/^<{7}( |$)/.test(lines[i])) {
			out.push(lines[i]);
			continue;
		}
		const a: string[] = [];
		const b: string[] = [];
		let part: "a" | "base" | "b" = "a";
		let j = i + 1;
		for (; j < lines.length; j++) {
			const l = lines[j];
			if (/^\|{7}( |$)/.test(l)) part = "base";
			else if (/^={7}$/.test(l)) part = "b";
			else if (/^>{7}( |$)/.test(l)) break;
			else if (part === "a") a.push(l);
			else if (part === "b") b.push(l);
		}
		if (j >= lines.length) return null; // an unterminated hunk
		if (a.join("\n").split(ours).join(theirs) !== b.join("\n")) return null;
		out.push(...b);
		i = j;
	}
	return out.join("\n");
}

const escRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const level = (l: string) => l.match(/^#+(?=\s|\[)/)?.[0].length ?? 99;

/** The changelog after a re-cut: the default branch's changelog (`theirs`), with our release section — the one
 *  headed `ourOld` in `ours` — renamed to `next`, dated `date`, and placed directly under Unreleased (above the
 *  release that took our number). What the default branch holds under Unreleased (an unversioned flow's lines)
 *  is folded into our section, as a versioned release must (#97), leaving Unreleased empty. Null when `ours` has
 *  no section for `ourOld`. */
export function recutChangelog(ours: string, theirs: string, ourOld: string, next: string, date: string): string | null {
	const ol = ours.split("\n");
	const heading = new RegExp(`^#{1,3}\\s*\\[?v?${escRe(ourOld.replace(/^v/, ""))}(?![\\w.\\-])`);
	const at = ol.findIndex((l) => level(l) <= 3 && heading.test(l));
	if (at === -1) return null;
	const base = level(ol[at]);
	let end = at + 1;
	while (end < ol.length && level(ol[end]) > base) end++;
	const head = ol[at].split(ourOld).join(next).replace(/\d{4}-\d{2}-\d{2}/, date);
	const tl = theirs.split("\n");
	const unrel = tl.findIndex((l) => level(l) <= 3 && /^#{1,3}\s*\[?Unreleased\]?\s*$/i.test(l));
	// below Unreleased (its pending lines folded into our section), else above the newest release, else at the end
	let ins = -1;
	let pending: string[] = [];
	if (unrel !== -1) {
		ins = unrel + 1;
		while (ins < tl.length && level(tl[ins]) > level(tl[unrel])) ins++;
		pending = tl.slice(unrel + 1, ins);
		tl.splice(unrel + 1, ins - unrel - 1);
		ins = unrel + 1;
	} else ins = tl.findIndex((l) => level(l) === base);
	const ownBody = ol.slice(at + 1, end).join("\n").trimEnd();
	const folded = pending.join("\n").trim();
	const section = [head, ownBody.replace(/^\n+/, ""), folded].filter((x, i) => i === 0 || x).join("\n\n");
	if (ins === -1) return `${theirs.trimEnd()}\n\n${section}\n`;
	const before = tl.slice(0, ins).join("\n").trimEnd();
	const after = tl.slice(ins).join("\n");
	return `${before}\n\n${section}\n\n${after.replace(/^\n+/, "")}`;
}

/** The kind of step a cut made, read off the two versions: the call `next` (the playbook's versioned) re-cuts as
 *  the same step past the newest tag. */
export function stepKind(from: string | null, to: string | null): "patch" | "minor" | "major" {
	const c = (v: string | null) => v?.match(/(\d+)\.(\d+)\.(\d+)/)?.slice(1).map(Number) ?? null;
	const a = c(from);
	const b = c(to);
	if (!a || !b) return "patch";
	return b[0] > a[0] ? "major" : b[1] > a[1] ? "minor" : "patch";
}
