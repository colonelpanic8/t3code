import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { AuthOrchestrationReadScope, type AuthMcpClientAccess } from "@t3tools/contracts/auth";
import { expect, it } from "@effect/vitest";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as FetchHttpClient from "effect/http/FetchHttpClient";

import { serveMember } from "../cluster/Clusters.testkit.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedPeerLinks from "./ManagedPeerLinks.ts";
import * as PeerLinks from "./PeerLinks.ts";
import {
  descriptorOf,
  layerLinkingEnvironment,
  linkTo,
  servePeer,
  type ServedPeer,
} from "./PeerLinks.testkit.ts";

const laptop = descriptorOf("fleet:laptop", "Laptop");
const box = descriptorOf("fleet:box", "Box");

/** Environment A, which keeps the links its managed peer links file at `path` lists. */
const makeA = (path: string) =>
  Effect.gen(function* () {
    const context = yield* layerLinkingEnvironment(laptop).pipe(Layer.build);
    const links = Context.get(context, PeerLinks.PeerLinks);
    return { links, reconcile: yield* reconcilerFor(path, links) };
  });

const reconcilerFor = (path: string, links: PeerLinks.PeerLinks["Service"]) =>
  Effect.gen(function* () {
    const config = yield* ServerConfig.ServerConfig.pipe(
      Effect.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-managed-peers-" })),
    );
    const managed = yield* ManagedPeerLinks.layer.pipe(
      Layer.provide(
        Layer.succeed(ServerConfig.ServerConfig, { ...config, managedPeerLinksPath: path }),
      ),
      Layer.provide(Layer.succeed(PeerLinks.PeerLinks, links)),
      Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
      Layer.build,
    );
    return Context.get(managed, ManagedPeerLinks.ManagedPeerLinks).reconcile;
  });

const enrollmentAt = (
  peer: Pick<ServedPeer, "auth">,
  scopes?: ReadonlyArray<typeof AuthOrchestrationReadScope>,
) =>
  peer.auth
    .createFleetEnrollment({
      ttl: Duration.days(365),
      label: "Fleet",
      ...(scopes === undefined ? {} : { scopes }),
    })
    .pipe(Effect.map((issued) => Redacted.value(issued.credential)));

it.effect("keeps the links a managed peer links file lists, and only those", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-managed-peers-file-" });
      const path = `${dir}/managed-peer-links.json`;
      const codePath = `${dir}/box-enrollment`;
      const b = yield* servePeer(box, Layer.empty);
      const a = yield* makeA(path);
      const writeLinks = (access: AuthMcpClientAccess | undefined) =>
        fs.writeFileString(
          path,
          JSON.stringify({
            version: 1,
            links:
              access === undefined
                ? []
                : [
                    {
                      environmentId: box.environmentId,
                      label: "Box",
                      urls: [b.url],
                      access,
                      pairingCode: { $file: codePath },
                    },
                  ],
          }),
        );

      // An enrollment without the scopes full access needs cannot make that link.
      yield* fs.writeFileString(codePath, yield* enrollmentAt(b, [AuthOrchestrationReadScope]));
      yield* writeLinks("full-access");
      const refused = yield* a.reconcile;
      expect(refused.linked).toEqual([]);
      expect(refused.failed.map((failure) => failure.environmentId)).toEqual([box.environmentId]);
      expect(yield* a.links.get(box.environmentId)).toEqual(Option.none());

      yield* fs.writeFileString(codePath, `${yield* enrollmentAt(b)}\n`);
      expect(yield* a.reconcile).toMatchObject({ linked: [box.environmentId], failed: [] });
      expect(Option.getOrThrow(yield* a.links.get(box.environmentId)).access).toBe("full-access");
      expect((yield* b.linkedSessions).map((session) => session.client.label)).toEqual([
        "T3 Code · Laptop",
      ]);

      // An unchanged entry with a fresh link is left as it is.
      expect(yield* a.reconcile).toMatchObject({ linked: [], unchanged: [box.environmentId] });

      // The enrollment is reusable, so a changed entry links again with it.
      yield* writeLinks("auto");
      expect(yield* a.reconcile).toMatchObject({ linked: [box.environmentId] });
      expect(Option.getOrThrow(yield* a.links.get(box.environmentId)).access).toBe("auto");

      // A file that cannot be read changes nothing.
      yield* fs.writeFileString(path, "{");
      expect((yield* a.reconcile).skipped).toContain("not a valid managed peer links file");
      expect(Option.isSome(yield* a.links.get(box.environmentId))).toBe(true);

      // Removing the entry unlinks it here.
      yield* writeLinks(undefined);
      expect(yield* a.reconcile).toMatchObject({ unlinked: [box.environmentId] });
      expect(yield* a.links.get(box.environmentId)).toEqual(Option.none());

      // A link made by hand is not the file's to remove.
      yield* linkTo(a.links, b);
      expect(yield* a.reconcile).toMatchObject({ unlinked: [] });
      expect(Option.isSome(yield* a.links.get(box.environmentId))).toBe(true);
    }),
  ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer))),
);

