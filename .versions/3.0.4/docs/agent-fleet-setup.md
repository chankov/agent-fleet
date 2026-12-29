# Agent Fleet — Project Files

With an external Fleet workspace, these files remain under `af`, not under the selected
application worktree. See [launch, consent, and resume](session-worktree-targeting.md).

agent-fleet keeps a few small files in a project's `.ai/` directory. They have
different readers and different lifetimes, so they are kept separate.

| File | Read by | When |
|------|---------|------|
| `.ai/agent-fleet-overrides.md` | `spec-driven-development`, `planning-and-task-breakdown`, `browser-testing-with-devtools`, `git-workflow-and-versioning`, `compound-learning` (the `rules:`/`docs:` keys of `## agent-hub`), `agent-hub` pi harness | Every run of those skills / every session start of the harness |
| `.ai/agent-fleet.json` | the deterministic `agent-fleet` lifecycle (`setup`) — human-owned desired state (preset/features); intended to be committed | Every setup plan; created/updated when setup persists desired state or migrates legacy installs |
| `.ai/agent-fleet-state.json` | the deterministic `agent-fleet` lifecycle (`setup`, `doctor`, `uninstall`) | Every lifecycle plan and apply |
| `.ai/agent-fleet-setup.md` | humans — rendered from the state file, never parsed back | Rewritten on every setup apply |
| `.ai/agent-fleet-transaction.json` | the deterministic lifecycle (`setup`, `doctor --fix`) — crash-recovery journal for in-flight file transactions | Written during apply; recovered or discarded by setup/doctor; removed when the transaction commits or is cleaned up |
| `.ai/stt.json` *(optional)* | `pi-voice-stt` extension | Every pi session start, when the extension is installed |
| `.ai/system1.json` *(optional)* | System 1 shared runtime and doctor | When `system1` is selected directly or through `system1-task-triage` |
| `consumers.taskTriage` in `.ai/system1.json` *(optional)* | Hub task-triage consumer and doctor | At Hub session start; missing/off/invalid means no new task-triage inference |
| `consumers.proactiveReview` in `.ai/system1.json` *(optional)* | Hub proactive turn review consumer | At Hub session start; missing means off |

