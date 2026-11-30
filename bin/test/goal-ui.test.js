// Real-TTY smoke for the Hub goal panel (PLAN-af-goal task 8): production Hub in a
// PTY, fake inference only. A scripted model asks for a goal, builds the ledger and
// proposes; the test answers the confirmation like a human would (Enter on the
// first option), then checks the checklist below the prompt and that clearing it
// removes the panel. In between the Hub continues on its own and pauses once its
// turns record no progress. Automation is not a human UI sign-off.
import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../../", import.meta.url));

const probe = String.raw`
import { appendFileSync, writeFileSync } from "node:fs";
import { createAssistantMessageEventStream } from "@earendil-works/pi-ai";
const record = (event: unknown) => appendFileSync(process.env.GOAL_UI_EVENTS!, JSON.stringify(event) + "\n");
const condition = "the goal UI probe holds";
const steps: any[] = [
  { name: "propose_goal", arguments: { condition } },
  { name: "set_assertions", arguments: { assertions: [
    { id: "AF-1", tag: "test", text: "probe test passes", source: "goal UI smoke", test_command: "true" },
    { id: "AF-2", tag: "manual", text: "the panel reads well", source: "goal UI smoke" } ] } },
  { name: "propose_goal", arguments: { condition } },
];
export default function (pi: any) {
  let calls = 0;
  pi.on("session_start", () => writeFileSync(process.env.GOAL_UI_READY!, "{}"));
  pi.on("input", (event: any) => { record({ event: "input", source: event.source, goal: String(event.text).startsWith("[Hub goal") }); return { action: "continue" }; });
  pi.on("agent_settled", (event: any) => record({ event: "settled", aborted: event.aborted }));
  pi.registerProvider("goal-ui", {
    name: "goal-ui", baseUrl: "http://127.0.0.1", apiKey: "fixture", api: "goal-ui-api",
    models: [{ id: "m", name: "m", reasoning: false, input: ["text"], cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 64000, maxTokens: 2000 }],
    streamSimple(model: any, _ctx: any, options: any) {
      const stream = createAssistantMessageEventStream();
      queueMicrotask(() => {
        const step = steps[calls++];
        record({ event: "provider", call: calls });
        const msg: any = { role: "assistant", content: [], api: model.api, provider: model.provider, model: model.id, usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, stopReason: step ? "toolUse" : "stop", timestamp: Date.now() };
        stream.push({ type: "start", partial: msg });
        // The esc scene holds the first Hub-started turn open until the human presses Esc.
        if (process.env.GOAL_UI_SCENE === "esc" && calls === 5) {
          const abort = () => { msg.stopReason = "aborted"; msg.errorMessage = "aborted by the test"; stream.push({ type: "error", reason: "aborted", error: msg }); stream.end(); };
          if (options?.signal?.aborted) abort(); else options?.signal?.addEventListener("abort", abort, { once: true });
          return;
        }
        if (step) {
          const call = { type: "toolCall", id: "goal-ui-" + calls, name: step.name, arguments: step.arguments };
          msg.content.push(call);
          stream.push({ type: "toolcall_start", contentIndex: 0, partial: msg });
          stream.push({ type: "toolcall_end", contentIndex: 0, toolCall: call, partial: msg });
        } else {
          const text = "GOAL_UI_TURN_DONE";
          msg.content.push({ type: "text", text });
          stream.push({ type: "text_start", contentIndex: 0, partial: msg });
          stream.push({ type: "text_delta", contentIndex: 0, delta: text, partial: msg });
          stream.push({ type: "text_end", contentIndex: 0, content: text, partial: msg });
        }
        stream.push({ type: "done", reason: msg.stopReason, message: msg }); stream.end();
      });
      return stream;
    },
  });
}
`;

function prepare(scene = "plain") {
	const workspace = mkdtempSync(join(tmpdir(), "goal-ui-"));
	for (const dir of [".ai", "home", "agent"]) mkdirSync(join(workspace, dir), { mode: 0o700 });
	writeFileSync(join(workspace, ".ai/agent-fleet-overrides.md"), "## agent-hub\nwatchdog-system1: off\n", { mode: 0o600 });
	writeFileSync(join(workspace, "package.json"), '{"type":"module"}');
	writeFileSync(join(workspace, "probe.ts"), probe);
	// A goal row can be proven only for an observable revision, so the workspace is a
	// committed Git repository; the runtime files stay ignored and never move it.
	writeFileSync(join(workspace, ".gitignore"), "home/\nagent/\n.pi/\nready.json\nevents.ndjson\n");
	for (const git of [["init", "-q"], ["add", "-A"], ["-c", "user.name=goal-ui", "-c", "user.email=goal-ui@example.invalid", "commit", "-qm", "init"]]) {
		const result = spawnSync("git", git, { cwd: workspace, encoding: "utf-8" });
		assert.equal(result.status, 0, `git ${git.join(" ")}: ${result.stderr}`);
	}
	const env = { PATH: process.env.PATH, TERM: "xterm-256color", LANG: "C.UTF-8", HOME: join(workspace, "home"), PI_CODING_AGENT_DIR: join(workspace, "agent"),
		PI_OFFLINE: "1", AGENT_SKILLS_NO_UPDATE_CHECK: "1", GOAL_UI_READY: join(workspace, "ready.json"), GOAL_UI_EVENTS: join(workspace, "events.ndjson"), GOAL_UI_SCENE: scene,
		NODE_OPTIONS: `--import=${join(root, "bin/test/helpers/system1-no-network.js")}` };
	const args = ["--offline", "--no-approve", "--no-extensions", "--no-skills", "--no-context-files", "--no-prompt-templates", "--no-themes", "--no-session",
		"-e", join(root, ".pi/harnesses/damage-control-continue/index.ts"),
		"-e", join(root, ".pi/harnesses/ask-user-remote/index.ts"),
		"-e", join(root, ".pi/harnesses/agent-hub/index.ts"),
		"-e", join(workspace, "probe.ts"),
		"--solo", "--model", "goal-ui/m"];
	return { workspace, executable: join(root, "node_modules/.bin/pi"), args, env };
}

