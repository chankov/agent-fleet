# Hub goal (`/af-goal`)

A Hub goal is a completion condition that a human confirmed. A new goal starts a new task; it is
the only way a task changes besides a new session.
While a goal is held, its checklist stays above the prompt. After every operator turn (one
[Durable request](durable-hub.md)) the Hub checks recorded state and, if the goal is not met,
submits the next request on its own. Recorded state decides; no model judges whether the goal is
met.

What is new in this release:

- `/af-goal`, `propose_goal` and `pause_goal`: the human confirms a goal once, the operator can
  propose and pause, only the human resumes and clears.
- A confirmed new goal starts a new task, with the proposed checklist as its ledger. The model
  cannot start a task any other way (`set_task_tier` and its `new_task` are gone).
- One automatic retry of a read-only specialist that the watchdog stopped, when the stop is proven
  safe.
- The goal works on Durable requests: it survives leaving and continuing the session, your messages
  steer its turn instead of stopping it, and an interrupted request pauses it without repeating
  anything.
- The checklist above the prompt, the operator line below it, and `◎ goal N/M` in the Fleet
  header.

## Setting a goal

Every way of setting a goal ends in the same single confirmation:

| How | What happens |
|---|---|
| `/af-goal <condition>` | The Hub hands the condition to the operator, which drafts its checklist as sourced assertions and calls `propose_goal({ condition, checklist })` |
| Plain words, any language | The operator calls `propose_goal({ condition, checklist })` itself |
| `/af-goal --ledger [condition]` | The current assertion ledger is the checklist; the Hub asks you directly, without a model |
| A coms peer, the Hermes conductor or a Codex chat | Their message reaches the operator as usual, and the operator proposes the goal |

The confirmation is one question with two options:

- It shows the whole condition, the source, every checklist row in full (with its test and compiler commands and critical conditions) and which goal it replaces, if any.
- The condition is kept as one line without terminal controls, so a requester's text cannot add lines to the question.
- A checklist that cannot be stored (duplicate ids, ignoring case as the ledger does, or an id over 256 characters) is refused before you are asked.
- A condition over 4000 characters is refused before you are asked, so the text you confirm is the text that is stored.
- A request from outside the Hub (a peer or a Codex instruction) adds a line that it did not come from you.
- It uses the same question channel as `ask_user`, so the answer can also come remotely where that is set up.
- Only a correlated "Yes" activates the goal, and only for the context it was asked in: the same branch, task and ledger, and for a new task the same open obligations and the same rows that keep their proof.

### A new goal starts a new task

A goal with a new condition starts a new task. The question says so and lists the open process
obligations of the current work that the new goal closes, if there are any. Until you answer "Yes",
nothing changes: the proposed checklist is a draft, and the current ledger, goal and task stay.

- The new task's ledger is the proposed checklist (with `--ledger`, the current ledger).
- A row keeps its proof only when the current ledger has it proven for the current task at the
  current revision, with the same text, source and check (tag, test and compiler command, critical
  conditions). The question marks such rows `[proven]`. Every other row starts open.
- The new task starts with fresh process obligations, counters and capability packs. A task-triage
  input that was waiting for a task decision is bound to the new task in the same step, so one
  confirmation is enough.
- The switch is one journal record (`agent-hub-goal-transition`). A resume or a `/tree` move reads
  the branch through it, so a crash right after the record still lands on the new task. If the Hub
  cannot finish the switch after the record was written, dependent work stays refused until you
  resume the session or move in the tree.
- The live goal's own condition again (`/af-goal --ledger` without a new condition, or the operator
  re-proposing after a checklist change) re-confirms the current ledger in the same task.
- `/af-audit` lists the change with the obligations it closed and the reason "new goal".

### Asking from outside the Hub

A coms peer, the Hermes conductor or a Codex chat asks with one message to the Hub: `Set a Hub goal: <the condition in the human's words>`.

- The operator builds the checklist and asks the human once, locally or through the question channel.
- Nothing is active until the human confirms. The reply says whether they did.
- Do not resend the request while it waits.
- The sender cannot activate, resume or clear a goal. A Hermes watchdog request cannot propose one.

Rules for `propose_goal`:

