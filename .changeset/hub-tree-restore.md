---
"@chankov/agent-fleet": patch
---

The Hub follows the session tree. Moving with `/tree` now rebuilds the Hub's recorded state from the branch you moved to, as a resume does. That state is the task, the pending task transition, the process state, the recovery history, the declared tier, the assertion ledger, the goal, the tool catalog and the capability packs. Before, the Hub kept the old branch's state in memory after `/tree`. The process keeps its monitor, coms identity, evidence directory and configuration, and no startup notice repeats.

The Hub refuses the move, and says why, while it is still settling a turn, a compaction or its recovery turn is pending, input typed after a failed compaction is retained, the active goal's follow-up turn has not started, a dispatch, research, `/af-poll` or `/af-debate` is running, a goal confirmation waits for your answer, or an interrupted operation awaits a continue or retry decision in `/af-recover`. If the restore fails after the move, the Hub says so and refuses dependent work until a restore succeeds. `/af-allow` exemptions stay, as they do across a resume: the workspace does not branch.

A resume also restores from the current branch now. A session resumed on an older branch gets that branch's state instead of whichever branch was written last. A resume also keeps the session's saved capability packs and decisions; before, startup's own reset replaced them with defaults.

Hub goal fixes: a follow-up counts as started only when its own run starts, so a queued peer turn is no longer taken for the goal's turn. A second wait for a compaction recovery turn is no longer left without a re-check. The pause notice for rows that need you shows each row id as one safe line. `/af-audit` no longer reports that a goal replaced another when the two goals were confirmed on sibling branches.
