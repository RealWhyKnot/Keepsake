import { isPasskeyAssertAnswer, isPasskeyCreateAnswer, isPasskeyPrepareCreateAnswer, isPasskeyPrepareGetAnswer } from "../shared/content-messages.ts";
import { check, type Guard, isFlag, isText, listOf, maybe, shape } from "../shared/shape.ts";
import { PasskeyOverlay } from "./passkey-overlay.ts";

const REQUEST_EVENT = "keepsake-webauthn-req";
const RESPONSE_EVENT = "keepsake-webauthn-res";

const isReply = shape({ value: (value: unknown): value is unknown => value !== undefined });
const isProblem = shape({ problem: isText });
const isOpenedAnswer = shape({ isOpened: isFlag });

const isCreateRequest = shape({
  requestId: isText,
  kind: (value: unknown): value is "create" => value === "create",
  rpId: maybe(isText),
  rpName: isText,
  userHandle: isText,
  userName: isText,
  userDisplayName: isText,
  challenge: isText,
  excludeIds: listOf(isText),
});

const isGetRequest = shape({
  requestId: isText,
  kind: (value: unknown): value is "get" => value === "get",
  rpId: maybe(isText),
  challenge: isText,
  allowIds: listOf(isText),
  isConditional: isFlag,
});

const sendResponse = (detail: object): void => {
  window.dispatchEvent(new CustomEvent(RESPONSE_EVENT, { detail }));
};

const askBackground = async <Result>(message: object, guard: Guard<Result>): Promise<Result | undefined> => {
  try {
    const raw: unknown = await chrome.runtime.sendMessage(message);
    if (isProblem(raw)) throw new Error(raw.problem);
    if (!isReply(raw)) return undefined;
    return check(guard, raw.value, "the Keepsake passkey response");
  } catch (error) {
    if (error instanceof Error && /Extension context invalidated|Receiving end does not exist/.test(error.message)) {
      return undefined;
    }
    throw error;
  }
};

const noteFailure = (error: unknown): void => {
  console.debug("keepsake webauthn:", error);
};

if (window.top === window) {
  const overlay = new PasskeyOverlay();

  const openUnlock = (): void => {
    void askBackground({ content: "openUnlock" }, isOpenedAnswer).catch(noteFailure);
  };

  window.addEventListener(REQUEST_EVENT, (event) => {
    if (!(event instanceof CustomEvent)) return;
    const detail: unknown = event.detail;

    if (isCreateRequest(detail)) {
      const request = detail;
      void askBackground(
        {
          content: "passkeyPrepareCreate",
          rpId: request.rpId,
          rpName: request.rpName,
          userName: request.userName,
          userDisplayName: request.userDisplayName,
          excludeIds: request.excludeIds,
        },
        isPasskeyPrepareCreateAnswer
      )
        .then((prepared) => {
          if (prepared === undefined || prepared.status === "fallback") {
            sendResponse({ requestId: request.requestId, isFallback: true });
            return;
          }
          if (prepared.status === "excluded") {
            sendResponse({
              requestId: request.requestId,
              errorName: "InvalidStateError",
              message: "A passkey for this account already exists in Keepsake.",
            });
            return;
          }
          overlay.showCreate({
            rpId: prepared.rpId,
            userName: request.userName,
            userDisplayName: request.userDisplayName,
            isLocked: prepared.status === "locked",
            onUnlock: openUnlock,
            onFallback: () => sendResponse({ requestId: request.requestId, isFallback: true }),
            onCancel: () => sendResponse({ requestId: request.requestId, isCancelled: true }),
            onCreate: async () => {
              const created = await askBackground(
                {
                  content: "passkeyCreate",
                  rpId: request.rpId,
                  rpName: request.rpName,
                  userHandle: request.userHandle,
                  userName: request.userName,
                  userDisplayName: request.userDisplayName,
                  challenge: request.challenge,
                },
                isPasskeyCreateAnswer
              );
              if (created === undefined) throw new Error("Keepsake didn't respond.");
              sendResponse({ requestId: request.requestId, kind: "create", ...created });
            },
          });
        })
        .catch((error: unknown) => {
          noteFailure(error);
          sendResponse({ requestId: request.requestId, isFallback: true });
        });
      return;
    }

    if (isGetRequest(detail)) {
      const request = detail;
      void askBackground(
        {
          content: "passkeyPrepareGet",
          rpId: request.rpId,
          allowIds: request.allowIds,
        },
        isPasskeyPrepareGetAnswer
      )
        .then((prepared) => {
          if (prepared === undefined || prepared.status === "fallback") {
            sendResponse({ requestId: request.requestId, isFallback: true });
            return;
          }
          if (prepared.status === "locked" && request.isConditional) {
            sendResponse({ requestId: request.requestId, isFallback: true });
            return;
          }
          overlay.showPick({
            rpId: prepared.rpId,
            items: prepared.items,
            isLocked: prepared.status === "locked",
            onUnlock: openUnlock,
            onFallback: () => sendResponse({ requestId: request.requestId, isFallback: true }),
            onCancel: () => sendResponse({ requestId: request.requestId, isCancelled: true }),
            onPick: async (choice) => {
              const asserted = await askBackground(
                {
                  content: "passkeyAssert",
                  entryId: choice.entryId,
                  vaultId: choice.vaultId,
                  credentialId: choice.credentialId,
                  rpId: request.rpId,
                  challenge: request.challenge,
                },
                isPasskeyAssertAnswer
              );
              if (asserted === undefined) throw new Error("Keepsake didn't respond.");
              sendResponse({ requestId: request.requestId, kind: "get", ...asserted });
            },
          });
        })
        .catch((error: unknown) => {
          noteFailure(error);
          sendResponse({ requestId: request.requestId, isFallback: true });
        });
    }
  });
}
