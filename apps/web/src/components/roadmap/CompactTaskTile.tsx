import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { holdReason, openDecisions, phaseOf, type Job } from "@t3tools/shared/roadmap";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  CheckCircle2Icon,
  ChevronUpIcon,
  CircleDotIcon,
  CircleIcon,
  CompassIcon,
  FolderIcon,
  Gamepad2Icon,
  XIcon,
  ZapIcon,
} from "lucide-react";

import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { TaskDecisionsBlock } from "./DesignDecisionsPanel";
import {
  ROADMAP_EFFORT_LABELS,
  ROADMAP_MODELS,
  autoStartIssue,
  categoryAccentColor,
  formatPriority,
  inferTaskCategory,
  isModelAbovePaceTarget,
  scheduled,
  type RoadmapTask,
  type RoadmapTaskStatus,
  type TriageDecision,
} from "./roadmapDashboard.logic";
import { RESOURCE_PROFILE_META, type ResourceProfile } from "./roadmapResources.logic";
import { TaskActions, type RunSettings } from "./TaskActions";
import { WorkflowPanel } from "./WorkflowPanel";

function StatusGlyph({ status }: { readonly status: RoadmapTaskStatus }) {
  if (status === "done") return <CheckCircle2Icon className="size-3.5 shrink-0 text-emerald-500" />;
  if (status === "in-progress") return <CircleDotIcon className="size-3.5 shrink-0 text-sky-500" />;
  return <CircleIcon className="size-3.5 shrink-0 text-muted-foreground" />;
}

