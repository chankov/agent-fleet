# Agent Fleet changelog

## 3.0.4

### Patch Changes

- be47b5a: Run the Durable Hub on macOS (x64 or arm64) again; versions 3.0.0 to 3.0.3 refused to start it there. Request ownership, pinned file reads, crash recovery and the Herdr dashboard's decision view now use macOS facilities where Linux uses procfs, and editors and checks run in the built-in `sandbox-exec` sandbox. On macOS a file has to be named exactly as it is on disk, and native agents stop when their Hub is killed. Run `just fleet deps` once after the update. Linux behavior is unchanged.

## 3.0.3

### Patch Changes

- 6b2665e: `agent-fleet doctor` no longer exits 2 when only advisory findings remain. Ask System 1 status, System 1 configuration, legacy-file and retained-backup notices, and Pi package ownership overlap were counted as fixable although `--fix` never changes them. `doctor` and `verify` now share one advisory rule.
- df2c1f4: The living specification is now the standard documentation model. The catalogue's `docs-maintenance` rule describes it: `docs/modules/{module}/` holds current behavior in four files, `docs/changes/` holds open ideas, PRDs and plans, and `docs/archive/` holds closed ones. `/af-setup-rules` applies it without asking which model to use.

  - New specs and plans default to `docs/changes/prds/{area}` and `docs/changes/plans/{area}`. A repository that keeps open records in `docs/prds/` or `docs/plans/` stays on that layout until you accept a move; `spec-dir` and `plan-dir` still override both.
  - PRD numbering also looks in the archive, so closed numbers are not reused.
  - A plan that changes behavior now includes updating the module specification.
  - New read-only command `agent-fleet docs-check [root]` reports broken links, missing module files, duplicate requirement IDs, history without a source, unindexed records and oversized files.
  - `doctor` accepts the documented `todo: tracker` value.

## 3.0.2

### Patch Changes

- aff1983: Update the Hub to Pi and Pi Durable 1.11.0, align launcher and worker version checks, and keep conversations created with 1.10.0 readable.

## 3.0.1

### Patch Changes

- 7529039: Use GPT-6.3 Astra by default for the editor and its planning practice, including in the mix-max profile. Update the editor and reviewer model lists and the default panel to Claude Opus 5.6. Refresh Claude Sonnet override examples to 5.6.

## 3.0.0

### Major Changes

- 0907faa: Remove the Legacy Hub backend. The Hub now runs on the Durable backend only, and the launcher refuses, with the reason, every start Durable cannot serve instead of starting a Legacy Hub.

  Before upgrading:

  - The Hub needs Linux (x64 or arm64) with procfs. On any other platform `just fleet` no longer starts a Hub.
  - `--no-session` and `--api-key` are refused for a Hub: it has to persist its session and uses your configured Pi credentials.
  - `--continue`, `--resume`, `--session`, `--fork` and `--session-id` are refused for a Hub. Continue a Hub conversation with `just fleet --fleet-session <id>`; the Hub prints that command when it starts and when it exits. Hub conversations that were started on the Legacy backend cannot be reopened in a Hub.
  - `--hub-backend legacy` is refused. `--hub-backend durable` is still accepted and changes nothing.
  - `AGENT_FLEET_DURABLE_ENABLED=0` now refuses new Hub sessions instead of selecting Legacy; attaching with `--fleet-session` still works for inspection and cancellation.
  - Without a working `bwrap` sandbox the Hub and its researchers still start, and reviewer and editor dispatch is refused before launch. Before, such a machine started a Legacy Hub.
  - Starting the Hub with a plain `pi -e .pi/harnesses/agent-hub/index.ts` is not supported; use `just fleet`.

  What a Durable Hub does is unchanged. Removed with the backend: the operator drift check on the Hub's own turns, which only ran when Pi took the operator's turn in the Hub process.

### Minor Changes

- 0fe05c0: Start Hub sessions on the Durable backend, on Linux (x64 or arm64). Reattach to inspect the full conversation, pending decisions and accepted results. While the operator works, a live panel above the editor shows each tool call it makes (running, done or failed, with its duration) and the newest lines of its answer as it is written. Each result is preceded by a summary of those calls, which a reattached Hub shows too. Input, activity and results use the session background; a full-width rule marks where each message starts: "To Operator" on the right for what you send, "Operator Result" on the left for the answer. A read-only answer with no scope, deliverable or change is reported as a consultation instead of "NOT accepted".

  Recover local role assignments and peer deliveries across restarts, preserve role permissions, and reuse independent review evidence for the matching revision. When an interrupted action has an unknown outcome, the Hub keeps it pending and never replays it. After inspecting the effects, close it with `/hub-reconcile <requestId>` so the session accepts new input and records the interruption in model history. Verified successor peers can recover a correlated answer without resubmitting the original turn. Durable storage now checks compatibility before migration and expires settled peer payloads after their retention window.

  Before upgrading:

  - Node.js 22.19 or newer is required (previously 18).
  - Run `just fleet deps` (or `just fleet setup --allow-exec`) once. The Hub runtime now pins Pi and Pi Durable 1.10.0 and `just fleet` stops at its preflight until it is installed.
  - The operator has its full tool catalog (`read`, `bash`, `edit`, `write`, `ask_user`, `dispatch_agent`, `spawn_research` and the rest of the active catalog). Each call runs through the session's Damage Control and Hub checks, and a refused call returns the guard's reason to the model. If the Hub stops during a call, that call is reported with an unknown outcome and is never run again automatically.
  - Subagents run on the native runtime: researchers with `read`, `grep`, `find` and `ls`, reviewers with their read-only catalog (and `bash` for run-checks), editors with their full catalog in the OS write sandbox, limited to their scope. Give an editor's scope as files or directories and put new files inside a scoped directory. An interrupted subagent is never restarted automatically. See "Local Durable worker permissions" in `docs/agents.md`.
  - A pasted clipboard image now reaches the operator as an image, and a copy in the session artifacts can be handed to subagents.

- 68dfacc: Goal-led autonomy: the human's confirmed goal decides the task, and the task tier is gone. This entry is the migration summary; the other changesets of this release describe each part.

  - Removed tool: `set_task_tier`. The operator declares risk and scope with `set_risk_scope(risk, scope, reason)`, and only a confirmed new goal starts a task.
  - Removed setting: `agent-turn-timeout-s`. The watchdog stops a child after `watchdog-silence-min` minutes (default 15) without observed activity; delete the old key.
  - Reviews close on a valid, complete findings list without an open blocking finding; the finding cap is removed.
  - One automatic retry of a stopped specialist under an active goal, only when the stop is proven safe; a second stop goes to you.
  - Usage counters appear only in `/af-hub-report` and `/af-audit`.

  Old sessions with tier and `new_task` records still restore, move in the tree and audit. See section 7 of `docs/MIGRATION-agent-fleet.md`.

### Patch Changes

- 477d0fc: Fix reviews sent to a Claude Code peer never coming back to the Hub.

  - The reviewer brief asked for a fenced `review-findings` block at the end of the reply, while review protocol v1 asked for one JSON object as the whole reply. A peer that did both was rejected as unreadable, so every such review stayed pending. The instructions now agree (the block ends the `report` string), and a final frame with an opening paragraph before it or `review-findings` blocks after it is accepted, with the surrounding text moved into the report.
  - One failed or slow read of the Claude pane no longer makes the bridge give up on a turn it already submitted. It reads again on the next poll.
  - When Claude Code ends its turn with a reply that is not a final review frame, the Hub now gets an error with that reply as written. Before, the bridge only logged `remains pending` and the operator kept waiting.

- f95c394: Fix coms replies that never reached a Durable Hub request. A `coms_await` no longer holds the request's other calls, so one slow peer cannot keep back another peer's finished answer, and it waits 2 minutes by default under Durable Hub before returning `pending`. The Claude Code bridge now reads a finished turn from Claude Code's own transcript when the Stop hook is not registered, accepts a finished reply to its own request even when Claude left the sentinel out, reads a sentinel that a narrow pane wrapped across rows, and the peer launcher says when the Stop hook is missing.
- a252fa3: Automatic compaction with recovery for the Hub operator and every subagent, before Pi's own reserve.

  - The Hub operator's Durable conversation now compacts once it passes 70% of the model's window (Pi's own reserve still wins when larger), and the same request continues by itself. Before, it compacted only near the window's end. Notes on the tool results that pass 50% and 60% ask the operator to write its findings into its reply first, since a summary sees only the first 2000 characters of each tool result.
  - The operator's `request_compaction` works on the Durable Hub: the host compacts after the turn and continues with `continuationPrompt` in the same request. Before, it queued a compaction that never ran.
  - Specialists, researchers and delegates get the same notes and, before the adapter compacts a stopped run, one checkpoint turn in which the model writes its findings down (skipped past 80%). A Pi threshold compaction that would start while the run is stopped waits for the adapter's, and when Pi compacted anyway the run now continues instead of ending aborted. A child's result is what it writes after its last continuation.
  - The Durable operator sees the registered description and schema of `dispatch_agent` and `spawn_research`, and empty optional values (`""`, `null`, `[]`) or a `worktree` that is the current checkout no longer turn an ordinary dispatch into a refused linked-checkout or private-configuration review.
  - The operator line says `◆ operator  needs you` while the operator's question waits for you.
  - The start banner and `/af-dispatch-policy` say that the operator's dispatches run natively and that `backend: "coms"` sends a single reviewer to its peer.

- Hub goals now work on a Durable Hub. One Durable request counts as one operator turn: when it ends the goal is evaluated and its follow-up is submitted as the next request, `/hub-cancel` pauses the goal, and a request whose effect is unknown pauses it without repeating anything (close it with `/hub-reconcile`, then `/af-goal resume`). You cannot move in the session tree while a request is in flight. The Durable operator's classification tool is `set_risk_scope(risk, reason)`; it still cannot change the task's scope, and old Durable records that carry a tier are read as before.

  The panel below the prompt has a new operator line between the goal checklist and the agent strip. It shows what the operator's own turn is doing, with one activity mark that turns only while something runs: accent while the operator works, dim while only agents work, stopped as `◆ operator  needs you` when a decision is awaited. On a Durable Hub this line replaces the `◆ operator · …` header of the live panel and the `Durable Hub · …` status row above the editor; the live panel keeps the tool calls and the newest lines of the answer.

  A Durable request whose host never starts no longer blocks the session. Nothing of such a request ran, so the Hub restarts its host once and, if that fails too, records the request as not started and tells you to send the message again; the next message is submitted at once instead of waiting three minutes for a result that cannot arrive, and a held goal pauses. A request that a host did take and then lost is unchanged: its effect is unknown, it is never repeated, and `/hub-reconcile` closes it. A cancel that arrives after the answer was already recorded keeps that answer instead of showing only the cancellation. A re-confirmed goal no longer offers a retry that the earlier confirmation granted, and a long role command no longer re-reads the whole session journal twenty times a second.

  The goal checklist moved above the prompt and every step now carries the same mark, with a different one only for the step being worked on. The strip below the prompt, the Fleet dashboard and `/af-agents-history` draw one tree with one set of status marks, led by the operator. Leaving and continuing a Durable session keeps the goal, the checklist and the process state, and rebuilds the agents history from the session's receipts; the Hub prints the command that continues the session (`just fleet --fleet-session <id>`) at start and on exit. A goal no longer pauses with "the follow-up turn did not start" when you type while its follow-up is being submitted, and a starting host is no longer reported as an unknown effect.

  On a Durable Hub, a message you send while a request runs now steers it instead of interrupting it. Before, any new message revoked the running request's permissions: its agents were stopped and further calls were refused with `Guarded dispatch unavailable`. Now the request keeps running, your message appears in the transcript and reaches the operator with its next tool result, and a message the turn never reads becomes the next request. `/hub-stop` stops the request that is running, without a request id.

  One forwarded Durable call (a dispatch or a research run) is now bounded by a fixed 30 minutes per model attempt for its transport lease, because specialists no longer have a turn deadline to derive it from.

- a252fa3: New guide `docs/durable-hub.md`: how the Hub runs on Pi Durable, its requirements, what happens to a message sent while a request runs, how to stop, continue and recover a session, how the operator's surface differs, and a table of what changed from the removed Legacy backend. The root README, the agent-hub README, the architecture, setup, getting-started, extension and migration guides (new section 8), the goal guide and the coms skill now describe the Durable Hub and the goal features, and no longer give Legacy-only advice (`--continue`/`--resume` for a Hub, a plain `pi -e` Hub launch, Esc to stop the operator, the Hub's own 60/70/80% pressure guard).
- cc46f38: Fix Durable Hub agents being stopped by a typed message, and the dead ends that followed a stopped agent.

  - A message typed while an agent works no longer stops that agent. Pi hands every event a new context object and the Hub compared the object instead of the session, so each steering message looked like a detach and killed the running reviewer, editor or researcher.
  - A research or dispatch call that returns nothing now tells the operator why (the request is no longer current, its Fleet run allowance ended, or the tool is unavailable in the Hub window) instead of `Guarded dispatch unavailable`.
  - An agent stopped with its request (`/hub-stop`, `/hub-cancel`) is recorded as stopped by the human, not as an unknown effect, so the next typed message may dispatch it again without `/af-retry`. A stopped editor releases its writer scope once the Hub has seen its process close; before, the next editor was refused with `Unsettled assignment` for the rest of the task.
  - `/af-recover continue` and `recover_task` work for a reviewer that ran as a native child and whose process the Hub saw end. They required a Durable worker record that native runs never create, so they always answered `the predecessor binding could not be verified`. A reviewer whose end was not observed (the Hub went down mid-run) is still not continued.
  - An explicit `backend: "coms"` dispatch whose peer is missing or not read-only is recorded as not started and names the routed peer with the command that starts it (`just fleet peer <peer> --read-only --project <project>`). Once the peer is live the same dispatch can be repeated; before, the refusal counted as an unknown effect and blocked the retry. Other routing refusals that launch nothing are recorded the same way.
  - `comms`, `external reviewer` and `peer reviewer` in a message turn on the peer tools, like `coms` does.

- 068a7a2: Fleet View polish. `q` now goes back on every Fleet screen, including the System 1 communication viewer (pair → list → Fleet), and the footers say `q/Esc`. The strip below the prompt is now read-only and always lists the working agents. It has no `j`/`k`, Enter, `x`/`r` or `1` keys and no `Alt+I` toggle, so every key reaches the prompt. Use `Alt+A` to work with a run. Task-triage metadata moved from the Fleet Dashboard body to the Fleet config Runtime tab (`c`, then `0`, or `/af-config runtime`). The dashboard header keeps a one-field `triage <stage> · N blockers` badge, so worker rows are no longer pushed down. The btw panel also closes with `Ctrl+Q`; plain `q` stays composer text there. On narrow terminals the Hub footer drops the Agent Fleet version first and keeps the context gauge visible.
- 858877e: A confirmed Hub goal grants one automatic retry when the watchdog stops a read-only specialist and its whole process tree ended. The operator retries once with `RETRY_OF: <operationId>` as the task's first line and a scope and deliverables within the original; the Hub binds it to the original operation, refuses a wider one, and pauses the goal for `/af-recover` if it stops again. Writers, human stops and stops without proof go to `/af-recover` as before. `/af-audit` and `/af-recover inspect` show the goal's grant.

  The retry runs only while the goal that granted it is active, and only a `RETRY_OF` first line names it. The whole process tree must have ended, delegate children included: each delegate runs in its own process group, and the Hub checks that group too.

  Only the `RETRY_OF` dispatch spends the goal's grant; re-dispatching the original contract without it is refused, and `/af-recover` can take a waiting grant over as an ordinary one-use retry. A grant is spent once per session, so moving in the tree to before the retry cannot launch it again, and the goal is checked again right before the child starts. A narrower scope must be proved (`src/**` is not inside `src/*`).

- d0c77e8: A confirmed new Hub goal now starts a new task. Before, a goal lived in whatever task was current, and only the model's `set_task_tier(new_task)` started a task.

  - `propose_goal` takes the goal's checklist (`checklist`, in `set_assertions` form). Until you answer "Yes", the checklist is a draft: the current ledger, goal and task do not change, and "No" leaves everything as it was. Without a checklist, the current ledger is used, as with `/af-goal --ledger`.
  - The question says that a new task starts and lists the open process obligations of the current work that the new goal closes. `/af-audit` records them with the reason "new goal".
  - A checklist row keeps its proof only when the current ledger has it proven for the current task at the current revision with the same text, source and check. Every other row starts open.
  - A task-triage input that was waiting for a task decision no longer blocks `propose_goal`: the new goal binds it to the new task, so one confirmation is enough.
  - A new goal is refused while a specialist, research job or panel of the current task is still running.
  - The switch is one journal record. A resume or a `/tree` move reads the session through it, so a crash right after it still restores the new task with its goal, ledger, process obligations and triage binding. If the Hub cannot finish the switch after writing the record, dependent work stays refused until you resume or move in the tree.
  - The live goal's own condition again (`/af-goal --ledger` with no new condition, or the operator re-proposing after a checklist change) re-confirms the current ledger in the same task, as before.

  The transition record also carries the request the human confirmed the goal for, so a restart right after the switch restores it; the rows that kept their proof are bounded by the ledger itself, and the record is checked against the reader before it is written.

- 18eedb0: Run dispatched agents in the background, so the Hub operator is never blocked by one.

  - `dispatch_agent` answers `Started <agent> in the background` as soon as the dispatch is admitted and its agent is about to run. The operator can answer you, read, dispatch a reviewer beside an editor, or end its turn. Refusals still come back directly.
  - A message you type while agents work is read by the operator at once, as a request of its own inside the same task. Before, it waited until the agent returned, although the transcript showed it as sent.
  - When an agent ends, the Hub runs the same acceptance, evidence, scope and review checks as before and delivers the dispatch result once: with the operator's next tool result, or as a new request marked `Agent result`. An active goal waits for that turn.
  - While an agent that changes files works, the operator has no `bash` and may write only outside that agent's scope, and only when the runtime confines the agent to it. Read-only agents put no limit on the operator.
  - `/hub-stop` also stops background agents; `/hub-stop <agent>` stops one.
  - A message sent during a running turn is marked `queued until its next step` in the transcript.
  - `AGENT_FLEET_DISPATCH_BLOCKING=1` restores the old behaviour.

- e1f5eea: Fix the Hub window freezing for about a minute each time it started an agent.

  Before starting an agent without a scope, the Hub checks every file of the repository against `.pi/damage-control-rules.yaml`. Each check read and parsed the whole rules file again, so a repository with tens of thousands of files blocked the window for 60 to 70 seconds before the agent's process even started. The parsed rules are now reused until the file changes, an edit to the rules still applies to the very next check, and an invalid rules file still denies access.

- 9eeabf0: Hub goal (`/af-goal`). A goal is a completion condition for the current task that you confirm once. While it is held, its checklist (the assertion ledger plus the process obligations) stays under the prompt, and after every turn the Hub checks recorded state and starts the next turn itself until the goal is met. No model judges completion: a goal is met when every row is proven for the current revision and the process is accepted.

  Ways to set a goal:

  - `/af-goal <condition>`: the operator builds the checklist.
  - Plain words, in any language: the operator calls the new `propose_goal` tool.
  - `/af-goal --ledger`: confirms the current ledger directly.
  - A coms peer, the Hermes conductor or a Codex chat sends the request.

  Every way ends in one confirmation that only you can give. A request from outside the Hub is labelled as such, and a Hermes watchdog request cannot propose a goal.

  The goal pauses on any of these:

  - Esc;
  - a hold such as a pending recovery or task transition;
  - rows that need you;
  - two Hub-started turns without recorded progress;
  - the operator's `pause_goal`.

  `/af-goal` shows the status, and `pause`, `resume` and `clear` are yours alone. The Fleet header shows `◎ goal N/M`, and `/af-audit` lists the goal's transitions.

  `propose_goal` is listed in every session and adds about 560 characters to the tool schemas. `pause_goal` is listed only while a goal is held. See `docs/hub-goal.md`.

- 467b5a1: The Hub follows the session tree. Moving with `/tree` now rebuilds the Hub's recorded state from the branch you moved to, as a resume does. That state is the task, the pending task transition, the process state, the recovery history, the declared tier, the assertion ledger, the goal, the tool catalog and the capability packs. Before, the Hub kept the old branch's state in memory after `/tree`. The process keeps its monitor, coms identity, evidence directory and configuration, and no startup notice repeats.

  The Hub refuses the move, and says why, while it is still settling a turn, a compaction or its recovery turn is pending, input typed after a failed compaction is retained, the active goal's follow-up turn has not started, a dispatch, research, `/af-poll` or `/af-debate` is running, a goal confirmation waits for your answer, or an interrupted operation awaits a continue or retry decision in `/af-recover`. If the restore fails after the move, the Hub says so and refuses dependent work until a restore succeeds. `/af-allow` exemptions stay, as they do across a resume: the workspace does not branch.

  A resume also restores from the current branch now. A session resumed on an older branch gets that branch's state instead of whichever branch was written last. A resume also keeps the session's saved capability packs and decisions; before, startup's own reset replaced them with defaults.

  Hub goal fixes: a follow-up counts as started only when its own run starts, so a queued peer turn is no longer taken for the goal's turn. A second wait for a compaction recovery turn is no longer left without a re-check. The pause notice for rows that need you shows each row id as one safe line. `/af-audit` no longer reports that a goal replaced another when the two goals were confirmed on sibling branches.

- 69e09de: The task tier is gone from the Hub's state, journal and screen. Nothing assumes or restores a tier any more, the no-progress guard no longer fingerprints it, and the brief, the operator prompt, `/af-audit`, the Fleet dashboard and the status line no longer show it. The status line and the operator prompt also stop showing dispatch, research and review counters; `/af-hub-report` now lists the current task's dispatches, research runs, review rounds and active minutes, and `/af-audit` keeps its records. Old sessions whose journal carries a tier still restore, move in the tree and audit; the tier is ignored.
- 75b7220: The harness runtime dependencies now install Pi 1.10.0 instead of 1.1.0. `just fleet deps` (and the setup step that runs `npm ci` in `.pi/harnesses`) installs the Pi library that native File Discovery uses for its `find` and `ls` runs. File Discovery now accepts Pi 1.1.0, 1.7.0 and 1.10.0, the three versions whose tool results it was checked against; with any other installed version native discovery is unavailable, as before. Native specialists, research helpers and peers still run on any Pi 1.1.0 or later; the Hub itself runs on the pinned Pi and Pi Durable 1.10.0.

  Pi Durable upgrades saved conversations to SQLite schema 3 on first use. Fleet tests the migration on a copy first. Back up your sessions before upgrading if you need to return to Pi 1.7.0.

  The repository's own tests now run on Pi 1.10.0.

