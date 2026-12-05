/** dev-flow runtime — the Jira reply watch: per session, one timer checking the linked issue on the playbook's
 *  schedule (30m, 1h, 2h, 4h, … until watchCap after the question), with no model turn — each check is two
 *  HTTP calls. Between scheduled checks a probe looks every `probe` seconds (default 1m) whether the issue
 *  changed — one small call — and runs the full check as soon as it did, so an answer arrives within about a
 *  minute; the schedule stays as the backstop. An answer is delivered as the operator's message and ends the
 *  watch.
 *
 *  While a watch is armed, pi-web's session-liveness registry keeps the session from being reaped as idle
 *  (pi-web docs/integrations.md: Symbol.for("@agegr/pi-web/session-liveness/v1")); elsewhere the lease is a
 *  no-op and the timer simply lives as long as the process. A session that ends keeps `jira.watch` in state,
 *  and the next session_start catches up and re-arms it. */
import { loadProject } from "../projectmd.ts";
import { probeSecs } from "../jira/config.ts";
import { nextCheckDelay, type Relay } from "../jira/sync.ts";
import { dfDir, readState } from "./base.ts";
import { checkReplies, disarmWatch, probeIssue, recordStamp } from "./jira.ts";

export interface WatchDeps {
	/** deliver relays to the session `key` */
	relay: (key: string, relays: Relay[]) => void;
	/** a note for the operator only (watch stopped, check failed) */
	note: (key: string, text: string) => void;
	setTimer?: (fn: () => void, ms: number) => unknown;
	clearTimer?: (t: unknown) => void;
	nowMs?: () => number;
}

interface Armed {
	root: string;
	slug: string;
	timer: unknown;
	at: number;
}

type LivenessRegistry = { version: number; register: (o: { name: string; sessionId: string; sessionFile?: string; isActive: () => boolean }) => () => void };

/** The longest a single timer waits; a long interval is reached by re-arming (Node timers cap near 24.8 days). */
const MAX_TIMER_MS = 6 * 3600 * 1000;
const MINUTE_MS = 60_000;
/** A failing probe backs off, doubling, up to this; the scheduled checks still report the failure. */
const MAX_PROBE_BACKOFF_MS = 15 * 60_000;

/** What a timer does when it fires: the scheduled full check, a probe, or just re-arm (a long wait in parts). */
type Wake = "check" | "probe" | "partial";

export class JiraWatch {
	private readonly armed = new Map<string, Armed>();
	private readonly leases = new Map<string, () => void>();
	private readonly busy = new Set<string>();
	/** the probe interval of a session whose probe is failing (backed off); absent = the configured one */
	private readonly backoff = new Map<string, number>();
	/** a stamp the probe has seen but not yet settled: Jira's `updated` is minute-precision (17:03-0800), so a
	 *  comment later in the same minute leaves it unchanged — the stamp counts as read only after a full check
	 *  that ran a minute or more after it was first seen, i.e. after that minute ended */
	private readonly unsettled = new Map<string, { stamp: string; firstSeen: number }>();
	private readonly deps: WatchDeps;

	constructor(deps: WatchDeps) {
		this.deps = deps;
	}

	private now() {
		return this.deps.nowMs?.() ?? Date.now();
	}

	isArmed(key: string): boolean {
		return this.armed.has(key);
	}

	nextAt(key: string): number | undefined {
		return this.armed.get(key)?.at;
	}

	/** Hold pi-web's liveness lease for this session while a watch is armed (once per session). */
	lease(key: string, sessionId: string | undefined, sessionFile: string | undefined): void {
		if (this.leases.has(key) || !sessionId) return;
		const reg = (globalThis as Record<symbol, unknown>)[Symbol.for("@agegr/pi-web/session-liveness/v1")] as LivenessRegistry | undefined;
		if (reg?.version !== 1) return;
		try {
			this.leases.set(key, reg.register({ name: "pi-dev-flow jira watch", sessionId, sessionFile, isActive: () => this.armed.has(key) }));
		} catch {
			/* a registry that refuses leaves pi-web's idle timeout in charge */
		}
	}

