import { replacePm, usePmThreads, useShowPmChats } from "./pmVisibility";
import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentProject } from "@t3tools/client-runtime/state/shell";
import {
  EnvironmentId,
  ProviderInstanceId,
  ThreadId,
  type ModelSelection,
} from "@t3tools/contracts";
import { useNavigate } from "@tanstack/react-router";
import { T, useGT, useMessages, Var } from "gt-react";
import {
  ArrowUpRightIcon,
  BotIcon,
  ClipboardCheckIcon,
  EraserIcon,
  GitBranchPlusIcon,
  GaugeIcon,
  MessageCircleIcon,
  PlusIcon,
  RefreshCwIcon,
  SaveIcon,
  SendIcon,
} from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { useComposerDraftStore } from "../../composerDraftStore";
import { newMessageId, newThreadId } from "../../lib/utils";
import {
  TextFieldDictationCover,
  TextFieldSpeechControls,
  useTextFieldSpeech,
} from "../../speech/useTextFieldSpeech";
import { useAtomValue } from "@effect/atom-react";
import { useQuietThreadShell } from "../../state/entities";
import { environmentThreadShells, threadEnvironment } from "../../state/threads";
import { useOrchestrationCommand } from "../../state/use-orchestration-command";
import ChatView from "../ChatView";
import { BackgroundThreadContext } from "../chat/backgroundThread";
import { ComposerHandleContext } from "../../composerHandleContext";
import { Button } from "../ui/button";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { toastManager } from "../ui/toast";
import type { BurndownSeries } from "../usage/usageBurndown.logic";
import type {
  ActivePcModeResolution,
  PcResourceSettings,
  ResourceCost,
} from "./roadmapResources.logic";
import {
  PORTFOLIO_PM_SCOPE,
  ROADMAP_EFFORT_LABELS,
  ROADMAP_EFFORT_ORDER,
  ROADMAP_MODELS,
  ROADMAP_MODEL_ORDER,
  buildPmLiveTelemetryHeader,
  buildPmRolePrompt,
  isRoadmapModelKey,
  modelOptionsForEffort,
  quickActionInstruction,
  readPmEffortMap,
  readPmModelMap,
  savePmEffortMap,
  savePmModelMap,
  type PmQuickAction,
  type RoadmapEffortLevel,
  type RoadmapModelKey,
} from "./roadmapDashboard.logic";

