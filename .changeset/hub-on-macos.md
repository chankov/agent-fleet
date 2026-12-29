---
"@chankov/agent-fleet": patch
---

Run the Durable Hub on macOS (x64 or arm64) again; versions 3.0.0 to 3.0.3 refused to start it there. Request ownership, pinned file reads, crash recovery and the Herdr dashboard's decision view now use macOS facilities where Linux uses procfs, and editors and checks run in the built-in `sandbox-exec` sandbox. On macOS a file has to be named exactly as it is on disk, and native agents stop when their Hub is killed. Run `just fleet deps` once after the update. Linux behavior is unchanged.
