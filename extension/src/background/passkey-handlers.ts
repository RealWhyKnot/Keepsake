import { assertPasskey, createPasskey, validatePasskeyRpId } from "../generated/keepsake_wasm.js";
import type {
  ContentRequests,
  PasskeyAssertAnswer,
  PasskeyChoice,
  PasskeyCreateAnswer,
  PasskeyPrepareCreateAnswer,
  PasskeyPrepareGetAnswer,
} from "../shared/content-messages.ts";
import { isEntry, isEntrySummary, isPasskeyCredential } from "../shared/models.ts";
import { decode, isCount, isText, listOf, shape } from "../shared/shape.ts";
import { loadWasm } from "../shared/wasm.ts";
import { saveOne } from "./handlers.ts";
import { findSession, postponeLock, requireSession, type Session } from "./session.ts";
import { syncSingleSharedVault } from "./shared.ts";
import * as storage from "./storage.ts";

const isInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);

const isWasmPasskeyMatch = shape({
  entryId: isText,
  title: isText,
  credentialId: isText,
  rpId: isText,
  rpName: isText,
  userName: isText,
  userDisplayName: isText,
  createdAtMs: isCount,
});

const isWasmCreatedPasskey = shape({
  credential: isPasskeyCredential,
  credentialId: isText,
  clientDataJson: isText,
  attestationObject: isText,
  authenticatorData: isText,
  publicKeySpki: isText,
  publicKeyAlgorithm: isInteger,
});

const isWasmAssertedPasskey = shape({
  credentialId: isText,
  clientDataJson: isText,
  authenticatorData: isText,
  signature: isText,
  userHandle: isText,
  signCount: isCount,
});

const collectPasskeys = (session: Session, origin: string, rpId: string | null): PasskeyChoice[] => {
  const results: PasskeyChoice[] = [];
  const personal = decode(listOf(isWasmPasskeyMatch), session.vault.passkeysFor(origin, rpId ?? ""), "the passkeys");
  for (const item of personal) {
    results.push({
      entryId: item.entryId,
      vaultId: null,
      title: item.title,
      credentialId: item.credentialId,
      rpId: item.rpId,
      userName: item.userName,
      userDisplayName: item.userDisplayName,
    });
  }
  for (const shared of session.shared.vaults.values()) {
    const matches = decode(listOf(isWasmPasskeyMatch), shared.vault.passkeysFor(origin, rpId ?? ""), "the shared passkeys");
    for (const item of matches) {
      results.push({
        entryId: item.entryId,
        vaultId: shared.id,
        title: item.title,
        credentialId: item.credentialId,
        rpId: item.rpId,
        userName: item.userName,
        userDisplayName: item.userDisplayName,
      });
    }
  }
  return results;
};

export const handlePasskeyPrepareCreate = async (pageUrl: URL, request: ContentRequests["passkeyPrepareCreate"]): Promise<PasskeyPrepareCreateAnswer> => {
  await loadWasm();
  const effectiveRp = validatePasskeyRpId(pageUrl.origin, request.rpId ?? "");
  const [account, session] = await Promise.all([storage.readAccount(), findSession()]);
  if (account === undefined) return { status: "fallback", rpId: effectiveRp };
  if (session === undefined) return { status: "locked", rpId: effectiveRp };
  if (request.excludeIds.length > 0) {
    const existing = collectPasskeys(session, pageUrl.origin, request.rpId);
    const excludeSet = new Set(request.excludeIds);
    if (existing.some((item) => excludeSet.has(item.credentialId))) {
      return { status: "excluded", rpId: effectiveRp };
    }
  }
  return { status: "ready", rpId: effectiveRp };
};

