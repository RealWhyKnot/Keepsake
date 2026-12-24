import type { RequestName } from "../../shared/messages.ts";

const isPopup = new URLSearchParams(location.search).get("view") === "popup";
export const device = "browser";

export const openFullPage = isPopup
  ? async (): Promise<void> => {
      await chrome.tabs.create({ url: "app.html" });
      window.close();
    }
  : undefined;

export const deviceName = (): string => {
  const browser = navigator.userAgent.includes("Firefox/") ? "Firefox" : navigator.userAgent.includes("Edg/") ? "Edge" : "Chrome";
  const system = navigator.userAgent.includes("Windows") ? "Windows" : navigator.userAgent.includes("Mac OS") ? "Mac" : "Linux";
  return `${browser} on ${system}`;
};

export const allowServer = async (server: string): Promise<void> => {
  const { protocol, hostname } = new URL(server);
  const isAllowed = await chrome.permissions.request({ origins: [`${protocol}//${hostname}/*`] });
  if (!isAllowed) throw new Error("Keepsake needs permission to reach your server.");
};

export const sendRequest = (name: RequestName, request: unknown): Promise<unknown> => chrome.runtime.sendMessage({ name, request });

export const watchVault = (update: (isLocked: boolean) => void, _report: (error: unknown) => void): void => {
  chrome.storage.onChanged.addListener((changes, area) => {
    const isLockChange = area === "session" && "unlocked" in changes && (changes.unlocked.newValue === undefined || changes.unlocked.oldValue === undefined);
    const isSyncChange = area === "session" && "syncStatus" in changes;
    if (isLockChange || isSyncChange || area === "local") update(isLockChange && changes.unlocked?.newValue === undefined);
  });
};

export const writeClipboard = async (text: string): Promise<void> => {
  await navigator.clipboard.writeText(text);
  const reply: unknown = await sendRequest("copied", undefined);
  if (typeof reply === "object" && reply !== null && "problem" in reply) throw new Error("Couldn’t schedule clipboard clearing.");
};

export const saveFile = (name: string, file: Blob): void | Promise<void> => {
  const url = URL.createObjectURL(file);
  try {
    const link = document.createElement("a");
    link.href = url;
    link.download = name;
    link.click();
  } finally {
    URL.revokeObjectURL(url);
  }
};

export const keyWorker = (): Worker => new Worker("keys.js", { type: "module" });

export const writeLocalKeePass: ((dataBase64: string) => Promise<void>) | undefined = undefined;
export const readLocalKeePass: (() => Promise<string | null>) | undefined = undefined;

export type HelloStatus = { isAvailable: boolean; isEnabled: boolean };
export type AutoTypePayload = { username: string; password: string; code: string; sequence?: string };

export const helloStatus: (() => Promise<HelloStatus>) | undefined = undefined;
export const enableHello: (() => Promise<void>) | undefined = undefined;
export const disableHello: (() => Promise<void>) | undefined = undefined;
export const unlockWithHello: (() => Promise<void>) | undefined = undefined;
export const autoTypeEntry: ((payload: AutoTypePayload) => Promise<void>) | undefined = undefined;
export const focusHostWindow: (() => Promise<void>) | undefined = undefined;
export const watchAutoTypeHotkey: ((handler: (windowTitle: string) => void, signal: AbortSignal) => void) | undefined = undefined;
