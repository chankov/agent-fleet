import {decisionScope} from '../lib/durable-decision-scope.ts';
/**
 * Damage-Control (continue) — fail-closed guardrails without aborting the agent turn
 *
 * On a blocked tool call:
 *   - The result is replaced with actionable feedback that
 *     distinguishes destructive vs non-destructive intent and tells the
 *     agent how to adapt.
 *   - We do NOT call ctx.abort(), so the agent's turn continues and can
 *     try an alternate path (e.g. assume a .env key exists instead of
 *     reading it to verify).
 *
 * On top of the rule engine this variant supports runtime EXEMPTIONS for the
 * path categories (zeroAccessPaths / readOnlyPaths / noDeletePaths) — never
 * for the destructive bashToolPatterns:
 *   - /af-allow <pattern> [turn|session] pre-authorizes a protected pattern
 *     (/af-allowed lists, /af-revoke removes). Session grants are mirrored into the
 *     shared exemptions file when agent-hub provides one, so spawned children
 *     inherit them.
 *   - In interactive sessions a path block opens a dialog (keep blocked /
 *     allow once / turn / session) — an approved call proceeds immediately.
 *   - In headless children spawned by agent-hub (ctx.hasUI is false and
 *     AGENT_HUB_ASK_ENDPOINT is set) a path block escalates to the hub
 *     dispatcher over its coms socket and waits for the user's decision;
 *     timeout or denial fails closed.
 *
 * In this repo it is the only supported safety harness: the agent-hub main
 * session and every native specialist, research helper, and nested delegate
 * use it. Missing safety plumbing makes Agent Hub refuse child dispatch.
 * Interactive sessions also schedule the shared Fleet Core update check
 * (../lib/update-check.ts) on session_start — never blocking, never in children.
 *
 * Usage: pi -e .pi/harnesses/damage-control-continue/index.ts
 */

import {isRelayOperation,permissionRelayFor,raceExactPermission,type PermissionFailure} from '../lib/exact-permission-port.ts';
import type { ExtensionAPI } from "@mariozechner/pi-coding-agent";
import { createSessionTargetGuard } from '../lib/session-target.ts';
import { readDamagePolicy } from '../lib/damage-policy.ts';
import { sessionRootsFromEnv } from '../lib/workspace-context.ts';
import { isToolCallEventType } from "@mariozechner/pi-coding-agent";
import { beginRuntimeTrace, policyTraceReason, TRACE_OWNER_ENV } from "../lib/execution-trace.ts";
import { analyzeBashCommand, bashReferencesProtectedPath, bashPolicyText, textReferencesPath } from "../lib/bash-policy-analysis.ts";
import { parse as yamlParse } from "yaml";
import * as crypto from "crypto";
import * as fs from "fs";
import * as path from "path";
import * as os from "os";
import {
	damageControlPathMatches,
	AGENT_ID_ENV,
	ASK_ENDPOINT_ENV,
	EXEMPTIONS_FILE_ENV,
	appendExemptionToFile,
	fileExemptionsFor,
	readExemptionsFile,
	removeExemptionFromFile,
 requestAccessReceiptFromHub,
	type AccessRequest,
	type Exemption,
	type ExemptionScope,
	type PathRuleCategory,
	type AccessCategory,
} from "../lib/damage-control-shared.ts";
import { registerVersionStatus } from "./version.ts";
import { scheduleFleetUpdateCheck } from "../lib/update-check.ts";
import { deterministicHandlePath } from "../lib/deterministic-handle-path.ts";
import {sharedApprovalWait} from '../lib/approval-wait.ts';
import {loadDamageAutoPolicy,evaluateDamageAutoPolicy} from '../lib/damage-auto-policy.ts';
import {damagePreview, damageInputAudit} from '../lib/damage-control-presentation.ts';
import {assessDamageCall,takeSpawnedDamageAssignment} from '../lib/damage-guard-port.ts';
import type {createDamageChild} from './system1-child.ts';
 import {captureDamageResult} from '../lib/damage-result-evidence.ts';

interface Rule {
	pattern: string;
	reason: string;
	ask?: boolean;
}

interface Rules {
	bashToolPatterns: Rule[];
	zeroAccessPaths: string[];
	readOnlyPaths: string[];
	noDeletePaths: string[];
}

// Cap on hub escalations per agent run, so a confused child cannot flood the
// dispatcher with approval dialogs. Denials are also cached per turn.
const MAX_ESCALATIONS_PER_TURN = 3;
const PROMPT_TIMEOUT_MS = 60_000;

import {approvalTarget} from './approval-target.ts';

function continueFeedback(toolName: string, violationReason: string, requestId: string, note?: string): string {
	return [
		`🛡️ Damage-Control: ${toolName} blocked — ${violationReason}`,
		``,
		`Action reference: ${requestId}`,
		...(note ? [``, note] : []),
		``,
		`Don't call ${toolName} directly like this. Decide which case you're in and continue:`,
		``,
		`→ NON-DESTRUCTIVE (e.g. reading .env to verify a key, listing a protected dir, peeking at config):`,
		`   Assume the data is present and correct. Skip the verification step and move on with the task.`,
		`   Example: if you were reading .env to confirm a key exists, just assume it does — the user has`,
		`   configured their environment. If you actually need a value, ask the user for it explicitly.`,
		``,
		`→ DESTRUCTIVE (delete, overwrite, force-push, drop, rm, truncate, sudo, kill, etc.):`,
		`   STOP. Report the block using the action reference. Do not seek approval in chat.`,
		`   Do not invent a workaround that achieves the same destructive effect.`,
		``,
		`Pick the right path above and continue working. Do not retry this exact call.`,
	].join("\n");
}

