import { LOCK_ALARM } from "../platform/chrome/background.ts";
import { isContentEnvelope } from "../shared/content-messages.ts";
import { isRequestName, type RequestName, requests } from "../shared/messages.ts";
import { check, isText, shape } from "../shared/shape.ts";
import { clearClipboard, clearClipboardLater, isClearAlarm } from "./clipboard.ts";
import { handleContentMessage, isWebTopFrame } from "./content-handlers.ts";
import { activePage, entriesFor, fillEntry } from "./fill.ts";
import { answer } from "./handlers.ts";
import { clearTabPendingSave } from "./pending-saves.ts";
import { lock, requireSession } from "./session.ts";
import { syncNow } from "./sync.ts";

const SYNC_ALARM = "sync";
const SYNC_EVERY_MINUTES = 1;

const isEnvelope = shape({ name: isText });

const respondToPage = async (name: RequestName, message: object): Promise<unknown> => {
  const input = "request" in message ? message.request : undefined;
  if (name === "fill") {
    const { id } = check(requests.fill, input, "the fill request");
    return fillEntry(await requireSession(), id);
  }
  if (name === "matches") {
    check(requests.matches, input, "the matches request");
    const session = await requireSession();
    const page = await activePage();
    if (page === undefined) return { site: null, entries: [] };
    return { site: new URL(page.url).hostname, entries: entriesFor(session, page.url) };
  }
  if (name === "copied") {
    check(requests.copied, input, "the clipboard request");
    return clearClipboardLater();
  }
  return answer(name, input);
};

const ownOrigin = new URL(chrome.runtime.getURL("")).origin;

const isOwnPage = (sender: chrome.runtime.MessageSender): boolean => {
  if (sender.id !== chrome.runtime.id || sender.url === undefined || !URL.canParse(sender.url)) return false;
  const parsed = new URL(sender.url);
  return parsed.origin === ownOrigin && parsed.pathname === "/app.html";
};

void Promise.resolve()
  .then(() => chrome.storage.session.setAccessLevel({ accessLevel: "TRUSTED_CONTEXTS" }))
  .catch((error: unknown) => {
    console.warn("setting session storage access level failed", error);
  });

chrome.runtime.onMessage.addListener((message: unknown, sender, respond) => {
  if (isOwnPage(sender) && isEnvelope(message) && isRequestName(message.name)) {
    respondToPage(message.name, message).then(
      (value) => {
        respond({ value: value ?? null });
      },
      (error: unknown) => {
        respond({ problem: error instanceof Error ? error.message : String(error) });
      }
    );
    return true;
  }
  if (isWebTopFrame(sender) && isContentEnvelope(message)) {
    handleContentMessage(message.content, message, sender).then(
      (value) => {
        respond({ value: value ?? null });
      },
      (error: unknown) => {
        respond({ problem: error instanceof Error ? error.message : String(error) });
      }
    );
    return true;
  }
  return false;
});

chrome.tabs.onRemoved.addListener((tabId) => {
  clearTabPendingSave(tabId);
});

chrome.alarms.onAlarm.addListener((alarm) => {
  const task = alarm.name === LOCK_ALARM ? lock() : isClearAlarm(alarm) ? clearClipboard() : syncNow();
  void task.catch((error: unknown) => {
    console.warn(`the ${alarm.name} task failed`, error);
  });
});

chrome.idle.onStateChanged.addListener((state) => {
  if (state !== "locked") return;
  void lock().catch((error: unknown) => {
    console.error("locking failed", error);
  });
});

chrome.runtime.onStartup.addListener(() => {
  void lock().catch((error: unknown) => {
    console.error("locking on startup failed", error);
  });
});

chrome.runtime.onInstalled.addListener(({ reason }) => {
  if (reason !== "install") return;
  void chrome.tabs.create({ url: "app.html" }).catch((error: unknown) => {
    console.warn("couldn't open the setup page", error);
  });
});

void chrome.alarms.create(SYNC_ALARM, { periodInMinutes: SYNC_EVERY_MINUTES }).catch((error: unknown) => {
  console.warn("couldn't schedule syncing", error);
});
