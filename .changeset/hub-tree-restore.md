---
"@chankov/agent-fleet": patch
---

The Hub follows the session tree. Moving with `/tree` now rebuilds the Hub's recorded state from the branch you moved to, as a resume does. That state is the task, the pending task transition, the process state, the recovery history, the declared tier, the assertion ledger, the goal, the tool catalog and the capability packs. Before, the Hub kept the old branch's state in memory after `/tree`.

The Hub refuses the move while a run, compaction, dispatch or research is in progress, or while an interrupted operation awaits `/af-recover`, and says why. A resume also restores from the current branch now. A session resumed on an older branch gets that branch's state instead of whichever branch was written last. Files in the workspace do not branch.
