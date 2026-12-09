/** Completions for the `/flow` slash command: what pi's editor and pi-web's composer list after `/flow `.
 *
 *  Both hosts hand over the whole argument typed so far and replace all of it with the chosen item's `value`,
 *  so a value is the full argument up to the completed word (`jira in` → `jira init`). A subcommand that
 *  takes a second word of its own ends with a space, so the next list opens at once. Pure, no I/O: open flow
 *  slugs are not offered, since a pi-web server hosts sessions of several repos and a completion call does
 *  not say which one is asking. */

export interface FlowCompletion {
	value: string;
	label: string;
	description?: string;
}

/** The operator's subcommands, in the order a flow meets them, then the tools. */
const TOP: [string, string][] = [
	["board", "open the flow board: plans, mockups, the question waiting (a tab in pi-web)"],
	["status", "where every flow stands"],
	["start", "start a feature: start <slug> [--ui|--patch|--docs] [--jira=KEY]"],
	["use", "bind this session to a flow: use <slug>"],
	["approve", "approve the plan and create the worktree"],
	["check", "run the playbook's checks"],
	["verify", "verify the branch and ask Verified?"],
	["review", "the review step before release"],
	["release", "release: bump, changelog, merge, tag"],
	["finish", "close the flow: reflection, then cleanup"],
	["abort", "unbind a flow, or --purge it"],
	["bump", "change the release call: bump <patch|minor|major|none>"],
	["spec", "OpenSpec: check the change, fold it, or see whether it is folded"],
	["jira", "Jira sync: login, init, link, create, check"],
	["reflect", "the agent's notes: list, plan, tidy"],
	["roadmap", "the backlog: add, pick, done, drop"],
	["doctor", "check structure, git and open reflections"],
	["init", "write or refresh the playbook (project.md)"],
	["version", "the dev-flow build this session runs"],
	["help", "the full command reference"],
];

/** Subcommands with words of their own. */
const SUB: Record<string, [string, string][]> = {
	jira: [
		["login", "store a scoped Atlassian API token"],
		["init", "link this project to a Jira project"],
		["status", "the link and the watch"],
		["link", "link the bound flow to an issue: link <KEY>"],
		["unlink", "unlink the bound flow"],
		["create", "create an issue from the bound flow or the roadmap"],
		["check", "check the linked issue for answers now"],
	],
	reflect: [
		["list", "open notes by id"],
		["plan", "group open notes into flows"],
		["tidy", "move closed notes to the archive"],
		["done", "check a fixed note off: done <id>"],
		["reopen", "reopen a note: reopen <id>"],
		["defer", "leave a note open: defer <id> <why>"],
		["move", "re-file a note: move <id> --playbook|--code"],
	],
	roadmap: [
		["add", "add an item: add <text>"],
		["pick", "stamp an item for flow start: pick <n> <slug>"],
		["done", "check items off: done <n>"],
		["drop", "remove items nobody wants: drop <n>"],
		["tidy", "renumber and clean up"],
	],
	review: [
		["done", "record the review: done <verdict>"],
		["--skip", "ship without a review (operator-granted)"],
	],
	bump: [
		["patch", "a patch release"],
		["minor", "a minor release"],
		["major", "a major release"],
		["none", "merge unreleased: no bump, no tag"],
	],
	spec: [["check", "what Approve? would say about the change, recording nothing"], ["sync", "fold the change into openspec/specs/"]],
};

const items = (list: [string, string][], head: string, word: string, more: (w: string) => boolean): FlowCompletion[] =>
	list.filter(([w]) => w.startsWith(word)).map(([w, d]) => ({ value: `${head}${w}${more(w) ? " " : ""}`, label: w, description: d }));

/** What `/flow <prefix>` completes to, or null when there is nothing to offer (pi then shows no list). */
export function flowCompletions(prefix: string): FlowCompletion[] | null {
	const text = prefix.replace(/^\s+/, "");
	const words = text.split(/\s+/);
	let out: FlowCompletion[] = [];
	if (words.length === 1) out = items(TOP, "", words[0].toLowerCase(), (w) => w in SUB);
	else if (words.length === 2 && SUB[words[0]]) out = items(SUB[words[0]], `${words[0]} `, words[1].toLowerCase(), () => false);
	// a word already typed in full needs no list: Enter runs it
	if (out.length === 1 && out[0].value.trim() === text.trim()) return null;
	return out.length ? out : null;
}
