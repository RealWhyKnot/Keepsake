import { type Guard, type Guarded, isFlag, isText, listOf, maybe, oneOf, shape } from "./shape.ts";

const isInteger = (value: unknown): value is number => typeof value === "number" && Number.isSafeInteger(value);

export const isSuggestionItem = shape({
  id: isText,
  title: isText,
  username: isText,
  hasOtp: isFlag,
});
export type SuggestionItem = Guarded<typeof isSuggestionItem>;

export const isSuggestAnswer = shape({
  status: oneOf(["new", "locked", "open"]),
  items: listOf(isSuggestionItem),
});
export type SuggestAnswer = Guarded<typeof isSuggestAnswer>;

export const isFillSuggestionAnswer = shape({
  username: isText,
  password: isText,
  code: isText,
});
export type FillSuggestionAnswer = Guarded<typeof isFillSuggestionAnswer>;

export const isSavePrompt = shape({
  action: oneOf(["none", "create", "update"]),
  title: isText,
  username: isText,
  hostname: isText,
});
export type SavePrompt = Guarded<typeof isSavePrompt>;

export const isPasskeyChoice = shape({
  entryId: isText,
  vaultId: maybe(isText),
  title: isText,
  credentialId: isText,
  rpId: isText,
  userName: isText,
  userDisplayName: isText,
});
export type PasskeyChoice = Guarded<typeof isPasskeyChoice>;

export const isPasskeyPrepareCreateAnswer = shape({
  status: oneOf(["fallback", "excluded", "locked", "ready"]),
  rpId: isText,
});
export type PasskeyPrepareCreateAnswer = Guarded<typeof isPasskeyPrepareCreateAnswer>;

export const isPasskeyCreateAnswer = shape({
  credentialId: isText,
  clientDataJson: isText,
  attestationObject: isText,
  authenticatorData: isText,
  publicKeySpki: isText,
  publicKeyAlgorithm: isInteger,
});
export type PasskeyCreateAnswer = Guarded<typeof isPasskeyCreateAnswer>;

export const isPasskeyPrepareGetAnswer = shape({
  status: oneOf(["fallback", "locked", "ready"]),
  rpId: isText,
  items: listOf(isPasskeyChoice),
});
export type PasskeyPrepareGetAnswer = Guarded<typeof isPasskeyPrepareGetAnswer>;

export const isPasskeyAssertAnswer = shape({
  credentialId: isText,
  clientDataJson: isText,
  authenticatorData: isText,
  signature: isText,
  userHandle: isText,
});
export type PasskeyAssertAnswer = Guarded<typeof isPasskeyAssertAnswer>;

const contentRequestGuards = {
  suggest: shape({ content: oneOf(["suggest"]) }),
  fillSuggestion: shape({ content: oneOf(["fillSuggestion"]), id: isText }),
  captureLogin: shape({ content: oneOf(["captureLogin"]), username: isText, password: isText, title: isText }),
  pendingSave: shape({ content: oneOf(["pendingSave"]) }),
  saveCaptured: shape({ content: oneOf(["saveCaptured"]), title: isText, username: isText }),
  dismissCaptured: shape({ content: oneOf(["dismissCaptured"]) }),
  openUnlock: shape({ content: oneOf(["openUnlock"]) }),
  passkeyPrepareCreate: shape({
    content: oneOf(["passkeyPrepareCreate"]),
    rpId: maybe(isText),
    rpName: isText,
    userName: isText,
    userDisplayName: isText,
    excludeIds: listOf(isText),
  }),
  passkeyCreate: shape({
    content: oneOf(["passkeyCreate"]),
    rpId: maybe(isText),
    rpName: isText,
    userHandle: isText,
    userName: isText,
    userDisplayName: isText,
    challenge: isText,
  }),
  passkeyPrepareGet: shape({
    content: oneOf(["passkeyPrepareGet"]),
    rpId: maybe(isText),
    allowIds: listOf(isText),
  }),
  passkeyAssert: shape({
    content: oneOf(["passkeyAssert"]),
    entryId: isText,
    vaultId: maybe(isText),
    credentialId: isText,
    rpId: maybe(isText),
    challenge: isText,
  }),
};

export type ContentRequestName = keyof typeof contentRequestGuards;
export type ContentRequests = { [Name in ContentRequestName]: Guarded<(typeof contentRequestGuards)[Name]> };

export const contentRequests: { [Name in ContentRequestName]: Guard<ContentRequests[Name]> } = contentRequestGuards;

export const isContentRequestName = (value: unknown): value is ContentRequestName => isText(value) && Object.hasOwn(contentRequestGuards, value);

export const isContentEnvelope = shape({ content: isContentRequestName });