- A proposal without a checklist and with an empty ledger is refused with `no_checklist`. The checklist follows the `set_assertions` rules: every row names its source.
- A new goal is refused while a specialist, research job or panel of the current task is still running.
- The source comes from what started the turn, never from the tool's arguments:
  - your own prompt;
  - a coms peer (name and session taken from the envelope);
  - a Codex instruction.
- A run started by a Hermes watchdog request cannot propose a goal.

## The checklist

Rows come from the assertion ledger, then the process obligations:

| Mark | Meaning |
|---|---|
| `✓` | Proven for this task and the current revision, or the process stage is satisfied or waived |
| `↻` | Proven earlier, but for another revision or task; or the stage evidence is unverified |
| `✗` | Failed |
| `○` | Open |
| `?` | Open and needs you: a `manual` or `runtime-ui` row |

- `acceptance` and `review` always appear.
- `risk` appears only until the task's risk is declared.
- `plan` is never required to admit implementation, so it does not appear on a task that writes.
- Action confirmation is checked before each effect and is not a row.

The goal is **met** when all three hold:

1. Every row is `✓`.
2. The process verdict is accepted.
3. No runtime block is set (process persistence, a pending task transition).

**What "achieved" does not mean.** It does not mean independent acceptance beyond these gates:

- A `proven` status is still recorded by the operator through `update_assertion`. The Hub checks the evidence format and binds the status to the revision. It does not re-run the claim.
- What the goal adds is that a proof for an older revision no longer counts.

## After each turn

A turn is one Durable request. When its receipt arrives, the Hub settles the goal, after the
request's own bookkeeping and before a queued peer message is dispatched. The first rule that
matches wins:

1. The task changed → the goal is **superseded**.
2. A confirmed row was removed or edited → **paused** (`checklist changed`).
3. The goal is met → **achieved**, even while paused. A goal paused because its checklist changed is the exception: it completes only on a checklist you confirmed.
4. The goal is paused → nothing more.
5. The request was cancelled (`/hub-stop`, `/hub-cancel`) → **paused** (`interrupted`).
6. The request ended with an unknown effect, or its host never started → **paused** (`blocked`),
   naming what to do (`/hub-reconcile <requestId>` for an unknown effect, then `/af-goal resume`).
   Nothing is repeated.
7. The goal's previous follow-up has not started yet, or a compaction is pending or running → wait.
8. A hold → **paused** (`blocked`), naming what lifts it. Holds are:
   - the task identity is not established;
   - process persistence is blocked;
   - a task transition is pending;
   - an external blocker awaits confirmation;
   - an operation awaits `/af-recover` (one the goal granted its automatic retry does not; see below);
   - a compaction failed for a real error rather than being cancelled or retried.
9. The current revision cannot be observed (not a Git repository, or a snapshot gap) → **paused** (`blocked`), since no row can be proven for it.
10. Only `?` rows are left → **paused** (`needs you`).
11. Two Hub-started turns in a row changed no row, process obligation or revision → **paused** (`no recorded progress`).
12. Otherwise → one follow-up request; the count goes into the journal.

The follow-up is a user-role message that starts with `[Hub goal — not met]`:

- It is submitted as the next Durable request, with the operator prompt like any request.
- It lists the open rows and the process's next step.
- It counts as input from the Hub, not from you. The Hub never treats it as task text, never lifts a no-progress fence with it and never confirms an external blocker with it.
- Its first line carries a number, `(follow-up N)`. Only the follow-up the Hub is waiting for, of the goal that is active now, is submitted. One the goal no longer wants (the goal was replaced, paused or resumed, or the session moved in the tree) never reaches the Durable host, and the current goal is evaluated instead.

While the follow-up's request runs, what you type steers it: it reaches the operator with the
next tool result and resets the no-progress count. Typing never makes the goal think its own turn
did not start.

Other ways a goal could be left active with nothing running are closed the same way:

- If the follow-up's request does not start, the goal pauses as `blocked` instead of waiting.
- If a settlement step before the goal's own fails, the goal pauses as `blocked` and names the failure.
- An achievement counts only once it is in the journal. If the journal refuses it, the goal pauses as `blocked` instead.

