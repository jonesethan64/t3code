import { describe, expect, it } from "vite-plus/test";

import type { RoadmapMilestone, RoadmapTask } from "./roadmapDashboard.logic";
import {
  buildProjectDependencyGraph,
  computeDependencyWaves,
  computeTaskNeighborhood,
  detectTaskConflict,
  wouldCreateDependencyCycle,
} from "./taskDependencyGraph.logic";

function makeTask(overrides: Partial<RoadmapTask> & { id: string }): RoadmapTask {
  return {
    title: `Task ${overrides.id}`,
    summary: `Summary for ${overrides.id}`,
    acceptance: ["Passes tests"],
    ownedPaths: [`src/${overrides.id}.ts`],
    model: "claude-opus",
    effort: "medium",
    resourceProfile: "light",
    verifier: "gemini",
    estimatedQuotaPercent: 8,
    status: "todo",
    phase: "queued",
    category: "core",
    ...overrides,
  };
}

describe("taskDependencyGraph.logic", () => {
  it("assigns topological waves across multi-hop chains and handles cycles safely", () => {
    const waves = computeDependencyWaves(
      ["A", "B", "C", "D", "X", "Y"],
      [
        { fromId: "A", toId: "B" },
        { fromId: "B", toId: "C" },
        { fromId: "A", toId: "D" },
        { fromId: "C", toId: "D" },
        // Cycle X <-> Y
        { fromId: "X", toId: "Y" },
        { fromId: "Y", toId: "X" },
      ],
    );

    expect(waves.get("A")).toBe(0);
    expect(waves.get("B")).toBe(1);
    expect(waves.get("C")).toBe(2);
    expect(waves.get("D")).toBe(3);
    // Cyclic nodes fall back gracefully instead of hanging or disappearing.
    expect(waves.get("X")).toBe(4);
    expect(waves.get("Y")).toBe(4);
  });

  it("detects dependency cycles before linking two tasks", () => {
    const tasks = [
      makeTask({ id: "T-1" }),
      makeTask({ id: "T-2", dependsOn: ["T-1"] }),
      makeTask({ id: "T-3", dependsOn: ["T-2"] }),
    ];

    expect(wouldCreateDependencyCycle("T-1", "T-1", tasks)).toBe(true);
    expect(wouldCreateDependencyCycle("T-1", "T-3", tasks)).toBe(true);
    expect(wouldCreateDependencyCycle("T-2", "T-3", tasks)).toBe(true);
    expect(wouldCreateDependencyCycle("T-3", "T-1", tasks)).toBe(false);
  });

  it("traces transitive upstream/downstream chains and direct conflict links", () => {
    const tDone = makeTask({ id: "EX-85", status: "done", phase: "done" });
    const t82 = makeTask({ id: "EX-82", category: "core" });
    const t83 = makeTask({ id: "EX-83", category: "core", dependsOn: ["EX-82"] });
    const t97 = makeTask({
      id: "EX-97",
      category: "core",
      status: "in-progress",
      phase: "running",
      dependsOn: ["EX-85"],
    });
    const t99 = makeTask({
      id: "EX-99",
      category: "core",
      dependsOn: ["EX-83", "EX-97"],
      conflicts: ["EX-91"],
    });
    const t91 = makeTask({ id: "EX-91", category: "ui" });

    const milestone: RoadmapMilestone = {
      id: "m1",
      title: "M1: Core",
      goal: "Ship vertical slice",
      tasks: [tDone, t82, t83, t97, t99, t91],
    };

    // Hide completed EX-85 from visible list just like Active filter does.
    const visible = [t82, t83, t97, t99, t91].map((task) => ({ task, milestone }));
    const graph = buildProjectDependencyGraph({
      milestones: [milestone],
      visibleEntries: visible,
      busyTasks: [t97],
      now: Date.parse("2026-12-18T12:00:00.000Z"),
      axis: "category",
      sortKey: "smart",
      sortDir: "desc",
      paceDeltaMap: {},
      hasLivePace: false,
      paceOnly: false,
      preferredModel: "auto",
    });

    expect(graph.maxWave).toBe(2);
    expect(graph.itemById.get("EX-82")?.wave).toBe(0);
    expect(graph.itemById.get("EX-97")?.wave).toBe(0);
    expect(graph.itemById.get("EX-83")?.wave).toBe(1);
    expect(graph.itemById.get("EX-99")?.wave).toBe(2);
    // EX-85 was satisfied externally.
    expect(graph.itemById.get("EX-97")?.externalDeps).toEqual([
      { id: "EX-85", satisfied: true, title: "Task EX-85" },
    ]);
    // Edge from running EX-97 -> EX-99 is marked active.
    expect(
      graph.dependencyEdges.find((e) => e.fromId === "EX-97" && e.toId === "EX-99")?.state,
    ).toBe("active");
    // Explicit conflict between EX-99 and EX-91 is captured once.
    expect(graph.conflictEdges).toHaveLength(1);
    expect(graph.conflictEdges[0]).toMatchObject({
      aId: "EX-91",
      bId: "EX-99",
      reason: "explicit",
    });

    const hood = computeTaskNeighborhood("EX-83", graph.dependencyEdges, graph.conflictEdges);
    expect([...hood.upstreamIds]).toEqual(["EX-82"]);
    expect([...hood.downstreamIds]).toEqual(["EX-99"]);
    expect([...hood.conflictIds]).toEqual([]);

    const hood99 = computeTaskNeighborhood("EX-99", graph.dependencyEdges, graph.conflictEdges);
    expect([...hood99.upstreamIds].toSorted()).toEqual(["EX-82", "EX-83", "EX-97"]);
    expect([...hood99.conflictIds]).toEqual(["EX-91"]);
  });

  it("detects explicit conflicts, shared locks, and overlapping owned paths without false positives on empty paths", () => {
    const emptyA = makeTask({ id: "E-1", ownedPaths: [] });
    const emptyB = makeTask({ id: "E-2", ownedPaths: [] });
    expect(detectTaskConflict(emptyA, emptyB)).toBeNull();

    const lockA = makeTask({ id: "L-1", locks: ["audio-bank"] });
    const lockB = makeTask({ id: "L-2", locks: ["audio-bank"] });
    expect(detectTaskConflict(lockA, lockB)).toEqual({
      reason: "lock",
      sharedLabels: ["audio-bank"],
    });

    const pathA = makeTask({ id: "P-1", ownedPaths: ["src/core/"] });
    const pathB = makeTask({ id: "P-2", ownedPaths: ["src/core/parser.ts"] });
    expect(detectTaskConflict(pathA, pathB)?.reason).toBe("path");
  });
});
