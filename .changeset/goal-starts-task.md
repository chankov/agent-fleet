---
"@chankov/agent-fleet": patch
---

A confirmed new Hub goal now starts a new task. Before, a goal lived in whatever task was current, and only the model's `set_task_tier(new_task)` started a task.

- `propose_goal` takes the goal's checklist (`checklist`, in `set_assertions` form). Until you answer "Yes", the checklist is a draft: the current ledger, goal and task do not change, and "No" leaves everything as it was. Without a checklist, the current ledger is used, as with `/af-goal --ledger`.
- The question says that a new task starts and lists the open process obligations of the current work that the new goal closes. `/af-audit` records them with the reason "new goal".
- A checklist row keeps its proof only when the current ledger has it proven for the current task at the current revision with the same text, source and check. Every other row starts open.
- A task-triage input that was waiting for a task decision no longer blocks `propose_goal`: the new goal binds it to the new task, so one confirmation is enough.
- A new goal is refused while a specialist, research job or panel of the current task is still running.
- The switch is one journal record. A resume or a `/tree` move reads the session through it, so a crash right after it still restores the new task with its goal, ledger, process obligations and triage binding. If the Hub cannot finish the switch after writing the record, dependent work stays refused until you resume or move in the tree.
- The live goal's own condition again (`/af-goal --ledger` with no new condition, or the operator re-proposing after a checklist change) re-confirms the current ledger in the same task, as before.

The transition record also carries the request the human confirmed the goal for, so a restart right after the switch restores it; the rows that kept their proof are bounded by the ledger itself, and the record is checked against the reader before it is written.
