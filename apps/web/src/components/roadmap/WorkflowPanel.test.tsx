import { TaskActions } from "./TaskActions";
import {
  buildTaskKickoffPrompt,
  formatPriority,
  withTaskSettings,
  withStartDecision,
  withTriageDecision,
  scheduled,
  autoStartIssue,
} from "./roadmapDashboard.logic";
import { quickActionInstruction } from "./roadmapDashboard.logic";
import { renderToStaticMarkup } from "react-dom/server";
import { it, expect, vi } from "vite-plus/test";
import { ReviewInbox, WorkflowPanel } from "./WorkflowPanel";
import { createEmptyRoadmapDocument, type RoadmapTask } from "./roadmapDashboard.logic";
vi.mock("gt-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("gt-react")>()),
  useGT: () => (parts: TemplateStringsArray) => parts.join(""),
  useMessages: () => (x: unknown) => (typeof x === "string" ? x : "label"),
  T: ({ children }: { children: React.ReactNode }) => children,
  Var: ({ children }: { children: React.ReactNode }) => children,
}));
const task: RoadmapTask = {
  id: "R-1",
  title: "Visual review",
  status: "in-progress",
  phase: "ready to merge",
  model: "astra",
  effort: "high",
  verifier: "gemini",
  resourceProfile: "medium",
  summary: "Scene",
  acceptance: ["Frame captured"],
  ownedPaths: ["scene"],
  estimatedQuotaPercent: 8,
  reviewedCommit: "a".repeat(40),
  report: {
    commit: "a".repeat(40),
    criteria: [{ criterion: "Frame captured", evidence: "test passed", passed: true }],
    artifacts: ["https://example.org/frame.png", "javascript:bad"],
    remainingIssues: [],
  },
};
it("renders the approved revision and evidence without unsafe artifact links", () => {
  const html = renderToStaticMarkup(
    <WorkflowPanel
      task={task}
      activity="completed"
      hold={null}
      change={async () => {}}
      all={[task]}
      quota={{ astra: 45 }}
    />,
  );
  expect(html).toContain("test passed");
  expect(html).toContain('href="https://example.org/frame.png"');
  expect(html).not.toContain('href="javascript:');
  expect(html).toContain("aaaaaaaaa");
});
it("puts resumed work and missing workers in the inbox while leaving settled deliveries out", () => {
  const doc = createEmptyRoadmapDocument("demo");
  const tasks = [
    task,
    { ...task, id: "resumed", status: "done" as const, phase: "done" as const },
    { ...task, id: "settled", status: "done" as const, phase: "done" as const },
  ];
  const html = renderToStaticMarkup(
    <ReviewInbox
      doc={{ ...doc, milestones: [{ ...doc.milestones[0]!, tasks }] }}
      activity={(t) => (t.id === "resumed" ? "active" : "missing")}
      onSelect={() => {}}
    />,
  );
  expect(html).toContain("resumed");
  expect(html).toContain("R-1");
  expect(html).not.toContain("settled");
});

it("edits scheduled settings without extending the start window", () => {
  const ready = { ...task, status: "todo" as const, phase: "backlog" as const };
  expect(autoStartIssue(ready)).toBeNull();
  const first = withStartDecision(ready, "first", 100);
  const changed = withTaskSettings(first, { model: "gemini", effort: "xhigh" }, 101, "second");
  expect(changed.startApproval?.pullRequest).toBe(true);
  expect(changed.verifier).toBe("astra");
  expect(changed.startApproval?.token).toBe("second");
  expect(changed.startApproval?.expiresAt).toBe(first.startApproval?.expiresAt);
  expect(scheduled(changed, 102)).toBe(true);
  expect(scheduled(withStartDecision(changed, null, 103), 104)).toBe(false);
  const render = (item: RoadmapTask) =>
    renderToStaticMarkup(
      <TaskActions
        task={item}
        now={102}
        live={false}
        pending={false}
        hold={null}
        ask={() => {}}
        remove={() => {}}
        update={async () => true}
        decide={() => {}}
        kickOff={() => {}}
      />,
    );
  expect(render(ready)).toContain("Auto-start");
  expect(render(ready)).toContain("Kick off");
  expect(render(ready)).toContain("Edit prompt");
  const edited = withTaskSettings(changed, { prompt: "Custom instructions" }, 102, "third");
  expect(edited.startApproval?.expiresAt).toBe(first.startApproval?.expiresAt);
  expect(edited.startApproval?.token).toBe("third");
  expect(buildTaskKickoffPrompt(edited)).toContain("Custom instructions");
  expect(
    withTaskSettings(edited, { prompt: edited.summary }, 103, "fourth").prompt,
  ).toBeUndefined();
  expect(render(changed)).toContain("Cancel auto-start");
  expect(quickActionInstruction("expand", "demo", 30)).toContain("30 NEW tasks per project");
  expect(quickActionInstruction("expand", "demo", 30)).toContain("Never create startApproval");

  // Triage decisions (Approve / Defer / Reject) & priority ++ / --
  const staged = withTriageDecision(ready, "approved", 105);
  expect(staged.phase).toBe("approved");
  expect(staged.startApproval).toBeUndefined();
  expect(scheduled(staged, 106)).toBe(false);
  const bumped = withTaskSettings(changed, { priority: 2 }, 105, "fifth");
  expect(bumped.priority).toBe(2);
  expect(formatPriority(bumped.priority)).toBe("++");
  expect(formatPriority(1)).toBe("+");
  expect(formatPriority(-1)).toBe("-");
  expect(formatPriority(-2)).toBe("--");
  expect(bumped.startApproval?.token).toBe("fifth");
  expect(withTriageDecision(ready, "deferred", 105).phase).toBe("deferred");
  expect(withTriageDecision(ready, "rejected", 105).phase).toBe("rejected");
  const triageHtml = renderToStaticMarkup(
    <TaskActions
      task={ready}
      now={102}
      live={false}
      pending={false}
      hold={null}
      ask={() => {}}
      remove={() => {}}
      update={async () => true}
      triage={() => {}}
      decide={() => {}}
      kickOff={() => {}}
    />,
  );
  expect(triageHtml).toContain("Approve");
  expect(triageHtml).toContain("Defer");
  expect(triageHtml).toContain("Reject");
  expect(triageHtml).toContain("++");
  expect(triageHtml).toContain("--");
});
