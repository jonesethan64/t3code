import { describe, expect, it } from "vite-plus/test";
import { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import type { LimitAccount, LimitPool, LimitPoolWindow } from "@t3tools/shared/usageLimits";

import {
  BURNDOWN_BIAS_PRESETS,
  buildBurndownTimelineFromPools,
  createDefaultProfile,
  defaultBiasPresetForSeries,
  evaluateCurveTarget,
  generateWaypointsFromExponent,
  interpolateCalendarValue,
  rankSeriesForNextTask,
  targetRemainingPercent,
  updateBurndownWaypoint,
} from "./usageBurndown.logic";

const DAY_MS = 24 * 60 * 60 * 1000;

function makePool(input: {
  driver: "codex" | "claudeAgent" | "antigravity";
  now: number;
  windows: readonly {
    readonly id: string;
    readonly kind: "weekly" | "session";
    readonly label: string;
    readonly usedPercent: number;
    readonly elapsedDays?: number;
    readonly durationMins?: number;
  }[];
}): LimitPool {
  const rawWindows = input.windows.map((w) => {
    const durationMins = w.durationMins ?? (w.kind === "session" ? 300 : 7 * 24 * 60);
    const durationMs = durationMins * 60 * 1000;
    const elapsedMs = (w.elapsedDays ?? (w.kind === "session" ? 0.1 : 3.5)) * DAY_MS;
    const remainingMs = Math.max(0, durationMs - elapsedMs);
    return {
      id: w.id,
      kind: w.kind,
      label: w.label,
      usedPercent: w.usedPercent,
      windowDurationMins: durationMins,
      resetsAt: new Date(input.now + remainingMs).toISOString(),
    };
  });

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
      windows: rawWindows,
    },
  };

  const poolWindows: LimitPoolWindow[] = rawWindows.map((window) => {
    const remaining = Math.round(100 - window.usedPercent);
    const resetAt = Date.parse(window.resetsAt);
    const durationMs = window.windowDurationMins * 60 * 1000;
    const paceRemaining = Math.round(((resetAt - input.now) / durationMs) * 100);
    const member = { account, window, refillPercent: remaining };
    return {
      id: window.id,
      kind: window.kind,
      label: window.label,
      members: [member],
      columns: [member],
      remainingPercent: remaining,
      usedPercent: window.usedPercent,
      pace: null,
      paceRemainingPercent: paceRemaining,
      resets: [{ member, at: resetAt, restoresPercent: 100 }],
    };
  });

  return {
    driver: ProviderDriverKind.make(input.driver),
    accounts: [account],
    windows: poolWindows,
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

  it("spans calendar timeline from earliest cycle start to latest reset across staggered models", () => {
    const now = Date.parse("2026-12-13T12:00:00.000Z");
    const claudePool = makePool({
      driver: "claudeAgent",
      now,
      windows: [
        { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 16, elapsedDays: 3.2 },
        { id: "session", kind: "session", label: "5h", usedPercent: 28, elapsedDays: 0.1 },
      ],
    });
    const codexPool = makePool({
      driver: "codex",
      now,
      windows: [
        { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 5, elapsedDays: 0.5 },
        { id: "primary", kind: "session", label: "5h", usedPercent: 10, elapsedDays: 0.05 },
      ],
    });

    const timeline = buildBurndownTimelineFromPools(
      [claudePool, codexPool],
      now,
      [],
      createDefaultProfile(),
    );

    expect(timeline.visibleSeries).toHaveLength(2);
    // Earliest cycle started with Claude (3.2 days ago), latest ends with Codex (6.5 days from now).
    expect(timeline.startAt).toBeCloseTo(now - 3.2 * DAY_MS, -3);
    expect(timeline.endAt).toBeCloseTo(now + 6.5 * DAY_MS, -3);

    const claude = timeline.visibleSeries.find(
      (s) => s.driver === ProviderDriverKind.make("claudeAgent"),
    );
    expect(claude?.sessionWindow?.remainingPercent).toBe(72);
    expect(interpolateCalendarValue(claude!.predictedPoints, claude!.cycleEndAt)).toBeCloseTo(
      claude!.projectedRemainingAtReset,
      1,
    );
  });

  it("nests Claude Fable under Claude Weekly and default-hides Fable and Antigravity 3P", () => {
    const now = Date.parse("2026-12-13T12:00:00.000Z");
    const claudePool = makePool({
      driver: "claudeAgent",
      now,
      windows: [
        { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 16, elapsedDays: 3.1 },
        {
          id: "weekly-fable",
          kind: "weekly",
          label: "Weekly · Fable",
          usedPercent: 15,
          elapsedDays: 3.1,
        },
      ],
    });
    const agPool = makePool({
      driver: "antigravity",
      now,
      windows: [
        {
          id: "gemini-weekly",
          kind: "weekly",
          label: "Gemini Models · Weekly",
          usedPercent: 2,
          elapsedDays: 0.5,
        },
        {
          id: "3p-weekly",
          kind: "weekly",
          label: "Claude and GPT models · Weekly",
          usedPercent: 0,
          elapsedDays: 3.5,
        },
      ],
    });

    const timeline = buildBurndownTimelineFromPools(
      [claudePool, agPool],
      now,
      [],
      createDefaultProfile(),
    );

    expect(timeline.allSeries).toHaveLength(4);
    expect(timeline.visibleSeries).toHaveLength(2);
    expect(timeline.visibleSeries.map((s) => s.id)).toEqual([
      "claudeAgent:weekly",
      "antigravity:gemini-weekly",
    ]);
    expect(timeline.visibleSeries.map((s) => s.shortLabel)).toEqual(["Claude", "Gemini"]);
    expect(timeline.visibleSeries.map((s) => s.label)).toEqual([
      "Claude · Weekly",
      "Antigravity · Gemini",
    ]);
    const nested = timeline.subLimitsByParent.get("claudeAgent:weekly") ?? [];
    expect(nested).toHaveLength(1);
    expect(nested[0]?.id).toBe("claudeAgent:weekly-fable");
    // Distinct color tints for same-provider pools.
    const ag3p = timeline.allSeries.find((s) => s.id === "antigravity:3p-weekly");
    const agGem = timeline.allSeries.find((s) => s.id === "antigravity:gemini-weekly");
    expect(ag3p?.color).not.toBe(agGem?.color);
  });

  it("evaluates custom draggable waypoints and ranks Astra ahead of Gemini ahead of Claude mid-week", () => {
    const now = Date.parse("2026-12-13T12:00:00.000Z");
    const customCurve = {
      exponent: 1.0,
      density: 3 as const,
      waypoints: [
        { fraction: 0.25, remaining: 60 },
        { fraction: 0.5, remaining: 30 },
        { fraction: 0.75, remaining: 10 },
      ],
    };
    expect(evaluateCurveTarget(0.5, customCurve)).toBeCloseTo(30, 5);
    expect(evaluateCurveTarget(0.375, customCurve)).toBeCloseTo(45, 5);
    expect(generateWaypointsFromExponent(2.4, 6)).toHaveLength(6);
    expect(targetRemainingPercent(0.5, 2.4)).toBeLessThan(25);

    const pools = [
      makePool({
        driver: "claudeAgent",
        now,
        windows: [
          { id: "weekly", kind: "weekly", label: "Weekly", usedPercent: 45, elapsedDays: 3.5 },
        ],
      }),
      makePool({
        driver: "antigravity",
        now,
        windows: [
          {
            id: "gemini-weekly",
            kind: "weekly",
            label: "Gemini · Weekly",
            usedPercent: 45,
            elapsedDays: 3.5,
          },
        ],
      }),
      makePool({
        driver: "codex",
        now,
        windows: [
          { id: "secondary", kind: "weekly", label: "Weekly", usedPercent: 45, elapsedDays: 3.5 },
        ],
      }),
    ];

    const timeline = buildBurndownTimelineFromPools(pools, now, [], createDefaultProfile());
    const ranked = rankSeriesForNextTask(timeline.visibleSeries);
    expect(ranked.map((item) => item.driver)).toEqual([
      ProviderDriverKind.make("codex"),
      ProviderDriverKind.make("antigravity"),
      ProviderDriverKind.make("claudeAgent"),
    ]);
    expect(ranked[0]!.safeTodayPercent).toBeGreaterThan(ranked[2]!.safeTodayPercent);
  });

  it("enforces monotonic non-increasing waypoints when autoAdjust is enabled", () => {
    const start = [
      { fraction: 0.25, remaining: 75 },
      { fraction: 0.5, remaining: 50 },
      { fraction: 0.75, remaining: 25 },
    ];
    // Pulling Day 1 down to 20% must pull down future points (50%, 25%) to 20%.
    const pulledDown = updateBurndownWaypoint(start, 0, 20, true);
    expect(pulledDown.map((wp) => wp.remaining)).toEqual([20, 20, 20]);

    // Pushing Day 3 up to 60% must push up earlier point (50%) to 60% while keeping 75%.
    const pushedUp = updateBurndownWaypoint(start, 2, 60, true);
    expect(pushedUp.map((wp) => wp.remaining)).toEqual([75, 60, 60]);

    // When autoAdjust is disabled, other points stay untouched.
    const free = updateBurndownWaypoint(start, 0, 20, false);
    expect(free.map((wp) => wp.remaining)).toEqual([20, 50, 25]);
  });
});
