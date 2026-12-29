# Durable Hub

The Agent Hub runs on [Pi Durable](https://www.npmjs.com/package/@earendil-works/pi-durable). The
operator's turns run in a separate host process and are recorded in a persistent store. The Hub
window you type into only shows them. Since this release Durable is the Hub's only backend: the
Legacy backend, where Pi ran the operator's turn inside the Hub window's own process, was removed.

This page explains what that means for you: how a Hub session runs, how you stop, continue and
recover it, and what changed compared with a Legacy Hub. The full operator surface (roles,
practices, the Verification Contract, coms) is described in the
[agent-hub README](../.pi/harnesses/agent-hub/README.md). Goals are described in
[hub-goal.md](hub-goal.md).

## What changed

| Before (Legacy Hub) | Now (Durable Hub) |
|---|---|
| Pi ran the operator's turn inside the Hub process. Closing the window lost a turn in flight. | Each turn is a Durable **request** that a separate host process runs and records. The window can close and reattach. A request that was interrupted is never run again. |
| A Hub conversation was a Pi session file, reopened with `--continue`, `--resume` or `--session`. | A Hub conversation is a Durable session, continued with `just fleet --fleet-session <id>`. The Hub prints that command when it starts and when it exits. Pi's history flags are refused for a Hub. |
| A message typed while the operator worked queued behind the turn or interrupted it. | Agents work in the background, so the operator is usually free and reads a message at once. A message typed while a request runs **steers** it: it reaches the operator with its next tool result. `/hub-stop` stops the request and its agents. |
| Esc interrupted the operator. | Esc does not reach the host. Use `/hub-stop`, or `/hub-cancel <requestId>` for a specific request. |
| The Hub process watched its own context and compacted its Pi session. | Pi Durable compacts the operator's conversation in the host; `/compact` and `/hub-compact` ask for a Durable compaction. |
| Ran on any platform Pi supports, also with `--no-session` or `--api-key`. | Needs Linux with procfs or macOS (x64 or arm64), a persistent session and configured Pi credentials. Other launches are refused with the reason. |
| `--hub-backend legacy` and `AGENT_FLEET_DURABLE_ENABLED=0` selected Legacy. | `--hub-backend legacy` is refused. `AGENT_FLEET_DURABLE_ENABLED=0` refuses new Hub sessions; attaching still works. |
| `pi -e .pi/harnesses/agent-hub/index.ts` started a Hub. | Start a Hub with `just fleet`. A plain `pi -e` launch is not supported. |

What the operator can do is mostly unchanged. It has its full tool catalog (`read`, `bash`,
`edit`, `write`, `ask_user`, `dispatch_agent`, `spawn_research`, the coms and Herdr tools, the
ledger and goal tools), and every call still runs through Damage Control and the Hub's checks.
The differences are listed under [Differences for the operator](#differences-for-the-operator).

## Requirements

- Linux on x64 or arm64 with `/proc`, or macOS on x64 or arm64.
- Node.js 22.19 or newer.
- Pi and Pi Durable 1.11.0 beside the Hub runtime. `just fleet deps` installs them (or
  `just fleet setup --allow-exec`); the launcher stops at its preflight until they are there.
- A Pi agent directory outside the worktree (the default `~/.pi/agent` is) and configured Pi
  credentials. `--api-key` is refused.
- A working write sandbox (`bwrap` with user namespaces on Linux, the built-in `sandbox-exec` on macOS) for editors, reviewer shells, active checks and profiles
  requiring write isolation. Without it the launcher warns you. The Hub still starts and ordinary
  inspection can use the read tools alone.

### macOS

The Hub gives the same guarantees on macOS through that system's own facilities:

| Guarantee | Linux | macOS |
|---|---|---|
| A recycled process id is never taken for the host that owns a request | `/proc` start time and boot id | `ps` start time (whole seconds) and the boot session id |
| An approved file is the file that is opened, also when a directory is replaced in between | descriptors under `/proc/self/fd` | inode paths under `/.vol`. A path must also use the file's exact name on disk, because macOS usually ignores case |
| Editors and checks write only inside their scope | `bwrap` | Seatbelt (`sandbox-exec`) |
| Agents stop when the Hub process is killed | `bwrap` ends them at once | each agent checks for its Hub twice a second |

Some limits remain on macOS:

- Checks in the isolated container (`AGENT_FLEET_REVIEW_TEST_IMAGE`) and the reviewer's private
  shared memory are Linux only.
- Seatbelt does not nest. A Hub started inside another sandbox runs without editors and checks, and says so.
- Peer messaging uses a Unix socket, whose whole path must fit in 103 bytes. The default `~/.pi/coms`
  does; choose a short path if you set `PI_COMS_DIR`.

## How a request runs

```mermaid
sequenceDiagram
    autonumber
    actor U as You
    participant W as Hub window (durable-sdk-ui.ts)
    participant S as Durable store
    participant H as Host (durable-entry-host.ts)
    participant G as Guards (Damage Control, Hub checks)

    U->>W: message
    W->>W: input handling: task, goal, triage, capability packs
    W->>S: request (command record)
    W->>H: start a detached host
    H->>S: claim the request under the owner lock
    H->>H: operator model turn (Pi Durable), Hub prompt
    H->>W: tool call over the private IPC channel
    W->>G: the session's own guards
    G-->>W: allowed or refused
    W-->>H: tool result
    H->>S: receipt (answer, usage, tool activity)
    W-->>U: "Operator Result", goal evaluated
```

- **The window** is a normal Pi terminal (or RPC/print) session that never takes a model turn
  itself. It handles your input the way the Hub always did (task text, goal, task triage,
  capability packs), turns it into a request and shows the request's progress.
- **The host** is a detached process started for one request. It claims the request under the
  store's owner lock, runs the operator's turn on Pi Durable with the Hub's system prompt, and
  writes a receipt. A host claims a request only once, so a request is never run twice.
- **Tools** called by the operator are forwarded over a private IPC channel to the window, where
  the session's guards run as before. A refused call returns the guard's reason to the model.
  Each forwarded dispatch or research run holds a 30-minute transport lease per model attempt.
- **The store** lives in `~/.pi/agent/fleet-durable/<digest>/`, keyed by worktree, project and
  session ID. It holds the Durable conversation (`conversation.sqlite`) and, per request, its
  command, owner, admission, live progress and receipt. Nothing is written inside the worktree.

While a request runs, the panel above the prompt shows each tool call (running, done or failed,
with its duration) and the newest lines of the answer, and the operator line below the prompt
shows `⬘ operator  running tools · turn 2 · 41s`. The mark turns only while something runs; while
the operator's question (`ask_user`) waits for you it shows `◆ operator  needs you`.
`/session` shows the Durable session ID, message counts and the recorded token usage.

Batch modes (`-p`, `--mode json`, or no terminal) take direct prompts only: the request has no
tools, and the session banner says so.

## Messages while a request runs

A message you send while a request runs **steers** it and interrupts nothing. The request keeps
its task, its permissions and its agents. Your message appears in the transcript at once and
reaches the operator with the result of its next tool call, so the call in flight (a working
editor, reviewer or researcher included) finishes first. The operator line says
`your message waits for its next step` meanwhile. If the turn ends without another tool call, your
message becomes the next request.

A message with an image attached, and any `/command`, take the ordinary path.

The transcript marks such a message `To Operator · queued until its next step`, because the
operator has not read it yet.

## Agents work in the background

`dispatch_agent` does not hold the operator's turn. Once a dispatch has passed every admission
check (role, scope, writer rules, the assignment ledger) and its agent is about to run, the call
answers `Started <agent> in the background (run <id>)` and the operator goes on: it can answer
you, read, dispatch a reviewer beside an editor, or end its turn. A refusal still comes back
directly, as before.

- **Your messages are answered at once.** While no turn runs, a message is a request of its own
  and the operator reads it immediately. It stays part of the same task, so the running agents
  keep their task and permissions and are not stopped. The operator line reads
  `operator  free · agents work in the background`.
- **The result arrives by itself.** When an agent ends, the Hub runs the same acceptance,
  evidence, scope and review checks as before and hands the dispatch result to the operator: with
  its next tool result when a turn is running, otherwise as a new request marked `Agent result`.
  With an active goal, the goal waits for that turn instead of
  pushing the operator to continue.
- **One owner per change.** While an agent that changes files works, the operator cannot use
  `bash`, and may `write` or `edit` only outside that agent's scope when the runtime confines the
  agent to it (a `parallel: true` editor). Beside an unconfined editor the operator writes after
  the result arrives. Read-only agents put no limit on the operator.
- **Stopping.** `/hub-stop` stops the running request and every background agent;
  `/hub-stop <agent>` stops one. A stopped agent's output is not returned.
- **Closing the window** revokes its agents. Recovery uses the recorded assignment and physical
  attempt. An unconfirmed process exit leaves the outcome unknown and blocks automatic replay.
- **Reading a return after interruption.** Before forwarding a current background result, the Hub
  saves its text privately in the session directory. Use `/hub-agent-result <run ID>` with the ID
  on the ↗ dispatch line to inspect it in the same session and checkout. This does not start a
  turn or prove the operator received it. A stopped agent's output is withheld. A crash before
  the save can leave only the original dispatch evidence.
- **Reading history.** A ↗ records a dispatch. Reattached history uses the matching assignment's
  times and outcome. Older receipts without a link show “dispatch only”. An unknown result never
  counts as a successful worker. Task acceptance is a separate decision.

`set_risk_scope`, `spawn_research`, the peer tools and a recovery or restart dispatch still run
inside the operator's turn. `AGENT_FLEET_DISPATCH_BLOCKING=1` restores the old behaviour, where
every dispatch holds the turn until its agent returns.

## Stopping a request

| Command | What it does |
|---|---|
| `/hub-stop` | Stops the request that is running now and every agent working in the background. No ID needed. `/hub-stop <agent>` stops one background agent and leaves the rest. |
| `/hub-cancel <requestId>` | Cancels a specific request. |
| `/hub-cancel-decision <decisionId>` | Cancels a pending guard decision that a request waits for. |

A cancel that arrives after the answer was already recorded keeps that answer. A held goal pauses
when its request is cancelled; `/af-goal resume` continues it.

A stop also ends the agents that request started. The Hub records each of them as stopped by you,
so your next message may dispatch the same agent again without `/af-retry`. A stopped editor
releases its writer scope once the Hub has seen its process close.

## When a request is interrupted

Durable never repeats something whose effect it cannot prove. Three cases:

- **The host never started.** Nothing of the request ran, so the Hub restarts the host once. If it
  still does not start, the request is recorded as `host_not_started`, the Hub asks you to send
  the message again and accepts the next input at once. A held goal pauses.
- **The host stopped without a receipt.** The request shows `effect unknown`, and the session
  refuses further input with `previous_host_interrupted` so that nothing passes or repeats it.
  Inspect what the request already did, then run `/hub-reconcile <requestId>`. The Hub closes the
  interrupted run without a model request or tool call, records your decision in the model's
  history, and accepts input again. Say in your next message what was already applied. A held
  goal pauses; resume it with `/af-goal resume` after reconciling.
- **A specialist or researcher was interrupted.** It is never restarted automatically, and
  `/af-recover` shows what is known. If the Hub did not see its process close (the Hub itself
  went down, for example), its assignment stays unsettled for its task and an editor's writer
  scope stays reserved. `/af-recover continue <operationId> <attemptId>` (or `recover_task`)
  analyses a reviewer whose process the Hub saw end (the watchdog stopped it, or it failed) and,
  after your confirmation, continues the original review. A reviewer whose end was not observed
  is not continued.
  Under a confirmed goal, a read-only specialist that the watchdog stopped may be retried once
  (see [hub-goal.md](hub-goal.md#one-automatic-retry)).

When a research or dispatch call returns nothing, the operator is told why: the request was no
longer current (stopped, cancelled, or the session, task or checkout changed), its Fleet run
allowance ended, or the tool is not available in the Hub window.

## Continuing a session

Each Hub prints the command that continues its conversation, at start and on exit:

```bash
just fleet --fleet-session 01a238f3-ad68-778e-8861-8c59890f7012 --project af
```

Run it from the original worktree, with the same project and Pi agent directory. The attached Hub:

- shows the conversation, pending decisions and accepted results;
- restores the Hub's own state from the Pi journal the session last wrote to: the task, the
  goal and its checklist, the assertion ledger and the process state;
- rebuilds `/af-agents-history` from the receipts. A receipt keeps each call's duration but not
  its start, so calls are laid out one after another, and nested helpers of an agent are not
  shown there;
- restores an active goal paused (`session resumed`); `/af-goal resume` continues it.

Pi also prints its own `pi --session <id>` line on exit. That line names the window's Pi journal,
not the Hub conversation; use the `just fleet --fleet-session` line.

Hub conversations started on the Legacy backend cannot be reopened in a Hub.

## Reading the Fleet display

Each native specialist row shows the model and thinking level selected for that
attempt. A fallback updates the row and uses the replacement model's context window.
Changing the role default affects the next dispatch.

The footer and Herdr context percentage track the operator's active Durable
conversation. The host uses the latest applicable model usage plus estimates
for subsequent messages. During a generation the display follows committed entries.
After compaction the host estimates the retained prompt until fresh usage arrives.
The latest receipt restores the reading on reconnect. A dash means no reading
is available yet, including when opening an older session without measurements.
The model token count on the operator line is cumulative across requests.

## Compaction

Every agent in a Hub compacts its own conversation automatically, before Pi's own reserve would,
and carries on by itself: nobody has to type "continue".

| | Operator (Durable host) | Specialists, researchers, delegates |
|---|---|---|
| When | The next model request waits for a compaction once the conversation passes **70%** of the model's window (Pi's own reserve still wins when it is larger). | The run stops before its next model request once it passes **70%**, and the adapter compacts it. |
| Before it | A note on the tool result that passes **50%**, and again **60%**, asks the operator to write its findings into its reply. | The same notes; then, at 70%, one checkpoint turn in which the model writes its findings down (skipped when the run is already past 80%). |
| After it | The same request continues. | One continuation message; the run continues. A child's result is what it writes after its last continuation. |
| By hand | `/hub-compact [instructions]` or `/compact`; the operator's `request_compaction` compacts after its turn and continues with its `continuationPrompt` in the same request. | `request_compaction`, as in any Pi session. |

Why the notes: Pi and Pi Durable summarize each tool result from its first 2000 characters only, so a
value found in the middle of a long output survives a compaction only when the agent wrote it in its
own text. If Pi's own compaction would start while a child is already stopped for Fleet's, Pi's waits;
if Pi compacted anyway, the child still continues. Older entries stay in the store. Thresholds are
in `lib/context-compaction-policy.js`; the children's adapter is described in
[system1-context-continuity.md](system1-context-continuity.md).

## Workers and peers

Specialists and researchers run on the native runtime, as child Pi processes of the Hub:

- researchers with `read`, `grep`, `find` and `ls`;
- reviewers with read tools and, when permitted, sandboxed `bash` for inspection such as Git
  history and diffs. Exact-action confirmation withholds the shell. Active checks
  (`review_mode: "run-checks"`) require the sandbox;
- editors with their full catalog inside the OS write sandbox, limited to their scope. Give the
  scope as files or directories and put new files inside a scoped directory; an editor without a
  scope is refused before launch.

Damage Control guards every call. See
[Local Durable worker permissions](agents.md#local-durable-worker-permissions).

Coms peers work as before. Writing `coms` (or `comms`), `external reviewer` or `peer reviewer` in
your message gives the operator the peer tools. On a Durable Hub:

- `dispatch_agent` with `backend: "coms"` sends one reviewer to the peer its route names
  (`reviewer: { peer: claude-reviewer }`). If that peer is not in the pool, or is not read-only,
  nothing starts and the refusal gives the command that starts it, for example
  `just fleet peer claude-reviewer --read-only --project af` (add `--runner claude-code` for a
  Claude Code peer). Once the peer is live the same dispatch can be repeated;

- a peer's message to the Hub becomes a request of its own, and the answer goes back to the peer
  when that request ends;
- `coms_await` waits 2 minutes by default and runs beside the request's other calls, so one slow
  peer does not hold back another peer's finished answer. A reply that is still pending stays
  readable by its `msg_id` (`coms_get`, or `coms_await` again);
- local peer deliveries are journaled, so a reply that arrives while the Hub is down is not lost,
  and a verified successor peer can recover a correlated answer without resubmitting the turn.

### Recover a direct peer reply

For new Durable `coms_send` messages, the Hub records the originating task and request
alongside the existing delivery. A completed reply or error gets its own preview even
when a human adds instructions during the wait. “Shown” means the Hub submitted the
preview to Pi, not that anyone read it. A pending delivery remains pending.

Use `/hub-peer-result claude-reviewer` or `/hub-peer-result <msg_id>` for the full
saved answer in the same project, worktree and Durable session. If the name matches
several requests, choose an ID from the list. The operator can use `peer_result`
when peer tools are active. Neither lookup contacts the peer or starts a new review.
The journal survives context compaction and reattachment. Its existing 30-day
receipt retention applies. Older deliveries without this index still use `coms_get`
with their original ID. Internal runs use `/hub-agent-result <run ID>` instead.
Direct messages do not satisfy independent review gates.

The Hermes monitor sees each request as one Hub turn, the parent of the agents it dispatches.

## Goals

A Hub goal works on requests: one request is one operator turn. When a request ends, the goal is
evaluated against recorded state and its follow-up is submitted as the next request. Cancelling a
request pauses the goal, and an unknown effect pauses it without repeating anything. A message you
type while a goal's request runs steers it and resets the goal's no-progress count. See
[hub-goal.md](hub-goal.md).

## Differences for the operator

- **Classification.** The operator declares the task's risk with `set_risk_scope(risk, reason)`.
  It cannot change the task's scope; the scope stays what the task was authorized for. A rule
  that asks for scope `wide` or risk `high` (an `architecture` assignment, a reviewer with
  `security`) is met by raising the risk to `high` with a reason.
- **Empty optional arguments.** Some models fill every optional tool field with an empty value
  (`""`, `null`, `[]`) or with the current checkout as `worktree`. The host drops empty optional
  values of `dispatch_agent`, `spawn_research` and `set_risk_scope`, and a `worktree` that is the
  session's own checkout counts as none, so such a call is not mistaken for a linked-checkout or
  private-configuration review. The operator sees the registered description and schema of
  `dispatch_agent` and `spawn_research`, with each field's allowed values.
- **Peer routing.** A role dispatched by the operator runs on the native runtime:
  `backend: "auto"` does not follow a peer route in `.pi/agents/dispatch-policy.yaml`. A peer can
  still serve one reviewer when the operator asks for `backend: "coms"` (no `parallel`, no
  `after`); every other dispatch with `backend: "coms"` is refused with
  `durable_bridge_unsupported`. Talking to peers with `coms_send`, `coms_await` and `/af-handoff`
  is unchanged.
- **Compaction.** The operator's `request_compaction` is the host's own: it compacts after the
  turn and continues with its `continuationPrompt` in the same request (see
  [Compaction](#compaction)).
- **Removed with the Legacy backend.** The drift check on the operator's own turns, the
  projection of older coordination results in the operator's context, and the Hub's own 60% /
  70% / 80% context-pressure guard all ran inside Pi's turn in the Hub process. Specialists and
  researchers keep their drift watchdog, silence rule and context continuity.
- **Execution trace.** Pi emits turn, model-round and tool-execution events only while it runs a
  turn itself, and the window never does. So the `/af-audit` execution trace has no rows for the
  operator's turns, model rounds or tool calls; the guards' policy decisions and human waits are
  still recorded, and each request's tool activity is kept in its receipt and shown in the
  transcript. Proactive review does not see the operator's turns either.

## Turning new Hub sessions off

Set `AGENT_FLEET_DURABLE_ENABLED=0` in the launching environment and restart the launcher. New Hub
sessions and new requests are then refused. An attachment (`--fleet-session`) can still inspect an
existing receipt, cancel a pending request with `/hub-cancel <requestId>` or a pending decision
with `/hub-cancel-decision <decisionId>`. Reattaching never authorizes an earlier permission
prompt. Processes that are already running keep their launch configuration.

## Storage and retention

The store is owner-private and outside the worktree. Before activation the Hub checks the store's
format and tool versions. For an older supported SQLite schema it rehearses the migration on a
private copy before upgrading the live database. An unsupported definition stops activation.
Pi Durable 1.11.0 upgrades conversations to schema 3. Back up the store before opening it if
you need to return to 1.7.0, which cannot read schema 3.

The Hub keeps the conversation and its evidence for later attachments. In the local peer journal,
settled payloads are removed after 30 days, on the next send; open or uncertain deliveries keep
their payload, and a compact identifier and digest keep an expired message from running again.

## Modules

| File | Role |
|---|---|
| `.pi/agent-fleet/scripts/pi-session.ts`, `scripts/lib/hub-backend.ts` | Launch checks; starts the window through the pinned Pi 1.11.0 SDK. |
| `.pi/harnesses/agent-hub/durable-sdk-ui.ts` | The window: a Pi session runtime with the Hub and the mandatory guards. |
| `durable-entry.ts` | Requests, steering, `/hub-*` commands, attach and history restore, the operator line's data. |
| `durable-entry-host.ts` | The detached host that claims and runs one request. |
| `durable-read-channel.ts`, `durable-session-read.ts`, `durable-entry-tools.ts` | Tools forwarded from the host to the window's guards. |
| `durable-role-*.ts`, `durable-local-role-context.ts`, `durable-assignment-ledger.ts` | Specialist and researcher attempts bound to a request, and their recovery. |
| `durable-entry-store.ts`, `durable-format.ts`, `durable-session-stats.ts` | Store layout, format checks and usage for `/session`. |
| `durable-live.ts` | The live panel and the operator line. |
| `attach-import.ts` | Imports the Hub state from the previous journal on attach. |
