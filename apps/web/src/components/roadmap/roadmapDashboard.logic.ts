import type { ProviderDriverKind } from "@t3tools/contracts";
import { msg } from "gt-react";

import { PROVIDER_PRESENTATION } from "../usage/usageProviders";

export type RoadmapTaskStatus = "todo" | "in-progress" | "done";
export type RoadmapModelKey = "astra" | "gemini" | "claude-opus" | "claude-sonnet";

export interface RoadmapModelSpec {
  readonly key: RoadmapModelKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly instanceId: string;
  readonly model: string;
  readonly driverKind: ProviderDriverKind;
  readonly color: string;
  readonly options: Readonly<Record<string, string>>;
}

export const ROADMAP_MODELS: Readonly<Record<RoadmapModelKey, RoadmapModelSpec>> = {
  astra: {
    key: "astra",
    label: msg("GPT-6.3 Astra"),
    shortLabel: msg("Astra 6.3"),
    instanceId: "codex",
    model: "gpt-6.3-astra",
    driverKind: PROVIDER_PRESENTATION.codex.driverKind,
    color: PROVIDER_PRESENTATION.codex.color,
    options: { reasoningEffort: "high" },
  },
  gemini: {
    key: "gemini",
    label: msg("Gemini 4 Neon"),
    shortLabel: msg("Gemini 4"),
    instanceId: "antigravity",
    model: "gemini-4-neon",
    driverKind: PROVIDER_PRESENTATION.antigravity.driverKind,
    color: PROVIDER_PRESENTATION.antigravity.color,
    options: { thought_level: "medium" },
  },
  "claude-opus": {
    key: "claude-opus",
    label: msg("Claude Opus 5.5"),
    shortLabel: msg("Opus 5.5"),
    instanceId: "claudeAgent",
    model: "claude-opus-5-5",
    driverKind: PROVIDER_PRESENTATION.claude.driverKind,
    color: PROVIDER_PRESENTATION.claude.color,
    options: { effort: "high" },
  },
  "claude-sonnet": {
    key: "claude-sonnet",
    label: msg("Claude Sonnet 5.5"),
    shortLabel: msg("Sonnet 5.5"),
    instanceId: "claudeAgent",
    model: "claude-sonnet-5-5",
    driverKind: PROVIDER_PRESENTATION.claude.driverKind,
    color: PROVIDER_PRESENTATION.claude.color,
    options: { effort: "high" },
  },
};

export const ROADMAP_MODEL_ORDER: readonly RoadmapModelKey[] = [
  "astra",
  "gemini",
  "claude-opus",
  "claude-sonnet",
];

export interface RoadmapTask {
  readonly id: string;
  readonly code: string;
  /** Project display name matched against registered T3 Code projects (case-insensitive). */
  readonly projectName: string;
  readonly title: string;
  readonly scope: string;
  readonly track: string;
  readonly model: RoadmapModelKey;
  readonly verifier: RoadmapModelKey;
  /** Estimated weekly quota percentage consumed by this task (e.g. 10 = ~10%). */
  readonly estimatedQuotaPercent: number;
  readonly status: RoadmapTaskStatus;
  readonly createdAt: number;
}

const TASKS_STORAGE_KEY = "t3code:roadmap-tasks:v1";

function seed(
  code: string,
  projectName: string,
  track: string,
  title: string,
  scope: string,
  model: RoadmapModelKey,
  verifier: RoadmapModelKey,
  estimatedQuotaPercent: number,
  status: RoadmapTaskStatus = "todo",
): RoadmapTask {
  return {
    id: `seed-${code.toLowerCase()}`,
    code,
    projectName,
    track,
    title,
    scope,
    model,
    verifier,
    estimatedQuotaPercent,
    status,
    createdAt: 1797170000000,
  };
}

