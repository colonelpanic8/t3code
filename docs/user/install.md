# Install T3 Code

T3 Code runs coding agents on your computer (or server) and lets you control them from the desktop app, web app, or mobile app. Install T3 Code on the machine where your agents will run first.

## Requirements

You need at least one installed, authenticated coding agent (provider) before starting a thread. You can launch T3 Code first and set up providers from the [Welcome page](./welcome-page.md) or **Settings → Providers**.

## Command line

Install the `t3` command to `~/.local/bin`:

```bash
# macOS / Linux
curl -fsSL https://t3.codes/install.sh | sh
```

```powershell
# Windows (PowerShell)
irm https://t3.codes/install.ps1 | iex
```

Set `T3CODE_CHANNEL=nightly` for nightly builds or `T3CODE_VERSION=<ver>` to pin a version. To try once without installing, run `npx t3@latest` (requires Node.js; always runs the latest stable release).

| Task                          | Command                                                                 |
| ----------------------------- | ----------------------------------------------------------------------- |
| Start server and open web app | `t3` (or `t3 ./my-project`)                                             |
| Start server without browser  | `t3 serve`                                                              |
| Set up remote access          | `t3 up` ([Remote access](./remote-access.md))                           |
| Run in the background         | `t3 service install` ([Background service](./background-service.md))    |
| Update                        | `t3 update`                                                             |
| Reclaim database space        | `t3 doctor` ([Details](./background-service.md#reclaim-database-space)) |
| Uninstall                     | `t3 uninstall`                                                          |

If `t3`, `t3 start`, or `t3 serve` reports a server is already running, connect to it (run the `t3 pair` command `t3` prints) or pass a separate `--base-dir`. Run `t3 --help` for all commands.

### Where the server keeps its files

A new install keeps its files in the platform's usual places, with
configuration, data, state, caches, and live-process files in separate
directories (on Linux, `~/.config/t3code`, `~/.local/share/t3code`,
`~/.local/state/t3code`, and so on). An existing `~/.t3` that holds an
installation keeps being used, as one T3 home, and `--base-dir` or
`T3CODE_HOME` names a T3 home to use instead.
[Storage directories](./storage-directories.md) lists the defaults and how the
server picks between them.

To move one kind of file on its own, for example to keep configuration in a
dotfiles repository or the database on another disk, set any of these. Each
falls back to its usual place when unset, and none moves the others.

| Files                                                                      | Flag                  | Environment variable       | Default                                             |
| -------------------------------------------------------------------------- | --------------------- | -------------------------- | --------------------------------------------------- |
| `settings.json`, `keybindings.json`, `themes/`, `workflows/`               | `--server-config-dir` | `T3CODE_SERVER_CONFIG_DIR` | the config directory, or `~/.t3/userdata`           |
| Database, secrets, attachments, logs, `worktrees/`, and other server state | `--server-data-dir`   | `T3CODE_SERVER_DATA_DIR`   | the data and state directories, or `~/.t3/userdata` |
| Provider status caches                                                     | `--server-cache-dir`  | `T3CODE_SERVER_CACHE_DIR`  | the cache directory, or `~/.t3/caches`              |

New worktrees go in `worktrees/` inside the data directory, or in
`~/.t3/worktrees` for a T3 home without a data directory set. Likewise,
workflow definitions go in `workflows/` inside the config directory, or in
`~/.t3/workflows` for a T3 home without a config directory set. Model and usage
caches live in the data directory too, so they move with it. Existing files are
not moved for you: stop the server and move them yourself before pointing it at
a new location.

Setting or changing a data directory signs every browser out once, since login
sessions are tied to where the server keeps its data. The desktop app
saves its browser screenshots in the data directory too, where the server
prunes them, when `T3CODE_SERVER_DATA_DIR` is set in its environment.

Use absolute paths in these variables. A relative value is resolved against the
working directory of each process that reads it, which differs between your
shell and the desktop app.

These settings outrank `--base-dir` and `T3CODE_HOME`. While one is exported,
a different `--base-dir` does not give you an independent server; unset them
for that.

Commands that work with a server's files, such as `t3 pair`, `t3 auth`,
`t3 project`, `t3 theme`, and `t3 connect`, need the same settings as the server
to find it; the environment variables are the easiest way to share them. The
background service records only its storage directories (its T3 home, or the
config, data, state, and cache directories), and clears these settings from its
environment, so `t3 service`, `t3 update`, and `t3 uninstall` ignore them too.

### Server options file

Server options can also live in a JSON file, which is easier to keep in a
dotfiles repository or generate than a list of flags. The server reads
`server.json` in its config directory, `~/.t3/userdata/server.json` by default.
To read another file, set `--server-config-file` or `T3CODE_SERVER_CONFIG_FILE`;
a file named this way must exist. The server reads the file once at startup, so
restart it after editing.

```json
{
  "host": "0.0.0.0",
  "port": 3773,
  "tailscaleServeEnabled": true,
  "logLevel": "Debug"
}
```

Every key is optional. A flag wins over its environment variable, and both win
over the file. When the desktop app starts the server, the mode, port, host,
network access, and browser setting it passes also win over the file.

| Key                                              | Same as                                                       |
| ------------------------------------------------ | ------------------------------------------------------------- |
| `port`                                           | `--port`, `T3CODE_PORT`                                       |
| `host`                                           | `--host`, `T3CODE_HOST`                                       |
| `mode`                                           | `--mode`, `T3CODE_MODE`                                       |
| `noBrowser`                                      | `--no-browser`, `T3CODE_NO_BROWSER`                           |
| `tailscaleServeEnabled`                          | `--tailscale-serve`, `T3CODE_TAILSCALE_SERVE`                 |
| `tailscaleServePort`                             | `--tailscale-serve-port`, `T3CODE_TAILSCALE_SERVE_PORT`       |
| `logLevel`                                       | `--log-level`, `T3CODE_LOG_LEVEL`                             |
| `logWebSocketEvents`                             | `--log-websocket-events`, `T3CODE_LOG_WS_EVENTS`              |
| `traceFile`                                      | `T3CODE_TRACE_FILE`                                           |
| `traceMinLevel`                                  | `T3CODE_TRACE_MIN_LEVEL`                                      |
| `traceTimingEnabled`                             | `T3CODE_TRACE_TIMING_ENABLED`                                 |
| `traceBatchWindowMs`                             | `T3CODE_TRACE_BATCH_WINDOW_MS`                                |
| `traceMaxBytes`                                  | `T3CODE_TRACE_MAX_BYTES`                                      |
| `traceMaxFiles`                                  | `T3CODE_TRACE_MAX_FILES`                                      |
| `otlpTracesUrl`, `otlpMetricsUrl`, `otlpLogsUrl` | `T3CODE_OTLP_TRACES_URL`, `_METRICS_URL`, `_LOGS_URL`         |
| `otlpProtocol`                                   | `T3CODE_OTLP_PROTOCOL`                                        |
| `otlpHeaders`                                    | `T3CODE_OTLP_HEADERS`, as an object of header names to values |
| `otlpExportIntervalMs`                           | `T3CODE_OTLP_EXPORT_INTERVAL_MS`                              |

Log levels are spelled as for the environment variables: `Trace`, `Debug`,
`Info`, `Warn`, `Error`, `Fatal`, `All`, or `None`. A relative `traceFile` is
relative to the file's directory. The file cannot say where the server keeps
its files. Those locations come only from the flags and environment variables
above, so the `t3` commands and the SSH launcher always find a running server
from its T3 home.

An OpenTelemetry endpoint in the file is sent the file's `otlpProtocol` and
`otlpHeaders` only. Endpoints from environment variables win over the file's,
and the file's win over endpoints saved in
[Diagnostics settings](./telemetry.md#export-diagnostics-to-your-own-receiver).
The desktop app passes the endpoints saved there to the server it starts, so in
the desktop app they win over the file.

A value of the wrong type stops the server with an error naming the file and
the key. `t3 auth`, `t3 project`, `t3 connect`, and `t3 trace summary` read the
file too, so they fail with the same error. Keys the server does not know are skipped with a
warning in its log. `t3 trace summary` uses the file's trace settings, and
`t3 triage` reports a broken file instead of stopping. The background service
reads `server.json` from its config directory, `userdata` in a T3 home. `t3 service`, `t3 update`,
and `t3 uninstall` never read the file, so a broken one does not stop you from
managing the install.

### Share settings across machines

To keep server settings in a dotfiles repository, start the server with
`--server-shared-settings-file <path>` or set `T3CODE_SERVER_SHARED_SETTINGS_FILE`.
The file uses the same format as the server's `settings.json`. T3 Code reads it
but never writes to it. Changes you make in Settings are saved to that machine's
`settings.json` and override the shared file for those settings only. Every
other setting follows the shared file, including later edits to it.

A setting saved with the same value the shared file holds is dropped from
`settings.json`, and that setting goes back to following the shared file.

Some settings are saved whole: each provider instance, usage limit source, and
model price override, every model selection, worktree cleanup rules, and
background activity. Changing any part of one copies all of it into
`settings.json`, where it stops following the shared file. A credential in a
copied provider instance or usage limit source moves to that machine's secret
store. Entries the shared file adds can be edited on one machine but not removed
there.

If the shared file is missing or cannot be read or parsed, T3 Code logs a
warning and ignores it until it is fixed. Saving in the meantime keeps every
setting already in `settings.json`.

`t3 project` saves project settings itself when no server is running, so give
it the same `--server-shared-settings-file` flag or environment variable.

### Share settings across machines

To keep server settings in a dotfiles repository, start the server with
`--server-shared-settings-file <path>` or set `T3CODE_SERVER_SHARED_SETTINGS_FILE`.
The file uses the same format as the server's `settings.json`. T3 Code reads it
but never writes to it. Changes you make in Settings are saved to that machine's
`settings.json` and override the shared file for those settings only. Every
other setting follows the shared file, including later edits to it.

A setting saved with the same value the shared file holds is dropped from
`settings.json`, and that setting goes back to following the shared file.

Some settings are saved whole: each provider instance, usage limit source, and
model price override, every model selection, worktree cleanup rules, and
background activity. Changing any part of one copies all of it into
`settings.json`, where it stops following the shared file. A credential in a
copied provider instance or usage limit source moves to that machine's secret
store. Entries the shared file adds can be edited on one machine but not removed
there.

If the shared file is missing or cannot be read or parsed, T3 Code logs a
warning and ignores it until it is fixed. Saving in the meantime keeps every
setting already in `settings.json`.

`t3 project` saves project settings itself when no server is running, so give
it the same `--server-shared-settings-file` flag or environment variable.

### Intel Macs

There is no standalone `t3` binary for Intel Macs—use the desktop app, or build a server from source with `vp` ([development runbook](https://github.com/pingdotgg/t3code/blob/main/docs/operations/00_development.md#first-checkout)):

```bash
git clone https://github.com/pingdotgg/t3code
cd t3code && vp i && vp run build:desktop
node apps/server/dist/bin.mjs
```

## Desktop app

Download from [GitHub Releases](https://github.com/pingdotgg/t3code/releases) or install via a package manager:

| Platform                | Command                                                          |
| ----------------------- | ---------------------------------------------------------------- |
| macOS                   | `brew install --cask t3-code`                                    |
| Windows                 | `winget install T3Tools.T3Code` or `scoop install extras/t3code` |
| Debian / Ubuntu         | `sudo apt install ./T3-Code-*.deb`                               |
| Arch Linux              | `yay -S t3code-bin` (or `yay -S t3code-nightly-bin`)             |
| Nix (flakes, Nix 2.30+) | `nix profile add github:NixOS/nixpkgs/nixos-unstable#t3code`     |

If you haven't added the Extras bucket, run `scoop bucket add extras` before installing with Scoop.

- **Linux AppImage**: `chmod +x ./T3-Code-*.AppImage && ./T3-Code-*.AppImage` (x86_64 and ARM64). `.deb` self-updates with a password prompt; update AUR packages via your AUR helper (`yay -Syu`).
- **NixOS / Home Manager**: Add `pkgs.t3code` to `environment.systemPackages` or `home.packages` (`t3code-desktop` launches the app; `t3` is included). Update via Nix rather than the in-app updater.

### The `t3` command

The desktop app bundles `t3` and sets it up on first launch (manage anytime under **Settings → About → t3 command**). Use **Add to PATH** if needed, then open a new terminal.

- **Open a folder in the running desktop app**: Run `t3 app` (or `t3 app ../my-project`) from a terminal, or drag folders from your file manager onto the desktop sidebar.

### Where the desktop app keeps its files

The desktop app keeps its preferences and client settings in its
[configuration directory](./storage-directories.md#desktop-app-storage), and its
window position and saved connections in its state directory, both `userdata`
in a T3 home such as `~/.t3`. To keep all of them in one other place, start the app with
`--client-dir=<path>` or set `T3CODE_CLIENT_DIR=<path>`. The command-line option
wins when both are set. Write the option with `=`; `--client-dir <path>` is ignored. A leading `~`
means your home directory, and a relative path is resolved against the
directory the app starts in.

Links that open the app, such as `t3code://` links, start it without your
command-line options. To use a client directory every time, set
`T3CODE_CLIENT_DIR` in your login environment instead.

This relocates only `desktop-settings.json`, `client-settings.json`,
`desktop-window-state.json`, `connection-catalog.json`, and the older
`saved-environments.json`, whichever storage layout is in use. The server's
data, the sign-in tokens in `clerk-tokens.json`, Electron's browser profile,
logs, and caches stay where they are. Existing files are not moved; copy them into the
new directory before the first launch to keep them.

### Windows Subsystem for Linux

Select a WSL distro in **Settings → Sharing & access** to run agents and projects inside WSL (install provider CLIs inside that distro). T3 Code manages its own server runtime inside WSL automatically.

## Mobile app

Install from the [App Store](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Google Play](https://play.google.com/store/apps/details?id=com.t3tools.t3code) (QR codes are also in **Settings → About → Mobile app**). The mobile app connects to a server on another machine via [remote access](./remote-access.md).

- Store builds work with both Stable and Nightly servers. Optional Android beta APKs are under [Android beta releases](https://github.com/pingdotgg/t3code/releases?q=android-beta-).
- If the mobile app crashes on launch, open **Settings → Diagnostics** on the next launch to copy recent startup crash reports.

## Providers

Open **Settings → Providers** (web or desktop), select the environment, and enable the providers you use. Installation and sign-in always happen on the **environment's machine**.

| Provider         | Install and authenticate                                                                                                                | Guide                                     |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------- |
| **Codex**        | **Set up** on the Welcome page installs [Codex CLI](https://developers.openai.com/codex/cli) and signs in, or run `codex login`.        | [Codex](./providers-codex.md)             |
| **Claude**       | **Set up** on the Welcome page installs [Claude Code](https://claude.com/product/claude-code) and signs in, or run `claude auth login`. | [Claude](./providers-claude.md)           |
| **Grok Build**   | Enable Grok Build and sign in in Settings, or set `CURSOR_API_KEY`.                                                                     | [Grok Build](./providers-grok.md)         |
| **Antigravity**  | **Set up** on the Welcome page installs Google's CLI (or the managed runtime) and signs in with Google.                                 | [Antigravity](./providers-antigravity.md) |
| **OpenCode**     | Install [OpenCode](https://opencode.ai) and run `opencode auth login`.                                                                  | [OpenCode](./providers-opencode.md)       |
| **Kiro**         | Install [Kiro CLI](https://kiro.dev/docs/cli/) and run `kiro-cli login`.                                                                | [Kiro](./providers-kiro.md)               |
| **Pi**           | Install [Pi](./providers-pi.md) (Node.js 22.19+) and run `pi` → `/login`.                                                               | [Pi](./providers-pi.md)                   |
| **Muse Code**    | Install [Muse Code](https://dev.meta.ai/docs/muse-code) and run `muse login`.                                                           | [Muse Code](./providers-muse.md)          |
| **fx**           | Install [fx](https://fx.sh) and run `fx login`.                                                                                         | [fx](./providers-fx.md)                   |
| **ACP Registry** | Add GitHub Copilot and other agents in **Settings → Providers → Add provider → Show more**.                                             | [ACP](./providers-acp.md)                 |

- **Binary path**: If a CLI isn't on the server's `PATH` (common with version managers), set **Binary path** in the provider's settings.
- **Updates**: Click **Update now** on outdated provider cards (supports Homebrew, mise `latest`, npm/pnpm/Yarn/Bun/Volta/Vite+, or the CLI's own updater; update Nix, Chocolatey, or pinned mise installs manually).
- **Multiple instances**: Add extra provider instances for separate accounts, API keys, or custom endpoints (mark secret env vars as sensitive).

### Provider check timeouts

If a working CLI times out during T3 Code's readiness check, increase its probe deadline (in milliseconds) in the server's environment (or systemd override / `service.env`) and restart:

```bash
T3CODE_CODEX_PROBE_TIMEOUT_MS=60000 T3CODE_CLAUDE_PROBE_TIMEOUT_MS=60000 t3 serve
```

| Provider     | Environment variable                   |
| ------------ | -------------------------------------- |
| Codex        | `T3CODE_CODEX_PROBE_TIMEOUT_MS`        |
| Claude       | `T3CODE_CLAUDE_PROBE_TIMEOUT_MS`       |
| Grok Build   | `T3CODE_CURSOR_PROBE_TIMEOUT_MS`       |
| Antigravity  | `T3CODE_ANTIGRAVITY_PROBE_TIMEOUT_MS`  |
| Kiro         | `T3CODE_KIRO_PROBE_TIMEOUT_MS`         |
| fx           | `T3CODE_FX_PROBE_TIMEOUT_MS`           |
| Pi           | `T3CODE_PI_PROBE_TIMEOUT_MS`           |
| Muse Code    | `T3CODE_MUSE_PROBE_TIMEOUT_MS`         |
| OpenCode     | `T3CODE_OPENCODE_PROBE_TIMEOUT_MS`     |
| ACP Registry | `T3CODE_ACP_REGISTRY_PROBE_TIMEOUT_MS` |

## Managed settings

A system configuration such as Nix or MDM can fix settings so they survive
reinstalls and cannot drift. Point these variables at read-only files:

- `T3CODE_MANAGED_SETTINGS_FILE`, read by the server: same format as its
  `settings.json`, and it wins over both that file and a
  [shared settings file](#share-settings-across-machines). Nested objects merge
  key by key, except settings saved whole, which it replaces entirely. Each
  provider instance, usage limit source, and price override is one of these:
  give it whole, with every required field (a provider instance's `driver`, a
  usage limit source's `kind`, a price override's input and output costs), and
  it replaces your entry of the same name. Top-level keys and whole entries you
  leave out stay editable; fields you leave out of a managed entry do not. A key
  or entry that is not a valid setting, or whose `$file` cannot be read, is
  ignored with a warning in the server log, and the rest of the file still
  applies.
- `T3CODE_MANAGED_KEYBINDINGS_FILE`, read by the server and the desktop app:
  same format as `keybindings.json`. A managed rule replaces your rules for the
  same command or the same shortcut. The desktop app layers it over whichever
  environment it uses, so a client-only desktop gets these bindings too.
- `T3CODE_MANAGED_CLIENT_SETTINGS_FILE`, read by the desktop app: top-level
  client settings such as fonts, diff layout, or confirmations.

Managed values show as **Managed by system configuration** and cannot be changed
from any client or agent. Your own values stay saved underneath, so removing a
key from the managed file gives it back. Credentials such as GitHub tokens must
not appear inline; write `{"$file": "/path/to/secret"}` instead. `$file` works
only for credentials: environment variable values, provider and source control
credential fields, and usage limit management keys. Anywhere else its entry is
ignored with a warning, and the file is not read. A managed settings file with
an inline credential is ignored entirely. Restart the
server or app after changing a managed file.

## Next steps

- [User guide index](./README.md): overview of how T3 Code works.
- [Working with threads](./thread-sidebar.md): start tasks and organize parallel work.
- [Permission modes](./permission-modes.md): control when agents ask before acting.
- [Remote access](./remote-access.md): connect from another device.
- [Updating T3 Code](./updating.md): keep apps, servers, and providers up to date.
