import { onLocked, scheduleLock } from "#platform/background";
import { DeviceSignIn, OpenVault } from "../generated/keepsake_wasm.js";
import type { Account } from "../shared/models.ts";
import { decode, isText, shape } from "../shared/shape.ts";
import { loadWasm } from "../shared/wasm.ts";
import { SharedStore } from "./shared.ts";
import * as storage from "./storage.ts";

const MINUTE_MS = 60_000;
const MOST_RESTORE_ATTEMPTS = 4;
const isHeaderVault = shape({ vaultId: isText });

export type Session = {
  account: Account;
  vault: OpenVault;
  signIn: DeviceSignIn;
  personalKey: Uint8Array;
  shared: SharedStore;
  lockAtMs: number;
  abort: AbortController;
  generation: number;
};

export class LockedError extends Error {
  override name = "LockedError";
}

let opening: Promise<Session | undefined> | undefined;
let activeGeneration = 0;
let activeAbort: AbortController | undefined;
let lockDepth = 0;

export const isCurrentSession = (session: Session): boolean => lockDepth === 0 && session.generation === activeGeneration && !session.abort.signal.aborted;

const restore = async (generation: number, abort: AbortController): Promise<Session | undefined> => {
  if (lockDepth > 0) return undefined;
  const [account, unlocked] = await Promise.all([storage.readAccount(), storage.readUnlocked()]);
  const header = account?.headers[0];
  if (lockDepth > 0 || account === undefined || header === undefined || unlocked === undefined) return undefined;
  if (Date.now() >= unlocked.lockAtMs) {
    await storage.forgetUnlocked();
    return undefined;
  }
  const [, cursor, items, stateTag] = await Promise.all([loadWasm(), storage.readCursor(), storage.readItems(), storage.readStateTag()]);
  const { vaultId } = decode(isHeaderVault, header, "the vault header");
  const key = Uint8Array.from(unlocked.key);
  unlocked.key.fill(0);
  let vault: OpenVault | undefined;
  let signIn: DeviceSignIn | undefined;
  try {
    vault = OpenVault.load(header, key, BigInt(cursor), JSON.stringify(items));
    if (stateTag === undefined) throw new Error("The saved vault metadata on this device was modified.");
    vault.verifyStateTag(account.server, account.username, stateTag);
    signIn = DeviceSignIn.open(key, vaultId, account.username, account.signIn);
    if (lockDepth > 0 || generation !== activeGeneration || abort.signal.aborted) {
      vault.free();
      signIn.free();
      return undefined;
    }
    const personalKey = Uint8Array.from(key);
    return {
      account,
      vault,
      signIn,
      personalKey,
      shared: new SharedStore(),
      lockAtMs: unlocked.lockAtMs,
      abort,
      generation,
    };
  } catch (error) {
    vault?.free();
    signIn?.free();
    throw error;
  } finally {
    key.fill(0);
  }
};

export const findSession = async (): Promise<Session | undefined> => {
  for (let attemptNumber = 0; attemptNumber < MOST_RESTORE_ATTEMPTS; attemptNumber += 1) {
    if (lockDepth > 0) return undefined;
    const generation = activeGeneration;
    if (opening === undefined) {
      const abort = new AbortController();
      activeAbort = abort;
      opening = restore(generation, abort);
    }
    const attempt = opening;
    let session: Session | undefined;
    try {
      session = await attempt;
    } finally {
      if (session === undefined && opening === attempt) opening = undefined;
    }
    if (session === undefined) {
      if (lockDepth === 0 && activeGeneration !== generation) continue;
      return undefined;
    }
    if (lockDepth > 0 || Date.now() >= session.lockAtMs) {
      if (lockDepth === 0) await lock();
      return undefined;
    }
    return session;
  }
  return undefined;
};

export const requireSession = async (): Promise<Session> => {
  const session = await findSession();
  if (session === undefined) throw new LockedError("Keepsake is locked.");
  return session;
};

const close = async (previous: Promise<Session | undefined>): Promise<void> => {
  const session = await previous;
  session?.shared.free();
  session?.personalKey.fill(0);
  session?.vault.free();
  session?.signIn.free();
};

export const reloadSession = (): void => {
  activeGeneration += 1;
  activeAbort?.abort();
  activeAbort = undefined;
  const previous = opening;
  opening = undefined;
  if (previous === undefined) return;
  void close(previous).catch((error: unknown) => {
    console.warn("closing the vault failed", error);
  });
};

const stayUnlocked = async (key: number[], minutes: number, session?: Session): Promise<void> => {
  const lockAtMs = Date.now() + minutes * MINUTE_MS;
  if (session !== undefined) session.lockAtMs = lockAtMs;
  await storage.writeUnlocked(key, lockAtMs);
  await scheduleLock(lockAtMs, lock);
};

const activate = async (key: number[], generation: number, abort: AbortController): Promise<Session | undefined> => {
  const minutes = await storage.readAutoLockMinutes();
  if (generation !== activeGeneration) return undefined;
  await stayUnlocked(key, minutes);
  if (generation !== activeGeneration) return undefined;
  return restore(generation, abort);
};

export const keepUnlocked = async (key: number[]): Promise<void> => {
  if (lockDepth > 0) throw new LockedError("Keepsake is locked.");
  reloadSession();
  activeAbort = new AbortController();
  opening = activate(key, activeGeneration, activeAbort);
  await requireSession();
};

export const postponeLock = async (): Promise<void> => {
  const session = await findSession();
  if (session === undefined) return;
  const current = opening;
  const [unlocked, minutes] = await Promise.all([storage.readUnlocked(), storage.readAutoLockMinutes()]);
  const isStillOpen = current !== undefined && current === opening && isCurrentSession(session);
  if (unlocked === undefined) return;
  try {
    if (isStillOpen) await stayUnlocked(unlocked.key, minutes, session);
  } finally {
    unlocked.key.fill(0);
  }
};

export const lock = async (): Promise<void> => {
  lockDepth += 1;
  try {
    reloadSession();
    await storage.forgetUnlocked();
    reloadSession();
    await onLocked().catch((error: unknown) => {
      console.warn("clearing clipboard on lock failed", error);
    });
  } finally {
    lockDepth -= 1;
  }
};
