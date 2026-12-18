# Roadmap automation

## Sidebar and task review

Open Roadmap. In the PM panel, **Show PM chats in sidebar** controls both portfolio and project PM chats on this client. The default is off. Resetting the PM keeps its previous thread hidden. Turn the switch on to find old conversations. A client can only identify chats it has recorded. Hiding a chat does not archive or stop it.

Select a task's phase to open its controls. Add acceptance criteria, paths, dependencies, conflicts, named locks shared across projects, a category and a priority. Use commas between paths or IDs. A missing path list reserves the entire project. Queueing alone leaves the task waiting for approval. Direct kickoff prepares a draft in the client. A draft does not reserve host capacity.

Open the review inbox for missing workers, resumed work and decisions. Inspect test evidence and HTTPS artifact links. Enter feedback one requirement per line and select the reopen checkbox to start another iteration. Reopening clears old approval and evidence. Check that a waiting worker has actually stopped before replacing it.

## Grow the queue and approve starts

Select **Grow queue** in the PM panel. Choose 5, 10, 20, 30 or 50 new tasks per project. Review the proposed message, add priorities if needed and send it. This requests a planning pass. The PM checks existing work and may propose fewer tasks if the code does not support the full target. Portfolio scope applies the requested count to each registered project.

Use **Auto-start** beside **Kick off** on a task, or select several eligible tasks and approve them together. Choose the worker, effort, PC load and independent reviewer on each card. Changing those settings refreshes a pending approval without extending its original deadline. Select **Cancel auto-start** to withdraw it before dispatch. **Burndown** opens provider usage. **Back to tasks** returns to your list.

Each approval is for one implementation start within 24 hours, including an independent review after the worker produces evidence. Editing the brief invalidates the approval. The host stores a separate one-use record, so writing a queued task into the repository alone cannot launch it. Approval requires both workspace write and orchestration permissions. T3 must be running, but the Roadmap tab may be closed.

By default the latest approval snapshots the dashboard PC schedule, capacity and model quota allowances for the host. Missing usage data falls back to a 25% planning allowance per model. These are estimates, not live provider reservations. Revoke and approve again to refresh settings after a change. The scheduler checks current machine pressure and active work every pass. New approvals authorize publication after independent review. Older approvals retain their original local behavior. Cancel and approve again to switch an unstarted task to PR delivery.

## Pull requests

The host reads the current default branch from origin and fetches its tip for an isolated task branch. Local-only commits stay out of the PR. A missing or unreachable remote holds the task. After matching the implementation and review commits, the host checks the clean worktree and destination, then uses T3's Git service to push the branch and open a PR. The URL appears on the card and is linked to the worker. A merged PR snapshot completes the task. No automatic merge is performed. If publication fails, inspect the named branch and existing PRs in the worker before finishing manually. Push hooks requiring confirmation need manual attention. The local integration modes below apply only to jobs without PR delivery.

## Optional host policy

For custom limits or integration gates, use a trusted, access-controlled JSON file outside repositories. Set T3_ROADMAP_CONFIG to its absolute path in the server process environment and restart that server. An example for PowerShell is below.

```powershell
$env:T3_ROADMAP_CONFIG = 'C:\Users\you\roadmap-host.json'
```

Copy the example below and replace the project key with its exact registered workspace root. Set a future UTC expiry and explicitly list the IDs that may start. A custom policy restricts dashboard approvals further. Without it, dashboard-approved work uses the defaults above. To pause dispatch, revoke pending approvals or use a policy with an empty project list. Removing an ID stops new dispatch for it and does not cancel a running thread.

```json
{
  "expiresAt": "2026-01-01T00:00:00Z",
  "capacity": [10, 6, 10],
  "maxCpu": 90,
  "maxRam": 85,
  "minDiskGB": 15,
  "windows": [
    { "days": [1, 2, 3, 4, 5], "start": "18:00", "end": "00:00", "mode": "light-only" },
    { "days": [0, 6], "start": "12:00", "end": "14:00", "mode": "exclusive" }
  ],
  "quota": {
    "astra": 30,
    "gemini": 25,
    "claude-opus": 15,
    "claude-sonnet": 10,
    "claude-fable": 10
  },
  "projects": {
    "C:\\Projects\\Example": {
      "priority": 2,
      "allowedTasks": ["EX-01"],
      "target": "main",
      "mode": "assisted",
      "gate": ["node", "scripts/regression.mjs"],
      "push": false,
      "cleanup": false
    }
  }
}
```

The scheduler runs after server startup, then waits 20 seconds between passes. Host background policy applies. A long gate can delay a pass. Each pass dispatches at most one worker or integration. The policy reloads on each pass. Host windows use local time, Sunday 0 through Saturday 6. The capacity vector is CPU, GPU and RAM in profile units. Configured host windows and quotas are separate from browser preferences. The host samples CPU, RAM, disk on the first project volume, selected build processes and NVIDIA GPU/VRAM when available. Optional maxGpu and minFreeVramMB require GPU telemetry for non-light admissions. Operation requests reserve a profile for ten minutes. They are cooperative and cannot suspend a process. Set quota allowances per model for a UTC day, accounting for shared provider pools and other workloads. Reported or estimated usage is deducted for tracked tasks. Reopened tasks can lose historical usage. The scheduler uses the selected worker model and effort. Insufficient quota holds the task.

## Delivery

Workers use a separate Git worktree and full-access mode. For a manually launched worker, write a JSON file at the path returned by `git rev-parse --git-path t3-report.json` in the implementation checkout.

```json
{
  "commit": "<full HEAD>",
  "criteria": [
    { "criterion": "<exact criterion>", "passed": true, "evidence": "<test and result>" }
  ],
  "remainingIssues": [],
  "artifacts": ["https://example.org/capture.png"],
  "quota": 3
}
```

The independent provider reviews the same commit in its own checkout and writes `{"commit":"<full HEAD>","passed":true,"findings":[]}` at the path returned by `git rev-parse --git-path t3-review.json`. The host checks thread state, provider identity, commits and evidence fields. Humans should inspect evidence quality. JSON reports are not signed attestations.

- **Manual** waits for the reviewed commit to appear on the target branch through your own integration process.
- **Assisted** waits for approval of the reviewed commit. Revoke before integration to withdraw it.
- **Autonomous** runs the configured gate without a per-commit click. Restrict it to trusted code and explicitly allowed tasks. Anyone with access to the roadmap or workers can influence the queue. The gate executes in the implementation checkout with host permissions.

Assisted and autonomous integration require an executable and arguments in gate, the correct checked-out target, clean trees except for the shared roadmap and a fast-forward. Divergence requires an updated implementation and fresh review. Push optionally sends the reviewed SHA to origin. Cleanup only attempts clean worktrees without ignored files. No force push or forced removal is used.

The roadmap stores operational state and telemetry. Keep it out of worker commits. Dashboard and scheduler updates compare their last snapshot before replacing the file. External editors and PM shell writes do not participate in that serialization. Run one host per workspace.