test("real Pi TTY shows the confirmed goal, continues on its own, pauses without progress and clears", { timeout: 120000 }, t => {
	const prepared = prepare();
	t.after(() => rmSync(prepared.workspace, { recursive: true, force: true }));
	const script = `
import os, pty, select, time, pathlib, fcntl, termios, struct, signal, re
ready=pathlib.Path(${JSON.stringify(join(prepared.workspace, "ready.json"))})
pid,fd=pty.fork()
if pid==0:
 os.chdir(${JSON.stringify(prepared.workspace)})
 os.execve(${JSON.stringify(prepared.executable)}, ${JSON.stringify([prepared.executable, ...prepared.args])}, dict(os.environ))
def size(rows,cols):
 fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack("HHHH",rows,cols,0,0));os.kill(pid,signal.SIGWINCH)
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack("HHHH",30,120,0,0))
buf=bytearray()
def drain(seconds):
 end=time.time()+seconds
 while time.time()<end:
  r,_,_=select.select([fd],[],[],.1)
  if r:
   try: buf.extend(os.read(fd,65536))
   except OSError: return
def wait_for(pattern,start=0,seconds=20):
 deadline=time.time()+seconds
 while time.time()<deadline:
  drain(.1)
  if re.search(pattern,bytes(buf[start:])): return
 raise RuntimeError("not rendered: "+pattern.decode())
PANEL=rb"goal \\d+/\\d+"
try:
 deadline=time.time()+25
 while not ready.exists() and time.time()<deadline: drain(.2)
 if not ready.exists(): raise RuntimeError("fixture not ready")
 drain(1)
 os.write(fd,b"Keep working until the goal UI probe holds\\r")
 wait_for(rb"pursue this goal")
 drain(.5)
 if re.search(PANEL,bytes(buf)): raise RuntimeError("panel shown before the human confirmed")
 os.write(fd,b"\\r")
 wait_for(rb"GOAL_UI_TURN_DONE")
 # Nothing the scripted model does changes a row: the Hub continues on its own, then
 # pauses after two of its turns with no recorded progress.
 wait_for(rb"\\[Hub goal .{1,4} not met\\]")
 wait_for(rb"no recorded progress",0,40)
 wait_for(PANEL)
 # A resize repaints the whole screen: the panel is part of the current frame.
 mark=len(buf);size(30,110);drain(1.5)
 if not re.search(PANEL,bytes(buf[mark:])): raise RuntimeError("panel missing from a full repaint")
 if b"AF-1" not in buf[mark:]: raise RuntimeError("checklist rows missing")
 if os.environ.get("GOAL_UI_DUMP"): print(re.sub(rb"\x1b\[[0-9;?]*[A-Za-z]",b"",bytes(buf[mark:])).decode(errors="replace"))
 os.write(fd,b"/af-goal clear\\r")
 wait_for(rb"Hub goal cleared")
 mark=len(buf);size(30,100);drain(1.5)
 if re.search(PANEL,bytes(buf[mark:])): raise RuntimeError("panel still shown after /af-goal clear")
 os.write(fd,b"/quit\\r");drain(1)
 deadline=time.time()+5
 status=None
 while time.time()<deadline:
  waited,code=os.waitpid(pid,os.WNOHANG)
  if waited: status=code;break
  drain(.1)
 if status is None: raise RuntimeError("Pi did not exit after /quit")
 if os.waitstatus_to_exitcode(status)!=0: raise RuntimeError("Pi nonzero exit")
 print("GOAL_UI_SMOKE_PASS")
except Exception as error:
 print(str(error));print(bytes(buf).decode(errors="replace")[-6000:]);raise SystemExit(1)
finally:
 try: os.kill(pid,signal.SIGKILL)
 except ProcessLookupError: pass
`;
	const result = spawnSync("python3", ["-c", script], { encoding: "utf8", env: { ...prepared.env, ...(process.env.GOAL_UI_DUMP ? { GOAL_UI_DUMP: "1" } : {}) }, timeout: 115000, maxBuffer: 4 * 1024 * 1024 });
	if (process.env.GOAL_UI_DUMP) console.log(result.stdout);
	assert.equal(result.status, 0, result.stderr + result.stdout);
	assert.match(result.stdout, /GOAL_UI_SMOKE_PASS/);
	assert.doesNotMatch(result.stdout + result.stderr, /offline tests forbid network/);
});

