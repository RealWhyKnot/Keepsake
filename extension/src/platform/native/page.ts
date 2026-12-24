import type { RequestName } from "../../shared/messages.ts";
import { check, isText, maybe, oneOf, shape } from "../../shared/shape.ts";
import { send } from "./channel.ts";
import { attach, callHost } from "./host.ts";

export const device = navigator.userAgent.includes("Android") ? "phone" : "PC";

const isChange = shape({ change: oneOf(["lock", "opened", "saved", "sync"]) });
const vault = attach(new Worker("vault.js", { type: "module" }));
const stopped = new AbortController();

export const keyWorker = (): Worker => attach(new Worker("keys.js", { type: "module" }));

export const deviceName = (): string => (device === "phone" ? "Keepsake on Android" : "Keepsake on Windows");

export const allowServer = (server: string): Promise<void> => {
  if (new URL(server).protocol !== "https:" && location.hostname !== "localhost") throw new Error("The server address must start with https://.");
  return Promise.resolve();
};

export const openFullPage: (() => Promise<void>) | undefined = undefined;

export const sendRequest = (name: RequestName, request: unknown): Promise<unknown> =>
  send(vault, { name, request }, AbortSignal.any([stopped.signal, AbortSignal.timeout(name === "sync" ? 300_000 : 60_000)]));

export const watchVault = (update: (isLocked: boolean) => void, report: (error: unknown) => void): void => {
  vault.addEventListener("message", (event: MessageEvent<unknown>) => {
    if (isChange(event.data)) update(event.data.change === "lock");
  });
  vault.addEventListener("error", (event) => {
    event.preventDefault();
    stopped.abort(new Error("Couldn’t start the vault. Try opening it again."));
    vault.terminate();
    update(true);
  });
  window.addEventListener(
    "pagehide",
    () => {
      stopped.abort();
      vault.terminate();
    },
    { once: true }
  );
  window.addEventListener("online", () => {
    void sendRequest("sync", undefined).catch(() => update(false));
  });
  document.addEventListener("click", (event) => {
    if (!event.isTrusted || !(event.target instanceof Element)) return;
    const link = event.target.closest("a");
    if (!(link instanceof HTMLAnchorElement)) return;
    event.preventDefault();
    void callHost({ action: "open", url: link.href }).catch(report);
  });
};

export const writeClipboard = async (text: string): Promise<void> => {
  await callHost({ action: "copy", text });
};

export const saveFile = async (name: string, file: Blob): Promise<void> => {
  if (file.size > 96 * 1024 * 1024) throw new Error("Use the browser extension to export files over 96 MiB.");
  const data = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("Couldn’t read the file.", { cause: reader.error }));
    reader.onload = () => {
      if (typeof reader.result !== "string") reject(new Error("Couldn’t prepare the file."));
      else resolve(reader.result.slice(reader.result.indexOf(",") + 1));
    };
    reader.readAsDataURL(file);
  });
  await callHost({ action: "save", name, data }, AbortSignal.timeout(300_000));
};

export const writeLocalKeePass: ((dataBase64: string) => Promise<void>) | undefined =
  device === "phone"
    ? async (dataBase64: string): Promise<void> => {
        await callHost({ action: "writeKeePassCache", data: dataBase64 }, AbortSignal.timeout(60_000));
      }
    : undefined;

export const readLocalKeePass: (() => Promise<string | null>) | undefined =
  device === "phone"
    ? async (): Promise<string | null> => {
        const result = await callHost({ action: "readKeePassCache" }, AbortSignal.timeout(60_000));
        return check(maybe(isText), result ?? null, "the local KeePass file");
      }
    : undefined;
