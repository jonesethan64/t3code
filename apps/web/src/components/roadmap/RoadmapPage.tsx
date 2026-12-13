import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ProviderInstanceId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  CheckCircle2Icon,
  ChevronDownIcon,
  ChevronRightIcon,
  CircleDotIcon,
  CircleIcon,
  FolderIcon,
  MessageSquarePlusIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  TargetIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useEffectEvent, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProjects } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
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
  ROADMAP_EFFORT_LABELS,
  ROADMAP_EFFORT_ORDER,
  ROADMAP_FILE_PATH,
  ROADMAP_MODELS,
  ROADMAP_MODEL_ORDER,
  buildTaskKickoffPrompt,
  countDocumentTasks,
  createEmptyRoadmapDocument,
  modelOptionsForEffort,
  nextTaskIdForDocument,
  nextTaskStatus,
  parseRoadmapDocument,
  serializeRoadmapDocument,
  type ProjectRoadmapDocument,
  type RoadmapEffortLevel,
  type RoadmapMilestone,
  type RoadmapModelKey,
  type RoadmapTask,
  type RoadmapTaskStatus,
} from "./roadmapDashboard.logic";
import { RoadmapPmPane } from "./RoadmapPmPane";

type StatusFilter = "active" | "todo" | "in-progress" | "done" | "all";

