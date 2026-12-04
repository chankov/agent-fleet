import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import * as net from "node:net";

import {
	accessDecisionChoices,
	accessRequestCacheKey,
	appendExemptionToFile,
	fileExemptionsFor,
	readExemptionsFile,
	removeExemptionFromFile,
	requestAccessFromHub,
 requestAccessReceiptFromHub,
} from "./damage-control-shared.ts";

// Temp dirs are removed when the current test (or the file) finishes, even on failure.
function tempDir(prefix = "dc-shared-") {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	test.after?.(() => rmSync(dir, { recursive: true, force: true }));
	return dir;
}

function tempFile() {
	return join(tempDir(), "exemptions.json");
}

function exemption(pattern, agent) {
	return { pattern, scope: "session", agent, grantedVia: "command", grantedAt: new Date().toISOString() };
}

test("readExemptionsFile: missing/malformed file yields []", () => {
	assert.deepEqual(readExemptionsFile(undefined), []);
	assert.deepEqual(readExemptionsFile("/nonexistent/exemptions.json"), []);
});

test("appendExemptionToFile: creates parent dir, appends, dedupes", () => {
	const file = join(tempDir(), "nested", "exemptions.json");
	appendExemptionToFile(file, exemption(".env"));
	appendExemptionToFile(file, exemption(".env")); // duplicate
	appendExemptionToFile(file, exemption(".env", "builder")); // same pattern, agent-scoped → distinct
	const entries = readExemptionsFile(file);
	assert.equal(entries.length, 2);
	assert.ok(existsSync(file));
	// valid JSON on disk
	assert.doesNotThrow(() => JSON.parse(readFileSync(file, "utf-8")));
});

test("fileExemptionsFor: agent-scoped entries only reach their agent", () => {
	const file = tempFile();
	appendExemptionToFile(file, exemption(".env"));
	appendExemptionToFile(file, exemption("*.pem", "builder"));
	assert.deepEqual(fileExemptionsFor(file, "researcher").map((e) => e.pattern), [".env"]);
	assert.deepEqual(fileExemptionsFor(file, "builder").map((e) => e.pattern), [".env", "*.pem"]);
});

test("removeExemptionFromFile: removes all entries for a pattern", () => {
	const file = tempFile();
	appendExemptionToFile(file, exemption(".env"));
	appendExemptionToFile(file, exemption(".env", "builder"));
	appendExemptionToFile(file, exemption("*.pem"));
	assert.equal(removeExemptionFromFile(file, ".env"), true);
	assert.deepEqual(readExemptionsFile(file).map((e) => e.pattern), ["*.pem"]);
	assert.equal(removeExemptionFromFile(file, ".env"), false);
});

test("protected deletion only permits deny or one-call approval", () => {
	assert.deepEqual(accessDecisionChoices("no_delete"), ["allow_once", "deny"]);
	assert.deepEqual(accessDecisionChoices("zero_access"), ["allow_once", "deny", "allow_agent", "allow_all"]);
});

test("protected deletion requests are coalesced by invocation, not broad rule pattern", () => {
	const base = { agent: "builder", pattern: ".github/", category: "no_delete" };
	assert.notEqual(
		accessRequestCacheKey({ ...base, invocation: "rm -- .github/workflows/a.yml" }),
		accessRequestCacheKey({ ...base, invocation: "rm -- .github/workflows/b.yml" }),
	);
	assert.equal(
		accessRequestCacheKey({ ...base, invocation: "rm -- .github/workflows/a.yml" }),
		accessRequestCacheKey({ ...base, invocation: "rm -- .github/workflows/a.yml" }),
	);
});

test('same truncated preview with different full action digests cannot coalesce', () => {
 const base={agent:'builder',pattern:'.github/',category:'no_delete',invocation:'x'.repeat(500)};
 assert.notEqual(accessRequestCacheKey({...base,actionDigest:'a'.repeat(64)}),accessRequestCacheKey({...base,actionDigest:'b'.repeat(64)}));
 assert.notEqual(accessRequestCacheKey({...base,category:'read_only'}),accessRequestCacheKey({...base,category:'zero_access'}));
});

// ── escalation client ──

function fakeHub(socketPath, onRequest) {
	const server = net.createServer((socket) => {
		let buf = "";
		socket.on("data", (chunk) => {
			buf += chunk.toString("utf-8");
			const nl = buf.indexOf("\n");
			if (nl < 0) return;
			const req = JSON.parse(buf.slice(0, nl));
			onRequest(req, socket);
		});
	});
	return new Promise((resolve) => server.listen(socketPath, () => resolve(server)));
}

function request(pattern = ".env") {
	return {
		type: "access_request",
		msg_id: "m1",
		sender_session: "researcher-r1",
		sender_endpoint: "",
		hops: 0,
		timestamp: new Date().toISOString(),
		agent: "researcher-r1",
		tool: "read",
		rule: `Access to zero-access path restricted: ${pattern}`,
		pattern,
		category: "zero_access",
		invocation: `{"path":"${pattern}"}`,
	};
}

test("requestAccessFromHub: receives the hub's decision", async () => {
	const sock = join(tempDir(), "hub.sock");
	const server = await fakeHub(sock, (req, socket) => {
		assert.equal(req.type, "access_request");
		assert.equal(req.pattern, ".env");
		assert.ok(req.deadline > Date.now() && req.deadline <= Date.now() + 2000);
		socket.write(JSON.stringify({ type: "access_decision", msg_id: req.msg_id, decision: "allow_once" }) + "\n");
		socket.end();
	});
	try {
		assert.equal(await requestAccessFromHub(sock, request(), 2000), "allow_once");
	} finally {
		server.close();
	}
});

