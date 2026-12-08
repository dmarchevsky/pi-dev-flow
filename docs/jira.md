# Jira sync

Optional. It is off until you run `flow jira init` in a project. Once on, a flow can start from a Jira issue. Every question dev-flow asks you is also posted on the issue, with each new round of the plan in the comment itself, mockups shown inline, and any screenshots it names attached. You can answer there, with a comment or by moving the issue, and the flow carries on.

It talks to Atlassian's official **Rovo MCP server** (`https://mcp.atlassian.com/v2/mcp`). That server is its only path to Jira: every read and write goes through its tools, and nothing goes to Jira's REST API. Jira Cloud only.

## Setup

1. **Create a scoped API token for the Atlassian MCP app** at id.atlassian.com → Security → API tokens → *Create API token with scopes*. Give it `read:jira:agent-interface` and `write:jira:agent-interface`; `search:jira:agent-interface` is optional. An org admin must have turned on API-token authentication for the Rovo MCP server (Atlassian Administration → Rovo MCP server). A plain token (*Create API token*) does not work: with one, the MCP server offers only its search tool. dev-flow sends the token as `Authorization: Bearer <token>`. No email is needed.
2. **Run `/flow jira login [site]`** and type the site and the token into its dialogs. dev-flow checks the token against the MCP server before it saves anything. The token must reach the site and name your account, and the server must offer every tool dev-flow uses. If one is missing, the check names the scope the token lacks. The token is saved to `~/.pi/agent/dev-flow/jira.json` (mode 0600). It never passes through the chat or the agent, and is never written to `project.md`. You can use environment variables instead: `JIRA_SITE` and `JIRA_API_TOKEN` override the file.
3. **Ask the agent to set up Jira sync.** It runs `flow jira init`, which asks you one question at a time:
   - **Jira project?** Which project this repo syncs with.
   - **Issue types?** The types a flow may start from, such as Story or Bug.
   - **Who answers?** Whose comments count as your answer. dev-flow posts as the token's account. If that is a separate account, such as a bot made for the agent, name the account you comment as. dev-flow lists the people on the project's recent issues with their account ids. Pick `token` when the token is your own.
   - **Mapping OK?** For each type, dev-flow reads its workflow and suggests a status for each flow stage. You can change any of them.

The answers are written to `project.md`:

```flow-jira
site = acme.atlassian.net
cloudId = …
project = DEV
issueTypes = Story, Bug
answerers = 557058:1361862d-…
status.Story.plan = To Do, Backlog
status.Story.implement = In Progress
status.Story.pre-release = In Review
status.Story.release = Ready for Release
status.Story.done = Done
status.Story.dropped = Won't Do
```

