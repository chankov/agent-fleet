---
"@chankov/agent-fleet": minor
---

Automatic compaction with recovery for the Hub operator and every subagent, before Pi's own reserve.

- The Hub operator's Durable conversation now compacts once it passes 70% of the model's window (Pi's own reserve still wins when larger), and the same request continues by itself. Before, it compacted only near the window's end. Notes on the tool results that pass 50% and 60% ask the operator to write its findings into its reply first, since a summary sees only the first 2000 characters of each tool result.
- The operator's `request_compaction` works on the Durable Hub: the host compacts after the turn and continues with `continuationPrompt` in the same request. Before, it queued a compaction that never ran.
- Specialists, researchers and delegates get the same notes and, before the adapter compacts a stopped run, one checkpoint turn in which the model writes its findings down (skipped past 80%). A Pi threshold compaction that would start while the run is stopped waits for the adapter's, and when Pi compacted anyway the run now continues instead of ending aborted. A child's result is what it writes after its last continuation.
- The Durable operator sees the registered description and schema of `dispatch_agent` and `spawn_research`, and empty optional values (`""`, `null`, `[]`) or a `worktree` that is the current checkout no longer turn an ordinary dispatch into a refused linked-checkout or private-configuration review.
- The operator line says `◆ operator  needs you` while the operator's question waits for you.
- The start banner and `/af-dispatch-policy` say that the operator's dispatches run natively and that `backend: "coms"` sends a single reviewer to its peer.
