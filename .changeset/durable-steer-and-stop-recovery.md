---
"@chankov/agent-fleet": patch
---

Fix Durable Hub agents being stopped by a typed message, and the dead ends that followed a stopped agent.

- A message typed while an agent works no longer stops that agent. Pi hands every event a new context object and the Hub compared the object instead of the session, so each steering message looked like a detach and killed the running reviewer, editor or researcher.
- A research or dispatch call that returns nothing now tells the operator why (the request is no longer current, its Fleet run allowance ended, or the tool is unavailable in the Hub window) instead of `Guarded dispatch unavailable`.
- An agent stopped with its request (`/hub-stop`, `/hub-cancel`) is recorded as stopped by the human, not as an unknown effect, so the next typed message may dispatch it again without `/af-retry`. A stopped editor releases its writer scope once the Hub has seen its process close; before, the next editor was refused with `Unsettled assignment` for the rest of the task.
- `/af-recover continue` and `recover_task` work for a reviewer that ran as a native child and whose process the Hub saw end. They required a Durable worker record that native runs never create, so they always answered `the predecessor binding could not be verified`. A reviewer whose end was not observed (the Hub went down mid-run) is still not continued.
- An explicit `backend: "coms"` dispatch whose peer is missing or not read-only is recorded as not started and names the routed peer with the command that starts it (`just fleet peer <peer> --read-only --project <project>`). Once the peer is live the same dispatch can be repeated; before, the refusal counted as an unknown effect and blocked the retry. Other routing refusals that launch nothing are recorded the same way.
- `comms`, `external reviewer` and `peer reviewer` in a message turn on the peer tools, like `coms` does.
