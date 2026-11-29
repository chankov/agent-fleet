---
"@chankov/agent-fleet": minor
---

Hub goal (`/af-goal`). A goal is a completion condition for the current task that you confirm once. While it is held, its checklist (the assertion ledger plus the process obligations) stays under the prompt, and after every turn the Hub checks recorded state and starts the next turn itself until the goal is met. No model judges completion: a goal is met when every row is proven for the current revision and the process is accepted.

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
