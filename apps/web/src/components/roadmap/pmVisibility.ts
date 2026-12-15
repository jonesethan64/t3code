import * as Schema from "effect/Schema";
import { useLocalStorage } from "../../hooks/useLocalStorage";

const pmMap = Schema.Record(
  Schema.String,
  Schema.Struct({
    environmentId: Schema.String,
    projectId: Schema.String,
    threadId: Schema.String,
  }),
);
export function usePmThreads() {
  return useLocalStorage("t3code:roadmap-pm-threads:v1", {}, pmMap);
}
export function useShowPmChats() {
  return useLocalStorage("t3code:show-pm-chats:v1", false, Schema.Boolean);
}
export function visibleChats<T extends { environmentId: string; id: string }>(
  threads: readonly T[],
  refs: typeof pmMap.Type,
  show: boolean,
) {
  if (show) return threads;
  const hidden = new Set(
    Object.values(refs).map((r) => JSON.stringify([r.environmentId, r.threadId])),
  );
  return hidden.size
    ? threads.filter((t) => !hidden.has(JSON.stringify([t.environmentId, t.id])))
    : threads;
}
export function replacePm(
  refs: typeof pmMap.Type,
  scope: string,
  next?: { environmentId: string; projectId: string; threadId: string },
) {
  const result = { ...refs };
  const previous = result[scope];
  if (previous) result[JSON.stringify([previous.environmentId, previous.threadId])] = previous;
  if (next) result[scope] = next;
  else delete result[scope];
  return result;
}
