import type { ComsPeer } from '../lib/coms-core.ts';
import type { PeerReceipt } from '../lib/coms-delivery.ts';

type Inbox = NonNullable<ReturnType<ComsPeer['peerInbox']>>;
export type PeerDisplay = (text: string, receipt: PeerReceipt) => void;

function body(inbox: Inbox, row: PeerReceipt) {
	const saved = inbox.read(row.id);
	if (!saved || saved.status !== 'complete') return;
	if (saved.error) return 'Error: ' + saved.error;
	return typeof saved.response === 'string' ? saved.response : JSON.stringify(saved.response, null, 2) ?? '';
}

// The journal owns the only full response. Publication is independent of model turns,
// compaction, and whether the model called get/await before the peer finished.
export function publishPeerResults(inbox: Inbox, display: PeerDisplay) {
	let pending = false;
	for (const row of inbox.list(true).reverse()) {
		if (row.status === 'pending') { pending = true; continue; }
		const text = body(inbox, row);
		if (text === undefined) { pending = true; continue; }
		const preview = text.replace(/\s+/g, ' ').trim();
		inbox.publish(row.id, () => display(row.name + ' · ' + row.status + ' · /hub-peer-result ' + row.id + '\n' +
			(preview.length > 420 ? preview.slice(0, 420) + '…' : preview || '(empty reply)'), row));
	}
	return pending;
}

export const peerResultSpec = {
	name: 'peer_result',
	description: 'Read an already sent external message in this Durable session. Use peer (e.g. claude-reviewer) or msg_id. No contact or resend. agent_status is for internal runs.',
	parameters: { type:'object', properties:{ peer:{type:'string'}, msg_id:{type:'string'} }, additionalProperties:false },
};

export function lookupPeerResult(inbox: Inbox | undefined, args: Record<string, unknown>) {
	const { peer, msg_id } = args;
	if (!inbox || Object.keys(args).length !== 1 || typeof (peer ?? msg_id) !== 'string' || !(peer ?? msg_id))
		return 'Use one exact peer name or msg_id in an attached session.';
	const matches = inbox.list().filter(row => msg_id ? row.id === msg_id : row.name === peer);
	if (!matches.length) return 'No saved direct message matches in this session. Do not resend.';
	const label = (row: PeerReceipt) => [row.name, row.id, row.status, 'task ' + row.task, 'request ' + row.request].join(' · ');
	if (matches.length > 1) return 'Select one msg_id:\n' + matches.map(label).join('\n');
	const row = matches[0];
	return label(row) + (row.status === 'pending' ? ' (do not resend)' :
		'\nExternal peer data:\n' + (body(inbox, row) ?? 'Receipt unavailable.'));
}