export function RoadmapPmPane({
  activeProject,
  allProjects,
  paceSummary,
  pcStatus,
  pendingPrompt,
  availableModels,
  onClearPendingPrompt,
  onSyncRoadmaps,
}: {
  /** Null when viewing "All Projects" (uses Portfolio PM). */
  readonly activeProject: EnvironmentProject | null;
  readonly allProjects: readonly EnvironmentProject[];
  readonly paceSummary: readonly BurndownSeries[];
  readonly pcStatus: {
    readonly activeMode: ActivePcModeResolution;
    readonly runningUsage: ResourceCost;
    readonly settings: PcResourceSettings;
  };
  readonly pendingPrompt: string | null;
  readonly availableModels?: readonly RoadmapModelKey[];
  readonly onClearPendingPrompt: () => void;
  readonly onSyncRoadmaps: () => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const navigate = useNavigate();
  const startThreadTurn = useOrchestrationCommand(threadEnvironment.startTurn, {
    reportFailure: false,
  });

  const [pmThreads, setPmThreads] = usePmThreads();
  const [showPm, setShowPm] = useShowPmChats();
  const [pmModels, setPmModels] =
    useState<Readonly<Record<string, RoadmapModelKey>>>(readPmModelMap);
  const [pmEfforts, setPmEfforts] =
    useState<Readonly<Record<string, RoadmapEffortLevel>>>(readPmEffortMap);
  const [initialDraft, setInitialDraft] = useState("");
  const [batchSize, setBatchSize] = useState(20);
  const [sending, setSending] = useState(false);
  const initialTextareaRef = useRef<HTMLTextAreaElement | null>(null);

  const isPortfolio = activeProject === null;
  const scopeKey = isPortfolio
    ? PORTFOLIO_PM_SCOPE
    : `${activeProject.environmentId}:${activeProject.id}`;
  const modelPool =
    availableModels && availableModels.length > 0 ? availableModels : ROADMAP_MODEL_ORDER;
  const defaultPmModel: RoadmapModelKey = modelPool.includes("gemini")
    ? "gemini"
    : (modelPool[0] ?? "gemini");
  const selectedPmModel: RoadmapModelKey = pmModels[scopeKey] ?? defaultPmModel;
  const pmModelOptions = modelPool.includes(selectedPmModel)
    ? modelPool
    : [selectedPmModel, ...modelPool];
  const selectedPmEffort: RoadmapEffortLevel =
    pmEfforts[scopeKey] ?? ROADMAP_MODELS[selectedPmModel].defaultEffort;
  const hostProject = activeProject ?? allProjects[0] ?? null;
  const storedRef = pmThreads[scopeKey] ?? null;

  const scopedRef =
    storedRef !== null
      ? scopeThreadRef(
          EnvironmentId.make(storedRef.environmentId),
          ThreadId.make(storedRef.threadId),
        )
      : null;
  const threadShell = useQuietThreadShell(scopedRef);
  const allThreadShells = useAtomValue(environmentThreadShells.threadShellsAtom);
  const threadExists = storedRef !== null && threadShell !== null;
  const pmThreadIds = new Set(
    Object.values(pmThreads).map((ref) => `${ref.environmentId}:${ref.threadId}`),
  );
  const allPmUpdatedSignature = allThreadShells
    .filter((s) => pmThreadIds.has(`${s.environmentId}:${s.id}`))
    .map((s) => `${s.id}:${s.updatedAt ?? ""}`)
    .toSorted()
    .join("|");

  const syncComposerSelection = (modelKey: RoadmapModelKey, effort: RoadmapEffortLevel) => {
    if (!threadExists || scopedRef === null) return;
    const spec = ROADMAP_MODELS[modelKey];
    useComposerDraftStore.getState().setModelSelection(
      scopedRef,
      {
        instanceId: ProviderInstanceId.make(spec.instanceId),
        model: spec.model,
        options: modelOptionsForEffort(modelKey, effort),
      },
      { replaceOptions: true },
    );
  };

  const setSelectedPmModel = (nextModel: RoadmapModelKey) => {
    const nextMap: Record<string, RoadmapModelKey> = { ...pmModels, [scopeKey]: nextModel };
    setPmModels(nextMap);
    savePmModelMap(nextMap);
    syncComposerSelection(nextModel, selectedPmEffort);
  };

  const setSelectedPmEffort = (nextEffort: RoadmapEffortLevel) => {
    const nextMap: Record<string, RoadmapEffortLevel> = { ...pmEfforts, [scopeKey]: nextEffort };
    setPmEfforts(nextMap);
    savePmEffortMap(nextMap);
    syncComposerSelection(selectedPmModel, nextEffort);
  };

  // Auto-sync ROADMAP.json whenever ANY PM agent thread updates.
  const lastUpdatedRef = useRef<string | null>(null);
  const triggerSync = useEffectEvent(() => {
    onSyncRoadmaps();
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reloads ROADMAP.json when any embedded PM thread updates
  useEffect(() => {
    if (allPmUpdatedSignature && allPmUpdatedSignature !== lastUpdatedRef.current) {
      if (lastUpdatedRef.current !== null) {
        triggerSync();
      }
      lastUpdatedRef.current = allPmUpdatedSignature;
    }
  }, [allPmUpdatedSignature]);

  const sendToPm = async (userInstruction: string, forceNew = false) => {
    if (sending || hostProject === null) return;
    setSending(true);
    try {
      const modelSpec = ROADMAP_MODELS[selectedPmModel];
      const modelSelection: ModelSelection = {
        instanceId: ProviderInstanceId.make(modelSpec.instanceId),
        model: modelSpec.model,
        options: modelOptionsForEffort(selectedPmModel, selectedPmEffort),
      };
      const managedProjects = isPortfolio
        ? allProjects.map((p) => ({ name: p.title, workspaceRoot: p.workspaceRoot }))
        : [{ name: hostProject.title, workspaceRoot: hostProject.workspaceRoot }];

      const pmTitle = isPortfolio ? "Portfolio PM & Auditor" : `${hostProject.title} PM & Auditor`;
      const useExisting = !forceNew && threadExists && storedRef !== null;
      const targetThreadId = useExisting ? ThreadId.make(storedRef.threadId) : newThreadId();
      const outgoingText = useExisting
        ? `${buildPmLiveTelemetryHeader({ paceSummary, pcStatus })}\n\n${userInstruction}`
        : buildPmRolePrompt({
            isPortfolio,
            projectName: hostProject.title,
            projectPaths: managedProjects,
            paceSummary,
            pcStatus,
            userInstruction,
          });

      const result = await startThreadTurn({
        environmentId: hostProject.environmentId,
        input: {
          threadId: targetThreadId,
          message: {
            messageId: newMessageId(),
            role: "user",
            text: outgoingText,
            attachments: [],
          },
          modelSelection,
          titleSeed: pmTitle,
          runtimeMode: "full-access",
          interactionMode: "default",
          ...(useExisting
            ? {}
            : {
                bootstrap: {
                  createThread: {
                    projectId: hostProject.id,
                    title: pmTitle,
                    modelSelection,
                    runtimeMode: "full-access",
                    interactionMode: "default",
                    branch: null,
                    worktreePath: null,
                    createdAt: new Date().toISOString(),
                  },
                },
              }),
        },
      });

      if (result._tag === "Failure") {
        toastManager.add({
          type: "error",
          title: gt`Could not message PM agent`,
        });
        return;
      }

      if (!useExisting) {
        setPmThreads((prev) =>
          replacePm(prev, scopeKey, {
            environmentId: hostProject.environmentId,
            threadId: targetThreadId,
            projectId: hostProject.id,
          }),
        );
      }
    } finally {
      setSending(false);
    }
  };

  const stagePmPrompt = (instruction: string) => {
    const trimmed = instruction.trim();
    if (!trimmed) return;
    if (threadExists && scopedRef !== null) {
      const store = useComposerDraftStore.getState();
      const existing = (store.draftsByThreadKey[scopedThreadKey(scopedRef)]?.prompt ?? "").trim();
      const nextText = existing
        ? `${existing}\n\n${trimmed}`
        : `${buildPmLiveTelemetryHeader({ paceSummary, pcStatus })}\n\n${trimmed}\n`;
      store.setPrompt(scopedRef, nextText);
      return;
    }
    setInitialDraft((prev) => {
      const existing = prev.trim();
      return existing ? `${existing}\n\n${trimmed}` : trimmed;
    });
  };

  const dispatchPendingPrompt = useEffectEvent((prompt: string) => {
    void Promise.resolve().then(() => {
      onClearPendingPrompt();
      stagePmPrompt(prompt);
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- stages a queued task question into the PM draft composer without auto-sending
  useEffect(() => {
    if (!pendingPrompt) return;
    dispatchPendingPrompt(pendingPrompt);
  }, [pendingPrompt]);

  const activeComposerDraft = useComposerDraftStore((state) =>
    scopedRef ? (state.draftsByThreadKey[scopedThreadKey(scopedRef)]?.prompt ?? "") : "",
  );
  const hasDraftText = threadExists
    ? activeComposerDraft.trim().length > 0
    : initialDraft.trim().length > 0;

  const clearDraftText = () => {
    if (threadExists && scopedRef !== null) {
      useComposerDraftStore.getState().setPrompt(scopedRef, "");
      return;
    }
    setInitialDraft("");
  };

  const initialSpeech = useTextFieldSpeech({
    environmentId: hostProject?.environmentId ?? EnvironmentId.make("local"),
    projectId: hostProject?.id ?? null,
    ownerKey: `roadmap:pm-init:${scopeKey}`,
    label: isPortfolio ? gt`Portfolio PM` : gt`${{ project: activeProject.title }} PM`,
    text: initialDraft,
    textareaRef: initialTextareaRef,
    onTextChange: setInitialDraft,
    disabled: sending || hostProject === null || threadExists,
  });

  // Never auto-send: every quick action stages text into the composer so the user confirms first.
  const handleQuickAction = (action: PmQuickAction) => {
    const label = isPortfolio ? "each registered project" : (hostProject?.title ?? "this project");
    stagePmPrompt(quickActionInstruction(action, label, batchSize));
  };

  const openInMainView = () => {
    if (!storedRef) return;
    void navigate({
      to: "/$environmentId/$threadId",
      params: {
        environmentId: storedRef.environmentId,
        threadId: storedRef.threadId,
      },
    });
  };

  const resetPmThread = () => {
    setPmThreads((prev) => replacePm(prev, scopeKey));
  };

  return (
    <aside className="flex min-h-0 w-full flex-col border-t border-border bg-card/20 lg:w-[400px] lg:shrink-0 lg:border-t-0 lg:border-l xl:w-[440px]">
      {/* PM Pane Header */}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border px-3 py-2">
        <div className="flex min-w-0 items-center gap-2">
          <BotIcon className="size-4 shrink-0 text-foreground" />
          <div className="min-w-0">
            <div className="truncate text-xs font-medium text-foreground">
              {isPortfolio ? (
                <T>Portfolio PM &amp; Auditor</T>
              ) : (
                gt`${{ project: activeProject.title }} PM & Auditor`
              )}
            </div>
            <div className="truncate text-3xs text-muted-foreground">
              <T>Drafts wait for your confirmation before sending</T>
            </div>
          </div>
        </div>

        <div className="flex shrink-0 items-center gap-1">
          <Select
            value={selectedPmModel}
            onValueChange={(value) => {
              if (isRoadmapModelKey(value)) {
                setSelectedPmModel(value);
              }
            }}
          >
            <SelectTrigger
              aria-label={gt`PM agent model`}
              size="compact"
              variant="ghost"
              className="w-auto min-w-0"
            >
              <SelectValue>{m(ROADMAP_MODELS[selectedPmModel].shortLabel)}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {pmModelOptions.map((key) => (
                <SelectItem key={key} value={key}>
                  {m(ROADMAP_MODELS[key].label)}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Select
            value={selectedPmEffort}
            onValueChange={(value) => {
              if (value === "low" || value === "medium" || value === "high" || value === "xhigh") {
                setSelectedPmEffort(value);
              }
            }}
          >
            <SelectTrigger
              aria-label={gt`PM agent effort level`}
              size="compact"
              variant="ghost"
              className="w-auto min-w-0"
            >
              <SelectValue>{m(ROADMAP_EFFORT_LABELS[selectedPmEffort])}</SelectValue>
            </SelectTrigger>
            <SelectPopup align="end" alignItemWithTrigger={false}>
              {ROADMAP_EFFORT_ORDER.map((level) => (
                <SelectItem key={level} value={level}>
                  {m(ROADMAP_EFFORT_LABELS[level])}
                </SelectItem>
              ))}
            </SelectPopup>
          </Select>
          <Button
            size="icon-xs"
            variant="ghost"
            onClick={onSyncRoadmaps}
            aria-label={gt`Reload ROADMAP.json from disk`}
          >
            <RefreshCwIcon className="size-3.5" />
          </Button>
          {threadExists ? (
            <>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={openInMainView}
                aria-label={gt`Open PM thread in full view`}
              >
                <ArrowUpRightIcon className="size-3.5" />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                onClick={resetPmThread}
                aria-label={gt`Start fresh PM thread`}
              >
                <PlusIcon className="size-3.5" />
              </Button>
            </>
          ) : null}
        </div>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-3 pt-2 text-xs">
        <label className="flex cursor-pointer items-center gap-1.5 text-muted-foreground">
          <input
            type="checkbox"
            checked={showPm}
            onChange={(event) => setShowPm(event.currentTarget.checked)}
          />
          <T>Show PM in sidebar</T>
        </label>
        <div className="flex items-center gap-1.5">
          <select
            aria-label={gt`New tasks per project`}
            className="rounded border bg-background px-1 py-0.5 text-xs"
            value={batchSize}
            onChange={(e) => setBatchSize(Number(e.currentTarget.value))}
          >
            {[5, 10, 20, 30, 50].map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
          <Button
            size="xs"
            variant="outline"
            disabled={sending || !hostProject}
            onClick={() => handleQuickAction("expand")}
          >
            <T>
              Grow (<Var>{batchSize}</Var>)
            </T>
          </Button>
        </div>
      </div>

      {/* Quick Action Chips (Stage Only — Never Auto-Send) + Clear Draft */}
      <div className="flex shrink-0 flex-wrap items-center gap-1.5 border-b border-border/60 px-3 py-2">
        <Button
          size="xs"
          variant="secondary"
          disabled={sending || hostProject === null}
          onClick={() => handleQuickAction("discuss")}
        >
          <MessageCircleIcon className="size-3" />
          <T>Voice discuss</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={sending || hostProject === null}
          onClick={() => handleQuickAction("audit")}
        >
          <ClipboardCheckIcon className="size-3" />
          <T>Audit</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={sending || hostProject === null}
          onClick={() => handleQuickAction("split-goal")}
        >
          <GitBranchPlusIcon className="size-3" />
          <T>Split</T>
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={sending || hostProject === null}
          onClick={() => handleQuickAction("plan-today")}
        >
          <GaugeIcon className="size-3" />
          <T>Plan today</T>
        </Button>
        {threadExists ? (
          <Button
            size="xs"
            variant="ghost"
            disabled={sending || hostProject === null}
            onClick={() => handleQuickAction("save-memory")}
          >
            <SaveIcon className="size-3" />
            <T>Memory</T>
          </Button>
        ) : null}
        {hasDraftText ? (
          <Button
            size="xs"
            variant="ghost"
            onClick={clearDraftText}
            className="ms-auto text-muted-foreground hover:text-foreground"
            title={gt`Clear staged text in the PM composer`}
          >
            <EraserIcon className="size-3" />
            <T>Clear text</T>
          </Button>
        ) : null}
      </div>

      {/* Embedded real T3 Code ChatView or Start Card */}
      {threadExists && storedRef !== null && scopedRef !== null ? (
        <div className="flex min-h-0 flex-1 flex-col">
          <BackgroundThreadContext value>
            <ComposerHandleContext value={null}>
              <ChatView
                environmentId={EnvironmentId.make(storedRef.environmentId)}
                threadId={ThreadId.make(storedRef.threadId)}
                routeKind="server"
                embedded={{
                  hostRef: scopedRef,
                  openToolDiff: () => {},
                  runShellCommand: () => {},
                }}
              />
            </ComposerHandleContext>
          </BackgroundThreadContext>
        </div>
      ) : (
        <div className="flex flex-1 flex-col justify-between gap-3 p-4">
          <div className="flex flex-1 flex-col items-center justify-center gap-2.5 text-center">
            <BotIcon className="size-8 text-muted-foreground/60" />
            <div className="space-y-1">
              <p className="text-xs font-medium text-foreground">
                {isPortfolio ? (
                  <T>Start your Portfolio PM &amp; Audit Agent</T>
                ) : (
                  gt`Start ${{ project: activeProject.title }} PM & Audit Agent`
                )}
              </p>
              <p className="max-w-xs text-3xs text-muted-foreground">
                <T>
                  Click a quick action above to pre-fill the prompt below, add any extra notes, and
                  send in one turn.
                </T>
              </p>
            </div>
          </div>

          <form
            onSubmit={(event) => {
              event.preventDefault();
              const text = initialDraft.trim();
              if (!text) return;
              setInitialDraft("");
              void sendToPm(text);
            }}
            className="space-y-2 rounded-xl border border-border bg-background/60 p-2.5"
          >
            <TextFieldDictationCover speech={initialSpeech} inset="flush">
              <textarea
                ref={initialTextareaRef}
                rows={4}
                value={initialDraft}
                onChange={(event) => setInitialDraft(event.target.value)}
                onKeyDown={(event) => {
                  if ((event.metaKey || event.ctrlKey) && event.key === "Enter") {
                    event.preventDefault();
                    const text = initialDraft.trim();
                    if (!text || sending || hostProject === null) return;
                    setInitialDraft("");
                    void sendToPm(text);
                  }
                }}
                placeholder={gt`Dictate or type instructions for the PM Agent, or click Voice discuss above...`}
                className="w-full resize-none bg-transparent text-xs text-foreground outline-none placeholder:text-muted-foreground"
              />
            </TextFieldDictationCover>
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <TextFieldSpeechControls
                  speech={initialSpeech}
                  disabled={sending || hostProject === null}
                />
                <span className="text-4xs text-muted-foreground">
                  <T>Ctrl+Enter to send</T>
                </span>
              </div>
              <div className="flex items-center gap-1.5">
                {initialDraft.trim() ? (
                  <Button
                    type="button"
                    size="xs"
                    variant="ghost"
                    onClick={() => setInitialDraft("")}
                  >
                    <EraserIcon className="size-3" />
                    <T>Clear</T>
                  </Button>
                ) : null}
                <Button
                  type="submit"
                  size="xs"
                  variant="default"
                  disabled={sending || hostProject === null || !initialDraft.trim()}
                >
                  <SendIcon className="size-3" />
                  <T>Start PM thread</T>
                </Button>
              </div>
            </div>
          </form>
        </div>
      )}
    </aside>
  );
}
