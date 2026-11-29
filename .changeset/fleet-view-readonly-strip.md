---
"@chankov/agent-fleet": minor
---

Fleet View polish. `q` now goes back on every Fleet screen, including the System 1 communication viewer (pair → list → Fleet), and the footers say `q/Esc`. The strip below the prompt is now read-only and always lists the working agents. It has no `j`/`k`, Enter, `x`/`r` or `1` keys and no `Alt+I` toggle, so every key reaches the prompt. Use `Alt+A` to work with a run. Task-triage metadata moved from the Fleet Dashboard body to the Fleet config Runtime tab (`c`, then `0`, or `/af-config runtime`). The dashboard header keeps a one-field `triage <stage> · N blockers` badge, so worker rows are no longer pushed down. The btw panel also closes with `Ctrl+Q`; plain `q` stays composer text there. On narrow terminals the Hub footer drops the Agent Fleet version first and keeps the context gauge visible.
