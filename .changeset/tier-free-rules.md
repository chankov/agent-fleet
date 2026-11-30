---
"@chankov/agent-fleet": patch
---

Four Hub rules no longer depend on the task tier (trivial, small, feature, project); they follow the task's declared scope and risk, or are the same for every task.

- Nested delegation is always available, within its own caps (4 helpers, depth 1). Before, only feature and project tasks could delegate.
- A specialist's session is recycled after 5 runs for every task (or earlier by context), instead of 3 at trivial and small. `session-recycle-runs` can still lower it.
- An assignment with the `architecture` practice, or a `reviewer` with `security`, needs a declared scope `wide` or risk `high`; before, it needed tier feature or project. The refusal says to widen the scope (or raise the risk) with a reason, and a corrected classification lets the same dispatch run again. The dispatch-triage candidate filter uses the same check.
- The ledger and evidence tools are active for a high risk or a wide scope (and, as before, while a goal is held or prepared, or on an explicit verification request); before, tier feature or project activated them.

A confirmed new goal's task now also opens with the ledger tools when it replaces a goal that was held.

Only the child deadline and the review finding cap still read the tier; they are replaced later.