The settlement observes the workspace afresh each time. The checklist above the prompt may reuse an observation from the last second.
The no-progress count compares row statuses by row, not by ledger order, so reordering the ledger is not progress.

There is no turn limit. The count of continuations and the elapsed time are shown as accounting.

### One automatic retry

When the watchdog stops a specialist (silence or drift) while a goal is **active**, the Hub may grant one retry of that operation on its own. The confirmed goal is the human's authorization for it (PHILOSOPHY.md, 2026-11-30). The Hub grants it only when the retry is proven safe:

- **The whole process tree ended.** Pi's `close` was seen and the child's own process group has no process left. A descendant that outlives Pi, or a child that did not own its group, gives no grant.
- **The effects are verifiable.** In this first version that means a read-only attempt: read tools only, no shell, no write, no delegation (`isInspectionAccess`). A writer, or a reviewer that runs checks, gives no grant.

The grant is the recovery ledger's one-use grant on the original operation, marked with the goal (`source: goal`, `goalId`). It is issued only when the stop is observed, never on a resume or a tree move. The dispatch result and the goal's next follow-up tell the operator to dispatch the same specialist once more with `RETRY_OF: <operationId>` as the first line of the task. At that dispatch the Hub checks that the retry stays within the original:

- the same specialist, working directory, input artifacts and practices;
- every scope entry inside an original one (an empty original scope is unrestricted), every deliverable one of the original deliverables, the same review mode, no new file creation.

A narrower or reworded retry consumes the same grant on the same operation; the child never sees the `RETRY_OF` line. A wider one is refused at dispatch and launches nothing, and the grant keeps waiting. A dispatch that names no operation is other work, with its own operation, as without a goal.

The `RETRY_OF` line counts only as the first line of the task; further down it is task text. Only that dispatch spends the goal's grant: re-dispatching the original contract without it is refused, so it cannot launch a second child under the same operation. The retry runs only while the goal that granted it is active, checked at dispatch and again right before the child starts: once you pause, clear or replace the goal, the retry is refused (or does not start) and the operation waits. `/af-recover` lets you take the waiting grant over as your own one-use retry, or `/af-goal resume` gives it back to the goal.

A scope is narrower only when that is proved: `src/a/**` lies inside `src/**` and inside the directory `src`, but `src/**` does not lie inside `src/*`, and a pattern such as `src/*.ts` proves nothing about another pattern. An unproved scope is refused as wider.

A new goal's task keeps the request the human confirmed it for: a restart right after the switch restores it, so a bare "continue" never becomes the task text.

A grant is spent once for the whole session. Moving in the tree to a point before the retry, or resuming there, restores that branch's tasks and records but never makes a spent grant usable again.

While the grant waits, the operation does not hold the goal. If the retry stops again, there is no second grant: the goal pauses as `blocked` and says that the automatic retry was used. Without a goal, a stop goes to `/af-recover` as before. A human stop (`/af-agents-kill`, `/af-agents-restart`), a coms peer that stays `pending` and any missing proof go there too. `/af-audit` shows the grant as goal-authorized with the goal id, and `/af-recover inspect` shows `grantedBy`.

## Controls

| Who | Control |
|---|---|
| You | `/af-goal` (status), `/af-goal <condition>`, `/af-goal --ledger`, `pause`, `resume`, `clear` |
| The operator | `propose_goal`, and `pause_goal({ reason })` while a goal is held |

The operator cannot activate, resume, clear or complete a goal.

- `/af-goal resume` makes a paused goal active and evaluates it at once, without waiting for a follow-up that never arrived. It refuses while a hold is still in place.
- After a checklist change, `resume` works once the confirmed rows are back (rows added since are fine). Otherwise confirm the new checklist with `/af-goal --ledger`; without a condition of its own it keeps the goal's condition.
- Your input resets the no-progress count.
- No model tool starts a new task: `set_risk_scope` classifies the current one, and only a new goal the human confirms starts another.

## Turns are Durable requests

The Hub runs the operator's turn in its own host process, so Pi itself never reports a turn. The goal follows the Durable request:

