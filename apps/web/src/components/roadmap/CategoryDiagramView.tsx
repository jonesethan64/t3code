import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import { openDecisions, phaseOf } from "@t3tools/shared/roadmap";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  BotIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  CompassIcon,
  FilterIcon,
  GitBranchIcon,
  LayersIcon,
  ZapIcon,
} from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  ROADMAP_MODELS,
  autoStartIssue,
  categoryAccentColor,
  formatPriority,
  inferTaskCategory,
  isModelAbovePaceTarget,
  scheduled,
  type ProjectRoadmapDocument,
  type RoadmapModelKey,
  type RoadmapTask,
} from "./roadmapDashboard.logic";

export type DiagramAxis = "category" | "milestone" | "model";

interface DiagramTaskItem {
  readonly task: RoadmapTask;
  readonly milestoneId: string;
  readonly milestoneTitle: string;
  readonly category: string;
}

interface DiagramCluster {
  readonly id: string;
  readonly label: string;
  readonly accent: string;
  readonly subtitle?: string | undefined;
  readonly items: readonly DiagramTaskItem[];
}

export function CategoryDiagramView({
  projects,
  docsByProject,
  matchesFilter,
  busyTasks,
  now,
  saving,
  paceDeltaMap,
  hasLivePace,
  paceOnly,
  onSelectTask,
  onFilterCategory,
  onQuickQueueTask,
  onQuickQueueCluster,
  onAskPmToSplitCategory,
}: {
  readonly projects: readonly EnvironmentProject[];
  readonly docsByProject: Readonly<Record<string, ProjectRoadmapDocument>>;
  readonly matchesFilter: (
    task: RoadmapTask,
    projectName: string,
    milestoneTitle: string,
  ) => boolean;
  readonly busyTasks: readonly RoadmapTask[];
  readonly now: number;
  readonly saving: boolean;
  readonly paceDeltaMap: Readonly<Record<string, number>>;
  readonly hasLivePace: boolean;
  readonly paceOnly: boolean;
  readonly onSelectTask: (project: EnvironmentProject, task: RoadmapTask) => void;
  readonly onFilterCategory: (category: string) => void;
  readonly onQuickQueueTask: (project: EnvironmentProject, task: RoadmapTask) => void;
  readonly onQuickQueueCluster: (project: EnvironmentProject, tasks: RoadmapTask[]) => void;
  readonly onAskPmToSplitCategory: (project: EnvironmentProject, category: string) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const [axis, setAxis] = useState<DiagramAxis>("category");
  const [expandedClusters, setExpandedClusters] = useState<ReadonlySet<string>>(() => new Set());

  const toggleCluster = (clusterKey: string) => {
    setExpandedClusters((prev) => {
      const next = new Set(prev);
      if (next.has(clusterKey)) next.delete(clusterKey);
      else next.add(clusterKey);
      return next;
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/30 px-3.5 py-2">
        <div className="flex items-center gap-2">
          <LayersIcon className="size-4 text-foreground" />
          <span className="text-xs font-semibold text-foreground">
            <T>Interactive Task Map</T>
          </span>
          <span className="hidden text-3xs text-muted-foreground sm:inline">
            <T>Click any node to expand tasks, inspect dependencies, or batch auto-queue</T>
          </span>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <ToggleGroup
            aria-label={gt`Diagram grouping axis`}
            variant="segmented"
            value={[axis]}
            onValueChange={(vals) => {
              const v = vals[0];
              if (v === "category" || v === "milestone" || v === "model") setAxis(v);
            }}
          >
            <Toggle value="category">
              <T>Categories</T>
            </Toggle>
            <Toggle value="milestone">
              <T>Milestones</T>
            </Toggle>
            <Toggle value="model">
              <T>Models</T>
            </Toggle>
          </ToggleGroup>
        </div>
      </div>

      {projects.map((project) => {
        const pKey = `${project.environmentId}:${project.id}`;
        const doc = docsByProject[pKey];
        if (!doc) return null;

        const allItems: DiagramTaskItem[] = doc.milestones.flatMap((ms) =>
          ms.tasks
            .filter((t) => matchesFilter(t, doc.projectName, ms.title))
            .map((task) => ({
              task,
              milestoneId: ms.id,
              milestoneTitle: ms.title,
              category: inferTaskCategory(task, ms.title),
            })),
        );

        if (allItems.length === 0) return null;

        const clusterMap = new Map<string, DiagramTaskItem[]>();
        const subtitleMap = new Map<string, string>();
        for (const item of allItems) {
          const key =
            axis === "category"
              ? item.category
              : axis === "milestone"
                ? item.milestoneId
                : item.task.model;
          const existing = clusterMap.get(key) ?? [];
          existing.push(item);
          clusterMap.set(key, existing);
          if (axis === "milestone") subtitleMap.set(key, item.milestoneTitle);
        }

        const clusters: DiagramCluster[] = [...clusterMap.entries()]
          .map(([id, items]) => {
            if (axis === "model") {
              const spec = ROADMAP_MODELS[id as RoadmapModelKey];
              const delta = Math.round(paceDeltaMap[id] ?? 0);
              return {
                id,
                label: m(spec.label),
                accent: spec.color,
                subtitle: hasLivePace
                  ? gt`Pace delta ${delta >= 0 ? `+${delta}%` : `${delta}%`}`
                  : undefined,
                items,
              };
            }
            if (axis === "milestone") {
              const title = subtitleMap.get(id) ?? id;
              return {
                id,
                label: title,
                accent: categoryAccentColor(title),
                items,
              };
            }
            return {
              id,
              label: id,
              accent: categoryAccentColor(id),
              items,
            };
          })
          .toSorted((a, b) => b.items.length - a.items.length);

        const projectDone = allItems.filter(
          (i) => i.task.status === "done" && !busyTasks.includes(i.task),
        ).length;
        const projectDecisions = allItems.reduce((s, i) => s + openDecisions(i.task).length, 0);
        const projectRunning = allItems.filter(
          (i) => busyTasks.includes(i.task) || i.task.status === "in-progress",
        ).length;
        const projectPct =
          allItems.length > 0 ? Math.round((projectDone / allItems.length) * 100) : 0;

        const allClusterKeys = clusters.map((c) => `${pKey}:${axis}:${c.id}`);
        const allExpanded = allClusterKeys.every((k) => expandedClusters.has(k));

        return (
          <section key={pKey} className="space-y-0">
            {/* Root Project Hub Node */}
            <div className="flex flex-col items-center">
              <div className="flex w-full max-w-2xl flex-wrap items-center justify-between gap-3 rounded-2xl border-2 border-foreground/20 bg-card/70 px-4 py-3 shadow-xs">
                <div className="flex min-w-0 items-center gap-3">
                  <div className="relative flex size-10 shrink-0 items-center justify-center">
                    <svg className="size-10 -rotate-90" viewBox="0 0 36 36" aria-hidden>
                      <circle
                        cx="18"
                        cy="18"
                        r="15"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        className="text-muted"
                      />
                      <circle
                        cx="18"
                        cy="18"
                        r="15"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="3"
                        strokeDasharray={`${projectPct * 0.942} 100`}
                        className="text-foreground"
                      />
                    </svg>
                    <span className="absolute text-4xs font-semibold tabular-nums">
                      {projectPct}%
                    </span>
                  </div>
                  <div className="min-w-0">
                    <h2 className="truncate text-sm font-semibold text-foreground">
                      {doc.projectName}
                    </h2>
                    <div className="flex flex-wrap items-center gap-2 text-3xs text-muted-foreground tabular-nums">
                      <span>
                        <T>
                          <Var>{clusters.length}</Var> groups · <Var>{allItems.length}</Var> tasks
                        </T>
                      </span>
                      {projectRunning > 0 ? (
                        <span className="text-sky-600 dark:text-sky-400">
                          <T>
                            <Var>{projectRunning}</Var> active
                          </T>
                        </span>
                      ) : null}
                      {projectDecisions > 0 ? (
                        <span className="text-amber-600 dark:text-amber-400">
                          <T>
                            <Var>{projectDecisions}</Var> decisions
                          </T>
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>

                <Button
                  type="button"
                  size="xs"
                  variant="outline"
                  onClick={() =>
                    setExpandedClusters((prev) => {
                      const next = new Set(prev);
                      for (const key of allClusterKeys) {
                        if (allExpanded) next.delete(key);
                        else next.add(key);
                      }
                      return next;
                    })
                  }
                >
                  {allExpanded ? <T>Collapse all</T> : <T>Expand all</T>}
                </Button>
              </div>

              {/* Visual SVG Fan-out Connectors from Hub to Category Clusters */}
              <svg
                className="h-8 w-full max-w-5xl text-border"
                viewBox="0 0 1000 40"
                preserveAspectRatio="none"
                aria-hidden
              >
                {clusters.map((cluster, idx) => {
                  const targetX =
                    clusters.length === 1
                      ? 500
                      : 80 + (idx / Math.max(1, clusters.length - 1)) * 840;
                  return (
                    <path
                      key={cluster.id}
                      d={`M500,0 C500,22 ${targetX.toFixed(1)},18 ${targetX.toFixed(1)},40`}
                      fill="none"
                      stroke={cluster.accent}
                      strokeOpacity={0.45}
                      strokeWidth={2}
                      vectorEffect="non-scaling-stroke"
                    />
                  );
                })}
              </svg>
            </div>

            {/* Category Cluster Nodes Grid */}
            <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {clusters.map((cluster) => {
                const clusterKey = `${pKey}:${axis}:${cluster.id}`;
                const isExpanded = expandedClusters.has(clusterKey);
                const doneCount = cluster.items.filter(
                  (i) => i.task.status === "done" && !busyTasks.includes(i.task),
                ).length;
                const runningCount = cluster.items.filter(
                  (i) => busyTasks.includes(i.task) || i.task.status === "in-progress",
                ).length;
                const autoQueuedCount = cluster.items.filter((i) => scheduled(i.task, now)).length;
                const decisionCount = cluster.items.reduce(
                  (sum, i) => sum + openDecisions(i.task).length,
                  0,
                );
                const pct =
                  cluster.items.length > 0
                    ? Math.round((doneCount / cluster.items.length) * 100)
                    : 0;

                const queueableInCluster = cluster.items
                  .map((i) => i.task)
                  .filter(
                    (t) =>
                      t.status === "todo" &&
                      !busyTasks.includes(t) &&
                      !scheduled(t, now) &&
                      !autoStartIssue(t) &&
                      (!paceOnly || isModelAbovePaceTarget(t.model, paceDeltaMap, hasLivePace)),
                  );

                // Model quota summary dots
                const byModel = new Map<RoadmapModelKey, number>();
                for (const item of cluster.items) {
                  if (item.task.status !== "done") {
                    byModel.set(item.task.model, (byModel.get(item.task.model) ?? 0) + 1);
                  }
                }

                return (
                  <div
                    key={cluster.id}
                    className={cn(
                      "flex flex-col overflow-hidden rounded-xl border bg-card/45 transition-all",
                      isExpanded ? "border-foreground/25 shadow-sm" : "border-border",
                    )}
                    style={{ borderTopWidth: "3px", borderTopColor: cluster.accent }}
                  >
                    {/* Cluster Header Node */}
                    <div className="space-y-2 p-3">
                      <div className="flex items-start justify-between gap-2">
                        <button
                          type="button"
                          onClick={() => toggleCluster(clusterKey)}
                          className="flex min-w-0 flex-1 items-start gap-1.5 text-left"
                        >
                          {isExpanded ? (
                            <ChevronDownIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                          ) : (
                            <ChevronRightIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                          )}
                          <div className="min-w-0">
                            <div className="truncate text-xs font-semibold capitalize text-foreground">
                              {cluster.label}
                            </div>
                            {cluster.subtitle ? (
                              <div className="truncate text-4xs text-muted-foreground">
                                {cluster.subtitle}
                              </div>
                            ) : null}
                          </div>
                        </button>
                        <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-4xs font-medium text-foreground tabular-nums">
                          {doneCount}/{cluster.items.length}
                        </span>
                      </div>

                      {/* Progress bar */}
                      <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                        <div
                          className="h-full rounded-full transition-all"
                          style={{ width: `${pct}%`, backgroundColor: cluster.accent }}
                        />
                      </div>

                      {/* Micro-stats & model breakdown */}
                      <div className="flex flex-wrap items-center justify-between gap-1.5 text-4xs text-muted-foreground tabular-nums">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {runningCount > 0 ? (
                            <span className="rounded bg-sky-500/15 px-1.5 py-0.5 text-sky-600 dark:text-sky-400">
                              <T>
                                <Var>{runningCount}</Var> active
                              </T>
                            </span>
                          ) : null}
                          {autoQueuedCount > 0 ? (
                            <span className="rounded bg-primary/15 px-1.5 py-0.5 text-primary">
                              <T>
                                <Var>{autoQueuedCount}</Var> queued
                              </T>
                            </span>
                          ) : null}
                          {decisionCount > 0 ? (
                            <span className="inline-flex items-center gap-0.5 rounded bg-amber-500/15 px-1.5 py-0.5 text-amber-600 dark:text-amber-400">
                              <CompassIcon className="size-2.5" />
                              {decisionCount}
                            </span>
                          ) : null}
                        </div>

                        <div className="flex items-center gap-1.5">
                          {[...byModel.entries()].map(([modelKey, count]) => (
                            <span
                              key={modelKey}
                              className="inline-flex items-center gap-0.5"
                              title={m(ROADMAP_MODELS[modelKey].label)}
                            >
                              <ProviderInstanceIcon
                                driverKind={ROADMAP_MODELS[modelKey].driverKind}
                                displayName={m(ROADMAP_MODELS[modelKey].shortLabel)}
                                iconClassName="size-2.5"
                              />
                              <span>{count}</span>
                            </span>
                          ))}
                        </div>
                      </div>

                      {/* Cluster quick actions */}
                      <div className="flex flex-wrap items-center gap-1 pt-0.5">
                        {queueableInCluster.length > 0 ? (
                          <Button
                            type="button"
                            size="xs"
                            variant="outline"
                            disabled={saving}
                            onClick={() => onQuickQueueCluster(project, queueableInCluster)}
                          >
                            <ZapIcon className="size-3" />
                            <T>
                              Queue <Var>{queueableInCluster.length}</Var>
                            </T>
                          </Button>
                        ) : null}
                        {axis === "category" ? (
                          <>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => onFilterCategory(cluster.id)}
                              title={gt`View this category in List view`}
                            >
                              <FilterIcon className="size-3" />
                              <T>List</T>
                            </Button>
                            <Button
                              type="button"
                              size="xs"
                              variant="ghost"
                              onClick={() => onAskPmToSplitCategory(project, cluster.id)}
                              title={gt`Ask PM to expand or reorganize this category`}
                            >
                              <BotIcon className="size-3" />
                              <T>Split</T>
                            </Button>
                          </>
                        ) : null}
                      </div>
                    </div>

                    {/* Expanded Child Task Nodes with visual branch stem */}
                    {isExpanded ? (
                      <div className="space-y-1 border-t border-border/70 bg-background/45 p-2">
                        {cluster.items.map(({ task }) => {
                          const isAuto = scheduled(task, now);
                          const isLive = busyTasks.includes(task);
                          const decisions = openDecisions(task).length;
                          const phase = phaseOf(task);
                          const canQueue =
                            task.status === "todo" &&
                            !isLive &&
                            !isAuto &&
                            !autoStartIssue(task) &&
                            (!paceOnly ||
                              isModelAbovePaceTarget(task.model, paceDeltaMap, hasLivePace));

                          return (
                            <div
                              key={task.id}
                              className={cn(
                                "group flex items-center gap-1.5 rounded-lg border border-border/60 bg-background/80 px-2 py-1.5 text-3xs transition-colors hover:border-foreground/25",
                                isAuto && "border-primary/45",
                                task.status === "done" && !isLive && "opacity-55",
                              )}
                            >
                              <span
                                aria-hidden
                                className="h-4 w-0.5 shrink-0 rounded-full"
                                style={{ backgroundColor: cluster.accent }}
                              />
                              <button
                                type="button"
                                onClick={() => onSelectTask(project, task)}
                                className="min-w-0 flex-1 text-left"
                                title={task.title}
                              >
                                <div className="flex items-center gap-1.5">
                                  <span className="shrink-0 font-mono text-4xs text-muted-foreground">
                                    {task.id}
                                  </span>
                                  <span className="truncate font-medium text-foreground">
                                    {task.title}
                                  </span>
                                </div>
                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-4xs text-muted-foreground tabular-nums">
                                  <span>{formatPriority(task.priority)}</span>
                                  <span>·</span>
                                  <span>{m(ROADMAP_MODELS[task.model].shortLabel)}</span>
                                  <span>·</span>
                                  <span>~{task.estimatedQuotaPercent}%</span>
                                  {task.dependsOn && task.dependsOn.length > 0 ? (
                                    <span className="inline-flex items-center gap-0.5 text-muted-foreground">
                                      <GitBranchIcon className="size-2.5" />
                                      {task.dependsOn.join(",")}
                                    </span>
                                  ) : null}
                                  {decisions > 0 ? (
                                    <span className="text-amber-600 dark:text-amber-400">
                                      <T>
                                        <Var>{decisions}</Var> decision
                                      </T>
                                    </span>
                                  ) : null}
                                  {isAuto ? (
                                    <span className="font-medium text-primary">
                                      <T>Auto-queued</T>
                                    </span>
                                  ) : phase !== "queued" && phase !== "backlog" ? (
                                    <span>{phase}</span>
                                  ) : null}
                                </div>
                              </button>

                              {canQueue ? (
                                <Button
                                  type="button"
                                  size="icon-xs"
                                  variant="ghost"
                                  disabled={saving}
                                  title={gt`Auto-queue ${{ id: task.id }}`}
                                  aria-label={gt`Auto-queue ${{ title: task.title }}`}
                                  onClick={() => onQuickQueueTask(project, task)}
                                  className="shrink-0 opacity-70 group-hover:opacity-100"
                                >
                                  <ZapIcon className="size-3" />
                                </Button>
                              ) : null}
                            </div>
                          );
                        })}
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
  );
}
