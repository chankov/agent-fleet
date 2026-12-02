---
# release: keep-bump
"@chankov/agent-fleet": minor
---

Start new Hub sessions with the Durable backend by default on Linux (x64 or arm64) with a working `bwrap` sandbox. Other platforms, `--no-session` and `--api-key` keep starting a Legacy Hub and say so at launch. Reattach to inspect the full conversation, pending decisions and accepted results. Legacy sessions keep their original backend, and `--hub-backend legacy` or `AGENT_FLEET_DURABLE_ENABLED=0` selects Legacy for new ones.

Recover local role assignments and peer deliveries across restarts, preserve role permissions, and reuse independent review evidence for the matching revision. When an interrupted action has an unknown outcome, the Hub keeps it pending and never replays it. After inspecting the effects, close it with `/hub-reconcile <requestId>` so the session accepts new input and records the interruption in model history. Verified successor peers can recover a correlated answer without resubmitting the original turn. Durable storage now checks compatibility before migration and expires settled peer payloads after their retention window.

Before upgrading:

- Node.js 22.19 or newer is required (previously 18).
- Run `just fleet deps` (or `just fleet setup --allow-exec`) once. The Hub runtime now pins Pi and Pi Durable 1.7.0 and `just fleet` stops at its preflight until it is installed, for either backend.
- The Durable operator has a smaller tool catalog than Legacy: guarded `read`, `spawn_research`, `dispatch_agent`, `set_task_tier` and, with peers, `coms_list`, `coms_send` and `coms_get`. `ask_user`, the assertion tools, `debate_panel`, `poll_panel`, `coms_await`, `run_flow` and the Herdr tools are available to the model only on Legacy. `/af-debate` and `/af-poll` work on both.
- A local Durable editor replaces existing files named exactly in its scope. Creating files, `edit` and `bash` need a peer or a Legacy Hub. See "Local Durable worker permissions" in `docs/agents.md`.
