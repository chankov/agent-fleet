---
"@chankov/agent-fleet": patch
---

The operator tool `set_task_tier` is replaced by `set_risk_scope(risk, scope, reason)`. It declares the current task's correctness risk and process scope and binds a pending task-triage input to the same task; it has no tier and no `new_task`. The model can no longer start a new task: the task-supersession question, its reserved task ids and task triage's new-task path are gone, and a new task starts only when the human confirms a new goal. Sessions journaled with `set_task_tier` still restore; the Hermes dashboard shows the new tool.
