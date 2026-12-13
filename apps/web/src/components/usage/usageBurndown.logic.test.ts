import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import type { LimitAccount, LimitPool } from "@t3tools/shared/usageLimits";

import {
  BURNDOWN_BIAS_PRESETS,
  buildBurndownSeriesFromPools,
  defaultBiasPresetForSeries,
  interpolateBurndownValue,
  rankSeriesForNextTask,
  targetRemainingPercent,
} from "./usageBurndown.logic";

function makeWeeklyPool(input: {
  driver: "codex" | "claudeAgent" | "antigravity";
  usedPercent: number;
  elapsedDays: number;
  now: number;
  windowId?: string;
  windowLabel?: string;
}): LimitPool {
  const remainingMs = (7 - input.elapsedDays) * 24 * 60 * 60 * 1000;
  const resetsAt = new Date(input.now + remainingMs).toISOString();
  const remaining = Math.round(100 - input.usedPercent);
  const paceRemaining = Math.round(((7 - input.elapsedDays) / 7) * 100);
  const window = {
    id: input.windowId ?? "weekly",
    kind: "weekly" as const,
    label: input.windowLabel ?? "Weekly",
    usedPercent: input.usedPercent,
    windowDurationMins: 7 * 24 * 60,
    resetsAt,
  };
  const account: LimitAccount = {
    key: `${input.driver}:acct`,
    driver: ProviderDriverKind.make(input.driver),
    displayName: null,
    email: undefined,
    plan: undefined,
    accentColor: undefined,
    environments: [{ environmentId: EnvironmentId.make("local"), label: "Local" }],
    sourceLabel: null,
    redeem: null,
    limits: {
      checkedAt: new Date(input.now).toISOString(),
      windows: [window],
    },
  };
  const member = { account, window, refillPercent: remaining };
  return {
    driver: ProviderDriverKind.make(input.driver),
    accounts: [account],
    windows: [
      {
        id: window.id,
        kind: "weekly",
        label: window.label,
        members: [member],
        columns: [member],
        remainingPercent: remaining,
        usedPercent: input.usedPercent,
        pace: null,
        paceRemainingPercent: paceRemaining,
        resets: [{ member, at: input.now + remainingMs, restoresPercent: 100 }],
      },
    ],
  };
}

describe("usageBurndown.logic", () => {
  it("assigns Astra/Codex front-loaded, Gemini balanced, and Claude steady bias by default", () => {
    expect(defaultBiasPresetForSeries(ProviderDriverKind.make("codex"))).toBe("front-loaded");
    expect(defaultBiasPresetForSeries(ProviderDriverKind.make("antigravity"))).toBe("balanced");
    expect(defaultBiasPresetForSeries(ProviderDriverKind.make("claudeAgent"))).toBe("steady");

    expect(BURNDOWN_BIAS_PRESETS["front-loaded"].exponent).toBeGreaterThan(
      BURNDOWN_BIAS_PRESETS.balanced.exponent,
    );
    expect(BURNDOWN_BIAS_PRESETS.balanced.exponent).toBeGreaterThan(
      BURNDOWN_BIAS_PRESETS.steady.exponent,
    );
  });

  it("produces steeper early burn targets for Astra than Gemini than Claude at week midpoint", () => {
    const astraMid = targetRemainingPercent(0.5, BURNDOWN_BIAS_PRESETS["front-loaded"].exponent);
    const geminiMid = targetRemainingPercent(0.5, BURNDOWN_BIAS_PRESETS.balanced.exponent);
    const claudeMid = targetRemainingPercent(0.5, BURNDOWN_BIAS_PRESETS.steady.exponent);

    expect(claudeMid).toBeCloseTo(50, 5);
    expect(geminiMid).toBeLessThan(claudeMid);
    expect(geminiMid).toBeGreaterThan(35);
    expect(astraMid).toBeLessThan(25);
  });

  it("prioritizes Astra over Gemini over Claude when all three have identical remaining quota mid-week", () => {
    const now = Date.parse("2026-12-13T12:00:00.000Z");
    const pools = [
      makeWeeklyPool({ driver: "claudeAgent", usedPercent: 45, elapsedDays: 3.5, now }),
      makeWeeklyPool({ driver: "antigravity", usedPercent: 45, elapsedDays: 3.5, now }),
      makeWeeklyPool({ driver: "codex", usedPercent: 45, elapsedDays: 3.5, now }),
    ];

    const series = buildBurndownSeriesFromPools(pools, now, []);
    const ranked = rankSeriesForNextTask(series);

    expect(ranked.map((item) => item.driver)).toEqual([
      ProviderDriverKind.make("codex"),
      ProviderDriverKind.make("antigravity"),
      ProviderDriverKind.make("claudeAgent"),
    ]);
    expect(ranked[0]?.guidance).toBe("prioritize");
    expect(ranked[2]?.guidance).toBe("on-target");
  });

  it("projects zero-crossing and reset headroom from current weekly pace", () => {
    const now = Date.parse("2026-12-13T12:00:00.000Z");
    const fastPool = makeWeeklyPool({
      driver: "codex",
      usedPercent: 70,
      elapsedDays: 3.5,
      now,
    });
    const slowPool = makeWeeklyPool({
      driver: "claudeAgent",
      usedPercent: 30,
      elapsedDays: 3.5,
      now,
    });

    const [fast, slow] = buildBurndownSeriesFromPools([fastPool, slowPool], now, []);
    expect(fast?.burnPerDay).toBeCloseTo(20, 1);
    expect(fast?.projectedRemainingAtReset).toBe(0);
    expect(fast?.projectedZeroFraction).toBeCloseTo(0.5 + 30 / 140, 3);
    expect(fast?.daysUntilZero).toBeCloseTo(1.5, 2);

    expect(slow?.projectedRemainingAtReset).toBeCloseTo(40, 1);
    expect(slow?.projectedZeroFraction).toBeNull();
    expect(interpolateBurndownValue(slow!.predictedPoints, 1)).toBeCloseTo(40, 1);
  });
});