export function CompactTaskTile({
  project,
  milestoneTitle,
  task,
  allProjectTasks,
  busyTasks,
  now,
  saving,
  launching,
  expanded,
  checked,
  activityLabel,
  admissionReason,
  paceDeltaMap,
  hasLivePace,
  paceOnly,
  quotaMap,
  showCategoryBadge = true,
  onToggleExpand,
  onToggleCheck,
  onChangeTask,
  onAnswerDecision,
  onUpdateSettings,
  onTriage,
  onDecideStart,
  onKickOff,
  onAskPm,
  onRemove,
}: {
  readonly project: EnvironmentProject;
  readonly milestoneTitle: string;
  readonly task: RoadmapTask;
  readonly allProjectTasks: readonly RoadmapTask[];
  readonly busyTasks: readonly RoadmapTask[];
  readonly now: number;
  readonly saving: boolean;
  readonly launching: boolean;
  readonly expanded: boolean;
  readonly checked: boolean;
  readonly activityLabel: string;
  readonly admissionReason: string | null;
  readonly paceDeltaMap: Readonly<Record<string, number>>;
  readonly hasLivePace: boolean;
  readonly paceOnly: boolean;
  readonly quotaMap: Record<string, number>;
  readonly showCategoryBadge?: boolean;
  readonly onToggleExpand: () => void;
  readonly onToggleCheck: () => void;
  readonly onChangeTask: (fn: (job: Job) => void) => Promise<void>;
  readonly onAnswerDecision: (decisionId: string, answer: string) => Promise<boolean>;
  readonly onUpdateSettings: (patch: RunSettings) => Promise<boolean>;
  readonly onTriage: (decision: TriageDecision) => void;
  readonly onDecideStart: (approve: boolean) => void;
  readonly onKickOff: () => void;
  readonly onAskPm: () => void;
  readonly onRemove: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();

  const live = busyTasks.includes(task);
  const phase = phaseOf(task);
  const autoQueued = scheduled(task, now);
  const pendingDecisions = openDecisions(task);
  const editable = task.status === "todo" && !live;
  const issue = autoStartIssue(task);
  const hold = holdReason(task, allProjectTasks, busyTasks);
  const category = inferTaskCategory(task, milestoneTitle);
  const catColor = categoryAccentColor(category);
  const modelSpec = ROADMAP_MODELS[task.model];
  const abovePace = isModelAbovePaceTarget(task.model, paceDeltaMap, hasLivePace);
  const modelDelta = Math.round(paceDeltaMap[task.model] ?? 0);
  const prio = Math.round(task.priority ?? 0);
  const prioLabel = formatPriority(prio);
  const loadMeta = RESOURCE_PROFILE_META[task.resourceProfile as ResourceProfile];

  const openLinkedThread = () => {
    if (!task.linkedThreadId) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: project.environmentId,
        threadId: task.linkedThreadId,
      },
    });
  };

  const statusPill = (() => {
    if (pendingDecisions.length > 0) {
      return {
        label: gt`${{ count: pendingDecisions.length }} decision`,
        cls: "border-amber-500/40 bg-amber-500/15 text-amber-600 dark:text-amber-400",
      };
    }
    if (autoQueued) {
      return {
        label: gt`Auto-queued`,
        cls: "border-primary/35 bg-primary/15 text-primary",
      };
    }
    if (phase === "running" || live) {
      return {
        label: gt`Running`,
        cls: "border-sky-500/35 bg-sky-500/15 text-sky-600 dark:text-sky-400",
      };
    }
    if (phase === "ready to merge") {
      return {
        label: gt`Ready to merge`,
        cls: "border-emerald-500/35 bg-emerald-500/15 text-emerald-600 dark:text-emerald-400",
      };
    }
    if (phase === "blocked" || phase === "changes requested") {
      return {
        label: phase === "blocked" ? gt`Blocked` : gt`Changes req`,
        cls: "border-destructive/35 bg-destructive/15 text-destructive",
      };
    }
    if (phase === "approved") {
      return {
        label: gt`Approved`,
        cls: "border-foreground/20 bg-foreground/10 text-foreground",
      };
    }
    return null;
  })();

  if (expanded) {
    return (
      <div
        className={cn(
          "col-span-full space-y-3 rounded-xl border border-foreground/25 bg-card/85 p-3.5 shadow-sm transition-all",
          autoQueued && "border-primary/50",
          pendingDecisions.length > 0 && "border-amber-500/50",
        )}
        style={{ borderLeftWidth: "3px", borderLeftColor: catColor }}
      >
        {/* Expanded Header */}
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-1 items-start gap-2">
            {editable ? (
              <input
                type="checkbox"
                aria-label={gt`Select ${{ title: task.title }}`}
                checked={checked}
                disabled={saving || (!autoQueued && !!issue)}
                onChange={onToggleCheck}
                className="mt-1 size-3.5 accent-foreground"
              />
            ) : (
              <div className="mt-0.5">
                <StatusGlyph status={live ? "in-progress" : task.status} />
              </div>
            )}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span
                  className={cn(
                    "rounded px-1.5 py-0.5 font-mono text-4xs font-semibold tabular-nums",
                    prio >= 2
                      ? "bg-amber-500/20 text-amber-600 dark:text-amber-400"
                      : prio === 1
                        ? "bg-foreground/10 text-foreground"
                        : "bg-muted text-muted-foreground",
                  )}
                >
                  {prioLabel}
                </span>
                <span className="font-mono text-3xs font-semibold text-muted-foreground">
                  {task.id}
                </span>
                <span className="text-xs font-semibold text-foreground">{task.title}</span>
                <span
                  className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-4xs font-medium capitalize text-muted-foreground"
                  style={{ backgroundColor: `color-mix(in oklab, ${catColor} 14%, transparent)` }}
                >
                  <span
                    aria-hidden
                    className="size-1.5 rounded-full"
                    style={{ backgroundColor: catColor }}
                  />
                  {category}
                </span>
                {statusPill ? (
                  <span
                    className={cn(
                      "rounded border px-1.5 py-0.5 text-4xs font-medium",
                      statusPill.cls,
                    )}
                  >
                    {statusPill.label}
                  </span>
                ) : null}
              </div>
              <div className="text-4xs text-muted-foreground">{milestoneTitle}</div>
            </div>
          </div>

          <div className="flex shrink-0 items-center gap-1">
            {task.linkedThreadId ? (
              <Button size="xs" variant="outline" onClick={openLinkedThread}>
                <ArrowUpRightIcon className="size-3" />
                <T>Open thread</T>
              </Button>
            ) : null}
            <Button
              size="xs"
              variant="ghost"
              onClick={onToggleExpand}
              aria-label={gt`Collapse ${{ title: task.title }}`}
            >
              <ChevronUpIcon className="size-3.5" />
              <T>Collapse</T>
            </Button>
          </div>
        </div>

        {task.prompt || task.summary ? (
          <p className="whitespace-pre-wrap break-words text-xs leading-relaxed text-muted-foreground">
            {task.prompt || task.summary}
          </p>
        ) : null}

        <TaskDecisionsBlock
          project={project}
          task={task}
          saving={saving}
          onAnswerDecision={onAnswerDecision}
        />

        {(task.acceptance.length > 0 || task.ownedPaths.length > 0) && (
          <div className="space-y-1.5 rounded-lg border border-border/60 bg-background/55 p-2.5">
            {task.acceptance.length > 0 ? (
              <ul className="space-y-0.5 text-3xs text-muted-foreground">
                {task.acceptance.map((criterion) => (
                  <li key={criterion} className="flex items-start gap-1.5">
                    <span className="mt-1.5 size-1 shrink-0 rounded-full bg-muted-foreground/60" />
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
                    className="inline-flex items-center gap-1 rounded bg-muted/60 px-1.5 py-0.5 font-mono text-4xs text-muted-foreground"
                  >
                    <FolderIcon className="size-2.5" />
                    {owned}
                  </span>
                ))}
              </div>
            ) : null}
          </div>
        )}

        <TaskActions
          task={task}
          now={now}
          pending={saving || launching}
          live={live}
          hold={hold ?? admissionReason}
          update={onUpdateSettings}
          triage={onTriage}
          decide={onDecideStart}
          kickOff={onKickOff}
          ask={onAskPm}
          remove={onRemove}
        />

        <WorkflowPanel
          all={[...allProjectTasks]}
          quota={quotaMap}
          task={task}
          activity={activityLabel}
          hold={hold}
          change={onChangeTask}
        />
      </div>
    );
  }

  /* Compact Short Tile (fits 2-4 across!) */
  return (
    <div
      className={cn(
        "group flex flex-col justify-between gap-2 rounded-lg border border-border/80 bg-background/75 p-2.5 transition-colors hover:border-foreground/25 hover:bg-card/80",
        checked && "border-foreground/40 bg-muted/45",
        autoQueued && "border-primary/45",
        pendingDecisions.length > 0 && "border-amber-500/45 bg-amber-500/[0.03]",
        task.status === "done" && !live && "opacity-55",
      )}
      style={{
        borderLeftWidth: "3px",
        borderLeftColor: pendingDecisions.length > 0 ? "#f59e0b" : catColor,
      }}
    >
      {/* Top Meta Row */}
      <div className="flex items-center justify-between gap-1.5">
        <div className="flex min-w-0 items-center gap-1.5">
          {editable ? (
            <input
              type="checkbox"
              aria-label={gt`Select ${{ title: task.title }}`}
              checked={checked}
              disabled={saving || (!autoQueued && !!issue)}
              onChange={onToggleCheck}
              className="size-3 shrink-0 accent-foreground"
            />
          ) : (
            <StatusGlyph status={live ? "in-progress" : task.status} />
          )}
          <span
            className={cn(
              "shrink-0 rounded px-1 py-0.5 font-mono text-4xs font-semibold leading-none tabular-nums",
              prio >= 2
                ? "bg-amber-500/20 text-amber-600 dark:text-amber-400"
                : prio === 1
                  ? "bg-foreground/10 text-foreground"
                  : "text-muted-foreground",
            )}
          >
            {prioLabel}
          </span>
          <span className="shrink-0 font-mono text-4xs font-semibold text-muted-foreground">
            {task.id}
          </span>
          {task.source === "playtest" ? (
            <Gamepad2Icon
              className="size-3 shrink-0 text-violet-500"
              aria-label={gt`From playtest notes`}
            />
          ) : null}
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {statusPill ? (
            <span
              className={cn(
                "rounded border px-1.5 py-0.5 text-4xs font-medium leading-none",
                statusPill.cls,
              )}
            >
              {statusPill.label}
            </span>
          ) : showCategoryBadge ? (
            <span
              className="max-w-20 truncate rounded-full px-1.5 py-0.5 text-4xs capitalize text-muted-foreground"
              style={{ backgroundColor: `color-mix(in oklab, ${catColor} 14%, transparent)` }}
            >
              {category}
            </span>
          ) : null}
        </div>
      </div>

      {/* Clickable Short 2-Line Title */}
      <button
        type="button"
        onClick={onToggleExpand}
        className="line-clamp-2 min-h-[2.25rem] text-left text-xs font-medium leading-snug text-foreground hover:underline"
        title={task.title}
      >
        {task.title}
      </button>

      {/* Bottom Compact Telemetry + 1-Click Action */}
      <div className="flex items-center justify-between gap-1.5 pt-0.5">
        <div
          className="flex min-w-0 items-center gap-1.5 text-4xs text-muted-foreground tabular-nums"
          title={
            hasLivePace
              ? gt`${{ model: modelSpec.plainLabel }} (${{ delta: `${modelDelta >= 0 ? "+" : ""}${modelDelta}%` }}) · ${{ effort: m(ROADMAP_EFFORT_LABELS[task.effort]) }} · ~${{ quota: task.estimatedQuotaPercent }}%`
              : modelSpec.plainLabel
          }
        >
          <span className="inline-flex items-center gap-1 text-foreground">
            <ProviderInstanceIcon
              driverKind={modelSpec.driverKind}
              displayName={m(modelSpec.shortLabel)}
              iconClassName="size-3"
            />
            <span className="truncate">{m(modelSpec.shortLabel)}</span>
            {hasLivePace ? (
              <span
                aria-hidden
                className={cn(
                  "size-1.5 shrink-0 rounded-full",
                  abovePace ? "bg-emerald-500" : "bg-muted-foreground/35",
                )}
              />
            ) : null}
          </span>
          <span>·</span>
          <span>~{task.estimatedQuotaPercent}%</span>
          <span
            aria-hidden
            className="size-1.5 shrink-0 rounded-full"
            style={{ backgroundColor: loadMeta.color }}
            title={m(loadMeta.label)}
          />
        </div>

        <div className="flex shrink-0 items-center gap-1">
          {pendingDecisions.length > 0 ? (
            <Button size="xs" variant="secondary" onClick={onToggleExpand} className="h-6 px-2">
              <CompassIcon className="size-3 text-amber-500" />
              <T>Decide</T>
            </Button>
          ) : live && task.linkedThreadId ? (
            <Button size="xs" variant="outline" onClick={openLinkedThread} className="h-6 px-2">
              <ArrowUpRightIcon className="size-3" />
              <T>Open</T>
            </Button>
          ) : editable ? (
            autoQueued ? (
              <Button
                size="xs"
                variant="ghost"
                disabled={saving}
                onClick={() => onDecideStart(false)}
                className="h-6 px-1.5"
                title={gt`Cancel auto-start`}
              >
                <XIcon className="size-3" />
              </Button>
            ) : (
              <Button
                size="xs"
                variant={abovePace || !paceOnly ? "outline" : "ghost"}
                disabled={saving || launching || !!issue || (paceOnly && hasLivePace && !abovePace)}
                title={
                  issue ??
                  (paceOnly && hasLivePace && !abovePace
                    ? gt`Held by pace gate (${{ delta: `${modelDelta}%` }})`
                    : gt`Auto-queue immediately`)
                }
                onClick={() => onDecideStart(true)}
                className="h-6 px-2"
              >
                <ZapIcon className="size-3" />
                <T>Queue</T>
              </Button>
            )
          ) : null}
        </div>
      </div>
    </div>
  );
}
