---
"@chankov/agent-fleet": patch
---

New guide `docs/durable-hub.md`: how the Hub runs on Pi Durable, its requirements, what happens to a message sent while a request runs, how to stop, continue and recover a session, how the operator's surface differs, and a table of what changed from the removed Legacy backend. The root README, the agent-hub README, the architecture, setup, getting-started, extension and migration guides (new section 8), the goal guide and the coms skill now describe the Durable Hub and the goal features, and no longer give Legacy-only advice (`--continue`/`--resume` for a Hub, a plain `pi -e` Hub launch, Esc to stop the operator, the Hub's own 60/70/80% pressure guard).