function projectKeyOf(project: EnvironmentProject): string {
  return `${project.environmentId}:${project.id}`;
}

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
  const liveProjects = projects.filter((p) => p.archivedAt == null && p.title !== "No project");
  const projectsSignature = liveProjects.map((p) => `${p.environmentId}:${p.id}`).join("|");

  const [docsByProject, setDocsByProject] = useState<
    Readonly<Record<string, ProjectRoadmapDocument>>
  >({});
  const [syncing, setSyncing] = useState(false);
  const [syncTick, setSyncTick] = useState(0);

  const [selectedProjectKey, setSelectedProjectKey] = useState<string>("all");
  const [modelFilter, setModelFilter] = useState<RoadmapModelKey | "all">("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [searchQuery, setSearchQuery] = useState("");
  const [collapsedMilestones, setCollapsedMilestones] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [showPmPane, setShowPmPane] = useState(true);
  const [pendingPmPrompt, setPendingPmPrompt] = useState<string | null>(null);
  const [launchingId, setLaunchingId] = useState<string | null>(null);

  // Add-task form state
  const [addingTask, setAddingTask] = useState(false);
  const [draftProjectKey, setDraftProjectKey] = useState<string>("");
  const [draftMilestoneId, setDraftMilestoneId] = useState<string>("");
  const [draftTitle, setDraftTitle] = useState("");
  const [draftSummary, setDraftSummary] = useState("");
  const [draftAcceptance, setDraftAcceptance] = useState("");
  const [draftModel, setDraftModel] = useState<RoadmapModelKey>("astra");
  const [draftEffort, setDraftEffort] = useState<RoadmapEffortLevel>("high");
  const [draftVerifier, setDraftVerifier] = useState<RoadmapModelKey>("gemini");
  const [draftQuota, setDraftQuota] = useState(8);

  // Load <repo>/ROADMAP.json for every registered project via T3 server RPC.
  const loadRoadmaps = useEffectEvent(async (_signature: string, _tick: number) => {
    if (liveProjects.length === 0) return;
    const entries = await Promise.all(
      liveProjects.map(async (project) => {
        const key = projectKeyOf(project);
        const result = await executeAtomQuery(
          appAtomRegistry,
          projectEnvironment.readFile({
            environmentId: project.environmentId,
            input: {
              cwd: project.workspaceRoot,
              relativePath: ROADMAP_FILE_PATH,
              allowMissing: true,
            },
          }),
          { refresh: true, reportFailure: false },
        );
        if (result._tag === "Success" && result.value.exists !== false && result.value.contents) {
          const parsed = parseRoadmapDocument(result.value.contents, project.title);
          if (parsed) return [key, parsed] as const;
        }
        return [key, createEmptyRoadmapDocument(project.title)] as const;
      }),
    );
    setDocsByProject(Object.fromEntries(entries));
    setSyncing(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads ROADMAP.json files from registered project workspaces on mount and explicit refresh
  useEffect(() => {
    void Promise.resolve().then(() => loadRoadmaps(projectsSignature, syncTick));
  }, [projectsSignature, syncTick]);

  const writeProjectDocument = async (
    project: EnvironmentProject,
    nextDoc: ProjectRoadmapDocument,
  ) => {
    const key = projectKeyOf(project);
    setDocsByProject((prev) => ({ ...prev, [key]: nextDoc }));
    const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
      environmentId: project.environmentId,
      input: {
        cwd: project.workspaceRoot,
        relativePath: ROADMAP_FILE_PATH,
        contents: serializeRoadmapDocument(nextDoc),
      },
    });
    if (result._tag === "Failure") {
      toastManager.add({
        type: "error",
        title: gt`Could not save ROADMAP.json`,
      });
    }
  };

  // Live Burndown pace advisor
  const burndownState = readBurndownProfilesState();
  const activeProfile =
    burndownState.profiles.find((p) => p.id === burndownState.activeProfileId) ??
    burndownState.profiles[0]!;
  const timeline = buildBurndownTimeline(presentations, now, [], activeProfile);
  const rankedPace = rankSeriesForNextTask(timeline.visibleSeries);

  const activeProject =
    selectedProjectKey === "all"
      ? null
      : (liveProjects.find((p) => projectKeyOf(p) === selectedProjectKey) ?? null);

  const visibleProjects = activeProject ? [activeProject] : liveProjects;

  const effectiveDraftProject =
    liveProjects.find((p) => projectKeyOf(p) === draftProjectKey) ??
    activeProject ??
    liveProjects[0] ??
    null;
  const effectiveDraftDoc = effectiveDraftProject
    ? (docsByProject[projectKeyOf(effectiveDraftProject)] ??
      createEmptyRoadmapDocument(effectiveDraftProject.title))
    : null;

  const handleAddTask = async () => {
    if (!effectiveDraftProject || !effectiveDraftDoc || !draftTitle.trim()) return;
    const id = nextTaskIdForDocument(effectiveDraftDoc);
    const acceptance = draftAcceptance
      .split("\n")
      .map((line) => line.replace(/^[-*]\s*/, "").trim())
      .filter((line) => line.length > 0);
    const newTask: RoadmapTask = {
      id,
      title: draftTitle.trim(),
      summary: draftSummary.trim(),
      acceptance,
      ownedPaths: [],
      model: draftModel,
      effort: draftEffort,
      verifier: draftVerifier,
      estimatedQuotaPercent: Math.max(1, Math.min(50, draftQuota)),
      status: "todo",
    };

    const targetMilestoneId = draftMilestoneId || effectiveDraftDoc.milestones[0]?.id;
    const nextMilestones: readonly RoadmapMilestone[] =
      effectiveDraftDoc.milestones.length > 0
        ? effectiveDraftDoc.milestones.map((milestone) =>
            milestone.id === targetMilestoneId
              ? { ...milestone, tasks: [...milestone.tasks, newTask] }
              : milestone,
          )
        : [
            {
              id: "m-backlog",
              title: gt`M1: Active Goals`,
              goal: "",
              tasks: [newTask],
            },
          ];

    await writeProjectDocument(effectiveDraftProject, {
      ...effectiveDraftDoc,
      milestones: nextMilestones,
    });
    setDraftTitle("");
    setDraftSummary("");
    setDraftAcceptance("");
    setAddingTask(false);
  };

  const handleCycleTaskStatus = async (
    project: EnvironmentProject,
    milestoneId: string,
    taskId: string,
  ) => {
    const doc = docsByProject[projectKeyOf(project)];
    if (!doc) return;
    const nextDoc: ProjectRoadmapDocument = {
      ...doc,
      milestones: doc.milestones.map((milestone) =>
        milestone.id === milestoneId
          ? {
              ...milestone,
              tasks: milestone.tasks.map((task) =>
                task.id === taskId ? { ...task, status: nextTaskStatus(task.status) } : task,
              ),
            }
          : milestone,
      ),
    };
    await writeProjectDocument(project, nextDoc);
  };

  const handleUpdateTaskEffort = async (
    project: EnvironmentProject,
    milestoneId: string,
    taskId: string,
    effort: RoadmapEffortLevel,
  ) => {
    const doc = docsByProject[projectKeyOf(project)];
    if (!doc) return;
    const nextDoc: ProjectRoadmapDocument = {
      ...doc,
      milestones: doc.milestones.map((milestone) =>
        milestone.id === milestoneId
          ? {
              ...milestone,
              tasks: milestone.tasks.map((task) =>
                task.id === taskId ? { ...task, effort } : task,
              ),
            }
          : milestone,
      ),
    };
    await writeProjectDocument(project, nextDoc);
  };

  const handleDeleteTask = async (
    project: EnvironmentProject,
    milestoneId: string,
    taskId: string,
  ) => {
    const doc = docsByProject[projectKeyOf(project)];
    if (!doc) return;
    const nextDoc: ProjectRoadmapDocument = {
      ...doc,
      milestones: doc.milestones.map((milestone) =>
        milestone.id === milestoneId
          ? { ...milestone, tasks: milestone.tasks.filter((task) => task.id !== taskId) }
          : milestone,
      ),
    };
    await writeProjectDocument(project, nextDoc);
  };

  const handleKickOff = async (
    project: EnvironmentProject,
    milestone: RoadmapMilestone,
    task: RoadmapTask,
  ) => {
    if (launchingId !== null) return;
    setLaunchingId(task.id);
    try {
      const spec = ROADMAP_MODELS[task.model];
      const created = await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
        envMode: "worktree",
        prompt: buildTaskKickoffPrompt(task, milestone.title),
      });
      if (created) {
        useComposerDraftStore.getState().setModelSelection(
          created.draftId,
          {
            instanceId: ProviderInstanceId.make(spec.instanceId),
            model: spec.model,
            options: modelOptionsForEffort(task.model, task.effort),
          },
          { replaceOptions: true },
        );
        if (task.status === "todo") {
          await handleCycleTaskStatus(project, milestone.id, task.id);
        }
      }
    } finally {
      setLaunchingId(null);
    }
  };

  const handleAskPmAboutTask = (project: EnvironmentProject, task: RoadmapTask) => {
    setSelectedProjectKey(projectKeyOf(project));
    setShowPmPane(true);
    setPendingPmPrompt(
      `Review task ${task.id} ("${task.title}") in ROADMAP.json: check whether it should be split, updated, or kicked off now, and tell me any dependencies or risks.`,
    );
  };

  const toggleMilestoneCollapse = (key: string) => {
    setCollapsedMilestones((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const matchesTaskFilter = (task: RoadmapTask, projectName: string, milestoneTitle: string) => {
    if (modelFilter !== "all" && task.model !== modelFilter) return false;
    if (statusFilter === "active" && task.status === "done") return false;
    if (statusFilter !== "all" && statusFilter !== "active" && task.status !== statusFilter) {
      return false;
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const hay =
        `${task.id} ${task.title} ${task.summary} ${task.acceptance.join(" ")} ${projectName} ${milestoneTitle}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const allTotals = liveProjects.reduce(
    (acc, project) => {
      const doc = docsByProject[projectKeyOf(project)];
      if (!doc) return acc;
      const counts = countDocumentTasks(doc);
      return {
        total: acc.total + counts.total,
        todo: acc.todo + counts.todo,
        inProgress: acc.inProgress + counts.inProgress,
        done: acc.done + counts.done,
      };
    },
    { total: 0, todo: 0, inProgress: 0, done: 0 },
  );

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
                  <Var>{allTotals.inProgress}</Var> active · <Var>{allTotals.todo}</Var> queued ·{" "}
                  <Var>{allTotals.done}</Var> done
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
              variant={showPmPane ? "secondary" : "outline"}
              onClick={() => setShowPmPane((prev) => !prev)}
            >
              <BotIcon className="size-3.5" />
              <T>PM Agent</T>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              disabled={syncing}
              onClick={() => setSyncTick((t) => t + 1)}
              aria-label={gt`Reload ROADMAP.json files`}
            >
              <RefreshCwIcon className={cn("size-3.5", syncing && "animate-spin")} />
            </Button>
          </div>
          <AppRouteModalClose />
        </header>

        {/* Split-Pane Body: Left Roadmap View + Right Embedded PM & Audit Agent */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          <ScrollArea className="min-h-0 min-w-0 flex-1" observeContent>
            <WorkspacePageContainer width="wide">
              <div className="space-y-5">
                {/* Project Switcher Tabs */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <Button
                    size="xs"
                    variant={selectedProjectKey === "all" ? "secondary" : "ghost"}
                    onClick={() => setSelectedProjectKey("all")}
                  >
                    <T>All Projects</T>
                    <span className="ms-1 text-3xs text-muted-foreground tabular-nums">
                      {allTotals.done}/{allTotals.total}
                    </span>
                  </Button>
                  {liveProjects.map((project) => {
                    const key = projectKeyOf(project);
                    const doc = docsByProject[key];
                    const counts = doc
                      ? countDocumentTasks(doc)
                      : { total: 0, todo: 0, inProgress: 0, done: 0 };
                    return (
                      <Button
                        key={key}
                        size="xs"
                        variant={selectedProjectKey === key ? "secondary" : "ghost"}
                        onClick={() => setSelectedProjectKey(key)}
                      >
                        {project.title}
                        <span className="ms-1 text-3xs text-muted-foreground tabular-nums">
                          {counts.done}/{counts.total}
                        </span>
                      </Button>
                    );
                  })}
                </div>

                {/* Live Burndown Pace Advisor */}
                {rankedPace.length > 0 ? (
                  <div className="grid gap-2 sm:grid-cols-3">
                    {rankedPace.map((series, index) => {
                      const delta = Math.round(series.biasDelta);
                      const deltaText = delta >= 0 ? `+${delta}%` : `${delta}%`;
                      const modelKey: RoadmapModelKey =
                        series.driver === "codex"
                          ? "astra"
                          : series.driver === "antigravity"
                            ? "gemini"
                            : "claude-opus";
                      return (
                        <button
                          key={series.id}
                          type="button"
                          onClick={() =>
                            setModelFilter((prev) => (prev === modelKey ? "all" : modelKey))
                          }
                          className={cn(
                            "flex items-center justify-between gap-2 rounded-lg border border-border bg-card/40 px-3 py-2 text-left transition-colors hover:bg-card/70",
                            index === 0 && "border-foreground/25",
                            modelFilter === modelKey && "ring-1 ring-foreground/40",
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2">
                            <ProviderInstanceIcon
                              driverKind={series.driver}
                              displayName={series.shortLabel}
                              iconClassName="size-3.5"
                            />
                            <div className="min-w-0">
                              <div className="truncate text-xs font-medium text-foreground">
                                {series.shortLabel}
                              </div>
                              <div className="text-3xs text-muted-foreground tabular-nums">
                                <T>
                                  Safe today: <Var>{Math.round(series.safeTodayPercent)}</Var>%
                                </T>
                              </div>
                            </div>
                          </div>
                          <div className="flex shrink-0 items-center gap-1.5 tabular-nums">
                            {index === 0 ? (
                              <span className="rounded bg-foreground/10 px-1.5 py-0.5 text-3xs font-medium text-foreground">
                                <T>Top pick</T>
                              </span>
                            ) : null}
                            <span className="text-xs font-medium text-foreground">{deltaText}</span>
                          </div>
                        </button>
                      );
                    })}
                  </div>
                ) : null}

                {/* Inline Add Task Form (writes directly to <repo>/ROADMAP.json) */}
                {addingTask && effectiveDraftProject && effectiveDraftDoc ? (
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void handleAddTask();
                    }}
                    className="space-y-3 rounded-xl border border-border bg-card/50 p-4"
                  >
                    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                      <Select
                        value={projectKeyOf(effectiveDraftProject)}
                        onValueChange={(value) => {
                          if (value) {
                            setDraftProjectKey(value);
                            setDraftMilestoneId("");
                          }
                        }}
                      >
                        <SelectTrigger aria-label={gt`Project`} size="compact" variant="default">
                          <SelectValue>{effectiveDraftProject.title}</SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start" alignItemWithTrigger={false}>
                          {liveProjects.map((p) => (
                            <SelectItem key={projectKeyOf(p)} value={projectKeyOf(p)}>
                              {p.title}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>

                      <Select
                        value={draftMilestoneId || effectiveDraftDoc.milestones[0]?.id || ""}
                        onValueChange={(value) => {
                          if (value) setDraftMilestoneId(value);
                        }}
                      >
                        <SelectTrigger aria-label={gt`Milestone`} size="compact" variant="default">
                          <SelectValue>
                            {effectiveDraftDoc.milestones.find(
                              (ms) =>
                                ms.id === (draftMilestoneId || effectiveDraftDoc.milestones[0]?.id),
                            )?.title ?? gt`Milestone`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start" alignItemWithTrigger={false}>
                          {effectiveDraftDoc.milestones.map((ms) => (
                            <SelectItem key={ms.id} value={ms.id}>
                              {ms.title}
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

                    <div className="grid gap-2 sm:grid-cols-[1fr_110px_90px]">
                      <input
                        type="text"
                        value={draftTitle}
                        onChange={(event) => setDraftTitle(event.target.value)}
                        placeholder={gt`Task title`}
                        className="h-8 rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                        autoFocus
                      />
                      <Select
                        value={draftEffort}
                        onValueChange={(value) => {
                          if (
                            value === "low" ||
                            value === "medium" ||
                            value === "high" ||
                            value === "xhigh"
                          ) {
                            setDraftEffort(value);
                          }
                        }}
                      >
                        <SelectTrigger
                          aria-label={gt`Effort level`}
                          size="compact"
                          variant="default"
                        >
                          <SelectValue>
                            {gt`Effort: ${{ level: m(ROADMAP_EFFORT_LABELS[draftEffort]) }}`}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start" alignItemWithTrigger={false}>
                          {ROADMAP_EFFORT_ORDER.map((level) => (
                            <SelectItem key={level} value={level}>
                              {m(ROADMAP_EFFORT_LABELS[level])}
                            </SelectItem>
                          ))}
                        </SelectPopup>
                      </Select>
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

                    <input
                      type="text"
                      value={draftSummary}
                      onChange={(event) => setDraftSummary(event.target.value)}
                      placeholder={gt`Plain-English goal / summary of what this task accomplishes`}
                      className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs text-foreground outline-none focus:border-ring"
                    />

                    <textarea
                      rows={2}
                      value={draftAcceptance}
                      onChange={(event) => setDraftAcceptance(event.target.value)}
                      placeholder={gt`Acceptance criteria (one bullet per line)`}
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
                      <Button
                        type="submit"
                        size="xs"
                        variant="default"
                        disabled={!draftTitle.trim()}
                      >
                        <T>Save to ROADMAP.json</T>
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
                      placeholder={gt`Search goals & tasks...`}
                      className="h-7 w-44 rounded-md border border-border bg-background pr-2.5 pl-8 text-xs text-foreground outline-none focus:border-ring"
                    />
                  </div>
                </div>

                {/* Project -> Milestone -> Readable Task Cards */}
                <div className="space-y-6">
                  {visibleProjects.map((project) => {
                    const pKey = projectKeyOf(project);
                    const doc = docsByProject[pKey];
                    if (!doc) return null;

                    return (
                      <section key={pKey} className="space-y-3">
                        <div className="space-y-1">
                          <div className="flex flex-wrap items-baseline justify-between gap-2">
                            <h2 className="text-sm font-semibold text-foreground">
                              {doc.projectName}
                            </h2>
                            {doc.lastAuditNote ? (
                              <span className="text-3xs text-muted-foreground">
                                {doc.lastAuditNote}
                              </span>
                            ) : null}
                          </div>
                          {doc.vision ? (
                            <p className="text-xs text-muted-foreground">{doc.vision}</p>
                          ) : null}
                        </div>

                        <div className="space-y-3">
                          {doc.milestones.map((milestone) => {
                            const mKey = `${pKey}:${milestone.id}`;
                            const isCollapsed = collapsedMilestones.has(mKey);
                            const mDone = milestone.tasks.filter((t) => t.status === "done").length;
                            const mTotal = milestone.tasks.length;
                            const mPct = mTotal > 0 ? Math.round((mDone / mTotal) * 100) : 0;
                            const visibleTasks = milestone.tasks.filter((t) =>
                              matchesTaskFilter(t, doc.projectName, milestone.title),
                            );

                            return (
                              <div
                                key={mKey}
                                className="overflow-hidden rounded-xl border border-border bg-card/30"
                              >
                                <button
                                  type="button"
                                  onClick={() => toggleMilestoneCollapse(mKey)}
                                  className="flex w-full flex-col gap-2 px-4 py-3 text-left transition-colors hover:bg-muted/25"
                                >
                                  <div className="flex w-full items-center justify-between gap-3">
                                    <div className="flex min-w-0 items-center gap-2">
                                      {isCollapsed ? (
                                        <ChevronRightIcon className="size-4 shrink-0 text-muted-foreground" />
                                      ) : (
                                        <ChevronDownIcon className="size-4 shrink-0 text-muted-foreground" />
                                      )}
                                      <TargetIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                      <span className="truncate text-xs font-semibold text-foreground">
                                        {milestone.title}
                                      </span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-2 text-3xs text-muted-foreground tabular-nums">
                                      {milestone.targetDate ? (
                                        <span>{milestone.targetDate}</span>
                                      ) : null}
                                      <span>
                                        {mDone}/{mTotal}
                                      </span>
                                    </div>
                                  </div>
                                  {milestone.goal ? (
                                    <p className="pl-6 text-xs leading-relaxed text-muted-foreground">
                                      {milestone.goal}
                                    </p>
                                  ) : null}
                                  <div className="pl-6">
                                    <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                                      <div
                                        className="h-full rounded-full bg-foreground/75"
                                        style={{ width: `${mPct}%` }}
                                      />
                                    </div>
                                  </div>
                                </button>

                                {!isCollapsed ? (
                                  <div className="divide-y divide-border border-t border-border">
                                    {visibleTasks.length === 0 ? (
                                      <div className="px-4 py-4 text-xs text-muted-foreground">
                                        <T>No tasks match the current filter in this milestone.</T>
                                      </div>
                                    ) : (
                                      visibleTasks.map((task) => {
                                        const modelSpec = ROADMAP_MODELS[task.model];
                                        const verifierSpec = ROADMAP_MODELS[task.verifier];
                                        return (
                                          <div
                                            key={task.id}
                                            className={cn(
                                              "flex flex-col gap-2.5 px-4 py-3 transition-colors hover:bg-muted/20",
                                              task.status === "done" && "opacity-60",
                                            )}
                                          >
                                            <div className="flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between">
                                              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                                <button
                                                  type="button"
                                                  onClick={() =>
                                                    void handleCycleTaskStatus(
                                                      project,
                                                      milestone.id,
                                                      task.id,
                                                    )
                                                  }
                                                  className="mt-0.5 shrink-0 cursor-pointer"
                                                  aria-label={gt`Cycle status for ${{ title: task.title }}`}
                                                >
                                                  <StatusGlyph status={task.status} />
                                                </button>
                                                <div className="min-w-0 flex-1 space-y-1">
                                                  <div className="flex flex-wrap items-center gap-2">
                                                    <span className="font-mono text-3xs font-medium text-muted-foreground">
                                                      {task.id}
                                                    </span>
                                                    <span className="text-xs font-medium text-foreground">
                                                      {task.title}
                                                    </span>
                                                  </div>
                                                  {task.summary ? (
                                                    <p className="text-xs leading-relaxed text-muted-foreground">
                                                      {task.summary}
                                                    </p>
                                                  ) : null}
                                                  {task.acceptance.length > 0 ? (
                                                    <ul className="space-y-0.5 pt-1 text-3xs text-muted-foreground">
                                                      {task.acceptance.map((criterion) => (
                                                        <li
                                                          key={criterion}
                                                          className="flex items-start gap-1.5"
                                                        >
                                                          <span className="mt-1 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
                                                          <span>{criterion}</span>
                                                        </li>
                                                      ))}
                                                    </ul>
                                                  ) : null}
                                                  {task.ownedPaths.length > 0 ? (
                                                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                                      {task.ownedPaths.map((owned) => (
                                                        <span
                                                          key={owned}
                                                          className="inline-flex items-center gap-1 rounded bg-muted/50 px-1.5 py-0.5 font-mono text-4xs text-muted-foreground"
                                                        >
                                                          <FolderIcon className="size-2.5" />
                                                          {owned}
                                                        </span>
                                                      ))}
                                                    </div>
                                                  ) : null}
                                                </div>
                                              </div>

                                              <div className="flex shrink-0 flex-wrap items-center gap-1.5 sm:justify-end">
                                                <span className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card/60 px-2 py-0.5 text-3xs text-foreground">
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
                                                <Select
                                                  value={task.effort}
                                                  onValueChange={(value) => {
                                                    if (
                                                      value === "low" ||
                                                      value === "medium" ||
                                                      value === "high" ||
                                                      value === "xhigh"
                                                    ) {
                                                      void handleUpdateTaskEffort(
                                                        project,
                                                        milestone.id,
                                                        task.id,
                                                        value,
                                                      );
                                                    }
                                                  }}
                                                >
                                                  <SelectTrigger
                                                    aria-label={gt`Effort level for ${{ title: task.title }}`}
                                                    size="xs"
                                                    variant="ghost"
                                                    className="w-auto min-w-0"
                                                  >
                                                    <SelectValue>
                                                      {m(ROADMAP_EFFORT_LABELS[task.effort])}
                                                    </SelectValue>
                                                  </SelectTrigger>
                                                  <SelectPopup
                                                    align="end"
                                                    alignItemWithTrigger={false}
                                                  >
                                                    {ROADMAP_EFFORT_ORDER.map((level) => (
                                                      <SelectItem key={level} value={level}>
                                                        {m(ROADMAP_EFFORT_LABELS[level])}
                                                      </SelectItem>
                                                    ))}
                                                  </SelectPopup>
                                                </Select>
                                                <span className="text-3xs text-muted-foreground tabular-nums">
                                                  ~{task.estimatedQuotaPercent}% ·{" "}
                                                  {m(verifierSpec.shortLabel)}
                                                </span>
                                                <Button
                                                  size="xs"
                                                  variant="ghost"
                                                  onClick={() =>
                                                    handleAskPmAboutTask(project, task)
                                                  }
                                                  aria-label={gt`Ask PM about ${{ title: task.title }}`}
                                                >
                                                  <MessageSquarePlusIcon className="size-3" />
                                                </Button>
                                                <Button
                                                  size="xs"
                                                  variant="secondary"
                                                  disabled={launchingId !== null}
                                                  onClick={() =>
                                                    void handleKickOff(project, milestone, task)
                                                  }
                                                >
                                                  <PlayIcon className="size-3" />
                                                  <T>Kick off</T>
                                                </Button>
                                                <Button
                                                  size="icon-xs"
                                                  variant="ghost"
                                                  onClick={() =>
                                                    void handleDeleteTask(
                                                      project,
                                                      milestone.id,
                                                      task.id,
                                                    )
                                                  }
                                                  aria-label={gt`Delete ${{ title: task.title }}`}
                                                >
                                                  <Trash2Icon className="size-3 text-muted-foreground" />
                                                </Button>
                                              </div>
                                            </div>
                                          </div>
                                        );
                                      })
                                    )}
                                  </div>
                                ) : null}
                              </div>
                            );
                          })}
                        </div>
                      </section>
                    );
                  })}
                </div>
              </div>
            </WorkspacePageContainer>
          </ScrollArea>

          {/* Right Split-Pane: Embedded Per-Project / Portfolio PM & Audit Agent */}
          {showPmPane ? (
            <RoadmapPmPane
              activeProject={activeProject}
              allProjects={liveProjects}
              paceSummary={rankedPace}
              pendingPrompt={pendingPmPrompt}
              onClearPendingPrompt={() => setPendingPmPrompt(null)}
              onSyncRoadmaps={() => setSyncTick((t) => t + 1)}
            />
          ) : null}
        </div>
      </div>
    </AppRouteModal>
  );
}
