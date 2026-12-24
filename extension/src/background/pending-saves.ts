export type PendingSave = {
  mode: "create" | "update";
  origin: string;
  hostname: string;
  title: string;
  username: string;
  password: string;
  existingId: string | undefined;
  expiresAtMs: number;
};

const PENDING_SAVE_TTL_MS = 90_000;
const pendingByTab = new Map<number, PendingSave>();

const pruneExpired = (): void => {
  const now = Date.now();
  for (const [tabId, entry] of pendingByTab) {
    if (now >= entry.expiresAtMs) pendingByTab.delete(tabId);
  }
};

export const setPendingSave = (tabId: number, save: Omit<PendingSave, "expiresAtMs">): void => {
  pruneExpired();
  pendingByTab.set(tabId, { ...save, expiresAtMs: Date.now() + PENDING_SAVE_TTL_MS });
};

export const getPendingSave = (tabId: number, origin: string): PendingSave | undefined => {
  pruneExpired();
  const entry = pendingByTab.get(tabId);
  if (entry?.origin !== origin) return undefined;
  return entry;
};

export const takePendingSave = (tabId: number, origin: string): PendingSave | undefined => {
  const entry = getPendingSave(tabId, origin);
  if (entry !== undefined) pendingByTab.delete(tabId);
  return entry;
};

export const clearTabPendingSave = (tabId: number): void => {
  pendingByTab.delete(tabId);
};

export const clearPendingSaves = (): void => {
  pendingByTab.clear();
};
