import { askHost } from "./channel.ts";

let lockTimer: ReturnType<typeof setTimeout> | undefined;

export const scheduleLock = (when: number, lock: () => Promise<void>): Promise<void> => {
  clearTimeout(lockTimer);
  lockTimer = setTimeout(
    () => {
      void lock().catch(() => self.postMessage({ change: "lock" }));
    },
    Math.max(0, when - Date.now())
  );
  return Promise.resolve();
};

export const onLocked = async (): Promise<void> => {
  clearTimeout(lockTimer);
  await askHost({ action: "clearClipboard" });
};

export const revokeServerPermission = async (_server: string): Promise<void> => {
  await askHost({ action: "forget" });
};
