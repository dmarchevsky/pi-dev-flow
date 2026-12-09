/** Running the OpenSpec CLI for an openspec project (playbook `specs = openspec`). The change lives in
 *  `.dev-flow/<slug>/plan/`; the CLI only knows `<repo>/openspec/changes/<id>/`, so every run stages a copy
 *  there (gitignored) — in a scratch tree to validate, in the worktree to fold the deltas into the baseline. */
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { listFiles, sq } from "../core.ts";
import { type ChangeFiles, newCapabilities, applyContext, baselineBlocks, changeContext, changeReqs, cliChange, foldFiles, isChangeText, skipsSpecs, touchedBaselineIds } from "../openspec.ts";
import { featDir, sh } from "./base.ts";

/** The CLI's env: no telemetry, no update check — dev-flow pins the version it runs. */
const ENV = { OPENSPEC_TELEMETRY: "0", OPENSPEC_NO_UPDATE_CHECK: "1", DO_NOT_TRACK: "1", NO_COLOR: "1" };

/** The bundled CLI (`node <bin>`), else an `openspec` on PATH. */
export function openspecCommand(): string {
	try {
		const req = createRequire(import.meta.url);
		// the package exports only its entry (dist/index.js); bin/ sits beside dist/
		const main = req.resolve("@fission-ai/openspec");
		const bin = path.join(path.dirname(main), "..", "bin", "openspec.js");
		if (existsSync(bin)) return `${sq(process.execPath)} ${sq(bin)}`;
	} catch {
		/* not installed beside dev-flow */
	}
	return "openspec";
}

export const openspecSeams = { command: openspecCommand };

export async function runOpenspec(args: string, cwd: string, timeoutMs = 120_000): Promise<{ ok: boolean; out: string }> {
	return sh(`${openspecSeams.command()} ${args}`, cwd, timeoutMs, ENV);
}

/** The first JSON object in the CLI's output (it shares the stream with stderr notices), or null. */
export function jsonOf<T>(out: string): T | null {
	const a = out.indexOf("{");
	const b = out.lastIndexOf("}");
	if (a < 0 || b < a) return null;
	try {
		return JSON.parse(out.slice(a, b + 1)) as T;
	} catch {
		return null;
	}
}

export const planDirOf = (root: string, slug: string) => path.join(featDir(root, slug), "plan");

/** The change's text files (markdown and .openspec.yaml; mockups left out), path → content. */
export function readChange(planDir: string): ChangeFiles {
	const out: ChangeFiles = {};
	for (const f of listFiles(planDir).filter(isChangeText).sort()) out[f] = readFileSync(path.join(planDir, f), "utf8");
	return out;
}

/** The change's identity: its text files' names and contents. A changed delta, task or proposal is a new digest. */
export function changeDigest(files: ChangeFiles): string {
	const h = createHash("sha1");
	for (const f of Object.keys(files).sort()) h.update(`\0${f}\0`).update(files[f]);
	return h.digest("hex").slice(0, 12);
}

/** What `flow spec sync` folded: the digest of the delta specs and .openspec.yaml only — ticking a task or rewording
 *  the proposal after the fold leaves the fold standing. */
export const foldDigest = (files: ChangeFiles): string => changeDigest(foldFiles(files));

/** A change that only rewrites context sections: no requirement delta for the CLI to check or fold. */
const contextOnly = (files: ChangeFiles) => !skipsSpecs(files) && !changeReqs(files).length && changeContext(files).size > 0;

/** Copy the change to `<into>/openspec/changes/<slug>/`, replacing what a previous run left there; a change with
 *  no .openspec.yaml gets the default schema's. */
export function stageChange(files: ChangeFiles, slug: string, into: string): string {
	const dir = path.join(into, "openspec", "changes", slug);
	rmSync(dir, { recursive: true, force: true });
	for (const [f, text] of Object.entries(files)) {
		mkdirSync(path.dirname(path.join(dir, f)), { recursive: true });
		writeFileSync(path.join(dir, f), text);
	}
	if (!files[".openspec.yaml"]) writeFileSync(path.join(dir, ".openspec.yaml"), "schema: spec-driven\n");
	return dir;
}

interface ValidateJson {
	items?: { id: string; valid: boolean; issues?: { level: string; path?: string; message: string }[] }[];
}

/** `openspec validate <slug> --strict` over the change against the main checkout's baseline, in a scratch tree
 *  (`.dev-flow/<slug>/openspec-stage/`): the repo's own openspec/changes/ is never written. Errors are the
 *  gate's refusals; a CLI that cannot run is one too, never a pass. */
