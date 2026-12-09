/** dev-flow runtime — Dev deploy, health probes, tier-1 checks and branch facts. Moved out of extensions/dev-flow.ts as is (exports added). */
import { closeSync, existsSync, openSync, readdirSync, readFileSync, rmSync, statfsSync, statSync, writeSync } from "node:fs";
import { createServer } from "node:net";
import { freemem } from "node:os";
import path from "node:path";
import { readPlan } from "./plandoc.ts";
import { skipsChecks, perFlowDev, tierOneChecks, parsePlanVerify, type PlanVerify, AGENT_MARK, checkFingerprint, DEFAULTS, failTail, freshenChecks, healthProbe, prepOnlyChange, listFiles, needsOperator, newestTaggedVersion, parseVersion, sq, validSlug, formatSize, sideBySide, pidAlive, type BranchState, type Config, type DevSlot, type FlowState, type StageCheck } from "../core.ts";
import { loadProject } from "../projectmd.ts";
import { agentText, presentGate, type GateView, type StageFacts } from "../present.ts";
import { atomicWrite, boundFeature, buildSkew, dfDir, featDir, featureEnv, sweepScratch, flagValue, gateCwd, initiated, mergeBase, now, originUrl, readState, runHealthProbe, sh, tail, worktreeAbs, writeState } from "./base.ts";
import { type GateCtx } from "./gates.ts";

/** The port this flow's dev deploy uses: the operator's pick for it, else the playbook default. */
export const devPortOf = (state: FlowState, cfg: Config): number | undefined => state.devPort ?? cfg.devPort;

/** featureEnv plus where this flow's dev instance lives: $DEV_FLOW_PORT, $DEV_FLOW_INSTANCE (the slug) and
 *  $DEV_FLOW_SUFFIX — "" on the default port, "-<slug>" on another — for a compose project name or container
 *  prefix that must not collide with the instance already running. */
export function devEnv(root: string, state: FlowState, cfg: Config): Record<string, string> {
	const port = devPortOf(state, cfg);
	const per = perFlowDev(cfg);
	// per-flow: every instance is the flow's own, the first port included — an empty suffix there would be the
	// compose project of the operator's own stack
	const side = per || (state.devPort !== undefined && state.devPort !== cfg.devPort);
	const profiles = readPlanVerify(root, state)?.profiles ?? [];
	return {
		...featureEnv(root, state),
		...(port !== undefined ? { DEV_FLOW_PORT: String(port) } : {}),
		DEV_FLOW_INSTANCE: state.slug,
		DEV_FLOW_SUFFIX: side ? `-${state.slug}` : "",
		...(per ? { DEV_FLOW_DATA: devDataDir(root, state.slug) } : {}),
		...(profiles.length ? { DEV_FLOW_PROFILES: profiles.join(",") } : {}),
	};
}

/** A per-flow instance's throwaway data: made before its deploy, removed when it is brought down. */
export const devDataDir = (root: string, slug: string) => path.join(featDir(root, slug), "dev-data");

/** The flow's plan's flow-verify block (plan.md, or the OpenSpec change's tasks.md), or null (no plan, no block). */
export function readPlanVerify(root: string, state: Pick<FlowState, "slug" | "specs">): PlanVerify | null {
	try {
		return readPlan(root, state).verify;
	} catch {
		return null;
	}
}

/** Paths the branch changes since `base` (committed), plus what sits uncommitted. null when git cannot answer. */
export async function changedPaths(cwd: string, base: string, withDirty = true): Promise<string[] | null> {
	const committed = await sh(`git diff --name-only ${sq(base)} HEAD`, cwd);
	if (!committed.ok) return null;
	const dirty = withDirty ? await sh("git status --porcelain", cwd) : null;
	const paths = [...committed.out.split("\n"), ...(dirty?.ok ? dirty.out.split("\n").map((l) => l.slice(3).replace(/^.* -> /, "")) : [])].map((p) => p.trim().replace(/^"|"$/g, "")).filter(Boolean);
	return [...new Set(paths)];
}

// ---------------------------------------------------------------- dev stack registry
// One machine, one dev port, several flows: who deployed last is what decides whether a verify may
// redeploy there or must ask first. Keyed by port ("default" when the playbook names none).
export const devPortsFile = (root: string) => path.join(dfDir(root), "dev-ports.json");
export const slotKey = (port: number | undefined) => (port === undefined ? "default" : String(port));

/** Live slots only: a slot whose flow finished (state.json gone) or was aborted holds nothing. */
/** Close a flow's hold on the dev stack: stop a side-by-side instance (a port the operator picked at verify)
 *  and give its dev-port entries back. The default port's stack stays up — it is the machine's shared app,
 *  and the next flow redeploys over it. Returns the note for the gate's result ("" when nothing ran). */
export async function releaseDevSlot(root: string, state: FlowState, cfg: Config): Promise<string> {
	let note = "";
	const per = perFlowDev(cfg);
	const holds = per && (state.devPort !== undefined || Object.values(readDevPorts(root)).some((v) => v.slug === state.slug));
	if (holds || (!per && state.devPort !== undefined && state.devPort !== cfg.devPort)) {
		if (cfg.commands.devDown) {
			const down = await sh(cfg.commands.devDown, gateCwd(root, state), 5 * 60_000, devEnv(root, state, cfg));
			note = down.ok ? ` dev instance on port ${state.devPort} stopped (${cfg.commands.devDown}).` : ` dev instance on port ${state.devPort} did NOT stop (${cfg.commands.devDown}) — stop it by hand:\n${tail(down.out)}\n`;
		} else note = ` dev instance on port ${state.devPort} is still running — the playbook has no devDown to stop it; stop it by hand.`;
	}
	await updateDevPorts(root, (reg) => {
		for (const k of Object.keys(reg)) if (reg[k].slug === state.slug) delete reg[k];
	});
	releaseDevLock(root, slotKey(devPortOf(state, cfg)), state.slug);
	if (per) {
		// the instance's data was throwaway by design; containers may leave files only root can remove — say so, never fail on it
		const data = devDataDir(root, state.slug);
		if (existsSync(data))
			try {
				rmSync(data, { recursive: true, force: true });
			} catch (e) {
				note += ` its data ${data} was not removed (${(e as Error).message.split("\n")[0]}) — let devDown clear it, or remove it by hand.`;
			}
		delete state.devPort;
		delete state.reviewDeploy;
	}
	return note;
}