test("real Pi TTY: Esc during a Hub-started turn pauses the goal; /af-goal resume continues it", { timeout: 120000 }, t => {
	const prepared = prepare("esc");
	t.after(() => rmSync(prepared.workspace, { recursive: true, force: true }));
	const script = `
import os, pty, select, time, pathlib, fcntl, termios, struct, signal, re, json
ready=pathlib.Path(${JSON.stringify(join(prepared.workspace, "ready.json"))})
log=pathlib.Path(${JSON.stringify(join(prepared.workspace, "events.ndjson"))})
def events(): return [json.loads(line) for line in log.read_text().splitlines()] if log.exists() else []
pid,fd=pty.fork()
if pid==0:
 os.chdir(${JSON.stringify(prepared.workspace)})
 os.execve(${JSON.stringify(prepared.executable)}, ${JSON.stringify([prepared.executable, ...prepared.args])}, dict(os.environ))
fcntl.ioctl(fd,termios.TIOCSWINSZ,struct.pack("HHHH",30,120,0,0))
buf=bytearray()
def drain(seconds):
 end=time.time()+seconds
 while time.time()<end:
  r,_,_=select.select([fd],[],[],.1)
  if r:
   try: buf.extend(os.read(fd,65536))
   except OSError: return
def wait_for(pattern,start=0,seconds=20):
 deadline=time.time()+seconds
 while time.time()<deadline:
  drain(.1)
  if re.search(pattern,bytes(buf[start:])): return
 raise RuntimeError("not rendered: "+pattern.decode())
MARKER=rb"\\[Hub goal .{1,4} not met\\]"
try:
 deadline=time.time()+25
 while not ready.exists() and time.time()<deadline: drain(.2)
 if not ready.exists(): raise RuntimeError("fixture not ready")
 drain(1)
 os.write(fd,b"Keep working until the goal UI probe holds\\r")
 wait_for(rb"pursue this goal")
 drain(.5);os.write(fd,b"\\r")
 wait_for(MARKER)
 drain(1)
 os.write(fd,b"\\x1b")
 wait_for(rb"the turn was interrupted")
 drain(3)
 before=events()
 goal_inputs=lambda rows:[r for r in rows if r.get("event")=="input" and r.get("goal")]
 if len(goal_inputs(before))!=1: raise RuntimeError("expected one Hub-started turn before Esc: "+json.dumps(before))
 if [r for r in before if r.get("event")=="settled"][-1].get("aborted") is not True: raise RuntimeError("the last settle was not aborted: "+json.dumps(before))
 mark=len(buf)
 os.write(fd,b"/af-goal resume\\r")
 deadline=time.time()+40
 while time.time()<deadline and not (len(goal_inputs(events()))>=3 and re.search(rb"no recorded progress",bytes(buf[mark:]))): drain(.2)
 after=events()
 if len(goal_inputs(after))!=3: raise RuntimeError("expected two Hub-started turns after resume: "+json.dumps(after[len(before):]))
 if not re.search(rb"no recorded progress",bytes(buf[mark:])): raise RuntimeError("no pause after the resumed turns")
 mark=len(buf);os.write(fd,b"/af-goal\\r");wait_for(rb"Continuations: 3",mark)
 os.write(fd,b"/af-goal clear\\r");wait_for(rb"Hub goal cleared",mark)
 os.write(fd,b"/quit\\r");drain(1)
 deadline=time.time()+5
 status=None
 while time.time()<deadline:
  waited,code=os.waitpid(pid,os.WNOHANG)
  if waited: status=code;break
  drain(.1)
 if status is None: raise RuntimeError("Pi did not exit after /quit")
 if os.waitstatus_to_exitcode(status)!=0: raise RuntimeError("Pi nonzero exit")
 print("GOAL_UI_ESC_PASS")
except Exception as error:
 print(str(error));print(bytes(buf).decode(errors="replace")[-6000:])
 if os.environ.get("GOAL_UI_TRACE"): pathlib.Path(os.environ["GOAL_UI_TRACE"]).write_bytes(bytes(buf))
 raise SystemExit(1)
finally:
 try: os.kill(pid,signal.SIGKILL)
 except ProcessLookupError: pass
`;
	const result = spawnSync("python3", ["-c", script], { encoding: "utf8", env: { ...prepared.env, ...(process.env.GOAL_UI_TRACE ? { GOAL_UI_TRACE: process.env.GOAL_UI_TRACE } : {}) }, timeout: 115000, maxBuffer: 4 * 1024 * 1024 });
	assert.equal(result.status, 0, result.stderr + result.stdout);
	assert.match(result.stdout, /GOAL_UI_ESC_PASS/);
});
