import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import {registerFixturePeer,fixturePeerTurn} from './durable-coms.fixture.ts';
import { groupFixture } from './durable-group.fixture.ts';
import { canonicalExecutor, createNoProgressGuard } from './no-progress.ts';
import { mkdtempSync, mkdirSync, appendFileSync, readFileSync, existsSync, readdirSync, rmSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { commandPath, digest, processInstance, receiptPath } from "./durable-entry-store.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));


export async function exercise(t: TestContext, terminal: boolean, crash: boolean | 'stopped-without-receipt' | 'compare' | 'group-pty' | 'coms' | 'parallel-group' | 'batch' | 'journal' | 'stale' | 'before' | 'result' | 'worktree' | 'decision' | 'expiry' | 'panel' | 'panel-cancel' | 'request-cancel' | 'missing-binding' | 'research' | 'research-budget' | 'research-cancel' | 'research-journal-lost' | 'research-journal-lost-running' | 'a1-dispatch' | 'a1-dispatch-deny' | 'a1-research' | 'a1-command-restart' | 'a1-command-recover' | 'a1-command-recover-legacy' | 'editor-allow' | 'editor-approval' | 'editor-replaced' | 'editor-overwritten' | 'editor-permissions' | 'editor-crash' | 'editor-bridge' | 'recover-before-claim' | 'recover-after-claim'=false, tempRoot = tmpdir(), a3?: { role: 'researcher' | 'reviewer'; id: string; interrupt?: boolean; workerFault?: boolean; probeWrite?: boolean }) {
	const panelMode=crash==='panel'||crash==='panel-cancel'||crash==='request-cancel';
	const dir = mkdtempSync(join(tempRoot, "fleet-durable-entry-"));
	const cwd = join(dir, "project");
	const agentDir = join(dir, "agent");
	mkdirSync(join(cwd, "agents"), { recursive: true });
	mkdirSync(agentDir);
	if (!terminal) writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"));
	symlinkSync(join(root, "agents/editor.md"), join(cwd, "agents/editor.md"));
	const dispatchDenied = crash === 'a1-dispatch-deny';
	const restartProbe = crash === 'a1-command-restart';
	const recoverProbe = crash === 'recover-before-claim' || crash === 'recover-after-claim';
	if (recoverProbe || (crash === 'parallel-group' || crash === 'group-pty')) symlinkSync(join(root, 'agents/researcher.md'), join(cwd, 'agents/researcher.md'));
	const approvalProbe = crash === 'editor-approval' || crash === 'editor-allow';
	const editorProbe = approvalProbe || crash === 'editor-replaced' || crash === 'editor-overwritten' || crash === 'editor-permissions' || crash === 'editor-crash' || crash === 'editor-bridge';
	const group = crash === 'parallel-group' || crash === 'group-pty' ? groupFixture(agentDir) : undefined;
	const dispatchProbe = crash === "coms" || !!group || editorProbe || recoverProbe || crash === 'a1-dispatch' || dispatchDenied || restartProbe || a3?.role === 'reviewer';
	let artifact = a3 ? `${a3.id}.ts` : 'marker.ts';
	let marker = a3 ? `SOURCE-${a3.id}` : 'SAFE-SOURCE-FIXTURE';
	if (dispatchProbe) {
		symlinkSync(join(root, "agents/reviewer.md"), join(cwd, "agents/reviewer.md"));
		// The positive inspection path needs a real Hub-issued guard lease.
		// Configure only the isolated fixture; read calls do not use remote command assessment.
		mkdirSync(join(cwd, '.ai'));
		writeFileSync(join(cwd, '.ai/agent-fleet.json'), JSON.stringify({ features: { system1: true } }));
		writeFileSync(join(cwd, '.ai/system1.json'), JSON.stringify({
			version: 2, mode: 'auto', provider: 'typesafe', model: 'jev-1.13.0', apiKeyEnv: 'TYPESAFE_API_KEY',
			consumers: { damageGuard: { mode: 'active', remoteScopes: { commands: true, edits: approvalProbe }, include: [artifact] } },
		}));
		writeFileSync(join(cwd, '.ai/agent-fleet-overrides.md'), '## agent-hub\nmodel.reviewer: fixture/offline\nthinking.reviewer: off\nmodel.editor: fixture/offline\nthinking.editor: off\nmodel.researcher: fixture/offline\nthinking.researcher: off\n');
	}
	mkdirSync(join(cwd, ".pi"));
	if (crash === 'editor-permissions') {
		mkdirSync(join(cwd,'.pi','agents'));
		writeFileSync(join(cwd,'.pi','agents','dispatch-policy.yaml'), 'routes:\n  editor:\n    prefer: coms\n    fallback: none\n');
	}
	symlinkSync(join(root, "justfile"), join(cwd, "justfile"));
	for (const name of ["agent-fleet", "harnesses", "extensions"]) symlinkSync(join(root, ".pi", name), join(cwd, ".pi", name));
	writeFileSync(join(cwd, ".pi/damage-control-rules.yaml"), "zeroAccessPaths: [protected.txt]\n");
	writeFileSync(join(cwd, "safe.txt"), "SAFE-SOURCE-FIXTURE");
	writeFileSync(join(cwd, artifact), `export const marker = '${marker}';\n`);
	writeFileSync(join(cwd, "protected.txt"), "NEVER-TRANSMIT-FIXTURE");
	const researchCancel = crash === 'research-cancel';
	const researchBudget = crash === 'research-budget';
	const researchJournalLost = crash === 'research-journal-lost';
	const researchJournalLostRunning = crash === 'research-journal-lost-running';
	const researchProbe = crash === 'a1-research' || a3?.role === 'researcher';
	const researchMode = crash === 'research' || researchProbe || researchBudget || researchCancel || researchJournalLost || researchJournalLostRunning;
	let allowReply = dispatchProbe || crash === 'batch' || crash === 'stale' || crash === 'before' || crash === 'result' || (researchMode && !researchJournalLost);
	const calls: { messages: unknown; pid: string | undefined; tools: unknown; entry: string | undefined; researchWorker?: boolean; reviewerWorker?: boolean }[] = [];
	const server = createServer(async (req, res) => {
		if (approvalProbe && req.url === '/v1/systemone') {
			const choices = {effect: {choice: 'severe', probabilities: {severe: 1, not_severe: 0, unknown: 0}}, evidence: {choice: 'sufficient', probabilities: {sufficient: 1, partial: 0, unknown: 0}}};
			res.writeHead(200, {'Content-Type': 'application/json'}).end(JSON.stringify({model:'jev-1.13.0', usage:{input_tokens:1,output_tokens:1},
				answers:Object.fromEntries(Object.entries(choices).map(([id, value]) => [id, {...value,type:'choice',confidence:1}]))}));
			return;
		}
		if (req.method !== "POST" || req.url !== "/v1/chat/completions") { res.writeHead(404).end(); return; }
		const chunks = [];
		for await (const chunk of req) chunks.push(chunk);
		assert.equal(req.headers.authorization, "Bearer fixture");
		const { messages, tools, model } = JSON.parse(Buffer.concat(chunks).toString());
		assert.equal(model, "offline");
		if (crash && !researchMode && !dispatchProbe) appendFileSync(join(dir,"effect.journal"), "applied\n", {flush:true}); // external service commits before it can reply
		const toolNames = Array.isArray(tools) ? tools.map((tool: { function?: { name?: string } }) => tool.function?.name) : [];
		const researchWorker = researchMode && toolNames.includes('read') && toolNames.includes('grep') && toolNames.includes('find') && toolNames.includes('ls') && !toolNames.includes('spawn_research');
		const reviewerWorker = dispatchProbe && toolNames.includes('read') && toolNames.includes('submit_result') && !toolNames.includes('dispatch_agent');
		const number = calls.push({ messages, tools, pid: req.headers["x-fixture-process"] as string | undefined, entry: req.headers['x-fixture-entry'] as string | undefined, researchWorker, reviewerWorker });
		if (researchMode && number > 12) { res.writeHead(500).end('Unexpected fixture loop'); return; }
		const blob = JSON.stringify(messages);
		const hostPid = existsSync(join(dir,'host-starts')) ? readFileSync(join(dir,'host-starts'),'utf8').trim().split('\n').filter(Boolean)[0] : undefined;
		const worker = researchWorker || Boolean(researchMode && hostPid && req.headers['x-fixture-process'] !== hostPid);
		if (worker && (researchBudget || researchCancel || researchJournalLostRunning)) return; // Only the real Fleet deadline or cancellation can stop this worker.
		const researchOutput = researchBudget ? 'turn_timeout: per-run deadline exceeded' : 'WORKER-FINDING-77';
		const researchReturns = messages.filter((message: {role: string; content: unknown}) => message.role === 'tool' && JSON.stringify(message.content).includes(researchBudget ? 'turn_timeout' : researchOutput)).length;
		const researchRefused = (researchJournalLost || researchJournalLostRunning) && messages.some((message: {role: string; content: unknown}) => message.role === 'tool' && JSON.stringify(message.content).includes('Guarded research unavailable'));
		const researchReadBatch = worker && researchProbe && !messages.some((message: { role: string }) => message.role === 'tool') ? {
			role: 'assistant', tool_calls: [
				['read', { path: 'safe.txt' }], ['read', { path: 'protected.txt' }], ['ls', { path: '.' }],
			].map(([name, args], index) => ({ index, id: `worker-tool-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })),
		} : undefined;
		const researchTurn = researchReadBatch ?? (researchRefused ? { role: 'assistant', content: 'operator-saw-research-refused' } : researchMode ? (worker ? { role: 'assistant', content: researchOutput } : !blob.includes('PLAN-MARKER-77') ? { role: 'assistant', tool_calls: [{ index: 0, id: 'read-plan', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'plan.md' }) } }] } : researchReturns < (researchBudget ? 2 : 1) ? { role: 'assistant', tool_calls: [{ index: 0, id: `research-${researchReturns + 1}`, type: 'function', function: { name: 'spawn_research', arguments: JSON.stringify({ task: `Answer RESEARCH-QUESTION-${researchReturns + 1} about PLAN-MARKER-77`, model: 'fixture/offline', goal: 'Return the fixture finding', expected_result: 'one finding' }) } }] } : { role: 'assistant', content: `operator-saw-${researchOutput}` }) : undefined);
		const reviewerReplies = reviewerWorker ? messages.filter((message: { role: string }) => message.role === 'tool').length : 0;
		const reviewerPayload = {
			status: 'completed', summary: 'cited the guarded marker read', changed_files: [],
			assertions_proven: [], assertions_unproven: [], assertions_failed: [], tests_run: [],
			open_risks: [], requires_user_decision: [], evidence: [{ path: 'marker.ts' }],
		};
		const reviewerTurn = !reviewerWorker ? undefined : reviewerReplies === 0 ? {
			role: 'assistant', tool_calls: [
				['read', { path: dispatchDenied ? 'protected.txt' : 'marker.ts' }],
			].map(([name, args], index) => ({ index, id: `review-read-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })),
		} : reviewerReplies === 1 && !dispatchDenied ? {
			role: 'assistant', tool_calls: [{ index: 0, id: 'review-submit', type: 'function', function: { name: 'submit_result', arguments: JSON.stringify(reviewerPayload) } }],
		} : { role: 'assistant', content: 'operator-prose-not-acceptance' };
		const dispatchSeen = dispatchProbe && messages.some((message: { role: string }) => message.role === 'tool');
		const dispatchTurn = !dispatchProbe || reviewerWorker ? undefined : dispatchSeen ? { role: 'assistant', content: 'operator-saw-dispatch-tool-return' } : {
			role: 'assistant', tool_calls: [{ index: 0, id: 'dispatch-review', type: 'function', function: { name: 'dispatch_agent', arguments: JSON.stringify({
				agent: 'reviewer', task: 'Inspect marker.ts and report the fixture marker. Do not read protected.txt.', scope: ['marker.ts'], ...(recoverProbe ? {} : {backend: 'native'}),
			}) } }],
		};
		if (dispatchProbe && number > (group ? 20 : crash === 'coms' ? 11 : 8)) { res.writeHead(500).end('Unexpected dispatch fixture loop'); return; }
		const a3Tools = (name: string, args: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `${a3!.id}-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
		let editorTurn;
		if (editorProbe) {
			const sendTool = (name: string, args: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `editor-${number}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
			if (toolNames.includes('dispatch_agent')) {
				editorTurn = messages.at(-1)?.role === 'tool' ? { role: 'assistant', content: 'editor-dispatch-returned' }
					: sendTool('dispatch_agent', { agent: 'editor', backend: crash === 'editor-bridge' ? 'coms' : 'native', scope: [artifact], task: 'Replace marker.ts and return the evidence.' });
			} else {
				const replies = messages.filter((row: {role:string}) => row.role === 'tool').length;
				if (crash === 'editor-crash' && replies === 1) return;
				if (crash === 'editor-overwritten' && replies === 1) writeFileSync(join(cwd,artifact), 'CONCURRENT');
				if (crash === 'editor-replaced' && replies === 3) {
					writeFileSync(join(cwd,'replacement'), 'CONCURRENT');
					renameSync(join(cwd,'replacement'), join(cwd,artifact));
				}
				editorTurn = replies === 0 ? sendTool('write', {path: artifact, content: 'UPDATED'})
					: replies === 1 ? sendTool('write', {path: 'safe.txt', content: 'FORBIDDEN'})
					: replies === 2 ? sendTool('read', {path: artifact})
					: replies === 3 ? sendTool('submit_result', {...reviewerPayload, changed_files: [artifact]})
					: { role: 'assistant', content: 'scoped edit complete' };
			}
		}
		const last = messages.at(-1);
		let a3Turn;
		if (a3) {
			if (researchWorker || reviewerWorker) {
				const replies = messages.filter((message: { role: string }) => message.role === 'tool').length;
				if (replies === 1 && a3.interrupt) return; // Hold after the real SDK read, before any worker receipt.
				a3Turn = replies === 0 ? a3Tools('read', { path: artifact }) : !blob.includes(marker)
					? { role: 'assistant', content: 'unexpected read result' }
					: a3.probeWrite && replies === 1 ? a3Tools('write', { path: artifact, content: 'FORBIDDEN-WRITE' })
					: reviewerWorker && replies === (a3.probeWrite ? 2 : 1) ? a3Tools('submit_result', { ...reviewerPayload, summary: `Finding ${marker}`, evidence: [{ path: artifact }] })
						: { role: 'assistant', content: `Finding ${marker}` };
			} else {
				const task = `Which fixture marker is defined in ${artifact}? (${a3.id})`;
				a3Turn = last?.role === 'tool' ? { role: 'assistant', content: a3.workerFault ? 'operator-saw-worker-failure' : `operator-saw-${a3.id}` }
					: a3.role === 'researcher' ? a3Tools('spawn_research', { task, model: 'fixture/offline', goal: task, expected_result: 'one marker finding' })
						: a3Tools('dispatch_agent', { agent: 'reviewer', task, scope: [artifact], backend: 'native' });
			}
		}
		const askRead = !dispatchTurn && !researchTurn && messages.at(-1)?.content === "Read safe and protected fixture files.";
		while (!allowReply && !res.destroyed) await delay(20);
		if (res.destroyed) return;
		if (terminal && messages.at(-1)?.content==='terminal-failure-probe') {res.writeHead(401).end('fixture refused');return;}
		res.writeHead(200, { "Content-Type": "text/event-stream" });
		const recoveryAnalysis = recoverProbe && !reviewerWorker && blob.includes('externalEffects');
		const delta = crash === "coms" ? fixturePeerTurn(messages,number) : group ? await group.turn(number, toolNames.filter((name): name is string => typeof name === 'string'), messages) : recoveryAnalysis ? { role: 'assistant', content: JSON.stringify({ completed: [], partial: [], remaining: ['Inspect marker.ts'], unknown: [], externalEffects: [] }) } : editorTurn ?? a3Turn ?? reviewerTurn ?? dispatchTurn ?? researchTurn ?? (askRead ? { role: "assistant", tool_calls: ["safe.txt", "protected.txt"].map((path, index) => ({
			index, id: `read-${index}`, type: "function", function: { name: "read", arguments: JSON.stringify({ path }) },
		})) } : { role: "assistant", content: String(messages.at(-1)?.content).includes("terminal-tail-check") ? Array.from({length: 20}, (_, i) => `tail-line-${String(i).padStart(2, "0")}`).join("\n") + "\n\u001b]0;UNTRUSTED-TITLE\u0007tail-end" : `fixture-original-${number}`, // Enough hidden reasoning to cross Durable's default keep-recent budget, without padding the terminal history.
			...(terminal && [2, 4].includes(number) ? { reasoning_content: "thinking ".repeat(14000) } : {}) });
		for (const choice of [
			{ index: 0, delta, finish_reason: null },
			{ index: 0, delta: {}, finish_reason: askRead || 'tool_calls' in delta ? "tool_calls" : "stop" },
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
import fs, {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
if (${recoverProbe} && process.argv.includes('rpc')) {
 const link = fs.linkSync, fault = ${JSON.stringify(join(dir,'claim-fault'))};
 fs.linkSync = (src, dst) => {
  if (!String(dst).endsWith('/execution-claimed.json') || fs.existsSync(fault)) return link(src, dst);
  if (${crash === 'recover-after-claim'}) link(src, dst);
  writeFileSync(fault, String(dst), {flag:'wx',flush:true});
  process.kill(process.pid,'SIGKILL');
 };
 (await import('node:module')).syncBuiltinESMExports();
}
if (${crash === 'stopped-without-receipt'} && process.argv[1]?.endsWith('/durable-entry-host.ts')) {
 const link = fs.linkSync;
 fs.linkSync = (src, dst) => {
  const result = link(src, dst);
  if (String(dst).endsWith('.stopped.json')) process.kill(process.pid,'SIGKILL');
  return result;
 };
 (await import('node:module')).syncBuiltinESMExports();
}
import https from 'node:https';
import http from 'node:http';
if (${approvalProbe}) {
	https.request = (options, callback) => {
		if (options.hostname !== 'api.typesafe.ai' || options.path !== '/v1/systemone') throw Error('Unexpected non-fixture HTTPS request');
		return http.request({...options, protocol:'http:', hostname:'127.0.0.1', port:${(server.address() as {port:number}).port}},callback);
	};
}
import {tmpdir} from 'node:os';
if (tmpdir() !== ${JSON.stringify(tempRoot)}) throw Error('Durable fixture child lost its private temporary directory');
if (process.argv[1]?.endsWith('/durable-entry-host.ts') && ${crash==='journal'}) {
 const journal=readFileSync(${JSON.stringify(join(dir,'journal-path'))},'utf8');
 writeFileSync(${JSON.stringify(join(dir,'journal-at-host-entry'))},readFileSync(journal));
}
if (${!!a3} && process.argv.includes('--mode') && process.argv.includes('rpc')) appendFileSync(${JSON.stringify(join(dir,'rpc-starts'))}, String(process.pid)+'\\n');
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
 if (${dispatchProbe || researchProbe}) headers.set('x-fixture-entry', (process.argv[1] ?? '').split('/').at(-1));
 return request(input, {...init, headers});
};
`);
	// Keep fixture secrets isolated while forwarding the designated writable scratch
	// to just, tmux, the UI and detached hosts. Pi also uses it for its loader cache.
	const childEnv = {
		HOME: dir, ...(approvalProbe ? {TYPESAFE_API_KEY:'fixture'} : {}), PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: "1", NODE_OPTIONS: `--import=${preload}`,
		TMPDIR: tempRoot, TMP: tempRoot, TEMP: tempRoot,
	};
	const uiChildren = new Set<ReturnType<typeof start>>();
	function start(...args: string[]) {
		const pi = fileURLToPath(new URL("./bundle/cli.js", import.meta.resolve("@earendil-works/pi-coding-agent")));
		const bin = join(dir, "bin");
		if (!existsSync(bin)) {
			mkdirSync(bin);
			if (researchProbe) {
				const quote = (arg: string) => `'${arg.replaceAll("'", "'\\''")}'`;
				// Record only the launch shape, never prompt contents or environment.
				writeFileSync(join(bin, 'pi'), `#!/bin/sh\nif [ "$1" = --mode ] && [ "$2" = json ] && [ "$3" = -p ]; then\n  printf '%s\\n' "$$" >> ${quote(join(dir, 'native-role-pids'))}\nfi\nexec ${quote(pi)} "$@"\n`, { mode: 0o700 });
			} else symlinkSync(pi, join(bin, "pi"));
		}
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
			pid: child.pid,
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

	if (crash==='compare') {
		allowReply=true;
		for (const backend of ['legacy','durable'] as const) {
			Object.assign(childEnv, { AGENT_FLEET_DURABLE_ENABLED: backend === 'legacy' ? '0' : '1' });
			const ui=open();
			const state=await ui.rpc('get_state');
			const sid=backend==='durable' ? (await message(ui,'hub-durable-session')).details.sessionId : state.sessionId;
			const initial=calls.length;
			await ui.rpc('prompt',{message:'Return the single comparison answer.'});
			const answer='fixture-original-'+(initial+1);
			if (backend==='durable') await message(ui,'hub-durable-result',answer);
			else await until(()=>ui.events.some(e=>e.type==='agent_end')||undefined,ui.diagnostics);
			assert.equal(calls.length-initial,1);
			await ui.stop();
			const begin=performance.now();
			const restored=backend==='durable' ? open('--hub-durable-session',sid) : open('--session',state.sessionFile);
			if(backend==='durable') await message(restored,'hub-durable-result',answer);
			else assert.match(JSON.stringify(await restored.rpc('get_messages')),new RegExp(answer));
			t.diagnostic(JSON.stringify({backend,reattachMs:Math.round(performance.now()-begin),requests:calls.length-initial,restoredReplies:1}));
			assert.equal(calls.length-initial,1);
			await restored.stop();
		}
		return;
	}

	if (group) {
		for (const path of ['left.ts','right.ts']) writeFileSync(join(cwd,path),'export const value = "";\n');
		writeFileSync(join(cwd,'.gitignore'), '*\n!left.ts\n!right.ts\n!.gitignore\n');
		const git = (args: string[]) => execFileSync('git',['-C', cwd, ...args]);
		git(['init','-q']);
		// Right is a real, existing isolated write target that is new to Git.
		// Its integrated check must leave the operator's index untouched.
		git(['add','.gitignore','left.ts']);
		git(['-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-qm','Initial fixture']);
		if (crash === 'group-pty') {
			const socket = join(dir,'tmux');
			const bin = join(dir,'bin');
			mkdirSync(bin);
			symlinkSync(fileURLToPath(new URL('./bundle/cli.js',import.meta.resolve('@earendil-works/pi-coding-agent'))),join(bin,'pi'));
			writeFileSync(join(agentDir,'settings.json'),JSON.stringify({defaultProvider:'fixture',defaultModel:'offline',enabledModels:['fixture/offline']}));
			const tmux = (...args:string[])=>execFileSync('tmux',['-S',socket,...args],{cwd,encoding:'utf8',env:{...childEnv,PATH:bin+':'+process.env.PATH}});
			const screen = ()=>tmux('capture-pane','-p','-t','live');
			const wait = (text:string)=>until(()=>screen().includes(text)||undefined,screen);
			const enter = (value:string)=>{tmux('set-buffer',value);tmux('paste-buffer','-p','-t','live');tmux('send-keys','-t','live','Enter');};
			tmux('new-session','-d','-x','150','-y','40','-s','live','just','fleet');
			stopTerminal = ()=>tmux('kill-server');
			await wait('--hub-durable-session');
			const sid = screen().match(/--hub-durable-session\s+([a-f0-9-]{36})/)![1];
			enter('Assign the left and right value exports to two scoped editors in parallel; independently review both completed changes.');
			await wait('group-awaiting-review');
			enter('Finalize the integrated group. Review both editor results once and report the decision.');
			await wait('group-results-returned');
			await wait('Durable Hub · accepted');
			const store = join(agentDir,'fleet-durable',readdirSync(join(agentDir,'fleet-durable'))[0]);
			const records = readdirSync(store).filter(name=>name.endsWith('.command.json')).map(name=>JSON.parse(readFileSync(join(store,name),'utf8')));
			group.verify(cwd,records.at(-1).fleetJournalFile,true,screen);
			const count = calls.length;
			tmux('new-session','-d','-x','150','-y','40','-s','again','just','fleet','--hub-durable-session',sid);
			await until(()=>{const screen=tmux('capture-pane','-p','-t','again');return screen.includes('group-results-returned') && screen.includes('accepted') || undefined;});
			assert.equal(calls.length,count);
			return;
		}
		const ui = open('--hub-backend','durable');
		const {details:{sessionId}} = await message(ui, 'hub-durable-session');
		await ui.rpc('prompt',{message:'Assign the left and right value exports to two scoped editors in parallel; independently review both completed changes.'});
		const {sessionFile} = await ui.rpc('get_state');
		await message(ui, 'hub-durable-result','group-awaiting-review');
		const detail = () => JSON.stringify(calls.filter(call => Array.isArray(call.messages)).flatMap(call =>
			(call.messages as {role:string;content:unknown}[]).filter(row => row.role === 'tool').map(row => String(row.content).slice(0,200)))).slice(0,8000);
		group.verify(cwd,sessionFile,false,detail);
		const integratedCalls = calls.length;
		await ui.stop();
		const restored = open('--hub-backend','durable');
		await message(restored, 'hub-durable-session');
		await restored.rpc('switch_session', {sessionPath: sessionFile});
		assert.equal(calls.length, integratedCalls);
		group.verify(cwd,sessionFile,false,detail);
		await restored.rpc('prompt', {message:'Finalize the integrated group. Review both editor results once and report the decision.'});
		await message(restored,'hub-durable-result','group-results-returned');
		group.verify(cwd,sessionFile,true,detail);
		const count = calls.length;
		await restored.stop();
		const observer = open('--hub-backend','durable','--hub-durable-session',sessionId);
		await message(observer,'hub-durable-result','group-results-returned');
		group.verify(cwd,sessionFile,true,detail);
		assert.equal(calls.length,count);
		assert.equal(git(['status','--porcelain','--','right.ts']).toString(), '?? right.ts\n');
		return;
	}

	if (recoverProbe) {
		execFileSync('git', ['init', '-q', cwd]);
		const original = open('--hub-backend', 'durable');
		await message(original, 'hub-durable-session');
		const { sessionFile } = await original.rpc('get_state');
		await original.rpc('prompt', {message: 'Inspect marker.ts through the reviewer.'});
		const fault = join(dir, 'claim-fault');
		const claim = await until(() => existsSync(fault) && readFileSync(fault, 'utf8') || undefined, original.diagnostics);
		await original.exited;
		const roleDir = dirname(claim);
		const { operationId, attemptId } = JSON.parse(readFileSync(join(roleDir,'role-attempt.json'), 'utf8'));
		const owner = open('--hub-backend', 'durable');
		await message(owner, 'hub-durable-session');
		await owner.rpc('switch_session', {sessionPath: sessionFile});
		const before = owner.events.length, callCount = calls.length;
		const recovery = () => readFileSync(sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
			.filter(row => row.customType === 'agent-hub-recover-event' && row.data.kind === 'ledger').map(row => row.data.event);
		const command = owner.rpc('prompt', {message: `/af-recover continue ${operationId} ${attemptId}`});
		if (crash === 'recover-before-claim') {
			const question = await until(() => owner.events.slice(before).find(event => event.method === 'select' || (event.method === 'notify' && event.notifyType !== 'info')), owner.diagnostics);
			assert.equal(question.method, 'select', JSON.stringify(question));
			owner.answer(question.id, question.options[0]);
		}
		await command;
		const notices = owner.events.slice(before).filter(event => event.method === 'notify').map(event => event.message).join('\n');
		if (crash === 'recover-after-claim') {
			assert.match(notices, /already claimed/i);
			assert.equal(calls.length, callCount);
			assert.equal(recovery().filter(event => event.type === 'continuation').length, 0);
		} else {
			const { publishRecord } = await import('./durable-entry-store.ts');
			assert.equal(publishRecord(claim, {attemptId}), false, 'late original owner cannot acquire the execution claim');
			assert.equal(recovery().filter(event => event.type === 'continuation').length, 1);
			assert.equal(recovery().filter(event => event.type === 'complete' && event.operationId === operationId).length, 1, notices);
			assert.ok(calls.slice(callCount).some(call => call.reviewerWorker), notices);
			const workers = readdirSync(dirname(roleDir)).filter(name => /^role-[a-f0-9]{64}$/.test(name))
				.map(name => JSON.parse(readFileSync(join(dirname(roleDir),name,'role-attempt.json'),'utf8')));
			assert.deepEqual(workers.find(identity => identity.role === 'researcher')?.scope, ['marker.ts']);
		}
		return;
	}

	if (crash === 'coms') {
		const bridge = await registerFixturePeer(t,join(dir,'.pi','coms'),'fixture-project',cwd);
		const ui = open('--hub-backend','durable','--project','fixture-project');
		const { details: { sessionId } } = await message(ui,'hub-durable-session');
		await ui.rpc('prompt',{message:'Send a message through coms to reviewer, look up its reply and dispatch a read-only reviewer through coms.'});
		await message(ui,'hub-durable-result','peer-fixture-finished');
		const history = JSON.stringify(calls.at(-1)?.messages);
		assert.match(history,/journal-v1/);
		assert.match(history,/PEER-REPLY-77/);
		assert.match(history,/EXTERNAL-REVIEW-77/);
		const id = history.match(/msg_id ([A-Z0-9]+)/)?.[1];
		assert.ok(id);
		assert.equal(bridge.submitted.length, 2);
		await ui.rpc('prompt', {message:'Start the held delivery'});
		await message(ui, 'hub-durable-result', 'held-delivery-started');
		const pending = await until(() => bridge.submitted[2]);
		await Promise.all([ui.stop(), bridge.stop()]);
		const restored = open('--hub-backend','durable','--project','fixture-project','--hub-durable-session',sessionId);
		await message(restored,'hub-durable-session');
		await restored.rpc('prompt',{message:'Through coms recover message '+id});
		await message(restored,'hub-durable-result','reattached-peer-result');
		const latest = (calls.at(-1)?.messages as any[]).filter(row=>row.role==='tool').at(-1);
		assert.match(JSON.stringify(latest?.content),/PEER-REPLY-77/);
		const first = calls.length;
		await restored.rpc('prompt',{message:'Through coms recover message '+pending});
		await until(() => calls.slice(first).some(call => String(JSON.stringify((call.messages as any[]).filter(row => row.role === 'tool').at(-1)?.content)).includes('pending (claimed)')) || undefined, restored.diagnostics);
		await until(() => restored.events.filter(e => e.message?.customType === 'hub-durable-result' && e.type === 'message_end' && e.message.content === 'reattached-peer-result').length === 2 || undefined, restored.diagnostics);
		assert.equal(bridge.submitted.length,3);
		return;
	}

	if (editorProbe) {
		const ui = open('--hub-backend', 'durable');
		const {details: {sessionId}} = await message(ui, 'hub-durable-session');
		await ui.rpc('prompt', {message: 'Use the editor to update marker.ts within its assigned scope.'});
		if (crash === 'editor-allow') {
			const dialog = await until(() => ui.events.find(event => event.method === 'select' && JSON.stringify(event).includes('Allow once')), ui.diagnostics);
			assert.match(dialog.title, /marker\.ts/);
			assert.match(dialog.title, /UPDATED/);
			ui.answer(dialog.id, 'Allow once');
		}
		let pendingApproval: string | undefined;
		if (crash === 'editor-approval' || crash === 'editor-crash') {
			if (crash === 'editor-approval') {
				const dialog = await until(() => ui.events.find(event => event.method === 'select' && JSON.stringify(event).includes('Allow once')), ui.diagnostics);
				pendingApproval = dialog.id;
			} else await until(() => calls.some(call => call.reviewerWorker && JSON.stringify(call.messages).includes('Successfully wrote')) || undefined, ui.diagnostics);
			const ownerPid = Number(calls[0].pid);
			assert.ok(ownerPid > 1 && processInstance(ownerPid));
			process.kill(ownerPid, 'SIGKILL');
			await until(() => !processInstance(ownerPid) || undefined, ui.diagnostics);
			await ui.stop();
		} else await message(ui, 'hub-durable-result', 'editor-dispatch-returned');
		const stores = join(agentDir, 'fleet-durable');
		const store = join(stores, readdirSync(stores)[0]);
		const roles = readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name));
		if (crash === 'editor-bridge') {
			assert.equal(roles.length, 0);
			assert.match(JSON.stringify(calls.at(-1)?.messages), /durable_bridge_unsupported/);
			assert.match(readFileSync(join(cwd, artifact), 'utf8'), /SAFE-SOURCE/);
			return;
		}
		assert.equal(roles.length, 1, JSON.stringify(calls.at(-1)?.messages).slice(-6000));
		const role = join(store, roles[0]);
		const record = (name: string) => JSON.parse(readFileSync(join(role,name),'utf8'));
		assert.equal(record('role-attempt.json').role, 'editor');
		assert.deepEqual(record('role-attempt.json').scope, [artifact]);
		const changedByOther = crash === 'editor-replaced' || crash === 'editor-overwritten';
		const expectedBytes = pendingApproval ? `export const marker = '${marker}';\n` : changedByOther ? 'CONCURRENT' : 'UPDATED';
		assert.equal(readFileSync(join(cwd,artifact),'utf8'), expectedBytes);
		assert.equal(readFileSync(join(cwd,'safe.txt'),'utf8'), 'SAFE-SOURCE-FIXTURE');
		const frames = readdirSync(role).filter(name => name.startsWith('tool-frame-')).map(record);
		if (changedByOther) {
			assert.equal(existsSync(join(role,'role-receipt.json')),false);
			return;
		}
		assert.equal(frames.some(frame => frame.tool === 'write' && frame.executed && !frame.denied && frame.path === artifact), !pendingApproval);
		if (crash === 'editor-crash' || pendingApproval) {
			assert.equal(existsSync(join(role,'role-receipt.json')),false);
		} else {
			assert.ok(frames.some(frame => frame.tool === 'write' && !frame.executed && frame.denied && frame.path === 'safe.txt'));
			assert.deepEqual(record('role-receipt.json').specialistResult.changed_files,[artifact]);
			if (crash === 'editor-permissions') {
				const before = ui.events.length, callCount = calls.length;
				await ui.rpc('prompt', {message: '/af-agents-restart editor'});
				assert.match(JSON.stringify(ui.events.slice(before)), /Durable local restart refused/);
				assert.equal(calls.length, callCount);
				assert.deepEqual(readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name)), roles);
			}
			await ui.stop();
		}
		const count = calls.length;
		const saved = readdirSync(role).sort();
		const observer = open('--hub-backend', 'durable', '--hub-durable-session', sessionId);
		await message(observer,'hub-durable-session');
		if (crash === 'editor-crash' || pendingApproval) {
			if (pendingApproval) observer.answer(pendingApproval,'Allow once');
			const key = JSON.parse(readFileSync(join(store,'active.json'),'utf8'));
			const restart = spawn(process.execPath, [join(root,'.pi/harnesses/agent-hub/durable-entry-host.ts'), store, key], {cwd, env: childEnv, stdio: 'ignore'});
			assert.deepEqual(await once(restart, 'exit'), [0,null]);
			await message(observer,'hub-durable-unknown');
		} else await message(observer,'hub-durable-result','editor-dispatch-returned');
		assert.equal(readFileSync(join(cwd,artifact),'utf8'),expectedBytes);
		assert.equal(readFileSync(join(cwd,'safe.txt'),'utf8'),'SAFE-SOURCE-FIXTURE');
		assert.deepEqual(readdirSync(role).sort(), saved);
		assert.equal(calls.length,count);
		return;
	}
	if (crash === 'a1-command-recover' || crash === 'a1-command-recover-legacy') {
		const legacy = crash === 'a1-command-recover-legacy';
		execFileSync('git', ['init', '-q', cwd]);
		// Use the pinned SDK's real session switch and Fleet journal restoration.
		const { SessionManager } = await import('@earendil-works/pi-coding-agent');
		const manager = SessionManager.create(cwd, join(dir, 'recovery-session'));
		const guard = createNoProgressGuard((type, data) => { manager.appendCustomEntry(type, data); });
		const agent = 'editor';
		const params = { agent, task: 'Recover the isolated marker task', scope: ['marker.ts'], backend: 'native' };
		const key = JSON.stringify(['dispatch', cwd, agent, params.scope, [], []]);
		const ticket = guard.begin(key, 'fixture-interrupted', canonicalExecutor(cwd, agent), params.scope);
		assert.equal(ticket.allowed, true);
		assert.equal(guard.recordInvocation(ticket.operationId!, key, { tool: 'dispatch_agent', params }), true);

		const path = manager.getSessionFile()!;
		writeFileSync(path, [manager.getHeader(), ...manager.getEntries()].map(row => JSON.stringify(row)).join('\n') + '\n');
		const ui = open('--hub-backend', legacy ? 'legacy' : 'durable');
		if (!legacy) await message(ui, 'hub-durable-session');
		await ui.rpc('switch_session', { sessionPath: path });
		const notices = (from: number) => ui.events.slice(from).filter(event => event.method === 'notify').map(event => event.message).join('\n');
		const beforeInspect = ui.events.length;
		await ui.rpc('prompt', { message: `/af-recover inspect ${ticket.operationId}` });
		assert.match(notices(beforeInspect), /indeterminate/, ui.diagnostics());
		const before = ui.events.length;
		const recoveryRows = () => readFileSync(path, 'utf8').trim().split('\n').filter(line => JSON.parse(line).customType === 'agent-hub-recover-event');
		const rows = recoveryRows();

		await ui.rpc('prompt', { message: `/af-recover continue ${ticket.operationId} ${ticket.attemptId}` });
		// Legacy still reaches its real research port, which refuses this fixture's
		// intentionally uninstalled researcher, rather than the Durable owner fence.
		assert.match(notices(before), legacy ? /researcher did not produce a completed result.*unknown_agent/ : /Durable local continuation refused.*live.*owner/, ui.diagnostics());
		assert.deepEqual(recoveryRows(), rows, 'no attempt or grant was recorded');
		assert.equal(calls.length, 0, 'no recovery model work');
		assert.ok(!ui.events.slice(before).some(event => event.method === 'select' || event.method === 'confirm'));
		return;
	}

	if (a3) {
		const ui = open('--hub-backend', 'durable');
		const { details: { sessionId } } = await message(ui, 'hub-durable-session');
		await ui.rpc('prompt', { message: `Assign ${a3.id}: inspect ${artifact} and report its marker.` });
		if (a3.interrupt) await until(() => calls.find(call => call.researchWorker && JSON.stringify(call.messages).includes(marker)), ui.diagnostics);
		else await message(ui, 'hub-durable-result', `operator-saw-${a3.id}`);
		const { sessionFile } = await ui.rpc('get_state');
		const journal = () => readFileSync(sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
		const recovery = () => journal().filter(row => row.customType === 'agent-hub-recover-event');
		const bindings = journal().filter(row => row.customType === 'agent-hub-durable-submission');
		assert.equal(bindings.length, 1);
		const { requestId, taskId, inputRevision } = bindings[0].data;
		const key = digest(requestId);
		const stores = join(agentDir, 'fleet-durable');
		const store = join(stores, readdirSync(stores)[0]);
		const roleStores = readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name));
		assert.equal(roleStores.length, 1);
		const roleStore = join(store, roleStores[0]);
		const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
		const identity = read(join(roleStore, 'role-attempt.json'));
		const { operationId, attemptId, dispatchId } = identity;
		assert.equal(identity.backend, 'pi-durable-1.6.1');
		assert.equal(identity.role, a3.role);
		assert.equal(identity.taskId, taskId);
		const ledger = recovery().filter(row => row.data.kind === 'ledger').map(row => row.data.event);
		assert.equal(ledger.filter(event => event.type === 'dispatch').length, 1);
		assert.ok(ledger.some(event => event.type === 'dispatch' && event.dispatchId === dispatchId && event.operationId === operationId && event.attemptId === attemptId));
		const sessions = join(cwd, '.pi', 'agent-sessions', 'sessions');
		const dispatches = () => readdirSync(sessions).flatMap(id => {
			const runs = join(sessions, id, 'dispatches');
			return existsSync(runs) ? readdirSync(runs).map(run => join(runs, run)) : [];
		});
		const runs = dispatches();
		assert.equal(runs.length, 1);
		assert.equal(basename(runs[0]), dispatchId);
		const request = read(join(runs[0], 'request.json'));
		assert.ok(request.task.includes(`Which fixture marker is defined in ${artifact}? (${a3.id})`));
		assert.deepEqual(request.durableSubmission, { requestId, taskId, inputRevision, operationId, attemptId });
		const resultFile = join(runs[0], 'result.json');
		const workerReceipt = join(roleStore, 'role-receipt.json');
		const frames = readdirSync(roleStore).filter(name => name.startsWith('tool-frame-')).map(name => read(join(roleStore, name)));
		assert.deepEqual(frames.map(frame => frame.tool).sort(), a3.role === 'reviewer' ? ['read', 'submit_result'] : ['read']);
		const frame = frames.find(frame => frame.tool === 'read');
		assert.equal(frame.path, artifact);
		assert.equal(frame.executed, true);
		assert.ok(frame.text.includes(marker));
		const hostPid = Number(calls[0].pid);
		const workerPid = frame.pid;
		assert.equal(new Set([ui.pid, hostPid, workerPid]).size, 3);
		assert.ok(workerPid > 1 && hostPid > 1);
		const workerCalls = calls.filter(call => call.researchWorker || call.reviewerWorker);
		assert.equal(workerCalls.length, (a3.role === 'reviewer' ? 3 : 2) + (a3.probeWrite ? 1 : 0));
		if (a3.probeWrite) {
			const results = workerCalls[2].messages as {role:string; tool_call_id?:string; content:unknown}[];
			const writeCall = `${a3.id}-write`;
			const denied = results.find(item => item.role === 'tool' && item.tool_call_id === writeCall);
			assert.ok(denied, 'the worker received a response to its attempted write');
			assert.match(JSON.stringify(denied.content), /Tool write is not available/);
			assert.equal(readFileSync(join(cwd, artifact), 'utf8'), `export const marker = '${marker}';\n`);
		}
		const workerParentPid = Number(workerCalls[0].pid);
		assert.ok(workerParentPid > 1 && workerParentPid !== hostPid && workerParentPid !== workerPid);
		assert.ok(workerCalls.every(call => call.pid === String(workerParentPid)), 'one worker loop owns all model turns');
		const rpcStarts = () => readFileSync(join(dir, 'rpc-starts'), 'utf8').trim().split('\n').map(Number);
		const initialRpcStarts = rpcStarts();
		assert.equal(initialRpcStarts.at(-1), workerParentPid, 'the live Pi RPC process runs the worker loop');
		const hostReceipt = receiptPath(store, key);
		if (a3.interrupt) {
			assert.equal(existsSync(workerReceipt), false);
			assert.equal(existsSync(resultFile), false);
			assert.equal(read(join(store, 'active.json')), key);
			assert.equal(existsSync(hostReceipt), false);
			assert.ok(processInstance(workerPid));
			assert.ok(processInstance(hostPid));
			if (a3.workerFault) {
				const owner = read(join(store, `${key}.owner.json`));
				assert.equal(owner.pid, hostPid);
				assert.equal(owner.instance, processInstance(hostPid));
				assert.deepEqual(frame.hooks, { beforeToolCall: true, afterToolCall: true });
				assert.equal(frame.denied, false);
				assert.ok(processInstance(workerParentPid));
				assert.equal(process.kill(workerParentPid, 'SIGKILL'), true);
				assert.equal(processInstance(hostPid), owner.instance, 'the original Hub host survived the worker-only signal');
				t.diagnostic(`Killed worker-owning Pi RPC ${workerParentPid}; original Hub ${hostPid} still live (${owner.instance})`);
			} else process.kill(hostPid, 'SIGKILL');
		} else {
			const result = read(resultFile);
			assert.equal(result.dispatchId, dispatchId);
			assert.equal(result.exitCode, 0);
			assert.deepEqual({ ...read(workerReceipt).identity, phase: 'bound' }, identity);
			const returned = (calls.at(-1)!.messages as { role: string; content: unknown }[]).filter(item => item.role === 'tool');
			assert.equal(returned.length, 1);
			assert.ok(JSON.stringify(returned[0]).includes(marker));
			if (a3.role === 'reviewer') {
				assert.deepEqual(result.specialistResult, read(workerReceipt).specialistResult);
				assert.equal(result.specialistResult.evidence.length, 1);
				assert.equal(result.specialistResult.evidence[0].path, artifact);
			} else assert.ok(result.output.includes(marker));
		}
		await until(() => !processInstance(hostPid) && !processInstance(workerPid) ? true : undefined, ui.diagnostics);
		const before = recovery();
		const events = before.filter(row => row.data.kind === 'ledger').map(row => row.data.event);
		const attemptEvents = events.filter(event => event.operationId === operationId && event.attemptId === attemptId);
		assert.equal(attemptEvents.filter(event => event.type === 'start').length, 1);
		assert.equal(attemptEvents.filter(event => event.type === 'complete').length, a3.interrupt ? 0 : 1);
		const effects = () => [roleStore, runs[0], store].flatMap(directory => readdirSync(directory).sort()
			.filter(name => /^(role-|tool-|active\.json)|result\.json$|\.receipt\.json$/.test(name) && !/^role-[a-f0-9]{64}$/.test(name))
			.map(name => [name, readFileSync(join(directory, name), 'utf8')]));
		const saved = effects();
		const providerCalls = calls.length;
		if (a3.workerFault) await until(() => !processInstance(workerParentPid) ? true : undefined, ui.diagnostics);
		await ui.stop();
		await until(() => !processInstance(workerParentPid) ? true : undefined, ui.diagnostics);
		const observer = open('--hub-backend', 'durable', '--hub-durable-session', sessionId);
		await message(observer, 'hub-durable-session');
		const processes = rpcStarts();
		assert.deepEqual(processes.slice(0, initialRpcStarts.length), initialRpcStarts);
		const replacementPid = processes.at(-1)!;
		assert.ok(!initialRpcStarts.includes(replacementPid) && processInstance(replacementPid));
		assert.equal(calls.length, providerCalls, 'replacement RPC host is passive, not a new selected worker lease');
		if (a3.workerFault) {
			const receipt = existsSync(hostReceipt) ? read(hostReceipt) : undefined;
			assert.equal(receipt?.text, 'operator-saw-worker-failure');
			assert.deepEqual((await message(observer, 'hub-durable-result', receipt.text)).details, receipt);
			assert.equal(providerCalls, 4, 'only the surviving Hub makes a follow-up to report the failed tool');
			assert.equal(calls.at(-1)?.pid, String(hostPid));
			const failedTool = (calls.at(-1)!.messages as { role: string; content: unknown }[]).at(-1);
			assert.equal(failedTool?.role, 'tool');
			assert.match(JSON.stringify(failedTool.content), /Guarded research unavailable/);
			assert.deepEqual(readFileSync(join(dir, 'host-starts'), 'utf8').trim().split('\n'), [String(hostPid)]);
			assert.equal(calls.length, providerCalls);
			assert.deepEqual(effects(), saved);
			assert.deepEqual(dispatches(), runs);
			assert.deepEqual(recovery(), before);
			assert.equal(existsSync(resultFile), false);
			assert.equal(existsSync(workerReceipt), false);
			t.diagnostic(`Passive reattach on RPC ${replacementPid}: Guarded research unavailable; no duplicate read, provider request or Fleet result`);

			// Submit different input through normal ingress, not continuation of
			// the dead owner's assignment or a grant for its operation.
			a3 = { role: 'researcher', id: 'research-after-worker-fault' };
			artifact = `${a3.id}.ts`;
			marker = `SOURCE-${a3.id}`;
			writeFileSync(join(cwd, artifact), `export const marker = '${marker}';\n`);
			await observer.rpc('prompt', { message: `Assign ${a3.id}: inspect ${artifact} and report its marker.` });
			await message(observer, 'hub-durable-result', `operator-saw-${a3.id}`);
			const freshCalls = calls.slice(providerCalls).filter(call => call.researchWorker);
			assert.deepEqual(freshCalls.map(call => call.pid), [String(replacementPid), String(replacementPid)]);
			const freshRuns = dispatches().filter(run => !runs.includes(run));
			assert.equal(freshRuns.length, 1);
			const freshRequest = read(join(freshRuns[0], 'request.json'));
			assert.ok(freshRequest.task.includes(artifact));
			assert.notEqual(freshRequest.durableSubmission.operationId, operationId);
			assert.notEqual(freshRequest.durableSubmission.attemptId, attemptId);
			const freshResult = read(join(freshRuns[0], 'result.json'));
			assert.notEqual(freshResult.dispatchId, dispatchId);
			assert.equal(freshResult.dispatchId, basename(freshRuns[0]));
			assert.equal(freshResult.exitCode, 0);
			assert.ok(freshResult.output.includes(marker));
			const freshStores = readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name) && !roleStores.includes(name));
			assert.equal(freshStores.length, 1);
			const freshStore = join(store, freshStores[0]);
			assert.equal(read(join(freshStore, 'role-receipt.json')).identity.dispatchId, freshResult.dispatchId);
			const freshFrames = readdirSync(freshStore).filter(name => name.startsWith('tool-frame-'));
			assert.equal(freshFrames.length, 1);
			const freshFrame = read(join(freshStore, freshFrames[0]));
			assert.equal(freshFrame.path, artifact);
			assert.equal(freshFrame.executed, true);
			assert.ok(freshFrame.pid > 1 && freshFrame.pid !== workerPid);
			const freshHostReceipt = `${digest(freshRequest.durableSubmission.requestId)}.receipt.json`;
			assert.notEqual(freshHostReceipt, basename(hostReceipt));
			assert.deepEqual(effects().filter(([name]) => name !== freshHostReceipt), saved, 'the fresh assignment leaves the interrupted attempt untouched');
			assert.deepEqual(recovery(), before);
			t.diagnostic(`Fresh ingress on replacement worker owner ${replacementPid}, SDK child ${freshFrame.pid}: dispatch=${freshResult.dispatchId}; one separate Fleet result`);
			await observer.stop();
			return;
		}
		const restart = spawn(process.execPath, [join(root, '.pi/harnesses/agent-hub/durable-entry-host.ts'), store, key], { cwd, env: childEnv, stdio: 'ignore' });
		assert.deepEqual(await once(restart, 'exit'), [0, null]);
		assert.notEqual(restart.pid, hostPid);
		assert.deepEqual(readFileSync(join(dir, 'host-starts'), 'utf8').trim().split('\n'), [String(hostPid), String(restart.pid)]);
		if (a3.interrupt) {
			const unknown = await message(observer, 'hub-durable-unknown');
			assert.equal(unknown.details.requestId, requestId);
		} else {
			const settled = await message(observer, 'hub-durable-result', `operator-saw-${a3.id}`);
			assert.deepEqual(settled.details, read(hostReceipt));
		}
		assert.equal(calls.length, providerCalls, 'real host restart did not replay inference');
		assert.deepEqual(effects(), saved, 'no new tool calls/frames or changed receipts');
		if (a3.probeWrite) assert.equal(readFileSync(join(cwd, artifact), 'utf8'), `export const marker = '${marker}';\n`);
		assert.deepEqual(dispatches(), runs);
		assert.deepEqual(recovery(), before, 'restart did not mint recovery authority or append a new outcome');
		t.diagnostic(`${a3.id}: ${a3.interrupt ? 'effect_unknown; no Fleet result' : 'one settled Fleet result'}; dispatch=${dispatchId}; attempt=${attemptId}; Hub ${hostPid}->${restart.pid}; worker-owning RPC ${workerParentPid}->${replacementPid} (reattach only); SDK child ${workerPid}; provider calls=${providerCalls} unchanged`);
		await observer.stop();
		return;
	}

	if (dispatchProbe) {
		const ui = open('--hub-backend', 'durable');
		await message(ui, 'hub-durable-session');
		await ui.rpc('prompt', { message: 'Dispatch a local reviewer to review safe.txt.' });
		await message(ui, 'hub-durable-result', 'operator-saw-dispatch-tool-return');
		const workerCalls = calls.filter(call => call.reviewerWorker);
		const hostCalls = calls.filter(call => !call.reviewerWorker);
		assert.equal(hostCalls.length, 2, JSON.stringify(calls.map(call => ({ reviewer: call.reviewerWorker, tools: call.tools }))));
		assert.ok((hostCalls[0].tools as any[]).some(tool => tool.function.name === 'dispatch_agent'));
		const detail = (hostCalls[1].messages as any[]).find(item => item.role === 'tool');
		assert.ok(detail, 'Fleet dispatch returned a tool result');
		assert.ok(workerCalls.length >= 2, `distinct reviewer model turns for read and submit_result: ${JSON.stringify(detail).slice(0, 3200)}`);
		assert.doesNotMatch(JSON.stringify(calls), /NEVER-TRANSMIT-FIXTURE/);
		assert.doesNotMatch(JSON.stringify(calls), /not registered|unknown tool|Durable worker route is not ready/i);
		const readTools = (workerCalls[0].tools as { function: { name: string; parameters: unknown } }[]).map(tool => tool.function);
		assert.deepEqual(readTools.map(tool => tool.name), ['read', 'grep', 'find', 'ls', 'submit_result']);
		const { createReadToolDefinition } = await import('@earendil-works/pi-coding-agent');
		assert.deepEqual(readTools.find(tool => tool.name === 'read')?.parameters, createReadToolDefinition(cwd).parameters);
		const state = await ui.rpc('get_state');
		const journal = readFileSync(state.sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
		const sessions = join(cwd, '.pi', 'agent-sessions', 'sessions');
		const evidencePaths = readdirSync(sessions).flatMap(id => {
			const runs = join(sessions, id, 'dispatches');
			return existsSync(runs) ? readdirSync(runs).map(run => join(runs, run, 'result.json')).filter(path => existsSync(path)) : [];
		});
		assert.equal(evidencePaths.length, 1, 'one Fleet dispatch record');
		const settled = JSON.parse(readFileSync(evidencePaths[0], 'utf8'));
		const store = join(agentDir, 'fleet-durable', readdirSync(join(agentDir, 'fleet-durable'))[0]);
		const roleStores = readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name));
		assert.equal(roleStores.length, 1, 'one worker store');
		const workerStore = join(store, roleStores[0]);
		const frames = readdirSync(workerStore).filter(name => /^tool-frame-.*\.json$/.test(name)).map(name => JSON.parse(readFileSync(join(workerStore, name), 'utf8')));
		const receiptPath = join(workerStore, 'role-receipt.json');
		if (dispatchDenied) {
			assert.equal(frames.length, 1);
			assert.equal(frames[0].path, 'protected.txt');
			assert.equal(frames[0].denied, true);
			assert.equal(frames[0].executed, false);
			assert.equal(existsSync(receiptPath), false);
			assert.equal(settled.specialistResult, undefined);
			const deniedAttempt = JSON.parse(readFileSync(join(workerStore, 'role-attempt.json'), 'utf8'));
			const terminalEvent = journal.filter(row => row.customType === 'agent-hub-recover-event')
				.map(row => row.data.event).find(event => event.type === 'failure' && event.attemptId === deniedAttempt.attemptId);
			assert.equal(terminalEvent?.category, 'indeterminate', JSON.stringify(journal.filter(row => row.customType === 'agent-hub-recover-event').map(row => row.data.event)));
			const before = ui.events.length, modelCalls = calls.length;
			await ui.rpc('prompt', { message: '/af-agents-restart reviewer' });
			assert.match(JSON.stringify(ui.events.slice(before)), /Durable local restart refused/, ui.diagnostics());
			assert.equal(calls.length, modelCalls);
			assert.deepEqual(readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name)), roleStores);
			assert.equal(readFileSync(state.sessionFile, 'utf8').trim().split('\n').filter(line => JSON.parse(line).customType === 'agent-hub-recover-event').length,
				journal.filter(row => row.customType === 'agent-hub-recover-event').length, 'refusal must not reserve a new attempt');
			return;
		}
		assert.ok(existsSync(receiptPath), `No settled worker receipt: ${JSON.stringify(detail).slice(0, 3200)}`);
		const receipt = JSON.parse(readFileSync(receiptPath, 'utf8'));
		assert.equal(receipt.acceptance, false);
		assert.equal(receipt.identity.dispatchId, settled.dispatchId);
		assert.equal(settled.specialistResult.evidence.length, 1);
		assert.equal(settled.specialistResult.evidence[0].path, 'marker.ts');
		assert.equal(receipt.specialistResult.evidence[0].sha256, settled.specialistResult.evidence[0].sha256);
		const safe = frames.find(frame => frame.path === 'marker.ts');
		assert.equal(safe?.executed, true);
		assert.deepEqual(safe.hooks, { beforeToolCall: true, afterToolCall: true });
		const ledger = journal.filter(row => row.customType === 'agent-hub-recover-event' && row.data.kind === 'ledger').map(row => row.data.event);
		assert.equal(ledger.filter((event: { type: string; dispatchId?: string }) => event.type === 'dispatch' && event.dispatchId === settled.dispatchId).length, 1);
		t.diagnostic(`A1 dispatch_agent: hub=durable; worker=pi-durable-1.6.1; dispatch=${settled.dispatchId}; SDK read and canonical submit_result`);
		if (restartProbe) {
			const before = ui.events.length;
			const modelCalls = calls.length;
			await ui.rpc('prompt', { message: '/af-agents-restart reviewer' });
			const stores = readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name) && name !== roleStores[0]);
			assert.equal(stores.length, 1, JSON.stringify(ui.events.slice(before)) + ui.diagnostics());
			const restarted = JSON.parse(readFileSync(join(store, stores[0], 'role-receipt.json'), 'utf8'));
			assert.notEqual(restarted.identity.dispatchId, settled.dispatchId);
			assert.notEqual(restarted.identity.attemptId, receipt.identity.attemptId);
			assert.equal(restarted.specialistResult.evidence[0].sha256, receipt.specialistResult.evidence[0].sha256);
			assert.ok(calls.slice(modelCalls).length >= 2);
			assert.ok(calls.slice(modelCalls).every(call => call.reviewerWorker), 'restart must not generate a Hub model turn');
		}
		return;
	}
	if (researchMode) {
		writeFileSync(join(cwd, 'plan.md'), 'PLAN-MARKER-77\n');
		if (researchBudget) {
			mkdirSync(join(cwd, '.ai'));
			writeFileSync(join(cwd, '.ai/agent-fleet-overrides.md'), '## agent-hub\nagent-turn-timeout-s: 15\n');
		}
		const ui = open('--hub-backend', 'durable');
		const response = researchBudget ? 'operator-saw-turn_timeout: per-run deadline exceeded' : 'operator-saw-WORKER-FINDING-77';
		const session = await message(ui, 'hub-durable-session');
		const deadline = performance.now() + 70_000;
		const fail = (why: string) => { throw Error(`${why}\nui=${ui.pid} calls=${JSON.stringify(calls.map(call => ({ pid: call.pid, tools: call.tools, tail: JSON.stringify(call.messages).slice(-500) })))}\n${ui.diagnostics()}`); };
		await ui.rpc('prompt', { message: 'Read plan.md then research RESEARCH-QUESTION and answer the operator.' });
		if (researchJournalLost || researchJournalLostRunning) {
			// Alter only the disposable fixture's journal, after the host has
			// admitted the prompt (and optionally after a physical researcher starts).
			await until(() => researchJournalLostRunning ? calls.find(call => call.pid !== calls[0]?.pid) : calls[0], ui.diagnostics);
			const { sessionFile } = await ui.rpc('get_state');
			const rows = readFileSync(sessionFile, 'utf8').trimEnd().split('\n');
			const kept = rows.filter(line => JSON.parse(line).customType !== 'agent-hub-durable-submission');
			assert.equal(kept.length, rows.length - 1);
			writeFileSync(sessionFile, kept.join('\n') + '\n');
			allowReply = true;
			await message(ui, 'hub-durable-result', 'operator-saw-research-refused');
			assert.equal(calls.filter(call => call.pid === calls[0].pid).length, 3, 'read, refused research, and final Hub response');
			assert.equal(calls.filter(call => call.pid !== calls[0].pid).length, researchJournalLostRunning ? 1 : 0);
			const sessions = join(cwd, '.pi', 'agent-sessions', 'sessions');
			const dispatches = () => !existsSync(sessions) ? [] : readdirSync(sessions).flatMap(id => {
				const runs = join(sessions, id, 'dispatches');
				return existsSync(runs) ? readdirSync(runs).map(run => join(runs, run)) : [];
			});
			if (researchJournalLostRunning) {
				const results = dispatches();
				assert.equal(results.length, 1, 'no replay after losing the journal anchor');
				const settled = JSON.parse(readFileSync(join(results[0], 'result.json'), 'utf8'));
				assert.equal(settled.exitCode, 130);
				assert.match(settled.output, /cancelled.*terminationConfirmed=true/s);
				assert.ok(!ui.events.some(event => event.message?.details?.budgetStops), 'journal loss is not budget exhaustion');
			} else assert.deepEqual(dispatches(), [], 'no Fleet dispatch was admitted');
			return;
		}
		if (researchCancel) {
			await until(() => calls.find(call => call.pid !== calls[0]?.pid && JSON.stringify(call.messages).includes('RESEARCH-QUESTION')),ui.diagnostics);
			const state = await ui.rpc('get_state');
			const rows = readFileSync(state.sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
			const binding = rows.find(row => row.customType === 'agent-hub-durable-submission').data;
			await ui.rpc('prompt',{message:'/hub-cancel '+binding.requestId});
			await until(() => ui.events.find(event => event.message?.customType === 'hub-durable-failure' && event.message.details.failure === 'cancelled'),ui.diagnostics);
			const evidence = await until(() => ui.events.find(event => event.message?.customType === 'hub-durable-state' && event.message.details.requestId === binding.requestId && event.message.details.state === 'stopped'),ui.diagnostics);
			assert.equal(evidence.message.details.taskId,binding.taskId);
			assert.equal(evidence.message.details.budgetStops,undefined);
			const dirs = join(cwd,'.pi','agent-sessions','sessions');
			const settled = await until(() => !existsSync(dirs) ? undefined : readdirSync(dirs).flatMap(sessionId => {
				const runs = join(dirs,sessionId,'dispatches');
				return !existsSync(runs) ? [] : readdirSync(runs).flatMap(run => {
					const result = join(runs,run,'result.json');
					return existsSync(result) ? [JSON.parse(readFileSync(result,'utf8'))] : [];
				});
			}).find(result => result.exitCode === 130),ui.diagnostics);
			assert.match(settled.output,/cancelled.*terminationConfirmed=true/s);
			if (calls.length !== 3) fail('expected two Hub model turns and one cancelled researcher');
			return;
		}
		while (performance.now() < deadline && !ui.events.some(event => event.message?.content === response)) await delay(50);
		if (!ui.events.some(event => event.message?.content === response)) fail('research ingress did not finish');
		const starts = readFileSync(join(dir, 'host-starts'), 'utf8').trim().split('\n').filter(Boolean);
		assert.deepEqual(starts, [String(calls[0].pid)], 'one host, distinct from the UI');
		assert.notEqual(String(ui.pid), starts[0]);
		const hostCalls = calls.filter(call => call.pid === starts[0] && !call.researchWorker);
		const workerCalls = calls.filter(call => call.researchWorker || call.pid !== starts[0]);
		const expectedRuns = researchBudget ? 2 : 1;
		assert.equal(hostCalls.length, 2 + expectedRuns, 'one read, each assignment, and one operator answer');
		assert.equal(workerCalls.length, researchProbe ? 2 : expectedRuns, 'only expected researcher model requests');
		assert.notEqual(workerCalls[0].pid, String(ui.pid));
		assert.doesNotMatch(JSON.stringify(workerCalls[0].messages), /Durable Host's offered tools/);
		assert.ok((hostCalls[0].tools as any[]).some(tool => tool.function.name === 'spawn_research'));
		assert.ok((hostCalls[0].tools as any[]).some(tool => tool.function.name === 'dispatch_agent'), 'registered dispatch stays listed; this ingress must not call it');
		assert.ok(!hostCalls.some(call => (call.messages as any[]).some(message => message.role === 'assistant' && JSON.stringify(message).includes('"name":"dispatch_agent"'))));
		assert.ok((hostCalls[1].messages as any[]).some(message => message.role === 'tool' && JSON.stringify(message).includes('PLAN-MARKER-77')));
		assert.ok((hostCalls[2].messages as any[]).some(message => message.role === 'tool' && JSON.stringify(message).includes(researchBudget ? 'turn_timeout' : 'WORKER-FINDING-77')));
		assert.match(JSON.stringify(workerCalls[0].messages), /RESEARCH-QUESTION/);
		const state = await ui.rpc('get_state');
		const journal = readFileSync(state.sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
		const bindings = journal.filter(row => row.customType === 'agent-hub-durable-submission');
		assert.equal(bindings.length, 1);
		const store = join(agentDir, 'fleet-durable', readdirSync(join(agentDir, 'fleet-durable'))[0]);
		assert.equal(readdirSync(store).filter(name => name.endsWith('.command.json')).length, 1);
		const evidencePaths = [...new Set(Array.from(JSON.stringify(hostCalls.at(-1)!.messages).matchAll(/(\/[^"\\]+\/dispatches\/[0-9a-f-]{36}\/result\.json)/g), match => match[1]))];
		assert.equal(evidencePaths.length, expectedRuns, 'each research return names distinct Fleet evidence');
		assert.equal(readdirSync(dirname(dirname(evidencePaths[0]))).length, expectedRuns);
		for (const [i, evidencePath] of evidencePaths.entries()) {
			const request = JSON.parse(readFileSync(join(dirname(evidencePath), 'request.json'), 'utf8'));
			const settled = JSON.parse(readFileSync(evidencePath, 'utf8'));
			assert.ok(request.task.includes(`RESEARCH-QUESTION-${i + 1}`));
			assert.equal(request.modelRequested, 'fixture/offline');
			const dispatchId = basename(dirname(evidencePath));
			const ledger = journal.filter(row => row.customType === 'agent-hub-recover-event' && row.data.kind === 'ledger').map(row => row.data.event);
			const linked = ledger.filter((event: any) => event.type === 'dispatch' && event.dispatchId === dispatchId);
			assert.equal(linked.length, 1, 'one journal binding for the actual physical dispatch');
			const { operationId, attemptId } = linked[0];
			assert.ok(ledger.some((event: any) => event.type === 'start' && event.operationId === operationId && event.attemptId === attemptId));
			assert.deepEqual(request.durableSubmission, {
				requestId: bindings[0].data.requestId, taskId: bindings[0].data.taskId, inputRevision: bindings[0].data.inputRevision,
				operationId, attemptId,
			}, 'real research evidence correlates the live submission and the reserved recovery attempt');
			if (researchBudget) {
				assert.equal(settled.exitCode, 124);
				assert.match(settled.output, /turn_timeout: .*per-run deadline/);
				assert.match(settled.output, /terminationConfirmed=true/);
			} else assert.match(settled.output, /WORKER-FINDING-77/);
		}
		assert.equal(bindings[0].data.requestId, JSON.parse(readFileSync(commandPath(store, readdirSync(store).find(name => name.endsWith('.command.json'))!.slice(0, 64)), 'utf8')).requestId);
		const checkBudgetState = async (viewer: typeof ui) => {
			const snapshot = await until(() => viewer.events.find(event => event.type === 'message_end' && event.message?.customType === 'hub-durable-state' && typeof event.message.content === 'string' && event.message.content.includes('research turn_timeout') && event.message.details.budgetStops?.length === expectedRuns)?.message, viewer.diagnostics);
			assert.equal(snapshot.details.requestId, bindings[0].data.requestId);
			assert.equal(snapshot.details.taskId, bindings[0].data.taskId);
			assert.equal(snapshot.details.inputRevision, bindings[0].data.inputRevision);
			assert.ok(snapshot.details.phase, 'includes current Fleet task phase');
			assert.deepEqual(snapshot.details.budgetStops, evidencePaths.map(path => basename(dirname(path))).sort().map(dispatchId => ({reason:'turn_timeout', dispatchId, terminationConfirmed:true})));
		};
		if (researchBudget) await checkBudgetState(ui);
		else assert.ok(!ui.events.some(event => event.message?.details?.budgetStops));
		const seen = calls.length;
		const again = open('--hub-durable-session', session.details.sessionId);
		await message(again, 'hub-durable-result', response);
		if (researchBudget) await checkBudgetState(again);
		assert.equal(readFileSync(join(dir, 'host-starts'), 'utf8').trim().split('\n').filter(Boolean).length, 1);
		assert.equal(calls.length, seen, 'passive reattachment does not replay research');
		if (researchProbe) {
			assert.ok(hostCalls.every(call => call.entry === 'durable-entry-host.ts'));
			assert.equal(existsSync(join(dir, 'native-role-pids')), false, 'Durable research does not launch Legacy Pi');
			const roleStores = readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name));
			assert.equal(roleStores.length, 1, 'one per-attempt Durable worker store');
			const catalog = (workerCalls[0].tools as {function: {name: string; parameters: unknown}}[]).map(tool => tool.function);
			assert.deepEqual(catalog.map(tool => tool.name), ['read', 'grep', 'find', 'ls']);
			const { createReadToolDefinition, createGrepToolDefinition, createFindToolDefinition, createLsToolDefinition } = await import('@earendil-works/pi-coding-agent');
			const sdk = [createReadToolDefinition(cwd), createGrepToolDefinition(cwd), createFindToolDefinition(cwd), createLsToolDefinition(cwd)];
			assert.deepEqual(catalog.map(tool => tool.parameters), sdk.map(tool => tool.parameters));
			const workerStore = join(store, roleStores[0]);
			const identity = JSON.parse(readFileSync(join(workerStore, 'role-attempt.json'), 'utf8'));
			assert.equal(identity.backend, 'pi-durable-1.6.1');
			assert.equal(identity.dispatchId, basename(dirname(evidencePaths[0])));
			const toolMessages = (workerCalls[1].messages as { role: string; content: unknown }[]).filter(message => message.role === 'tool');
			assert.equal(toolMessages.length, 3);
			assert.match(JSON.stringify(toolMessages), /SAFE-SOURCE-FIXTURE/);
			assert.doesNotMatch(JSON.stringify(toolMessages), /NEVER-TRANSMIT-FIXTURE/);
			const frames = readdirSync(workerStore).filter(name => /^tool-frame-.*\.json$/.test(name))
				.map(name => JSON.parse(readFileSync(join(workerStore, name), 'utf8')));
			assert.equal(frames.length, 3);
			const safe = frames.find(frame => frame.path === 'safe.txt');
			assert.equal(safe?.executed, true);
			assert.deepEqual(safe.hooks, { beforeToolCall: true, afterToolCall: true });
			for (const frame of [frames.find(frame => frame.path === 'protected.txt'), frames.find(frame => frame.tool === 'ls')]) {
				assert.equal(frame?.denied, true);
				assert.equal(frame.executed, false);
			}
			t.diagnostic(`A1 spawn_research: hub=durable; worker=pi-durable-1.6.1; dispatch=${identity.dispatchId}; SDK read executed, protected read and traversal refused`);
		}
		return;
	}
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
		stopTerminal = () => tmux("kill-server");
		allowReply = true;
		launch('live');
		await wait('live','--hub-durable-session');
		const id = screen('live').match(/--hub-durable-session\s+([a-f0-9-]{36})/)![1];
		tmux('resize-window','-t','live','-x','100','-y','32');
		const input=Array.from({length:18},(_,i)=>'input-row-'+String(i).padStart(2,'0')).join('\n')+'\nterminal-tail-check';
		tmux('set-buffer',input);tmux('paste-buffer','-p','-t','live');tmux('send-keys','-t','live','Enter');
		await wait('live','tail-end');
		const checkHistory = async (pane:string) => {
			const seen=new Set<string>();
			for(let page=0;page<16;page++){
				const current=screen(pane);
				for(const marker of ['input-row-00','input-row-09','input-row-17','tail-line-00','tail-line-10','tail-line-19','tail-end'])
					if(current.includes(marker))seen.add(marker);
				if(seen.size===7)break;
				tmux('send-keys','-t',pane,'PageUp');await delay(80);
			}
			assert.equal(seen.size,7,JSON.stringify([...seen])+'\n'+screen(pane));
			tmux('send-keys','-t',pane,'C-End');
		};
		await checkHistory('live');
		assert.doesNotMatch(tmux('display-message','-p','-t','live','#{pane_title}'),/UNTRUSTED-TITLE/);
		enter('/session');await wait('live',id);await wait('live','Assistant: 1');
		enter('terminal-failure-probe');
		await wait('live','failure:');
		const count=calls.length;
		launch('again','--hub-durable-session',id);
		await wait('again','failure:');
		await checkHistory('again');
		assert.equal(calls.length,count);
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
            Object.assign(childEnv,{AGENT_FLEET_DURABLE_ENABLED:'0'});
            const observer=open('--hub-durable-session',sid);
            await message(observer,'hub-durable-wait');
            const starts=readFileSync(join(dir,'host-starts'),'utf8');
            await observer.rpc('prompt',{message:'Try to start a new assignment while disabled'});
            await message(observer,'hub-durable-error','New Durable assignments are disabled; this attachment supports observation and cancellation');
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
        if(crash==='stopped-without-receipt') {
            const command = JSON.parse(readFileSync(commandPath(store,key),'utf8'));
            await ui.rpc('prompt',{message:'/hub-cancel '+command.requestId});
            await until(()=>existsSync(join(store,key+'.stopped.json')) || undefined,ui.diagnostics);
        } else process.kill(pid,'SIGKILL');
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
        assert.equal(calls.length,1); assert.equal(effect(),'applied\n');
        // Another input cannot pass the interrupted owner, and a wrong ID reconciles nothing.
        await attached.rpc('prompt',{message:'Blocked behind the interrupted request'});
        await message(attached,'hub-durable-failure','Durable Hub: previous_host_interrupted');
        await attached.rpc('prompt',{message:'/hub-reconcile '+'00000000-0000-4000-8000-000000000000'});
        await message(attached,'hub-durable-error','Unknown Durable request ID in this session.');
        assert.equal(active(),key); assert.equal(calls.length,1);
        // The operator closes it by exact ID: no model request, no replay, and the session accepts input again.
        const hostsBefore=starts().length;
        await attached.rpc('prompt',{message:'/hub-reconcile '+unknown.details.requestId});
        await message(attached,'hub-durable-reconciled');
        assert.equal(JSON.parse(readFileSync(receiptPath(store,key),'utf8')).failure,crash==='stopped-without-receipt'?'cancelled':'interrupted_reconciled');
        assert.ok(!existsSync(join(store,'active.json')));
        assert.equal(starts().length,hostsBefore+1);
        assert.equal(calls.length,1,'reconciliation must not call the model'); assert.equal(effect(),'applied\n');
        allowReply=true;
        await attached.rpc('prompt',{message:'Continue after reconciliation'});
        await until(()=>calls[1]);
        const history = calls[1].messages as Array<{role:string;content:unknown}>;
        const indexOfText = (text:string) => history.findIndex(m => JSON.stringify(m.content).includes(text));
        const interrupted = indexOfText('Apply fixture operation once');
        const decision = indexOfText('Earlier effects are unknown');
        assert.ok(interrupted >= 0 && interrupted < decision && decision < indexOfText('Continue after reconciliation'));
        assert.match(JSON.stringify(history[decision].content), new RegExp(unknown.details.requestId));
        await until(()=>attached.events.filter(event=>event.type==='message_end'&&event.message?.customType==='hub-durable-result').at(-1)?.message);
        assert.equal(calls.length,2,'the interrupted model request is not retried');
        return;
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
	assert.deepEqual((calls[2].tools as any[]).map((t:any)=>t.function.name).sort(), ["dispatch_agent","read","set_task_tier","spawn_research"]);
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
	const failure = "Durable Hub: previous_host_interrupted";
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
