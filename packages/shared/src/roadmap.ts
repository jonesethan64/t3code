export const roadmapRoutes = {
  astra: { instanceId: "codex", model: "gpt-6.3-astra", effortOptionId: "reasoningEffort" },
  gemini: { instanceId: "antigravity", model: "gemini-4-neon", effortOptionId: "thought_level" },
  "claude-fable": {
    instanceId: "claudeAgent",
    model: "claude-fable-5-2",
    effortOptionId: "effort",
  },
  "claude-opus": { instanceId: "claudeAgent", model: "claude-opus-5-5", effortOptionId: "effort" },
  "claude-sonnet": {
    instanceId: "claudeAgent",
    model: "claude-sonnet-5-5",
    effortOptionId: "effort",
  },
} as const;
export function roadmapRoute(key: string) {
  return Object.hasOwn(roadmapRoutes, key)
    ? roadmapRoutes[key as keyof typeof roadmapRoutes]
    : undefined;
}
export const phases = [
  "backlog",
  "ready",
  "approved",
  "queued",
  "running",
  "blocked",
  "verifying",
  "changes requested",
  "ready to merge",
  "integrated",
  "done",
  "deferred",
  "rejected",
] as const;
export type Phase = (typeof phases)[number];
export type Profile = "light" | "medium" | "heavy";
export const costs = { light: [1, 0, 1], medium: [2, 1, 2], heavy: [4, 3, 4] } as const;
export interface Report {
  commit: string;
  criteria: { criterion: string; evidence: string; passed: boolean }[];
  artifacts?: string[];
  remainingIssues: string[];
  quota?: number;
  reviews?: number;
}
export interface Workflow {
  prompt?: string;
  startApproval?: { token: string; expiresAt: string; pullRequest?: boolean };
  pullRequest?: { url: string; commit: string; baseBranch: string };
  phase?: Phase;
  reviewThreadId?: string;
  reviewBase?: string;
  requestedOperation?: Profile;
  routeAutomatically?: boolean;
  queueReason?: string;
  priority?: number;
  dependsOn?: string[];
  conflicts?: string[];
  locks?: string[];
  category?: string;
  feedback?: string;
  report?: Report;
  reviewedCommit?: string;
  approvedCommit?: string;
  integratedCommit?: string;
  note?: string;
  history?: { at: string; phase: Phase; note: string }[];
  startedAt?: string;
  finishedAt?: string;
  defect?: boolean;
  operation?: Profile;
  reservedUntil?: string;
}
export interface Job extends Workflow {
  id: string;
  title: string;
  summary: string;
  acceptance: readonly string[];
  ownedPaths: readonly string[];
  resourceProfile: Profile;
  model: string;
  verifier: string;
  effort: string;
  estimatedQuotaPercent: number;
  status: "todo" | "in-progress" | "done";
  linkedThreadId?: string | null | undefined;
}
export function phaseOf(t: Job): Phase {
  return t.phase ?? (t.status === "done" ? "done" : t.status === "todo" ? "backlog" : "running");
}
export function transition(t: Job, phase: Phase, note: string, at = new Date().toISOString()) {
  t.phase = phase;
  t.status =
    phase === "done"
      ? "done"
      : ["backlog", "ready", "approved", "queued", "deferred", "rejected"].includes(phase)
        ? "todo"
        : "in-progress";
  t.note = note;
  t.history = [...(t.history ?? []).slice(-39), { phase, note, at }];
}
export function evidenceIssue(t: Job, head: string) {
  const r = t.report;
  if (!r || !/^[a-f0-9]{40}([a-f0-9]{24})?$/.test(head) || r.commit !== head)
    return "Missing or outdated implementation report";
  if (!Array.isArray(r.remainingIssues) || r.remainingIssues.length) return "Outstanding issues";
  if (
    !t.acceptance.length ||
    !Array.isArray(r.criteria) ||
    t.acceptance.some(
      (c) =>
        !r.criteria.some(
          (item) =>
            item.criterion === c &&
            item.passed === true &&
            typeof item.evidence === "string" &&
            item.evidence.trim(),
        ),
    )
  )
    return "Missing acceptance evidence";
  if (t.reviewedCommit !== head) return "Independent review required";
  return null;
}
function clean(p: string) {
  return p
    .replaceAll("\\", "/")
    .toLowerCase()
    .replace(/^\.\//, "")
    .split(/[*?[]/)[0]!
    .replace(/\/+$/, "");
}
export function conflict(a: Job, b: Job) {
  return (
    a.conflicts?.includes(b.id) ||
    b.conflicts?.includes(a.id) ||
    !a.ownedPaths.length ||
    !b.ownedPaths.length ||
    a.ownedPaths.some((left) =>
      b.ownedPaths.some((right) => {
        const x = clean(left),
          y = clean(right);
        return (
          !x ||
          !y ||
          x === "." ||
          y === "." ||
          x === y ||
          x.startsWith(y + "/") ||
          y.startsWith(x + "/")
        );
      }),
    )
  );
}
export function holdReason(t: Job, local: readonly Job[], busy: readonly Job[]) {
  const dep = t.dependsOn?.find(
    (id) => !local.some((j) => j.id === id && phaseOf(j) === "done" && !busy.includes(j)),
  );
  if (dep) return "Waiting for " + dep;
  const owner = busy.find(
    (b) =>
      b !== t &&
      (b.locks?.some((l) => t.locks?.includes(l)) || (local.includes(b) && conflict(t, b))),
  );
  return owner ? "Conflict with " + owner.id : null;
}
export function recommendation(t: Job, all: readonly Job[], available: Record<string, number>) {
  const models = new Set([t.model, ...all.map((j) => j.model)]);
  return [...models]
    .flatMap((model) => {
      const samples = all.filter(
        (j) =>
          j.model === model &&
          j.category === t.category &&
          j.startedAt &&
          j.finishedAt &&
          j.report &&
          phaseOf(j) === "done",
      );
      const avg = (f: (j: Job) => number) =>
        samples.reduce((s, j) => s + f(j), 0) / Math.max(1, samples.length);
      const quota =
        avg((j) => j.report?.quota ?? j.estimatedQuotaPercent) || t.estimatedQuotaPercent;
      const minutes = avg((j) => (Date.parse(j.finishedAt!) - Date.parse(j.startedAt!)) / 60000);
      const firstPass = avg((j) => Number(j.report?.reviews === 1));
      const defects = avg((j) => Number(j.defect === true));
      const reviews = avg((j) => j.report?.reviews ?? 1);
      const remaining = available[model] ?? 0;
      if (remaining < quota || (model !== t.model && samples.length < 3)) return [];
      return [
        {
          model,
          count: samples.length,
          quota,
          minutes,
          firstPass,
          reviews,
          defects,
          score:
            remaining * 0.2 - quota + firstPass * 20 - defects * 50 - reviews * 2 - minutes / 60,
        },
      ];
    })
    .toSorted((a, b) => b.score - a.score);
}

export function startScope(t: Job) {
  return JSON.stringify([
    t.id,
    t.title,
    t.summary,
    t.acceptance,
    t.ownedPaths,
    t.dependsOn ?? [],
    t.conflicts ?? [],
    t.locks ?? [],
    t.feedback ?? "",
    t.model,
    t.verifier,
    t.effort,
    t.resourceProfile,
    t.estimatedQuotaPercent,
    t.routeAutomatically ?? false,
    t.priority ?? 0,
    t.category ?? "",
    // Preserve existing approval digests for tasks without a custom prompt.
    ...(t.prompt ? [t.prompt] : []),
  ]);
}
export function startIssue(t: Job) {
  if (t.status !== "todo" || phaseOf(t) !== "queued" || t.linkedThreadId)
    return "Queue an unstarted task";
  if (!t.acceptance.length) return "Add acceptance criteria";
  if (!t.ownedPaths.length) return "Add owned paths";
  if (t.model.split("-")[0] === t.verifier.split("-")[0])
    return "Choose a different verifier provider";
  return null;
}
