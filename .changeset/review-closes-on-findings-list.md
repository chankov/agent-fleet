---
"@chankov/agent-fleet": patch
---

A review now closes on its findings list instead of counting findings in the reviewer's text: the list must be valid and complete (every open finding has a status) and have no open blocking finding. All other closure conditions stay: the independent-review practice, a reviewer who did not author the change, a stable revision, full scope, independent runtime evidence and the same task. The tier-based finding cap (1/2/5), the reviewer's numeric finding budget and the "FINDING BUDGET EXCEEDED" notice are removed; a blocking finding must still enforce a registered requirement. Recommendations and late findings for the human appear in `/af-audit` as `review_finding`. An approving reviewer that returns no list does not close the review: ask it once more.
