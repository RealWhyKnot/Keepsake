import { type Guarded, isCount, isFlag, isText, listOf, maybe, oneOf, shape } from "./shape.ts";

export const isCustomField = shape({ name: isText, value: isText, isHidden: isFlag });

export const isAttachmentMeta = shape({
  id: isText,
  name: isText,
  mime: isText,
  size: isCount,
  chunkSize: isCount,
  key: isText,
});
export type AttachmentMeta = Guarded<typeof isAttachmentMeta>;

export const isPasskeyCredential = shape({
  credentialId: isText,
  rpId: isText,
  rpName: isText,
  userHandle: isText,
  userName: isText,
  userDisplayName: isText,
  privateKeyPkcs8: isText,
  signCount: isCount,
  createdAtMs: isCount,
});
export type PasskeyCredential = Guarded<typeof isPasskeyCredential>;

export const isEntryData = shape({
  title: isText,
  username: isText,
  password: isText,
  urls: listOf(isText),
  notes: isText,
  otp: isText,
  tags: listOf(isText),
  custom: listOf(isCustomField),
  attachments: listOf(isAttachmentMeta),
  passkeys: listOf(isPasskeyCredential),
});
export type EntryData = Guarded<typeof isEntryData>;

export const isEntry = shape({
  data: isEntryData,
  group: maybe(isText),
  createdAtMs: isCount,
  modifiedAtMs: isCount,
  history: listOf(shape({ modifiedAtMs: isCount, data: isEntryData })),
});
export type Entry = Guarded<typeof isEntry>;

export const isEntrySummary = shape({
  id: isText,
  title: isText,
  username: isText,
  urls: listOf(isText),
  tags: listOf(isText),
  group: maybe(isText),
  modifiedAtMs: isCount,
  hasPassword: isFlag,
  hasOtp: isFlag,
});
export type EntrySummary = Guarded<typeof isEntrySummary>;

export const isGroupSummary = shape({ id: isText, name: isText, parent: maybe(isText) });
export type GroupSummary = Guarded<typeof isGroupSummary>;

export const isCachedItem = shape({
  id: isText,
  synced: maybe(shape({ rev: isCount, blob: isText })),
  draft: maybe(isText),
});
export type CachedItem = Guarded<typeof isCachedItem>;

export const isOneTimeCode = shape({ code: isText, expiresInSecs: isCount, periodSecs: isCount });
export type OneTimeCode = Guarded<typeof isOneTimeCode>;

export const isDevice = shape({ id: isText, name: isText, createdAtMs: isCount, lastSeenAtMs: isCount, isCurrent: isFlag });
export type Device = Guarded<typeof isDevice>;

export const isSharedRole = oneOf(["owner", "editor", "viewer"]);
export type SharedRole = Guarded<typeof isSharedRole>;

export const isSharedMemberInfo = shape({
  username: isText,
  role: isSharedRole,
  fingerprint: isText,
});
export type SharedMemberInfo = Guarded<typeof isSharedMemberInfo>;

export const isSharedVaultInfo = shape({
  id: isText,
  name: isText,
  role: isSharedRole,
  epoch: isCount,
  members: listOf(isSharedMemberInfo),
});
export type SharedVaultInfo = Guarded<typeof isSharedVaultInfo>;

export const isUserKeyInfo = shape({
  username: isText,
  exchangePublic: isText,
  signingPublic: isText,
  fingerprint: isText,
});
export type UserKeyInfo = Guarded<typeof isUserKeyInfo>;

export const isWebDavStatus = shape({
  enabled: isFlag,
  username: isText,
  path: isText,
  etag: maybe(isText),
  byteLen: maybe(isCount),
  updatedAtMs: maybe(isCount),
});
export type WebDavStatus = Guarded<typeof isWebDavStatus>;

export const isWebDavCredentials = shape({
  username: isText,
  password: isText,
  path: isText,
});
export type WebDavCredentials = Guarded<typeof isWebDavCredentials>;

export const isImportReport = shape({ entries: isCount, groups: isCount, skippedAttachments: isCount, skippedInRecycleBin: isCount });
export type ImportReport = Guarded<typeof isImportReport>;

export const isAccount = shape({
  server: isText,
  username: isText,
  secretKey: isText,
  headers: listOf(isText),
  signIn: isText,
});
export type Account = Guarded<typeof isAccount>;

const isSyncState = oneOf(["idle", "offline", "stopped"]);

export const isSyncStatus = shape({ sync: isSyncState, problem: isText });
export type SyncStatus = Guarded<typeof isSyncStatus>;

export const isVaultState = shape({
  lock: oneOf(["new", "locked", "open"]),
  username: isText,
  server: isText,
  sync: isSyncState,
  problem: isText,
  autoLockMinutes: isCount,
});
export type VaultState = Guarded<typeof isVaultState>;
