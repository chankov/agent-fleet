# agent-fleet

This is the Agent Fleet project — a Pi-centered multi-agent orchestration system (agent-hub dispatcher, herdr fleet control plane, coms peer messaging, Hermes remote control) plus a library of production-grade engineering skills for AI coding agents. Lifecycle skills are partly vendored from upstream addyosmani/agent-skills — see docs/UPSTREAM-SKILLS.md.

## Project Philosophy

Read [docs/PHILOSOPHY.md](docs/PHILOSOPHY.md) before proposing or revising Agent
Fleet plans, architecture, or process changes. Plans and design reviews must
include a proportionate alignment note, distinguish current guarantees from
proposals, and surface conflicts for a maintainer decision. Keep the principles
in that canonical document rather than duplicating them here.

## Project Structure

```
bin/          → npm CLI: cli.js (agent-fleet entrypoint) + the deterministic installer engine in lib/ — manifest.js (catalogue), state.js (record + hashing), verify.js (evaluation), plan.js (decision), apply.js (the ONLY module that writes to a workspace), merge-forms.js (justfile region + settings.json keys); plus doctor/detect-agent/personas, build-manifest.js, snapshot-version.js, test/ (node --test)
install-manifest.json → GENERATED catalogue of every installable artifact — never hand-edit; run `node bin/build-manifest.js`
manifest-meta.json    → the hand-edited half: groups, profiles, recommendations, consent classes, companion/requires/pinnedBy wiring, operator steps
skills/       → Agent Fleet-native + customized skills (SKILL.md per directory); shadows same-named vendored skills
vendor/agent-skills-upstream/ → Pristine upstream skill import at a pinned SHA — NEVER edit in place; policy + update procedure in docs/UPSTREAM-SKILLS.md
agents/       → the three runtime role definitions (researcher, reviewer, editor), canonical pi frontmatter; installed as verbatim copies into a workspace's `.pi/agents/personas/` (no per-agent translation — pi is the only install target). The role ceilings and the eleven practices are code in `.pi/harnesses/agent-hub/config/{roles,practices}.ts`; catalogue in docs/agents.md
.pi/agent-fleet/ → THE FLEET RUNTIME, mirrored verbatim into a workspace. Source layout == installed layout, which is what lets the installer copy it with `preserveLayout`. Sub-trees:
.pi/agent-fleet/scripts/      → Standalone scripts (herdr-hub one-pane launcher for `just fleet --herdr` and the Hermes conductor; peer-launch single-peer `just fleet peer` launcher; .pi/agent-fleet/scripts/lib/ pure fleet modules under node --test)
.pi/agent-fleet/scripts/workflows/ → Headless `just flow` graphs and their code-owned phase, envelope, gate, permission, quality, change-capture, trace, and scoped TypeScript runtime
.pi/agent-fleet/hermes/       → Hermes-facing skills (hub-conductor, hub-liaison) for remote conduction — see docs/coms-hermes-bridge.md
.pi/agent-fleet/hooks/        → Session lifecycle hooks (the Claude Code bridge Stop hook; registering it in `.claude/settings.json` stays the user's step)
                 (a workspace also gets .pi/agent-fleet/docs/workflows.md — the one doc that installs)
justfile      → Recipes to launch pi with each harness plus the single public `flow` entry point
.changeset/   → Pending changesets; rolled into CHANGELOG.md + version bump by `changeset version`
.versions/    → Per-version artifact snapshots used by the version-aware update flow (snapshot-version.js)
.github/workflows/release.yml → On push to main with pending changesets: versions in CI, commits `chore: release vX [skip ci]` to main, runs `changeset publish` (no release PR)
.pi/prompts/  → pi-native lifecycle prompt templates
.pi/extensions/ → always-on pi utility extensions, auto-discovered by pi (mcp-bridge, chrome-devtools-mcp, compact-and-continue, btw, pi-voice-stt). pi-voice-stt is gated/optional — it binds its Alt+S hotkey only when an STT provider is configured, otherwise it is a no-op. The package update check is a Fleet Core helper (`.pi/harnesses/lib/update-check.ts`) scheduled by damage-control-continue, not an auto-discovered extension.
.pi/harnesses/ → selectable pi session harnesses — NOT auto-discovered; loaded explicitly via the justfile or `pi -e`; agent-hub is the exception: `just fleet` starts it on Pi Durable through `.pi/agent-fleet/scripts/pi-session.ts` (Fleet Core before agent-hub; every native child gets damage-control-continue). See docs/durable-hub.md
.pi/agents/   → pi YAML configs (dispatch-policy, model-profiles, voices) used by the orchestration harnesses, plus `personas/` where the installer writes the three role files; dispatch-policy.yaml routes a role to a coms peer address (e.g. `reviewer: { peer: claude-reviewer }`, a read-only `runner: claude-code` peer) with native fallback
.pi/skills/   → pi-runtime skills (e.g. bowser browser automation)
.pi/damage-control-rules.yaml → rule set for the damage-control harness
references/   → Supplementary checklists (testing, performance, security, accessibility, observability); each installs as a companion of the skills that cite it
docs/         → ARCHITECTURE.md (runtime layers + module map), UPSTREAM-SKILLS.md (vendoring policy — update it when touching vendor/ or shadowed skills), MIGRATION-agent-fleet.md (major-release migration matrix), setup guides, agent-fleet-setup.md (per-project overrides + ownership), npm-install.md (deterministic lifecycle reference), claude-code-coms-bridge.md and coms-hermes-bridge.md (bridge references), plus pi-extensions.md for the pi extensions. Public user and setup guides only
dev-docs/     → PRIVATE developer documentation: its own Git repository, ignored here and never packaged. modules/ (living specification), changes/ (open PRDs and plans), archive/ (closed ones). Start at dev-docs/README.md; absent in a public clone and in worktrees
```

