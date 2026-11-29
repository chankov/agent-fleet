---
"@chankov/agent-fleet": patch
---

Run native reviewers' declared checks in an isolated container and bind the results to the reviewed source revision. Checkpoints that require an independent runtime test now require evidence that Cargo executed a test, and wide reviews still require full regression coverage.