export const INITIAL_ROADMAP_TASKS: readonly RoadmapTask[] = [
  // Touge Brawl
  seed(
    "TB-01",
    "Touge Brawl",
    "AAA Racing Cars",
    "Kestrel First-Article AAA Studio Car Pipeline",
    "Follow .agents/skills/aaa-racing-cars/SKILL.md to bring Kestrel to AAA proportion, stance, wheel-arch fitment, recessed lamp housings, and ToonCar cel-paint parity. Verify via Smoke (Car + Garage).",
    "astra",
    "claude-opus",
    12,
    "in-progress",
  ),
  seed(
    "TB-02",
    "Touge Brawl",
    "AAA Racing Cars",
    "Ronin Drift-Spec Hero Car Overhaul",
    "Apply the approved Kestrel first-article geometry/material standard to Ronin (widebody arches, deep-dish rims, rear diffuser, brake calipers, socket fit).",
    "astra",
    "claude-opus",
    10,
  ),
  seed(
    "TB-03",
    "Touge Brawl",
    "AAA Racing Cars",
    "Bastion Brawler Hero Car Overhaul",
    "Upgrade Bastion proportions, aggressive front grille/bull-bar recess, twin side exhausts, heavy tire stance, and CarBodySpec socket alignment.",
    "astra",
    "gemini",
    10,
  ),
  seed(
    "TB-04",
    "Touge Brawl",
    "AAA Racing Cars",
    "Tanuki Kei-Truck Hero Car Overhaul",
    "Upgrade Tanuki cab proportions, bed-cage socket fit, rally lamps, and mudflap/wheel-well depth.",
    "astra",
    "gemini",
    9,
  ),
  seed(
    "TB-05",
    "Touge Brawl",
    "AAA Racing Cars",
    "Authored Parts Loader & Blender Reference Dump",
    "Implement Presentation/Parts/AuthoredParts.cs, Art/reference/<car>.obj + <car>.sockets.json exporter, and Tools/parts-sync.ps1 with PROVENANCE.csv hash checks (AUTHORED_ART.md §5a-d).",
    "astra",
    "gemini",
    11,
  ),
  seed(
    "TB-06",
    "Touge Brawl",
    "Gameplay & Economy",
    "Fix Zone 3 Rockfall EconomySim Integrity-Band Failure",
    "Resolve the open Zone 3 rockfall integrity-band failure flagged in docs/overnight/MORNING.md without altering frozen CarController handling.",
    "gemini",
    "astra",
    6,
  ),
  seed(
    "TB-07",
    "Touge Brawl",
    "Gameplay & Economy",
    "Fix Boss Rematch Stranded-Run Edge Case",
    "Ensure losing a boss rematch never strands a run or leaks into Upgrade/Shop phases (MORNING.md). Add regression check to PracticeChecks.",
    "gemini",
    "astra",
    5,
  ),
  seed(
    "TB-08",
    "Touge Brawl",
    "Gameplay & Economy",
    "Fix End-of-Run Summary for Full 5-Zone Descent",
    "Update end-of-run pages still counting legacy 3 duels to display all 5 zones, forks taken, and rival outcomes accurately.",
    "gemini",
    "claude-sonnet",
    5,
  ),
  seed(
    "TB-09",
    "Touge Brawl",
    "Gameplay & Economy",
    "Add End-to-End 5-Zone Descent Live Smoke Step",
    "Extend SmokeRun.cs with an automated full-descent smoke step verifying Zone 1 -> Zone 5 transitions, boss gates, and REP persistence.",
    "gemini",
    "astra",
    7,
  ),
  seed(
    "TB-10",
    "Touge Brawl",
    "Visuals & HUD",
    "Fix Road-Paint Glow Bleeding Through Car Shadows",
    "Fix MountainGlow center-line bleeding through ToonContactShadow and enable shadow reception on road/verge geometry (docs/overnight/INTEGRATION.md).",
    "claude-opus",
    "gemini",
    7,
  ),
  seed(
    "TB-11",
    "Touge Brawl",
    "Visuals & HUD",
    "Fix 63px Ultrawide Dim-Overlay Gap on Service/Results",
    "Fix the 2560px left-edge dim gap in HudKit / screen overlays (INTEGRATION.md) and verify with fresh smoke PNGs.",
    "claude-sonnet",
    "gemini",
    5,
  ),
  seed(
    "TB-12",
    "Touge Brawl",
    "Visuals & HUD",
    "Zone 4 (Dam) & Zone 5 (Harbor) ToonCar Lighting Polish",
    "Add dedicated Zone 4/5 render smoke captures and tune stepped headlight cones, tunnel ambient falloff, and harbor silhouette contrast.",
    "claude-opus",
    "gemini",
    9,
  ),
  seed(
    "TB-13",
    "Touge Brawl",
    "Visuals & HUD",
    "Garage & Reward Reel Part Card Thumbnail Integration",
    "Add optional Resources/PartThumbs/<part_id>.png rendering to GarageScreen.Views.cs and SlotMachineScreen.cs with SlotIcons fallback (AUTHORED_ART.md §5h).",
    "claude-sonnet",
    "astra",
    6,
  ),

  // Gloves
  seed(
    "GL-01",
    "Gloves",
    "Architecture",
    "Merge sprint/9h-w5-final-polish & Sever PowerArmGlow Edge",
    "Land/stash main-tree MetaHuman/Hair work, merge sprint/9h-w5-final-polish, remove .worktrees/sprint-9h-w1, and move PowerArmGlow.cs so analyze_module_deps.py hits 0 inverted runtime edges.",
    "gemini",
    "astra",
    7,
  ),
  seed(
    "GL-02",
    "Gloves",
    "Architecture",
    ".asmdef Migration Phases 1-3 (L1 + L2 Core)",
    "Execute Phases 1-3 of docs/audits/SUBSYSTEM_DEPENDENCY_MAP_AND_ASMDEF_PLAN.md, preserving .meta GUIDs and verifying R1 Rollback Parity + R2 Module Deps + 20/20 csproj suites.",
    "astra",
    "gemini",
    12,
  ),
  seed(
    "GL-03",
    "Gloves",
    "Architecture",
    ".asmdef Migration Phases 4-5 + CI Boundary Guard",
    "Finish Phases 4-5 of the .asmdef blueprint and add a CI check preventing any new cross-tier dependency regressions.",
    "astra",
    "gemini",
    10,
  ),
  seed(
    "GL-04",
    "Gloves",
    "Netcode & Online",
    "Multi-Machine LAN/WAN Relay Soak Harness & Telemetry",
    "Build repeatable multi-endpoint Relay soak tests + live RTT/jitter/rollback-frames diagnostic overlay (Assets/Docs/Architecture/MULTIPLAYER_ARCHITECTURE.md).",
    "astra",
    "gemini",
    11,
  ),
  seed(
    "GL-05",
    "Gloves",
    "Netcode & Online",
    "Deterministic Replay Recorder & 1-Click Desync Dumper",
    "Serialize semantic input streams + state checksums per tick so any live online desync dumps a minimal repro file runnable in NetcodeFuzzChecks.",
    "astra",
    "claude-opus",
    11,
  ),
  seed(
    "GL-06",
    "Gloves",
    "Netcode & Online",
    "Rollback Audio & VFX Re-Trigger Suppression Audit",
    "Audit hit-SFX, impact sparks, and camera impulse triggers during rollback re-simulation ticks to eliminate double-fired presentation events (0 B warm-path allocs).",
    "astra",
    "claude-sonnet",
    9,
  ),
  seed(
    "GL-07",
    "Gloves",
    "Feel & UI",
    "Training Mode Frame-Data HUD & Hitbox Visualizer",
    "Build a toggleable SF6-style frame-bar (startup/active/recovery/advantage) and contact-shell visualizer in BoxingGymPlayable.unity driven by read-only sim snapshots.",
    "claude-opus",
    "astra",
    9,
  ),
  seed(
    "GL-08",
    "Gloves",
    "Feel & UI",
    "Pre-Fight Ring Walkout & Round-Card UI Polish",
    "Polish bout intro cameras, P1/P2 corner tinting, round-start/KO banners, and post-match rematch flow without touching 60 Hz combat simulation.",
    "claude-opus",
    "gemini",
    9,
  ),
  seed(
    "GL-09",
    "Gloves",
    "Ship Prep",
    "Standalone Win64 Build & Boot-to-Bout Smoke Suite",
    "Add a repeatable Win64 player build + automated smoke test verifying Title -> BoxingGymPlayable -> AI Sparring -> Rematch with 0 exceptions and 0 warnings.",
    "gemini",
    "astra",
    7,
  ),

  // SwingClimb
  seed(
    "SC-01",
    "SwingClimb",
    "M6 Speedrun",
    "Deterministic PB & Author-Medal Ghost Racer",
    "Record compact pose/position keyframes per run into USwingClimbSaveGame and render a translucent diegetic ghost runner + live split delta on course retries.",
    "astra",
    "gemini",
    12,
  ),
  seed(
    "SC-02",
    "SwingClimb",
    "M6 Speedrun",
    "Medal Tiers (Bronze/Silver/Gold/Author) & Badges",
    "Add par times & medal thresholds to all 55 staged courses, display earned medals in SSwingClimbMenuWidget, and surface target-medal delta on SwingClimbHUD.",
    "astra",
    "claude-sonnet",
    9,
  ),
  seed(
    "SC-03",
    "SwingClimb",
    "M6 Speedrun",
    "Shareable Course Code Import/Export & Validator v2",
    "Add compressed base64 clipboard export/import for custom JSON courses in SSwingClimbLevelEditorWidget + automated grapple-reachability checks.",
    "astra",
    "gemini",
    9,
  ),
  seed(
    "SC-04",
    "SwingClimb",
    "M6 Content",
    "Author 3 Signature Gauntlet Courses + .umap Bake",
    "Build & validate 3 flagship courses (Alpine Spire, Crane Shipyard, Midnight Ice-Run) using only existing human-authored CC0 Poly Haven assets (zero generative AI).",
    "gemini",
    "claude-opus",
    9,
  ),
  seed(
    "SC-05",
    "SwingClimb",
    "M6 Content",
    "4-District Campaign Progression & Unlock Flow",
    "Organize the 48 Concept Lab + Flagship courses into 4 themed progression districts with persistent medal-count unlocks and Next Course post-finish flow.",
    "gemini",
    "astra",
    7,
  ),
  seed(
    "SC-06",
    "SwingClimb",
    "M6 Ship CI",
    "Automated Packaged Shipping Smoke CI",
    "Author Scripts/verify_m6_shipping_smoke.py running BuildCookRun Win64 Dev/Shipping + automated 4-map boot + ghost/medal persistence check at 0W / 0E.",
    "gemini",
    "astra",
    6,
  ),
  seed(
    "SC-07",
    "SwingClimb",
    "M6 Polish",
    "High-Speed Velocity Feel (Wind-Rush & Camera)",
    "Enhance 15-25 m/s sensation of speed with subtle peripheral wind-lines, pitch-shifted wind-rush layers, and optional motion-comfort toggle (0 perf regressions).",
    "claude-opus",
    "gemini",
    9,
  ),
  seed(
    "SC-08",
    "SwingClimb",
    "M6 Polish",
    "Main Menu Visual Identity & Live 3D Flyover",
    "Upgrade SSwingClimbMenuWidget typography/layout, add a slow scenic camera orbit over Lvl_SkyDocksVertPark behind the title menu, and polish medal-unlock toasts.",
    "claude-opus",
    "gemini",
    9,
  ),
  seed(
    "SC-09",
    "SwingClimb",
    "M6 Polish",
    "Accessibility & Controls Polish (Hold/Toggle, Rebinds)",
    "Wire hold-vs-toggle grapple/slide options, colorblind-safe Flow-Lock reticle palettes, and full M&K + Gamepad rebinding persistence into USwingClimbUserSettings.",
    "claude-sonnet",
    "astra",
    7,
  ),
];

