import { clearClipboardIfPending } from "../../background/clipboard.ts";
import { clearPendingSaves } from "../../background/pending-saves.ts";

export const LOCK_ALARM = "lock";

export const scheduleLock = (when: number, _lock: () => Promise<void>): Promise<void> => chrome.alarms.create(LOCK_ALARM, { when });

export const onLocked = async (): Promise<void> => {
  clearPendingSaves();
  await chrome.alarms.clear(LOCK_ALARM);
  await clearClipboardIfPending();
};

export const revokeServerPermission = async (server: string): Promise<void> => {
  try {
    const { protocol, hostname } = new URL(server);
    await chrome.permissions.remove({ origins: [`${protocol}//${hostname}/*`] });
  } catch (error) {
    console.warn("revoking server permission failed", error);
  }
};
