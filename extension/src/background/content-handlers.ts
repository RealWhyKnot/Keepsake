import { type ContentRequestName, contentRequests, type FillSuggestionAnswer, type SavePrompt, type SuggestAnswer } from "../shared/content-messages.ts";
import { type Entry, isEntry, isEntrySummary } from "../shared/models.ts";
import { check, decode, listOf } from "../shared/shape.ts";
import { codeToFill, entriesFor, findMatchingData } from "./fill.ts";
import { saveOne } from "./handlers.ts";
import { clearTabPendingSave, getPendingSave, setPendingSave, takePendingSave } from "./pending-saves.ts";
import { findSession, postponeLock, requireSession, type Session } from "./session.ts";
import { handlePasskeyAssert, handlePasskeyCreate, handlePasskeyPrepareCreate, handlePasskeyPrepareGet } from "./passkey-handlers.ts";
import * as storage from "./storage.ts";

const MAX_TITLE_CHARS = 256;
const MAX_USERNAME_CHARS = 512;
const MAX_PASSWORD_CHARS = 4096;
const NONE_PROMPT: SavePrompt = { action: "none", title: "", username: "", hostname: "" };

const isAllowedWebOrigin = (url: URL): boolean => {
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && (url.hostname === "127.0.0.1" || url.hostname === "localhost");
};

export const isWebTopFrame = (sender: chrome.runtime.MessageSender): boolean => {
  if (sender.id !== chrome.runtime.id || sender.frameId !== 0) return false;
  if (sender.tab?.id === undefined || sender.url === undefined || !URL.canParse(sender.url)) return false;
  const senderUrl = new URL(sender.url);
  if (!isAllowedWebOrigin(senderUrl)) return false;
  if (sender.tab.url !== undefined) {
    if (!URL.canParse(sender.tab.url)) return false;
    if (new URL(sender.tab.url).origin !== senderUrl.origin) return false;
  }
  return true;
};

const cleanTitle = (raw: string, hostname: string): string => {
  const trimmed = raw.trim().replace(/\s+/g, " ").slice(0, MAX_TITLE_CHARS);
  return trimmed === "" ? hostname : trimmed;
};

const readPersonalMatches = (session: Session, url: string): { id: string; entry: Entry }[] => {
  const summaries = decode(listOf(isEntrySummary), session.vault.entriesFor(url), "the matching entries");
  return summaries.map((summary) => ({
    id: summary.id,
    entry: decode(isEntry, session.vault.entry(summary.id), "the entry"),
  }));
};

const hasIdenticalLogin = (session: Session, url: string, username: string, password: string): boolean => {
  const normalizedUser = username.trim().toLowerCase();
  const checkMatches = (matches: { entry: Entry }[]): boolean =>
    matches.some(({ entry }) => {
      if (entry.data.password !== password) return false;
      const storedUser = entry.data.username.trim().toLowerCase();
      return normalizedUser === "" ? storedUser === "" : storedUser === normalizedUser;
    });
  if (checkMatches(readPersonalMatches(session, url))) return true;
  for (const shared of session.shared.vaults.values()) {
    const summaries = decode(listOf(isEntrySummary), shared.vault.entriesFor(url), "the shared matching entries");
    const sharedEntries = summaries.map((summary) => ({
      entry: decode(isEntry, shared.vault.entry(summary.id), "the shared entry"),
    }));
    if (checkMatches(sharedEntries)) return true;
  }
  return false;
};

const openOrFocusApp = async (): Promise<void> => {
  const appUrl = chrome.runtime.getURL("app.html");
  const tabs = await chrome.tabs.query({ url: appUrl });
  const existing = tabs.find((tab) => tab.id !== undefined);
  if (existing?.id !== undefined) {
    await chrome.tabs.update(existing.id, { active: true });
    await chrome.windows.update(existing.windowId, { focused: true });
    return;
  }
  await chrome.tabs.create({ url: appUrl });
};

const handleSuggest = async (url: string): Promise<SuggestAnswer> => {
  const [account, session] = await Promise.all([storage.readAccount(), findSession()]);
  if (account === undefined) return { status: "new", items: [] };
  if (session === undefined) return { status: "locked", items: [] };
  const items = entriesFor(session, url).map((entry) => ({
    id: entry.id,
    title: entry.title,
    username: entry.username,
    hasOtp: entry.hasOtp,
  }));
  return { status: "open", items };
};

const handleFillSuggestion = async (url: string, id: string): Promise<FillSuggestionAnswer> => {
  const session = await requireSession();
  const data = findMatchingData(session, url, id);
  if (data === undefined) throw new Error("This entry belongs to a different site.");
  await postponeLock();
  return { username: data.username, password: data.password, code: codeToFill(data) };
};