- One Durable request is one turn. When its receipt arrives, the goal is evaluated, and the follow-up is submitted as the next request.
- A follow-up that the goal drops (the goal was paused or replaced meanwhile) never reaches the Durable host.
- Cancelling the request (`/hub-stop`, or `/hub-cancel <requestId>`) pauses the goal.
- What you type while a goal's turn runs steers that turn (it arrives with the operator's next tool result) and does not stop it; it resets the goal's no-progress count like any human message.
- A request whose host never started did nothing. The Hub restarts that host once and, if it still does not start, records the request as not started by itself; the goal then pauses with that reason instead of sending a follow-up into the same failure.
- Durable owns recovery. A request that ends with an unknown effect pauses the goal and is never repeated; inspect it, close it with `/hub-reconcile <requestId>`, then `/af-goal resume`.
- You cannot move in the session tree while a request is in flight.
- The goal survives leaving and continuing the session. `just fleet --fleet-session <id>` opens a new Pi journal for the same Durable conversation, so the Hub copies its own state (the goal, the checklist, the process and recovery records) from the previous journal once, at start. An active goal comes back paused as `session resumed`; `/af-goal resume` continues it. The Hub prints the exact command at start and again when it exits.
- The Durable operator declares risk with `set_risk_scope(risk, reason)`; it cannot change the task's scope.

## Where it shows

- **Above the prompt.** The checklist has its own place above the editor, at most a quarter of the terminal; the operator line and the agent strip stay below the editor:
  - it never takes keys;
  - every step carries the same mark `●`, coloured by its state, with one word after it (`done`, `failed`, `stale`, `needs you`); only the step being worked on, the first one not yet proven, is marked `▸` and says `now`;
  - proven rows fold first when space is short;
  - the header keeps `◎ goal N/M`;
  - an achieved goal stays as `◉ goal N/M · achieved` until you next type.
- **The Fleet dashboard header** gets one `◎ goal N/M` field.
- **The state capsule** in the operator prompt gets one goal line.
- **`/af-audit`** lists:
  - activation (source kind only);
  - each pause with its reason;
  - resume;
  - achieved, cleared and superseded;
  - a live goal replaced by a newer confirmed goal on the same branch of the session tree;
  - the continuation count: each transition carries it, and a running goal gets one closing `goal_continued` event with its latest count.

  The condition text and the checklist rows are not part of the audit.

## Persistence

- Every goal change is appended as an `agent-hub-goal` journal entry before it takes effect. A step that only removes authority (pause, supersede, clear) is held in memory if the journal refuses it.
- On resume of a session, only the latest entry for the same task is restored. A goal that was active comes back paused (`session resumed`), so a resumed session starts no turn on its own.
- Moving in the session tree (`/tree`) rebuilds the Hub's state from the branch you moved to, as a resume does (see the Hub README, "Session tree"). A goal confirmed only on the other branch is not carried over, and an active one comes back paused.
- The Hub refuses `/tree` while a goal confirmation waits for your answer, or while an active goal's follow-up turn has not started yet. An answer to a confirmation asked before a resume or a tree move does not activate anything.
- If a tree restore fails, the failure is a hold: `/af-goal resume` refuses, and a settling goal pauses as `blocked`, until a restore succeeds.

## Modules

| File | Role |
|---|---|
| `agent-hub/goal.ts` | Pure model: record, rows, `evaluateGoal`, digest, fingerprint, `decideGoalSettle` |
| `agent-hub/goal-runtime.ts` | Journal store, confirmation, guards, source, the settle loop, `operatorPause` |
| `agent-hub/goal-retry.ts` | The one automatic retry: eligibility, the `RETRY_OF` line, the within-original check, the operator instruction |
| `agent-hub/tools/goal.ts` | `propose_goal`, `pause_goal` |
| `agent-hub/commands/goal.ts` | `/af-goal` |
| `lib/goal-view.ts` | Pure checklist renderer and the Fleet badge |
| `lib/operator-view.ts` | The operator line below the prompt |
| `agent-hub/ui/grid.ts` | Places the checklist above the prompt and the operator line and agent strip below it |
| `agent-hub/durable-entry.ts` | The Durable request events (`started`, `settled`) the goal follows, and steering |
| `agent-hub/attach-import.ts` | Copies the goal and the Hub state from the previous journal when a session is continued |

The design and its decisions are in the local PRD `docs/prds/PRD-af-goal.md`, which is not published.
