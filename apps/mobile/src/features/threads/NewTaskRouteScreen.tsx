import { NewTaskEnvironmentRouteScreen } from "./NewTaskEnvironmentRouteScreen";
import { isDraftThreadRoute } from "./thread-route-state";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { T, useGT, useMessages, plural, part } from "gt-react-native";
import * as Dialog from "../../components/ui/Dialog";
import { AppActivityIndicator } from "../../components/ui/AppActivityIndicator";
import { NavigationRow } from "../../components/ui/NavigationRow";
import { AppBar } from "../../components/ui/AppBar";
import {
  StackActions,
  useFocusEffect,
  useIsFocused,
  useNavigation,
  type StaticScreenProps,
} from "@react-navigation/native";
import { SymbolView } from "../../components/ui/AppSymbol";
import { canCreateProjectInEnvironment } from "@t3tools/client-runtime/operations/projects";
import { groupIconFallbacks } from "@t3tools/client-runtime/state/project-grouping";
import { isScratchProject } from "@t3tools/client-runtime/state/projects";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import { EnvironmentShells, type EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Platform, Pressable, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { cn } from "../../lib/cn";
import { scopedProjectKey } from "../../lib/scopedEntities";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { Button } from "../../components/ui/Button";
import { ScreenScrollView as ScrollView } from "../../components/ui/ScreenScrollView";
import { AppText as Text } from "../../components/ui/AppText";
import { ProjectFavicon } from "../../components/ProjectFavicon";
import { useProjects, useServerConfigs } from "../../state/entities";
import { readNewThreadProject } from "../../state/new-thread-project";
import { projectEnvironment } from "../../state/projects";
import { useEnvironmentShellAvailability } from "../../state/shell";
import { useAtomCommand } from "../../state/use-atom-command";
import { retargetSavedNewTaskDraft } from "../../state/use-composer-drafts";
import { useWorkspaceState } from "../../state/workspace";

import { useIncomingShare } from "../sharing/IncomingShareProvider";
import { useNewTaskFlow } from "./new-task-flow-provider";
import { filterProjectScopes } from "./new-task-project-selection";
import {
  deriveNewTaskProjectPickerAction,
  deriveNewTaskProjectPickerEmptyState,
} from "./newTaskPicker";
import { useSelectWorkspaceDetail } from "../layout/workspace/useSelectWorkspaceDetail";

type NewTaskRouteParams = {
  readonly environmentId?: string | string[];
  readonly incomingShareId?: string | string[];
  /** An existing draft whose project is gone; the chosen project takes it over. */
  readonly draftId?: string | string[];
  readonly prompt?: string | string[];
  readonly repo?: string | string[];
  readonly pr?: string | string[];
  readonly provider?: string | string[];
  readonly model?: string | string[];
};

function NewTaskHeader(props: {
  readonly title: string;
  readonly subtitle: string | null;
  readonly canAddProject: boolean;
  readonly onAddProject: () => void;
  readonly searchText: string;
  readonly onSearchTextChange: (text: string) => void;
}) {
  const gt = useGT();
  const navigation = useNavigation();
  const goBack = () => {
    if (navigation.canGoBack()) navigation.goBack();
    else navigation.getParent()?.goBack();
  };
  return (
    <>
      <AppBar
        title={props.title}
        subtitle={props.subtitle ?? undefined}
        hideBottomBorder
        onBack={goBack}
        actions={
          props.canAddProject
            ? [
                {
                  accessibilityLabel: gt`Add project`,
                  icon: "plus",
                  onPress: props.onAddProject,
                },
              ]
            : []
        }
        search={{
          value: props.searchText,
          onChangeText: props.onSearchTextChange,
          placeholder: gt`Search projects`,
        }}
      />
    </>
  );
}

export function NewTaskRouteScreen(props: StaticScreenProps<NewTaskRouteParams | undefined>) {
  return props.route.params?.environmentId ? (
    <NewTaskProjectRouteScreen {...props} />
  ) : (
    <NewTaskEnvironmentRouteScreen route={props.route} />
  );
}

function NewTaskProjectRouteScreen({ route }: StaticScreenProps<NewTaskRouteParams | undefined>) {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const [searchText, setSearchText] = useState("");
  const [expandedGroupKeys, setExpandedGroupKeys] = useState<ReadonlySet<string>>(() => new Set());
  const { projectScopes, setProject } = useNewTaskFlow();
  const workspace = useWorkspaceState();
  const navigation = useNavigation();
  const selectDetail = useSelectWorkspaceDetail();
  const isFocused = useIsFocused();
  const insets = useSafeAreaInsets();
  const { getShare, releaseShareReservation } = useIncomingShare();
  const environmentId = (
    Array.isArray(route.params?.environmentId)
      ? route.params.environmentId[0]
      : route.params?.environmentId
  ) as EnvironmentId | undefined;
  const selectedEnvironment =
    workspace.environments.find((environment) => environment.environmentId === environmentId) ??
    null;
  const environmentShell = useEnvironmentShellAvailability(environmentId ?? null);
  const routeShareId = Array.isArray(route.params?.incomingShareId)
    ? route.params.incomingShareId[0]
    : route.params?.incomingShareId;
  const incomingShare = routeShareId ? getShare(routeShareId) : null;
  const routeDraftId = Array.isArray(route.params?.draftId)
    ? route.params.draftId[0]
    : route.params?.draftId;
  const incomingShareSubtitle = incomingShare
    ? incomingShare.attachments.length === 0
      ? gt`Choose a project for what you shared`
      : incomingShare.attachments.length === 1
        ? incomingShare.attachments[0]?.type === "image"
          ? gt`Choose a project for the image you shared`
          : gt`Choose a project for the file you shared`
        : incomingShare.attachments.every((attachment) => attachment.type === "image")
          ? gt`${plural(
              { count: incomingShare.attachments.length },
              {
                other: part`Choose a project for the ${{ count: incomingShare.attachments.length }} images you shared`,
              },
            )}`
          : gt`${plural(
              { count: incomingShare.attachments.length },
              {
                other: part`Choose a project for the ${{ count: incomingShare.attachments.length }} files you shared`,
              },
            )}`
    : null;
  const screenTitle = incomingShare ? gt`Start a task` : gt`Choose project`;
  const canAddProject =
    selectedEnvironment !== null &&
    canCreateProjectInEnvironment(selectedEnvironment.connectionState);
  const projectEmptyState = deriveNewTaskProjectPickerEmptyState(
    {
      environment: selectedEnvironment,
      networkOffline: workspace.state.networkStatus === "offline",
      shellStatus: environmentShell.status,
      shellError:
        environmentShell.error === null
          ? null
          : EnvironmentShells.shellErrorText(environmentShell.error, m),
      hasShellSnapshot: environmentShell.hasSnapshot,
    },
    m,
  );
  const emptyStateAction = deriveNewTaskProjectPickerAction({
    hasSelectedEnvironment: selectedEnvironment !== null,
    canAddProject: canAddProject && environmentShell.hasSnapshot,
    loading: projectEmptyState.loading,
  });
  const serverConfigs = useServerConfigs();
  const scratchWorkspaceRoot =
    environmentId === undefined
      ? undefined
      : serverConfigs.get(environmentId)?.scratchWorkspaceRoot;
  const listScopes = useMemo(
    () =>
      projectScopes.flatMap((scope) => {
        const environmentProjects = scope.projects.filter(
          (project) =>
            project.environmentId === environmentId &&
            !isScratchProject(project, scratchWorkspaceRoot),
        );
        const representative = environmentProjects[0];
        if (!representative) {
          return [];
        }
        return [
          {
            ...scope,
            representative,
            projects: environmentProjects,
            projectRefs: scope.projectRefs.filter(
              (projectRef) => projectRef.environmentId === environmentId,
            ),
          },
        ];
      }),
    [environmentId, projectScopes, scratchWorkspaceRoot],
  );
  const visibleScopes = filterProjectScopes(listScopes, searchText);
  const resumedDestinationKeyRef = useRef<string | null>(null);
  const reservedDestinationProject = incomingShare?.destination
    ? (projects.find(
        (project) =>
          project.environmentId === incomingShare.destination?.environmentId &&
          project.id === incomingShare.destination?.projectId,
      ) ?? null)
    : null;
  const openScratch = useAtomCommand(projectEnvironment.openScratch, {
    reportFailure: false,
  });
  const canStartScratch =
    canAddProject && scratchWorkspaceRoot !== undefined && reservedDestinationProject === null;
  const pendingScratchRef = useRef<AbortController | null>(null);
  const cancelPendingScratch = useCallback(() => {
    pendingScratchRef.current?.abort();
    pendingScratchRef.current = null;
  }, []);
  useFocusEffect(useCallback(() => cancelPendingScratch, [cancelPendingScratch]));

  const addProject = () => navigation.dispatch(StackActions.push("AddProject", { environmentId }));

  async function selectProject(project: EnvironmentProject, signal?: AbortSignal): Promise<void> {
    if (incomingShare?.destination && !reservedDestinationProject) {
      try {
        await releaseShareReservation(incomingShare.id, incomingShare.destination);
      } catch (error) {
        if (signal?.aborted) return;
        Dialog.alert(
          gt`Could not change project`,
          errorDisplayMessage(error, m) ?? gt`The shared content reservation could not be updated.`,
        );
        return;
      }
      if (signal?.aborted) return;
    }
    const root = navigation.getState()?.routeNames.includes("NewTaskProject")
      ? navigation
      : navigation.getParent();
    const rootState = root?.getState();
    const threadRoute = rootState?.routes.slice(0, rootState.index).findLast(isDraftThreadRoute);
    if (routeDraftId === undefined && threadRoute && isDraftThreadRoute(threadRoute)) {
      setProject(project);
      root?.dispatch(StackActions.popTo("Thread", threadRoute.params));
      return;
    }
    // Restamp only on choice, so backing out leaves the draft as it was.
    const retargeted =
      routeDraftId === undefined
        ? false
        : await retargetSavedNewTaskDraft(
            routeDraftId,
            { environmentId: project.environmentId, projectId: project.id },
            signal,
          ).then(
            (found) => found,
            () => null,
          );
    if (signal?.aborted) return;
    if (retargeted === null) {
      Dialog.alert(gt`Could not change project`, gt`Saved drafts could not be loaded. Try again.`);
      return;
    }
    const draftId = retargeted ? routeDraftId : undefined;
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: String(project.environmentId),
          projectId: String(project.id),
          draftId,
          incomingShareId: incomingShare?.id,
        },
      },
    });
  }

  function toggleGroup(groupKey: string): void {
    setExpandedGroupKeys((current) => {
      const next = new Set(current);
      if (next.has(groupKey)) {
        next.delete(groupKey);
      } else {
        next.add(groupKey);
      }
      return next;
    });
  }

  function chooseProject(project: EnvironmentProject): void {
    cancelPendingScratch();
    void selectProject(readNewThreadProject(project));
  }

  async function startScratch(): Promise<void> {
    if (!environmentId || !canStartScratch || pendingScratchRef.current) return;
    const request = new AbortController();
    pendingScratchRef.current = request;
    const result = await openScratch({ environmentId, input: {} });
    if (request.signal.aborted) return;
    if (result._tag === "Failure") {
      pendingScratchRef.current = null;
      if (!isAtomCommandInterrupted(result)) {
        const error = squashAtomCommandFailure(result);
        Dialog.alert(
          gt`Could not start without a project`,
          errorDisplayMessage(error, m) ??
            gt`The folder for threads without a project could not be created.`,
        );
      }
      return;
    }
    await selectProject(result.value, request.signal);
    if (pendingScratchRef.current === request) pendingScratchRef.current = null;
  }

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- navigates to the incoming share's reserved destination draft once its project loads and the screen is focused
  useEffect(() => {
    const destination = incomingShare?.destination;
    if (!destination) {
      resumedDestinationKeyRef.current = null;
      return;
    }
    if (!isFocused) {
      // Reset on return so reserved-draft resume can retry without leaving project rows disabled.
      resumedDestinationKeyRef.current = null;
      return;
    }
    const destinationKey = `${incomingShare.id}:${destination.environmentId}:${destination.projectId}`;
    if (resumedDestinationKeyRef.current === destinationKey) {
      return;
    }
    if (!reservedDestinationProject) {
      return;
    }
    resumedDestinationKeyRef.current = destinationKey;
    selectDetail({
      name: "Thread",
      params: {
        draft: {
          environmentId: reservedDestinationProject.environmentId,
          projectId: reservedDestinationProject.id,
          title: reservedDestinationProject.title,
          incomingShareId: incomingShare.id,
        },
      },
    });
  }, [incomingShare, isFocused, reservedDestinationProject, selectDetail]);

  return (
    <View collapsable={false} className="flex-1 bg-sheet">
      <NewTaskHeader
        title={screenTitle}
        subtitle={incomingShareSubtitle ?? selectedEnvironment?.environmentLabel ?? null}
        canAddProject={canAddProject}
        onAddProject={addProject}
        searchText={searchText}
        onSearchTextChange={setSearchText}
      />

      <ScreenContent avoidsKeyboard>
        <ScrollView
          contentInsetAdjustmentBehavior="automatic"
          showsVerticalScrollIndicator={false}
          keyboardShouldPersistTaps="handled"
          keyboardDismissMode="on-drag"
          className="flex-1"
          contentContainerStyle={{
            gap: Platform.OS === "android" ? 8 : 12,
            paddingBottom: Math.max(insets.bottom, 18) + 18,
            paddingHorizontal: Platform.OS === "android" ? 16 : 20,
            paddingTop: Platform.OS === "android" ? 16 : 8,
            ...(Platform.OS === "android" && visibleScopes.length === 0
              ? { flexGrow: 1, justifyContent: "center" as const }
              : {}),
          }}
        >
          {canStartScratch && listScopes.length > 0 ? (
            Platform.OS === "android" ? (
              <View collapsable={false} className="overflow-hidden rounded-[28px] bg-grouped-card">
                <NavigationRow
                  className="bg-grouped-card"
                  title={gt`No project`}
                  subtitle={gt`Start a task without a project`}
                  disabled={!canStartScratch}
                  onPress={() => void startScratch()}
                  leading={
                    <SymbolView
                      name="text.bubble"
                      size={22}
                      tintColorClassName="accent-icon-muted"
                      type="monochrome"
                    />
                  }
                />
              </View>
            ) : (
              <View collapsable={false} className="overflow-hidden rounded-[24px] bg-grouped-card">
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={gt`No project`}
                  disabled={!canStartScratch}
                  onPress={() => void startScratch()}
                  className={cn(
                    "flex-row items-center gap-3 bg-grouped-card px-4 py-3.5",
                    !canStartScratch && "opacity-45",
                  )}
                >
                  <View className="h-7 w-7 items-center justify-center">
                    <SymbolView
                      name="text.bubble"
                      size={18}
                      tintColorClassName="accent-icon-muted"
                      type="monochrome"
                    />
                  </View>
                  <View className="min-w-0 flex-1">
                    <Text className="text-base font-t3-bold leading-snug">
                      <T>No project</T>
                    </Text>
                    <Text className="text-xs leading-snug text-foreground-muted" numberOfLines={1}>
                      <T>Start a task without a project</T>
                    </Text>
                  </View>
                  <SymbolView
                    name="chevron.right"
                    size={14}
                    tintColorClassName="accent-chevron"
                    type="monochrome"
                  />
                </Pressable>
              </View>
            )
          ) : null}
          {listScopes.length === 0 ? (
            <View
              collapsable={false}
              className={cn(
                "items-center gap-3 px-6 py-8",
                Platform.OS !== "android" && "rounded-[24px] bg-grouped-card",
              )}
            >
              {projectEmptyState.loading ? (
                <AppActivityIndicator colorClassName="accent-icon-muted" />
              ) : null}
              <Text className="text-center text-lg font-t3-bold text-foreground">
                {projectEmptyState.title}
              </Text>
              <Text className="text-center text-sm leading-normal text-foreground-muted">
                {projectEmptyState.detail}
              </Text>
              {emptyStateAction === "add-environment" ? (
                <View className={Platform.OS === "android" ? undefined : "mt-1"}>
                  <Button
                    label={gt`Add environment`}
                    tone="primary"
                    onPress={() => navigation.navigate("ConnectionsNew")}
                  />
                </View>
              ) : emptyStateAction === "add-project" ? (
                <View className={Platform.OS === "android" ? undefined : "mt-1"}>
                  <Button label={gt`Add new project`} tone="primary" onPress={addProject} />
                </View>
              ) : null}
              {canStartScratch ? (
                <View>
                  <Button
                    label={gt`Start without a project`}
                    tone="secondary"
                    onPress={() => void startScratch()}
                  />
                </View>
              ) : null}
            </View>
          ) : visibleScopes.length === 0 ? (
            <View className="items-center gap-2 px-6 py-8">
              <Text className="text-center text-lg font-t3-bold text-foreground">
                <T>No matching projects</T>
              </Text>
              <Text className="text-center text-sm leading-normal text-foreground-muted">
                <T>Try a different project name or workspace path.</T>
              </Text>
            </View>
          ) : (
            <View
              collapsable={false}
              className={
                Platform.OS === "android"
                  ? "overflow-hidden rounded-[28px] bg-grouped-card"
                  : "overflow-hidden rounded-[24px] bg-grouped-card"
              }
            >
              {visibleScopes.map((scope, scopeIndex) => {
                const hasMultipleProjects = scope.projects.length > 1;
                const expanded = hasMultipleProjects && expandedGroupKeys.has(scope.key);
                const singleProject = hasMultipleProjects ? null : scope.representative;
                const onPressScope = () => {
                  if (singleProject) {
                    chooseProject(singleProject);
                  } else {
                    toggleGroup(scope.key);
                  }
                };
                const subtitle = hasMultipleProjects
                  ? gt`${plural(
                      { count: scope.projects.length },
                      {
                        other: part`${{ count: scope.projects.length }} workspaces`,
                      },
                    )}`
                  : scope.representative.workspaceRoot;
                const workspaceRows = expanded
                  ? scope.projects.map((project) =>
                      Platform.OS === "android" ? (
                        <NavigationRow
                          className="bg-grouped-card pl-10"
                          key={scopedProjectKey(project.environmentId, project.id)}
                          title={project.title}
                          subtitle={project.workspaceRoot}
                          disabled={reservedDestinationProject !== null}
                          onPress={() => chooseProject(project)}
                          leading={
                            <ProjectFavicon
                              environmentId={project.environmentId}
                              faviconPath={project.faviconPath}
                              projectIcon={project.projectIcon}
                              size={20}
                              projectTitle={project.title}
                              workspaceRoot={project.workspaceRoot}
                            />
                          }
                        />
                      ) : (
                        <Pressable
                          key={scopedProjectKey(project.environmentId, project.id)}
                          accessibilityRole="button"
                          accessibilityLabel={project.title}
                          disabled={reservedDestinationProject !== null}
                          onPress={() => chooseProject(project)}
                          className="flex-row items-center gap-3 border-t border-border-subtle bg-grouped-card py-3 pr-4 pl-10"
                        >
                          <ProjectFavicon
                            environmentId={project.environmentId}
                            faviconPath={project.faviconPath}
                            projectIcon={project.projectIcon}
                            size={18}
                            projectTitle={project.title}
                            workspaceRoot={project.workspaceRoot}
                          />
                          <View className="min-w-0 flex-1">
                            <Text className="text-sm font-t3-bold text-foreground">
                              {project.title}
                            </Text>
                            <Text
                              className="text-xs text-foreground-muted"
                              ellipsizeMode="middle"
                              numberOfLines={1}
                            >
                              {project.workspaceRoot}
                            </Text>
                          </View>
                          <SymbolView
                            name="chevron.right"
                            size={14}
                            tintColorClassName="accent-chevron"
                            type="monochrome"
                          />
                        </Pressable>
                      ),
                    )
                  : null;
                if (Platform.OS === "android") {
                  return (
                    <View key={scope.key}>
                      <NavigationRow
                        className="bg-grouped-card"
                        title={scope.title}
                        subtitle={subtitle}
                        subtitleNumberOfLines={1}
                        subtitleEllipsizeMode="middle"
                        disabled={singleProject !== null && reservedDestinationProject !== null}
                        onPress={onPressScope}
                        leading={
                          <ProjectFavicon
                            environmentId={scope.representative.environmentId}
                            faviconPath={scope.representative.faviconPath}
                            projectIcon={scope.representative.projectIcon}
                            size={24}
                            projectTitle={scope.representative.title}
                            workspaceRoot={scope.representative.workspaceRoot}
                            fallbackProjects={groupIconFallbacks(
                              scope.projects,
                              scope.representative,
                            )}
                          />
                        }
                      />
                      {workspaceRows}
                    </View>
                  );
                }
                return (
                  <View
                    key={scope.key}
                    className={cn(scopeIndex > 0 && "border-t border-border-subtle")}
                  >
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={scope.title}
                      disabled={singleProject !== null && reservedDestinationProject !== null}
                      onPress={onPressScope}
                      className="flex-row items-center gap-3 bg-grouped-card px-4 py-3.5"
                    >
                      <View className="h-7 w-7 items-center justify-center">
                        <ProjectFavicon
                          environmentId={scope.representative.environmentId}
                          faviconPath={scope.representative.faviconPath}
                          projectIcon={scope.representative.projectIcon}
                          size={20}
                          projectTitle={scope.representative.title}
                          workspaceRoot={scope.representative.workspaceRoot}
                          fallbackProjects={groupIconFallbacks(
                            scope.projects,
                            scope.representative,
                          )}
                        />
                      </View>
                      <View className="min-w-0 flex-1">
                        <Text className={cn("text-base leading-snug", "font-t3-bold")}>
                          {scope.title}
                        </Text>
                        <Text
                          className="text-xs leading-snug text-foreground-muted"
                          ellipsizeMode="middle"
                          numberOfLines={1}
                        >
                          {subtitle}
                        </Text>
                      </View>
                      <SymbolView
                        name={expanded ? "chevron.down" : "chevron.right"}
                        size={14}
                        tintColorClassName="accent-chevron"
                        type="monochrome"
                      />
                    </Pressable>
                    {workspaceRows}
                  </View>
                );
              })}
            </View>
          )}
        </ScrollView>
      </ScreenContent>
    </View>
  );
}
