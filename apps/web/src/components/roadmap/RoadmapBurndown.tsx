import { useState } from "react";
import { T } from "gt-react";
import { ArrowLeftIcon, RefreshCwIcon } from "lucide-react";
import { makeWindow } from "@t3tools/shared/usageFormat";
import { useUsage } from "../../state/usage";
import { UsageBurndownSection } from "../usage/UsageBurndown";
import { readUsagePagePreferences } from "../usage/usagePagePreferences";
import { WorkspacePageContainer } from "../WorkspacePageContainer";
import { ScrollArea } from "../ui/scroll-area";
import { Button } from "../ui/button";

export function RoadmapBurndown({ now, back }: { now: number; back: () => void }) {
  const [period] = useState(() => makeWindow(30, undefined, "day"));
  const [hidden] = useState(() => new Set(readUsagePagePreferences().hiddenProviders));
  const usage = useUsage(period, null, hidden);
  return (
    <ScrollArea className="min-h-0 min-w-0 flex-1" observeContent>
      <WorkspacePageContainer width="wide">
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button size="xs" variant="outline" onClick={back}>
              <ArrowLeftIcon className="size-3.5" />
              <T>Back to tasks</T>
            </Button>
            <Button
              size="xs"
              variant="ghost"
              disabled={usage.isPending}
              onClick={() => void usage.refresh()}
            >
              <RefreshCwIcon className="size-3.5" />
              <T>Refresh usage</T>
            </Button>
          </div>
          {usage.isPartial && (
            <p className="text-xs text-muted-foreground">
              <T>Some environments have not reported usage yet.</T>
            </p>
          )}
          <UsageBurndownSection
            selectedEnvironmentIds={null}
            hiddenProviders={hidden}
            now={now}
            daily={(usage.shown?.merged ?? usage.merged).daily}
          />
        </div>
      </WorkspacePageContainer>
    </ScrollArea>
  );
}
