import { mSource, msg, part, plural } from "gt-i18n";
import type { M } from "gt-i18n";

import type {
  ClusterOutsider,
  ClusterOverview,
  ClusterOverviewMember,
  ClusterReachKind,
} from "./overview.ts";

export interface ClusterReachKindText {
  readonly label: string;
  /** For the legend. */
  readonly description: string;
  /** For one connection's details. */
  readonly detail: string;
}

/** What each kind of cell in the reach grid means. */
export function clusterReachKindText(
  kind: ClusterReachKind,
  resolve: M = mSource,
): ClusterReachKindText {
  switch (kind) {
    case "cluster":
      return {
        label: resolve(msg("From the cluster")),
        description: resolve(
          msg("Made from membership. Renews as it's used and is reissued if it lapses."),
        ),
        detail: resolve(msg("Renews as it's used. Reissued from membership if it lapses.")),
      };
    case "fleet":
      return {
        label: resolve(msg("From your fleet file")),
        description: resolve(
          msg("Set up by your dotfiles. The cluster leaves it alone and stands by."),
        ),
        detail: resolve(
          msg("Kept by your fleet file. The cluster takes over if the fleet entry goes away."),
        ),
      };
    case "manual":
      return {
        label: resolve(msg("Linked by hand")),
        description: resolve(
          msg("Made with a pairing code. The cluster leaves it alone and stands by."),
        ),
        detail: resolve(msg("Made with a pairing code. The cluster takes over if it's removed.")),
      };
    case "waiting":
      return {
        label: resolve(msg({ context: "a cluster connection not made yet" })`Waiting`),
        description: resolve(msg("A member that hasn't answered yet. Connects when it does.")),
        detail: resolve(msg("Not connected yet. Connects when the member answers.")),
      };
    case "unknown":
      return {
        label: resolve(msg({ context: "a cluster connection nobody has reported" })`Unknown`),
        description: resolve(
          msg("A member that doesn't say what it holds, such as one on an older version."),
        ),
        detail: resolve(
          msg(
            "This member doesn't say what it holds. It may run a T3 Code version from before connection reports.",
          ),
        ),
      };
  }
}

/** What a member does in its cluster, as short words. */
export function clusterRoleWords(
  member: Pick<ClusterOverviewMember, "serve" | "reach" | "admit">,
  resolve: M = mSource,
): ReadonlyArray<{ readonly role: "serve" | "reach" | "admit"; readonly text: string }> {
  return [
    ...(member.serve
      ? [{ role: "serve" as const, text: resolve(msg({ context: "cluster role" })`Serves`) }]
      : []),
    ...(member.reach
      ? [{ role: "reach" as const, text: resolve(msg({ context: "cluster role" })`Reaches`) }]
      : []),
    ...(member.admit
      ? [{ role: "admit" as const, text: resolve(msg({ context: "cluster role" })`Can admit`) }]
      : []),
  ];
}

/** How many machines and devices are in a cluster. */
export function clusterMemberCountText(overview: ClusterOverview, resolve: M = mSource): string {
  const machines = overview.members.filter((member) => member.kind === "server").length;
  const devices = overview.members.length - machines;
  const machineText = resolve(
    msg`${plural(
      { count: machines },
      {
        one: part`${{ count: machines }} machine`,
        other: part`${{ count: machines }} machines`,
      },
    )}`,
  );
  if (devices === 0) return machineText;
  const deviceText = resolve(
    msg`${plural(
      { count: devices },
      {
        one: part`${{ count: devices }} device`,
        other: part`${{ count: devices }} devices`,
      },
    )}`,
  );
  return resolve(
    msg({ context: "machines and devices in a cluster, such as 5 machines, 1 device" })`${{
      machines: machineText,
    }}, ${{ devices: deviceText }}`,
  );
}

/** Where an environment outside the cluster is reached from, in a sentence or two. */
export function clusterOutsiderText(outsider: ClusterOutsider, resolve: M = mSource): string {
  const sentences: Array<string> = [];
  const servers = outsider.seenBy.filter(({ member }) => !member.isDevice);
  const onDevice = outsider.seenBy.some(({ member }) => member.isDevice);
  if (servers.length === 0 && onDevice) {
    sentences.push(resolve(msg("Saved on this device only.")));
  }
  for (const via of ["fleet", "manual", "cluster"] as const) {
    const from = servers.filter(({ reach }) => reach.via === via);
    const [only] = from;
    if (only === undefined) continue;
    const name = only.member.label;
    const count = from.length;
    if (via === "fleet") {
      sentences.push(
        resolve(
          count === 1
            ? msg`A fleet link from ${{ name }}.`
            : msg`${plural(
                { count },
                {
                  one: part`Fleet links from ${{ count }} member.`,
                  other: part`Fleet links from ${{ count }} members.`,
                },
              )}`,
        ),
      );
    } else if (via === "manual") {
      sentences.push(
        resolve(
          count === 1
            ? msg`Linked by hand from ${{ name }}.`
            : msg`${plural(
                { count },
                {
                  one: part`Linked by hand from ${{ count }} member.`,
                  other: part`Linked by hand from ${{ count }} members.`,
                },
              )}`,
        ),
      );
    } else {
      sentences.push(
        resolve(
          count === 1
            ? msg`Linked from ${{ name }} through another cluster.`
            : msg`${plural(
                { count },
                {
                  one: part`Linked from ${{ count }} member through another cluster.`,
                  other: part`Linked from ${{ count }} members through another cluster.`,
                },
              )}`,
        ),
      );
    }
  }
  if (servers.length > 0 && onDevice) sentences.push(resolve(msg("Saved on this device too.")));
  if (outsider.seenBy.some(({ reach }) => reach.failing === true)) {
    sentences.push(
      resolve(msg({ context: "an environment that does not answer" })`Not answering.`),
    );
  }
  return sentences.join(" ");
}
