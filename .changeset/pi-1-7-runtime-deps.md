---
"@chankov/agent-fleet": patch
---

The harness runtime dependencies now install Pi 1.10.0 instead of 1.1.0. `just fleet deps` (and the setup step that runs `npm ci` in `.pi/harnesses`) installs the Pi library that native File Discovery uses for its `find` and `ls` runs. File Discovery now accepts Pi 1.1.0, 1.7.0 and 1.10.0, the three versions whose tool results it was checked against; with any other installed version native discovery is unavailable, as before. Native specialists, research helpers and peers still run on any Pi 1.1.0 or later; the Hub itself runs on the pinned Pi and Pi Durable 1.10.0.

Pi Durable upgrades saved conversations to SQLite schema 3 on first use. Fleet tests the migration on a copy first. Back up your sessions before upgrading if you need to return to Pi 1.7.0.

The repository's own tests now run on Pi 1.10.0.