/** per-flow: reserve a review instance for this flow — the one it already holds, else the first free port of
 *  `port` … `port + maxInstances - 1` — and take that port's deploy lock. Every instance busy (or the machine
 *  short of the RAM/disk one needs): wait up to `devLockWait`, polling — a holder frees its instance on its
 *  Verified? answer. Never replaces another flow's instance: each is somebody's review. */
export async function claimInstance(o: GateCtx, state: FlowState, pollMs = DEV_LOCK_POLL_MS): Promise<{ key: string; note: string } | RunResult> {
	const { root, cfg } = o;
	if (cfg.devPort === undefined) return { text: "verify gate FAILED:\n- devInstance = per-flow needs a `port` in the playbook's ## implement flow block — the first review instance's port; dev-flow exports each instance's to dev/health as $DEV_FLOW_PORT", isError: true };
	const max = cfg.maxInstances ?? 2;
	const start = Date.now();
	for (;;) {
		const reg = readDevPorts(root);
		const mine = Object.entries(reg).find(([k, v]) => v.slug === state.slug && /^\d+$/.test(k))?.[0];
		const ports = [...new Set([...(mine ? [Number(mine)] : []), ...Array.from({ length: max }, (_, i) => cfg.devPort! + i)])];
		const busy: string[] = [];
		let room: string | null = null;
		for (const p of ports) {
			const key = slotKey(p);
			const holder = reg[key];
			if (holder && holder.slug !== state.slug) {
				busy.push(`${holder.slug} on port ${p} (${holder.deploying ? "deploying" : `up since ${ago(holder.at)}`})`);
				continue;
			}
			const ours = holder?.slug === state.slug;
			if (!ours) {
				if (!(await portFree(p))) {
					busy.push(`port ${p} (in use outside dev-flow)`);
					continue;
				}
				if (room === null) {
					const side = sideBySide({ cfg: { ...cfg, parallelDev: true }, nextPort: p, memAvail: memAvailable(), diskFree: diskFreeAt(root) });
					room = side.ok ? "" : side.why.join("; ");
				}
				if (room) continue;
			}
			const got = tryDevLock(root, key, state.slug);
			if (!got.ok) {
				busy.push(`${got.heldBy.slug} deploying on port ${p}`);
				continue;
			}
			state.devPort = p;
			writeState(root, state);
			const waited = Date.now() - start > pollMs ? `, after waiting ${Math.round((Date.now() - start) / 1000)}s for a free one` : "";
			return { key, note: ours ? `dev: this flow's own instance on port ${p}${waited}` : `dev: reserved port ${p} for this flow's own instance (devInstance = per-flow${waited})` };
		}
		if (Date.now() - start >= cfg.devLockWait * 1000)
			return {
				text: `verify gate FAILED:\n- no review instance is free after ${cfg.devLockWait}s (devLockWait, maxInstances ${max}): ${[...busy, ...(room ? [`no room for another: ${room}`] : [])].join("; ")} — nothing of this flow was built or deployed. Each holder frees its instance on its own Verified? answer: rerun flow verify then (flow status shows them), or ask the operator whether one can be stopped.`,
				isError: true,
			};
		await sleep(pollMs);
	}
}

export function readDevPorts(root: string): Record<string, DevSlot> {
	let raw: Record<string, DevSlot>;
	try {
		raw = JSON.parse(readFileSync(devPortsFile(root), "utf8")) as Record<string, DevSlot>;
	} catch {
		return {};
	}
	return Object.fromEntries(
		Object.entries(raw).filter(([, v]) => {
			const st = v?.slug ? readState(root, v.slug) : null;
			return !!st && !st.aborted;
		}),
	);
}

export function writeDevPorts(root: string, reg: Record<string, DevSlot>): void {
	atomicWrite(devPortsFile(root), `${JSON.stringify(reg, null, "\t")}\n`);
}

// ---------------------------------------------------------------- dev stack lock
// The registry says who deployed last; it cannot stop two verifies from deploying at once. A verify holds its
// port's lock from the holder check until the deploy is proven and recorded — minutes in which nobody else may
// build, recreate or probe that stack. The lock is a file created only if absent (O_EXCL), so taking it is one
// atomic step across sessions and processes.
export interface DevLock {
	slug: string;
	pid: number;
	at: string;
}
/** A lock older than this is a leftover whose pid was reused, never a deploy still running. */
export const DEV_LOCK_MAX_MS = 3 * 60 * 60_000;
export const DEV_LOCK_POLL_MS = 2_000;
export const devLockFile = (root: string, key: string) => path.join(dfDir(root), `dev-lock-${key}.json`);

function readLockFile(file: string): DevLock | null {
	try {
		return JSON.parse(readFileSync(file, "utf8")) as DevLock;
	} catch {
		return null;
	}
}

/** Whether a lock still guards a running verify: its process is alive and it is not impossibly old. */
export function lockLive(lock: DevLock | null, alive: (pid: number) => boolean = pidAlive): boolean {
	if (!lock) return false;
	const age = Date.now() - Date.parse(lock.at);
	return alive(lock.pid) && Number.isFinite(age) && age < DEV_LOCK_MAX_MS;
}