- 8be4981: A review now closes on its findings list instead of counting findings in the reviewer's text: the list must be valid and complete (every open finding has a status) and have no open blocking finding. All other closure conditions stay: the independent-review practice, a reviewer who did not author the change, a stable revision, full scope, independent runtime evidence and the same task. The tier-based finding cap (1/2/5), the reviewer's numeric finding budget and the "FINDING BUDGET EXCEEDED" notice are removed; a blocking finding must still enforce a registered requirement. Recommendations and late findings for the human appear in `/af-audit` as `review_finding`. An approving reviewer that returns no list does not close the review: ask it once more.

  A new findings list (a review focus, changed requirements or a wider scope) carries the previous list's open findings, which still need a status by number. Glob scopes are compared with the scope gate's matching, so a narrower glob continues the list. A location with a column (`file:12:5`) reads as line 12 of that file.

  Only a reviewer assigned `independent-review` changes the findings list; advice from another practice never marks a finding fixed. A task has one list: a reviewer that returns reads the latest version any reviewer kept, and a list answered against an older version is refused as stale. A private-configuration review also closes on a findings list. An approval kept before findings lists is not reused. There is no cap on the number of findings; one list is bounded by size (1 MiB) with a diagnostic.

- 78e58ad: A reviewer now returns a numbered findings list: native reviewers in `submit_result`'s new `review` field, coms peers as a fenced `review-findings` JSON block. A follow-up review receives the open findings by number and the numbered changes since the previous round, and gives each open finding a status; a commit between rounds no longer forces a full review. A new blocking finding counts only with a registered requirement and inside the change it names (or as a regression in an untouched file); otherwise it goes to the human. An invalid list is refused and the operator asks once more. The dispatch result reports the list in `details.reviewFindings`. Review closure itself is unchanged until the list replaces the finding count.
- 13b2a69: Give the reviewer a read-only shell in every review, so it can read commits and diffs with git.

  - A native reviewer now has `bash` in an ordinary review, not only in the check modes. The shell runs inside the same write-denying sandbox (bubblewrap on Linux, Seatbelt on macOS): the source tree is read-only at the operating-system level, and the reviewer's brief forbids commands that change files, the index, branches or configuration. When the sandbox is unavailable the review runs on the read tools as before and is told it has no shell. Under exact-action confirmation a review keeps no shell.
  - "Review the last two commits" works again on a tree with uncommitted changes: dispatch the reviewer without `review_mode`, and it reads the commits with `git show`. The refusals of the checkpoint modes (`review_head requires a committed current-state review`, `operator_state_dirty_commit_target`) now say this.
  - The researcher and a read-only Claude Code peer are unchanged: neither has a shell.

- b59bd29: The operator tool `set_task_tier` is replaced by `set_risk_scope(risk, scope, reason)`. It declares the current task's correctness risk and process scope and binds a pending task-triage input to the same task; it has no tier and no `new_task`. The model can no longer start a new task: the task-supersession question, its reserved task ids and task triage's new-task path are gone, and a new task starts only when the human confirms a new goal. Sessions journaled with `set_task_tier` still restore; the Hermes dashboard shows the new tool.
- f888eed: Four Hub rules no longer depend on the task tier (trivial, small, feature, project); they follow the task's declared scope and risk, or are the same for every task.

  - Nested delegation is always available, within its own caps (4 helpers, depth 1). Before, only feature and project tasks could delegate.
  - A specialist's session is recycled after 5 runs for every task (or earlier by context), instead of 3 at trivial and small. `session-recycle-runs` can still lower it.
  - An assignment with the `architecture` practice, or a `reviewer` with `security`, needs a declared scope `wide` or risk `high`; before, it needed tier feature or project. The refusal says to widen the scope (or raise the risk) with a reason, and a corrected classification lets the same dispatch run again. The dispatch-triage candidate filter uses the same check.
  - The ledger and evidence tools are active for a high risk or a wide scope (and, as before, while a goal is held or prepared, or on an explicit verification request); before, tier feature or project activated them.

  A confirmed new goal's task now also opens with the ledger tools when it replaces a goal that was held.

- 0d17f44: Specialists, research helpers and delegates no longer have a turn deadline. Before, a run was stopped after 10 or 30 minutes by task tier, however actively it worked. Now the watchdog stops one only after a period without observed activity: `watchdog-silence-min` minutes (default 15, integer 1–1440) in `## agent-hub`.

  - Observed activity is any line the child writes (model output, tool progress, a tool start or end) and its delegated helpers' events. A child that keeps working is never stopped for time.
  - A human approval wait for the child (Damage-Control access escalation or a System 1 damage-guard hold) stops the clock; it restarts when you answer.
  - Each nested delegate has its own clock with the same threshold, so a hung delegate is stopped even while a sibling keeps the parent busy. Its activity, tool progress included, also counts for its parent, and a human approval wait for the parent holds the delegates' clocks too.
  - `/af-watchdog off` does not disable this rule; only the threshold can change.
  - A stopped run reports `silence_timeout` with how long nothing was observed, the threshold and the setting that changes it.
  - `agent-turn-timeout-s` is retired: the Hub ignores it with a warning and `doctor` flags it. Remove the key and use `watchdog-silence-min` if 15 minutes does not fit.

  Deadlines of individual tools (`recon-search-timeout-s`) and of the Hub's own short model calls (drift judge, return extraction) remain. Coms peers are unchanged: a peer that does not answer in time stays `pending`, and the Hub can wait for its reply by `msg_id`.

## 2.3.2

### Patch Changes

- f0fc086: Give Agent Hub turns started by a custom message the Hub operator prompt. Pi 1.1.0 skips `before_agent_start` for `pi.sendMessage(..., { triggerTurn: true })`, so coms inbound, context continuation, Hermes watchdog, handoff, compound learning, restart, poll and debate turns ran on Pi's base prompt. The Hub now projects the same operator prompt onto those requests and runs the same task-clock, history and turn-budget start for them, without a mid-run tool loadout change.
- a53107c: Close wide independent reviews using revision-bound runtime evidence for the declared checks. Reuse valid receipts, identify the outstanding commands before dispatch, and report an accepted current-state review explicitly. On Linux, run declared Cargo acceptance tests in the configured isolated review environment.

## 2.3.1

### Patch Changes

- 5c5f85b: Run native reviewers' declared checks in an isolated container and bind the results to the reviewed source revision. Checkpoints that require an independent runtime test now require evidence that Cargo executed a test, and wide reviews still require full regression coverage.

## 2.3.0

### Minor Changes

