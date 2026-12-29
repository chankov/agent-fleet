import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { TestContext } from 'node:test';
import { createServer } from 'node:net';
import { deliveryJournal } from '../lib/coms-delivery.ts';
import {
	isPromptEnvelope,
	makeConnHandler,
	sendEnvelope,
	writeAck,
	writeNack,
} from '../../agent-fleet/scripts/lib/coms-envelope.ts';
import { respondToClaudePrompt } from '../../agent-fleet/scripts/coms-claude-bridge.ts';

export async function serveFixturePeer(root: string, project: string, cwd: string) {
	const endpoint = join(root, 'external.sock');
	const registry = join(root, 'projects', project, 'agents');
	mkdirSync(registry, { recursive: true });
	const peer = {
		name: 'reviewer',
		read_only: true,
		model: 'fixture/offline',
		delivery_version: 1,
		version: 1,
		session_id: 'fixture-epoch',
		pid: process.pid,
		endpoint,
		started_at: new Date().toISOString(),
		cwd,
		purpose: 'local transport fixture',
		explicit: false,
		color: '#123456',
	};
	const journal = deliveryJournal(root, project);
	const server = createServer(
		makeConnHandler((env, socket) => {
			if (env.type === 'ping') {
				socket.end(
					JSON.stringify({
						type: 'pong',
						msg_id: env.msg_id,
						agent_card: { ...peer, status: 'idle', context_used_pct: null, queue_depth: 0 },
					}) + '\n'
				);
			} else if (isPromptEnvelope(env)) {
				if (journal.admission(peer, env) !== 'prepared') {
					writeNack(socket, env.msg_id, 'unprepared');
					return;
				}
				writeAck(socket, env.msg_id);
				void respondToClaudePrompt(
					env,
					peer,
					async () => {
						process.send?.({ submitted: env.msg_id });
						if (env.prompt === 'hold until interrupted') return new Promise<string>(() => {});
						return env.review_protocol === 'v1'
							? JSON.stringify({
									msg_id: env.msg_id,
									phase: 'final',
									verdict: 'APPROVE',
									report: 'EXTERNAL-REVIEW-77',
							  })
							: 'PEER-REPLY-77';
					},
					sendEnvelope,
					() => {},
					{ journal, peer }
				);
			}
		})
	);
	server.listen(endpoint);
	await once(server, 'listening');
	writeFileSync(join(registry, peer.name + '.json'), JSON.stringify(peer));
	process.send?.({ ready: true });
}

export async function registerFixturePeer(t: TestContext, root: string, project: string, cwd: string) {
	const code = 'const {serveFixturePeer}=await import(process.argv[1]);await serveFixturePeer(...process.argv.slice(2));';
	const child = spawn(process.execPath, ['--input-type=module', '-e', code, import.meta.url, root, project, cwd], {
		stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
	});
	const exited = once(child, 'exit');
	const submitted: string[] = [];
	child.on('message', (message: { submitted?: string }) => {
		if (message.submitted) submitted.push(message.submitted);
	});
	const stop = async () => {
		child.kill('SIGKILL');
		await exited;
	};
	t.after(stop);
	const [ready] = await Promise.race([once(child, 'message'), exited]);
	if (!ready?.ready) throw Error('Fixture bridge exited before registering');
	return { submitted, stop };
}

export function fixturePeerTurn(messages: any[], number: number) {
	const replies = messages.filter((message) => message.role === 'tool');
	const last = JSON.stringify(replies.at(-1)?.content ?? '');
	const id = last.match(/msg_id ([A-Z0-9]+)/i)?.[1];
	const tool = (name: string, args: object) => ({
		role: 'assistant',
		tool_calls: [
			{
				index: 0,
				id: 'peer-' + number,
				type: 'function',
				function: { name, arguments: JSON.stringify(args) },
			},
		],
	});
	const latestUser = messages.map((message) => message.role).lastIndexOf('user');
	if (JSON.stringify(messages[latestUser]?.content).includes('Start the held delivery'))
		return messages.slice(latestUser + 1).some((message) => message.role === 'tool')
			? { role: 'assistant', content: 'held-delivery-started' }
			: tool('coms_send', { target: 'reviewer', prompt: 'hold until interrupted' });
	if (JSON.stringify(messages[latestUser]?.content).includes('local saved peer result'))
		return messages.slice(latestUser + 1).some((message) => message.role === 'tool')
			? { role: 'assistant', content: 'local-recovery-finished' }
			: tool('peer_result', { msg_id: JSON.stringify(messages[latestUser]?.content).match(/local saved peer result ([A-Z0-9]+)/)?.[1] });
	const lookup = JSON.stringify(messages[latestUser]?.content).match(/recover message ([A-Z0-9]+)/);
	if (lookup)
		return messages.slice(latestUser + 1).some((message) => message.role === 'tool')
			? { role: 'assistant', content: 'reattached-peer-result' }
			: tool('coms_get', { msg_id: lookup[1] });
	if (replies.length === 0) return tool('coms_list', {});
	if (replies.length === 1 && last.includes('journal-v1'))
		return tool('coms_send', { target: 'reviewer', prompt: 'reply once' });
	if (replies.length === 2 && id) return tool('coms_get', { msg_id: id });
	if ((replies.length === 3 && last.includes('PEER-REPLY-77')) || (replies.length === 4 && last.includes('durable_bridge_unsupported')))
		return tool('dispatch_agent', {
			agent: 'reviewer',
			backend: 'coms',
			...(replies.length === 3 ? { parallel: true } : {}),
			practices: ['planning'],
			task: 'Inspect marker.ts and return your findings.',
			scope: ['marker.ts'],
		});
	return { role: 'assistant', content: 'peer-fixture-finished' };
}
