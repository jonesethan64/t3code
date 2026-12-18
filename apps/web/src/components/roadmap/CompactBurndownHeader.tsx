import { makeWindow } from "@t3tools/shared/usageFormat";
import { useAtomValue } from "@effect/atom-react";
import { T, useGT, useLocale, useMessages, Var } from "gt-react";
import { ChevronDownIcon, ChevronUpIcon, ExpandIcon, SparklesIcon, ZapIcon } from "lucide-react";
import { useState } from "react";

import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { useUsage } from "../../state/usage";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import {
  buildBurndownTimeline,
  interpolateCalendarValue,
  rankSeriesForNextTask,
  readBurndownProfilesState,
  type CalendarBurndownPoint,
} from "../usage/usageBurndown.logic";
import { readUsagePagePreferences } from "../usage/usagePagePreferences";
import {
  ROADMAP_MODELS,
  ROADMAP_MODEL_ORDER,
  isRoadmapModelKey,
  type RoadmapModelKey,
  type RoadmapQueuePreferences,
} from "./roadmapDashboard.logic";

const VIEW_W = 680;
const VIEW_H = 186;
const PAD_TOP = 14;
const PAD_BOT = 12;
const Y_TICKS = [0, 25, 50, 75, 100] as const;

function buildCalendarAxisTicks(startAt: number, endAt: number): readonly number[] {
  const ticks: number[] = [];
  const cursor = new Date(startAt);
  cursor.setHours(0, 0, 0, 0);
  if (cursor.getTime() < startAt) cursor.setDate(cursor.getDate() + 1);
  while (cursor.getTime() <= endAt) {
    ticks.push(cursor.getTime());
    cursor.setDate(cursor.getDate() + 1);
  }
  return ticks;
}

function toX(ts: number, startAt: number, endAt: number): number {
  const span = Math.max(1, endAt - startAt);
  return Math.max(0, Math.min(1, (ts - startAt) / span)) * VIEW_W;
}

function toY(pct: number): number {
  const clamped = Math.max(0, Math.min(100, pct));
  return VIEW_H - PAD_BOT - (clamped / 100) * (VIEW_H - PAD_TOP - PAD_BOT);
}