- 9f452d2: The package ships three role definitions instead of the fourteen personas, and every guide describes roles and practices.

  - `agents/` holds only `researcher.md`, `reviewer.md` and `editor.md`. Their catalogue ids stay `persona:researcher`, `persona:reviewer` and `persona:editor` (group "Agent roles"); the default preset installs all three, and installing the Hub always brings them in, so a single role cannot be uninstalled while the Hub stays.
  - `setup` retires the old personas: an unedited installed copy is removed, an edited one is kept and becomes yours. Overrides and model profiles are never edited.
  - `agent-fleet doctor` reports, read-only, every leftover definition file named for a retired persona and every key in `.ai/agent-fleet-overrides.md` or `.pi/agents/model-profiles.yaml` that names one (`model.builder`, `thinking.planner`, a profile's `builder:`), with its file and line. An unambiguous name gets the exact replacement (`model.builder` → `model.editor.implementation`); an ambiguous one shows the role and practice choices.
  - `just flow build-test` runs the editor with the implementation practice and `just flow document` the editor with the documentation practice (documentation paths only, no shell). Each phase carries the assignment block and traces its role, practices and model source; the fix phase is now `editor-fix-N`.
  - `docs/agents.md` is the role and practice catalogue, and `docs/MIGRATION-agent-fleet.md` section 6 maps each retired persona, team and peer-group command to its replacement.

- 04f0167: The Hub operator can start a Debate itself, and a new Debate skill says when and how.

  - New `debate_panel` tool (`question`, optional `panel`, `persona`, `rounds` 2–5, default 3). It and `/af-debate` share one path with Poll's panel precedence (an explicit name, the configured `poll-panel:` or active model profile, then a panel named `default`) and Poll's Git work context (the session's assigned checkout; a non-Git workspace needs `just fleet --worktree <path>`). An invalid request is refused once before any voice starts or any budget is charged.
  - The result is structured and has no judge: each voice's final position, which voices changed position in which round and the evidence that moved them, failed voices, rounds that did not run, and each voice's final-round refutations as the open disagreements, with the round artifacts on disk. The operator owns the decision.
  - `/af-debate` and `debate_panel` show one live block (resolved panel, round of the total, one row per voice) and deliver the outcome once, instead of a started message, one message per voice and a notification.
  - Poll and Debate voices take the persona `researcher` (default) or `reviewer` only; `editor` is refused and a retired persona name shows its role mapping.
  - `skills/debate` is operator guidance for framing a decision, choosing Poll or Debate, reading the result and recording or escalating the decision. The Hub requires it, like the three roles. It adds no role or practice.
  - The operator prompt names `debate_panel` next to `poll_panel` and drops repeated rules to stay inside its size budget.

- a3bb2db: Four practices say when a delegated worker should propose a Poll or a Debate, and the Hub hands a valid proposal to the operator ready to run.

  - `planning`, `architecture`, `independent-review` and `security` each name their trigger: viable sequences, scopes or migration paths and a dependency or rollback objection; trade-offs with their assumptions and evidence; a substantial finding or incompatible remedies tied to the named revision; mitigations once the risk is established and a disputed threat-model assumption or residual risk. One shared paragraph per assignment gives the format and points at the `debate` skill.
  - A worker never starts a Poll or a Debate. It ends its report with at most two `DECISION_QUESTION: {"method":"poll"|"debate",…}` lines. The Hub validates each one and adds a single notice to the dispatch or research result with `poll_panel` or `debate_panel` and a ready question (`details.decisionQuestions`); a rejected line is reported with its reason.
  - A proposal starts nothing and never blocks, fails or accepts the run, and a reviewer's verdict stays its own. A worker that cannot continue without the decision still raises `ASK_USER`; facts still go to research.
  - The planning skill's operator-only paragraph now covers Poll and Debate, and the Debate skill says how to treat a delegate's proposal.

- 8e79074: Ask System 1 is a simple on/off setting, four practices say when a worker may suggest a question for it, and System 1's transport is now an explicit, documented decision.

  - `consumers.agenticAsk.mode` takes `on` or `off`; a missing mode is `off`. The legacy `advisory` and `recommended` are read as `on` with consent, scope, limits and every other consumer unchanged, and setup never rewrites the section. When `ask_system1` is active the Hub shows the recommended guidance, and the operator decides whether to call it; enabling it, building the prompt or refreshing the catalog makes no call.
  - `agent-fleet doctor` shows Ask System 1's canonical mode (naming a legacy value) and whether the tool is available, or the first missing prerequisite: the consumer off, no consent, root System 1 off, the feature not enabled, or System 1 not locally ready.
  - `research`, `planning`, `independent-review` and `security` each name one optional Ask System 1 question and the verification to do next. A worker never calls the tool; it may end its report with at most two `SYSTEM1_QUESTION: {…}` lines, which the Hub validates with the tool's own validator and shows the operator as a ready input when `ask_system1` is active, or as the verification to do directly when it is not (`details.system1Questions`). The four skills' named sections point at the shared rule in the new `references/system1-consultation.md`.
  - Every System 1 call keeps Fleet's direct TypeSafe adapter. Pi's native classifier was checked and is not used: its catalog has only `typesafe/jev-latest`, `models.json` cannot declare a classifier, and its results lack the returned model and ordinal distributions. Doctor shows `transport: direct` for an enabled configuration, and the configuration guide explains Fleet policy versus the credential.

### Patch Changes

- 5664ccf: `setup` with the `browser` feature now also installs `mcp-bridge`, the library `chrome-devtools-mcp` imports; before, the browser extension could fail to load. Selecting `pi-extension:chrome-devtools-mcp` brings the bridge with it, and uninstall keeps the bridge while the browser extension stays.
- 5de9b9a: Documentation now matches this release throughout.

  - README, getting-started and `just fleet help` say that a flow runs on the current branch unless `--branch` is given.
  - Guides no longer show removed commands and flags (`just fleet --agents/--peers`, `/af-agents`, `just fleet peer --browser`, `/compound`), and point at `setup` instead of the deprecated `update`.
  - The setup guide moves the watchdog System 1 opt-in to `consumers.watchdog.mode` in `.ai/system1.json`, and drops a `version` key from the proactive review examples that made the section invalid.
  - The Hermes guides say the npm package carries the plugin and skill sources (only the install script is repo-only), and the watchdog skill uses its installed script path.

- de45132: `spawn_research` runs distinct questions in parallel. Each question is its own attempt, keyed by its normalized task, goal and expected result (case, punctuation and spacing ignored): the same question already in flight is refused as busy, and a failed or cancelled question is fenced for itself without blocking other questions.
- 3737660: Show each Poll run (`poll_panel` and `/af-poll`) as one compact block that updates in place: the panel appears once it resolves, each configured voice keeps one row as it answers or fails, synthesis shows while the integrator works, and the block finishes with the recommendation or the failure reason (expand it for positions, reasons and the opinions path). `/af-poll` no longer posts a transcript message per voice or a duplicate notification; it leaves one entry and still hands the digest to the dispatcher. When no panel is named, Poll uses the configured panel (`poll-panel:`, or the active model profile's), then a panel named `default`; unknown names are refused before any voice starts, listing the available panels. Voices and synthesis now run in the session's assigned checkout (`just fleet --worktree`), while panels and opinions stay at the Fleet workspace; a non-Git workspace without an assigned worktree is refused once instead of failing every voice.
- d542a8a: Agent Hub dispatches three runtime roles — `researcher`, `reviewer` and `editor` — and attaches practices from an eleven-entry catalog (research, architecture, planning, implementation, independent review, testing, security, performance, browser debugging, documentation, release) through a new `practices` parameter on `dispatch_agent` and `spawn_research`. A practice adds method, expected evidence and native-first skill paths to the assignment; it never adds authority.

  - Retired persona names (`builder`, `code-reviewer`, `planner`, …) are refused before any start, with the role and practice mapping to use instead. Only the three role definitions are dispatched; a workspace file with a role's name may replace its prompt or model, but the code-owned ceiling still applies.
  - A reviewer's active checks (`run-checks` and the current-state modes) keep the shell but always run inside the write-denying sandbox with an empty write allowlist; without the sandbox the dispatch is refused and directed to an editor.
  - A read-only role reaches a coms peer only when the peer was launched with enforced read-only tools and declares `read_only` at registration (`just fleet peer <name> --read-only`); otherwise it falls back to native, or is refused under `fallback: none`. A read-only pi peer gets `read,grep,find,ls` only; a read-only Claude Code peer gets `Read,Grep,Glob` with MCP servers disabled. Neither can message other peers, and both still answer inbound requests.
  - Review reuse and the no-progress retry fence now include the assignment's practices, so a security review never reuses a plain review and an editor with different practices is a new attempt.
  - The shipped `model-profiles.yaml` lists the roles; `doctor` no longer rewrites `reviewer` as a legacy alias.
  - Publishing (`git push`, `npm`/`pnpm`/`yarn`/`bun publish`, `changeset publish`, `gh release create|upload|edit`) now needs a one-call approval from the damage-control rules; the release practice prepares a release but never publishes on its own.
  - The tier gate now weighs practices: architecture, and security on a reviewer, are refused at trivial and small tiers.

- 7cb31fc: Teams and peer groups are gone: the Hub always has the three roles and all eleven practices, and each peer starts on its own.

  - Removed native teams (`.pi/agents/teams.yaml`, `/af-agents-team`, `/af-agents-add`, `/af-agents-drop`, `/af-agents-save`, the `team_adjust` tool and `--agent-team`). The operator prompt lists the roles and the practice catalog instead.
  - Removed peer groups and `.pi/agents/peers.yaml`, `just fleet team …`, team snapshots and resume. `just fleet peer <name>` takes `--runner`, `--model`, `--read-only` and `--env-file`; a pi peer always loads `chrome-devtools-mcp` except a read-only one. `just fleet --herdr` and `just fleet conductor hermes` run on a new single-pane launcher.
  - `dispatch-policy.yaml` routes are keyed by role with a distinct `peer:` address (`reviewer: { peer: claude-reviewer }`); parallel instances use their role's route.
  - Per-practice models: role files declare `practice_models:`, and overrides (`model.<role>.<practice>`), profiles (`editor.planning`) and `/af-agent-model <role>.<practice>` can change them; the first practice with a choice wins and the run records the source. The retired personas' models are kept as role-file defaults; the researcher uses one stronger model.
  - A busy reviewer gets an automatic independent instance (`reviewer--p2`); `dispatch_agent` accepts `after: [instances]` to queue an assignment until its dependencies settle.
  - Review closure records who authored each changed file and refuses self-review, including the same coms peer after a role change or a restart (a peer is its address, whatever its session). The check runs before the review starts: an auto route that would reach an author runs a native reviewer instead, and an explicit coms backend or `fallback: none` is refused with nothing launched. Only a fresh verdict covering the whole change at the integrated revision closes it, and follow-up reviews receive the previous findings and the delta.
  - The operator prompt asks the Hub to check each delegate's evidence and follow up on gaps before it reports.

- 3df54fc: Fixes from the independent review of the runtime roles release.

  - A review closes the review obligation, or registers operator current-state evidence, only when the reviewer was assigned the `independent-review` practice. A reviewer consulted with another practice (for example `testing`) gives advice: its result stays preliminary with the reason `review_practice_missing`, it never reuses a recorded review, and it leaves an earlier independent review in place.
  - A workflow-only install now brings the `editor` and `researcher` roles its flows run, and they cannot be uninstalled from under the workflow runtime.
  - `spawn_research` takes the researcher role's model, thinking and fallback for the assigned practices in both forms (with or without `persona`), also under a complete model profile; an explicit helper `model` replaces only the model, and the chat model is used only when no researcher role is installed.
  - Poll refuses a panel without an `integrator: true` voice before any budget charge or voice start; Debate still accepts such a panel.
  - `dispatch_agent` `after` may name the same role as the new assignment: it waits for the earlier assignments of that instance, in arrival order, instead of being refused as waiting on itself. A real cycle is still refused.
  - `agent-fleet doctor` never echoes an unknown key from `.ai/system1.json`; it names the known parent and numbers the unknown entries.
  - The Debate digest keeps the change history of a voice that dropped out in a later round.
  - The skill catalogue and README list all 33 installable skills, including `drafting-workflows` and `fleet-connect`.

## 2.2.6

### Patch Changes

- 82a4d64: Extend `just fleet fix-codex-permissions` to start the managed Linux Codex daemon once when its listener is missing and verify listener discovery before reporting success.
- 9409e5b: Keep Hub peer reviews pending across progress updates so a late verdict completes the original request without redispatch.
- 5b845ab: Focus **Allow once** in interactive Damage-Control action prompts. Press Enter to approve only the current request; dismissal, timeout, or no reply still blocks the action. Existing deadlines and explicit scoped approval choices are unchanged.
- 45723ce: When current-state dispatch refuses an incomplete scope before launch, identify a confirmed omitted entry from the same task's prior scope declarations when safe. Otherwise give local Git and exact-file follow-up without naming paths. Neither the diagnostic nor the earlier declaration establishes test coverage or changes admission.
- 3d0f505: Recognize a standalone fully bold Markdown review verdict, retaining the veto of an explicit rejection.
- 509c27e: Name a confirmed missing test CLI in native `completed_unverified` results, distinguish it from insufficient execution evidence, and record neither as a pass or a failed test.
- 7cc5745: Report missing test CLIs as not run rather than recording a failing test in native dispatches.
- 5b1f2ca: Document that separate operator Bash runs do not count toward current-state acceptance, and test why re-registering Bash is not an in-place observation of Pi's built-in tool. Existing verification behavior is unchanged.
- 9b26f0c: Read the current assertion ledger during a pending task transition without binding the follow-up or authorizing effects.
- c0a3324: Give settled Pi reviews one follow-up to return a final verdict, then release queued work. Report ambiguous line wrapping in Claude pane reviews when exact Stop hook text is unavailable.
- 45723ce: Explain when a current-state declaration was not observed or a review declaration omits registered task files, and suggest targeted follow-up without exposing omitted filenames or inferring test coverage. Acceptance requirements are unchanged.

## 2.2.5

### Patch Changes

- 587a2a7: Add `just fleet fix-codex-permissions` to repair group-write permissions on the active Linux Codex standalone release without starting Pi.
- 56ac8b7: Allow native read-only audits and research alongside builders and preserve configured coms reviewer routing with exclusive writer accounting. Native inspection runs directly with scoped inspection tools and managed report submission. Use `review_mode: "run-checks"` for configured shell checks. Bind final review status to the checked revision and require an answer to the outstanding external blocker before dependent work resumes, including when questions are presented in chat.

  Support byte-addressed UTF-8 and Base64 filesystem pages and include linked public guides and images in the npm package.

## 2.2.4

### Patch Changes

- 11ea304: Damage-Control approvals reach the Codex permission relay in more cases. Zero-access requests (`.env` and similar) and the `read`, `grep`, `find`, `ls`, `filesystem` and `submit_result` tools now go to Codex as well, in the Hub and from child agents. Codex sees their complete input as JSON data, under the same screening for unsafe text and the same size limits. Machine decisions are still once-only.

  A child agent's destructive `ask: true` bash pattern (for example `git stash drop`) now escalates to the Hub, and through it to Codex, as one exact call. Before, the child blocked it without asking anyone. It is never turned into an exemption.

  When the relay cannot open a request, the local dialog still runs. Before, the Hub blocked the call without asking. A `relay_not_used` entry in `damage-control-log` now records why Codex was not asked (`unsafe_text`, `presentation_too_large`, `no_exact_action`, `no_owner`, and so on).

- e031942: Damage-Control no longer asks for permission to "modify" `/bin/` or `/usr/` when a command merely runs a program by path, such as `/opt/az/bin/python3 script.py`, `.venv/bin/python -m pytest`, or `/usr/bin/git status`. The program's own path is treated as read; its arguments stay protected, so `/opt/az/bin/tool --output /bin/x` and `/bin/rm -- README.md` still block. The fallback for commands that can't be parsed now matches absolute protected paths only where a path starts, and still catches `-t/etc/`.

  An approval dialog that closes unanswered (it timed out or was dismissed) is now reported the same way whether or not a Codex permission relay is attached. The block is recorded as `blocked_prompt_timeout`, the agent is told that nobody answered (not that the user denied the call), and it is pointed at `/af-allow`. Before, the relay path returned a bare "permission cancelled, expired or stale" message that agents mistook for a harness fault.

- 8532fc9: Refresh shipped model defaults: `openai-codex/gpt-6-astra` → `gpt-6.2-astra`, `openai-codex/gpt-6.1-sol` → `gpt-6.2-sol`, and Anthropic models now route directly through the `anthropic` provider instead of GitHub Copilot, on current versions (`anthropic/claude-opus-5-5`, `anthropic/claude-fable-5-2`, `anthropic/claude-sonnet-5-5`, `anthropic/claude-haiku-5-5`) across personas, model profiles, peers, voices, and docs.
- 01737f9: Stop the operator from re-binding `set_task_tier` in a loop, and stop reporting a recovered child run as failed.

  - The hub system prompt is fixed for a whole agent run, so its "pending task transition" text stayed visible after `set_task_tier` had already bound the input and the operator kept re-binding (and sometimes reported itself blocked). The prompt now carries a start-of-turn notice that expires on the first `set_task_tier` result, the tool results say explicitly that nothing is pending, and consecutive no-op calls are called out as a loop.
  - `Окей, моля те продължи`, `ok continue`, `Добре, продължавай` and similar bare continuations no longer open a task transition.
  - A native child whose provider error was retried successfully by pi (or that continued after a compaction abort) and then finished cleanly is no longer turned into a failed dispatch; only an error on the last assistant message fails the run.
  - Resuming a session keeps the declared task tier. A resumed `feature`/`project` task no longer falls back to `small` (10-minute child deadline, no delegation); `set_task_tier` now journals the new tier with its process entry.
  - An operator-cancellation fence can be lifted again after the task changes: `/af-retry` and `/af-recover retry` no longer refuse it for belonging to the previous task, `/af-recover abandon` releases the agent identity, and resume does not resurrect an abandoned fence. The fence itself still needs the one-use human authorization.
  - A bare "continue" as the first input after resuming a session now re-accepts the task the session was working on instead of becoming the task itself. Sessions recorded before this release have no journaled task input and behave as before.
  - Esc during `dispatch_agent` now stops the running specialist (or abandons the coms wait) and its automatic research rounds, instead of leaving the hub busy until the child finished on its own. The Esc fence is lifted once by the next input the human types, so "Esc, then continue" needs no `/af-retry`; coms messages and automatic turns never lift it, and a kill from the fleet panel still needs `/af-retry`.

## 2.2.3

### Patch Changes

- 2e72cdd: Fix protected-path false positives for literal absolute Python module invocations while retaining conservative checks for inline source, protected operands, and unsupported shell syntax. Preserve specific permission expiry/cancellation/staleness diagnostics without granting authority or retrying operations.

  Explain missing exact runtime verification commands in native review results and require unchanged, separate, sequential verification calls. Chained commands such as `test; echo $?` remain ineligible evidence; exact fresh checks can register the reviewed current state without accepting pending manual requirements.

  These changes update installable Damage Control and Agent Hub harness artifacts. Reconcile the workspace installation and reload the Pi harness before a separately authorized local verification attempt; no task reset, policy exemption, or automatic replay is required.

- 4f4433f: Ship the Agent Hub continuity work: interrupted specialist tasks can be continued under researcher-led recovery, and the acceptance assertion ledger now survives reload and resume for the same task. After upgrading, reconcile the workspace with `agent-fleet setup` and reload the Pi harness so the new Hub runtime is active.
- f7d93e1: Keep the Hub's acceptance assertion ledger across reload and resume: committed ledger changes are journaled as task-bound session entries and restored only for the same task, older sessions migrate their last typed `set_assertions` as open declarations without proof, and an operator current-state review that cannot register its candidate now names the exact refused qualifier and the permitted next step.
- 2e72cdd: Close interrupted hub recovery attempts as unsettled indeterminate failures on restore, releasing unrelated contracts while preserving retry fences and reporting real recovery identities.
- 2e72cdd: Harden researcher-led task continuation: a late outcome from a still-running original process no longer corrupts restored recovery history, a same-turn watchdog-stopped task can be continued, a failed analysis can be repeated and names its cause, absolute dispatch scope and recorded parallel instances no longer make continuation impossible, and `/af-recover continue` reports its outcome to the dispatcher.

  Normalize relative dispatch scope before checking containment so valid in-workspace paths with parent segments can continue without changing the original invocation; paths that resolve outside the workspace remain refused before analysis or approval.

- 2e72cdd: Add researcher-led continuation of interrupted specialist tasks, retaining the original task and role, reviewing partial progress before one-use human authorization, and recording operator stop attestations separately from runtime settlement.

## 2.2.2

### Patch Changes

- 05364f5: Give the full nested-repository build-flow CI fixture a bounded integration
  timeout and report subprocess errors and signals before checking acceptance.
  This avoids premature termination on slower macOS runners without changing
  production deadlines or weakening flow acceptance checks.

## 2.2.1

### Patch Changes

- c51acbf: Fleet view's Codex chats screen, its enable/reconnect and preflight confirmation dialogs, and the related notifications are now fully in English.
- c51acbf: Allow bounded delayed bootstrap ACK delivery to busy Codex chats and retain safe failure reasons without replaying unknown probes.
- c51acbf: Expose cached bootstrap stages and deadlines with private bounded diagnostic history across reloads. Keep historical evidence separate from current rights and notification delivery proof.
- c51acbf: Fix unnecessary `/af-task-triage-recover` requests for native Fleet tasks:

  - Permit initial read-only classification and a read-only-to-edit scope change
    after reload when no interactive triage input exists.
  - Preserve baseline requirements, persisted review and exact-action confirmation
    obligations, and refusal on missing pending input or actual persistence failures.
  - Report a post-commit process block instead of successful task classification.
  - Include the connection-history runtime dependency in workspace installations
    so the installed Hub can load the existing connection diagnostics.

  Existing workspaces must update their installed Fleet runtime and reload Pi to
  use the fix; updating the package alone does not replace a running harness.

## 2.2.0

### Minor Changes

- d9a011c: The Hub has one work mode: the operator. The delegate-only orchestrator work mode, the `/af-work-mode` command, the Alt+M picker and the `orchestrator` catalog persona are removed. `--agents` now only picks the starting roster, `--work-mode` is accepted for one release and ignored with a warning, and a session saved in orchestrator mode continues as the operator with a one-time notice. A model profile that still maps `orchestrator:` stays valid. See docs/MIGRATION-agent-fleet.md, section 5.

### Patch Changes

- c27737a: A review now closes the task's review stage only when no other writer is running. An area review beside parallel builders is reported as evidence for its own scope, and the operator is guided to finish with one review of the whole change once every writer has finished.
- ee371f7: The Hub no longer reports an active tool as unknown after tools change during a run. It recorded the tool catalog once when a run started, while `set_task_tier` activates the fleet tools later in the same run; every later `dispatch_agent` call was counted as an unknown tool, and after three calls the operator was told not to retry `dispatch_agent` for the task, so it fell back to raw `coms_send` reviews that never close a review. The catalog is now recorded for each model request, so a call is judged against the tools that request offered. The operator guidance also says that review goes through `dispatch_agent` (with `backend: "coms"` for a peer reviewer), that a raw `coms_send` reply is never review evidence, and that the operator's own edits close review through a native `operator-current-state` review of the exact files.
- 1b1299a: Add guarded native Codex notification bootstrap and explicit reconnect through one genuine Pi confirmation after identity/catalog/no-load prerequisites. Native commit hands off `pending` so the initiating model turn can end before its own terminal probe ACK; only the Codex process writes revision/epoch-bound common-deadline rights.

  Integrate private process-local admission, pinned single-enqueue ACK probing, cached per-chat Fleet View selection/details/actions, and bounded same-fingerprint daemon continuation within the original lease. Preserve stable journals/unknowns and historical manual admission; no automatic rights transfer, unsafe retry, daemon start, host reload or JSON-based authority restoration.

  Ship the unqualified schema reference and updated skills/docs/live-preflight boundaries. Synthetic tests and source reviews do not qualify the current Desktop, historical versions, voice delivery or a real activation; separately scoped operational consent/evidence remains necessary.

- 7862e6e: In a workspace with Fleet copied into it, the Codex daemon connection uses the pinned `ws` from the workflow runtime dependencies in `.pi/agent-fleet/scripts`. `setup --allow-exec` or `just fleet deps` installs them. A new installed-layout test checks this, and also checks that the Hub still loads before they are installed. If a Codex connection reports `CONNECTION_ERROR` after a setup without `--allow-exec`, run `just fleet deps`.
- 3dda12a: The Hub loads again in a workspace whose dependencies do not include `ws`, such as a workspace with Fleet copied into it. The Codex notification bootstrap loaded `ws` as soon as the Hub started, so `agent-hub` failed with "Cannot find module 'ws'" before any Codex feature was used. `ws` now loads on the first Codex daemon connection.
- 1b1299a: Accept valid additional Fleet MCP tools when the required notification catalog is present, while preserving identity checks, supported-protocol restrictions, legacy profile boundaries, and notification authority gates.
- 5555f47: The operator's own edits can now be verified in a workspace whose root is a plain folder holding nested repositories (for example `rin-docs/` and `ringithub/`). `dispatch_agent` with `review_mode: operator-current-state` refused every such workspace with `operator_state_scope_unavailable`, so a high-risk task with operator edits there had no way to close its review obligation. It now observes each declared file in its own nested repository, as change attribution already does; the reviewer is still native, each file must be a changed exact file, and a file outside any observed repository still refuses the whole request. When `update_assertion` is refused because review is open, the message now says how to close it: this native current-state review for edits the operator made, or a `dispatch_agent` review of the registered changes, and that a reply to a raw `coms_send` is not a review record.
- addc270: The proactive snapshot no longer reports a Git failure for a workspace whose root is a plain folder holding nested repositories. When a configured `include` path lies outside every nested repository, the snapshot now records `include_outside_nested_repository` instead of `git_unavailable`, and the nested repositories stay observed. A workspace whose includes all lie inside nested repositories was already observed in full and is unchanged.
- 1bd133d: Flows now work in a workspace whose root is a plain folder holding nested repositories. Hub `run_flow` takes an optional `repo` naming the one nested repository to scout. Without it at such a root, the call is refused without charging budget and names the repositories the task already uses. `repo` is refused where the root is itself a repository, in a session already bound to a target, and for any path outside the workspace. `just flow --worktree <repository>` already ran a flow inside a nested repository. It now has a per-repository quality command: `quality.<repository>:` under `## workflows` wins over `quality:` for a flow selected into that repository. A flow, `cleanup` or `merge` started at such a root without `--worktree` now refuses with the flag to pass instead of a raw Git error.
- 181f3e6: A repeated review in a workspace whose root is a plain folder holding nested repositories can now be incremental. The Hub refused to keep a review baseline there, so every follow-up review re-read the whole scope. It now keeps the baseline with the HEAD of each declared nested repository: a later review gets the delta of the reviewed files, a new commit in any of those repositories forces a full review, and a declared path outside every repository still forces one.
- 0a2d54a: A task can now be proven in a workspace whose root is a plain folder holding nested repositories (for example `rin-docs/` and `ringithub/`). The Hub took the task's revision from the workspace root, which in such a workspace has none, so `update_assertion` refused every proof with "process obligations are open: review" even after a passing review, `/af-recover` could never clear an attempt, and a retry after a failed verification was never released. The revision now covers each nested repository that holds a declared path or a changed task file, whole: any change in such a repository makes earlier review and acceptance stale, while a change in another nested repository does not. Each recorded review, acceptance and plan keeps the repositories its revision covered and is checked against them, and a task file outside them still keeps the review open. A workspace whose root is itself a repository behaves exactly as before.
- 7765562: In a workspace whose root is a plain folder holding nested repositories, the operator now sees it. Once a task uses a nested repository, the Hub's current-task state says that the root is not a Git repository, lists the nested repositories the task uses, asks for exact paths inside one of them, and notes that `run_flow` cannot run at that root. The list comes from the task's recorded review, acceptance and plan; the workspace is never scanned. A workspace whose root is a repository, or a task that has not touched a nested repository yet, shows nothing new.
- a093539: The Hub operator now delegates on its own judgment. Its delegation tools (`dispatch_agent`, `spawn_research`, `team_adjust`) are always available instead of appearing only when a request mentions delegation. The prompt lists every installed agent; dispatching one outside the active team adds it automatically, and `team_adjust` is no longer tier-gated or capped. A "When to delegate" section asks for parallel research by default and an independent review of non-trivial changes, and local model concurrency limits are shown with their live usage. A new `poll_panel` tool lets the operator ask the model panel for a decision (architectural choices, uncertain diagnoses), sharing its implementation with `/af-poll`.
- 9958435: Parallel builders now start with real Pi. The write sandbox let no child create Pi's lock files, so every sandboxed child failed at startup (`EROFS` on `~/.pi/agent/trust.json.lock`); it now allows new lock entries in the Pi agent directory and the project `.pi` while keeping their existing contents read-only. A second `parallel: true` dispatch to a persona that is already writing now runs as its own instance (`builder--p2`) instead of being refused as busy, and an instance keeps its base persona's review meaning and tier gates.
- 07abba4: Builders can now run in parallel on the current branch. Dispatch each writer with `parallel: true` and a scope of exact existing files or directories: the Hub runs it under the OS write sandbox confined to that scope, refuses a writer whose scope overlaps a running one, and attributes to each writer only the changes inside its own scope. Without the flag, writes are now sequential: a writable dispatch (including a bash-capable reviewer) is refused while another writer runs, where previously both ran with uncertain attribution.
- b480df0: `/af-recover reconcile` can now clear a builder attempt that failed verification once an independent review approves it at the current revision. Two conditions had made this unreachable: the review's coverage left out attempts that exited 0 but failed verification, and the review counted only when it listed a non-blocking suggestion. A nonblocking review now means what the recovery contract says: an approving verdict with zero blocking findings. A rejecting review never clears an attempt, whatever it lists. Reconcile still clears only the technical block; the failed delivery and every open requirement stay open.
- c82ff15: A Claude Code coms peer no longer answers a request with its previous reply. The Stop hook read the reply from Claude Code's transcript, which can still lack the turn's final message when the hook runs; it then handed the bridge the previous turn's text (or an interim "checking…" line) as the answer, so a review request could come back with the prior review's verdict. The hook now takes the reply from the `last_assistant_message` field Claude Code passes to Stop hooks. For older Claude Code versions without that field it waits briefly for the current turn's finished message in the transcript and otherwise writes nothing, instead of writing an earlier reply. Re-run `agent-fleet setup` to update the installed hook; no `.claude/settings.json` change is needed.
- 3ba0366: Every delegated agent now receives a task brief: one file per task under the session artifacts that records the task's tier and risk, its sourced requirements, and the delegations admitted so far with their scope and status. The operator keeps an "Operator notes" section in it for decisions and open questions; the Hub preserves those notes when it refreshes the rest. A new task replaces the previous brief, and briefs are not archived with session evidence.
- fa23d82: `agent-fleet doctor` no longer reports `## workflows` in `.ai/agent-fleet-overrides.md` as an unknown section that no reader loads. It knows `quality:` and `quality.<repository>:` and flags a misspelled key in that section. The setup reference documents the section and adds it to the overrides template. The architecture and workflow docs describe workspaces whose root holds nested repositories, including `--worktree` and `run_flow` `repo:`.

## 2.1.2

### Patch Changes

- a8e76a5: Add bounded full-response reading for Codex connections. A final response can now be read in full from the exact live Fleet session through validated, resumable pages, with secrets redacted; notifications carry a reference to the response instead of its text.
- 9b40ff9: Fix automatic compact-and-continue being disabled on newer Pi releases. The context-continuity gate was an exact list of Pi versions (1.1.0–1.3.0), so Pi 1.4+ fell back to a hard stop at the context limit. It is now a minimum version (1.1.0): later Pi releases work without a new Agent Fleet package.

## 2.1.1

### Patch Changes

- 5b9b27d: Add exact-target native Codex connection prepare/commit/status tools and a Fleet View chat-connections panel. New connection rights and notifications default to separate 12-hour leases, with mandatory read and optional send/approve; existing grants remain unchanged. Support explicitly reviewed renewal of an already active notification mapping without replacing its epoch or journals, while preserving exact-owner checks and no-replay handling.

  Clarify that an explicit faithful user send to one selected read+send target needs no redundant second human confirmation, while technical prepare/commit, separate grants, human question responses, machine permission decisions and host approvals retain their safeguards. Preserve opaque question tool-call IDs through bounded canonical references without changing legacy addresses.

  Add opt-in private-config-current-state verification using bounded private inputs, metadata/digests, capture-bound native checks and independent review rather than fake Git edits or exported configuration bodies. Document the 24-to-27-tool host rollout, managed runtime/skill updates, notification and restart limits, and remaining verification boundaries; publishing a patch does not activate delivery, refresh a host or grant rights.

## 2.1.0

### Minor Changes

- 362b469: Add `agent-fleet set-codex-mcp <status|install|update|uninstall>`, an explicit operator command that registers the native `af-local-read` MCP server in the user-level Codex configuration through `codex mcp add`/`remove` and installs the packaged `fleet-native-voice` skill copy under `~/.agents/skills`. `status` is read-only and reports a project-level shadow; `install`/`update` probe the launcher over STDIO, back up `config.toml`, re-read the entry, and record receipts; `uninstall` removes only what a receipt proves the command created and keeps every policy state, journal, and binding. `--dry-run` writes nothing. `setup` does not call it, and installing the package registers nothing.

  Add `docs/codex-setup.md`, which records the decision to prefer user-level registration and covers the defaults, verification, migration from a project-local table, and the removal order. The native MCP and voice guides link to it instead of repeating the steps, and the architecture guide names `set-codex-mcp.js`, `skill-zip.js`, and `mcp-probe.js` as the only modules besides the Hermes controllers that write outside a workspace. The package ships the new guide and the `fleet-native-voice.zip` archive the command extracts; the unpacked skill source stays excluded. This is the first release with a supported Codex registration path, so the minor bump is kept.

### Patch Changes

- 3dd9dc1: Add separately opt-in, exact-action Codex machine permission decisions with a persisted `approve` right, safe native inspection/receipts, shared baseline/triage/D6/child arbitration, and fail-closed user-owned automatic policy.

  Add explicitly enabled Fleet message/question/permission producers, durable ingress and no-replay restart reconciliation, the pinned WS-over-Unix Desktop queue adapter, human-confirmed question reply preparation, native-thread reply fences, and a metadata-only latency harness. No daemon start, host reload, live grant, configuration activation, or commit is automatic. Experimental user-input queue ACKs are not model delivery, human consent, Pi effect, or a five-second SLA.

- 9594c4e: Add `/af-config [tab]`, the **Alt+,** shortcut and the `c` key inside the Fleet Dashboard: a full-screen Fleet configuration screen available in the Hub and in every coms peer. It shows the desired state (`.ai/agent-fleet.json`), the install record with a sha256 check of every recorded file, the overrides file by section and key with line numbers plus the values the Hub parsed at session start and its warnings, AI-state provenance with local hash state, System 1 and STT (environment variable names and presence only, never values), the fleet YAML files with LIVE marks for peers in the coms pool, damage-control rule counts and the auto-policy state, and a Hub-only Runtime tab. Rows name their origin, files edited after session start are flagged, `o` opens the selected file in a read-only viewer, and headless children receive the Overview as a notice. Pressing `i` runs the new read-only `agent-fleet inspect` verb, which composes verify (item states, findings), doctor (findings, manifest preflight), the desired state with feature availability and dependencies, and provenance validity into one JSON report; the screen shows the CLI's words in the Overview, Setup, State and AI State tabs. The CLI is resolved from the recorded `sourceRoot` or through `npx` pinned to the recorded version, spawned without a shell and bounded in time, and the bridge refuses every mutating flag unless a flow passes a confirmed intent. Changes go through the CLI only: on the Setup tab `Space`/`p` edit an unsaved draft and `a` previews `agent-fleet setup --dry-run --json`, shows the CLI's plan, re-runs the dry run on confirmation (a different plan digest means nothing is applied) and then runs `agent-fleet setup --yes --save-desired`; conflicts and migration blocks print the terminal command instead; `system1-task-triage` asks its separate data consent; a rejected desired file applies only with `--repair-config` after confirmation. On the Overrides tab `a` previews `agent-fleet configure --dry-run` as a line diff and applies with `--yes --expect-hash`. The screen itself never writes a file. `just fleet config` prints the same read-only `inspect` report in a terminal.

## 2.0.23

### Patch Changes

- 9647f07: Serialize stale writer-lease recovery so competing local processes cannot both acquire the same writer lease. Keep a bounded fail-closed response when the guard is abandoned, and add a native two-process regression test.
- eda75f7: Isolate bounded snapshot capture tests in a separate serial fast-lane phase without increasing the production capture deadline under CPU contention.

  Separate consumer matrix tests with individual deadlines and fix relative path guard matching: `private/**` no longer blocks public files because of a system `/private` ancestor, while protecting actual private paths and honoring explicit absolute rules.

  Fix CI portability with macOS `/var` aliases: canonical temporary fixtures, safe physical trace containment, and canonical scout roots. The launch fixture uses the project's SDK and root dependencies only; the entire fast suite is also checked with a symlinked TMPDIR.

  Fix runtime regression checks by selecting the project's Pi SDK instead of assuming a global runtime, using current lifecycle/status contracts, and establishing correct task binding before the pressure probe.

  Add session-scoped selection of a registered Git worktree with a separate Fleet workspace, target-scoped peers/evidence/workflows, immutable resume binding, and fresh per-consumer System 1 scope approval. Unsupported targeted btw/Hermes-conductor combinations are explicitly refused; selection does not promise OS or external-service isolation.

## 2.0.22

### Patch Changes

- a85baa9: Fix workspace verification and remove unnecessary optional Damage-Control infrastructure blockers.

  - Bind native test evidence to the same explicitly declared repository scopes used by acceptance, supporting workspaces containing multiple Git repositories while preserving whole-repository revision semantics for single-repository workspaces. Reject missing revision identities even when both sides report `unavailable`.
  - Skip the optional D6 broker and physical-spawn registration when D6 is disabled and the task has no persisted hold or denial. Preserve existing denials, held approvals, revoked assignments, and baseline protection for dangerous operations and secret files. Disabled child adapters no longer add optional D6 result annotations.
  - Report distinct child assessment errors instead of presenting transport, registration, or baseline failures as a generic authorization refusal. Prevent known internal registration and transport errors from globally latching unrelated delegation as an external blocker.
  - Allow explicit retries after corrected no-launch preflight conditions, including scope mode changes and external-blocker acknowledgment, without weakening cancellation or unknown-effect recovery fences.
  - Avoid protected-path and dangerous-command false positives in literal quoted `cat`/`tee` heredoc data followed by ordinary inspection commands. Retain conservative checks for executable or expanding heredocs, unknown programs, wrappers, assignments, executable paths, executable sed expressions, and actual protected file operands.
  - Add regression coverage for multi-repository evidence, disabled-guard lifecycle and result handling, retry conditions, and heredoc classification; update architecture and Damage-Control documentation.

## 2.0.21

### Patch Changes

- 2189938: Serialize peer coms turns, distinguish queued work from active work, and pin replies to the intended peer session.

## 2.0.20

### Patch Changes

- b044fe4: Remember identical approval dialogs within a task so the human is not asked the same exact question twice, and let a recorded exact-action delete approval cover the same delete. Only exact-action dialogs that showed the command record a decision; free-form `ask_user` answers are never stored or answered automatically, and commands containing control characters (an inner newline separates Bash commands) never count as inspection or as a covered delete.
- b044fe4: Lower the automatic context policy to a 50% minimum, 60% warning, 70% compaction target and 80% ceiling. Automatic compaction re-arms when usage falls below 60% or after the history grows by 10% of the window over the first post-compaction measurement, so small context windows are not left waiting. The ceiling stops work after a failed recovery or when even the compacted baseline is at or above 80%; a baseline between 70% and 80% warns once and keeps working. The Hub triages specialist questions before escalating unresolved material decisions to the human, and the footer shows the provider and full model id.
- b044fe4: Record a privacy-safe execution trace in the Pi session journal and expose it, together with tool-catalog change counts, in `/af-audit`. It correlates tool execution, policy decisions and human waits with hashed identities and no payloads, and writes one row per finished span (turn and child spans also record their start).

  Damage-Control's Bash analysis classifies static operands to cut false positives while staying conservative for ambiguous syntax. Assignment-like arguments such as `dd if=~/.ssh/id_rsa` are treated as operands, and a subcommand word of an unknown program (`npm run build`, `cargo build`) is no longer mistaken for a protected `build/` or `target/` directory.

- b044fe4: Add opt-in semantic orientation (`semanticReads`) to System 1 file discovery with typed answers, bounded foreground deadlines and managed artifacts excluded from results. Native children now receive discovery advice again because Damage-Control's original-result capture is shared across extension loaders. `compact-and-continue` no longer imports Agent Hub, so Fleet Core loads in a workspace without the Hub, and the workflow-only install ships every module its entry points load.
- 69cf1b3: Align the workspace and harness dependency graph with Pi 1.1.0, the runtime required for the verified settled compaction/continuation contract. Update the installed smoke and file-discovery compatibility pins, preserve audited dependency floors, and normalize socket/timer types for the upgraded SDK. This records the workspace upgrade; it does not upgrade or activate users' globally installed runtimes.
- 995528e: Remove the unreleased shared installation-owner mode in favor of a standalone Fleet installation at the common parent of independent Git repositories. Keep non-Git parent evidence capture, scoped rules/docs and bounded no-symlink local installation-state reads.

  Old `installationOwner` configurations now fail explicitly instead of being silently normalized as local or redirected. No runtime, ledger or human configuration is migrated or deleted automatically. Remove shared-owner preview/doctor metadata and replace owner-specific tests with local-state safety and parent lifecycle regressions.

- b044fe4: Native specialists report through a validated `submit_result` tool with evidence file hashes; `details.taskAccepted` stays the runtime verdict. A model profile can opt into `assist.return-extraction` to recover a missing submission from the written report with the cheap read-only extraction pass. Fresh reviews receive the previous report and a bounded diff of the reviewed files.

  The deterministic `filesystem` tool can page through large files with `offset`/`max_bytes` under the per-turn output limit; a file is hashed once per unchanged identity and line references are tracked incrementally, so paging a multi-GB log no longer blocks the Hub. Declared nested Git repositories are observed during dispatch, and incomplete observation is reported rather than accepted.

- b044fe4: Replace continuation quotas with supervision. Dispatch, research and review-round counts and active time stay visible, but no tier stops authorized work for a budget renewal; the watchdog supervises repeated calls and failures, and child deadlines, recycling and cancellation remain. Planner and plan review are optional at every size and risk; independent review and acceptance obligations are unchanged.

  `max-dispatches-per-turn`, `max-research-per-turn` and `turn-wall-time-s` are ignored with a warning and flagged by `doctor`; delete them from `.ai/agent-fleet-overrides.md`. The `/af-budget-continue` command is removed because no budget can refuse work any more. Completed independent reviews of unchanged scope are reused, and older successful tool results are projected to exact references in batches so the model view stays prompt-cache stable.

- 0c4f937: Add runtime-owned context recovery and same-task continuation for the verified Pi 1.1.0 lifecycle, optional System1 early-compaction advice, metadata-only assessment diagnostics, and a shared native child pressure adapter with bounded authenticated context IPC. Keep explicit compaction compatible, report too-small sessions as honest skips, preserve capability intent across authorized task resets, and distinguish unknown peer context from measured zero.

  Ship the independent contextCompaction consumer configuration and an inert all-consumer System1 example with usage and troubleshooting documentation. Existing installation/consent defaults are not activated or changed. Installable harness/config files change and must be reconciled through the normal version-aware update flow. Coms semantic task binding, root service forwarding through every nested/workflow level, and the complete legacy/fleet acceptance matrix remain documented limitations; this release does not claim the whole D7 plan is closed.

- b044fe4: Add the optional System 1 damage guard (D6): an off-by-default semantic layer over Damage-Control that can hold severe, sufficiently evidenced `bash`/`write`/`edit` calls for one exact human approval and append advisory warnings to supported results. It has its own `consumers.damageGuard` configuration with separate `remoteScopes`, durable denial state, `/af-damage-override` for one new dialog, and fresh scoped assignments for native specialists, research helpers and nested delegates.

  The guard port, result capture and the single human approval wait are shared across Pi's isolated extension loaders, so the Hub's guard is consulted by the separately loaded Damage-Control. A native child takes its assignment from the spawn environment and removes it there, so Bash subprocesses cannot inherit the capability; a malformed assignment fails closed. Baseline policy stays authoritative and D6 remains experimental and unaccepted.

## 2.0.19

### Patch Changes

- 4fc3647: fix: support System 1 parent workspaces

## 2.0.18

### Patch Changes

- ade610d: Declare `@sinclair/typebox` and `typebox` as wildcard peer dependencies instead of runtime dependencies so Pi uses its host-provided modules without startup warnings. Keep both packages as development dependencies for local tests and typechecking. Fixes #36.

## 2.0.17

### Patch Changes

- cc82c81: Add the opt-in advisory `ask_system1` consumer for the parent Agent Hub in operator and orchestrator modes. It batches `choice`, `predicate`, and `ordinal` questions through the existing System 1 service. Advice does not execute commands, grant permissions, change tiers, or close acceptance, assertion, plan, or review gates.

  Enable it only in the shared human-owned `.ai/system1.json` v2 document under `consumers.agenticAsk`. The installed default is off. `recommended` and `advisory` both require explicit remote-data consent; a preserved consumer config cannot re-enable a disabled System 1 feature. `recommended` instructs the Hub to consult first for suitable bounded semantic judgments, including small tasks, without expanding file scope, output capture, or process authority. Start a new Hub session after changing the mode.

  Source capture is explicit and fail-closed: selected repo paths and ranges, optional recorded Hub bash evidence only when `allowToolOutputs` is approved, and no file or output bodies in the tool result. Damage-control policy still governs local reads. Refusals, missing evidence, stale advice, and an exhausted session budget fall back to ordinary reading and research. Native workers and Hub-spawned peers do not inherit the tool.

  The Fleet System 1 communication viewer can show an `agenticAsk` projection of status, counts, latency, and usage without question text or answer values. `npm run test:agentic` proves the engineering integration with fake answers and no network; it does not claim semantic accuracy or measured savings.

## 2.0.16

### Patch Changes

- 83e2663: Unify System 1 configuration in a single human-owned `.ai/system1.json` v2 document, with shared provider settings and separate watchdog, proactive review, dispatch triage, and task triage policies.

  **Migration required for existing System 1 workspaces:** v1 configuration reports `migration_required`; runtime no longer reads the separate legacy consumer JSON files or the Markdown `watchdog-system1` setting. Run `setup --workspace <repo> --migrate-system1-config --dry-run`, review the proposed settings, then apply with `--migrate-system1-config --expect-digest <digest-from-preview> --yes`. Repeat the preview for each target repository. Migration preserves existing permissions, budgets, profiles, local bindings, and unrelated Markdown, refuses conflicting or duplicate inputs, and retains a protected, Git-ignored recovery backup. It does not grant new consent or make inference requests. Consumer-only legacy workspaces without a provider document require the documented manual v2 configuration procedure; no provider/model is inferred.

  Use one immutable configuration snapshot and shared service per Hub session. Root inference-off preserves independently enabled proactive local checks, and persisted Task Triage process obligations remain enforced when inference is off or unavailable. Start a new Fleet session after changing configuration.

  Update setup, offline doctor diagnostics, the demo, and live dispatch evaluation to use v2. Harden configuration I/O and transaction recovery against symlinks, changed preview inputs, invalid recovery metadata, and accidental exposure of private Markdown buffers. Include shared JavaScript validators in installed packages, verify the packaged migration CLI on Node 18, and add configuration/migration regressions to the fast CI test lane.

## 2.0.15

### Patch Changes

- d6ed913: Add the experimental System 1 task-triage pilot, with process obligations, recover and waive commands, and a pilot budget guard. Harden Hub recovery, orchestration handoffs, and orchestrator delegation: evidence manifests, review closure, explicit user-answer resumes, and a three-dispatch orchestrator turn floor. Allow an explicit whole-plan build, and run the fast test lane in release CI while keeping the full suite for local qualification.

## 2.0.14

### Patch Changes

- f4dcbde: Add opt-in System 1 dispatch triage guidance and the Fleet Dashboard thinking-level shortcuts. Update the Hub schema-size regression to account for the new triage trace fields so release validation passes on Linux and macOS.

## 2.0.13

### Patch Changes

- 28025a2: Add opt-in, off-by-default proactive turn review for Hub and native specialists, with bounded snapshots, rule selection, local validators and advisory feedback on natural turns. Package the observer/runtime and add Fleet history, retained evidence and explicit local human-label reports.

  Keep review-history and evidence overlays at the Fleet frame height so dispatcher chat does not show through; wrap missing-evidence text on narrow terminals.

  Setup does not create or activate repository review configuration and preserves existing human-owned settings. Remote review requires separate repository consent. Human-labelled semantic calibration remains outstanding; findings are not validated bugs, and retained findings currently expose label keys rather than a complete checked-clear/miss/true-negative authoring workflow.

## 2.0.12

### Patch Changes

- be06772: Add the opt-in experimental System 1 foundation with a provider-neutral judgment contract, a pinned TypeSafe Jev adapter, advisory offline diagnostics, and an explicit synthetic live demo.

  The `system1` feature remains outside automatic Full selection and uses human-owned version-1 `.ai/system1.json` configuration. It does not integrate with Watchdog, install local models, or promise child-environment credential isolation.

- d7a15e2: Add opt-in System 1 observations for native drift watchdog checks, safe trace/UI reporting, bounded recovery after an unavailable LLM judge, and an explicitly opted-in experimental active shortcut for advisory scope only (Jev 0.95/0.05). Active is not G2-validated; the default remains off and terminal rules retain the LLM judge.

## 2.0.11

### Patch Changes

- c45d22e: Harden Hub recovery, add fail-closed native write isolation, and confine scout to an isolated snapshot.

  Agent cancellation is fenced with fail-closed recovery categories, trusted runtime checks, and protocol diagnostics. Native child writes are allowlisted and kernel-enforced (bubblewrap/seatbelt); glob and escape refusals are reported before a missing sandbox backend. Scout runs against an isolated snapshot with filesystem data-path boundaries, copies only Pi runtime credentials into a private directory, and removes that directory after the phase — including Darwin tmpdir aliases. Project philosophy is documented as the shared source of intent.

## 2.0.10

### Patch Changes

- 1c5488a: Run local TypeScript diagnostics once after successful writable native dispatches and conservatively demote current-dispatch proof claims when changed-file compiler errors contradict them.
- 12608f1: Fix package-internal Pi skill collisions by discovering only unshadowed upstream skills alongside Fleet-native skills, preserving the full skill catalog.
- a07cf09: Accept and preserve canonical nested voice STT configuration, distinguish installer aliases from runtime provider types, and require prepared provider settings instead of guessing them.
- 7077fc4: Fix compiler diagnostic path attribution through symlinked worktrees, including macOS temporary directories. Make diagnostics tests independent of `/tmp` and the installed TypeScript version.

  Prevent release-blocking false positives by parsing actual import syntax instead of fixture text and checking untracked source files before commit. Run the shared Linux/macOS validation matrix on pull requests with read-only permissions, plus alternate-temp-directory regressions; reserve publishing permissions for validated main-branch releases.

## 2.0.9

### Patch Changes

- caddfb2: Add a bounded below-editor fleet widget with safe editor composition, retained completion rows, shared confirmed actions, and lifecycle-aware refresh.
- caddfb2: Unify fleet observability data so peer activity, run timing, and nested delegate hierarchy stay consistent across dashboard and widget views.
- caddfb2: Register Alt+I through Pi's production shortcut path for gated fleet-widget toggling, retain j/k controls, and leave plain and Alt arrows unchanged for the editor.
- cc8fc8b: Rewrite the npm `description` and `keywords` for pi.dev package-catalog discoverability.

  The catalog at https://pi.dev/packages indexes only a package's name, description,
  keywords and author — README content is not indexed. The previous description
  contained no form of "subagent", so the package was absent from the catalog's
  most-contested query (`subagent` matches 359 packages, `subagents` 258). The new
  description leads with subagent orchestration and stays inside npm's 255-character
  cap.

  `keywords` is rebuilt around terms the catalog can actually match, and gains
  `pi-extension` and `prompts`. Those two are what the catalog uses to award the
  EXTENSION and PROMPT type badges: the package ships both, but was badged `SKILL`
  only and so never appeared under the catalog's `extension` type filter.
  `pi-package` is retained — it is what lists the package in the gallery at all.

  No runtime, install-record or artifact behaviour changes.

## 2.0.8

### Patch Changes

- de60585: Install the whole fleet runtime under `.pi/`, leaving a workspace with five root entries instead of ten.

  A `--preset full` install used to scatter 90 files across `scripts/`, `agents/`, `hermes/`, `docs/` and `.claude/hooks/` at the root of the project it was installed into. They now land under `.pi/agent-fleet/` (`scripts/`, `hermes/`, `hooks/`, `docs/`) and `.pi/agents/personas/`, so a fresh install leaves `.agents/ .ai/ .pi/ justfile` plus your `.env` and nothing else. `.agents/skills/fleet-session-client/` deliberately stays where it is — that path is the external Codex/ChatGPT client's own discovery convention, not ours to move.

  **The old files are retired for you.** Changing where an item installs changes its binding, and `setup` already removes recorded files that leave a binding — byte-identical copies only. A file you edited is kept, becomes yours, and is reported by name; `verify` now summarises a relocation in one finding ("19 item(s) moved: 111 old file(s) to remove, 2 kept") instead of one finding per path, with the full list still under `items[].obsoleteFiles`. Run `agent-fleet setup` once and the move is done; the state file's `schemaVersion` goes 1 → 2 as the marker for it.

  Two things worth knowing:

  - **Personas.** They install to `.pi/agents/personas/<name>.md`. `agents/` and `.claude/agents/` remain yours and are still scanned _first_, so a persona you wrote keeps overriding ours; if one of your copies of a fleet persona survives the upgrade, `verify` says so rather than letting it silently shadow the installed one.
  - **The Claude Code bridge Stop hook.** It moves from `.claude/hooks/` to `.pi/agent-fleet/hooks/`. Claude Code finds hooks only through `.claude/settings.json`, where the command is a free-form shell string, so nothing breaks until you re-point it — `setup` now prints the snippet with the new path. Nothing installs under `.claude/` any more.

  Three guards keep the layout from drifting back: every relative import in the repository is resolved against disk, shipped code and data may not name a retired root, and the markdown that installs into a workspace — the part agents read and act on — is checked for stale paths too.

- 70c2732: Restore four reference documents that a docs cleanup removed by mistake, and guard the allowlist against the next one.

  `docs/MIGRATION-agent-fleet.md`, `docs/claude-code-coms-bridge.md`, `docs/coms-hermes-bridge.md` and `docs/codex-session-bridge.md` are part of the published surface — all four are named in `package.json`'s `files` allowlist — but they were deleted alongside a batch of genuinely obsolete planning drafts. `npm pack` ships nothing for an allowlist entry that matches no file and says nothing about it, so the loss surfaced only as two failing tests and 26 dangling links across the README, `CLAUDE.md`, `AGENTS.md` and the docs tree.

  The restored copies predate the `.pi/` runtime relocation, so they carry the same path rewrite the surviving docs already got: runtime scripts under `.pi/agent-fleet/scripts/`, and the coms-bridge Stop hook at `.pi/agent-fleet/hooks/coms-stop-hook.mjs` rather than `.claude/hooks/`.

  Two guards now cover the failure mode: every literal markdown entry in the `files` allowlist must exist on disk, and every relative link in the public docs must resolve.

- 17535af: Update the vendored upstream skill library to `addyosmani/agent-skills@6ca0cd7` and add `constraint-driven-development`.

  **New skill and command.** `constraint-driven-development` (phase: Plan) records a project's quality bar as numbers with stated reasons in `CONSTRAINTS.md` and guards the diff against a quietly lowered bar — new suppressions, skipped or deleted tests, stripped assertions, unimplemented stubs, thresholds edited down. It ships with a skill-local `references/floor-guard.md` reference implementation. The new `/af-constraints` command drives it in two modes: `setup` runs the four-question interview and writes the file; `check` runs the guard over the current diff with no interview. In a Fleet project the two halves stay apart on purpose — `CONSTRAINTS.md` holds the dimensions, numbers, and reasoning; `quality:` under `## workflows` stays the single executable gate that `just flow` obeys.

  **Substantially expanded skills.** `performance-optimization` gains a keep-or-revert verification step, regression budgets, and deeper index, connection-pool, and cache-correctness material. `security-and-hardening` gains a Data Privacy & Compliance section, destructive-operations-on-derived-paths guidance, and shared-store rate limiting. `api-and-interface-design` gains idempotency-key handling. `context-engineering` gains Context Budget Management. `spec-driven-development` gains a Phase 0 scope check with a capability map, adapted to Fleet's own spec output location. `observability-and-instrumentation` gains runbook guidance and entry-point stamping. `shipping-and-launch` gains an error-budget release gate.

  **Planning task list target.** `planning-and-task-breakdown` now defines a single task list target, selected by the existing `todo` override key, which accepts a third value: `tracker` routes tasks to a designated issue tracker instead of a markdown checklist. It also refuses to overwrite a plan that still has unchecked tasks for different work.

  **Reference link resolution fixed.** Shared checklists are now addressed as `../../references/<file>.md`, which is what resolves from an installed skill at `.pi/skills/<name>/`. The previous `references/<file>.md` form pointed nowhere. Skill-local `references/` subdirectories keep the relative form.

  **Shadow cleanup.** `code-review-and-quality`, `deprecation-and-migration`, `frontend-ui-engineering`, `performance-optimization`, and `security-and-hardening` were carrying no Agent Fleet customization — only stale upstream text — and are now synchronized verbatim with the vendored copies.

  **Install manifest fix.** `companion:fleet-client-runtime` no longer lists a deleted documentation file as a source, which was failing manifest validation and every test that loads the real manifest.

## 2.0.7

### Patch Changes

- 1e7e535: Make setup prompts explicit and add a platform-compatible Full + all-features snapshot. Harden lifecycle dry-runs, public JSON, STT preservation, single-writer locking, path validation, durable transaction recovery, runtime retries, readiness reporting, and packed installer coverage.
- fab6ac3: Fold the package update check into Fleet Core: damage-control-continue schedules a shared helper at session start instead of loading `pi-extension:agent-fleet-update-check`. The banner now names `npx @chankov/agent-fleet@latest setup`, `--dry-run`, and the releases URL.
- 1e7e535: Offer an explicitly approved repair for retired desired-state features before setup validation, including disabled codex-remote entries. Preserve other settings, save a backup, check for intervening edits, and replace the config atomically. Add --repair-config for automation, read-only dry-run proposals, interactive consent coverage, and a packed-release regression test.

## 2.0.6

### Patch Changes

- 2eda34b: Add explicit Fleet client question listing, addressed answers and cancellation for compatible Pi ask-user wrappers. Validate question flags and session ownership in Pi, arbitrate local/Hermes/client answers with one latch, and reject late or stale submissions. Persist client receipts before sending and recover lost acceptance only from the matching Pi question and wire request ID. Include bounded question pagination, session lifecycle handling, CLI/skill documentation and isolated socket integration coverage.

  Discover pending questions automatically in status, summary, activity, resync and bounded watch. Keep question availability separate from transcript evidence, preserve per-chat observation state and relay only explicit human answers after a fresh identity check.

  Add a versioned machine-readable operation catalog shared by `--help` and CLI argument validation. The new `describe` command checks current per-operation prerequisites using read-only source, question-protocol and visible-Pi/ping probes, with explicit unavailable/unsupported reasons. It does not submit prompts, answer questions or update client state.

  Share question state across Pi's independently loaded extensions. Restart an existing Pi process to activate updated native JavaScript race code; `/reload` may retain the previous Node ESM cache. Resume the exact saved Pi conversation and explicitly reselect its new owner. Android's supported question route is ordinary chat text; native mobile dialog rendering is not guaranteed.

  Refresh locked transitive dependencies `fast-uri` to 3.1.7 and `qs` to 6.16.0 to address the URI normalization/host-confusion and query-parser advisories found during release preparation. Direct dependency ranges are unchanged.

- 7584887: Add the Agent Fleet logo and slogan to the README and installation guides, include reusable logo assets in the package, and use the logo for the Pi package gallery preview.
- 2eda34b: Add an experimental opt-in ChatGPT Fleet session client for selecting existing Pi sessions, sending instructions with durable duplicate protection, and reading bounded activity, public task output and late replies. Include per-conversation resync/replay, a workspace skill and deterministic install/uninstall support. Pi remains independently running; idle chat wake and automated question answers are outside this client.

  Fix Hub presence/monitor initialization for coms custom-message runs by subscribing to the common agent_start lifecycle event, so native child progress is visible before completion on that route too.

  Fix transcript identity lookup after Pi reload/resume by selecting the latest complete coms boot in a bounded window, allowing late-result resync in the same conversation.

  Remove the legacy Codex Remote conductor/control entry points, companion installation surface and service template from the package. Use the opt-in `chatgpt-client` feature with an already running Pi session instead. Package retirement does not stop or migrate existing host services; host cleanup remains a separate operator action. Existing workspaces should reconcile their desired features through the normal installer, preserving other selected features.

## 2.0.5

### Patch Changes

- 612c38f: Update the bundled `local-duo` profile to Qwen3.6 4-bit as the default brain, fold profile-level coms gates into agent-hub/herdr, and show a running strip with `messageCount` on the Fleet Dashboard. Doctor/setup tests now advertise every model `collectModelTargets` finds so version bumps do not fail CI.

## 2.0.4

### Patch Changes

- fc8be3e: Check the `.pi/extensions`, `.pi/harnesses`, and `scripts` npm roots in `doctor`, and stop Fleet Pi launchers with actionable dependency remediation before extension import failures can surface as misleading unknown flags.
- e4f1957: Make `agent-fleet setup --allow-exec` include and run the consented runtime dependency steps instead of leaving them as skipped plan actions.

## 2.0.3

### Patch Changes

- 3cf0e2f: Make native research helpers live-only: they appear in the Fleet Dashboard (`Alt+A`) while running, never as main-dispatcher cards, and are removed immediately on every terminal outcome. Session, transcript, findings, and `/af-agents-history` records remain; finished `rN` restart and `research-keep` are retired.
- 3cf0e2f: Fix installed workspaces on Node.js 22+ by keeping the doctor model-visibility runtime in plain JavaScript and installing deterministic workflow dependencies under `scripts/node_modules`.

## 2.0.2

### Patch Changes

- 7ebeb61: Add multi-model poll, debate, and merge (`/af-poll`, `/af-debate`, `just flow poll` / `just flow debate`) with `.pi/agents/voices.yaml` panels, `model-visibility` doctor findings, and optional integrator `--apply` behind a cross-process writer lease. Planner drops the `risk` delegate role in favor of `voice-1`/`voice-2`/`voice-3` for unresolved architectural forks at tier `feature`/`project`.
- ebb740e: Stop copying Agent Fleet product runbooks into target repositories. Keep the workflow guide and Codex conductor contract under the managed `.pi/agent-fleet/` runtime tree, and safely retire unchanged files from their former repository-root locations during setup.

## 2.0.1

### Patch Changes

- 8f36484: Add the headless deterministic workflow runtime, workflow drafting skill and generator, scoped TypeScript authoring gate, executable workflow documentation, and installer/package wiring.
- e007380: Add numbered `just flow cleanup` and `just flow merge` branch maintenance, persisted source/result metadata, safe Worktrunk removal, and accepted-run squash merging back to the originating branch.

## 2.0.0

### Major Changes

- 3492f8d: Remove the manual research lifecycle slash commands `/af-research`, `/af-research-cont`, `/af-research-rm`, `/af-research-clear`, and `/af-agents-cont`. Read-only reconnaissance now enters through the dispatcher's bounded `spawn_research` tool or the automatic specialist `NEEDS_RESEARCH:` pipe; the existing add/drop, kill, and restart controls remain available.
- 1fae5d7: Consolidate Fleet execution controls under Work Mode. Keep `/af-work-mode`, `Alt+M`, and `--work-mode`; remove `/af-posture`, `--posture`, and the deprecated fast/standard/strict mode aliases. Rename the runtime types, state, UI, tests, and documentation while retaining read-only compatibility for legacy persisted posture entries.
- 6793d7e: Remove `/af-persona` and the `persona-gate` override. The hub dispatcher is the generated Fleet prompt using the Work Mode selected through `/af-work-mode`; leftover `persona-gate` keys are ignored and flagged by doctor. `agents/orchestrator.md` remains as the catalog description of that role.

### Patch Changes

- 196b2ec: Extract Agent Hub configuration and full session lifecycle orchestration so index.ts is a bounded composition root while preserving startup and shutdown order.

  Closeout measurements:

  - `wc -l .pi/harnesses/agent-hub/index.ts` → 1,850 lines.
  - Unicode character count (`len(Path(...).read_text())`) → 99,182 characters; plan estimate `/ 4` → 24,795.5 tokens.
  - Phase 6 production modules remain below 600 lines and extracted functions below 200 lines; registration remains 16 tools / 21 commands / 8 flags.

- d3d6cd1: Extract the 21 agent-hub slash command registrars into dedicated command modules while preserving the existing command surface and behavior.
- 196b2ec: Extract Agent Hub fleet dashboard, detail panel, and context-budget projections into bounded UI modules.
- 65dfe30: Extract Agent Hub dispatch orchestration, grid and overlay UI, and execution-history state into explicit typed modules while preserving behavior and the registered surface.
- 196b2ec: Extract Agent Hub pool presentation, shortcuts, completions, and research controls into explicit modules.
- 196b2ec: Extract Agent Hub roster, model substitution, capability, and work-mode policy into typed policy modules.
- 71ce9ef: Extract Agent Hub system-prompt templates and ordered session-start orchestration into explicit typed modules while preserving prompt text, startup behavior, and the registered surface.
- 196b2ec: Extract Agent Hub research creation, retention, streaming, guarded spawn, and completion delivery into a typed research runtime.
- 196b2ec: Extract Agent Hub mutable state, budget, assertion, artifact, and archive APIs behind explicit root-owned context ports.
- 196b2ec: Extract Agent Hub dispatch and research tool execution orchestration behind narrow typed executor ports.
- 27a0b61: Extract all 16 Agent Hub tool registrations into typed registrar modules while preserving the existing tool schemas and behavior.
- 196b2ec: Extract Agent Hub context-pressure, compaction, deferred-input, and ordered turn lifecycle handlers behind explicit ports.
- 74265fa: Add a registration-surface regression fixture and exclude generated version snapshots from code search results before decomposing the agent-hub entry point.
- 5486704: `agent-fleet setup` no longer overwrites an existing `.ai/agent-fleet-overrides.md`.
- 626a7bb: Deduplicate the standalone coms harness and Agent Hub by routing registry, transport, presence, discovery, messaging, and shutdown behavior through one shared coms core.

## 1.0.4

### Patch Changes

- 7730d44: Add Compact/Verbose Fleet Detail logs with immediate event-driven refresh and a two-second recovery ticker. Local specialists, research helpers, and delegate children now expose wrapped assistant output, provider-emitted thinking, tool arguments, complete textual tool results, status, and duration. Per-run JSONL transcripts are owner-only, bounded in live memory, and redact common secret formats before persistence and display.
- 6885455: Make grilling of unspecified design forks mandatory during planning, spec writing, and implementation. Already-stated requirements in chat, prompts, PRDs, and rules are not re-asked; remaining multiple-valid-way, contradiction, and competing-code-pattern choices wait for an explicit decision.

## 1.0.3

### Patch Changes

- 10e9150: Add a two-step Fleet Dashboard model-substitution picker and make session-wide source-to-target mappings apply dynamically to future persona and delegate spawns. Bare `/af-agent-models-substitute` now opens the same picker while the two-argument form remains available.

## 1.0.2

### Patch Changes

- f2007a3: Replace Agent Hub's double-confirmation budget UX with one localized Yes/No `ask_user` confirmation. Accepted turn continuations renew the current turn in-place; accepted task continuations open an audited tranche while preserving task tier, assertions, capability packs, blockers, label, and progress. Exclude human `ask_user` wait time from both turn and task active-time clocks. Remove the redundant `/af-new-task` slash command; genuinely different work still resets through `set_task_tier(new_task: true)`. Add a visible inline `m` model picker over Fleet Detail logs that exposes every model Pi currently reports as available and applies the choice to a local specialist, research helper, or nested delegate's next run without interrupting current work. Normalize legacy and Kitty keyboard sequences so arrows and paging keys navigate the picker consistently.
- c028354: Add the read-only `/af-context` Agent Hub context-budget diagnostic with provider reconciliation and separate fleet context planes.
- e1e8bff: Refresh the root, MCP-extension, and harness runtime lockfiles to patched Pi, HTTP, schema-validation, and YAML transitive dependencies. Add an offline lock-floor regression so vulnerable resolutions cannot silently return.
- e1e8bff: Reduce standing Agent Hub context with automatic, intent-gated capability packs and selected managed-child context manifests. Prevent same-turn overflow with 80%/90% pressure diagnostics, single-flight automatic compaction, and exact-once deferred input replay. Restore persisted named rosters against current configuration while keeping stale orchestrator sessions fail-closed, and document recovery without session-file edits.

## 1.0.1

### Patch Changes

- ae46472: Prevent empty-roster research cards from crashing the Agent Hub, correct task active-time and new-task reset lifecycle accounting, and persist sanitized mode/reset routing diagnostics in Pi session entries.

## 1.0.0

### Major Changes

- 18da838: Replace guided LLM setup with three deterministic lifecycle commands:
  `setup`, `doctor`, and `uninstall`. Desired-state config, strict state-owned
  removal with human-config preservation, legacy alias migration, and
  preservation of overrides/STT config ship together in one major release.

  **Breaking for anyone who relied on the old guided flow.**
  `init` / `install` / `upgrade` / `update` remain compatibility aliases that
  route toward `setup` (or the legacy plan verbs) with deprecation warnings;
  `cleanup-installer` and the guided-workspace-setup skill/prompts are gone.
  Setup no longer accepts raw `--items` / `--profile` selectors — use
  `--preset <default|full>` and `--features <name[,name]|none>` instead.

  What changed:

  - **Desired-state config.** Selection lives in human-owned
    `.ai/agent-fleet.json` (preset + features). CLI flags are ephemeral unless
    `--save-desired` persists them. First-time migration from a state-only
    workspace requires `--migrate` with an explicit preset/features and `--yes`.
  - **Strict state-owned removal.** `uninstall` only removes paths recorded in
    `.ai/agent-fleet-state.json` whose bytes still match what we wrote. Human
    and foreign files are never touched. `--purge-config` is a separate explicit
    gate for `.ai/agent-fleet.json`, `.ai/agent-fleet-overrides.md`, and
    `.ai/stt.json`.
  - **Alias migration.** Deprecated `init`/`update` hand off to `setup`;
    `install`/`upgrade` keep plan-verb compatibility where needed and warn.
  - **Overrides and STT preserved.** Default uninstall and reconcile leave
    project overrides and voice STT config alone unless `--purge-config` is
    consented. Crash recovery uses `.ai/agent-fleet-transaction.json`.
  - **Conflict policy on setup.** Three-way conflicts abort before writes
    (exit `3`) unless resolved with `--on-conflict theirs|ours`. Legacy
    `upgrade` still uses `--accept-theirs` / `--accept-ours`.
  - **Just lifecycle and repaired setup UX.** `just fleet install` was removed;
    use `just fleet deps` for nested runtime dependencies. `just fleet setup`
    resolves the package through npm `@latest`. JSON setup now applies when
    consented with `--yes`, failed file transactions roll back rather than report
    success, and the interactive TUI can authorize a first legacy migration only
    after its exact migration preview and final confirmation.

  See `docs/agent-fleet-setup.md`, `docs/MIGRATION-agent-fleet.md`, and
  `docs/npm-install.md` for the operator-facing lifecycle.

### Minor Changes

- 9e37e72: Remove OpenCode support. OpenCode is no longer a recognized agent for any skill,
  persona, command, or harness. (This change left `claude-code` and `pi` as the
  install targets; a later change in the same release removes `claude-code` too,
  leaving pi as the only one.)

  **Breaking for OpenCode workspaces.** `--agent opencode` is rejected by every
  CLI verb, and the installer no longer knows the `.opencode/` paths, so it can
  neither install into nor clean up an OpenCode workspace. Anyone with an
  existing OpenCode install should delete `.opencode/agent/`,
  `.opencode/skills/`, `.opencode/commands/`, and `.opencode/orchestrate-teams.yaml`
  by hand before upgrading, then run
  `npx @chankov/agent-fleet@latest setup --preset default --features none --yes`
  for pi. Step-by-step: `docs/MIGRATION-agent-fleet.md`.

  What changed:

  - `detect-agent`, `manifest`, `transform-persona`, `bootstrap`, and `doctor`
    drop every `.opencode/` target path and the OpenCode persona transform
    (`mode: subagent` + tool denials).
  - `install-manifest.json` regenerated: 101 items, no `opencode` bindings.
  - `.opencode/` and `docs/opencode-setup.md` deleted from the package; the
    `opencode` keyword removed from `package.json`.
  - `/compound` is gone as an installable command — it only ever shipped as an
    OpenCode command file. Invoke the `compound-learning` skill directly on
    Claude Code; pi keeps `/af-compound` via the `agent-hub` harness.
  - Docs updated across README, AGENTS.md, CLAUDE.md, and `docs/`.

  `.versions/<x.y.z>/` snapshots are left untouched — they are the record of what
  each past release actually shipped, and the version-aware update flow diffs
  against them.

### Patch Changes

- baa2617: Unify `ask_user` ownership across runtime modes. `ask-user-remote` now treats a settings-listed `pi-ask-user` entry as dormant under `--no-extensions`/`-ne` (so default `just fleet` still registers the wrapped tool), defers only when extension discovery can actually load the stock package, and resolves stock `pi-ask-user` from package-native, `.pi/npm`, harness runtime (`npm ci --prefix .pi/harnesses`), then global locations. Align root and harness dependencies on `pi-ask-user@^0.14.0`. `doctor`/`verify` emit a read-only `pi-package-ownership` advisory when package-native Agent Fleet skills/prompts overlap copied `skill:*`/`command:*` items.
- f24bed3: Correct and expand the install/update documentation for the deterministic
  lifecycle.

  Three corrections, each of which was actively misleading:

  - **First install no longer tells you to run `just fleet setup`.** The managed
    justfile region is written _by_ setup, so in a repository without Agent Fleet
    that command fails with `error: no justfile found`. README, `docs/getting-started.md`,
    `docs/npm-install.md`, `docs/MIGRATION-agent-fleet.md`, and the `just fleet help`
    banner now lead the first install with `npx @chankov/agent-fleet@latest setup`
    and present `just fleet setup` as the wrapper available once the workspace has
    a justfile.
  - **`setup` does not preserve local edits.** README, `docs/agent-fleet-setup.md`,
    and the migration guide claimed reconciliation "never eats a local edit". Under
    `setup` a locally modified owned file is refreshed and the edit is overwritten
    (`plan.js` plans it as `refresh … overwrites: true`); only the deprecated
    `upgrade` verb preserves it. The docs now state this plainly, show the plan line
    that predicts it, and point at `.ai/agent-fleet-overrides.md` as the supported
    customization route.
  - **The runtime-dependency step was easy to miss.** The two `npm` companions are
    `consent: exec` and plan as `skip`, so a workspace is not launchable until
    `just fleet deps` (or `setup --allow-exec`) runs. It is now part of the install
    sequence rather than an aside.

  New material: a step-by-step **"Updating an existing install"** section covering
  the update banner, `check-update`, the `--dry-run` preview and how to read each
  action line, applying, and resolving an exit-`3` conflict with `--on-conflict
theirs|ours`; and a per-state table of what reconcile does to every file,
  including the degraded two-way comparison when a `.versions/` baseline is absent.

  `docs/MIGRATION-agent-fleet.md` is rewritten from a lifecycle-only matrix into a
  guide to all four breaking changes in this release — the deterministic lifecycle,
  Claude Code losing install-target status, the OpenCode removal, and the unified
  `just fleet` runtime — each with the commands to migrate an affected workspace.

- 886a3ad: Remove Claude Code as a coding-agent install target. pi is now the only agent the installer writes for; Claude Code stays in the fleet as a coms peer and nothing else.

  **What is gone**

  - `.claude/commands/` (15 slash commands, including `/orchestrate`) and `.claude/orchestrate-teams.yaml`
  - `.claude-plugin/` — Agent Fleet is no longer published as a Claude Code plugin; npm is the only distribution channel
  - `hooks/session-start.sh`, `hooks/simplify-ignore*.sh`, `hooks/SIMPLIFY-IGNORE.md`, `hooks/hooks.json` — all Claude-Code-runtime hooks
  - `agent-fleet transform-persona` and `bin/lib/transform-persona.js`. Personas were only ever translated _for_ Claude Code; `agents/*.md` is already pi's own dialect, so `bin/lib/personas.js` now just enumerates them and the install strategy is a plain `copy-file`
  - The `transform-persona` install strategy, the `references-hooks` manifest group, and the interactive "which coding agent?" prompt

  **What replaces it**

  - `--agent` is still accepted and validated everywhere, but defaults to `pi` and is never asked for. `detectAgent()` has nothing left to detect
  - References move from `.claude/references/` to `.pi/references/` and stop being a standalone menu section: each one is declared a **companion of the skills that cite it**, so installing `code-review-and-quality` brings `security-checklist.md` and `performance-checklist.md` with it, and uninstall refuses to strand a skill without its checklists
  - A new `coms-bridge` manifest group holds the two halves of the Claude Code bridge — `skill:peer-coms` and `hook:coms-stop-hook`, the latter as a companion of the former. The hook still installs to `.claude/hooks/` under the **pi** agent, because the pane reading it is a Claude Code process. Registering it in `.claude/settings.json` remains a manual step, documented in `docs/claude-code-coms-bridge.md`

  **Unchanged**

  The bridge itself: `scripts/coms-claude-bridge.ts`, `scripts/lib/claude-bridge-core.ts`, `skills/peer-coms/`, the `_claude-peer` justfile recipe, `runner: claude-code` peers in `.pi/agents/peers.yaml`, and the `dispatch-policy.yaml` routing that lets a bridged pane serve an agent-hub team member's dispatch. Cross-model review through a standing Claude session works exactly as before.

  **Upgrading.** A workspace previously installed for `claude-code` is not migrated automatically — its `.claude/` artifacts are no longer in the catalogue, so `verify` will not claim them and `uninstall` will not remove them. Reinstall for pi with `npx @chankov/agent-fleet@latest setup --preset default --features none --yes` followed by `just fleet deps`, then delete the leftover `.claude/` skills, commands, agents, and references by hand — keeping `.claude/hooks/` if you use the coms bridge. Step-by-step: `docs/MIGRATION-agent-fleet.md`.

- 1e9c829: Unify Pi Fleet startup behind one guarded Agent Hub runtime. Bare `just fleet` now loads Fleet Core plus Agent Hub in operator posture, preserving direct coding tools and starting with an empty native roster. Use `--posture`, `--agents`, `--herdr`, `--peers`, `--project`, and `--no-coms` to select execution posture, native specialists, workspace topology, project scope, and communication capabilities independently.

  Add live `/af-posture` switching, on-demand native roster growth, deterministic `dispatch_agent` routing through `backend: auto|native|coms`, and same-project dynamic Pi or Claude Code peer spawning through Herdr. `just fleet hub`, `just fleet team <preset>`, team `--no-hub`, and `--solo` remain accepted for one migration release and print their canonical replacements.

## 0.0.11

### Patch Changes

- e0d684c: Document the terminal-specific macOS requirement for Pi Alt shortcuts: terminals must send Option as Meta, and Zed users should enable `terminal.option_as_meta`. This preserves the existing cross-platform shortcuts and avoids presenting a Zed configuration fix as an OS-wide keybinding change.
- 517e4c5: Keep the default macOS monitor Unix socket below the platform path limit, and disable monitoring safely when an explicit runtime root would overflow it.

## 0.0.10

### Patch Changes

- c7a821c: Make `install` and `upgrade` real: the apply engine (Phase 4 of `plans/deterministic-installer.md`, completing Phase 5).

  A brand-new repository can now be set up with one command and no coding agent in the loop:

  ```
  npx @chankov/agent-fleet@latest install --agent pi --profile recommended --yes
  ```

  - **`agent-fleet install`** applies a plan: copies, symlinks (`--method symlink`), generates personas through the tested transformer, rewrites the `justfile` managed region, and merges only agent-fleet's own keys into `.claude/settings.json`. Run without a selection in a terminal it asks which profile; piped, it requires the flags rather than guessing. `--yes` skips the single confirmation; `--allow-exec` admits the items that run a command, which are ordered after all file work so they see the finished tree.
  - **`agent-fleet upgrade`** applies the three-way merge: clean upgrades land, local edits are preserved, and a file changed both locally and upstream is written beside yours as `<file>.new` while your copy is left untouched (exit `3`).
  - **State and record.** Every pass writes `.ai/agent-fleet-state.json` — per-file hashes, ownership, method, version — and renders `.ai/agent-fleet-setup.md` from it, so the human record can no longer disagree with the machine one. The state file is written even when a pass fails partway, so a workspace never holds files it has no record of.
  - **Safety is enforced, not documented.** Nothing is written outside the workspace, nothing is deleted that the state file does not record as ours, and nothing you have edited is deleted at all — a removal reports what it kept and why.

  `verify` now compares the two shared-file forms for real (a managed region by its sentinel-bounded block, a JSON merge by its declared key paths) instead of reporting them as unchecked, so your own `justfile` recipes and settings keys never read as drift. Installing twice is a no-op, asserted in tests.

  Unchanged: `init`, `doctor`, `update`, `cleanup-installer`, and the guided setup skill.

- c7a821c: Add the deterministic installer's planner and the upgrade three-way merge (Phases 3 and 5 of `plans/deterministic-installer.md`).

  - **`agent-fleet install --profile <name> --dry-run`** — resolves a selection (profiles ∪ explicit item ids, closed over `requires` and `companions`) against the workspace and prints the exact action list: what would be created, refreshed, repaired, kept, or skipped, in an order where every requirement precedes the item that needs it. A selection never removes anything; a narrower profile keeps what is already installed.
  - **`agent-fleet upgrade --dry-run`** — plans an upgrade of what the workspace already has, using the `.versions/<recorded>` snapshot as the merge base. An untouched file that moved upstream is refreshed; a locally modified file whose source did not move is preserved; a file changed in both places is reported as a conflict and never resolved by guessing. `--accept-theirs` / `--accept-ours` resolve conflicts non-interactively, and an artifact retired upstream is proposed for removal by name.
  - **Consent classes are enforced at plan time.** `exec` items are skipped unless `--allow-exec` is passed, and `external` / `operator` items are reported as steps the engine will never perform.
  - Exit codes: `0` clean, `1` could not plan, `3` conflicts needing a decision.

  `plan()` reads the filesystem and writes nothing; `verify` and both new verbs now share one workspace evaluation (`evaluateWorkspace`), so they cannot disagree about a file's state. Golden plans for a fresh `pi` / `claude-code` / `opencode` workspace are committed, so a change to the recommended set shows up as a reviewed diff.

  Applying a plan lands with the apply engine in Phase 4; until then both verbs require `--dry-run` and refuse to run without it. `init`, `doctor`, `update`, `verify`, and the guided setup skill are unchanged.

- c7a821c: `doctor` repairs through the install engine, and `uninstall` lands (Phase 6 of `plans/deterministic-installer.md`).

  - **`agent-fleet doctor [--fix]`** now has two halves in one report. Recorded items that are missing, dangling, or linked outside the source root are rebuilt through the _same_ `apply()` path `install` writes with — a repaired file is byte-identical to a freshly installed one. The old scan stays for what the install record cannot own: broken links in a pre-engine workspace, and stale persona names in `.pi/agents/*.yaml`. Overrides problems and malformed `peers.yaml` entries remain advisory. Exit `2` when anything repairable is left, `--json` for the machine report, `--dry-run` to look without being asked anything.
  - **`agent-fleet uninstall --items <id,…> | --all`** removes what the state file records, and only that. A recorded file whose bytes no longer match what we wrote is kept and listed as skipped. A companion travels with its parent unless another installed item still needs it, and an item another installed item pins is refused by name — so removing one pi extension cannot delete the `package.json` five others run from, and removing `damage-control-continue` while `agent-hub` is installed is refused rather than silently leaving the hub without its safety harness. Removing the last pi harness strips the `agent-fleet:harnesses` region from the `justfile` and leaves the rest of the file alone.
  - **Hermes and Codex are real profiles.** `install --profile hermes-plugins --dry-run` (and `codex-bridge`) prints the exact command list for each artifact and touches nothing. Their targets are a Hermes profile and a user systemd unit — outside the workspace, the one place the engine writes — so they stay `operator`-consent by design. Every operator item now declares its steps in the manifest, and the manifest build fails if one does not.

  Two fixes to the write path, both cases where a filesystem call silently did nothing:

  - A **dangling symlink was never replaced** — `rmSync(path, { force: true })` stats through the link, saw ENOENT, and returned as if the path were already gone, so the replacing `symlinkSync` failed `EEXIST`. Repairing a broken link is exactly the case that hit this.
  - **Emptied directories were left behind** on removal — the non-recursive `rmSync` throws `EISDIR` on any directory, so the prune walk aborted on its first step.

- c7a821c: `guided-workspace-setup` becomes a front-end over the installer instead of the installer (Phase 7 of `plans/deterministic-installer.md`).

  The skill is 544 lines shorter than it was — 220 down from 544 — because everything it used to describe now runs as code. Gone: the per-agent path table, the item-state table, the merge rules, the removal-ownership rules, the harness companion closure, and the `af-` migration procedure. What remains is what a program cannot do: ask which artifacts a project wants, draft `.ai/agent-fleet-overrides.md` from a scan of the workspace, and run the `pi-voice-stt` provider Q&A.

  - **One command builds the menu.** `verify --json` now carries `groups` (agent-filtered), `profiles`, and per-item `subcategory`, `title`, `summary`, `recommended`, `owned`, and `state` — so the selection screen comes from a single call, and no front-end recomputes an item's state by eye.
  - **The five setup/doctor slash commands were rewritten the same way.** They had each accumulated their own copy of the same rules.

  Three rules that had only ever existed as prose are now encoded, and tested as behaviour:

  - **Fleet Core** — the set `just fleet` loads into every session — is `requires` plus `pinnedBy` in the manifest. Installing any pi harness pulls the whole closure; uninstalling a member while a harness is installed is refused. A test parses `fleet_core_extensions` out of the `justfile` and fails if the manifest disagrees.
  - **The `af-` prompt migration.** A workspace set up before the namespace still has `.pi/prompts/spec.md`, and pi keeps offering `/spec` from it. Commands now declare the unprefixed path they replaced; installing retires it under the ownership rule (a same-named prompt you wrote yourself is kept), and `verify` reports a surviving one as an advisory finding.
  - **Stripping the `justfile` region.** Removing the last pi harness used to leave the managed block behind, so `just --list` kept advertising recipes for deleted harness directories.

  Docs updated: `docs/npm-install.md` (the `doctor`, `uninstall`, and consent-class sections; CI usage is now the no-LLM install), and `docs/agent-fleet-setup.md` (the state file and the three-way merge, replacing the prose status table).

- c7a821c: Add the deterministic installer's catalogue and read-only inspection pass (Phases 0–2 of `plans/deterministic-installer.md`).

  - **`install-manifest.json`** — a generated catalogue of every installable artifact: source candidates, per-agent target and strategy, group, recommendation, consent class, and companion wiring. Built from the repository tree by `node bin/build-manifest.js`; `--check` fails when the committed copy is stale, so an artifact landing without a menu row is a test failure rather than a silent omission. Only judgement (grouping, recommendations, consent, companions) is hand-edited, in `manifest-meta.json`.
  - **`agent-fleet verify`** — a read-only report of a workspace against the manifest: what the new `.ai/agent-fleet-state.json` records, what is on disk, and what the current package ships, including the three-way comparison against the `.versions/<recorded>` snapshot. Writes nothing. Supports `--agent`, `--workspace`, `--json`, `--no-doctor`, and exits `0`/`1`/`2`. The existing doctor findings are folded into the same report; findings are split into `problem` and `advisory`, and only problems affect the exit code.

  No existing behaviour changes: `init`, `doctor`, `update`, and the guided setup skill are untouched.

- 63cb0eb: Rewrite the setup docs around the deterministic CLI installer.

  `README.md`, `docs/getting-started.md`, `docs/pi-setup.md`, `docs/opencode-setup.md`, and `docs/pi-extensions.md` still described the pre-engine world: `ln -s` chains into `.agents/skills/` and `~/.config/opencode/`, "symlink mode in `/setup-agent-fleet`", and `git pull` as the update mechanism. All of that is replaced by the verbs that actually do the work.

  - **The no-agent path is documented first.** `install --agent <a> --profile <p> --yes` needs no coding agent and no model; `init` is presented as the conversational front-end over the same engine, not as the only way in. Profiles, `--items`, `--dry-run`, `--json`, and the exit codes are named where a reader would look for them.
  - **Every symlink recipe is gone from the install paths.** Artifacts install as copies; freshness comes from `agent-fleet upgrade` and its three-way merge, not from editing a link target. `--method symlink` appears only where it is still true — inside an agent-fleet checkout.
  - **pi setup is restructured into three paths** (CLI installer, pi package, clone for contributors) with a table of where each artifact kind lands. The clone path now installs _from_ the checkout (`node /path/to/agent-fleet/bin/cli.js install --workspace <project>`) instead of linking into it.
  - **`--allow-exec` is explained where it bites**: the `npm ci` steps for `.pi/extensions/` and `.pi/harnesses/` are a separate consent class, printed and skipped without the flag.
  - **OpenCode gains a project-scoped install section**; the manual `~/.config/opencode/` symlink recipe is kept but labelled as the advanced machine-wide alternative the CLI deliberately does not cover.
  - Extension READMEs (`btw`, `compact-and-continue`, `agent-fleet-update-check`, `chrome-devtools-mcp`, `mcp-bridge`) and the `browser-testing-with-devtools` skill now give the `--items` command instead of an `ln -s`. `chrome-devtools-mcp` documents that `pi-extension:mcp-bridge` must be selected alongside it — it is not pulled in as a companion.

  Every command added to the docs was verified against the CLI by dry-run.

- 8c64b6b: Make the agent-hub's cost guardrails bind on a TASK rather than on a message, and stop the four escalation paths that turned a one-line change into a two-day run.

  The failure this comes from: a request to add two missing Key Vault permissions produced a 493-line PRD, a 1216-line plan with hash-pinned manifests and a fixture suite, and 47 hours in one workspace — while the same change, made in a narrow workspace with two agents, took 13 minutes. Every existing guardrail was in place and none of them bound, because all of them were scoped to a user message.

  - **Task-scoped budget** (`run-budget.js`) — a second envelope, `3×` the turn envelope, whose counters are **not** reset by a user message. Exhausting it is a hard stop; only `/af-new-task [label]` (or `set_task_tier` with `new_task: true`) opens a new window. Turn budgets refilled on every steering message, so a steered run could never hit one. The task clock charges **active** time only (turns that ran, minus `ask_user` waits): billing human idle would false-stop a normal steered session, and a false stop teaches people to reset the window reflexively. The auto-research pipe stays exempt from the turn budget but **is** charged against the task envelope — at 2 rounds × 4 questions per dispatch it would otherwise smuggle up to 144 research runs past the outer bound.
  - **Ratcheted, task-scoped tier** — the task tier now survives the user's next message and moves one way cheaply: lowering is free, raising requires a `reason` naming what the ask turned out to contain. Previously the tier reset to null on every message and the next dispatch re-assumed `feature`, so a two-word correction bought six fresh dispatches. A skipped triage now assumes **`small`**, not `feature`: the tier latches for the whole task, and a never-declared tier is precisely the case where proportionality was not being considered — assuming `feature` there granted the whole apparatus for forgetting a tool call. An assumed tier is not a ratchet baseline, so the dispatcher's own first `set_task_tier` still needs no reason.
  - **Tier persona gate** — at `trivial`/`small`, `dispatch_agent`/`spawn_research` refuse `planner`, `plan-reviewer`, `architect`, `security-auditor` and `deep-researcher`. Each opens a document/finding loop whose output must then be executed and re-reviewed. The refusal costs no budget slot and names the escape hatch (raise the tier, with a reason).
  - **Review round cap** — review dispatches per task are capped by tier (trivial/small 1, feature 2, project uncapped); the next one is refused without spending a budget slot. This is where the review ratchet is cut, because closing it needs a second round.
  - **Review finding budget** — review personas are dispatched with a blocking-finding cap tied to the tier (trivial 1, small 2, feature 5, project uncapped), plus the rule that a blocking finding may only enforce an invariant the task, plan, or project rules already state. The hub **counts** the returned findings (`review-findings.js`) and appends a visible over-budget notice, but deliberately never reclassifies one: no rule the hub can evaluate separates "invents a manifest nobody asked for" from "this logs a connection string", and silently demoting the second by position would move a real security finding into the section nobody acts on.
  - **Docs lane** (`docs-lane.js`) — a dispatch whose whole `scope` is documentation refuses review personas (overridable per dispatch with `review_reason`) and tells the dispatcher not to open a review gate. An absent scope is never the lighter lane.
  - **External-blocker stop** (`external-blocker.js`) — specialists emit `EXTERNAL_BLOCKED: <what is missing, who owns it>` when they need something outside the fleet's reach; the hub refuses the next dispatch with an owner-escalation packet until the human is addressed. This replaces the observed alternative: substituting internal work — scripts, manifests, fixtures, diagnostic packets — for a missing external fact for hours, with the assertion still ending UNPROVEN.
  - **Immutable per-run artifact namespaces** (`run-namespace.js`) — session start now archives the previous session's artifacts into `.pi/agent-sessions/runs/<runId>/` with a read-only `meta.json` and an appended `runs/index.json`, instead of deleting them. Retention is the new `run-history-keep:` overrides key (default 10, `off` keeps everything). The old wipe plus per-session `builder-runN.md` naming is what made a post-mortem record eleven specialist returns and two reviews as NOT RECOVERABLE.

  Supporting changes: `orchestrator`, `plan-reviewer` and `code-reviewer` personas carry the matching proportionality rules, and `spec-driven-development` and `planning-and-task-breakdown` gain a proportionality gate so the personas do not fight the code gates.

- c7a821c: Symlink installs are retired for ordinary workspaces — artifacts install as copies.

  `--method symlink` is now accepted only when the target workspace **is** an agent-fleet checkout (its `package.json` names `@chankov/agent-fleet`) — the one place where editing an installed artifact is _meant_ to edit the source. Everywhere else a symlink install is a trap: the link target can never move again, an npx cache clean breaks every link at once, a `git pull` in the source silently rewrites artifacts the workspace never agreed to change, and Windows needs Developer Mode. A copy plus `agent-fleet upgrade` gives the same freshness with a real three-way merge behind it.

  - `--method` is gone from the help text of `init`, `install`, `upgrade`, and `update`. An explicit `--method symlink` outside a checkout is **refused** with an explanation, not silently downgraded — a flag you typed deserves an answer.
  - **Existing symlink installs migrate automatically.** `verify` reports the workspace with a new advisory `symlink-retired` finding, and the next `install` or `upgrade` re-materialises every linked item as a real file and flips the recorded method to `copy`. Local edits are still preserved by `upgrade`'s merge; nothing is lost in the conversion.
  - `guided-workspace-setup` and the three setup slash commands no longer ask copy-vs-symlink at all. There is no question left to ask.

  Inside an agent-fleet checkout nothing changes: `--method symlink` still works, and that is the case the mode now exists for.

## 0.0.9

### Patch Changes

- 5a3fa84: `just fleet peer <name>` now launches the peer in a Herdr pane of its own, and can launch any kind of peer — including Claude Code.

  **Behavior change:** `just fleet peer <name>` used to turn the _calling terminal_ into a pi peer. It now opens a pane instead. Pass `--here` for the old behavior; the command it runs there is byte-identical to before.

  Launching a Claude Code peer previously meant declaring it in `.pi/agents/peers.yaml` and running `just fleet team <preset>`, which builds a whole workspace. There was no way to say "give me one more agent, next to what I already have".

  - The **name decides the shape**: a name declared in `peers.yaml` keeps its `runner`/`model`/`extensions`/`env_file`; a name matching `agents/<name>.md` becomes that guarded persona peer; anything else is the identity-only Fleet Core peer this command always launched. `--runner claude-code` needs no manifest entry at all. Note the second rule also changes meaning for existing invocations — `just fleet peer architect` is now the architect persona peer, because `agents/architect.md` exists. `--no-persona` forces the plain shape back.
  - **Placement**: inside a Herdr pane it splits _that_ pane (`--direction right|down`); outside Herdr it creates a single-pane workspace labelled `<worktree-tag>-peer-<name>`, refusing to clobber an existing one; `--here` runs it in the calling terminal.
  - New flags: `--runner pi|claude-code`, `--persona`, `--no-persona`, `--model`, `--extensions`, `--direction`, `--here`, `--dry-run`. `--browser` now also works on a persona peer, where it adds `chrome-devtools-mcp`. Raw pi arguments move behind a `--` separator (`just fleet peer architect --here -- --session …`).
  - **Nothing is silently dropped**: a flag that cannot apply to the resolved peer shape is an error, not a no-op — `--all-extensions` on a persona peer, `--persona` on a Claude Code peer, a mistyped flag, or a pi flag that forgot its `--`.
  - A pane launch waits (bounded) for the peer to register in the coms pool and exits non-zero with the pane's last output when it never does — the same "failed, not slow" policy `herdr_spawn_peer` uses.
  - `--dry-run` prints the resolved plan and placement without touching Herdr, and never reads `env_file` values.

  Pure logic lives in `scripts/lib/peer-launch.ts` under `node --test`; the Herdr wiring is `scripts/peer-launch.ts`, reusing the existing command builder (`peerCommand`) and pane-launch helper so hub spawns, team spawns, and CLI launches stay one behavior.

  `spawned-peers.js` (pane launch + readiness policy) moves from `.pi/harnesses/agent-hub/` to the shared `.pi/harnesses/lib/`, because the fleet scripts are installed into target projects that may not have selected the `agent-hub` harness. Both new scripts are added to `companion-manifest.json` so guided setup installs and refreshes them with the rest of the runtime closure.

- f62cfe0: Fix `herdr_spawn_peer`: it opened panes without ever launching the peer.

  herdr's `pane.split` takes no `command` — a split always opens a plain shell — and the server silently ignores unknown params. agent-hub passed `command: argv` to it, so every hub-spawned "peer" was an empty shell pane with the right label, the tool reported success, and the readiness wait then timed out on a peer that had never started. `just fleet team` was unaffected because it launches through `layout.apply`, whose pane nodes do carry an argv.

  - The spawn now splits, waits for the new pane's shell prompt, and types the command line (text and Enter sent separately — bash bracketed paste swallows a newline inside sent text).
  - Spawned peers join **this session's coms project pool** instead of always `default`, which had put them in a pool the hub cannot see.
  - A name declared in `.pi/agents/peers.yaml` keeps its declared `runner:`, `extensions:`, and `env_file:`, so spawning `code-reviewer` produces the peer the fleet defines rather than a plain pi persona.
  - Hub spawns honor the stale-OAuth spawn stagger that team launches already used, so back-to-back spawns cannot lose the credential lock race.
  - `peer_ready: false` now returns the pane's last output and states that the peer failed to start; the orchestrator persona and hub guidance say not to send to it or spawn around it.
  - `paneSplit` no longer advertises a `command` param, and the client test pins `pane.split` to its real wire shape.

- c7f42e0: The version shown by every `just fleet` harness now reads `agent fleet v<version>` instead of a bare `v<version>`, so a pi session started outside this project says whose version it is — and `agent fleet` is a clickable OSC 8 terminal hyperlink to the project homepage.

  The shared status entry registered by `agent-hub`, `coms`, and `damage-control-continue` and the agent-hub footer (`agent fleet v0.0.7 · <model><thinking> · <team>`) both take the label from one `formatVersionLabel()` helper in each harness's local `version.ts`, so the two surfaces cannot drift.

  The link is terminal-level, not a TUI control: pi has no mouse tracking, so a click hands the URL to the OS opener rather than opening an in-process overlay. Terminals without OSC 8 support render the label as plain text, and pi's `visibleWidth`/`truncateToWidth` strip OSC sequences, so the link costs no footer columns. Set `AGENT_FLEET_NO_LINKS=1` for a plain label on multiplexers that mangle unknown OSC sequences (GNU screen, tmux before 3.4).

## 0.0.8

### Patch Changes

- d04411a: Include `scripts/lib/monitor-env.ts` in the guided workspace setup companion manifest so copy and symlink installs can load the unified `just fleet` entrypoint.

## 0.0.7

### Patch Changes

- 9a5091c: Fallback failed or aborted agent-hub model overrides, including local-model memory-limit failures, to the persona's original model before any text or tool work begins.
- 72ff5e1: Fix `started_at` on bridged Claude Code peers, which reported an uptime of at most 30 seconds.

  `scripts/coms-claude-bridge.ts` rebuilt its entire registry record on every 30s keepalive, and the builder set `started_at: nowIso()` — so the field never held the start of anything and the Hermes fleet panel showed every bridged Claude pane as freshly started, forever. This is the third copy of the bug that Phase 1 of the fleet-observability work fixed for the two pi harnesses; the bridge now reuses that same `buildLiveRegistryEntry()` instead of keeping its own. Registration captures `started_at` once; the keepalive carries it forward and moves `heartbeat_at`.

- 72ff5e1: Show what a fleet agent is actually doing, not merely that it is doing something.

  The Hermes panel could say `working`. True, and useless — it is the same word for an agent compiling, an agent stuck in a retry loop, and an agent that has been reading the same file for four minutes. `hermes/plugins/agent-fleet-herdr/dashboard/activity.py` reads the agent's own transcript and turns it into a timeline, so a selected row now reads `working · 3m12s · bash git rev-list…` with the steps that led there underneath. It needs nothing from the hub, herdr or a lease: the transcript is written whether or not anybody is watching, which makes this the only part of the panel that also works for a `detached` session no pane hosts.

  **The slug narrows, `boot` decides.** A cwd routinely holds a dozen transcripts — every resumed session, every restart — and a pi pane and a Claude Code pane can share one exactly. The match is `coms-log/boot.session_id == registry.session_id`, and a candidate whose boot names a different session is skipped rather than used as a fallback. Picking the wrong transcript is not "no data"; it is confident fiction about what another agent is doing.

  **Bridged Claude Code peers get a tail too, through a link that had to be created.** `coms-claude-bridge.ts` mints its own coms session id and Claude Code has never heard of it, so no shared identifier existed anywhere on disk. `hooks/coms-stop-hook.mjs` now records `transcript_path` alongside the turn text it already writes — an additive key the bridge ignores — and the reader follows registry → herdr pane → hook record → `~/.claude/projects/*.jsonl`, handling the second dialect (`tool_use`/`input`, PascalCase names, `stop_reason`) behind the same projection. A peer whose hook has never fired says so instead of guessing, and because the chain runs through the pane, a _detached_ Claude Code peer cannot be matched at all — the opposite of the pi case, and stated rather than papered over.

  **Projection, not forwarding.** A transcript holds everything the agent has ever read. `thinking` blocks, `toolResult` output and `user` turns never travel; a tool's arguments pass a per-tool allowlist (`bash` yields its command, `read` a path, `dispatch_agent` the target), a tool nobody listed yields its name and nothing else, and an argument that is a dict where a string was expected renders as nothing rather than being `str()`d into the payload. The two dialects keep separate maps so `Read` cannot inherit `read`'s fields.

  `GET …/sessions/{project}/{name}/activity?after=<seq>` is cursor-based on a **byte offset into the transcript** — monotone within a file, no state on either side — with reads capped at 256 KB, parses cached on `(path, size, mtime)`, and both ends of the tail cut so a record we split and a record still being appended are never parsed. It returns **no errors**: no transcript, no registry entry, an unreadable file are all a 200 with `available: false` and a reason, because a session with nothing on disk to read is ordinary and a red box every three seconds is not. The herdr lookup a bridged peer needs runs only for `model: "claude-code"`, so a pi peer never pays for it.

  In the pane it is the modal rather than the row — opening a session is the request for detail, and a transcript read per row per 3 seconds would turn a status panel into a disk load. The description line degrades a piece at a time: an unreadable timestamp drops the age and keeps the action, and no transcript at all leaves the verdict standing alone with the reason underneath.

- 72ff5e1: Push fleet events to the herdr pane over a WebSocket instead of waiting for the next poll, without giving up the poll.

  `WS /api/plugins/agent-fleet-herdr/events/stream?after=<seq>` serves the same ring buffer `GET /events` already serves — same events, same sequence numbers, same cursor — as a first frame carrying the backlog past `after`, then one frame per batch as it happens, and an empty `keepalive` frame every 20s of silence. This is the plan's Phase 5, and it lands last on purpose: latency was only worth spending on once Phases 1–4 had made something worth pushing.

  **The poll is the contract; the socket is the accelerator.** `ctx.socket` is a documented no-op on OAuth remotes and gives its caller no close event, so the pane never stops polling — it steps `/events` down from every 5s to every 30s while frames are arriving and back up the moment they stop (`shouldPollEvents`). Nothing has to detect a broken socket, because nothing was ever switched off, and the 30s floor is also what recovers a batch the stream dropped. Both feeds run through one handler and one cursor in the renderer, which is what makes them interchangeable rather than additive: `presentEvents(payload, primed, after)` filters by `seq`, so the same event delivered by both is a wasted frame instead of a duplicate toast, and a frame that overtakes another cannot rewind the cursor.

  **The route has to authenticate itself, which was not obvious.** Every gateway middleware — the auth gate _and_ the one that 404s a plugin missing from `plugins.enabled` — is registered for the `http` scope, so a WebSocket upgrade reaches a plugin router with nothing checked at all. `_socket_gate()` re-runs the gateway's own `_ws_request_is_allowed` / `_ws_auth_ok`, looked up in `sys.modules` rather than re-imported, plus the enabled check. **Unresolvable means refused**: a Hermes that renames those functions gets no stream and a pane that keeps polling, because the alternative is an upgrade quietly converting this into an unauthenticated event feed.

  **`EventStream` subscribes before it reads the backlog.** The other order has a hole in it — an event landing between the two would be in neither — and this order can only produce a duplicate, which the cursor filter drops. Its per-socket queue is bounded at 64 batches and drops rather than growing without bound; the batch arrives late via the poll instead of never, which is the second reason the poll stays. `Watcher.subscribe()` fans batches out to live listeners on whatever thread observed the snapshot, under the same rule as the outbound sinks: a listener that raises costs a line on stderr and never stops the watcher.

  `/capabilities` gains `events_stream: true` — not a source, a version marker: backend routes mount at app construction, so the presence of that key is the honest answer to "has Hermes restarted since the plugin changed".

  The optional half of the phase — replacing the `herdr agent list` subprocess with a JSON-lines socket client — is dropped on measurement rather than taste: seven runs of that command take 3.1–4.6ms, which at a 3s interval is not something a human can perceive, and the alternative is a second implementation of herdr's protocol in Python.

- 72ff5e1: Revive the agent-fleet-monitor and fold its task tree into the herdr pane, so a hub's subagents can be watched and stopped from one panel.

  The monitor was fully wired into `agent-hub` — twelve call sites publishing every child run, its output and its exit — and had never once started, because `monitorLifecycleConfig()` returns `null` without `AGENT_FLEET_PROFILE_ID` and `AGENT_FLEET_MONITOR_RUNTIME_DIR`, and the only thing that ever set them was a manual `export` copied out of a README. Roughly 95 KB of source behind 40 test files was dead in practice. This is the "revive" exit of the plan's Phase 4 decision, taken because the activity tail cannot do the two things the monitor can: show a subagent's raw stdout, and **cancel** it.

  **The launchers now decide.** `scripts/lib/monitor-env.ts` resolves both variables — the `dev` profile by default, `$XDG_RUNTIME_DIR/agent-fleet-monitor` created mode 0700 — and `scripts/fleet.ts` merges them into every `just fleet` mode. `scripts/team-up.ts` passes them as **pane env** instead, because the hub pane is spawned by a herdr daemon that inherits nothing from the launcher, and a `just fleet team` hub is the one most likely to want a task tree. An operator's own export always wins, `AGENT_FLEET_MONITOR=0` opts out, and a runtime directory that cannot be made 0700 leaves the hub unmonitored rather than handing the Python reader a path it will refuse.

  **One pane, not two.** `hermes/plugins/agent-fleet-herdr/dashboard/tasks.py` serves `GET …/sessions/{project}/{name}/tasks`, and the selected row's modal grows a subagent tree with each live child's stdout under it and a Cancel beside it. The description line gains the count, because a hub whose own transcript is idle while three specialists work is exactly the case the panel used to render as "nothing is happening". The monitor's separate Desktop panel is left uninstalled — folding the tree in is what makes it unnecessary.

  **The join is `hubPaneId`, an identifier that already existed on both sides.** A monitor child records `env.HERDR_PANE_ID` of the hub that spawned it; the panel already takes a herdr pane snapshot per poll. One id, written by one process, read by both — no cwd guessing and no "newest hub wins". The consequence is stated rather than hidden: correlation runs through the pane, so a `detached` hub shows no tasks, the same limit bridged Claude Code peers have on the activity tail.

  **Cancel re-derives ownership before it trusts an id.** The renderer names a task it read from `…/tasks`, but a renderer is not a trusted source: the id is looked up again in a fresh snapshot scoped to that agent's pane, and the hub the cancel is addressed to comes from that snapshot, never from the request. Without it the route would stop any task in any hub on the machine for anyone who could guess an id. `tasks.py` reuses the monitor plugin's own `adapter.py` — 0700 root, 0600 discovery and token files, a recomputed socket hash, lease expiry — rather than keeping a second copy of security-critical discovery code.

  Task fields pass an explicit allowlist (`ownerSessionId`, `ownerLeaseExpiresAt`, `checkoutId`, `workspaceId` and `hubPaneId` all stop at the backend), output is a bounded 2 KB tail per task with at most 8 socket reads per request, and — as everywhere else in this panel — no monitor, no pane, an unreachable socket and a hub that has spawned nothing are four different sentences and zero errors.

  Two tests that had been silently stranded by earlier refactors are fixed and wired into `npm test`: `monitor-publisher.test.ts` omitted `parentGeneration`, so the parent lookup failed and the assertion covering this very pane correlation had been red on a clean checkout; and `review-live-wiring.red.test.py` was asserting a bounded cancel response against the two-line re-export shim left behind when the socket server moved, proving only that the shim was short.

- 72ff5e1: Replace the Hermes fleet pane's ask box with a per-session modal, and make the panel read-only for now.

  Selecting a row used to fill in a composer at the bottom of the pane: an input, a Send button, and — squeezed into the header line next to it — the only other thing you could do, `Focus pane`. Sending is withdrawn for the moment, so what is left needed somewhere better than the bottom of a 300px column.

  A selected row now opens a modal. It carries what the row has to truncate — purpose, model, directory, context use, queue depth, uptime, heartbeat age, and which herdr pane hosts it — and below that the actions available on that agent, which for now is exactly `Focus pane`. An action that is currently impossible stays visible and disabled with the reason beside it, because "why can't I focus this one" is the question the panel exists to answer: a `detached` row is a live session that no pane hosts, which is a different statement from an agent that cannot be reached. A session that dies while its modal is open reads `gone` rather than emptying out, since the selection is re-found in each payload rather than remembered.

  `presentComposer()` is gone, replaced by `presentSessionMenu()` returning a list of actions — adding one is an entry in that list and a door in the renderer, not a new component. `POST /sessions/{project}/{name}/prompt` and the dispatch transcript behind it are untouched and still work; nothing in the pane calls them.

- 72ff5e1: Make a running fleet legible in the Hermes panel, and stop `started_at` from lying.

  Both harnesses rebuilt their coms registry entry on every 30-second heartbeat with `started_at: nowIso()`, so the field never held the start of anything — a session running for two hours reported an age of a few seconds, and anything trying to show uptime was showing noise. The entry is now built by `buildLiveRegistryEntry()` in `.pi/harnesses/lib/coms-registry-entry.ts`, shared by the standalone coms harness and the copy embedded in agent-hub: registration sets `started_at`, the heartbeat carries it forward and moves `heartbeat_at` instead.

  The `agent-fleet-herdr` panel forwards what it already had and derives what the renderer cannot. Rows now carry `uptime_s`, `heartbeat_age_s` and `stale` (the same 90s freshness rule the registry reader applies), plus `heartbeat_at` and the pane's `workspace_id`; the payload carries `herdr_panes`, the total pane count from herdr. All time arithmetic happens in the backend, which knows when the snapshot was collected — a `null` timestamp renders as nothing rather than `0s`.

  That pane count is what finally explains `detached`: "herdr reports no panes at all" and "none of 7 herdr panes reports it" are different problems that used to be the same word. A stopped heartbeat outranks both, because it is a statement about the process rather than about our view of it. Rows also show context use, a non-empty queue and uptime, and a pending dispatch counts up on its own second-by-second instead of looking identical from the moment it is sent to the moment it answers.

  New: `POST /sessions/{project}/{name}/focus` brings the workspace hosting a peer to the front. It takes `(project, name)` like the prompt endpoint, resolves the workspace server-side from a herdr answer taken now, and validates the id before it reaches argv. A `detached` peer answers 422 — it is still perfectly askable, since coms reaches its own socket, but there is no pane to bring forward.

- 72ff5e1: Make the fleet report its own transitions instead of being watched.

  The Hermes panel could tell you _that_ a session existed and, eventually, _that_ a prompt was answered. Anything in between you had to catch by looking. `hermes/plugins/agent-fleet-herdr/dashboard/watch.py` turns consecutive `/sessions` payloads into events — `needs_answer`, `unblocked`, `finished`, `vanished`, `stale`, `dispatch_answered`, `dispatch_failed` — and hands them to two sinks: a ring buffer the pane drains into toasts, and, only when a config file says so, `hermes send`.

  It is three layers on purpose. `diff_snapshots(prev, next)` is pure: no I/O, no clock of its own — time comes from the payload's `collected_at` — so every rule is testable from two hand-written fixtures. `Watcher` is the memory around it: a question must persist 20 seconds before it interrupts anyone, an identical event collapses for a minute, and past twelve events in a rolling minute a single `throttled` line says how many were dropped. Only `collect_snapshot` and the runner touch anything.

  Two rules earn their weight. A herdr outage is not fleet news: when herdr stops answering every row degrades to `unknown`, so that snapshot is discarded whole and the previous one kept — the fleet is not reported as having changed once going blind and once coming back, and whatever really happened is reported on recovery, against evidence. And a question answered inside the debounce suppresses _both_ its `needs_answer` and the `unblocked` that would have followed; announcing the end of something nobody was told about is exactly the noise this layer exists to remove.

  `GET /events?after=<seq>` is cursor-based, bounded to 200 and per gateway process, and returns `seq` even when the list is empty so a client that fell behind resumes from the present rather than replaying a truncated past. Every `/sessions` request feeds the watcher, and the first one starts a background thread that keeps snapshotting every 15s so closing the pane does not stop the watching; `python3 watch.py --daemon` runs it without a Desktop window, and `--snapshot` prints what the watcher sees.

  The Telegram sink ships default-off and does not exist unless `$HERMES_HOME/agent-fleet-watch.json` sets `telegram.enabled: true` with a target that survives validation. Target and profile are checked against a character class before they reach argv, `hermes send` is spawned as a list rather than a shell line, and sends run on their own thread behind a bounded queue so a slow subprocess can never hold up a `/sessions` request.

  In the pane, `needs_answer` is a sticky warning, `vanished` an error and the rest ambient; the toast id is `(kind, project, name)`, so an agent that flaps replaces its toast instead of stacking a column. The events poll deliberately does not pause on `visibilitychange` the way the list poll does — a hidden window is when a toast is worth raising — and its first answer only sets the cursor, so opening the pane never replays history as if it were live.

- 72ff5e1: Add the `agent-fleet-herdr` Hermes Desktop plugin: a read-only panel listing live Agent Fleet sessions grouped by coms project, joined to herdr pane state by peer name, surfacing the agents that are waiting for a human answer. Ships both halves (Electron pane + FastAPI backend), a shared `scripts/install-hermes-plugin.sh` installer, and `docs/hermes-desktop-plugins.md` describing the plugin contract and its failure modes.
- 72ff5e1: Fix herdr presence against herdr 0.7.4+ and let the Agent Fleet panel dispatch prompts.

  herdr 0.7.4 removed `custom_status` from `pane.report_metadata`, so every presence report had been failing silently — `HerdrPresence.report()` swallows errors — leaving every pane unannotated and every fleet view stuck on `detached`/`unknown`. Presence now writes herdr's `tokens` (`coms`, `proj`, `ctx`, `q`), negotiating the dialect by trying and latching rather than version sniffing, with an `onError` hook that both harnesses log to `coms-log` as `presence_dialect_rejected`.

  The Claude Code bridge (`scripts/coms-claude-bridge.ts`) had its own second copy of the annotation call and stayed on the removed `custom_status` field, so every bridged Claude peer read `detached` no matter what it was doing. It now goes through the shared `HerdrPresence.annotate()` — annotation only, never `pane.report_agent`, since the bridge polls that same `agent_status` back as its turn-completion signal.

  Because tokens carry the coms project, the `agent-fleet-herdr` join key is now `(project, name)` instead of `name` — two projects each running an `orchestrator` resolve to their own panes instead of both collapsing to `unknown`. A missing pane is reported as `detached`; `unknown` is now reserved for genuinely competing evidence.

  The panel gained an ask box: `POST /sessions/{project}/{name}/prompt` hands a coms prompt envelope to a live peer and shows the answer when it lands. The renderer names `(project, name)` only — the socket path is resolved server-side from a freshly re-read registry, so no endpoint reaches a file running with the app's full privileges.

- 72ff5e1: Put the Hermes Desktop fleet panel on the front page, and say plainly which subscriptions the fleet runs on.

  `agent-fleet-herdr` had a thorough runbook and no way in. It is now a first-page section of the README with its own install how-to, a `mermaid` diagram of what it reads, and screenshots of the panel and the session modal — plus the same install path in `docs/getting-started.md`, a two-integration table at the top of `hermes/README.md` (the Desktop panel reads the fleet; the question bridge lets the fleet ask you — easy to conflate, independent to run), and a runtime-layer row in `docs/ARCHITECTURE.md`.

  `docs/hermes-desktop-plugins.md` gains the part the runbook never had: **how it connects to Agent Fleet**. Four sources, each named with what it contributes and which module writes it — the coms registry (who exists, and the filter), herdr pane presence (what state), the agent's own transcript (what it is doing), the agent-hub monitor (which subagents are running) — and the two consequences that matter to an operator: nothing about launching a fleet changes, and the only write doors are `focus` and subagent `cancel`, both re-derived server-side. The Install section now leads with a prerequisites table, because "an empty panel" is the shared symptom of a missing prerequisite and of a correctly idle fleet.

  **Bring your own subscriptions — and your own GPUs** is a new README section. Mixing providers inside one fleet is the normal configuration here, not an edge case, and the README never said so: Codex/ChatGPT and GitHub Copilot subscriptions, a real Claude Code pane bridged in as a coms peer, Ollama cloud or local, and locally hosted weights for the always-on cheap roles. It is also the argument for cross-model review — a `builder` and a `code-reviewer` on different labs' models catch what one model rationalizes past — and for the three-tier ladder, where recon runs on your own hardware and only synthesis spends the expensive tier.

- 71f70af: Add an optional, profile-aware, fail-closed Hermes watchdog source and lifecycle tooling. Origin-chat delivery, steering, and surgical recovery remain disabled until genuine live Hermes capability evidence exists.

  The package also carries the backend and Desktop monitor plugin source as opt-in runtime source; nothing is installed, enabled, or launched by installing the package. `agent-fleet set-hermes-watchdog` gains receipt-based adoption of an identical unmanaged skill tree, and the local monitor contract adds `events` and `invoke` alongside the existing snapshot/output/cancel baseline, which is unchanged.

  Two local transport fixes: the monitor socket no longer drops a response that settles after a half-closing client's FIN, and the watchdog's long-poll read timeout now covers the wait window it requests instead of expiring early and journaling a false outage.

  Local runtime coverage exercises a real foreground watcher against a disposable Hub socket in observe mode. That evidence is synthetic-local: it proves neither Gate O, live origin delivery, steering, surgical execution, nor A6.

- 589d89f: Harden agent-hub against harness-level failures that presented as specialist failures.

  Session files: an unusable `<agentKey>.json` is now validated and quarantined to `<file>.corrupt-<ISO>` before any spawn, and a run that pi rejects for a session reason is retried exactly once from a clean session. The check is unconditional, because `--session` reaches pi on every run — so neither `team_adjust drop`/`add` nor `/af-agents-restart` could previously recover a corrupt file. Roster messages no longer promise a reusable session file that pi would refuse.

  Drift watchdog: the session's own `artifacts/`, `findings/`, and `delegations/` subtrees are implicitly in scope, since the deliverable protocol orders specialists to write there, and the judge prompt now says so. The `scope` rule is non-terminal — it reports a drift advisory on the dispatch result instead of stopping the run, matching the post-run scope gate, which reverts nothing. `loop`, `failures`, and `toolcap` stay terminal.

  Turn budget: input artifacts resolve before a dispatch is counted, and `spawn_research` validates its persona and artifacts before spending a research slot — a path typo no longer costs a budget slot. Artifact paths now resolve across artifact kinds when the basename is unique (the hub writes auto-returns under `returns/`, so `reviews/<x>-run1.md` used to fail), with the correction reported back to the dispatcher and an explicit refusal when two kinds match.

  Return contract: `ASSERTION A1: PASS — <evidence>` and the bare `A1: PASS` line forms are parsed, with a declared block always winning and an id the schema already classified never re-stated from a loose line. When nothing parses and assertions were tracked, one bounded read-only pass extracts the block from the report already on disk rather than declaring every assertion unproven; extracted returns are labelled as weaker evidence.

  coms bridge: a Claude Code pane that is mid-turn is now waited on with bounded backoff instead of failing immediately, and `coms_send` accepts `reply_timeout_ms`, which the bridge honours (clamped to one hour) instead of always applying its own default. That default rises from 10 to 30 minutes, matching `coms_await`. Wait-budget exhaustion returns `pending` rather than an error, writes no failure/return artifact, and preserves the original correlation so a late reply can still be collected without re-sending the task.

  Assertion ledger: every assertion must name its `source` (the plan line, user request, or finding it encodes) — a sourceless batch is refused by id, because a specialist told to prove `A9` previously had to spend a dispatch and an ASK_USER cycle asking where `A9` came from. Batches over 8 open assertions are accepted with a warning suggesting the split. The orchestrator persona documents both rules.

  Context accounting: each specialist and research helper is now measured against **its own** model's context window, resolved from pi's model registry with the source recorded, instead of against the dispatcher's window — which is why readings like "Planner context at 315%" were unactionable. A reading above 100% emits a one-time diagnostic naming the window and its source, a session at or past a full window is recycled unconditionally, and a resumed session whose projected prompt would overflow is recycled **before** the spawn rather than after 985s of billed work.

  Concurrency: requests to one provider are capped per process (default 2 in flight for `custom/*`, unlimited elsewhere, configurable via `AGENT_HUB_PROVIDER_LIMITS`, e.g. `custom=4` or `custom=off`). Queued children still run; a nested spawn reuses its parent's permit so it can never wait on its own ancestor. Read-only children (and research helpers) now retry once on their fallback model when the provider fails **mid-run** — previously only a pre-work failure was recoverable, so a local-endpoint OOM discarded the whole run. Write-capable children keep the strict rule, since a retry there could duplicate edits.

  Peer visibility: `coms_list` reports each peer's `pane_id` and `status` (`idle` | `working` | `booting`), so a sender can check addressability instead of screen-scraping the pane — the gap behind 127 `herdr_read_pane` calls in one session. `herdr_spawn_peer` waits (bounded) for the spawned peer to register and returns `peer_ready` with its coms name instead of only a pane id, and peers that were spawned but never sent to are named at turn end and in `/af-hub-report`; closing still requires the human's confirmation.

  Delivery failures: a run that errored or timed out writes its output to `artifacts/failures/<agentKey>-run<N>.md`, never `returns/`, and the dispatch result names it a delivery failure with no assertion evidence. A 142-byte coms error stub stored as a return previously cost a full dispatch investigating a review that had in fact succeeded — only its reply was lost.

## 0.0.6

### Patch Changes

- 9b81430: Namespace every Agent Fleet Pi slash command under `/af-*`, including lifecycle prompt templates, harness controls, utility-extension commands, and installer entrypoints. Pi bootstrap and guided setup migrate owned legacy prompt targets while preserving modified or unowned files.

## 0.0.5

### Patch Changes

- fb50bef: Add `/set-hermes-telegram` (`/af-set-hermes-telegram` on OpenCode) and the deterministic `agent-fleet set-hermes-telegram` CLI. It installs/status-checks the profile-scoped `hub-liaison` skill with drift protection, atomic backup/replacement, tool and gateway verification, and explicit restart control, then starts or stops the Telegram `ask_user` bridge in a dedicated pane in the current Herdr workspace. Bridge sends are pinned to the verified Hermes profile instead of relying on the sticky default.
- fb50bef: Add `just fleet` as the unified Pi runtime entry point. Fleet Core now guarantees Damage Control Continue, local/remote `ask_user`, Speech-to-Text, Compact & Continue, BTW, and update checks across the default session, Hub, standalone coms peers, and Herdr Pi peers. Add composable `peer`, `hub`, `team`, conductor, lifecycle, browser, and extension-discovery modes behind a single public Just recipe; the former Hub, team, coms, and conductor recipe aliases are removed.
- aa5630c: Fix symlinked Agent Hub launches after package-only updates. The hub monitor runtime now ships atomically under the shared harness library, and `ask-user-remote` canonicalizes its own package path before loading the bundled `pi-ask-user` dependency.
- d0e1914: Hoist MCP extension runtime dependencies into the published package so symlinked `chrome-devtools-mcp` peers can resolve the SDK from their real npm package path. Add package-surface regression coverage and strengthen setup/runtime verification guidance.

## 0.0.4

### Patch Changes

- ccefce7: Rework the guided-workspace-setup flow around the `pi-ask-user` widget: an Express question can resolve the whole install menu in one prompt, each group opens as a single-select quick screen with drill-in chunks only behind Customise, removal moves to an explicit "Remove some…" selection (the widget has no pre-checking), and every screen obeys a hard budget (≤ 9 options, ≤ 8 context lines) so nothing overflows the terminal. Doctor findings, overrides, method, and the confirm+installer-cleanup question all become native widget prompts; the old table format survives only as the no-widget fallback. The claude-code/opencode setup commands and doctor prompts mirror the same contract.
- b86362d: Fix fleet panes spawning with every pi provider "unconfigured": simultaneous pi boots race on the `~/.pi/agent/auth.json` file lock when the stored OAuth token is stale (the refresher holds the lock across its network call, and losers silently boot with an empty credential store). `team-up`, `hub-team`, and `team-resume` now pre-warm: when a stale OAuth credential is detected, one pi pane starts immediately to refresh the token and the other pi panes are staggered via `AGENT_FLEET_SPAWN_DELAY` (honored by the `_peer`/`_peer-plus` recipes). Fresh tokens spawn with zero delay; `claude-code` runner panes never wait.
- ac770c6: Add an experimental Linux Codex remote-control conductor: scoped and serialized `coms` delegation, a fail-closed conductor contract and wrapper rendered into an external user-state runtime workspace, typed Hermes/Codex team layouts, user-systemd lifecycle helpers, setup/package integration, and an operator runbook. This is intentionally a patch changeset to match the repository's forced-patch release policy.

  **Pilot upgrade:** rerun `conductor-codex-reconfigure` before the next start so the owned configuration/unit and managed contract move to the external user-state runtime directory.

  **Migration:** CLI spools now live at `~/.pi/coms/cli/projects/<project>/<name>/`. If an older name-only queue exists at `~/.pi/coms/cli/<name>/`, the CLI refuses queue operations until the operator stops that identity, inspects its pending/responses/inbound data, identifies the owning project, and moves the complete directory under the project-scoped path. Do not delete or merge ambiguous queues. The identity name `projects` is now reserved.

- 3503055: Show the root-stamped package version in persistent Pi harness footers, including agent-hub's custom footer, and keep the version deduplicated when supported harnesses are stacked.
- f44752f: Add the optional local Hermes task monitor source MVP, including an Agent Fleet-owned hub monitor boundary, Hermes backend adapter, and Desktop pane with manual installation guidance.
- 3503055: agent-hub: execution modes with enforced per-turn budgets, session recycling, and cheaper persona defaults — the fix for runaway over-orchestration (100+ dispatches / 100M+ tokens per task, mostly re-billed stale context).

  - **Execution modes** `fast` / `standard` (default) / `strict` with per-user-turn budgets enforced in code: `dispatch_agent` and `spawn_research` refuse past the cap with "summarize and ask the user"; a new user message opens a fresh window. New `/hub-mode` command, `hub-mode` status chip, and mode-aware dispatcher prompt (fast: single specialist, ledger optional; standard: batched builds, one recon, one review gate; strict: full Verification Contract).
  - **New overrides keys** under `## agent-hub`: `mode`, `max-dispatches-per-turn`, `max-research-per-turn`, `turn-wall-time-s`, `agent-turn-timeout-s`, `session-recycle-runs` (validated by `agent-fleet doctor`).
  - **Whole-run deadline** (`turn_timeout`, exit 124, partial output preserved) for dispatched specialists, research helpers, and nested delegate children — a hung child can no longer hold its parent for hours. Complements the per-tool `recon-search-timeout-s` watchdog.
  - **Session recycling + honest context measurement**: specialist context pressure now counts input + cacheRead + cacheWrite (previously cache reads were invisible, so the restart advice never fired); specialist sessions are recycled after N resumed runs or ≥60% measured context instead of resuming forever.
  - **Dispatch key normalization**: `dispatch_agent(agent: "Test Engineer")` resolves to `test-engineer` instead of erroring.
  - **Persona tuning**: orchestrator thinking xhigh→medium, builder/code-reviewer high→medium, plan-reviewer Sol→Terra + medium, test-engineer medium→low with scouts on Spark and the delegation pre-pass now conditional (first dispatch in an area only); orchestrator posture rewritten for batched execution (4–6 tasks per builder dispatch, narrow assertions, no researcher spawns to read return artifacts, "two reads" and deep research reserved for strict mode).

  Existing behavior is restored with `mode: strict` in `.ai/agent-fleet-overrides.md`.

- 3503055: agent-hub: complexity triage, in-flight drift watchdog, dynamic teams, and per-turn cost reporting — the qualitative follow-up to the execution-modes/budgets guardrails (stop over-engineering simple asks and catch drifting specialists while they run, not after).

  - **Task triage**: new `set_task_tier` dispatcher tool (`trivial`/`small`/`feature`/`project`); enforced caps drop to min(mode, tier) — a trivial ask gets 1 dispatch, not the whole standard envelope. The system prompt mandates triage-first, treats a provided plan as a spec (no re-planning/re-spec), calls out "using every persona" as a smell, and requires a four-part task template (objective, output format, files in scope, boundaries). A **duplicate-dispatch guard** refuses re-dispatching the same agent with a near-identical task within one turn (in code, `duplicate_refused`).
  - **Drift watchdog** (`drift-watchdog.js` + a new `onControl`/`drift_stop` seam in `spawn.ts`): armed dispatches are observed live from the tool event stream — deterministic rules (write outside the declared `scope` globs, identical call repeated 4×, 5 consecutive failed tool calls, 200-call cap) escalate to a one-shot cheap LLM judge (single-flight, 90 s cooldown, fails open; model via `watchdog-judge-model`, default researcher persona's). A DRIFTING/STUCK verdict terminates the run as `drift_stop` (exit 125, partial output preserved) with a corrected-re-dispatch-once instruction. Dynamically enabled per dispatch (`watchdog` param) > per agent (`/watchdog <agent> on|off|clear`) > hub-wide (`/watchdog on|off|auto`, overrides key `watchdog`, default `auto`).
  - **Dynamic teams**: `/agents-add`, `/agents-drop` (refuses running/last members), `/agents-save <team>` (targeted comment-preserving upsert into `.pi/agents/teams.yaml`), and a gated `team_adjust` dispatcher tool (reason required, off in fast mode, roster cap 8, human notified). The dispatcher prompt rebuilds every turn, so roster changes apply immediately.
  - **`/hub-report`**: per-turn and session cost accounting — dispatches (agent/status/elapsed/billed+output tokens), research runs, session recycles, drift stops, budget/duplicate refusals. The `hub-mode` status chip now shows the declared tier.
  - New overrides keys `watchdog`, `watchdog-judge-model` validated by `agent-fleet doctor`; orchestrator persona gains triage-first and plan-is-a-spec posture.

- c0701f6: Add `pi.image` gallery metadata so the pi.dev/packages listing shows the agent-hub dashboard screenshot as a preview
- 7a92825: Document the `--project` flag on every team recipe in the justfile and the README quickstart: scoping a team to its own coms pool (`just hub-team review --project af`) is what keeps teams launched from different repos out of each other's peer pool, and the bare `project=af` form is a just variable override that gets silently ignored (the team lands in the shared "default" pool and collides with other repos' peers — name suffixing like `code-reviewer2`, dispatches routed to the wrong repo's pane).
- 4037b36: README simplified into a landing page (676 → ~220 lines) — the hero screenshot and Quick Start (pi first) moved to the top, and the reference depth relocated with links instead of deleted:

  - Full 29-skill tables → new `docs/skills-catalog.md` (now also listing `designing-agents` and `guided-workspace-setup`, so the count is honest).
  - Full 15-persona roster, skill hooks, install matrix, and team composition → `docs/agents.md` (which previously pointed back at the README).
  - Fleet hierarchy diagrams, runtime-stack diagram, and the external-dependencies ("Built on") table → `docs/ARCHITECTURE.md`.
  - The end-to-end dispatch sequence diagram → the agent-hub harness README; its stale design-plan link fixed to `docs/plans/agent-hub/`.
  - Origins condensed into Credits; a new Documentation index section links every guide.

- ae57f1c: agent-hub: research helpers no longer pile up after finishing, and the research/team command families are unified. Finished helpers are auto-pruned — auto-research pipe helpers (spawned for `NEEDS_RESEARCH:` pauses) disappear as soon as they finish since their findings persist as `findings/*.md` files, while manual/persona helpers keep only the most recently finished N (new `research-keep: <n>|all` key in the `## agent-hub` overrides section, default 4, LRU by finish time). Running helpers are never pruned and `rN` handles are never reused; `/agents-history` keeps its full timeline. The `agents-*` slash commands now address both target kinds the way `/zoom` already did: `/agents-kill <name|rN|all>` SIGTERMs a team specialist (its standing card stays), while on a research helper it kills **and removes** the card + session file — helpers are disposable by design — with `all` clearing every helper; `/agents-restart <name|rN>` accepts research handles (finished helpers re-run fresh); and a new `/agents-cont rN <prompt>` resumes a finished helper — `/research-cont`, `/research-rm`, and `/research-clear` remain as aliases. Retention selection lives in a new tested pure module (`research-retention.js`).
- 99759a2: Retire the hard-stop `.pi/harnesses/damage-control/` artifact and `just ext-damage-control` recipe. `damage-control-continue` is now the only supported safety harness and guards the Agent Hub dispatcher, native specialists, research helpers, and nested delegates. Protected deletions require explicit one-call approval, inherently dangerous command patterns remain non-exemptible, and missing child safety fails closed. Guided setup removes only owned, unchanged legacy hard-stop installs and preserves user-modified or unowned copies.
- 2613096: First-class symlink installs: remembered method, kept installer, symlink-safe script runs.

  - `guided-workspace-setup` now reuses the `method:` recorded in `.ai/agent-fleet-setup.md` instead of re-asking copy vs symlink on every run (asked only on first install; overridable in the Step 9 summary), and a recorded `keep-installer: true` skips the installer-removal offer entirely — the summary just confirms the commands stay.
  - The `justfile` runs the fleet TS scripts through a `node_ts` variable that adds `--preserve-symlinks --preserve-symlinks-main`. Without them, a symlink install (targets linked into the project-scoped `.pi/npm/node_modules/@chankov/agent-fleet` package) breaks: Node realpaths `scripts/*.ts` into `node_modules/`, where `--experimental-strip-types` is refused. Copy installs are unaffected — the fleet scripts import only relative paths and node builtins.

- 3e6b05f: Harden the ask-user-remote harness against a double-load of the stock `pi-ask-user` extension. When `npm:pi-ask-user` was also listed in pi settings `packages`, a load-order race could hard-crash the session (`Tool "ask_user" conflicts`) if the harness registered its wrapper first. The harness now runs a startup preflight over project (`.pi/settings.json`) and global (`~/.pi/agent/settings.json`) settings: if a `pi-ask-user` package entry is found, it warns and skips registering the wrapper so the stock package registers alone — the session survives regardless of load order (remote answer racing is disabled until the entry is removed). The repo's own `.pi/settings.json` no longer lists `npm:pi-ask-user`.
- 76b33a9: Scope herdr team workspace labels to the checkout so the same team can run from multiple repos/worktrees at once. Previously `just hub-team <team>` always labeled its workspace `pi-hub-<team>`, so launching the same team from a second repo/worktree failed with `herdr workspace "pi-hub-<team>" already exists`. Labels are now `<worktree-tag>-<mode>-<team>` (e.g. `wt2-hub-plan`, `end2-peers-docs`), where the worktree tag is the last dot-segment of the checkout directory's basename (`main.wt2` → `wt2`, `ringithub.end2` → `end2`, a plain `agent-fleet` checkout → `agent-fleet`). `team-up`, `hub-team`, `conductor`, and `team-snapshot`/`team-down`/`team-resume` all derive the tag the same way, so snapshot/resume still target the workspace they created. The `--project <name>` flag remains a separate axis for coms-pool scoping.

All notable changes to `@chankov/agent-fleet` are documented here. Agent Fleet
starts at 0.0.1; earlier `@chankov/agent-skills` releases remain available in
git history. This file is generated from [changesets](https://github.com/changesets/changesets).

## 0.0.1

### Patch Changes

- 1b864df: Agent Fleet split: standalone repository, vendored upstream skills, full rebrand.

  - Repository split from the `agent-skills` fork into standalone `chankov/agent-fleet` with filtered history; upstream `addyosmani/agent-skills` is now consumed as manually vendored content in `vendor/agent-skills-upstream/` at a pinned SHA (see `docs/UPSTREAM-SKILLS.md`).
  - Package renamed `@chankov/agent-skills` → `@chankov/agent-fleet`; CLI bin `agent-skills` → `agent-fleet` (no alias); commands `/setup-agent-skills` → `/setup-agent-fleet`, `/doctor-agent-skills` → `/doctor-agent-fleet`; OpenCode prefix `as-*` → `af-*`; install record `.ai/agent-skills-setup.md` → `.ai/agent-fleet-setup.md`; overrides file `.ai/agent-skills-overrides.md` → `.ai/agent-fleet-overrides.md`; update-check extension renamed `agent-fleet-update-check`.
  - Skill discovery now spans two roots (native `skills/` wins over the vendored import on name collisions) across pi packaging, the guided setup, the doctor scan, and the Claude Code plugin manifest.
  - `FORK.md` retired; replaced by `docs/ARCHITECTURE.md`, `docs/UPSTREAM-SKILLS.md`, and `docs/MIGRATION-agent-fleet.md`.
  - Workspaces installed by `@chankov/agent-skills` are not auto-detected — re-run `npx @chankov/agent-fleet init`.

- 7d41b14: Fix the `bowser` browser-automation persona/skill so it actually resolves and document its external CLI dependency.

  - **Naming fixed** — `agents/bowser.md` referenced a skill named `playwright-bowser`, but the runtime skill is `.pi/skills/bowser/` (`name: bowser`), so the persona's skill hook never resolved. The persona now references the `bowser` skill, and its workflow runs `playwright-cli` commands (not the non-existent `playwright-bowser` command). The `transform-persona.js` pi-only comment is updated to match.
  - **External dependency documented** — the skill drives the external **Playwright Agent CLI** (`playwright-cli`), which is not bundled. `.pi/skills/bowser/SKILL.md` gains a Requirements section with the install commands (`npm install -g @playwright/cli@latest`) and a link to <https://playwright.dev/agent-cli/installation>; `docs/pi-extensions.md` notes the same.
  - **Guided setup maintains it** — when the `bowser` runtime-skill is selected, `guided-workspace-setup` now checks for `playwright-cli` on PATH and offers the install (treated as an external dependency, like `pi-ask-user`), with matching Red Flag and Verification entries.
  - **Broken link removed** — `SKILL.md` no longer points at a non-existent `docs/playwright-cli.md`; workflow step numbering corrected.

- 39b8bf4: Polish the browser-persona division:

  - `test-engineer` now states it owns test _code_ and hands off live-browser runtime-UI proof to `bowser` (headless) or `web-debugger` (interactive).
  - `bowser` gains an explicit `tools: read,bash` whitelist (it only needs Bash for `playwright-cli` plus read for outputs).
  - `guided-workspace-setup` notes that `bowser` and `chrome-devtools-mcp` are two complementary browser stacks and recommends both for full coverage.

- d9a4e3e: Document the division between the two pi browser stacks and align the orchestrator's runtime-UI guidance.

  - New "Two browser stacks — when to use which" decision section in `docs/pi-extensions.md` (policy + why `web-debugger` is a coms peer, not a subagent).
  - The `orchestrator` persona now routes `runtime-ui` proof by mode: delegate a `bowser` subagent for headless evidence, or hand off to the `web-debugger` coms peer for interactive headful Chrome.
  - Cross-reference notes added between `.pi/skills/bowser/SKILL.md`, `skills/browser-testing-with-devtools/SKILL.md`, and the `chrome-devtools-mcp` extension README.

- dbb3661: Make the `chrome-devtools-mcp` pi extension mode-configurable via env vars, so the always-on browser stack covers both headless and headful use:

  - `PI_CHROME_DEVTOOLS_MODE=headless|headed` (default headed) — adds `--headless` for background/CI runs.
  - `PI_CHROME_DEVTOOLS_BROWSER_URL` — attach to an already-running Chrome via `--browserUrl` instead of launching one.
  - `PI_CHROME_DEVTOOLS_USER_DATA_DIR` — use a persistent Chrome profile (`--userDataDir`), mutually exclusive with the default ephemeral `--isolated` profile.

  The default launch is unchanged (headed, isolated). Because the MCP server starts once at extension load, changing these requires a pi restart / `/reload`. Documented in the extension README and `docs/pi-extensions.md`.

- 0cb88c2: agent-hub: dashboard cards now list running delegate children ahead of finished ones. Previously children rendered in spawn order and the `MAX_CHILD_ROWS` cap could hide live sub-agents behind already-completed ones; running delegates now sort first (spawn order breaks ties within each group) so an in-progress child is never the row that gets dropped.
- 0cb88c2: release tooling: every version bump is now forced to a patch (x.y.Z+1). A new `bin/force-patch-changesets.js` rewrites any pending `minor`/`major` changeset to `patch` and runs ahead of `changeset version` in both the local `version:changeset` npm script and the CI release workflow, so local and CI releases agree. The release command also synchronizes `package-lock.json` and writes the bumped version's tracked `.versions/<version>/` snapshot. Run releases with `npm run version:changeset` (not `npm version patch`, which bypasses the changeset flow).
- 67cb274: Add the **Verification Contract** to the agent-hub orchestration flow, so a clearly stated requirement (e.g. "Retired/Disqualified behave like Walkover") cannot be silently dropped across a multi-agent run. The dispatcher now owns checkable acceptance assertions and refuses "done" until each is proven with evidence.

  - **New skill `orchestration-verification`** — the single canonical source for the acceptance-assertion format (numbered `A1…`, tagged `test` / `runtime-ui` / `code-grep` / `manual`), the parity/touchpoint inventory for "make X behave like Y" requests, the structured upward-return schema, and the requirement-regression reset. Added to the `using-agent-skills` discovery tree.
  - **One orchestrator persona (breaking).** `orchestrator` and `orchestrator-careful` are consolidated into a single `orchestrator` that carries the careful (correctness-first) posture as its default and layers the Verification Contract on top — it builds the assertion list first, commissions a deep-researcher parity inventory, gates vertical micro-slices, requires runtime proof for UI/visibility/placement assertions, accepts only structured returns, and resets assertions on "wrong again". `orchestrator-careful` is **retired** (the pi-only persona roster drops from 14 to 13); its review-first behaviour is preserved in the surviving persona.
  - **Specialists report assertion status, not a verdict.** `builder`, `test-engineer`, and `code-reviewer` adopt the structured return; the reviewer gains a parity/generalisation review axis plus a runtime-proof-required rule for UI findings; the test-engineer gains a parity-coverage rule; the delegate children (`recon`, `verifier`, coverage scouts, `quality`/`perf`) are aligned to consume the dispatcher's parity inventory and report in assertion terms (frontmatter, budgets, and `delegate_depth` unchanged).
  - **agent-hub harness** — new always-on `set_assertions` / `update_assertion` / `get_assertions` dispatcher tools persist the ledger to `.pi/agent-sessions/assertions.json` (wiped at session start like `findings/`) and render a one-line status, keeping the contract out of the dispatcher LLM context. `get_assertions` is the bounded read-only recovery path: after a compaction the status line shows only counts, so the dispatcher reads the full ledger (ids, tags, pass conditions, evidence) back before re-dispatching. Advisory in this phase: status is surfaced and "proven" requires named evidence, but a dispatch is never hard-refused on an unproven assertion.
  - **claude-code & opencode `/orchestrate`** — both commands now carry the instruction-level Verification Contract (assertions built first, parity inventory for "behave like X", runtime proof for UI assertions, structured assertion-status returns, regression reset on "wrong again") and report proven/unproven assertions rather than a bare "verified", closing the gap where the non-pi flows could report done on the old acceptance behaviour.
  - **Guided setup now offers `orchestration-verification`.** The skill ships in the npm tarball (covered by the `skills/` allowlist) but was missing from the `guided-workspace-setup` install menu, so it was never installed even on "Everything" — it is now an `★`-recommended row in a new _Orchestrate_ sub-group, recommended whenever a persona that reads it (`builder`/`test-engineer`/`code-reviewer`) or the `orchestrate` command is selected. Documented in the README ("All 21 Skills" + an _Orchestrate_ section) and the CLAUDE.md Skills-by-Phase map.
  - **`just hub` loads the `orchestrator` persona by default.** Both `hub` and `hub-solo` now append `agents/orchestrator.md` as the dispatcher system prompt (only when the file is installed, so the hub still launches without it); override with your own `--system-prompt <persona>.md`.
  - **Verification/comms hardening phases 1-2.** agent-hub now machine-parses structured returns, persists assertion-carrying raw outputs under `.pi/agent-sessions/artifacts/returns/`, reports compact `structuredReturn`/`returnPath`/`contractNotices` digests, and adds an artifact bus (`returns`, `plans`, `reviews`, `inventories`, `evidence`) with validated path-only handoffs for `dispatch_agent` and `spawn_research`.
  - **Verification/comms hardening phases 3-4.** `dispatch_agent` can now carry advisory `scope` globs for writable specialists, reporting out-of-scope git changes without blocking or reverting, and delegate child results now write full output to result files while returning only compact `DIGEST:` summaries plus paths to the parent.
  - **Verification/comms hardening phases 5-7.** `update_assertion(status: "proven")` now validates tag-specific evidence (including runtime-ui artifact paths), `/handoff` machine-appends the verbatim verification ledger plus artifact index after the LLM brief, and team specialist context pressure now renders at 70% with a restart hint but no automatic restart.
  - **Verification/comms hardening fixes.** Align artifact write paths with session artifact resolution, restrict runtime-ui proof to session evidence artifacts, guard handoff machine appendices with a matching token, and harden structured-return parsing so assertion IDs inside evidence or non-assertion lists do not corrupt parsed entries.

- 57078cd: Add a `web-debugger` agent persona for interactive headful Chrome debugging via the `chrome-devtools-mcp` extension, plus the coms-peer plumbing to run it.

  - **New persona** `agents/web-debugger.md` — drives the live `chrome_devtools__*` tools (DOM snapshot, console, network, performance traces) for runtime-UI verification with a human in the loop. It is the interactive counterpart to `bowser` (headless `playwright-cli` automation): `bowser` is delegatable to a `--no-extensions` subagent, while `web-debugger` runs as a coms peer that loads the extension. Reads the `browser-testing-with-devtools` skill. Marked pi-only.
  - **Peer plumbing** — `peers.yaml` peer entries gain an optional `extensions:` field; `team-up.ts` routes such peers through a new `just _peer-plus <extensions> …` recipe that loads the named `.pi/extensions/` into the peer process alongside coms + compact-and-continue. The `web-debugger` peer is wired into the `full` and `web` teams.
