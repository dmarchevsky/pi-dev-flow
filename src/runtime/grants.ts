/** dev-flow runtime — `--confirmed` means "the operator said it in chat" (gh#190). The gates cannot read the
 *  chat, so on its own the flag is the agent's word: a refused `start --ui` came straight back with
 *  `--confirmed`, and a plain start was upgraded to `--ui --confirmed` with nobody asked. The flow tool can
 *  count the operator's messages in the session, which is enough to refuse the two shapes seen:
 *
 *  A. a gate asked for the operator's word (NEEDS-OPERATOR, or an "operator-granted" refusal) and the same
 *     gate is re-run with --confirmed before any operator message arrived;
 *  B. a feature started in this session has its mockup gate dropped (--no-ui) with --confirmed before any
 *     operator message arrived after the start. (--patch/--docs need no grant at start: the Approve? answer
 *     grants them, and rule A binds that.)
 *
 *  --confirmed is not the only answer a gate takes: `Dev port?` is answered with --replace or --port=<n>
 *  (gh#203), and those bind the same way — a re-run of the gate that asked, carrying any of them, needs
 *  an operator message after the question.
 *
 *  It never decides what the operator meant — one message after the question is all it asks for. The question
 *  counts from when the operator first saw it: an agent often asks a checkpoint in its own closing message
 *  before it runs the gate, and the gate's formal question then comes after the operator's answer (LET-13:
 *  "release" refused, asked again). So a checkpoint word the agent's closing message asks is noted too
 *  (grantNoteChatAsk), and an operator message after it answers the gate that asks the same word.
 *
 *  One answer stands for a second question: an operator who answers Approve? with "drop" has given their word
 *  for the abort gate's Drop plan? too (LET-32: "drop this", refused, asked again, "drop").
 *
 *  A request is its own answer: an operator who writes "create a bug" has given their word for the Create Jira
 *  issue? question the agent's preview call asks next (seen twice: "Create a bug", refused, asked again, "Create it").
 *
 *  A session it cannot read (no session manager) is not checked. Pure module: no pi imports. */
import { NEEDS_OPERATOR } from "../core.ts";

/** Operator messages in a session branch, or null when the branch cannot be read. */
export function operatorMessageCount(entries: readonly unknown[] | null | undefined): number | null {
	if (!Array.isArray(entries)) return null;
	let n = 0;
	for (const e of entries) {
		// SAFETY: narrow structural view of the SessionEntry union; only a user message is counted
		const m = e as { type?: string; message?: { role?: string } };
		if (m.type === "message" && m.message?.role === "user") n++;
	}
	return n;
}

/** Approve? is answered over a plan the operator could have read (LET-48): an agent took a Jira ticket, wrote the
 *  whole plan, never asked, and ran `flow approve --confirmed --note="operator answered via Jira…"` on an answer
 *  nobody gave. Rule A could not see it — no gate had asked yet — and the only operator message was the kickoff
 *  prompt, sent before `flow start`. True when, after the last `flow start`/`flow use` that took up a new slug in
 *  the branch (a mode re-start of the same slug keeps its first one), the agent
 *  wrote or edited files under `.dev-flow/<slug>/plan/` and no operator message came after that start. An
 *  operator's "approve" right before a start with no plan written since (a docs or patch flow proposed in chat)
 *  stays an answer, and so does one given after the start: fixing the plan after Approve?'s own refusal must not
 *  spend the operator's word twice (gh#338). False when the branch holds no start or use (nothing to judge by). */
export function planUnansweredSince(entries: readonly unknown[] | null | undefined): boolean {
	if (!Array.isArray(entries)) return false;
	let lastStart = -1;
	let lastUser = -1;
	let planWritten = false;
	const taken = new Set<string>();
	entries.forEach((e, i) => {
		// SAFETY: narrow structural view of the SessionEntry union; user messages and assistant tool calls are read
		const m = e as { type?: string; message?: { role?: string; content?: unknown } };
		if (m.type !== "message") return;
		if (m.message?.role === "user") {
			lastUser = i;
			return;
		}
		if (m.message?.role !== "assistant" || !Array.isArray(m.message.content)) return;
		for (const c of m.message.content as { type?: string; name?: string; arguments?: Record<string, unknown> }[]) {
			if (c?.type !== "toolCall") continue;
			const a = c.arguments ?? {};
			const flowArgs = Array.isArray(a.args) ? (a.args as unknown[]).map(String) : [];
			// a re-start that only changes the mode (`start <slug> --ui|--patch`) keeps the slug's first baseline
			const slug = flowArgs.slice(1).find((x) => !x.startsWith("-")) ?? "";
			if (c.name === "flow" && (flowArgs[0] === "start" || flowArgs[0] === "use") && !taken.has(slug)) {
				taken.add(slug);
				lastStart = i;
				planWritten = false;
			} else if (lastStart >= 0 && (c.name === "write" || c.name === "edit") && /(?:^|[\\/])\.dev-flow[\\/][^\\/]+[\\/]plan[\\/]/.test(String(a.path ?? ""))) planWritten = true;
		}
	});
	return lastStart >= 0 && planWritten && lastUser < lastStart;
}

