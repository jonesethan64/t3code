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
    category: "combat",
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
    const tDone = makeTask({ id: "GL-85", status: "done", phase: "done" });
    const t82 = makeTask({ id: "GL-82", category: "combat" });
    const t83 = makeTask({ id: "GL-83", category: "combat", dependsOn: ["GL-82"] });
    const t97 = makeTask({
      id: "GL-97",
      category: "combat",
      status: "in-progress",
      phase: "running",
      dependsOn: ["GL-85"],
    });
    const t99 = makeTask({
      id: "GL-99",
      category: "combat",
      dependsOn: ["GL-83", "GL-97"],
      conflicts: ["GL-91"],
    });
    const t91 = makeTask({ id: "GL-91", category: "feel" });

    const milestone: RoadmapMilestone = {
      id: "m1",
      title: "M1: Core",
      goal: "Ship vertical slice",
      tasks: [tDone, t82, t83, t97, t99, t91],
    };

    // Hide completed GL-85 from visible list just like Active filter does.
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
    expect(graph.itemById.get("GL-82")?.wave).toBe(0);
    expect(graph.itemById.get("GL-97")?.wave).toBe(0);
    expect(graph.itemById.get("GL-83")?.wave).toBe(1);
    expect(graph.itemById.get("GL-99")?.wave).toBe(2);
    // GL-85 was satisfied externally.
    expect(graph.itemById.get("GL-97")?.externalDeps).toEqual([
      { id: "GL-85", satisfied: true, title: "Task GL-85" },
    ]);
    // Edge from running GL-97 -> GL-99 is marked active.
    expect(
      graph.dependencyEdges.find((e) => e.fromId === "GL-97" && e.toId === "GL-99")?.state,
    ).toBe("active");
    // Explicit conflict between GL-99 and GL-91 is captured once.
    expect(graph.conflictEdges).toHaveLength(1);
    expect(graph.conflictEdges[0]).toMatchObject({
      aId: "GL-91",
      bId: "GL-99",
      reason: "explicit",
    });

    const hood = computeTaskNeighborhood("GL-83", graph.dependencyEdges, graph.conflictEdges);
    expect([...hood.upstreamIds]).toEqual(["GL-82"]);
    expect([...hood.downstreamIds]).toEqual(["GL-99"]);
    expect([...hood.conflictIds]).toEqual([]);

    const hood99 = computeTaskNeighborhood("GL-99", graph.dependencyEdges, graph.conflictEdges);
    expect([...hood99.upstreamIds].toSorted()).toEqual(["GL-82", "GL-83", "GL-97"]);
    expect([...hood99.conflictIds]).toEqual(["GL-91"]);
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

    const pathA = makeTask({ id: "P-1", ownedPaths: ["Assets/Scripts/Combat/"] });
    const pathB = makeTask({ id: "P-2", ownedPaths: ["Assets/Scripts/Combat/Hitbox.cs"] });
    expect(detectTaskConflict(pathA, pathB)?.reason).toBe("path");
  });
});