/** Who holds the port's deploy lock right now — null when nobody (or only a dead leftover) does. */
export function devLockHolder(root: string, key: string): DevLock | null {
	const lock = readLockFile(devLockFile(root, key));
	return lockLive(lock) ? lock : null;
}

function createExclusive(file: string, text: string): boolean {
	let fd: number;
	try {
		fd = openSync(file, "wx");
	} catch (e) {
		if ((e as NodeJS.ErrnoException).code === "EEXIST") return false;
		throw e;
	}
	try {
		writeSync(fd, text);
	} finally {
		closeSync(fd);
	}
	return true;
}

/** Take the port's deploy lock for a flow. A dead holder's lock, or one left by this same flow (a crashed
 *  earlier run — a live claim keeps two sessions off one flow), is broken and taken. */
export function tryDevLock(root: string, key: string, slug: string): { ok: true } | { ok: false; heldBy: DevLock } {
	const file = devLockFile(root, key);
	for (let attempt = 0; attempt < 2; attempt++) {
		if (createExclusive(file, `${JSON.stringify({ slug, pid: process.pid, at: now() })}\n`)) return { ok: true };
		const held = readLockFile(file);
		// unreadable and fresh: another verify is between creating the file and writing it
		if (!held && fileAgeMs(file) < 5_000) return { ok: false, heldBy: { slug: "another flow", pid: 0, at: now() } };
		if (held && held.slug !== slug && lockLive(held)) return { ok: false, heldBy: held };
		rmSync(file, { force: true });
	}
	return { ok: false, heldBy: readLockFile(file) ?? { slug: "another flow", pid: 0, at: now() } };
}

function fileAgeMs(file: string): number {
	try {
		return Date.now() - statSync(file).mtimeMs;
	} catch {
		return Number.POSITIVE_INFINITY;
	}
}

