import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import {registerFixturePeer,fixturePeerTurn} from './durable-coms.fixture.ts';
import { groupFixture } from './durable-group.fixture.ts';
import { canonicalExecutor, createNoProgressGuard } from './no-progress.ts';
import { mkdtempSync, mkdirSync, appendFileSync, readFileSync, existsSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "./durable-sqlite.ts";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import type { TestContext } from "node:test";
import { commandPath, digest, processInstance, receiptPath } from "./durable-entry-store.ts";

const root = fileURLToPath(new URL("../../../", import.meta.url));


export async function exercise(t: TestContext, terminal: boolean, crash: boolean | 'stopped-without-receipt' | 'compare' | 'a1-background' | 'editor-background' | 'operator-stop' | 'stop-background' | 'group-pty' | 'coms' | 'compaction-policy' | 'codex-inbound' | 'background-group' | 'parallel-group' | 'batch' | 'journal' | 'stale' | 'before' | 'result' | 'worktree' | 'decision' | 'expiry' | 'panel' | 'panel-cancel' | 'request-cancel' | 'missing-binding' | 'research' | 'research-budget' | 'research-cancel' | 'research-journal-lost' | 'research-journal-lost-running' | 'a1-dispatch' | 'a1-dispatch-deny' | 'a1-research' | 'a1-command-restart' | 'a1-command-recover' | 'editor-allow' | 'editor-approval' | 'editor-permissions' | 'editor-crash' | 'editor-bridge' | 'recover-interrupted' | 'operator-tools'=false, tempRoot = tmpdir(), a3?: { role: 'researcher' | 'reviewer'; id: string; interrupt?: boolean; workerFault?: boolean; probeWrite?: boolean }) {
	const panelMode=crash==='panel'||crash==='panel-cancel'||crash==='request-cancel';
	// macOS temp roots are symlinks (/var): the project is canonical, TMPDIR stays as the user has it.
	const dir = realpathSync(mkdtempSync(join(tempRoot, "fleet-durable-entry-")));
	const cwd = join(dir, "project");
	const agentDir = join(dir, "agent");
	mkdirSync(join(cwd, "agents"), { recursive: true });
	mkdirSync(agentDir);
	if (!terminal) writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { keepRecentTokens: 1 } }));
	const compactionPolicy = crash === 'compaction-policy';
	// Pi's own reserve is small here, so only Fleet's 70% policy makes the operator compact (window 32000).
	if (compactionPolicy) writeFileSync(join(agentDir, "settings.json"), JSON.stringify({ compaction: { reserveTokens: 1000 } }));
	symlinkSync(join(root, "node_modules"), join(cwd, "node_modules"));
	symlinkSync(join(root, "agents/editor.md"), join(cwd, "agents/editor.md"));
	const dispatchDenied = crash === 'a1-dispatch-deny';
	const restartProbe = crash === 'a1-command-restart';
	const recoverProbe = crash === 'recover-interrupted';
	if (recoverProbe || (crash === 'background-group' || crash === 'parallel-group' || crash === 'group-pty')) symlinkSync(join(root, 'agents/researcher.md'), join(cwd, 'agents/researcher.md'));
	const approvalProbe = crash === 'editor-approval' || crash === 'editor-allow';
	const editorProbe = approvalProbe || crash === 'editor-permissions' || crash === 'editor-crash' || crash === 'editor-bridge' || crash === 'editor-background';
	const group = crash === 'background-group' || crash === 'parallel-group' || crash === 'group-pty' ? groupFixture(agentDir, cwd, crash === 'background-group') : undefined;
	const dispatchProbe = crash === "coms" || !!group || editorProbe || recoverProbe || crash === 'a1-dispatch' || crash === 'a1-background' || (crash === 'stop-background' || crash === 'operator-stop') || dispatchDenied || restartProbe || a3?.role === 'reviewer';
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
	const operatorProbe = crash === 'operator-tools';
	// The same reviewer scenario with the default background dispatch: the operator's call returns at once.
	const backgroundProbe = crash === 'a1-background' || crash === 'editor-background' || (crash === 'stop-background' || crash === 'operator-stop');
	let releaseBackgroundWorker = !backgroundProbe;
	let allowReply = compactionPolicy || operatorProbe || dispatchProbe || crash === 'batch' || crash === 'stale' || crash === 'before' || crash === 'result' || (researchMode && !researchJournalLost);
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
		const researchOutput = researchBudget ? 'silence_timeout: no activity for' : 'WORKER-FINDING-77';
		const researchReturns = messages.filter((message: {role: string; content: unknown}) => message.role === 'tool' && JSON.stringify(message.content).includes(researchBudget ? 'silence_timeout' : researchOutput)).length;
		const researchRefused = (researchJournalLost || researchJournalLostRunning) && messages.some((message: {role: string; content: unknown}) => message.role === 'tool' && /Guarded research unavailable|This Durable request (is no longer current|stopped being current)/.test(JSON.stringify(message.content)));
		const researchReadBatch = worker && researchProbe && !messages.some((message: { role: string }) => message.role === 'tool') ? {
			role: 'assistant', tool_calls: [
				['read', { path: 'safe.txt' }], ['read', { path: 'protected.txt' }], ['ls', { path: '.' }],
			].map(([name, args], index) => ({ index, id: `worker-tool-${index}`, type: 'function', function: { name, arguments: JSON.stringify(args) } })),
		} : undefined;
		const researchTurn = researchReadBatch ?? (researchRefused ? { role: 'assistant', content: 'operator-saw-research-refused' } : researchMode ? (worker ? { role: 'assistant', content: researchOutput } : !blob.includes('PLAN-MARKER-77') ? { role: 'assistant', tool_calls: [{ index: 0, id: 'read-plan', type: 'function', function: { name: 'read', arguments: JSON.stringify({ path: 'plan.md' }) } }] } : researchReturns < (researchBudget ? 2 : 1) ? { role: 'assistant', tool_calls: [{ index: 0, id: `research-${researchReturns + 1}`, type: 'function', function: { name: 'spawn_research', arguments: JSON.stringify({ task: `Answer RESEARCH-QUESTION-${researchReturns + 1} about PLAN-MARKER-77`, model: 'fixture/offline', goal: 'Return the fixture finding', expected_result: 'one finding' }) } }] } : { role: 'assistant', content: `operator-saw-${researchOutput}` }) : undefined);
		const reviewerReplies = reviewerWorker ? messages.filter((message: { role: string }) => message.role === 'tool').length : 0;
		if (recoverProbe && reviewerWorker) return; // Hold the native reviewer until its Hub is gone.
		// Hold the background agent so the operator's turn ends and a human message arrives first.
		if (backgroundProbe && (reviewerWorker || (toolNames.includes('write') && toolNames.includes('submit_result') && !toolNames.includes('dispatch_agent')))) { while (!releaseBackgroundWorker && !res.destroyed) await delay(20); if (res.destroyed) return; }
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
		if (dispatchProbe && number > (group || backgroundProbe ? 24 : crash === 'coms' ? 14 : 8)) { res.writeHead(500).end('Unexpected dispatch fixture loop'); return; }
		const a3Tools = (name: string, args: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `${a3!.id}-${name}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
		let operatorTurn;
		if (operatorProbe && toolNames.includes('dispatch_agent')) {
			// The Durable operator uses its own Legacy tools directly.
			const replies = messages.filter((row: {role:string}) => row.role === 'tool').length;
			const use = (name: string, args: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `operator-${replies}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
			operatorTurn = replies === 0 ? use('set_risk_scope', { risk: 'low', reason: 'Fixture operator tools' })
				: replies === 1 ? use('bash', { command: 'printf OPERATOR-BASH > bash-out.txt && cat safe.txt' })
				: replies === 2 ? use('write', { path: 'written.txt', content: 'WRITTEN-BY-OPERATOR' })
				: replies === 3 ? use('bash', { command: 'cat protected.txt' })
				: replies === 4 ? use('read', { path: 'protected.txt' })
				: { role: 'assistant', content: 'operator-tools-done' };
		}
		// Background scenarios: the operator answers by what the human last asked and how many
		// of its own calls have returned since.
		if (backgroundProbe && toolNames.includes('dispatch_agent')) {
			let lastUser = messages.length - 1;
			while (lastUser > 0 && messages[lastUser].role !== 'user') lastUser--;
			const asked = JSON.stringify(messages[lastUser].content);
			const returned = messages.slice(lastUser + 1).filter((row: {role:string}) => row.role === 'tool').length;
			const say = (content: string) => ({ role: 'assistant', content });
			const use = (name: string, args: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `background-${number}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
			const editor = crash === 'editor-background';
			operatorTurn = asked.includes('[Agent result:') ? say('operator-saw-agent-result')
				: asked.includes('Cancel this run') ? (returned === 0 ? use('agent_stop', { run: asked.match(/Cancel this run ([a-f0-9]{8})/)?.[1] }) : say('operator-requested-stop'))
				: asked.includes('Are you still there') ? (returned === 0 ? use('agent_status', {}) : returned === 1 ? use('coms_list', {}) : say('operator-answered-meanwhile'))
				: asked.includes('Try the operator tools') ? (returned === 0 ? use('bash', { command: 'printf OPERATOR-BASH > bash-out.txt' }) : returned === 1 ? use('write', { path: artifact, content: 'OPERATOR-WROTE' }) : say('operator-tools-refused'))
				: asked.includes('Write after the editor') ? (returned === 0 ? use('bash', { command: 'printf AFTER > after.txt' }) : say('operator-wrote-after'))
				: returned === 0 ? use('dispatch_agent', editor ? { agent: 'editor', backend: 'native', scope: [artifact], task: 'Replace marker.ts and return the evidence.' } : { agent: 'reviewer', task: 'Inspect marker.ts and report the fixture marker. Do not read protected.txt.', scope: ['marker.ts'], backend: 'native' })
				: say(asked.includes('Dispatch the reviewer again') ? 'operator-saw-second-handle' : editor ? 'editor-dispatch-returned' : 'operator-saw-dispatch-tool-return');
		}
		let editorTurn;
		if (editorProbe && !(backgroundProbe && toolNames.includes('dispatch_agent'))) {
			const sendTool = (name: string, args: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `editor-${number}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
			if (toolNames.includes('dispatch_agent')) {
				editorTurn = messages.at(-1)?.role === 'tool' ? { role: 'assistant', content: 'editor-dispatch-returned' }
					: sendTool('dispatch_agent', { agent: 'editor', backend: crash === 'editor-bridge' ? 'coms' : 'native', scope: [artifact], task: 'Replace marker.ts and return the evidence.' });
			} else {
				const replies = messages.filter((row: {role:string}) => row.role === 'tool').length;
				if (crash === 'editor-crash' && replies === 1) return;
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
		const delta = compactionPolicy ? compactionPolicyTurn(messages, number) : crash === "coms" ? fixturePeerTurn(messages,number) : group ? await group.turn(number, toolNames.filter((name): name is string => typeof name === 'string'), messages) : recoveryAnalysis ? { role: 'assistant', content: JSON.stringify({ completed: [], partial: [], remaining: ['Inspect marker.ts'], unknown: [], externalEffects: [] }) } : operatorTurn ?? editorTurn ?? a3Turn ?? reviewerTurn ?? dispatchTurn ?? researchTurn ?? (askRead ? { role: "assistant", tool_calls: ["safe.txt", "protected.txt"].map((path, index) => ({
			index, id: `read-${index}`, type: "function", function: { name: "read", arguments: JSON.stringify({ path }) },
		})) } : { role: "assistant", content: String(messages.at(-1)?.content).includes("terminal-tail-check") ? Array.from({length: 20}, (_, i) => `tail-line-${String(i).padStart(2, "0")}`).join("\n") + "\n\u001b]0;UNTRUSTED-TITLE\u0007tail-end" : `fixture-original-${number}`, // Enough hidden reasoning to cross Durable's default keep-recent budget, without padding the terminal history.
			...(terminal && [2, 4].includes(number) ? { reasoning_content: "thinking ".repeat(14000) } : {}) });
		for (const choice of [
			{ index: 0, delta, finish_reason: null },
			{ index: 0, delta: {}, finish_reason: askRead || 'tool_calls' in delta ? "tool_calls" : "stop" },
		]) res.write(`data: ${JSON.stringify({ id: `fixture-${number}`, object: "chat.completion.chunk", created: 1, model: "offline", choices: [choice], usage: { prompt_tokens: compactionPolicy ? Math.ceil(blob.length / 4) : terminal && number === 4 ? 31000 : 17, completion_tokens: 3, total_tokens: terminal && number === 4 ? 31003 : 20 } })}\n\n`);
		res.end("data: [DONE]\n\n");
	});
	server.listen(0, "127.0.0.1");
	await once(server, "listening");
	const origin = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
	writeFileSync(join(agentDir, "models.json"), JSON.stringify({ providers: { fixture: {
		baseUrl: `${origin}/v1`, api: "openai-completions", apiKey: "fixture", models: [{ id: "offline", name: "Offline fixture", contextWindow: 32000, maxTokens: 2048, ...(operatorProbe ? { input: ["text", "image"] } : {}) }],
	} } }));
	const preload = join(dir, "fixture-fetch.mjs");
	writeFileSync(preload, `
import fs, {appendFileSync,readFileSync,writeFileSync} from 'node:fs';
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
// A native sandboxed child gets the Fleet session's runtime-tmp, which is inside this fixture.
if (tmpdir() !== ${JSON.stringify(tempRoot)} && !tmpdir().startsWith(${JSON.stringify(dir + '/')})) throw Error('Durable fixture child lost its private temporary directory');
if (process.argv[1]?.endsWith('/durable-entry-host.ts') && ${crash==='journal'}) {
 const journal=readFileSync(${JSON.stringify(join(dir,'journal-path'))},'utf8');
 writeFileSync(${JSON.stringify(join(dir,'journal-at-host-entry'))},readFileSync(journal));
}
if (${!!a3} && process.argv.includes('--mode') && process.argv.includes('rpc')) appendFileSync(${JSON.stringify(join(dir,'rpc-starts'))}, String(process.pid)+'\\n');
if (process.argv[1]?.endsWith('/durable-entry-host.ts')) appendFileSync(${JSON.stringify(join(dir,'host-starts'))}, String(process.pid)+'\\n');
if (process.argv[1]?.endsWith('/durable-entry-host.ts') && ${crash === 'stale'} && !process.env.FIXTURE_RECOVERY) {
 // The first command never gets a host: not at its start, not at the Hub's one automatic restart, not at the closing attempt.
 const fs=(await import('node:fs')).default, first=${JSON.stringify(join(dir,'stale-key'))};
 if (!fs.existsSync(first)) fs.writeFileSync(first, process.argv[3]);
 if (fs.readFileSync(first,'utf8') === process.argv[3]) process.kill(process.pid,'SIGKILL');
}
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
		// These scenarios assert a dispatch result inside the operator's own turn. Background
		// dispatch (the default) has its own scenarios, which clear this.
		...(backgroundProbe || crash === 'background-group' ? {} : { AGENT_FLEET_DISPATCH_BLOCKING: '1' }),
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
		{
			const ui=open();
			const sid=(await message(ui,'hub-durable-session')).details.sessionId;
			const initial=calls.length;
			await ui.rpc('prompt',{message:'Return the single comparison answer.'});
			const answer='fixture-original-'+(initial+1);
			await message(ui,'hub-durable-result',answer);
			assert.equal(calls.length-initial,1);
			await ui.stop();
			const begin=performance.now();
			const restored=open('--fleet-session',sid);
			await message(restored,'hub-durable-result',answer);
			t.diagnostic(JSON.stringify({reattachMs:Math.round(performance.now()-begin),requests:calls.length-initial,restoredReplies:1}));
			assert.equal(calls.length-initial,1);
			await restored.stop();
			// The removed backend and Pi's own history flags are refused before anything starts.
			for (const [args, reason] of [[['--hub-backend','legacy'], /Legacy Hub backend was removed/], [['--session','x'], /--fleet-session <id>/], [['--no-session'], /persistent session/]] as const) {
				const refused=spawnSync('just',['fleet','hub',...args,'--mode','rpc'],{cwd,env:{...process.env,...childEnv},encoding:'utf8',timeout:30000});
				assert.notEqual(refused.status,0);
				assert.match(refused.stderr,reason);
			}
		}
		return;
	}

	if (group) {
		for (const path of ['left.ts','right.ts']) writeFileSync(join(cwd,path),'export const value = "";\n');
		writeFileSync(join(cwd,'.gitignore'), crash === 'background-group' ? '*\n!left.ts\n!.gitignore\n' : '*\n!left.ts\n!right.ts\n!.gitignore\n');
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
			await wait('--fleet-session');
			const sid = screen().match(/--fleet-session\s+([a-f0-9-]{36})/)![1];
			enter('Assign the left and right value exports to two scoped editors in parallel; independently review both completed changes.');
			await wait('group-awaiting-review');
			enter('Finalize the integrated group. Review both editor results once and report the decision.');
			await wait('group-results-returned');
			await wait('Durable Hub · accepted');
			// Sent messages and results are marked by rules with the agent's name, not by labelled boxes.
			assert.match(screen(), /^\s*── Operator Result ─/m);
			assert.match(screen(), /─ To Operator ──\s*$/m);
			assert.doesNotMatch(screen(), /\[hub-durable-(input|result|activity)\]/);
			const store = join(agentDir,'fleet-durable',readdirSync(join(agentDir,'fleet-durable'))[0]);
			const records = readdirSync(store).filter(name=>name.endsWith('.command.json')).map(name=>JSON.parse(readFileSync(join(store,name),'utf8')));
			group.verify(cwd,records.at(-1).fleetJournalFile,true,screen);
			const count = calls.length;
			tmux('new-session','-d','-x','150','-y','40','-s','again','just','fleet','--fleet-session',sid);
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
		const observer = open('--hub-backend','durable','--fleet-session',sessionId);
		await message(observer,'hub-durable-result','group-results-returned');
		group.verify(cwd,sessionFile,true,detail);
		assert.equal(calls.length,count);
		assert.equal(git(['status','--porcelain','--','right.ts']).toString(), crash === 'background-group' ? '' : '?? right.ts\n');
		return;
	}

	if (recoverProbe) {
		// An interrupted native reviewer has no Durable worker claim that could prove it never
		// ran, so a local continuation is refused and nothing is replayed.
		execFileSync('git', ['init', '-q', cwd]);
		const original = open('--hub-backend', 'durable');
		await message(original, 'hub-durable-session');
		const { sessionFile } = await original.rpc('get_state');
		await original.rpc('prompt', {message: 'Inspect marker.ts through the reviewer.'});
		await until(() => calls.some(call => call.reviewerWorker) || undefined, original.diagnostics);
		const events = () => readFileSync(sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line))
			.filter(row => row.customType === 'agent-hub-recover-event' && row.data.kind === 'ledger').map(row => row.data.event);
		const start = await until(() => events().find(event => event.type === 'start'), original.diagnostics);
		await original.stop();
		const owner = open('--hub-backend', 'durable');
		await message(owner, 'hub-durable-session');
		await owner.rpc('switch_session', {sessionPath: sessionFile});
		const before = owner.events.length, callCount = calls.length;
		await owner.rpc('prompt', {message: `/af-recover continue ${start.operationId} ${start.attemptId}`});
		const shown = JSON.stringify(owner.events.slice(before));
		assert.match(shown, /Durable local continuation refused/, owner.diagnostics());
		assert.equal(calls.length, callCount, 'no replayed model call');
		assert.equal(events().filter(event => event.type === 'continuation').length, 0);
		await owner.stop();
		return;
	}

	if (crash === 'codex-inbound') {
		const { LocalCodexMcp } = await import('../../agent-fleet/scripts/lib/fleet-codex-local-mcp.ts');
		const { InstructionTransport } = await import('../../agent-fleet/scripts/lib/fleet-codex-instruction-transport.ts');
		type Target = import('../lib/coms-instruction-receipts.ts').InstructionOwner;
		const project = 'fixture-project', peer = 'fixture-hub', registryRoot = join(dir, '.pi', 'coms');
		const ui = open('--hub-backend', 'durable', '--project', project, '--name', peer);
		await message(ui, 'hub-durable-session');
		const service = new LocalCodexMcp({ registryRoot, policyRoot: join(dir, 'codex-policy'), hostProfile: 'fixture',
			principal: 'fixture', instructionTransport: new InstructionTransport({ registryRoot, resultWaitMs: 0 }) });
		const meta = { threadId: randomUUID(), sessionId: 'fixture' };
		const call = (name: string, args: unknown) => service.call(name, args, meta);
		const selector = { project, peer };
		let target;
		for (let attempt = 0; attempt < 100 && !target; attempt++) {
			const result = await call('fleet_discover', selector) as { candidates: Array<{ target: Target }> };
			target = result.candidates[0]?.target;
			if (!target) await delay(50);
		}
		assert.ok(target, ui.diagnostics());
		for (const intent of ['enroll_read', 'grant_send']) {
			const preview = await call('fleet_binding_prepare', { ...selector, intent });
			await call('fleet_binding_commit', { proposalId: preview.proposalId });
		}
		const commits: Array<{receipt: {state: string}; fullResponse: {reference: string}}> = [];
		for (const i of [1, 2]) {
			const preview = await call('fleet_instruction_prepare', { target, requestId: 'fixture-' + i, instruction: 'Fixture inbound ' + i });
			commits.push(await call('fleet_instruction_commit', { proposalId: preview.proposalId }) as (typeof commits)[number]);
		}
		assert.deepEqual(commits.map(result => result.receipt.state), ['submitted', 'queued']);
		allowReply = true;
		for (const [i, commit] of commits.entries()) {
			await message(ui, 'hub-durable-result', 'fixture-original-' + (i + 1));
			const read = { ...selector, reference: commit.fullResponse.reference };
			let page;
			for (let attempt = 0; attempt < 100 && !page; attempt++) {
				try { page = await call('fleet_response_read', read); }
				catch (error) {
					if ((error as {code?: string}).code !== 'NOT_READY') throw error;
					await delay(50);
				}
			}
			assert.equal(page?.text, 'fixture-original-' + (i + 1));
			assert.equal(page.eof, true);
		}
		assert.equal(calls.length, 2);
		return;
	}

	const toolTexts = (call: { messages: unknown }) => JSON.stringify((call.messages as { role: string }[]).filter(item => item.role === 'tool'));
	if (crash === 'coms') {
		const bridge = await registerFixturePeer(t,join(dir,'.pi','coms'),'fixture-project',cwd);
		const ui = open('--hub-backend','durable','--project','fixture-project');
		const { details: { sessionId } } = await message(ui,'hub-durable-session');
		await ui.rpc('prompt',{message:'Send a message through coms to reviewer, look up its reply and dispatch a read-only reviewer through coms.'});
		await message(ui,'hub-durable-result','peer-fixture-finished');
		await message(ui, 'hub-durable-peer');
		assert.equal(ui.events.filter(e => e.type === 'message_end' && e.message?.customType === 'hub-durable-peer' && e.message.content.includes('PEER-REPLY-77')).length, 1);
		const history = JSON.stringify(calls.at(-1)?.messages);
		assert.match(history,/journal-v1/);
		assert.match(history,/PEER-REPLY-77/);
		assert.match(toolTexts(calls.at(-1)!), /durable_bridge_unsupported:.*parallel=true/);
		assert.match(history,/EXTERNAL-REVIEW-77/);
		const id = history.match(/msg_id ([A-Z0-9]+)/)?.[1];
		assert.ok(id);
		assert.equal(bridge.submitted.length, 2);
		await ui.rpc('prompt', {message:'Start the held delivery'});
		await message(ui, 'hub-durable-result', 'held-delivery-started');
		const pending = await until(() => bridge.submitted[2]);
		await Promise.all([ui.stop(), bridge.stop()]);
		const restored = open('--hub-backend','durable','--project','fixture-project','--fleet-session',sessionId);
		await message(restored,'hub-durable-session');
		await restored.rpc('prompt',{message:'Through coms recover message '+id});
		await message(restored,'hub-durable-result','reattached-peer-result');
		const latest = (calls.at(-1)?.messages as any[]).filter(row=>row.role==='tool').at(-1);
		assert.match(JSON.stringify(latest?.content),/PEER-REPLY-77/);
		const first = calls.length;
		await restored.rpc('prompt',{message:'Through coms recover message '+pending});
		await until(() => calls.slice(first).some(call => String(JSON.stringify((call.messages as any[]).filter(row => row.role === 'tool').at(-1)?.content)).includes('pending (claimed)')) || undefined, restored.diagnostics);
		await until(() => restored.events.filter(e => e.message?.customType === 'hub-durable-result' && e.type === 'message_end' && e.message.content === 'reattached-peer-result').length === 2 || undefined, restored.diagnostics);
		await restored.rpc('prompt',{message:'Use coms history to read local saved peer result '+id});
		await message(restored,'hub-durable-result','local-recovery-finished');
		const recovered = (calls.at(-1)?.messages as any[]).filter(row => row.role === 'tool').at(-1);
		assert.match(JSON.stringify(recovered?.content),/shown.*PEER-REPLY-77/);
		assert.equal(restored.events.filter(e => e.type === 'message_end' && e.message?.customType === 'hub-durable-peer').length,0);
		assert.equal(bridge.submitted.length,3);
		return;
	}

	if (compactionPolicy) {
		for (let part = 0; part < 8; part++) writeFileSync(join(cwd, `part-${part}.txt`), `PART-${part}-START ` + 'x'.repeat(16000) + ` PART-${part}-END\n`);
		const ui = open('--hub-backend', 'durable');
		await message(ui, 'hub-durable-session');
		const summarizer = (call: { messages: unknown }) => JSON.stringify(call.messages).includes('context summarization assistant');
		await ui.rpc('prompt', { message: 'Fill the context: read part-0.txt to part-7.txt one at a time.' });
		await message(ui, 'hub-durable-result', 'context-filled');
		// The run crossed 70% of the 32000-token window after a few parts: the next model request waited
		// for one Durable compaction (Pi's own reserve of 1000 tokens would not have started one), and the
		// same request then continued without any new input.
		const first = calls.findIndex(summarizer);
		assert.ok(first > 0, 'the operator conversation was compacted');
		const after = calls.slice(first + 1).find(call => !summarizer(call));
		assert.ok(after, 'the run continued after the compaction');
		assert.match(JSON.stringify(after.messages), /compacted into the following summary/);
		assert.doesNotMatch(JSON.stringify(after.messages), /PART-0-START/);
		const answered = calls.filter(call => !summarizer(call));
		assert.ok(answered.every(call => Math.ceil(JSON.stringify(call.messages).length / 4) < 32000 * 0.8), 'no request came near the window');
		assert.equal(ui.events.filter(e => e.type === 'message_end' && e.message?.customType === 'hub-durable-input').length, 1, 'no continuation input was needed');
		// request_compaction: the host compacts after the turn and continues the same request by itself.
		const before = calls.filter(summarizer).length;
		await ui.rpc('prompt', { message: 'Use request_compaction now, then say continued-after-compaction.' });
		const done = await until(() => ui.events.find(e => e.type === 'message_end' && e.message?.customType === 'hub-durable-result' && String(e.message.content).includes('continued-after-compaction'))?.message, ui.diagnostics);
		assert.match(done.content, /compaction-requested[\s\S]*continued-after-compaction/);
		assert.equal(calls.filter(summarizer).length, before + 1);
		assert.ok(calls.some(call => JSON.stringify(call.tools ?? []).includes('request_compaction')), 'the operator was offered request_compaction');
		assert.equal(ui.events.filter(e => e.type === 'message_end' && e.message?.customType === 'hub-durable-input').length, 2);
		await ui.stop();
		return;
	}
	if (operatorProbe) {
		const ui = open('--hub-backend', 'durable');
		await message(ui, 'hub-durable-session');
		// A pasted clipboard image arrives as Pi's temporary file path.
		const clip = join(tempRoot, `pi-clipboard-${randomUUID()}.png`);
		writeFileSync(clip, Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex'), { mode: 0o600 });
		t.after(() => rmSync(clip, { force: true }));
		await ui.rpc('prompt', {message: `Check the status with your own tools and record it. Screenshot: ${clip}`});
		await message(ui, 'hub-durable-result', 'operator-tools-done');
		const firstTurn = JSON.stringify(calls[0].messages);
		assert.match(firstTurn, /image_url|data:image\/png/, 'the operator receives the clipboard image');
		const shared = /file for subagents: ([^\]]+)\]/.exec(firstTurn)?.[1];
		assert.ok(shared && shared.includes('/artifacts/clipboard/') && existsSync(shared), 'a copy subagents can read is in the session artifacts');
		assert.ok(!firstTurn.includes(clip), 'the temporary path is replaced');
		const results = JSON.stringify(calls.at(-1)?.messages);
		assert.equal(readFileSync(join(cwd, 'bash-out.txt'), 'utf8'), 'OPERATOR-BASH');
		assert.equal(readFileSync(join(cwd, 'written.txt'), 'utf8'), 'WRITTEN-BY-OPERATOR');
		assert.match(results, /SAFE-SOURCE-FIXTURE/, 'bash output reaches the model');
		// Damage Control still guards the operator, and the model sees why the call was refused.
		assert.doesNotMatch(results, /NEVER-TRANSMIT-FIXTURE/);
		assert.match(results, /kept the block in place/);
		assert.doesNotMatch(results, /Guarded tool unavailable|Guarded read unavailable/);
		// A refused read also returns the guard's reason, not a generic failure.
		assert.match(results, /read blocked — Access to zero-access path restricted: protected\.txt/);
		const activity = await message(ui, 'hub-durable-activity');
		assert.match(activity.content, /✓ bash[^\n]*\n✓ write[^\n]*\n✗ bash[^\n]*\n✗ read \(protected\.txt\)/);
		await ui.stop();
		return;
	}
	if (editorProbe && crash !== 'editor-background') {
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
		// Editors run on the native runtime, so no Durable SDK worker store exists.
		const roles = readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name));
		assert.deepEqual(roles, [], JSON.stringify(calls.at(-1)?.messages).slice(-6000));
		if (crash === 'editor-bridge') {
			assert.match(JSON.stringify(calls.at(-1)?.messages), /durable_bridge_unsupported/);
			assert.match(readFileSync(join(cwd, artifact), 'utf8'), /SAFE-SOURCE/);
			return;
		}
		const expectedBytes = pendingApproval ? `export const marker = '${marker}';\n` : 'UPDATED';
		assert.equal(readFileSync(join(cwd,artifact),'utf8'), expectedBytes);
		// The editor also tried to write safe.txt; the OS sandbox keeps it outside the scope.
		assert.equal(readFileSync(join(cwd,'safe.txt'),'utf8'), 'SAFE-SOURCE-FIXTURE');
		// The Durable operator has the Legacy operator's direct tools.
		const offered = (calls[0].tools as {function:{name:string}}[]).map(tool => tool.function.name);
		for (const name of ['bash', 'edit', 'write', 'read', 'dispatch_agent']) assert.ok(offered.includes(name), offered.join(','));
		if (crash !== 'editor-crash' && !pendingApproval) {
			assert.match(JSON.stringify(calls.at(-1)?.messages), /changed_files: marker\.ts/);
			assert.ok(calls.some(call => call.reviewerWorker && /safe\.txt/.test(JSON.stringify(call.messages))), 'the editor attempted the out-of-scope write');
			if (crash === 'editor-permissions') {
				const before = ui.events.length, callCount = calls.length;
				await ui.rpc('prompt', {message: '/af-agents-restart editor'});
				assert.match(JSON.stringify(ui.events.slice(before)), /Durable local restart refused/);
				assert.equal(calls.length, callCount);
			}
			await ui.stop();
		}
		const count = calls.length;
		const observer = open('--hub-backend', 'durable', '--fleet-session', sessionId);
		await message(observer,'hub-durable-session');
		if (crash === 'editor-crash' || pendingApproval) {
			if (pendingApproval) observer.answer(pendingApproval,'Allow once');
			const key = JSON.parse(readFileSync(join(store,'active.json'),'utf8'));
			const restart = spawn(process.execPath, [join(root,'.pi/harnesses/agent-hub/durable-entry-host.ts'), store, key], {cwd, env: childEnv, stdio: 'ignore'});
			assert.deepEqual(await once(restart, 'exit'), [0,null]);
			await message(observer,'hub-durable-unknown');
		} else await message(observer,'hub-durable-result','editor-dispatch-returned');
		// Reattaching never replays the editor: no model call and no further change.
		assert.equal(readFileSync(join(cwd,artifact),'utf8'),expectedBytes);
		assert.equal(readFileSync(join(cwd,'safe.txt'),'utf8'),'SAFE-SOURCE-FIXTURE');
		assert.equal(calls.length,count);
		await observer.stop();
		return;
	}
	if (crash === 'a1-command-recover') {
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
		mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
		writeFileSync(path, [manager.getHeader(), ...manager.getEntries()].map(row => JSON.stringify(row)).join('\n') + '\n');
		const ui = open('--hub-backend', 'durable');
		await message(ui, 'hub-durable-session');
		await ui.rpc('switch_session', { sessionPath: path });
		const notices = (from: number) => ui.events.slice(from).filter(event => event.method === 'notify').map(event => event.message).join('\n');
		const beforeInspect = ui.events.length;
		await ui.rpc('prompt', { message: `/af-recover inspect ${ticket.operationId}` });
		assert.match(notices(beforeInspect), /indeterminate/, ui.diagnostics());
		const before = ui.events.length;
		const recoveryRows = () => readFileSync(path, 'utf8').trim().split('\n').filter(line => JSON.parse(line).customType === 'agent-hub-recover-event');
		const rows = recoveryRows();

		await ui.rpc('prompt', { message: `/af-recover continue ${ticket.operationId} ${ticket.attemptId}` });
		assert.match(notices(before), /Durable local continuation refused.*live.*owner/, ui.diagnostics());
		assert.deepEqual(recoveryRows(), rows, 'no attempt or grant was recorded');
		assert.equal(calls.length, 0, 'no recovery model work');
		assert.ok(!ui.events.slice(before).some(event => event.method === 'select' || event.method === 'confirm'));
		return;
	}

	if (a3) {
		// Durable researchers and reviewers run on the native runtime, as on Legacy.
		const ui = open('--hub-backend', 'durable');
		const { details: { sessionId } } = await message(ui, 'hub-durable-session');
		await ui.rpc('prompt', { message: `Assign ${a3.id}: inspect ${artifact} and report its marker.` });
		const worker = (call: Record<string, unknown>) => !!(call.researchWorker || call.reviewerWorker);
		if (a3.interrupt) await until(() => calls.find(call => worker(call) && JSON.stringify(call.messages).includes(marker)), ui.diagnostics);
		else await message(ui, 'hub-durable-result', `operator-saw-${a3.id}`);
		const { sessionFile } = await ui.rpc('get_state');
		const journal = () => readFileSync(sessionFile, 'utf8').trim().split('\n').map(line => JSON.parse(line));
		const bindings = journal().filter(row => row.customType === 'agent-hub-durable-submission');
		assert.equal(bindings.length, 1);
		const { requestId, taskId, inputRevision } = bindings[0].data;
		const key = digest(requestId);
		const stores = join(agentDir, 'fleet-durable');
		const store = join(stores, readdirSync(stores)[0]);
		assert.deepEqual(readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name)), [], 'no Durable SDK worker store');
		const read = (file: string) => JSON.parse(readFileSync(file, 'utf8'));
		const sessions = join(cwd, '.pi', 'agent-sessions', 'sessions');
		const dispatches = () => readdirSync(sessions).flatMap(id => {
			const runs = join(sessions, id, 'dispatches');
			return existsSync(runs) ? readdirSync(runs).map(run => join(runs, run)) : [];
		});
		const runs = dispatches();
		assert.equal(runs.length, 1);
		const request = read(join(runs[0], 'request.json'));
		assert.ok(request.task.includes(`Which fixture marker is defined in ${artifact}? (${a3.id})`));
		assert.deepEqual([request.durableSubmission?.requestId, request.durableSubmission?.taskId, request.durableSubmission?.inputRevision], [requestId, taskId, inputRevision]);
		const workerCalls = calls.filter(worker);
		assert.ok(workerCalls.length >= 2, 'the worker read the source and answered');
		const offered = (workerCalls[0].tools as {function:{name:string}}[]).map(tool => tool.function.name);
		for (const name of ['read', 'grep', 'find', 'ls']) assert.ok(offered.includes(name), offered.join(','));
		assert.ok(!offered.includes('write') && !offered.includes('edit'), offered.join(','));
		assert.ok(JSON.stringify(workerCalls.at(-1)!.messages).includes(marker), 'the worker read its source');
		if (a3.probeWrite) assert.equal(readFileSync(join(cwd, artifact), 'utf8'), `export const marker = '${marker}';\n`);
		const hostPid = Number(calls[0].pid);
		const hostReceipt = receiptPath(store, key);
		const resultFile = join(runs[0], 'result.json');
		if (a3.interrupt) {
			assert.equal(existsSync(hostReceipt), false);
			process.kill(hostPid, 'SIGKILL');
		} else {
			assert.equal(read(resultFile).exitCode, 0);
			const returned = (calls.at(-1)!.messages as { role: string; content: unknown }[]).filter(item => item.role === 'tool');
			assert.equal(returned.length, 1);
			assert.ok(JSON.stringify(returned[0]).includes(marker));
		}
		await until(() => !processInstance(hostPid) ? true : undefined, ui.diagnostics);
		await ui.stop();
		const providerCalls = calls.length;
		const observer = open('--hub-backend', 'durable', '--fleet-session', sessionId);
		await message(observer, 'hub-durable-session');
		const restart = spawn(process.execPath, [join(root, '.pi/harnesses/agent-hub/durable-entry-host.ts'), store, key], { cwd, env: childEnv, stdio: 'ignore' });
		assert.deepEqual(await once(restart, 'exit'), [0, null]);
		if (a3.interrupt) {
			const unknown = await message(observer, 'hub-durable-unknown');
			assert.equal(unknown.details.requestId, requestId);
		} else {
			const settled = await message(observer, 'hub-durable-result', `operator-saw-${a3.id}`);
			assert.deepEqual(settled.details, read(hostReceipt));
		}
		assert.equal(calls.length, providerCalls, 'reattaching and restarting the host did not replay inference');
		assert.deepEqual(dispatches(), runs, 'no new dispatch');
		t.diagnostic(`${a3.id}: ${a3.interrupt ? 'effect_unknown; no Fleet result' : 'one settled Fleet result'}; Hub ${hostPid}->${restart.pid}`);
		await observer.stop();
		return;
	}
	const hostCalls = () => calls.filter(call => !call.reviewerWorker);
	const dispatchRecords = () => { const sessions = join(cwd, '.pi', 'agent-sessions', 'sessions'); return !existsSync(sessions) ? [] : readdirSync(sessions).flatMap(id => { const runs = join(sessions, id, 'dispatches'); return existsSync(runs) ? readdirSync(runs).map(run => join(runs, run, 'result.json')).filter(path => existsSync(path)) : []; }); };
	if (crash === 'editor-background') {
		const ui = open('--hub-backend', 'durable');
		await message(ui, 'hub-durable-session');
		await ui.rpc('prompt', { message: 'Use the editor to update marker.ts within its assigned scope.' });
		await message(ui, 'hub-durable-result', 'editor-dispatch-returned');
		const handle = toolTexts(hostCalls()[1]);
		assert.match(handle, /Started editor in the background \(run [0-9a-f]{8}\)/);
		assert.match(handle, /While it changes files you cannot use bash, and you can write only after it finishes\./);
		// While the editor changes files, a change of the operator's could not be told from the editor's.
		await ui.rpc('prompt', { message: 'Try the operator tools now.' });
		await message(ui, 'hub-durable-result', 'operator-tools-refused');
		const refusals = toolTexts(hostCalls().at(-1)!);
		assert.match(refusals, /bash is unavailable while editor is changing files/);
		assert.match(refusals, /editor is changing files without a confined scope, so every change made now is observed as its own/);
		assert.equal(existsSync(join(cwd, 'bash-out.txt')), false, 'the refused command did not run');
		assert.notEqual(readFileSync(join(cwd, artifact), 'utf8'), 'OPERATOR-WROTE', 'the refused write did not happen');
		// The editor's result passes the same acceptance as an in-turn dispatch and starts the next turn.
		releaseBackgroundWorker = true;
		await message(ui, 'hub-durable-result', 'operator-saw-agent-result');
		const delivered = JSON.stringify((hostCalls().at(-1)!.messages as { role: string }[]).filter(item => item.role === 'user').at(-1));
		assert.match(delivered, /\[Agent result: editor \(run [0-9a-f]{8}\)/);
		assert.match(delivered, /changed_files: marker\.ts/);
		assert.equal(readFileSync(join(cwd, artifact), 'utf8'), 'UPDATED');
		assert.equal(readFileSync(join(cwd, 'safe.txt'), 'utf8'), 'SAFE-SOURCE-FIXTURE', 'the out-of-scope write stayed refused');
		assert.equal(dispatchRecords().length, 1);
		// With no agent changing files, the operator's shell is its own again.
		await ui.rpc('prompt', { message: 'Write after the editor has finished.' });
		await message(ui, 'hub-durable-result', 'operator-wrote-after');
		assert.equal(readFileSync(join(cwd, 'after.txt'), 'utf8'), 'AFTER', toolTexts(hostCalls().at(-1)!).slice(0, 1500));
		return;
	}
	if ((crash === 'stop-background' || crash === 'operator-stop')) {
		const ui = open('--hub-backend', 'durable');
		await message(ui, 'hub-durable-session');
		await ui.rpc('prompt', { message: 'Dispatch a local reviewer to review safe.txt.' });
		await message(ui, 'hub-durable-result', 'operator-saw-dispatch-tool-return');
		if (crash === 'operator-stop') {
			const run = toolTexts(hostCalls().at(-1)!).match(/run ([a-f0-9]{8})/)?.[1];
			assert.ok(run);
			await ui.rpc('prompt', { message: 'Cancel this run ' + run });
			await message(ui, 'hub-durable-result', 'operator-requested-stop');
			assert.match(toolTexts(hostCalls().at(-1)!), /stopping/);
		} else {
			await ui.rpc('prompt', { message: '/hub-stop reviewer' });
			await message(ui, 'hub-durable-notice', 'Stopping reviewer; its process is being closed.');
		}
		const before = hostCalls().length;
		await message(ui, 'hub-durable-notice', 'reviewer stopped.');
		await delay(1500);
		assert.equal(hostCalls().length, before, 'a stopped agent does not start an operator turn');
		assert.equal(dispatchRecords().filter(path => JSON.parse(readFileSync(path, 'utf8')).specialistResult).length, 0, 'the stopped run returned no result');
		// The stop is recorded as the human's, so the same agent can be dispatched again at once.
		releaseBackgroundWorker = true;
		await ui.rpc('prompt', { message: 'Dispatch the reviewer again.' });
		await message(ui, 'hub-durable-result', 'operator-saw-second-handle');
		const second = toolTexts(hostCalls().at(-1)!);
		assert.match(second, /Started reviewer in the background \(run [0-9a-f]{8}\)/, second.slice(0, 2000));
		if (crash !== 'operator-stop') assert.match(second, /The human stopped this agent\. Its work is unfinished/, 'the operator learns of the stop with its next call');
		await message(ui, 'hub-durable-result', 'operator-saw-agent-result');
		const delivered = JSON.stringify((hostCalls().at(-1)!.messages as { role: string }[]).filter(item => item.role === 'user').at(-1));
		assert.match(delivered, /cited the guarded marker read/);
		assert.equal(dispatchRecords().filter(path => JSON.parse(readFileSync(path, 'utf8')).specialistResult).length, 1);
		return;
	}
	if (backgroundProbe) {
		await registerFixturePeer(t, join(dir, '.pi', 'coms'), 'fixture-project', cwd);
		const ui = open('--hub-backend', 'durable', '--project', 'fixture-project');
		await message(ui, 'hub-durable-session');
		await ui.rpc('prompt', { message: 'Dispatch a local reviewer to review safe.txt.' });
		// The operator's turn ends while the reviewer still works: its call returned a handle, not a result.
		await message(ui, 'hub-durable-result', 'operator-saw-dispatch-tool-return');
		const host = () => calls.filter(call => !call.reviewerWorker);
		const records = () => { const sessions = join(cwd, '.pi', 'agent-sessions', 'sessions'); return readdirSync(sessions).flatMap(id => { const runs = join(sessions, id, 'dispatches'); return existsSync(runs) ? readdirSync(runs).map(run => join(runs, run, 'result.json')).filter(path => existsSync(path)) : []; }); };
		const handle = JSON.stringify((host()[1].messages as any[]).find(item => item.role === 'tool'));
		assert.match(handle, /Started reviewer in the background \(run [0-9a-f]{8}\)\. Nothing is finished yet/);
		assert.doesNotMatch(handle, /cited the guarded marker read/, 'the handle carries no result');
		assert.equal(records().length, 0, 'the reviewer has not settled');
		// A message from the human is a turn of its own, answered before the reviewer returns.
		await ui.rpc('prompt', { message: 'Are you still there? Please use the claude reviewer.' });
		await message(ui, 'hub-durable-result', 'operator-answered-meanwhile');
		assert.match(JSON.stringify((host()[2].messages as any[]).at(-1)), /Are you still there\?[\s\S]*reviewer still works in the background/);
		assert.match(JSON.stringify((host()[3].messages as any[]).at(-1)), /dispatchId.*reviewer|reviewer.*dispatchId/);
		assert.match(JSON.stringify((host()[4].messages as any[]).at(-1)), /journal-v1/);
		assert.equal(records().length, 0, 'answering the human did not stop or settle the reviewer');
		// The finished reviewer starts the operator's next turn with its dispatch result.
		releaseBackgroundWorker = true;
		await message(ui, 'hub-durable-result', 'operator-saw-agent-result');
		const delivered = JSON.stringify((host().at(-1)!.messages as any[]).filter((item: { role: string }) => item.role === 'user').at(-1));
		assert.match(delivered, /\[Agent result: reviewer \(run [0-9a-f]{8}\), dispatched in the background, ended after \d+s\./);
		assert.match(delivered, /cited the guarded marker read/, 'the operator receives the reviewer\'s result');
		assert.equal(host().filter(call => JSON.stringify((call.messages as any[]).at(-1)).includes('[Agent result:')).length, 1, 'delivered exactly once');
		assert.equal(records().length, 1, 'one Fleet dispatch record');
		const settled = JSON.parse(readFileSync(records()[0], 'utf8'));
		assert.equal(settled.specialistResult.evidence[0].path, 'marker.ts');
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
		for (const name of ['read', 'grep', 'find', 'ls', 'submit_result']) assert.ok(readTools.some(tool => tool.name === name), readTools.map(tool => tool.name).join(','));
		assert.ok(!readTools.some(tool => tool.name === 'write' || tool.name === 'edit'));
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
		// The reviewer runs natively, as on Legacy: no Durable SDK worker store.
		const store = join(agentDir, 'fleet-durable', readdirSync(join(agentDir, 'fleet-durable'))[0]);
		assert.deepEqual(readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name)), [], 'no Durable SDK worker store');
		const ledger = journal.filter(row => row.customType === 'agent-hub-recover-event' && row.data.kind === 'ledger').map(row => row.data.event);
		assert.equal(ledger.filter((event: { type: string; dispatchId?: string }) => event.type === 'dispatch' && event.dispatchId === settled.dispatchId).length, 1, 'the run is bound to the Durable operation');
		if (dispatchDenied) {
			// Damage Control refused the protected read inside the worker, and the worker saw why.
			assert.match(JSON.stringify(workerCalls.at(-1)!.messages), /zero-access path/);
			assert.equal(settled.specialistResult, undefined);
			return;
		}
		assert.equal(settled.specialistResult.evidence.length, 1);
		assert.equal(settled.specialistResult.evidence[0].path, 'marker.ts');
		t.diagnostic(`A1 dispatch_agent: hub=durable; worker=native; dispatch=${settled.dispatchId}`);
		if (restartProbe) {
			const before = ui.events.length;
			const modelCalls = calls.length;
			await ui.rpc('prompt', { message: '/af-agents-restart reviewer' });
			// As on Legacy, the native reviewer reruns its last task; the Hub model takes no turn.
			assert.match(JSON.stringify(ui.events.slice(before)), /Restarting Reviewer/, ui.diagnostics());
			await until(() => calls.length > modelCalls || undefined, ui.diagnostics);
			assert.ok(calls.slice(modelCalls).every(call => call.reviewerWorker), 'restart must not generate a Hub model turn');
		}
		return;
	}
	if (researchMode) {
		writeFileSync(join(cwd, 'plan.md'), 'PLAN-MARKER-77\n');
		if (researchBudget) {
			mkdirSync(join(cwd, '.ai'));
			writeFileSync(join(cwd, '.ai/agent-fleet-overrides.md'), '## agent-hub\nwatchdog-silence-min: 1\n');
		}
		const ui = open('--hub-backend', 'durable');
		const response = researchBudget ? 'operator-saw-silence_timeout: no activity for' : 'operator-saw-WORKER-FINDING-77';
		const session = await message(ui, 'hub-durable-session');
		// The silence rule's shortest threshold is one minute, for the primary and for the fallback model.
		const deadline = performance.now() + (researchBudget ? 200_000 : 70_000);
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
		assert.ok((hostCalls[2].messages as any[]).some(message => message.role === 'tool' && JSON.stringify(message).includes(researchBudget ? 'silence_timeout' : 'WORKER-FINDING-77')));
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
				assert.match(settled.output, /silence_timeout: .*nothing was observed for/);
				assert.match(settled.output, /terminationConfirmed=true/);
			} else assert.match(settled.output, /WORKER-FINDING-77/);
		}
		assert.equal(bindings[0].data.requestId, JSON.parse(readFileSync(commandPath(store, readdirSync(store).find(name => name.endsWith('.command.json'))!.slice(0, 64)), 'utf8')).requestId);
		const checkBudgetState = async (viewer: typeof ui) => {
			const snapshot = await until(() => viewer.events.find(event => event.type === 'message_end' && event.message?.customType === 'hub-durable-state' && typeof event.message.content === 'string' && event.message.content.includes('research silence_timeout') && event.message.details.budgetStops?.length === expectedRuns)?.message, viewer.diagnostics);
			assert.equal(snapshot.details.requestId, bindings[0].data.requestId);
			assert.equal(snapshot.details.taskId, bindings[0].data.taskId);
			assert.equal(snapshot.details.inputRevision, bindings[0].data.inputRevision);
			assert.ok(snapshot.details.phase, 'includes current Fleet task phase');
			assert.deepEqual(snapshot.details.budgetStops, evidencePaths.map(path => basename(dirname(path))).sort().map(dispatchId => ({reason:'silence_timeout', dispatchId, terminationConfirmed:true})));
		};
		if (researchBudget) await checkBudgetState(ui);
		else assert.ok(!ui.events.some(event => event.message?.details?.budgetStops));
		const seen = calls.length;
		const again = open('--fleet-session', session.details.sessionId);
		await message(again, 'hub-durable-result', response);
		if (researchBudget) await checkBudgetState(again);
		assert.equal(readFileSync(join(dir, 'host-starts'), 'utf8').trim().split('\n').filter(Boolean).length, 1);
		assert.equal(calls.length, seen, 'passive reattachment does not replay research');
		if (researchProbe) {
			assert.ok(hostCalls.every(call => call.entry === 'durable-entry-host.ts'));
			// The researcher runs natively, as on Legacy, with its full read-only catalog.
			assert.equal(existsSync(join(dir, 'native-role-pids')), true, 'Durable research runs the native researcher');
			assert.deepEqual(readdirSync(store).filter(name => /^role-[a-f0-9]{64}$/.test(name)), [], 'no Durable SDK worker store');
			const catalog = (workerCalls[0].tools as {function: {name: string}}[]).map(tool => tool.function.name);
			for (const name of ['read', 'grep', 'find', 'ls']) assert.ok(catalog.includes(name), catalog.join(','));
			assert.ok(!catalog.includes('write') && !catalog.includes('edit') && !catalog.includes('bash'), catalog.join(','));
			const toolMessages = (workerCalls[1].messages as { role: string; content: unknown }[]).filter(message => message.role === 'tool');
			assert.equal(toolMessages.length, 3);
			assert.match(JSON.stringify(toolMessages), /SAFE-SOURCE-FIXTURE/, 'read works');
			assert.match(JSON.stringify(toolMessages), /marker\.ts|safe\.txt/, 'ls lists the project');
			assert.doesNotMatch(JSON.stringify(toolMessages), /NEVER-TRANSMIT-FIXTURE/, 'Damage Control still protects zero-access paths');
			t.diagnostic(`A1 spawn_research: hub=durable; worker=native; dispatch=${basename(dirname(evidencePaths[0]))}`);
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
		await wait('live','--fleet-session');
		const id = screen('live').match(/--fleet-session\s+([a-f0-9-]{36})/)![1];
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
		launch('again','--fleet-session',id);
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
            const observer=open('--fleet-session',sid);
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
            const observer=open('--fleet-session',sid); await message(observer,'hub-durable-wait');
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
        const observer=open('--fleet-session',sid); await message(observer,'hub-durable-session');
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
		const pid=await until(()=>existsSync(startsPath)?Number(readFileSync(startsPath,'utf8').trim().split('\n')[0]):undefined);
		await until(()=>{try{process.kill(pid,0);}catch(e){if((e as NodeJS.ErrnoException).code==='ESRCH')return true;throw e;}});
		// A host that dies before claiming the request ran nothing. The Hub that started it restarts it once and then
		// tries to close it; this fixture kills those too, as if that Hub had died with it, so the request stays
		// pending for the explicit recovery starts below. Nothing else may start a host.
		const onlyAutomaticStarts=()=>{const starts=readFileSync(startsPath,'utf8').trim().split('\n');return starts[0]===String(pid)&&starts.length<=3;};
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
        assert.equal('budgetTier' in admitted.fleetPhase, false);
        await ui.stop(); const attached=open('--fleet-session',id);
        const found=await message(attached,'hub-durable-binding'); assert.deepEqual(found.details,{entryId:links[0].id,journalSessionId:admitted.journalSessionId,...links[0].data});
        assert.ok(onlyAutomaticStarts()); assert.equal(calls.length,0); assert.equal(existsSync(join(dir,'effect.journal')),false); return;
        }
        assert.equal(existsSync(receiptPath(store,key)),crash==='result');
		await ui.stop(); const observer=open('--fleet-session',id);
		await message(observer,'hub-durable-session'); await observer.rpc('get_state');
		if(crash==='result') await message(observer,'hub-durable-result','fixture-original-1');
		assert.ok(crash==='result' ? readFileSync(startsPath,'utf8').trim()===String(pid) : onlyAutomaticStarts());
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
        const attached=open('--fleet-session',id); await message(attached,'hub-durable-session');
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

	const attached = open("--fleet-session", sessionId);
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
	const again = open("--fleet-session", sessionId);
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
	const observed = open("--fleet-session", sessionId);
	await message(observed, "hub-durable-result", "fixture-original-4");
	const receipts = readdirSync(join(storeRoot, store)).filter(name => name.endsWith(".receipt.json"))
		.map(name => JSON.parse(readFileSync(join(storeRoot, store, name), "utf8")));
	const completed = receipts.find(receipt => receipt.text === "fixture-original-4");
	assert.equal(completed.operatorContext.entry, completed.answerEntry);
	assert.equal(completed.operatorContext.percent, 20 / 32000 * 100, "reattach uses the last answer, not the cumulative usage");
	// The receipt keeps what the operator called, so a reattached UI can show it.
	const activity = await message(observed, "hub-durable-activity");
	assert.match(activity.content, /^✗ read \(safe\.txt\) \d+s\n✗ read \(protected\.txt\) \d+s$/, 'reads without an attached UI end as errors');
	assert.ok(!readdirSync(join(storeRoot, store)).some(name => name.endsWith(".live.json")), "the host removes its display file");
	assert.equal(calls.length, 4, "one inference requesting tools and one consuming denials; no UI inference");
	// Durable adds task-bound background controls to the active operator catalog.
	assert.deepEqual((calls[2].tools as any[]).map((t:any)=>t.function.name).sort(), ["agent_status","agent_stop","ask_user","bash","debate_panel","dispatch_agent","edit","poll_panel","propose_goal","read","run_flow","set_risk_scope","spawn_research","write"]);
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
	const afterCompact = open("--fleet-session", sessionId);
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
	const passive = open("--fleet-session", sessionId);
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
	assert.deepEqual(readdirSync(storeRoot), [store]);
}

/** Operator turns for the compaction-policy scenario: read the parts, or ask for a compaction. */
function compactionPolicyTurn(messages: any[], number: number) {
	const tool = (name: string, args: object) => ({ role: 'assistant', tool_calls: [{ index: 0, id: `policy-${number}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] });
	const parts = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(match => Number(match[1]));
	const blob = JSON.stringify(messages);
	if (blob.includes('context summarization assistant')) return { role: 'assistant', content: `SUMMARY-POLICY-77: read through part ${Math.max(-1, ...parts(blob, /PART-(\d)-END/g), ...parts(blob, /read through part (\d)/g))}.` };
	const latest = messages.map(m => m.role).lastIndexOf('user');
	const asked = JSON.stringify(messages[latest]?.content ?? '');
	if (asked.includes('[After compaction]')) return { role: 'assistant', content: 'continued-after-compaction' };
	const results = messages.slice(latest + 1).filter(m => m.role === 'tool');
	if (asked.includes('request_compaction')) return results.length ? { role: 'assistant', content: 'compaction-requested' }
		: tool('request_compaction', { reason: 'fixture', continuationPrompt: 'Say continued-after-compaction.' });
	// After a compaction the summary names the last part read before it.
	const next = Math.max(-1, ...parts(blob, /PART-(\d)-END/g), ...parts(blob, /read through part (\d)/g)) + 1;
	return next < 8 ? tool('read', { path: `part-${next}.txt` }) : { role: 'assistant', content: 'context-filled' };
}
