import type { ServerProvider, UsageProviderKind } from "@t3tools/contracts";
import { normalizeProviderAccentColor } from "@t3tools/client-runtime/state/provider-instance-display";
import {
  collectLimitAccounts,
  collectLimitPools,
  displayLimitWindows,
  elapsedShare,
  type LimitPool,
  type LimitPoolWindow,
  type LimitPresentations,
} from "@t3tools/shared/usageLimits";
import type { DailyTotals } from "@t3tools/shared/usageMerge";
import { msg } from "gt-react";

import { PROVIDER_ORDER, PROVIDER_PRESENTATION } from "./usageProviders";

export type BurndownBiasPreset = "front-loaded" | "balanced" | "steady";

export interface BurndownBiasPresetMeta {
  readonly id: BurndownBiasPreset;
  readonly exponent: number;
  readonly shortLabel: string;
  readonly description: string;
}

/** Target remaining % at week progress t in [0, 1] is 100 * (1 - t)^exponent. */
export const BURNDOWN_BIAS_PRESETS: Readonly<Record<BurndownBiasPreset, BurndownBiasPresetMeta>> = {
  "front-loaded": {
    id: "front-loaded",
    exponent: 2.4,
    shortLabel: msg("Front-load"),
    description: msg(
      "Burn fast early in the week so frequent resets do not clip the weekly timer.",
    ),
  },
  balanced: {
    id: "balanced",
    exponent: 1.25,
    shortLabel: msg("Balanced"),
    description: msg("Middle ground leaning toward an even weekly spread."),
  },
  steady: {
    id: "steady",
    exponent: 1.0,
    shortLabel: msg("Even spread"),
    description: msg("Spread evenly across all 7 days when resets do not interfere."),
  },
};

export const BURNDOWN_BIAS_ORDER: readonly BurndownBiasPreset[] = [
  "front-loaded",
  "balanced",
  "steady",
];

export type BurndownBiasMap = Readonly<Record<string, BurndownBiasPreset>>;

const BIAS_STORAGE_KEY = "t3code:usage-burndown-bias:v1";
const MINUTES_PER_DAY = 24 * 60;
const DAYS_PER_WEEK = 7;

export function defaultBiasPresetForSeries(
  driver: ServerProvider["driver"],
  windowId?: string,
  windowLabel?: string,
): BurndownBiasPreset {
  const hint = `${windowId ?? ""} ${windowLabel ?? ""}`.toLowerCase();
  if (driver === "codex" || hint.includes("astra") || hint.includes("gpt")) {
    return "front-loaded";
  }
  if (driver === "claudeAgent" || hint.includes("claude")) {
    return "steady";
  }
  if (driver === "antigravity" || hint.includes("gemini")) {
    return "balanced";
  }
  return "steady";
}

export function readBurndownBiasOverrides(): BurndownBiasMap {
  try {
    const raw = globalThis.localStorage?.getItem(BIAS_STORAGE_KEY);
    if (!raw) return {};
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null) return {};
    const result: Record<string, BurndownBiasPreset> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (value === "front-loaded" || value === "balanced" || value === "steady") {
        result[key] = value;
      }
    }
    return result;
  } catch {
    return {};
  }
}

