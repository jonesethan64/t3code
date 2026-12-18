import { createHash } from "node:crypto";
import type { ProjectId, ThreadId } from "@t3tools/contracts";
import { git } from "./roadmapHost.ts";

export interface Delivery {
  branch: string;
  baseBranch: string;
  baseCommit: string;
  review?: { thread: string; head: string };
  publishing?: string;
  url?: string;
}
export interface PublishRequest {
  projectId: ProjectId;
  threadId: ThreadId;
  cwd: string;
  branch: string;
  baseBranch: string;
  title: string;
  body: string;
  head: string;
}

export async function originKey(root: string) {
  const urls = await Promise.all([
    git(root, "remote", "get-url", "--all", "origin"),
    git(root, "remote", "get-url", "--push", "--all", "origin"),
  ]).catch(() => {
    throw Error("Configure origin before approving a PR");
  });
  if (urls.some((url) => url.includes("\n")))
    throw Error("Multiple origin URLs require manual publication");
  return createHash("sha256").update(JSON.stringify(urls)).digest("hex");
}
async function remoteHead(root: string, key: string) {
  if ((await originKey(root)) !== key) throw Error("Origin changed since approval");
  const refs = await git(root, "ls-remote", "--symref", "origin", "HEAD").catch(() => {
    throw Error("Cannot reach origin. Check network and Git credentials.");
  });
  const baseBranch = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(refs)?.[1];
  const baseCommit = /^([0-9a-f]{40,64})\s+HEAD$/m.exec(refs)?.[1];
  if (!baseBranch || !baseCommit) throw Error("Origin has no default branch");
  return { baseBranch, baseCommit };
}
export async function prepareDelivery(root: string, key: string, id: string): Promise<Delivery> {
  const base = await remoteHead(root, key);
  try {
    await git(
      root,
      "fetch",
      "--no-tags",
      "--no-write-fetch-head",
      "origin",
      "refs/heads/" + base.baseBranch,
    );
    await git(root, "rev-parse", "--verify", base.baseCommit + "^{commit}");
  } catch {
    throw Error("Cannot fetch origin default branch");
  }
  return { ...base, branch: "t3/roadmap-" + id };
}

export async function checkDelivery(dir: string, key: string, d: Delivery, head: string) {
  if ((await remoteHead(dir, key)).baseBranch !== d.baseBranch)
    throw Error("Remote default branch changed. Reapprove this task.");
  for (const setting of [
    "branch." + d.branch + ".pushRemote",
    "branch." + d.branch + ".remote",
    "remote.pushDefault",
  ]) {
    const remote = await git(dir, "config", "--get", setting).catch(() => "");
    if (remote && remote !== "origin") throw Error("Unexpected push remote");
  }
  if (await git(dir, "config", "--get-all", "remote.origin.push").catch(() => ""))
    throw Error("Custom push refspec requires manual publication");
  if (
    (await git(dir, "branch", "--show-current")) !== d.branch ||
    (await git(dir, "status", "--porcelain")) ||
    (await git(dir, "rev-parse", "HEAD")) !== head
  )
    throw Error("Reviewed worktree changed");
  await git(dir, "merge-base", "--is-ancestor", d.baseCommit, head);
  if (await git(dir, "rev-list", "--merges", d.baseCommit + ".." + head))
    throw Error("Unexpected merge commits");
  const paths = await git(dir, "diff", "--name-only", "--no-renames", "-z", d.baseCommit, head);
  if (!paths || paths.split("\0").includes("ROADMAP.json"))
    throw Error("Empty diff or roadmap changes");
}