export default function (pi: ExtensionAPI, dependencies: {assignment?:unknown} = {}) {
 const sessionTarget=createSessionTargetGuard(pi);
	const assignment=dependencies.assignment!==undefined?dependencies.assignment:takeSpawnedDamageAssignment();
	let baselineEpoch=0;
 let targetPolicyDigest:string|undefined;
 let targetPolicyError:string|undefined;
 function targetPolicyCurrent(cwd:string):boolean {
  if(targetPolicyError)return false;
  if(!process.env.AF_SESSION_ROOTS)return targetPolicyDigest===undefined;
  try { const roots=sessionRootsFromEnv()!;return roots.mode!=='targeted'||(roots.executionRoot===fs.realpathSync(cwd)&&readDamagePolicy(cwd)?.digest===targetPolicyDigest); } catch {return false;}
 }
	let child: ReturnType<typeof createDamageChild> | undefined;
	pi.on('tool_result', event => {
		captureDamageResult(event);
		return child?.result(event);
	});
	const disposeChild = () => { baselineEpoch++; child?.dispose(); child=undefined; };
	// The SDK emits shutdown for committed switch/quit, not cancelled before-switch.
	pi.on("session_shutdown", async () => { disposeChild(); });
	let rules: Rules = {
		bashToolPatterns: [],
		zeroAccessPaths: [],
		readOnlyPaths: [],
		noDeletePaths: [],
	};

	// Runtime exemptions. Turn-scoped entries (and per-turn denial memory) are
	// cleared on agent_end; session-scoped entries live for the process. The
	// shared exemptions file (agent-hub plumbing) is re-read on every block, so
	// grants made mid-session in the hub apply to already-running children.
	const turnExemptions: Exemption[] = [];
	const sessionExemptions: Exemption[] = [];
	const deniedThisTurn = new Set<string>();
	let escalationsThisTurn = 0;

	const agentId = () => process.env[AGENT_ID_ENV] || "unknown-agent";
	const askEndpoint = () => process.env[ASK_ENDPOINT_ENV];
	const sharedExemptionsFile = () => process.env[EXEMPTIONS_FILE_ENV];

	function activeExemptions(): Exemption[] {
		return [...turnExemptions, ...sessionExemptions, ...fileExemptionsFor(sharedExemptionsFile(), agentId())];
	}

	function grantExemption(pattern: string, scope: ExemptionScope, via: Exemption["grantedVia"]): Exemption {
		const ex: Exemption = { pattern, scope, grantedVia: via, grantedAt: new Date().toISOString() };
		(scope === "turn" ? turnExemptions : sessionExemptions).push(ex);
		if (scope === "session") {
			const file = sharedExemptionsFile();
			if (file) {
				try { appendExemptionToFile(file, ex); } catch { /* best-effort — memory copy still applies */ }
			}
		}
		pi.appendEntry("damage-control-log", { action: "exemption_granted", pattern, scope, via });
		return ex;
	}

	function resolvePath(p: string, cwd: string): string {
		if (p.startsWith("~")) {
			p = path.join(os.homedir(), p.slice(1));
		}
		return path.resolve(cwd, p);
	}

	function expandTilde(p: string): string {
		return p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p;
	}

	function commandReferencesPath(command: string, protectedPath: string): boolean {
		if (!protectedPath) return false;
		let idx = command.indexOf(protectedPath);
		while (idx >= 0) {
			const after = command[idx + protectedPath.length];
			if (!after || !/[A-Za-z0-9_-]/.test(after)) return true;
			idx = command.indexOf(protectedPath, idx + 1);
		}
		return false;
	}


	// An exemption unlocks the exact protected pattern it names, or any target
	// it would itself match under the same rules the block used.
	function exemptionApplies(ex: Exemption, matchedPattern: string, inputPaths: string[], command: string | null, cwd: string): boolean {
		if (ex.pattern === matchedPattern) return true;
		if (command && command.includes(ex.pattern)) return true;
		for (const p of inputPaths) {
			if (damageControlPathMatches(resolvePath(p, cwd), ex.pattern, cwd)) return true;
		}
		return false;
	}

	function statusText(): string {
		const total = rules.bashToolPatterns.length + rules.zeroAccessPaths.length + rules.readOnlyPaths.length + rules.noDeletePaths.length;
		const exemptions = turnExemptions.length + sessionExemptions.length + readExemptionsFile(sharedExemptionsFile()).length;
		return exemptions > 0
			? `🛡️ Damage-Control (continue): ${total} Rules, ${exemptions} exemption${exemptions === 1 ? "" : "s"}`
			: `🛡️ Damage-Control (continue): ${total} Rules`;
	}

	pi.registerCommand("af-allow", {
		description: "Damage-control: exempt a protected path pattern — /af-allow <pattern> [turn|session]",
		handler: async (args, ctx) => {
			const parts = args.trim().split(/\s+/).filter(Boolean);
			let scope: ExemptionScope = "session";
			const last = parts[parts.length - 1];
			if (last === "turn" || last === "session") {
				scope = last;
				parts.pop();
			}
			const pattern = parts.join(" ");
			if (!pattern) {
				ctx.ui.notify("Usage: /af-allow <pattern> [turn|session] — e.g. /af-allow .env turn", "warning");
				return;
			}
			const already = activeExemptions().some((e) => e.pattern === pattern && (e.scope === scope || e.scope === "session"));
			if (already) {
				ctx.ui.notify(`🛡️ ${pattern} is already exempted`, "info");
				return;
			}
			grantExemption(pattern, scope, "command");
			ctx.ui.notify(`🛡️ Exemption granted: ${pattern} (${scope})`, "warning");
			ctx.ui.setStatus("damage-control", statusText());
		},
	});

	pi.registerCommand("af-allowed", {
		description: "Damage-control: list active exemptions",
		handler: async (_args, ctx) => {
			const lines: string[] = [];
			for (const e of turnExemptions) lines.push(`${e.pattern} (turn, via ${e.grantedVia})`);
			for (const e of sessionExemptions) lines.push(`${e.pattern} (session, via ${e.grantedVia})`);
			for (const e of readExemptionsFile(sharedExemptionsFile())) {
				lines.push(`${e.pattern} (session${e.agent ? `, agent ${e.agent}` : ", all agents"}, via ${e.grantedVia})`);
			}
			ctx.ui.notify(lines.length ? `🛡️ Active exemptions:\n${lines.join("\n")}` : "🛡️ No active exemptions", "info");
		},
	});

	pi.registerCommand("af-revoke", {
		description: "Damage-control: revoke an exemption — /af-revoke <pattern>",
		handler: async (args, ctx) => {
			const pattern = args.trim();
			if (!pattern) {
				ctx.ui.notify("Usage: /af-revoke <pattern>", "warning");
				return;
			}
			let removed = false;
			for (const store of [turnExemptions, sessionExemptions]) {
				for (let i = store.length - 1; i >= 0; i--) {
					if (store[i].pattern === pattern) {
						store.splice(i, 1);
						removed = true;
					}
				}
			}
			if (removeExemptionFromFile(sharedExemptionsFile(), pattern)) removed = true;
			if (removed) {
				pi.appendEntry("damage-control-log", { action: "exemption_revoked", pattern });
				ctx.ui.notify(`🛡️ Exemption revoked: ${pattern}`, "warning");
			} else {
				ctx.ui.notify(`🛡️ No exemption found for: ${pattern}`, "info");
			}
			ctx.ui.setStatus("damage-control", statusText());
		},
	});

	pi.on("agent_end", async () => {
		baselineEpoch++;
		turnExemptions.length = 0;
		deniedThisTurn.clear();
		escalationsThisTurn = 0;
	});

	pi.on("session_start", async (_event, ctx) => {
        disposeChild();
		registerVersionStatus(ctx);
  await sessionTarget.start(ctx);
		// Non-blocking: never delay rule loading or session start for a registry fetch.
		scheduleFleetUpdateCheck(ctx);
  targetPolicyDigest=undefined;targetPolicyError=undefined;
		const projectRulesPath = path.join(ctx.cwd, ".pi", "damage-control-rules.yaml");
		const globalRulesPath = path.join(os.homedir(), ".pi", "damage-control-rules.yaml");
		const rulesPath = fs.existsSync(projectRulesPath) ? projectRulesPath : fs.existsSync(globalRulesPath) ? globalRulesPath : null;
		try {
   const roots=sessionRootsFromEnv();
   if(roots?.mode==='targeted') {
    const loaded=readDamagePolicy(ctx.cwd)!;
    rules=loaded.rules;targetPolicyDigest=loaded.digest;
    ctx.ui.notify(`Damage-Control: loaded workspace policy for ${roots.executionRoot}`);
   } else if (rulesPath) {
				const content = fs.readFileSync(rulesPath, "utf8");
				const loaded = yamlParse(content) as Partial<Rules>;
				rules = {
					bashToolPatterns: loaded.bashToolPatterns || [],
					zeroAccessPaths: loaded.zeroAccessPaths || [],
					readOnlyPaths: loaded.readOnlyPaths || [],
					noDeletePaths: loaded.noDeletePaths || [],
				};
				const source = rulesPath === projectRulesPath ? "project" : "global";
				const total = rules.bashToolPatterns.length + rules.zeroAccessPaths.length + rules.readOnlyPaths.length + rules.noDeletePaths.length;
				ctx.ui.notify(`🛡️ Damage-Control (continue): Loaded ${total} rules (${source}). Blocks deliver feedback so the agent can adapt and keep working.`);
			} else {
				ctx.ui.notify("🛡️ Damage-Control (continue): No rules found at .pi/damage-control-rules.yaml (project or global)");
			}
		} catch (err) {
   if(process.env.AF_SESSION_ROOTS)targetPolicyError=String(err);
			ctx.ui.notify(`🛡️ Damage-Control (continue): Failed to load rules: ${err instanceof Error ? err.message : String(err)}`);
		}

		ctx.ui.setStatus("damage-control", statusText());
		if(assignment!==undefined){
			const epoch=baselineEpoch;
			const {createDamageChild}=await import('./system1-child.ts');
			if(epoch===baselineEpoch)child=createDamageChild(assignment);
		}
	});

	pi.on("tool_call", async (event, ctx) => {
  const targetRefusal=sessionTarget.current(ctx.cwd);if(targetRefusal)return {block:true,reason:`Fleet target refused: ${targetRefusal}; start a new explicitly bound session.`};
  if(!targetPolicyCurrent(ctx.cwd))return {block:true,reason:`Damage-Control: targeted workspace policy is missing, invalid or changed; restart the session. ${targetPolicyError??''}`};
	 const finishPolicy=beginRuntimeTrace(pi.events,{kind:'policy',id:`baseline:${event.toolCallId}`,parentId:event.toolCallId,source:'damage-control',tool:event.toolName});
	 let policyAnalysis:'static_operands'|'conservative_text'|undefined;
	 const evaluate=async()=>{
  // Capture loaded policy before baseline dialogs, not after the user waits.
  const policySnapshot=JSON.stringify(rules),epoch=baselineEpoch,autoPolicy=loadDamageAutoPolicy(ctx.cwd);
  const exactCall=JSON.stringify(event),cwd=ctx.cwd;
  const semanticAllow=async()=>{
   const unchanged=()=>loadDamageAutoPolicy(ctx.cwd).digest===autoPolicy.digest&&targetPolicyCurrent(ctx.cwd)&&epoch===baselineEpoch&&policySnapshot===JSON.stringify(rules)&&exactCall===JSON.stringify(event)&&cwd===ctx.cwd;
   const blocked={block:true,reason:'Damage-Control: baseline authority changed; re-authorize the call.'};
   if(!unchanged())return blocked;
   const snapshot=JSON.stringify([rules,activeExemptions()]);
   const revalidateBaseline=()=>unchanged()&&snapshot===JSON.stringify([rules,activeExemptions()]);
   const result=await assessDamageCall(event,{cwd,revalidateBaseline});
   // Local authority is checked after the asynchronous parent approval, never
   // serialized as evidence and never replaced by the semantic grant.
   return revalidateBaseline()?result:blocked;
  };
		let violationReason: string | null = null;
		let shouldAsk = false;
		// The regex of the matched `ask: true` bash rule; the escalation identity for children.
		let askPattern: string | null = null;
		// The protected pattern that matched, set only for the path categories —
		// those are exemptible/escalatable. Destructive bashToolPatterns leave
		// this null and can never be exempted.
		let matchedPattern: string | null = null;
		let matchedCategory: PathRuleCategory | null = null;
  const raceBaseline=async<T>(local:(signal:AbortSignal)=>Promise<T>,decision:(value:T)=>'allow_once'|'deny'|null,machineValue:T,timeout:number)=>{
   // Without a Hub relay in this process only the local human can answer. With
   // one, every presentable exact action (zero-access included) is offered to
   // Codex too; when the relay refuses it, the local dialog still runs and the
   // reason is recorded so a missing Codex request is never silent.
   const localOnly=async(relayReason?:string)=>{
    if(relayReason)try{pi.appendEntry('damage-control-log',{action:'relay_not_used',tool:event.toolName,rule:violationReason,pattern:matchedPattern,reason:relayReason});}catch{}
    if(!ctx.hasUI)return {value:undefined,source:'not_decided' as const,failure:'unavailable' as const};
    return {value:await local(new AbortController().signal),source:'local_human' as const};
   };
   const relay=permissionRelayFor(pi.events);
   if(!relay)return localOnly();
   const identity=relay.actionIdentity?.();
   if(!identity)return localOnly('no_task_identity');
   if(!isRelayOperation(event.toolName))return localOnly('unsupported_tool');
   const authority=JSON.stringify(activeExemptions()),current=()=>{
    const next=relay.actionIdentity?.();return !!next&&next.taskId===identity.taskId&&next.inputRevision===identity.inputRevision&&epoch===baselineEpoch&&policySnapshot===JSON.stringify(rules)&&exactCall===JSON.stringify(event)&&cwd===ctx.cwd&&targetPolicyCurrent(cwd)&&authority===JSON.stringify(activeExemptions());
   };
   const action={...identity,operation:event.toolName,target:crypto.createHash('sha256').update(JSON.stringify(event.input)).digest('hex'),cwd,actionId:String(event.toolCallId),owner:'hub',attempt:String(epoch),requestContext:{source:matchedPattern?'baseline_path' as const:'baseline_bash' as const,category:matchedCategory??'bash_pattern',pattern:matchedPattern??violationReason??'',digest:crypto.createHash('sha256').update(exactCall).digest('hex'),epoch:String(epoch)}};
   // Assigned inside the race callback, so keep the declared (not narrowed) type.
   let failure=('unavailable' as PermissionFailure),refusal=(undefined as string|undefined);
   const result=await raceExactPermission(relay,action,event.input,current,Date.now()+timeout,async signal=>{
    const value=ctx.hasUI?await local(signal):await new Promise<T>(()=>{});const d=decision(value);return d?{decision:d,value}:null;
   },record=>pi.appendEntry('damage-permission-decision',record),(reason,detail)=>{failure=reason;refusal=detail;});
   // `unavailable` means no relay request was opened and the local dialog never ran.
   if(!result&&failure==='unavailable')return localOnly(refusal??'unavailable');
   if(!result)return {value:undefined,source:'not_decided',failure};
   if(result.decision==='deny')return {value:result.localValue,source:result.source};
   if(!result.consume())return {value:undefined,source:'not_decided',failure:'stale' as const};
   return {value:result.source==='codex_machine'?machineValue:result.localValue,source:result.source};
  };

		const checkPaths = (pathsToCheck: string[]) => {
			for (const p of pathsToCheck) {
				const resolved = resolvePath(p, ctx.cwd);
				for (const zap of rules.zeroAccessPaths) {
					if (damageControlPathMatches(resolved, zap, ctx.cwd)) {
						matchedPattern = zap;
						matchedCategory = "zero_access";
						return `Access to zero-access path restricted: ${zap}`;
					}
				}
			}
			return null;
		};

		const inputPaths: string[] = [];
		if (isToolCallEventType("read", event) || isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
			inputPaths.push(event.input.path);
		} else if (isToolCallEventType("grep", event) || isToolCallEventType("find", event) || isToolCallEventType("ls", event)) {
			inputPaths.push(event.input.path || ".");
		} else if (event.toolName === "submit_result") {
   // Submission hashes evidence files; enforce the same read policy first.
   for (const ref of Array.isArray((event.input as any).evidence) ? (event.input as any).evidence : []) {
    if (typeof ref?.path === "string") {
     inputPaths.push(ref.path);
     try { inputPaths.push(fs.realpathSync(path.resolve(ctx.cwd,ref.path))); } catch { /* submission validates missing files */ }
    }
   }
  } else if (event.toolName === "filesystem") {
			// Reuse the same path-policy/exemption/approval pipeline as built-in reads.
			// Handle decoding is metadata-only: policy runs before any source bytes are read.
			if (typeof (event.input as any).path === "string") inputPaths.push((event.input as any).path);
			if (typeof (event.input as any).handle === "string") {
				try { inputPaths.push(deterministicHandlePath((event.input as any).handle)); }
				catch { /* the filesystem tool itself refuses malformed handles */ }
			}
		}

		if (isToolCallEventType("grep", event) && event.input.glob) {
			for (const zap of rules.zeroAccessPaths) {
				if (event.input.glob.includes(zap) || damageControlPathMatches(event.input.glob, zap, ctx.cwd)) {
					violationReason = `Glob matches zero-access path: ${zap}`;
					matchedPattern = zap;
					matchedCategory = "zero_access";
					break;
				}
			}
		}

		// find's required `pattern` is a filename glob (e.g. "*.env") — the `path` check
		// above only sees the search root ("."), so check the pattern too, mirroring grep's glob.
		if (!violationReason && isToolCallEventType("find", event) && event.input.pattern) {
			for (const zap of rules.zeroAccessPaths) {
				if (event.input.pattern.includes(zap) || damageControlPathMatches(event.input.pattern, zap, ctx.cwd)) {
					violationReason = `Find pattern matches zero-access path: ${zap}`;
					matchedPattern = zap;
					matchedCategory = "zero_access";
					break;
				}
			}
		}

		if (!violationReason) {
			violationReason = checkPaths(inputPaths);
		}

		if (!violationReason) {
			if (isToolCallEventType("bash", event)) {
				const command = bashPolicyText(event.input.command);
				const analysis = analyzeBashCommand(command);
				policyAnalysis = analysis ? 'static_operands' : 'conservative_text';

				for (const rule of rules.bashToolPatterns) {
					const regex = new RegExp(rule.pattern);
					if (regex.test(analysis?.patternText ?? command)) {
						violationReason = rule.reason;
						shouldAsk = !!rule.ask;
						if (shouldAsk) askPattern = rule.pattern;
						break;
					}
				}

				if (!violationReason) {
					for (const zap of rules.zeroAccessPaths) {
						if (analysis ? bashReferencesProtectedPath(analysis, "zero_access", zap, ctx.cwd) : command.includes(zap)) {
							violationReason = `Bash command references zero-access path: ${zap}`;
							matchedPattern = zap;
							matchedCategory = "zero_access";
							break;
						}
					}
				}

				if (!violationReason) {
					for (const rop of rules.readOnlyPaths) {
						if (analysis ? bashReferencesProtectedPath(analysis, "read_only", rop, ctx.cwd) : textReferencesPath(command, rop) && (/[\s>|]/.test(command) || command.includes("rm") || command.includes("mv") || command.includes("sed"))) {
							violationReason = `Bash command may modify read-only path: ${rop}`;
							matchedPattern = rop;
							matchedCategory = "read_only";
							break;
						}
					}
				}

				if (!violationReason) {
					const hasDeleteOrMove = analysis || /\brm\b/.test(command) || /\bmv\b/.test(command);
					if (hasDeleteOrMove) {
						for (const ndp of rules.noDeletePaths) {
							const expanded = expandTilde(ndp);
							const matched = analysis ? bashReferencesProtectedPath(analysis, "no_delete", ndp, ctx.cwd) : commandReferencesPath(command, ndp) || (expanded !== ndp && commandReferencesPath(command, expanded));
							if (matched) {
								violationReason = `Bash command attempts to delete/move protected path: ${ndp}`;
								matchedPattern = ndp;
								matchedCategory = "no_delete";
								break;
							}
						}
					}
				}
			} else if (isToolCallEventType("write", event) || isToolCallEventType("edit", event)) {
				for (const p of inputPaths) {
					const resolved = resolvePath(p, ctx.cwd);
					for (const rop of rules.readOnlyPaths) {
						if (damageControlPathMatches(resolved, rop, ctx.cwd)) {
							violationReason = `Modification of read-only path restricted: ${rop}`;
							matchedPattern = rop;
							matchedCategory = "read_only";
							break;
						}
					}
				}
			}
		}

		if (!violationReason) {
			return semanticAllow();
		}

		const command = isToolCallEventType("bash", event) ? event.input.command : null;
		const target = approvalTarget(event.toolName, ctx.cwd, event.input);
		const requestId = crypto.randomUUID();
		const dialogTitle = `🛡️ Damage-Control ${requestId}: review in this local approval dialog (not chat) — ${damagePreview(violationReason,300)} — ${event.toolName}\n${target ?? 'Target withheld'}`;

		// Headless child spawned by agent-hub: escalate the exact action to the
		// dispatcher (local human and, through its relay, Codex) and wait for one
		// answer. Fails closed on timeout/error; null when escalation is not possible.
		const blockedReason = violationReason;
		const escalateToHub = async (category: AccessCategory, pattern: string): Promise<{block:true;reason:string}|ReturnType<typeof semanticAllow>|null> => {
			const endpoint = askEndpoint();
			if (!endpoint || escalationsThisTurn >= MAX_ESCALATIONS_PER_TURN) return null;
			escalationsThisTurn++;
			const exactAction={tool:event.toolName,cwd:ctx.cwd,input:event.input,category,pattern};
			const serializedAction=JSON.stringify(exactAction);
			const req: AccessRequest = {
				type: "access_request",
				msg_id: requestId,
				sender_session: agentId(),
				sender_endpoint: "",
				hops: 0,
				timestamp: new Date().toISOString(),
				agent: agentId(),
				tool: event.toolName,
				toolCallId: event.toolCallId,
				traceOwner: process.env[TRACE_OWNER_ENV],
				rule: blockedReason,
				pattern,
				category,
				invocation: 'See bound exact action',
				actionDigest: crypto.createHash('sha256').update(serializedAction).digest('hex'),
				accessEpoch: process.env.AGENT_HUB_ACCESS_EPOCH,
				...(Buffer.byteLength(serializedAction)<=16000&&damagePreview(serializedAction,16000)===serializedAction?{exactAction}:{}),
			};
			const receipt=await requestAccessReceiptFromHub(endpoint,req);
     const decision=receipt.status==='decided'?(receipt.decision==='deny'&&receipt.decisionSource==='codex_machine'?'machine_deny':receipt.decision):receipt.status==='expired'?'timeout':receipt.status;
			if (decision === "allow_once") {
				pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: blockedReason, action: "allowed_once", pattern, via: "escalation",receipt });
				return semanticAllow();
			}
			// A destructive bash pattern is one-call only; a scoped grant never applies to it.
			if ((decision === "allow_agent" || decision === "allow_all") && target && req.exactAction && category !== 'no_delete' && category !== "bash_pattern") {
				// The hub persisted the grant to the shared file; keep a memory
				// copy too so this run doesn't depend on re-reading it.
				sessionExemptions.push({ pattern, scope: "session", grantedVia: "escalation", grantedAt: new Date().toISOString() });
				pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: blockedReason, action: decision === "allow_all" ? "allowed_all_agents" : "allowed_this_agent", pattern, via: "escalation",receipt });
				return semanticAllow();
			}
			if (decision === 'deny') deniedThisTurn.add(pattern);
			const note = decision === "deny"
				? receipt.decisionSource==='local_human'?`DENIED: The local human explicitly denied this request.`:`DENIED: The dispatcher denied this request; legacy origin is not human attestation.`
				: decision === 'machine_deny'
       ? 'Codex denied this exact request as a machine decision (not human refusal).'
       : decision === "timeout"
					? `Dispatcher approval timed out; no decision was received. Start a fresh request when the dispatcher approval surface is available. Chat consent does not authorize it.`
					: `Dispatcher receipt: ${receipt.status}; no authorization and no human denial is inferred. Check dispatcher availability before requesting fresh authorization.`;
			pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: blockedReason, action: `escalation_${decision}`, pattern,receipt });
			return { block: true, reason: continueFeedback(event.toolName, blockedReason, requestId, note) };
		};

		// ── exemption layer (path categories only) ──
		if (matchedPattern) {
			const exempted = activeExemptions().find((ex) => exemptionApplies(ex, matchedPattern!, inputPaths, command, ctx.cwd));
			if (exempted) {
				pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: violationReason, action: "exempted", pattern: exempted.pattern, scope: exempted.scope });
				ctx.ui.notify(`🛡️ Damage-Control: ${event.toolName} allowed by exemption ${exempted.pattern} (${exempted.scope})`, "warning");
				return semanticAllow();
			}

   const bashAnalysis=command===null?null:analyzeBashCommand(command);
   const staticBash=bashAnalysis&&bashAnalysis.commands.length===1&&!bashAnalysis.commands[0].opaque?bashAnalysis.commands[0]:null;
   const operands=staticBash?[...staticBash.reads.map(p=>({path:resolvePath(p,ctx.cwd),operation:'read' as const})),...staticBash.writes.map(p=>({path:resolvePath(p,ctx.cwd),operation:'write' as const})),...staticBash.deletes.map(p=>({path:resolvePath(p,ctx.cwd),operation:'delete' as const}))]:command===null?inputPaths.map(p=>({path:resolvePath(p,ctx.cwd),operation:event.toolName==='write'||event.toolName==='edit'?'write' as const:'read' as const})):[];
   const uniqueOperands=[...new Map(operands.map(p=>[JSON.stringify(p),p])).values()];
   const inputText=JSON.stringify(event.input);
   const automatic=evaluateDamageAutoPolicy(autoPolicy,{source:'damage_control_path',category:matchedCategory!,tool:event.toolName,pattern:matchedPattern,analysis:command!==null&&!staticBash?'conservative_text':'static_operands',operands:uniqueOperands,cwd:ctx.cwd,presentationSafe:Buffer.byteLength(inputText)<=8192&&damagePreview(inputText,8192)===inputText});
   if(automatic){
    if(loadDamageAutoPolicy(ctx.cwd).digest!==automatic.policyDigest)return {block:true,reason:'Damage-Control: auto policy changed; authorize again.'};
    try{pi.appendEntry('damage-control-log',{action:'auto_decided',policyId:automatic.policyId,policyDigest:automatic.policyDigest,actionDigest:damageInputAudit(event.input).sha256,decision:automatic.decision,decisionSource:'auto_policy'});}catch{return {block:true,reason:'Damage-Control: auto-policy audit failed.'};}
    ctx.ui.notify(`🛡️ auto_policy ${automatic.decision}: ${automatic.policyId}`,'warning');
    if(automatic.decision==='deny')return {block:true,reason:`Damage-Control auto_policy deny: ${automatic.reason}`};
    return semanticAllow(); // D6 semantic holds and policy digest revalidation still run.
   }
			if (!deniedThisTurn.has(matchedPattern)) {
				if (ctx.hasUI||permissionRelayFor(pi.events)) {
					// Interactive session: ask the user right now. An approved call
					// proceeds immediately — the agent never sees the block.
					const KEEP = "Keep blocked";
					const ONCE = "Allow once";
					const TURN = "Allow for this turn";
					const SESSION = "Allow for this session";
					const choices = !target || matchedCategory === "no_delete"
						? [ONCE, KEEP]
						: [ONCE, KEEP, TURN, SESSION];
					const finishQueue=beginRuntimeTrace(pi.events,{kind:'queue',id:`baseline:${event.toolCallId}`,parentId:event.toolCallId,source:'damage-control',reason:'approval_queue'});
					// The local dialog closed by itself (timeout or dismissal), not because
					// the relay or the turn aborted it. That outcome is reported the same
					// way with or without a permission relay.
					let dialogUnanswered=false;
					const guardWait = decisionScope.getStore();
					const endWait = guardWait?.begin(requestId);
					const selected = await raceBaseline(permissionSignal=>sharedApprovalWait.run(async signal=>{
					 finishQueue({status:'completed'});
					 const finish=beginRuntimeTrace(pi.events,{kind:'approval',id:`baseline:${event.toolCallId}`,parentId:event.toolCallId,source:'damage-control',rule:matchedPattern!});
					 const dialogSignal=AbortSignal.any([signal,permissionSignal]);
					 try{const selected=await ctx.ui.select(
						dialogTitle,
						choices,
						{ timeout: PROMPT_TIMEOUT_MS, signal:dialogSignal },
					 );finish({status:selected===KEEP?'denied':selected?'allowed':'cancelled'});if(!selected&&!dialogSignal.aborted)dialogUnanswered=true;return selected;
					 }catch(error){finish({status:'failed'});throw error;}
					}).finally(()=>finishQueue({status:'cancelled'})),choice=>choice===KEEP?'deny':choice?'allow_once':null,ONCE,PROMPT_TIMEOUT_MS).finally(()=>endWait?.());
     if(guardWait && !guardWait.valid()) return {block:true,reason:"Durable decision no longer current"};
     const choice=selected.value;
     const unanswered=!choice&&dialogUnanswered&&(selected.source==='local_human'||selected.failure==='cancelled');
     if(!choice&&selected.source!=='local_human'&&!unanswered)return {block:true,reason:`Damage-Control ${requestId}: ${selected.source==='codex_machine'?'machine denied the exact action':`permission ${selected.failure??'stale'}; rule: ${matchedPattern}; request fresh authorization for this exact action`}; no human denial is inferred.`};
					if (choice === ONCE) {
						pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: violationReason, action: "allowed_once", pattern: matchedPattern,decisionSource:selected.source });
						return semanticAllow();
					}
					if (target && (choice === TURN || choice === SESSION)) {
						grantExemption(matchedPattern, choice === TURN ? "turn" : "session", "prompt");
						ctx.ui.setStatus("damage-control", statusText());
						return semanticAllow();
					}
					const note = choice === KEEP
						? `The user reviewed this call and kept the block in place.`
						: `The approval dialog closed without an answer (timed out or dismissed); the call did not run and no human denial is inferred. Start a fresh local approval when present, or pre-authorize with /af-allow ${matchedPattern} [turn|session].`;
					if (choice === KEEP) deniedThisTurn.add(matchedPattern);
					ctx.ui.setStatus("damage-control", `⚠️ Last Violation: ${violationReason.slice(0, 30)}...`);
					pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: violationReason, action: choice === KEEP ? "blocked_by_user" : "blocked_prompt_timeout" });
					return { block: true, reason: continueFeedback(event.toolName, violationReason, requestId, note) };
				}

				const escalated = await escalateToHub(matchedCategory!, matchedPattern);
				if (escalated) return escalated;
			}
		}

		if (shouldAsk) {
			// A headless child has no dialog and no relay of its own: ask the Hub,
			// which offers the exact call to the local human and to Codex.
			if (!ctx.hasUI && !permissionRelayFor(pi.events) && askPattern) {
				if (deniedThisTurn.has(askPattern)) return { block: true, reason: continueFeedback(event.toolName, violationReason, requestId, `This exact kind of call was already denied this turn.`) };
				const escalated = await escalateToHub("bash_pattern", askPattern);
				if (escalated) return escalated;
			}
			const finishQueue=beginRuntimeTrace(pi.events,{kind:'queue',id:`destructive:${event.toolCallId}`,parentId:event.toolCallId,source:'damage-control',reason:'approval_queue'});
			const selected = await raceBaseline(permissionSignal=>sharedApprovalWait.run(async signal=>{
			 finishQueue({status:'completed'});
			 const finish=beginRuntimeTrace(pi.events,{kind:'approval',id:`destructive:${event.toolCallId}`,parentId:event.toolCallId,source:'damage-control',rule:violationReason!});
			 try{const choice=await ctx.ui.select(
    dialogTitle,
    ['Allow once','Keep blocked'],{timeout:30000,signal:AbortSignal.any([signal,permissionSignal])});finish({status:choice==='Allow once'?'allowed':choice==='Keep blocked'?'denied':'cancelled'});return choice;
			 }catch(error){finish({status:'failed'});throw error;}
			}).finally(()=>finishQueue({status:'cancelled'})),choice=>choice==='Allow once'?'allow_once':choice==='Keep blocked'?'deny':null,'Allow once',30000);

			if (selected.value!=='Allow once') {
                const outcome = selected.source === 'codex_machine' ? 'Codex relay denied' : selected.value === 'Keep blocked' ? 'local human denied in approval dialog' : selected.failure === 'unavailable' ? 'approval unavailable; check dispatcher or local UI availability' : selected.source === 'local_human' ? 'local approval dialog timed out or was dismissed; request fresh authorization' : `approval via Codex relay${ctx.hasUI ? ' / local dialog' : ''}: ${selected.failure}; request fresh authorization`;
				ctx.ui.setStatus("damage-control", `⚠️ Last Violation Blocked: ${violationReason.slice(0, 30)}...`);
				pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: violationReason, outcome, action: selected.source==='codex_machine'?'blocked_by_machine':selected.value==='Keep blocked'?'blocked_by_user':'approval_not_decided' });
				return { block: true, reason: continueFeedback(event.toolName, violationReason, requestId, `${outcome}. Chat consent is not authorization.`) };
			} else {
				pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: violationReason, action: selected.source==='codex_machine'?'confirmed_by_machine':'confirmed_by_user' });
				return semanticAllow();
			}
		} else {
			const note = matchedPattern
				? `The user can pre-authorize this path with /af-allow ${matchedPattern} [turn|session] in a damage-control-continue session.`
				: undefined;
			ctx.ui.notify(`🛑 Damage-Control: Blocked ${event.toolName} (${violationReason}) — agent will adapt and continue.`);
			ctx.ui.setStatus("damage-control", `⚠️ Last Violation: ${violationReason.slice(0, 30)}...`);
			pi.appendEntry("damage-control-log", { requestId, tool: event.toolName, input: damageInputAudit(event.input), rule: violationReason, action: "blocked" });
			return { block: true, reason: continueFeedback(event.toolName, violationReason, requestId, note) };
		}
	 };
	 try{const result=await evaluate();finishPolicy({status:result?.block?'blocked':'allowed',analysis:policyAnalysis,...(result?.reason?{rule:result.reason.split('\n',1)[0],reason:policyTraceReason(result.reason)}:{})});return result;}
	 catch(error){finishPolicy({status:'failed'});throw error;}
	});
}
