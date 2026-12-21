# pi Extensions

A catalog of the pi extensions in this repo — what each one does, how to run it, the
supporting data it needs, and how the ported set differs from upstream.

---

## Attribution

The session harnesses documented here — together with their supporting agent
definitions, design specs, and the `justfile` — are ported
from the **`pi-vs-claude-code`** project:

- **Author:** [disler](https://github.com/disler) (IndyDevDan)
- **Source:** <https://github.com/disler/pi-vs-claude-code>
- **License:** MIT — Copyright (c) 2026 IndyDevDan

Ported files retain their original authorship; this repo adapts them to its layout and
conventions. Runtime design specs for the imported harnesses live in `docs/pi-specs/`.

The model-poll / debate / merge mechanism (`.pi/agents/voices.yaml`, `/af-poll` and
`poll_panel`, `/af-debate` and `debate_panel`, `just flow poll`, `just flow debate`) follows the *form* of
[disler/fusion-harness](https://github.com/disler/fusion-harness) (MIT). This repo does
not vendor that code; the mechanisms are rebuilt on Agent Fleet seams.

---

## What these extensions are

`.pi/extensions/` contains utility extensions. Fleet Core explicitly loads
`compact-and-continue` and `btw`; browser and voice are
feature-gated: after setup installs them, launch with `just fleet --browser` or
`just fleet --voice`. This keeps Default deterministic even though pi can auto-discover
extensions outside Fleet Core. `btw` adds a
`/af-btw <task>` prompt command (plus an `Alt+'` shortcut) that forks the current session
into an in-process sub-session and opens a focused, capturing full-screen panel — full
context, same cwd, live transcript, and follow-up composer. `Esc` or `Ctrl+Q` returns to the main
session while the side task continues; a compact result card lands in the main transcript
at idle. See [.pi/extensions/btw/README.md](../.pi/extensions/btw/README.md).

When loaded with `just fleet --voice`, `pi-voice-stt` adds **Alt+S** push-to-talk dictation: it records the mic to a temp WAV via
`ffmpeg` and transcribes through one of three backends — a generic OpenAI-compatible endpoint,
Azure Speech (REST short-audio, with optional per-phrase language identification), or Azure
OpenAI Whisper (Azure AI Foundry). Alt+S toggles record→insert; Enter-while-recording
transcribes and sends; Esc cancels. It is **gated**: the hotkey binds only once a provider is
configured (project-local `.ai/stt.json`, the global `~/.pi/agent/stt.json`, or `PI_STT_CONFIG`),
so an unconfigured session is a no-op. `/af-stt doctor`
checks the setup. A simplified port of [`cgarrot/pi-voice-stt`](https://github.com/cgarrot/pi-voice-stt);
see [.pi/extensions/pi-voice-stt/README.md](../.pi/extensions/pi-voice-stt/README.md).

> **macOS terminal note:** Option-to-Alt behavior belongs to the outer terminal, not macOS, Pi, or
> Herdr. If Option+A inserts `å` (or another shortcut inserts a character) instead of activating the
> shortcut, the terminal is sending the keyboard-layout character rather than a Meta/Alt key event.
> In Terminal.app, open **Settings → Profiles → Keyboard** for the profile used by the window and
> enable **Use Option as Meta key**. In Zed, set `terminal.option_as_meta` to `true`. Then verify
> Option+A opens the Fleet Dashboard; the terminal should send Meta/Alt chords as an Escape
> prefix (for example, ESC followed by `a`). This enables the existing shortcuts; it is not an
> OS-wide keybinding change. Command chords are separate: Terminal.app handles them itself (Command+A
> selects all), so they do not reach Pi or Herdr as Fleet shortcuts.

The documented harnesses below are different: each is a **session harness**. They
reshape the whole pi session — some set orchestration/UI surfaces and some gate every
tool call. The unified `just fleet` entry point composes them with a deterministic
Fleet Core: `damage-control-continue` (which also runs the shared package update
check once per session), `ask-user-remote`, Compact & Continue, and BTW. Voice is an optional feature, not Default Fleet Core.
Every public Pi launch through bare `just fleet` also loads
`agent-hub` with its one operator, which keeps direct tools and delegates on its own judgment.
The Hub is the one harness that is not an ordinary `pi -e` session: the launcher starts it as a
Pi Durable window (`durable-sdk-ui.ts`) through the pinned Pi 1.10.0 SDK, and each operator turn
runs in a separate Durable host ([Durable Hub](durable-hub.md)).
 `just fleet peer` starts a standalone coms peer. Harnesses live in
**`.pi/harnesses/`** — a directory pi does
*not* auto-discover — so a plain `pi` run still loads no safety/orchestration harness.

### Selective loading — read this first

pi auto-discovers every extension directory under a project's `.pi/extensions/` and loads
all of them. If the harnesses lived there, a plain `pi` run would load them all at once
— UI surfaces would fight, orchestrators would collide, and harnesses that register the
same CLI flags would abort startup with duplicate registrations. So the harnesses live in
`.pi/harnesses/` instead, and you load the desired recipe explicitly:

- through the unified `justfile` interface — `just fleet`, `just fleet --herdr`, `just fleet peer <name>`, …
- or directly — `pi -e .pi/harnesses/<name>/index.ts` (advanced use; you must compose safety/utilities yourself). This
  does not apply to `agent-hub`: start a Hub with `just fleet`, which runs it on Pi Durable.

When you consume this repo from another project, use deterministic `agent-fleet
setup` to select Default, Full, and named features; it installs the recorded
harness closure into *that project's* `.pi/harnesses/`. Then load it via the
managed `justfile` region, or point `pi -e` at a harness file directly (except `agent-hub`, which
only `just fleet` starts) — never drop harnesses into `.pi/extensions/`, and never load all of them
at once. The supported multi-harness exception is the guarded Hub session that `just fleet`
composes: `damage-control-continue` and `ask-user-remote` before `agent-hub` (see
[pi-setup.md](pi-setup.md#runtime-closure)).

---

## Setup

```bash
just fleet deps         # install nested runtime deps only; starts no Pi/harness
just fleet              # Hub/operator + Fleet Core; the researcher, reviewer and editor roles
just fleet --herdr --project af
                        # the Hub alone in a one-pane Herdr workspace
just fleet peer claude-reviewer --runner claude-code --read-only --project af
                        # ONE peer in its own Herdr pane
just fleet help         # unified command grammar
just --list             # shows the single public `fleet` entry point
```

`just fleet deps` installs all three runtime dependency roots:
`.pi/extensions/` for utilities (`@modelcontextprotocol/sdk`, `typebox`),
`.pi/harnesses/` for harnesses (`@sinclair/typebox`, `yaml`, and the Hub's pinned
`@earendil-works/pi-coding-agent` and `@earendil-works/pi-durable` 1.10.0), and `.pi/agent-fleet/scripts/` for
deterministic workflows (`@sinclair/typebox`, `yaml`). That is the **clone** path. In a
target workspace, deterministic `agent-fleet setup --allow-exec` runs `npm ci`
for those same three roots after its file transaction. Without `--allow-exec`, the plan lists those runtime steps for the
operator to run by hand. The extension dependencies are also root production dependencies of
the published `@chankov/agent-fleet` package, so a pi-package install resolves them from
the package's real path. For every harness except the Hub, the `@mariozechner/pi-*` packages
are provided by the pi runtime itself; the Hub window resolves Pi from `.pi/harnesses` and refuses
to start unless Pi and Pi Durable 1.10.0 are there.

---

## Catalog

| Extension | Category | What it does | Run |
|-----------|----------|--------------|-----|
| [agent-hub](../.pi/harnesses/agent-hub/README.md) | Orchestration | Unified operator runtime: Fleet Core guardrails, three runtime roles (`researcher`, `reviewer`, `editor`) with combinable practices, research helpers, embedded coms, `/af-handoff`, explicit native/coms backend routing, and footer `agent fleet v<version> · <model><thinking>` — plus, inside [Herdr](https://herdr.dev), constrained peer spawn, raw pane spawn, read, confirmed close, and notify tools | `just fleet` |
| [ask-user-remote](../.pi/harnesses/ask-user-remote/README.md) | Orchestration | Captures stock `pi-ask-user` and registers the default `ask_user`; with `user-remote` live it races local UI against the Hermes bridge, otherwise it is stock local behavior | Fleet Core (`just fleet`) |
| [damage-control-continue](../.pi/harnesses/damage-control-continue/README.md) | Safety | Fleet Core safety harness; guards default Pi, Hub, native children, and Herdr Pi peers. Blocks feed back without aborting the turn; protected paths support explicit approval, while dangerous command patterns remain non-exemptible | `just fleet` |
| [coms](../.pi/harnesses/coms/README.md) | Messaging | Peer-to-peer messaging between agents on one machine, composed with Fleet Core safety and utilities | `just fleet peer <name>` |
| [Hermes local monitor transport](../.pi/agent-fleet/hermes/README.md#local-agent-hub-monitor-integration) | Optional local companion | Owner-only discovery + Unix socket for agent-hub snapshots, cursor output, and exact-generation cancellation; consumed by a separate local Hermes client | Set the two monitor environment variables, then run a Herdr topology such as `just fleet --herdr` |

Each extension directory has its own `README.md` with the full description, command/tool
surface, requirements, and per-extension upstream changes.

### Migration: retired hard-stop harness

The former `.pi/harnesses/damage-control/` hard-stop harness and its standalone recipe
are retired. Refresh pi harnesses with `agent-fleet setup`: removal is bound by
the ownership rule, so only an unchanged, recorded copy
goes — user-modified and unowned copies are preserved, and the managed `justfile` region
is refreshed without touching recipes outside the sentinels. Use `damage-control-continue` for standalone and
Agent Hub safety; missing child safety now fails closed instead of falling back or spawning
unguarded.

### Harness version footer and provenance

The three persistent-UI harnesses — `agent-hub`, `coms`, and
`damage-control-continue` — each register `agent fleet v<version>` on one shared status key. In pi's
default status footer, that shared key gives a supported stack exactly one version instead of one
copy per harness. `agent-hub` replaces the default footer: it does **not** consume that status
key. Its custom footer reads its own adjacent stamped manifest and renders one local version
first — `agent fleet v<version> · <model><thinking>` — so an agent-hub stack also displays the
version exactly once.

The `agent fleet` half of that label is an [OSC 8](https://gist.github.com/egmontkob/eb114294efbcd5adb1944c9f3cb5feda)
terminal hyperlink to the project homepage, so a click in a terminal that supports hyperlinks
(Ghostty, iTerm2, WezTerm, Kitty, VS Code, GNOME Terminal, tmux 3.4+) opens the repository. It is a
terminal-level link, not a TUI control: pi has no mouse tracking, so a click cannot open an
in-process overlay — the URL goes to the OS opener. Terminals without OSC 8 support render the
label unchanged, and pi's `visibleWidth`/`truncateToWidth` strip OSC sequences, so the link costs no
footer columns. Set `AGENT_FLEET_NO_LINKS=1` to fall back to a plain label on multiplexers that
mangle unknown OSC sequences (GNU screen, tmux before 3.4).

The shared version status is independent of mutable owner status: for example, a
Damage-Control violation can replace its own safety message without overwriting the version
entry. The canonical value is the root `package.json` version. During a release,
`bin/sync-harness-versions.js` stamps that value into each adjacent persistent-harness
`package.json` after the root bump and before lockfile finalization and snapshotting. Each
harness keeps a local `version.ts` provenance reader so copied or symlinked harness directories
resolve their adjacent stamp rather than the launch directory. That local provenance does not
make a harness self-contained: copied target harnesses still require the existing full
`.pi/harnesses/` dependency installation described in [Setup](#setup).

### `agent-hub` components

`agent-hub` is the consolidated orchestration harness. It replaces the retired standalone
`agent-team` recipe and absorbs the day-to-day pieces that previously required separate
harnesses:

- **One operator** — bare `just fleet` starts the operator with direct coding tools and delegation
  to the three runtime roles, `researcher`, `reviewer` and `editor`, each assignment carrying
  practices that add method and expected evidence, never authority (see
  [roles and practices](agents.md)). Native teams were removed in 2.3.0. The former orchestrator work mode,
  `/af-work-mode` and **Alt+M** were removed; `--work-mode` is ignored with a warning. Dispatch and research counts are usage, never a per-turn allowance. During a pending task transition, `get_assertions` can report the current task’s status repeatedly without binding the input or counting as a diversion. `set_risk_scope`, `propose_goal` and `ask_user` remain available. Other tools, including edits and agent launches, are refused until binding; a second diversion stops the turn, and the fence survives resume. Research and nested delegation are the same for every task; risk and scope come from `set_risk_scope`. All Hub slash commands remain registered; capability-off actions
  refuse actionably.
- **Durable requests** — each operator turn runs in a separate Pi Durable host and is recorded:
  a message typed meanwhile steers it, `/hub-stop` stops it, `/hub-reconcile` closes an
  interrupted one without replaying it, and `just fleet --fleet-session <id>` continues the session
  ([Durable Hub](durable-hub.md)).
- **Hub goal** — `/af-goal`, `propose_goal` and `pause_goal`: a human-confirmed completion
  condition whose checklist stays above the prompt; after every request the Hub checks recorded
  state and continues on its own ([hub-goal.md](hub-goal.md)).
- **Operator line and Fleet widget** — below the editor, one operator line shows what the
  operator's turn is doing (its mark `⬘ ⬗ ⬙ ⬖` turns only while something runs), then a read-only
  strip that lists every working agent that fits as branches under the operator (at most a third
  of the terminal height) whenever any agent is running. Neither takes input or has a show/hide
  shortcut, so every key stays with the prompt; use **`Alt+A`** for interaction.
- **Fleet Dashboard** — **`Alt+A`** or `/af-agents-list` opens a
  full-screen dashboard of the roles and their parallel instances, delegates, currently running research
  helpers, and coms peers, with the coms pool panel pinned to the bottom. Live research helpers never appear in the
  main dispatcher view; they vanish from the dashboard on every terminal outcome while their
  session/findings files and `/af-agents-history` records remain. The dashboard supports row
  detail, filtering, finished-row visibility, confirmed kills, and a confirmed specialist restart.
  In local row detail, **`m`**
  opens a visible inline full-screen picker over the logs, selects from every model currently
  available in Pi, and applies it to the next specialist, research, or nested-delegate run without
  interrupting current work. See the
  [agent-hub README](../.pi/harnesses/agent-hub/README.md#fleet-dashboard-and-detail) for
  keys and action semantics.
- **Role delegation** — `dispatch_agent` for `reviewer` and `editor` assignments with
  `practices`, `parallel: true` instances and `after: [...]` dependencies. Read-only investigation
  runs the `researcher` through dispatcher-invoked `spawn_research` (distinct questions in parallel)
  and the specialists' `NEEDS_RESEARCH:` pipe; dedicated research lifecycle slash commands are not
  registered. See [dispatch examples](agents.md#dispatch-examples).
- **Verification Contract** — the dispatcher owns a ledger of checkable acceptance assertions
  built before any editor runs, via the `set_assertions` / `update_assertion` tools. Each
  assertion is tagged (`test` | `runtime-ui` | `code-grep` | `manual`) and advanced only on
  *proven with evidence*; the ledger persists to `.pi/agent-sessions/assertions.json` (wiped at
  session start like `findings/`) and shows a one-line status, keeping the contract out of the
  dispatcher LLM context. It kills the parity failure (exemplar shipped, siblings missed) by
  requiring a parity/touchpoint inventory for "behave like" requests and runtime proof for UI
  assertions — see the [`orchestration-verification`](../skills/orchestration-verification/SKILL.md)
  skill, which the Hub operator follows. Advisory in this phase (surfaced, not a hard
  dispatch refusal).
- **Operator controls** — `/af-zoom` timeline inspection plus child-agent kill/restart controls. `/af-context` is a separate read-only full-screen context-budget view: provider totals/cache fields are authoritative, component estimates are labelled heuristic or provider-scaled, stable prompt and volatile-state cost are separated, loaded-but-excluded and inactive packs visibly cost zero, and fleet members use separate model-window denominators. It never reveals or persists raw prompts, schemas, conversation content, error bodies, or compaction summaries.
- **Automatic capability packs** — no activation command is needed. Intent, pending work, and runtime state resolve the model-visible tools before the turn; readiness alone does not make coms/Herdr visible. Ambiguous fleet, peer, or workspace use asks once before its first side effect. The compact pack is transient when explicitly requested; ordinary task packs persist until a confirmed goal starts a new task. Managed children receive selected replacement prompts/manifests (`--no-skills` and `--no-context-files` where applicable), not inherited global context.
- **Usage without continuation quotas** — dispatch, research and review counts and active time stay visible per turn and task, but authorized work never stops for a budget renewal. The watchdog supervises repeated work; genuinely different work starts with a new goal the human confirms. Active-time clocks exclude human wait time.
- **Damage-control + ask_user by default** — `just fleet` and `just fleet --no-coms` load the
  `damage-control-continue` safety harness and `ask-user-remote` before `agent-hub`, so the
  dispatcher's tool calls are checked against the rules file and the `askUserAvailable` probe sees
  `ask_user`. A blocked call feeds back and the turn keeps going rather than aborting. `agent-hub` also
  re-loads `damage-control-continue` into every native specialist, research helper, and nested
  delegate (via an explicit `-e` that survives `--no-extensions`). Protected-path access can be
  granted at runtime: `/af-allow <pattern> [turn|session]` in the hub pre-authorizes, a parent-session
  block opens an approval dialog, and a headless child escalates to the hub. Protected deletion
  offers only deny/once. The approval dialog identifies the request by its opaque reference and tool. It shows a safe target or command, not edit/write contents. A withheld target cannot receive an expanded grant; chat consent does not authorize any call. Denial and
  timeout fail closed without aborting the child turn. Destructive bash patterns are never exemptible,
  and a missing continue harness refuses child dispatch. Publishing commands (`git push`,
  `npm`/`pnpm`/`yarn`/`bun publish`, `changeset publish`, `gh release create|upload|edit`) need a
  one-call approval every time; the `release` practice prepares a release but never publishes.
- **Embedded coms** — peer discovery, `coms_list` / `coms_send` / `coms_get` / `coms_await`,
  `/af-handoff`, and peer-as-subagent flows.
- **No-coms mode** — `just fleet --no-coms` keeps direct operator work, native delegation,
  research helpers, and controls, but starts without embedded coms. `/af-handoff`
  remains registered and explains why it cannot run. Legacy `--solo` maps to this flag with a warning.
- **Optional Hermes local monitor transport** — uses `AGENT_FLEET_PROFILE_ID`, the absolute
  `AGENT_FLEET_MONITOR_RUNTIME_DIR`, and the Herdr `HERDR_WORKSPACE_ID` and `HERDR_PANE_ID`
  required to establish its stable hub identity. It is a source-owned, local-only transport—not a
  Hermes SDK task/lifecycle RPC or a bundled plugin—and fails closed without validated owner-only
  discovery, lease, token, and socket state. Follow the
  [Hermes integration guide](../.pi/agent-fleet/hermes/README.md#local-agent-hub-monitor-integration) for startup,
  wire examples, cancellation semantics, and reconnect behavior.

#### Context recovery troubleshooting

The Hub operator's conversation lives in its Durable store and is compacted by Pi Durable in the
host when the next model request would exceed the model's window minus the reserve from Pi's
compaction settings. Ask for a compaction at once with `/hub-compact [instructions]` or `/compact`.
Use `/af-context` to see the stable prompt and schema cost every request carries. Specialists and
research helpers keep their own 60% / 70% / 80% pressure recovery
([context continuity](system1-context-continuity.md)).

To continue a Hub after closing it, run `just fleet --fleet-session <id>` (the Hub prints the line);
Pi's `/resume` and session flags do not reopen a Hub. **Never edit, truncate, reorder, or
synthesize store or session entries to recover**; close an interrupted request with
`/hub-reconcile <requestId>` after inspecting what it did.

A continued session gets every installed role again; there is no team to resolve. A session saved
in the removed orchestrator work mode continues as the operator with a one-time notice.

### Runtime axes and explicit routing

The roles and the peer topology are independent:

```bash
just fleet                                      # operator with the three roles
just fleet --herdr --project af                 # one Hub pane in Herdr
just fleet peer claude-reviewer --runner claude-code --read-only --project af
                                                # one peer beside it
```

A **role** runs as a local headless Pi child; a **peer** is a separate long-lived Pi or Claude Code
process registered over coms, usually in a sibling Herdr pane. `.pi/agents/dispatch-policy.yaml`
routes by role, with `peer:` naming the coms address (`reviewer: { peer: claude-reviewer, prefer:
coms, fallback: native }`). When that read-only Claude reviewer is live, `dispatch_agent`'s
`backend: "native"` still forces the local Pi child, `backend: "coms"` requires that peer with no
native fallback, and `backend: "auto"` follows the policy. A read-only role reaches only a peer
started with `--read-only`, and a reviewer route never reaches a peer that changed a file in the
review's scope ([peers serving a role](agents.md#peers-serving-a-role)).

Inside a Herdr-backed Hub, `herdr_spawn_peer({ name: "claude-reviewer", runner: "claude-code",
read_only: true })` creates a sibling pane, locks it to the Hub project, and waits for coms
readiness; its settings are its parameters. Then use `coms_send` + `coms_await`, or `/af-handoff
claude-reviewer`. These actions need a running Herdr server and/or ready coms as appropriate; the
commands stay registered and explain missing capability. Arbitrary pane commands use the separate
`herdr_spawn_pane` tool, meant for auxiliary processes such as watchers or servers.

---

## Two browser stacks — when to use which

This repo ships **two** ways to drive a browser from a pi agent. They are complementary, not redundant — the axis that separates them is the **tool model** (and where they can run), not just headless-vs-headful, since both can do either:

| | `playwright-cli` | `chrome-devtools-mcp` |
|---|---|---|
| Tool model | CLI over **Bash** (no tool schemas in context) | live `chrome_devtools__*` MCP tools |
| Strength | headless, parallel named sessions, background automation, scraping, token-efficient | interactive headful debugging, live DOM/console/network, performance traces |
| Where it runs | a dispatched **editor** (it has Bash and survives `--no-extensions`), a peer, or the main session | the main session (`just fleet --browser`) or a **Pi coms peer** (every non-read-only Pi peer loads it) |
| Skill | `.pi/skills/bowser/` | `skills/browser-testing-with-devtools/` |

Both serve the `browser-debugging` practice, which carries the method and expected evidence
([practices](agents.md#practices)). The retired `bowser` and `web-debugger` personas map to a
`researcher` with `browser-debugging` for observation or diagnosis, and an `editor` with the same
practice for stateful interaction, test artifacts or scoped changes.

**Policy:**

- **Automated / CI / background / parallel runtime-UI evidence** → an `editor` with
  `browser-debugging` driving headless `playwright-cli` over Bash; name the `.pi/skills/bowser/`
  skill in the task. This is what the operator delegates to close `runtime-ui` acceptance
  assertions.
- **Interactive debugging of a running dev app** → headful `chrome-devtools-mcp`, on the main
  session (`--browser`) or a Pi coms peer.
- **Manual visual inspection / login flows** → `chrome-devtools-mcp` headful, or attach to an existing Chrome.
- **Always require runtime evidence** — snapshot + console + network before/after a critical interaction; a screenshot only for visual/layout confirmation.

Why `chrome-devtools-mcp` needs a peer or the main session: its `chrome_devtools__*` tools come
from the `chrome-devtools-mcp` extension, and agent-hub spawns subagents with `--no-extensions`, so
a dispatched child would not have those tools. A Pi coms peer is its own pi process; every Pi peer
started with `just fleet peer <name>` or `herdr_spawn_peer` loads the extension, except a
`--read-only` one, and a long-lived peer maps naturally onto one persistent live browser.
`playwright-cli` has no such constraint because it only needs Bash + the binary on PATH; a
read-only `researcher` has no Bash, so it reports which check an editor must run.

## One peer at a time — `just fleet peer`

Each peer starts on its own; there are no peer groups and no declaration file (peer groups,
`.pi/agents/peers.yaml`, `just fleet team <name>`, team snapshots and resume were removed in 2.3.0).
A peer's settings are its flags — `--runner pi|claude-code`, `--persona <p>` / `--no-persona`,
`--model`, `--read-only`, `--env-file` — so the same command always produces the same peer:

```bash
just fleet peer claude-reviewer --runner claude-code --read-only --project af
just fleet peer scratch-reviewer --runner claude-code --model opus --project af
just fleet peer scout --persona researcher --read-only --project af   # read-only Pi persona peer
just fleet peer browser-lab --persona editor --project af            # Pi persona peer + devtools MCP
just fleet peer nick --here --project af                        # this terminal, not a pane
just fleet peer anything --runner claude-code --dry-run         # print the plan, touch nothing
```

**The name decides the shape of the peer** — one verb, three launchers:

| The name (or `--persona`)… | Peer | Recipe |
|---|---|---|
| matches a role or persona file (`agents/`, `.claude/agents/`, `.pi/agents/personas/`) | that guarded persona peer + Chrome DevTools MCP | `_peer` |
| … with `--read-only` | the same persona with `read,grep,find,ls` only, no MCP servers and no extra extension; it declares `read_only` | `_peer-read-only` |
| matches nothing | Fleet Core + coms + Chrome DevTools MCP under that identity, no persona | `_fleet-peer` |
| `--runner claude-code` | interactive Claude Code + its coms bridge in one pane (`--read-only`: `Read,Grep,Glob`, MCP off) | `_claude-peer` / `_claude-peer-read-only` |

The no-persona row is what this command meant before pane placement existed, and it is the
only shape that accepts raw pi arguments — everything after `--` goes to pi verbatim
(`just fleet peer nick --here -- --session /path/to/session.json`). Note that the
persona-by-name rule can change what an existing invocation means: `agents/reviewer.md`
exists, so `just fleet peer reviewer` is the reviewer persona peer. `--no-persona`
forces the plain Fleet Core shape back. A read-only launch needs a persona or
`--runner claude-code`.

- **Placement** — by default the peer gets its own pane: run inside a herdr pane and it
  splits *that* pane (`--direction right|down`); run outside herdr and it creates a
  single-pane workspace labelled `<worktree-tag>-peer-<name>`, refusing to clobber an
  existing one. `--here` runs it in the calling terminal instead.
- **Field resolution** — explicit flag → a convention default (the same-named persona when
  one exists). Nothing is read from a declaration file.
- **Nothing is silently dropped** — a flag that cannot apply to the resolved shape is an
  error, not a no-op: `--browser` or `--extensions` (every Pi peer already loads Chrome
  DevTools MCP), `--persona` on a Claude Code peer, `--read-only` on a no-persona Pi peer, a
  mistyped flag, or a pi flag that forgot its `--` separator.
- **`--project` matters** — the flag form is `--project af`;
  `project=af` is a `just` variable override and is silently ignored, leaving the peer
  in the shared `default` pool.
- **Readiness** — a pane launch waits (bounded) for the peer to register in the coms pool
  and exits non-zero with the pane's last output if it never does. A peer that missed
  the window has failed to start, not started slowly.

Pure logic in `.pi/agent-fleet/scripts/lib/peer-launch.ts` (under `node --test`); the herdr wiring is
`.pi/agent-fleet/scripts/peer-launch.ts`. Inside a hub session the equivalent is the `herdr_spawn_peer`
tool, which shares the same command builder and readiness policy.

## Environment variables

The `justfile` sets `dotenv-load`, so a `.env` file at the repo root is auto-loaded
(`.env` is gitignored). Only a few extensions need keys:

| Variable | Needed by | Purpose |
|----------|-----------|---------|
| `PI_CHROME_DEVTOOLS_MODE` | `chrome-devtools-mcp` | `headless` runs Chrome with no UI; anything else (default) is headed |
| `PI_CHROME_DEVTOOLS_BROWSER_URL` | `chrome-devtools-mcp` | Attach to a running Chrome (e.g. `http://127.0.0.1:9222`) instead of launching one |
| `PI_CHROME_DEVTOOLS_USER_DATA_DIR` | `chrome-devtools-mcp` | Persistent Chrome profile path (else the default ephemeral `--isolated` profile) |
| `OPENAI_API_KEY` | `pi-voice-stt` (openai backend) | API key for the OpenAI-compatible transcription endpoint (var name overridable via `provider.apiKeyEnv`) |
| `AZURE_SPEECH_KEY` | `pi-voice-stt` (azure backend) | Azure Speech resource key |
| `AZURE_SPEECH_ENDPOINT` | `pi-voice-stt` (azure backend) | Azure resource endpoint, used when `provider.endpoint` is unset |
| `PI_STT_CONFIG` / `PI_STT_KEYBIND` | `pi-voice-stt` | Override config (inline JSON or path) / the record hotkey (default `alt+s`) |
| `AGENT_FLEET_SPAWN_DELAY` | `_peer` / `_peer-read-only` recipes | Seconds to sleep before launching pi in a fleet pane (set per pane by the Hub's `herdr_spawn_peer`, see below) |

The `chrome-devtools-mcp` server starts once at extension load, so changing its vars needs a pi
restart / `/reload` to take effect.

### Spawn pre-warm/stagger

pi loads its credential store (`~/.pi/agent/auth.json`) once at boot under a short-retry
file lock. When the stored OAuth token is stale, the first pi to boot refreshes it over
the network *while holding that lock*; a sibling pane spawned in the same instant loses
the lock race and comes up with every provider showing **unconfigured**. To dodge this,
the Hub's `herdr_spawn_peer` checks `auth.json` before spawning (only `type`/`expires` are
read — values never leave the process): if an OAuth credential is expired or about to
expire, a pi pane spawned right after another gets `AGENT_FLEET_SPAWN_DELAY` in its pane
env — the `_peer` / `_peer-read-only` recipes sleep that many seconds before launching pi. Fresh tokens mean zero
delay everywhere; `claude-code` runner panes never wait. Pure logic in
`.pi/agent-fleet/scripts/lib/spawn-stagger.ts` (under `node --test`).

---

## Supporting data

These ported files are runtime dependencies of the extensions above:

- **`agents/`** — the three role definitions (`researcher.md`, `reviewer.md`, `editor.md`) in
  pi's frontmatter format. Read by `agent-hub`, which applies the code-owned role ceiling; see
  [roles and practices](agents.md).
- **`.pi/agents/`** — pi YAML configs only (`dispatch-policy.yaml`, `model-profiles.yaml`,
  `voices.yaml`), plus `personas/` where setup installs the role files. `teams.yaml` and
  `peers.yaml` were removed in 2.3.0.
- **`.pi/damage-control-rules.yaml`** — the destructive-command / protected-path rule set
  for `damage-control-continue`.
- **`.pi/skills/bowser/`** — a pi-runtime skill for headless Playwright browser
  automation, used by an editor with the `browser-debugging` practice. Kept separate from the core
  engineering `skills/`. It drives the external **Playwright Agent CLI**
  (`playwright-cli`), which is **not** bundled — install it once with
  `npm install -g @playwright/cli@latest` (deterministic setup checks for it when
  the bowser skill is selected). Docs: <https://playwright.dev/agent-cli/installation>.
- **`docs/pi-specs/`** — the original design specifications: `agent-forge` (now consolidated
  into `agent-hub`), `agent-workflow` (retired `agent-chain`), and `damage-control`.

---

## Upstream changes

What changed relative to `disler/pi-vs-claude-code`:

- **Theme code removed.** Every ported harness imported `applyExtensionDefaults` from a
  shared `themeMap.ts`. That import and its `session_start` call site were stripped from
  the ported files; `themeMap.ts` and the 11 `.pi/themes/*.json` palettes are not ported.
  Extensions render against pi's active theme.
- **Layout converted.** Flat `extensions/<name>.ts` files became
  `.pi/harnesses/<name>/index.ts` directories, each with its own `package.json` and
  `README.md`. They live under `.pi/harnesses/` — *not* `.pi/extensions/` — because pi
  auto-discovers and loads everything in `.pi/extensions/`, while harnesses must be loaded
  explicitly through recipes (with `damage-control-continue` + `ask-user-remote` before
  `agent-hub` as the supported stack).
- **Tooling switched to npm.** `bun` / `bun.lock` are not used; the `justfile` recipes
  point at the new paths and use npm.

### Not ported

- The `pure-focus`, `theme-cycler`, and `cross-agent` extensions.
- `themeMap.ts` and all 11 `.pi/themes/*.json` theme palettes.
- The Claude Code `statusLine` config and `status_lines/status_line.py`, and the
  `plan_w_team.md` command (it depended on team-agent files absent from the source).

### A note on `.pi/settings.json`

Upstream shipped a `.pi/settings.json` that only set the (now-stripped) theme and
registered a prompt directory. This repo already keeps pi prompts in the standard
`.pi/prompts/` location, so no `.pi/settings.json` is shipped — it would carry nothing
useful.