/** The text of the operator's newest message in the branch, or null when it cannot be read. */
export function lastOperatorText(entries: readonly unknown[] | null | undefined): string | null {
	if (!Array.isArray(entries)) return null;
	for (let i = entries.length - 1; i >= 0; i--) {
		// SAFETY: narrow structural view of the SessionEntry union; only a user message's text is read
		const m = entries[i] as { type?: string; message?: { role?: string; content?: unknown } };
		if (m.type !== "message" || m.message?.role !== "user") continue;
		const c = m.message.content;
		if (typeof c === "string") return c;
		if (Array.isArray(c)) return c.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join(" ");
		return "";
	}
	return null;
}

/** The operator's recent messages, oldest first, with their entry times (ms) — a gate retried after a refusal
 *  still hears an answer given before it (gh#299: "Approve minor", refused, then "Go"). */
export function operatorWords(entries: readonly unknown[] | null | undefined, max = 30): { text: string; at: number }[] {
	if (!Array.isArray(entries)) return [];
	const out: { text: string; at: number }[] = [];
	for (let i = entries.length - 1; i >= 0 && out.length < max; i--) {
		// SAFETY: narrow structural view of the SessionEntry union; only a user message's text and time are read
		const m = entries[i] as { type?: string; timestamp?: string; message?: { role?: string; content?: unknown } };
		if (m.type !== "message" || m.message?.role !== "user") continue;
		const c = m.message.content;
		const text = typeof c === "string" ? c : Array.isArray(c) ? c.map((p) => (p && typeof p === "object" && (p as { type?: string }).type === "text" ? String((p as { text?: unknown }).text ?? "") : "")).join(" ") : "";
		const at = m.timestamp ? Date.parse(m.timestamp) : Number.NaN;
		out.unshift({ text, at: Number.isFinite(at) ? at : 0 });
	}
	return out;
}

/** Whether the operator's words name this release call (gh#299): `minor` for minor, `unreleased` / `no version`
 *  / `don't release` for unreleased. Null words (unreadable) are taken as naming it — nothing to check against. */
export function namesReleaseCall(words: string | null, choice: string): boolean {
	if (words === null) return true;
	const w = words.toLowerCase();
	if (choice === "unreleased") return /\bunreleased\b|\bno[- ]?version\b|\bdon'?t (?:release|version|bump)\b|\bwithout (?:a )?(?:release|version|bump)\b|\bno (?:release|bump)\b/.test(w);
	return new RegExp(`\\b${choice}\\b`).test(w);
}

/** Whether the operator's words drop the feature (LET-32). Null words (unreadable) never do: they cannot
 *  grant a deletion. */
export function namesDrop(words: string | null | undefined): boolean {
	return !!words && /\b(?:drop|abort|abandon|scrap|kill|cancel)\b/i.test(words);
}

/** Whether the operator's words ask for a new Jira issue ("create a bug", "file a ticket for it", "open an issue").
 *  The request is the word Create Jira issue? asks for: the preview the agent runs next must not ask it again.
 *  Null words (unreadable) never do. */
export function namesIssueCreate(words: string | null | undefined): boolean {
	return !!words && /\b(?:create|open|file|make|raise|log|new)\b[^.!?\n]{0,40}?\b(?:bug|issue|ticket|task|story|jira)\b/i.test(words);
}

export interface GrantLedger {
	/** per session: the gate that last asked for the operator's word, the word it asked, and the operator-message count then */
	asked: Map<string, { sub: string; users: number; word?: string }>;
	/** per session + slug: the operator-message count when start created the feature */
	started: Map<string, number>;
	/** per session: the checkpoint word the agent's last closing message asked in chat, and the operator-message count then */
	chatAsked: Map<string, { word: string; users: number }>;
}

