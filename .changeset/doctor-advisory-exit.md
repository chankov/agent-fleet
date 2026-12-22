---
"@chankov/agent-fleet": patch
---

`agent-fleet doctor` no longer exits 2 when only advisory findings remain. Ask System 1 status, System 1 configuration, legacy-file and retained-backup notices, and Pi package ownership overlap were counted as fixable although `--fix` never changes them. `doctor` and `verify` now share one advisory rule.
