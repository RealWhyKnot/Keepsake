import { answer } from "../../background/handlers.ts";
import { syncSoon } from "../../background/sync.ts";
import { isRequestName } from "../../shared/messages.ts";
import { shape } from "../../shared/shape.ts";

const isCall = shape({ name: isRequestName });

const handle = async (input: unknown): Promise<unknown> => {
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
