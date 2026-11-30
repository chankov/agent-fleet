---
"@chankov/agent-fleet": patch
---

A confirmed Hub goal grants one automatic retry when the watchdog stops a read-only specialist and its whole process tree ended. The operator retries once with `RETRY_OF: <operationId>` as the task's first line and a scope and deliverables within the original; the Hub binds it to the original operation, refuses a wider one, and pauses the goal for `/af-recover` if it stops again. Writers, human stops and stops without proof go to `/af-recover` as before. `/af-audit` and `/af-recover inspect` show the goal's grant.

The retry runs only while the goal that granted it is active, and only a `RETRY_OF` first line names it. The whole process tree must have ended, delegate children included: each delegate runs in its own process group, and the Hub checks that group too.
