import {
  newSharedVaultKey,
  newVaultId,
  openSharedName,
  OpenVault,
  rotateSharedVault,
  sealSharedName,
  SharingKey,
  userFingerprint,
} from "../generated/keepsake_wasm.js";
import {
  isCachedItem,
  isSharedRole,
  type SharedRole,
  type SharedVaultInfo,
  type UserKeyInfo,
} from "../shared/models.ts";
import { ServerError } from "../shared/server.ts";
import { decode, isCount, isText, listOf, shape } from "../shared/shape.ts";
import type { Session } from "./session.ts";
import { callSigned } from "./sync.ts";

const HEX_ID = /^[0-9a-f]{32}$/;
const MOST_PAGES = 1_000;
const MOST_ROUNDS = 20;

const isHeaderVault = shape({ vaultId: isText });
const isPagePosition = shape({ latestSeq: isCount });
const isPushAnswer = shape({ accepted: listOf(isText) });
const isUserKeys = shape({ username: isText, exchangePublic: isText, signingPublic: isText });
const isMemberWire = shape({
  username: isText,
  role: isSharedRole,
  exchangePublic: isText,
  signingPublic: isText,
});
const isEnvelopeWire = shape({
  username: isText,
  role: isSharedRole,
  epoch: isCount,
  senderUsername: isText,
  senderSigningPublic: isText,
  ephemeralPublic: isText,
  wrappedKey: isText,
  signature: isText,
});
const isSharedVaultWire = shape({
  vaultId: isText,
  epoch: isCount,
  role: isSharedRole,
  nameBlob: isText,
  latestSeq: isCount,
  envelope: isEnvelopeWire,
  members: listOf(isMemberWire),
});
const isSharedVaultsAnswer = shape({ vaults: listOf(isSharedVaultWire) });
const isRotateSharedAnswer = shape({ latestSeq: isCount, epoch: isCount });

export type OpenedSharedVault = {
  id: string;
  name: string;
  role: SharedRole;
  epoch: number;
  key: Uint8Array;
  vault: OpenVault;
  members: { username: string; role: SharedRole; exchangePublic: string; signingPublic: string; fingerprint: string }[];
};

export class SharedStore {
  identity: SharingKey | undefined;
  readonly vaults = new Map<string, OpenedSharedVault>();

  free(): void {
    this.identity?.free();
    this.identity = undefined;
    for (const entry of this.vaults.values()) {
      entry.vault.free();
      entry.key.fill(0);
    }
    this.vaults.clear();
  }

  summaries(): SharedVaultInfo[] {
    return [...this.vaults.values()].map((entry) => ({
      id: entry.id,
      name: entry.name,
      role: entry.role,
      epoch: entry.epoch,
      members: entry.members.map(({ username, role, fingerprint }) => ({ username, role, fingerprint })),
    }));
  }

  require(vaultId: string): OpenedSharedVault {
    if (!HEX_ID.test(vaultId)) throw new Error("Invalid shared vault identifier.");
    const found = this.vaults.get(vaultId);
    if (found === undefined) throw new Error("That shared vault isn't available.");
    return found;
  }
}

export const ensureSharingKey = async (session: Session): Promise<SharingKey> => {
  if (session.shared.identity !== undefined) return session.shared.identity;
  const header = session.account.headers[0];
  if (header === undefined) throw new Error("The vault header is missing.");
  const { vaultId } = decode(isHeaderVault, header, "the vault header");
  try {
    const reply = await callSigned(session, { method: "GET", path: "/api/v1/account/keys" });
    const identity = SharingKey.open(session.personalKey, vaultId, session.account.username, reply);
    session.shared.identity = identity;
    return identity;
  } catch (error) {
    if (!(error instanceof ServerError && error.kind === "not-found")) throw error;
  }
  const created = SharingKey.generate();
  try {
    const body = created.sealed(session.personalKey, vaultId, session.account.username);
    await callSigned(session, { method: "PUT", path: "/api/v1/account/keys", body });
    session.shared.identity = created;
    return created;
  } catch (error) {
    created.free();
    throw error;
  }
};