The `.ai/system1.json` file is human-owned, non-secret provider configuration.
Selecting the foundation alone prints its required shape. Consented task-triage
setup additionally proposes this template when absent, in the same exact-plan
transaction as the consumer config; existing provider files, including explicit
off, are preserved. Its `apiKeyEnv` field names a caller-environment variable; it never contains the
credential itself. See [System 1 configuration](#system-1-configuration).

The `.ai/stt.json` file is present only when the optional `pi-voice-stt` voice-dictation
extension has been configured (by deterministic setup or by hand). Like the overrides file it holds
**no secrets** — it names the env vars (`apiKeyEnv`, plus the Azure endpoint var) whose values
live in a gitignored root `.env`. See [pi-voice-stt config](#ai-sttjson) below.

Keep them split: the overrides file is loaded into context constantly, so it
must stay minimal; the install record is read only by the CLI, so it can be
large.

## Unified Fleet runtime configuration

A Pi workspace has one public runtime entry point. Bare Fleet loads Fleet Core
plus Agent Hub with its one **operator**, in the current terminal. The Hub runs on
Pi Durable: each operator turn is a request that a separate host process runs and
records ([Durable Hub](durable-hub.md)). It needs Linux or macOS (x64 or arm64), Node.js
22.19+ and `just fleet deps`:

```bash
just fleet
just fleet --project af
just fleet --fleet-session <id> --project af   # continue a Hub; the Hub prints this line

# The Hub alone in a one-pane Herdr workspace, and one addressable peer.
just fleet --herdr --project af
just fleet peer claude-reviewer --runner claude-code --read-only --project af
```

The Hub always has the three runtime roles, `researcher`, `reviewer` and
`editor`, and all eleven practices; there is no team or roster to select (see
the [role and practice catalogue](agents.md#roles)). The operator works directly
and dispatches a role with practices when that helps. Peers are separate
processes, each started on its own: `just fleet peer <name>` takes its whole
configuration as flags (`--runner pi|claude-code`, `--persona <p>` or
`--no-persona`, `--model`, `--read-only`, `--env-file`), and a Hub running inside
Herdr can start one with `herdr_spawn_peer`. `--herdr` affects only placement.
`--work-mode` is deprecated and ignored with a warning; `--agents` and `--peers`
were removed and are refused with their replacement.

`--project <name>` selects one coms namespace for the Hub and every
peer started for it. Dynamic peer tools deliberately expose no project
override, so an agent cannot cross that boundary. The default project is
`default`; use an explicit project when multiple fleets share a machine.

The configuration files have distinct ownership:

| File | Controls |
| --- | --- |
| `.pi/agents/personas/<role>.md` | The three role definitions: prompt, model and candidates, `practice_models:`, delegate sub-roles. A same-named file in `agents/` or `.claude/agents/` takes precedence and may replace the prompt or model; tools and read-only status stay code-owned. See [customizing a role](agents.md#customizing-a-role). |
| `.pi/agents/dispatch-policy.yaml` | Routing used only when `dispatch_agent.backend` is `auto`, keyed by role: the peer address (`peer:`), native/coms preference, fallback, grace period, and peer reply timeout. |
| `.pi/agents/model-profiles.yaml` | Named model profiles for `/af-models`; see [complete model profiles](#complete-model-profiles). |
| `.ai/agent-fleet-overrides.md` (`## agent-hub`) | Project-specific Hub language, model overrides per role and practice, rule/doc roots, budget ceilings, watchdog, and related execution policy. It does not choose startup work mode or topology. |

For deterministic routing, `backend: "native"` always starts the local Pi
specialist even if a peer is visible. `backend: "coms"` requires the live peer
the role's route names and refuses without native fallback. The default
`backend: "auto"` follows `dispatch-policy.yaml` and preserves its configured
fallback behavior. In the Durable Hub, the operator's dispatches run natively:
`auto` does not follow a peer route, and `coms` is accepted only for a single
reviewer. See [peers serving a role](#coms-peers-serving-a-role).

Capability packs load automatically—do not run an activation command. Explicit task intent activates the matching ready surface; readiness alone never exposes coms or Herdr tools to the model. Ambiguous fleet/peer/workspace intent gets one confirmation before its first side effect, and active task packs persist until a confirmed goal starts a new task.

Capability flags and runtime gates fail closed:

- `--no-coms` keeps operator direct tools and native dispatch available, but
  peer dispatch, `coms_send`/`coms_await`, and `/af-handoff` refuse actionably.
- `--herdr` requires a running [Herdr](https://herdr.dev) server, and so does
  `just fleet peer` unless it runs with `--here`.
  Without Herdr, bare Fleet still works and dynamic pane tools stay inactive.
- `--browser` adds the browser extension surface and `--all-extensions` opts
  into the complete approved extension set. Missing optional dependencies do
  not grant tools merely because a flag was supplied.
- Hub-owned slash commands are always registered. A missing coms
  runtime, Herdr connection, target peer, or role definition produces a
  capability refusal rather than a missing command.

`just fleet hub`, `--solo` and `just fleet team base` remain accepted and print
their canonical replacement (`just fleet`, `--no-coms`, `just fleet --herdr`).
Peer groups are gone: any other `just fleet team <name>`, `snapshot`, `down` and
`resume` are refused with the replacement. See the
[migration guide](MIGRATION-agent-fleet.md#6-three-runtime-roles-replace-the-personas).

### Resume and recovery

The Hub's conversation lives in its Durable store, and the operator's turns run in the Durable
host. Pi Durable compacts the conversation there when the next model request would exceed the
model's window minus the reserve from Pi's compaction settings; `/compact` and
`/hub-compact [instructions]` ask for a compaction at once. `/af-context` shows the pre-turn surface
every request carries (stable replacement prompt, volatile state capsule, active tool schemas).
Specialists and research helpers keep their own pressure recovery; see
[context continuity](system1-context-continuity.md#automatic-compaction-monitoring).

To leave and come back, run the line the Hub prints at start and on exit:
`just fleet --fleet-session <id> --project <name>`, from the same worktree and Pi agent directory.
Pi's own `/resume`, `pi -c` and `pi --session` do not reopen a Hub. A request that was interrupted
shows `effect unknown`; inspect it and close it with `/hub-reconcile <requestId>`. Never edit,
truncate, reorder, or add synthetic entries to a Durable store or a Pi session file to recover.

Every session, new or continued, starts with the installed roles; there is no team to restore, and a
team name saved by an older session is ignored. A session saved in the removed orchestrator work mode
continues as the operator with a one-time notice. `--agent-team` was removed with teams.

## System 1 configuration

System 1 is an experimental named feature and is excluded from automatic
Default/Full selection. Select it explicitly and persist that desired state when
needed:

```bash
npx @chankov/agent-fleet@latest setup \
  --preset default --features system1 --save-desired --yes
```

Then create the human-owned `.ai/system1.json` with exactly these version-2
fields and values:

```json
{
  "version": 2,
  "mode": "auto",
  "provider": "typesafe",
  "model": "jev-1.13.0",
  "apiKeyEnv": "TYPESAFE_API_KEY",
  "consumers": {}
}
```

`mode: "off"` disables the service even when a key exists. Selection plus
`mode: "auto"` still requires the valid configuration and a nonempty
`TYPESAFE_API_KEY` in the caller environment. Key presence alone never enables
System 1. The runtime does not execute `.env`: the managed `just` launcher can
load the root `.env`, while a direct Node invocation must receive an exported or
otherwise injected variable.

`agent-fleet doctor` reads the desired state and configuration as data. Its
System 1 result is advisory and read-only, including with `--fix`; it performs
no provider request and does not validate the key. Doctor does not inspect or
load `.env`; declaration status is unknown (`envDeclared: null`). It checks only
key presence in its current process environment and never prints the value.

The installed demo is offline unless `--live` is supplied. Both forms require a
Node runtime supporting `--experimental-strip-types`:

```bash
# Readiness only; no provider call.
node --experimental-strip-types --preserve-symlinks --preserve-symlinks-main \
  .pi/harnesses/lib/system1/demo.ts

# Explicit live request using only embedded synthetic Bulgarian/English data.
node --experimental-strip-types --preserve-symlinks --preserve-symlinks-main \
  .pi/harnesses/lib/system1/demo.ts --live
```

The only phase-0 production provider/model is TypeSafe Jev `jev-1.13.0` at its
fixed official endpoint. No local model is installed and no fallback model is
selected. Outputs preserve available uncertainty but do not establish truth,
action authority, or calibration for a particular domain/language. The native specialist drift watchdog has a separate **consumer opt-in**:
`consumers.watchdog.mode: off|shadow|active` in `.ai/system1.json` (default `off`).
The older `watchdog-system1` key in `## agent-hub` is not read; doctor reports it
and `setup --migrate-system1-config` moves it.
It also requires an armed watchdog, explicit feature selection, valid shared
configuration and a key. `off` makes no System 1 evaluation. `shadow` runs the
LLM judge immediately and System 1 in parallel; only the LLM can stop a child.
`active` is an **uncalibrated, explicitly opted-in experiment**: only the
advisory `scope` rule may skip LLM when Jev `jev-1.13.0` returns provider
`on_track` with confidence and on-track distribution ≥0.95 and all three
contradiction probabilities ≤0.05. Terminal `loop`, `failures`, and `toolcap`
always use LLM. `/af-watchdog` labels this `experimental: scope only; G2 not
validated`. This can miss a scope advisory; it is not G2 approval. Missing or
mismatched provider/config returns to LLM; default consumer mode remains off. Restart Hub to apply a
consumer mode/config snapshot; `/af-watchdog on|off|auto` changes Layer 1 arming,
not the System 1 consumer mode. For rollback set `consumers.watchdog.mode` to `off`
for the next session (cancel the current run if needed).

**Watchdog System 1 outbound state** is limited to a redacted task, normalized relative
scope/paths, 40 structured tool events without commands, bodies, arguments or
outputs, rule facts, coverage and counters (32 KiB maximum). This does **not**
limit the existing parallel LLM judge prompt: it includes the original task,
scope and a recent trail with up to 120 characters of raw tool arguments per
call. Both paths can reveal data. For a future pilot, review the tasks, files
and likely tool arguments; never use client/production data or secrets. Manual
review cannot guarantee that an agent will not produce unexpected arguments.
The final native spawn env removes `TYPESAFE_API_KEY`; this does not protect
against file reads or other launchers. Trace (`<sessionDir>/artifacts/watchdog/events.jsonl`)
records only allowlisted metadata. `/af-watchdog` shows readiness/checks, the
strip under chat and `/af-agents-list` show owner badges and detail history;
`/af-hub-report` counts evaluations/LLM attempts separately; `/af-audit`
shows read-only decision status including `judge_unavailable`. Missing usage
is unknown, not zero. A failed judge gets one live, revalidated retry after 5 s
rather than the 90 s success cooldown. Offline report code and mock tests are
not a real shadow pilot. G1 requires manual/outbound review; G2 additionally
requires independent human labels identifying the snapshot **and LLM attempt**,
held-out session evaluation and an explicit maintainer-approved profile. Older
labels without an LLM attempt ID cannot qualify. No gate is inferred from doctor readiness.

## Task triage (active experimental; off by default)

Task triage is a separate Hub consumer, not `dispatch_triage` dispatch advice,
watchdog calibration, or the risk/scope classification performed by `set_risk_scope`.
It uses the shared TypeSafe `jev-1.13.0` service, even with watchdog off. After
explicit configuration and remote-context consent, it assesses user input before
the first Hub model turn and adds process requirements; it is **active but not
calibrated**. Selecting the foundation, having a key, `--yes`, or automatic Full
does not grant task-context consent.

### Enable and preserve the desired selection

In a source checkout, use the local CLI (no publishing is implied):

```bash
# Preview only; no inference or target writes.
node bin/cli.js setup --workspace ~/projects/my-app --preset default \
  --features system1-task-triage --save-desired --dry-run

# Separate task-context consent plus approval of the exact file plan.
node bin/cli.js setup --workspace ~/projects/my-app --preset default \
  --features system1-task-triage --save-desired --task-triage-consent --yes
```

For a package containing this implementation, use
`npx @chankov/agent-fleet@<version> setup` with the same options from the target
workspace. The checkout does not
change an already published package. A real TTY asks separately for task-context
consent, including Full + all features, before final exact-plan approval.

`--features` names the **complete desired feature set**, not an additive toggle;
include any features you want to keep. Over an existing `.ai/agent-fleet.json`,
flags are temporary unless `--save-desired` is passed. Use it for persistent
headless opt-in/disable: the shared service reads the saved desired features,
while the consumer separately checks applied installer selection. A temporary
opt-in can therefore install an active config while the shared service remains
unselected. `config active` alone is not runtime readiness. Task-triage implies
the `system1` dependency without rewriting it as a directly requested feature.

Setup transactionally creates an absent consumer config and an absent nonsecret
provider template. It does not collect a key or create `.env`. Existing human
files, including explicit off, remain byte-for-byte unchanged: another consent
flag does not flip them on. Runtime dependencies still require the existing
`--allow-exec` path or `just fleet deps`; file installation is not dependency
readiness. After persisting your selection, use `just fleet deps` or run setup
with `--allow-exec --yes` and no replacement feature flags to retain that selection.
Supply the key through the caller environment before launching Hub.

The exact unified v2 template (with the service initially off) is:

```json
{
  "version": 2,
  "mode": "off",
  "provider": "typesafe",
  "model": "jev-1.13.0",
  "apiKeyEnv": "TYPESAFE_API_KEY",
  "consumers": {
    "taskTriage": {
      "mode": "experimental",
      "remoteContextApproved": true,
      "questionVersion": "task-triage/questions/v1",
      "policyVersion": "task-triage/policy/v1",
      "limits": {
        "maxTaskBytes": 40960,
        "maxStateBytes": 65536,
        "maxCallsPerSession": 100,
        "timeoutMs": 2000
      }
    }
  }
}
```

Unsupported versions/fields/limits or provider/model mismatch do not become
calibrated defaults. To turn this config off manually, retain its complete schema
and change **both** `mode` to `"off"` and `remoteContextApproved` to `false`.
Provider `.ai/system1.json` remains separate; provider off prevents all its
consumers from making requests. Restart Hub to adopt configuration changes.

### Input, requirements and recovery

- The runtime input is user task/follow-up text plus its declared process scope.
  The state builder supports allowlisted relative path/kind metadata, but does
  not discover or read file bodies. Aggregate task/clarifications are limited to
  **40 KiB UTF-8**, serialized state to **64 KiB**. Sensitive, incomplete or
  oversized input is refused, not silently truncated; this is not a guarantee
  that all possible private text can be detected.
- At most **100 logical evaluations per saved session**, **2,000 ms total** per
  evaluation including adapter retries. Identical input/scope reuses the cache;
  task adoption/compaction/resume does not refill the budget. New scope can cause
  a second evaluation. Physical attempts and logical calls are distinct; unknown
  usage/cost stays unknown. These are not the separate live-pilot billing caps.
- Requested `security_change` at **p ≥ 0.80** adds review before acceptance, not
  before authoring. `wide_change` at **p ≥ 0.85** adds plan before dependent
  effects plus review. `irreversible_execution` at **p ≥ 0.80** adds exact-action,
  one-use human confirmation. Signals are independent; no multiplied score or
  automatic model or permission increase. A low score is not a safety clearance.
- Additions retain task/evaluation/input provenance. Provider failure, low later
  scores, disable and resume do not erase them. Classification and budgets remain
  separate. Pending input must be bound to the current task through `set_risk_scope`
  before dependent effects; only a human-confirmed goal starts a new task.
- Stage producers are roles: an `editor` with the `planning` practice writes a
  plan, and an independent `reviewer` produces review evidence. Every installed
  role is always available; when a role definition is missing, the Hub refuses
  the dispatch and doctor names the role to install (`agent-fleet setup`). There
  is no automatic substitute. Dispatch and review counts are usage, not caps;
  an unfinished requirement stays open until its evidence exists.
- `/af-task-triage-waive <addition-id> <reason>` asks for a correlated human
  decision over one bound addition. It stays **waived**, never satisfied, and
  cannot remove baseline or other-source requirements. Stale, denied, forged or
  replayed grants do not authorize anything. `/af-task-triage-recover` retries a
  blocked authoritative process append/readback; refusal requires session
  inspection or valid resume, not editing JSONL.
- Direct Hub `bash`/`edit`/`write` confirmation binds the exact tool call, input
  fingerprint and working directory. The human question shows the **complete
  tool inputs as JSON**, labelled data rather than instructions: bash command/
  timeout, write path/content, or edit path/all replacements, plus cwd. The
  complete detail block is capped at **8 KiB (8192 bytes)**; missing, invalid,
  sensitive/credential-like/email, terminal/bidi-control, mismatched or oversized
  details refuse authorization, **without truncation or partial redaction**.
  Non-ASCII characters are losslessly escaped in JSON. Sensitive-text detection
  is heuristic, not comprehensive secret/PII detection. Inputs/cwd/task/revision/
  operation/call ID are rechecked before one-use consumption. Generic bash has
  no new read-only exemption. Native stage-producer
  exceptions are bounded to the existing supported path. Arbitrary child/coms/
  remote action binding is not universally supported; a confirmation-required
  effect without supported binding is refused. Damage-control remains separate.

### Observe, disable and verify

Doctor is offline advisory: it distinguishes missing/unapproved/invalid config,
policy mismatch, provider off/missing key and locally missing canonical roles.
`locally_ready` means no API validation; local role files do not prove that a
running Hub loaded them. Doctor/`--fix` do not activate inference or rewrite human triage/provider
files, and do not inspect `.env` or print key values.

The Fleet dashboard (`/af-agents-list`, `Alt+A`) shows task triage as one header
field, `triage <stage> · N blockers`, even without worker rows. The session-level
assessment, probabilities, effective obligations, active/waived additions and
blockers are on the Fleet config **Runtime** tab (`c` from the dashboard, then `0`,
or `/af-config runtime`). Task triage is not added to the small below-editor strip.
Fleet `1` opens the communication viewer: `e` explicitly enables memory-only
capture, Enter inspects, left/right and Enter copy, `d` disables/clears, `q`/Esc goes back. The
**32 KiB viewer payload limit** is unchanged: a valid larger task may be withheld,
not truncated. Clipboard may retain copied synthetic/sanitized data after clear.

`/af-audit` exposes metadata-only evaluation/action history and unknown/degraded
states. Observation failure does not change enforcement; authoritative state,
grant or consumption persistence failure refuses dependent effects. Exact action
inputs are not added to metadata audit, but the **human question is not local-only**:
it uses the existing ask-user local/remote human route and can expose action
paths/content to that configured human endpoint. That route, ordinary Pi tool/
session rendering, terminal recordings and clipboard have separate privacy
boundaries; the metadata/viewer caps do not sanitize them. Provider ok,
assessment applied, process complete, an action grant and a tool result are
separate facts; none by itself is independent semantic task acceptance.

To stop future evaluations while keeping the human config and saved obligations:

```bash
node bin/cli.js setup --workspace ~/projects/my-app --preset default \
  --features none --save-desired --yes
```

Use your complete remaining feature set instead of `none` if retaining other
features. Restart the Hub (or continue it with `--fleet-session`) after disabling; cancel in-flight work normally if
immediate stopping is required. Do not delete additions or edit session JSONL to
roll back. Re-enable only through reviewed desired selection and valid human
consent/config; a preserved explicit off must be changed by the human.

Source verification is offline: `npm run test:task-triage` runs guarded policy,
authority, runtime, real-Pi and combined extracted-tarball/disable-resume tests;
`npm run test:full` includes it and existing regressions. Node 18 checks CLI/doctor
compatibility, not the TypeScript Pi runtime. A separate live pilot requires its
own approved data/budget; offline success and UI approval do not prove accuracy,
calibration or release readiness.

## Proactive turn review (experimental)

This is a **separate per-repository opt-in**, not a new provider or an installer
feature flag. The Hub/native consumer uses the existing shared System 1 service
(`system1` feature, `.ai/system1.json`, caller-owned key) only when selected
excerpts are explicitly permitted and the service is ready. Its config is
human-owned `consumers.proactiveReview` in `.ai/system1.json`; setup/doctor do not create or activate
it. Missing config or a valid `{"mode":"off"}` section causes **zero
proactive capture, inference, and feedback**. Invalid configuration fails closed.
Nothing here authorizes a live pilot, client repository, ringithub, provider
request, release, deployment or active configuration change.

Modes: `shadow` records bounded local evidence/findings without feedback;
`advisory` additionally offers bounded feedback at the next **natural** turn,
never starting a turn itself. With `remoteContext: "disabled"` (the default),
either enabled mode is **local-only**: source-bound deterministic checks may
run, but no semantic model review; no finding does not mean reviewed. With
`remoteContext: "selected-excerpts"`, permitted included source/assistant
excerpts may be transmitted to the already configured System 1 provider for
semantic assessment. This is not a blanket secrecy guarantee: source is
selected within approved scope and bounded/excluded, but automatic comprehensive
redaction of unknown secrets is not established. Review the *exact outbound
payload* and scope before any real opt-in. No auto-fix, kill, blocking,
acceptance authority, watchdog override, or autonomous continuation follows a
finding. Feedback is restricted to the same owner/attempt/task and current
source hashes and the session-bound rule revision, once per finding revision, at an already-occurring context
hook; changed evidence is refused.

**Schema illustration only — NOT executed, NOT authorization or a recommended
repository scope:** after separate human approval of the exact repository,
paths, outbound categories, budget and payload, a human may choose values in
this shape; do not copy these example paths into active configuration:

```json
{
  "mode": "shadow",
  "remoteContext": "selected-excerpts",
  "include": ["src/**", "docs/**"],
  "maxEvaluationsPerSession": 100
}
```

Only `mode`, `remoteContext`, `include`,
`maxEvaluationsPerSession`, `localBindings` are accepted; the v2 section has no
`version` wrapper. Mode is `off|shadow|advisory`; remote context is
`disabled|selected-excerpts`. Enabled modes require a nonempty explicit
repository-relative `include` (≤32 distinct entries, ≤256 characters each;
no absolute/dot/traversal paths, hidden segments, backslashes, special
bracket/negation patterns or dependency/build/runtime directories). The
session evaluation budget is an integer 0–100, default 100 in enabled modes.
The optional `localBindings` (≤16) require reviewed source-bound Markdown
`rule` path/heading/positive occurrence/lowercase SHA-256 hash,
`applicability` paths and added/modified kinds, and explicit paths/legacy
exceptions; `new-file-placement` also needs an added-only prefix, while
`relative-markdown-links` checks link form/escape, **not target existence**.
These are not prose-rule compilation or a general Markdown/AST validator.
Off must not retain active includes, remote permission, bindings or explicit
nonzero budget: rollback uses the complete minimal off JSON above, then a
**new Hub session**. Cancel current work if immediate interruption is needed;
do not delete session evidence or user config as cleanup.

Rules come read-only from `rules:` roots in `## agent-hub` (legacy
`## agent-team`): index-first, literal Markdown links/references and bounded
recursive fallback. The catalog binds file/path, heading occurrence and hash
for the **session**; edits do not reload in-session, and a restart adopts them.
It cannot execute instructions in rules. Discovery has a 64-file/256 KiB
budget; selection at most 20 sections/32 KiB, with coverage gaps for missing,
unsafe, partial, unselected or unsupported sources. Only the explicit task
and explicitly supplied plan bind the review; absent plan is `task_only`, not
a search for the newest plan. Incomplete work, exceptions, parallel authorship
and same-turn rule edits can remain uncertain. No silence or skipped check is
proof of compliance. Hub and supported native specialists are covered;
research helpers, nested delegates, coms peers and Hermes are not.

Per turn: at most 20 source units, 256 KiB retained excerpts (64 KiB/file),
32 KiB evaluation state, 16 questions/batch, two calls/turn, one active
job/session, one pending/owner with backlog ≤8 and 5 s queue wait. Capture
phase has a 1 s deadline; evaluation job has a 2 s deadline. Feedback is
≤3 findings/1,500 characters; finding history/private snapshots are bounded
at 100, so readback/retention is **not** a complete session record. Captures
bind pre/post worktree bytes, hashes and offsets; private evidence can be
locally reopened with validated references, whereas trace/report summaries
contain metadata only. Exclude `.env`, credentials, `.git`, dependencies,
build/runtime/session/transcript trees, binaries and realpath escapes; never
assume redaction catches every secret. Review coverage can be `partial`, `not_checked`, `unsupported`, `stale`,
`unavailable` or `unknown` rather than a confirmed pass. Operator TUI/history retain a completed row briefly (10 s); metadata
readback persists within the bounded session record.

### Release readiness and evaluation limits

The opt-in runtime, native observer, local validators, advisory delivery, Fleet
history/evidence, reports and package installation are implemented and
independently reviewed. Offline integration tests run on repo-local Pi **1.11.0**, the version the Hub runtime pins (native children and peers accept Pi **1.1.0** or later);
Node 18 compatibility applies separately to the installed CLI/doctor, not the
Pi harness. Review history and evidence retain the dashboard's fixed-height
frame, including blank rows, rather than exposing dispatcher chat underneath.

A maintainer-authorized synthetic Jev smoke has verified real provider
communication and the evaluator path. It is **not** the planned 30-case
human-labelled semantic evaluation, nor evidence of general accuracy or recall.
That evaluation and final semantic acceptance remain outstanding; findings-only
label-key access also limits operational miss/true-negative evaluation.

A release installs the capability, **not its activation**. Setup does not create
`consumers.proactiveReview` in `.ai/system1.json`, and preserves an existing human-owned file. The
maintainer's active config and repo-specific rule catalog are not release
artifacts. Each target repository needs its own explicit scope, rules and
outbound-data consent. Configuration/rules are loaded at session start; start a
fresh Fleet session after changing them. When testing file placement, verify
that the file is really inside the configured repository include path, not a
session `artifacts/` directory with a similar relative suffix.

### Read-only reports and explicit human labels

`/af-hub-report` and `/af-audit` separate proactive and watchdog totals.
For measured comparison only, add `--labels /absolute/path/to/CURRENT_SESSION/artifacts/labels.json`
to **either** command. No default, file discovery, provider request or
automatic label inference occurs. The actual path must be an absolute regular
`.json` file below the *current* session's `artifacts/`, without symlink escape;
maximum 64 KiB and 320 labels. Only retained findings currently expose operator-readable label keys. In Fleet
Dashboard (**Alt+A**), open review history with **`p`**, select a finding with
**`n`**, then press **`e`** for its local captured evidence; alternatively open
the specialist detail, select a finding with **`n`**, and press **`e`**. Scroll
with ↑/↓ (or j/k), PgUp/PgDn, Home/End; Esc returns to the previous review-history or detail view. The evidence
view displays a JSON record with the exact `snapshotId`, slash-bearing catalog
`ruleId` (`path#heading@occurrence:hash`), session-bound `ruleHash`, and
`subject` for that finding. At narrow widths the JSON is wrapped into visual
chunks: remove one indentation column from each chunk and concatenate the
chunks to reconstruct the record. Unavailable evidence shows no template;
do not guess a key. Copy the reconstructed record into an explicit local
current-session artifacts `.json` array, leaving `expected` as `unknown` until
a human judges that finding (`violation` or `clean`). Never use raw
source/prompt payloads as label keys. This illustrative shape is not a
substitute for the evidence-view values:

```json
[
  {
    "snapshotId": "<actual lowercase 64-hex snapshot ID>",
    "ruleId": "<actual evidence-view catalog rule ID, including path/slashes>",
    "ruleHash": "<actual bound lowercase 64-hex rule hash>",
    "subject": "src/example.ts",
    "expected": "unknown"
  }
]
```

Each object has **exactly** these five keys; `expected` is
`violation|clean|unknown`. Match snapshot, rule ID, session-bound rule hash and subject to retained
finding evidence; a valid unmatched label is `unchecked`, not a false
pass/miss. Report comparison can join checked-clear verdicts, but the operator
UI exposes keys only for retained findings, not checked-clear units. Human
miss/true-negative labels cannot currently be authored from this UI; absent
human labels remain `unknown`. This is a partial finding-backed workflow, not
fully operational misses or recall evaluation. Missing/invalid labels yield `unavailable` with null
measurement counts; empty valid array is not a precision/recall score.
Counts distinguish reviewed/partial/coverage-unknown/skipped, uncovered rules,
deterministic findings versus System 1 suspicions, unknown usage and unknown
native delivery (no receipt). Trace-only readback does not reconstruct missing
coverage or invent zeroes. Any precision or miss count describes only *labelled checked* evidence, not
unlabelled clear units or universal correctness.

### Offline installed-package runbook (not executed by this documentation change)

Use a fresh **temporary** directory/workspace, with Node supporting native
TypeScript for the observer, repo-local Pi 1.11.0 (the Hub's pinned version; native children accept 1.1.0 or later), and existing dependencies;
Node 18 is checked separately for the extracted CLI. These are test-backed
instructions, **not** commands run by this documentation patch. From this
repository's root, the safest reproducible run is:

```sh
node --test .pi/agent-fleet/scripts/docs-links.test.mjs
# Supply an actual installed Node 18 executable; the test fails if unavailable.
AF_NODE18=/absolute/path/to/node18 node --test bin/test/proactive-installed.test.js
node --test --test-name-pattern='isolated tarball supports' bin/test/package-surfaces.test.js
```

The installed test packs with `npm pack --json --pack-destination <temp>`,
extracts with `tar -xzf <tarball> --strip-components=1 -C <temp>/package`,
and runs `node <temp>/package/bin/cli.js setup --workspace <temp>/installed
--preset default --features none --yes` under a scrubbed offline environment.
It checks the installed 12-file runtime closure and an offline fake-provider Pi
observer/capture, no auto `consumers.proactiveReview` in `.ai/system1.json` or proactive desired-state
key, preservation of a **test-only HUMAN fixture** across repeat setup and
`doctor`/`doctor --fix`, and extracted-CLI version/help/readonly doctor under
Node 18. Doctor may return 0 or findings exit 2. The smoke reuses existing
repository dependencies, not a fresh dependency install; its network guard is
limited and does not prove every step physically network-isolated. Do not
create the illustrative active config above in a real workspace while testing.
The operator must run the link test and installed test on the final changed
state; this document alone is not verification.

### Separate live pilot and acceptance

C5 operator visibility was human accepted, and the final post-fix source/docs
review accepted the C6 offline/package work. The later review-history overlay
fix is covered by fixed-frame and real Pi compositor regression tests; its
human visual retest is separate. Implemented/offline/installed evidence is not
live semantic accuracy. Explicit advisory activation in the maintainer's
repository and a synthetic Jev transport/evaluator smoke have occurred; neither
completes the planned human-labelled pilot or C7 semantic acceptance. For a new
repository, first review synthetic/offline evidence, then require **explicit
repo-specific shadow consent**, including exact include/exclusion paths,
reviewed bindings, session budget, outbound categories and representative
exact payload review; separate explicit consent is required for advisory.
There is no implied ringithub/customer repo authorization. A subsequent pilot
requires ≥30 **human-labelled** code/text assessments including ≥10 known
violations/deviations, BG/EN, legacy/new code, interim work, exceptions,
text-only and no-plan cases; manually review selector omissions and uncertain
cases. Measure finding-backed labelled precision and false alarms alongside coverage,
capture overhead, model p50/p95 latency, queue drops and known/unknown usage.
Miss/true-negative human-label keys for checked-clear units are not exposed;
report miss joins from synthetic/offline tests do not establish operational
miss/recall measurement. Record that gap explicitly in any pilot assessment
rather than treating unknown labels as negatives. Synthetic/offline success is not semantic or live
proof; no automatic mode promotion or invented accuracy threshold. C7 asks
the maintainer to accept limitations/evidence and explicitly choose each
repository's off/shadow/advisory state. No release or deployment follows from
these docs or C6.

## Viewing configuration from a live session

Inside a running Hub (`just fleet`) or coms peer (`just fleet peer`), `/af-config [tab]` or **Alt+,**
opens a read-only full-screen view of the files this guide describes: `.ai/agent-fleet.json` (preset and
feature switches as written), `.ai/agent-fleet-state.json` (recorded items with a sha256 check of every
recorded file: unchanged / modified / missing), `.ai/agent-fleet-overrides.md` (sections and keys with
their line numbers, plus the values the Hub parsed at session start and its warnings),
`.ai/agent-fleet-ai-state.json` (accepted project files with their local hash state), `.ai/system1.json`,
`.ai/stt.json`, the `.pi/agents/*.yaml` files and the damage-control rule files. Each row shows where the
value comes from, and a file edited after the session started is flagged because the running session
still uses what it read at start.

The screen only reads files and compares hashes. It does not re-derive installer decisions: pressing `i`
runs the read-only `agent-fleet inspect` verb (verify item states and findings, doctor findings and
preflight, the desired state with feature availability and dependencies, provenance validity) and shows
the CLI's own words in the Overview, Setup, State and AI State tabs. The CLI is resolved from the
recorded `sourceRoot` when its `bin/cli.js` exists, otherwise through `npx` pinned to the recorded package
version (never `@latest`); three-way conflicts and repairs still belong to `agent-fleet setup`.

Changes from the screen are CLI runs, not file edits. Setup tab: `Space` toggles a feature and `p`
cycles the preset in an unsaved draft; `a` previews `agent-fleet setup --dry-run --json` for the draft and
shows the CLI's plan; confirming re-runs the dry run (a different plan digest means the workspace moved
and nothing is applied) and then runs `agent-fleet setup --yes --save-desired`, which writes
`.ai/agent-fleet.json` and the installed files under the CLI's lock and transaction journal. Conflicts and
first-migration blocks are shown with the exact terminal command and cannot be applied from the screen;
`system1-task-triage` asks the separate data consent before `--task-triage-consent`; a rejected desired
file is shown as the CLI's repair preview and applies only with `--repair-config` after confirmation.
Overrides tab: `a` asks for rules/docs roots, previews `agent-fleet configure --dry-run` as a line diff and
applies with `--yes --expect-hash`; the CLI refuses when the file changed since the preview. The running
session keeps what it read at start, so every applied change ends with a restart note.

Outside a session, `just fleet config` (or `npx @chankov/agent-fleet inspect`) prints the same read-only
report as JSON. It never shows an
environment variable's value — only the variable name and whether it is set in the session's process — and
it never writes a configuration file itself; the deterministic CLI remains the only writer. Tabs: Overview, Setup,
State, Overrides, AI State, System 1, STT, Fleet, Safety and Runtime (Hub only).

## The overrides file — `.ai/agent-fleet-overrides.md`

Some skills and pi harnesses need facts specific to each project — where specs
and plans are saved, how to start a dev server, whether the agent may create
branches, or which user-facing language a dispatcher should use. Each reader
ships a sensible **default**; a project that needs something different declares
it here, and the reader picks it up.

- **Location:** `.ai/agent-fleet-overrides.md` at the project root.
- **Format:** Markdown. One `## <section-name>` section per skill or harness reader, with terse
  `key: value` lines. Block values use the `key: |` multi-line form. No prose
  and no install detail — readers parse it by key and load it on every run/session start.
- **Commit it.** Shared project configuration belongs in version control. Make
  sure no `.gitignore` rule (for example a broad `.env*` pattern) excludes it.
- **No secrets.** For anything sensitive (test-account credentials), reference
  the **name** of an environment variable; the real value lives in a gitignored
  `.env`.
- If the file is absent, or a reader has no section in it, that reader uses its
  built-in default.
- **Settings writer:** ordinary `agent-fleet setup` leaves non-empty overrides byte-identical. To add rule/doc roots explicitly, preview with `agent-fleet configure --rules .ai/rules --docs docs --dry-run --workspace <project>`; review `before`, `after`, and `expectedHash`, then apply with the same roots, `--expect-hash <expectedHash> --yes`. Omit a key to leave it unchanged. The CLI appends/deduplicates roots, keeps other sections/settings and the legacy `agent-team` section, and refuses duplicate/conflicting sections or keys for manual resolution. A changed setting takes effect in a new session; missing roots remain advisory. The interactive path is `/af-setup-rules` (the `repository-ai-setup` skill: discovery → proposal → grilling → diff → apply → verify); it hands accepted roots to this same CLI and never edits the file directly.
- **Validation.** Because an unknown section or key silently falls back to the
  default, typos are invisible at runtime. `agent-fleet doctor` (and the
  runtime's Agent Fleet doctor command) validates the file — unknown sections,
  unknown keys in known sections, invalid values for the mechanically parsed
  `agent-hub` keys, missing `rules:` folders, missing `append-prompt:` files,
  unknown `poll-panel:` names, and unset `## env` vars — as
  **advisory, warn-only findings**; it never edits the file.

### `spec-driven-development`

| Key | Default | Meaning |
|-----|---------|---------|
| `spec-dir` | `docs/changes/prds/{area}` | Directory open specs are written to |
| `naming` | `PRD{n}-{topic}` | File name pattern; `{n}` = next free PRD number across the open and archived specs, `{topic}` = kebab-case slug |

Default output: `docs/changes/prds/{area}/PRD{n}-{topic}.md`.

### `planning-and-task-breakdown`

| Key | Default | Meaning |
|-----|---------|---------|
| `plan-dir` | `docs/changes/plans/{area}` | Directory open plans are written to |
| `naming` | `PLAN-{prd-name}-{phase}` | File name pattern; `{phase}` suffix only when a plan spans multiple files |
| `todo` | `embedded` | `embedded` keeps the task list inside the plan; `separate` writes a standalone `todo.md`; `tracker` puts the tasks in the project's issue tracker |

Default output: `docs/changes/plans/{area}/PLAN-{prd-name}-{phase}.md`, task list embedded.

### Documentation layout

Specs and plans are change records. They stay in `docs/changes/` while open and
move to `docs/archive/` once their outcome is in the living specification under
`docs/modules/{module}/` (`README.md`, `requirements.md`, `design.md`,
`CHANGELOG.md`). `/af-setup-rules` installs the full rule as
`.ai/rules/docs/docs-maintenance.md`.

- A repository that keeps open records in `docs/prds/` or `docs/plans/` and has no
  `docs/changes/` stays on that layout until you accept a move. To keep it
  permanently, set `spec-dir` and `plan-dir` to those paths.
- For a separate documentation repository, install Fleet in the common parent
  directory and set both keys to paths relative to it, for example
  `spec-dir: my-docs/changes/prds/{area}`. See
  [external project AI content](external-project-ai-content.md#non-git-parent-workspaces).
- `npx @chankov/agent-fleet docs-check [root]` checks links, module files,
  requirement IDs and history, indexes, and file sizes. It is read-only and exits
  `0` without errors, `2` with errors, and `1` when it cannot run.

### `browser-testing-with-devtools`

This skill has **no default** — the section is required for browser testing,
because dev-server commands and login flows cannot be guessed.

| Key | Meaning |
|-----|---------|
| `dev-server` | Command to start the local dev server |
| `ready-check` | How to confirm the server is up |
| `base-url` | Root URL for navigation |
| `auth-flow` | Steps to log in (multi-line `|` block) |
| `roles` | Test account per privilege level, referenced by env-var name |
| `notes` | Anything else the agent should know (certs, seed data, ...) |

### `git-workflow-and-versioning`

| Key | Default | Meaning |
|-----|---------|---------|
| `branching` | `never` | `never` = agent works in the current branch and never creates or switches branches; `allow` = agent may create feature branches |

### `agent-hub`

Read by the `.pi/harnesses/agent-hub/` pi harness on every session start. The canonical
section name is `## agent-hub`; the harness also accepts the legacy `## agent-team` name
(from before the standalone `agent-team` harness was retired), so existing project
override files keep working unchanged. When both sections are present their keys merge,
with later lines winning.

The `rules:` and `docs:` keys are also read outside the harness: the `compound-learning`
skill (and the `/af-compound` agent-hub command built on it, which dispatches an editor
with the `documentation` practice) resolves them as the targets an end-of-session
compound pass writes lessons to.

| Key | Default | Meaning |
|-----|---------|---------|
| `language` | `English` | User-facing language the dispatcher uses for every `ask_user` question, every `context` field, and every summary. Specialist task strings always stay in English regardless. |
| `persona-gate` | — | **Removed.** Ignored with a doctor warning; dispatcher flavor is no longer selectable and the Hub has one operator work mode. Delete the key. |
| `model.<role>` | role file `model:` | Replaces the role's default model for this project (a full pi model spec), for example `model.editor`. If the override reports a model/provider error or aborted request before producing text or starting a tool (including a local-model memory-limit failure), agent-hub restores the child session and retries once with the original frontmatter model; it does not fallback after work starts, cancellation, timeout, drift stop, or process-spawn failure. |
| `models.<role>` | role file `models:` | Replaces the role's model-candidate list for `/af-agent-model` and `/af-models` profiles (comma-separated pi model specs). |
| `thinking.<role>` | role file `thinking:` | Replaces the role's pi `--thinking` reasoning level for this project: one of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`. Switchable at runtime with `/af-agent-model-thinking <role>`. An invalid value is ignored with a session-start warning. |
| `model.<role>.<practice>` | role file `practice_models:` | Model for assignments of that role whose first practice with a model choice is `<practice>` (for example `model.editor.planning: openai-codex/gpt-6.3-astra`). See [Per-practice models](#per-practice-models). An unknown practice id is ignored with a session-start warning that lists the known ids; a role with no definition is ignored with a warning. |
| `thinking.<role>.<practice>` | role file `practice_models:` | Thinking level for the same practice selection: one of `off`, `minimal`, `low`, `medium`, `high`, `xhigh`. An invalid value is ignored with a session-start warning. |
| `subagents.<role>.<sub-role>` | role file `subagents:` | Replaces or adds one delegate sub-role for this project: `<model>[, tools=<caps>][, thinking=<off\|minimal\|low\|medium\|high\|xhigh>]`. Other declared roles keep their frontmatter values. Existing roles retain their original frontmatter model as the same one-shot, pre-work-only runtime fallback; model-only overrides retain the declared tool cap. An invalid `thinking=` value is ignored with a session-start warning and the role stays at `off` unless frontmatter already set a valid level. |
| `delegate-depth.<role>` | role file `delegate_depth:` (default/max 1) | Replaces the role's delegation depth limit: `0` makes its delegate tool refuse (delegation off for this project), `1` lets it spawn terminal children. Values above 1 are clamped to 1; children at remaining depth 0 do not receive delegate tooling. |
| `rules` | none | Comma-separated repo-relative folders holding the project's own rule files (HOW — implementation patterns the work must comply with). Resolution is **index-first**: when a folder has a top-level `README.md`/`index.md`, a dispatched role reads it first and follows its loading manifest (session bundles, conditional-load lists) instead of bulk-reading the tree; a folder without an index is searched **recursively** through all subfolders. The harness tells every dispatched role where the rules live and how to resolve them; an editor follows the rules that apply to its change and, with the `planning` practice, cites them in plan acceptance criteria, and the reviewer validates its subject against them and hands them to its delegate sub-reviewers. Missing folders produce a session-start warning. |
| `docs` | none | Comma-separated repo-relative documentation **entry points** (WHAT/WHY — architecture, standards, decisions): canonical files (e.g. `Docs/AGENTS.md`) or doc folders (a role starts from a folder's `README.md`/index). Unlike `rules`, docs orient rather than bind: every dispatched role and research helper is told to read the entry points relevant to its task and follow their links instead of bulk-reading doc trees; the reviewer flags changes that alter documented behavior without a doc update; an editor treats the entry points and the trees they link as the docs it maintains. Missing paths produce a session-start warning. |
| `research-keep` | — | **Removed.** Ignored with a session-start warning; live research helpers disappear from the Fleet Dashboard (`Alt+A`) on every terminal outcome. Session, transcript, and findings files plus `/af-agents-history` records remain. Delete the key. |
| `recon-search-timeout-s` | `120` | Parent-side deadline, in seconds, for each `read`, `grep`, `find`, or `ls` call made by a native research helper or nested delegate child. Accepts an integer `1`–`3600` or `off`; invalid input warns and falls back to `120`. This is **not** an agent/turn deadline: non-tool work can run indefinitely. On timeout the hub returns `tool_timeout` with call metadata, sends SIGTERM to its owned process group, escalates to SIGKILL after a finite grace period, and settles even if the child never closes or a descendant holds a pipe. If that bounded cleanup cannot confirm child/process-group death, the metadata reports `terminationConfirmed: false`; this prevents a parent hang but may indicate an uninterruptible OS-level process needing operator attention. |
| `mode` | — | **Removed.** Ignored with a warning; usage is accounting only. Delete the key. |
| `max-dispatches-per-turn` | — | **Removed.** Ignored with a warning: continuation quotas were removed, dispatch counts stay visible and the watchdog supervises progress. Delete the key. |
| `max-research-per-turn` | — | **Removed.** Ignored with a warning, like `max-dispatches-per-turn`. Delete the key. |
| `turn-wall-time-s` | — | **Removed.** Ignored with a warning; active time stays visible, and the watchdog's silence rule stops a silent child. Delete the key. |
| `agent-turn-timeout-s` | — | **Removed.** Ignored with a warning: specialists, research helpers and delegates have no turn deadline. Use `watchdog-silence-min`. Delete the key. |
| `watchdog-silence-min` | `15` | The watchdog stops a specialist or research helper after this many minutes without observed activity: any line it writes, or its delegated helper's events. A human approval wait for it does not count. Each nested delegate has the same clock; its activity also counts for its parent, and a wait for the parent holds it too. On expiry the run terminates as `silence_timeout` (exit 124) with partial output preserved. Integer 1–1440; it cannot be turned off, and `/af-watchdog off` does not disable it. |
| `session-recycle-runs` | `5` | Recycle a specialist's accumulated session (fresh spawn instead of `-c` resume) after this many resumed runs; the setting can only lower it. Context is also always recycled at ≥60% measured context (input + cacheRead + cacheWrite). Positive integer or `off` (stays at 5; context threshold still applies). |
| `watchdog` | `auto` | Drift watchdog default for dispatched specialists: `auto`/`on` arm the in-flight rules (out-of-scope writes, tool-call loops, repeated failures, tool-call cap) with LLM-judge escalation; `off` disarms. A dispatch's own `watchdog: true|false` takes precedence over the per-agent and hub settings. Overridable live per hub (`/af-watchdog on\|off\|auto`) and per agent (`/af-watchdog <agent> on\|off\|clear`). A DRIFTING/STUCK verdict terminates the run as `drift_stop` (exit 125) with partial output preserved. |
| `watchdog-system1` | — | **Moved.** Not read by the runtime; the watchdog System 1 mode is `consumers.watchdog.mode` in `.ai/system1.json` (see [System 1 configuration](#system-1-configuration)). Doctor reports a leftover key; `setup --migrate-system1-config` moves it. |
| `watchdog-judge-model` | researcher role's model | pi model spec for the one-shot drift judge (e.g. `openai-codex/gpt-6-luna`). Falls back to the researcher role's resolved model, then the dispatcher's. |
| `poll-panel` | none | Configured panel for Poll (`/af-poll`, `poll_panel`) and Debate (`/af-debate`, `debate_panel`) when no panel is named; an active complete model profile's panel takes precedence. Must match a panel in `.pi/agents/voices.yaml`; an unknown name is refused. Without this key, both use the panel named `default` if `voices.yaml` has one, otherwise they refuse and list the panels. An explicitly named unknown panel is refused even when a fallback exists. Poll also refuses a panel with no `integrator: true` voice before any voice starts; Debate accepts one. |
| `append-prompt` | none | Comma-separated repo-relative files appended to the system prompt of every dispatched role. Listed files must exist. Enable the communication contract with `append-prompt: references/communication-contract.md`. |

Example — switch the dispatcher to Bulgarian, pin the editor to sonnet and its
planning assignments to a stronger model, raise the reviewer's thinking level,
move the reviewer's docs sub-reviewer to a different model, and point the roles
at the project's rule folders and doc entry points:

```markdown
## agent-hub
language: Bulgarian
model.editor: anthropic/claude-sonnet-5-6
models.editor: anthropic/claude-sonnet-5-6, anthropic/claude-haiku-5-5
model.editor.planning: anthropic/claude-opus-5-6
thinking.reviewer: xhigh
subagents.reviewer.docs: anthropic/claude-sonnet-5-6, tools=read,grep, thinking=medium
delegate-depth.reviewer: 1
recon-search-timeout-s: 120 # or off to disable the per-tool watchdog
poll-panel: default
append-prompt: references/communication-contract.md
rules: docs/rules, .ai/rules
docs: Docs/AGENTS.md, Docs/architecture/ARCHITECTURE_OVERVIEW.md
```

Only the three role names take effect in these keys. A key written for a retired
persona (`model.builder`, `thinking.planner`, …) is
dead configuration: the Hub keeps no alias and setup never edits this file.
`agent-fleet doctor` reports each such key as an advisory finding, never fixed for
you, with its file and line: an unambiguous name gets the exact replacement
(`model.builder` → `model.editor.implementation`), an ambiguous one (`planner`,
`architect`, …) the [role and practice mapping](agents.md#retired-personas) to
choose from. Edit the key by hand.

#### Per-practice models

An assignment is a role plus practices, for example `editor` with `["planning"]`. Its model
is the role's model unless one of its practices selects another (decision D9 of the runtime
roles plan). The Hub checks the practices in assignment order, including a role's default
practice when none was named. The first practice with a choice from any source below wins,
highest precedence first:

1. `/af-agent-model <role>.<practice>` and `/af-agent-model-thinking <role>.<practice>` for
   this session. A suffix that is not a practice id still names a delegate sub-role.
2. The active model profile's `<role>.<practice>` entry: a flat profile entry
   (`editor.planning: <model>`, which must be on the role's `model`/`models` list) or a
   `version: 2` profile's `agents:` entry (`editor.planning: { model, thinking }`). An
   unknown practice id rejects the profile and names the known ids.
3. `model.<role>.<practice>` and `thinking.<role>.<practice>` in this section.
4. The role file's `practice_models:` block, in the same format as `subagents:`:

   ```yaml
   practice_models:
     planning: { model: openai-codex/gpt-6.3-astra, thinking: high }
   ```

   An unknown practice id or an entry without a model is skipped with a warning on the role.

Model and thinking each come from the highest source that sets them for the winning practice;
anything it leaves unset comes from the role. When no practice has a choice, the role's model
and thinking apply as before. A `version: 2` profile owns the whole fleet: while it is active,
only its own entries and session choices apply, not this file or the role file. Applying a flat
profile replaces the previous profile's practice entries and clears session choices for the
practices it names. The role's original model remains the one-shot pre-work fallback, as for
`model.<role>`. Research helpers started with `spawn_research` use the role model.

The editor defaults to `openai-codex/gpt-6.3-astra` with `medium` thinking. It uses
the same model with `high` thinking for planning, `openai-codex/gpt-6.2-sol` for
architecture (`high`), documentation (`minimal`) and release (`low`), and `xai/grok-4.7` for
testing (`low`); the reviewer uses `openai-codex/gpt-6.2-sol` for security and architecture
(`high`) and `openai-codex/gpt-6-luna` for performance (`high`). The researcher has one model.
Each native run records the selection on its resume contract as `modelSource`: `role`, or
`practice:<id>:<source>` with source `session`, `profile`, `overrides` or `role-file`.

### `workflows`

Read by `just flow` when a flow starts. The `quality` and `build-test` flows need
a command, and there is no default: a missing command is a startup refusal (exit `3`).
The command is the deterministic test phase: `build-test` runs the editor role with the
single practice `implementation`, and `document` runs the editor with `documentation`.
With an active complete model profile, a flow's editor model is that profile's
`editor.<practice>` entry; without one, it is the role file's `practice_models:` entry;
otherwise it is the role model.

| Key | Default | Meaning |
|-----|---------|---------|
| `quality` | none | The one command a flow runs as its quality gate, split into argv with simple shell-style quotes and run without a shell. |
| `quality.<repository>` | `quality` | Only in a workspace whose root holds nested repositories: the command for a flow selected into that repository with `--worktree`. `<repository>` is the path of its main checkout from the workspace root, for example `quality.ringithub`. |

```markdown
## workflows
quality: npm test
quality.ringithub: dotnet test
```

See [workflows](workflows.md#quality-configuration) for the timeout, logs and the
relation to `CONSTRAINTS.md`.

### `env` (optional, read by the doctor)

The overrides file references environment variables by **name** — test-account
credentials for `browser-testing-with-devtools`, the `pi-voice-stt` API key —
while the values live in a gitignored root `.env`. The optional `## env`
section declares which names the project's readers expect, so a fresh clone
can find out what's missing *before* a skill fails mid-run:

| Key | Meaning |
|-----|---------|
| `required` | Comma-separated env-var **names** (never values) the project's sections reference |

```markdown
## env
required: APP_TEST_ADMIN_USER, APP_TEST_ADMIN_PASS, AZURE_SPEECH_KEY
```

No skill or harness loads this section. Its only reader is `agent-fleet doctor`
(and the runtime's Agent Fleet doctor command), which warns when a declared name is neither set in
the environment nor declared in the workspace root `.env`.

### Per-peer env files (`just fleet peer <name> --env-file <path>`)

A peer started with `just fleet peer` can carry its own environment:
`--env-file` names a **repo-relative** KEY=VALUE file (same format as `.env`, no
shell evaluation) that herdr injects into the peer's pane before the command
runs (with `--here`, into the launched process) — no `source`, no leaking into
sibling panes. The file must exist at launch (the launcher refuses otherwise,
never mid-run), and its **values never appear in `--dry-run` output** — only the
path. Keep these files gitignored exactly like the root `.env` this section
describes.

## The install record — `.ai/agent-fleet-state.json` and `.ai/agent-fleet-setup.md`

Two files, one source of truth. `.ai/agent-fleet-state.json` is what the
installer writes and the only thing it reads back: agent, method, package
version, source root, and one entry per installed item with a per-file sha256
(or, in symlink mode, the resolved link target). `.ai/agent-fleet-setup.md` is
**rendered from it** on every apply and never parsed back, so the two cannot
disagree — it exists for humans and for older readers that still look for
`version:` and `agent:`.

Ownership is the point of the state file. An entry means "agent-fleet installed
this"; anything not listed is never removed or overwritten. That lookup is what
replaced the prose ownership rule the setup skill used to carry.

| State-file field | Meaning |
|---|---|
| `agent`, `method`, `sourceRoot` | How and from where this workspace was installed |
| `packageVersion` | The version that performed the last apply — provenance for reconciliation and legacy three-way compatibility |
| `items` | One entry per installed artifact: strategy, method, files with hashes, JSON key paths |
| `externalPackages` | Packages the user was told to install; recorded, never installed for them |
| `events` | Last few applies (verb, version, action count, conflicts) |

**No secrets, ever.** Only env-var *names* may appear — for example in the
`pi-voice-stt` record. A test asserts nothing value-shaped is persisted.

### The recorded version and the three-way merge

The recorded `packageVersion` gives every comparison a baseline. For each
recorded artifact, the engine compares *source@recorded* from the package's
`.versions/<x.y.z>/` snapshot tree, the installed copy on disk, and
*source@current*. Deterministic `setup` is the public reconciliation command.

| Outcome | What `setup` does |
|---|---|
| Neither moved | Kept |
| Only the source moved | Clean refresh |
| Only your copy moved | **Refreshed — your edit is overwritten.** Reported in the plan as *"locally modified — selecting it overwrites your edits"*, so `--dry-run` shows it before it happens |
| Both moved, to different content | **Conflict**: the run exits `3` before writing anything. Resolve with `--on-conflict theirs` or `--on-conflict ours` |
| Retired upstream | Kept by `setup`; the deprecated `upgrade` proposes removal by name, subject to the ownership rule |

Reconciling toward the package is the point of `setup`: the workspace is meant
to match the version it records. That is why editing a shipped artifact in place
is not a supported customization route — use `.ai/agent-fleet-overrides.md`, add
artifacts under names Agent Fleet does not ship, or leave the item out of the
selection (`setup` never removes what it does not select, so an unselected item
stays installed and frozen). The deprecated `upgrade` verb preserves local edits
instead of overwriting them; if you have relied on that, it is the behavioural
difference to plan for.

If the snapshot is missing (an unpublished local build, or a version older than
`.versions/` retention), the comparison degrades to two-way, the installed copy
is treated as canonical, and the read-only auxiliary `verify` command reports it
as an advisory finding rather than pretending a diff exists.

### Pre-engine workspaces

A workspace with only `.ai/agent-fleet-setup.md` and no state file predates the
installer engine. `setup --migrate --dry-run` previews what it can infer from
that markdown (`agent:`, `version:`) without adopting unrecorded paths. To
mutate a legacy workspace, use `setup --migrate` with an explicit preset,
features, and `--yes`. A workspace with no `version:` at all has no recorded
baseline, so no three-way merge is attempted.

Commit these files if the team should share install state — keep paths relative
so they stay portable. A self-referencing checkout (agent-fleet itself) may
instead `.gitignore` them, since their recorded paths are local to one machine.

## Coms peers serving a role

A role assignment the `agent-hub` harness dispatches can be served by a live
coms peer instead of a freshly spawned native subagent. With the default
`backend: "auto"`, `.pi/agents/dispatch-policy.yaml` decides at dispatch time.
Its routes are keyed by role and name the peer by its own address, which is
distinct from the role:

```yaml
routes:
  reviewer:
    peer: claude-reviewer
    prefer: coms
    fallback: native
```

A parallel instance (`reviewer--p2`) uses its role's route. Explicit `native`
bypasses the route, while explicit `coms` requires the route's live peer and
never falls back. A read-only role (researcher, reviewer) reaches only a peer
launched with `--read-only` that declares it at registration; otherwise it runs
native, or is refused under `fallback: none`. A reviewer route never reaches a
peer address that changed a file in the review's scope: an `auto` route runs a
native reviewer instead, and an explicit `coms` backend or `fallback: none` is
refused before anything starts. How each peer runs is set by the flags of
`just fleet peer <name>`; there is no peer declaration file. A peer started with
`--runner claude-code` is an interactive Claude Code pane plus its bridge — the
one way Claude Code takes part in a fleet. See
[peers serving a role](agents.md#peers-serving-a-role) and
[claude-code-coms-bridge.md](claude-code-coms-bridge.md).

Installing `skill:peer-coms` pulls `hook:coms-stop-hook` in as a companion, which
is what gives a bridged pane exact turn text instead of scraped output.
The hook installs to `.pi/agent-fleet/hooks/coms-stop-hook.mjs` with the rest
of the fleet runtime. Registering it in `.claude/settings.json` stays the
user's step — the installer writes files, and another tool's settings file is
not its to merge. `setup` prints this snippet when the hook is applied:

```json
{ "hooks": { "Stop": [{ "hooks": [{ "type": "command",
    "command": "node $CLAUDE_PROJECT_DIR/.pi/agent-fleet/hooks/coms-stop-hook.mjs" }] }] } }
```

## Templates

### `.ai/agent-fleet-overrides.md`

Copy this in and delete the sections you don't need — anything absent falls
back to that reader's default.

```markdown
# Agent Fleet — Project Overrides
#
# Each section is applied ON TOP of the skill's built-in defaults.
# Keys not listed keep the default. Absent file/section → pure defaults.

## spec-driven-development
spec-dir: docs/changes/prds/{area}
naming:   PRD{n}-{topic}

## planning-and-task-breakdown
plan-dir: docs/changes/plans/{area}
naming:   PLAN-{prd-name}-{phase}
todo:     embedded

## browser-testing-with-devtools
dev-server:  <command to start the local dev server>
ready-check: <url or check that confirms the server is up>
base-url:    <root url>
auth-flow: |
  1. Navigate to <login url>
  2. Submit credentials for the role needed by the screen under test
roles:
  admin:  env APP_TEST_ADMIN_USER / APP_TEST_ADMIN_PASS
  player: env APP_TEST_PLAYER_USER / APP_TEST_PLAYER_PASS
notes: |
  <anything else: self-signed certs, required seed data, ...>

## git-workflow-and-versioning
branching: never

# Optional for pi agent-hub; omit this section to keep default English.
# (`## agent-team` is still accepted as a legacy alias for this section.)
## agent-hub
language: <language name>
rules: <repo-relative rule folder>[, <another folder>]
docs: <repo-relative doc entry point>[, <another file or folder>]

# Required by the quality and build-test flows (`just flow`).
## workflows
quality: <quality command>

# Optional; names (never values) of env vars the sections above reference.
# Only `agent-fleet doctor` reads this — it warns when one is unset.
## env
required: <ENV_VAR_NAME>[, <ANOTHER_NAME>]
```

### `.ai/agent-fleet-setup.md`

Rendered from `.ai/agent-fleet-state.json` by every apply, for humans to read.
Edit the workspace, not this file — the next apply overwrites it.

```markdown
# Agent Fleet — Workspace Setup
#
# Generated from .ai/agent-fleet-state.json by `agent-fleet setup`.
# Edit the workspace, not this file: it is rewritten on every apply.

## workspace-summary
agent:   pi
method:  copy
version: 1.4.2
source:  /home/you/.npm/_npx/<hash>/node_modules/@chankov/agent-fleet

## install-status
skills:     [spec-driven-development, test-driven-development, code-review-and-quality]
commands:   [spec, plan, build]
personas:   [editor, researcher, reviewer]
extensions: []
harnesses:  []
companions: [skills-internal-grilling]
external:   []
updated:    2026-05-22

## verification
- 21 item(s) recorded; run `agent-fleet doctor` for diagnostics.
- No secrets are stored in this file or in .ai/agent-fleet-state.json.
```

### `.ai/stt.json`

Optional. Present only when the `pi-voice-stt` extension is installed and configured. Read by
the extension on every pi session start, ahead of the global `~/.pi/agent/stt.json`. The
canonical format has a nested `provider` object. Runtime `provider.type` values are `openai`,
`openai-compatible`, `azure` (Azure Speech), and `azure-openai` (Azure OpenAI Whisper):

```json
{
  "language": "bg-BG",
  "provider": {
    "type": "azure",
    "apiKeyEnv": "AZURE_SPEECH_KEY",
    "locales": ["bg-BG", "en-US"]
  }
}
```

The setup CLI accepts the aliases `openai`, `groq`, `azure`, and `azure-openai`. These are
installer selections, not interchangeable runtime types: in particular, `groq` is not a
`provider.type`, and `azure` means Azure Speech rather than Azure OpenAI. Setup can generate
the OpenAI configuration from runtime defaults. For Groq, create a complete nested
`.ai/stt.json` with runtime type `openai-compatible` and the actual Groq endpoint/model, then
run setup without `--stt-provider groq`; the alias does not identify the prepared runtime type.
Other OpenAI-compatible services are not Groq and use their own endpoint/model. For Azure
Speech or Azure OpenAI in a workspace without STT settings, create complete nested JSON with
the provider-specific endpoint/deployment settings before setup. Setup does not guess them.

Existing valid nested files are preserved. Supported legacy flat files are also preserved and
produce a warning that runtime compatibility is not guaranteed; setup does not migrate them
automatically. Provider migration or replacement requires a separate explicit action.

The JSON stores only environment-variable names, never credential values. Put values in the
gitignored `.env` at the workspace root, which the managed justfile loads:

```sh
export AZURE_SPEECH_ENDPOINT=https://<resource>.cognitiveservices.azure.com
export AZURE_SPEECH_KEY=<your-resource-key>
```

Setup preserves existing `.env` declarations and values, including `export NAME=...` syntax,
and appends only missing empty placeholders. A direct `provider.endpoint` needs no endpoint
environment variable. Setup validates JSON structure and environment-variable names, but it
does not validate credentials or contact the provider. Full schema and provider examples:
[.pi/extensions/pi-voice-stt/README.md](../.pi/extensions/pi-voice-stt/README.md).

### Complete model profiles

`/af-models <name>` reads `.pi/agents/model-profiles.yaml`. Flat role-to-model
maps (including `<role>.<practice>` keys) remain supported and keep their declared-candidate validation. A `version: 2`
profile declares the whole execution model set independently of
`.ai/agent-fleet-overrides.md`:

```yaml
local-full:
  version: 2
  defaults:
    model: &qwenFull omlx/Qwen4-35B-A3B-4bit
    thinking: off
  allowed-models:
    - *qwenFull
  fallback: none
  routing: native
  dispatcher: *qwenFull
  agents:
    # editor, researcher and reviewer use *qwenFull (see .pi/agents/model-profiles.yaml).
  subagents:
    # Every declared child role uses *qwenFull.
  services:
    watchdog: *qwenFull
    return-extractor: *qwenFull
  panel:
    - { name: qwen-a, model: *qwenFull }
    - { name: qwen-b, model: *qwenFull }
    - { name: qwen-integrator, model: *qwenFull, integrator: true }
```

- `defaults` supplies **every role and every declared child**, including research
  helpers. `agents` and `subagents` contain exceptions. To preserve a role's
  existing selection, omit it from `agents`.
  Each selection accepts a
  model string or `{model, thinking}`.
  Unspecified thinking inherits defaults, then `off`. Tool caps and delegation
  depth remain unchanged. Unknown role/child names are rejected, including a retired
  persona name such as `builder`, except a leftover `orchestrator` entry from before
  that persona was retired, which is ignored.
  `agents` also accepts `<role>.<practice>` keys (`editor.planning: { model, thinking }`)
  for a practice-level selection; see [Per-practice models](#per-practice-models).
- `dispatcher` changes the current Pi session's model and thinking. When omitted,
  the live dispatcher keeps its current selection and may use any Pi model, even
  outside `allowed-models`; that list still applies to workers and peers.
- `services` sets the watchdog and structured-return extractor independently;
  unspecified services use defaults. `panel` supplies 2–5 poll/debate voices and
  an optional single integrator; Poll refuses a panel without one. Poll and Debate (`/af-poll`, `poll_panel`,
  `/af-debate`, `debate_panel`) select the active profile's panel automatically.
  Explicit other panel names are refused while the complete profile is active.
  Without `panel`, two default-model voices are used.
- `routing: native` (default) keeps Hub-owned work on native Pi subprocesses.
  Without `allowed-models` it still refuses explicit coms dispatch, handoff,
  `coms_send` and peer spawning. With `allowed-models`, those peer actions are
  allowed only when the peer's advertised or planned model is on the list
  (exact `provider/model`, or a unique provider-less suffix match); a foreign,
  missing, or `unknown` model is refused, and `claude-code` peers are refused
  because their models cannot be allowlisted. Existing peer processes are not
  reconfigured or stopped. `routing: configured` opts into the existing dispatch
  policy and cannot be combined with `allowed-models`, since a peer's nested
  children cannot be verified by this hub.
- `fallback: none` (default) disables automatic original-model fallback, including
  nested children and workflows. `declared` retains it. Optional `allowed-models`
  is an exact provider/model allowlist checked before actual child spawns and
  fallback attempts. Worker model pickers and session substitutions respect it;
  the live dispatcher is checked only when `dispatcher` is explicit.
  This governs Fleet model execution; it is not an OS/network sandbox for arbitrary
  shell commands or unrelated applications.

Activation validates the complete profile and Pi availability of its referenced
models before changing settings. Missing models leave the previous configuration
in place. Busy dispatchers, agents and poll/debate runs refuse switching: wait for
completion first. On leaving a complete profile, the previous dispatcher, thinking
and manual model/sub-role/substitution settings are restored before applying the
next profile. A fresh Pi session clears the active profile; select it again there.

The profile is passed through the owned process tree. Workflow commands started
from that session inherit its role models, thinking, panel and fallback policy.
Separately started fleet sessions/standing peers retain their own configuration.
The bundled `local-full` profile explicitly covers all shipped child roles and needs
no project model overrides. Every role, service and panel entry uses the single
`omlx/Qwen4-35B-A3B-4bit` model. The `local-workers` profile uses that same local
model for agents, subagents, services and panel voices, while the live operator keeps its
current selection; its peer allowlist refuses non-local coms models.
The model must be registered in Pi and served by the incoai provider. Selecting a profile
does not download or register models.

## System 1 dispatch advice and communication

Fleet `1` opens the session-only System 1 communication viewer; capture requires
explicit opt-in. The operator may call `dispatch_triage` when its separate
human-owned configuration permits it. Both remain off by default; installation
does not authorize live requests or calibrate the policy. See the
[configuration, keys, privacy and evaluation guide](system1-dispatch-triage.md).

### Fleet Dashboard thinking shortcut

In the Fleet Dashboard (**Alt+A**), select a native role or the researcher
with **↑/↓**, then use **←/→** to decrease/increase its thinking level
(`off`, `minimal`, `low`, `medium`, `high`, `xhigh`). The arrows stop at either end.
Changes are session-only and apply on the next dispatch or `spawn_research`,
not to an already-running request. External coms peers, delegates and anonymous
research helpers do not support this shortcut.

## Unified System 1 v2 configuration

The runtime source is `.ai/system1.json` version 2 with independent consumer sections, one immutable session snapshot and a shared service. Installation selection remains separate. See [the unified configuration contract](system1-config.md) for setup, explicit migration, retained backups, diagnostics and remote/local off semantics. Legacy JSON files and `watchdog-system1` in Markdown are not runtime sources. v1 requires explicit migration and cannot start inference. Persisted Task Triage obligations remain enforced when inference is off or unavailable. D10 is not activated by this change.
