---
"@chankov/agent-fleet": patch
---

A review now closes on its findings list instead of counting findings in the reviewer's text: the list must be valid and complete (every open finding has a status) and have no open blocking finding. All other closure conditions stay: the independent-review practice, a reviewer who did not author the change, a stable revision, full scope, independent runtime evidence and the same task. The tier-based finding cap (1/2/5), the reviewer's numeric finding budget and the "FINDING BUDGET EXCEEDED" notice are removed; a blocking finding must still enforce a registered requirement. Recommendations and late findings for the human appear in `/af-audit` as `review_finding`. An approving reviewer that returns no list does not close the review: ask it once more.

A new findings list (a review focus, changed requirements or a wider scope) carries the previous list's open findings, which still need a status by number. Glob scopes are compared with the scope gate's matching, so a narrower glob continues the list. A location with a column (`file:12:5`) reads as line 12 of that file.

Only a reviewer assigned `independent-review` changes the findings list; advice from another practice never marks a finding fixed. A task has one list: a reviewer that returns reads the latest version any reviewer kept, and a list answered against an older version is refused as stale. A private-configuration review also closes on a findings list. An approval kept before findings lists is not reused. There is no cap on the number of findings; one list is bounded by size (1 MiB) with a diagnostic.
