# Concurrency: several sessions, one repo

**One Pi session = one feature = one branch and worktree.** A repo can have as many features in
flight as you like, each in its own session. This is the normal way to use dev-flow, not an edge
case.

## Binding

- A session binds to a feature only when you say so: `flow start <slug>` for a new one, or
  `flow use <slug>` for an existing one. Even a lone unfinished feature waits to be claimed.
- Binding renames the session after the slug, so the session picker shows which feature it holds.
- The binding survives reload, resume and fork.
- With nothing bound and nothing unfinished, the session has to start a flow. Work doesn't happen
  outside a flow.

## Claims

- Each bind writes a claim (`claim.json`). Gates, including `flow abort`, refuse a feature that
  another live session has claimed. `flow use <slug>` takes it over explicitly.
- The agent can't edit or delete a claim, just like `state.json`.
- **A claim ends with its session, not its process.** Hosts like pi-web run many sessions in one
  process. So dev-flow releases a session's claims when that session shuts down, and a resumed
  session reclaims what it held.
- If the host gives sessions no id, all sessions in a directory share one binding.
  `flow status` says so.

## Who may write where

A write inside worktree X is judged by X's own stage, whichever session makes it. Sessions can't
dirty each other's branches or borrow each other's approvals. The main checkout's code stays closed
while your feature is at plan or implement.

## Sharing one dev stack

A dev deploy is machine state, not branch state, so `flow verify` keeps a small registry in
`.dev-flow/dev-ports.json` (port → slug, commit, time). `flow status` shows it.

If the flow holding your port isn't waiting on its **Verified?** (it's past it, still in implement,
or gone), nobody is reviewing that deploy, so verify replaces it and says so; the holder's own
verify redeploys before it asks you. If the holder is under review and the playbook says
`parallelDev = yes`, verify runs alongside on the next free port by itself, as long as a second
instance fits the measured RAM and disk. Otherwise verify doesn't deploy. Instead it asks
**Dev port?**, showing who holds the port and how much RAM and disk are free, and offers:

- **run alongside** on the next free port (`--port=<n>`). This needs `parallelDev` not set to `no`,
  `dev`/`health` using `$DEV_FLOW_PORT`, and enough resources;
- **replace** that deploy (`--replace`);
- **wait**.

`--port` and `--replace` count as your answer, so the agent can only use them after you reply.

Only one verify at a time builds, deploys and probes on a port. Verify takes the port's lock
(`.dev-flow/dev-lock-<port>.json`) before it checks who holds the stack and keeps it until the deploy
is proven and recorded. Meanwhile `flow status` shows the port as **deploying now**. A second verify
that finds the lock taken goes alongside on the next free port when `parallelDev = yes` and a second
instance fits. Otherwise it waits for the first deploy to finish, for up to `devLockWait` seconds
(default 900), and then fails without building anything. A lock whose process has died is taken over.
Finished and aborted flows hold no port. `flow finish` stops an extra-port instance with `devDown`.
Playbook setup is in [playbook → Dev port](playbook.md#dev-port-and-parallel-flows).

With `devInstance = per-flow` there is no shared stack to ask about: each verify reserves its own
instance from `port … port + maxInstances - 1`, holds it through the Verified? answer and brings it down
on that answer (`devDown`, then its `$DEV_FLOW_DATA` is removed). When every instance is taken, verify
waits for one to free, up to `devLockWait`. See [playbook → One instance per flow](playbook.md#one-instance-per-flow).

## Reviewing what will ship

Parallel flows release while others are still working. So `flow verify` rebases a branch that fell
behind main before deploying it for your review. `flow verify --confirmed` refuses if main moved
again before you answered.
