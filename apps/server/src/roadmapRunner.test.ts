import { registerStarts, readLedger, ticketMatches } from "./roadmapApprovals.ts";
import { randomUUID } from "node:crypto";
import { describe, it, expect } from "vite-plus/test";
import { mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ProjectId, type OrchestrationV2ThreadShell as Shell } from "@t3tools/contracts";
import { holdReason, evidenceIssue, type Job } from "@t3tools/shared/roadmap";
import { saveRoadmap } from "./roadmapStore.ts";
import { git, admission, type Config } from "./roadmapHost.ts";
import { tick } from "./roadmapRunner.ts";
import type { ThreadLaunchInput } from "./orchestration-v2/ThreadLaunchService.ts";

const job: Job = {
  id: "A",
  title: "test",
  summary: "test",
  prompt: "Do the work.\nCheck it twice.",
  status: "todo",
  phase: "queued",
  model: "astra",
  verifier: "gemini",
  effort: "high",
  resourceProfile: "light",
  ownedPaths: ["src/ui"],
  acceptance: ["works"],
  estimatedQuotaPercent: 4,
};
const host = { cpu: 10, ram: 30, gpu: 5, diskGB: 40, vramMB: 1000, processes: [], at: "" };
const cfg: Config = {
  projects: {},
  capacity: [10, 6, 10],
  windows: [],
  quota: { astra: 30, gemini: 30 },
  expiresAt: "2099-01-01",
  minDiskGB: 0,
  maxCpu: 101,
  maxRam: 101,
};
describe("roadmap operations", () => {
  it("rejects stale updates to an existing snapshot", async () => {
    const root = await mkdtemp(join(tmpdir(), "t3-cas-"));
    try {
      const path = join(root, "ROADMAP.json");
      const data = JSON.stringify({ version: 1, milestones: [] });
      await saveRoadmap(path, null, data);
      const results = await Promise.allSettled(
        [1, 2].map((n) => saveRoadmap(path, data, data + " ".repeat(n))),
      );
      expect(results.map((r) => r.status)).toEqual(["fulfilled", "rejected"]);
      expect(await readFile(path, "utf8")).toBe(data + " ");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
  it("blocks overlapping work, dependency gaps, stale proof and overnight windows", () => {
    const other = { ...job, id: "B", ownedPaths: ["SRC\\ui\\a.ts"] };
    expect(holdReason(job, [job, other], [other])).toContain("B");
    expect(holdReason({ ...job, dependsOn: ["Z"] }, [], [])).toContain("Z");
    expect(
      evidenceIssue(
        {
          ...job,
          reviewedCommit: "b".repeat(40),
          report: { commit: "a".repeat(40), criteria: [], remainingIssues: [] },
        },
        "b".repeat(40),
      ),
    ).toContain("outdated");
    expect(
      admission(
        { ...cfg, windows: [{ days: [1], start: "21:00", end: "06:00", mode: "exclusive" }] },
        host,
        [],
        "light",
        new Date(2026, 0, 6, 2),
      ),
    ).toBe("exclusive");
    expect(
      admission(
        cfg,
        host,
        [
          { ...job, operation: "heavy" },
          { ...job, operation: "heavy" },
        ],
        "medium",
      ),
    ).toBeTruthy();
  });
  it.each(["local", "master", "main"])(
    "reviews and delivers the exact worker commit (%s)",
    async (target) => {
      const pr = target !== "local";
      const temp = await mkdtemp(join(tmpdir(), "t3-queue-"));
      try {
        const root = join(temp, "repo"),
          worker = join(temp, "worker"),
          review = join(temp, "review"),
          file = join(root, "ROADMAP.json"),
          config = join(temp, "config.json");
        await git(temp, "init", "-b", "main", root);
        const commit = () =>
          git(
            root,
            "-c",
            "user.name=Test",
            "-c",
            "user.email=test@example.org",
            "commit",
            "--allow-empty",
            "-m",
            "seed",
          );
        await commit();
        const tip = await git(root, "rev-parse", "HEAD");
        if (pr) {
          const remote = join(temp, "origin.git");
          await git(temp, "init", "--bare", "-b", target, remote);
          await git(root, "remote", "add", "origin", remote);
          await git(root, "push", "origin", "HEAD:refs/heads/" + target);
          await commit();
        }
        const published: string[] = [];
        await writeFile(file, JSON.stringify({ version: 1, milestones: [{ tasks: [job] }] }));
        await writeFile(
          config,
          JSON.stringify({
            ...cfg,
            projects: {
              [root]: {
                priority: 1,
                mode: "assisted",
                allowedTasks: ["A"],
                target: "main",
                gate: [process.execPath, "-e", "process.exit(0)"],
              },
            },
          }),
        );
        const approvals = join(temp, "approvals.json");
        const id = ProjectId.make("test");
        const launches: ThreadLaunchInput[] = [];
        const shells = new Map<string, Shell>();
        let pressure = false;
        const step = async (custom = true) => {
          await tick(
            custom ? config : undefined,
            [{ id, workspaceRoot: root }],
            async (key) => shells.get(key) ?? null,
            async (input) => {
              launches.push(input);
            },
            approvals,
            async () => ({ ...host, at: new Date().toISOString(), ram: pressure ? 99 : 10 }),
            async (req) => {
              expect(req.baseBranch).toBe(target);
              expect(req.cwd).toBe(worker);
              published.push(req.head);
              return "https://example.org/pull/1";
            },
          );
          return JSON.parse(await readFile(file, "utf8")).milestones[0].tasks[0] as Job;
        };
        const complete = (input: ThreadLaunchInput, dir: string) =>
          shells.set(input.threadId!, {
            projectId: id,
            worktreePath: dir,
            status: "completed",
            providerInstanceId: input.modelSelection.instanceId,
          } as Shell);
        expect((await step()).phase).toBe("queued");
        expect(launches).toHaveLength(0);
        const t = {
          ...job,
          startApproval: {
            pullRequest: pr,
            token: randomUUID(),
            expiresAt: new Date(Date.now() + 86400000).toISOString(),
          },
        };
        const contents = JSON.stringify({ version: 1, milestones: [{ tasks: [t] }] });
        await writeFile(file, contents);
        await registerStarts(approvals, root, contents, { ...cfg, ids: ["A"] });
        const ledger = await readLedger(approvals);
        expect(ticketMatches(ledger, root, { ...t, title: "changed" })).toBe(false);
        expect(ticketMatches(ledger, root, t)).toBe(true);
        expect(ticketMatches(ledger, root, { ...t, prompt: "changed" })).toBe(false);
        pressure = true;
        expect((await step(false)).queueReason).toBe("Host under pressure");
        expect(launches).toHaveLength(0);
        const revoked = JSON.stringify({ version: 1, milestones: [{ tasks: [job] }] });
        await registerStarts(approvals, root, revoked, { ...cfg, ids: ["A"] });
        expect(ticketMatches(await readLedger(approvals), root, t)).toBe(false);
        await registerStarts(approvals, root, contents, { ...cfg, ids: ["A"] });
        pressure = false;
        expect((await step(false)).phase).toBe("running");
        expect(ticketMatches(await readLedger(approvals), root, t)).toBe(false);
        expect((await step()).phase).toBe("blocked");
        expect(launches).toHaveLength(1);
        const launch = launches[0]!;
        expect(launch.runtimeMode).toBe("full-access");
        expect(launch.initialMessage?.text).toContain(job.prompt!);
        expect(launch.modelSelection.options).toEqual([{ id: "reasoningEffort", value: "high" }]);
        expect(launch.workspaceStrategy).toMatchObject({ baseRef: tip });
        if (pr) {
          const branch = launch.workspaceStrategy.branch!;
          await git(root, "worktree", "add", "-b", branch, worker, tip);
          await writeFile(join(worker, "feature.txt"), "feature");
          await git(worker, "add", "feature.txt");
        } else await git(root, "worktree", "add", "--detach", worker, "HEAD");
        await git(
          worker,
          "-c",
          "user.name=Test",
          "-c",
          "user.email=test@example.org",
          "commit",
          "--allow-empty",
          "-m",
          "feature",
        );
        const head = await git(worker, "rev-parse", "HEAD");
        complete(launches[0]!, worker);
        expect((await step()).phase).toBe("blocked");
        const put = async (dir: string, name: string, data: unknown) =>
          writeFile(
            await git(dir, "rev-parse", "--path-format=absolute", "--git-path", name),
            JSON.stringify(data),
          );
        await put(worker, "t3-report.json", {
          commit: head,
          criteria: [{ criterion: "works", passed: true, evidence: "test output" }],
          remainingIssues: [],
        });
        expect((await step()).phase).toBe("verifying");
        expect(launches[1]?.runtimeMode).toBe("full-access");
        await git(root, "worktree", "add", "--detach", review, head);
        complete(launches[1]!, review);
        await put(review, "t3-review.json", { commit: head, passed: true });
        if (pr) {
          const extra = join(worker, "unreviewed.txt");
          await writeFile(extra, "unreviewed");
          expect((await step(false)).phase).toBe("blocked");
          expect(published).toHaveLength(0);
          await rm(extra);
        }
        expect((await step(false)).phase).toBe("ready to merge");
        expect((await step()).phase).toBe("ready to merge");
        expect(await git(root, "rev-parse", "HEAD")).not.toBe(head);
        if (pr) {
          expect(published).toEqual([head]);
          expect((await step(false)).pullRequest?.baseBranch).toBe(target);
          expect(published).toHaveLength(1);
          const thread = launch.threadId!;
          shells.set(thread, {
            ...shells.get(thread)!,
            pullRequests: [
              {
                url: "https://example.org/pull/1",
                snapshot: {
                  baseBranch: target,
                  headBranch: launch.workspaceStrategy.branch,
                  state: "merged",
                },
              },
            ],
          } as unknown as Shell);
          expect((await step(false)).phase).toBe("done");
          return;
        }
        const doc = JSON.parse(await readFile(file, "utf8"));
        doc.milestones[0].tasks[0].approvedCommit = head;
        await writeFile(file, JSON.stringify(doc));
        expect((await step()).phase).toBe("integrated");
        expect((await step()).phase).toBe("done");
        expect(await git(root, "rev-parse", "HEAD")).toBe(head);
      } finally {
        await rm(temp, { recursive: true, force: true });
      }
    },
    90000,
  );

  it("enforces pace-gated auto-queue, holds tasks with open decisions, and reconciles missing worktrees", async () => {
    const temp = await mkdtemp(join(tmpdir(), "t3-pace-"));
    try {
      const root = join(temp, "repo"),
        file = join(root, "ROADMAP.json"),
        config = join(temp, "config.json"),
        approvals = join(temp, "approvals.json");
      await git(temp, "init", "-b", "main", root);
      await git(
        root,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "--allow-empty",
        "-m",
        "GL-91 already merged fix",
      );
      const id = ProjectId.make("test");
      const launches: ThreadLaunchInput[] = [];
      const blockedMerged: Job = {
        ...job,
        id: "GL-91",
        status: "in-progress",
        phase: "blocked",
        linkedThreadId: "missing-thread",
      };
      const token = randomUUID();
      const expiresAt = new Date(Date.now() + 86400000).toISOString();
      const paceJob: Job = {
        ...job,
        id: "GL-92",
        startApproval: { token, expiresAt },
      };
      const seedDoc = JSON.stringify({
        version: 1,
        milestones: [{ tasks: [blockedMerged, paceJob] }],
      });
      await writeFile(file, seedDoc);
      await registerStarts(approvals, root, seedDoc, {
        ids: ["GL-92"],
        capacity: [10, 6, 10],
        windows: [],
        quota: { astra: 30, gemini: 30 },
        paceOnly: true,
        paceDelta: { astra: -4, gemini: 10 },
      });
      await writeFile(
        config,
        JSON.stringify({
          ...cfg,
          paceOnly: true,
          paceDelta: { astra: -4, gemini: 10 },
          projects: {
            [root]: {
              priority: 1,
              mode: "manual",
              target: "main",
              allowedTasks: ["GL-91", "GL-92"],
            },
          },
        }),
      );
      const runTick = async (useConfig = true) => {
        await tick(
          useConfig ? config : undefined,
          [{ id, workspaceRoot: root }],
          async () => null,
          async (input) => {
            launches.push(input);
          },
          approvals,
          async () => host,
        );
        return JSON.parse(await readFile(file, "utf8")).milestones[0].tasks as Job[];
      };

      // First tick: GL-91 auto-reconciles to done from commit prefix; GL-92 held by paceOnly (-4 <= 0).
      let tasks = await runTick(true);
      expect(tasks[0]?.phase).toBe("done");
      expect(tasks[0]?.note).toContain("Auto-reconciled");
      expect(tasks[1]?.queueReason).toContain("pace delta");
      expect(launches).toHaveLength(0);

      // Adding an open decision blocks approval registration (startIssue rejects open decisions).
      const docWithDecision = JSON.parse(await readFile(file, "utf8"));
      docWithDecision.milestones[0].tasks[1].decisions = [
        { id: "d1", question: "Pick camera angle", options: ["Close", "Wide"] },
      ];
      await writeFile(file, JSON.stringify(docWithDecision));
      await expect(
        registerStarts(approvals, root, JSON.stringify(docWithDecision), {
          ids: ["GL-92"],
          capacity: [10, 6, 10],
          windows: [],
          quota: { astra: 30, gemini: 30 },
        }),
      ).rejects.toThrow("Invalid approval");

      // Answer the decision, re-register with positive paceDelta -> launches & injects Creative Direction.
      docWithDecision.milestones[0].tasks[1].decisions[0].answer = "Close";
      const token2 = randomUUID();
      docWithDecision.milestones[0].tasks[1].startApproval = { token: token2, expiresAt };
      const readyDoc = JSON.stringify(docWithDecision);
      await writeFile(file, readyDoc);
      await registerStarts(approvals, root, readyDoc, {
        ids: ["GL-92"],
        capacity: [10, 6, 10],
        windows: [],
        quota: { astra: 30, gemini: 30 },
        paceOnly: true,
        paceDelta: { astra: 12, gemini: 10 },
      });
      tasks = await runTick(false);
      expect(tasks[1]?.phase).toBe("running");
      expect(launches).toHaveLength(1);
      expect(launches[0]?.initialMessage?.text).toContain("Creative Direction (Owner Decisions):");
      expect(launches[0]?.initialMessage?.text).toContain("Close");
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 60000);

  it("pauses and resumes queue dispatch and respects manual queueOrder without breaking approvals", async () => {
    const temp = await mkdtemp(join(tmpdir(), "t3-pause-order-"));
    try {
      const root = join(temp, "repo"),
        file = join(root, "ROADMAP.json"),
        approvals = join(temp, "approvals.json");
      await git(temp, "init", "-b", "main", root);
      await git(
        root,
        "-c",
        "user.name=Test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "--allow-empty",
        "-m",
        "seed",
      );
      const id = ProjectId.make("test");
      const expiresAt = new Date(Date.now() + 86400000).toISOString();
      const first: Job = {
        ...job,
        id: "Q-1",
        title: "High priority second in manual order",
        priority: 2,
        queueOrder: 2,
        ownedPaths: ["src/a"],
        startApproval: { token: randomUUID(), expiresAt },
      };
      const second: Job = {
        ...job,
        id: "Q-2",
        title: "Lower priority first in manual order",
        priority: 0,
        queueOrder: 1,
        ownedPaths: ["src/b"],
        startApproval: { token: randomUUID(), expiresAt },
      };
      const docJson = JSON.stringify({
        version: 1,
        milestones: [{ tasks: [first, second] }],
      });
      await writeFile(file, docJson);
      await registerStarts(approvals, root, docJson, {
        ids: ["Q-1", "Q-2"],
        capacity: [10, 6, 10],
        windows: [],
        quota: { astra: 30, gemini: 30 },
        paused: true,
      });

      const launches: ThreadLaunchInput[] = [];
      const runTick = async () => {
        await tick(
          undefined,
          [{ id, workspaceRoot: root }],
          async () => null,
          async (input) => {
            launches.push(input);
          },
          approvals,
          async () => host,
        );
        return JSON.parse(await readFile(file, "utf8")) as {
          queuePaused?: boolean;
          milestones: { tasks: Job[] }[];
        };
      };

      // While paused, nothing launches and queuePaused + queueReason are reflected.
      let doc = await runTick();
      expect(doc.queuePaused).toBe(true);
      expect(launches).toHaveLength(0);
      expect(doc.milestones[0]?.tasks[0]?.queueReason).toBe("Queue paused");
      expect(doc.milestones[0]?.tasks[1]?.queueReason).toBe("Queue paused");

      // Reordering queueOrder alone preserves approval tickets.
      const ledger = await readLedger(approvals);
      expect(ticketMatches(ledger, root, { ...first, queueOrder: 1 })).toBe(true);
      expect(ticketMatches(ledger, root, { ...second, queueOrder: 2 })).toBe(true);

      // Resume via registerStarts with ids: [] keeps all existing tickets intact.
      const currentRaw = await readFile(file, "utf8");
      await registerStarts(approvals, root, currentRaw, {
        ids: [],
        capacity: [10, 6, 10],
        windows: [],
        quota: { astra: 30, gemini: 30 },
        paused: false,
      });
      doc = await runTick();
      expect(doc.queuePaused).toBeUndefined();
      expect(launches).toHaveLength(1);
      // Q-2 had queueOrder: 1 so it launches ahead of Q-1 (priority: 2, queueOrder: 2).
      expect(launches[0]?.title).toContain("Q-2");
      expect(doc.milestones[0]?.tasks[1]?.phase).toBe("running");
      expect(doc.milestones[0]?.tasks[1]?.queueOrder).toBeUndefined();
      expect(doc.milestones[0]?.tasks[0]?.queueReason).toBeUndefined();
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }, 60000);
});
