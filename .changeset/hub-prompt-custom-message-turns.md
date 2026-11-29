---
"@chankov/agent-fleet": patch
---

Give Agent Hub turns started by a custom message the Hub operator prompt. Pi 1.1.0 skips `before_agent_start` for `pi.sendMessage(..., { triggerTurn: true })`, so coms inbound, context continuation, Hermes watchdog, handoff, compound learning, restart, poll and debate turns ran on Pi's base prompt. The Hub now projects the same operator prompt onto those requests and runs the same task-clock, history and turn-budget start for them, without a mid-run tool loadout change.
