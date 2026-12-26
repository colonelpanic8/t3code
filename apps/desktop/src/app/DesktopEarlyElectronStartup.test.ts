// oxlint-disable effecttsgo/node-builtin-import -- tests use POSIX path joining to match the Linux startup boundary.
import * as NodePath from "node:path";
import { assert, describe, it } from "@effect/vitest";

import {
  restoreEarlyLinuxDeviceScaleFactor,
  resolveEarlyLinuxPasswordStorePreference,
  resolveDisableFeaturesSwitch,
} from "./DesktopEarlyElectronStartup.ts";

describe("DesktopEarlyElectronStartup", () => {
  const joinPath = NodePath.posix.join;
  const resolvePath = NodePath.posix.resolve;

  it("reads the persisted linux password-store preference before Electron is ready", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: { T3CODE_HOME: "/home/user/.t3-test" },
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      readFileString: (path) => {
        assert.equal(path, "/home/user/.t3-test/userdata/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "kwallet6" });
      },
    });

    assert.equal(preference, "kwallet6");
  });

  it("falls back to auto when the early settings document is missing or invalid", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: {},
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      readFileString: () => {
        throw new Error("missing");
      },
    });

    assert.equal(preference, "auto");
  });

  it("reads the split-layout client config directory when no legacy settings exist", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: {
        XDG_CONFIG_HOME: "/home/user/.xdg",
      },
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      readFileString: (path) => {
        if (path !== "/home/user/.xdg/t3code-client/desktop-settings.json") {
          throw new Error("missing");
        }
        return JSON.stringify({
          linuxPasswordStore: "kwallet5",
        });
      },
    });
    assert.equal(preference, "kwallet5");
  });
  it("skips legacy settings once the legacy tree was migrated", () => {
    const files: Record<string, string> = {
      "/home/user/.t3/userdata/storage-migration.json": "{}",
      "/home/user/.t3/userdata/desktop-settings.json": JSON.stringify({
        linuxPasswordStore: "basic",
      }),
      "/home/user/.config/t3code-client/desktop-settings.json": JSON.stringify({
        linuxPasswordStore: "gnome-libsecret",
      }),
    };
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: {},
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      exists: (path) => Object.hasOwn(files, path),
      readFileString: (path) => {
        const contents = files[path];
        if (contents === undefined) throw new Error("missing");
        return contents;
      },
    });
    assert.equal(preference, "gnome-libsecret");
  });
  it("reads the client dir's settings in the split layout too", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: {
        XDG_CONFIG_HOME: "/home/user/.xdg",
        T3CODE_CLIENT_DIR: "~/t3-client",
      },
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      exists: () => false,
      readFileString: (path) => {
        assert.equal(path, "/home/user/t3-client/desktop-settings.json");
        return JSON.stringify({
          linuxPasswordStore: "kwallet5",
        });
      },
    });
    assert.equal(preference, "kwallet5");
  });
  it("reads T3CODE_CLIENT_CONFIG_DIR, not the server's T3CODE_CONFIG_DIR", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: {
        T3CODE_CONFIG_DIR: "/srv/t3/config",
        T3CODE_CLIENT_CONFIG_DIR: "~/dotfiles/t3code",
      },
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      exists: () => false,
      readFileString: (path) => {
        assert.equal(path, "/home/user/dotfiles/t3code/desktop-settings.json");
        return JSON.stringify({
          linuxPasswordStore: "kwallet6",
        });
      },
    });
    assert.equal(preference, "kwallet6");
  });
  it("keeps an initialized ~/.t3/dev in development when T3CODE_HOME is unset", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: {
        VITE_DEV_SERVER_URL: "http://127.0.0.1:5173",
      },
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      exists: (path) => path === "/home/user/.t3/dev/desktop-settings.json",
      readFileString: (path) => {
        assert.equal(path, "/home/user/.t3/dev/desktop-settings.json");
        return JSON.stringify({
          linuxPasswordStore: "kwallet",
        });
      },
    });
    assert.equal(preference, "kwallet");
  });
  it("reads the password-store preference from T3CODE_CLIENT_DIR", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: { T3CODE_HOME: "/tmp/t3-server", T3CODE_CLIENT_DIR: "/tmp/t3-client" },
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      readFileString: (path) => {
        assert.equal(path, "/tmp/t3-client/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "kwallet6" });
      },
    });

    assert.equal(preference, "kwallet6");
  });

  it("reads the password-store preference from --client-dir over T3CODE_CLIENT_DIR", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: { T3CODE_HOME: "/tmp/t3-server", T3CODE_CLIENT_DIR: "/tmp/t3-client-env" },
      clientDirSwitch: "/tmp/t3-client-flag",
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      readFileString: (path) => {
        assert.equal(path, "/tmp/t3-client-flag/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "gnome-libsecret" });
      },
    });

    assert.equal(preference, "gnome-libsecret");
  });

  it("expands ~ in the client directory against the home directory", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: { T3CODE_HOME: "/tmp/t3-server", T3CODE_CLIENT_DIR: "~/t3-client" },
      clientDirSwitch: null,
      homeDirectory: "/home/user",
      joinPath,
      resolvePath,
      readFileString: (path) => {
        assert.equal(path, "/home/user/t3-client/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "kwallet6" });
      },
    });

    assert.equal(preference, "kwallet6");
  });

  it("resolves a relative client directory against the working directory", () => {
    const preference = resolveEarlyLinuxPasswordStorePreference({
      env: { T3CODE_HOME: "/tmp/t3-server" },
      clientDirSwitch: "t3-client",
      homeDirectory: "/home/user",
      joinPath,
      resolvePath: (...segments) => NodePath.posix.resolve("/work", ...segments),
      readFileString: (path) => {
        assert.equal(path, "/work/t3-client/desktop-settings.json");
        return JSON.stringify({ linuxPasswordStore: "kwallet6" });
      },
    });

    assert.equal(preference, "kwallet6");
  });

  describe("resolveDisableFeaturesSwitch", () => {
    const hyprland = { XDG_CURRENT_DESKTOP: "Hyprland", XDG_SESSION_TYPE: "wayland" };
    const releaseCommits: Record<string, string> = {
      "0.48.0": "5ee35f914f921e5696030698e74fb5566a804768",
      "0.48.1": "29e2e59fdbab8ed2cc23a20e3c6043d5decb5cdc",
      "0.50.1": "4e242d086e20b32951fdc0ebcbfb4d41b5be8dcc",
    };
    const hyprctlVersion =
      (version: string, overrides: Record<string, unknown> = {}) =>
      () =>
        JSON.stringify({
          commit: releaseCommits[version] ?? "0123456789abcdef0123456789abcdef01234567",
          version,
          dirty: false,
          tag: `v${version}`,
          flags: [],
          ...overrides,
        });
    const brokenHyprland = {
      platform: "linux" as const,
      env: hyprland,
      ozonePlatform: "wayland",
      enableFeatures: null,
      disableFeatures: null,
      readHyprctlVersionJson: hyprctlVersion("0.48.1"),
    };

    it.each(["0.48.0"])("disables the color manager on Hyprland %s", (version) => {
      assert.equal(
        resolveDisableFeaturesSwitch({
          ...brokenHyprland,
          readHyprctlVersionJson: hyprctlVersion(version),
        }),
        "WebRtcAllowInputVolumeAdjustment,FontDataServiceLinux,WebAssemblyTrapHandler,WaylandWpColorManagerV1",
      );
    });

    it("disables the font data service and WebAssembly trap handler on every Linux session, keeping the user's list", () => {
      const session = { ...brokenHyprland, env: {}, ozonePlatform: "x11" };
      assert.equal(
        resolveDisableFeaturesSwitch(session),
        "WebRtcAllowInputVolumeAdjustment,FontDataServiceLinux,WebAssemblyTrapHandler",
      );
      assert.equal(
        resolveDisableFeaturesSwitch({ ...session, disableFeatures: "Foo" }),
        "Foo,WebRtcAllowInputVolumeAdjustment,FontDataServiceLinux,WebAssemblyTrapHandler",
      );
      assert.equal(
        resolveDisableFeaturesSwitch({
          ...session,
          enableFeatures: "FontDataServiceLinux,WebAssemblyTrapHandler",
        }),
        "WebRtcAllowInputVolumeAdjustment",
      );
    });
  });
});

