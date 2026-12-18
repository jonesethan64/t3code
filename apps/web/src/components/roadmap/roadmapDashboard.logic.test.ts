import { NO_VERIFIER, openDecisions } from "@t3tools/shared/roadmap";
import { replacePm, visibleChats } from "./pmVisibility";
import { describe, expect, it } from "vite-plus/test";
import type { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import {
  autoStartIssue,
  buildPlaytestIngestPrompt,
  buildPmRolePrompt,
  buildStarterRoadmapPrompt,
  buildTaskKickoffPrompt,
  countDocumentTasks,
  createEmptyRoadmapDocument,
  inferTaskCategory,
  isModelAbovePaceTarget,
  orderQueueEntries,
  quickActionInstruction,
  reorderQueueList,
  resolveAvailableModels,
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
      projectName: "Acme Web",
      vision: "Fast, accessible project workspace.",
      updatedAt: "2026-12-13T17:00:00.000Z",
      lastAuditNote: "Auth module running on Astra.",
      milestones: [
        {
          id: "m1",
          title: "M1: Core Workspace",
          goal: "Ship auth and billing flows to production.",
          targetDate: "2026-12-20",
          tasks: [
            {
              id: "AW-01",
              title: "Auth Session Refresh",
              summary: "Upgrade session refresh and token rotation.",
              acceptance: ["0 build errors", "Smoke tests pass"],
              ownedPaths: ["src/auth/"],
              model: "astra",
              verifier: "claude-opus",
              estimatedQuotaPercent: 12,
              status: "in-progress",
            },
            {
              id: "AW-02",
              title: "Billing Webhook Handler",
              summary: "Apply retry logic to billing webhooks.",
              acceptance: ["Idempotent retries"],
              ownedPaths: ["src/billing/webhooks/"],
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
    expect(doc?.projectName).toBe("Acme Web");
    expect(doc?.milestones).toHaveLength(1);
    expect(countDocumentTasks(doc!)).toEqual({ total: 2, todo: 1, inProgress: 1, done: 0 });
    expect(nextTaskIdForDocument(doc!)).toBe("AW-03");

    const reparsed = parseRoadmapDocument(serializeRoadmapDocument(doc!), "Fallback");
    expect(reparsed?.milestones[0]?.tasks[0]?.acceptance).toEqual([
      "0 build errors",
      "Smoke tests pass",
    ]);
  });

  it("cycles task statuses and builds kickoff + PM prompts cleanly", () => {
    const empty = createEmptyRoadmapDocument("Sample App");
    expect(nextTaskIdForDocument(empty)).toBe("SA-01");

    const kickoff = buildTaskKickoffPrompt(
      {
        id: "SA-01",
        title: "Deterministic Replay Engine",
        summary: "Record and replay user sessions.",
        acceptance: ["Zero perf regressions"],
        ownedPaths: ["src/replay/"],
        model: "astra",
        effort: "xhigh",
        resourceProfile: "medium",
        verifier: "gemini",
        estimatedQuotaPercent: 12,
        status: "todo",
      },
      "M2: Session Replay",
      "C:\\Projects\\SampleApp",
    );
    expect(kickoff).toContain("Task SA-01: Deterministic Replay Engine");
    expect(kickoff).toContain("Gemini 4 Neon");
    expect(kickoff).toContain("C:\\Projects\\SampleApp\\ROADMAP.json");

    const pmPrompt = buildPmRolePrompt({
      isPortfolio: false,
      projectName: "SampleApp",
      projectPaths: [{ name: "SampleApp", workspaceRoot: "C:\\Projects\\SampleApp" }],
      paceSummary: [],
      userInstruction: "Audit recent commits.",
    });
    expect(pmPrompt).toContain("Project Manager & Audit Agent for SampleApp");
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

describe("design decisions, session-note ingestion, sorting and pace gate", () => {
  const baseTask: RoadmapTask = {
    id: "EX-80",
    title: "Validation toast timing",
    summary: "Tune visual feedback on form submission.",
    acceptance: ["Visible at 60 FPS"],
    ownedPaths: ["src/components/toast/"],
    model: "claude-opus",
    effort: "medium",
    resourceProfile: "light",
    verifier: "gemini",
    estimatedQuotaPercent: 6,
    status: "todo",
    phase: "queued",
    category: "ui",
    decisions: [
      {
        id: "d-toast",
        question: "What accent color should warning toasts use?",
        options: ["Amber", "Neutral gray"],
        recommendation: "Amber",
      },
    ],
  };

  it("blocks auto-start while decisions are open and injects resolved answers into kickoff prompts", () => {
    expect(openDecisions(baseTask)).toHaveLength(1);
    expect(autoStartIssue(baseTask)).toContain("design decision");

    const answered = withDecisionAnswer(baseTask, "d-toast", "Amber, 80ms fade", 12345);
    expect(openDecisions(answered)).toHaveLength(0);
    expect(autoStartIssue(answered)).toBeNull();
    expect(buildTaskKickoffPrompt(answered)).toContain("Owner Decisions:");
    expect(buildTaskKickoffPrompt(answered)).toContain("Amber, 80ms fade");
  });

  it("builds session-note and voice-discussion prompts", () => {
    const notes = buildPlaytestIngestPrompt({
      projectName: "SampleApp",
      notes: "Validation banner flickers slightly on submit",
      autoApproveUnambiguous: true,
    });
    expect(notes).toContain("source: 'playtest'");
    expect(notes).toContain("decisions[]");
    expect(notes).toContain("Validation banner flickers slightly on submit");

    const discuss = quickActionInstruction("discuss", "SampleApp");
    expect(discuss).toContain("voice dictation");
    expect(discuss).toContain("decisions[]");
  });

  it("orders tasks by smart, pace surplus, quota, and priority and checks pace gate", () => {
    const { decisions: _dropDecisions, ...plainTask } = baseTask;
    const { category: _dropCategory, ...uncategorizedTask } = plainTask;
    const a: RoadmapTask = {
      ...plainTask,
      id: "EX-02",
      model: "astra",
      estimatedQuotaPercent: 14,
      priority: 0,
    };
    const b: RoadmapTask = {
      ...plainTask,
      id: "EX-10",
      model: "gemini",
      estimatedQuotaPercent: 4,
      priority: 2,
    };
    const c: RoadmapTask = {
      ...baseTask,
      id: "EX-05",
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
      "EX-05",
      "EX-10",
      "EX-02",
    ]);
    // Pace surplus desc puts astra (+18) -> claude-opus (+7) -> gemini (-5).
    expect(sortRoadmapTasks([a, b, c], "pace", "desc", paceDelta).map((t) => t.id)).toEqual([
      "EX-02",
      "EX-05",
      "EX-10",
    ]);
    // Quota asc puts 4% -> 8% -> 14%.
    expect(sortRoadmapTasks([a, b, c], "quota", "asc", paceDelta).map((t) => t.id)).toEqual([
      "EX-10",
      "EX-05",
      "EX-02",
    ]);
    expect(inferTaskCategory(uncategorizedTask, "M1: Core Auth Flow")).toBe("core-auth");
  });

  it("orders queue entries matching server dispatch order, reorders lists, and updates prompts/settings cleanly", () => {
    const { decisions: _dropDecisions, ...plainTask } = baseTask;
    const now = Date.parse("2026-12-17T12:00:00.000Z");
    const expiresAt = "2026-12-18T12:00:00.000Z";
    const t1: RoadmapTask = {
      ...plainTask,
      id: "AW-01",
      model: "astra",
      priority: 0,
      startApproval: { token: "11111111-1111-1111-1111-111111111111", expiresAt },
    };
    const t2: RoadmapTask = {
      ...plainTask,
      id: "AW-02",
      model: "gemini",
      priority: 2,
      startApproval: { token: "22222222-2222-2222-2222-222222222222", expiresAt },
    };
    const t3: RoadmapTask = {
      ...plainTask,
      id: "AW-03",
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
    // Manual queueOrder (AW-03) runs first, then highest priority (AW-02), then AW-01.
    expect(ordered.map((e) => e.task.id)).toEqual(["AW-03", "AW-02", "AW-01"]);

    expect(reorderQueueList(["a", "b", "c"], 2, 0)).toEqual(["c", "a", "b"]);
    expect(reorderQueueList(["a", "b", "c"], 0, 2)).toEqual(["b", "c", "a"]);

    const edited = withTaskSettings(
      t1,
      {
        prompt: "Custom worker prompt",
        priority: 2,
        acceptance: ["Passes smoke test", "Zero warnings"],
        ownedPaths: ["src/core/"],
      },
      now,
      "99999999-9999-9999-9999-999999999999",
    );
    expect(edited.prompt).toBe("Custom worker prompt");
    expect(edited.priority).toBe(2);
    expect(edited.acceptance).toEqual(["Passes smoke test", "Zero warnings"]);
    expect(edited.ownedPaths).toEqual(["src/core/"]);
    expect(edited.startApproval?.token).toBe("99999999-9999-9999-9999-999999999999");
    expect(edited.startApproval?.expiresAt).toBe(expiresAt);
  });

  it("supports single-provider filtering, optional verifier/ownedPaths, and starter roadmap prompt", () => {
    const singleClaude = resolveAvailableModels(
      new Map([
        [
          "desktop",
          {
            serverConfig: {
              providers: [
                {
                  instanceId: "claudeAgent",
                  driver: "claudeAgent",
                  enabled: true,
                  installed: true,
                },
                { instanceId: "codex", driver: "codex", enabled: false, installed: true },
                {
                  instanceId: "antigravity",
                  driver: "antigravity",
                  enabled: true,
                  installed: false,
                },
              ],
            },
          },
        ],
      ]),
    );
    expect(singleClaude.hasMultipleProviders).toBe(false);
    expect(singleClaude.models).toEqual(["claude-fable", "claude-opus", "claude-sonnet"]);
    expect(singleClaude.defaultModel).toBe("claude-fable");
    expect(singleClaude.defaultVerifierFor("claude-fable")).toBe("claude-opus");

    const singleCodex = resolveAvailableModels(
      new Map([
        [
          "desktop",
          {
            serverConfig: {
              providers: [{ instanceId: "codex", driver: "codex", enabled: true, installed: true }],
            },
          },
        ],
      ]),
    );
    expect(singleCodex.hasMultipleProviders).toBe(false);
    expect(singleCodex.models).toEqual(["astra"]);
    expect(singleCodex.defaultVerifierFor("astra")).toBe("astra");

    const multi = resolveAvailableModels(
      new Map([
        [
          "desktop",
          {
            serverConfig: {
              providers: [
                { instanceId: "codex", driver: "codex", enabled: true, installed: true },
                {
                  instanceId: "antigravity",
                  driver: "antigravity",
                  enabled: true,
                  installed: true,
                },
              ],
            },
          },
        ],
      ]),
    );
    expect(multi.hasMultipleProviders).toBe(true);
    expect(multi.defaultModel).toBe("astra");
    expect(multi.defaultVerifierFor("astra")).toBe("gemini");

    const { decisions: _drop, ...plain } = baseTask;
    const pathlessSameProvider: RoadmapTask = {
      ...plain,
      ownedPaths: [],
      model: "astra",
      verifier: "astra",
    };
    const selfChecked: RoadmapTask = {
      ...plain,
      ownedPaths: [],
      model: "astra",
      verifier: NO_VERIFIER,
    };
    expect(autoStartIssue(pathlessSameProvider)).toBeNull();
    expect(autoStartIssue(selfChecked)).toBeNull();
    expect(autoStartIssue(pathlessSameProvider, { requireOwnedPaths: true })).toContain(
      "owned paths",
    );
    expect(
      autoStartIssue(
        { ...pathlessSameProvider, ownedPaths: ["src/"] },
        { requireCrossProviderVerifier: true },
      ),
    ).not.toBeNull();

    const now = Date.parse("2026-12-18T12:00:00.000Z");
    // Switching worker model swaps verifier to another provider when multiple providers exist.
    const swapped = withTaskSettings(
      { ...plain, model: "astra", verifier: "gemini" },
      { model: "gemini" },
      now,
      "tok-1",
      multi.models,
    );
    expect(swapped.verifier).toBe("astra");

    // Explicit same-provider or NO_VERIFIER is honored, and ownedPaths can be cleared.
    const explicitSame = withTaskSettings(
      { ...plain, model: "astra", verifier: "gemini" },
      { verifier: "astra", ownedPaths: [] },
      now,
      "tok-2",
      multi.models,
    );
    expect(explicitSame.verifier).toBe("astra");
    expect(explicitSame.ownedPaths).toEqual([]);

    const explicitNone = withTaskSettings(
      { ...plain, model: "astra", verifier: "gemini" },
      { verifier: NO_VERIFIER },
      now,
      "tok-3",
      multi.models,
    );
    expect(explicitNone.verifier).toBe(NO_VERIFIER);

    // Switching model does not override an explicit NO_VERIFIER.
    const stillNone = withTaskSettings(
      explicitNone,
      { model: "gemini" },
      now,
      "tok-4",
      multi.models,
    );
    expect(stillNone.verifier).toBe(NO_VERIFIER);

    // Starter roadmap prompt mentions the project and ROADMAP.json.
    const starter = buildStarterRoadmapPrompt("SampleApp");
    expect(starter).toContain("SampleApp");
    expect(starter).toContain("ROADMAP.json");
  });
});
