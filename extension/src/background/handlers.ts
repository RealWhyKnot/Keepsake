import { revokeServerPermission } from "#platform/background";
import {
  DeviceSignIn,
  generatePassphrase,
  generatePassword,
  newAttachmentId,
  newAttachmentKey,
  oneTimeCode,
  openAttachmentChunk,
  OpenVault,
  sealAttachmentChunk,
} from "../generated/keepsake_wasm.js";
import { base64ToBytes, bytesToBase64 } from "../shared/bytes.ts";
import { type Handlers, type RequestName, requests } from "../shared/messages.ts";
import {
  type Account,
  isCachedItem,
  isDevice,
  isEntry,
  isEntrySummary,
  isGroupSummary,
  isOneTimeCode,
  isWebDavCredentials,
  isWebDavStatus,
  type OneTimeCode,
  type VaultState,
} from "../shared/models.ts";
import { ServerError } from "../shared/server.ts";
import { check, decode, isCount, isText, listOf, shape } from "../shared/shape.ts";
import { loadWasm } from "../shared/wasm.ts";
import { findSession, isCurrentSession, keepUnlocked, lock, postponeLock, reloadSession, requireSession } from "./session.ts";
import {
  addSharedMember,
  createSharedVault,
  ensureSharingKey,
  leaveSharedVault,
  lookupUserKeys,
  removeSharedMember,
  syncSharedVaults,
  syncSingleSharedVault,
} from "./shared.ts";
import * as storage from "./storage.ts";
import { callSigned, syncNow, syncSoon, waitForSyncIdle } from "./sync.ts";

const SHORTEST_LOCK_MINUTES = 1;
const LONGEST_LOCK_MINUTES = 240;
const isDevicesPage = shape({ items: listOf(isDevice) });
const isHeaderVault = shape({ vaultId: isText });
const isRotateAnswer = shape({ latestSeq: isCount, headerRev: isCount });
const isAttachmentChunk = shape({ index: isCount, data: isText });
const isAttachmentChunksAnswer = shape({
  id: isText,
  totalChunks: isCount,
  byteLen: isCount,
  chunks: listOf(isAttachmentChunk),
});
const isKeePassPublishAnswer = shape({ etag: isText, byteLen: isCount, updatedAtMs: isCount });
const isKeePassFetchAnswer = shape({ etag: isText, byteLen: isCount, updatedAtMs: isCount, data: isText });
const ATTACHMENT_CHUNK_SIZE = 65_536;
const HEX_ID = /^[0-9a-f]{32}$/;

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