describe("Linux device scale persistence failures", () => {
  const input = {
    env: { T3CODE_HOME: "/isolated" },
    clientDirSwitch: null,
    resolvePath: NodePath.posix.resolve,
    homeDirectory: "/home/user",
    joinPath: NodePath.posix.join,
  };

  it("restores scaling from the selected client directory", () => {
    const applied: Array<[string, string]> = [];
    restoreEarlyLinuxDeviceScaleFactor({
      ...input,
      clientDirSwitch: "/custom-client",
      commandLine: {
        hasSwitch: () => false,
        getSwitchValue: () => "",
        appendSwitch: (name, value) => {
          applied.push([name, value]);
        },
      },
      readFileString: (path) => {
        assert.equal(path, "/custom-client/linux-device-scale-factor");
        return "1.5";
      },
      writeFileString: () => assert.fail("restoring a scale should not write it"),
    });
    assert.deepEqual(applied, [["force-device-scale-factor", "1.5"]]);
  });

  it("keeps startup available with default scaling when saved state cannot be read", () => {
    const applied: Array<[string, string]> = [];
    restoreEarlyLinuxDeviceScaleFactor({
      ...input,
      commandLine: {
        hasSwitch: () => false,
        getSwitchValue: () => "",
        appendSwitch: (name, value) => applied.push([name, value]),
      },
      readFileString: () => {
        throw new Error("ENOENT");
      },
      writeFileString: () => {},
    });
    assert.deepEqual(applied, []);
  });
});