export async function validateChange(root: string, slug: string, files: ChangeFiles): Promise<string[]> {
	const scratch = path.join(featDir(root, slug), "openspec-stage");
	rmSync(scratch, { recursive: true, force: true });
	mkdirSync(path.join(scratch, "openspec", "specs"), { recursive: true });
	try {
		const cfgFile = path.join(root, "openspec", "config.yaml");
		writeFileSync(path.join(scratch, "openspec", "config.yaml"), existsSync(cfgFile) ? readFileSync(cfgFile, "utf8") : "schema: spec-driven\n");
		const specs = path.join(root, "openspec", "specs");
		if (existsSync(specs)) cpSync(specs, path.join(scratch, "openspec", "specs"), { recursive: true });
		// context sections are dev-flow's to fold (the CLI refuses them under --strict); a change of nothing else has
		// no requirement delta for the CLI to check
		if (contextOnly(files)) return [];
		stageChange(cliChange(files), slug, scratch);
		const r = await runOpenspec(`validate ${sq(slug)} --type change --strict --json --no-interactive`, scratch);
		const j = jsonOf<ValidateJson>(r.out);
		const item = j?.items?.find((i) => i.id === slug);
		if (!item) return [`openspec validate could not run — ${r.out.split("\n").filter(Boolean).slice(-3).join(" · ") || "no output"} (the CLI ships with dev-flow as @fission-ai/openspec; reinstall dev-flow, or put openspec on PATH)`];
		if (item.valid) return [];
		const issues = item.issues ?? [];
		return issues.length ? issues.map((i) => `openspec validate: ${i.path ? `specs/${i.path.replace(/^specs\//, "")}: ` : ""}${i.message}${i.level === "ERROR" ? "" : ` (${i.level.toLowerCase()}, refused under --strict)`}`) : ["openspec validate: the change is not valid (no issue named)"];
	} finally {
		rmSync(scratch, { recursive: true, force: true });
	}
}

interface ArchiveJson {
	archive?: { archivedAs?: string; specsUpdated?: boolean; totals?: Record<string, number> };
}

/** Fold the change's deltas into `<wt>/openspec/specs/` with `openspec archive`, then remove the staged and the
 *  archived copies: the change's record is the Jira issue and the feature folder, never openspec/changes/. */
export async function archiveInto(wt: string, slug: string, files: ChangeFiles, skipSpecs: boolean): Promise<{ ok: true; totals: Record<string, number> } | { ok: false; error: string }> {
	if (!existsSync(path.join(wt, "openspec", "config.yaml"))) return { ok: false, error: "the worktree has no openspec/config.yaml — OpenSpec is not set up on the default branch: run flow init (it runs openspec init) and commit openspec/ on the default branch" };
	const context = skipSpecs ? new Map() : changeContext(files);
	// a capability this fold creates takes its Purpose like any new spec: only a rewrite of an existing one is news
	const existed = new Set([...context.keys()].filter((cap) => existsSync(path.join(wt, "openspec", "specs", cap, "spec.md"))));
	let totals: Record<string, number> = {};
	if (!contextOnly(files)) {
		stageChange(cliChange(files), slug, wt);
		const changes = path.join(wt, "openspec", "changes");
		try {
			const r = await runOpenspec(`archive ${sq(slug)} --yes --json${skipSpecs ? " --skip-specs" : ""}`, wt);
			const j = jsonOf<ArchiveJson>(r.out);
			if (!r.ok || !j?.archive) return { ok: false, error: `openspec archive failed — ${r.out.split("\n").filter(Boolean).slice(-4).join(" · ") || "no output"}` };
			if (j.archive.archivedAs) rmSync(path.join(changes, "archive", j.archive.archivedAs), { recursive: true, force: true });
			totals = j.archive.totals ?? {};
		} finally {
			rmSync(path.join(changes, slug), { recursive: true, force: true });
		}
	}
	// the CLI carries no context section into an existing spec: dev-flow writes each over the baseline's own
	for (const [cap, sections] of context) {
		const file = path.join(wt, "openspec", "specs", cap, "spec.md");
		if (!existsSync(file)) return { ok: false, error: `specs/${cap}/spec.md carries ${sections.map((x: { heading: string }) => `## ${x.heading}`).join(", ")} but neither the baseline nor this change's requirements create openspec/specs/${cap}/ — add a requirement, or name an existing capability` };
		writeFileSync(file, applyContext(readFileSync(file, "utf8"), sections));
	}
	const rewritten = [...context].filter(([cap]) => existed.has(cap)).reduce((n, [, x]) => n + x.length, 0);
	if (rewritten) totals = { ...totals, context: rewritten };
	return { ok: true, totals };
}

/** `openspec init --tools none` in a repo with no openspec/ yet, and `openspec/changes/` in its .gitignore. */
export async function ensureOpenspecSetup(root: string): Promise<string[]> {
	const notes: string[] = [];
	if (!existsSync(path.join(root, "openspec", "config.yaml"))) {
		const r = await runOpenspec("init --tools none --no-animation .", root);
		notes.push(r.ok && existsSync(path.join(root, "openspec", "config.yaml")) ? "openspec init: openspec/config.yaml and openspec/specs/ created — commit them on the default branch (the baseline lives in git). The baseline starts empty: flow start <slug> --baseline captures what the code does today" : `openspec init failed — ${r.out.split("\n").filter(Boolean).slice(-3).join(" · ")}`);
	}
	const gi = path.join(root, ".gitignore");
	const text = existsSync(gi) ? readFileSync(gi, "utf8") : "";
	if (!/^\/?openspec\/changes\/?\s*$/m.test(text)) {
		writeFileSync(gi, `${text}${text && !text.endsWith("\n") ? "\n" : ""}# OpenSpec changes live in .dev-flow/<slug>/plan/ (dev-flow stages them here only to run the CLI)\nopenspec/changes/\n`);
		notes.push(".gitignore: added openspec/changes/ — commit it with openspec/");
	}
	return notes;
}

/** What the baseline at `rev` says for each requirement the change rewrites or drops: `<cap>/<name>` → a digest of
 *  its block ("" when the baseline has no such requirement). Approve? records it; spec sync compares, so a delta
 *  copied from a baseline another flow has since changed is never folded over that flow's edit. */
export async function baselineDigests(cwd: string, rev: string, files: ChangeFiles): Promise<Record<string, string>> {
	const out: Record<string, string> = {};
	const specs = new Map<string, Map<string, string>>();
	for (const t of touchedBaselineIds(files)) {
		if (!specs.has(t.cap)) {
			const r = await sh(`git show ${sq(`${rev}:openspec/specs/${t.cap}/spec.md`)}`, cwd);
			specs.set(t.cap, r.ok ? baselineBlocks(r.out) : new Map());
		}
		const block = specs.get(t.cap)!.get(t.name);
		out[t.id] = block === undefined ? "" : createHash("sha1").update(block).digest("hex").slice(0, 16);
	}
	return out;
}

/** The baseline tree at `rev` (`openspec/specs`), or "none" — spec sync records it, release compares. */
export async function baselineTree(cwd: string, rev: string): Promise<string> {
	const r = await sh(`git rev-parse -q --verify ${sq(`${rev}:openspec/specs`)}`, cwd);
	return r.ok && r.out.trim() ? r.out.trim() : "none";
}

/** The baseline's capabilities in the main checkout (`openspec/specs/<cap>/spec.md`, nested ones by their path). */
export function baselineCaps(root: string): string[] {
	const dir = path.join(root, "openspec", "specs");
	if (!existsSync(dir)) return [];
	return listFiles(dir)
		.map((f) => f.match(/^(.+)\/spec\.md$/)?.[1])
		.filter((c): c is string => !!c)
		.sort();
}

/** Approve?'s word on the capabilities a change creates: one with no `## Purpose` is refused (the fold would write
 *  "TBD" into the baseline); each new one is named with the existing capabilities close to it, so the operator
 *  decides whether it is a capability of its own or requirements an existing spec should hold. */
export function capabilityNotes(root: string, files: ChangeFiles): { errors: string[]; warn: string[] } {
	const caps = baselineCaps(root);
	const fresh = newCapabilities(files, caps);
	const context = changeContext(files);
	const errors = fresh.filter((n) => changeReqs(files).some((r) => r.cap === n.cap) && !(context.get(n.cap) ?? []).some((c) => /^purpose$/i.test(c.heading))).map((n) => `specs/${n.cap}/spec.md creates a capability and has no ## Purpose — say what the capability is for (the fold writes it into openspec/specs/${n.cap}/spec.md)`);
	const warn = fresh.length && caps.length
		? [`new capabilit${fresh.length > 1 ? "ies" : "y"}: ${fresh.map((n) => `${n.cap}${n.near.length ? ` (the baseline already has ${n.near.join(", ")})` : ""}`).join("; ")} — tell the operator at Approve?: one claim per capability, so a requirement an existing spec already frames belongs there as an ADDED block, not in a new spec beside it`]
		: [];
	return { errors, warn };
}
