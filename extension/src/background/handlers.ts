import { revokeServerPermission } from "#platform/background";
import { DeviceSignIn, generatePassphrase, generatePassword, oneTimeCode, OpenVault } from "../generated/keepsake_wasm.js";
import { type Handlers, type RequestName, requests } from "../shared/messages.ts";
import {
  type Account,
  isCachedItem,
  isDevice,
  isEntry,
  isEntrySummary,
  isGroupSummary,
  isOneTimeCode,
  type OneTimeCode,
  type VaultState,
} from "../shared/models.ts";
import { ServerError } from "../shared/server.ts";
import { check, decode, isText, listOf, shape } from "../shared/shape.ts";
import { loadWasm } from "../shared/wasm.ts";
import { findSession, isCurrentSession, keepUnlocked, lock, postponeLock, reloadSession, requireSession } from "./session.ts";
import * as storage from "./storage.ts";
import { callSigned, syncNow, syncSoon, waitForSyncIdle } from "./sync.ts";

const SHORTEST_LOCK_MINUTES = 1;
const LONGEST_LOCK_MINUTES = 240;
const isDevicesPage = shape({ items: listOf(isDevice) });
const isHeaderVault = shape({ vaultId: isText });

const now = (): bigint => BigInt(Date.now());

const readState = async (): Promise<VaultState> => {
  const [account, session, autoLockMinutes, syncStatus] = await Promise.all([
    storage.readAccount(),
    findSession(),
    storage.readAutoLockMinutes(),
    storage.readSyncStatus(),
  ]);
  if (account === undefined) return { lock: "new", username: "", server: "", sync: "idle", problem: "", autoLockMinutes };
  const { username, server } = account;
  return { lock: session === undefined ? "locked" : "open", username, server, ...syncStatus, autoLockMinutes };
};

const saveOne = async (changed: string): Promise<{ id: string }> => {
  const item = decode(isCachedItem, changed, "the saved item");
  await storage.writeItems([item]);
  syncSoon();
  return { id: item.id };
};

const start = async (key: number[]): Promise<void> => {
  await keepUnlocked(key);
  syncSoon();
};

const verifyAndTag = async (account: Account, header: string, keyBytes: number[], cursor: number, shouldVerifyExistingTag: boolean): Promise<string> => {
  const [, items, existingTag] = await Promise.all([loadWasm(), storage.readItems(), shouldVerifyExistingTag ? storage.readStateTag() : undefined]);
  const { vaultId } = decode(isHeaderVault, header, "the vault header");
  const key = Uint8Array.from(keyBytes);
  let vault: OpenVault | undefined;
  let signIn: DeviceSignIn | undefined;
  try {
    vault = OpenVault.load(header, key, BigInt(cursor), JSON.stringify(items));
    signIn = DeviceSignIn.open(key, vaultId, account.username, account.signIn);
    if (shouldVerifyExistingTag) {
      if (existingTag === undefined) throw new Error("The saved vault metadata on this device was modified.");
      const activeHeader = account.headers[0];
      if (activeHeader !== undefined && activeHeader !== header) {
        const previous = OpenVault.load(activeHeader, key, BigInt(cursor), "[]");
        try {
          previous.verifyStateTag(account.server, account.username, existingTag);
        } finally {
          previous.free();
        }
      } else {
        vault.verifyStateTag(account.server, account.username, existingTag);
      }
    }
    return vault.stateTag(account.server, account.username);
  } finally {
    vault?.free();
    signIn?.free();
    key.fill(0);
  }
};

export const codeFor = (setup: string): OneTimeCode => {
  const nowSecs = BigInt(Math.floor(Date.now() / 1000));
  return decode(isOneTimeCode, oneTimeCode(setup, nowSecs), "the one-time code");
};

type VaultRequest = Exclude<RequestName, "fill" | "matches" | "copied">;