| Key | Meaning |
|---|---|
| `status.<Type>.<stage>` | Statuses that mean that stage: `plan`, `implement`, `pre-release`, `release`, `done` (the flow finished) or `dropped` (the flow was aborted). dev-flow moves the issue to the first one listed. `flow jira init` suggests a cancel-style status (Won't Do, Cancelled, Dropped…) for `dropped`, and never for `done`. |
| `answerers` | Whose comments answer dev-flow's questions and can approve its gates: Jira account ids, or `token` for the token's own account. The default is `token`. Set it when dev-flow posts as a bot account and you answer as yourself; otherwise your comments are shown as information only. An account id is the last part of your Jira profile URL (`…/jira/people/<id>`). |
| `mirror` | `asks` (the default) posts the agent's closing message when it asks you something. `all` posts every closing message. |
| `watch` | How long to wait between checks for your reply after a question: `30m, 1h, 2h, 4h` by default. The last interval repeats. |
| `watchCap` | Stop checking this long after the question. Default `72h`. |

## Working from an issue

- **"Start a flow for DEV-12"** runs `flow start --jira=DEV-12`. The issue must be in the project and of a synced type. The flow's slug comes from the issue key and summary, and the description seeds the plan: `## Why` in `plan/proposal.md` (`plan/plan.md` under `specs = plan`). dev-flow posts a "started" comment and moves the issue to its `plan` status. To link a flow that is already running, use `flow jira link DEV-12`.
- **No issue yet?** When you start a flow without naming an issue, the agent offers three choices: create a new issue in the synced project, link an existing one, or go without. The agent shows you the summary, type and description before anything is created (`flow jira create`), and links the new issue to the flow. Starting with `--no-jira` skips the offer.
- **Issues for roadmap items.** Ask the agent to create issues for roadmap items (`flow jira create --roadmap=2,5`). You see the list first. Each item's text becomes the summary and its brief the description, and the item is stamped with its key (`- [ ] Dark mode [DEV-14]`). When that item is picked and started, the flow links to its issue automatically.
- **Questions go to the issue.** When the agent stops to ask you something, its message is also posted as a comment. Any screenshot the message names by path is attached. The same message is never posted twice, and the same file never uploaded twice.
- **The plan goes in the comment, one version per round.** At the plan stage, the comment that asks you something also carries the plan: a "Plan v1 — <title>" heading, then the plan itself (an OpenSpec change rendered in reading order, or `plan.md`), with its mockups shown where the plan puts them. Mockups in `plan/mockups/` that the plan doesn't embed are shown after it, under "Mockups". When the plan changes and you are asked again, the next comment carries plan v2, with a line naming what changed since v1: the sections changed, added or removed, and the images that changed. A re-rendered mockup counts as a change. If you are asked about an unchanged plan, the comment links to the comment that carries it instead of posting it again. Until the plan is more than the issue's own description, no plan is posted.
- **OpenSpec flows: the change is saved on the issue.** The change never enters git, so the issue
  is its record. Each plan version's comment renders the proposal, design, each delta spec and the
  tasks. The change's files are also attached verbatim as `openspec-<slug>-v<n>.md`, once per
  distinct change. When the flow reaches release, the change as it shipped is attached as
  `openspec-<slug>-final.md`, mid-stage edits included, with a comment naming it.
- **Images are uploaded once per content.** An image that hasn't changed since an earlier version is shown again from its first upload, captioned "unchanged since v1". A mockup re-rendered under the same name is uploaded under a versioned name, such as `login-390.v3.png`, and captioned "changed in v3", so each version's comment keeps showing its own copy. A plan too long for one comment (Jira's limit is 32,767 characters) goes out as consecutive comments, split between `##` sections and marked "part 1/2", "part 2/2".
- **If your site refuses HTML comments.** Inline images need the comment to go in Jira's HTML content format. If the site has that turned off, dev-flow posts the plan as markdown, attaches its images as files once each, and says why. It doesn't try HTML again for that flow.
- **If Jira can't show the images this time.** Atlassian sometimes refuses a comment because it "would lose inline media". HTML still works on the site; the images just didn't resolve on that try. dev-flow waits a few seconds and tries once more. If it fails again, that one plan version goes as markdown with its images attached, and the next version tries inline images again.
- **The approved plan always reaches the issue.** When the plan is approved, dev-flow posts it to the issue as a new version, unless that exact version is already there. This covers approvals that never passed through a mirrored question: you approved in chat, or the issue was created or linked at the moment you approved. If the identical plan was already posted with the Approve? question, the approval comment links to it. A flow linked to an issue after approval gets its plan posted at link time.
- **Answering in Jira:**
  - **Comment**, for example "Approved", "Verified", or a change request. Only comments from the `answerers` accounts count as your answer: by default the token's owner, which is you when the token is your own. Other people's comments are shown in the session as information and never approve anything.
  - **Move the issue** to the status mapped to the next stage. A move to `implement` answers Approve?, `pre-release` answers Verified?, `release` answers Release?, and `done` answers Finish?. A move to `dropped` answers nothing: the agent asks you whether to abort the flow. This holds even when the agent asked in its own words and has not formally asked yet: moving the issue into the next stage's status answers the checkpoint the flow's current stage ends on. If a different question is pending, only that question is answered. Any other move is shown as information.

  Your answer arrives in the session as your own message, so the gates treat it exactly like a chat reply.
- **dev-flow moves the issue too.** When a stage changes (approve, verify, release, finish), it moves the issue to the mapped status if the workflow allows that transition. If it can't, it says so and the flow carries on.
- **An aborted flow drops its issue.** `flow abort` moves the issue to the type's `dropped` status, never to `done`, and comments that the feature was aborted, not finished, and what that left behind:
  - at the plan stage: the feature is dropped, and nothing was built;
  - with `--purge`: its worktree, branch and plan were removed;
  - a plain abort later on: work stopped, and the branch and worktree are kept.

  With no `dropped` status mapped, the issue stays where it is and the abort says so. A playbook from before `dropped` existed still works: a cancel-style status in its `done` list is used. Re-running `flow jira init` moves it to `dropped`. If the workflow has no cancel-style status, add one in Jira (or map any status with `--map=<Type>.dropped=<Status>`). Any watch on the issue stops. `flow use <slug>` on an aborted flow resumes it: the issue moves back to its stage's status, with a comment saying so.

## Watching for your reply

After a question is posted, dev-flow watches the issue for up to 72 hours (`watchCap`). It costs no model tokens.

- **Every minute it probes**: one small call that reads only the issue's last-changed time and status. A comment or a status move changes them, and the full check (comments and status, two calls) runs at once. So your answer reaches the session within about a minute. Jira reports that time only to the minute, so after a change dev-flow checks once more a minute later; an answer posted in the same minute is not missed. Set the interval with `probe = 2m` in the `flow-jira` block (15 seconds at least), or turn it off with `probe = off`. A failing probe slows down, up to every 15 minutes, until it succeeds again.
- **The `watch` schedule is the backstop**: full checks after 30 minutes, then 1 hour later, 2 hours later, and every 4 hours after that. They report errors the probe keeps quiet about. With `probe = off`, they are the only checks.
- An open question costs about 60 small calls an hour; nothing is polled while no question is open.

- **In pi-web**, an idle session is normally shut down after 10 minutes. While a watch is waiting, dev-flow holds pi-web's session-liveness lease, so the session stays alive to receive your answer. The lease is released when you answer, when the cap passes, or when you reply in chat instead.
- **If the session ends anyway** (pi-web restarted, or you closed it), the question stays recorded. When you open the session again, dev-flow checks Jira right away and resumes watching.
- **Answering in chat** stops the watch. The next question is posted and watched again.
- `flow jira check` checks now. `flow jira status` shows the links and any watch in progress.

## The agent's own Jira tools

In a synced project, dev-flow also registers the Atlassian MCP server for the agent as `atlassian`, so it can read the issue, linked issues and comments when it needs to. The tools are found through tool search. If your `mcp.json` already has a server with that name, yours is used.

## Limits

- Jira Cloud only. The Rovo MCP server does not serve Jira Data Center.
- Attachments use the MCP server's two-step upload. Step one returns a short-lived Atlassian Media upload as a `curl` command. dev-flow never runs it. It reads the URL and token from the command, accepting only an https request to `api.media.atlassian.com`, sends the file itself, then attaches the file with step two.
- MCP only. A scoped token works on the MCP server and nowhere else, so there is no REST fallback. Transient failures are retried with backoff: 429s, 5xx answers, timeouts and dropped connections. A write, such as a comment, a new issue, a transition or an attachment, is retried only when the server answered 429 or 503, meaning it did not run the request. A write is never sent twice because its answer was lost.
- Reply checks read the newest 100 comments on the issue, 20 per request.
- dev-flow polls Jira; it does not use webhooks, which would need a public URL for Jira to call.