const handleCaptureLogin = async (tabId: number, url: URL, rawUsername: string, password: string, rawTitle: string): Promise<SavePrompt> => {
  const username = rawUsername.trim().slice(0, MAX_USERNAME_CHARS);
  if (password === "" || password.length > MAX_PASSWORD_CHARS) return NONE_PROMPT;
  const session = await findSession();
  if (session === undefined) return NONE_PROMPT;
  if (hasIdenticalLogin(session, url.href, username, password)) {
    clearTabPendingSave(tabId);
    return NONE_PROMPT;
  }
  const personal = readPersonalMatches(session, url.href);
  const normalizedUser = username.toLowerCase();
  const existing = normalizedUser === "" ? undefined : personal.find(({ entry }) => entry.data.username.trim().toLowerCase() === normalizedUser);
  const mode = existing === undefined ? "create" : "update";
  const title = existing === undefined ? cleanTitle(rawTitle, url.hostname) : existing.entry.data.title;
  setPendingSave(tabId, {
    mode,
    origin: url.origin,
    hostname: url.hostname,
    title,
    username,
    password,
    existingId: existing?.id,
  });
  return { action: mode, title, username, hostname: url.hostname };
};

const handlePendingSave = async (tabId: number, origin: string): Promise<SavePrompt> => {
  const session = await findSession();
  if (session === undefined) {
    clearTabPendingSave(tabId);
    return NONE_PROMPT;
  }
  const pending = getPendingSave(tabId, origin);
  if (pending === undefined) return NONE_PROMPT;
  return { action: pending.mode, title: pending.title, username: pending.username, hostname: pending.hostname };
};

const handleSaveCaptured = async (tabId: number, origin: string, rawTitle: string, rawUsername: string): Promise<{ isSaved: boolean }> => {
  const session = await requireSession();
  const pending = takePendingSave(tabId, origin);
  if (pending === undefined) throw new Error("There is no pending login to save.");
  const title = cleanTitle(rawTitle, pending.hostname);
  const username = rawUsername.trim().slice(0, MAX_USERNAME_CHARS);
  const now = BigInt(Date.now());
  if (pending.mode === "update" && pending.existingId !== undefined) {
    const current = decode(isEntry, session.vault.entry(pending.existingId), "the entry");
    const nextData = {
      ...current.data,
      title,
      username,
      password: pending.password,
    };
    await saveOne(session.vault.saveEntry(JSON.stringify({ id: pending.existingId, data: nextData, group: current.group }), now));
  } else {
    const nextData = {
      title,
      username,
      password: pending.password,
      urls: [pending.origin],
      notes: "",
      otp: "",
      tags: [],
      custom: [],
      attachments: [],
      passkeys: [],
    };
    await saveOne(session.vault.saveEntry(JSON.stringify({ id: null, data: nextData, group: null }), now));
  }
  await postponeLock();
  return { isSaved: true };
};

export const handleContentMessage = async (name: ContentRequestName, message: unknown, sender: chrome.runtime.MessageSender): Promise<unknown> => {
  if (!isWebTopFrame(sender) || sender.tab?.id === undefined || sender.url === undefined) {
    throw new Error("This page can't talk to Keepsake.");
  }
  const tabId = sender.tab.id;
  const pageUrl = new URL(sender.url);
  switch (name) {
    case "suggest": {
      check(contentRequests.suggest, message, "the suggest request");
      return handleSuggest(pageUrl.href);
    }
    case "fillSuggestion": {
      const { id } = check(contentRequests.fillSuggestion, message, "the fill suggestion request");
      return handleFillSuggestion(pageUrl.href, id);
    }
    case "captureLogin": {
      const { username, password, title } = check(contentRequests.captureLogin, message, "the capture request");
      return handleCaptureLogin(tabId, pageUrl, username, password, title);
    }
    case "pendingSave": {
      check(contentRequests.pendingSave, message, "the pending save request");
      return handlePendingSave(tabId, pageUrl.origin);
    }
    case "saveCaptured": {
      const { title, username } = check(contentRequests.saveCaptured, message, "the save captured request");
      return handleSaveCaptured(tabId, pageUrl.origin, title, username);
    }
    case "dismissCaptured": {
      check(contentRequests.dismissCaptured, message, "the dismiss request");
      clearTabPendingSave(tabId);
      return { isDismissed: true };
    }
    case "openUnlock": {
      check(contentRequests.openUnlock, message, "the unlock request");
      await openOrFocusApp();
      return { isOpened: true };
    }
    case "passkeyPrepareCreate": {
      const request = check(contentRequests.passkeyPrepareCreate, message, "the passkey prepare request");
      return handlePasskeyPrepareCreate(pageUrl, request);
    }
    case "passkeyCreate": {
      const request = check(contentRequests.passkeyCreate, message, "the passkey create request");
      return handlePasskeyCreate(pageUrl, request);
    }
    case "passkeyPrepareGet": {
      const request = check(contentRequests.passkeyPrepareGet, message, "the passkey list request");
      return handlePasskeyPrepareGet(pageUrl, request);
    }
    case "passkeyAssert": {
      const request = check(contentRequests.passkeyAssert, message, "the passkey sign request");
      return handlePasskeyAssert(pageUrl, request);
    }
  }
};
