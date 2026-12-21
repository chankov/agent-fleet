---
"@chankov/agent-fleet": patch
---

Fix the Hub window freezing for about a minute each time it started an agent.

Before starting an agent without a scope, the Hub checks every file of the repository against `.pi/damage-control-rules.yaml`. Each check read and parsed the whole rules file again, so a repository with tens of thousands of files blocked the window for 60 to 70 seconds before the agent's process even started. The parsed rules are now reused until the file changes, an edit to the rules still applies to the very next check, and an invalid rules file still denies access.
