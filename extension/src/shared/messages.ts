import { isAccount, isDevice, isEntry, isEntryData, isEntrySummary, isGroupSummary, isOneTimeCode, isVaultState } from "./models.ts";
import { type Guard, type Guarded, isCount, isFlag, isNothing, isText, listOf, maybe, oneOf, shape } from "./shape.ts";

const isId = shape({ id: isText });

const requestGuards = {
  state: isNothing,
  active: isNothing,
  open: shape({ account: isAccount, key: listOf(isCount) }),
  unlockInfo: isNothing,
  unlock: shape({ header: isText, key: listOf(isCount) }),
  lock: isNothing,
  list: isNothing,
  matches: isNothing,
  entry: isId,
  entryField: shape({ id: isText, field: oneOf(["username", "password", "code"]) }),
  saveEntry: shape({ id: maybe(isText), data: isEntryData, group: maybe(isText) }),
  saveGroup: shape({ id: maybe(isText), name: isText, parent: maybe(isText) }),
  remove: isId,
  code: shape({ setup: isText }),
  password: shape({ options: isText }),
  passphrase: shape({ options: isText }),
  fill: isId,
  copied: isNothing,
  sync: isNothing,
  devices: isNothing,
  removeDevice: isId,
  replaceHeader: shape({ header: isText }),
  rotationInfo: isNothing,
  startPasswordChange: shape({ body: isText }),
  finishPasswordChange: shape({ body: isText }),
  commitRotation: shape({
    header: isText,
    key: listOf(isCount),
    secretKey: isText,
    pushes: isText,
    cached: isText,
    revokeOtherDevices: isFlag,
    passwordChange: maybe(isText),
  }),
  contents: isNothing,
  prepareAttachment: isNothing,
  uploadAttachmentBatch: shape({
    id: isText,
    key: isText,
    startIndex: isCount,
    isFinal: isFlag,
    dataBase64: isText,
  }),
  downloadAttachmentBatch: shape({
    id: isText,
    key: isText,
    startIndex: isCount,
    count: isCount,
  }),
  deleteAttachment: isId,
  importItems: shape({ items: isText }),
  autoLock: shape({ minutes: isCount }),
  signOut: isNothing,
};

export type RequestName = keyof typeof requestGuards;
export type Requests = { [Name in RequestName]: Guarded<(typeof requestGuards)[Name]> };

const answerGuards = {
  state: isVaultState,
  active: isNothing,
  open: isNothing,
  unlockInfo: shape({ secretKey: isText, headers: listOf(isText) }),
  unlock: isNothing,
  lock: isNothing,
  list: shape({ entries: listOf(isEntrySummary), groups: listOf(isGroupSummary) }),
  matches: shape({ site: maybe(isText), entries: listOf(isEntrySummary) }),
  entry: isEntry,
  entryField: isText,
  saveEntry: isId,
  saveGroup: isId,
  remove: isNothing,
  code: isOneTimeCode,
  password: isText,
  passphrase: isText,
  fill: isNothing,
  copied: isNothing,
  sync: isNothing,
  devices: listOf(isDevice),
  removeDevice: isNothing,
  replaceHeader: isNothing,
  rotationInfo: shape({
    username: isText,
    secretKey: isText,
    headers: listOf(isText),
    expectedHeaderRev: isCount,
    sessionId: isText,
    contents: isText,
  }),
  startPasswordChange: isText,
  finishPasswordChange: isNothing,
  commitRotation: isNothing,
  contents: isText,
  prepareAttachment: shape({ id: isText, key: isText }),
  uploadAttachmentBatch: isNothing,
  downloadAttachmentBatch: shape({ totalChunks: isCount, dataBase64: isText }),
  deleteAttachment: isNothing,
  importItems: isNothing,
  autoLock: isNothing,
  signOut: isNothing,
} satisfies Record<RequestName, Guard<unknown>>;

export type Answers = { [Name in RequestName]: Guarded<(typeof answerGuards)[Name]> };
type Outcome<Answer> = Answer extends undefined ? Promise<void> : Promise<Answer>;
export type Handlers = { [Name in RequestName]: (request: Requests[Name]) => Outcome<Answers[Name]> };

export const requests: { [Name in RequestName]: Guard<Requests[Name]> } = requestGuards;
export const answers: { [Name in RequestName]: Guard<Answers[Name]> } = answerGuards;

export const isRequestName = (value: unknown): value is RequestName => isText(value) && Object.hasOwn(requestGuards, value);
