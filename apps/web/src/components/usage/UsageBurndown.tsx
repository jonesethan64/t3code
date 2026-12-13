import type { EnvironmentId, ServerProvider, UsageProviderKind } from "@t3tools/contracts";
import { useAtomValue } from "@effect/atom-react";
import type { DailyTotals } from "@t3tools/shared/usageMerge";
import { msg, T, useGT, useMessages, Var } from "gt-react";
import { ArrowDownRightIcon, ArrowUpRightIcon, MinusIcon, RotateCcwIcon } from "lucide-react";
import { useLayoutEffect, useRef, useState } from "react";

import { observeResize } from "../../lib/observeResize";
import { cn } from "../../lib/utils";
import { environmentPresentations } from "../../state/presentation";
import { ProviderInstanceIcon } from "../chat/ProviderInstanceIcon";
import { Button } from "../ui/button";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  BURNDOWN_BIAS_ORDER,
  BURNDOWN_BIAS_PRESETS,
  buildBurndownSeries,
  interpolateBurndownValue,
  rankSeriesForNextTask,
  readBurndownBiasOverrides,
  saveBurndownBiasOverrides,
  type BurndownBiasGuidance,
  type BurndownBiasMap,
  type BurndownBiasPreset,
  type BurndownPoint,
  type BurndownSeries,
} from "./usageBurndown.logic";
import { PROVIDER_PRESENTATION } from "./usageProviders";

const VIEW_WIDTH = 960;
const VIEW_HEIGHT = 260;
const PLOT_TOP = 10;
const Y_TICKS = [0, 25, 50, 75, 100] as const;
const DAY_INDICES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

const GUIDANCE_META: Record<
  BurndownBiasGuidance,
  {
    readonly label: string;
    readonly className: string;
    readonly Icon: typeof ArrowUpRightIcon;
  }
> = {
  prioritize: {
    label: msg("Use first"),
    className: "text-foreground",
    Icon: ArrowUpRightIcon,
  },
  conserve: {
    label: msg("Ease off"),
    className: "text-muted-foreground",
    Icon: ArrowDownRightIcon,
  },
  "on-target": {
    label: msg("On target"),
    className: "text-muted-foreground",
    Icon: MinusIcon,
  },
};

function fractionToX(fraction: number): number {
  return Math.max(0, Math.min(1, fraction)) * VIEW_WIDTH;
}

function percentToY(percent: number): number {
  const clamped = Math.max(0, Math.min(100, percent));
  return VIEW_HEIGHT - (clamped / 100) * (VIEW_HEIGHT - PLOT_TOP);
}

function polylinePath(points: readonly BurndownPoint[]): string {
  const first = points[0];
  if (first === undefined) return "";
  let path = `M${fractionToX(first.fraction).toFixed(2)},${percentToY(first.remaining).toFixed(2)}`;
  for (let index = 1; index < points.length; index += 1) {
    const point = points[index];
    if (point === undefined) continue;
    path += ` L${fractionToX(point.fraction).toFixed(2)},${percentToY(point.remaining).toFixed(2)}`;
  }
  return path;
}

function formatResetCountdown(resetAt: number | null, now: number): string {
  if (resetAt === null) return "-";
  const diffMs = Math.max(0, resetAt - now);
  const totalHours = Math.round(diffMs / (60 * 60 * 1000));
  if (totalHours < 24) return `${totalHours}h`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
}

