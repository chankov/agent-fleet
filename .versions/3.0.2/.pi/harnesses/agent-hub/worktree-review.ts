import type { ExtensionContext } from '@mariozechner/pi-coding-agent';
import { realpathSync } from 'node:fs';
import { resolveSessionRoots, sessionRootsFromEnv, withSessionRoots } from '../lib/workspace-context.ts';
import { revisionOf } from './scope-gate.js';

export const remoteReview = Symbol('worktree review binding');
export type ReviewContext = ExtensionContext & { [remoteReview]?: WorktreeReview };

export interface WorktreeReview {
    workspace: string;
    checkout: string;
    targetId: string;
    parentRevision: string;
}

const digest = /^[0-9a-f]{64}$/;

export function bindWorktreeReview(cwd: string, checkout: string) {
    if (sessionRootsFromEnv()?.mode === 'targeted') throw Error('The Hub already has a worktree target.');
    const workspace = realpathSync(cwd);
    const roots = resolveSessionRoots(workspace, { repository: workspace, worktree: checkout });
    if (roots.executionRoot === workspace) throw Error('For a review in the current checkout omit worktree.');
    const parentRevision = revisionOf(workspace, []);
    if (!digest.test(parentRevision)) throw Error('Parent revision unavailable.');
    const proof: WorktreeReview = { workspace, checkout: roots.executionRoot, targetId: roots.targetId, parentRevision };
    return { roots, proof };
}

export function checkedWorktreeReview(value: WorktreeReview): WorktreeReview {
    if (!value || typeof value.workspace !== 'string' || typeof value.checkout !== 'string' ||
        typeof value.targetId !== 'string' || !digest.test(value.targetId) ||
        typeof value.parentRevision !== 'string' || !digest.test(value.parentRevision)) {
        throw Error('Invalid worktree review binding.');
    }
    return { workspace: value.workspace, checkout: value.checkout, targetId: value.targetId, parentRevision: value.parentRevision };
}

// Completion runs inside the reviewer's async root context. Observe the parent
// in its own context before attaching the proof to the parent task.
export function worktreeParentRefusal(binding: WorktreeReview): string | null {
    try {
        const parent = resolveSessionRoots(binding.workspace);
        const current = withSessionRoots(parent, () => revisionOf(binding.workspace, []));
        if (!digest.test(current)) return "parent_revision_unavailable";
        return current === binding.parentRevision ? null : "parent_revision_changed";
    } catch { return "parent_revision_unavailable"; }
}

export function worktreeReviewRevision(binding: WorktreeReview): string {
    try {
        const roots = resolveSessionRoots(binding.workspace, { repository: binding.workspace, worktree: binding.checkout });
        if (roots.targetId !== binding.targetId) return 'unavailable';
        return withSessionRoots(roots, () => revisionOf(roots.executionRoot, []));
    } catch { return 'unavailable'; }
}
