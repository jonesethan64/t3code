import { selectionKey, type RunSettings } from "./TaskActions";
import { RoadmapBurndown } from "./RoadmapBurndown";
import { openDecisions, startScope } from "@t3tools/shared/roadmap";
import { holdReason, phaseOf, type Job } from "@t3tools/shared/roadmap";
import { collectInboxEntries, RoadmapInboxView } from "./RoadmapInboxView";
import { RoadmapQueueView, type QueueTaskEntry } from "./RoadmapQueueView";
import { CompactBurndownHeader } from "./CompactBurndownHeader";
import { CompactTaskTile } from "./CompactTaskTile";
import { CategoryDiagramView } from "./CategoryDiagramView";
import { PlaytestCapturePanel } from "./PlaytestCapturePanel";
import { DesignDecisionsInbox, type PendingDecisionEntry } from "./DesignDecisionsPanel";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { executeAtomQuery, runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { ProviderInstanceId } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowDownUpIcon,
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ClockIcon,
  Columns3Icon,
  CompassIcon,
  CpuIcon,
  Gamepad2Icon,
  ChartLineIcon,
  InboxIcon,
  LayoutGridIcon,
  LayersIcon,
  ListChecksIcon,
  ListOrderedIcon,
  MessageCircleIcon,
  PauseIcon,
  PlayIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  TargetIcon,
  Trash2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { isElectron } from "../../env";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProjects, useThreadShells } from "../../state/entities";
import { environmentPresentations } from "../../state/presentation";
import { projectEnvironment } from "../../state/projects";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { SidebarInset } from "../ui/sidebar";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import { toastManager } from "../ui/toast";
import {
  buildBurndownTimeline,
  rankSeriesForNextTask,
  readBurndownProfilesState,
} from "../usage/usageBurndown.logic";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { WorkspacePageHeader } from "../WorkspacePageHeader";
import {
  autoStartIssue,
  buildModelPaceDeltaMap,
  buildPlaytestIngestPrompt,
  categoryAccentColor,
  findPaceSeriesForModel,
  formatPriority,
  inferTaskCategory,
  isModelAbovePaceTarget,
  orderQueueEntries,
  quickActionInstruction,
  readQueuePreferences,
  saveQueuePreferences,
  scheduled,
  sortRoadmapTasks,
  TASK_SORT_OPTIONS,
  withDecisionAnswer,
  withStartDecision,
  withTaskSettings,
  withTriageDecision,
  ROADMAP_EFFORT_LABELS,
  ROADMAP_EFFORT_ORDER,
  ROADMAP_FILE_PATH,
  ROADMAP_MODELS,
  ROADMAP_MODEL_ORDER,
  buildTaskKickoffPrompt,
  countDocumentTasks,
  createEmptyRoadmapDocument,
  isRoadmapModelKey,
  modelOptionsForEffort,
  nextTaskIdForDocument,
  workerActivity,
  parseRoadmapDocument,
  serializeRoadmapDocument,
  type ProjectRoadmapDocument,
  type RoadmapEffortLevel,
  type RoadmapMilestone,
  type RoadmapModelKey,
  type RoadmapQueuePreferences,
  type RoadmapTask,
  type RoadmapTaskStatus,
  type TaskSortDirection,
  type TaskSortKey,
  type TriageDecision,
} from "./roadmapDashboard.logic";
import {
  DAY_OF_WEEK_ORDER,
  DAY_SHORT_LABELS,
  PC_CAPACITY_PRESETS,
  PC_MODE_LABELS,
  RESOURCE_PROFILE_META,
  RESOURCE_PROFILE_ORDER,
  evaluateTaskAdmission,
  formatMinutesAsTime,
  isResourceProfile,
  parseTimeToMinutes,
  readPcResourceSettings,
  resolveActivePcMode,
  savePcResourceSettings,
  sumResourceUsage,
  type DayOfWeek,
  type PcModeOverride,
  type PcResourceSettings,
  type PcScheduleBlock,
  type ResourceProfile,
} from "./roadmapResources.logic";
import { RoadmapPmPane } from "./RoadmapPmPane";

type StatusFilter =
  | "active"
  | "decisions"
  | "approved"
  | "todo"
  | "in-progress"
  | "deferred"
  | "rejected"
  | "done"
  | "all";

type TaskLayoutMode = "board" | "grid" | "diagram";
type TaskGroupBy = "category" | "status" | "milestone" | "model" | "flat";

function projectKeyOf(project: EnvironmentProject): string {
  return `${project.environmentId}:${project.id}`;
}