function isRoadmapModelKey(value: unknown): value is RoadmapModelKey {
  return (
    value === "astra" || value === "gemini" || value === "claude-opus" || value === "claude-sonnet"
  );
}

function isRoadmapTaskStatus(value: unknown): value is RoadmapTaskStatus {
  return value === "todo" || value === "in-progress" || value === "done";
}

export function readRoadmapTasks(): readonly RoadmapTask[] {
  try {
    const raw = globalThis.localStorage?.getItem(TASKS_STORAGE_KEY);
    if (!raw) return INITIAL_ROADMAP_TASKS;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return INITIAL_ROADMAP_TASKS;
    const valid: RoadmapTask[] = [];
    for (const item of parsed) {
      if (typeof item !== "object" || item === null) continue;
      const t = item as Partial<RoadmapTask>;
      if (
        typeof t.id !== "string" ||
        typeof t.title !== "string" ||
        typeof t.projectName !== "string" ||
        !isRoadmapModelKey(t.model) ||
        !isRoadmapTaskStatus(t.status)
      ) {
        continue;
      }
      valid.push({
        id: t.id,
        code: typeof t.code === "string" ? t.code : "TASK",
        projectName: t.projectName,
        track: typeof t.track === "string" ? t.track : "General",
        title: t.title,
        scope: typeof t.scope === "string" ? t.scope : "",
        model: t.model,
        verifier: isRoadmapModelKey(t.verifier) ? t.verifier : "gemini",
        estimatedQuotaPercent:
          typeof t.estimatedQuotaPercent === "number" && Number.isFinite(t.estimatedQuotaPercent)
            ? Math.max(1, Math.min(50, Math.round(t.estimatedQuotaPercent)))
            : 8,
        status: t.status,
        createdAt: typeof t.createdAt === "number" ? t.createdAt : Date.now(),
      });
    }
    return valid.length > 0 ? valid : INITIAL_ROADMAP_TASKS;
  } catch {
    return INITIAL_ROADMAP_TASKS;
  }
}

