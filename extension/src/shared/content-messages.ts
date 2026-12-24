import { type Guard, type Guarded, isFlag, isText, listOf, oneOf, shape } from "./shape.ts";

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

const contentRequestGuards = {
  suggest: shape({ content: oneOf(["suggest"]) }),
  fillSuggestion: shape({ content: oneOf(["fillSuggestion"]), id: isText }),
  captureLogin: shape({ content: oneOf(["captureLogin"]), username: isText, password: isText, title: isText }),
  pendingSave: shape({ content: oneOf(["pendingSave"]) }),
  saveCaptured: shape({ content: oneOf(["saveCaptured"]), title: isText, username: isText }),
  dismissCaptured: shape({ content: oneOf(["dismissCaptured"]) }),
  openUnlock: shape({ content: oneOf(["openUnlock"]) }),
};

export type ContentRequestName = keyof typeof contentRequestGuards;
export type ContentRequests = { [Name in ContentRequestName]: Guarded<(typeof contentRequestGuards)[Name]> };

export const contentRequests: { [Name in ContentRequestName]: Guard<ContentRequests[Name]> } = contentRequestGuards;

export const isContentRequestName = (value: unknown): value is ContentRequestName => isText(value) && Object.hasOwn(contentRequestGuards, value);

export const isContentEnvelope = shape({ content: isContentRequestName });
