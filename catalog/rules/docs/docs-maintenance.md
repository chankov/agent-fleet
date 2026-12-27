---
fleet-template: docs-maintenance
fleet-source-version: 2
---
# Rule: Documentation maintenance

Load when creating, changing, moving, or reviewing project documentation, and when planning or finishing a change to behavior that the documentation describes.

Disposition: the living-specification model is the Fleet standard for project documentation. The target decides its module list, documentation root, language, and existing exceptions. Paths below are relative to the documentation root (`docs/` by default).

## Two kinds of documents

| Kind | Says | Lifetime | Where |
| --- | --- | --- | --- |
| Living documentation | How the system works today | Updated with every change | `modules/`, `architecture/`, and where needed `platform/`, `standards/`, `setup/`, `operations/` |
| Change records | Why and how one change was made: idea, PRD, plan, evidence | Frozen when the change closes | `changes/` while open, `archive/` when closed |

```text
README.md                      index of modules, guides, changes, and archive
modules/{module}/              living specification of one product area
platform/{area}/               the same files for a cross-cutting technical area, when needed
architecture/                  system overview; decisions/ holds ADRs
changes/README.md              index of open changes, one line of state each
changes/{ideas,prds,plans}/    open records; plan evidence in changes/plans/evidence/
archive/README.md              index of closed changes by module, newest first
archive/{ideas,prds,plans}/    closed records under the same sub-paths
```

Create a directory when its first document exists. A new top-level directory or module needs an explicit target decision.

## Rules

- The living documentation is the authority for current behavior. PRDs and plans propose and explain changes to it; they never become a second source of current rules.
- Read the specification of every module a change touches before designing it. Test criteria come from the `Acceptance` fields.
- Update living documentation, implementation, and tests in the same change. When an accepted decision changes, synchronize affected implementation, tests, plans, and specifications, and remove stale contradictory current requirements before review. Preserve historical decisions as clearly superseded records rather than rewriting history. Name any affected artifact that cannot be updated and report the gap instead of claiming synchronization.
- State each rule once and link to it. Every document is reachable from the index.
- Link files inside the documentation's own repository with relative links. Name code in another repository as text, `repo:path`, because checkout directory names differ between machines.

## Module files

| File | Contents |
| --- | --- |
| `README.md` | Purpose, users, file map, glossary, known gaps in coverage |
| `requirements.md` | One record per rule: current behavior with its history |
| `design.md` | Diagrams, boundaries, invariants, data ownership, interfaces, known limits; points to code instead of copying signatures |
| `CHANGELOG.md` | One line per completed change, newest first, linked to its change record |

Add `design-{topic}.md` when `design.md` passes about 5,000 words, and `requirements-{topic}.md` when `requirements.md` passes about 10,000. Split by topic, never by plan; first consider whether the module is really two modules. No other files belong in a module directory.

### Requirement records

```markdown
<a id="fr-012"></a>
<!-- requirement -->
#### FR-012 — Short rule name
- **Delivery:** Delivered
- **Requirement:** The current rule.
- **Acceptance:** How to verify it.
- **Open:** Only while something is undecided.
- **History:**
  - 2026-01-31 · PLAN-example D03 · Decision owner — What changed.
<!-- /requirement -->
```

- IDs are permanent and unique within the module, across its split files. Never renumber or reuse them; a new record takes the next free number.
- `Requirement` and `Acceptance` state only the current rule, without plan names or dates.
- Each `History` line has a date, a source (plan, PRD, ADR, issue, or commit), and what changed. Name who decided only when the source says so.
- `Delivery` is `Delivered` when the code is on the default branch, otherwise `Partly delivered`, `Not started`, `Unverified` with the reason, or `Removed`. A removed or moved rule stays as a short tombstone. Deployment state belongs in the plan or in operations.

## Change lifecycle

1. Idea (optional), PRD (optional for small work), then a plan. A small correction that needs no plan still updates the module it affects.
2. A PRD names the records it adds, changes, or removes. It does not restate unchanged rules.
3. Before a plan is finished: rewrite the affected records and add their History lines, add new records, update `design.md` where the build changed, and add one line to `CHANGELOG.md`.
4. Then move the closed records to the same path under `archive/`, update both indexes, and fix inbound links in the same change. A plan still waiting for acceptance or rollout stays open.
5. Archived records are frozen except for link repairs. Later decisions start a new change record. Numbers are never reused: look for the highest one in both `changes/` and `archive/`.

## Adoption

- Create a module when a plan first touches its area, from the code and the latest records. Record rules found only in code as such, and mark coverage as partial in the module `README.md`.
- An existing layout stays in use until its move is accepted. Do not run two layouts side by side: move open and closed records in one reviewed change.
- Small repositories use the same model with fewer directories. One module is a valid result.

## Documentation root

Keep documentation in `docs/` in the code repository, so one commit can carry both. Use a separate documentation repository only when several code repositories share it or its access differs. In that case:

- Fetch before reading and report a checkout that is behind its remote; stale documentation is not evidence of current behavior.
- Use the same branch name as the code change. Merge the documentation right after the code; until then the default branch does not describe unmerged behavior.

## Scope and exceptions
The target adaptation names its documentation root, module list, language, index, and explicit exceptions. Generated files and end-user content published by the product are outside this rule.

## Verification
Run `npx @chankov/agent-fleet docs-check` with the documentation root (default `docs`). It reports broken links, missing module files, duplicate requirement IDs, history without a source, unindexed records, and oversized files. It cannot tell whether a statement is true: compare changed rules with the code, and report unchecked areas.

## References
Use the target rule index and applicable project documentation. These catalogue paths are *source references*, not target runtime links: replace them with actual `.ai/` references when adapting.
