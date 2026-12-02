---
# release: keep-bump
"@chankov/agent-fleet": minor
---

Start new Hub sessions with the Durable backend by default. Reattach to inspect the full conversation, pending decisions and accepted results. Legacy sessions keep their original backend.

Recover local role assignments and peer deliveries across restarts, preserve role permissions, and reuse independent review evidence for the matching revision. When an interrupted action has an unknown outcome, the Hub keeps it pending for reconciliation. Durable storage now checks compatibility before migration and expires settled peer payloads after their retention window.