export const newGrantLedger = (): GrantLedger => ({ asked: new Map(), started: new Map(), chatAsked: new Map() });

/** The checkpoint words an agent asks in chat: a gate's word, not any question. */
const CHECKPOINT = /\b(Approve|Verified|Release|Finish)\?/g;

/** The word a NEEDS-OPERATOR result asks for, if it names one. */
const askedWord = (text: string): string | undefined => new RegExp(`^${NEEDS_OPERATOR} ([A-Z][\\w -]*\\?)`).exec(text)?.[1];

/** Note the checkpoint the agent's closing message asks in chat (its last one), or forget the last when it asks
 *  none: the question stands from here, for the gate that asks the same word once the operator answers. */
export function grantNoteChatAsk(key: string, text: string, users: number | null, ledger: GrantLedger): void {
	if (users === null) return;
	const words = [...text.matchAll(CHECKPOINT)].map((m) => `${m[1]}?`);
	if (words.length) ledger.chatAsked.set(key, { word: words[words.length - 1], users });
	else ledger.chatAsked.delete(key);
}

const ASKS_FOR_WORD = /operator-granted|operator's (?:explicit )?word|the operator must grant/;
/** Mode flags that loosen a gate and need a grant of their own. --ui only tightens one; --patch and --docs
 *  are granted by the Approve? answer, which rule A already binds; --no-ui (dropping the mockup gate) is the one left. */
const MODE_FLAGS = ["--no-ui"];
/** Flags that carry the operator's answer to the question a gate asked — `--confirmed`, and the
 *  `Dev port?` answers (gh#203). */
export function answerFlags(args: readonly string[]): string[] {
	return args.filter((a) => a === "--confirmed" || a === "--replace" || a.startsWith("--port="));
}
const slugOf = (args: readonly string[]) => args.slice(1).find((a) => !a.startsWith("--")) ?? "";

/** The refusal for a `--confirmed` no operator message stands behind, or null when the call may run. */
export function grantCheck(args: readonly string[], key: string, users: number | null, ledger: GrantLedger, operatorText?: string | null, planUnanswered = false): string | null {
	const answers = answerFlags(args);
	if (users === null || !answers.length) return null;
	const sub = args[0] ?? "";
	if (sub === "approve" && args.includes("--confirmed") && planUnanswered)
		return `${NEEDS_OPERATOR} Approve? — no operator message since the plan was written — the operator has not seen it: ask Approve? in chat (dev-flow mirrors it to Jira), stop, and run flow approve --confirmed only on their reply. A --note is not an answer, and the request that opened the session does not cover a plan written after it. This refusal is the guard working, not a bug to retry around`;
	const asked = ledger.asked.get(key);
	// asked in chat before the gate asked: an operator message after the chat question answers it
	const chat = ledger.chatAsked.get(key);
	// LET-32: a "drop" answer to Approve? asked in chat is the operator's word for the abort gate's Drop plan?
	const droppedAtApprove = sub === "abort" && asked?.word === "Drop plan?" && chat?.word === "Approve?" && users > chat.users && namesDrop(operatorText);
	// the operator's own message already asked for the issue ("create a bug"): the preview's Create Jira issue?
	// came after it in the same turn, and asking again only repeats their word back to them
	const askedForIssue = sub === "jira" && args[1] === "create" && asked?.sub === "jira" && asked.word === "Create Jira issue?" && users === asked.users && namesIssueCreate(operatorText);
	const answeredInChat = (!!asked?.word && chat?.word === asked.word && users > chat.users) || droppedAtApprove || askedForIssue;
	// gh#284: Dev port? is answered by --replace or --port=<n>; a --confirmed there would record Verified? over a deploy
	// nobody has seen yet, on a word the operator gave to a different question
	if (asked && asked.sub === sub && asked.word === "Dev port?" && args.includes("--confirmed"))
		return `${NEEDS_OPERATOR} flow ${sub} asked Dev port?, and --confirmed does not answer it — the operator's choice is --replace or --port=<n>, without --confirmed: Verified? is asked again over the running app once the deploy is up`;
	if (asked && asked.sub === sub && users <= asked.users && !answeredInChat)
		return `${NEEDS_OPERATOR} no operator message since flow ${sub} asked for their word — ${answers.join(" ")} records the operator's answer in chat, it is not yours to give. A word given before the question does not count, so re-running now is refused again: ask in chat, stop, and re-run once they reply. This refusal is the guard working, not a bug to retry around`;
	if (sub === "start" && args.includes("--confirmed") && args.some((a) => MODE_FLAGS.includes(a))) {
		const at = ledger.started.get(`${key}\u0000${slugOf(args)}`);
		if (at !== undefined && users <= at)
			return `${NEEDS_OPERATOR} ${args.filter((a) => MODE_FLAGS.includes(a)).join(" ")} on ${slugOf(args)} is operator-granted, and the operator has said nothing since it started — ask them in chat whether to turn it on, stop, and re-run with --confirmed once they reply`;
	}
	return null;
}

