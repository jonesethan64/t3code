import { replacePm, visibleChats } from "./pmVisibility";
import { describe, expect, it } from "vite-plus/test";
import type { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import {
  buildPmRolePrompt,
  buildTaskKickoffPrompt,
  countDocumentTasks,
  createEmptyRoadmapDocument,
  workerActivity,
  nextTaskIdForDocument,
  parseRoadmapDocument,
  serializeRoadmapDocument,
  type RoadmapLinkedThreadState,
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
