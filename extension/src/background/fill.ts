import { type EntryData, type EntrySummary, isEntry, isEntrySummary } from "../shared/models.ts";
import { decode, listOf } from "../shared/shape.ts";
import { fillPage } from "./fill-page.ts";
import { codeFor } from "./handlers.ts";
import type { Session } from "./session.ts";

export const activePage = async (): Promise<{ tabId: number; url: string } | undefined> => {
  const [tab] = await chrome.tabs.query({ active: true, lastFocusedWindow: true });
  if (tab?.id === undefined || tab.url === undefined || !/^https?:/.test(tab.url)) return undefined;
  return { tabId: tab.id, url: tab.url };
};

export const entriesFor = (session: Session, url: string): EntrySummary[] =>
  decode(listOf(isEntrySummary), session.vault.entriesFor(url), "the matching entries");

const codeToFill = (data: EntryData): string => {
  if (data.otp === "") return "";
  try {
    return codeFor(data.otp).code;
  } catch (error) {
    console.warn("the one-time code setup is broken", error);
    return "";
  }
};

export const fillEntry = async (session: Session, id: string): Promise<void> => {
  const page = await activePage();
  if (page === undefined || !entriesFor(session, page.url).some((entry) => entry.id === id)) {
    throw new Error("This entry belongs to a different site, so it wasn't filled.");
  }
  const { data } = decode(isEntry, session.vault.entry(id), "the entry");
  const current = await activePage();
  if (current?.tabId !== page.tabId || new URL(current.url).origin !== new URL(page.url).origin) {
    throw new Error("The page changed, so nothing was filled.");
  }
  const [outcome] = await chrome.scripting.executeScript({
    target: { tabId: page.tabId, frameIds: [0] },
    func: fillPage,
    args: [new URL(page.url).origin, { username: data.username, password: data.password, code: codeToFill(data) }],
  });
  if (outcome?.result === "moved") throw new Error("The page changed, so nothing was filled.");
  if (outcome?.result !== "filled") throw new Error("No sign-in fields found on this page.");
};
