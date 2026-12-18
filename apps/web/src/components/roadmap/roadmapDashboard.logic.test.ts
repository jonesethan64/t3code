import { openDecisions } from "@t3tools/shared/roadmap";
import { replacePm, visibleChats } from "./pmVisibility";
import { describe, expect, it } from "vite-plus/test";
import type { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import {
  autoStartIssue,
  buildPlaytestIngestPrompt,
  buildPmRolePrompt,
  buildTaskKickoffPrompt,
  countDocumentTasks,
  createEmptyRoadmapDocument,
  inferTaskCategory,
  isModelAbovePaceTarget,
  orderQueueEntries,
  quickActionInstruction,
  reorderQueueList,
  sortRoadmapTasks,
  withDecisionAnswer,
  withTaskSettings,
  workerActivity,
  nextTaskIdForDocument,
  parseRoadmapDocument,
  serializeRoadmapDocument,
  type RoadmapLinkedThreadState,
  type RoadmapTask,
} from "./roadmapDashboard.logic";

describe("roadmapDashboard.logic", () => {
  it("parses and round-trips ROADMAP.json documents with milestones, goals, and tasks", () => {
    const raw = JSON.stringify({
      version: 1,
      projectName: "Touge Brawl",
      vision: "Stylized downhill touge roguelike.",
      updatedAt: "2026-12-13T17:00:00.000Z",
      lastAuditNote: "Kestrel running on Astra.",
      milestones: [
        {
          id: "m1",
          title: "M1: AAA Hero Cars",
          goal: "Nail Kestrel and Ronin to AAA standard.",
          targetDate: "2026-12-20",
          tasks: [
            {
              id: "TB-01",
              title: "Kestrel First-Article",
              summary: "Upgrade Kestrel stance and shaders.",
              acceptance: ["0 build errors", "Smoke PNGs pass"],
              ownedPaths: ["Assets/Scripts/Presentation/Car/"],
              model: "astra",
              verifier: "claude-opus",
              estimatedQuotaPercent: 12,
              status: "in-progress",
            },
            {
              id: "TB-02",
              title: "Ronin Drift-Spec",
              summary: "Apply Kestrel standard to Ronin.",
              acceptance: ["Sockets flush"],
              ownedPaths: ["Assets/Scripts/Presentation/Car/Bodies/"],
              model: "astra",
              verifier: "gemini",
              estimatedQuotaPercent: 10,
              status: "todo",
            },
          ],
        },
      ],
    });

    const doc = parseRoadmapDocument(raw, "Fallback");
    expect(doc).not.toBeNull();
    expect(doc?.projectName).toBe("Touge Brawl");
    expect(doc?.milestones).toHaveLength(1);
    expect(countDocumentTasks(doc!)).toEqual({ total: 2, todo: 1, inProgress: 1, done: 0 });
    expect(nextTaskIdForDocument(doc!)).toBe("TB-03");

    const reparsed = parseRoadmapDocument(serializeRoadmapDocument(doc!), "Fallback");
    expect(reparsed?.milestones[0]?.tasks[0]?.acceptance).toEqual([
      "0 build errors",
      "Smoke PNGs pass",
    ]);
  });

  it("cycles task statuses and builds kickoff + PM prompts cleanly", () => {
    const empty = createEmptyRoadmapDocument("SwingClimb");
    expect(nextTaskIdForDocument(empty)).toBe("SW-01");

    const kickoff = buildTaskKickoffPrompt(
      {
        id: "SC-01",
        title: "Deterministic PB Ghost Racer",
        summary: "Record and replay PB runs.",
        acceptance: ["Zero perf regressions"],
        ownedPaths: ["Source/SwingClimb/"],
        model: "astra",
        effort: "xhigh",
        resourceProfile: "medium",
        verifier: "gemini",
        estimatedQuotaPercent: 12,
        status: "todo",
      },
      "M6.1: Speedrun Ghosts",
      "C:\\Users\\jones\\Documents\\SwingClimb",
    );
    expect(kickoff).toContain("Task SC-01: Deterministic PB Ghost Racer");
    expect(kickoff).toContain("Gemini 4 Neon");
    expect(kickoff).toContain("C:\\Users\\jones\\Documents\\SwingClimb\\ROADMAP.json");

    const pmPrompt = buildPmRolePrompt({
      isPortfolio: false,
      projectName: "Gloves",
      projectPaths: [{ name: "Gloves", workspaceRoot: "C:\\Users\\jones\\Gloves" }],
      paceSummary: [],
      userInstruction: "Audit recent commits.",
    });
    expect(pmPrompt).toContain("Project Manager & Audit Agent for Gloves");
    expect(pmPrompt).toContain("t3_thread_launch");
    expect(pmPrompt).toContain("linkedThreadId");
    expect(pmPrompt).toContain("claude-fable");
  });

  it("distinguishes activity from delivery", () => {
    const makeThread = (
      overrides: Partial<RoadmapLinkedThreadState> = {},
    ): RoadmapLinkedThreadState => ({
      id: "thread-1" as ThreadId,
      archivedAt: null,
      settledAt: null,
      settledOverride: null,
      latestRun: null,
      runtime: null,
      pendingBackgroundTasks: [],
      remoteWorking: false,
      runningSubagentCount: 0,
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      ...overrides,
    });

    expect(workerActivity(makeThread())).toBe("draft");
    expect(workerActivity(null)).toBe("missing");
    expect(workerActivity(makeThread({ runningSubagentCount: 1 }))).toBe("active");
    expect(workerActivity(makeThread({ hasPendingApprovals: true }))).toBe("waiting");
    const completedThread = makeThread({
      latestRun: {
        runId: "run-4" as RunId,
        status: "completed",
        requestedAt: null,
        startedAt: null,
        completedAt: "2026-12-13T19:18:30.000Z",
        assistantMessageId: null,
      },
      runtime: {
        status: "idle",
        activeRunId: null,
        providerInstanceId: "codex" as ProviderInstanceId,
        providerName: null,
        lastError: null,
        updatedAt: "2026-12-13T19:18:30.000Z",
      },
    });
    expect(workerActivity(completedThread)).toBe("completed");
  });
});

describe("PM sidebar preference", () => {
  it("hides project and portfolio chats by environment and keeps rotated chats discoverable when enabled", () => {
    const ref = { environmentId: "desktop", threadId: "first", projectId: "project" };
    const rows = [
      { environmentId: "desktop", id: "first" },
      { environmentId: "desktop", id: "second" },
      { environmentId: "desktop", id: "portfolio" },
      { environmentId: "remote", id: "first" },
      { environmentId: "desktop", id: "worker" },
    ];
    const initial = { project: ref, portfolio: { ...ref, threadId: "portfolio" } };
    const rotated = replacePm(replacePm(initial, "project"), "project", {
      ...ref,
      threadId: "second",
    });
    expect(visibleChats(rows, rotated, false)).toEqual(rows.slice(3));
    expect(visibleChats(rows, rotated, true)).toBe(rows);
    expect(visibleChats(rows, {}, false)).toBe(rows);
  });
});

describe("design decisions, playtest ingestion, sorting and pace gate", () => {
  const baseTask: RoadmapTask = {
    id: "GL-80",
    title: "Counter hit flash timing",
    summary: "Tune visual feedback on counter hits.",
    acceptance: ["Visible at 60 FPS"],
    ownedPaths: ["Assets/Scripts/Combat/"],
    model: "claude-opus",
    effort: "medium",
    resourceProfile: "light",
    verifier: "gemini",
    estimatedQuotaPercent: 6,
    status: "todo",
    phase: "queued",
    category: "feel",
    decisions: [
      {
        id: "d-flash",
        question: "What color should counter hit flashes use?",
        options: ["Amber gold", "Crisp white"],
        recommendation: "Amber gold",
      },
    ],
  };

  it("blocks auto-start while decisions are open and injects resolved answers into kickoff prompts", () => {
    expect(openDecisions(baseTask)).toHaveLength(1);
    expect(autoStartIssue(baseTask)).toContain("design decision");

    const answered = withDecisionAnswer(baseTask, "d-flash", "Amber gold, 80ms fade", 12345);
    expect(openDecisions(answered)).toHaveLength(0);
    expect(autoStartIssue(answered)).toBeNull();
    expect(buildTaskKickoffPrompt(answered)).toContain("Creative Direction (Owner Decisions):");
    expect(buildTaskKickoffPrompt(answered)).toContain("Amber gold, 80ms fade");
  });

  it("builds playtest voice-note and voice-discussion prompts", () => {
    const playtest = buildPlaytestIngestPrompt({
      projectName: "Gloves",
      notes: "Slip feels slightly tight on hooks",
      autoApproveUnambiguous: true,
    });
    expect(playtest).toContain("source: 'playtest'");
    expect(playtest).toContain("decisions[]");
    expect(playtest).toContain("Slip feels slightly tight on hooks");

    const discuss = quickActionInstruction("discuss", "Gloves");
    expect(discuss).toContain("voice dictation");
    expect(discuss).toContain("decisions[]");
  });

  it("orders tasks by smart, pace surplus, quota, and priority and checks pace gate", () => {
    const { decisions: _dropDecisions, ...plainTask } = baseTask;
    const { category: _dropCategory, ...uncategorizedTask } = plainTask;
    const a: RoadmapTask = {
      ...plainTask,
      id: "GL-02",
      model: "astra",
      estimatedQuotaPercent: 14,
      priority: 0,
    };
    const b: RoadmapTask = {
      ...plainTask,
      id: "GL-10",
      model: "gemini",
      estimatedQuotaPercent: 4,
      priority: 2,
    };
    const c: RoadmapTask = {
      ...baseTask,
      id: "GL-05",
      model: "claude-opus",
      estimatedQuotaPercent: 8,
      priority: 1,
    };
    const paceDelta = { astra: 18, gemini: -5, "claude-opus": 7 };

    expect(isModelAbovePaceTarget("astra", paceDelta, true)).toBe(true);
    expect(isModelAbovePaceTarget("gemini", paceDelta, true)).toBe(false);
    expect(isModelAbovePaceTarget("gemini", paceDelta, false)).toBe(true);

    // Smart surfaces open decisions first (c), then high priority (b), then remaining (a).
    expect(sortRoadmapTasks([a, b, c], "smart", "desc", paceDelta).map((t) => t.id)).toEqual([
      "GL-05",
      "GL-10",
      "GL-02",
    ]);
    // Pace surplus desc puts astra (+18) -> claude-opus (+7) -> gemini (-5).
    expect(sortRoadmapTasks([a, b, c], "pace", "desc", paceDelta).map((t) => t.id)).toEqual([
      "GL-02",
      "GL-05",
      "GL-10",
    ]);
    // Quota asc puts 4% -> 8% -> 14%.
    expect(sortRoadmapTasks([a, b, c], "quota", "asc", paceDelta).map((t) => t.id)).toEqual([
      "GL-10",
      "GL-05",
      "GL-02",
    ]);
    expect(inferTaskCategory(uncategorizedTask, "M1: Core Combat Feel")).toBe("core-combat");
  });

  it("orders queue entries matching server dispatch order, reorders lists, and updates prompts/settings cleanly", () => {
    const { decisions: _dropDecisions, ...plainTask } = baseTask;
    const now = Date.parse("2026-12-17T12:00:00.000Z");
    const expiresAt = "2026-12-18T12:00:00.000Z";
    const t1: RoadmapTask = {
      ...plainTask,
      id: "TB-01",
      model: "astra",
      priority: 0,
      startApproval: { token: "11111111-1111-1111-1111-111111111111", expiresAt },
    };
    const t2: RoadmapTask = {
      ...plainTask,
      id: "TB-02",
      model: "gemini",
      priority: 2,
      startApproval: { token: "22222222-2222-2222-2222-222222222222", expiresAt },
    };
    const t3: RoadmapTask = {
      ...plainTask,
      id: "TB-03",
      model: "astra",
      priority: -1,
      queueOrder: 1,
      startApproval: { token: "33333333-3333-3333-3333-333333333333", expiresAt },
    };

    const ordered = orderQueueEntries([{ task: t1 }, { task: t2 }, { task: t3 }], {
      paceDeltaMap: { astra: 10, gemini: 0 },
      preferredModel: "auto",
      now,
    });
    // Manual queueOrder (TB-03) runs first, then highest priority (TB-02), then TB-01.
    expect(ordered.map((e) => e.task.id)).toEqual(["TB-03", "TB-02", "TB-01"]);

    expect(reorderQueueList(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(reorderQueueList(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);

    const edited = withTaskSettings(
      t1,
      {
        prompt: "Custom worker prompt",
        priority: 2,
        acceptance: ["Passes smoke test", "Zero warnings"],
        ownedPaths: ["Assets/Scripts/"],
      },
      now,
      "99999999-9999-9999-9999-999999999999",
    );
    expect(edited.prompt).toBe("Custom worker prompt");
    expect(edited.priority).toBe(2);
    expect(edited.acceptance).toEqual(["Passes smoke test", "Zero warnings"]);
    expect(edited.ownedPaths).toEqual(["Assets/Scripts/"]);
    expect(edited.startApproval?.token).toBe("99999999-9999-9999-9999-999999999999");
    expect(edited.startApproval?.expiresAt).toBe(expiresAt);
  });
});