/** Give the port's deploy lock back — only when this flow still holds it. */
export function releaseDevLock(root: string, key: string, slug: string): void {
	const file = devLockFile(root, key);
	if (readLockFile(file)?.slug === slug) rmSync(file, { force: true });
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Change the registry under its own short lock: two flows recording themselves at once must not drop each
 *  other's entry (a bare read-modify-write did). */
export async function updateDevPorts(root: string, change: (reg: Record<string, DevSlot>) => void): Promise<void> {
	const lock = `${devPortsFile(root)}.lock`;
	const deadline = Date.now() + 5_000;
	for (;;) {
		if (createExclusive(lock, `${JSON.stringify({ slug: "registry", pid: process.pid, at: now() })}\n`)) break;
		// the registry lock lives for milliseconds: a dead holder, an old file or a wait this long is a leftover
		const held = readLockFile(lock);
		const stale = held ? !pidAlive(held.pid) || Date.now() - Date.parse(held.at) > 10_000 : fileAgeMs(lock) > 1_000;
		if (stale || Date.now() > deadline) rmSync(lock, { force: true });
		else await sleep(20);
	}
	try {
		const reg = readDevPorts(root);
		change(reg);
		writeDevPorts(root, reg);
	} finally {
		rmSync(lock, { force: true });
	}
}

/** Take the deploy lock for the port this flow's verify will use, waiting up to `devLockWait` for another
 *  flow's deploy there to finish — or, with `parallelDev = yes` and room for a second instance, moving to the
 *  next free port instead of waiting. Returns the lock's key, or the gate's failure when the wait ran out. */
export async function acquireDevLock(o: GateCtx, state: FlowState, pollMs = DEV_LOCK_POLL_MS): Promise<{ key: string; note: string } | RunResult> {
	const { root, cfg, flag } = o;
	const start = Date.now();
	let waitedFor: string | null = null;
	let moved: string | null = null;
	for (;;) {
		const port = devPortOf(state, cfg);
		const key = slotKey(port);
		const got = tryDevLock(root, key, state.slug);
		if (got.ok) {
			const waited = waitedFor ? `dev: waited ${Math.round((Date.now() - start) / 1000)}s for ${waitedFor}'s deploy on ${portLabel(port)} to finish` : "";
			return { key, note: [moved, waited].filter(Boolean).join("; ") };
		}
		// mid-deploy elsewhere: run alongside when the playbook allows and a second instance fits — never with
		// --port (the operator named the port) or --replace (the operator wants this stack)
		if (port !== undefined && cfg.parallelDev === true && !flag("replace") && flagValue(o.rest, "port") === null) {
			const nextPort = await nextFreePort(port, takenPorts(root));
			const side = sideBySide({ cfg, nextPort, memAvail: memAvailable(), diskFree: diskFreeAt(root) });
			if (side.ok && nextPort !== null) {
				state.devPort = nextPort;
				writeState(root, state);
				moved = `dev: ${got.heldBy.slug} is deploying on ${portLabel(port)} — deployed alongside on port ${nextPort} (parallelDev = yes)`;
				continue;
			}
		}
		if (Date.now() - start >= cfg.devLockWait * 1000)
			return {
				text: `verify gate FAILED:\n- ${got.heldBy.slug} has been deploying on ${portLabel(port)} (started ${ago(got.heldBy.at)}) and is still at it after ${cfg.devLockWait}s (devLockWait) — nothing of this flow was built or deployed. Rerun flow verify once it is done (flow status shows it), or ask the operator about another port (flow verify --port=<n>).`,
				isError: true,
			};
		waitedFor = got.heldBy.slug;
		await sleep(pollMs);
	}
}

/** Ports in use by a recorded deploy or held by a running one — never offered as the side-by-side port. */
export function takenPorts(root: string): Set<number> {
	const keys = Object.keys(readDevPorts(root));
	try {
		for (const f of readdirSync(dfDir(root))) {
			const m = f.match(/^dev-lock-(\d+)\.json$/);
			if (m && devLockHolder(root, m[1])) keys.push(m[1]);
		}
	} catch {
		/* no .dev-flow yet */
	}
	return new Set(keys.map(Number).filter(Number.isFinite));
}

export function portFree(port: number): Promise<boolean> {
	return new Promise((resolve) => {
		const srv = createServer();
		srv.once("error", () => resolve(false));
		srv.listen(port, "127.0.0.1", () => srv.close(() => resolve(true)));
	});
}

export async function nextFreePort(from: number, taken: Set<number>): Promise<number | null> {
	for (let p = from + 1; p < Math.min(from + 50, 65536); p++) if (!taken.has(p) && (await portFree(p))) return p;
	return null;
}

/** MemAvailable (what a new process can really get) where Linux reports it, else the OS free figure. */
export function memAvailable(): number | null {
	try {
		const m = readFileSync("/proc/meminfo", "utf8").match(/^MemAvailable:\s+(\d+)\s*kB/m);
		if (m) return Number(m[1]) * 1024;
	} catch {
		/* not Linux */
	}
	const f = freemem();
	return Number.isFinite(f) ? f : null;
}

export function diskFreeAt(dir: string): number | null {
	try {
		const st = statfsSync(dir);
		return Number(st.bavail) * Number(st.bsize);
	} catch {
		return null;
	}
}

export function ago(iso: string): string {
	const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
	if (!Number.isFinite(min)) return "at an unknown time";
	return min < 1 ? "just now" : min < 90 ? `${min} min ago` : `${Math.round(min / 60)} h ago`;
}

export const portLabel = (port: number | undefined) => (port === undefined ? "the dev stack" : `port ${port}`);

/** Before a verify deploys: is the stack it would replace held by another live flow? Applies the
 *  operator's `--port=<n>` / `--replace` answer, or asks — with the measured resources — which to do. */
export async function devSlotCheck(o: GateCtx, state: FlowState): Promise<RunResult | { note: string }> {
	const { root, cfg, flag, rest } = o;
	const portArg = flagValue(rest, "port");
	if (portArg !== null) {
		const n = Number(portArg);
		if (!Number.isInteger(n) || n < 1 || n > 65535) return { text: `--port=${portArg} is not a port`, isError: true };
		if (cfg.devPort === undefined) return { text: "--port needs a default `port` in the playbook's ## implement flow block — dev-flow exports the chosen one to dev/health as $DEV_FLOW_PORT", isError: true };
		if (n === cfg.devPort) delete state.devPort;
		else state.devPort = n;
		writeState(root, state);
	}
	const port = devPortOf(state, cfg);
	const reg = readDevPorts(root);
	const slot = reg[slotKey(port)];
	if (!slot || slot.slug === state.slug) return { note: "" };
	if (flag("replace")) return { note: `dev: replaced ${slot.slug}'s deploy on ${portLabel(port)} (operator's answer)` };
	const other = readState(root, slot.slug);
	// the holder's review is over — it is past Verified? (pre-release or release) and not re-asking it, or it is
	// gone: nobody is looking at that deploy, so taking the port asks nobody (lettuce rail-avatar-size-28 asked
	// replace-or-wait over a flow that had already merged)
	// The same holds for a holder that is not waiting on its Verified?: only that question puts a person in front
	// of the deploy — the holder's own verify redeploys before it asks again.
	if (!other || other.pendingAsk !== "Verified?")
		return { note: `dev: replaced ${slot.slug}'s deploy on ${portLabel(port)} — ${other ? `it is at ${other.stage}, not waiting on its Verified?` : "that flow is gone"}, so nobody was reviewing it` };
	const taken = takenPorts(root);
	const nextPort = port !== undefined ? await nextFreePort(port, taken) : null;
	const mem = memAvailable();
	const disk = diskFreeAt(root);
	const side = sideBySide({ cfg, nextPort, memAvail: mem, diskFree: disk });
	const res = [
		`RAM available ${mem !== null ? formatSize(mem) : "unknown"}${cfg.instanceMem !== undefined ? ` (one instance needs ${formatSize(cfg.instanceMem)})` : ""}`,
		`disk free ${disk !== null ? formatSize(disk) : "unknown"}${cfg.instanceDisk !== undefined ? ` (one instance needs ${formatSize(cfg.instanceDisk)})` : ""}`,
	].join(", ");
	// under review, and a second instance is known to fit: run alongside — nothing of the other flow is touched
	if (side.ok && cfg.parallelDev === true && nextPort !== null) {
		state.devPort = nextPort;
		writeState(root, state);
		return { note: `dev: ${portLabel(port)} is serving ${slot.slug} under review — deployed alongside on port ${nextPort} (parallelDev = yes)` };
	}
	const caveat = side.ok
		? cfg.parallelDev === undefined
			? " The playbook does not say whether two instances can share this machine (parallelDev = yes|no) — tell the operator that when you ask."
			: ""
		: ` Running alongside is not offered: ${side.why.join("; ")}.`;
	const opts = [
		...(side.ok ? [`run alongside on port ${nextPort}: flow verify --port=${nextPort}`] : []),
		`replace ${slot.slug}'s deploy: flow verify --replace`,
		`wait until ${slot.slug} is done with it`,
	];
	const held = `${portLabel(port)} is serving ${slot.slug} (stage ${other?.stage ?? "?"}${other?.pendingAsk ? `, waiting on ${other.pendingAsk}` : ""}, ${slot.head.slice(0, 7)}, deployed ${ago(slot.at)})`;
	return { text: needsOperator(`${held} — this verify would replace it. Resources: ${res}.${caveat} Ask the operator which: ${opts.join(" | ")} — nothing was built or deployed yet. This answers only which stack to use — it does not record Verified?: after the deploy, flow verify asks Verified? over the running app.`, "Dev port?", "ask Dev port? in chat on its own (not Verified?), stop, and on their answer re-run flow verify --port=<n> or --replace — never with --confirmed"), isError: true };
}

/** Before a review deploy: bring the branch up to date with the default branch, so the operator reviews
 *  the tree that will ship. Rebases a clean branch that is behind; refuses on a conflict (aborted, branch
 *  untouched) or on uncommitted work. With the operator's answer in hand (--confirmed) it never rewrites
 *  history: a default branch that moved since the review deploy sends the flow back to `flow verify`. */
export async function catchUp(root: string, state: FlowState, cfg: Config, confirmed: boolean): Promise<RunResult | { note: string }> {
	const cwd = gateCwd(root, state);
	if (cwd === root) return { note: "" };
	const d = cfg.defaultBranch;
	const hasOrigin = !!(await originUrl(root));
	let fetchNote = "";
	if (hasOrigin && !(await sh(`git fetch -q origin ${sq(d)}`, cwd, 60_000)).ok) fetchNote = ` (fetch of origin/${d} failed — compared with the last fetched state)`;
	const base = hasOrigin && (await sh(`git rev-parse --verify -q ${sq(`refs/remotes/origin/${d}`)}`, cwd)).ok ? `origin/${d}` : d;
	const r = await sh(`git rev-list --count HEAD..${sq(base)}`, cwd);
	const behind = Number.parseInt(r.out.trim(), 10);
	if (!r.ok || !Number.isFinite(behind)) return { note: `behind ${base}: unknown${fetchNote}` };
	if (behind === 0) return { note: fetchNote ? `up to date with ${base}${fetchNote}` : "" };
	if (confirmed)
		return { text: `verify gate FAILED:\n- ${base} moved ${behind} commit(s) past this branch — the operator's answer would cover a tree that is not the one that ships. Run flow verify (it rebases and redeploys for review), then ask Verified? again`, isError: true };
	// untracked build output (a deploy's artifacts) does not stop a rebase; uncommitted tracked edits do
	const dirty = await sh("git status --porcelain --untracked-files=no", cwd);
	if (dirty.ok && dirty.out.trim()) return { text: `verify gate FAILED:\n- the branch is ${behind} commit(s) behind ${base} and has uncommitted changes — commit them, then re-run flow verify (it rebases before the review deploy)`, isError: true };
	let rb = await sh(`git rebase ${sq(base)}`, cwd, 120_000);
	let refold = "";
	let conflicts: string[] = [];
	if (!rb.ok) {
		conflicts = (await sh("git diff --name-only --diff-filter=U", cwd)).out.split("\n").filter(Boolean);
		await sh("git rebase --abort", cwd);
		// another flow's fold landed on the same spec: the fold commits are dev-flow's own output, made again from the
		// new baseline — drop them, rebase the rest, and have spec sync fold once more (it checks nothing was overwritten)
		if (conflicts.length && conflicts.every((f) => f.startsWith("openspec/specs/")) && state.specSynced) {
			const drop = `sed -i -E '/^pick [0-9a-f]+ (# )?spec: fold ${state.slug.replace(/[^\w-]/g, ".")} into the OpenSpec baseline/s/^pick/drop/'`;
			const again = await sh(`GIT_SEQUENCE_EDITOR=${sq(drop)} git rebase -i ${sq(base)}`, cwd, 120_000);
			if (again.ok) {
				state.specSynced = undefined;
				state.specSyncedBase = undefined;
				writeState(root, state);
				rb = again;
				refold = " — the OpenSpec fold conflicted with another flow's fold on the baseline, so its commit was dropped: run flow spec sync to fold this change again over the baseline as it is now";
			} else await sh("git rebase --abort", cwd);
		}
	}
	if (!rb.ok) {
		return { text: `verify gate FAILED:\n- the branch is ${behind} commit(s) behind ${base} and the rebase stopped on conflicts${conflicts.length ? ` (${conflicts.join(", ")})` : ""} — aborted, the branch is as it was. Rebase by hand in ${state.worktree} (git rebase ${base}), resolve, then re-run flow verify\n${tail(rb.out)}`, isError: true };
	}
	const pushed = hasOrigin && state.branch && (await sh(`git rev-parse --verify -q ${sq(`refs/remotes/origin/${state.branch}`)}`, cwd)).ok;
	return { note: `rebased onto ${base} (was ${behind} commit(s) behind)${refold}${fetchNote}${pushed ? ` — origin/${state.branch} now differs: the next push needs --force-with-lease (dev-flow asks the operator)` : ""}` };
}

/** Tier-1 checks the gate still has to see green. Entering a stage — and every edit of the worktree —
 * clears the records, so "run flow check first" cost three round trips to say what one could (#84).
 * `health` is left to the post-deploy probe when there is a deploy to prove: probing twice only waits twice. */
export function pendingChecks(state: FlowState, cfg: Config): StageCheck[] {
	if (skipsChecks(state)) return [];
	return tierOneChecks(cfg).filter((c) => !state.checks[c.name]?.ok && !(c.name === "health" && healthRerunsAfterDeploy(cfg)));
}

/** Run tier-1 checks in the feature cwd and record each result (health seeds first, as `flow health` does). */
export async function runChecks(root: string, state: FlowState, cfg: Config, checks: StageCheck[]): Promise<{ lines: string[]; failed: boolean }> {
	const lines: string[] = [];
	let failed = false;
	const ran: string[] = [];
	sweepScratch(root, state);
	for (const c of checks) {
		// health is the same probe `flow health` runs: seeded first, retried within healthWait
		const res = c.name === "health" ? await seededProbe(root, state, cfg, c.cmd) : await sh(c.cmd, gateCwd(root, state), undefined, featureEnv(root, state));
		if ("seedFail" in res) {
			lines.push(res.seedFail.text);
			failed = true;
			break;
		}
		state.checks[c.name] = { ok: res.ok, at: now() };
		ran.push(c.name);
		const tried = triedNote((res as { attempts?: number }).attempts ?? 1);
		lines.push(`${c.name}: ${res.ok ? "PASS" : "FAIL"} (${c.cmd}${tried})${res.ok ? "" : `\n${failTail(res.out)}`}`);
		if (!res.ok) failed = true;
	}
	await stampChecks(root, state, ran);
	writeState(root, state);
	return { lines, failed };
}

/** Which health record a verify may leave stale on purpose: the post-deploy probe re-runs it, so
 *  the pre-deploy record must survive the gate that schedules the deploy. */
export const healthRerunsAfterDeploy = (cfg: Config) => !!cfg.commands.dev && !!healthProbe(cfg);

/** Seed pre-existing data before a health probe, recording the step (`flow health` and the verify
 *  deploy probe both do this). Returns an error result on failure, null when seeded or not configured. */
export async function seedStep(root: string, state: FlowState, cfg: Config): Promise<{ text: string; isError: true } | null> {
	if (!cfg.commands.seedData) return null;
	const seed = await sh(cfg.commands.seedData, gateCwd(root, state), undefined, devEnv(root, state, cfg));
	state.checks.seedData = { ok: seed.ok, at: now() };
	writeState(root, state);
	return seed.ok ? null : { text: `seedData FAILED (${cfg.commands.seedData}):\n${tail(seed.out)}`, isError: true };
}

export type HealthRun = { ok: boolean; out: string; attempts: number } | { seedFail: RunResult };

/** Seed (when configured), then run the health probe within the playbook's wait budget. */
export async function seededProbe(root: string, state: FlowState, cfg: Config, probe: string): Promise<HealthRun> {
	const seedFail = await seedStep(root, state, cfg);
	return seedFail ? { seedFail } : runHealthProbe(probe, gateCwd(root, state), cfg.healthWait, devEnv(root, state, cfg));
}

/** seededProbe, recorded and stamped as the `health` check — `flow health` and both verify probes. */
export async function probeHealth(root: string, state: FlowState, cfg: Config, probe: string): Promise<HealthRun> {
	const res = await seededProbe(root, state, cfg, probe);
	if ("seedFail" in res) return res;
	state.checks.health = { ok: res.ok, at: now() };
	await stampChecks(root, state, ["health"]);
	writeState(root, state);
	return res;
}

/** A probe that needed the wait budget says so — "it passed on the 9th try" is the operator's business (#42). */
export const triedNote = (attempts: number) => (attempts > 1 ? `, ${attempts} attempts` : "");

/** Fingerprint of the working-tree state the checks ran against: paths (`status --porcelain`),
 *  tracked content (a hash of the uncommitted diff) and HEAD. Null when git cannot answer — a
 *  measurement failure must never mark a green record stale (see freshenChecks). */
export async function worktreeFingerprint(cwd: string): Promise<string | null> {
	// gh#231: the fingerprint is the tree's CONTENT — path → blob for every tracked and untracked file as it is on
	// disk. It used to hash HEAD + status + diff, so a check run over an uncommitted fix went stale the moment
	// that same fix was committed, and the next gate re-ran a minute-long suite over an identical tree.
	// Nothing is written: index blob ids for clean paths, `git hash-object` (no -w) for changed and untracked ones.
	const ls = await sh("git ls-files -s -z", cwd);
	const changed = await sh("git ls-files -m -o --exclude-standard -z", cwd);
	const deleted = await sh("git ls-files -d -z", cwd);
	if (!ls.ok || !changed.ok || !deleted.ok) return null;
	const map = new Map<string, string>();
	for (const rec of ls.out.split("\0")) {
		const tab = rec.indexOf("\t");
		if (tab > 0) map.set(rec.slice(tab + 1), rec.slice(0, tab).split(" ")[1] ?? "");
	}
	const gone = new Set(deleted.out.split("\0").filter(Boolean));
	for (const p of gone) map.delete(p);
	const live = [...new Set(changed.out.split("\0").filter((p) => p && !gone.has(p)))].filter((p) => !p.includes("\n"));
	for (let i = 0; i < live.length; i += 200) {
		const batch = live.slice(i, i + 200);
		const h = await sh(`printf '%s\\n' ${batch.map(sq).join(" ")} | git hash-object --stdin-paths`, cwd);
		if (!h.ok) return null;
		const ids = h.out.trim().split("\n");
		if (ids.length !== batch.length) return null;
		batch.forEach((p, j) => map.set(p, ids[j]));
	}
	const listing = [...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([p, id]) => `${id} ${p}`).join("\n");
	return checkFingerprint(listing, "content");
}

/** Stamp freshly recorded checks with the tree they ran against — taken AFTER the run, so a check
 *  that rewrites tracked files (a formatter, codegen) does not mark itself stale the moment it passes. */
export async function stampChecks(root: string, state: FlowState, names: string[]): Promise<void> {
	const cwd = gateCwd(root, state);
	const fp = await worktreeFingerprint(cwd);
	if (!fp) return;
	// a clean tree is exactly its HEAD: only then can a later gate reason about what was committed since
	const st = await sh("git status --porcelain", cwd);
	const head = st.ok && !st.out.trim() ? (await sh("git rev-parse HEAD", cwd)).out.trim() : "";
	for (const n of names)
		if (state.checks[n]) {
			state.checks[n].wt = fp;
			if (head) state.checks[n].head = head;
			else delete state.checks[n].head;
		}
}

/** Green records survive a commit that holds nothing but release prep (the bump, the changelog entry): they
 *  are restamped onto the current tree instead of going stale, so the suite does not run twice to prove a
 *  version string. Only on a clean tree, only for records taken on a clean tree, and never under
 *  `recheck = always`. Returns the names it kept. */
export async function keepThroughPrep(root: string, state: FlowState, cfg: Config, fp: string | null): Promise<string[]> {
	if (!fp || cfg.release.recheck === "always") return [];
	const cwd = gateCwd(root, state);
	const st = await sh("git status --porcelain", cwd);
	if (!st.ok || st.out.trim()) return [];
	const head = (await sh("git rev-parse HEAD", cwd)).out.trim();
	const kept: string[] = [];
	const verdict = new Map<string, boolean>();
	for (const [name, rec] of Object.entries(state.checks)) {
		if (!rec.ok || !rec.wt || rec.wt === fp || !rec.head || !head) continue;
		if (!verdict.has(rec.head)) {
			const d = await sh(`git diff --name-only ${sq(rec.head)} HEAD`, cwd);
			verdict.set(rec.head, d.ok && prepOnlyChange(cfg, d.out.split("\n").map((l) => l.trim()).filter(Boolean)));
		}
		if (!verdict.get(rec.head)) continue;
		rec.wt = fp;
		rec.head = head;
		rec.prep = true;
		kept.push(name);
	}
	return kept;
}

/** Commits the feature branch holds over its merge base with the default branch, plus how many
 *  paths sit uncommitted: verify's proof that there is a committed state behind the operator's
 *  question. Local refs only — same offline-safe stance as the changelog proof — and an
 *  unanswerable merge base reports null instead of refusing on a measurement failure. */
export async function branchState(cwd: string, defaultBranch: string): Promise<BranchState> {
	const base = await mergeBase(cwd, defaultBranch);
	if (!base) return { commitsAhead: null, uncommitted: 0 };
	const ahead = await sh(`git rev-list --count ${sq(base)}..HEAD`, cwd);
	const n = Number.parseInt(ahead.out.trim(), 10);
	const dirty = await sh("git status --porcelain", cwd);
	return {
		commitsAhead: Number.isFinite(n) ? n : null,
		uncommitted: dirty.ok ? dirty.out.split("\n").filter((l) => l.trim()).length : 0,
	};
}

/** Commits HEAD carries since the newest local version tag (all of them before the first release) —
 *  local refs only, so the probe stays offline-safe. HEAD is the default branch's tip on an empty branch. */
export async function unreleasedOnMain(cwd: string, pattern: string): Promise<{ count: number | null; since: string | null }> {
	const tags = await sh("git tag --list", cwd);
	const newest = tags.ok ? newestTaggedVersion(pattern, tags.out.split("\n").map((t) => t.trim()).filter(Boolean)) : null;
	const since = newest ? pattern.replace("{version}", newest) : null;
	const r = await sh(since ? `git rev-list --count ${sq(since)}..HEAD` : "git rev-list --count HEAD", cwd);
	const n = Number.parseInt(r.out.trim(), 10);
	return { count: r.ok && Number.isFinite(n) ? n : null, since };
}

/** Gates whose result carries the feature's stage line (the rest answer about the repo, not one feature). */
export const STAGE_LINE_GATES = new Set(["start", "use", "approve", "check", "test", "verify", "release", "release-done", "finish"]);

/** Cheap facts for the stage line: the plan file and mockups at plan, commit counts and HEAD once a
 *  worktree exists, the manifest version at pre-release. Measurement failures leave a field out. */
export async function stageFacts(root: string, state: FlowState, cfg: Config): Promise<StageFacts> {
	const f: StageFacts = {};
	if (state.stage === "plan") {
		const planDir = path.join(featDir(root, state.slug), "plan");
		const plan = readPlan(root, state);
		f.plan = plan.exists ? (plan.draft ? "draft" : "written") : "missing";
		if (state.ui) {
			const files = listFiles(planDir);
			const html = files.filter((x) => x.startsWith("mockups/") && x.endsWith(".html"));
			const rendered = html.filter((h) => files.some((x) => x.startsWith(h.replace(/\.html$/, "-")) && x.endsWith(".png"))).length;
			f.mockups = { rendered, total: html.length };
		}
		return f;
	}
	const wt = worktreeAbs(root, state);
	if (wt && existsSync(wt) && (state.stage === "implement" || state.stage === "pre-release")) {
		const b = await branchState(wt, cfg.defaultBranch);
		if (b.commitsAhead !== null) {
			f.ahead = b.commitsAhead;
			f.uncommitted = b.uncommitted;
		}
		const head = await sh("git rev-parse HEAD", wt, 10_000);
		if (head.ok) f.head = head.out.trim();
		if (state.stage === "pre-release" && cfg.versioning.file && existsSync(path.join(wt, cfg.versioning.file))) {
			try {
				f.manifest = parseVersion(cfg.versioning.file, readFileSync(path.join(wt, cfg.versioning.file), "utf8"));
			} catch {
				/* the version field stays pending */
			}
		}
	}
	return f;
}

/** A gate result as both readers need it: the agent's text (with its stage line) and the operator's view. */
/** The flow a gate call is about: the session's bound one, or the slug it names — read before the gate runs
 *  (gateSubject → presentRun's `before`) so the report can say where the stage went, and after it. */
export function gateSubject(args: string[], root: string, key: string): FlowState | null {
	const sub = args[0] ?? "status";
	if (!STAGE_LINE_GATES.has(sub) || !initiated(root)) return null;
	const slugArg = args.slice(1).find((a) => !a.startsWith("--"));
	return boundFeature(root, key) ?? (slugArg && validSlug(slugArg) ? readState(root, slugArg) : null);
}

export async function presentRun(args: string[], root: string, key: string, res: RunResult, before?: FlowState | null): Promise<{ agent: string; view: GateView }> {
	const sub = args[0] ?? "status";
	const cfg = initiated(root) ? loadProject(dfDir(root)).cfg : DEFAULTS;
	const state = gateSubject(args, root, key);
	let facts: StageFacts | undefined;
	try {
		facts = state ? await stageFacts(root, state, cfg) : undefined;
	} catch {
		facts = undefined;
	}
	// a subcommand's --help is the help, not that gate running (gh#307): present it as help
	const helpCall = args.slice(1).some((a) => a === "--help" || a === "-h");
	const view = presentGate(helpCall ? "help" : sub, res.text, !!res.isError, helpCall ? null : state, cfg, facts, helpCall ? null : before === undefined ? state : before);
	// gh#218: a session running an older build than the disk ships must hear it on every gate, not only at
	// start and status — a fix already released never reached the session that needed it
	let agent = agentText(res.text, view);
	if (initiated(root) && !SKEW_SAYS_ITSELF.has(sub)) {
		const skew = buildSkew(root);
		if (skew.line && !agent.includes(skew.line)) agent += `\n${AGENT_MARK}warning: ${skew.line}. Gates in this session run the older build — tell the operator at the next safe point.`;
	}
	return { agent, view };
}

/** Gates that print the build skew in their own words. */
const SKEW_SAYS_ITSELF = new Set(["start", "status", "version", "release", "help"]);

/** gh#209: say at check time that the branch fell behind the default branch, and which files both sides
 *  touched — verify's rebase is the right convenience, but it must not be where a conflict is first seen.
 *  "" when up to date or when git cannot say. Read-only: nothing is rebased or merged here. */
export async function behindNote(root: string, state: FlowState, cfg: Config): Promise<string> {
	const cwd = gateCwd(root, state);
	if (cwd === root) return "";
	const d = cfg.defaultBranch;
	const hasOrigin = !!(await originUrl(root));
	if (hasOrigin) await sh(`git fetch -q origin ${sq(d)}`, cwd, 20_000);
	const base = hasOrigin && (await sh(`git rev-parse --verify -q ${sq(`refs/remotes/origin/${d}`)}`, cwd)).ok ? `origin/${d}` : d;
	const r = await sh(`git rev-list --count HEAD..${sq(base)}`, cwd);
	const behind = Number.parseInt(r.out.trim(), 10);
	if (!r.ok || !Number.isFinite(behind) || behind === 0) return "";
	const mb = (await sh(`git merge-base HEAD ${sq(base)}`, cwd)).out.trim();
	const names = async (range: string) => new Set(mb ? (await sh(`git diff --name-only ${range}`, cwd)).out.split("\n").map((l) => l.trim()).filter(Boolean) : []);
	const mine = await names(`${sq(mb)} HEAD`);
	const both = [...(await names(`${sq(mb)} ${sq(base)}`))].filter((f) => mine.has(f));
	// merge-tree predicts the conflicts without touching the tree (git ≥ 2.38); an older git just lists the overlap
	const mt = await sh(`git merge-tree --write-tree --name-only --no-messages HEAD ${sq(base)}`, cwd);
	const conflicts = !mt.ok ? mt.out.split("\n").slice(1).map((l) => l.trim()).filter((l) => l && !/^(fatal|error|usage)/i.test(l)) : [];
	const list = (xs: string[]) => `${xs.slice(0, 8).join(", ")}${xs.length > 8 ? ` …(${xs.length - 8} more)` : ""}`;
	return `branch is ${behind} commit(s) behind ${base} — flow verify rebases it before the review deploy${conflicts.length ? `; that rebase would conflict in: ${list(conflicts)} — rebase by hand now (git rebase ${base}) and read what ${d} changed there` : both.length ? `; both sides changed: ${list(both)} (no conflict predicted)` : ""}`;
}

export function describeBranchState(b: BranchState, defaultBranch: string): string {
	if (b.commitsAhead === null) return `commits: unknown (no merge base with ${defaultBranch} — the commit proof is skipped)`;
	const line = `commits: ${b.commitsAhead} ahead of ${defaultBranch}, ${b.uncommitted} uncommitted path(s)`;
	return b.commitsAhead === 0 && (b.unreleased?.count ?? 0) > 0
		? `${line} — release-only flow: ${b.unreleased!.count} unreleased commit(s) on ${defaultBranch}${b.unreleased!.since ? ` since ${b.unreleased!.since}` : " (nothing tagged yet)"}; verify proves that tree, the version bump is the pre-release commit`
		: line;
}

// ---------------------------------------------------------------- gate runner

export interface RunResult {
	text: string;
	isError?: boolean;
}

export interface Session {
	slug: string | null;
	key: string;
	bind: (slug: string | null) => void;
	/** Name the pi session after a slug (one session = one feature: the picker shows the feature). */
	rename: (slug: string) => void;
	/** Operator messages in this session's branch so far, or null/undefined when it cannot be read — a gate
	 *  compares it with the count it recorded earlier to know whether the operator spoke since (gh#254). */
	operatorMessages?: number | null;
	/** The operator's newest message text, or null/undefined when it cannot be read (gh#299). */
	operatorText?: string | null;
	/** The operator's recent messages with their times (ms), oldest first — empty when they cannot be read. */
	operatorWords?: { text: string; at: number }[];
}