## Skills by Phase

**Define:** interview-me, idea-refine, spec-driven-development, repository-ai-setup
**Plan:** planning-and-task-breakdown, constraint-driven-development
**Build:** incremental-implementation, test-driven-development, context-engineering, source-driven-development, doubt-driven-development, frontend-ui-engineering, api-and-interface-design
**Verify:** browser-testing-with-devtools, debugging-and-error-recovery
**Review:** code-review-and-quality, code-simplification, security-and-hardening, performance-optimization
**Ship:** git-workflow-and-versioning, ci-cd-and-automation, deprecation-and-migration, documentation-and-adrs, observability-and-instrumentation, shipping-and-launch
**Orchestrate:** orchestration-verification (the Verification Contract enforced by the agent-hub operator), debate (operator guidance for `debate_panel` / `/af-debate`: frame one decision, read positions and dissent, decide or escalate — no judge; required by the Hub), peer-coms (Claude Code as a coms peer via the bridge — the ONLY role Claude Code has in the fleet; see docs/claude-code-coms-bridge.md), fleet-connect (connect a native Codex chat to one Fleet session)
**Learn:** compound-learning (end-of-session lessons → minimal diffs on the project's `rules:`/`docs:` targets — invoked via the agent-hub `/af-compound` command dispatching an `editor` with the `documentation` practice)
**Meta:** using-agent-skills, designing-agents, drafting-workflows (nearest-shape flow drafting with exact prompts and mandatory compile/dry-run gates)

## Conventions

- Every skill lives in `skills/<name>/SKILL.md`
- YAML frontmatter with `name` and `description` fields
- Description starts with what the skill does (third person), followed by trigger conditions ("Use when...")
- Every skill has: Overview, When to Use, Process, Common Rationalizations, Red Flags, Verification
- References are in `references/`, not inside skill directories
- Supporting files only created when content exceeds 100 lines
- Override readers ship built-in defaults but read per-project overrides from `.ai/agent-fleet-overrides.md` in the *target* project — see `docs/agent-fleet-setup.md`:
  - Skills: `spec-driven-development`, `planning-and-task-breakdown`, `browser-testing-with-devtools`, `git-workflow-and-versioning`
  - pi harness: `agent-hub` via the `## agent-hub` section (legacy `## agent-team` still accepted)
  - pi extension: `pi-voice-stt` reads project-local `.ai/stt.json` (its own JSON config, not the overrides markdown) ahead of global `~/.pi/agent/stt.json`; deterministic `agent-fleet setup` writes only provider/env-variable names and appends placeholders to the gitignored `.env`
- Always-on pi utility extensions live in `.pi/extensions/<name>/` (auto-discovered by pi); the selectable orchestration/UI/safety/messaging harnesses live in `.pi/harnesses/<name>/` (NOT auto-discovered — loaded explicitly via the `justfile` or `pi -e`; `just fleet hub` loads Fleet Core before `agent-hub`, which re-loads `damage-control-continue` into every native specialist, researcher, and nested delegate). Each is a directory with `index.ts` + `package.json` + `README.md`. Never put a harness under `.pi/extensions/` — pi loads everything there at once. The harnesses are ported from disler/pi-vs-claude-code (MIT) — see `docs/pi-extensions.md`

## Commands

- `npm test` — the fast lane (`bin/test/run-fast.js`, a fixed list of `node --test` files; release CI runs it). `npm run test:full` adds the CLI smoke test (`--version`, `--help`), the type checks and the full runner. The fast and full runners run 4 files at a time; `AF_TEST_CONCURRENCY=<n>` lowers that on a loaded machine (see CONTRIBUTING.md). Remove every temp dir a test creates with `t.after`/`test.after?.`
- `just flow <name> [args] [--branch] [--allow-dirty] [--run-id <id>] [--dry-run]` — headless deterministic workflow execution on the current branch (`--branch` runs it on a new `flow/<name>-<runId>` branch instead); exit `0` accepted, `1` failed/unaccepted, `2` invalid/unknown, and `3` startup refusal. Quality and build-test flows require `## workflows` → non-empty `quality:` in `.ai/agent-fleet-overrides.md`; see `docs/workflows.md`. Runtime traces stay under the gitignored `.pi/flow-sessions/`
- `just flow cleanup [number|flow/branch] [--discard] [--yes]` — list/select flow branches and remove them through Worktrunk; normal cleanup is non-forcing, `--discard` explicitly permits deletion of clean unmerged work, and dirty worktrees are always refused. Example: `just flow cleanup` then `just flow cleanup 2`
- `just flow merge [number|flow/branch] [--target <branch>] [--yes]` — squash-merge an accepted, clean flow through Worktrunk into its recorded source branch, then remove the flow branch/worktree. Example: `just flow merge` then `just flow merge 2`; old branches without source metadata need `--target`
- `npx tsc -p .pi/agent-fleet/scripts/workflows/tsconfig.json --noEmit` — scoped workflow-only TypeScript gate; it does not require edits under `.pi/harnesses/`
- `node bin/cli.js <setup|doctor|uninstall>` — deterministic lifecycle; `setup --dry-run` prints a no-write JSON plan, `doctor` is read-only unless `--fix`, and normal uninstall preserves human config. Exit `0` is success/no-op, `1` failure, `2` doctor findings, and `3` unresolved setup conflicts. `init`, `install`, `upgrade`, and `update` are deprecated compatibility commands, not new documentation targets. No lifecycle command needs an agent or model
- `node bin/cli.js docs-check [root]` — read-only check of a living-specification documentation tree (default root `docs`): links, module files, requirement IDs and history, indexes, sizes. Exit `0` no errors, `2` errors, `1` could not run
- `node bin/build-manifest.js [--check]` — regenerate `install-manifest.json` from the tree (`--check` fails on drift; run it after adding any artifact)
- `npm run pack:dry` — `npm pack --dry-run` to verify the tarball contents match `package.json`'s `files` allowlist
- `npx changeset` — Add a changeset for any user-visible change (see CONTRIBUTING.md for bump rules)
- `node bin/snapshot-version.js` — Build the `.versions/<x.y.z>/` snapshot manually (the release workflow runs this automatically)
- Validate: Check that all SKILL.md files have valid YAML frontmatter with name and description

## Boundaries

- Always: Keep requirements, design records, PRDs and plans in `dev-docs/`, and user guides in `docs/`. When a change touches an area that has a module in `dev-docs/modules/`, update that module in the same piece of work and commit it in the `dev-docs` repository. Never link from a public file into `dev-docs/`
- Always: Follow the skill-anatomy.md format for new skills
- Always: Treat pi as the only coding agent. Claude Code is a **coms peer**, never an install target — it joins a fleet through `.pi/agent-fleet/scripts/coms-claude-bridge.ts` (`just fleet peer <name> --runner claude-code`), reads `skills/peer-coms`, and reports turns through `.pi/agent-fleet/hooks/coms-stop-hook.mjs`. Adding a `.claude/` install path for anything else re-opens a runtime we deliberately closed — see `docs/claude-code-coms-bridge.md`
- Never: Add skills that are vague advice instead of actionable processes
- Never: Duplicate content between skills — reference other skills instead
- Never: Restate an installer rule (paths, item states, merge/ownership rules, the Fleet Core closure) in a skill or slash command — it lives in `bin/lib/` and `manifest-meta.json`, and a second copy always drifts. The deterministic CLI owns `.ai/agent-fleet-overrides.md` and `.ai/stt.json`. Ordinary `setup` preserves a non-empty overrides file byte-for-byte; only explicit `agent-fleet configure --rules/--docs` may append requested roots through the CLI transaction. The setup-rules skill must never write overrides directly.