function smoothPath(
  points: readonly CalendarBurndownPoint[],
  startAt: number,
  endAt: number,
  smooth: boolean,
): string {
  const first = points[0];
  if (!first) return "";
  const coords = points.map((p) => ({
    x: toX(p.timestamp, startAt, endAt),
    y: toY(p.remaining),
  }));
  if (!smooth || coords.length <= 2) {
    return coords
      .map((pt, i) => `${i === 0 ? "M" : "L"}${pt.x.toFixed(1)},${pt.y.toFixed(1)}`)
      .join(" ");
  }

  const n = coords.length;
  const dx: number[] = [];
  const sec: number[] = [];
  for (let i = 0; i < n - 1; i += 1) {
    const h = coords[i + 1]!.x - coords[i]!.x;
    dx.push(h);
    sec.push(h > 1e-4 ? (coords[i + 1]!.y - coords[i]!.y) / h : 0);
  }
  const m: number[] = new Array(n).fill(0);
  m[0] = sec[0] ?? 0;
  m[n - 1] = sec[n - 2] ?? 0;
  for (let i = 1; i < n - 1; i += 1) {
    const prev = sec[i - 1]!;
    const next = sec[i]!;
    m[i] =
      prev === 0 || next === 0 || Math.sign(prev) !== Math.sign(next) ? 0 : (prev + next) * 0.5;
  }
  for (let i = 0; i < n - 1; i += 1) {
    const d = sec[i]!;
    if (d === 0) {
      m[i] = 0;
      m[i + 1] = 0;
      continue;
    }
    const a = m[i]! / d;
    const b = m[i + 1]! / d;
    const sq = a * a + b * b;
    if (sq > 9) {
      const tau = 3 / Math.sqrt(sq);
      m[i] = tau * a * d;
      m[i + 1] = tau * b * d;
    }
  }

  const tension = 0.72;
  let d = `M${coords[0]!.x.toFixed(1)},${coords[0]!.y.toFixed(1)}`;
  for (let i = 0; i < n - 1; i += 1) {
    const p0 = coords[i]!;
    const p1 = coords[i + 1]!;
    const h = dx[i]!;
    if (h <= 1e-4) {
      d += ` L${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
      continue;
    }
    const s0 = m[i]! * tension + sec[i]! * (1 - tension);
    const s1 = m[i + 1]! * tension + sec[i]! * (1 - tension);
    const c1x = p0.x + h / 3;
    const c1y = Math.max(PAD_TOP, Math.min(VIEW_H - PAD_BOT, p0.y + (s0 * h) / 3));
    const c2x = p1.x - h / 3;
    const c2y = Math.max(PAD_TOP, Math.min(VIEW_H - PAD_BOT, p1.y - (s1 * h) / 3));
    d += ` C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${p1.x.toFixed(1)},${p1.y.toFixed(1)}`;
  }
  return d;
}

function modelKeyForSeries(driver: string, delta: number): RoadmapModelKey {
  if (driver === "codex") return "astra";
  if (driver === "antigravity") return "gemini";
  return delta >= 15 ? "claude-fable" : "claude-opus";
}

export function CompactBurndownHeader({
  now,
  modelFilter,
  onToggleModelFilter,
  queuePrefs,
  onUpdateQueuePrefs,
  paceDeltaMap,
  hasLivePace,
  smartQueueCount,
  saving,
  onSmartAutoQueue,
  onOpenFullBurndown,
}: {
  readonly now: number;
  readonly modelFilter: RoadmapModelKey | "all";
  readonly onToggleModelFilter: (key: RoadmapModelKey) => void;
  readonly queuePrefs: RoadmapQueuePreferences;
  readonly onUpdateQueuePrefs: (
    updater: (prev: RoadmapQueuePreferences) => RoadmapQueuePreferences,
  ) => void;
  readonly paceDeltaMap: Readonly<Record<string, number>>;
  readonly hasLivePace: boolean;
  readonly smartQueueCount: number;
  readonly saving: boolean;
  readonly onSmartAutoQueue: (() => void) | null;
  readonly onOpenFullBurndown: () => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [period] = useState(() => makeWindow(30, undefined, "day"));
  const [hidden] = useState(() => new Set(readUsagePagePreferences().hiddenProviders));
  const usage = useUsage(period, null, hidden);
  const [collapsed, setCollapsed] = useState(false);
  const [hoverFrac, setHoverFrac] = useState<number | null>(null);

  const burndownState = readBurndownProfilesState();
  const activeProfile =
    burndownState.profiles.find((p) => p.id === burndownState.activeProfileId) ??
    burndownState.profiles[0]!;
  const daily = (usage.shown?.merged ?? usage.merged).daily;
  const timeline = buildBurndownTimeline(presentations, now, daily, activeProfile);
  const ranked = rankSeriesForNextTask(timeline.visibleSeries);

  if (ranked.length === 0) return null;

  const topPick = ranked[0]!;
  const topDelta = Math.round(topPick.biasDelta);
  const topModelKey = modelKeyForSeries(topPick.driver, topDelta);
  const { startAt, endAt } = timeline;
  const nowPct = Math.max(0, Math.min(100, ((now - startAt) / Math.max(1, endAt - startAt)) * 100));
  const nowX = toX(now, startAt, endAt);
  const hoverTs = hoverFrac !== null ? startAt + hoverFrac * Math.max(1, endAt - startAt) : null;
  const axisTicks = buildCalendarAxisTicks(startAt, endAt);
  const resetMarkers = ranked
    .map((s) => ({
      series: s,
      pct: Math.max(
        0,
        Math.min(100, ((s.cycleEndAt - startAt) / Math.max(1, endAt - startAt)) * 100),
      ),
      x: toX(s.cycleEndAt, startAt, endAt),
    }))
    .toSorted((a, b) => a.pct - b.pct);

  const formatShortDate = (ts: number) =>
    new Intl.DateTimeFormat(locale, { month: "short", day: "numeric" }).format(new Date(ts));

  if (collapsed) {
    return (
      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border bg-card/35 px-3 py-1.5 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <SparklesIcon className="size-3.5 text-emerald-500" />
            <T>
              Burn first: <Var>{topPick.shortLabel}</Var>
            </T>
            <span className="font-mono text-emerald-600 dark:text-emerald-400">
              {topDelta >= 0 ? `+${topDelta}%` : `${topDelta}%`}
            </span>
          </span>
          {ranked.slice(1).map((s) => {
            const d = Math.round(s.biasDelta);
            return (
              <span key={s.id} className="text-3xs text-muted-foreground tabular-nums">
                {s.shortLabel} {d >= 0 ? `+${d}%` : `${d}%`}
              </span>
            );
          })}
        </div>
        <div className="flex items-center gap-1.5">
          {onSmartAutoQueue ? (
            <Button
              size="xs"
              variant="default"
              disabled={saving || smartQueueCount === 0}
              onClick={onSmartAutoQueue}
            >
              <ZapIcon className="size-3" />
              <T>
                Smart queue (<Var>{smartQueueCount}</Var>)
              </T>
            </Button>
          ) : null}
          <Button size="xs" variant="ghost" onClick={() => setCollapsed(false)}>
            <ChevronDownIcon className="size-3.5" />
            <T>Show chart</T>
          </Button>
        </div>
      </div>
    );
  }

  return (
    <section className="grid gap-3 rounded-xl border border-border bg-card/35 p-3 xl:grid-cols-[minmax(0,1.45fr)_minmax(310px,1fr)]">
      {/* Left: Detailed Live Smoothed Burndown Graph with Reset Dates & Axes */}
      <div className="flex min-w-0 flex-col gap-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2.5 text-3xs">
            <span className="text-xs font-semibold text-foreground">
              <T>Live Burndown</T>
            </span>
            {ranked.map((s) => (
              <span key={s.id} className="inline-flex items-center gap-1 text-muted-foreground">
                <span
                  aria-hidden
                  className="size-2 rounded-full"
                  style={{ backgroundColor: s.color }}
                />
                <span className="font-medium text-foreground">{s.shortLabel}</span>
                <span className="text-4xs text-muted-foreground">
                  ({formatShortDate(s.cycleEndAt)})
                </span>
              </span>
            ))}
          </div>
          <div className="flex items-center gap-1">
            <Button
              size="xs"
              variant="ghost"
              onClick={onOpenFullBurndown}
              title={gt`Open full Burndown curve editor`}
            >
              <ExpandIcon className="size-3" />
              <T>Full chart</T>
            </Button>
            <Button
              size="icon-xs"
              variant="ghost"
              onClick={() => setCollapsed(true)}
              aria-label={gt`Collapse live burndown strip`}
            >
              <ChevronUpIcon className="size-3.5" />
            </Button>
          </div>
        </div>

        <div className="flex gap-1.5">
          {/* Y-axis percentage ticks */}
          <div aria-hidden className="relative h-44 w-7 shrink-0 sm:h-48">
            {Y_TICKS.map((tick) => (
              <span
                key={tick}
                className="absolute right-0 -translate-y-1/2 text-4xs text-muted-foreground tabular-nums"
                style={{ top: `${(toY(tick) / VIEW_H) * 100}%` }}
              >
                {tick}%
              </span>
            ))}
          </div>

          <div
            className="relative h-44 flex-1 rounded-lg border border-border/60 bg-background/60 sm:h-48"
            onMouseMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              if (rect.width > 0) {
                setHoverFrac(Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)));
              }
            }}
            onMouseLeave={() => setHoverFrac(null)}
          >
            <svg
              className="size-full"
              viewBox={`0 0 ${VIEW_W} ${VIEW_H}`}
              preserveAspectRatio="none"
              aria-hidden
            >
              {Y_TICKS.map((tick) => (
                <line
                  key={tick}
                  x1={0}
                  x2={VIEW_W}
                  y1={toY(tick)}
                  y2={toY(tick)}
                  stroke="currentColor"
                  strokeWidth={1}
                  className="text-border/60"
                  vectorEffect="non-scaling-stroke"
                />
              ))}

              {/* Per-model vertical reset date lines */}
              {resetMarkers.map(({ series: s, x }) => (
                <line
                  key={`${s.id}:reset-line`}
                  x1={x}
                  x2={x}
                  y1={PAD_TOP}
                  y2={VIEW_H - PAD_BOT}
                  stroke={s.color}
                  strokeOpacity={0.35}
                  strokeWidth={1}
                  strokeDasharray="3 3"
                  vectorEffect="non-scaling-stroke"
                />
              ))}

              <line
                x1={nowX}
                x2={nowX}
                y1={PAD_TOP}
                y2={VIEW_H - PAD_BOT}
                stroke="currentColor"
                strokeWidth={1.25}
                className="text-foreground/50"
                vectorEffect="non-scaling-stroke"
              />
              {ranked.map((s) => (
                <path
                  key={`${s.id}:target`}
                  d={smoothPath(s.targetPoints, startAt, endAt, true)}
                  fill="none"
                  stroke={s.color}
                  strokeOpacity={0.32}
                  strokeWidth={1.35}
                  strokeDasharray="2 4"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {ranked.map((s) => (
                <path
                  key={`${s.id}:pred`}
                  d={smoothPath(s.predictedPoints, startAt, endAt, false)}
                  fill="none"
                  stroke={s.color}
                  strokeOpacity={0.75}
                  strokeWidth={1.85}
                  strokeDasharray="5 3"
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {ranked.map((s) => (
                <path
                  key={`${s.id}:act`}
                  d={smoothPath(s.actualPoints, startAt, endAt, true)}
                  fill="none"
                  stroke={s.color}
                  strokeWidth={2.25}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              {hoverFrac !== null ? (
                <line
                  x1={hoverFrac * VIEW_W}
                  x2={hoverFrac * VIEW_W}
                  y1={PAD_TOP}
                  y2={VIEW_H - PAD_BOT}
                  stroke="currentColor"
                  strokeWidth={1}
                  className="text-muted-foreground"
                  vectorEffect="non-scaling-stroke"
                />
              ) : null}
            </svg>

            {/* Crisp Today dots */}
            {ranked.map((s) => (
              <span
                key={`${s.id}:dot`}
                aria-hidden
                className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-background"
                style={{
                  left: `${nowPct}%`,
                  top: `${(toY(s.remainingPercent) / VIEW_H) * 100}%`,
                  backgroundColor: s.color,
                }}
              />
            ))}

            {/* Per-model reset date badges along bottom edge (staggered if close) */}
            {resetMarkers.map(({ series: s, pct }, index) => {
              const prev = index > 0 ? resetMarkers[index - 1] : undefined;
              const stagger = prev !== undefined && Math.abs(pct - prev.pct) < 12;
              return (
                <span
                  key={`${s.id}:reset-badge`}
                  aria-hidden
                  className={cn(
                    "pointer-events-none absolute -translate-x-1/2 whitespace-nowrap rounded border border-border/70 bg-background/90 px-1.5 py-0.5 text-4xs leading-none tabular-nums",
                    stagger ? "bottom-5" : "bottom-1",
                  )}
                  style={{
                    left: `clamp(38px, ${pct}%, calc(100% - 38px))`,
                    color: s.color,
                  }}
                >
                  {s.shortLabel} · {formatShortDate(s.cycleEndAt)}
                </span>
              );
            })}

            {/* Hover readout or Today pill */}
            {hoverTs !== null ? (
              <div className="pointer-events-none absolute top-1.5 right-2 flex items-center gap-2 rounded-md border border-border/70 bg-background/95 px-2 py-0.5 text-4xs shadow-sm tabular-nums">
                <span className="font-medium text-muted-foreground">
                  {formatShortDate(hoverTs)}
                </span>
                {ranked.map((s) => {
                  const isFuture = hoverTs > now + 60_000;
                  const val = isFuture
                    ? interpolateCalendarValue(s.predictedPoints, hoverTs)
                    : interpolateCalendarValue(s.actualPoints, hoverTs);
                  if (val === null) return null;
                  return (
                    <span key={s.id} className="inline-flex items-center gap-1 font-medium">
                      <span
                        className="size-1.5 rounded-full"
                        style={{ backgroundColor: s.color }}
                      />
                      {s.shortLabel} {Math.round(val)}%
                    </span>
                  );
                })}
              </div>
            ) : (
              <span
                className="pointer-events-none absolute top-1 -translate-x-1/2 rounded bg-foreground/10 px-1.5 py-0.5 text-4xs font-medium text-foreground"
                style={{ left: `${nowPct}%` }}
              >
                <T>Today</T>
              </span>
            )}
          </div>
        </div>

        {/* Daily calendar X-axis labels */}
        <div
          aria-hidden
          className="relative ml-8.5 h-3.5 text-4xs text-muted-foreground uppercase tabular-nums"
        >
          {axisTicks
            .filter(
              (_, idx) => axisTicks.length <= 9 || idx % 2 === 0 || idx === axisTicks.length - 1,
            )
            .map((ts) => {
              const leftPct = Math.max(
                0,
                Math.min(100, ((ts - startAt) / Math.max(1, endAt - startAt)) * 100),
              );
              return (
                <span
                  key={ts}
                  className="absolute top-0 -translate-x-1/2 whitespace-nowrap"
                  style={{ left: `clamp(18px, ${leftPct}%, calc(100% - 18px))` }}
                >
                  {formatShortDate(ts)}
                </span>
              );
            })}
        </div>
      </div>

      {/* Right: Recommended Model Callout + Pace Pills + Burn-Down Gate */}
      <div className="flex flex-col justify-between gap-2">
        {/* #1 Recommended Model */}
        <button
          type="button"
          onClick={() => onToggleModelFilter(topModelKey)}
          className={cn(
            "flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left transition-colors hover:bg-card/80",
            topDelta > 0
              ? "border-emerald-500/35 bg-emerald-500/5"
              : "border-border bg-background/60",
            modelFilter === topModelKey && "ring-1 ring-foreground/40",
          )}
        >
          <div className="flex min-w-0 items-center gap-2">
            <ProviderInstanceIcon
              driverKind={topPick.driver}
              displayName={topPick.shortLabel}
              iconClassName="size-4"
            />
            <div className="min-w-0">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-foreground">
                <span>
                  <T>
                    Recommended: <Var>{topPick.shortLabel}</Var>
                  </T>
                </span>
                {topDelta > 0 ? (
                  <span className="rounded bg-emerald-500/15 px-1.5 py-0.5 text-4xs font-medium text-emerald-600 dark:text-emerald-400">
                    <T>Burn first</T>
                  </span>
                ) : null}
              </div>
              <div className="text-3xs text-muted-foreground tabular-nums">
                <T>
                  <Var>{Math.round(topPick.remainingPercent)}</Var>% left · Safe today{" "}
                  <Var>{Math.round(topPick.safeTodayPercent)}</Var>% · Resets{" "}
                  <Var>{formatShortDate(topPick.cycleEndAt)}</Var>
                </T>
              </div>
            </div>
          </div>
          <span
            className={cn(
              "shrink-0 font-mono text-sm font-bold tabular-nums",
              topDelta > 0 ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground",
            )}
          >
            {topDelta >= 0 ? `+${topDelta}%` : `${topDelta}%`}
          </span>
        </button>

        {/* Secondary Model Pace Pills */}
        {ranked.length > 1 ? (
          <div className="grid grid-cols-2 gap-1.5">
            {ranked.slice(1).map((s) => {
              const d = Math.round(s.biasDelta);
              const mk = modelKeyForSeries(s.driver, d);
              const above = d > 0;
              return (
                <button
                  key={s.id}
                  type="button"
                  onClick={() => onToggleModelFilter(mk)}
                  className={cn(
                    "flex items-center justify-between gap-1.5 rounded-md border px-2.5 py-1 text-left text-3xs transition-colors hover:bg-card/80",
                    above
                      ? "border-emerald-500/25 bg-background/60"
                      : "border-border bg-background/40",
                    modelFilter === mk && "ring-1 ring-foreground/40",
                  )}
                >
                  <span className="flex min-w-0 items-center gap-1.5">
                    <ProviderInstanceIcon
                      driverKind={s.driver}
                      displayName={s.shortLabel}
                      iconClassName="size-3"
                    />
                    <span className="truncate font-medium text-foreground">{s.shortLabel}</span>
                  </span>
                  <span
                    className={cn(
                      "shrink-0 font-mono font-semibold tabular-nums",
                      above ? "text-emerald-600 dark:text-emerald-400" : "text-muted-foreground",
                    )}
                  >
                    {d >= 0 ? `+${d}%` : `${d}%`}
                  </span>
                </button>
              );
            })}
          </div>
        ) : null}

        {/* Pace Gate + Burn Target + Smart Queue */}
        <div className="flex flex-wrap items-center justify-between gap-1.5 rounded-lg border border-border/70 bg-background/50 px-2.5 py-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex cursor-pointer items-center gap-1.5 text-3xs text-foreground">
              <input
                type="checkbox"
                checked={queuePrefs.paceOnly}
                onChange={(event) =>
                  onUpdateQueuePrefs((prev) => ({ ...prev, paceOnly: event.target.checked }))
                }
                className="size-3.5 accent-foreground"
              />
              <T>Above pace only</T>
            </label>
            <Select
              value={queuePrefs.preferredModel}
              onValueChange={(value) => {
                if (value === "auto" || isRoadmapModelKey(value)) {
                  onUpdateQueuePrefs((prev) => ({ ...prev, preferredModel: value }));
                }
              }}
            >
              <SelectTrigger
                aria-label={gt`Preferred burn-down model`}
                size="xs"
                variant="ghost"
                className="w-auto min-w-0"
              >
                <SelectValue>
                  {queuePrefs.preferredModel === "auto"
                    ? gt`Target: Auto`
                    : gt`Target: ${{ model: m(ROADMAP_MODELS[queuePrefs.preferredModel].shortLabel) }}`}
                </SelectValue>
              </SelectTrigger>
              <SelectPopup align="end" alignItemWithTrigger={false}>
                <SelectItem value="auto">{gt`Auto (Highest surplus)`}</SelectItem>
                {ROADMAP_MODEL_ORDER.map((k) => {
                  const d = Math.round(paceDeltaMap[k] ?? 0);
                  return (
                    <SelectItem key={k} value={k}>
                      {m(ROADMAP_MODELS[k].label)}
                      {hasLivePace ? ` (${d >= 0 ? "+" : ""}${d}%)` : ""}
                    </SelectItem>
                  );
                })}
              </SelectPopup>
            </Select>
          </div>

          {onSmartAutoQueue ? (
            <Button
              size="xs"
              variant="default"
              disabled={saving || smartQueueCount === 0}
              onClick={onSmartAutoQueue}
              title={gt`Auto-queue all eligible tasks matching your burn-down target & pace gate`}
            >
              <ZapIcon className="size-3" />
              <T>
                Smart queue (<Var>{smartQueueCount}</Var>)
              </T>
            </Button>
          ) : null}
        </div>
      </div>
    </section>
  );
}
