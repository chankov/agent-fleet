# pi setup

<img src="https://raw.githubusercontent.com/chankov/agent-fleet/main/docs/assets/branding/agent-fleet-logo-dark-v2.png" alt="Agent Fleet" width="240">

Agent Fleet is pi-first. Its deterministic lifecycle writes copied workspace
artifacts; the package-native path exposes skills/prompts directly.

## Lifecycle install

From the target repository in a real TTY, begin with:

```bash
just fleet setup
```

This is the easiest installer TUI entry point. It runs `npx
@chankov/agent-fleet@latest setup`, where you choose Default or Full and optional
comma-separated features, inspect the exact plan, and confirm once to apply. It needs
npm registry access unless `@latest` is cached. For automation or without `just`:

```bash
npx @chankov/agent-fleet@latest setup --preset default --features none --yes
```

These are published-package commands; source-checkout development uses
`node bin/cli.js setup`. `pi update --extensions` does not update the npm installer:
run `just fleet setup` to resolve `@latest` and reconcile. `just fleet deps` installs
nested runtime dependencies; `just fleet install` was removed. See
[npm-install.md](npm-install.md) for the canonical installer guide.

Default is launchable Fleet Core and does not create `.claude/` or voice
configuration. Full selects stable, platform-applicable roots and may add the
recorded Claude Code coms bridge. Feature flags are named additions over a
preset; they are not an arbitrary package picker. Flags do not rewrite an
existing desired file unless `--save-desired` is explicit.

The installer owns only paths in `.ai/agent-fleet-state.json`. Normal uninstall
preserves `.ai/agent-fleet.json`, `.ai/agent-fleet-overrides.md`, `.ai/stt.json`,
and environment files. See [npm-install.md](npm-install.md) for `--migrate`,
`--purge-config`, doctor exits, and self-uninstall recovery.

## Runtime closure

`just fleet` is the guarded Fleet Core launcher. It explicitly loads
`damage-control-continue` (which runs the shared package update check once per
session), `ask-user-remote`, compact-and-continue, and BTW. Voice is not a Default Core dependency. `just fleet`
also loads agent-hub with the three roles (`just fleet hub` is a compatibility alias), started
through the pinned Pi 1.11.0 SDK as the Durable Hub window; each operator turn runs in a separate Pi
Durable host. The Hub needs Linux or macOS (x64 or arm64), Node.js 22.19+ and `just fleet deps`
([Durable Hub](durable-hub.md));
`just fleet peer` adds coms; `just fleet --herdr` and a peer pane use Herdr.

```bash
just fleet help
just fleet setup
just fleet deps
just fleet doctor
just fleet uninstall --yes
```

Self-uninstall removes the managed justfile region and dispatcher scripts last,
so its report completes. Restore it only through `npx @chankov/agent-fleet
setup ...`; then `just fleet doctor` is available again.

## Package-native skills and prompts

```bash
pi install -l npm:@chankov/agent-fleet
```

Do not also copy the same skills/prompts into `.pi/`; that creates collisions.
Harness-only composition (package-native skills/prompts plus copied harnesses)
is supported. The package bundles `pi-ask-user`; copied plain-pi installations
need their own compatible `pi-ask-user` source.

Within the package, Pi discovery is explicitly native-first: it loads the
complete Fleet-native `skills/` root and only the individual vendored skill
directories that have no native winner. Maintainers must keep those
upstream-only `package.json` declarations aligned with the manifest-derived
winner set whenever skills are imported, customized, or retired, then run
`node --test bin/test/pi-skill-discovery.test.js` and
`npm run check:manifest`. See [UPSTREAM-SKILLS.md](UPSTREAM-SKILLS.md) for the
procedure.

This prevents collisions between Fleet's native and vendored copies, not
collisions with independently installed packages. Fleet retains the upstream
`test-driven-development` skill, so another package that exports that name
(such as Superpowers) can still conflict; resolve that external overlap by
choosing which package should provide the skill rather than removing it from
Fleet's catalog.

## Project-owned configuration

`.ai/agent-fleet-overrides.md` is minimal committed project configuration;
`.ai/stt.json` contains provider names and environment-variable names, never
secret values. The root environment file is human-owned and append-only.
