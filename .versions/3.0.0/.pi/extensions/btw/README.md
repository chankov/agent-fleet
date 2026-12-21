# btw

A pi extension that adds a single prompt command, `/af-btw`, plus an `Alt+'`
shortcut, for spinning off a **side task** that inherits the full context of the
current session and streams into a live full-screen panel — modeled on Claude Code's `/btw`.

In the Agent Hub, the current session is the Hub window's Pi session. The operator's turns run in a
Pi Durable host, so that session holds what the window shows (your inputs, the operator's results
and activity summaries), not the operator's full model context. A side task forked there sees that
transcript ([Durable Hub](../../../docs/durable-hub.md)).

## What it does

`/af-btw <task>` forks the current session into an **in-process sub-session** and
opens its full-screen panel:

1. **Forks the session** — `SessionManager.forkFrom` writes the current
   append-only JSONL into `.pi/btw-sessions/<...>.jsonl`. The sub-session starts with
   the *entire* conversation as context. The main session file is never touched.
2. **Runs in-process** — the fork is wrapped in a real `AgentSession`
   (`createAgentSession`) with the fixed default built-in tools (`read, bash, edit,
   write`) and **no extensions** loaded. It does not inherit the parent session's
   active tool selection or custom tools. It is *not* a child `pi` process — there is
   no spawn, no JSON-stream parsing, no SIGTERM. It works in the same cwd as the main
   session.
3. **Opens a live full-screen panel** — a focused, capturing overlay shows the
   sub-session's transcript as it streams (assistant text, tool calls, thinking), with
   a footer composer for follow-ups. The panel is the primary surface.
4. **Drops a compact card at idle** — when a turn finishes, the full answer is
   written to `.pi/btw-sessions/<id>.result.md` and a **compact** card (✓/✗ + task +
   elapsed + the first few lines + the artifact path) is queued for the main
   transcript, delivered only when the main session is idle.

## Command & shortcut

- **`/af-btw <task>`** — start a side task and open its full-screen panel.
- **`/af-btw`** (no args) — reopen the panel on the last-viewed (or most recent) thread.
- **`Alt+'`** — reopen the panel. (Chosen because it doesn't collide with a pi
  composer motion the way `Alt+B` does — that's the editor's cursor-word-left.) On
  macOS, configure the terminal to send Option as Meta; in Zed set
  `terminal.option_as_meta` to `true`.

Once any `/af-btw` command or `Alt+'` has run in a session, the **agent-hub** harness
footer surfaces an `Alt+' btw` hint next to its `Alt+A fleet` hint (via a
`globalThis.__btwActivated` flag).

### Panel keys

- **Type + Enter** — send a follow-up. Mid-run it *steers* the active turn; when the
  task is idle it starts a fresh turn.
- **Esc** or **Ctrl+Q** — close the panel and return to the main session (plain `q` is
  composer text here, so the Fleet-wide `q` back key is Ctrl+Q). The task keeps running;
  reopen it with `Alt+'` or `/af-btw`.
- **↑ / ↓** — scroll the transcript (the selected entry expands; tail-follows the
  newest until you scroll up).
- **← / →** — switch between concurrent threads (when more than one is running).
- **Ctrl+C** — copy the selected transcript entry.

`/af-btw` and `Alt+'` are the entire surface — no model-callable tool, no subcommands.
The agent cannot trigger it; only you can. The panel captures input while open; its
follow-up composer is focused immediately.

## Design constraints (intentional)

- **In-process, not a child process.** The side task is a real `AgentSession` forked
  from the current one, running in the same process. This is what lets the full-screen
  panel show a live transcript and accept follow-ups while the main session is mid-turn
  — the old child-`pi` model could only report back as a card once it finished.
- **No extension runtime in the sub-session.** `createAgentSession` is given a
  resource loader with `noExtensions: true`, so the fork never loads (or re-runs) this
  or any other extension. No recursion, no double-bound MCP servers — the same
  guarantee the old `--no-extensions` child gave.
- **Available even while the main agent is streaming.** pi executes extension
  commands immediately in `prompt()`, *before* the streaming queue, so `/af-btw` never
  waits for the current turn to finish, and the panel opens right away.
- **Focused only while open.** The full-screen panel captures input and focuses its
  follow-up composer when opened; `Esc` or `Ctrl+Q` returns focus to the main session. Task
  completion only fires a toast — it never reopens the panel or interrupts the main turn.
- **The chat card stays out of the main agent's LLM context.** An `on("context")`
  filter strips `btw-result` cards from every LLM call. The card stays visible to you;
  the main agent never ingests it. The whole extension is UI/process code — it adds
  zero tokens to the main agent.

## Install

Auto-discovered like the other always-on utilities once it is under
`.pi/extensions/` (see [docs/pi-setup.md](../../../docs/pi-setup.md)):

```bash
npx @chankov/agent-fleet install --agent pi --items pi-extension:btw --yes
```

No extra dependencies — the extension uses only Node built-ins and the pi runtime
packages, so no additional `npm install` is needed.

## Behavior notes

- **Artifacts** for each run live in `.pi/btw-sessions/` (gitignored): the forked
  `<...>.jsonl` is the sub-session's context; `<id>.result.md` is the latest final
  answer and includes the session file path. Files older than 7 days are pruned on
  `session_start`; terminal thread history in the panel is retained only for the 12
  newest terminal threads.
- **Model.** The sub-session runs with the main session's current model and inherits
  its thinking level from the forked history.
- **Follow-ups.** Each idle follow-up is its own turn and produces its own card; a
  mid-run follow-up steers the active turn and folds into that turn's single card.
- **Transcript bounds.** Panel history is capped at 200 entries and 12,000 characters
  per entry; the expanded selected entry is capped at 20,000 characters with a visible
  truncation marker. The compact chat card remains a short preview, while
  `<id>.result.md` keeps the full final assistant output for the turn.
- **Failures.** A failed turn produces an error card (with the error text) and an
  `error` toast; the transcript shows the error inline.
- **Shutdown.** Running threads are `abort()`ed when the main pi session shuts down —
  side tasks do not outlive their parent.
- **Concurrency.** Multiple `/af-btw` runs can be in flight at once; the footer shows
  `btw: N running` and `← / →` switches the panel between them.
- **Shared process group.** In-process bash from a side task competes with the main
  session for CPU — heavy side tasks will be felt by the main turn.

## Focused smoke checklist

- Start `/af-btw <task>`, confirm the full-screen panel opens immediately and elapsed time counts the current turn.
- Send a mid-run follow-up, confirm it steers the same turn and produces only one card.
- After completion, send an idle follow-up, confirm elapsed time resets and a new card is produced.
- Complete more than 12 side-task threads, confirm only terminal history is evicted and running threads remain.
- Open a long transcript entry, confirm panel truncation is marked and the `.result.md` file keeps the full final output.
