---
"@chankov/agent-fleet": minor
---

Run dispatched agents in the background, so the Hub operator is never blocked by one.

- `dispatch_agent` answers `Started <agent> in the background` as soon as the dispatch is admitted and its agent is about to run. The operator can answer you, read, dispatch a reviewer beside an editor, or end its turn. Refusals still come back directly.
- A message you type while agents work is read by the operator at once, as a request of its own inside the same task. Before, it waited until the agent returned, although the transcript showed it as sent.
- When an agent ends, the Hub runs the same acceptance, evidence, scope and review checks as before and delivers the dispatch result once: with the operator's next tool result, or as a new request marked `Agent result`. An active goal waits for that turn.
- While an agent that changes files works, the operator has no `bash` and may write only outside that agent's scope, and only when the runtime confines the agent to it. Read-only agents put no limit on the operator.
- `/hub-stop` also stops background agents; `/hub-stop <agent>` stops one.
- A message sent during a running turn is marked `queued until its next step` in the transcript.
- `AGENT_FLEET_DISPATCH_BLOCKING=1` restores the old behaviour.
