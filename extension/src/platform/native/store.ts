import type { Saved, Unlocked } from "../../background/storage.ts";
import type { SyncStatus } from "../../shared/models.ts";
import { check, isText } from "../../shared/shape.ts";
import { askHost } from "./channel.ts";

const STORE = "records";
let opened: Promise<IDBDatabase> | undefined;
let unlocked: Unlocked | undefined;
let status: SyncStatus | undefined;

const database = (): Promise<IDBDatabase> => {
  opened ??= new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("keepsake", 1);
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onerror = () => reject(new Error("Couldn’t open local storage.", { cause: request.error }));
    request.onblocked = () => reject(new Error("Close other copies of Keepsake and reopen the app."));
    request.onsuccess = () => {
      const connection = request.result;
      connection.onversionchange = () => {
        connection.close();
        opened = undefined;
      };
      resolve(connection);
    };
  }).catch((error: unknown) => {
    opened = undefined;
    throw error;
  });
  return opened;
};

const load = async <Value>(get: (store: IDBObjectStore) => IDBRequest<Value>): Promise<Value> => {
  const connection = await database();
  return new Promise((resolve, reject) => {
    const transaction = connection.transaction(STORE, "readonly");
    const request = get(transaction.objectStore(STORE));
    transaction.oncomplete = () => resolve(request.result);
    transaction.onabort = () => reject(transaction.error ?? new Error("Couldn’t read the saved vault."));
  });
};

const commit = async (update: (store: IDBObjectStore) => void): Promise<void> => {
  const connection = await database();
  await new Promise<void>((resolve, reject) => {
    const transaction = connection.transaction(STORE, "readwrite", { durability: "strict" });
    transaction.oncomplete = () => resolve();
    transaction.onabort = () => reject(new Error("Couldn’t save the vault. Check the free space on this device.", { cause: transaction.error }));
    try {
      update(transaction.objectStore(STORE));
    } catch (error) {
      transaction.abort();
      reject(new Error("Couldn’t save these changes.", { cause: error }));
    }
  });
};

export const read = async (name: string): Promise<unknown> => {
  const value: unknown = await load((store) => store.get(name));
  if ((name === "stateTag" || name === "cursor") && (value === undefined || value === null)) {
    throw new Error("The saved vault is incomplete. Check your other devices before signing out.");
  }
  if (name !== "account" || value === undefined) return value;
  const protectedAccount = check(isText, value, "the protected account");
  const account = await askHost({ action: "unprotect", text: protectedAccount });
  const parsed: unknown = JSON.parse(check(isText, account, "the account"));
  return parsed;
};

export const readPrefixed = (prefix: string): Promise<unknown[]> => load((store) => store.getAll(IDBKeyRange.bound(prefix, prefix + "\uffff")));

export const write = async (changed: Saved): Promise<void> => {
  const account = changed.account;
  const sealed =
    account === undefined ? undefined : check(isText, await askHost({ action: "protect", text: JSON.stringify(account) }), "the protected account");
  const entries = Object.entries(changed);
  await commit((store) => {
    for (const [name, value] of entries) store.put(name === "account" ? sealed : value, name);
  });
  if (account !== undefined || entries.some(([name]) => name.startsWith("item:"))) self.postMessage({ change: "saved" });
};

export const replacePrefixed = async (prefix: string, changed: Saved): Promise<void> => {
  const account = changed.account;
  const sealed =
    account === undefined ? undefined : check(isText, await askHost({ action: "protect", text: JSON.stringify(account) }), "the protected account");
  const entries = Object.entries(changed);
  await commit((store) => {
    store.delete(IDBKeyRange.bound(prefix, prefix + "\uffff"));
    for (const [name, value] of entries) store.put(name === "account" ? sealed : value, name);
  });
  self.postMessage({ change: "saved" });
};

export const readUnlocked = (): Promise<Unlocked | undefined> => Promise.resolve(unlocked === undefined ? undefined : structuredClone(unlocked));

export const writeUnlocked = (next: Unlocked): Promise<void> => {
  const isOpening = unlocked === undefined;
  unlocked?.key.fill(0);
  unlocked = structuredClone(next);
  if (isOpening) self.postMessage({ change: "opened" });
  return Promise.resolve();
};

export const forgetUnlocked = (): Promise<void> => {
  unlocked?.key.fill(0);
  unlocked = undefined;
  self.postMessage({ change: "lock" });
  return Promise.resolve();
};

export const readStatus = (): Promise<SyncStatus | undefined> => Promise.resolve(status);

export const writeStatus = (next: SyncStatus): Promise<void> => {
  if (status?.sync !== next.sync || status.problem !== next.problem) {
    status = next;
    self.postMessage({ change: "sync" });
  }
  return Promise.resolve();
};

export const clear = async (): Promise<void> => {
  await commit((store) => store.clear());
  status = undefined;
  self.postMessage({ change: "lock" });
};
