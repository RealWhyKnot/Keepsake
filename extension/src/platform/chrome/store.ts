import type { SyncStatus } from "../../shared/models.ts";
import type { Saved, Unlocked } from "../../background/storage.ts";

export const read = async (name: string): Promise<unknown> => (await chrome.storage.local.get(name))[name];

export const readPrefixed = async (prefix: string): Promise<unknown[]> => {
  const stored = await chrome.storage.local.get(null);
  return Object.entries(stored)
    .filter(([name]) => name.startsWith(prefix))
    .map(([, item]) => item);
};

export const write = (changed: Saved): Promise<void> => chrome.storage.local.set(changed);

export const replacePrefixed = async (prefix: string, changed: Saved): Promise<void> => {
  const existing = await chrome.storage.local.get(null);
  const keep = new Set(Object.keys(changed));
  const stale = Object.keys(existing).filter((name) => name.startsWith(prefix) && !keep.has(name));
  await chrome.storage.local.set(changed);
  if (stale.length > 0) await chrome.storage.local.remove(stale);
};

export const readUnlocked = async (): Promise<unknown> => (await chrome.storage.session.get("unlocked")).unlocked;
export const writeUnlocked = (unlocked: Unlocked): Promise<void> => chrome.storage.session.set({ unlocked });
export const forgetUnlocked = (): Promise<void> => chrome.storage.session.remove("unlocked");
export const readStatus = async (): Promise<unknown> => (await chrome.storage.session.get("syncStatus")).syncStatus;
export const writeStatus = (syncStatus: SyncStatus): Promise<void> => chrome.storage.session.set({ syncStatus });

export const clear = async (): Promise<void> => {
  await chrome.storage.session.clear();
  await chrome.storage.local.clear();
};
