---
"@chankov/agent-fleet": patch
---

The living specification is now the standard documentation model. The catalogue's `docs-maintenance` rule describes it: `docs/modules/{module}/` holds current behavior in four files, `docs/changes/` holds open ideas, PRDs and plans, and `docs/archive/` holds closed ones. `/af-setup-rules` applies it without asking which model to use.

- New specs and plans default to `docs/changes/prds/{area}` and `docs/changes/plans/{area}`. A repository that keeps open records in `docs/prds/` or `docs/plans/` stays on that layout until you accept a move; `spec-dir` and `plan-dir` still override both.
- PRD numbering also looks in the archive, so closed numbers are not reused.
- A plan that changes behavior now includes updating the module specification.
- New read-only command `agent-fleet docs-check [root]` reports broken links, missing module files, duplicate requirement IDs, history without a source, unindexed records and oversized files.
- `doctor` accepts the documented `todo: tracker` value.
