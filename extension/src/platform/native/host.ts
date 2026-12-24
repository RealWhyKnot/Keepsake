import { isText, shape } from "../../shared/shape.ts";

const isReply = shape({ id: isText });
const isCall = shape({ action: isText });
const isAutoTypeEvent = shape({
  event: (value: unknown): value is "autoTypeHotkey" => value === "autoTypeHotkey",
  windowTitle: isText,
});
type Call = { action: string };
type Sender = (message: object) => void;
type EdgeBridge = { postMessage: Sender; addEventListener: (name: "message", receive: (event: MessageEvent<unknown>) => void) => void };

const isEdgeBridge = (value: unknown): value is EdgeBridge =>
  typeof value === "object" &&
  value !== null &&
  "postMessage" in value &&
  typeof value.postMessage === "function" &&
  "addEventListener" in value &&
  typeof value.addEventListener === "function";

const pending = new Map<string, (reply: { id: string }) => void>();
const backEvent = "keepsake-back";

const receive = (event: MessageEvent<unknown>): void => {
  let reply: unknown = event.data;
  if (isText(reply)) {
    try {
      reply = JSON.parse(reply);
    } catch {
      console.warn("Couldn’t read the device response.");
      return;
    }
  }
  if (reply === "back") {
    const back = new Event(backEvent, { cancelable: true });
    if (window.dispatchEvent(back)) void callHost({ action: "minimize" }).catch(() => location.reload());
    return;
  }
  if (isAutoTypeEvent(reply)) {
    window.dispatchEvent(new CustomEvent("keepsake-autotype-hotkey", { detail: reply.windowTitle }));
    return;
  }
  if (isReply(reply)) pending.get(reply.id)?.(reply);
};

const connect = (): Promise<Sender> => {
  const browser: unknown = globalThis.chrome;
  if (typeof browser === "object" && browser !== null && "webview" in browser && isEdgeBridge(browser.webview)) {
    const bridge = browser.webview;
    bridge.addEventListener("message", receive);
    return Promise.resolve((message) => bridge.postMessage(message));
  }
  return new Promise((resolve, reject) => {
    const init = (event: MessageEvent<unknown>): void => {
      const port = event.ports[0];
      if (!event.isTrusted || event.data !== "keepsake" || port === undefined) return;
      clearTimeout(timer);
      window.removeEventListener("message", init);
      port.onmessage = receive;
      resolve((message) => port.postMessage(JSON.stringify(message)));
    };
    const timer = window.setTimeout(() => {
      window.removeEventListener("message", init);
      reject(new Error("Reopen Keepsake to connect to this device."));
    }, 15_000);
    window.addEventListener("message", init);
  });
};

const connected = connect();

export const callHost = async (request: Call & Record<string, unknown>, signal = AbortSignal.timeout(30_000)): Promise<unknown> => {
  const send = await connected;
  signal.throwIfAborted();
  const id = crypto.randomUUID();
  const { promise, resolve, reject } = Promise.withResolvers<unknown>();
  const cancel = (): void => {
    reject(new Error("The device request was cancelled."));
    try {
      send({ action: "cancel", id });
    } catch {
      console.warn("Device disconnected during cancellation.");
    }
  };
  signal.addEventListener("abort", cancel, { once: true });
  pending.set(id, (reply) => {
    if ("problem" in reply && isText(reply.problem)) reject(new Error(reply.problem));
    else resolve("value" in reply ? reply.value : undefined);
  });
  try {
    send({ ...request, id });
    return await promise;
  } finally {
    signal.removeEventListener("abort", cancel);
    pending.delete(id);
  }
};

export const attach = (worker: Worker): Worker => {
  worker.addEventListener("message", (event: MessageEvent<unknown>) => {
    const port = event.ports[0];
    if (port === undefined || !isCall(event.data)) return;
    const controller = new AbortController();
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]);
    port.onmessage = () => controller.abort();
    callHost(event.data, signal)
      .then(
        (value) => port.postMessage(value),
        (error: unknown) => port.postMessage({ problem: error instanceof Error ? error.message : "The device request failed." })
      )
      .finally(() => port.close())
      .catch(() => console.warn("Couldn’t return the device response."));
  });
  return worker;
};