export function RoadmapPage() {
  const gt = useGT();
  const m = useMessages();
  const projects = useProjects();
  const threadShells = useThreadShells();
  const handleNewThread = useNewThreadHandler();
  const snapshots = useRef(new WeakMap<ProjectRoadmapDocument, string | null>());
  const generation = useRef(0);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);

  const [view, setView] = useState<"tasks" | "queue" | "inbox" | "burndown">("tasks");
  const [selectedTasks, setSelectedTasks] = useState<ReadonlySet<string>>(new Set());
  const [saving, setSaving] = useState(false);
  const savingRef = useRef(false);
  const [draftPaths, setDraftPaths] = useState("");
  const [now, setNow] = useState(() => Date.now());
  const liveProjects = projects.filter((p) => p.archivedAt == null && p.title !== "No project");
  const projectsSignature = liveProjects.map((p) => `${p.environmentId}:${p.id}`).join("|");

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- 60s timer keeps active PC schedule windows in sync with wall clock
  useEffect(() => {
    const interval = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(interval);
  }, []);

  const [pcSettings, setPcSettings] = useState<PcResourceSettings>(() => readPcResourceSettings());
  const [showScheduleDrawer, setShowScheduleDrawer] = useState(false);
  const [newBlockLabel, setNewBlockLabel] = useState("");
  const [newBlockMode, setNewBlockMode] = useState<"light-only" | "exclusive">("exclusive");
  const [newBlockStart, setNewBlockStart] = useState("20:00");
  const [newBlockEnd, setNewBlockEnd] = useState("23:00");
  const [newBlockDays, setNewBlockDays] = useState<readonly DayOfWeek[]>([1, 2, 3, 4, 5]);
  const [blockedTaskNotice, setBlockedTaskNotice] = useState<{
    readonly project: EnvironmentProject;
    readonly milestone: RoadmapMilestone;
    readonly task: RoadmapTask;
    readonly reason: string;
  } | null>(null);

  const updatePcSettings = (updater: (prev: PcResourceSettings) => PcResourceSettings) => {
    setPcSettings((prev) => {
      const next = updater(prev);
      savePcResourceSettings(next);
      return next;
    });
  };

  const [docsByProject, setDocsByProject] = useState<
    Readonly<Record<string, ProjectRoadmapDocument>>
  >({});
  const [syncing, setSyncing] = useState(false);
  const [syncTick, setSyncTick] = useState(0);

  const [selectedProjectKey, setSelectedProjectKey] = useState<string>("all");
  const [modelFilter, setModelFilter] = useState<RoadmapModelKey | "all">("all");
  const [categoryFilter, setCategoryFilter] = useState<string>("all");
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [fitsBudgetOnly, setFitsBudgetOnly] = useState(false);
  const [searchQuery, setSearchQuery] = useState("");
  const [taskLayout, setTaskLayout] = useState<TaskLayoutMode>("board");
  const [groupBy, setGroupBy] = useState<TaskGroupBy>("category");
  const [sortKey, setSortKey] = useState<TaskSortKey>("smart");
  const [sortDir, setSortDir] = useState<TaskSortDirection>("desc");
  const [expandedTaskIds, setExpandedTaskIds] = useState<ReadonlySet<string>>(() => new Set());
  const [collapsedMilestones, setCollapsedMilestones] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  const [showPmPane, setShowPmPane] = useState(true);
  const [showPcBar, setShowPcBar] = useState(false);
  const [showPlaytestPanel, setShowPlaytestPanel] = useState(false);
  const [playtestProjectKey, setPlaytestProjectKey] = useState<string>("");
  const [pendingPmPrompt, setPendingPmPrompt] = useState<string | null>(null);
  const [queuePrefs, setQueuePrefs] = useState<RoadmapQueuePreferences>(readQueuePreferences);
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
  const [draftResourceProfile, setDraftResourceProfile] = useState<ResourceProfile>("medium");
  const [draftVerifier, setDraftVerifier] = useState<RoadmapModelKey>("gemini");
  const [draftQuota, setDraftQuota] = useState(8);

  // Load <repo>/ROADMAP.json for every registered project via T3 server RPC.
  const loadRoadmaps = useEffectEvent(async (_signature: string, _tick: number) => {
    const ticket = ++generation.current;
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
          if (parsed) {
            snapshots.current.set(parsed, result.value.contents);
            return [key, parsed] as const;
          }
        }
        const empty = createEmptyRoadmapDocument(project.title);
        if (result._tag === "Success" && result.value.exists === false)
          snapshots.current.set(empty, null);
        return [key, empty] as const;
      }),
    );
    if (ticket === generation.current) setDocsByProject(Object.fromEntries(entries));
    setSyncing(false);
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads ROADMAP.json files from registered project workspaces on mount and explicit refresh
  useEffect(() => {
    void Promise.resolve().then(() => loadRoadmaps(projectsSignature, syncTick));
  }, [projectsSignature, syncTick]);

  const writeProjectDocument = async (
    project: EnvironmentProject,
    nextDocOrTransform:
      | ProjectRoadmapDocument
      | ((latestDoc: ProjectRoadmapDocument) => ProjectRoadmapDocument | null),
    startIdsInput: string[] = [],
    options?: {
      readonly syncQueueConfig?: boolean;
      readonly queuePrefsOverride?: RoadmapQueuePreferences;
      readonly pcSettingsOverride?: PcResourceSettings;
    },
  ) => {
    const key = projectKeyOf(project);
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
      const effectiveQueuePrefs = options?.queuePrefsOverride ?? queuePrefs;
      const effectivePcSettings = options?.pcSettingsOverride ?? pcSettings;
      const attemptWrite = async (
        baseDoc: ProjectRoadmapDocument | undefined,
        expectedRoadmap: string | null | undefined,
      ) => {
        if (!baseDoc || expectedRoadmap === undefined) return { ok: false as const, retry: true };
        const nextDoc =
          typeof nextDocOrTransform === "function"
            ? nextDocOrTransform(baseDoc)
            : nextDocOrTransform;
        if (!nextDoc) return { ok: false as const, retry: false };
        const startIds = [...startIdsInput];
        const previous = baseDoc.milestones.flatMap((m) => m.tasks);
        for (const m of nextDoc.milestones)
          for (const t of m.tasks) {
            const prior = previous.find((p) => p.id === t.id);
            if (
              t.startApproval &&
              prior?.startApproval &&
              t.startApproval.token === prior.startApproval.token &&
              phaseOf(prior) === "queued" &&
              (phaseOf(t) !== "queued" || startScope(prior) !== startScope(t))
            ) {
              delete t.startApproval;
              delete t.queueReason;
              if (!startIds.includes(t.id)) startIds.push(t.id);
            }
          }
        const contents = serializeRoadmapDocument(nextDoc);
        const includeStarts =
          startIds.length > 0 || (options?.syncQueueConfig === true && expectedRoadmap !== null);
        const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: ROADMAP_FILE_PATH,
            contents,
            expectedRoadmap,
            ...(includeStarts
              ? {
                  roadmapStarts: {
                    ids: startIds,
                    capacity: [
                      effectivePcSettings.capacity.cpu,
                      effectivePcSettings.capacity.gpu,
                      effectivePcSettings.capacity.ram,
                    ] as const,
                    windows:
                      effectivePcSettings.override === "auto"
                        ? effectivePcSettings.blocks
                            .filter((b) => b.enabled)
                            .map((b) => ({
                              days: b.days,
                              start: formatMinutesAsTime(b.startMinute),
                              end: formatMinutesAsTime(b.endMinute),
                              mode: b.mode,
                            }))
                        : effectivePcSettings.override === "full"
                          ? []
                          : [
                              {
                                days: [0, 1, 2, 3, 4, 5, 6],
                                start: "00:00",
                                end: "00:00",
                                mode: effectivePcSettings.override,
                              },
                            ],
                    quota: Object.fromEntries(
                      ROADMAP_MODEL_ORDER.map((modelKey) => {
                        const series = findPaceSeriesForModel(modelKey, timeline.allSeries);
                        return [
                          modelKey,
                          series ? Math.max(series.safeTodayPercent, series.remainingPercent) : 100,
                        ];
                      }),
                    ),
                    paceOnly: effectiveQueuePrefs.paceOnly,
                    paceDelta: paceDeltaMap,
                    ...(effectiveQueuePrefs.preferredModel !== "auto"
                      ? { preferredModel: effectiveQueuePrefs.preferredModel }
                      : {}),
                    paused: effectiveQueuePrefs.paused,
                  },
                }
              : {}),
          },
        });
        if (result._tag === "Success") {
          generation.current++;
          snapshots.current.set(nextDoc, contents);
          setDocsByProject((prev) => ({ ...prev, [key]: nextDoc }));
          return { ok: true as const, retry: false };
        }
        return { ok: false as const, retry: true };
      };

      const original = docsByProject[key];
      const expectedRoadmap = original ? snapshots.current.get(original) : undefined;
      const first = await attemptWrite(original, expectedRoadmap);
      if (first.ok) return true;

      // Auto-reconcile once if ROADMAP.json changed on disk (e.g. scheduler heartbeat or PM edit).
      if (first.retry && typeof nextDocOrTransform === "function") {
        const freshResult = await executeAtomQuery(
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
        if (freshResult._tag === "Success") {
          const freshRaw = freshResult.value.exists !== false ? freshResult.value.contents : null;
          const freshDoc = freshRaw
            ? parseRoadmapDocument(freshRaw, project.title)
            : createEmptyRoadmapDocument(project.title);
          if (freshDoc) {
            snapshots.current.set(freshDoc, freshRaw ?? null);
            const second = await attemptWrite(freshDoc, freshRaw ?? null);
            if (second.ok) return true;
          }
        }
      }

      toastManager.add({
        type: "error",
        title: gt`Save failed or roadmap changed. Refreshing the latest version.`,
      });
      setSyncTick((t) => t + 1);
      return false;
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- poll server-owned workflow state and resync on focus/visibility
  useEffect(() => {
    const resync = () => {
      if (!document.hidden && !savingRef.current) setSyncTick((t) => t + 1);
    };
    const id = setInterval(resync, 5000);
    window.addEventListener("focus", resync);
    document.addEventListener("visibilitychange", resync);
    return () => {
      clearInterval(id);
      window.removeEventListener("focus", resync);
      document.removeEventListener("visibilitychange", resync);
    };
  }, []);

  // Live Burndown pace advisor
  const burndownState = readBurndownProfilesState();
  const activeProfile =
    burndownState.profiles.find((p) => p.id === burndownState.activeProfileId) ??
    burndownState.profiles[0]!;
  const timeline = buildBurndownTimeline(presentations, now, [], activeProfile);
  const rankedPace = rankSeriesForNextTask(timeline.visibleSeries);
  const hasLivePace = timeline.allSeries.length > 0;
  const paceDeltaMap = buildModelPaceDeltaMap(timeline.allSeries);

  const activeProject =
    selectedProjectKey === "all"
      ? null
      : (liveProjects.find((p) => projectKeyOf(p) === selectedProjectKey) ?? null);

  const visibleProjects = activeProject ? [activeProject] : liveProjects;
  const playtestProject =
    liveProjects.find((p) => projectKeyOf(p) === playtestProjectKey) ??
    activeProject ??
    liveProjects[0] ??
    null;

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
      ownedPaths: draftPaths
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean),
      model: draftModel,
      effort: draftEffort,
      resourceProfile: draftResourceProfile,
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

    if (
      !(await writeProjectDocument(effectiveDraftProject, {
        ...effectiveDraftDoc,
        milestones: nextMilestones,
      }))
    )
      return;
    setDraftPaths("");
    setDraftTitle("");
    setDraftSummary("");
    setDraftAcceptance("");
    setAddingTask(false);
  };

  const changeTask = async (
    project: EnvironmentProject,
    task: RoadmapTask,
    change: (job: Job) => void,
  ) => {
    await writeProjectDocument(project, (latestDoc) => ({
      ...latestDoc,
      milestones: latestDoc.milestones.map((m) => ({
        ...m,
        tasks: m.tasks.map((t) => {
          if (t.id !== task.id) return t;
          const copy = structuredClone(t);
          change(copy);
          return copy;
        }),
      })),
    }));
  };

  const triageTask = async (
    project: EnvironmentProject,
    task: RoadmapTask,
    decision: TriageDecision,
  ) => {
    if (task.status !== "todo" || busy.includes(task)) return false;
    const ok = await writeProjectDocument(
      project,
      (latestDoc) => ({
        ...latestDoc,
        milestones: latestDoc.milestones.map((m) => ({
          ...m,
          tasks: m.tasks.map((t) =>
            t.id === task.id ? withTriageDecision(t, decision, Date.now()) : t,
          ),
        })),
      }),
      task.startApproval ? [task.id] : [],
    );
    if (ok) {
      const label =
        decision === "approved"
          ? gt`Added to Approved Queue (click Send to auto-run)`
          : decision === "deferred"
            ? gt`Task deferred`
            : decision === "rejected"
              ? gt`Task rejected`
              : gt`Task restored`;
      toastManager.add({ type: "success", title: label });
    }
    return ok;
  };

  const decideStarts = async (
    project: EnvironmentProject,
    selected: RoadmapTask[],
    approve: boolean,
  ) => {
    const doc = docsByProject[projectKeyOf(project)];
    if (
      !doc ||
      !selected.length ||
      selected.some(
        (t) => !jobs(project).includes(t) || (approve && (!!autoStartIssue(t) || busy.includes(t))),
      )
    )
      return false;
    const selectedIds = new Set(selected.map((t) => t.id));
    const approvedAt = Date.now();
    const ok = await writeProjectDocument(
      project,
      (latestDoc) => ({
        ...latestDoc,
        milestones: latestDoc.milestones.map((m) => ({
          ...m,
          tasks: m.tasks.map((t) => {
            if (!selectedIds.has(t.id)) return t;
            return withStartDecision(t, approve ? crypto.randomUUID() : null, approvedAt);
          }),
        })),
      }),
      [...selectedIds],
    );
    if (ok) setSelectedTasks(new Set());
    if (ok)
      toastManager.add({
        type: "success",
        title: approve ? gt`Approved queue sent to auto-run` : gt`Auto-start approval revoked`,
      });
    return ok;
  };

  const syncDecisionsToPm = (project: EnvironmentProject, doc: ProjectRoadmapDocument) => {
    const allTasks = doc.milestones.flatMap((m) => m.tasks);
    const approvedList = allTasks.filter((t) => phaseOf(t) === "approved").map((t) => t.id);
    const deferredList = allTasks.filter((t) => phaseOf(t) === "deferred").map((t) => t.id);
    const rejectedList = allTasks.filter((t) => phaseOf(t) === "rejected").map((t) => t.id);
    const prioritized = allTasks
      .filter((t) => (t.priority ?? 0) !== 0 && t.status === "todo")
      .map((t) => `${t.id} (${formatPriority(t.priority)})`);
    setSelectedProjectKey(projectKeyOf(project));
    setShowPmPane(true);
    setPendingPmPrompt(
      [
        `Sync with my latest dashboard triage for ${doc.projectName} (ROADMAP.json is already updated):`,
        approvedList.length ? `- Approved queue: ${approvedList.join(", ")}` : null,
        prioritized.length ? `- Priority overrides: ${prioritized.join(", ")}` : null,
        deferredList.length ? `- Deferred: ${deferredList.join(", ")}` : null,
        rejectedList.length ? `- Rejected (do not re-propose): ${rejectedList.join(", ")}` : null,
        "Acknowledge in 3 lines and update pmMemory if any standing constraints changed.",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  };

  const changeSettings = async (
    project: EnvironmentProject,
    task: RoadmapTask,
    patch: RunSettings,
  ) => {
    if (task.status !== "todo" || busy.includes(task)) return false;
    let updatedTask: RoadmapTask | null = null;
    const ok = await writeProjectDocument(
      project,
      (latestDoc) => ({
        ...latestDoc,
        milestones: latestDoc.milestones.map((m) => ({
          ...m,
          tasks: m.tasks.map((t) => {
            if (t.id !== task.id) return t;
            updatedTask = withTaskSettings(t, patch, Date.now(), crypto.randomUUID());
            return updatedTask;
          }),
        })),
      }),
      task.startApproval ? [task.id] : [],
    );
    if (ok && updatedTask && (updatedTask as RoadmapTask).startApproval) {
      const savedTask = updatedTask as RoadmapTask;
      toastManager.add({
        type: "success",
        title: gt`Auto-start settings updated`,
        description:
          ROADMAP_MODELS[savedTask.model].plainLabel +
          " · " +
          m(ROADMAP_EFFORT_LABELS[savedTask.effort]) +
          " · " +
          formatPriority(savedTask.priority),
      });
    }
    return ok;
  };

  const handleDeleteTask = async (
    project: EnvironmentProject,
    milestoneId: string,
    taskId: string,
  ) => {
    const doc = docsByProject[projectKeyOf(project)];
    if (
      !doc ||
      jobs(project).some((t) => t.id === taskId && (busy.includes(t) || phaseOf(t) === "queued"))
    )
      return;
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

  const shellMap = new Map(threadShells.map((s) => [s.environmentId + ":" + s.id, s]));
  const activity = (p: EnvironmentProject, t: RoadmapTask) => {
    const find = (id?: string | null) => workerActivity(shellMap.get(p.environmentId + ":" + id));
    const worker = find(t.linkedThreadId);
    return worker === "active" || !t.reviewThreadId ? worker : find(t.reviewThreadId);
  };
  const jobs = (p: EnvironmentProject) =>
    docsByProject[projectKeyOf(p)]?.milestones.flatMap((m) => m.tasks) ?? [];
  const busy = liveProjects.flatMap((p) => jobs(p).filter((t) => activity(p, t) === "active"));
  const runningProfiles = busy.map((t) =>
    t.operation && t.reservedUntil && Date.parse(t.reservedUntil) > now
      ? t.operation
      : t.resourceProfile,
  );
  const runningUsage = sumResourceUsage(runningProfiles);
  const nowDate = new Date(now);
  const activePcMode = resolveActivePcMode(pcSettings, nowDate);
  const enabledBlockCount = pcSettings.blocks.filter((b) => b.enabled).length;
  const currentDayOfWeek = nowDate.getDay() as DayOfWeek;
  const currentMinuteOfDay = nowDate.getHours() * 60 + nowDate.getMinutes();

  const handleAddScheduleBlock = () => {
    const startMinute = parseTimeToMinutes(newBlockStart);
    const endMinute = parseTimeToMinutes(newBlockEnd);
    if (startMinute === null || endMinute === null || startMinute === endMinute) {
      toastManager.add({
        type: "error",
        title: gt`Enter a valid start and end time`,
      });
      return;
    }
    if (newBlockDays.length === 0) {
      toastManager.add({
        type: "error",
        title: gt`Select at least one day of the week`,
      });
      return;
    }
    const label =
      newBlockLabel.trim() ||
      (newBlockMode === "exclusive" ? gt`Full PC Use` : gt`Light Tasks Only`);
    const nextBlock: PcScheduleBlock = {
      id: `block-${now}`,
      label,
      days: [...newBlockDays],
      startMinute,
      endMinute,
      mode: newBlockMode,
      enabled: true,
    };
    updatePcSettings((prev) => ({
      ...prev,
      blocks: [...prev.blocks, nextBlock],
    }));
    setNewBlockLabel("");
  };

  const handleKickOff = async (
    project: EnvironmentProject,
    milestone: RoadmapMilestone,
    task: RoadmapTask,
  ) => {
    if (launchingId !== null) return;
    const hold = holdReason(task, jobs(project), busy);
    if (
      savingRef.current ||
      hold ||
      busy.includes(task) ||
      scheduled(task, Date.now()) ||
      task.status !== "todo"
    ) {
      toastManager.add({
        type: "warning",
        title: hold ?? gt`Reopen this task before starting another worker`,
      });
      return;
    }
    {
      const admission = evaluateTaskAdmission({
        taskProfile: task.resourceProfile,
        runningUsage,
        activeMode: activePcMode,
      });
      if (!admission.allowed && admission.reason) {
        setBlockedTaskNotice({ project, milestone, task, reason: admission.reason });
        toastManager.add({
          type: "warning",
          title: gt`Held by PC budget`,
          description: admission.reason,
        });
        return;
      }
    }
    setBlockedTaskNotice(null);
    setLaunchingId(task.id);
    try {
      const spec = ROADMAP_MODELS[task.model];
      const created = await handleNewThread(scopeProjectRef(project.environmentId, project.id), {
        envMode: "worktree",
        prompt: buildTaskKickoffPrompt(task, milestone.title, project.workspaceRoot),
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
        const key = projectKeyOf(project);

        const doc = docsByProject[key];
        if (doc) {
          const nextStatus: RoadmapTaskStatus =
            task.status === "todo" ? "in-progress" : task.status;
          const nextDoc: ProjectRoadmapDocument = {
            ...doc,
            milestones: doc.milestones.map((m) =>
              m.id === milestone.id
                ? {
                    ...m,
                    tasks: m.tasks.map((t) =>
                      t.id === task.id
                        ? {
                            ...t,
                            phase: "running" as const,
                            startedAt: new Date().toISOString(),
                            status: nextStatus,
                            linkedThreadId: created.threadId,
                          }
                        : t,
                    ),
                  }
                : m,
            ),
          };
          if (!(await writeProjectDocument(project, nextDoc)))
            toastManager.add({
              type: "warning",
              title: gt`Draft created without a task link`,
              description: String(created.threadId),
            });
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

  const answerTaskDecision = async (
    project: EnvironmentProject,
    task: RoadmapTask,
    decisionId: string,
    answer: string,
  ) => {
    const ok = await writeProjectDocument(project, (latestDoc) => ({
      ...latestDoc,
      milestones: latestDoc.milestones.map((ms) => ({
        ...ms,
        tasks: ms.tasks.map((t) =>
          t.id === task.id ? withDecisionAnswer(t, decisionId, answer, Date.now()) : t,
        ),
      })),
    }));
    if (ok) {
      toastManager.add({
        type: "success",
        title: gt`Creative decision saved for ${task.id}`,
      });
    }
    return ok;
  };

  const handlePlaytestCreateTasks = ({
    project,
    notes,
    autoApproveUnambiguous,
  }: {
    readonly project: EnvironmentProject;
    readonly notes: string;
    readonly autoApproveUnambiguous: boolean;
  }) => {
    setSelectedProjectKey(projectKeyOf(project));
    setShowPmPane(true);
    setPendingPmPrompt(
      buildPlaytestIngestPrompt({
        projectName: project.title,
        notes,
        autoApproveUnambiguous,
      }),
    );
    toastManager.add({
      type: "info",
      title: gt`Staged in ${{ project: project.title }} PM composer — review and press Send`,
    });
  };

  const handleStartVoiceDiscussion = (project: EnvironmentProject | null, seedNotes = "") => {
    if (project) setSelectedProjectKey(projectKeyOf(project));
    setShowPmPane(true);
    const label = project ? project.title : "all projects";
    const base = quickActionInstruction("discuss", label);
    const text = seedNotes ? `${base}\n\nPlaytest notes to discuss first:\n${seedNotes}` : base;
    setPendingPmPrompt(text);
    toastManager.add({
      type: "info",
      title: gt`Discussion prompt staged in PM composer — press Send when ready`,
    });
  };

  const handleSmartAutoQueue = async (project: EnvironmentProject) => {
    const allTasks = jobs(project);
    const eligible = allTasks.filter((t) => {
      if (t.status !== "todo" || busy.includes(t) || scheduled(t, now) || autoStartIssue(t))
        return false;
      const p = phaseOf(t);
      if (p === "deferred" || p === "rejected") return false;
      if (queuePrefs.paceOnly && !isModelAbovePaceTarget(t.model, paceDeltaMap, hasLivePace)) {
        return false;
      }
      if (queuePrefs.preferredModel !== "auto" && t.model !== queuePrefs.preferredModel) {
        return false;
      }
      return true;
    });
    if (eligible.length === 0) {
      toastManager.add({
        type: "info",
        title: queuePrefs.paceOnly
          ? gt`No ready tasks match models currently above burndown pace target`
          : gt`No eligible tasks ready to auto-queue`,
      });
      return;
    }
    const sorted = sortRoadmapTasks(
      eligible,
      "smart",
      "desc",
      paceDeltaMap,
      queuePrefs.preferredModel,
    );
    await decideStarts(project, [...sorted], true);
  };

  const toggleTaskExpand = (taskKey: string) => {
    setExpandedTaskIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskKey)) next.delete(taskKey);
      else next.add(taskKey);
      return next;
    });
  };

  const jumpToTask = (project: EnvironmentProject, task: RoadmapTask) => {
    const pKey = projectKeyOf(project);
    setTaskLayout("board");
    setSearchQuery(task.id);
    setStatusFilter("all");
    setModelFilter("all");
    setCategoryFilter("all");
    setFitsBudgetOnly(false);
    setCollapsedMilestones(new Set());
    setExpandedTaskIds((prev) => {
      const next = new Set(prev);
      next.add(`${pKey}:${task.id}`);
      return next;
    });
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
    const phase = phaseOf(task);
    const category = inferTaskCategory(task, milestoneTitle);
    if (modelFilter !== "all" && task.model !== modelFilter) return false;
    if (categoryFilter !== "all" && category !== categoryFilter) return false;
    if (statusFilter === "decisions") {
      if (openDecisions(task).length === 0 || task.status === "done") return false;
    } else if (statusFilter === "active") {
      if (
        (task.status === "done" && !busy.includes(task)) ||
        phase === "deferred" ||
        phase === "rejected"
      ) {
        return false;
      }
    } else if (statusFilter === "approved") {
      if (phase !== "approved") return false;
    } else if (statusFilter === "deferred") {
      if (phase !== "deferred") return false;
    } else if (statusFilter === "rejected") {
      if (phase !== "rejected") return false;
    } else if (statusFilter === "todo") {
      if (task.status !== "todo" || phase === "deferred" || phase === "rejected") return false;
    } else if (statusFilter !== "all" && task.status !== statusFilter) {
      return false;
    }
    if (fitsBudgetOnly && task.status !== "in-progress") {
      const admission = evaluateTaskAdmission({
        taskProfile: task.resourceProfile,
        runningUsage,
        activeMode: activePcMode,
      });
      if (!admission.allowed) return false;
    }
    const q = searchQuery.trim().toLowerCase();
    if (q) {
      const hay =
        `${task.id} ${task.title} ${task.summary} ${task.prompt ?? ""} ${category} ${task.acceptance.join(" ")} ${projectName} ${milestoneTitle}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

  const pendingDecisionEntries: PendingDecisionEntry[] = visibleProjects.flatMap((project) => {
    const doc = docsByProject[projectKeyOf(project)];
    if (!doc) return [];
    return doc.milestones.flatMap((ms) =>
      ms.tasks.flatMap((task) => {
        if (task.status === "done") return [];
        return openDecisions(task).map((decision) => ({
          project,
          milestoneTitle: ms.title,
          task,
          decision,
        }));
      }),
    );
  });

  const categoryCounts = new Map<string, number>();
  for (const project of visibleProjects) {
    const doc = docsByProject[projectKeyOf(project)];
    if (!doc) continue;
    for (const ms of doc.milestones) {
      for (const task of ms.tasks) {
        if (task.status === "done" && statusFilter === "active") continue;
        const cat = inferTaskCategory(task, ms.title);
        categoryCounts.set(cat, (categoryCounts.get(cat) ?? 0) + 1);
      }
    }
  }
  const sortedCategories = [...categoryCounts.entries()].toSorted((a, b) => b[1] - a[1]);

  const quotaMap = Object.fromEntries(
    ROADMAP_MODEL_ORDER.map((key) => [
      key,
      findPaceSeriesForModel(key, timeline.allSeries)?.safeTodayPercent ?? 0,
    ]),
  );

  const allTotals = liveProjects.reduce(
    (acc, project) => {
      const doc = docsByProject[projectKeyOf(project)];
      if (!doc) return acc;
      const counts = countDocumentTasks(doc);
      const resumed = jobs(project).filter((t) => t.status === "done" && busy.includes(t)).length;
      return {
        total: acc.total + counts.total,
        todo: acc.todo + counts.todo,
        inProgress: acc.inProgress + counts.inProgress + resumed,
        done: acc.done + counts.done - resumed,
      };
    },
    { total: 0, todo: 0, inProgress: 0, done: 0 },
  );

  const inboxEntries = collectInboxEntries(visibleProjects, docsByProject, activity);
  const visibleDocs = visibleProjects
    .map((p) => docsByProject[projectKeyOf(p)])
    .filter((d): d is ProjectRoadmapDocument => Boolean(d));

  const contentArea = workspaceAreaProps("home", 1, gt`Home`);
  const smartQueueProjects = activeProject ? [activeProject] : liveProjects;
  const smartQueueReadyCount = smartQueueProjects.reduce(
    (sum, project) =>
      sum +
      jobs(project).filter((t) => {
        if (t.status !== "todo" || busy.includes(t) || scheduled(t, now) || autoStartIssue(t))
          return false;
        const p = phaseOf(t);
        if (p === "deferred" || p === "rejected") return false;
        if (queuePrefs.paceOnly && !isModelAbovePaceTarget(t.model, paceDeltaMap, hasLivePace))
          return false;
        if (queuePrefs.preferredModel !== "auto" && t.model !== queuePrefs.preferredModel)
          return false;
        return true;
      }).length,
    0,
  );

  const handleSmartAutoQueueAll = async () => {
    for (const project of smartQueueProjects) {
      await handleSmartAutoQueue(project);
    }
  };

  const syncQueuePolicyToServer = async (
    nextQueuePrefs: RoadmapQueuePreferences,
    nextPcSettings: PcResourceSettings,
  ) => {
    const existingProjects = liveProjects.filter((p) => {
      const doc = docsByProject[projectKeyOf(p)];
      return Boolean(doc && snapshots.current.get(doc));
    });
    if (existingProjects.length === 0) return false;
    const targets = existingProjects.filter((p) => {
      const doc = docsByProject[projectKeyOf(p)];
      return (
        Boolean(doc?.queuePaused) !== nextQueuePrefs.paused ||
        jobs(p).some((t) => scheduled(t, now) || t.queueReason === "Queue paused")
      );
    });
    const toWrite = targets.length > 0 ? targets : [existingProjects[0]!];
    let synced = false;
    for (let i = 0; i < toWrite.length; i += 1) {
      const project = toWrite[i]!;
      const ok = await writeProjectDocument(
        project,
        (latestDoc) => {
          const { queuePaused: _prevPaused, ...rest } = latestDoc;
          return {
            ...rest,
            ...(nextQueuePrefs.paused ? { queuePaused: true } : {}),
            milestones: latestDoc.milestones.map((ms) => ({
              ...ms,
              tasks: ms.tasks.map((t) => {
                if (!nextQueuePrefs.paused && t.queueReason === "Queue paused") {
                  const copy = structuredClone(t);
                  delete copy.queueReason;
                  return copy;
                }
                return t;
              }),
            })),
          };
        },
        [],
        {
          syncQueueConfig: i === 0,
          queuePrefsOverride: nextQueuePrefs,
          pcSettingsOverride: nextPcSettings,
        },
      );
      if (ok && i === 0) synced = true;
    }
    return synced;
  };

  const handleToggleQueuePaused = async (nextPaused: boolean) => {
    const nextPrefs: RoadmapQueuePreferences = { ...queuePrefs, paused: nextPaused };
    saveQueuePreferences(nextPrefs);
    setQueuePrefs(nextPrefs);
    await syncQueuePolicyToServer(nextPrefs, pcSettings);
    toastManager.add({
      type: nextPaused ? "warning" : "success",
      title: nextPaused ? gt`Auto-queue paused` : gt`Auto-queue resumed`,
      description: nextPaused
        ? gt`Active workers finish safely; no new queued tasks will launch.`
        : gt`Scheduler will dispatch queued tasks in order.`,
    });
  };

  const handleUpdateQueuePrefsSynced = (
    updater: (prev: RoadmapQueuePreferences) => RoadmapQueuePreferences,
  ) => {
    const next = updater(queuePrefs);
    saveQueuePreferences(next);
    setQueuePrefs(next);
    void syncQueuePolicyToServer(next, pcSettings);
  };

  const handleUpdatePcOverrideSynced = (override: PcModeOverride) => {
    const next: PcResourceSettings = { ...pcSettings, override };
    savePcResourceSettings(next);
    setPcSettings(next);
    void syncQueuePolicyToServer(queuePrefs, next);
  };

  const handleReorderQueueEntries = async (ordered: readonly QueueTaskEntry[]) => {
    const orderByProject = new Map<
      string,
      { project: EnvironmentProject; orders: Map<string, number> }
    >();
    ordered.forEach((entry, idx) => {
      const pKey = projectKeyOf(entry.project);
      let bucket = orderByProject.get(pKey);
      if (!bucket) {
        bucket = { project: entry.project, orders: new Map() };
        orderByProject.set(pKey, bucket);
      }
      bucket.orders.set(entry.task.id, idx + 1);
    });

    for (const { project, orders } of orderByProject.values()) {
      const doc = docsByProject[projectKeyOf(project)];
      if (!doc) continue;
      const changed = doc.milestones.some((ms) =>
        ms.tasks.some((t) => {
          const desired = orders.get(t.id);
          return desired !== undefined && t.queueOrder !== desired;
        }),
      );
      if (!changed) continue;
      await writeProjectDocument(project, (latestDoc) => ({
        ...latestDoc,
        milestones: latestDoc.milestones.map((ms) => ({
          ...ms,
          tasks: ms.tasks.map((t) => {
            const desired = orders.get(t.id);
            if (desired === undefined) return t;
            return { ...t, queueOrder: desired };
          }),
        })),
      }));
    }
  };

  const handleResetManualQueueOrder = async (entries: readonly QueueTaskEntry[]) => {
    const idsByProject = new Map<string, { project: EnvironmentProject; ids: Set<string> }>();
    for (const entry of entries) {
      if (entry.task.queueOrder === undefined) continue;
      const pKey = projectKeyOf(entry.project);
      let bucket = idsByProject.get(pKey);
      if (!bucket) {
        bucket = { project: entry.project, ids: new Set() };
        idsByProject.set(pKey, bucket);
      }
      bucket.ids.add(entry.task.id);
    }
    for (const { project, ids } of idsByProject.values()) {
      await writeProjectDocument(project, (latestDoc) => ({
        ...latestDoc,
        milestones: latestDoc.milestones.map((ms) => ({
          ...ms,
          tasks: ms.tasks.map((t) => {
            if (!ids.has(t.id)) return t;
            const copy = structuredClone(t);
            delete copy.queueOrder;
            return copy;
          }),
        })),
      }));
    }
    toastManager.add({
      type: "success",
      title: gt`Queue reset to automatic priority order`,
    });
  };

  const handleHoldQueuedTask = async (project: EnvironmentProject, task: RoadmapTask) => {
    await triageTask(project, task, "approved");
  };

  const handleHoldAllQueuedTasks = async (entries: readonly QueueTaskEntry[]) => {
    const byProject = new Map<string, { project: EnvironmentProject; ids: Set<string> }>();
    for (const entry of entries) {
      const pKey = projectKeyOf(entry.project);
      let bucket = byProject.get(pKey);
      if (!bucket) {
        bucket = { project: entry.project, ids: new Set() };
        byProject.set(pKey, bucket);
      }
      bucket.ids.add(entry.task.id);
    }
    const at = Date.now();
    for (const { project, ids } of byProject.values()) {
      await writeProjectDocument(
        project,
        (latestDoc) => ({
          ...latestDoc,
          milestones: latestDoc.milestones.map((ms) => ({
            ...ms,
            tasks: ms.tasks.map((t) => (ids.has(t.id) ? withTriageDecision(t, "approved", at) : t)),
          })),
        }),
        [...ids],
      );
    }
    toastManager.add({
      type: "success",
      title: gt`Moved queued tasks to Staged Approved`,
    });
  };

  const handleSendStagedEntries = async (entries: readonly QueueTaskEntry[]) => {
    const byProject = new Map<string, { project: EnvironmentProject; tasks: RoadmapTask[] }>();
    for (const entry of entries) {
      const pKey = projectKeyOf(entry.project);
      let bucket = byProject.get(pKey);
      if (!bucket) {
        bucket = { project: entry.project, tasks: [] };
        byProject.set(pKey, bucket);
      }
      bucket.tasks.push(entry.task);
    }
    for (const { project, tasks } of byProject.values()) {
      await decideStarts(project, tasks, true);
    }
  };

  const allTasksByProject = new Map<string, readonly RoadmapTask[]>(
    liveProjects.map((project) => [projectKeyOf(project), jobs(project)]),
  );
  const runningQueueEntries: QueueTaskEntry[] = [];
  const activeQueueEntries: QueueTaskEntry[] = [];
  const stagedQueueEntries: QueueTaskEntry[] = [];
  const readyBacklogEntries: QueueTaskEntry[] = [];
  for (const project of visibleProjects) {
    const doc = docsByProject[projectKeyOf(project)];
    if (!doc) continue;
    for (const milestone of doc.milestones) {
      for (const task of milestone.tasks) {
        const phase = phaseOf(task);
        const live = busy.includes(task);
        const entry: QueueTaskEntry = {
          project,
          milestone,
          task,
          targetDate: milestone.targetDate,
        };
        if (live || phase === "running" || phase === "verifying") {
          runningQueueEntries.push(entry);
        } else if (scheduled(task, now)) {
          activeQueueEntries.push(entry);
        } else if (task.status === "todo" && phase === "approved") {
          stagedQueueEntries.push(entry);
        } else if (
          task.status === "todo" &&
          phase !== "deferred" &&
          phase !== "rejected" &&
          !autoStartIssue(task)
        ) {
          readyBacklogEntries.push(entry);
        }
      }
    }
  }
  const orderedActiveQueue = orderQueueEntries(activeQueueEntries, {
    paceDeltaMap,
    preferredModel: queuePrefs.preferredModel,
    now,
  });
  const orderedReadyBacklog = orderQueueEntries(readyBacklogEntries, {
    paceDeltaMap,
    preferredModel: queuePrefs.preferredModel,
    now,
  });
  const queueBadgeCount = activeQueueEntries.length + runningQueueEntries.length;

  return (
    <SidebarInset
      {...contentArea}
      role="main"
      className="flex h-dvh min-h-0 min-w-0 flex-1 flex-col overflow-hidden bg-background"
    >
      {isElectron ? <WorkspacePageHeader electron /> : null}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        {/* Compact Main Header: Project Switcher + Primary Creative Actions */}
        <header className="flex min-h-11 shrink-0 flex-wrap items-center gap-1.5 border-b border-border px-3 py-1.5">
          <div className="flex flex-wrap items-center gap-1">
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
                  onClick={() => {
                    setSelectedProjectKey(key);
                    setPlaytestProjectKey(key);
                    setCategoryFilter("all");
                  }}
                >
                  {project.title}
                  <span className="ms-1 text-3xs text-muted-foreground tabular-nums">
                    {counts.done}/{counts.total}
                  </span>
                </Button>
              );
            })}
            <Button
              size="xs"
              variant={selectedProjectKey === "all" ? "secondary" : "ghost"}
              onClick={() => {
                setSelectedProjectKey("all");
                setCategoryFilter("all");
              }}
            >
              <T>All</T>
              <span className="ms-1 text-3xs text-muted-foreground tabular-nums">
                {allTotals.done}/{allTotals.total}
              </span>
            </Button>
          </div>

          <ToggleGroup
            aria-label={gt`Roadmap view`}
            variant="segmented"
            value={[view]}
            onValueChange={(vals) => {
              const v = vals[0];
              if (v === "tasks" || v === "queue" || v === "inbox" || v === "burndown") setView(v);
            }}
          >
            <Toggle value="tasks">
              <ListChecksIcon className="size-3.5" />
              <T>Home</T>
            </Toggle>
            <Toggle value="queue">
              <ListOrderedIcon className="size-3.5" />
              <T>Queue</T>
              {queuePrefs.paused ? (
                <span className="ms-1 rounded-full bg-warning-surface px-1.5 text-4xs font-semibold text-warning tabular-nums">
                  {queueBadgeCount > 0 ? `${queueBadgeCount}` : "II"}
                </span>
              ) : queueBadgeCount > 0 ? (
                <span className="ms-1 rounded-full bg-primary/15 px-1.5 text-4xs font-semibold text-primary tabular-nums">
                  {queueBadgeCount}
                </span>
              ) : null}
            </Toggle>
            <Toggle value="inbox">
              <InboxIcon className="size-3.5" />
              <T>Inbox</T>
              {inboxEntries.length > 0 ? (
                <span className="ms-1 rounded-full bg-amber-500/20 px-1.5 text-4xs font-semibold text-amber-600 dark:text-amber-400 tabular-nums">
                  {inboxEntries.length}
                </span>
              ) : null}
            </Toggle>
            <Toggle value="burndown">
              <ChartLineIcon className="size-3.5" />
              <T>Burndown</T>
            </Toggle>
          </ToggleGroup>

          <div
            className={cn(
              "ms-auto flex shrink-0 flex-wrap items-center gap-1.5",
              view !== "tasks" && "hidden",
            )}
          >
            <Button
              size="xs"
              variant={showPlaytestPanel ? "default" : "outline"}
              disabled={!playtestProject}
              onClick={() => setShowPlaytestPanel((prev) => !prev)}
            >
              <Gamepad2Icon className="size-3.5" />
              <T>Playtest</T>
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={!liveProjects.length}
              onClick={() => handleStartVoiceDiscussion(activeProject)}
            >
              <MessageCircleIcon className="size-3.5" />
              <T>Discuss</T>
            </Button>
            <Button
              size="xs"
              variant={addingTask ? "secondary" : "ghost"}
              onClick={() => setAddingTask((prev) => !prev)}
            >
              <PlusIcon className="size-3.5" />
              <T>New task</T>
            </Button>
            <Button
              size="xs"
              variant={showPcBar || showScheduleDrawer ? "secondary" : "ghost"}
              onClick={() => setShowPcBar((prev) => !prev)}
              title={gt`PC resource load & availability schedule`}
            >
              <span
                aria-hidden
                className="size-2 rounded-full"
                style={{
                  backgroundColor:
                    activePcMode.mode === "full"
                      ? "#22c55e"
                      : activePcMode.mode === "light-only"
                        ? "#f59e0b"
                        : "#f43f5e",
                }}
              />
              <CpuIcon className="size-3" />
              <span className="tabular-nums">
                {runningUsage.cpu}/{activePcMode.effectiveCapacity.cpu}
              </span>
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
        </header>

        {/* Main Body: Dedicated Burndown / Dedicated Queue / Dedicated Inbox / Split-Pane Home + Right PM Agent */}
        {view === "burndown" && <RoadmapBurndown now={now} back={() => setView("tasks")} />}
        {view === "queue" && (
          <RoadmapQueueView
            runningEntries={runningQueueEntries}
            activeQueueEntries={activeQueueEntries}
            stagedEntries={stagedQueueEntries}
            readyBacklogEntries={orderedReadyBacklog}
            docs={visibleDocs}
            allTasksByProject={allTasksByProject}
            busyTasks={busy}
            now={now}
            saving={saving}
            launching={launchingId !== null}
            queuePrefs={queuePrefs}
            pcSettings={pcSettings}
            activePcMode={activePcMode}
            runningUsage={runningUsage}
            paceDeltaMap={paceDeltaMap}
            hasLivePace={hasLivePace}
            onBack={() => setView("tasks")}
            onTogglePaused={handleToggleQueuePaused}
            onUpdateQueuePrefs={handleUpdateQueuePrefsSynced}
            onUpdatePcOverride={handleUpdatePcOverrideSynced}
            onReorderActiveQueue={handleReorderQueueEntries}
            onReorderStagedQueue={handleReorderQueueEntries}
            onResetManualOrder={handleResetManualQueueOrder}
            onUpdateSettings={changeSettings}
            onHoldQueuedTask={handleHoldQueuedTask}
            onHoldAllQueuedTasks={handleHoldAllQueuedTasks}
            onRemoveQueuedTask={async (project, task) => {
              await decideStarts(project, [task], false);
            }}
            onSendStagedTasks={handleSendStagedEntries}
            onTriageTask={triageTask}
            onKickOffTask={handleKickOff}
            onAskPm={(project, task) => {
              setView("tasks");
              handleAskPmAboutTask(project, task);
            }}
            onSelectTask={(project, task) => {
              setView("tasks");
              jumpToTask(project, task);
            }}
          />
        )}
        {view === "inbox" && (
          <RoadmapInboxView
            entries={inboxEntries}
            docs={visibleDocs}
            saving={saving}
            onBack={() => setView("tasks")}
            onChangeTask={changeTask}
            onSelectTask={(project, task) => {
              setView("tasks");
              jumpToTask(project, task);
            }}
          />
        )}
        <div
          className={cn("flex min-h-0 flex-1 flex-col lg:flex-row", view !== "tasks" && "hidden")}
        >
          <ScrollArea className="min-h-0 min-w-0 flex-1" observeContent>
            <WorkspacePageContainer width="full">
              <div className="space-y-3">
                {/* Live Smoothed Burndown + Recommended Model + Pace Gate */}
                <CompactBurndownHeader
                  now={now}
                  modelFilter={modelFilter}
                  onToggleModelFilter={(key) =>
                    setModelFilter((prev) => (prev === key ? "all" : key))
                  }
                  queuePrefs={queuePrefs}
                  onUpdateQueuePrefs={handleUpdateQueuePrefsSynced}
                  paceDeltaMap={paceDeltaMap}
                  hasLivePace={hasLivePace}
                  smartQueueCount={smartQueueReadyCount}
                  saving={saving}
                  onSmartAutoQueue={
                    smartQueueProjects.length > 0 ? () => void handleSmartAutoQueueAll() : null
                  }
                  onOpenFullBurndown={() => setView("burndown")}
                />

                {/* Compact Live Queue Strip (quick pause/resume + jump to Queue Manager) */}
                {queuePrefs.paused ||
                activeQueueEntries.length > 0 ||
                runningQueueEntries.length > 0 ||
                stagedQueueEntries.length > 0 ? (
                  <div
                    className={cn(
                      "flex flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs",
                      queuePrefs.paused
                        ? "border-warning/40 bg-warning-surface"
                        : "border-border bg-card/35",
                    )}
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <ListOrderedIcon
                        className={cn(
                          "size-3.5 shrink-0",
                          queuePrefs.paused ? "text-warning" : "text-primary",
                        )}
                      />
                      <span className="font-semibold text-foreground">
                        {queuePrefs.paused ? <T>Queue Paused</T> : <T>Execution Queue</T>}
                      </span>
                      <span className="text-3xs text-muted-foreground tabular-nums">
                        <T>
                          <Var>{runningQueueEntries.length}</Var> running ·{" "}
                          <Var>{activeQueueEntries.length}</Var> queued ·{" "}
                          <Var>{stagedQueueEntries.length}</Var> staged
                        </T>
                      </span>
                      {orderedActiveQueue[0] ? (
                        <span className="hidden truncate text-3xs text-muted-foreground sm:inline">
                          <T>
                            Next: <Var>{orderedActiveQueue[0].task.id}</Var>{" "}
                            <Var>{orderedActiveQueue[0].task.title}</Var>
                          </T>
                        </span>
                      ) : null}
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                      <Button
                        size="xs"
                        variant={queuePrefs.paused ? "default" : "outline"}
                        disabled={saving}
                        onClick={() => void handleToggleQueuePaused(!queuePrefs.paused)}
                      >
                        {queuePrefs.paused ? (
                          <>
                            <PlayIcon className="size-3" />
                            <T>Resume</T>
                          </>
                        ) : (
                          <>
                            <PauseIcon className="size-3" />
                            <T>Pause</T>
                          </>
                        )}
                      </Button>
                      <Button size="xs" variant="secondary" onClick={() => setView("queue")}>
                        <T>Manage queue →</T>
                      </Button>
                    </div>
                  </div>
                ) : null}

                {/* Playtest Voice Notes Capture Drawer */}
                {showPlaytestPanel && playtestProject ? (
                  <PlaytestCapturePanel
                    projects={liveProjects}
                    activeProject={playtestProject}
                    onSelectProject={(key) => {
                      setPlaytestProjectKey(key);
                      setSelectedProjectKey(key);
                    }}
                    onCreateTasks={handlePlaytestCreateTasks}
                    onStartVoiceDiscussion={({ project, seedNotes }) =>
                      handleStartVoiceDiscussion(project, seedNotes)
                    }
                    onClose={() => setShowPlaytestPanel(false)}
                  />
                ) : null}

                {/* Creative Design Decisions Inbox */}
                <DesignDecisionsInbox
                  entries={pendingDecisionEntries}
                  saving={saving}
                  onAnswer={answerTaskDecision}
                  onJumpToTask={jumpToTask}
                />

                {/* Live PC Resource Budget & Availability Mode (toggled from header PC pill) */}
                {showPcBar || blockedTaskNotice ? (
                  <div className="space-y-3 rounded-xl border border-border bg-card/30 px-3.5 py-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-1.5 text-xs font-medium text-foreground">
                          <span
                            aria-hidden
                            className="size-2 rounded-full"
                            style={{
                              backgroundColor:
                                activePcMode.mode === "full"
                                  ? "#22c55e"
                                  : activePcMode.mode === "light-only"
                                    ? "#f59e0b"
                                    : "#f43f5e",
                            }}
                          />
                          <CpuIcon className="size-3.5 text-muted-foreground" />
                          <span>{m(PC_MODE_LABELS[activePcMode.mode])}</span>
                          {activePcMode.activeBlock ? (
                            <span className="rounded bg-muted px-1.5 py-0.5 text-3xs text-muted-foreground">
                              {activePcMode.activeBlock.label}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex flex-wrap items-center gap-3 text-3xs text-muted-foreground tabular-nums">
                          {(
                            [
                              {
                                key: "cpu",
                                label: gt`CPU`,
                                used: runningUsage.cpu,
                                cap: activePcMode.effectiveCapacity.cpu,
                              },
                              {
                                key: "gpu",
                                label: gt`GPU`,
                                used: runningUsage.gpu,
                                cap: activePcMode.effectiveCapacity.gpu,
                              },
                              {
                                key: "ram",
                                label: gt`RAM`,
                                used: runningUsage.ram,
                                cap: activePcMode.effectiveCapacity.ram,
                              },
                            ] as const
                          ).map((meter) => {
                            const pct =
                              meter.cap > 0
                                ? Math.min(100, Math.round((meter.used / meter.cap) * 100))
                                : meter.used > 0
                                  ? 100
                                  : 0;
                            const overloaded = meter.used > meter.cap;
                            return (
                              <div key={meter.key} className="flex items-center gap-1.5">
                                <span>
                                  {meter.label} {meter.used}/{meter.cap}
                                </span>
                                <div className="h-1.5 w-14 overflow-hidden rounded-full bg-muted">
                                  <div
                                    className={cn(
                                      "h-full rounded-full transition-all",
                                      overloaded ? "bg-destructive" : "bg-foreground/75",
                                    )}
                                    style={{ width: `${pct}%` }}
                                  />
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <ToggleGroup
                          aria-label={gt`PC availability mode`}
                          variant="segmented"
                          value={[pcSettings.override]}
                          onValueChange={(next) => {
                            const val = next[0] as PcModeOverride | undefined;
                            if (val) {
                              updatePcSettings((prev) => ({ ...prev, override: val }));
                            }
                          }}
                        >
                          <Toggle value="auto">
                            <T>Auto</T>
                          </Toggle>
                          <Toggle value="full">
                            <T>Full</T>
                          </Toggle>
                          <Toggle value="light-only">
                            <T>Light Only</T>
                          </Toggle>
                          <Toggle value="exclusive">
                            <T>Exclusive</T>
                          </Toggle>
                        </ToggleGroup>
                        <Button
                          size="xs"
                          variant={showScheduleDrawer ? "secondary" : "ghost"}
                          onClick={() => setShowScheduleDrawer((prev) => !prev)}
                        >
                          <ClockIcon className="size-3" />
                          <span>
                            {enabledBlockCount > 0
                              ? gt`Schedule (${{ count: enabledBlockCount }})`
                              : gt`Schedule`}
                          </span>
                        </Button>
                      </div>
                    </div>

                    {blockedTaskNotice ? (
                      <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-destructive/30 bg-destructive/10 px-3 py-2 text-xs text-foreground">
                        <div className="flex min-w-0 items-center gap-2">
                          <ShieldAlertIcon className="size-3.5 shrink-0 text-destructive" />
                          <span className="truncate">
                            <T>
                              <Var>{blockedTaskNotice.task.id}</Var> held:{" "}
                              <Var>{blockedTaskNotice.reason}</Var>
                            </T>
                          </span>
                        </div>
                        <div className="flex shrink-0 items-center gap-1.5">
                          <Button
                            size="xs"
                            variant="ghost"
                            onClick={() => setBlockedTaskNotice(null)}
                          >
                            <T>Dismiss</T>
                          </Button>
                        </div>
                      </div>
                    ) : null}

                    {showScheduleDrawer ? (
                      <div className="space-y-3 border-t border-border pt-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="space-y-0.5">
                            <div className="text-xs font-medium text-foreground">
                              <T>PC Resource Capacity & Planned Windows</T>
                            </div>
                            <div className="text-3xs text-muted-foreground">
                              <T>Task weights: Light (1/0/1) · Med Load (2/1/2) · Heavy (4/3/4)</T>
                            </div>
                          </div>
                          <div className="flex flex-wrap items-center gap-2 text-3xs text-muted-foreground">
                            <div className="flex items-center gap-1">
                              {PC_CAPACITY_PRESETS.map((preset) => {
                                const isMatch =
                                  pcSettings.capacity.cpu === preset.capacity.cpu &&
                                  pcSettings.capacity.gpu === preset.capacity.gpu &&
                                  pcSettings.capacity.ram === preset.capacity.ram;
                                return (
                                  <Button
                                    key={preset.id}
                                    type="button"
                                    size="xs"
                                    variant={isMatch ? "secondary" : "ghost"}
                                    onClick={() =>
                                      updatePcSettings((prev) => ({
                                        ...prev,
                                        capacity: preset.capacity,
                                      }))
                                    }
                                  >
                                    {m(preset.label)}
                                  </Button>
                                );
                              })}
                            </div>
                            <label className="flex items-center gap-1">
                              <span>
                                <T>CPU</T>
                              </span>
                              <input
                                type="number"
                                min={2}
                                max={16}
                                value={pcSettings.capacity.cpu}
                                onChange={(event) => {
                                  const val = Math.max(
                                    2,
                                    Math.min(16, Number(event.target.value) || 6),
                                  );
                                  updatePcSettings((prev) => ({
                                    ...prev,
                                    capacity: { ...prev.capacity, cpu: val },
                                  }));
                                }}
                                className="h-6 w-11 rounded border border-border bg-background px-1 text-center text-xs text-foreground tabular-nums outline-none"
                              />
                            </label>
                            <label className="flex items-center gap-1">
                              <span>
                                <T>GPU</T>
                              </span>
                              <input
                                type="number"
                                min={1}
                                max={12}
                                value={pcSettings.capacity.gpu}
                                onChange={(event) => {
                                  const val = Math.max(
                                    1,
                                    Math.min(12, Number(event.target.value) || 4),
                                  );
                                  updatePcSettings((prev) => ({
                                    ...prev,
                                    capacity: { ...prev.capacity, gpu: val },
                                  }));
                                }}
                                className="h-6 w-11 rounded border border-border bg-background px-1 text-center text-xs text-foreground tabular-nums outline-none"
                              />
                            </label>
                            <label className="flex items-center gap-1">
                              <span>
                                <T>RAM</T>
                              </span>
                              <input
                                type="number"
                                min={2}
                                max={16}
                                value={pcSettings.capacity.ram}
                                onChange={(event) => {
                                  const val = Math.max(
                                    2,
                                    Math.min(16, Number(event.target.value) || 6),
                                  );
                                  updatePcSettings((prev) => ({
                                    ...prev,
                                    capacity: { ...prev.capacity, ram: val },
                                  }));
                                }}
                                className="h-6 w-11 rounded border border-border bg-background px-1 text-center text-xs text-foreground tabular-nums outline-none"
                              />
                            </label>
                          </div>
                        </div>

                        {/* Compact 7-day 24h visual schedule preview */}
                        <div className="space-y-1 rounded-lg border border-border/70 bg-background/40 px-2.5 py-2">
                          <div className="flex items-center justify-between text-4xs text-muted-foreground">
                            <span className="font-medium text-foreground">
                              <T>Weekly PC Availability</T>
                            </span>
                            <div className="flex items-center gap-2.5">
                              <span className="inline-flex items-center gap-1">
                                <span
                                  aria-hidden
                                  className="size-1.5 rounded-full"
                                  style={{ backgroundColor: RESOURCE_PROFILE_META.medium.color }}
                                />
                                <T>Light Only</T>
                              </span>
                              <span className="inline-flex items-center gap-1">
                                <span
                                  aria-hidden
                                  className="size-1.5 rounded-full"
                                  style={{ backgroundColor: RESOURCE_PROFILE_META.heavy.color }}
                                />
                                <T>PC Exclusive</T>
                              </span>
                              <span className="font-mono tabular-nums">00:00 - 24:00</span>
                            </div>
                          </div>
                          <div className="space-y-1">
                            {DAY_OF_WEEK_ORDER.map((day) => {
                              const isToday = day === currentDayOfWeek;
                              const segments: {
                                readonly id: string;
                                readonly leftPct: number;
                                readonly widthPct: number;
                                readonly mode: "light-only" | "exclusive";
                              }[] = [];
                              for (const block of pcSettings.blocks) {
                                if (!block.enabled || block.startMinute === block.endMinute)
                                  continue;
                                if (block.startMinute < block.endMinute) {
                                  if (block.days.includes(day)) {
                                    segments.push({
                                      id: `${block.id}-main`,
                                      leftPct: (block.startMinute / 1440) * 100,
                                      widthPct:
                                        ((block.endMinute - block.startMinute) / 1440) * 100,
                                      mode: block.mode,
                                    });
                                  }
                                } else {
                                  if (block.days.includes(day)) {
                                    segments.push({
                                      id: `${block.id}-start`,
                                      leftPct: (block.startMinute / 1440) * 100,
                                      widthPct: ((1440 - block.startMinute) / 1440) * 100,
                                      mode: block.mode,
                                    });
                                  }
                                  const prevDay = ((day + 6) % 7) as DayOfWeek;
                                  if (block.days.includes(prevDay)) {
                                    segments.push({
                                      id: `${block.id}-wrap`,
                                      leftPct: 0,
                                      widthPct: (block.endMinute / 1440) * 100,
                                      mode: block.mode,
                                    });
                                  }
                                }
                              }
                              return (
                                <div key={day} className="flex items-center gap-2">
                                  <span
                                    className={cn(
                                      "w-7 shrink-0 text-4xs tabular-nums",
                                      isToday
                                        ? "font-semibold text-foreground"
                                        : "text-muted-foreground",
                                    )}
                                  >
                                    {m(DAY_SHORT_LABELS[day])}
                                  </span>
                                  <div className="relative h-2 flex-1 overflow-hidden rounded-full bg-muted/70">
                                    {segments.map((seg) => (
                                      <div
                                        key={seg.id}
                                        className="absolute top-0 bottom-0 opacity-80"
                                        style={{
                                          left: `${seg.leftPct}%`,
                                          width: `${Math.max(1, seg.widthPct)}%`,
                                          backgroundColor:
                                            seg.mode === "exclusive"
                                              ? RESOURCE_PROFILE_META.heavy.color
                                              : RESOURCE_PROFILE_META.medium.color,
                                        }}
                                      />
                                    ))}
                                    {isToday ? (
                                      <div
                                        aria-hidden
                                        className="absolute top-0 bottom-0 w-0.5 bg-foreground"
                                        style={{ left: `${(currentMinuteOfDay / 1440) * 100}%` }}
                                      />
                                    ) : null}
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        </div>

                        {/* Inline-editable schedule blocks */}
                        <div className="space-y-1.5">
                          {pcSettings.blocks.map((block) => (
                            <div
                              key={block.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border bg-background/50 px-2.5 py-1.5 text-xs"
                            >
                              <div className="flex min-w-0 flex-wrap items-center gap-2">
                                <input
                                  type="checkbox"
                                  checked={block.enabled}
                                  aria-label={gt`Toggle ${{ label: block.label }}`}
                                  onChange={(event) => {
                                    const checked = event.target.checked;
                                    updatePcSettings((prev) => ({
                                      ...prev,
                                      blocks: prev.blocks.map((b) =>
                                        b.id === block.id ? { ...b, enabled: checked } : b,
                                      ),
                                    }));
                                  }}
                                  className="size-3.5 accent-foreground"
                                />
                                <span
                                  className={cn(
                                    "font-medium",
                                    block.enabled ? "text-foreground" : "text-muted-foreground",
                                  )}
                                >
                                  {block.label}
                                </span>
                                <Select
                                  value={block.mode}
                                  onValueChange={(value) => {
                                    if (value === "light-only" || value === "exclusive") {
                                      updatePcSettings((prev) => ({
                                        ...prev,
                                        blocks: prev.blocks.map((b) =>
                                          b.id === block.id ? { ...b, mode: value } : b,
                                        ),
                                      }));
                                    }
                                  }}
                                >
                                  <SelectTrigger
                                    aria-label={gt`Mode for ${{ label: block.label }}`}
                                    size="xs"
                                    variant="ghost"
                                    className="w-auto min-w-0"
                                  >
                                    <SelectValue>{m(PC_MODE_LABELS[block.mode])}</SelectValue>
                                  </SelectTrigger>
                                  <SelectPopup align="start" alignItemWithTrigger={false}>
                                    <SelectItem value="exclusive">
                                      {m(PC_MODE_LABELS.exclusive)}
                                    </SelectItem>
                                    <SelectItem value="light-only">
                                      {m(PC_MODE_LABELS["light-only"])}
                                    </SelectItem>
                                  </SelectPopup>
                                </Select>
                                <div className="flex items-center gap-1">
                                  <input
                                    type="time"
                                    value={formatMinutesAsTime(block.startMinute)}
                                    aria-label={gt`Start time for ${{ label: block.label }}`}
                                    onChange={(event) => {
                                      const mins = parseTimeToMinutes(event.target.value);
                                      if (mins !== null) {
                                        updatePcSettings((prev) => ({
                                          ...prev,
                                          blocks: prev.blocks.map((b) =>
                                            b.id === block.id ? { ...b, startMinute: mins } : b,
                                          ),
                                        }));
                                      }
                                    }}
                                    className="h-6 rounded border border-border bg-background px-1 font-mono text-3xs text-foreground tabular-nums outline-none"
                                  />
                                  <span className="text-3xs text-muted-foreground">-</span>
                                  <input
                                    type="time"
                                    value={formatMinutesAsTime(block.endMinute)}
                                    aria-label={gt`End time for ${{ label: block.label }}`}
                                    onChange={(event) => {
                                      const mins = parseTimeToMinutes(event.target.value);
                                      if (mins !== null) {
                                        updatePcSettings((prev) => ({
                                          ...prev,
                                          blocks: prev.blocks.map((b) =>
                                            b.id === block.id ? { ...b, endMinute: mins } : b,
                                          ),
                                        }));
                                      }
                                    }}
                                    className="h-6 rounded border border-border bg-background px-1 font-mono text-3xs text-foreground tabular-nums outline-none"
                                  />
                                </div>
                                <div className="flex items-center gap-0.5">
                                  {DAY_OF_WEEK_ORDER.map((day) => {
                                    const active = block.days.includes(day);
                                    return (
                                      <Button
                                        key={day}
                                        type="button"
                                        size="xs"
                                        variant={active ? "secondary" : "ghost"}
                                        onClick={() =>
                                          updatePcSettings((prev) => ({
                                            ...prev,
                                            blocks: prev.blocks.map((b) =>
                                              b.id === block.id
                                                ? {
                                                    ...b,
                                                    days: b.days.includes(day)
                                                      ? b.days.filter((d) => d !== day)
                                                      : [...b.days, day],
                                                  }
                                                : b,
                                            ),
                                          }))
                                        }
                                      >
                                        {m(DAY_SHORT_LABELS[day])}
                                      </Button>
                                    );
                                  })}
                                </div>
                              </div>
                              <Button
                                size="icon-xs"
                                variant="ghost"
                                aria-label={gt`Delete ${{ label: block.label }}`}
                                onClick={() =>
                                  updatePcSettings((prev) => ({
                                    ...prev,
                                    blocks: prev.blocks.filter((b) => b.id !== block.id),
                                  }))
                                }
                              >
                                <Trash2Icon className="size-3 text-muted-foreground" />
                              </Button>
                            </div>
                          ))}
                        </div>

                        <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 bg-background/40 p-2">
                          <input
                            type="text"
                            value={newBlockLabel}
                            onChange={(event) => setNewBlockLabel(event.target.value)}
                            placeholder={gt`Window label (e.g. Evening Gaming)`}
                            className="h-7 min-w-36 flex-1 rounded-md border border-border bg-background px-2 text-xs text-foreground outline-none focus:border-ring"
                          />
                          <Select
                            value={newBlockMode}
                            onValueChange={(value) => {
                              if (value === "light-only" || value === "exclusive") {
                                setNewBlockMode(value);
                              }
                            }}
                          >
                            <SelectTrigger
                              aria-label={gt`Window mode`}
                              size="xs"
                              variant="default"
                              className="w-auto min-w-0"
                            >
                              <SelectValue>{m(PC_MODE_LABELS[newBlockMode])}</SelectValue>
                            </SelectTrigger>
                            <SelectPopup align="start" alignItemWithTrigger={false}>
                              <SelectItem value="exclusive">
                                {m(PC_MODE_LABELS.exclusive)}
                              </SelectItem>
                              <SelectItem value="light-only">
                                {m(PC_MODE_LABELS["light-only"])}
                              </SelectItem>
                            </SelectPopup>
                          </Select>
                          <input
                            type="time"
                            value={newBlockStart}
                            aria-label={gt`Start time`}
                            onChange={(event) => setNewBlockStart(event.target.value)}
                            className="h-7 rounded-md border border-border bg-background px-1.5 text-xs text-foreground tabular-nums outline-none"
                          />
                          <span className="text-3xs text-muted-foreground">-</span>
                          <input
                            type="time"
                            value={newBlockEnd}
                            aria-label={gt`End time`}
                            onChange={(event) => setNewBlockEnd(event.target.value)}
                            className="h-7 rounded-md border border-border bg-background px-1.5 text-xs text-foreground tabular-nums outline-none"
                          />
                          <div className="flex flex-wrap items-center gap-1">
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setNewBlockDays([1, 2, 3, 4, 5])}
                            >
                              <T>Weekdays</T>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setNewBlockDays([0, 6])}
                            >
                              <T>Weekends</T>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => setNewBlockDays([0, 1, 2, 3, 4, 5, 6])}
                            >
                              <T>Every day</T>
                            </Button>
                          </div>
                          <div className="flex items-center gap-0.5">
                            {DAY_OF_WEEK_ORDER.map((day) => {
                              const active = newBlockDays.includes(day);
                              return (
                                <Button
                                  key={day}
                                  type="button"
                                  size="xs"
                                  variant={active ? "secondary" : "ghost"}
                                  onClick={() =>
                                    setNewBlockDays((prev) =>
                                      prev.includes(day)
                                        ? prev.filter((d) => d !== day)
                                        : [...prev, day],
                                    )
                                  }
                                >
                                  {m(DAY_SHORT_LABELS[day])}
                                </Button>
                              );
                            })}
                          </div>
                          <Button
                            type="button"
                            size="xs"
                            variant="default"
                            onClick={handleAddScheduleBlock}
                          >
                            <PlusIcon className="size-3" />
                            <T>Add window</T>
                          </Button>
                        </div>
                      </div>
                    ) : null}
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
                          if (isRoadmapModelKey(value)) {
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
                          if (isRoadmapModelKey(value)) {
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

                    <div className="grid gap-2 sm:grid-cols-[1fr_110px_140px_80px]">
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
                      <Select
                        value={draftResourceProfile}
                        onValueChange={(value) => {
                          if (isResourceProfile(value)) {
                            setDraftResourceProfile(value);
                          }
                        }}
                      >
                        <SelectTrigger
                          aria-label={gt`PC resource load`}
                          size="compact"
                          variant="default"
                        >
                          <SelectValue>
                            {m(RESOURCE_PROFILE_META[draftResourceProfile].shortLabel)}
                          </SelectValue>
                        </SelectTrigger>
                        <SelectPopup align="start" alignItemWithTrigger={false}>
                          {RESOURCE_PROFILE_ORDER.map((profile) => (
                            <SelectItem key={profile} value={profile}>
                              {m(RESOURCE_PROFILE_META[profile].label)}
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

                    <input
                      type="text"
                      value={draftPaths}
                      onChange={(e) => setDraftPaths(e.target.value)}
                      placeholder={gt`Owned files or folders for auto-start (comma separated)`}
                      className="h-8 w-full rounded-md border border-border bg-background px-2.5 text-xs"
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

                {/* Filter, Ordering, Layout & Category Bar */}
                <div className="space-y-2 rounded-xl border border-border bg-card/25 p-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <ToggleGroup
                        aria-label={gt`Task layout`}
                        variant="segmented"
                        value={[taskLayout]}
                        onValueChange={(vals) => {
                          const v = vals[0];
                          if (v === "board" || v === "grid" || v === "diagram") setTaskLayout(v);
                        }}
                      >
                        <Toggle value="board">
                          <Columns3Icon className="size-3" />
                          <T>Board</T>
                        </Toggle>
                        <Toggle value="grid">
                          <LayoutGridIcon className="size-3" />
                          <T>Grid</T>
                        </Toggle>
                        <Toggle value="diagram">
                          <LayersIcon className="size-3" />
                          <T>Map</T>
                        </Toggle>
                      </ToggleGroup>

                      {taskLayout !== "diagram" ? (
                        <Select
                          value={groupBy}
                          onValueChange={(value) => {
                            if (
                              value === "category" ||
                              value === "status" ||
                              value === "milestone" ||
                              value === "model" ||
                              value === "flat"
                            ) {
                              setGroupBy(value);
                            }
                          }}
                        >
                          <SelectTrigger
                            aria-label={gt`Group tasks by`}
                            size="xs"
                            variant="default"
                            className="w-auto min-w-0"
                          >
                            <SelectValue>
                              {groupBy === "category"
                                ? gt`Lanes: Category`
                                : groupBy === "status"
                                  ? gt`Lanes: Status`
                                  : groupBy === "milestone"
                                    ? gt`Lanes: Milestone`
                                    : groupBy === "model"
                                      ? gt`Lanes: Model`
                                      : gt`Flat grid`}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="start" alignItemWithTrigger={false}>
                            <SelectItem value="category">{gt`By Category`}</SelectItem>
                            <SelectItem value="status">{gt`By Status / Phase`}</SelectItem>
                            <SelectItem value="milestone">{gt`By Milestone`}</SelectItem>
                            <SelectItem value="model">{gt`By Model`}</SelectItem>
                            <SelectItem value="flat">{gt`Flat grid (global sort)`}</SelectItem>
                          </SelectPopup>
                        </Select>
                      ) : null}

                      <div className="flex items-center gap-1">
                        <Select
                          value={sortKey}
                          onValueChange={(value) => {
                            if (TASK_SORT_OPTIONS.some((o) => o.key === value)) {
                              setSortKey(value as TaskSortKey);
                            }
                          }}
                        >
                          <SelectTrigger
                            aria-label={gt`Order tasks by`}
                            size="xs"
                            variant="default"
                            className="w-auto min-w-0"
                          >
                            <SelectValue>
                              {gt`Order: ${{
                                label: m(
                                  TASK_SORT_OPTIONS.find((o) => o.key === sortKey)?.label ??
                                    TASK_SORT_OPTIONS[0]!.label,
                                ),
                              }}`}
                            </SelectValue>
                          </SelectTrigger>
                          <SelectPopup align="start" alignItemWithTrigger={false}>
                            {TASK_SORT_OPTIONS.map((opt) => (
                              <SelectItem key={opt.key} value={opt.key}>
                                {m(opt.label)}
                              </SelectItem>
                            ))}
                          </SelectPopup>
                        </Select>
                        {sortKey !== "smart" ? (
                          <Button
                            size="icon-xs"
                            variant="ghost"
                            onClick={() => setSortDir((d) => (d === "desc" ? "asc" : "desc"))}
                            aria-label={gt`Toggle sort direction`}
                            title={sortDir === "desc" ? gt`Descending` : gt`Ascending`}
                          >
                            <ArrowDownUpIcon className="size-3" />
                          </Button>
                        ) : null}
                      </div>

                      <Button
                        size="xs"
                        variant={fitsBudgetOnly ? "secondary" : "outline"}
                        onClick={() => setFitsBudgetOnly((prev) => !prev)}
                      >
                        <CpuIcon className="size-3" />
                        <T>Fits budget</T>
                      </Button>
                    </div>

                    <div className="flex items-center gap-1.5">
                      {taskLayout !== "diagram" && expandedTaskIds.size > 0 ? (
                        <Button
                          size="xs"
                          variant="ghost"
                          onClick={() => setExpandedTaskIds(new Set())}
                        >
                          <T>Collapse all</T>
                        </Button>
                      ) : null}
                      <div className="relative">
                        <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />
                        <input
                          type="text"
                          value={searchQuery}
                          onChange={(event) => setSearchQuery(event.target.value)}
                          placeholder={gt`Search goals, categories & tasks...`}
                          className="h-7 w-52 rounded-md border border-border bg-background pr-7 pl-8 text-xs text-foreground outline-none focus:border-ring"
                        />
                        {searchQuery ? (
                          <button
                            type="button"
                            onClick={() => setSearchQuery("")}
                            aria-label={gt`Clear search text`}
                            className="absolute top-1/2 right-1.5 flex size-4 -translate-y-1/2 items-center justify-center rounded text-muted-foreground hover:bg-muted hover:text-foreground"
                          >
                            <XIcon className="size-3" />
                          </button>
                        ) : null}
                      </div>
                    </div>
                  </div>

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
                      <Toggle value="decisions">
                        <CompassIcon className="size-3" />
                        <T>Decisions</T>
                        {pendingDecisionEntries.length > 0 ? (
                          <span className="ms-1 rounded-full bg-amber-500/20 px-1 text-4xs text-amber-600 dark:text-amber-400 tabular-nums">
                            {pendingDecisionEntries.length}
                          </span>
                        ) : null}
                      </Toggle>
                      <Toggle value="approved">
                        <T>Approved</T>
                      </Toggle>
                      <Toggle value="todo">
                        <T>Queued</T>
                      </Toggle>
                      <Toggle value="in-progress">
                        <T>Running</T>
                      </Toggle>
                      <Toggle value="deferred">
                        <T>Deferred</T>
                      </Toggle>
                      <Toggle value="rejected">
                        <T>Rejected</T>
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

                  {/* Category Filter Pills */}
                  {sortedCategories.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1 pt-0.5">
                      <button
                        type="button"
                        onClick={() => setCategoryFilter("all")}
                        className={cn(
                          "rounded-full border px-2 py-0.5 text-4xs font-medium transition-colors",
                          categoryFilter === "all"
                            ? "border-foreground/30 bg-foreground/10 text-foreground"
                            : "border-border bg-background/50 text-muted-foreground hover:text-foreground",
                        )}
                      >
                        <T>All categories</T>
                      </button>
                      {sortedCategories.map(([cat, count]) => {
                        const color = categoryAccentColor(cat);
                        const active = categoryFilter === cat;
                        return (
                          <button
                            key={cat}
                            type="button"
                            onClick={() =>
                              setCategoryFilter((prev) => (prev === cat ? "all" : cat))
                            }
                            className={cn(
                              "inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-4xs font-medium capitalize transition-colors",
                              active
                                ? "border-foreground/35 bg-foreground/10 text-foreground"
                                : "border-border bg-background/50 text-muted-foreground hover:text-foreground",
                            )}
                          >
                            <span
                              aria-hidden
                              className="size-1.5 rounded-full"
                              style={{ backgroundColor: color }}
                            />
                            <span>{cat}</span>
                            <span className="text-muted-foreground tabular-nums">{count}</span>
                          </button>
                        );
                      })}
                    </div>
                  ) : null}
                </div>

                {/* Interactive Category Map Diagram OR Compact Expandable Task List */}
                {taskLayout === "diagram" ? (
                  <CategoryDiagramView
                    projects={visibleProjects}
                    docsByProject={docsByProject}
                    matchesFilter={matchesTaskFilter}
                    busyTasks={busy}
                    now={now}
                    saving={saving}
                    paceDeltaMap={paceDeltaMap}
                    hasLivePace={hasLivePace}
                    paceOnly={queuePrefs.paceOnly}
                    onSelectTask={jumpToTask}
                    onFilterCategory={(category) => {
                      setCategoryFilter(category);
                      setTaskLayout("board");
                    }}
                    onQuickQueueTask={(project, task) => void decideStarts(project, [task], true)}
                    onQuickQueueCluster={(project, tasks) =>
                      void decideStarts(project, tasks, true)
                    }
                    onAskPmToSplitCategory={(project, category) => {
                      setSelectedProjectKey(projectKeyOf(project));
                      setShowPmPane(true);
                      setPendingPmPrompt(
                        `Review the "${category}" category in ${project.title}'s ROADMAP.json: check if tasks should be split into smaller sub-categories, flag any creative choices in decisions[], and suggest the cleanest execution order.`,
                      );
                    }}
                  />
                ) : (
                  <div className="space-y-5">
                    {visibleProjects.map((project) => {
                      const pKey = projectKeyOf(project);
                      const doc = docsByProject[pKey];
                      if (!doc) return null;
                      const projectTasks = jobs(project);
                      const milestoneByTaskId = new Map<string, RoadmapMilestone>();
                      const milestoneTitleByTaskId = new Map<string, string>();
                      for (const ms of doc.milestones) {
                        for (const t of ms.tasks) {
                          milestoneByTaskId.set(t.id, ms);
                          milestoneTitleByTaskId.set(t.id, ms.title);
                        }
                      }

                      const visibleEntries = doc.milestones.flatMap((ms) =>
                        ms.tasks
                          .filter((t) => matchesTaskFilter(t, doc.projectName, ms.title))
                          .map((task) => ({ task, milestone: ms })),
                      );
                      const candidates = visibleEntries
                        .filter(
                          ({ task, milestone }) =>
                            task.status === "todo" &&
                            !busy.includes(task) &&
                            (groupBy !== "milestone" ||
                              !collapsedMilestones.has(pKey + ":" + milestone.id)),
                        )
                        .map((e) => e.task);
                      const eligible = candidates.filter(
                        (t) =>
                          !scheduled(t, now) &&
                          !autoStartIssue(t) &&
                          (!queuePrefs.paceOnly ||
                            isModelAbovePaceTarget(t.model, paceDeltaMap, hasLivePace)),
                      );
                      const chosen = candidates.filter((t) =>
                        selectedTasks.has(selectionKey(pKey, t)),
                      );
                      const approving = chosen.filter(
                        (t) => !scheduled(t, now) && !autoStartIssue(t),
                      );
                      const revoking = chosen.filter((t) => scheduled(t, now));
                      const stagedApproved = projectTasks
                        .filter(
                          (t) =>
                            phaseOf(t) === "approved" &&
                            !scheduled(t, now) &&
                            !busy.includes(t) &&
                            !autoStartIssue(t),
                        )
                        .toSorted((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
                      const stagedAbovePace = stagedApproved.filter(
                        (t) =>
                          !queuePrefs.paceOnly ||
                          isModelAbovePaceTarget(t.model, paceDeltaMap, hasLivePace),
                      );

                      const renderTile = (
                        task: RoadmapTask,
                        milestone: RoadmapMilestone,
                        showCategoryBadge = true,
                      ) => {
                        const checkKey = selectionKey(pKey, task);
                        const taskExpandKey = `${pKey}:${task.id}`;
                        const admission = evaluateTaskAdmission({
                          taskProfile: task.resourceProfile,
                          runningUsage,
                          activeMode: activePcMode,
                        });
                        return (
                          <CompactTaskTile
                            key={task.id}
                            project={project}
                            milestoneTitle={milestone.title}
                            task={task}
                            allProjectTasks={projectTasks}
                            busyTasks={busy}
                            now={now}
                            saving={saving}
                            launching={launchingId !== null}
                            expanded={expandedTaskIds.has(taskExpandKey)}
                            checked={selectedTasks.has(checkKey)}
                            activityLabel={activity(project, task)}
                            admissionReason={admission.reason}
                            paceDeltaMap={paceDeltaMap}
                            hasLivePace={hasLivePace}
                            paceOnly={queuePrefs.paceOnly}
                            quotaMap={quotaMap}
                            showCategoryBadge={showCategoryBadge}
                            onToggleExpand={() => toggleTaskExpand(taskExpandKey)}
                            onToggleCheck={() =>
                              setSelectedTasks((prev) => {
                                const n = new Set(prev);
                                if (n.has(checkKey)) n.delete(checkKey);
                                else n.add(checkKey);
                                return n;
                              })
                            }
                            onChangeTask={(fn) => changeTask(project, task, fn)}
                            onAnswerDecision={(decisionId, answer) =>
                              answerTaskDecision(project, task, decisionId, answer)
                            }
                            onUpdateSettings={(patch) => changeSettings(project, task, patch)}
                            onTriage={(decision) => void triageTask(project, task, decision)}
                            onDecideStart={(approve) => void decideStarts(project, [task], approve)}
                            onKickOff={() => void handleKickOff(project, milestone, task)}
                            onAskPm={() => handleAskPmAboutTask(project, task)}
                            onRemove={() => void handleDeleteTask(project, milestone.id, task.id)}
                          />
                        );
                      };

                      // Build grouped lanes/sections based on `groupBy`
                      const groups: {
                        readonly key: string;
                        readonly title: string;
                        readonly categoryId?: string | undefined;
                        readonly subtitle?: string | undefined;
                        readonly targetDate?: string | undefined;
                        readonly accent?: string | undefined;
                        readonly doneCount: number;
                        readonly totalCount: number;
                        readonly tasks: readonly RoadmapTask[];
                      }[] = [];

                      if (groupBy === "status") {
                        const statusDefs = [
                          { id: "decisions", title: gt`Needs Decision`, accent: "#f59e0b" },
                          { id: "running", title: gt`Running & Review`, accent: "#0ea5e9" },
                          { id: "auto", title: gt`Auto-Queued`, accent: "#6366f1" },
                          { id: "approved", title: gt`Approved`, accent: "#10b981" },
                          { id: "ready", title: gt`Ready`, accent: "#64748b" },
                          { id: "done", title: gt`Done`, accent: "#22c55e" },
                        ] as const;
                        const buckets = new Map<string, RoadmapTask[]>();
                        for (const { task } of visibleEntries) {
                          const p = phaseOf(task);
                          const bucket =
                            openDecisions(task).length > 0 && task.status !== "done"
                              ? "decisions"
                              : busy.includes(task) ||
                                  p === "running" ||
                                  p === "verifying" ||
                                  p === "ready to merge" ||
                                  p === "blocked" ||
                                  p === "changes requested"
                                ? "running"
                                : scheduled(task, now)
                                  ? "auto"
                                  : p === "approved"
                                    ? "approved"
                                    : task.status === "done"
                                      ? "done"
                                      : "ready";
                          const list = buckets.get(bucket) ?? [];
                          list.push(task);
                          buckets.set(bucket, list);
                        }
                        for (const def of statusDefs) {
                          const list = buckets.get(def.id);
                          if (!list?.length) continue;
                          groups.push({
                            key: `${pKey}:status:${def.id}`,
                            title: def.title,
                            accent: def.accent,
                            doneCount: list.filter((t) => t.status === "done" && !busy.includes(t))
                              .length,
                            totalCount: list.length,
                            tasks: sortRoadmapTasks(
                              list,
                              sortKey,
                              sortDir,
                              paceDeltaMap,
                              queuePrefs.preferredModel,
                              milestoneTitleByTaskId,
                            ),
                          });
                        }
                      } else if (groupBy === "milestone") {
                        for (const ms of doc.milestones) {
                          const filtered = ms.tasks.filter((t) =>
                            matchesTaskFilter(t, doc.projectName, ms.title),
                          );
                          if (!filtered.length) continue;
                          const sorted = sortRoadmapTasks(
                            filtered,
                            sortKey,
                            sortDir,
                            paceDeltaMap,
                            queuePrefs.preferredModel,
                            milestoneTitleByTaskId,
                          );
                          groups.push({
                            key: `${pKey}:${ms.id}`,
                            title: ms.title,
                            subtitle: ms.goal,
                            targetDate: ms.targetDate,
                            doneCount: ms.tasks.filter(
                              (t) => t.status === "done" && !busy.includes(t),
                            ).length,
                            totalCount: ms.tasks.length,
                            tasks: sorted,
                          });
                        }
                      } else if (groupBy === "category") {
                        const byCat = new Map<string, RoadmapTask[]>();
                        for (const { task, milestone } of visibleEntries) {
                          const cat = inferTaskCategory(task, milestone.title);
                          const list = byCat.get(cat) ?? [];
                          list.push(task);
                          byCat.set(cat, list);
                        }
                        for (const [cat, list] of [...byCat.entries()].toSorted(
                          (a, b) => b[1].length - a[1].length,
                        )) {
                          groups.push({
                            key: `${pKey}:cat:${cat}`,
                            title: cat,
                            categoryId: cat,
                            accent: categoryAccentColor(cat),
                            doneCount: list.filter((t) => t.status === "done" && !busy.includes(t))
                              .length,
                            totalCount: list.length,
                            tasks: sortRoadmapTasks(
                              list,
                              sortKey,
                              sortDir,
                              paceDeltaMap,
                              queuePrefs.preferredModel,
                              milestoneTitleByTaskId,
                            ),
                          });
                        }
                      } else if (groupBy === "model") {
                        const byModel = new Map<RoadmapModelKey, RoadmapTask[]>();
                        for (const { task } of visibleEntries) {
                          const list = byModel.get(task.model) ?? [];
                          list.push(task);
                          byModel.set(task.model, list);
                        }
                        for (const modelKey of ROADMAP_MODEL_ORDER) {
                          const list = byModel.get(modelKey);
                          if (!list?.length) continue;
                          const d = Math.round(paceDeltaMap[modelKey] ?? 0);
                          groups.push({
                            key: `${pKey}:model:${modelKey}`,
                            title: m(ROADMAP_MODELS[modelKey].label),
                            subtitle: hasLivePace
                              ? gt`Pace delta vs custom target: ${d >= 0 ? `+${d}%` : `${d}%`}`
                              : undefined,
                            accent: ROADMAP_MODELS[modelKey].color,
                            doneCount: list.filter((t) => t.status === "done" && !busy.includes(t))
                              .length,
                            totalCount: list.length,
                            tasks: sortRoadmapTasks(
                              list,
                              sortKey,
                              sortDir,
                              paceDeltaMap,
                              queuePrefs.preferredModel,
                              milestoneTitleByTaskId,
                            ),
                          });
                        }
                      } else if (visibleEntries.length > 0) {
                        const allVisible = visibleEntries.map((e) => e.task);
                        groups.push({
                          key: `${pKey}:flat`,
                          title: gt`All matching tasks (${{ count: allVisible.length }})`,
                          doneCount: allVisible.filter(
                            (t) => t.status === "done" && !busy.includes(t),
                          ).length,
                          totalCount: allVisible.length,
                          tasks: sortRoadmapTasks(
                            allVisible,
                            sortKey,
                            sortDir,
                            paceDeltaMap,
                            queuePrefs.preferredModel,
                            milestoneTitleByTaskId,
                          ),
                        });
                      }

                      return (
                        <section key={pKey} className="space-y-2.5">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <h2 className="text-sm font-semibold">{doc.projectName}</h2>
                            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                              <span>
                                <T>
                                  <Var>{stagedApproved.length}</Var> approved ·{" "}
                                  <Var>{projectTasks.filter((t) => scheduled(t, now)).length}</Var>{" "}
                                  auto-queued
                                </T>
                              </span>
                              <Button
                                size="xs"
                                variant="outline"
                                disabled={saving}
                                onClick={() => void handleSmartAutoQueue(project)}
                              >
                                <ZapIcon className="size-3" />
                                <T>Smart queue</T>
                              </Button>
                              <Button
                                size="xs"
                                variant="ghost"
                                onClick={() => syncDecisionsToPm(project, doc)}
                              >
                                <BotIcon className="size-3" />
                                <T>Sync to PM</T>
                              </Button>
                            </div>
                          </div>
                          {stagedApproved.length > 0 && (
                            <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-foreground/20 bg-card/60 px-3 py-2 text-xs">
                              <div className="min-w-0 space-y-0.5">
                                <div className="font-medium text-foreground">
                                  <T>
                                    Approved Queue · <Var>{stagedApproved.length}</Var> ready to
                                    send
                                  </T>
                                </div>
                                <div className="truncate text-3xs text-muted-foreground">
                                  {stagedApproved
                                    .map((t) => `${t.id} (${formatPriority(t.priority)})`)
                                    .join(" · ")}
                                </div>
                              </div>
                              <div className="flex shrink-0 items-center gap-1.5">
                                {queuePrefs.paceOnly &&
                                stagedAbovePace.length < stagedApproved.length ? (
                                  <Button
                                    size="xs"
                                    variant="default"
                                    disabled={saving || stagedAbovePace.length === 0}
                                    onClick={() =>
                                      void decideStarts(project, stagedAbovePace, true)
                                    }
                                  >
                                    <ZapIcon className="size-3" />
                                    <T>
                                      Send <Var>{stagedAbovePace.length}</Var> above pace
                                    </T>
                                  </Button>
                                ) : null}
                                <Button
                                  size="xs"
                                  variant={
                                    queuePrefs.paceOnly &&
                                    stagedAbovePace.length < stagedApproved.length
                                      ? "outline"
                                      : "default"
                                  }
                                  disabled={saving}
                                  onClick={() => void decideStarts(project, stagedApproved, true)}
                                >
                                  <T>
                                    Send <Var>{stagedApproved.length}</Var> to auto-queue
                                  </T>
                                </Button>
                              </div>
                            </div>
                          )}
                          {inboxEntries.some((e) => e.project.id === project.id) ? (
                            <div className="flex items-center justify-between gap-2 rounded-lg border border-border/70 bg-card/30 px-3 py-1.5 text-xs">
                              <span className="flex items-center gap-1.5 text-muted-foreground">
                                <InboxIcon className="size-3.5 text-amber-500" />
                                <T>
                                  <Var>
                                    {inboxEntries.filter((e) => e.project.id === project.id).length}
                                  </Var>{" "}
                                  item(s) waiting in Review Inbox
                                </T>
                              </span>
                              <Button size="xs" variant="ghost" onClick={() => setView("inbox")}>
                                <T>Open Inbox →</T>
                              </Button>
                            </div>
                          ) : null}
                          <div className="flex flex-wrap items-center gap-2 text-xs">
                            {candidates.length > 0 && (
                              <>
                                <Button
                                  size="xs"
                                  variant="outline"
                                  disabled={!eligible.length || saving}
                                  onClick={() =>
                                    setSelectedTasks(
                                      new Set(eligible.map((t) => selectionKey(pKey, t))),
                                    )
                                  }
                                >
                                  {queuePrefs.paceOnly ? (
                                    <T>
                                      Select above-pace (<Var>{eligible.length}</Var>)
                                    </T>
                                  ) : (
                                    <T>
                                      Select eligible (<Var>{eligible.length}</Var>)
                                    </T>
                                  )}
                                </Button>
                                {chosen.length > 0 ? (
                                  <>
                                    <Button
                                      size="xs"
                                      variant="ghost"
                                      onClick={() => setSelectedTasks(new Set())}
                                    >
                                      <T>Clear</T>
                                    </Button>
                                    {approving.length > 0 && (
                                      <Button
                                        size="xs"
                                        disabled={saving}
                                        onClick={() => void decideStarts(project, approving, true)}
                                      >
                                        <T>
                                          Auto-start <Var>{approving.length}</Var> selected
                                        </T>
                                      </Button>
                                    )}
                                    {revoking.length > 0 && (
                                      <Button
                                        variant="outline"
                                        size="xs"
                                        disabled={saving}
                                        onClick={() => void decideStarts(project, revoking, false)}
                                      >
                                        <T>
                                          Cancel <Var>{revoking.length}</Var> starts
                                        </T>
                                      </Button>
                                    )}
                                    <span className="text-muted-foreground">
                                      {[...new Set(approving.map((t) => t.model))]
                                        .map(
                                          (model) =>
                                            m(ROADMAP_MODELS[model].shortLabel) +
                                            " ~" +
                                            approving
                                              .filter((t) => t.model === model)
                                              .reduce(
                                                (sum, t) => sum + t.estimatedQuotaPercent,
                                                0,
                                              ) +
                                            "%",
                                        )
                                        .join(" · ")}
                                    </span>
                                  </>
                                ) : (
                                  <span className="text-3xs text-muted-foreground">
                                    <T>
                                      Click any task row to expand details, prompt &amp; decisions.
                                    </T>
                                  </span>
                                )}
                              </>
                            )}
                            <details className="ms-auto text-muted-foreground">
                              <summary className="cursor-pointer">
                                <T>Project notes</T>
                              </summary>
                              <p>{doc.vision}</p>
                              <p>{doc.lastAuditNote}</p>
                            </details>
                          </div>
                          {taskLayout === "board" && groupBy !== "flat" ? (
                            /* Concept B: Side-by-side Category / Status / Milestone / Model Columns */
                            <div className="grid items-start gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
                              {groups.map((group) => {
                                const isCollapsed = collapsedMilestones.has(group.key);
                                const hasExpandedTile = group.tasks.some((t) =>
                                  expandedTaskIds.has(`${pKey}:${t.id}`),
                                );
                                const mPct =
                                  group.totalCount > 0
                                    ? Math.round((group.doneCount / group.totalCount) * 100)
                                    : 0;
                                const queueableInLane = group.tasks.filter(
                                  (t) =>
                                    t.status === "todo" &&
                                    !busy.includes(t) &&
                                    !scheduled(t, now) &&
                                    !autoStartIssue(t) &&
                                    (!queuePrefs.paceOnly ||
                                      isModelAbovePaceTarget(t.model, paceDeltaMap, hasLivePace)),
                                );
                                return (
                                  <div
                                    key={group.key}
                                    className={cn(
                                      "flex flex-col overflow-hidden rounded-xl border border-border bg-card/30 transition-all",
                                      hasExpandedTile && "md:col-span-2",
                                    )}
                                    style={
                                      group.accent
                                        ? { borderTopWidth: "3px", borderTopColor: group.accent }
                                        : undefined
                                    }
                                  >
                                    <div className="space-y-1.5 px-3 py-2">
                                      <div className="flex items-center justify-between gap-2">
                                        <button
                                          type="button"
                                          onClick={() => toggleMilestoneCollapse(group.key)}
                                          className="flex min-w-0 flex-1 items-center gap-1.5 text-left"
                                        >
                                          {isCollapsed ? (
                                            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                          ) : (
                                            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                          )}
                                          <span className="truncate text-xs font-semibold capitalize text-foreground">
                                            {group.title}
                                          </span>
                                          <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-4xs text-muted-foreground tabular-nums">
                                            {group.doneCount}/{group.totalCount}
                                          </span>
                                        </button>
                                        <div className="flex shrink-0 items-center gap-1">
                                          {queueableInLane.length > 0 ? (
                                            <Button
                                              size="xs"
                                              variant="ghost"
                                              disabled={saving}
                                              onClick={() =>
                                                void decideStarts(project, queueableInLane, true)
                                              }
                                              title={gt`Auto-queue ${{ count: queueableInLane.length }} ready tasks in this lane`}
                                              className="h-6 px-1.5"
                                            >
                                              <ZapIcon className="size-3" />
                                              <span className="tabular-nums">
                                                {queueableInLane.length}
                                              </span>
                                            </Button>
                                          ) : null}
                                          {group.categoryId ? (
                                            <Button
                                              size="icon-xs"
                                              variant="ghost"
                                              onClick={() => {
                                                setSelectedProjectKey(pKey);
                                                setShowPmPane(true);
                                                setPendingPmPrompt(
                                                  `Review the "${group.categoryId}" category in ${doc.projectName}'s ROADMAP.json: split any large items into smaller tasks and flag open creative choices in decisions[].`,
                                                );
                                              }}
                                              title={gt`Ask PM to split or organize this category`}
                                              aria-label={gt`Split ${{ category: group.categoryId }}`}
                                            >
                                              <BotIcon className="size-3" />
                                            </Button>
                                          ) : null}
                                        </div>
                                      </div>

                                      <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                                        <div
                                          className="h-full rounded-full"
                                          style={{
                                            width: `${mPct}%`,
                                            backgroundColor: group.accent ?? "var(--foreground)",
                                          }}
                                        />
                                      </div>
                                    </div>

                                    {!isCollapsed ? (
                                      <div
                                        className={cn(
                                          "grid gap-2 border-t border-border/70 p-2",
                                          hasExpandedTile
                                            ? "grid-cols-1 sm:grid-cols-2"
                                            : "grid-cols-1",
                                        )}
                                      >
                                        {group.tasks.map((task) => {
                                          const ms =
                                            milestoneByTaskId.get(task.id) ?? doc.milestones[0]!;
                                          return renderTile(task, ms, groupBy !== "category");
                                        })}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          ) : (
                            /* Dense Multi-Column Tile Grid with Inline Row-Span Expansion */
                            <div className="space-y-3">
                              {groups.map((group) => {
                                const isCollapsed = collapsedMilestones.has(group.key);
                                const mPct =
                                  group.totalCount > 0
                                    ? Math.round((group.doneCount / group.totalCount) * 100)
                                    : 0;
                                return (
                                  <div
                                    key={group.key}
                                    className="overflow-hidden rounded-xl border border-border bg-card/30"
                                    style={
                                      group.accent
                                        ? { borderLeftWidth: "3px", borderLeftColor: group.accent }
                                        : undefined
                                    }
                                  >
                                    <button
                                      type="button"
                                      onClick={() => toggleMilestoneCollapse(group.key)}
                                      className="flex w-full flex-col gap-1.5 px-3.5 py-2 text-left transition-colors hover:bg-muted/25"
                                    >
                                      <div className="flex w-full items-center justify-between gap-3">
                                        <div className="flex min-w-0 items-center gap-2">
                                          {isCollapsed ? (
                                            <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                          ) : (
                                            <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                          )}
                                          <TargetIcon className="size-3.5 shrink-0 text-muted-foreground" />
                                          <span className="truncate text-xs font-semibold capitalize text-foreground">
                                            {group.title}
                                          </span>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-2 text-3xs text-muted-foreground tabular-nums">
                                          {group.targetDate ? (
                                            <span>{group.targetDate}</span>
                                          ) : null}
                                          <span>
                                            {group.doneCount}/{group.totalCount}
                                          </span>
                                        </div>
                                      </div>
                                      <div className="pl-5">
                                        <div className="h-1 w-full overflow-hidden rounded-full bg-muted">
                                          <div
                                            className="h-full rounded-full"
                                            style={{
                                              width: `${mPct}%`,
                                              backgroundColor: group.accent ?? "var(--foreground)",
                                            }}
                                          />
                                        </div>
                                      </div>
                                    </button>

                                    {!isCollapsed ? (
                                      <div className="grid gap-2 border-t border-border/70 p-2.5 sm:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4">
                                        {group.tasks.map((task) => {
                                          const ms =
                                            milestoneByTaskId.get(task.id) ?? doc.milestones[0]!;
                                          return renderTile(task, ms, groupBy !== "category");
                                        })}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </section>
                      );
                    })}
                  </div>
                )}
              </div>
            </WorkspacePageContainer>
          </ScrollArea>

          {/* Right Split-Pane: Embedded Per-Project / Portfolio PM & Audit Agent */}
          {showPmPane ? (
            <RoadmapPmPane
              activeProject={activeProject}
              allProjects={liveProjects}
              paceSummary={rankedPace}
              pcStatus={{
                activeMode: activePcMode,
                runningUsage,
                settings: pcSettings,
              }}
              pendingPrompt={pendingPmPrompt}
              onClearPendingPrompt={() => setPendingPmPrompt(null)}
              onSyncRoadmaps={() => setSyncTick((t) => t + 1)}
            />
          ) : null}
        </div>
      </div>
    </SidebarInset>
  );
}
