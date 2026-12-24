import * as store from "#platform/store";
import { type Account, type CachedItem, isAccount, isCachedItem, isSyncStatus, type SyncStatus } from "../shared/models.ts";
import { check, isCount, isText, listOf, shape } from "../shared/shape.ts";

const ITEM_PREFIX = "item:";
const DEFAULT_AUTO_LOCK_MINUTES = 10;
const isUnlocked = shape({ key: listOf(isCount), lockAtMs: isCount });

export type Unlocked = { key: number[]; lockAtMs: number };
export type Saved = Partial<{ account: Account; cursor: number; stateTag: string; autoLockMinutes: number }> & Record<`item:${string}`, CachedItem>;

export const readAccount = async (): Promise<Account | undefined> => {
  const account = await store.read("account");
  return account === undefined ? undefined : check(isAccount, account, "the saved account");
};

export const writeAccount = (account: Account, stateTag: string): Promise<void> => store.write({ account, stateTag });

export const readStateTag = async (): Promise<string | undefined> => {
  const stateTag = await store.read("stateTag");
  return stateTag === undefined ? undefined : check(isText, stateTag, "the saved vault state");
};

export const readCursor = async (): Promise<number> => {
  const cursor = await store.read("cursor");
  return cursor === undefined ? 0 : check(isCount, cursor, "the sync position");
};

export const readItems = async (): Promise<CachedItem[]> => check(listOf(isCachedItem), await store.readPrefixed(ITEM_PREFIX), "the saved vault");

export const writeItems = (items: CachedItem[], cursor?: number, stateTag?: string): Promise<void> => {
  const changed: Saved = Object.fromEntries(items.map((item) => [`${ITEM_PREFIX}${item.id}`, item]));
  if (cursor !== undefined) changed.cursor = cursor;
  if (stateTag !== undefined) changed.stateTag = stateTag;
  return store.write(changed);
};

export const writeOpenedVault = (account: Account, cursor: number, stateTag: string): Promise<void> => store.write({ account, cursor, stateTag });

export const replaceVault = (account: Account, items: CachedItem[], cursor: number, stateTag: string): Promise<void> => {
  const changed: Saved = {
    ...Object.fromEntries(items.map((item) => [`${ITEM_PREFIX}${item.id}`, item])),
    account,
    cursor,
    stateTag,
  };
  return store.replacePrefixed(ITEM_PREFIX, changed);
};

export const readAutoLockMinutes = async (): Promise<number> => {
  const setting = await store.read("autoLockMinutes");
  const minutes = setting === undefined ? DEFAULT_AUTO_LOCK_MINUTES : check(isCount, setting, "the auto-lock setting");
  if (minutes < 1 || minutes > 240) throw new Error("Choose a lock time between 1 and 240 minutes.");
  return minutes;
};

export const writeAutoLockMinutes = (autoLockMinutes: number): Promise<void> => store.write({ autoLockMinutes });

export const readUnlocked = async (): Promise<Unlocked | undefined> => {
  const unlocked = await store.readUnlocked();
  return unlocked === undefined ? undefined : check(isUnlocked, unlocked, "the unlocked session");
};

export const writeUnlocked = (key: number[], lockAtMs: number): Promise<void> => store.writeUnlocked({ key, lockAtMs });
export const forgetUnlocked = (): Promise<void> => store.forgetUnlocked();

export const readSyncStatus = async (): Promise<SyncStatus> => {
  const status = await store.readStatus();
  return check(isSyncStatus, status ?? { sync: "idle", problem: "" }, "the sync status");
};

export const writeSyncStatus = (syncStatus: SyncStatus): Promise<void> => store.writeStatus(syncStatus);

export const forgetEverything = (): Promise<void> => store.clear();