it.live(
  "a trust cluster takes over the file's link, and the file makes it again if that ends",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const dir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-managed-peers-cluster-" });
        const path = `${dir}/managed-peer-links.json`;
        const [a, b] = yield* Effect.all([serveMember(laptop), serveMember(box)]);
        const pairingCode = yield* enrollmentAt(b);
        const listWith = (access: AuthMcpClientAccess) =>
          fs.writeFileString(
            path,
            JSON.stringify({
              version: 1,
              links: [
                {
                  environmentId: box.environmentId,
                  label: "Box",
                  urls: [b.url],
                  access,
                  pairingCode,
                },
              ],
            }),
          );
        const applyFile = yield* reconcilerFor(path, a.links);
        const accessOf = a.links
          .get(box.environmentId)
          .pipe(Effect.map((link) => Option.getOrThrow(link).access));
        const via = Effect.gen(function* () {
          const [own] = yield* a.clusters.reports(cluster);
          return own?.reaches.map((reach) => reach.via);
        });

        yield* listWith("full-access");
        expect(yield* applyFile).toMatchObject({ linked: [box.environmentId], failed: [] });
        const { cluster } = yield* a.clusters.create({ name: "personal" });
        const invite = yield* a.clusters.invite({
          cluster,
          kind: "server",
          serve: true,
          reach: true,
          admit: false,
          access: "full-access",
        });

        // A member that offers less than the file's link gives leaves that link in place.
        yield* b.clusters.join({ invite: invite.token, offer: "read-only" });
        yield* a.clusters.reconcile;
        expect(yield* via).toEqual(["fleet"]);
        expect(yield* accessOf).toBe("full-access");

        yield* b.clusters.configure({ cluster, offer: "full-access" });
        yield* b.clusters.reconcile;
        yield* a.clusters.reconcile;
        expect(yield* via).toEqual(["cluster"]);
        expect(yield* accessOf).toBe("full-access");
        // The file's session there ended with its link.
        expect((yield* b.linkSessions).map((session) => session.client.label)).toEqual([
          "T3 Code · Laptop · personal",
        ]);

        // Neither side takes it back from the other.
        const settled = yield* a.links.tokenNames;
        expect(yield* applyFile).toMatchObject({ linked: [], unlinked: [], failed: [] });
        yield* a.clusters.reconcile;
        expect(yield* a.links.tokenNames).toEqual(settled);

        yield* a.clusters.leave(cluster);
        expect(yield* a.links.get(box.environmentId)).toEqual(Option.none());
        expect(yield* applyFile).toMatchObject({ linked: [box.environmentId], failed: [] });
        expect(yield* accessOf).toBe("full-access");
      }),
    ).pipe(
      Effect.provide(
        Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer, FetchHttpClient.layer),
      ),
    ),
);