const syncOneShared = async (session: Session, target: OpenedSharedVault): Promise<void> => {
  for (let round = 0; round < MOST_ROUNDS; round += 1) {
    for (let pages = 0; pages < MOST_PAGES; pages += 1) {
      const page = await callSigned(session, {
        method: "GET",
        path: `/api/v1/shared-vaults/${target.id}/items?cursor=${target.vault.cursor}`,
      });
      const position = decode(isPagePosition, page, "the shared vault changes");
      const changed = decode(listOf(isCachedItem), target.vault.applyPage(page), "the shared items");
      if (Number(target.vault.cursor) >= position.latestSeq || changed.length === 0) break;
    }
    if (target.role === "viewer") return;
    const request = target.vault.pushes();
    if (request === undefined) return;
    const reply = await callSigned(session, {
      method: "PUT",
      path: `/api/v1/shared-vaults/${target.id}/items`,
      body: request,
    });
    const { accepted } = decode(isPushAnswer, reply, "the shared push answer");
    target.vault.accepted(request, JSON.stringify(accepted));
  }
};

export const syncSharedVaults = async (session: Session): Promise<void> => {
  const identity = await ensureSharingKey(session);
  const reply = await callSigned(session, { method: "GET", path: "/api/v1/shared-vaults" });
  const { vaults } = decode(isSharedVaultsAnswer, reply, "the shared vaults");
  const activeIds = new Set(vaults.map((item) => item.vaultId));
  for (const [id, existing] of session.shared.vaults) {
    if (!activeIds.has(id)) {
      existing.vault.free();
      existing.key.fill(0);
      session.shared.vaults.delete(id);
    }
  }
  for (const summary of vaults) {
    const members = summary.members.map((member) => ({
      ...member,
      fingerprint: userFingerprint(member.username, member.exchangePublic, member.signingPublic),
    }));
    const existing = session.shared.vaults.get(summary.vaultId);
    if (existing?.epoch === summary.epoch) {
      existing.role = summary.role;
      existing.members = members;
      existing.name = openSharedName(existing.key, summary.vaultId, BigInt(summary.epoch), summary.nameBlob);
      await syncOneShared(session, existing);
      continue;
    }
    if (existing !== undefined) {
      existing.vault.free();
      existing.key.fill(0);
      session.shared.vaults.delete(summary.vaultId);
    }
    const key = identity.openEnvelope(session.account.username, summary.vaultId, JSON.stringify(summary.envelope));
    const name = openSharedName(key, summary.vaultId, BigInt(summary.epoch), summary.nameBlob);
    const vault = OpenVault.loadShared(summary.vaultId, BigInt(summary.epoch), key, 0n, "[]");
    const opened: OpenedSharedVault = {
      id: summary.vaultId,
      name,
      role: summary.role,
      epoch: summary.epoch,
      key,
      vault,
      members,
    };
    session.shared.vaults.set(summary.vaultId, opened);
    await syncOneShared(session, opened);
  }
};

export const syncSingleSharedVault = async (session: Session, vaultId: string): Promise<void> => {
  const target = session.shared.require(vaultId);
  await syncOneShared(session, target);
};

export const lookupUserKeys = async (session: Session, username: string): Promise<UserKeyInfo> => {
  const clean = username.trim().toLowerCase();
  if (!/^[a-z0-9._@-]{1,64}$/.test(clean)) throw new Error("Enter a valid username.");
  const reply = await callSigned(session, { method: "GET", path: `/api/v1/users/${clean}/keys` });
  const keys = decode(isUserKeys, reply, "the user's public keys");
  return {
    ...keys,
    fingerprint: userFingerprint(keys.username, keys.exchangePublic, keys.signingPublic),
  };
};

