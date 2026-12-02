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

export async function registerFixturePeer(t: TestContext, root: string, project: string, cwd: string) {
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
	let submissions = 0;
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
						submissions++;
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
	t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
	writeFileSync(join(registry, peer.name + '.json'), JSON.stringify(peer));
	return () => submissions;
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
	const lookup = JSON.stringify(messages[latestUser]?.content).match(/recover message ([A-Z0-9]+)/);
	if (lookup)
		return messages.slice(latestUser + 1).some((message) => message.role === 'tool')
			? { role: 'assistant', content: 'reattached-peer-result' }
			: tool('coms_get', { msg_id: lookup[1] });
	if (replies.length === 0) return tool('coms_list', {});
	if (replies.length === 1 && last.includes('journal-v1'))
		return tool('coms_send', { target: 'reviewer', prompt: 'reply once' });
	if (replies.length === 2 && id) return tool('coms_get', { msg_id: id });
	if (replies.length === 3 && last.includes('PEER-REPLY-77'))
		return tool('dispatch_agent', {
			agent: 'reviewer',
			backend: 'coms',
			practices: ['planning'],
			task: 'Inspect marker.ts and return your findings.',
			scope: ['marker.ts'],
		});
	return { role: 'assistant', content: 'peer-fixture-finished' };
}
