import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProviderInstanceId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  CheckCircle2Icon,
  CircleDotIcon,
  CircleIcon,
  PlayIcon,
  PlusIcon,
  RotateCcwIcon,
  SearchIcon,
  Trash2Icon,
} from "lucide-react";
import { useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { useProjects } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { AppRouteModal, AppRouteModalClose } from "../AppRouteModal";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  buildBurndownTimeline,
  rankSeriesForNextTask,
  readBurndownProfilesState,
} from "../usage/usageBurndown.logic";
import {
  WorkspaceBreadcrumb,
  WorkspaceBreadcrumbItem,
  WorkspaceBreadcrumbSeparator,
} from "../WorkspaceBreadcrumb";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import {
  INITIAL_ROADMAP_TASKS,
  ROADMAP_MODELS,
  ROADMAP_MODEL_ORDER,
  buildTaskKickoffPrompt,
  nextTaskCodeForProject,
  nextTaskStatus,
  readRoadmapTasks,
  saveRoadmapTasks,
  summarizeByProject,
  type RoadmapModelKey,
  type RoadmapTask,
  type RoadmapTaskStatus,
} from "./roadmapDashboard.logic";

type StatusFilter = "active" | "todo" | "in-progress" | "done" | "all";

function StatusGlyph({ status }: { readonly status: RoadmapTaskStatus }) {
  if (status === "done") return <CheckCircle2Icon className="size-3.5 text-foreground" />;
  if (status === "in-progress") return <CircleDotIcon className="size-3.5 text-foreground" />;
  return <CircleIcon className="size-3.5 text-muted-foreground" />;
}

