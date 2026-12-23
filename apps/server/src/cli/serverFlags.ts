import * as Schema from "effect/Schema";
import * as Argument from "effect/cli/Argument";
import * as Flag from "effect/cli/Flag";

import type { RuntimeMode } from "../config.ts";

// Copied rather than imported so `t3 --help` and subcommand dispatch skip contracts and server config.
const PortFlagSchema = Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 65535 }));

const modeFlag = Flag.Literals("mode", [
  "web",
  "desktop",
] as const satisfies ReadonlyArray<RuntimeMode>).pipe(
  Flag.withDescription("Runtime mode. `desktop` keeps loopback defaults unless overridden."),
  Flag.optional,
);
const portFlag = Flag.Int("port").pipe(
  Flag.withSchema(PortFlagSchema),
  Flag.withDescription("Port for the HTTP/WebSocket server."),
  Flag.optional,
);
const hostFlag = Flag.String("host").pipe(
  Flag.withDescription("Host/interface to bind (for example 127.0.0.1, 0.0.0.0, or a Tailnet IP)."),
  Flag.optional,
);
export const baseDirFlag = Flag.String("base-dir").pipe(
  Flag.withDescription(
    "Use the legacy unified T3 Code directory layout; runtime state is stored under userdata (equivalent to T3CODE_HOME).",
  ),
  Flag.optional,
);
export const CliStorageLayout = Schema.Literals(["xdg", "legacy"]);
export type CliStorageLayout = typeof CliStorageLayout.Type;
export const storageLayoutFlag = Flag.Literals("storage-layout", CliStorageLayout.literals).pipe(
  Flag.withDescription(
    "Force the XDG/platform-native split layout or the legacy unified layout instead of selecting automatically.",
  ),
  Flag.optional,
);
const serverConfigDirFlag = Flag.String("server-config-dir").pipe(
  Flag.withDescription(
    "Directory for settings.json, keybindings.json, and themes (equivalent to T3CODE_SERVER_CONFIG_DIR). Defaults to the base dir's state directory.",
  ),
  Flag.optional,
);
const serverDataDirFlag = Flag.String("server-data-dir").pipe(
  Flag.withDescription(
    "Directory for the database, secrets, attachments, logs, and worktrees (equivalent to T3CODE_SERVER_DATA_DIR). Defaults to the base dir's state directory, with worktrees beside it.",
  ),
  Flag.optional,
);
const serverCacheDirFlag = Flag.String("server-cache-dir").pipe(
  Flag.withDescription(
    "Directory for provider status caches (equivalent to T3CODE_SERVER_CACHE_DIR). Defaults to the base dir's caches directory.",
  ),
  Flag.optional,
);
export const serverLocationFlags = {
  baseDir: baseDirFlag,
  storageLayout: storageLayoutFlag,
  serverConfigDir: serverConfigDirFlag,
  serverDataDir: serverDataDirFlag,
  serverCacheDir: serverCacheDirFlag,
} as const;
const serverConfigFileFlag = Flag.String("server-config-file").pipe(
  Flag.withDescription(
    "JSON file of server options below flags and env vars (equivalent to T3CODE_SERVER_CONFIG_FILE). Defaults to server.json in the server config dir.",
  ),
  Flag.optional,
);
/** For commands that read the server config file as well as the server's files. */
export const serverConfigFileFlags = {
  ...serverLocationFlags,
  serverConfigFile: serverConfigFileFlag,
} as const;
export const devUrlFlag = Flag.String("dev-url").pipe(
  Flag.withSchema(Schema.URLFromString),
  Flag.withDescription("Dev web URL to proxy/redirect to (equivalent to VITE_DEV_SERVER_URL)."),
  Flag.optional,
);
const noBrowserFlag = Flag.Boolean("no-browser").pipe(
  Flag.withDescription("Disable automatic browser opening."),
  Flag.optional,
);
const bootstrapFdFlag = Flag.Int("bootstrap-fd").pipe(
  Flag.withSchema(Schema.Int),
  Flag.withDescription("Read one-time bootstrap secrets from the given file descriptor."),
  Flag.optional,
);
const autoBootstrapProjectFromCwdFlag = Flag.Boolean("auto-bootstrap-project-from-cwd").pipe(
  Flag.withDescription(
    "Create a project for the current working directory on startup when missing.",
  ),
  Flag.optional,
);
const logWebSocketEventsFlag = Flag.Boolean("log-websocket-events").pipe(
  Flag.withDescription(
    "Emit server-side logs for outbound WebSocket push traffic (equivalent to T3CODE_LOG_WS_EVENTS).",
  ),
  Flag.withAlias("log-ws-events"),
  Flag.optional,
);
const tailscaleServeFlag = Flag.Boolean("tailscale-serve").pipe(
  Flag.withDescription(
    "Configure Tailscale Serve to expose this backend over HTTPS on the Tailnet.",
  ),
  Flag.optional,
);
const tailscaleServePortFlag = Flag.Int("tailscale-serve-port").pipe(
  Flag.withSchema(PortFlagSchema),
  Flag.withDescription("HTTPS port for Tailscale Serve when --tailscale-serve is enabled."),
  Flag.optional,
);
export const sharedSettingsFileFlag = Flag.String("server-shared-settings-file").pipe(
  Flag.withDescription(
    "Read-only settings file applied beneath this machine's settings.json, for settings kept in a dotfiles repository (equivalent to T3CODE_SERVER_SHARED_SETTINGS_FILE).",
  ),
  Flag.optional,
);
const lanFlag = Flag.Boolean("lan").pipe(
  Flag.withDescription(
    "Accept connections from your local network and tailnet, not only this machine (equivalent to T3CODE_LAN).",
  ),
  Flag.optional,
);

export const sharedServerCommandFlags = {
  mode: modeFlag,
  port: portFlag,
  host: hostFlag,
  ...serverConfigFileFlags,
  cwd: Argument.String("cwd").pipe(
    Argument.withDescription(
      "Working directory for provider sessions (defaults to the current directory).",
    ),
    Argument.optional,
  ),
  devUrl: devUrlFlag,
  noBrowser: noBrowserFlag,
  bootstrapFd: bootstrapFdFlag,
  autoBootstrapProjectFromCwd: autoBootstrapProjectFromCwdFlag,
  logWebSocketEvents: logWebSocketEventsFlag,
  tailscaleServeEnabled: tailscaleServeFlag,
  tailscaleServePort: tailscaleServePortFlag,
  sharedSettingsFile: sharedSettingsFileFlag,
  lan: lanFlag,
} as const;
