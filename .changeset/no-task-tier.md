---
"@chankov/agent-fleet": patch
---

The task tier is gone from the Hub's state, journal and screen. Nothing assumes or restores a tier any more, the no-progress guard no longer fingerprints it, and the brief, the operator prompt, `/af-audit`, the Fleet dashboard and the status line no longer show it. The status line and the operator prompt also stop showing dispatch, research and review counters; `/af-hub-report` now lists the current task's dispatches, research runs, review rounds and active minutes, and `/af-audit` keeps its records. Old sessions whose journal carries a tier still restore, move in the tree and audit; the tier is ignored.