export function RoadmapPage() {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const handleNewThread = useNewThreadHandler();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);

  const [now] = useState(() => Date.now());
  const [tasks, setTasks] = useState<readonly RoadmapTask[]>(readRoadmapTasks);
  const [projectFilter, setProjectFilter] = useState<string>("all");
  const [modelFilter, setModelFilter] = useState<RoadmapModelKey | "all">("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [addingTask, setAddingTask] = useState(false);

  // Add-task form state
  const liveProjects = projects.filter((p) => p.archivedAt == null && p.title !== "No project");
  const defaultProjectName = liveProjects[0]?.title ?? "Touge Brawl";
  const [draftProject, setDraftProject] = useState(defaultProjectName);
  const [draftTitle, setDraftTitle] = useState("");
  const [draftScope, setDraftScope] = useState("");
  const [draftTrack, setDraftTrack] = useState("Feature");
  const [draftModel, setDraftModel] = useState<RoadmapModelKey>("astra");
  const [draftVerifier, setDraftVerifier] = useState<RoadmapModelKey>("gemini");
  const [draftQuota, setDraftQuota] = useState(8);
  const [launchingId, setLaunchingId] = useState<string | null>(null);

  const commitTasks = (next: readonly RoadmapTask[]) => {
    setTasks(next);
    saveRoadmapTasks(next);
  };

  // Live Burndown pace advisor using active Burndown profile
  const burndownState = readBurndownProfilesState();
  const activeProfile =
    burndownState.profiles.find((p) => p.id === burndownState.activeProfileId) ??
    burndownState.profiles[0]!;
  const timeline = buildBurndownTimeline(presentations, now, [], activeProfile);
  const rankedPace = rankSeriesForNextTask(timeline.visibleSeries);

  const projectNames = liveProjects.map((p) => p.title);
  const projectSummaries = summarizeByProject(tasks, projectNames);

  const filteredTasks = tasks.filter((task) => {
    if (projectFilter !== "all" && task.projectName.toLowerCase() !== projectFilter.toLowerCase()) {
      return false;
    }
    if (modelFilter !== "all" && task.model !== modelFilter) return false;
    if (statusFilter === "active" && task.status === "done") return false;
    if (statusFilter !== "all" && statusFilter !== "active" && task.status !== statusFilter) {
      return false;
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const hay =
        `${task.code} ${task.title} ${task.scope} ${task.track} ${task.projectName}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });

  const handleAddTask = () => {
    const title = draftTitle.trim();
    if (!title) return;
    const projectName = draftProject.trim() || defaultProjectName;
    const code = nextTaskCodeForProject(projectName, tasks);
    const created: RoadmapTask = {
      id: `task-${Date.now()}`,
      code,
      projectName,
      track: draftTrack.trim() || "Feature",
      title,
      scope: draftScope.trim(),
      model: draftModel,
      verifier: draftVerifier,
      estimatedQuotaPercent: Math.max(1, Math.min(50, draftQuota)),
      status: "todo",
      createdAt: Date.now(),
    };
    commitTasks([created, ...tasks]);
    setDraftTitle("");
    setDraftScope("");
    setAddingTask(false);
  };

  const handleToggleStatus = (taskId: string) => {
    commitTasks(
      tasks.map((task) =>
        task.id === taskId ? { ...task, status: nextTaskStatus(task.status) } : task,
      ),
    );
  };

  const handleDeleteTask = (taskId: string) => {
    commitTasks(tasks.filter((task) => task.id !== taskId));
  };

  const handleResetSeed = () => {
    commitTasks(INITIAL_ROADMAP_TASKS);
  };

  const handleKickOff = async (task: RoadmapTask) => {
    if (launchingId !== null) return;
    const targetProject = liveProjects.find(
      (candidate) =>
        candidate.title.toLowerCase() === task.projectName.toLowerCase() ||
        candidate.workspaceRoot.toLowerCase().endsWith(task.projectName.toLowerCase()),
    );
    if (!targetProject) {
      toastManager.add({
        type: "error",
        title: gt`Project not found`,
        description: gt`Register "${{ project: task.projectName }}" in T3 Code before kicking off this task.`,
      });
      return;
    }

    setLaunchingId(task.id);
    try {
      const spec = ROADMAP_MODELS[task.model];
      const created = await handleNewThread(
        scopeProjectRef(targetProject.environmentId, targetProject.id),
        {
          envMode: "worktree",
          prompt: buildTaskKickoffPrompt(task),
        },
      );
      if (created) {
        useComposerDraftStore.getState().setModelSelection(
          created.draftId,
          {
            instanceId: ProviderInstanceId.make(spec.instanceId),
            model: spec.model,
            options: Object.entries(spec.options).map(([id, value]) => ({ id, value })),
          },
          { replaceOptions: true },
        );
        if (task.status === "todo") {
          commitTasks(
            tasks.map((candidate) =>
              candidate.id === task.id ? { ...candidate, status: "in-progress" } : candidate,
            ),
          );
        }
      }
    } finally {
      setLaunchingId(null);
    }
  };

  const totalTodo = tasks.filter((t) => t.status === "todo").length;
  const totalInProgress = tasks.filter((t) => t.status === "in-progress").length;
  const totalDone = tasks.filter((t) => t.status === "done").length;

  return (
    <AppRouteModal label={gt`Roadmap`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 shrink-0 items-center gap-2 border-b ps-5 pe-2">
          <WorkspaceBreadcrumb ariaLabel={gt`Roadmap breadcrumb`} className="min-w-0">
            <WorkspaceBreadcrumbItem>
              <h1>
                <T>Roadmap</T>
              </h1>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <span className="text-xs text-muted-foreground tabular-nums">
                <T>
                  <Var>{totalInProgress}</Var> active · <Var>{totalTodo}</Var> queued ·{" "}
                  <Var>{totalDone}</Var> done
                </T>
              </span>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>

          <div className="ms-auto flex shrink-0 items-center gap-1.5">
            <Button
              size="xs"
              variant={addingTask ? "secondary" : "default"}
              onClick={() => setAddingTask((prev) => !prev)}
            >
              <PlusIcon className="size-3.5" />
              <T>Add task</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              onClick={handleResetSeed}
              title={gt`Restore default roadmap tasks for all 3 games`}
            >
              <RotateCcwIcon className="size-3.5" />
            </Button>
          </div>
          <AppRouteModalClose />
        </header>

        <ScrollArea className="min-h-0 flex-1" observeContent>
          <WorkspacePageContainer width="wide">
            <div className="space-y-5">
              {/* Live Burndown Pace Advisor Strip */}
              {rankedPace.length > 0 ? (
                <section className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-xs font-medium text-muted-foreground uppercase">
                      <T>Live Pace Advisor (from Burndown)</T>
                    </h2>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {rankedPace.map((series, index) => {
                      const delta = Math.round(series.biasDelta);
                      const deltaText = delta >= 0 ? `+${delta}%` : `${delta}%`;
                      const matchingModelKey: RoadmapModelKey =
                        series.driver === "codex"
                          ? "astra"
                          : series.driver === "antigravity"
                            ? "gemini"
                            : "claude-opus";
                      const queuedCount = tasks.filter(
                        (t) =>
                          t.status === "todo" &&
                          (series.driver === "claudeAgent"
                            ? t.model === "claude-opus" || t.model === "claude-sonnet"
                            : t.model === matchingModelKey),
                      ).length;
                      const isActiveFilter = modelFilter === matchingModelKey;
                      return (
                        <button
                          key={series.id}
                          type="button"
                          onClick={() =>
                            setModelFilter((prev) =>
                              prev === matchingModelKey ? "all" : matchingModelKey,
                            )
                          }
                          className={cn(
                            "flex flex-col gap-1.5 rounded-lg border border-border bg-card/40 px-3 py-2 text-left transition-colors hover:bg-card/70",
                            index === 0 && "border-foreground/25",
                            isActiveFilter && "ring-1 ring-foreground/40",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5">
                              <ProviderInstanceIcon
                                driverKind={series.driver}
                                displayName={series.shortLabel}
                                iconClassName="size-3.5"
                              />
                              <span className="truncate text-xs font-medium text-foreground">
                                {series.shortLabel}
                              </span>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                              {index === 0 ? (
                                <span className="rounded bg-foreground/10 px-1.5 py-0.5 text-3xs font-medium text-foreground">
                                  <T>Top pick</T>
                                </span>
                              ) : null}
                              <span className="text-xs font-medium text-foreground">
                                {deltaText}
                              </span>
                            </div>
                          </div>
                          <div className="flex items-center justify-between text-3xs text-muted-foreground tabular-nums">
                            <span>
                              <T>
                                Safe today: <Var>{Math.round(series.safeTodayPercent)}</Var>%
                              </T>
                            </span>
                            <span>
                              <T>
                                <Var>{queuedCount}</Var> queued
                              </T>
                            </span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </section>
              ) : null}

              {/* Per-Project Progress Cards */}
              <section className="grid gap-2 sm:grid-cols-3">
                {projectSummaries.map((summary) => {
                  const pct =
                    summary.total > 0 ? Math.round((summary.done / summary.total) * 100) : 0;
                  const active = projectFilter.toLowerCase() === summary.projectName.toLowerCase();
                  return (
                    <button
                      key={summary.projectName}
                      type="button"
                      onClick={() =>
                        setProjectFilter((prev) =>
                          prev.toLowerCase() === summary.projectName.toLowerCase()
                            ? "all"
                            : summary.projectName,
                        )
                      }
                      className={cn(
                        "flex flex-col gap-1.5 rounded-lg border border-border bg-card/30 px-3 py-2.5 text-left transition-colors hover:bg-card/60",
                        active && "border-foreground/35 bg-card/70",
                      )}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="truncate text-xs font-medium text-foreground">
                          {summary.projectName}
                        </span>
                        <span className="text-3xs text-muted-foreground tabular-nums">
                          {summary.done}/{summary.total}
                        </span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full bg-foreground/75"
                          style={{ width: `${pct}%` }}
                        />
                      </div>
                      <div className="text-3xs text-muted-foreground tabular-nums">
                        <T>
                          <Var>{summary.inProgress}</Var> active · <Var>{summary.todo}</Var> queued
                        </T>
                      </div>
                    </button>
                  );
                })}
              </section>

              {/* Inline Add Task Form */}
              {addingTask ? (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    handleAddTask();
                  }}
                  className="space-y-3 rounded-xl border border-border bg-card/50 p-4"
                >
                  <div className="grid gap-2.5 sm:grid-cols-3">
                    <Select
                      value={draftProject}
                      onValueChange={(value) => {
                        if (value) setDraftProject(value);
                      }}
                    >
                      <SelectTrigger aria-label={gt`Project`} size="compact" variant="default">
                        <SelectValue>{draftProject}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start" alignItemWithTrigger={false}>
                        {projectSummaries.map((p) => (
                          <SelectItem key={p.projectName} value={p.projectName}>
                            {p.projectName}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>

                    <Select
                      value={draftModel}
                      onValueChange={(value) => {
                        if (
                          value === "astra" ||
                          value === "gemini" ||
                          value === "claude-opus" ||
                          value === "claude-sonnet"
                        ) {
                          setDraftModel(value);
                        }
                      }}
                    >
                      <SelectTrigger aria-label={gt`Model`} size="compact" variant="default">
                        <SelectValue>{m(ROADMAP_MODELS[draftModel].label)}</SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start" alignItemWithTrigger={false}>
                        {ROADMAP_MODEL_ORDER.map((key) => (
                          <SelectItem key={key} value={key}>
                            {m(ROADMAP_MODELS[key].label)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>

                    <Select
                      value={draftVerifier}
                      onValueChange={(value) => {
                        if (
                          value === "astra" ||
                          value === "gemini" ||
                          value === "claude-opus" ||
                          value === "claude-sonnet"
                        ) {
                          setDraftVerifier(value);
                        }
                      }}
                    >
                      <SelectTrigger aria-label={gt`Verifier`} size="compact" variant="default">
                        <SelectValue>
                          {gt`Verifier: ${{ label: m(ROADMAP_MODELS[draftVerifier].shortLabel) }}`}
                        </SelectValue>
                      </SelectTrigger>
                      <SelectPopup align="start" alignItemWithTrigger={false}>
                        {ROADMAP_MODEL_ORDER.map((key) => (
                          <SelectItem key={key} value={key}>
                            {m(ROADMAP_MODELS[key].label)}
                          </SelectItem>
                        ))}
                      </SelectPopup>
                    </Select>
                  </div>

                  <div className="grid gap-2.5 sm:grid-cols-[1fr_140px_90px]">
                    <input
                      type="text"
                      value={draftTitle}
                      onChange={(event) => setDraftTitle(event.target.value)}
                      placeholder={gt`Task title (e.g. Ronin widebody wheel-arch overhaul)`}
                      className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                      autoFocus
                    />
                    <input
                      type="text"
                      value={draftTrack}
                      onChange={(event) => setDraftTrack(event.target.value)}
                      placeholder={gt`Track`}
                      className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                    />
                    <input
                      type="number"
                      min={1}
                      max={50}
                      value={draftQuota}
                      onChange={(event) => setDraftQuota(Number(event.target.value) || 8)}
                      aria-label={gt`Estimated weekly quota %`}
                      className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground tabular-nums outline-none focus:border-ring"
                    />
                  </div>

                  <textarea
                    rows={2}
                    value={draftScope}
                    onChange={(event) => setDraftScope(event.target.value)}
                    placeholder={gt`Task scope & acceptance criteria (pre-filled into the thread prompt on Kick off)`}
                    className="w-full rounded-md border border-border bg-background p-2.5 text-xs text-foreground outline-none focus:border-ring"
                  />

                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      size="xs"
                      variant="ghost"
                      onClick={() => setAddingTask(false)}
                    >
                      <T>Cancel</T>
                    </Button>
                    <Button type="submit" size="xs" variant="default" disabled={!draftTitle.trim()}>
                      <T>Save task</T>
                    </Button>
                  </div>
                </form>
              ) : null}

              {/* Filter Bar */}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <ToggleGroup
                    aria-label={gt`Status filter`}
                    variant="segmented"
                    value={[statusFilter]}
                    onValueChange={(next) => {
                      const val = next[0] as StatusFilter | undefined;
                      if (val) setStatusFilter(val);
                    }}
                  >
                    <Toggle value="active">
                      <T>Active</T>
                    </Toggle>
                    <Toggle value="todo">
                      <T>Queued</T>
                    </Toggle>
                    <Toggle value="in-progress">
                      <T>Running</T>
                    </Toggle>
                    <Toggle value="done">
                      <T>Done</T>
                    </Toggle>
                    <Toggle value="all">
                      <T>All</T>
                    </Toggle>
                  </ToggleGroup>

                  <ToggleGroup
                    aria-label={gt`Model filter`}
                    variant="segmented"
                    value={[modelFilter]}
                    onValueChange={(next) => {
                      const val = next[0] as RoadmapModelKey | "all" | undefined;
                      if (val) setModelFilter(val);
                    }}
                  >
                    <Toggle value="all">
                      <T>All models</T>
                    </Toggle>
                    {ROADMAP_MODEL_ORDER.map((key) => (
                      <Toggle key={key} value={key}>
                        {m(ROADMAP_MODELS[key].shortLabel)}
                      </Toggle>
                    ))}
                  </ToggleGroup>
                </div>

                <div className="relative">
                  <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                  <input
                    type="text"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.target.value)}
                    placeholder={gt`Search tasks...`}
                    className="h-7 w-48 rounded-md border border-border bg-background pr-2.5 pl-8 text-xs text-foreground outline-none focus:border-ring"
                  />
                </div>
              </div>

              {/* Task Queue List */}
              <div className="divide-y divide-border overflow-hidden rounded-xl border border-border">
                {filteredTasks.length === 0 ? (
                  <div className="py-10 text-center text-xs text-muted-foreground">
                    <T>No tasks match the current filters.</T>
                  </div>
                ) : (
                  filteredTasks.map((task) => {
                    const modelSpec = ROADMAP_MODELS[task.model];
                    const verifierSpec = ROADMAP_MODELS[task.verifier];
                    return (
                      <div
                        key={task.id}
                        className={cn(
                          "flex flex-col gap-2 px-3.5 py-3 transition-colors hover:bg-muted/25 sm:flex-row sm:items-center sm:justify-between",
                          task.status === "done" && "opacity-60",
                        )}
                      >
                        <div className="flex min-w-0 flex-1 items-start gap-2.5">
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(task.id)}
                            className="mt-0.5 shrink-0 cursor-pointer"
                            aria-label={gt`Cycle status for ${{ title: task.title }}`}
                          >
                            <StatusGlyph status={task.status} />
                          </button>

                          <div className="min-w-0 flex-1 space-y-1">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span className="font-mono text-3xs font-medium text-muted-foreground">
                                {task.code}
                              </span>
                              <span className="rounded border border-border bg-muted/40 px-1.5 py-0.5 text-3xs text-foreground">
                                {task.projectName}
                              </span>
                              <span className="text-3xs text-muted-foreground">{task.track}</span>
                            </div>
                            <div className="text-xs font-medium text-foreground">{task.title}</div>
                            {task.scope ? (
                              <p className="line-clamp-2 text-3xs text-muted-foreground">
                                {task.scope}
                              </p>
                            ) : null}
                          </div>
                        </div>

                        <div className="flex shrink-0 flex-wrap items-center gap-2 sm:justify-end">
                          <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/50 px-2 py-0.5 text-3xs text-foreground">
                            <span
                              aria-hidden
                              className="size-1.5 rounded-full"
                              style={{ backgroundColor: modelSpec.color }}
                            />
                            <ProviderInstanceIcon
                              driverKind={modelSpec.driverKind}
                              displayName={m(modelSpec.shortLabel)}
                              iconClassName="size-3"
                            />
                            <span>{m(modelSpec.shortLabel)}</span>
                          </span>

                          <span className="text-3xs text-muted-foreground tabular-nums">
                            ~{task.estimatedQuotaPercent}% · {m(verifierSpec.shortLabel)}
                          </span>

                          <Button
                            size="xs"
                            variant="secondary"
                            disabled={launchingId !== null}
                            onClick={() => void handleKickOff(task)}
                          >
                            <PlayIcon className="size-3" />
                            <T>Kick off</T>
                          </Button>

                          <Button
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => handleDeleteTask(task.id)}
                            aria-label={gt`Delete ${{ title: task.title }}`}
                          >
                            <Trash2Icon className="size-3 text-muted-foreground" />
                          </Button>
                        </div>
                      </div>
                    );
                  })
                )}
              </div>
            </div>
          </WorkspacePageContainer>
        </ScrollArea>
      </div>
    </AppRouteModal>
  );
}
