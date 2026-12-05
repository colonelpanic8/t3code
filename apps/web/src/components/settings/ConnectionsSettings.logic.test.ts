import {
  BearerConnectionTarget,
  PrimaryConnectionTarget,
  type ConnectionCatalogEntry,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { DesktopUpdateState } from "@t3tools/contracts/ipc";
import type { RunningLocalServer } from "@t3tools/contracts/localServerDiscovery";
import * as Option from "effect/Option";
import { describe, expect, it } from "vite-plus/test";
import {
  isServerNetworkAccessible,
  resolveLocalVersionStatusLabel,
  selectLocalServerPairingCandidates,
} from "./ConnectionsSettings.logic";

describe("selectLocalServerPairingCandidates", () => {
  const server = {
    environmentId: EnvironmentId.make("environment-local"),
    label: "Local server",
    httpBaseUrl: "http://127.0.0.1:3773/",
    pid: 1234,
    serverVersion: "0.0.1",
    pairing: "available",
  } satisfies RunningLocalServer;
  const savedEnvironment = (
    phase: "connected" | "reconnecting" | "error",
    target: ConnectionCatalogEntry["target"] = new BearerConnectionTarget({
      environmentId: server.environmentId,
      label: server.label,
      connectionId: `bearer:${server.environmentId}`,
    }),
  ) => ({
    environmentId: server.environmentId,
    entry: {
      target,
      profile: Option.none(),
      enabled: true,
    },
    connection: {
      phase,
      error: null,
      traceId: null,
    },
  });
  it("offers pairing again only once the saved connection has failed", () => {
    expect(selectLocalServerPairingCandidates([server], [])).toEqual([
      {
        server,
        status: "pair",
      },
    ]);
    expect(
      selectLocalServerPairingCandidates([server], [savedEnvironment("reconnecting")]),
    ).toEqual([
      {
        server,
        status: "paired",
      },
    ]);
    expect(selectLocalServerPairingCandidates([server], [savedEnvironment("error")])).toEqual([
      {
        server,
        status: "pair-again",
      },
    ]);
  });
  it("does not offer pairing with a server running a different version", () => {
    const mismatched = {
      ...server,
      pairing: "version-mismatch",
    } satisfies RunningLocalServer;
    expect(selectLocalServerPairingCandidates([mismatched], [])).toEqual([
      {
        server: mismatched,
        status: "version-mismatch",
      },
    ]);
  });
  it("never offers this machine's own environment", () => {
    const primary = savedEnvironment(
      "connected",
      new PrimaryConnectionTarget({
        environmentId: server.environmentId,
        label: server.label,
        httpBaseUrl: server.httpBaseUrl,
        wsBaseUrl: "ws://127.0.0.1:3773/",
      }),
    );
    expect(selectLocalServerPairingCandidates([server], [primary])).toEqual([]);
  });
});

describe("isServerNetworkAccessible", () => {
  const served = [{ kind: "tailnet", httpBaseUrl: "https://host.example.ts.net:8443/" }] as const;
  it.each([
    { authPolicy: "remote-reachable", directEndpoints: undefined, expected: true },
    { authPolicy: "loopback-browser", directEndpoints: undefined, expected: false },
    { authPolicy: "loopback-browser", directEndpoints: served, expected: true },
  ] as const)("$authPolicy with $directEndpoints.length endpoints", (row) => {
    expect(isServerNetworkAccessible(row)).toBe(row.expected);
  });
});

describe("resolveLocalVersionStatusLabel", () => {
  const baseState: DesktopUpdateState = {
    enabled: true,
    channel: "latest",
    status: "up-to-date",
    currentVersion: "0.1.16",
    hostArch: "arm64",
    appArch: "arm64",
    runningUnderArm64Translation: false,
    availableVersion: null,
    downloadedVersion: null,
    downloadPercent: null,
    checkedAt: "2026-12-17T00:00:00.000Z",
    message: null,
    errorContext: null,
    canRetry: false,
    releaseNotes: [],
    omittedReleaseCount: 0,
  };

  it.each([
    { errorContext: "check", availableVersion: null, expected: "Could not check for updates" },
    { errorContext: "download", availableVersion: null, expected: "Update failed" },
    { errorContext: "download", availableVersion: "0.1.17", expected: "Update 0.1.17 available" },
  ] as const)("labels a failed $errorContext with $availableVersion", (row) => {
    expect(
      resolveLocalVersionStatusLabel({
        ...baseState,
        status: "error",
        errorContext: row.errorContext,
        availableVersion: row.availableVersion,
        canRetry: row.availableVersion !== null,
      }),
    ).toBe(row.expected);
  });
});