export function saveRoadmapTasks(tasks: readonly RoadmapTask[]): void {
  try {
    globalThis.localStorage?.setItem(TASKS_STORAGE_KEY, JSON.stringify(tasks));
  } catch {
    // Ignore storage quota or private-mode errors.
  }
}

export function nextTaskStatus(status: RoadmapTaskStatus): RoadmapTaskStatus {
  if (status === "todo") return "in-progress";
  if (status === "in-progress") return "done";
  return "todo";
}

export function nextTaskCodeForProject(projectName: string, tasks: readonly RoadmapTask[]): string {
  const words = projectName
    .trim()
    .split(/\s+/)
    .filter((w) => w.length > 0);
  const prefix =
    words.length >= 2
      ? `${words[0]![0] ?? "T"}${words[1]![0] ?? "K"}`.toUpperCase()
      : (projectName.slice(0, 2) || "TK").toUpperCase();

  let maxNum = 0;
  for (const task of tasks) {
    const match = task.code.match(new RegExp(`^${prefix}-(\\d+)$`, "i"));
    if (match?.[1]) {
      maxNum = Math.max(maxNum, Number.parseInt(match[1], 10));
    }
  }
  return `${prefix}-${String(maxNum + 1).padStart(2, "0")}`;
}

export function buildTaskKickoffPrompt(task: RoadmapTask): string {
  const verifier = ROADMAP_MODELS[task.verifier];
  const lines = [
    `Task ${task.code}: ${task.title}`,
    "",
    `Scope: ${task.scope || task.title}`,
    "",
    "Operating loop:",
    "1. Read docs/T3_OPERATING_LOOP.md and this repo's canonical plan/invariants before editing.",
    "2. Keep any new or refactored runtime files <= 800 LOC.",
    "3. Run the repo's saved T3 Project Scripts (build, suites, and visual smoke where applicable) and inspect fresh screenshots for visual changes.",
    `4. Before finishing, run a read-only cross-provider verification pass via delegate_task using ${verifier.label} (${verifier.instanceId} / ${verifier.model}) to catch edge cases.`,
  ];
  return lines.join("\n");
}

export interface ProjectRoadmapSummary {
  readonly projectName: string;
  readonly total: number;
  readonly todo: number;
  readonly inProgress: number;
  readonly done: number;
}

export function summarizeByProject(
  tasks: readonly RoadmapTask[],
  projectNames: readonly string[],
): readonly ProjectRoadmapSummary[] {
  const names = [...new Set([...projectNames, ...tasks.map((t) => t.projectName)])];
  return names.map((projectName) => {
    const matching = tasks.filter(
      (task) => task.projectName.toLowerCase() === projectName.toLowerCase(),
    );
    return {
      projectName,
      total: matching.length,
      todo: matching.filter((t) => t.status === "todo").length,
      inProgress: matching.filter((t) => t.status === "in-progress").length,
      done: matching.filter((t) => t.status === "done").length,
    };
  });
}
