---
"@chankov/agent-fleet": patch
---

A confirmed Hub goal grants one automatic retry when the watchdog stops a read-only specialist and its whole process tree ended. The operator retries once with `RETRY_OF: <operationId>` as the task's first line and a scope and deliverables within the original; the Hub binds it to the original operation, refuses a wider one, and pauses the goal for `/af-recover` if it stops again. Writers, human stops and stops without proof go to `/af-recover` as before. `/af-audit` and `/af-recover inspect` show the goal's grant.

The retry runs only while the goal that granted it is active, and only a `RETRY_OF` first line names it. The whole process tree must have ended, delegate children included: each delegate runs in its own process group, and the Hub checks that group too.

Only the `RETRY_OF` dispatch spends the goal's grant; re-dispatching the original contract without it is refused, and `/af-recover` can take a waiting grant over as an ordinary one-use retry. A grant is spent once per session, so moving in the tree to before the retry cannot launch it again, and the goal is checked again right before the child starts. A narrower scope must be proved (`src/**` is not inside `src/*`).