export const handlePasskeyCreate = async (pageUrl: URL, request: ContentRequests["passkeyCreate"]): Promise<PasskeyCreateAnswer> => {
  const session = await requireSession();
  const createdAtMs = Date.now();
  const raw = createPasskey(
    JSON.stringify({
      origin: pageUrl.origin,
      rpId: request.rpId,
      rpName: request.rpName,
      userHandle: request.userHandle,
      userName: request.userName,
      userDisplayName: request.userDisplayName,
      challenge: request.challenge,
      createdAtMs,
    })
  );
  const created = decode(isWasmCreatedPasskey, raw, "the created passkey");
  const normalizedUser = request.userName.trim().toLowerCase();
  const summaries = decode(listOf(isEntrySummary), session.vault.entriesFor(pageUrl.href), "the matching entries");
  const matched = normalizedUser === "" ? undefined : summaries.find((summary) => summary.username.trim().toLowerCase() === normalizedUser);

  const now = BigInt(createdAtMs);
  if (matched !== undefined) {
    const existing = decode(isEntry, session.vault.entry(matched.id), "the entry");
    const nextData = {
      ...existing.data,
      passkeys: [...existing.data.passkeys, created.credential],
    };
    await saveOne(session.vault.saveEntry(JSON.stringify({ id: matched.id, data: nextData, group: existing.group }), now));
  } else {
    const title = request.rpName.trim() || created.credential.rpId;
    const nextData = {
      title,
      username: request.userName.trim(),
      password: "",
      urls: [pageUrl.origin],
      notes: "",
      otp: "",
      tags: [],
      custom: [],
      attachments: [],
      passkeys: [created.credential],
    };
    await saveOne(session.vault.saveEntry(JSON.stringify({ id: null, data: nextData, group: null }), now));
  }
  await postponeLock();
  return {
    credentialId: created.credentialId,
    clientDataJson: created.clientDataJson,
    attestationObject: created.attestationObject,
    authenticatorData: created.authenticatorData,
    publicKeySpki: created.publicKeySpki,
    publicKeyAlgorithm: created.publicKeyAlgorithm,
  };
};

export const handlePasskeyPrepareGet = async (pageUrl: URL, request: ContentRequests["passkeyPrepareGet"]): Promise<PasskeyPrepareGetAnswer> => {
  await loadWasm();
  const effectiveRp = validatePasskeyRpId(pageUrl.origin, request.rpId ?? "");
  const [account, session] = await Promise.all([storage.readAccount(), findSession()]);
  if (account === undefined) return { status: "fallback", rpId: effectiveRp, items: [] };
  if (session === undefined) return { status: "locked", rpId: effectiveRp, items: [] };
  let items = collectPasskeys(session, pageUrl.origin, request.rpId);
  if (request.allowIds.length > 0) {
    const allowed = new Set(request.allowIds);
    items = items.filter((item) => allowed.has(item.credentialId));
  }
  if (items.length === 0) return { status: "fallback", rpId: effectiveRp, items: [] };
  return { status: "ready", rpId: effectiveRp, items };
};

export const handlePasskeyAssert = async (pageUrl: URL, request: ContentRequests["passkeyAssert"]): Promise<PasskeyAssertAnswer> => {
  const session = await requireSession();
  const effectiveRp = validatePasskeyRpId(pageUrl.origin, request.rpId ?? "");
  const shared = request.vaultId === null ? undefined : session.shared.require(request.vaultId);
  const vault = shared === undefined ? session.vault : shared.vault;
  const entry = decode(isEntry, vault.entry(request.entryId), "the passkey entry");
  const index = entry.data.passkeys.findIndex((candidate) => candidate.credentialId === request.credentialId && candidate.rpId === effectiveRp);
  const credential = index >= 0 ? entry.data.passkeys[index] : undefined;
  if (credential === undefined) throw new Error("That passkey isn't available for this site.");

  const raw = assertPasskey(
    JSON.stringify({
      origin: pageUrl.origin,
      rpId: request.rpId,
      credential,
      challenge: request.challenge,
    })
  );
  const asserted = decode(isWasmAssertedPasskey, raw, "the passkey assertion");

  const updatedPasskeys = entry.data.passkeys.map((item, pos) => (pos === index ? { ...item, signCount: asserted.signCount } : item));
  const nextData = { ...entry.data, passkeys: updatedPasskeys };
  const now = BigInt(Date.now());
  if (shared === undefined) {
    await saveOne(session.vault.saveEntry(JSON.stringify({ id: request.entryId, data: nextData, group: entry.group }), now));
  } else if (shared.role !== "viewer") {
    shared.vault.saveEntry(JSON.stringify({ id: request.entryId, data: nextData, group: entry.group }), now);
    await syncSingleSharedVault(session, shared.id);
  }
  await postponeLock();
  return {
    credentialId: asserted.credentialId,
    clientDataJson: asserted.clientDataJson,
    authenticatorData: asserted.authenticatorData,
    signature: asserted.signature,
    userHandle: asserted.userHandle,
  };
};
