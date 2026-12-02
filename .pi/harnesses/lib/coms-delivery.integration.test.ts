import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:net';
import { deliveryJournal } from './coms-delivery.ts';

test('a reattached Pi Hub recovers out-of-order Pi and Claude replies after a dropped ACK, without a second submission', async (t) => {
	const root = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'afcom-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const project = 'recovery';
	const prior = process.env.PI_COMS_DIR;
	process.env.PI_COMS_DIR = root;
	t.after(() => {
		if (prior === undefined) delete process.env.PI_COMS_DIR;
		else process.env.PI_COMS_DIR = prior;
	});
	const { createComsPeer, writeRegistryAtomic, sendEnvelope } = await import('./coms-core.ts');
	const { respondToClaudePrompt, driveClaude } = await import(
		'../../agent-fleet/scripts/coms-claude-bridge.ts'
	);
	const journal = deliveryJournal(root, project);
	async function start(name: string, branch: any[] = [], session = name) {
		const ctx = {
			cwd: root,
			getContextUsage: () => null,
			model: { id: 'local' },
			sessionManager: { getBranch: () => branch, getSessionId: () => session },
			ui: {},
		} as any;
		const pi = {
			getFlag: (flag: string) => ({ name, project }[flag as 'name' | 'project']),
			getSessionName() {},
			appendEntry() {},
			sendMessage(message: any) {
				branch.push({ type: 'custom_message', customType: message.customType, details: message.details });
			},
		} as any;
		const peer = createComsPeer({ pi, getContext: () => ctx });
		await peer.connect({ ctx, defaultNamePrefix: 'fixture', defaultPurpose: '' });
		t.after(() => peer.shutdown());
		return { peer, ctx, branch };
	}
	const receiver = await start('pi');
	const hub = await start('hub');
	const endpoint = join(root, 'claude.sock');
	const claude = {
		delivery_version: 1 as const,
		session_id: 'claude-A',
		endpoint,
		started_at: new Date().toISOString(),
		name: 'claude',
		cwd: root,
		pid: process.pid,
		version: 1 as const,
		explicit: false,
		color: '#123456',
		model: 'claude-code',
		purpose: 'fixture',
	};
	let frame: any;
	let received = 0;
	const server = createServer((socket) =>
		socket.once('data', (data) => {
			const incoming = JSON.parse(data.toString());
			if (incoming.type === 'ping') {
				socket.end(
					JSON.stringify({ type: 'pong', msg_id: incoming.msg_id, agent_card: { status: 'idle' } }) + '\n'
				);
				return;
			}
			frame = incoming;
			received++;
			assert.equal(journal.admission(claude, frame), 'prepared');
			socket.destroy(); // the request arrived but the sender cannot see its ACK
		})
	);
	await new Promise<void>((resolve) => server.listen(endpoint, resolve));
	t.after(() => new Promise<void>((resolve) => server.close(() => resolve())));
	writeRegistryAtomic(claude, project);
	const piMessage = await hub.peer.send({ target: 'pi', prompt: 'first', require_delivery_v1: true });
	const external = await hub.peer.send({ target: 'claude', prompt: 'second', require_delivery_v1: true });
	assert.equal(external.delivery, 'journal-v1');
	assert.equal((await hub.peer.await(external.msg_id, 5)).status, 'pending');
	await hub.peer.shutdown();
	const recovering = await start('hub');
	assert.equal(received, 1, 'status-only attach never submits externally');
	writeRegistryAtomic({ ...claude, session_id: 'replacement' }, project);
	await recovering.peer.updateScope('--resume ' + external.msg_id);
	assert.equal(received, 1, 'same-name replacement never receives the original pending turn');
	writeRegistryAtomic(claude, project);
	await recovering.peer.updateScope('--resume ' + external.msg_id);
	assert.equal(received, 2);
	assert.equal(frame.msg_id, external.msg_id);
	await recovering.peer.shutdown();

	let enters = 0,
		polls = 0;
	let now = 0;
	const drive = () =>
		driveClaude(frame, {
			paneId: 'test',
			replyTimeoutMs: 1000,
			hookSeen: () => true,
			markHookSeen() {},
			readHook: () =>
				enters
					? {
							mtime: ++polls,
							raw: JSON.stringify({
								text: polls === 1 ? 'unrelated reply' : 'claude reply\n<<COMS_DONE:' + frame.msg_id + '>>',
							}),
					  }
					: null,
			async paneStatus() {
				return 'idle';
			},
			async readPane() {
				return '';
			},
			async sendText() {},
			async sendEnter() {
				enters++;
			},
			now: () => now,
			async sleep(ms) {
				now += ms;
			},
		});
	const deliver = () =>
		respondToClaudePrompt(frame, claude, drive, sendEnvelope, () => {}, { journal, peer: claude });
	await deliver();
	await deliver();
	assert.equal(enters, 1);
	assert.ok(polls >= 2);
	receiver.branch.push({
		type: 'message',
		message: { role: 'assistant', stopReason: 'stop', content: 'pi reply' },
	});
	await receiver.peer.settleTurn(receiver.ctx);
	const restored = await start('hub');
	assert.equal(restored.peer.get(piMessage.msg_id).response, 'pi reply');
	assert.equal(restored.peer.get(external.msg_id).response, 'claude reply');
	assert.equal((await restored.peer.list()).deliveries?.length, 2);
	assert.equal(receiver.branch.filter((row) => row.type === 'custom_message').length, 1);

	// The successor reads the exact persisted turn; a same-name unrelated session cannot settle it.
	const recoveringPeer = await start('proof');
	const claimed = await restored.peer.send({target:'proof',prompt:'perform once'});
	await new Promise(resolve => setImmediate(resolve));
	assert.equal(recoveringPeer.branch.length, 1);
	recoveringPeer.branch.push({type:'message', message:{role:'assistant',stopReason:'stop',content:'original final'}});
	await recoveringPeer.peer.shutdown();
	const impostor = await start('proof', recoveringPeer.branch, 'other-session');
	assert.equal(restored.peer.get(claimed.msg_id).status,'pending');
	await impostor.peer.shutdown();
	const verified = await start('proof', recoveringPeer.branch);
	assert.equal(restored.peer.get(claimed.msg_id).response,'original final');
	assert.equal(verified.branch.length,2,'no new model turn');
	verified.peer.setTurnState('working');
	const prepared = await restored.peer.send({target:'proof',prompt:'queued before restart'});
	await verified.peer.shutdown();
	const successor = await start('proof', verified.branch);
	await restored.peer.updateScope('--resume '+prepared.msg_id);
	assert.equal(successor.branch.at(-1)?.details?.msg_id,prepared.msg_id);
	assert.equal(successor.branch.length,3);
	receiver.peer.setTurnState('working');
	const cancelled = await restored.peer.send({ target: 'pi', prompt: 'queued' });
	await restored.peer.updateScope('--cancel ' + cancelled.msg_id);
	receiver.peer.setTurnState('idle');
	receiver.peer.dispatchQueued();
	assert.match(restored.peer.get(cancelled.msg_id).error!, /cancelled before submission/);
	assert.equal(receiver.branch.filter((row) => row.type === 'custom_message').length, 1);
	const { delivery_version: _version, ...legacy } = claude;
	writeRegistryAtomic(legacy, project);
	await assert.rejects(
		restored.peer.send({ target: 'claude', prompt: 'x', require_delivery_v1: true }),
		/legacy/
	);
});

