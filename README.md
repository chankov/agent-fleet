# Agent Fleet

<p align="center">
  <img src="https://raw.githubusercontent.com/chankov/agent-fleet/main/docs/assets/branding/agent-fleet-logo-dark-v2.png" alt="Agent Fleet" width="200">
</p>

[![npm](https://img.shields.io/npm/v/%40chankov%2Fagent-fleet)](https://www.npmjs.com/package/@chankov/agent-fleet)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![runtime](https://img.shields.io/badge/runtime-pi-8A2BE2)](#quick-start)
[![models](https://img.shields.io/badge/models-bring%20your%20own%20subscriptions%20%2B%20local-2ea44f)](#bring-your-own-subscriptions--and-your-own-gpus)
[![desktop](https://img.shields.io/badge/Hermes-Desktop%20plugin-ff6a00)](#watch-the-fleet-from-your-desktop--the-hermes-plugin)

**Run coding agents in parallel and keep talking to the dispatcher.** Agent Fleet runs on [Pi Durable](docs/durable-hub.md#agents-work-in-the-background). The operator can take your next request while subagents work in the background.

![A Pi reviewer and a Claude Code peer review different commits. The user asks for two more summaries, then the operator becomes free while the Pi reviewer keeps working.](docs/assets/agent-hub-parallel.gif)

*Watch the status line above the reviewers. A follow-up during a turn steers the operator at its next tool result. Once it reads `operator free`, you can start another request.*

The operator assigns work to three roles — `researcher`, `reviewer`, and `editor` — under a Verification Contract. Each assignment can draw on 11 engineering practices. Agents exchange messages over coms, and you can follow their progress in tiled [herdr](https://herdr.dev) panes or the **Hermes Desktop panel**.

Three things make it unusual:

1. **You run it on the subscriptions you already pay for** — Codex/ChatGPT, GitHub Copilot, Claude, Ollama — mixed *inside one fleet*, alongside models running locally on your own GPU. [How ↓](#bring-your-own-subscriptions--and-your-own-gpus)
2. **The dispatcher never drowns.** Research output, subagent dumps and specialist chatter stay *out* of the orchestrator's context window — on disk, behind file paths. [How ↓](#agent-hub-a-thin-context-dispatcher-for-pi)
3. **You can actually see it.** Tiled panes in [herdr](https://herdr.dev), a live session panel in **Hermes Desktop**, and questions relayed to your **phone** when an agent needs a human. [How ↓](#watch-the-fleet-from-your-desktop--the-hermes-plugin)

> **One coding agent: pi.** Everything installs for pi and nothing else. Claude Code appears throughout this README as a **coms peer** — a real Claude pane bridged into the fleet to answer other agents' questions and run cross-model review. That is its whole role; it is not an install target. [The bridge ↓](docs/claude-code-coms-bridge.md)

---

## The fleet at a glance

```mermaid
flowchart TD
    You(["<b>You</b><br/>terminal · desktop · phone"])

    subgraph Control["Control surfaces"]
        Herdr["<b>herdr</b><br/>Hub and peer panes<br/>presence"]
        Desktop["<b>Hermes Desktop plugin</b><br/>live session panel<br/>who is blocked · what it is doing"]
        Phone["<b>Hermes relay</b><br/>hub questions → Telegram<br/>answer from anywhere"]
    end

    Hub["<b>agent-hub</b> — thin dispatcher on Pi Durable<br/>owns the Verification Contract on disk"]

    subgraph Roles["Runtime roles + practices"]
        Specialists["<b>editor</b> · <b>reviewer</b><br/>planning · implementation · testing<br/>independent-review · security · release …"]
    end

    Research["<b>researcher</b> — read-only<br/>findings go to disk, never to the dispatcher"]
    Coms["<b>coms</b> — peer data plane<br/>pi ⇄ pi ⇄ Claude Code panes"]

    You --> Control
    Control --> Hub
    Hub --> Specialists
    Hub --> Research
    Specialists --> Research
    Hub <--> Coms
    Specialists <--> Coms
    Coms --> Desktop
```

| Layer | Job |
| --- | --- |
| **[agent-hub](#agent-hub-a-thin-context-dispatcher-for-pi)** | One **pi** runtime — direct operator work or thin-context orchestration under a Verification Contract. Each operator turn is a [Pi Durable](docs/durable-hub.md) request: recorded, never replayed after an interruption, continued after a restart; human-confirmed [goals](docs/hub-goal.md) drive it to done |
| **[herdr](https://herdr.dev)** | Fleet control plane — Hub and peer panes, presence |
| **coms** | Peer data plane — bidirectional messaging between agents (including Claude Code panes) |
| **[Hermes Desktop plugin](#watch-the-fleet-from-your-desktop--the-hermes-plugin)** | Live fleet panel in the Hermes desktop app — every session, its state, what it is doing, and who is waiting on you |
| **[Hermes relay](docs/coms-hermes-bridge.md)** | Remote human control — relay hub questions to your phone and answer them there |
| **[Codex native voice workflow](docs/fleet-native-voice.md)** | Local named Fleet connections and addressed actions through the native MCP interface |
| **[Skills](docs/skills-catalog.md) + [roles and practices](docs/agents.md)** | Lifecycle discipline — how to spec, plan, build, verify, review, and ship |

---

## Quick Start

For a separate Fleet workspace and session-scoped `--worktree` selection, see
[the worktree targeting guide](docs/session-worktree-targeting.md).

### Install into a repository

Requirements: Linux or macOS (x64 or arm64) for the Hub, Node.js 22.19 or newer, and Pi. A working
sandbox (`bwrap` on Linux, the built-in `sandbox-exec` on macOS) enables editors, reviewer shells and active checks. `just fleet deps` installs the pinned Pi and Pi Durable
1.11.0 the Hub runs on. See [Durable Hub](docs/durable-hub.md#requirements).

From the **target repository**. The first install goes through `npx` — `just
fleet` does not exist yet, because the managed justfile region is one of the
things setup writes:

```bash
cd ~/projects/my-app
npx @chankov/agent-fleet@latest setup
```

In a real TTY that opens the installer: pick **Default**, **Full**, or **Full + all features**, edit the exact feature snapshot, read the reconciliation plan, then explicitly answer `yes` once. The third choice stores `preset: "full"` plus today's platform-compatible feature values; later releases never auto-enable newly added features. For automation, name the selection and consent:

```bash
npx @chankov/agent-fleet@latest setup --preset default --features none --yes
```

**Default** is the stable Fleet Core selection; it creates neither `.claude/` nor voice configuration. **Full** keeps its existing stable platform-applicable catalogue semantics and may install the recorded Claude Code coms bridge. File installation is not a readiness claim: the final report distinguishes missing/unverified runtime dependencies and points to `just fleet deps` and `just fleet doctor`. The lifecycle requires no coding agent or model.

Setup writes files but never runs commands, so finish with the npm steps it
deliberately skipped — the workspace is not launchable until they run:

```bash
just fleet deps     # npm install in .pi/extensions, .pi/harnesses (incl. Pi + Pi Durable 1.11.0), and scripts
just fleet doctor   # exit 0 = nothing to repair
just fleet config   # read-only JSON report; inside a session: /af-config or Alt+,
```

Then start a fleet:

```bash
just fleet                                      # Hub/operator with the editor, researcher and reviewer roles
just fleet --herdr --project af                 # the same Hub in a one-pane Herdr workspace
just fleet peer claude-reviewer --runner claude-code --read-only --project af
                                                # one addressable peer in a pane of its own
just fleet --fleet-session <id> --project af    # continue a Hub conversation; the Hub prints this line
```

Inside the Hub, type a task and the operator works on it. `/af-goal <condition>` sets a goal the
Hub keeps working toward on its own after you confirm it. A message typed while the operator works
steers the running turn; `/hub-stop` stops it.

### Deterministic flows and branch maintenance

The optional workflow runtime runs code-owned, headless graphs separately from the interactive Hub. A run needs a clean tree and stays on the current branch. Add `--branch` to run it on a new `flow/<name>-<runId>` branch instead; only such a branch records where it should merge back:

```bash
just flow scout "where is authentication configured?"
just flow quality
just flow build-test "add the validated endpoint"            # on the current branch
just flow build-test --branch "add the validated endpoint"   # on a new flow branch
```

Completed flow branches have a numbered Worktrunk-backed selector:

```bash
just flow cleanup       # show branches and prompt for a number
just flow cleanup 1     # safely remove empty or integrated selection 1
just flow merge         # show branches and prompt for a number
just flow merge 2       # squash-merge accepted selection 2, then remove it
```

Dirty worktrees and rejected runs are not merged. See the [workflow guide](docs/workflows.md#clean-up-and-merge-flow-branches) for full branch selectors, `--target`, explicit `--discard`, and non-interactive `--yes`.

### Updating

A pi session prints a banner when a newer version is published. Your preset and
features live in `.ai/agent-fleet.json`, so a plain `setup` reconciles to the
selection you already made:

```bash
just fleet setup --dry-run    # preview: what changes, what gets overwritten
just fleet setup              # apply; shows the plan and asks once
just fleet deps               # if the plan skipped the npm steps
just fleet doctor
```

> **`setup` reconciles toward the package.** A shipped artifact you edited in
> place is refreshed and your edit is overwritten — no prompt. Customize through
> `.ai/agent-fleet-overrides.md`, which no lifecycle command touches. If *both*
> you and the new version changed the same file, setup exits `3` having written
> nothing; re-run with `--on-conflict theirs` or `--on-conflict ours`.

`pi update --extensions` updates pi's own extensions only — never this installer
or what it wrote. `just fleet install` was removed; use `setup` or `deps`.

| Lifecycle command | What it does |
|---|---|
| `npx @chankov/agent-fleet setup` | Reconcile to the Default/Full desired state and named features |
| `npx @chankov/agent-fleet doctor` | Read-only diagnostics; `--fix` repairs explicit findings |
| `npx @chankov/agent-fleet uninstall --all --yes` | Remove unchanged recorded artifacts while preserving human configuration |

`just fleet setup`/`doctor`/`uninstall` are thin wrappers over
`npx @chankov/agent-fleet@latest` for a workspace that already has the justfile.
`just fleet uninstall --yes` removes its own launcher last, so reinstall
afterwards with the package CLI.

Full reference: [docs/npm-install.md](docs/npm-install.md) and the
[major-release migration matrix](docs/MIGRATION-agent-fleet.md).

<details>
<summary><b>Other install paths</b> — git clone, pi details</summary>

**Git clone** — best for skill authors and contributors:

```bash
git clone https://github.com/chankov/agent-fleet.git && cd agent-fleet
node bin/cli.js setup --workspace ~/projects/foo --preset default --features none --yes
```

`setup` reconciles the workspace to the recorded desired state. This
`node bin/cli.js` command is for source-checkout development; use the
`npx @chankov/agent-fleet@latest setup` package command above for a new
repository. CLI selections are ephemeral over an existing
`.ai/agent-fleet.json` unless `--save-desired` is explicit. Symlink installs
exist only inside an agent-fleet checkout, where editing an artifact is meant
to edit the source.

If an older `.ai/agent-fleet.json` contains a retired feature such as
`codex-remote` or `chatgpt-client` (even `false`), setup shows the exact setting removals and asks
for separate approval before continuing. It preserves other settings, never
enables a replacement automatically, and saves the original beside the
config as `agent-fleet.json.backup-<unique-id>` before an atomic replacement.
The approved repair remains even if you cancel the subsequent setup plan.
Unknown features, malformed JSON, and unsupported schemas require manual repair.
`setup --dry-run` shows the repair proposal only, without writes; rerun after
repair to preview the full setup plan. For automation, explicitly approve with
`setup --yes --repair-config`; `--yes` alone does not authorize config repair.
`--features` remains an exact, whitespace-trimmed selection, not an additive option. First-time voice automation must also name `--stt-provider openai|groq|azure`; the installer asks only for provider/env-variable names, never secret values. A valid existing `.ai/stt.json` is preserved byte-for-byte, including unknown human-owned fields; replacement requires an explicit provider selection plus normal plan approval.

**pi details** — the package bundles `pi-ask-user` (interactive `ask_user` + skill); lifecycle commands load from `.pi/prompts/`, and Fleet Core explicitly loads its deterministic utility extensions from `.pi/extensions/`. Browser and voice remain opt-in: select the setup feature, then use `just fleet --browser` or `just fleet --voice`; the selectable harnesses live under `.pi/harnesses/`. See [docs/pi-setup.md](docs/pi-setup.md) and the [pi extension catalog](docs/pi-extensions.md).

</details>

Versioned with [semver](https://semver.org) — [CHANGELOG.md](CHANGELOG.md) · [docs/npm-install.md](docs/npm-install.md).

---

## Bring your own subscriptions — and your own GPUs

**There is no Agent Fleet API key.** Every agent in the fleet declares which model it wants, and pi resolves that against whatever providers *you* are already signed in to. A single fleet routinely mixes several at once — that is the normal configuration, not an edge case.

| Where the tokens come from | Looks like | Who uses it in a fleet |
|---|---|---|
| **ChatGPT / Codex subscription** | `openai-codex/gpt-6.3-astra`, `openai-codex/gpt-6.2-sol` | The `editor` defaults to Astra and uses Sol for architecture, documentation and release |
| **Anthropic API** | `anthropic/claude-opus-5-6`, `anthropic/claude-sonnet-5-6`, `anthropic/claude-haiku-5-5` | Common override for the `editor` / `reviewer` roles |
| **Claude subscription** | a real **Claude Code pane**, bridged in as a first-class coms peer | a read-only `reviewer` peer — cross-model review |
| **Ollama — cloud *or* local** | `ollama/glm-5.2:cloud`, `ollama/minimax-m3:cloud`, or a model on your own box | Overflow capacity and cost control |
| **Anything else pi can address** | local MLX / llama.cpp / LM Studio weights; bundled `local-full` and `local-workers` use `omlx/Qwen4-35B-A3B-4bit` |

Two consequences worth spelling out:

- **Cross-model review is the point, not a party trick.** An `editor` on one lab's model and a `reviewer` on another's catches what a single model rationalizes past. A read-only **Claude Code peer** (`claude-reviewer`) serves exactly this: the Hub operator dispatches a reviewer to it with `backend: "coms"`, or asks it directly over coms.
- **Cost lives on a ladder, not a switch.** Each role declares a default plus a switch list over a three-tier policy — *deep reasoning / workhorse / fast recon* — and can pick a different model per practice (`practice_models:`), swappable at runtime per role or practice (`/af-agent-model editor`, `/af-agent-model editor.planning`) or fleet-wide (`/af-models <profile>`). From Fleet Detail (`Alt+A`, Enter), **`m`** can choose any model Pi currently reports as available for that local specialist, research helper, or nested delegate's next run. From Fleet Dashboard itself, **`m`** opens a source/target picker that saves a session-wide substitution for current and future spawns; bare `/af-agent-models-substitute` opens that same flow. Recon sweeps run on the cheap tier or on your own hardware; only synthesis and verdicts spend the expensive one.

```bash
/af-models local-workers                          # switch every role to a profile
/af-agent-model editor.planning                   # pick the model the editor plans with
/af-agent-models-substitute                         # visually pick a session-wide source → target mapping
/af-agent-models-substitute openai-codex/gpt-6.2-sol ollama/glm-5.2:cloud   # same operation, direct form
```

Per-project defaults live in `.ai/agent-fleet-overrides.md` — see [docs/agent-fleet-setup.md](docs/agent-fleet-setup.md).

---

## Watch the fleet from your desktop — the Hermes plugin

Once a fleet is more than two agents, "is anything waiting on me?" stops being answerable by looking at panes. **`agent-fleet-herdr`** is an in-repo **Hermes Desktop** plugin that answers it: a live panel of every Agent Fleet session, grouped by project, sorted so that **the agent blocked on a human is at the top**.

![The Agent Fleet panel in Hermes Desktop, listing seven live sessions in one project with their models, context use and uptime, beside the chat that started them](docs/assets/hermes-desktop-agent-fleet-panel.png)

**What the panel gives you**

- **Every session, not every pane.** The list is built from the coms registry, so an agent that left its herdr pane still shows up — as `detached`, which is a different fact from "gone".
- **A toast when something needs you.** `needs_answer` (an agent blocked on a human for more than 20s), `vanished` (a session that died mid-work), `stale`, `finished` — pushed over a WebSocket, with a poll underneath that never switches off. Optional [Telegram fan-out](docs/hermes-desktop-plugins.md#being-told-instead-of-watching) for alerts that must survive a closed window.
- **What an agent is doing *right now*.** Select a row and the modal reads that agent's own transcript — `bash git rev-list…`, `dispatch_agent editor[implementation]`, `update_assertion` — projected through a per-tool allowlist, never forwarded wholesale.
- **The subagents underneath it.** A hub whose own transcript is idle while three specialists work is exactly the case a naive status panel renders as "nothing happening". Each live child carries a tail of its stdout and a **Cancel** button.
- **One action, and honest disabled states.** `Focus pane` brings the workspace hosting that agent to the front. An action that cannot work right now stays visible with its reason beside it.

![The session modal for an orchestrator: purpose, model, directory, context, queue, uptime and heartbeat, above a live activity tail and the Focus pane action](docs/assets/hermes-desktop-session-modal.png)

### How it connects to Agent Fleet

The plugin reads what the fleet already writes. It adds no daemon to your agents and holds no write door into them.

```mermaid
flowchart LR
    subgraph Fleet["Your running fleet"]
        Agents["pi + Claude Code peers"]
        Registry[("~/.pi/coms/projects/*<br/><b>coms registry</b><br/>who exists")]
        Transcripts[("~/.pi/agent/sessions<br/>~/.claude/projects<br/><b>transcripts</b><br/>what it is doing")]
        HerdrD["<b>herdr</b><br/>what state it is in"]
        Agents --> Registry
        Agents --> Transcripts
        Agents --> HerdrD
    end

    subgraph Hermes["Hermes"]
        API["<b>backend</b> — FastAPI<br/>plugins/agent-fleet-herdr/dashboard<br/>join · watch · project"]
        Pane["<b>Desktop pane</b> — ESM<br/>desktop-plugins/agent-fleet-herdr"]
        API -->|"REST + WS"| Pane
    end

    Registry --> API
    Transcripts --> API
    HerdrD --> API
    Pane -->|"POST focus"| HerdrD
```

- **The coms registry is the filter and the source of truth for *who exists*.** A herdr pane with no registry entry is not an Agent Fleet session and is not shown.
- **herdr says what state each one is in**, joined by the `(project, name)` pair a pane advertises — not by cwd, which a pi pane and a Claude Code pane in the same repo would collide on.
- **The agent's own transcript says what it is doing.** That file is written whether or not anybody is watching, which is why the activity tail also works for a `detached` session no pane hosts.
- **Reads only, except two doors.** `focus` and subagent `cancel` — both re-derived server-side from a fresh snapshot, so a renderer cannot name a target it was not given.

### Install it

**Prerequisites:** Hermes v0.19.0+ (the `hermes` CLI on `PATH`, plus the Desktop app), this repo checked out, and a fleet that has run at least once (so `~/.pi/coms/projects/` exists). [herdr](https://herdr.dev) is optional — without it every row reads `unknown` instead of a live state.

```bash
.pi/agent-fleet/scripts/install-hermes-plugin.sh agent-fleet-herdr
```

That one command backs up `config.yaml`, symlinks **both halves** into the profile (`plugins/` for the FastAPI backend, `desktop-plugins/` for the pane), runs `hermes plugins enable`, and verifies the result — then **prints** the restart steps instead of performing them, because restarting a live gateway is your call:

```bash
# 1. restart the Hermes Desktop app  ← the pane talks to the gateway Desktop spawns for itself
# 2. hermes gateway restart          ← only if the web dashboard / TUI needs the routes too
```

Then start a fleet and open the **Agent Fleet** tab:

```bash
just fleet --herdr --project af    # monitored Hub; add peers with just fleet peer; nothing extra to configure
```

<details>
<summary><b>Options and verification</b></summary>

```bash
.pi/agent-fleet/scripts/install-hermes-plugin.sh agent-fleet-herdr --profile dev   # a non-default profile
.pi/agent-fleet/scripts/install-hermes-plugin.sh agent-fleet-herdr --copy          # no symlinks
.pi/agent-fleet/scripts/install-hermes-plugin.sh agent-fleet-herdr --dry-run       # print, change nothing
.pi/agent-fleet/scripts/install-hermes-plugin.sh agent-fleet-herdr --uninstall
```

Working install: `~/.hermes/logs/gui.log` contains `Mounted plugin API routes: /api/plugins/agent-fleet-herdr/` at Desktop start, and `/capabilities` reports both sources. An empty panel with no error means the enable gate 404'd — that is documented, along with every other failure mode that looks identical from the outside, in the runbook.

</details>

**Deep dive:** [docs/hermes-desktop-plugins.md](docs/hermes-desktop-plugins.md) — the plugin contract, the four rules that cost the most to learn, the full API, and the deliberate limits.

### And on your phone

Separately from the panel, the **Hermes relay** pipes an agent's `ask_user` question — choices intact, not flattened into a message — to Telegram, and races your phone's answer against a local one. Whichever arrives first wins; the fleet keeps working meanwhile.

See [docs/coms-hermes-bridge.md](docs/coms-hermes-bridge.md) and the [screenshots](.pi/agent-fleet/hermes/README.md#integration-in-action).

<details>
<summary><b>Codex native Fleet workflow</b></summary>

Compatible local Codex hosts use the native MCP tools for explicit multi-session observations, instructions and human question actions. The CLI client and its `chatgpt-client` feature are retired; old journals remain historical data, never implicit grants or retry permission. Hermes and Damage Control retain their independent routes. There is no systemd conductor, idle wake, mobile/remote promise, or `just fleet conductor codex` path.

See **[native MCP setup](docs/codex-local-mcp.md)**, **[text/voice workflow](docs/fleet-native-voice.md)** and **[CLI migration](docs/codex-session-bridge.md)**.

</details>

---

## agent-hub: a thin-context dispatcher for pi

Every public Pi Fleet session is one `agent-hub` runtime with one **operator**: direct `read`/`bash`/`edit`/`write`, delegation to three runtime roles — `researcher`, `reviewer`, `editor` — embedded `coms`, and `damage-control-continue` guardrails. Each assignment combines practices (`planning`, `implementation`, `testing`, `security`, …) that add method and evidence, never authority. The operator decides when to delegate: distinct research questions run in parallel, non-trivial changes get an independent review, `poll_panel` asks the model panel for independent opinions on a decision, `debate_panel` cross-examines a decision across that panel for 2–5 rounds (no judge; the operator decides), and editors can run in parallel on disjoint scopes under the OS write sandbox (`parallel: true`), with a dependent assignment queued behind them (`after: [...]`). Every delegate reads a shared task brief. The `release` practice prepares a release; publishing needs separate explicit permission. The former delegate-only orchestrator work mode was removed; see [MIGRATION](docs/MIGRATION-agent-fleet.md).

The operator starts a Pi reviewer with `dispatch_agent` and sends a second assignment to Claude Code with `coms_send`. The footer tracks the subagent and the peer separately.

![Agent Hub dispatching a commit review with one running reviewer and one active Claude Code peer](docs/assets/agent-hub-dispatch.png)

What makes it different is what it **doesn't** put in front of the dispatcher LLM. Multi-agent setups usually drown the orchestrator: every subagent's output, every research dump flows back into one context window until it compacts and forgets. `agent-hub` is built the other way around:

- **Research never enters the dispatcher context.** Specialists end their turn with `NEEDS_RESEARCH:` lines; the hub fans out read-only helpers, writes findings to disk, and resumes the specialist with file paths. The dispatcher sees a one-line notice — never the raw findings. Each local-disk research tool call has a parent-side 120-second watchdog (configurable as `recon-search-timeout-s` in `.ai/agent-fleet-overrides.md`), not a whole-agent deadline.
- **The Verification Contract lives on disk.** A ledger of checkable acceptance assertions, built from the request *before* any editor runs, rendered as one status line (`Assertions: 2✓ 1○ 1✗ · open: A4`). A stated requirement is never silently dropped, and the contract survives compaction.
- **Capability surfaces are automatic and bounded.** No activation command is needed: explicit task intent selects the needed pack, while a ready coms/Herdr runtime alone remains hidden from the model. Ambiguous fleet, peer, or workspace work asks once before its first side effect; packs persist for a task and reset only when a confirmed goal starts a new task.
- **Authorized work continues under supervision.** Routine call-count, review-count and elapsed-time limits do not request budget renewals. Spend stays visible and the watchdog covers managed children; `/hub-stop` stops the operator's own turn. Task size does not mandate a Planner or plan review; additional research and unresolved human decisions still use the existing research/ask-user paths. Genuinely different work starts with a new goal the human confirms.
- **Every operator turn is a Durable request.** The Hub runs on [Pi Durable](docs/durable-hub.md): the window you type into forwards each message to a separate host process that runs the operator's turn and records it. Tool calls come back to the window's guards. An interrupted request is never replayed (`/hub-reconcile` closes it after you inspect it), the session continues after a restart with `just fleet --fleet-session <id>`, and a message sent while a turn runs steers it instead of interrupting it; `/hub-stop` stops it. The former Legacy backend, where Pi ran the turn in the Hub process, was removed — see [what changed](docs/durable-hub.md#what-changed).
- **Goals drive the work to done.** `/af-goal <condition>` — or plain words, which the operator turns into `propose_goal` — sets a completion condition with a checklist that you confirm once. A confirmed new goal starts a new task; its checklist stays above the prompt, and after every turn the Hub checks recorded state (no model judges completion) and submits the next turn itself until the goal is met, pausing when it needs you or makes no recorded progress. A read-only specialist that the watchdog stopped gets one automatic retry under the goal when the stop is proven safe. See [docs/hub-goal.md](docs/hub-goal.md).
- **`/af-audit` explains recorded delays and refusals.** Its `executionTrace` correlates root/native tool requests, policy decisions, human waits and results, with overlapping time counted once. New trace rows contain metadata and hashed identifiers, excluding command, path, question, answer and output text. Missing, interrupted or truncated coverage remains explicit. See [execution tracing](docs/ARCHITECTURE.md#execution-tracing-and-baseline-policy-classification) for storage and limits.
- **Specialists run `--no-extensions`.** Managed children receive replacement prompts with their role, practices, policy, and skill paths instead of inherited global skills/context; research helpers additionally run `--no-skills` and `--no-context-files`.

In the [opening demo](#agent-fleet), Claude Code reports on commits 5 and 6. The operator adds its own summary of commits 9 and 10 and returns to the prompt while the Pi reviewer is still working on commits 3 and 4.

![Operator Result with separate summaries from Claude Code and the operator. The footer shows operator free and one running reviewer.](docs/assets/agent-hub-result.png)

```bash
just fleet                                      # operator with the three roles and every practice
just fleet --no-coms                            # direct/native work; no peer messaging

# Herdr topology (requires a running server — https://herdr.dev)
just fleet --herdr --project af                 # the Hub in one pane
just fleet peer claude-reviewer --runner claude-code --read-only --project af
```

Inside the Hub, one editor can combine practices, and readers fan out:

```js
dispatch_agent({ agent: "editor", practices: ["planning", "implementation", "testing"], task: "…", scope: ["src/export"] })
dispatch_agent({ agent: "reviewer", practices: ["independent-review", "security"], task: "Security review of the export change" })
spawn_research({ task: "Which clients call the export endpoint?" })
```

Native roles are local headless Pi subprocesses; peers are separate Pi or Claude Code processes in sibling Herdr panes, each started on its own. In the Hub, `dispatch_agent` starts the local Pi role (`backend: "auto"` or `"native"`); `backend: "coms"` sends a single reviewer to the live peer named by its route in `.pi/agents/dispatch-policy.yaml` (`reviewer: { peer: claude-reviewer }`), and other roles reach peers through `coms_send`. A read-only role reaches only a peer started with `--read-only`, and a reviewer never reaches a peer that changed a file it reviews.

From a Hub pane, add a Claude reviewer with `herdr_spawn_peer({ name: "claude-reviewer", runner: "claude-code", read_only: true })`, then use `coms_send` + `coms_await`; the peer is locked to the Hub's project. `/af-handoff claude-reviewer` works when that peer is visible in the coms pool. Herdr operations require a live Herdr server; peer messaging/handoff require coms readiness. Unavailable capabilities refuse with remediation instead of disappearing.

Compatibility forms (`just fleet hub`, `just fleet team base`, and `--solo`) remain accepted and print canonical replacements; use `--no-coms` instead of `--solo`. Native teams and peer groups were removed in 2.3.0 — see [MIGRATION](docs/MIGRATION-agent-fleet.md#6-three-runtime-roles-replace-the-personas).

Deep dive: [agent-hub harness README](.pi/harnesses/agent-hub/README.md) (the full dispatch loop, coms layer, configuration) · [fleet hierarchy](docs/ARCHITECTURE.md#fleet-hierarchy) · [pi extension catalog](docs/pi-extensions.md) · [Claude Code coms bridge](docs/claude-code-coms-bridge.md) · [Hermes bridge](docs/coms-hermes-bridge.md).

---

## The lifecycle: commands and skills

```
  DEFINE          PLAN           BUILD          VERIFY         REVIEW          SHIP
 ┌──────┐      ┌──────┐      ┌──────┐      ┌──────┐      ┌──────┐      ┌──────┐
 │ Idea │ ───▶ │ Spec │ ───▶ │ Code │ ───▶ │ Test │ ───▶ │  QA  │ ───▶ │  Go  │
 │Refine│      │  PRD │      │ Impl │      │Debug │      │ Gate │      │ Live │
 └──────┘      └──────┘      └──────┘      └──────┘      └──────┘      └──────┘
  spec           plan           build         test          review        ship
```

Slash commands map to the development lifecycle; each activates the right skills automatically. They install into `.pi/prompts/` under the `/af-*` namespace, so they never collide with a command your workspace already defines.

| What you're doing | Command | Key principle |
|-------------------|---------|---------------|
| Define what to build | `/af-spec` | Spec before code |
| Plan how to build it | `/af-plan` | Small, atomic tasks |
| Set (or check) the quality bar | `/af-constraints` | Numbers with reasons, guarded against quiet lowering |
| Build incrementally | `/af-build` | One slice at a time (`auto` runs the whole plan in one approved pass) |
| Prove it works | `/af-test` | Tests are proof |
| Review before merge | `/af-review` | Improve code health |
| Audit web performance | *a `reviewer` with the `performance` practice (agent-hub)* | Measure before you optimize |
| Simplify the code | `/af-code-simplify` | Clarity over cleverness |
| Ship to production | `/af-ship` | Faster is safer |
| Orchestrate agents | *agent-hub harness* | The operator dispatches roles with practices |
| Work toward a confirmed goal | `/af-goal` *(agent-hub)* | Recorded state, not a model, decides when it is done |
| Capture session lessons | `/af-compound` *(agent-hub)* | Every session improves the next |

Under the hood are **33 skills** — each a structured workflow with steps, verification gates, and anti-rationalization tables (never vague advice). Skills also activate automatically from what you're doing: designing an API triggers `api-and-interface-design`, building UI triggers `frontend-ui-engineering`.

- **Define:** [interview-me](skills/interview-me/SKILL.md) · [idea-refine](skills/idea-refine/SKILL.md) · [spec-driven-development](skills/spec-driven-development/SKILL.md) · [repository-ai-setup](skills/repository-ai-setup/SKILL.md)
- **Plan:** [planning-and-task-breakdown](skills/planning-and-task-breakdown/SKILL.md) · [constraint-driven-development](skills/constraint-driven-development/SKILL.md)
- **Build:** [incremental-implementation](skills/incremental-implementation/SKILL.md) · [test-driven-development](vendor/agent-skills-upstream/skills/test-driven-development/SKILL.md) · [context-engineering](skills/context-engineering/SKILL.md) · [source-driven-development](vendor/agent-skills-upstream/skills/source-driven-development/SKILL.md) · [doubt-driven-development](vendor/agent-skills-upstream/skills/doubt-driven-development/SKILL.md) · [frontend-ui-engineering](skills/frontend-ui-engineering/SKILL.md) · [api-and-interface-design](vendor/agent-skills-upstream/skills/api-and-interface-design/SKILL.md)
- **Verify:** [browser-testing-with-devtools](skills/browser-testing-with-devtools/SKILL.md) · [debugging-and-error-recovery](vendor/agent-skills-upstream/skills/debugging-and-error-recovery/SKILL.md)
- **Review:** [code-review-and-quality](skills/code-review-and-quality/SKILL.md) · [code-simplification](vendor/agent-skills-upstream/skills/code-simplification/SKILL.md) · [security-and-hardening](skills/security-and-hardening/SKILL.md) · [performance-optimization](skills/performance-optimization/SKILL.md)
- **Ship:** [git-workflow-and-versioning](skills/git-workflow-and-versioning/SKILL.md) · [ci-cd-and-automation](vendor/agent-skills-upstream/skills/ci-cd-and-automation/SKILL.md) · [deprecation-and-migration](skills/deprecation-and-migration/SKILL.md) · [documentation-and-adrs](vendor/agent-skills-upstream/skills/documentation-and-adrs/SKILL.md) · [observability-and-instrumentation](vendor/agent-skills-upstream/skills/observability-and-instrumentation/SKILL.md) · [shipping-and-launch](vendor/agent-skills-upstream/skills/shipping-and-launch/SKILL.md)
- **Orchestrate:** [orchestration-verification](skills/orchestration-verification/SKILL.md) · [debate](skills/debate/SKILL.md) · [peer-coms](skills/peer-coms/SKILL.md) · [fleet-connect](skills/fleet-connect/SKILL.md)
- **Learn:** [compound-learning](skills/compound-learning/SKILL.md) · **Meta:** [using-agent-skills](skills/using-agent-skills/SKILL.md) · [designing-agents](skills/designing-agents/SKILL.md) · [drafting-workflows](skills/drafting-workflows/SKILL.md)

Workspace onboarding uses the deterministic `setup`, `doctor`, and `uninstall` CLI lifecycle.

Full catalog with descriptions and triggers: **[docs/skills-catalog.md](docs/skills-catalog.md)**. Format spec: [docs/skill-anatomy.md](docs/skill-anatomy.md).

---

## Runtime roles and practices

The Hub dispatches three roles, defined in [`agents/`](agents/):

| Role | Authority |
|---|---|
| `researcher` | Read-only investigation, via `spawn_research` |
| `reviewer` | Read-only independent assessment; never approves its author's work |
| `editor` | Writes code, tests, plans and docs inside the authorized scope |

Each assignment attaches practices from an eleven-entry catalogue — `research`, `architecture`, `planning`, `implementation`, `independent-review`, `testing`, `security`, `performance`, `browser-debugging`, `documentation`, `release`. A practice loads the matching skills and names the expected evidence; it never adds authority. The role files install verbatim to `.pi/agents/personas/`. A file with a role's name in your own `agents/` or `.claude/agents/` replaces that role's prompt or model, while the code-owned ceiling still applies. The 13 earlier personas (`builder`, `code-reviewer`, `planner`, …) are refused with their role + practice mapping.

A reviewer's result counts as review evidence only when it was assigned `independent-review`; with other practices it is advice. Workers never start a Poll, a Debate or an Ask System 1 call. A worker with `planning`, `architecture`, `independent-review` or `security` may end its report with up to two `DECISION_QUESTION:` lines, and one with `research`, `planning`, `independent-review` or `security` with up to two `SYSTEM1_QUESTION:` lines. The Hub validates them and shows the operator a ready question (or, when `ask_system1` is not active, the check to do directly); a proposal starts nothing and never changes the run's result.

Catalogue, dispatch examples and the migration mapping: **[docs/agents.md](docs/agents.md)**.

---

## Why Agent Fleet?

One coding agent is an assistant; a *fleet* is a team you operate. Agent Fleet exists for the moment a single session stops being enough — when you want a dispatcher driving specialist roles under a Verification Contract, peers in their own panes, Claude Code panes that answer pi agents mid-task, a desktop panel that tells you which agent is stuck, and a phone-reachable human in the loop.

Discipline is the other half. AI coding agents default to the shortest path — skipping specs, tests, and security reviews. The skill library gives every agent in the fleet the same discipline senior engineers bring to production code, baking in practices from [Software Engineering at Google](https://abseil.io/resources/swe-book) and Google's [engineering practices guide](https://google.github.io/eng-practices/): Hyrum's Law in API design, the test pyramid and Beyonce Rule in testing, change sizing in review, Chesterton's Fence in simplification, trunk-based development in git workflow.

**How it compares:** wondering how this stacks up against [Superpowers](https://github.com/obra/superpowers) or [Matt Pocock's skills](https://github.com/mattpocock/skills)? See **[docs/comparison.md](docs/comparison.md)** — an honest, side-by-side look, including a controlled [head-to-head experiment](https://www.linkedin.com/pulse/superpowers-vs-agent-skills-faster-shipping-safer-reasoning-om-mishra-dzakf/).

---

## Documentation

| Doc | Covers |
|---|---|
| [docs/PHILOSOPHY.md](docs/PHILOSOPHY.md) | Canonical project direction: deterministic methodology, proportional workflows, adaptive model assistance, and evidence-based completion |
| [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) | Runtime layers, fleet hierarchy, module map, external dependencies |
| [docs/getting-started.md](docs/getting-started.md) | First session walkthrough |
| [docs/durable-hub.md](docs/durable-hub.md) | How the Hub runs on Pi Durable: requirements, requests, steering, stopping, continuing and recovering a session, and what changed from the removed Legacy backend |
| [docs/hub-goal.md](docs/hub-goal.md) | Hub goals (`/af-goal`): confirmation, checklist, the loop after each turn, the one automatic retry |
| [docs/skills-catalog.md](docs/skills-catalog.md) | All 33 skills with descriptions and triggers |
| [docs/agents.md](docs/agents.md) | The three runtime roles and eleven practices: dispatch examples, models, peers, migration mapping |
| [docs/pi-setup.md](docs/pi-setup.md) · [docs/pi-extensions.md](docs/pi-extensions.md) | pi install paths, harnesses, and utility extensions |
| [docs/agent-fleet-setup.md](docs/agent-fleet-setup.md) | Per-project overrides (`.ai/agent-fleet-overrides.md`) — spec/plan paths, dev server, branch policy, per-role and per-practice models, dispatcher language, rules/docs targets |
| **[docs/hermes-desktop-plugins.md](docs/hermes-desktop-plugins.md)** | **The Hermes Desktop plugin: install, contract, API, failure modes, limits** |
| [docs/claude-code-coms-bridge.md](docs/claude-code-coms-bridge.md) · [docs/coms-hermes-bridge.md](docs/coms-hermes-bridge.md) · [docs/codex-session-bridge.md](docs/codex-session-bridge.md) | Claude Code as a coms peer · phone relay · retired CLI migration to native Codex |
| [docs/npm-install.md](docs/npm-install.md) | CLI reference, versioning, update flow |
| [references/](references/) | 12 checklists and shared rules skills pull in: testing, security, performance, accessibility, observability, orchestration + fleet-coordination + prompting patterns, definition of done, communication contract, workflow authoring, System 1 consultation. Each installs automatically alongside the skills that cite it |

---

## Credits & origins

Agent Fleet started as a customized fork of [Addy Osmani](https://github.com/addyosmani)'s [`agent-skills`](https://github.com/addyosmani/agent-skills) library, with pi session-harness patterns from [IndyDevDan](https://github.com/disler)'s [`pi-vs-claude-code`](https://github.com/disler/pi-vs-claude-code) (MIT) growing alongside it. As orchestration became the center of gravity, it split into a standalone project — with the upstream relationship kept honest: Addy's library is vendored **pristine at a pinned SHA** under [`vendor/agent-skills-upstream/`](vendor/agent-skills-upstream/) ([policy](docs/UPSTREAM-SKILLS.md)), and the ported harnesses credit their origin in [docs/pi-extensions.md](docs/pi-extensions.md).

| Person | Handle | What we draw from |
| --- | --- | --- |
| **IndyDevDan** | [@disler](https://github.com/disler) | Pi session harness patterns — foundation for `agent-hub`, `coms`, `damage-control` |
| **Addy Osmani** | [@addyosmani](https://github.com/addyosmani) | Production-grade lifecycle skills — the vendored upstream skill library |

Thank you both for the inspiration and for shipping work others can build on.

---

## Contributing

Skills should be **specific** (actionable steps), **verifiable** (clear exit criteria with evidence), **battle-tested** (based on real workflows), and **minimal** (only what's needed to guide the agent). See [docs/skill-anatomy.md](docs/skill-anatomy.md) and the [contribution guide](https://github.com/chankov/agent-fleet/blob/main/CONTRIBUTING.md).

## License

MIT - use these skills in your projects, teams, and tools.

### Codex native text and voice

Use the [native MCP guide](docs/codex-local-mcp.md) for compatible-host setup, explicit target permissions, observations, human-confirmed instructions/answers, and bounded local history. The [voice workflow](docs/fleet-native-voice.md) keeps full previews in the written chat; its real desktop handoff check does not establish mobile/remote support or every voice mutation. Existing CLI users should preserve their original data and follow the [retirement/migration guide](docs/codex-session-bridge.md).
