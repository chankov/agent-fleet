---
"@chankov/agent-fleet": minor
---

Hub goals now work on a Durable Hub. One Durable request counts as one operator turn: when it ends the goal is evaluated and its follow-up is submitted as the next request, `/hub-cancel` pauses the goal, and a request whose effect is unknown pauses it without repeating anything (close it with `/hub-reconcile`, then `/af-goal resume`). You cannot move in the session tree while a request is in flight. The Durable operator's classification tool is `set_risk_scope(risk, reason)`; it still cannot change the task's scope, and old Durable records that carry a tier are read as before.

The panel below the prompt has a new operator line between the goal checklist and the agent strip. It shows what the operator's own turn is doing on both backends, with one activity mark that turns only while something runs: accent while the operator works, dim while only agents work, stopped as `◆ operator  needs you` when a decision is awaited. On a Durable Hub this line replaces the `◆ operator · …` header of the live panel and the `Durable Hub · …` status row above the editor; the live panel keeps the tool calls and the newest lines of the answer.

One forwarded Durable call (a dispatch or a research run) is now bounded by a fixed 30 minutes per model attempt for its transport lease, because specialists no longer have a turn deadline to derive it from.
