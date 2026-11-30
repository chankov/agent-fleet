import test from 'node:test';
import assert from 'node:assert/strict';
import { affirmativeReviewVerdict } from './review-verdict.ts';
for(const output of ['**Verdict: APPROVE.**','summary\r\n **Verdict: APPROVE** \r\n','APPROVE','Verdict: APPROVE','**Verdict:** APPROVE','**Verdict**: APPROVE','  **Verdict:** APPROVE — no blockers']) {
 test('recognizes explicit native reviewer verdict '+output,()=>assert.equal(affirmativeReviewVerdict(output),true));
}
for(const output of ['APPROVE\n**Verdict: REJECT.**','**Verdict: REJECT.**\n**Verdict: APPROVE.**','Example: **Verdict: APPROVE.**','**Verdict: APPROVE.** is an example','**Verdict: APPROVED.**','...without another test run.**Verdict:** APPROVE.','No APPROVE verdict','Verdict: APPROVED','not APPROVE','APPROVE\nREJECT','APPROVE\n**Verdict:** REJECT','**Verdict:** APPROVE\nVerdict: REJECT','{"summary":"APPROVE"}','**Verdict:** REJECT']) {
 test('does not infer or override negative verdict '+JSON.stringify(output),()=>assert.equal(affirmativeReviewVerdict(output),false));
}

test('recognizes the native reviewer’s bold verdict and preserves a negative veto', () => {
 const approved = '**APPROVE** for the PLAN-11-02 tasks 1–2 checkpoint at the inspected revision.';
 assert.equal(affirmativeReviewVerdict(approved), true);
 assert.equal(affirmativeReviewVerdict(approved + '\n**REJECT** for the integrated checkpoint.'), false);
 assert.equal(affirmativeReviewVerdict('Example: ' + approved), false);
 assert.equal(affirmativeReviewVerdict('**APPROVED**'), false);
});
