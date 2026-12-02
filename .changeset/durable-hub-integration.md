---
# release: keep-bump
"@chankov/agent-fleet": minor
---

Start new Hub sessions with the Durable backend by default on Linux (x64 or arm64) with a working `bwrap` sandbox. Other platforms, `--no-session` and `--api-key` keep starting a Legacy Hub and say so at launch. Reattach to inspect the full conversation, pending decisions and accepted results. While the operator works, a live panel above the editor shows each tool call it makes (running, done or failed, with its duration) and the newest lines of its answer as it is written. Each result is preceded by a summary of those calls, which a reattached Hub shows too. Input, activity and results use the session background; a full-width rule marks where each message starts: "To Operator" on the right for what you send, "Operator Result" on the left for the answer. A read-only answer with no scope, deliverable or change is reported as a consultation instead of "NOT accepted", and `set_task_tier` lists its allowed tier, risk and scope values. Legacy sessions keep their original backend, and `--hub-backend legacy` or `AGENT_FLEET_DURABLE_ENABLED=0` selects Legacy for new ones.

Recover local role assignments and peer deliveries across restarts, preserve role permissions, and reuse independent review evidence for the matching revision. When an interrupted action has an unknown outcome, the Hub keeps it pending and never replays it. After inspecting the effects, close it with `/hub-reconcile <requestId>` so the session accepts new input and records the interruption in model history. Verified successor peers can recover a correlated answer without resubmitting the original turn. Durable storage now checks compatibility before migration and expires settled peer payloads after their retention window.

Before upgrading:

- Node.js 22.19 or newer is required (previously 18).
- Run `just fleet deps` (or `just fleet setup --allow-exec`) once. The Hub runtime now pins Pi and Pi Durable 1.7.0 and `just fleet` stops at its preflight until it is installed, for either backend.
- The Durable operator has the same tools as the Legacy operator (`read`, `bash`, `edit`, `write`, `ask_user`, `dispatch_agent`, `spawn_research` and the rest of the active catalog). Each call runs through the session's Damage Control and Hub checks, and a refused call returns the guard's reason to the model. If the Hub stops during a call, that call is reported with an unknown outcome and is never run again automatically.
- Durable subagents run on the native runtime, as on Legacy: researchers with `read`, `grep`, `find` and `ls`, reviewers with their read-only catalog (and `bash` for run-checks), editors with their full catalog in the OS write sandbox, limited to their scope. Give an editor's scope as files or directories and put new files inside a scoped directory. An interrupted subagent is never restarted automatically. See "Local Durable worker permissions" in `docs/agents.md`.
- A pasted clipboard image now reaches the operator as an image on both backends, and a copy in the session artifacts can be handed to subagents.