function BurndownTooltip({
  tooltipRef,
  fraction,
  series,
}: {
  readonly tooltipRef: React.Ref<HTMLDivElement>;
  readonly fraction: number;
  readonly series: readonly BurndownSeries[];
}) {
  const gt = useGT();
  const dayNumber = fraction * 7;
  const dayLabel = dayNumber >= 6.95 ? gt`Reset (Day 7)` : gt`Day ${{ day: dayNumber.toFixed(1) }}`;
  const weekPercent = Math.round(fraction * 100);
  return (
    <div
      ref={tooltipRef}
      className="surface-glass pointer-events-none absolute z-10 min-w-52 max-w-full rounded-xl border border-border/50 px-2.5 py-2 text-xs shadow-lg"
      style={{
        left: "var(--usage-tooltip-left, 0px)",
        top: "var(--usage-tooltip-top, 0px)",
      }}
    >
      <div className="mb-1.5 flex items-center justify-between gap-3 text-muted-foreground">
        <span>{dayLabel}</span>
        <span className="tabular-nums">
          <T>
            <Var>{weekPercent}</Var>% of week
          </T>
        </span>
      </div>
      <div className="space-y-1">
        {series.map((item) => {
          const isPredicted = fraction > item.elapsedFraction + 0.005;
          const remaining = isPredicted
            ? interpolateBurndownValue(item.predictedPoints, fraction)
            : interpolateBurndownValue(item.actualPoints, fraction);
          const target = interpolateBurndownValue(item.targetPoints, fraction);
          const delta =
            remaining !== null && target !== null ? Math.round(remaining - target) : null;
          const deltaSigned = delta === null ? null : delta >= 0 ? `+${delta}` : `${delta}`;
          return (
            <div key={item.id} className="flex items-center justify-between gap-3">
              <span className="flex min-w-0 items-center gap-1.5 text-muted-foreground">
                <span
                  aria-hidden
                  className="size-2 shrink-0 rounded-full"
                  style={{ backgroundColor: item.color }}
                />
                <span className="truncate text-foreground">{item.label}</span>
              </span>
              <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
                <span className="text-foreground">
                  {remaining === null ? "-" : `${Math.round(remaining)}%`}
                </span>
                <span className="text-3xs text-muted-foreground">
                  {isPredicted ? gt`pred` : gt`act`}
                </span>
                {deltaSigned !== null ? (
                  <span className="text-3xs text-muted-foreground">
                    <T>
                      (<Var>{deltaSigned}</Var>% vs bias)
                    </T>
                  </span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function BurndownChartPlot({
  series,
  showTargets,
}: {
  readonly series: readonly BurndownSeries[];
  readonly showTargets: boolean;
}) {
  const gt = useGT();
  const [hoverFraction, setHoverFraction] = useState<number | null>(null);
  const plotRef = useRef<HTMLDivElement | null>(null);
  const tooltipRef = useRef<HTMLDivElement | null>(null);
  const hoverPositionRef = useRef<{ x: number; y: number } | null>(null);

  const positionTooltip = () => {
    const plot = plotRef.current;
    const tooltip = tooltipRef.current;
    const hoverPosition = hoverPositionRef.current;
    if (plot === null || tooltip === null || hoverPosition === null) return;

    const gap = 12;
    const tooltipWidth = tooltip.offsetWidth;
    const tooltipHeight = tooltip.offsetHeight;
    const plotWidth = plot.clientWidth;
    const plotHeight = plot.clientHeight;
    const preferredLeft =
      hoverPosition.x + gap + tooltipWidth <= plotWidth
        ? hoverPosition.x + gap
        : hoverPosition.x - gap - tooltipWidth;
    const preferredTop =
      hoverPosition.y + gap + tooltipHeight <= plotHeight
        ? hoverPosition.y + gap
        : hoverPosition.y - gap - tooltipHeight;
    const left = Math.min(Math.max(0, preferredLeft), Math.max(0, plotWidth - tooltipWidth));
    const top = Math.min(Math.max(0, preferredTop), Math.max(0, plotHeight - tooltipHeight));
    plot.style.setProperty("--usage-tooltip-left", `${left}px`);
    plot.style.setProperty("--usage-tooltip-top", `${top}px`);
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- positions hover tooltip via plot CSS variables before paint and on ResizeObserver
  useLayoutEffect(() => {
    if (hoverFraction === null) return;
    positionTooltip();

    const plot = plotRef.current;
    const tooltip = tooltipRef.current;
    if (plot === null || tooltip === null) return;

    return observeResize([plot, tooltip], positionTooltip);
  }, [hoverFraction, positionTooltip]);

  const handleMove = (event: React.MouseEvent<HTMLDivElement>) => {
    const plot = plotRef.current;
    if (plot === null || series.length === 0) return;
    const bounds = plot.getBoundingClientRect();
    if (bounds.width === 0) return;
    const localX = Math.min(bounds.width, Math.max(0, event.clientX - bounds.left));
    const localY = Math.min(bounds.height, Math.max(0, event.clientY - bounds.top));
    hoverPositionRef.current = { x: localX, y: localY };
    positionTooltip();
    setHoverFraction(localX / bounds.width);
  };

  return (
    <div className="flex flex-col gap-1">
      <div className="flex gap-2">
        <div aria-hidden className="relative h-60 w-10 shrink-0">
          {Y_TICKS.map((tick) => (
            <span
              key={tick}
              className="absolute right-0 -translate-y-1/2 text-3xs text-muted-foreground tabular-nums"
              style={{ top: `${(percentToY(tick) / VIEW_HEIGHT) * 100}%` }}
            >
              {tick}%
            </span>
          ))}
        </div>

        <div
          ref={plotRef}
          className="relative h-60 flex-1"
          onMouseMove={handleMove}
          onMouseLeave={() => {
            hoverPositionRef.current = null;
            setHoverFraction(null);
          }}
        >
          <svg
            className="h-full w-full"
            viewBox={`0 0 ${VIEW_WIDTH} ${VIEW_HEIGHT}`}
            preserveAspectRatio="none"
            aria-hidden
          >
            {Y_TICKS.map((tick) => {
              const y = percentToY(tick);
              return (
                <line
                  key={tick}
                  x1={0}
                  x2={VIEW_WIDTH}
                  y1={y}
                  y2={y}
                  stroke="currentColor"
                  strokeWidth={1}
                  className="text-border"
                  vectorEffect="non-scaling-stroke"
                />
              );
            })}

            {showTargets
              ? series.map((item) => (
                  <path
                    key={`${item.id}:target`}
                    d={polylinePath(item.targetPoints)}
                    fill="none"
                    stroke={item.color}
                    strokeOpacity={0.35}
                    strokeWidth={1.5}
                    strokeDasharray="2 5"
                    vectorEffect="non-scaling-stroke"
                  />
                ))
              : null}

            {series.map((item) => (
              <path
                key={`${item.id}:predicted`}
                d={polylinePath(item.predictedPoints)}
                fill="none"
                stroke={item.color}
                strokeOpacity={0.75}
                strokeWidth={2}
                strokeDasharray="6 4"
                vectorEffect="non-scaling-stroke"
              />
            ))}

            {series.map((item) => (
              <path
                key={`${item.id}:actual`}
                d={polylinePath(item.actualPoints)}
                fill="none"
                stroke={item.color}
                strokeWidth={2.25}
                vectorEffect="non-scaling-stroke"
              />
            ))}

            {hoverFraction === null ? null : (
              <line
                x1={fractionToX(hoverFraction)}
                x2={fractionToX(hoverFraction)}
                y1={PLOT_TOP}
                y2={VIEW_HEIGHT}
                stroke="currentColor"
                strokeWidth={1}
                className="text-muted-foreground"
                vectorEffect="non-scaling-stroke"
              />
            )}
          </svg>

          {series.map((item) => (
            <span
              key={`${item.id}:now-dot`}
              aria-hidden
              className="pointer-events-none absolute size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full ring-2 ring-background"
              style={{
                left: `${item.elapsedFraction * 100}%`,
                top: `${(percentToY(item.remainingPercent) / VIEW_HEIGHT) * 100}%`,
                backgroundColor: item.color,
              }}
            />
          ))}

          {hoverFraction === null ? null : (
            <BurndownTooltip tooltipRef={tooltipRef} fraction={hoverFraction} series={series} />
          )}
        </div>
      </div>

      <div
        aria-hidden
        className="flex justify-between pl-12 text-3xs text-muted-foreground uppercase tabular-nums"
      >
        {DAY_INDICES.map((day) => (
          <span key={day}>{day === 7 ? gt`Reset` : gt`Day ${{ day }}`}</span>
        ))}
      </div>

      <div className="sr-only">
        <table>
          <caption>{gt`Weekly usage burndown and predicted pace by provider`}</caption>
          <thead>
            <tr>
              <th scope="col">{gt`Provider`}</th>
              <th scope="col">{gt`Remaining`}</th>
              <th scope="col">{gt`Target now`}</th>
              <th scope="col">{gt`Pace per day`}</th>
              <th scope="col">{gt`Projected at reset`}</th>
            </tr>
          </thead>
          <tbody>
            {series.map((item) => (
              <tr key={item.id}>
                <th scope="row">{item.label}</th>
                <td>{Math.round(item.remainingPercent)}%</td>
                <td>{Math.round(item.targetRemainingNow)}%</td>
                <td>{item.burnPerDay.toFixed(1)}%/d</td>
                <td>{Math.round(item.projectedRemainingAtReset)}%</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

export function UsageBurndownSection({
  selectedEnvironmentIds,
  hiddenProviders,
  now,
  daily,
}: {
  readonly selectedEnvironmentIds: ReadonlySet<EnvironmentId> | null;
  readonly hiddenProviders: ReadonlySet<UsageProviderKind>;
  readonly now: number;
  readonly daily: readonly DailyTotals[];
}) {
  const gt = useGT();
  const m = useMessages();
  const presentations = useAtomValue(environmentPresentations.presentationsWithProvidersAtom);
  const [biasOverrides, setBiasOverrides] = useState<BurndownBiasMap>(readBurndownBiasOverrides);
  const [showTargets, setShowTargets] = useState(true);

  const hiddenDrivers = new Set<ServerProvider["driver"]>(
    [...hiddenProviders].map((provider) => PROVIDER_PRESENTATION[provider].driverKind),
  );
  const isVisible = (driver: ServerProvider["driver"]) => !hiddenDrivers.has(driver);

  const selected = new Map(
    [...presentations].flatMap(([id, presentation]) => {
      if (selectedEnvironmentIds !== null && !selectedEnvironmentIds.has(id)) return [];
      const config = presentation.serverConfig;
      if (hiddenDrivers.size === 0 || config === null) return [[id, presentation] as const];
      return [
        [
          id,
          {
            ...presentation,
            serverConfig: {
              ...config,
              providers: config.providers.filter((provider) => isVisible(provider.driver)),
              usageLimitSources: config.usageLimitSources?.flatMap((source) => {
                const accounts = source.accounts.filter((account) => isVisible(account.driver));
                return accounts.length === 0 && source.accounts.length > 0
                  ? []
                  : [{ ...source, accounts }];
              }),
            },
          },
        ] as const,
      ];
    }),
  );

  const series = buildBurndownSeries(selected, now, daily, biasOverrides);
  const ranked = rankSeriesForNextTask(series);
  const hasCustomOverrides = Object.keys(biasOverrides).length > 0;

  const setSeriesBias = (seriesId: string, preset: BurndownBiasPreset) => {
    const next: BurndownBiasMap = { ...biasOverrides, [seriesId]: preset };
    setBiasOverrides(next);
    saveBurndownBiasOverrides(next);
  };

  const resetBiases = () => {
    setBiasOverrides({});
    saveBurndownBiasOverrides({});
  };

  if (series.length === 0) {
    return (
      <div className="space-y-2 py-12 text-center text-sm text-muted-foreground">
        <p>
          <T>No weekly usage limit windows are available for the selected providers.</T>
        </p>
        <p className="text-xs">
          <T>
            Connect Codex, Claude Code, or Antigravity with weekly limits enabled to view predicted
            burndown and pacing bias.
          </T>
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <section className="space-y-2.5">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-medium text-foreground">
              <T>Recommended Model Order</T>
            </h2>
            <p className="text-xs text-muted-foreground">
              <T>
                Ranked by remaining headroom above each model&apos;s weekly pacing bias (Astra
                front-loaded, Gemini balanced, Claude even spread).
              </T>
            </p>
          </div>
          {hasCustomOverrides ? (
            <Button size="xs" variant="ghost" onClick={resetBiases}>
              <RotateCcwIcon className="size-3" />
              <T>Reset bias defaults</T>
            </Button>
          ) : null}
        </div>

        <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
          {ranked.map((item, rankIndex) => {
            const meta = GUIDANCE_META[item.guidance];
            const StatusIcon = meta.Icon;
            const deltaRounded = Math.round(item.biasDelta);
            const deltaText = deltaRounded >= 0 ? `+${deltaRounded}%` : `${deltaRounded}%`;
            return (
              <div
                key={item.id}
                className={cn(
                  "flex flex-col gap-2 rounded-xl border border-border bg-card/50 p-3",
                  rankIndex === 0 && item.remainingPercent > 0 && "border-foreground/25",
                )}
              >
                <div className="flex items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-2">
                    <span className="text-3xs font-medium text-muted-foreground tabular-nums">
                      #{rankIndex + 1}
                    </span>
                    <ProviderInstanceIcon
                      driverKind={item.driver}
                      displayName={item.label}
                      iconClassName="size-3.5"
                    />
                    <span className="truncate text-xs font-medium text-foreground">
                      {item.label}
                    </span>
                  </div>
                  <span
                    className={cn(
                      "inline-flex shrink-0 items-center gap-1 text-3xs font-medium",
                      meta.className,
                    )}
                  >
                    <StatusIcon className="size-3" />
                    {m(meta.label)}
                  </span>
                </div>

                <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                  <div
                    className="h-full rounded-full"
                    style={{
                      width: `${Math.max(0, Math.min(100, item.remainingPercent))}%`,
                      backgroundColor: item.color,
                    }}
                  />
                </div>

                <div className="flex items-center justify-between gap-2 text-3xs text-muted-foreground tabular-nums">
                  <span>
                    <T>
                      <strong className="font-medium text-foreground">
                        <Var>{Math.round(item.remainingPercent)}</Var>%
                      </strong>{" "}
                      left · target <Var>{Math.round(item.targetRemainingNow)}</Var>% (
                      <Var>{deltaText}</Var>)
                    </T>
                  </span>
                  <span>{m(BURNDOWN_BIAS_PRESETS[item.biasPreset].shortLabel)}</span>
                </div>
              </div>
            );
          })}
        </div>
      </section>

      <section className="space-y-3 rounded-xl border border-border bg-card/30 p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="space-y-0.5">
            <h2 className="text-sm font-medium text-foreground">
              <T>Weekly Burndown &amp; Predicted Pace</T>
            </h2>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-3xs text-muted-foreground">
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0.5 w-3.5 bg-foreground" />
                <T>Actual</T>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="inline-block h-0 w-3.5 border-t-2 border-dashed border-foreground/75" />
                <T>Predicted pace</T>
              </span>
              {showTargets ? (
                <span className="inline-flex items-center gap-1.5">
                  <span className="inline-block h-0 w-3.5 border-t-2 border-dotted border-foreground/50" />
                  <T>Biased target</T>
                </span>
              ) : null}
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-3">
            <div className="flex flex-wrap items-center gap-3 text-xs">
              {series.map((item) => (
                <span
                  key={item.id}
                  className="inline-flex items-center gap-1.5 text-muted-foreground"
                >
                  <span
                    aria-hidden
                    className="size-2 rounded-full"
                    style={{ backgroundColor: item.color }}
                  />
                  <span>{item.label}</span>
                </span>
              ))}
            </div>
            <Button
              size="xs"
              variant={showTargets ? "secondary" : "ghost"}
              onClick={() => setShowTargets((prev) => !prev)}
            >
              {showTargets ? gt`Hide targets` : gt`Show targets`}
            </Button>
          </div>
        </div>

        <BurndownChartPlot series={series} showTargets={showTargets} />
      </section>

      <section className="space-y-2.5">
        <h2 className="text-sm font-medium text-foreground">
          <T>Weekly Pace &amp; Pacing Bias</T>
        </h2>
        <div className="overflow-x-auto rounded-xl border border-border">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="border-b border-border text-left text-3xs text-muted-foreground uppercase">
                <th className="px-3 py-2 font-medium">
                  <T>Model / Provider</T>
                </th>
                <th className="px-3 py-2 font-medium">
                  <T>Remaining</T>
                </th>
                <th className="px-3 py-2 font-medium">
                  <T>Weekly Pace</T>
                </th>
                <th className="px-3 py-2 font-medium">
                  <T>Predicted at Reset</T>
                </th>
                <th className="px-3 py-2 font-medium">
                  <T>Resets In</T>
                </th>
                <th className="px-3 py-2 font-medium">
                  <T>Pacing Bias</T>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {series.map((item) => {
                const projectionLabel =
                  item.projectedZeroFraction !== null && item.daysUntilZero !== null
                    ? item.daysUntilZero <= 0
                      ? gt`Exhausted`
                      : gt`0% in ${{ days: item.daysUntilZero.toFixed(1) }}d`
                    : gt`${{ remaining: Math.round(item.projectedRemainingAtReset) }}% left`;
                return (
                  <tr key={item.id} className="hover:bg-muted/30">
                    <td className="px-3 py-2.5">
                      <div className="flex items-center gap-2">
                        <span
                          aria-hidden
                          className="size-2 shrink-0 rounded-full"
                          style={{ backgroundColor: item.color }}
                        />
                        <ProviderInstanceIcon
                          driverKind={item.driver}
                          displayName={item.label}
                          iconClassName="size-3.5"
                        />
                        <span className="font-medium text-foreground">{item.label}</span>
                      </div>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-foreground">
                      {Math.round(item.remainingPercent)}%
                      <span className="ms-1.5 text-3xs text-muted-foreground">
                        <T>
                          (target <Var>{Math.round(item.targetRemainingNow)}</Var>%)
                        </T>
                      </span>
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                      <T>
                        <Var>{item.burnPerDay.toFixed(1)}</Var>% / day
                      </T>
                    </td>
                    <td
                      className={cn(
                        "px-3 py-2.5 tabular-nums",
                        item.projectedZeroFraction !== null
                          ? "font-medium text-foreground"
                          : "text-muted-foreground",
                      )}
                    >
                      {projectionLabel}
                    </td>
                    <td className="px-3 py-2.5 tabular-nums text-muted-foreground">
                      {formatResetCountdown(item.nextResetAt, now)}
                    </td>
                    <td className="px-3 py-2.5">
                      <ToggleGroup
                        aria-label={gt`Pacing bias for ${{ label: item.label }}`}
                        variant="segmented"
                        value={[item.biasPreset]}
                        onValueChange={(next) => {
                          const value = next[0] as BurndownBiasPreset | undefined;
                          if (value && BURNDOWN_BIAS_ORDER.includes(value)) {
                            setSeriesBias(item.id, value);
                          }
                        }}
                      >
                        {BURNDOWN_BIAS_ORDER.map((preset) => (
                          <Toggle
                            key={preset}
                            value={preset}
                            title={m(BURNDOWN_BIAS_PRESETS[preset].description)}
                          >
                            {m(BURNDOWN_BIAS_PRESETS[preset].shortLabel)}
                          </Toggle>
                        ))}
                      </ToggleGroup>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
