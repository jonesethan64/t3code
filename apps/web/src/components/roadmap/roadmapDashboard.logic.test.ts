import { describe, expect, it } from "vite-plus/test";

import {
  buildPmRolePrompt,
  buildTaskKickoffPrompt,
  countDocumentTasks,
  createEmptyRoadmapDocument,
  nextTaskIdForDocument,
  nextTaskStatus,
  parseRoadmapDocument,
  serializeRoadmapDocument,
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
    );
    expect(kickoff).toContain("Task SC-01: Deterministic PB Ghost Racer");
    expect(kickoff).toContain("Gemini 4 Neon");
    expect(kickoff).toContain("ROADMAP.json");

    const pmPrompt = buildPmRolePrompt({
      isPortfolio: false,
      projectName: "Gloves",
      projectPaths: [{ name: "Gloves", workspaceRoot: "C:\\Users\\jones\\Gloves" }],
      paceSummary: [],
      userInstruction: "Audit recent commits.",
    });
    expect(pmPrompt).toContain("Project Manager & Audit Agent for Gloves");
    expect(pmPrompt).toContain("t3_thread_launch");
  });
});