for (const boundary of ['before', 'after'])
	test('bridge dies ' + boundary + ' external submission and cannot repeat an uncertain effect', (t) => {
		const root = mkdtempSync(join(tmpdir(), 'afcrash-'));
		t.after(() => rmSync(root, { recursive: true, force: true }));
		const peer = { session_id: 'epoch', endpoint: 'socket', started_at: 'today' };
		const message = { msg_id: 'id', delivery_version: 1 };
		const journal = deliveryJournal(root, 'p');
		journal.prepare('hub', peer, message);
		const marker = join(root, 'submitted');
		const bridge = new URL('../../agent-fleet/scripts/coms-claude-bridge.ts', import.meta.url).href;
		const core = new URL('./coms-delivery.ts', import.meta.url).href;
		const child = spawnSync(process.execPath, [
			'--input-type=module',
			'-e',
			`
		import {respondToClaudePrompt} from ${JSON.stringify(bridge)};
		import {deliveryJournal} from ${JSON.stringify(core)};
		import {appendFileSync} from 'node:fs';
		await respondToClaudePrompt(${JSON.stringify(message)}, {}, async () => {
			if (process.argv[1]==='after') appendFileSync(process.argv[2],'one');
			process.kill(process.pid,'SIGKILL');
		}, ()=>{}, ()=>{}, {journal:deliveryJournal(process.argv[3],'p'),peer:${JSON.stringify(peer)}});
	`,
			boundary,
			marker,
			root,
		]);
		assert.equal(child.signal, 'SIGKILL', child.stderr.toString());
		assert.equal(journal.observe('hub', 'id')?.deliveryState, 'claimed');
		assert.equal(journal.cancel('hub', 'id'), false);
		assert.equal(journal.claim(peer, message), 'duplicate');
		assert.equal(journal.claim({ ...peer, session_id: 'same-name-new-process' }, message), 'refused');
		assert.deepEqual(journal.prepared('hub'), []);
		assert.equal(existsSync(marker) ? readFileSync(marker, 'utf8') : '', boundary === 'after' ? 'one' : '');
	});

