---
# release: keep-bump
"@chankov/agent-fleet": major
---

Remove the Legacy Hub backend. The Hub now runs on the Durable backend only, and the launcher refuses, with the reason, every start Durable cannot serve instead of starting a Legacy Hub.

Before upgrading:

- The Hub needs Linux (x64 or arm64) with procfs. On any other platform `just fleet` no longer starts a Hub.
- `--no-session` and `--api-key` are refused for a Hub: it has to persist its session and uses your configured Pi credentials.
- `--continue`, `--resume`, `--session`, `--fork` and `--session-id` are refused for a Hub. Continue a Hub conversation with `just fleet --fleet-session <id>`; the Hub prints that command when it starts and when it exits. Hub conversations that were started on the Legacy backend cannot be reopened in a Hub.
- `--hub-backend legacy` is refused. `--hub-backend durable` is still accepted and changes nothing.
- `AGENT_FLEET_DURABLE_ENABLED=0` now refuses new Hub sessions instead of selecting Legacy; attaching with `--fleet-session` still works for inspection and cancellation.
- Without a working `bwrap` sandbox the Hub and its researchers still start, and reviewer and editor dispatch is refused before launch. Before, such a machine started a Legacy Hub.
- Starting the Hub with a plain `pi -e .pi/harnesses/agent-hub/index.ts` is not supported; use `just fleet`.

What a Durable Hub does is unchanged. Removed with the backend: the operator drift check on the Hub's own turns, which only ran when Pi took the operator's turn in the Hub process.
