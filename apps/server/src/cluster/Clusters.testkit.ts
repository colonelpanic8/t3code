import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ClusterId, ClusterStatusReport } from "@t3tools/contracts/cluster";
import type { ExecutionEnvironmentDescriptor } from "@t3tools/contracts/environment";
import { EnvironmentHttpApi } from "@t3tools/contracts/environmentHttp";
import type { ManagedPolicyDocument } from "@t3tools/contracts/managedPolicy";
import {
  clusterMemberKeyOf,
  clusterRecordIdOf,
  generateClusterPrivateKey,
  signClusterRecordNow,
  softwareClusterSigner,
} from "@t3tools/shared/cluster";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as McpOAuthHttp from "../auth/mcpOAuthHttp.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ClusterAccess from "./ClusterAccess.ts";
import * as ClusterHttp from "./http.ts";
import * as Clusters from "./Clusters.ts";
import * as ClustersFile from "./ClustersFile.ts";

class MemberTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth)
  .add(EnvironmentHttpApi.groups.cluster) {}

const ClusterClientApi = HttpApi.make(EnvironmentHttpApi.identifier)
  .add(EnvironmentHttpApi.groups.cluster)
  .annotateMerge(EnvironmentHttpApi.annotations);

/**
 * A whole environment on a socket of its own: its database, secret store, sessions, links and
 * clusters, answering its descriptor and the cluster routes as a running server does.
 */
export const serveMember = (
  descriptor: ExecutionEnvironmentDescriptor,
  policy?: ManagedPolicyDocument,
) =>
  Effect.gen(function* () {
    const server = yield* Layer.build(Layer.fresh(NodeHttpServer.layerTest));
    const address = Context.get(server, HttpServer.HttpServer).address;
    if (address._tag === "UnixPathAddress") return yield* Effect.die("expected a TCP address");
    const url = `http://127.0.0.1:${address.port}`;
    const context = yield* Layer.build(
      Layer.mergeAll(ClusterAccess.layer, ClustersFile.layer).pipe(
        Layer.provideMerge(Clusters.layer),
        Layer.provide(Layer.succeed(Clusters.AdvertisedUrls, Effect.succeed([url]))),
        Layer.provideMerge(PeerLinks.layer),
        Layer.provide(FetchHttpClient.layer),
        // Members here are served on 127.0.0.1, so only `localhost` stands for this machine.
        Layer.provide(Layer.succeed(PeerLinks.LoopbackHost, (host) => host === "localhost")),
        Layer.provideMerge(EnvironmentAuth.layer),
        Layer.provide(ManagedPolicy.layerTest(policy)),
        Layer.provideMerge(ServerSettings.layerTest()),
        Layer.provideMerge(Sqlite.layerMemory),
        Layer.provideMerge(ServerSecretStore.layer),
        Layer.provideMerge(
          Layer.succeed(ServerEnvironment.ServerEnvironment, {
            getEnvironmentId: Effect.succeed(descriptor.environmentId),
            getDescriptor: Effect.succeed(descriptor),
          }),
        ),
        Layer.provideMerge(ServerEnvironment.layerIdentity),
        Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-cluster-member-" })),
        Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        Layer.fresh,
      ),
    );
    const provided = Layer.succeedContext(context);
    const layerRoutes = HttpApiBuilder.layer(MemberTestApi).pipe(
      Layer.provide(
        McpOAuthHttp.layerWithLinkState(() => Effect.succeed({ linked: false })).pipe(
          Layer.provide(McpOAuth.layer),
        ),
      ),
      Layer.provide(ClusterHttp.layer),
      Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
      Layer.provide(AuthHttp.layerAuthenticatedAuth),
      Layer.provide(provided),
    );
    yield* HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provide(provided),
      Layer.provide(Layer.succeedContext(server)),
      Layer.fresh,
      Layer.build,
    );
    const auth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
    return {
      url,
      descriptor,
      auth,
      clusters: Context.get(context, Clusters.Clusters),
      access: Context.get(context, ClusterAccess.ClusterAccess),
      file: Context.get(context, ClustersFile.ClustersFile),
      links: Context.get(context, PeerLinks.PeerLinks),
      /** The links other members hold here, as Sharing & access lists them. */
      linkSessions: auth
        .listSessions()
        .pipe(
          Effect.map((sessions) =>
            sessions.filter((session) =>
              session.client.label?.startsWith(PeerLinks.LINK_CLIENT_NAME_PREFIX),
            ),
          ),
        ),
    };
  });

export type ServedMember = Effect.Success<ReturnType<typeof serveMember>>;

/**
 * A client device: a key and the requests it signs. It joins and asks members for access over
 * HTTP as an app would, holding nothing but its key and the records it was given.
 */
export const makeClientDevice = (label: string) =>
  Effect.gen(function* () {
    const signer = softwareClusterSigner(generateClusterPrivateKey());
    const key = clusterMemberKeyOf(signer.publicJwk);
    const http = yield* HttpClient.HttpClient;
    let records: ReadonlyArray<string> = [];
    let jti = 0;
    const apiFor = (member: ServedMember) =>
      HttpApiClient.make(ClusterClientApi, { baseUrl: member.url }).pipe(
        Effect.provideService(HttpClient.HttpClient, http),
      );
    const request = Effect.fnUntraced(function* (
      cluster: ClusterId,
      audience: EnvironmentId,
      body: Record<string, unknown>,
    ) {
      const now = yield* DateTime.now;
      jti += 1;
      const id = `${label}-${jti}`;
      return {
        jti: id,
        request: signClusterRecordNow(signer, {
          ...body,
          cluster,
          aud: audience,
          iat: Math.floor(now.epochMilliseconds / 1_000),
          jti: id,
        }),
      };
    });
    return {
      key,
      signer,
      join: Effect.fnUntraced(function* (
        member: ServedMember,
        invite: { readonly cluster: ClusterId; readonly secret: string },
      ) {
        const api = yield* apiFor(member);
        const signed = yield* request(invite.cluster, member.descriptor.environmentId, {
          t: "join",
          secret: invite.secret,
          kind: "client",
          label,
          serve: false,
          reach: true,
          admit: false,
        });
        const joined = yield* api.cluster.join({ payload: { request: signed.request } });
        records = [joined.admission, ...joined.records];
        return joined;
      }),
      /** Sends `status` as a report; leave it out to sync as a member from before reports. */
      sync: Effect.fnUntraced(function* (
        member: ServedMember,
        cluster: ClusterId,
        status?: ClusterStatusReport,
      ) {
        const api = yield* apiFor(member);
        const signed = yield* request(cluster, member.descriptor.environmentId, {
          t: "sync",
          ...(status === undefined ? {} : { status }),
        });
        const answer = yield* api.cluster.sync({
          payload: { request: signed.request, have: records.map(clusterRecordIdOf), records },
        });
        records = [...records, ...answer.records];
        return answer;
      }),
      exchange: Effect.fnUntraced(function* (member: ServedMember, cluster: ClusterId) {
        const api = yield* apiFor(member);
        const signed = yield* request(cluster, member.descriptor.environmentId, {
          t: "exchange",
          label,
        });
        const answer = yield* api.cluster.exchange({
          payload: { request: signed.request, records },
        });
        return { jti: signed.jti, response: answer.response };
      }),
    };
  });
