import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, mkdirSync, appendFileSync, readFileSync, existsSync, readdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { commandPath, digest, receiptPath } from "./durable-entry-store.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));


export async function exercise(t: TestContext, terminal: boolean, crash: boolean | 'batch' | 'journal' | 'stale' | 'before' | 'result' | 'worktree' | 'decision' | 'expiry' | 'panel' | 'panel-cancel' | 'request-cancel' | 'missing-binding'=false, tempRoot = tmpdir()) {
	const panelMode=crash==='panel'||crash==='panel-cancel'||crash==='request-cancel';
	const dir = mkdtempSync(join(tempRoot, "fleet-durable-entry-"));
	const cwd = join(dir, "project");
	const agentDir = join(dir, "agent");
	mkdirSync(join(cwd, "agents"), { recursive: true });
	mkdirSync(agentDir);
	if (!terminal) writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"));
	symlinkSync(join(root, "agents/editor.md"), join(cwd, "agents/editor.md"));
	mkdirSync(join(cwd, ".pi"));
	symlinkSync(join(root, "justfile"), join(cwd, "justfile"));
	for (const name of ["agent-fleet", "harnesses", "extensions"]) symlinkSync(join(root, ".pi", name), join(cwd, ".pi", name));
	writeFileSync(join(cwd, ".pi/damage-control-rules.yaml"), "zeroAccessPaths: [protected.txt]\n");
	writeFileSync(join(cwd, "safe.txt"), "SAFE-SOURCE-FIXTURE");
	writeFileSync(join(cwd, "protected.txt"), "NEVER-TRANSMIT-FIXTURE");
	let allowReply = crash === 'batch' || crash === 'stale' || crash === 'before' || crash === 'result';
	const calls: { messages: unknown; pid: string | undefined; tools: unknown }[] = [];
	const server = createServer(async (req, res) => {
		if (req.method !== "POST" || req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		assert.equal(req.headers.authorization, "Bearer fixture");
		const { messages, tools, model } = JSON.parse(Buffer.concat(chunks).toString());
		assert.equal(model, "offline");
		if (crash) appendFileSync(join(dir,"effect.journal"), "applied\n", {flush:true}); // external service commits before it can reply
		const number = calls.push({ messages, tools, pid: req.headers["x-fixture-process"] as string | undefined });
		const askRead = messages.at(-1)?.content === "Read safe and protected fixture files.";
		while (!allowReply && !res.destroyed) await delay(20);
		if (res.destroyed) return;
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const delta = askRead ? { role: "assistant", tool_calls: ["safe.txt", "protected.txt"].map((path, index) => ({
			index, id: `read-${index}`, type: "function", function: { name: "read", arguments: JSON.stringify({ path }) },
		})) } : { role: "assistant", content: messages.at(-1)?.content === "terminal-tail-check" ? Array.from({length: 20}, (_, i) => `tail-line-${String(i).padStart(2, "0")}`).join("\n") + "\n\u001b]0;UNTRUSTED-TITLE\u0007tail-end" : `fixture-original-${number}`, // Enough hidden reasoning to cross Durable's default keep-recent budget, without padding the terminal history.
			...(terminal && [2, 4].includes(number) ? { reasoning_content: "thinking ".repeat(14000) } : {}) };
		for (const choice of [
			{ index: 0, delta, finish_reason: null },
			{ index: 0, delta: {}, finish_reason: askRead ? "tool_calls" : "stop" },
		]) res.write(`data: ${JSON.stringify({ id: `fixture-${number}`, object: "chat.completion.chunk", created: 1, model: "offline", choices: [choice], usage: { prompt_tokens: terminal && number === 4 ? 31000 : 17, completion_tokens: 3, total_tokens: terminal && number === 4 ? 31003 : 20 } })}\n\n`);
		res.end("data: [DONE]\n\n");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
		baseUrl: `${origin}/v1`, api: "openai-completions", apiKey: "fixture", models: [{ id: "offline", name: "Offline fixture", contextWindow: 32000, maxTokens: 2048 }],
	} } }));
	const preload = join(dir, "fixture-fetch.mjs");
	writeFileSync(preload, `
import {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
if (tmpdir() !== ${JSON.stringify(tempRoot)}) throw Error('Durable fixture child lost its private temporary directory');
if (process.argv[1]?.endsWith('/durable-entry-host.ts') && ${crash==='journal'}) {
 const journal=readFileSync(${JSON.stringify(join(dir,'journal-path'))},'utf8');
 writeFileSync(${JSON.stringify(join(dir,'journal-at-host-entry'))},readFileSync(journal));
}
if (process.argv[1]?.endsWith('/durable-entry-host.ts')) appendFileSync(${JSON.stringify(join(dir,'host-starts'))}, String(process.pid)+'\\n');
if (process.argv[1]?.endsWith('/durable-entry-host.ts') && ${crash === 'stale'} && (await import('node:fs')).readFileSync(${JSON.stringify(join(dir,'host-starts'))},'utf8').trim().split('\\n').length===1) process.kill(process.pid,'SIGKILL');
if (process.argv[1]?.endsWith('/durable-entry-host.ts') && ${crash === 'before' || crash === 'worktree' || crash === 'journal' || crash === 'missing-binding'} && !process.env.FIXTURE_RECOVERY) process.kill(process.pid,'SIGKILL');
if (process.argv[1]?.endsWith('/durable-entry-host.ts') && ${JSON.stringify(crash)} === 'result') {
 const fs=(await import('node:fs')).default, unlink=fs.unlinkSync;
 fs.unlinkSync=path=>{ if(String(path).endsWith('/active.json')) process.kill(process.pid,'SIGKILL'); return unlink(path); };
 (await import('node:module')).syncBuiltinESMExports();
}
const request = globalThis.fetch;
globalThis.fetch = (input, init) => {
 const url = new URL(input.url ?? input);
 if (url.origin !== ${JSON.stringify(origin)}) throw Error('Fixture forbids non-loopback inference');
 const headers = new Headers(init?.headers); headers.set('x-fixture-process', String(process.pid));
 return request(input, {...init, headers});
};
`);
	// Keep fixture secrets isolated while forwarding the designated writable scratch
	// to just, tmux, the UI and detached hosts. Pi also uses it for its loader cache.
	const childEnv = {
		HOME: dir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", NODE_OPTIONS: `--import=${preload}`,
		TMPDIR: tempRoot, TMP: tempRoot, TEMP: tempRoot,
	};
	const uiChildren = new Set<ReturnType<typeof start>>();
	function start(...args: string[]) {
		const pi = fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
		const bin = join(dir, "bin");
		if (!readdirSync(dir).includes("bin")) { mkdirSync(bin); symlinkSync(pi, join(bin, "pi")); }
		const child = spawn("just", ["fleet", "hub", "--mode", "rpc", "--model", "fixture/offline", ...args], {
			cwd, detached: true, stdio: ["pipe", "pipe", "pipe"],
			env: { ...childEnv, ...(panelMode?{HERDR_PANE_ID:"wT:p1",AGENT_FLEET_PROFILE_ID:"test",AGENT_FLEET_MONITOR_RUNTIME_DIR:join(dir,"m")}:{}), PATH: `${bin}:${process.env.PATH}` },
		});
		const events: any[] = [];
		let stderr = "";
		child.stderr.on("data", data => { stderr += data; });
		createInterface({ input: child.stdout }).on("line", line => { try { const event=JSON.parse(line); events.push(event); if(crash!=="decision" && crash!=="expiry" && !panelMode && event.method === "select" && event.title?.includes("protected.txt") && event.options?.includes("Keep blocked")) child.stdin.write(JSON.stringify({type:"extension_ui_response",id:event.id,value:"Keep blocked"})+"\n"); } catch { stderr += line + "\n"; } });
		const exited = once(child, "exit");
		let serial = 0;
		const ui = {
			events,
			exited,
			answer:(id:string,value:string)=>child.stdin.write(JSON.stringify({type:"extension_ui_response",id,value})+"\n"),
            diagnostics: () => stderr + JSON.stringify(events.slice(-12)),
			async rpc(type: string, extra = {}) {
				const id = `fixture-${++serial}`;
				child.stdin.write(JSON.stringify({ type, id, ...extra }) + "\n");
				const response = await until(() => events.find(event => event.type === "response" && event.id === id), () => stderr + JSON.stringify(events.slice(-12)));
				assert.equal(response.success, true, JSON.stringify(response));
				return response.data;
			},
			async stop() {
				if (child.exitCode === null && child.signalCode === null) process.kill(-child.pid!, "SIGKILL");
				await exited;
			},
		};
		return ui;
	}
	async function until<T>(read: () => T | undefined, detail: () => string = () => JSON.stringify(calls)) {
		// A cold Pi extension load can exceed 16 seconds in a confined reviewer.
		const deadline = performance.now() + 90_000;
		while (performance.now() < deadline) {
			const value = read();
			if (value !== undefined) return value;
			await delay(50);
		}
		throw Error(`Timed out: ${detail()}`);
	}
	function open(...args: string[]) { const ui = start(...args); uiChildren.add(ui); return ui; }
	async function message(ui: ReturnType<typeof start>, customType: string, text?: string) {
		return until(() => ui.events.find(event => event.type === "message_end" && event.message?.customType === customType && (text === undefined || event.message.content === text))?.message,
			ui.diagnostics);
	}
	let stopTerminal: (() => void) | undefined;
	t.after(async () => {
		stopTerminal?.();
		allowReply = true;
		for (const ui of uiChildren) await ui.stop();
		server.closeAllConnections();
		await new Promise<void>(resolve => server.close(() => resolve()));
		rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
	});

	if (terminal) {
		const socket = join(dir, "tmux");
		const bin = join(dir, "bin");
		mkdirSync(bin);
		symlinkSync(fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent"))), join(bin, "pi"));
		const tmux = (...args: string[]) => execFileSync("tmux", ["-S", socket, ...args], { encoding: "utf8", cwd,
			env: { ...childEnv, PATH: `${bin}:${process.env.PATH}` } });
		const launch = (name: string, ...args: string[]) => tmux("new-session", "-d", "-x", "180", "-y", "90", "-s", name, "just", "fleet", "hub", "--provider", "fixture", "--model", "offline", ...args);
		const screen = (name: string) => tmux("capture-pane", "-p", "-t", name);
		const wait = (name: string, marker: string) => until(() => screen(name).includes(marker) || undefined, () => screen(name));
		const enter = (text: string) => { tmux("send-keys", "-t", "live", "-l", text); tmux("send-keys", "-t", "live", "Enter"); };
		launch("live", "short-question-one", "short-question-two");
		stopTerminal = () => tmux("kill-server");
		allowReply = true;
		// Unknown project trust is denied by default by the SDK owner.
		await wait("live", "--hub-durable-session");
		const id = screen("live").match(/--hub-durable-session\s+([a-f0-9-]{36})/)![1];
		await wait("live", "result: fixture-original-1");
		assert.match(JSON.stringify(calls[0].messages), /short-question-one/);
		await wait("live", "result: fixture-original-2");
        assert.equal(calls.length,2); assert.match(JSON.stringify((calls[1].messages as unknown[]).at(-1)),/short-question-two/);
		enter("/hub-compact"); await wait("live", "fixture-original-3");
		const rows = (name: string) => screen(name).split("\n").map(s => s.trim()).filter(s => /^(input|result|compaction):/.test(s));
		const live = rows("live");
		assert.equal(live.filter(s => s.startsWith("compaction:")).length, 1);
		assert.doesNotMatch(screen("live"), /short-question-one|fixture-original-1/);
		assert.equal(screen("live").split("fixture-original-3").length, 2);
		launch("reconnected", "--hub-durable-session", id);
		tmux("kill-session", "-t", "live");
		await wait("reconnected", "fixture-original-3");
		assert.deepEqual(rows("reconnected"), live);
		assert.equal(screen("reconnected").split("fixture-original-3").length, 2);
		assert.equal(calls.length, 3);
		tmux("send-keys", "-t", "reconnected", "continue", "Enter");
		await wait("reconnected", "result: fixture-original-4");
		const retained = (calls[3].messages as {role: string; content: string}[]).filter(m => /^(short-question-|fixture-original-[12]$)/.test(m.content));
		assert.deepEqual(live.filter(s => !s.startsWith("compaction:")), retained.map(m => `${m.role === "user" ? "input" : "result"}: ${m.content}`));
		assert.equal(calls.length, 4);
		for (const name of ["short-question-one", "fixture-original-1"]) assert.ok(!screen("reconnected").includes(name));
		tmux("send-keys", "-t", "reconnected", "next", "Enter");
		await wait("reconnected", "result: fixture-original-6");
		const automatic = rows("reconnected");
		assert.deepEqual(automatic.filter(s => !s.startsWith("compaction:")), ["result: fixture-original-4", "input: next", "result: fixture-original-6"]);
		const checkAuto = (pane: string) => {
			const text = screen(pane);
			assert.equal(text.split("fixture-original-5").length, 2);
			assert.doesNotMatch(text, /fixture-original-[123]|short-question/);
			assert.deepEqual(rows(pane), automatic);
		};
		checkAuto("reconnected");
		launch("passive", "--hub-durable-session", id);
		tmux("kill-session", "-t", "reconnected");
		await wait("passive", "result: fixture-original-6");
		checkAuto("passive");
		assert.equal(calls.length, 6);
		tmux("resize-window", "-t", "passive", "-x", "80", "-y", "32");
		tmux("send-keys", "-t", "passive", "terminal-tail-check", "Enter");
		await wait("passive", "tail-end");
		const tail = (name: string) => screen(name).split("\n").filter(line => /tail-line-|tail-end/.test(line)).map(line => line.trim());
		const liveTail = tail("passive");
		assert.ok(liveTail.at(-1)?.includes("tail-end"));
		assert.doesNotMatch(screen("passive"), /tail-line-00|UNTRUSTED-TITLE/);
		assert.doesNotMatch(tmux("display-message", "-p", "-t", "passive", "#{pane_title}"), /UNTRUSTED-TITLE/);
		const count = calls.length;
		launch("tailagain", "--hub-durable-session", id);
		tmux("resize-window", "-t", "tailagain", "-x", "80", "-y", "32");
		await wait("tailagain", "tail-end");
		assert.deepEqual(tail("tailagain"), liveTail);
		assert.equal(calls.length, count);
		return;
	}

    if(crash==='batch') {
        const bin=join(dir,'bin'); mkdirSync(bin); symlinkSync(fileURLToPath(new URL('./bundle/cli.js',import.meta.resolve('@earendil-works/pi-coding-agent'))),join(bin,'pi'));
        for(const [flags,input] of [[['--print','batch print'],''],[['--mode','json','batch json'],''],[[],'batch pipe']] as [string[],string][]) {
            const child=spawn('just',['fleet','hub','--model','fixture/offline',...flags],{cwd,env:{...childEnv,PATH:`${bin}:${process.env.PATH}`}});
            const done=once(child,'close'); let out='',err=''; child.stdout.on('data',d=>out+=d); child.stderr.on('data',d=>err+=d); child.stdin.end(input);
            const count=calls.length; assert.equal((await done)[0],0,err); assert.equal(calls.length,count+1,err);
            assert.match(out,new RegExp(`fixture-original-${count+1}`)); assert.match(JSON.stringify(calls[count].messages),new RegExp(input||flags.at(-1)!));
        }
        return;
    }
	if(crash==='decision'||crash==='expiry'||panelMode) {
        allowReply=true;
        const ui=open(); const sid=(await message(ui,'hub-durable-session')).details.sessionId;
        await ui.rpc('prompt',{message:'Read safe and protected fixture files.'});
        const dialog=await until(()=>ui.events.find(e=>e.method==='select'&&e.title?.includes('protected.txt')),ui.diagnostics);
        const wait=await message(ui,'hub-durable-wait');
        if(panelMode) {
          const panel=(pane:string)=>JSON.parse(execFileSync('python3',['-c',`import sys,json;sys.path.insert(0,sys.argv[1]);import tasks;print(json.dumps(tasks.tasks_for_pane(sys.argv[2],env={"AGENT_FLEET_PROFILE_ID":"test","AGENT_FLEET_MONITOR_RUNTIME_DIR":sys.argv[3]})))`,join(root,'.pi/agent-fleet/hermes/plugins/agent-fleet-herdr/dashboard'),pane,join(dir,'m')],{encoding:'utf8'}));
          const state=()=>panel('wT:p1').tasks.find((r:any)=>r.id===wait.details.decisionId)?.state;
          assert.equal(state(),'waiting_decision');
          const row=join(dir,'m','decision-'+digest('test\0wT:p1'),wait.details.decisionId+'.json');
          const key=digest(wait.details.requestId);
          const durableState=()=>panel('wT:p1').tasks.find((r:any)=>r.id===key)?.state;
          assert.equal(durableState(),'waiting_decision');
          if (crash==='request-cancel') {
            const observer=open('--hub-durable-session',sid);
            await message(observer,'hub-durable-wait');
            const starts=readFileSync(join(dir,'host-starts'),'utf8');
            await observer.rpc('prompt',{message:'/hub-cancel '+wait.details.requestId});
            const cancelling=await until(()=>observer.events.find(e=>e.message?.customType==='hub-durable-state'&&e.message.details.state==='cancelling'),observer.diagnostics);
            assert.equal(cancelling.message.details.requestId,wait.details.requestId);
            ui.answer(dialog.id,'Allow once');
            await until(()=>durableState()==='stopped',observer.diagnostics);
            const stopped=await until(()=>observer.events.find(e=>e.message?.customType==='hub-durable-state'&&e.message.details.state==='stopped'),observer.diagnostics);
            assert.equal(stopped.message.details.requestId,wait.details.requestId);
            assert.equal(calls.length,1);
            assert.equal(readFileSync(join(dir,'host-starts'),'utf8'),starts);
            return;
          }
          if (crash==='panel-cancel') {
            const observer=open('--hub-durable-session',sid); await message(observer,'hub-durable-wait');
            await observer.rpc('prompt',{message:'/hub-cancel-decision '+wait.details.decisionId});
            await message(observer,'hub-durable-cancelled');
            assert.ok(existsSync(row)); assert.equal(state(),'cancelled'); assert.equal(calls.length,1);
            ui.answer(dialog.id,'Allow once'); await until(()=>calls[1]);
            assert.doesNotMatch(JSON.stringify(calls[1].messages),/NEVER-TRANSMIT-FIXTURE/); return;
          }
          // Deterministic PID reuse: the live PID matches, the saved starttime does not.
          const saved=readFileSync(row,'utf8'); const stale=JSON.parse(saved);
          stale.instance=stale.instance.split(':')[0]+':0'; writeFileSync(row,JSON.stringify(stale));
          assert.equal(state(),'ui_disconnected'); writeFileSync(row,saved); assert.equal(state(),'waiting_decision');
          await ui.stop();
          await until(()=>calls[1]); // Detached host consumes denial once; not caused by observation.
          const starts=()=>readFileSync(join(dir,'host-starts'),'utf8'); const effects=()=>readFileSync(join(dir,'effect.journal'),'utf8');
          const before=[starts(),effects(),calls.length];
          for(let i=0;i<3;i++)assert.equal(state(),'ui_disconnected');
          assert.ok(!panel('wT:p2').tasks.some((r:any)=>r.id===wait.details.decisionId));
          assert.deepEqual([starts(),effects(),calls.length],before);
          assert.doesNotMatch(JSON.stringify(calls[1].messages),/NEVER-TRANSMIT-FIXTURE/); return;
        }
        const observer=open('--hub-durable-session',sid); await message(observer,'hub-durable-session');
        assert.deepEqual((await message(observer,'hub-durable-wait')).details,wait.details);
        assert.equal(calls.length,1);
        if(crash==='expiry'){await delay(30050); }else{
        await observer.rpc('prompt',{message:'/hub-cancel-decision '+wait.details.decisionId});
        await message(observer,'hub-durable-cancelled'); }
        ui.answer(dialog.id,'Allow once'); await until(()=>calls[1],ui.diagnostics);
        assert.doesNotMatch(JSON.stringify(calls[1].messages),/NEVER-TRANSMIT-FIXTURE/);
        await message(ui,'hub-durable-result','fixture-original-2');
        assert.equal(calls.length,2); return;
    }
    if (crash === 'journal' || crash === 'stale' || crash === 'before' || crash === 'result' || crash === 'worktree' || crash === 'missing-binding') {
		const ui=open(); const id=(await message(ui,'hub-durable-session')).details.sessionId;
		if(crash==='journal') writeFileSync(join(dir,'journal-path'),(await ui.rpc('get_state')).sessionFile);
		await ui.rpc('prompt',{message:'Apply fixture operation once'});
		const startsPath=join(dir,'host-starts');
		const pid=await until(()=>existsSync(startsPath)?Number(readFileSync(startsPath,'utf8').trim()):undefined);
		await until(()=>{try{process.kill(pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')return true;throw e;}});
		const rootDir=join(agentDir,'fleet-durable'); const store=join(rootDir,readdirSync(rootDir)[0]);
		const key=readdirSync(store).find(path=>path.endsWith('.command.json'))!.split('.')[0];
		const admitted = JSON.parse(readFileSync(commandPath(store,key),'utf8'));
        assert.match(admitted.fleetTask.taskId, /^[0-9a-f-]{36}$/);
        assert.match(admitted.fleetTask.inputRevision, /^[0-9a-f]{64}$/);
        assert.equal(digest(admitted.requestId), key);
        if(crash==='journal') {
        const links = readFileSync(join(dir,'journal-at-host-entry'), 'utf8').trim().split('\n').map(line=>JSON.parse(line))
            .filter(row => row.type === 'custom' && row.customType === 'agent-hub-durable-submission');
        assert.deepEqual(links.map(row => row.data), [{...admitted.fleetTask, requestId:admitted.requestId,
            inputDigest:admitted.inputDigest, worktreeIdentity:admitted.worktreeIdentity, fleetPhase:admitted.fleetPhase}]);
        assert.equal(admitted.fleetPhase.phase, 'classify-risk');
        assert.ok(admitted.fleetPhase.budgetTier);
        await ui.stop(); const attached=open('--hub-durable-session',id);
        const found=await message(attached,'hub-durable-binding'); assert.deepEqual(found.details,{entryId:links[0].id,journalSessionId:admitted.journalSessionId,...links[0].data});
        assert.equal(readFileSync(startsPath,'utf8').trim(),String(pid)); assert.equal(calls.length,0); assert.equal(existsSync(join(dir,'effect.journal')),false); return;
        }
        assert.equal(existsSync(receiptPath(store,key)),crash==='result');
		await ui.stop(); const observer=open('--hub-durable-session',id);
		await message(observer,'hub-durable-session'); await observer.rpc('get_state');
		if(crash==='result') await message(observer,'hub-durable-result','fixture-original-1');
		assert.equal(readFileSync(startsPath,'utf8').trim(),String(pid));
		assert.equal(calls.length,crash==='result'?1:0);
        if(crash==='stale') {
            await observer.rpc('prompt',{message:'Run only the newer operation'});
            await message(observer,'hub-durable-result','fixture-original-1');
            assert.equal(calls.length,1); assert.match(JSON.stringify(calls[0].messages),/Run only the newer operation/);
        }
		if (crash==='missing-binding') {
            const file=admitted.fleetJournalFile;
            writeFileSync(file,readFileSync(file,'utf8').split('\n').filter(line=>!line.includes('agent-hub-durable-submission')).join('\n'));
        }
        const restarts=Array.from({length:2},()=>spawn(process.execPath,[join(root,'.pi/harnesses/agent-hub/durable-entry-host.ts'),store,key],{cwd:crash==='worktree'?dir:cwd,env:{...childEnv,FIXTURE_RECOVERY:'1'},stdio:'ignore'}));
		assert.deepEqual(await Promise.all(restarts.map(async p=>(await once(p,'exit'))[0])),[0,0]);
        if(crash==='stale') {
            assert.equal(JSON.parse(readFileSync(receiptPath(store,key),'utf8')).failure,'superseded_or_unordered');
            assert.equal(calls.length,1); assert.equal(readFileSync(join(dir,'effect.journal'),'utf8'),'applied\n'); return;
        }
		if (crash==='missing-binding') {
            assert.equal(JSON.parse(readFileSync(receiptPath(store,key),'utf8')).failure,'fleet_submission_binding_missing');
            assert.equal(calls.length,0); assert.ok(!existsSync(join(dir,'effect.journal'))); return;
        }
        if (crash==='worktree') {
			assert.equal(JSON.parse(readFileSync(receiptPath(store,key),'utf8')).failure,'worktree_identity_mismatch');
			assert.equal(calls.length,0); assert.ok(!existsSync(join(dir,'effect.journal'))); return;
		}
		await message(observer,'hub-durable-result','fixture-original-1');
		assert.equal(calls.length,1); assert.equal(readFileSync(join(dir,'effect.journal'),'utf8'),'applied\n'); return;
	}
	if (crash) {
        const ui=open(); const id=(await message(ui,'hub-durable-session')).details.sessionId;
        await ui.rpc('prompt',{message:'Apply fixture operation once'});
        const call=await until(()=>calls[0]); const pid=Number(call.pid);
        const starts=()=>readFileSync(join(dir,'host-starts'),'utf8').trim().split('\n');
        assert.deepEqual(starts(),[String(pid)]); assert.ok(Number.isSafeInteger(pid)&&pid>1);
        const rootDir=join(agentDir,'fleet-durable'); const store=join(rootDir,readdirSync(rootDir)[0]);
        const active=()=>JSON.parse(readFileSync(join(store,'active.json'),'utf8')) as string;
        const key=active(); const effect=()=>readFileSync(join(dir,'effect.journal'),'utf8');
        assert.equal(effect(),'applied\n'); assert.ok(!existsSync(receiptPath(store,key)));
        process.kill(pid,'SIGKILL');
        await until(()=>{try{process.kill(pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')return true;throw e;}});
        // Simulate reuse by an existing process whose instance differs from the recorded host.
        const ownerFile=join(store,`${key}.owner.json`); const owner=JSON.parse(readFileSync(ownerFile,'utf8'));
        writeFileSync(ownerFile,JSON.stringify({...owner,pid:process.pid,instance:'old-boot:1'}));
        await ui.stop();
        const attached=open('--hub-durable-session',id); await message(attached,'hub-durable-session');
        await message(attached,'hub-durable-admission');
        for(let i=0;i<3;i++){await attached.rpc('get_state'); await delay(130);}
        const unknown=await message(attached,'hub-durable-unknown');
        assert.equal(digest(unknown.details.requestId),key);
        assert.deepEqual(starts(),[String(pid)],'observation must not start a host');
        // Explicitly restart the real host on the original admitted command.
        const restart=()=>spawn(process.execPath,[join(root,'.pi/harnesses/agent-hub/durable-entry-host.ts'),store,key],{cwd,env:childEnv,stdio:'ignore'});
        const retries=[restart(),restart()];
        const exits=await Promise.all(retries.map(child=>once(child,'exit')));
        assert.deepEqual(exits.map(([code])=>code),[0,0]);
        assert.deepEqual(starts().sort(),[String(pid),...retries.map(child=>String(child.pid))].sort());
        assert.equal(active(),key); assert.ok(!existsSync(receiptPath(store,key)));
        assert.equal(calls.length,1); assert.equal(effect(),'applied\n'); return;
    }
    const invalid = open('--hub-durable-sesion', 'typo');
	assert.notEqual((await invalid.exited)[0], 0);
	assert.match(invalid.diagnostics(), /hub-durable-sesion/);
	assert.equal(calls.length, 0);
	const first = open();
	const sessionId = (await message(first, "hub-durable-session")).details.sessionId;
	assert.equal(calls.length, 0, "attaching must not start inference");
	await first.rpc("prompt", { message: "Give one offline direct answer." });
	await until(() => calls[0]);
	await first.stop();

	const attached = open("--hub-durable-session", sessionId);
	await message(attached, "hub-durable-session");
	const admitted = await message(attached, "hub-durable-admission");
	allowReply = true;
	const answer = await message(attached, "hub-durable-result", "fixture-original-1");
	assert.ok(answer.details.submissionId > 0);
	assert.equal(admitted.details.submissionId, answer.details.submissionId);
	assert.equal(calls.length, 1);
	assert.match(JSON.stringify(calls[0].messages), /Task-triage \(experimental, uncertain\)/);
	assert.equal(answer.details.usage.input, 17);
	assert.equal(answer.details.usage.output, 3);
	assert.equal(answer.details.conversationUsage.models["fixture/offline"].totalTokens, 20);

	// The normal /af-compound command emits a triggered custom follow-up, not
	// sendUserMessage/input. Verify it goes to the same Durable conversation.
	allowReply = false;
	await attached.rpc("prompt", { message: "/af-compound offline fixture" });
	await until(() => calls[1]);
	assert.match(JSON.stringify(calls[1].messages), /COMPOUND REQUEST/);
	assert.match(JSON.stringify(calls[1].messages), /fixture-original-1/);
	await attached.stop();
	const again = open("--hub-durable-session", sessionId);
	await message(again, "hub-durable-session");
	assert.equal((await message(again, "hub-durable-result", "fixture-original-1")).details.submissionId, answer.details.submissionId);
	allowReply = true;
	const followUp = await message(again, "hub-durable-result", "fixture-original-2");
	assert.notEqual(followUp.details.submissionId, answer.details.submissionId);
	assert.equal(calls.length, 2);
	assert.ok(calls.every(call => call.pid));
	for (const ui of [first, attached, again]) assert.equal(ui.events.filter(event => event.type === "agent_start").length, 0);

	const storeRoot = join(agentDir, "fleet-durable");
	const [store] = readdirSync(storeRoot);
	const db = new DatabaseSync(join(storeRoot, store, "conversation.sqlite"), { readOnly: true });
	try {
		const table = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE '%submission%'").get();
		assert.ok(table && typeof table.name === "string");
		assert.equal(db.prepare(`SELECT count(*) AS count FROM ${table.name}`).get()?.count, 2);
	} finally { db.close(); }

	allowReply = false;
	await again.rpc("prompt", { message: "Read safe and protected fixture files." });
	await until(() => calls[2]);
	await again.stop();
	allowReply = true;
	await until(() => calls[3]); // host handled the model's tool request without UI
	// Imported receipts predate Durable entry ids. Their own last manual cut is the
	// only reliable boundary, even after a later host publishes a projection.
	for (const [i, requestId] of ["old", "old-cut", "kept"].entries()) {
		const key = digest(requestId), directory = join(storeRoot, store), compact = i === 1;
		writeFileSync(receiptPath(directory, key), JSON.stringify(compact ? { summary: "legacy summary" } : { text: `${requestId} answer` }));
		writeFileSync(commandPath(directory, key), JSON.stringify({ requestId, admittedAt: i + 1, display: !compact, compact, content: `${requestId} prompt` }));
	}
	const compatible = [["hub-durable-input", "kept prompt"], ["hub-durable-result", "kept answer"]];
	const observed = open("--hub-durable-session", sessionId);
	await message(observed, "hub-durable-result", "fixture-original-4");
	assert.equal(calls.length, 4, "one inference requesting tools and one consuming denials; no UI inference");
	assert.deepEqual((calls[2].tools as any[]).map(t=>t.function.name), ["read"]);
	const followUpContext = JSON.stringify(calls[3].messages);
	assert.doesNotMatch(followUpContext, /SAFE-SOURCE-FIXTURE/);
	assert.doesNotMatch(followUpContext, /NEVER-TRANSMIT-FIXTURE/);

	async function current(ui: ReturnType<typeof open>) {
		const { messages } = await ui.rpc("get_messages");
		return {
			summaries: messages.filter((m: any) => m.role === "compactionSummary" || m.customType === "hub-durable-compaction").map((m: any) => m.summary ?? m.content),
			turns: messages.filter((m: any) => ["hub-durable-input", "hub-durable-result"].includes(m.customType)).map((m: any) => [m.customType, m.content]),
			failures: messages.filter((m: any) => m.customType === "hub-durable-failure").map((m: any) => m.content),
		};
	}
	const compacted = await observed.rpc("compact", { customInstructions: "Preserve the fixture marker." });
	assert.match(compacted.summary, /fixture-original-5/);
	assert.match(JSON.stringify(calls[4].messages), /Preserve the fixture marker/);
	const manualView = await current(observed);
	await observed.stop();
	const afterCompact = open("--hub-durable-session", sessionId);
	const projection = await message(afterCompact, "hub-durable-compaction");
	assert.equal(projection.content, compacted.summary);
	assert.deepEqual(await current(afterCompact), manualView);
	assert.deepEqual(manualView, { summaries: [compacted.summary], turns: [...compatible, ["hub-durable-result", "fixture-original-4"]], failures: [] });
	assert.equal(projection.details.conversationUsage.models["fixture/offline"].totalTokens, 100);
	assert.equal(calls.length, 5);
	await afterCompact.rpc("prompt", { message: "Continue from summary." });
	await message(afterCompact, "hub-durable-result", "fixture-original-6");
	assert.match(JSON.stringify(calls[5].messages), /fixture-original-5/);
	assert.match(JSON.stringify(calls[5].messages), /fixture-original-4/);
	assert.doesNotMatch(JSON.stringify(calls[5].messages), /Give one offline direct answer/);

	const replayed = afterCompact.events.filter(e => e.type === "message_end").map(e => e.message);
	assert.deepEqual(replayed.filter(m => m.customType === "hub-durable-result").map(m => m.content), ["kept answer", "fixture-original-4", "fixture-original-6"]);
	assert.ok(!replayed.some(m => m.content === "Give one offline direct answer."));

	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1, reserveTokens: 31999 } }));
	await afterCompact.rpc("prompt", { message: "Continue after threshold." });
	await message(afterCompact, "hub-durable-result", "fixture-original-8");
	// An older host may publish an id-less operational receipt. It is not a model turn.
	const key = digest("fixture-interrupted");
	const directory = join(storeRoot, store);
	writeFileSync(receiptPath(directory, key), JSON.stringify({ failure: "previous_host_interrupted" }));
	writeFileSync(commandPath(directory, key), JSON.stringify({ requestId: "fixture-interrupted", admittedAt: Date.now(), display: true, content: "Interrupted request" }));
	const failure = "Durable Hub: previous_host_interrupted — Interrupted request";
	await message(afterCompact, "hub-durable-failure", failure);
	const autoView = await current(afterCompact);
	await afterCompact.stop();
	const passive = open("--hub-durable-session", sessionId);
	const auto = await message(passive, "hub-durable-compaction");
	assert.match(auto.content, /fixture-original-7/);
	assert.notEqual(auto.details.entryId, projection.details.entryId);
	assert.match(JSON.stringify(calls[7].messages), /fixture-original-7/);
	await message(passive, "hub-durable-result", "fixture-original-8");
	assert.ok(!passive.events.some(e => e.message?.content === "fixture-original-4"));
	await message(passive, "hub-durable-failure", failure);
	assert.deepEqual(await current(passive), autoView);
	const visibleContext = (calls[7].messages as {role: string; content: string}[]).filter(m => ["user", "assistant"].includes(m.role) && !JSON.stringify(m.content).includes("fixture-original-7"));
	assert.deepEqual(autoView, { summaries: [auto.content], turns: [...compatible, ...visibleContext.map(m => [m.role === "user" ? "hub-durable-input" : "hub-durable-result", m.content]), ["hub-durable-result", "fixture-original-8"]], failures: [failure] });
	assert.equal(calls.length, 8);
 writeFileSync(join(agentDir, "settings.json"), JSON.stringify({compaction:{enabled:false}}));
 await passive.rpc("prompt", {message:"Read safe and protected fixture files."});
 await until(()=>calls[9], passive.diagnostics);
 assert.ok(passive.events.some(e=>e.method === "select" && e.title?.includes("protected.txt")));
 const toolResults=(calls[9].messages as any[]).filter(m=>m.role==='tool').slice(-2);
 assert.match(JSON.stringify(toolResults),/SAFE-SOURCE-FIXTURE/);
 assert.doesNotMatch(JSON.stringify(toolResults),/NEVER-TRANSMIT-FIXTURE/);
 await message(passive,"hub-durable-result","fixture-original-10");
	writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	const legacy = open("--hub-backend", "legacy");
	await legacy.rpc("prompt", { message: "A legacy prompt uses native Pi." });
	await until(() => legacy.events.find(event => event.type === "agent_end"));
	assert.equal(calls.length, 11);
	assert.notEqual(calls[10].pid, calls[1].pid);
	assert.equal(legacy.events.some(event => event.message?.customType === "hub-durable-session"), false);
	assert.deepEqual(readdirSync(storeRoot), [store]);
	assert.equal(readdirSync(join(storeRoot, store)).filter(file => file.endsWith(".command.json")).length, 11);
}