export const saveOne = async (changed: string): Promise<{ id: string }> => {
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
  rotationInfo: async () => {
    await syncNow();
    const session = await requireSession();
    return {
      username: session.account.username,
      secretKey: session.account.secretKey,
      headers: session.account.headers,
      expectedHeaderRev: Number(session.vault.headerRev),
      sessionId: session.signIn.session,
      contents: session.vault.contents(),
    };
  },
  startPasswordChange: async ({ body }) => callSigned(await requireSession(), { method: "POST", path: "/api/v1/account/password/start", body }),
  finishPasswordChange: async ({ body }) => {
    await callSigned(await requireSession(), { method: "POST", path: "/api/v1/account/password/finish", body });
  },
  commitRotation: async ({ header, key, secretKey, pushes, cached, revokeOtherDevices, passwordChange }) => {
    const session = await requireSession();
    const expectedHeaderRev = Number(session.vault.headerRev);
    const { vaultId } = decode(isHeaderVault, header, "the rotated vault header");
    const parsedHeader: unknown = JSON.parse(header);
    const parsedItems: unknown = JSON.parse(pushes);
    const parsedPasswordChange: unknown = passwordChange === null ? undefined : JSON.parse(passwordChange);
    const payload = {
      expectedHeaderRev,
      header: parsedHeader,
      items: parsedItems,
      revokeOtherDevices,
      ...(parsedPasswordChange === undefined ? {} : { passwordChange: parsedPasswordChange }),
    };
    const reply = await callSigned(session, {
      method: "POST",
      path: "/api/v1/vault/rotate",
      body: JSON.stringify(payload),
    });
    if (!isCurrentSession(session)) return;
    const { latestSeq } = decode(isRotateAnswer, reply, "the vault rotation answer");
    const keyBytes = Uint8Array.from(key);
    let nextVault: OpenVault | undefined;
    try {
      const nextSignIn = session.signIn.sealed(keyBytes, vaultId, session.account.username);
      const cachedItems = decode(listOf(isCachedItem), cached, "the rotated items");
      nextVault = OpenVault.load(header, keyBytes, BigInt(latestSeq), cached);
      const nextAccount: Account = {
        server: session.account.server,
        username: session.account.username,
        secretKey,
        headers: [header],
        signIn: nextSignIn,
      };
      const stateTag = nextVault.stateTag(nextAccount.server, nextAccount.username);
      await storage.replaceVault(nextAccount, cachedItems, latestSeq, stateTag);
      await keepUnlocked(key);
      reloadSession();
    } finally {
      nextVault?.free();
      keyBytes.fill(0);
    }
  },
  contents: async () => (await requireSession()).vault.contents(),
  prepareAttachment: async () => {
    await requireSession();
    await loadWasm();
    return { id: newAttachmentId(), key: newAttachmentKey() };
  },
  uploadAttachmentBatch: async ({ id, key, startIndex, isFinal, dataBase64 }) => {
    if (!HEX_ID.test(id)) throw new Error("Invalid attachment identifier.");
    const session = await requireSession();
    const raw = base64ToBytes(dataBase64);
    const chunks: { index: number; data: string }[] = [];
    if (raw.length === 0) {
      if (!isFinal) throw new Error("Empty attachment batch must be final.");
      chunks.push({ index: startIndex, data: sealAttachmentChunk(key, id, startIndex, true, raw) });
    } else {
      const totalInBatch = Math.ceil(raw.length / ATTACHMENT_CHUNK_SIZE);
      for (let step = 0; step < totalInBatch; step += 1) {
        const begin = step * ATTACHMENT_CHUNK_SIZE;
        const end = Math.min(begin + ATTACHMENT_CHUNK_SIZE, raw.length);
        const isLast = isFinal && step + 1 === totalInBatch;
        const index = startIndex + step;
        chunks.push({
          index,
          data: sealAttachmentChunk(key, id, index, isLast, raw.subarray(begin, end)),
        });
      }
    }
    raw.fill(0);
    await callSigned(session, {
      method: "PUT",
      path: `/api/v1/vault/attachments/${id}/chunks`,
      body: JSON.stringify({ chunks, complete: isFinal }),
    });
  },
  downloadAttachmentBatch: async ({ id, key, startIndex, count }) => {
    if (!HEX_ID.test(id)) throw new Error("Invalid attachment identifier.");
    const session = await requireSession();
    const reply = await callSigned(session, {
      method: "GET",
      path: `/api/v1/vault/attachments/${id}/chunks?start=${startIndex}&count=${count}`,
    });
    const page = decode(isAttachmentChunksAnswer, reply, "the attachment chunks");
    const pieces: Uint8Array[] = [];
    let totalBytes = 0;
    for (const chunk of page.chunks) {
      const isLast = chunk.index + 1 === page.totalChunks;
      const plain = openAttachmentChunk(key, id, chunk.index, isLast, chunk.data);
      pieces.push(plain);
      totalBytes += plain.length;
    }
    const combined = new Uint8Array(totalBytes);
    let offset = 0;
    for (const piece of pieces) {
      combined.set(piece, offset);
      offset += piece.length;
      piece.fill(0);
    }
    const dataBase64 = bytesToBase64(combined);
    combined.fill(0);
    return { totalChunks: page.totalChunks, dataBase64 };
  },
  deleteAttachment: async ({ id }) => {
    if (!HEX_ID.test(id)) throw new Error("Invalid attachment identifier.");
    await callSigned(await requireSession(), { method: "DELETE", path: `/api/v1/vault/attachments/${id}` });
  },
  sharedVaults: async () => {
    const session = await requireSession();
    if (session.shared.identity === undefined) {
      await syncSharedVaults(session).catch((error: unknown) => {
        console.warn("initial shared vault sync failed", error);
      });
    }
    return session.shared.summaries();
  },
  sharedList: async ({ vaultId }) => {
    const target = (await requireSession()).shared.require(vaultId);
    return {
      entries: decode(listOf(isEntrySummary), target.vault.entries(), "the shared entries"),
      groups: decode(listOf(isGroupSummary), target.vault.groups(), "the shared groups"),
    };
  },
  sharedEntry: async ({ vaultId, id }) => {
    const target = (await requireSession()).shared.require(vaultId);
    return decode(isEntry, target.vault.entry(id), "the shared entry");
  },
  sharedEntryField: async ({ vaultId, id, field }) => {
    const { data } = await handlers.sharedEntry({ vaultId, id });
    return field === "code" ? codeFor(data.otp).code : data[field];
  },
  saveSharedEntry: async ({ vaultId, id, data, group }) => {
    const session = await requireSession();
    const target = session.shared.require(vaultId);
    if (target.role === "viewer") throw new Error("You have read-only access to this shared vault.");
    const item = decode(isCachedItem, target.vault.saveEntry(JSON.stringify({ id, data, group }), now()), "the saved shared item");
    await syncSingleSharedVault(session, vaultId);
    return { id: item.id };
  },
  saveSharedGroup: async ({ vaultId, id, name, parent }) => {
    const session = await requireSession();
    const target = session.shared.require(vaultId);
    if (target.role === "viewer") throw new Error("You have read-only access to this shared vault.");
    const item = decode(isCachedItem, target.vault.saveGroup(JSON.stringify({ id, name, parent }), now()), "the saved shared group");
    await syncSingleSharedVault(session, vaultId);
    return { id: item.id };
  },
  removeShared: async ({ vaultId, id }) => {
    const session = await requireSession();
    const target = session.shared.require(vaultId);
    if (target.role === "viewer") throw new Error("You have read-only access to this shared vault.");
    target.vault.delete(id, now());
    await syncSingleSharedVault(session, vaultId);
  },
  createSharedVault: async ({ name }) => createSharedVault(await requireSession(), name),
  lookupUser: async ({ username }) => lookupUserKeys(await requireSession(), username),
  addSharedMember: async ({ vaultId, username, role }) => addSharedMember(await requireSession(), vaultId, username, role),
  removeSharedMember: async ({ vaultId, username }) => removeSharedMember(await requireSession(), vaultId, username),
  leaveSharedVault: async ({ vaultId }) => leaveSharedVault(await requireSession(), vaultId),
  ownFingerprint: async () => {
    const session = await requireSession();
    const identity = await ensureSharingKey(session);
    return identity.fingerprint(session.account.username);
  },
  webdavStatus: async () => {
    const reply = await callSigned(await requireSession(), { method: "GET", path: "/api/v1/account/webdav" });
    return decode(isWebDavStatus, reply, "the KeePass access status");
  },
  enableWebdav: async () => {
    const reply = await callSigned(await requireSession(), { method: "POST", path: "/api/v1/account/webdav", body: "{}" });
    return decode(isWebDavCredentials, reply, "the KeePass app password");
  },
  disableWebdav: async () => {
    await callSigned(await requireSession(), { method: "DELETE", path: "/api/v1/account/webdav" });
  },
  publishKeePass: async ({ dataBase64Url }) => {
    const reply = await callSigned(await requireSession(), {
      method: "PUT",
      path: "/api/v1/vault/kdbx",
      body: JSON.stringify({ data: dataBase64Url }),
    });
    return decode(isKeePassPublishAnswer, reply, "the published KeePass file");
  },
  fetchKeePass: async () => {
    const reply = await callSigned(await requireSession(), { method: "GET", path: "/api/v1/vault/kdbx" });
    return decode(isKeePassFetchAnswer, reply, "the KeePass file");
  },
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
