---
"@chankov/agent-fleet": patch
---

Fix reviews sent to a Claude Code peer never coming back to the Hub.

- The reviewer brief asked for a fenced `review-findings` block at the end of the reply, while review protocol v1 asked for one JSON object as the whole reply. A peer that did both was rejected as unreadable, so every such review stayed pending. The instructions now agree (the block ends the `report` string), and a final frame with an opening paragraph before it or `review-findings` blocks after it is accepted, with the surrounding text moved into the report.
- One failed or slow read of the Claude pane no longer makes the bridge give up on a turn it already submitted. It reads again on the next poll.
- When Claude Code ends its turn with a reply that is not a final review frame, the Hub now gets an error with that reply as written. Before, the bridge only logged `remains pending` and the operator kept waiting.
