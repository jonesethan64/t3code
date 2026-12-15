import { TaskActions, selectionKey, type RunSettings } from "./TaskActions";
import { RoadmapBurndown } from "./RoadmapBurndown";
import { startScope } from "@t3tools/shared/roadmap";
import { holdReason, phaseOf, type Job } from "@t3tools/shared/roadmap";
import { WorkflowPanel, ReviewInbox } from "./WorkflowPanel";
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
  ClockIcon,
  CpuIcon,
  FolderIcon,
  ChartLineIcon,
  ListChecksIcon,
  PlusIcon,
  RefreshCwIcon,
  SearchIcon,
  ShieldAlertIcon,
  TargetIcon,
  Trash2Icon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { useNewThreadHandler } from "../../hooks/useHandleNewThread";
import { cn } from "../../lib/utils";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { useProjects, useThreadShells } from "../../state/entities";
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
  autoStartIssue,
  formatPriority,
  scheduled,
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
  type RoadmapTask,
  type RoadmapTaskStatus,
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
  | "approved"
  | "todo"
  | "in-progress"
  | "deferred"
  | "rejected"
  | "done"
  | "all";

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
  const threadShells = useThreadShells();
  const handleNewThread = useNewThreadHandler();
  const snapshots = useRef(new WeakMap<ProjectRoadmapDocument, string | null>());
  const generation = useRef(0);
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);

  const [view, setView] = useState<"tasks" | "burndown">("tasks");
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
  const [statusFilter, setStatusFilter] = useState<StatusFilter>("active");
  const [fitsBudgetOnly, setFitsBudgetOnly] = useState(false);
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
  ) => {
    const key = projectKeyOf(project);
    if (savingRef.current) return false;
    savingRef.current = true;
    setSaving(true);
    try {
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
        const result = await runAtomCommand(appAtomRegistry, projectEnvironment.writeFile, {
          environmentId: project.environmentId,
          input: {
            cwd: project.workspaceRoot,
            relativePath: ROADMAP_FILE_PATH,
            contents,
            expectedRoadmap,
            ...(startIds.length
              ? {
                  roadmapStarts: {
                    ids: startIds,
                    capacity: [
                      pcSettings.capacity.cpu,
                      pcSettings.capacity.gpu,
                      pcSettings.capacity.ram,
                    ] as const,
                    windows:
                      pcSettings.override === "auto"
                        ? pcSettings.blocks
                            .filter((b) => b.enabled)
                            .map((b) => ({
                              days: b.days,
                              start: formatMinutesAsTime(b.startMinute),
                              end: formatMinutesAsTime(b.endMinute),
                              mode: b.mode,
                            }))
                        : pcSettings.override === "full"
                          ? []
                          : [
                              {
                                days: [0, 1, 2, 3, 4, 5, 6],
                                start: "00:00",
                                end: "00:00",
                                mode: pcSettings.override,
                              },
                            ],
                    quota: Object.fromEntries(
                      Object.entries(ROADMAP_MODELS).map(([modelKey, spec]) => {
                        const series = rankedPace.find((r) => r.driver === spec.driverKind);
                        return [
                          modelKey,
                          series ? Math.max(series.safeTodayPercent, series.remainingPercent) : 100,
                        ];
                      }),
                    ),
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
    if (modelFilter !== "all" && task.model !== modelFilter) return false;
    if (statusFilter === "active") {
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
        `${task.id} ${task.title} ${task.summary} ${task.prompt ?? ""} ${task.acceptance.join(" ")} ${projectName} ${milestoneTitle}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };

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

  return (
    <AppRouteModal label={gt`Roadmap`}>
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="flex min-h-12 flex-wrap shrink-0 items-center gap-2 border-b ps-4 pe-2 py-2">
          <WorkspaceBreadcrumb
            ariaLabel={gt`Roadmap breadcrumb`}
            className="hidden min-w-0 xl:flex"
          >
            <WorkspaceBreadcrumbItem>
              <h1>
                <T>Roadmap</T>
              </h1>
            </WorkspaceBreadcrumbItem>
            <WorkspaceBreadcrumbSeparator />
            <WorkspaceBreadcrumbItem current>
              <span className="text-xs text-muted-foreground tabular-nums">
                <T>
                  <Var>{allTotals.inProgress}</Var> active · <Var>{allTotals.todo}</Var> to do ·{" "}
                  <Var>{allTotals.done}</Var> done
                </T>
              </span>
            </WorkspaceBreadcrumbItem>
          </WorkspaceBreadcrumb>
          <ToggleGroup
            aria-label={gt`Roadmap view`}
            variant="segmented"
            value={[view]}
            onValueChange={(vals) => {
              const v = vals[0];
              if (v === "tasks" || v === "burndown") setView(v);
            }}
          >
            <Toggle value="tasks">
              <ListChecksIcon className="size-3.5" />
              <T>Tasks</T>
            </Toggle>
            <Toggle value="burndown">
              <ChartLineIcon className="size-3.5" />
              <T>Burndown</T>
            </Toggle>
          </ToggleGroup>

          <div
            className={cn(
              "ms-auto flex shrink-0 items-center gap-1.5",
              view === "burndown" && "hidden",
            )}
          >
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
        {view === "burndown" && <RoadmapBurndown now={now} back={() => setView("tasks")} />}
        <div
          className={cn(
            "flex min-h-0 flex-1 flex-col lg:flex-row",
            view === "burndown" && "hidden",
          )}
        >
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
                            : delta >= 15
                              ? "claude-fable"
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

                {/* Live PC Resource Budget & Availability Mode */}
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
                              if (!block.enabled || block.startMinute === block.endMinute) continue;
                              if (block.startMinute < block.endMinute) {
                                if (block.days.includes(day)) {
                                  segments.push({
                                    id: `${block.id}-main`,
                                    leftPct: (block.startMinute / 1440) * 100,
                                    widthPct: ((block.endMinute - block.startMinute) / 1440) * 100,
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
                            <SelectItem value="exclusive">{m(PC_MODE_LABELS.exclusive)}</SelectItem>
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

                    <Button
                      size="xs"
                      variant={fitsBudgetOnly ? "secondary" : "outline"}
                      onClick={() => setFitsBudgetOnly((prev) => !prev)}
                    >
                      <CpuIcon className="size-3" />
                      <T>Fits budget</T>
                    </Button>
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
                    const candidates = doc.milestones
                      .filter((m) => !collapsedMilestones.has(pKey + ":" + m.id))
                      .flatMap((m) =>
                        m.tasks.filter(
                          (t) =>
                            t.status === "todo" &&
                            !busy.includes(t) &&
                            matchesTaskFilter(t, doc.projectName, m.title),
                        ),
                      );
                    const eligible = candidates.filter(
                      (t) => !scheduled(t, now) && !autoStartIssue(t),
                    );
                    const chosen = candidates.filter((t) =>
                      selectedTasks.has(selectionKey(pKey, t)),
                    );
                    const approving = chosen.filter(
                      (t) => !scheduled(t, now) && !autoStartIssue(t),
                    );
                    const revoking = chosen.filter((t) => scheduled(t, now));
                    const stagedApproved = jobs(project)
                      .filter(
                        (t) =>
                          phaseOf(t) === "approved" &&
                          !scheduled(t, now) &&
                          !busy.includes(t) &&
                          !autoStartIssue(t),
                      )
                      .toSorted((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
                    return (
                      <section key={pKey} className="space-y-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <h2 className="text-base font-semibold">{doc.projectName}</h2>
                          <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                            <span>
                              <T>
                                <Var>{stagedApproved.length}</Var> approved ·{" "}
                                <Var>{jobs(project).filter((t) => scheduled(t, now)).length}</Var>{" "}
                                auto-queued
                              </T>
                            </span>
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
                                  Approved Queue · <Var>{stagedApproved.length}</Var> ready to send
                                </T>
                              </div>
                              <div className="truncate text-3xs text-muted-foreground">
                                {stagedApproved
                                  .map((t) => `${t.id} (${formatPriority(t.priority)})`)
                                  .join(" · ")}
                              </div>
                            </div>
                            <div className="flex shrink-0 items-center gap-1.5">
                              <Button
                                size="xs"
                                variant="default"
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
                        <ReviewInbox
                          doc={doc}
                          activity={(t) => activity(project, t)}
                          onSelect={(t) => {
                            setSearchQuery(t.id);
                            setStatusFilter("all");
                            setModelFilter("all");
                            setFitsBudgetOnly(false);
                            setCollapsedMilestones(new Set());
                          }}
                        />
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
                                <T>Select eligible</T>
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
                                            .reduce((sum, t) => sum + t.estimatedQuotaPercent, 0) +
                                          "%",
                                      )
                                      .join(" · ")}
                                  </span>
                                </>
                              ) : (
                                <span className="text-muted-foreground">
                                  <T>
                                    Auto-start waits up to 24 hours for capacity. After independent
                                    review it opens a PR to the remote default branch. No
                                    auto-merge.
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
                        <div className="space-y-3">
                          {doc.milestones.map((milestone) => {
                            const mKey = `${pKey}:${milestone.id}`;
                            const isCollapsed = collapsedMilestones.has(mKey);
                            const mDone = milestone.tasks.filter(
                              (t) => t.status === "done" && !busy.includes(t),
                            ).length;
                            const mTotal = milestone.tasks.length;
                            const mPct = mTotal > 0 ? Math.round((mDone / mTotal) * 100) : 0;
                            const visibleTasks = milestone.tasks
                              .filter((t) => matchesTaskFilter(t, doc.projectName, milestone.title))
                              .toSorted((a, b) => (b.priority ?? 0) - (a.priority ?? 0));

                            if (!visibleTasks.length) return null;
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
                                        const checkKey = selectionKey(pKey, task);
                                        const isChecked = selectedTasks.has(checkKey);
                                        const admission = evaluateTaskAdmission({
                                          taskProfile: task.resourceProfile,
                                          runningUsage,
                                          activeMode: activePcMode,
                                        });
                                        return (
                                          <div
                                            key={task.id}
                                            className={cn(
                                              "flex flex-col gap-2.5 px-4 py-3 transition-colors hover:bg-muted/20",
                                              isChecked && "bg-muted/50",
                                              scheduled(task, now) && "border-s-2 border-primary",
                                              task.status === "done" &&
                                                !busy.includes(task) &&
                                                "opacity-60",
                                            )}
                                          >
                                            <div className="flex min-w-0 flex-col gap-2.5">
                                              <div className="flex min-w-0 flex-1 items-start gap-2.5">
                                                {task.status === "todo" && !busy.includes(task) ? (
                                                  <input
                                                    type="checkbox"
                                                    aria-label={gt`Select ${{ title: task.title }}`}
                                                    checked={isChecked}
                                                    disabled={
                                                      saving ||
                                                      (!scheduled(task, now) &&
                                                        !!autoStartIssue(task))
                                                    }
                                                    className="mt-1"
                                                    onChange={() =>
                                                      setSelectedTasks((prev) => {
                                                        const n = new Set(prev);
                                                        if (n.has(checkKey)) n.delete(checkKey);
                                                        else n.add(checkKey);
                                                        return n;
                                                      })
                                                    }
                                                  />
                                                ) : (
                                                  <StatusGlyph
                                                    status={
                                                      busy.includes(task)
                                                        ? "in-progress"
                                                        : task.status
                                                    }
                                                  />
                                                )}
                                                <div className="min-w-0 flex-1 space-y-1">
                                                  <div className="flex flex-wrap items-center gap-2">
                                                    <span className="font-mono text-3xs font-medium text-muted-foreground">
                                                      {task.id}
                                                    </span>
                                                    <span className="text-xs font-medium text-foreground">
                                                      {task.title}
                                                    </span>
                                                  </div>
                                                  <WorkflowPanel
                                                    all={jobs(project)}
                                                    quota={Object.fromEntries(
                                                      Object.entries(ROADMAP_MODELS).map(
                                                        ([key, spec]) => [
                                                          key,
                                                          rankedPace.find(
                                                            (r) => r.driver === spec.driverKind,
                                                          )?.safeTodayPercent ?? 0,
                                                        ],
                                                      ),
                                                    )}
                                                    task={task}
                                                    activity={activity(project, task)}
                                                    hold={holdReason(task, jobs(project), busy)}
                                                    change={(fn) => changeTask(project, task, fn)}
                                                  />
                                                  {task.prompt || task.summary ? (
                                                    <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
                                                      {task.prompt || task.summary}
                                                    </p>
                                                  ) : null}
                                                  {(task.acceptance.length > 0 ||
                                                    task.ownedPaths.length > 0) && (
                                                    <details className="text-xs">
                                                      <summary className="cursor-pointer text-muted-foreground">
                                                        <T>Acceptance criteria & files</T>
                                                      </summary>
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
                                                    </details>
                                                  )}
                                                </div>
                                              </div>
                                              <TaskActions
                                                task={task}
                                                now={now}
                                                pending={saving || launchingId !== null}
                                                live={busy.includes(task)}
                                                hold={
                                                  holdReason(task, jobs(project), busy) ??
                                                  admission.reason
                                                }
                                                update={(patch) =>
                                                  changeSettings(project, task, patch)
                                                }
                                                triage={(decision) =>
                                                  void triageTask(project, task, decision)
                                                }
                                                decide={(approve) =>
                                                  void decideStarts(project, [task], approve)
                                                }
                                                kickOff={() =>
                                                  void handleKickOff(project, milestone, task)
                                                }
                                                ask={() => handleAskPmAboutTask(project, task)}
                                                remove={() =>
                                                  void handleDeleteTask(
                                                    project,
                                                    milestone.id,
                                                    task.id,
                                                  )
                                                }
                                              />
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
    </AppRouteModal>
  );
}
