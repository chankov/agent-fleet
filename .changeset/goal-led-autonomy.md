---
"@chankov/agent-fleet": minor
# release: keep-bump
---

Goal-led autonomy: the human's confirmed goal decides the task, and the task tier is gone. This entry is the migration summary; the other changesets of this release describe each part.

- Removed tool: `set_task_tier`. The operator declares risk and scope with `set_risk_scope(risk, scope, reason)`, and only a confirmed new goal starts a task.
- Removed setting: `agent-turn-timeout-s`. The watchdog stops a child after `watchdog-silence-min` minutes (default 15) without observed activity; delete the old key.
- Reviews close on a valid, complete findings list without an open blocking finding; the finding cap is removed.
- One automatic retry of a stopped specialist under an active goal, only when the stop is proven safe; a second stop goes to you.
- Usage counters appear only in `/af-hub-report` and `/af-audit`.

Old sessions with tier and `new_task` records still restore, move in the tree and audit. See section 7 of `docs/MIGRATION-agent-fleet.md`.
