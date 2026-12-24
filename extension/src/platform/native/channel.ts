import { isText, shape } from "../../shared/shape.ts";

type Recipient = Pick<Worker, "postMessage">;
const isFailure = shape({ problem: isText });

export const send = (target: Recipient, message: unknown, signal: AbortSignal): Promise<unknown> =>
  new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const { port1: receiver, port2: sender } = new MessageChannel();
    const finish = (): void => {
      signal.removeEventListener("abort", cancel);
      receiver.close();
    };
    const cancel = (): void => {
      receiver.postMessage("cancel");
      finish();
      reject(new Error("The request timed out or was cancelled."));
    };
    signal.addEventListener("abort", cancel, { once: true });
    receiver.onmessage = (event: MessageEvent<unknown>) => {
      finish();
      if (isFailure(event.data)) reject(new Error(event.data.problem));
      else resolve(event.data);
    };
    receiver.onmessageerror = cancel;
    try {
      target.postMessage(message, { transfer: [sender] });
    } catch (error) {
      finish();
      sender.close();
      reject(new Error("Couldn’t send the request.", { cause: error }));
    }
  });

export const askHost = (message: unknown, signal = AbortSignal.timeout(15_000)): Promise<unknown> =>
  send(
    {
      postMessage: (data: unknown, options?: StructuredSerializeOptions | Transferable[]) =>
        self.postMessage(data, {
          transfer: Array.isArray(options) ? options : options?.transfer,
        }),
    },
    message,
    signal
  );
