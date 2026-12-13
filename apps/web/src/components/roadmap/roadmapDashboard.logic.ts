/* oxlint-disable t3code/no-untranslated-copy -- model names and agent prompt text are protocol/prompt strings written to ROADMAP.json or sent to AI agents */
import {
  threadFollowsConnection,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import type { ProviderDriverKind } from "@t3tools/contracts";
import { msg } from "gt-react";

import type { BurndownSeries } from "../usage/usageBurndown.logic";
import { PROVIDER_PRESENTATION } from "../usage/usageProviders";
import {
  formatMinutesAsTime,
  inferResourceProfile,
  isResourceProfile,
  type ActivePcModeResolution,
  type PcResourceSettings,
  type ResourceCost,
  type ResourceProfile,
} from "./roadmapResources.logic";

export const ROADMAP_FILE_PATH = "ROADMAP.json";
export const PORTFOLIO_PM_SCOPE = "portfolio";

export type RoadmapTaskStatus = "todo" | "in-progress" | "done";
export type RoadmapModelKey = "astra" | "gemini" | "claude-fable" | "claude-opus" | "claude-sonnet";
export type RoadmapEffortLevel = "low" | "medium" | "high" | "xhigh";

export const ROADMAP_EFFORT_ORDER: readonly RoadmapEffortLevel[] = [
  "low",
  "medium",
  "high",
  "xhigh",
];

export const ROADMAP_EFFORT_LABELS: Readonly<Record<RoadmapEffortLevel, string>> = {
  low: msg("Low"),
  medium: msg("Med"),
  high: msg("High"),
  xhigh: msg("XHigh"),
};

export interface RoadmapModelSpec {
  readonly key: RoadmapModelKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly plainLabel: string;
  readonly instanceId: string;
  readonly model: string;
  readonly driverKind: ProviderDriverKind;
  readonly color: string;
  readonly effortOptionId: string;
  readonly defaultEffort: RoadmapEffortLevel;
}

export const ROADMAP_MODELS: Readonly<Record<RoadmapModelKey, RoadmapModelSpec>> = {
  astra: {
    key: "astra",
    label: msg("GPT-6.3 Astra"),
    shortLabel: msg("Astra 6.3"),
    plainLabel: "GPT-6.3 Astra",
    instanceId: "codex",
    model: "gpt-6.3-astra",
    driverKind: PROVIDER_PRESENTATION.codex.driverKind,
    color: PROVIDER_PRESENTATION.codex.color,
    effortOptionId: "reasoningEffort",
    defaultEffort: "high",
  },
  gemini: {
    key: "gemini",
    label: msg("Gemini 4 Neon"),
    shortLabel: msg("Gemini 4"),
    plainLabel: "Gemini 4 Neon",
    instanceId: "antigravity",
    model: "gemini-4-neon",
    driverKind: PROVIDER_PRESENTATION.antigravity.driverKind,
    color: PROVIDER_PRESENTATION.antigravity.color,
    effortOptionId: "thought_level",
    defaultEffort: "medium",
  },
  "claude-fable": {
    key: "claude-fable",
    label: msg("Claude Fable 5.2"),
    shortLabel: msg("Fable 5.2"),
    plainLabel: "Claude Fable 5.2",
    instanceId: "claudeAgent",
    model: "claude-fable-5-2",
    driverKind: PROVIDER_PRESENTATION.claude.driverKind,
    color: PROVIDER_PRESENTATION.claude.color,
    effortOptionId: "effort",
    defaultEffort: "high",
  },
  "claude-opus": {
    key: "claude-opus",
    label: msg("Claude Opus 5.5"),
    shortLabel: msg("Opus 5.5"),
    plainLabel: "Claude Opus 5.5",
    instanceId: "claudeAgent",
    model: "claude-opus-5-5",
    driverKind: PROVIDER_PRESENTATION.claude.driverKind,
    color: PROVIDER_PRESENTATION.claude.color,
    effortOptionId: "effort",
    defaultEffort: "high",
  },
  "claude-sonnet": {
    key: "claude-sonnet",
    label: msg("Claude Sonnet 5.5"),
    shortLabel: msg("Sonnet 5.5"),
    plainLabel: "Claude Sonnet 5.5",
    instanceId: "claudeAgent",
    model: "claude-sonnet-5-5",
    driverKind: PROVIDER_PRESENTATION.claude.driverKind,
    color: PROVIDER_PRESENTATION.claude.color,
    effortOptionId: "effort",
    defaultEffort: "high",
  },
};

export function modelOptionsForEffort(
  modelKey: RoadmapModelKey,
  effort: RoadmapEffortLevel,
): ReadonlyArray<{ readonly id: string; readonly value: string }> {
  const spec = ROADMAP_MODELS[modelKey];
  return [{ id: spec.effortOptionId, value: effort }];
}

function suggestedEffortForQuota(quotaPercent: number): RoadmapEffortLevel {
  if (quotaPercent >= 12) return "xhigh";
  if (quotaPercent >= 8) return "high";
  if (quotaPercent >= 6) return "medium";
  return "low";
}

export const ROADMAP_MODEL_ORDER: readonly RoadmapModelKey[] = [
  "astra",
  "gemini",
  "claude-fable",
  "claude-opus",
  "claude-sonnet",
];

export interface RoadmapTask {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly acceptance: readonly string[];
  readonly ownedPaths: readonly string[];
  readonly model: RoadmapModelKey;
  readonly effort: RoadmapEffortLevel;
  readonly resourceProfile: ResourceProfile;
  readonly verifier: RoadmapModelKey;
  readonly estimatedQuotaPercent: number;
  readonly status: RoadmapTaskStatus;
  readonly linkedThreadId?: string | null | undefined;
}

export interface RoadmapMilestone {
  readonly id: string;
  readonly title: string;
  readonly goal: string;
  readonly targetDate?: string | undefined;
  readonly tasks: readonly RoadmapTask[];
}

export interface ProjectRoadmapDocument {
  readonly version: 1;
  readonly projectName: string;
  readonly vision: string;
  readonly updatedAt: string;
  readonly lastAuditNote?: string | undefined;
  readonly lastAuditedSha?: string | undefined;
  readonly pmMemory?: readonly string[] | undefined;
  readonly milestones: readonly RoadmapMilestone[];
}

export interface StoredPmThreadRef {
  readonly environmentId: string;
  readonly threadId: string;
  readonly projectId: string;
}

const PM_THREADS_STORAGE_KEY = "t3code:roadmap-pm-threads:v1";
const PM_MODELS_STORAGE_KEY = "t3code:roadmap-pm-models:v1";
const PM_EFFORTS_STORAGE_KEY = "t3code:roadmap-pm-efforts:v1";

export function readPmEffortMap(): Readonly<Record<string, RoadmapEffortLevel>> {
  try {
    const raw = globalThis.localStorage?.getItem(PM_EFFORTS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: Record<string, RoadmapEffortLevel> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isRoadmapEffortLevel(value)) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

export function savePmEffortMap(map: Readonly<Record<string, RoadmapEffortLevel>>): void {
  try {
    globalThis.localStorage?.setItem(PM_EFFORTS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function readPmModelMap(): Readonly<Record<string, RoadmapModelKey>> {
  try {
    const raw = globalThis.localStorage?.getItem(PM_MODELS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: Record<string, RoadmapModelKey> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (isRoadmapModelKey(value)) result[key] = value;
    }
    return result;
  } catch {
    return {};
  }
}

export function savePmModelMap(map: Readonly<Record<string, RoadmapModelKey>>): void {
  try {
    globalThis.localStorage?.setItem(PM_MODELS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function isRoadmapModelKey(value: unknown): value is RoadmapModelKey {
  return (
    value === "astra" ||
    value === "gemini" ||
    value === "claude-fable" ||
    value === "claude-opus" ||
    value === "claude-sonnet"
  );
}

function isRoadmapTaskStatus(value: unknown): value is RoadmapTaskStatus {
  return value === "todo" || value === "in-progress" || value === "done";
}

function isRoadmapEffortLevel(value: unknown): value is RoadmapEffortLevel {
  return value === "low" || value === "medium" || value === "high" || value === "xhigh";
}

function stringList(raw: unknown): readonly string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.trim().length > 0);
}

export function createEmptyRoadmapDocument(projectName: string): ProjectRoadmapDocument {
  return {
    version: 1,
    projectName,
    vision: "",
    updatedAt: new Date().toISOString(),
    milestones: [
      {
        id: "m-backlog",
        title: "M1: Active Goals",
        goal: "Define your first milestone goal or ask the PM Agent to audit this repo and populate tasks.",
        tasks: [],
      },
    ],
  };
}

export function parseRoadmapDocument(
  rawJson: string,
  fallbackProjectName: string,
): ProjectRoadmapDocument | null {
  try {
    const parsed: unknown = JSON.parse(rawJson);
    if (typeof parsed !== "object" || parsed === null) return null;
    const doc = parsed as {
      projectName?: unknown;
      vision?: unknown;
      updatedAt?: unknown;
      lastAuditNote?: unknown;
      lastAuditedSha?: unknown;
      pmMemory?: unknown;
      milestones?: unknown;
    };
    const milestones: RoadmapMilestone[] = [];
    if (Array.isArray(doc.milestones)) {
      for (const rawMilestone of doc.milestones) {
        if (typeof rawMilestone !== "object" || rawMilestone === null) continue;
        const m = rawMilestone as {
          id?: unknown;
          title?: unknown;
          goal?: unknown;
          targetDate?: unknown;
          tasks?: unknown;
        };
        if (typeof m.title !== "string" || !m.title.trim()) continue;
        const tasks: RoadmapTask[] = [];
        if (Array.isArray(m.tasks)) {
          for (const rawTask of m.tasks) {
            if (typeof rawTask !== "object" || rawTask === null) continue;
            const t = rawTask as Partial<RoadmapTask>;
            if (typeof t.title !== "string" || !t.title.trim()) continue;
            const quota =
              typeof t.estimatedQuotaPercent === "number" &&
              Number.isFinite(t.estimatedQuotaPercent)
                ? Math.max(1, Math.min(50, Math.round(t.estimatedQuotaPercent)))
                : 8;
            tasks.push({
              id:
                typeof t.id === "string" && t.id.trim() ? t.id.trim() : `TASK-${tasks.length + 1}`,
              title: t.title.trim(),
              summary: typeof t.summary === "string" ? t.summary.trim() : "",
              acceptance: stringList(t.acceptance),
              ownedPaths: stringList(t.ownedPaths),
              model: isRoadmapModelKey(t.model) ? t.model : "astra",
              effort: isRoadmapEffortLevel(t.effort) ? t.effort : suggestedEffortForQuota(quota),
              resourceProfile: isResourceProfile(t.resourceProfile)
                ? t.resourceProfile
                : inferResourceProfile({
                    projectName:
                      typeof doc.projectName === "string" ? doc.projectName : fallbackProjectName,
                    title: t.title,
                    summary: typeof t.summary === "string" ? t.summary : "",
                    ownedPaths: stringList(t.ownedPaths),
                  }),
              verifier: isRoadmapModelKey(t.verifier) ? t.verifier : "gemini",
              estimatedQuotaPercent: quota,
              status: isRoadmapTaskStatus(t.status) ? t.status : "todo",
              ...(typeof t.linkedThreadId === "string" ? { linkedThreadId: t.linkedThreadId } : {}),
            });
          }
        }
        milestones.push({
          id:
            typeof m.id === "string" && m.id.trim()
              ? m.id.trim()
              : `milestone-${milestones.length + 1}`,
          title: m.title.trim(),
          goal: typeof m.goal === "string" ? m.goal.trim() : "",
          ...(typeof m.targetDate === "string" && m.targetDate.trim()
            ? { targetDate: m.targetDate.trim() }
            : {}),
          tasks,
        });
      }
    }
    const pmMemory = stringList(doc.pmMemory).slice(0, 15);
    return {
      version: 1,
      projectName:
        typeof doc.projectName === "string" && doc.projectName.trim()
          ? doc.projectName.trim()
          : fallbackProjectName,
      vision: typeof doc.vision === "string" ? doc.vision.trim() : "",
      updatedAt: typeof doc.updatedAt === "string" ? doc.updatedAt : new Date().toISOString(),
      ...(typeof doc.lastAuditNote === "string" && doc.lastAuditNote.trim()
        ? { lastAuditNote: doc.lastAuditNote.trim() }
        : {}),
      ...(typeof doc.lastAuditedSha === "string" && doc.lastAuditedSha.trim()
        ? { lastAuditedSha: doc.lastAuditedSha.trim() }
        : {}),
      ...(pmMemory.length > 0 ? { pmMemory } : {}),
      milestones,
    };
  } catch {
    return null;
  }
}

export function serializeRoadmapDocument(doc: ProjectRoadmapDocument): string {
  return `${JSON.stringify({ ...doc, updatedAt: new Date().toISOString() }, null, 2)}\n`;
}

export function readPmThreadMap(): Readonly<Record<string, StoredPmThreadRef>> {
  try {
    const raw = globalThis.localStorage?.getItem(PM_THREADS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: Record<string, StoredPmThreadRef> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value !== "object" || value === null) continue;
      const ref = value as Partial<StoredPmThreadRef>;
      if (
        typeof ref.environmentId === "string" &&
        typeof ref.threadId === "string" &&
        typeof ref.projectId === "string"
      ) {
        result[key] = {
          environmentId: ref.environmentId,
          threadId: ref.threadId,
          projectId: ref.projectId,
        };
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function savePmThreadMap(map: Readonly<Record<string, StoredPmThreadRef>>): void {
  try {
    globalThis.localStorage?.setItem(PM_THREADS_STORAGE_KEY, JSON.stringify(map));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function nextTaskStatus(status: RoadmapTaskStatus): RoadmapTaskStatus {
  if (status === "todo") return "in-progress";
  if (status === "in-progress") return "done";
  return "todo";
}

export function nextTaskIdForDocument(doc: ProjectRoadmapDocument): string {
  const words = doc.projectName
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  const prefix =
    words.length >= 2
      ? `${words[0]![0] ?? "T"}${words[1]![0] ?? "K"}`.toUpperCase()
      : (doc.projectName.slice(0, 2) || "TK").toUpperCase();

  let maxNum = 0;
  for (const milestone of doc.milestones) {
    for (const task of milestone.tasks) {
      const match = task.id.match(new RegExp(`^${prefix}-(\\d+)$`, "i"));
      if (match?.[1]) {
        maxNum = Math.max(maxNum, Number.parseInt(match[1], 10));
      }
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(2, "0")}`;
}

export function countDocumentTasks(doc: ProjectRoadmapDocument): {
  readonly total: number;
  readonly todo: number;
  readonly inProgress: number;
  readonly done: number;
} {
  let total = 0;
  let todo = 0;
  let inProgress = 0;
  let done = 0;
  for (const milestone of doc.milestones) {
    for (const task of milestone.tasks) {
      total += 1;
      if (task.status === "todo") todo += 1;
      else if (task.status === "in-progress") inProgress += 1;
      else done += 1;
    }
  }
  return { total, todo, inProgress, done };
}

export function buildTaskKickoffPrompt(
  task: RoadmapTask,
  milestoneTitle?: string,
  workspaceRoot?: string,
): string {
  const verifier = ROADMAP_MODELS[task.verifier];
  const roadmapPath = workspaceRoot
    ? `${workspaceRoot.replace(/[\\/]+$/, "")}${workspaceRoot.includes("\\") ? "\\" : "/"}${ROADMAP_FILE_PATH}`
    : ROADMAP_FILE_PATH;
  const lines = [
    `Task ${task.id}: ${task.title}`,
    ...(milestoneTitle ? [`Milestone: ${milestoneTitle}`] : []),
    "",
    `Summary: ${task.summary || task.title}`,
    ...(task.acceptance.length > 0
      ? ["", "Acceptance criteria:", ...task.acceptance.map((item) => `- ${item}`)]
      : []),
    ...(task.ownedPaths.length > 0 ? ["", `Owned paths: ${task.ownedPaths.join(", ")}`] : []),
    "",
    "Operating loop:",
    "1. Read docs/T3_OPERATING_LOOP.md and this repo's canonical plan/invariants before editing.",
    "2. Keep any new or refactored runtime files <= 800 LOC.",
    "3. Run the repo's saved T3 Project Scripts (build, suites, and visual smoke where applicable) and inspect fresh screenshots for visual changes.",
    `4. Before finishing, run a read-only cross-provider verification pass via delegate_task using ${verifier.plainLabel} (${verifier.instanceId} / ${verifier.model}).`,
    `5. When finished, update task ${task.id}'s status to "done" in the main checkout's ROADMAP.json (${roadmapPath}) so the Roadmap dashboard frees its PC resource budget immediately (even if you are working in a git worktree).`,
  ];
  return lines.join("\n");
}

export type RoadmapLinkedThreadState = Pick<
  EnvironmentThreadShell,
  | "id"
  | "archivedAt"
  | "settledAt"
  | "settledOverride"
  | "latestRun"
  | "runtime"
  | "pendingBackgroundTasks"
  | "remoteWorking"
  | "runningSubagentCount"
  | "hasPendingApprovals"
  | "hasPendingUserInput"
>;

/**
 * Returns a stable completion token when a linked worker thread has finished
 * (settled, archived, or completed its latest run with no active work/prompts),
 * or null while the thread is still draft/running/waiting/failed.
 */
export function getLinkedThreadCompletionToken(
  thread: RoadmapLinkedThreadState | null | undefined,
): string | null {
  if (!thread) return null;
  if (thread.archivedAt !== null) {
    return `archived:${thread.archivedAt}`;
  }
  if (thread.settledAt !== null && thread.settledOverride !== "active") {
    return `settled:${thread.settledAt}`;
  }
  if (
    thread.latestRun !== null &&
    thread.latestRun.status === "completed" &&
    !threadFollowsConnection(thread) &&
    thread.remoteWorking !== true &&
    (thread.runningSubagentCount ?? 0) === 0 &&
    !thread.hasPendingApprovals &&
    !thread.hasPendingUserInput
  ) {
    return `run:${thread.latestRun.runId}`;
  }
  return null;
}

export interface ReconcileFinishedTasksResult {
  readonly nextDoc: ProjectRoadmapDocument;
  readonly completedTasks: readonly {
    readonly taskId: string;
    readonly taskTitle: string;
    readonly token: string;
  }[];
}

export function reconcileFinishedRoadmapTasks(input: {
  readonly doc: ProjectRoadmapDocument;
  readonly threadsById: ReadonlyMap<string, RoadmapLinkedThreadState>;
  readonly acknowledgedTokens: ReadonlyMap<string, string>;
  readonly projectKey: string;
}): ReconcileFinishedTasksResult {
  const completedTasks: {
    readonly taskId: string;
    readonly taskTitle: string;
    readonly token: string;
  }[] = [];

  let changed = false;
  const nextMilestones = input.doc.milestones.map((milestone) => {
    let milestoneChanged = false;
    const nextTasks = milestone.tasks.map((task) => {
      if (task.status !== "in-progress" || !task.linkedThreadId) return task;
      const thread = input.threadsById.get(task.linkedThreadId);
      const token = getLinkedThreadCompletionToken(thread);
      if (!token) return task;
      const ackKey = `${input.projectKey}:${task.id}`;
      if (input.acknowledgedTokens.get(ackKey) === token) return task;
      milestoneChanged = true;
      changed = true;
      completedTasks.push({ taskId: task.id, taskTitle: task.title, token });
      return { ...task, status: "done" as const };
    });
    return milestoneChanged ? { ...milestone, tasks: nextTasks } : milestone;
  });

  return {
    nextDoc: changed ? { ...input.doc, milestones: nextMilestones } : input.doc,
    completedTasks,
  };
}

export type PmQuickAction = "audit" | "split-goal" | "plan-today" | "save-memory";

export function buildPmLiveTelemetryHeader(input: {
  readonly paceSummary: readonly BurndownSeries[];
  readonly pcStatus?: {
    readonly activeMode: ActivePcModeResolution;
    readonly runningUsage: ResourceCost;
    readonly settings: PcResourceSettings;
  };
}): string {
  const paceStr =
    input.paceSummary.length > 0
      ? input.paceSummary
          .map(
            (s) =>
              `${s.shortLabel} ${Math.round(s.remainingPercent)}% left (safe today ${Math.round(s.safeTodayPercent)}%)`,
          )
          .join(" | ")
      : "Check Usage -> Burndown";
  const pcStr = input.pcStatus
    ? `${input.pcStatus.activeMode.mode} (CPU ${input.pcStatus.runningUsage.cpu}/${input.pcStatus.activeMode.effectiveCapacity.cpu}, GPU ${input.pcStatus.runningUsage.gpu}/${input.pcStatus.activeMode.effectiveCapacity.gpu}, RAM ${input.pcStatus.runningUsage.ram}/${input.pcStatus.activeMode.effectiveCapacity.ram})`
    : "full capacity";
  return `[Live Telemetry]\nPace: ${paceStr}\nPC: ${pcStr}`;
}

export function buildPmRolePrompt(input: {
  readonly isPortfolio: boolean;
  readonly projectName: string;
  readonly projectPaths: readonly { readonly name: string; readonly workspaceRoot: string }[];
  readonly paceSummary: readonly BurndownSeries[];
  readonly pcStatus?: {
    readonly activeMode: ActivePcModeResolution;
    readonly runningUsage: ResourceCost;
    readonly settings: PcResourceSettings;
  };
  readonly userInstruction: string;
}): string {
  const paceLines =
    input.paceSummary.length > 0
      ? input.paceSummary.map(
          (s) =>
            `- ${s.shortLabel}: ${Math.round(s.remainingPercent)}% left (delta ${Math.round(s.biasDelta) >= 0 ? "+" : ""}${Math.round(s.biasDelta)}% vs target, safe today ${Math.round(s.safeTodayPercent)}%)`,
        )
      : ["- Check Usage -> Burndown for live weekly quotas."];

  const pcLines = input.pcStatus
    ? [
        `- Active PC Mode: ${input.pcStatus.activeMode.mode} (CPU ${input.pcStatus.runningUsage.cpu}/${input.pcStatus.activeMode.effectiveCapacity.cpu}, GPU ${input.pcStatus.runningUsage.gpu}/${input.pcStatus.activeMode.effectiveCapacity.gpu}, RAM ${input.pcStatus.runningUsage.ram}/${input.pcStatus.activeMode.effectiveCapacity.ram})`,
        ...input.pcStatus.settings.blocks
          .filter((b) => b.enabled)
          .map(
            (b) =>
              `- Scheduled ${b.mode}: "${b.label}" (${formatMinutesAsTime(b.startMinute)}-${formatMinutesAsTime(b.endMinute)})`,
          ),
      ]
    : ["- Full PC capacity available."];

  const repoLines = input.projectPaths.map((p) => `- ${p.name}: ${p.workspaceRoot}\\ROADMAP.json`);

  return [
    input.isPortfolio
      ? "You are the Portfolio Project Manager & Audit Agent across all registered projects."
      : `You are the dedicated Project Manager & Audit Agent for ${input.projectName}.`,
    "",
    "Your responsibilities:",
    "1. Maintain ROADMAP.json directly as the live source of truth (valid JSON matching version: 1, milestones[], tasks[] with id, title, summary, acceptance[], ownedPaths[], model in ['astra','gemini','claude-fable','claude-opus','claude-sonnet'], effort in ['low','medium','high','xhigh'], resourceProfile in ['light','medium','heavy'], verifier, estimatedQuotaPercent, status in ['todo','in-progress','done']).",
    "2. Keep PM memory externalized and lean: store standing decisions, rejected ideas, and current focus in ROADMAP.json's pmMemory[] array (max 12 concise bullets, overwrite rather than append) and record lastAuditedSha so fresh PM threads inherit full consistency without chat bloat.",
    "3. Keep audits incremental and read-lean: read ROADMAP.json first, run git log --stat <lastAuditedSha>..HEAD (or last 10 commits if unset) instead of scanning the entire repo, never paste full ROADMAP.json in replies (give a 3-5 line summary), and delegate heavy multi-file deep dives to a read-only subagent.",
    "4. Suggest an appropriate effort level ('low', 'medium', 'high', or 'xhigh') and resourceProfile ('light' = non-intrusive code/UI/docs, 'medium' = Unity build/smoke, 'heavy' = UE 5.8 cook/Lumen GPU/Blender/soak) for every task.",
    "5. Respect the PC Resource Budget & Schedule below: NEVER launch heavy or medium tasks during 'light-only' windows or when CPU/GPU/RAM budget would overflow, and NEVER launch any tasks during 'exclusive' windows.",
    "6. Route tasks by Burndown pacing bias: Astra 6.3 (front-load heavy systems/cars/physics), Gemini 4 Neon (balanced wave/content/QA), Claude Fable 5.2 (heavyweight creative/feel/design/architecture & rapid Claude surplus burn-down), Claude Opus/Sonnet 5.5 (even-spread UI/shaders/feel).",
    "7. When the user explicitly asks you to kick off or launch worker threads, check the PC Resource Budget first, then use t3_thread_launch with workspaceStrategy worktree and the task's recommended model + effort, mark the task 'in-progress' and record its returned threadId in linkedThreadId in ROADMAP.json, and instruct the worker to flip its task status to 'done' in the main checkout's ROADMAP.json (by absolute path) upon completion.",
    "",
    "Managed ROADMAP.json files:",
    ...repoLines,
    "",
    "Live Burndown Pace Snapshot:",
    ...paceLines,
    "",
    "Live PC Resource Budget & Schedule:",
    ...pcLines,
    "",
    `Request: ${input.userInstruction}`,
  ].join("\n");
}

export function quickActionInstruction(action: PmQuickAction, projectName: string): string {
  switch (action) {
    case "audit":
      return `Audit ${projectName}: read ROADMAP.json (including pmMemory and lastAuditedSha), inspect git commits since lastAuditedSha and active T3 threads, update task statuses, lastAuditNote, and lastAuditedSha directly in ROADMAP.json, and reply with a concise 5-line summary of changes or regressions.`;
    case "split-goal":
      return `Review the active milestone goals in ${projectName}'s ROADMAP.json and propose or split any large tasks into crisp, parallel-safe worktree tasks with clear acceptance criteria, effort level, resourceProfile, and model assignments.`;
    case "plan-today":
      return `Based on the Live Telemetry above, recommend the exact 2-3 parallel tasks I should kick off right now to stay on pace within the current PC resource budget, and ask if you should launch them via t3_thread_launch.`;
    case "save-memory":
      return `Save PM memory for ${projectName} before rolling over to a fresh thread: update ROADMAP.json with any new standing decisions, rejected ideas, or blockers in pmMemory (keep <= 12 concise bullets) and set lastAuditedSha to current git HEAD. Reply with a 3-line confirmation.`;
  }
}