	/** (Re)arm the watch of `slug` in session `key` from its state: the next probe or scheduled check, whichever
	 *  comes first, or nothing when the flow has no open question; past the cap the watch is dropped with a note. */
	arm(key: string, root: string, slug: string): void {
		this.cancel(key);
		const st = readState(root, slug);
		const cfg = loadProject(dfDir(root)).cfg.jira;
		const w = st?.jira?.watch;
		if (!cfg || !w) return;
		const delay = nextCheckDelay(cfg, Date.parse(w.since), w.checks, this.now());
		if (delay === null) {
			disarmWatch(root, slug);
			this.backoff.delete(key);
			this.deps.note(key, `Jira ${st!.jira!.key}: no answer to ${w.ask} within the watch window — stopped watching. Answer here, or run flow jira check after answering in Jira.`);
			return;
		}
		const probeMs = probeSecs(cfg) ? (this.backoff.get(key) ?? probeSecs(cfg) * 1000) : Infinity;
		const [ms, wake]: [number, Wake] = probeMs < delay ? [Math.min(probeMs, MAX_TIMER_MS), "probe"] : delay > MAX_TIMER_MS ? [MAX_TIMER_MS, "partial"] : [delay, "check"];
		const set = this.deps.setTimer ?? ((fn: () => void, t: number) => setTimeout(fn, t).unref?.() ?? undefined);
		const timer = set(() => void this.tick(key, root, slug, wake), ms);
		this.armed.set(key, { root, slug, timer, at: this.now() + ms });
	}

	/** Run one check now (catch-up), then re-arm. */
	async checkNow(key: string, root: string, slug: string): Promise<void> {
		await this.tick(key, root, slug, "check");
	}

	private async tick(key: string, root: string, slug: string, wake: Wake): Promise<void> {
		this.armed.delete(key);
		if (wake === "partial") return this.arm(key, root, slug);
		if (this.busy.has(key)) return;
		this.busy.add(key);
		try {
			const cfg = loadProject(dfDir(root)).cfg;
			if (wake === "probe") {
				const p = await probeIssue(root, cfg, slug);
				if ("error" in p) {
					const cur = this.backoff.get(key) ?? probeSecs(cfg.jira ?? {}) * 1000;
					this.backoff.set(key, Math.min(cur * 2, MAX_PROBE_BACKOFF_MS));
				} else {
					this.backoff.delete(key);
					if (p.changed) {
						const at = this.now();
						const r = await checkReplies(root, cfg, slug, { scheduled: false });
						if (r.relays.length) this.deps.relay(key, r.relays);
						if (!r.error && p.stamp) {
							const u = this.unsettled.get(key);
							if (u?.stamp !== p.stamp) this.unsettled.set(key, { stamp: p.stamp, firstSeen: at });
							else if (at - u.firstSeen >= MINUTE_MS) {
								recordStamp(root, slug, p.stamp);
								this.unsettled.delete(key);
							}
						}
					}
				}
			} else {
				const r = await checkReplies(root, cfg, slug);
				if (r.error) this.deps.note(key, `Jira check failed (will retry on schedule): ${r.error}`);
				if (r.relays.length) this.deps.relay(key, r.relays);
			}
		} catch (e) {
			if (wake === "check") this.deps.note(key, `Jira check failed (will retry on schedule): ${(e as Error).message}`);
		} finally {
			this.busy.delete(key);
		}
		this.arm(key, root, slug);
	}

	/** Stop the timer (the state keeps its watch, so a later session can resume it). */
	cancel(key: string): void {
		const a = this.armed.get(key);
		if (!a) return;
		(this.deps.clearTimer ?? ((t: unknown) => clearTimeout(t as NodeJS.Timeout)))(a.timer);
		this.armed.delete(key);
	}

	/** The session ended: stop the timer and give the lease back. */
	release(key: string): void {
		this.cancel(key);
		this.backoff.delete(key);
		this.unsettled.delete(key);
		this.leases.get(key)?.();
		this.leases.delete(key);
	}
}