export const createSharedVault = async (session: Session, name: string): Promise<{ vaultId: string }> => {
  const trimmed = name.trim();
  if (trimmed === "") throw new Error("Enter a vault name.");
  const identity = await ensureSharingKey(session);
  const vaultId = newVaultId();
  const key = newSharedVaultKey();
  try {
    const nameBlob = sealSharedName(key, vaultId, 1n, trimmed);
    const selfKeys = JSON.stringify({
      username: session.account.username,
      exchangePublic: identity.exchangePublic,
      signingPublic: identity.signingPublic,
    });
    const envelope: unknown = JSON.parse(
      identity.sealEnvelope(session.account.username, vaultId, 1n, key, selfKeys, "owner")
    );
    await callSigned(session, {
      method: "POST",
      path: "/api/v1/shared-vaults",
      body: JSON.stringify({ vaultId, nameBlob, members: [envelope] }),
    });
    await syncSharedVaults(session);
    return { vaultId };
  } finally {
    key.fill(0);
  }
};

export const addSharedMember = async (
  session: Session,
  vaultId: string,
  username: string,
  role: SharedRole
): Promise<void> => {
  const target = session.shared.require(vaultId);
  if (target.role !== "owner") throw new Error("Only an owner can add members.");
  const identity = await ensureSharingKey(session);
  const recipient = await lookupUserKeys(session, username);
  const envelope: unknown = JSON.parse(
    identity.sealEnvelope(
      session.account.username,
      vaultId,
      BigInt(target.epoch),
      target.key,
      JSON.stringify({
        username: recipient.username,
        exchangePublic: recipient.exchangePublic,
        signingPublic: recipient.signingPublic,
      }),
      role
    )
  );
  await callSigned(session, {
    method: "POST",
    path: `/api/v1/shared-vaults/${vaultId}/members`,
    body: JSON.stringify({ member: envelope }),
  });
  await syncSharedVaults(session);
};

export const removeSharedMember = async (
  session: Session,
  vaultId: string,
  usernameToRemove: string
): Promise<void> => {
  const target = session.shared.require(vaultId);
  if (target.role !== "owner") throw new Error("Only an owner can remove members.");
  const clean = usernameToRemove.trim().toLowerCase();
  const remaining = target.members.filter((member) => member.username !== clean);
  if (remaining.length === target.members.length) throw new Error("That person isn't in this vault.");
  if (!remaining.some((member) => member.role === "owner")) {
    throw new Error("A shared vault must keep at least one owner.");
  }
  await syncOneShared(session, target);
  const identity = await ensureSharingKey(session);
  const nextEpoch = target.epoch + 1;
  const rotated = rotateSharedVault(vaultId, target.vault.contents());
  try {
    const nameBlob = sealSharedName(rotated.key, vaultId, BigInt(nextEpoch), target.name);
    const members: unknown[] = remaining.map((member): unknown =>
      JSON.parse(
        identity.sealEnvelope(
          session.account.username,
          vaultId,
          BigInt(nextEpoch),
          rotated.key,
          JSON.stringify({
            username: member.username,
            exchangePublic: member.exchangePublic,
            signingPublic: member.signingPublic,
          }),
          member.role
        )
      )
    );
    const items: unknown = JSON.parse(rotated.pushes);
    const reply = await callSigned(session, {
      method: "POST",
      path: `/api/v1/shared-vaults/${vaultId}/rotate`,
      body: JSON.stringify({ expectedEpoch: target.epoch, epoch: nextEpoch, nameBlob, members, items }),
    });
    const { latestSeq } = decode(isRotateSharedAnswer, reply, "the shared rotation answer");
    const nextVault = OpenVault.loadShared(vaultId, BigInt(nextEpoch), rotated.key, BigInt(latestSeq), rotated.cached);
    target.vault.free();
    target.key.fill(0);
    target.vault = nextVault;
    target.key = Uint8Array.from(rotated.key);
    target.epoch = nextEpoch;
    target.members = remaining;
  } finally {
    rotated.key.fill(0);
  }
};

export const leaveSharedVault = async (session: Session, vaultId: string): Promise<void> => {
  const target = session.shared.require(vaultId);
  await callSigned(session, { method: "DELETE", path: `/api/v1/shared-vaults/${vaultId}` });
  target.vault.free();
  target.key.fill(0);
  session.shared.vaults.delete(vaultId);
};
