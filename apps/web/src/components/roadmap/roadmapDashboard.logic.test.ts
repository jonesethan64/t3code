import { describe, expect, it } from "vite-plus/test";

import {
  INITIAL_ROADMAP_TASKS,
  buildTaskKickoffPrompt,
  nextTaskCodeForProject,
  nextTaskStatus,
  summarizeByProject,
} from "./roadmapDashboard.logic";

describe("roadmapDashboard.logic", () => {
  it("seeds all three game roadmaps with valid models and cross-provider verifiers", () => {
    const summaries = summarizeByProject(INITIAL_ROADMAP_TASKS, [
      "Touge Brawl",
      "Gloves",
      "SwingClimb",
    ]);
    expect(summaries.find((s) => s.projectName === "Touge Brawl")?.total).toBe(13);
    expect(summaries.find((s) => s.projectName === "Gloves")?.total).toBe(9);
    expect(summaries.find((s) => s.projectName === "SwingClimb")?.total).toBe(9);
  });

  it("generates sequential project task codes and cycles status cleanly", () => {
    expect(nextTaskCodeForProject("Touge Brawl", INITIAL_ROADMAP_TASKS)).toBe("TB-14");
    expect(nextTaskCodeForProject("Gloves", INITIAL_ROADMAP_TASKS)).toBe("GL-10");
    expect(nextTaskCodeForProject("New Game", [])).toBe("NG-01");

    expect(nextTaskStatus("todo")).toBe("in-progress");
    expect(nextTaskStatus("in-progress")).toBe("done");
    expect(nextTaskStatus("done")).toBe("todo");
  });

  it("builds a complete kickoff prompt including operating loop and cross-provider verifier", () => {
    const task = INITIAL_ROADMAP_TASKS[1]!; // TB-02 Ronin
    const prompt = buildTaskKickoffPrompt(task);
    expect(prompt).toContain("Task TB-02: Ronin Drift-Spec Hero Car Overhaul");
    expect(prompt).toContain("docs/T3_OPERATING_LOOP.md");
    expect(prompt).toContain("Claude Opus 5.5");
  });
});