export function saveBurndownBiasOverrides(overrides: BurndownBiasMap): void {
  try {
    globalThis.localStorage?.setItem(BIAS_STORAGE_KEY, JSON.stringify(overrides));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function targetRemainingPercent(fraction: number, exponent: number): number {
  const clamped = Math.max(0, Math.min(1, fraction));
  return Math.max(0, Math.min(100, 100 * (1 - clamped) ** exponent));
}

export interface BurndownPoint {
  readonly fraction: number;
  readonly remaining: number;
}

export type BurndownBiasGuidance = "prioritize" | "on-target" | "conserve";

export interface BurndownSeries {
  readonly id: string;
  readonly driver: ServerProvider["driver"];
  readonly usageProvider: UsageProviderKind | null;
  readonly label: string;
  readonly windowLabel: string;
  readonly color: string;
  readonly biasPreset: BurndownBiasPreset;
  readonly biasExponent: number;
  readonly remainingPercent: number;
  readonly usedPercent: number;
  readonly elapsedFraction: number;
  readonly windowDays: number;
  readonly burnPerDay: number;
  readonly targetRemainingNow: number;
  readonly biasDelta: number;
  readonly guidance: BurndownBiasGuidance;
  readonly projectedRemainingAtReset: number;
  readonly projectedZeroFraction: number | null;
  readonly daysUntilZero: number | null;
  readonly nextResetAt: number | null;
  readonly actualPoints: readonly BurndownPoint[];
  readonly predictedPoints: readonly BurndownPoint[];
  readonly targetPoints: readonly BurndownPoint[];
}

function usageProviderForDriver(driver: ServerProvider["driver"]): UsageProviderKind | null {
  return (
    PROVIDER_ORDER.find((provider) => PROVIDER_PRESENTATION[provider].driverKind === driver) ?? null
  );
}

function colorForPool(pool: LimitPool): string {
  const customAccent = pool.accounts
    .map((account) => normalizeProviderAccentColor(account.accentColor))
    .find((color): color is string => color !== undefined);
  if (customAccent) return customAccent;
  const usageProvider = usageProviderForDriver(pool.driver);
  return usageProvider ? PROVIDER_PRESENTATION[usageProvider].color : "var(--foreground)";
}

function labelForPool(pool: LimitPool, window: LimitPoolWindow, multiWeekly: boolean): string {
  const usageProvider = usageProviderForDriver(pool.driver);
  const base = usageProvider ? PROVIDER_PRESENTATION[usageProvider].label : String(pool.driver);
  if (!multiWeekly) return base;
  return `${base} · ${window.label}`;
}

function selectWeeklyWindows(pool: LimitPool): readonly LimitPoolWindow[] {
  const windows = displayLimitWindows(pool);
  const weekly = windows.filter((window) => window.kind === "weekly");
  if (weekly.length > 0) return weekly;
  const multiDay = windows.filter((window) =>
    window.members.some(
      (member) =>
        member.window.windowDurationMins !== undefined &&
        member.window.windowDurationMins >= MINUTES_PER_DAY,
    ),
  );
  return multiDay.slice(0, 1);
}

function resolveWindowProgress(
  window: LimitPoolWindow,
  now: number,
): {
  readonly elapsedFraction: number;
  readonly windowDays: number;
  readonly nextResetAt: number | null;
} {
  const durations = window.members
    .map((member) => member.window.windowDurationMins)
    .filter((mins): mins is number => mins !== undefined && mins > 0);
  const windowDays =
    durations.length > 0
      ? Math.max(1, Math.round((durations[0]! / MINUTES_PER_DAY) * 10) / 10)
      : DAYS_PER_WEEK;

  const shares = window.members
    .map((member) => elapsedShare(member.window, now))
    .filter((share): share is number => share !== null);

  let elapsedFraction: number;
  if (shares.length > 0) {
    elapsedFraction = shares.reduce((sum, value) => sum + value, 0) / shares.length;
  } else if (window.paceRemainingPercent !== null) {
    elapsedFraction = Math.max(0, Math.min(1, 1 - window.paceRemainingPercent / 100));
  } else {
    elapsedFraction = 0.5;
  }

  const nextResetAt = window.resets[0]?.at ?? null;
  return { elapsedFraction, windowDays, nextResetAt };
}

function buildActualPoints(
  elapsedFraction: number,
  remainingPercent: number,
  daily: readonly DailyTotals[],
  usageProvider: UsageProviderKind | null,
): readonly BurndownPoint[] {
  if (elapsedFraction <= 0.001) {
    return [{ fraction: 0, remaining: remainingPercent }];
  }

  const usedTotal = Math.max(0, 100 - remainingPercent);
  const recentDaily = daily.slice(-DAYS_PER_WEEK);
  const providerDailyTokens =
    usageProvider === null
      ? []
      : recentDaily.map((entry) => entry.byProvider.get(usageProvider)?.totalTokens ?? 0);
  const totalObservedTokens = providerDailyTokens.reduce((sum, value) => sum + value, 0);

  if (totalObservedTokens > 0 && providerDailyTokens.length >= 2 && usedTotal > 0) {
    const stepCount = Math.max(
      2,
      Math.min(providerDailyTokens.length, Math.ceil(elapsedFraction * DAYS_PER_WEEK) + 1),
    );
    const slice = providerDailyTokens.slice(-stepCount);
    const sliceTotal = slice.reduce((sum, value) => sum + value, 0);
    if (sliceTotal > 0) {
      const points: BurndownPoint[] = [{ fraction: 0, remaining: 100 }];
      let cumulative = 0;
      for (let index = 0; index < slice.length; index += 1) {
        cumulative += slice[index] ?? 0;
        const frac = ((index + 1) / slice.length) * elapsedFraction;
        const rem = Math.max(0, Math.min(100, 100 - (cumulative / sliceTotal) * usedTotal));
        points.push({ fraction: frac, remaining: rem });
      }
      if (points.length > 0) {
        points[points.length - 1] = { fraction: elapsedFraction, remaining: remainingPercent };
      }
      return points;
    }
  }

  return [
    { fraction: 0, remaining: 100 },
    { fraction: elapsedFraction, remaining: remainingPercent },
  ];
}

function buildPredictedPoints(
  elapsedFraction: number,
  remainingPercent: number,
  usedPercent: number,
  windowDays: number,
): {
  readonly predictedPoints: readonly BurndownPoint[];
  readonly burnPerDay: number;
  readonly projectedRemainingAtReset: number;
  readonly projectedZeroFraction: number | null;
  readonly daysUntilZero: number | null;
} {
  const effectiveElapsed = Math.max(elapsedFraction, 0.05);
  const burnPerWeek = usedPercent / effectiveElapsed;
  const burnPerDay = burnPerWeek / windowDays;

  if (elapsedFraction >= 0.999) {
    return {
      predictedPoints: [{ fraction: 1, remaining: remainingPercent }],
      burnPerDay,
      projectedRemainingAtReset: remainingPercent,
      projectedZeroFraction: remainingPercent <= 0 ? 1 : null,
      daysUntilZero: remainingPercent <= 0 ? 0 : null,
    };
  }

  const remainingCycle = 1 - elapsedFraction;
  const projectedRemainingAtReset = Math.max(0, remainingPercent - burnPerWeek * remainingCycle);
  const daysUntilZero =
    remainingPercent <= 0 ? 0 : burnPerDay > 0.001 ? remainingPercent / burnPerDay : null;

  if (remainingPercent <= 0) {
    return {
      predictedPoints: [
        { fraction: elapsedFraction, remaining: 0 },
        { fraction: 1, remaining: 0 },
      ],
      burnPerDay,
      projectedRemainingAtReset: 0,
      projectedZeroFraction: elapsedFraction,
      daysUntilZero: 0,
    };
  }

  if (burnPerWeek > 0.001 && projectedRemainingAtReset <= 0) {
    const zeroFraction = Math.min(1, elapsedFraction + remainingPercent / burnPerWeek);
    return {
      predictedPoints: [
        { fraction: elapsedFraction, remaining: remainingPercent },
        { fraction: zeroFraction, remaining: 0 },
        ...(zeroFraction < 1 ? [{ fraction: 1, remaining: 0 }] : []),
      ],
      burnPerDay,
      projectedRemainingAtReset: 0,
      projectedZeroFraction: zeroFraction,
      daysUntilZero,
    };
  }

  return {
    predictedPoints: [
      { fraction: elapsedFraction, remaining: remainingPercent },
      { fraction: 1, remaining: projectedRemainingAtReset },
    ],
    burnPerDay,
    projectedRemainingAtReset,
    projectedZeroFraction: null,
    daysUntilZero,
  };
}

function buildTargetPoints(exponent: number, steps = 28): readonly BurndownPoint[] {
  const points: BurndownPoint[] = [];
  for (let index = 0; index <= steps; index += 1) {
    const fraction = index / steps;
    points.push({
      fraction,
      remaining: targetRemainingPercent(fraction, exponent),
    });
  }
  return points;
}

function classifyBiasGuidance(biasDelta: number): BurndownBiasGuidance {
  if (biasDelta >= 6) return "prioritize";
  if (biasDelta <= -6) return "conserve";
  return "on-target";
}

export function interpolateBurndownValue(
  points: readonly BurndownPoint[],
  fraction: number,
): number | null {
  if (points.length === 0) return null;
  const first = points[0]!;
  const last = points[points.length - 1]!;
  if (fraction < first.fraction - 1e-6 || fraction > last.fraction + 1e-6) return null;
  if (fraction <= first.fraction) return first.remaining;
  if (fraction >= last.fraction) return last.remaining;

  for (let index = 0; index < points.length - 1; index += 1) {
    const left = points[index]!;
    const right = points[index + 1]!;
    if (fraction >= left.fraction && fraction <= right.fraction) {
      const span = right.fraction - left.fraction;
      if (span <= 0) return right.remaining;
      const t = (fraction - left.fraction) / span;
      return left.remaining + (right.remaining - left.remaining) * t;
    }
  }
  return last.remaining;
}

export function buildBurndownSeriesFromPools(
  pools: readonly LimitPool[],
  now: number,
  daily: readonly DailyTotals[],
  biasOverrides: BurndownBiasMap = {},
): readonly BurndownSeries[] {
  const series: BurndownSeries[] = [];

  for (const pool of pools) {
    const weeklyWindows = selectWeeklyWindows(pool);
    const multiWeekly = weeklyWindows.length > 1;
    const color = colorForPool(pool);
    const usageProvider = usageProviderForDriver(pool.driver);

    for (const window of weeklyWindows) {
      const id = `${pool.driver}:${window.id}`;
      const biasPreset =
        biasOverrides[id] ?? defaultBiasPresetForSeries(pool.driver, window.id, window.label);
      const biasExponent = BURNDOWN_BIAS_PRESETS[biasPreset].exponent;
      const { elapsedFraction, windowDays, nextResetAt } = resolveWindowProgress(window, now);
      const remaining = Math.max(0, Math.min(100, window.remainingPercent));
      const used = Math.max(0, Math.min(100, window.usedPercent));
      const targetRemainingNow = targetRemainingPercent(elapsedFraction, biasExponent);
      const biasDelta = remaining - targetRemainingNow;
      const actualPoints = buildActualPoints(elapsedFraction, remaining, daily, usageProvider);
      const prediction = buildPredictedPoints(elapsedFraction, remaining, used, windowDays);

      series.push({
        id,
        driver: pool.driver,
        usageProvider,
        label: labelForPool(pool, window, multiWeekly),
        windowLabel: window.label,
        color,
        biasPreset,
        biasExponent,
        remainingPercent: remaining,
        usedPercent: used,
        elapsedFraction,
        windowDays,
        burnPerDay: prediction.burnPerDay,
        targetRemainingNow,
        biasDelta,
        guidance: classifyBiasGuidance(biasDelta),
        projectedRemainingAtReset: prediction.projectedRemainingAtReset,
        projectedZeroFraction: prediction.projectedZeroFraction,
        daysUntilZero: prediction.daysUntilZero,
        nextResetAt,
        actualPoints,
        predictedPoints: prediction.predictedPoints,
        targetPoints: buildTargetPoints(biasExponent),
      });
    }
  }

  return series;
}

export function buildBurndownSeries(
  presentations: LimitPresentations,
  now: number,
  daily: readonly DailyTotals[],
  biasOverrides: BurndownBiasMap = {},
): readonly BurndownSeries[] {
  const accounts = collectLimitAccounts(presentations);
  const pools = collectLimitPools(accounts, now);
  return buildBurndownSeriesFromPools(pools, now, daily, biasOverrides);
}

/** Rank models by surplus headroom above their biased target curve (exhausted sink last). */
export function rankSeriesForNextTask(
  series: readonly BurndownSeries[],
): readonly BurndownSeries[] {
  return series.toSorted((left, right) => {
    const leftExhausted = left.remainingPercent <= 0 ? 1 : 0;
    const rightExhausted = right.remainingPercent <= 0 ? 1 : 0;
    if (leftExhausted !== rightExhausted) return leftExhausted - rightExhausted;
    return right.biasDelta - left.biasDelta || right.remainingPercent - left.remainingPercent;
  });
}
