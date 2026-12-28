import type {
  EnvironmentProject,
  EnvironmentShellStatus,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import type { EnvironmentConnectionPhase } from "@t3tools/client-runtime/connection";
import { buildProjectGroups } from "@t3tools/client-runtime/state/project-grouping";
import type { EnvironmentId, ProjectId } from "@t3tools/contracts/baseSchemas";
import { msg, mSource } from "gt-react-native";

import type { MessageResolver } from "../../i18n/messages";
import { scopedProjectKey } from "../../lib/scopedEntities";
import type { WorkspaceState } from "../../state/workspaceModel";

export interface NewTaskPickerEnvironment {
  readonly environmentId: EnvironmentId;
  readonly environmentLabel: string;
}

export interface NewTaskEnvironmentItem extends NewTaskPickerEnvironment {
  readonly projectCount: number;
}

export interface NewTaskProjectItem {
  readonly environmentId: EnvironmentId;
  readonly id: ProjectId;
  readonly key: string;
  readonly title: string;
  readonly workspaceRoot: string;
}

export function deriveNewTaskProjectPickerEmptyState(
  input: {
    readonly environment: {
      readonly connectionState: EnvironmentConnectionPhase;
      readonly connectionError: string | null;
    } | null;
    readonly networkOffline: boolean;
    readonly shellStatus: EnvironmentShellStatus;
    readonly shellError: string | null;
    readonly hasShellSnapshot: boolean;
  },
  resolve: MessageResolver = mSource,
): {
  readonly title: string;
  readonly detail: string;
  readonly loading: boolean;
} {
  const connectionUnavailable =
    input.environment === null ||
    input.networkOffline ||
    input.environment.connectionState === "available" ||
    input.environment.connectionState === "offline" ||
    input.environment.connectionState === "error" ||
    input.environment.connectionState === "unsupported";

  if (connectionUnavailable && !input.hasShellSnapshot) {
    return {
      title:
        input.environment?.connectionState === "unsupported"
          ? resolve(msg("Client not supported"))
          : resolve(msg("Environment unavailable")),
      detail:
        input.environment?.connectionError ??
        input.shellError ??
        resolve(
          msg(
            "The saved environment is offline. Check the URL or start the environment, then retry.",
          ),
        ),
      loading: false,
    };
  }

  if (input.shellError !== null && !input.hasShellSnapshot) {
    // The connection itself can stay healthy while the shell subscription
    // fails. Without this branch the picker spins on resolve(msg("Loading projects")) and
    // never reports why no project ever arrives.
    return {
      title: resolve(msg("Could not load projects")),
      detail: input.shellError,
      loading: false,
    };
  }

  if (!input.hasShellSnapshot) {
    return {
      title:
        input.shellStatus === "synchronizing"
          ? resolve(msg("Loading projects"))
          : resolve(msg("Connecting to environment")),
      detail: resolve(msg("Loading projects from the selected environment.")),
      loading: true,
    };
  }

  return {
    title: resolve(msg("No projects found")),
    detail: resolve(msg("The selected environment did not report any projects.")),
    loading: false,
  };
}

export type NewTaskProjectPickerAction = "none" | "add-environment" | "add-project";

export function deriveNewTaskProjectPickerAction(input: {
  readonly hasSelectedEnvironment: boolean;
  readonly canAddProject: boolean;
  readonly loading: boolean;
}): NewTaskProjectPickerAction {
  if (input.loading) {
    return "none";
  }
  if (input.canAddProject) {
    return "add-project";
  }
  // Adding another connection is only useful when no environment was chosen.
  // Once one is selected the offer contradicts the screen the user is on, and
  // adding a project needs that environment to be reachable first.
  return input.hasSelectedEnvironment ? "none" : "add-environment";
}

export function deriveNewTaskPickerEmptyState(
  catalogState: WorkspaceState,
  resolve: MessageResolver = mSource,
): {
  readonly title: string;
  readonly detail: string;
  readonly loading: boolean;
} {
  if (catalogState.isLoadingConnections) {
    return {
      title: resolve(msg("Loading environments")),
      detail: resolve(msg("Checking saved environments on this device.")),
      loading: true,
    };
  }

  if (!catalogState.hasConnections) {
    return {
      title: resolve(msg("No environments connected")),
      detail: resolve(msg("Add an environment before creating a task.")),
      loading: false,
    };
  }

  if (
    (catalogState.connectionState === "available" ||
      catalogState.connectionState === "offline" ||
      catalogState.connectionState === "error" ||
      catalogState.connectionState === "unsupported") &&
    !catalogState.hasLoadedShellSnapshot
  ) {
    return {
      title:
        catalogState.connectionState === "unsupported"
          ? resolve(msg("Client not supported"))
          : resolve(msg("Environment unavailable")),
      detail:
        catalogState.connectionError ??
        catalogState.shellSnapshotError ??
        resolve(
          msg(
            "The saved environment is offline. Check the URL or start the environment, then retry.",
          ),
        ),
      loading: false,
    };
  }

  if (catalogState.shellSnapshotError !== null && !catalogState.hasLoadedShellSnapshot) {
    return {
      title: resolve(msg("Could not load projects")),
      detail: catalogState.shellSnapshotError,
      loading: false,
    };
  }

  if (
    !catalogState.hasLoadedShellSnapshot &&
    (catalogState.hasConnectingEnvironment ||
      catalogState.hasPendingShellSnapshot ||
      catalogState.hasReadyEnvironment)
  ) {
    return {
      title: catalogState.hasPendingShellSnapshot
        ? resolve(msg("Loading projects"))
        : resolve(msg("Connecting to environment")),
      detail: resolve(msg("Loading projects from the saved environment.")),
      loading: true,
    };
  }

  return {
    title: resolve(msg("No projects found")),
    detail: resolve(msg("The connected environment did not report any projects.")),
    loading: false,
  };
}

export function buildNewTaskProjectItems(input: {
  readonly environmentId: EnvironmentId;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
}): ReadonlyArray<NewTaskProjectItem> {
  const environmentProjects = input.projects.filter(
    (project) => project.environmentId === input.environmentId,
  );
  const environmentThreads = input.threads.filter(
    (thread) => thread.environmentId === input.environmentId,
  );

  const latestThreadActivityByProject = new Map<string, number>();
  for (const thread of environmentThreads) {
    const projectKey = scopedProjectKey(thread.environmentId, thread.projectId);
    const activityAt = Date.parse(thread.updatedAt ?? thread.createdAt);
    latestThreadActivityByProject.set(
      projectKey,
      Math.max(
        latestThreadActivityByProject.get(projectKey) ?? Number.NEGATIVE_INFINITY,
        activityAt,
      ),
    );
  }

  return buildProjectGroups({
    projects: environmentProjects,
    settings: {
      sidebarProjectGroupingMode: "repository",
      sidebarProjectGroupingOverrides: {},
    },
  })
    .map((group) => {
      const projectsByActivity = group.members.map(({ project }) => ({
        project,
        latestActivityAt:
          latestThreadActivityByProject.get(scopedProjectKey(project.environmentId, project.id)) ??
          Date.parse(project.updatedAt),
      }));
      const selected = projectsByActivity.reduce((latest, candidate) =>
        candidate.latestActivityAt > latest.latestActivityAt ? candidate : latest,
      );
      return {
        item: {
          environmentId: selected.project.environmentId,
          id: selected.project.id,
          key: group.key,
          title: group.label,
          workspaceRoot: selected.project.workspaceRoot,
        },
        latestActivityAt: selected.latestActivityAt,
      };
    })
    .sort((left, right) => right.latestActivityAt - left.latestActivityAt)
    .map(({ item }) => item);
}

export function buildNewTaskEnvironmentItems(input: {
  readonly environments: ReadonlyArray<NewTaskPickerEnvironment>;
  readonly projects: ReadonlyArray<EnvironmentProject>;
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  /** Environments listed even without projects, because they can start one without a project. */
  readonly scratchEnvironmentIds?: ReadonlySet<EnvironmentId>;
}): ReadonlyArray<NewTaskEnvironmentItem> {
  return input.environments.flatMap((environment): ReadonlyArray<NewTaskEnvironmentItem> => {
    const projectCount = buildNewTaskProjectItems({
      environmentId: environment.environmentId,
      projects: input.projects,
      threads: input.threads,
    }).length;
    return projectCount > 0 || input.scratchEnvironmentIds?.has(environment.environmentId)
      ? [{ ...environment, projectCount }]
      : [];
  });
}
