---
"@chankov/agent-fleet": minor
---

Give the reviewer a read-only shell in every review, so it can read commits and diffs with git.

- A native reviewer now has `bash` in an ordinary review, not only in the check modes. The shell runs inside the same write-denying sandbox (bubblewrap on Linux, Seatbelt on macOS): the source tree is read-only at the operating-system level, and the reviewer's brief forbids commands that change files, the index, branches or configuration. When the sandbox is unavailable the review runs on the read tools as before and is told it has no shell. Under exact-action confirmation a review keeps no shell.
- "Review the last two commits" works again on a tree with uncommitted changes: dispatch the reviewer without `review_mode`, and it reads the commits with `git show`. The refusals of the checkpoint modes (`review_head requires a committed current-state review`, `operator_state_dirty_commit_target`) now say this.
- The researcher and a read-only Claude Code peer are unchanged: neither has a shell.