/** Note what a flow call's result means for later grants. */
export function grantRecord(args: readonly string[], key: string, users: number | null, res: { text: string; isError?: boolean }, ledger: GrantLedger): void {
	if (users === null) return;
	const sub = args[0] ?? "";
	// gh#283: a stopped or waiting publish resumes on a re-run and asks nobody — its prose may still mention the
	// operator's word (a real failure's way forward), which must not turn the resume into a question
	const resumable = /(?:^|\n)publish (?:stopped|waiting) —/.test(res.text);
	// gh#338: a gate refusing its work (`release gate FAILED: … re-run with --no-marker-check on the operator's word`)
	// asks no question — it must not spend the answer the operator already gave; only a real ask re-arms
	const workRefusal = /^[\w-]+(?: [\w-]+)? (?:gate )?FAILED\b/.test(res.text);
	if (res.isError && !resumable && (res.text.startsWith(NEEDS_OPERATOR) || (!workRefusal && ASKS_FOR_WORD.test(res.text)))) {
		ledger.asked.set(key, { sub, users, word: askedWord(res.text) });
		return;
	}
	if (!res.isError && ledger.asked.get(key)?.sub === sub) {
		// the question was answered: neither it nor the chat question before it answers a later one
		const word = ledger.asked.get(key)?.word;
		ledger.asked.delete(key);
		if (word && ledger.chatAsked.get(key)?.word === word) ledger.chatAsked.delete(key);
	}
	if (!res.isError && sub === "start" && /\bstarted at stage\b/.test(res.text)) ledger.started.set(`${key}\u0000${slugOf(args)}`, users);
}

/** A refusal that is the work failing, not the process: a red test, a broken build, a deploy that did not come up. */
const WORK_FAILURE = /check run at the gate failed|\bbuild FAILED\b|dev deploy FAILED|probe FAILED|served-build check FAILED|after-merge check "[^"]*" failed|has not passed|publish stopped — PR #\d+ checks failed/;
/** The release gate still waiting on CI, or finish handing over the release-stage items: re-running it is the
 *  instruction, never a sign the agent is stuck. */
const WAITING = /(?:^|\n)(?:publish waiting|release-stage work) —/;
/** `flow check|test|health` reporting a red run — the answer those tools exist to give. A refusal from them that
 *  is not a run (nothing configured, no feature bound) stays friction. */
const RED_RUN = /^(?:tier-1 checks:|test: FAIL|health: FAIL)/;
const CHECK_SUBS = new Set(["check", "test", "health"]);

/** Refusals in a row per session and gate — the second one in a row is what makes a work failure friction. */
export type RefusalStreak = Map<string, { sub: string; n: number }>;

/** Is this flow result friction the closing reflection should look at? A question for the operator is not, and
 *  neither is a failing check: finding red tests is what `flow check` is for, and counting it made nearly every
 *  flow "have friction", so the reflection worker ran on flows that had none. Friction is a self-granted
 *  answer, a process refusal (wrong stage, missing plan, a proof that does not hold), or the same gate
 *  refusing twice in a row whatever the cause — the agent is stuck on it. */
export function isFriction(args: readonly string[], key: string, res: { text: string; isError?: boolean }, selfGrant: boolean, streak: RefusalStreak): boolean {
	const sub = args[0] ?? "";
	if (selfGrant) return true;
	if (!res.isError) {
		if (streak.get(key)?.sub === sub) streak.delete(key);
		return false;
	}
	if (res.text.startsWith(NEEDS_OPERATOR) || WAITING.test(res.text)) return false;
	if (CHECK_SUBS.has(sub) && RED_RUN.test(res.text)) return false;
	const prev = streak.get(key);
	const n = prev?.sub === sub ? prev.n + 1 : 1;
	streak.set(key, { sub, n });
	return n >= 2 || !WORK_FAILURE.test(res.text);
}
