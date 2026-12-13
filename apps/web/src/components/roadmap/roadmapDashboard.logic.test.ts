import { describe, expect, it } from "vite-plus/test";
import type { ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";

import {
  buildPmRolePrompt,
  buildTaskKickoffPrompt,
  countDocumentTasks,
  createEmptyRoadmapDocument,
  getLinkedThreadCompletionToken,
  nextTaskIdForDocument,
  nextTaskStatus,
  parseRoadmapDocument,
  reconcileFinishedRoadmapTasks,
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
    expect(nextTaskStatus("todo")).toBe("in-progress");
    expect(nextTaskStatus("in-progress")).toBe("done");
    expect(nextTaskStatus("done")).toBe("todo");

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

  it("auto-flips in-progress tasks when their linked worker thread finishes without fighting manual re-opens", () => {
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

    // Draft / running / waiting / failed threads must NOT auto-complete.
    expect(getLinkedThreadCompletionToken(makeThread())).toBeNull();
    expect(
      getLinkedThreadCompletionToken(
        makeThread({
          latestRun: {
            runId: "run-1" as RunId,
            status: "running",
            requestedAt: null,
            startedAt: null,
            completedAt: null,
            assistantMessageId: null,
          },
          runtime: {
            status: "running",
            activeRunId: "run-1" as RunId,
            providerInstanceId: "codex" as ProviderInstanceId,
            providerName: null,
            lastError: null,
            updatedAt: "2026-12-13T19:00:00.000Z",
          },
        }),
      ),
    ).toBeNull();
    expect(
      getLinkedThreadCompletionToken(
        makeThread({
          latestRun: {
            runId: "run-1" as RunId,
            status: "completed",
            requestedAt: null,
            startedAt: null,
            completedAt: "2026-12-13T19:05:00.000Z",
            assistantMessageId: null,
          },
          hasPendingApprovals: true,
        }),
      ),
    ).toBeNull();
    expect(
      getLinkedThreadCompletionToken(
        makeThread({
          latestRun: {
            runId: "run-1" as RunId,
            status: "failed",
            requestedAt: null,
            startedAt: null,
            completedAt: "2026-12-13T19:05:00.000Z",
            assistantMessageId: null,
          },
        }),
      ),
    ).toBeNull();

    // Completed & idle thread returns a stable run token.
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
    expect(getLinkedThreadCompletionToken(completedThread)).toBe("run:run-4");

    const doc = parseRoadmapDocument(
      JSON.stringify({
        version: 1,
        projectName: "SwingClimb",
        vision: "",
        updatedAt: "2026-12-13T19:00:00.000Z",
        milestones: [
          {
            id: "m1",
            title: "M6.0",
            goal: "Audit",
            tasks: [
              {
                id: "SC-11",
                title: "Movement Audit",
                summary: "",
                acceptance: [],
                ownedPaths: [],
                model: "astra",
                effort: "high",
                resourceProfile: "medium",
                verifier: "gemini",
                estimatedQuotaPercent: 11,
                status: "in-progress",
                linkedThreadId: "thread-1",
              },
            ],
          },
        ],
      }),
      "SwingClimb",
    )!;

    const threadsById = new Map<string, RoadmapLinkedThreadState>([["thread-1", completedThread]]);
    const ack = new Map<string, string>();
    const first = reconcileFinishedRoadmapTasks({
      doc,
      threadsById,
      acknowledgedTokens: ack,
      projectKey: "env:sc",
    });
    expect(first.completedTasks).toHaveLength(1);
    expect(first.nextDoc.milestones[0]?.tasks[0]?.status).toBe("done");

    // If user manually re-opens the task without starting a new run, acknowledged token prevents fighting them.
    ack.set("env:sc:SC-11", first.completedTasks[0]!.token);
    const second = reconcileFinishedRoadmapTasks({
      doc,
      threadsById,
      acknowledgedTokens: ack,
      projectKey: "env:sc",
    });
    expect(second.completedTasks).toHaveLength(0);
    expect(second.nextDoc.milestones[0]?.tasks[0]?.status).toBe("in-progress");
  });
});
