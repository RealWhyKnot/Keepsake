import { answer } from "../../background/handlers.ts";
import { requireSession } from "../../background/session.ts";
import { syncSoon } from "../../background/sync.ts";
import { isRequestName } from "../../shared/messages.ts";
import { check, decode, isCount, isText, listOf, oneOf, shape } from "../../shared/shape.ts";
import { askHost } from "./channel.ts";

const isCall = shape({ name: isRequestName });
const isNativeAction = shape({ nativeAction: oneOf(["enableHello", "unlockHello"]) });
const isHelloPayload = shape({ header: isText, key: listOf(isCount) });

const runEnableHello = async (): Promise<void> => {
  const session = await requireSession();
  const header = session.account.headers[0];
  if (header === undefined) throw new Error("The vault header is missing.");
  const key = [...session.personalKey];
  try {
    const payload = JSON.stringify({ header, key });
    await askHost({ action: "enableHello", payload }, AbortSignal.timeout(60_000));
  } finally {
    key.fill(0);
  }
};

const runUnlockHello = async (): Promise<void> => {
  const raw = await askHost({ action: "unlockHello" }, AbortSignal.timeout(60_000));
  const payload = decode(isHelloPayload, check(isText, raw, "the Windows Hello key"), "the Windows Hello payload");
  try {
    await answer("unlock", payload);
  } finally {
    payload.key.fill(0);
  }
};

const handle = async (input: unknown): Promise<unknown> => {
  if (isNativeAction(input)) {
    if (input.nativeAction === "enableHello") {
      await runEnableHello();
      return undefined;
    }
    await runUnlockHello();
    return undefined;
  }
  if (!isCall(input)) throw new Error("Unknown vault request.");
  const { name } = input;
  if (name === "matches" || name === "fill" || name === "copied") throw new Error("This request requires the browser extension.");
  const request = "request" in input ? input.request : undefined;
  try {
    return await answer(name, request);
  } finally {
    if ((name === "open" || name === "unlock") && typeof request === "object" && request !== null && "key" in request && Array.isArray(request.key)) {
      request.key.fill(0);
    }
  }
};

self.addEventListener("message", (event: MessageEvent<unknown>) => {
  const port = event.ports[0];
  if (port === undefined) return;
  handle(event.data)
    .then(
      (value) => port.postMessage({ value }),
      (error: unknown) => port.postMessage({ problem: error instanceof Error ? error.message : "The vault request failed." })
    )
    .finally(() => port.close())
    .catch(() => console.warn("Couldn’t return the vault response."));
});

setInterval(syncSoon, 60_000);
