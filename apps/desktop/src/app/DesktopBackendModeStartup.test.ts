import * as NodePath from "@effect/platform-node/NodePath";
import { assert, describe, it } from "@effect/vitest";
import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import { ChildProcessSpawner } from "effect/process";
import * as ElectronApp from "../electron/ElectronApp.ts";
import * as ElectronDialog from "../electron/ElectronDialog.ts";
import * as DesktopAppSettings from "../settings/DesktopAppSettings.ts";
import { decideDesktopBackendMode } from "./DesktopApp.ts";
import * as DesktopBackendMode from "./DesktopBackendMode.ts";
import * as DesktopEnvironment from "./DesktopEnvironment.ts";
import * as DesktopRunningLocalServers from "./DesktopRunningLocalServers.ts";
import * as DesktopShutdown from "./DesktopShutdown.ts";
import * as DesktopState from "./DesktopState.ts";
describe("desktop backend mode startup", () => {
  it.effect("reports invalid backend-mode launch arguments as fatal startup errors", () =>
    Effect.gen(function* () {
      const quitCount = yield* Ref.make(0);
      const shownErrors = yield* Ref.make<
        readonly {
          title: string;
          content: string;
        }[]
      >([]);
      const layer = Layer.mergeAll(
        DesktopBackendMode.layerTest(["electron", "--backend-mode=invalid"]).pipe(
          Layer.provide(DesktopAppSettings.layerTest()),
        ),
        Layer.succeed(
          DesktopEnvironment.DesktopEnvironment,
          DesktopEnvironment.DesktopEnvironment.of({
            isDevelopment: false,
          } as DesktopEnvironment.DesktopEnvironment["Service"]),
        ),
        Layer.effect(
          DesktopRunningLocalServers.DesktopRunningLocalServers,
          DesktopRunningLocalServers.make({
            runtimeDir: "/test/.t3/userdata",
            stateDir: "/test/.t3/userdata",
            pairStorageArgs: ["--base-dir", "/test/.t3"],
            backendEntryPath: "/bundle/apps/server/dist/bin.mjs",
            backendCwd: "/home/user",
            executablePath: "/bundle/electron",
            bundledServerVersion: "0.0.0",
            runsOwnBackend: Effect.succeed(true),
            probeEnvironment: () => Effect.succeed(null),
          }),
        ).pipe(
          Layer.provide(
            Layer.mergeAll(
              FileSystem.layerNoop({}),
              NodePath.layer,
              Layer.succeed(
                ChildProcessSpawner.ChildProcessSpawner,
                ChildProcessSpawner.make(() => Effect.die("unexpected pairing command")),
              ),
            ),
          ),
        ),
        DesktopShutdown.layer,
        DesktopState.layer,
        Layer.succeed(ElectronApp.ElectronApp, {
          metadata: Effect.die("unexpected metadata read"),
          name: Effect.succeed("T3 Code"),
          systemLocale: Effect.succeed("en-US"),
          preferredSystemLanguages: Effect.succeed(["en-US"]),
          whenReady: Effect.void,
          requestSingleInstanceLock: () => Effect.succeed(true),
          quit: Ref.update(quitCount, (count) => count + 1),
          exit: () => Effect.void,
          relaunch: () => Effect.void,
          setPath: () => Effect.void,
          setName: () => Effect.void,
          setAboutPanelOptions: () => Effect.void,
          setAppUserModelId: () => Effect.void,
          getAppMetrics: Effect.succeed([]),
          setAsDefaultProtocolClient: () => Effect.succeed(true),
          setDesktopName: () => Effect.void,
          setDockIcon: () => Effect.void,
          appendCommandLineSwitch: () => Effect.void,
          onBeforeQuitForUpdate: () => Effect.void,
          removeCommandLineSwitch: () => Effect.void,
          on: () => Effect.void,
        } satisfies ElectronApp.ElectronApp["Service"]),
        Layer.succeed(ElectronDialog.ElectronDialog, {
          pickFolder: () => Effect.succeedNone,
          pickFiles: () => Effect.succeed([]),
          showMessageBox: () => Effect.die("unexpected message box"),
          showMessageBoxSync: () => Effect.succeed(0),
          showErrorBox: (title, content) =>
            Ref.update(shownErrors, (errors) => [...errors, { title, content }]),
        } satisfies ElectronDialog.ElectronDialog["Service"]),
      );
      yield* Effect.gen(function* () {
        const exit = yield* Effect.exit(decideDesktopBackendMode);
        assert(Exit.isFailure(exit));
        const failure = Cause.findErrorOption(exit.cause);
        assert(Option.isSome(failure));
        assert(
          DesktopBackendMode.isDesktopBackendModeArgumentError(failure.value),
          "expected the original backend mode argument error",
        );
        const errors = yield* Ref.get(shownErrors);
        assert.equal(errors.length, 1);
        assert.equal(errors[0]?.title, "T3 Code failed to start");
        assert.include(errors[0]?.content ?? "", "Stage: backendMode");
        assert.include(errors[0]?.content ?? "", 'Invalid --backend-mode value "invalid"');
        assert.equal(yield* Ref.get(quitCount), 1);
        const state = yield* DesktopState.DesktopState;
        assert.isTrue(yield* Ref.get(state.quitting));
      }).pipe(Effect.provide(layer));
    }),
  );
});