const handlers: Pick<Handlers, VaultRequest> = {
  state: readState,
  active: postponeLock,
  open: async ({ account, key }) => {
    if ((await storage.readAccount()) !== undefined) throw new Error("This device already has a vault. Sign out first.");
    const header = account.headers[0];
    if (header === undefined) throw new Error("The vault header is missing.");
    const stateTag = await verifyAndTag(account, header, key, 0, false);
    await storage.writeOpenedVault(account, 0, stateTag);
    await start(key);
  },
  unlockInfo: async () => {
    const account = await storage.readAccount();
    if (account === undefined) throw new Error("Set up Keepsake first.");
    return { secretKey: account.secretKey, headers: account.headers };
  },
  unlock: async ({ header, key }) => {
    const account = await storage.readAccount();
    if (account?.headers.includes(header) !== true) throw new Error("The vault changed while unlocking. Try again.");
    const cursor = await storage.readCursor();
    const stateTag = await verifyAndTag(account, header, key, cursor, true);
    if (header === account.headers[0]) await storage.writeAccount({ ...account, headers: [header] }, stateTag);
    await start(key);
  },
  lock,
  list: async () => {
    const { vault } = await requireSession();
    return {
      entries: decode(listOf(isEntrySummary), vault.entries(), "the entries"),
      groups: decode(listOf(isGroupSummary), vault.groups(), "the groups"),
    };
  },
  entry: async ({ id }) => decode(isEntry, (await requireSession()).vault.entry(id), "the entry"),
  entryField: async ({ id, field }) => {
    const { data } = await handlers.entry({ id });
    return field === "code" ? codeFor(data.otp).code : data[field];
  },
  saveEntry: async (request) => saveOne((await requireSession()).vault.saveEntry(JSON.stringify(request), now())),
  saveGroup: async (request) => saveOne((await requireSession()).vault.saveGroup(JSON.stringify(request), now())),
  remove: async ({ id }) => {
    await saveOne((await requireSession()).vault.delete(id, now()));
  },
  code: async ({ setup }) => {
    await requireSession();
    return codeFor(setup);
  },
  password: async ({ options }) => {
    await loadWasm();
    return generatePassword(options);
  },
  passphrase: async ({ options }) => {
    await loadWasm();
    return generatePassphrase(options);
  },
  sync: syncNow,
  devices: async () => {
    const page = await callSigned(await requireSession(), { method: "GET", path: "/api/v1/devices" });
    return decode(isDevicesPage, page, "the devices").items;
  },
  removeDevice: async ({ id }) => {
    if (!/^[0-9a-f]{32}$/.test(id)) throw new Error("Invalid device identifier.");
    await callSigned(await requireSession(), { method: "DELETE", path: `/api/v1/devices/${id}` });
  },
  replaceHeader: async ({ header }) => {
    const session = await requireSession();
    session.vault.verifyHeader(header);
    await callSigned(session, { method: "PUT", path: "/api/v1/vault", body: header });
    if (!isCurrentSession(session)) return;
    session.vault.adoptHeader(header);
    const stateTag = session.vault.stateTag(session.account.server, session.account.username);
    await storage.writeAccount({ ...session.account, headers: [header] }, stateTag);
    reloadSession();
  },
  contents: async () => (await requireSession()).vault.contents(),
  importItems: async ({ items }) => {
    const changed = (await requireSession()).vault.import(items);
    await storage.writeItems(decode(listOf(isCachedItem), changed, "the imported items"));
    syncSoon();
  },
  autoLock: async ({ minutes }) => {
    if (minutes < SHORTEST_LOCK_MINUTES || minutes > LONGEST_LOCK_MINUTES) throw new Error("Pick 1 to 240 minutes.");
    await storage.writeAutoLockMinutes(minutes);
    await postponeLock();
  },
  signOut: async () => {
    const [account, session] = await Promise.all([storage.readAccount(), findSession()]);
    if (session !== undefined) {
      try {
        await callSigned(session, { method: "DELETE", path: `/api/v1/devices/${session.signIn.session}` });
      } catch (error) {
        if (!(error instanceof ServerError && ["signed-out", "not-found"].includes(error.kind))) throw error;
      }
    }
    await lock();
    await waitForSyncIdle();
    await storage.forgetEverything();
    if (account !== undefined) await revokeServerPermission(account.server);
  },
};

export const answer = <Name extends VaultRequest>(name: Name, input: unknown) => {
  const request = check(requests[name], input, `the ${name} request`);
  return handlers[name](request);
};
