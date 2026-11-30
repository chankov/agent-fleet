---
"@chankov/agent-fleet": patch
---

A reviewer now returns a numbered findings list: native reviewers in `submit_result`'s new `review` field, coms peers as a fenced `review-findings` JSON block. A follow-up review receives the open findings by number and the numbered changes since the previous round, and gives each open finding a status; a commit between rounds no longer forces a full review. A new blocking finding counts only with a registered requirement and inside the change it names (or as a regression in an untouched file); otherwise it goes to the human. An invalid list is refused and the operator asks once more. The dispatch result reports the list in `details.reviewFindings`. Review closure itself is unchanged until the list replaces the finding count.
