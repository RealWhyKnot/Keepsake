const CLEAR_ALARM = "clear-clipboard";
const CLEAR_AFTER_MS = 30_000;

export const clearClipboardLater = (): Promise<void> => chrome.alarms.create(CLEAR_ALARM, { when: Date.now() + CLEAR_AFTER_MS });

export const isClearAlarm = (alarm: chrome.alarms.Alarm): boolean => alarm.name === CLEAR_ALARM;

export const clearClipboard = async (): Promise<void> => {
  if (typeof chrome.offscreen !== "undefined") {
    if (await chrome.offscreen.hasDocument()) await chrome.offscreen.closeDocument();
    await chrome.offscreen.createDocument({
      url: "clipboard.html",
      reasons: [chrome.offscreen.Reason.CLIPBOARD],
      justification: "Clears a copied password from the clipboard.",
    });
    await chrome.offscreen.closeDocument();
    return;
  }
  await navigator.clipboard.writeText(" ");
};

export const clearClipboardIfPending = async (): Promise<void> => {
  const pending = await chrome.alarms.get(CLEAR_ALARM);
  if (pending === undefined) return;
  await chrome.alarms.clear(CLEAR_ALARM);
  await clearClipboard();
};
