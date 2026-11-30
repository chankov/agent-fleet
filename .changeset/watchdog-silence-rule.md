---
"@chankov/agent-fleet": patch
---

Specialists, research helpers and delegates no longer have a turn deadline. Before, a run was stopped after 10 or 30 minutes by task tier, however actively it worked. Now the watchdog stops one only after a period without observed activity: `watchdog-silence-min` minutes (default 15, integer 1–1440) in `## agent-hub`.

- Observed activity is any line the child writes (model output, tool progress, a tool start or end) and its delegated helpers' events. A child that keeps working is never stopped for time.
- A human approval wait for the child (Damage-Control access escalation or a System 1 damage-guard hold) stops the clock; it restarts when you answer.
- Each nested delegate has its own clock with the same threshold, so a hung delegate is stopped even while a sibling keeps the parent busy. Its activity, tool progress included, also counts for its parent, and a human approval wait for the parent holds the delegates' clocks too.
- `/af-watchdog off` does not disable this rule; only the threshold can change.
- A stopped run reports `silence_timeout` with how long nothing was observed, the threshold and the setting that changes it.
- `agent-turn-timeout-s` is retired: the Hub ignores it with a warning and `doctor` flags it. Remove the key and use `watchdog-silence-min` if 15 minutes does not fit.

Deadlines of individual tools (`recon-search-timeout-s`) and of the Hub's own short model calls (drift judge, return extraction) remain. Coms peers are unchanged: a peer that does not answer in time stays `pending`, and the Hub can wait for its reply by `msg_id`.