test('requestAccessFromHub: expired or malformed deadlines fail closed before connecting', async () => {
 const req=request();
 assert.equal(await requestAccessFromHub('/missing/hub.sock',{...req,deadline:Date.now()-1},100),'timeout');
 assert.equal(await requestAccessFromHub('/missing/hub.sock',{...req,deadline:NaN},100),'error');
 assert.equal(await requestAccessFromHub('/missing/hub.sock',req,-1),'error');
});

test('requestAccessFromHub: original shorter deadline is not extended by transport timeout', async () => {
 const sock=join(tempDir(),'hub.sock');
 const server=await fakeHub(sock,()=>{});
 try { assert.equal(await requestAccessFromHub(sock,{...request(),deadline:Date.now()+40},2000),'timeout'); }
 finally { server.close(); }
});

test('requestAccessFromHub: wrong message ID cannot authorize the waiting call', async () => {
 const sock=join(tempDir(),'hub.sock');
 const server=await fakeHub(sock,(_req,socket)=>{
  socket.end(JSON.stringify({type:'access_decision',msg_id:'wrong',decision:'allow_once'})+'\n');
 });
 try { assert.equal(await requestAccessFromHub(sock,request(),2000),'error'); }
 finally { server.close(); }
});

for(const [decision,outcome,expected] of [['deny',undefined,'machine_deny'],['allow_all',undefined,'error'],['deny','expired','timeout']] as const)test(`machine reply ${decision}/${outcome??'decided'} retains origin and cannot grant broad scopes`,async()=>{
 const sock=join(tempDir('dc-machine-reply-'),'hub.sock');
 const req={...request(),actionDigest:'a'.repeat(64)};
 const server=await fakeHub(sock,(_req,socket)=>socket.end(JSON.stringify({type:'access_decision',msg_id:req.msg_id,decision,decisionSource:'codex_machine',actionDigest:req.actionDigest,...(outcome?{outcome}:{})})+'\n'));
 try{assert.equal(await requestAccessFromHub(sock,req,2000),expected);}finally{server.close();}
});

for(const outcome of ['cancelled','stale','unsupported','audit_failed'] as const)test(`detailed receipt preserves ${outcome}, not human denial`,async()=>{
 const sock=join(tempDir('dc-receipt-'),'hub.sock');const req=request();
 const server=await fakeHub(sock,(_,socket)=>socket.end(JSON.stringify({type:'access_decision',msg_id:req.msg_id,decision:'deny',outcome})+'\n'));
 try{const r=await requestAccessReceiptFromHub(sock,req,1000);assert.equal(r.status,outcome);assert.equal(r.decision,undefined);}finally{server.close();}
});

test("requestAccessFromHub: times out fail-closed when the hub stays silent", async () => {
	const sock = join(tempDir(), "hub.sock");
	const server = await fakeHub(sock, () => { /* never answer */ });
	try {
		assert.equal(await requestAccessFromHub(sock, request(), 200), "timeout");
	} finally {
		server.close();
	}
});

test("requestAccessFromHub: unreachable endpoint or nack resolves error", async () => {
	assert.equal(await requestAccessFromHub("/nonexistent/hub.sock", request(), 500), "error");

	const sock = join(tempDir(), "hub.sock");
	// an older hub without escalation support nacks unknown envelope types
	const server = await fakeHub(sock, (req, socket) => {
		socket.write(JSON.stringify({ type: "nack", msg_id: req.msg_id, error: "unknown type" }) + "\n");
		socket.end();
	});
	try {
		assert.equal(await requestAccessFromHub(sock, request(), 2000), "error");
	} finally {
		server.close();
	}
});

test("file access check reuses the parsed policy and sees an edit at once", async () => {
	const { currentFileAccessAllowed } = await import("./damage-control-shared.ts");
	const { writeFileSync, mkdirSync, realpathSync } = await import("node:fs");
	const root = realpathSync(tempDir("dc-policy-"));
	mkdirSync(join(root, ".pi"));
	const policy = join(root, ".pi/damage-control-rules.yaml");
	writeFileSync(policy, "zeroAccessPaths:\n  - secrets/\n");
	assert.equal(currentFileAccessAllowed(root, join(root, "src/a.ts")), true);
	assert.equal(currentFileAccessAllowed(root, join(root, "secrets/key")), false);
	// Many checks against an unchanged file must stay cheap: this took ~0.5 ms each before the cache.
	const started = process.hrtime.bigint();
	for (let i = 0; i < 20_000; i++) currentFileAccessAllowed(root, join(root, `src/f${i}.ts`));
	assert.ok(Number(process.hrtime.bigint() - started) / 1e6 < 2_000, "20k checks reuse one parsed policy");
	writeFileSync(policy, "zeroAccessPaths:\n  - secrets/\n  - src/\n");
	assert.equal(currentFileAccessAllowed(root, join(root, "src/a.ts")), false, "an edited policy applies to an already decided path");
	writeFileSync(policy, "zeroAccessPaths: nope\n");
	assert.equal(currentFileAccessAllowed(root, join(root, "docs/a.md")), false, "an invalid policy fails closed");
});