test('a journaled send to an endpoint with no listener is withdrawn, so a fallback cannot race a late claim', async (t) => {
	const root = mkdtempSync(join(process.platform === 'darwin' ? '/tmp' : tmpdir(), 'afcom-'));
	t.after(() => rmSync(root, { recursive: true, force: true }));
	const project = 'unreachable';
	const prior = process.env.PI_COMS_DIR;
	process.env.PI_COMS_DIR = root;
	t.after(() => {
		if (prior === undefined) delete process.env.PI_COMS_DIR;
		else process.env.PI_COMS_DIR = prior;
	});
	const { createComsPeer, writeRegistryAtomic } = await import(`./coms-core.ts?unreachable=${Date.now()}`);
	const ctx = {
		cwd: root,
		getContextUsage: () => null,
		model: { id: 'local' },
		sessionManager: { getBranch: () => [], getSessionId: () => 'hub' },
		ui: {},
	} as any;
	const pi = {
		getFlag: (flag: string) => ({ name: 'hub', project }[flag as 'name' | 'project']),
		getSessionName() {},
		appendEntry() {},
		sendMessage() {},
	} as any;
	const hub = createComsPeer({ pi, getContext: () => ctx });
	await hub.connect({ ctx, defaultNamePrefix: 'fixture', defaultPurpose: '' });
	t.after(() => hub.shutdown());
	const gone = {
		delivery_version: 1 as const,
		session_id: 'gone-A',
		endpoint: join(root, 'gone.sock'),
		started_at: new Date().toISOString(),
		name: 'gone',
		cwd: root,
		pid: process.pid,
		version: 1 as const,
		explicit: false,
		color: '#123456',
		model: 'fixture',
		purpose: 'fixture',
	};
	writeRegistryAtomic(gone, project);
	await assert.rejects(hub.send({ target: 'gone', prompt: 'never submitted', require_delivery_v1: true }), /ENOENT|ECONNREFUSED/);
	const [record] = (await hub.list()).deliveries!;
	assert.equal(record.state, 'cancelled');
	assert.deepEqual(hub.get(record.id), { status: 'complete', error: 'cancelled before submission' });
	assert.equal(hub.pendingReplies.has(record.id), false);
});

test('replacement Claude bridge settles only the exact claimed turn from a correlated Stop receipt', async t => {
	const { driveClaude, recoverClaudeDelivery } = await import('../../agent-fleet/scripts/coms-claude-bridge.ts');
	const root = mkdtempSync(join(tmpdir(),'af-rebind-'));
	t.after(() => rmSync(root,{recursive:true,force:true}));
	const journal = deliveryJournal(root,'p');
	const original = {session_id:'old', endpoint:'socket1', started_at:'1', delivery_binding:'receipt:fixture'};
	const successor = {...original, session_id:'new',endpoint:'socket2',started_at:'2'};
	const env = {delivery_version:1 as const,delivery_binding:original.delivery_binding,type:'prompt' as const,msg_id:'ABC01', sender_name:'hub',sender_cwd:root,sender_session:'hub-id', sender_endpoint:'hub.sock', hops:0, timestamp:new Date().toISOString(), prompt:'one turn'};
	journal.prepare('hub',original,env);
	assert.equal(journal.claim(original,env),'claimed');
	let answer = '';
	await driveClaude(env,{paneId:'pane',replyTimeoutMs:1000,hookSeen:()=>true,markHookSeen(){},now:()=>1,sleep:async()=>{},
		paneStatus:async()=>'idle',readPane:async()=>'',sendEnter:async()=>{},
		sendText:async prompt=>{answer='original answer\n'+prompt.match(/<<COMS_DONE:[^>]+>>/)![0];},
		readHook:()=>answer ? {mtime:2,raw:JSON.stringify({text:answer})}:null});
	const hook=JSON.stringify({session_id:'session',text:answer});
	assert.equal(recoverClaudeDelivery(journal,successor,hook,'wrong-session'),false);
	assert.equal(recoverClaudeDelivery(journal,{...successor,delivery_binding:'other'},hook),false);
	assert.equal(recoverClaudeDelivery(journal,successor,hook.replace(/\.[a-f0-9]{64}/,'.'+'0'.repeat(64))),false);
	assert.equal(journal.observe('hub',env.msg_id)?.deliveryState,'claimed');
	assert.equal(recoverClaudeDelivery(journal,successor,hook,'session'),true);
	assert.equal(journal.observe('hub',env.msg_id)?.response,'original answer');
	assert.equal(recoverClaudeDelivery(journal,successor,hook),false);
	assert.equal(journal.finish(original,env.msg_id,{response:'late original',error:null}),false);
});
