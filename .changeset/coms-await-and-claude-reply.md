---
"@chankov/agent-fleet": patch
---

Fix coms replies that never reached a Durable Hub request. A `coms_await` no longer holds the request's other calls, so one slow peer cannot keep back another peer's finished answer, and it waits 2 minutes by default under Durable Hub before returning `pending`. The Claude Code bridge now reads a finished turn from Claude Code's own transcript when the Stop hook is not registered, accepts a finished reply to its own request even when Claude left the sentinel out, reads a sentinel that a narrow pane wrapped across rows, and the peer launcher says when the Stop hook is missing.
